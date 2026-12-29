from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import Any

import numpy as np
import psycopg
from pgvector.psycopg import register_vector
from psycopg import sql

from .config import settings
from .embeddings import encode_texts
from .schemas import RetrievalDocument, RetrievalFilter, RetrievalMatch, RetrievalSearchResponse
from .service import search_jsonl_corpus

logger = logging.getLogger(__name__)

# Known SOL section tokens — when the query names them, boost matching citations.
_SOL_SECTION_RE = re.compile(
    r"\b(?:ccp\s*)?335\.1\b|\b340\.5\b|\b911\.2\b|\b(?:ccp\s*)?352\b|"
    r"\bcplr\s*214(?:-[a-z])?(?:\([^)]+\))?\b|\b214-a\b|\b214\(5\)\b|"
    r"\b16\.003\b|\b74\.251\b|\b95\.11\b|\b28\s*u\.?s\.?c\.?\s*§?\s*2401\b|\b2401\b",
    re.I,
)


def _query_sol_tokens(query: str) -> list[str]:
    return [m.group(0).lower().replace(" ", "") for m in _SOL_SECTION_RE.finditer(query or "")]


def _authority_boost(match: RetrievalMatch, tokens: list[str]) -> float:
    if not tokens:
        return 0.0
    citation = match.citation or ""
    eid = match.external_id or ""
    hay = f"{citation} {match.title or ''} {eid}".lower()
    boost = 0.0
    for token in tokens:
        key = token.replace("cplr", "").replace("ccp", "").replace("(", "").replace(")", "")
        if key and key in hay.replace(" ", ""):
            boost = max(boost, 0.12)
        if "335.1" in token and "335.1" in hay:
            boost = max(boost, 0.25)
        if "340.5" in token and "340.5" in hay:
            boost = max(boost, 0.25)
        if "911.2" in token and "911.2" in hay:
            boost = max(boost, 0.22)
        if re.search(r"\b352\b", token) and re.search(r"\b352\b", hay):
            boost = max(boost, 0.2)
        if "16.003" in token and "16.003" in hay:
            boost = max(boost, 0.22)
        if "74.251" in token and "74.251" in hay:
            boost = max(boost, 0.22)
        if "95.11" in token and "95.11" in hay:
            boost = max(boost, 0.2)
        if "2401" in token and "2401" in hay:
            boost = max(boost, 0.22)
        if "214-a" in token or "214a" in token.replace("-", ""):
            if re.search(r"214-?a", hay, re.I):
                boost = max(boost, 0.28)
        elif "214" in token:
            # Prefer base CPLR/CVP 214 over lettered variants (214-A, 214-F, …).
            if re.search(r"ny_cvp_214:", eid, re.I) and not re.search(r"ny_cvp_214-[a-z]", eid, re.I):
                boost = max(boost, 0.28)
            elif re.search(r"§\s*214\b", citation) and not re.search(r"§\s*214-[a-z]", citation, re.I):
                boost = max(boost, 0.28)
    return boost


def _rerank_with_authority(matches: list[RetrievalMatch], query: str, top_k: int) -> list[RetrievalMatch]:
    tokens = _query_sol_tokens(query)
    if not tokens or not matches:
        return matches[:top_k]
    scored = []
    for match in matches:
        boosted = round(float(match.score) + _authority_boost(match, tokens), 4)
        scored.append(match.model_copy(update={"score": boosted}))
    scored.sort(key=lambda m: m.score, reverse=True)
    return scored[:top_k]


def _load_jsonl(path: Path) -> list[RetrievalDocument]:
    if not path.exists():
        return []
    documents: list[RetrievalDocument] = []
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            payload = json.loads(line)
            documents.append(RetrievalDocument(**payload))
    return documents


def _load_corpus_documents() -> list[RetrievalDocument]:
    """Load the primary JSONL plus any sibling corpus/*.jsonl shard files."""
    documents = _load_jsonl(settings.legal_corpus_jsonl)
    corpus_dir = settings.legal_corpus_dir
    if not corpus_dir.exists():
        return documents
    seen = {document.external_id for document in documents}
    for path in sorted(corpus_dir.glob("*.jsonl")):
        if path.resolve() == settings.legal_corpus_jsonl.resolve():
            continue
        for document in _load_jsonl(path):
            if document.external_id in seen:
                continue
            seen.add(document.external_id)
            documents.append(document)
    return documents


