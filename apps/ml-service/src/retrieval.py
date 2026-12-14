from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

import numpy as np
import psycopg
from pgvector.psycopg import register_vector

from .config import settings
from .embeddings import encode_texts
from .schemas import RetrievalDocument, RetrievalFilter, RetrievalMatch, RetrievalSearchResponse
from .service import search_jsonl_corpus

logger = logging.getLogger(__name__)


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

    def _connect(self):
        if not settings.database_url:
            return None
        conn = psycopg.connect(settings.database_url)
        register_vector(conn)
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
                sql = f"""
                    SELECT external_id, source, title, citation, body, metadata,
                           1 - (embedding <=> %s) AS score
                    FROM {settings.pgvector_table}
                    {where_sql}
                    ORDER BY embedding <=> %s
                    LIMIT %s
                """
                params.extend([query_vec, top_k])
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

    def index_documents(self, documents: list[RetrievalDocument]) -> int:
        if not documents:
            return 0

        embeddings, _backend = encode_texts([document.body for document in documents])

        if settings.database_url:
            try:
                with self._connect() as conn:
                    if conn is None:
                        raise RuntimeError("database unavailable")
                    for document, embedding in zip(documents, embeddings, strict=True):
                        conn.execute(
                            f"""
                            INSERT INTO {settings.pgvector_table}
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
                            """,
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
                pass

        settings.legal_corpus_jsonl.parent.mkdir(parents=True, exist_ok=True)
        with settings.legal_corpus_jsonl.open("a", encoding="utf-8") as handle:
            for document in documents:
                handle.write(document.model_dump_json())
                handle.write("\n")
        return len(documents)


retrieval_store = RetrievalStore()