class RetrievalStore:
    def __init__(self) -> None:
        self._local_index: dict[str, Any] | None = None

    def _connect(self, **kwargs):
        if not settings.database_url:
            return None
        conn = psycopg.connect(settings.database_url, **kwargs)
        try:
            register_vector(conn)
            # The ivfflat index was built before the QA corpus was loaded.
            # One probe misses the true nearest neighbor, including CCP § 364.
            conn.execute("SET ivfflat.probes = 10")
        except Exception:
            conn.close()
            raise
        return conn

    def _local_index_path(self) -> Path:
        return settings.model_registry_dir.parent / "indexes" / "legal_pi.npz"

    def _search_local_index(
        self,
        query: str,
        filters: RetrievalFilter,
        top_k: int,
    ) -> RetrievalSearchResponse | None:
        path = self._local_index_path()
        if not path.exists():
            return None
        try:
            if self._local_index is None:
                payload = np.load(path, allow_pickle=True)
                self._local_index = {
                    "embeddings": payload["embeddings"],
                    "meta": list(payload["meta"]),
                }
            embeddings = self._local_index["embeddings"]
            meta = self._local_index["meta"]
            query_vec, _backend = encode_texts([query])
            scores = embeddings @ query_vec[0]
            order = np.argsort(-scores)
            matches: list[RetrievalMatch] = []
            for idx in order:
                row = meta[int(idx)]
                if filters.jurisdiction and (row.get("jurisdiction") or "").upper() != filters.jurisdiction.upper():
                    continue
                if filters.claim_type and row.get("claim_type") != filters.claim_type:
                    continue
                if filters.source and not (
                    row.get("source") == filters.source
                    or str(row.get("source") or "").startswith(str(filters.source))
                ):
                    continue
                if filters.pi_only and not bool((row.get("metadata") or {}).get("pi_relevant")):
                    continue
                matches.append(
                    RetrievalMatch(
                        external_id=row.get("external_id") or "",
                        source=row.get("source") or "",
                        title=row.get("title"),
                        citation=row.get("citation"),
                        excerpt=str(row.get("body") or "")[:320],
                        score=round(float(scores[int(idx)]), 4),
                        metadata=row.get("metadata") or {},
                    )
                )
                if len(matches) >= top_k:
                    break
            return RetrievalSearchResponse(matches=matches, backend="local_index" if matches else "empty")
        except Exception:
            return None

    def search(self, query: str, filters: RetrievalFilter | None = None, top_k: int | None = None) -> RetrievalSearchResponse:
        filters = filters or RetrievalFilter()
        top_k = top_k or settings.retrieval_top_k

        try:
            with self._connect() as conn:
                if conn is None:
                    raise RuntimeError("database unavailable")
                query_embedding, _backend = encode_texts([query])
                query_vec = np.asarray(query_embedding[0], dtype=np.float32)
                where: list[str] = []
                params: list[Any] = [query_vec]
                if filters.jurisdiction:
                    where.append("jurisdiction = %s")
                    params.append(filters.jurisdiction)
                if filters.claim_type:
                    where.append("claim_type = %s")
                    params.append(filters.claim_type)
                if filters.source:
                    where.append("(source = %s OR source LIKE %s)")
                    params.extend([filters.source, f"{filters.source}%"])
                if filters.pi_only:
                    where.append("COALESCE((metadata->>'pi_relevant')::boolean, false) = true")
                where_sql = (" WHERE " + " AND ".join(where)) if where else ""
                # Over-fetch when SOL tokens are present so authority boost can surface exact sections.
                fetch_k = top_k * 8 if _query_sol_tokens(query) else top_k
                sql = f"""
                    SELECT external_id, source, title, citation, body, metadata,
                           1 - (embedding <=> %s) AS score
                    FROM {settings.pgvector_table}
                    {where_sql}
                    ORDER BY embedding <=> %s
                    LIMIT %s
                """
                params.extend([query_vec, fetch_k])
                rows = conn.execute(sql, tuple(params)).fetchall()
                matches = [
                    RetrievalMatch(
                        external_id=row[0],
                        source=row[1],
                        title=row[2],
                        citation=row[3],
                        excerpt=(row[4] or "")[:320],
                        score=round(float(row[6]), 4),
                        metadata=row[5] or {},
                    )
                    for row in rows
                ]
                matches = _rerank_with_authority(matches, query, top_k)
                return RetrievalSearchResponse(matches=matches, backend="pgvector" if matches else "empty")
        except Exception as exc:
            logger.warning("pgvector search failed; trying local/jsonl fallback: %s", exc)
            local = self._search_local_index(query, filters, top_k)
            if local is not None:
                return local
            # Only the primary JSONL — sibling shards can be multi-GB and must not be
            # loaded synchronously on a failed pgvector path.
            documents = _load_jsonl(settings.legal_corpus_jsonl)
            if filters:
                documents = [
                    document
                    for document in documents
                    if (not filters.jurisdiction or document.jurisdiction == filters.jurisdiction)
                    and (not filters.claim_type or document.claim_type == filters.claim_type)
                    and (
                        not filters.source
                        or document.source == filters.source
                        or document.source.startswith(f"{filters.source}")
                    )
                    and (
                        not filters.pi_only
                        or bool(document.metadata.get("pi_relevant"))
                    )
                ]
            return search_jsonl_corpus(query, documents, top_k)

    def _index_statement(self) -> sql.Composed:
        return sql.SQL("""
            INSERT INTO {table}
              (external_id, source, title, citation, jurisdiction, claim_type, body, metadata, embedding, updated_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, NOW())
            ON CONFLICT (external_id) DO UPDATE
            SET source = EXCLUDED.source,
                title = EXCLUDED.title,
                citation = EXCLUDED.citation,
                jurisdiction = EXCLUDED.jurisdiction,
                claim_type = EXCLUDED.claim_type,
                body = EXCLUDED.body,
                metadata = EXCLUDED.metadata,
                embedding = EXCLUDED.embedding,
                updated_at = NOW()
        """).format(table=sql.Identifier(*settings.pgvector_table.split(".")))

    def check_database_index(self) -> None:
        """Check the target write path without running the upsert or loading the model."""
        if not settings.database_url:
            raise RuntimeError("DATABASE_URL is required for pgvector writes")
        with self._connect(connect_timeout=5) as conn:
            conn.execute("SET LOCAL statement_timeout = '5s'")
            if conn.execute("SHOW transaction_read_only").fetchone()[0] == "on":
                raise psycopg.errors.ReadOnlySqlTransaction("pgvector connection is read-only")
            conn.execute(
                sql.SQL("EXPLAIN (COSTS OFF) ") + self._index_statement(),
                (
                    "preflight", "preflight", None, None, None, None, "", "{}",
                    [0.0] * settings.pgvector_embedding_dim,
                ),
            )

    def index_documents(
        self, documents: list[RetrievalDocument], *, require_database: bool = False
    ) -> int:
        if not documents:
            return 0

        if require_database and not settings.database_url:
            raise RuntimeError("DATABASE_URL is required for pgvector writes")

        embeddings, _backend = encode_texts([document.body for document in documents])

        if settings.database_url:
            try:
                with self._connect() as conn:
                    if conn is None:
                        raise RuntimeError("database unavailable")
                    statement = self._index_statement()
                    for document, embedding in zip(documents, embeddings, strict=True):
                        conn.execute(
                            statement,
                            (
                                document.external_id,
                                document.source,
                                document.title,
                                document.citation,
                                document.jurisdiction,
                                document.claim_type,
                                document.body,
                                json.dumps(document.metadata),
                                embedding.tolist(),
                            ),
                        )
                    conn.commit()
                    return len(documents)
            except Exception:
                if require_database:
                    raise

        settings.legal_corpus_jsonl.parent.mkdir(parents=True, exist_ok=True)
        with settings.legal_corpus_jsonl.open("a", encoding="utf-8") as handle:
            for document in documents:
                handle.write(document.model_dump_json())
                handle.write("\n")
        return len(documents)


retrieval_store = RetrievalStore()
