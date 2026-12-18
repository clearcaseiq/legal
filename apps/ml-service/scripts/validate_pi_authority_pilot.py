#!/usr/bin/env python3
"""Build/evaluate a bounded statutory-authority pilot, then optionally load QA."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from itertools import islice
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

MODEL = "BAAI/bge-large-en-v1.5"
DIM = 1024
TOP_K = 5
QA_HOST = re.compile(r"clearcaseiq-qa\.[a-z0-9]+\.[a-z0-9-]+\.rds\.amazonaws\.com")
QA_TABLE = "legal_pi_authority_pilot_v1"

# Select broad statutory groups, not the citations in the eval answer key.
# Include neighboring provisions and closely related topics as distractors.
SCOPE = {
    "CA": [
        ("CCP", r"3(?:3[5-9]|[45]\d|6[0-6])(?:\.\d+)?", "limitations"),
        ("CCP", r"377\.(?:[1-6]\d)", "wrongful_death"),
        ("CIV", r"17(?:0[89]|1[0-9])(?:\.\d+)?", "negligence"),
        ("VEH", r"217[01]\d(?:\.\d+)?", "auto"),
    ],
    "FL": [
        ("fla-stat", r"95\.\d+", "limitations"),
        ("fla-stat", r"316\.08\d+", "auto"),
        ("fla-stat", r"766\.1[01]\d+", "medical_malpractice"),
        ("fla-stat", r"768\.0[7-9]\d*", "premises"),
        ("fla-stat", r"768\.(?:1[6-9]|2\d)", "wrongful_death"),
    ],
    "NY": [
        ("Civil Practice Law & Rules", r"21[0-8](?:-[A-Z]+)?", "limitations"),
        ("Estates, Powers & Trusts Law", r"5-4\.\d+", "wrongful_death"),
        ("Vehicle & Traffic Law", r"38\d(?:-[A-Z]+)?", "auto"),
    ],
    "DC": [
        ("dc-code", r"12-30\d+(?:\.\d+)?", "limitations"),
        ("dc-code", r"16-27\d+(?:\.\d+)?", "wrongful_death"),
    ],
}


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def section_scope(row):
    for code, pattern, topic in SCOPE.get(row["jurisdiction"], ()):
        if row["code"] == code and re.fullmatch(pattern, row["section"], re.I):
            return topic
    return None


def choose_chunks(directory):
    from src.legal_knowledge.leginfo import chunk_text

    documents = []
    seen = set()
    files = {}
    for jurisdiction in sorted(SCOPE):
        name = f"statutes-{jurisdiction.lower()}"
        manifest = json.loads((directory / f"{name}.manifest.json").read_text(encoding="utf-8"))
        path = directory / f"{name}.jsonl"
        count = len(documents)
        digest = hashlib.sha256()
        with path.open("rb") as handle:
            for line in handle:
                digest.update(line)
                row = json.loads(line.decode("utf-8"))
                if row["jurisdiction"] != jurisdiction or row["kind"] != "statute":
                    raise ValueError(f"{name} contains a record outside its scope")
                topic = section_scope(row)
                if not topic or not row["source_url"] or not row["citation"] or row["id"] in seen:
                    continue
                if sha256(row["text"].encode("utf-8")) != row["text_sha256"]:
                    raise ValueError(f"Text checksum failed for {row['citation']}")
                seen.add(row["id"])
                # Bound the pilot to the first two chunks per section. The full
                # sections stay in the separately verified collection shards.
                for index, chunk in enumerate(islice(chunk_text(row["text"]), 2)):
                    documents.append({
                        "external_id": f"{QA_TABLE}:{row['id']}:{index}",
                        "source": QA_TABLE, "jurisdiction": jurisdiction,
                        "claim_type": "personal_injury", "citation": row["citation"],
                        "title": row["title"] or row["citation"], "body": chunk,
                        "metadata": {
                            "pi_relevant": True, "pi_tags": sorted(set([topic, *row["pi_tags"]])),
                            "snapshot_pi_relevant": row["pi_relevant"],
                            "pilot_topic": topic, "doc_type": "legislation",
                            "canonical_url": row["source_url"], "license": row.get("license"),
                            "source_date": row.get("source_date"), "snapshot_sha256": manifest["sha256"],
                            "section_text_sha256": row["text_sha256"], "chunk_index": index,
                        },
                    })
        if digest.hexdigest() != manifest["sha256"]:
            raise ValueError(f"Artifact checksum failed for {name}")
        if len(documents) == count:
            raise ValueError(f"No pilot sections from {name}")
        files[name] = manifest["sha256"]
    return documents, files


def assess(case, candidates):
    cites = list(dict.fromkeys(row["citation"] for row in candidates))
    expected = set(case["expected"])
    unrelated = set(case.get("unrelated", ()))
    right_jurisdiction = all(row["jurisdiction"] == case["jurisdiction"] for row in candidates)
    tagged = all(row["metadata"]["pi_relevant"] for row in candidates)
    right_topic = all(row["metadata"].get("pilot_topic") == case["topic"] for row in candidates)
    return {
        "id": case["id"], "passed": bool(expected.intersection(cites)) and right_jurisdiction
        and tagged and right_topic and not bool(unrelated.intersection(cites)),
        "citations": cites, "jurisdiction_ok": right_jurisdiction, "pi_filter_ok": tagged,
        "topic_filter_ok": right_topic,
    }


def evaluate(cases, nearest):
    return [assess(case, nearest(case, index)) for index, case in enumerate(cases)]


def local_nearest(documents, vectors, query_vectors):
    def nearest(case, index):
        # `encode_texts` has normalized both matrices; dot product is cosine similarity.
        score = vectors @ query_vectors[index]
        rows = [i for i, d in enumerate(documents) if d["jurisdiction"] == case["jurisdiction"]
                and d["metadata"]["pi_relevant"] and d["metadata"]["pilot_topic"] == case["topic"]]
        order = sorted(rows, key=lambda i: (-float(score[i]), documents[i]["external_id"]))
        return [documents[i] for i in order[:TOP_K]]
    return nearest


def validate_vectors(vectors, count):
    if vectors.dtype != np.float32 or vectors.shape != (count, DIM) or not np.isfinite(vectors).all():
        raise ValueError("Invalid BGE matrix shape, dtype, or values")
    if not np.allclose(np.linalg.norm(vectors, axis=1), 1.0, atol=1e-4):
        raise ValueError("BGE vectors should be unit-normalized")


def embed(documents, cases):
    from src.config import settings
    from src.embeddings import encode_texts

    if settings.embedding_model_name != MODEL or settings.pgvector_embedding_dim != DIM:
        raise ValueError(f"Expected {MODEL} with {DIM} dimensions")
    vectors = []
    for offset in range(0, len(documents), 16):
        values, backend = encode_texts([d["body"] for d in documents[offset:offset + 16]])
        if backend != "sentence_transformers":
            raise ValueError("Real BGE embeddings required; refusing hash fallback")
        vectors.append(values)
        if offset % 64 == 0:
            print(f"Embedded {offset + len(values)}/{len(documents)} chunks", flush=True)
    vectors = np.concatenate(vectors)
    query_vectors, backend = encode_texts([case["query"] for case in cases])
    if backend != "sentence_transformers":
        raise ValueError("Real BGE query embeddings required")
    return vectors, query_vectors


def read_vectors(bundle, payload):
    data = bundle / "vectors.npz"
    if sha256(data.read_bytes()) != payload["vectors_sha256"]:
        raise ValueError("Vector file checksum mismatch")
    with np.load(data, allow_pickle=False) as arrays:
        return arrays["docs"], arrays["queries"]


def build(coverage, gold, bundle, *, reuse=False):
    cases = json.loads(gold.read_text(encoding="utf-8"))
    documents, files = choose_chunks(coverage)
    print(f"Verified {len(files)} statute shards; evaluating {len(documents)} chunks.", flush=True)
    if reuse:
        previous = json.loads((bundle / "pilot.json").read_text(encoding="utf-8"))
        if (previous["model"] != MODEL
                or [(d["external_id"], d["body"]) for d in previous["documents"]]
                != [(d["external_id"], d["body"]) for d in documents]
                or [c["query"] for c in previous["cases"]] != [c["query"] for c in cases]):
            raise ValueError("Document or query text changed; rebuild embeddings instead")
        vectors, query_vectors = read_vectors(bundle, previous)
    else:
        vectors, query_vectors = embed(documents, cases)
    validate_vectors(vectors, len(documents))
    validate_vectors(query_vectors, len(cases))
    results = evaluate(cases, local_nearest(documents, vectors, query_vectors))
    bundle.mkdir(parents=True, exist_ok=True)
    if not reuse:
        np.savez_compressed(bundle / "vectors.npz", docs=vectors, queries=query_vectors)
    payload = {
        "model": MODEL, "top_k": TOP_K, "source_artifacts": files, "cases": cases,
        "documents": documents, "local_results": results,
        "vectors_sha256": sha256((bundle / "vectors.npz").read_bytes()),
    }
    (bundle / "pilot.json").write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print_results(results)
    return all(r["passed"] for r in results)


def print_results(results):
    for row in results:
        print(f"{'PASS' if row['passed'] else 'FAIL'} {row['id']}: {row['citations']}", flush=True)
    print(f"{sum(r['passed'] for r in results)}/{len(results)} checks passed (top {TOP_K} chunks)", flush=True)


def qa_url(env_file):
    match = re.search(r"^\s*DATABASE_URL\s*=\s*(.+?)\s*$", env_file.read_text(encoding="utf-8-sig"), re.M)
    if not match:
        raise ValueError("DATABASE_URL is missing from the QA env file")
    url = match[1].strip("'\"")
    parts = urlsplit(url)
    options = parse_qs(parts.query, keep_blank_values=True, strict_parsing=True)
    if (parts.scheme not in {"postgres", "postgresql"} or not QA_HOST.fullmatch(parts.hostname or "")
            or any(key not in {"sslmode", "hostaddr"} for key in options)
            or options.get("hostaddr", ["127.0.0.1"]) != ["127.0.0.1"]
            or options.get("sslmode") not in (["require"], ["verify-ca"], ["verify-full"])):
        raise ValueError("Expected the QA RDS hostname and a TLS connection, optionally through a local tunnel")
    return url


def verify_pgvector(bundle, database_url, *, temporary):
    import psycopg
    from pgvector.psycopg import register_vector
    from psycopg import sql
    from psycopg.types.json import Jsonb

    payload = json.loads((bundle / "pilot.json").read_text(encoding="utf-8"))
    if payload["model"] != MODEL or payload["top_k"] != TOP_K:
        raise ValueError("Unexpected pilot model or evaluation settings")
    vectors, query_vectors = read_vectors(bundle, payload)
    cases, documents = payload["cases"], payload["documents"]
    validate_vectors(vectors, len(documents))
    validate_vectors(query_vectors, len(cases))
    if not cases or not documents or not all(
        r["passed"] for r in evaluate(cases, local_nearest(documents, vectors, query_vectors))
    ):
        raise ValueError("Local pilot gate did not pass; no database changes attempted")

    target = "Local" if temporary else "QA"
    try:
        with psycopg.connect(database_url, connect_timeout=6) as conn:
            register_vector(conn)
            conn.execute("SET LOCAL statement_timeout = '30s'")
            # Dedicated test table; the QA app's live legal_document_chunks is untouched.
            conn.execute(sql.SQL("""
                CREATE {} TABLE IF NOT EXISTS legal_pi_authority_pilot_v1 (
                    external_id text PRIMARY KEY, source text NOT NULL, title text,
                    citation text NOT NULL, jurisdiction text NOT NULL, claim_type text NOT NULL,
                    body text NOT NULL, metadata jsonb NOT NULL, embedding vector(1024) NOT NULL
                ) {}
            """).format(sql.SQL("TEMP" if temporary else ""),
                        sql.SQL("ON COMMIT DROP" if temporary else "")))
            with conn.cursor() as cur:
                cur.executemany("""
                    INSERT INTO legal_pi_authority_pilot_v1
                    (external_id, source, title, citation, jurisdiction, claim_type, body, metadata, embedding)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (external_id) DO NOTHING
                """, [
                    (d["external_id"], d["source"], d["title"], d["citation"], d["jurisdiction"],
                     d["claim_type"], d["body"], Jsonb(d["metadata"]), v)
                    for d, v in zip(documents, vectors, strict=True)
                ])
            ids = {row[0] for row in conn.execute("SELECT external_id FROM legal_pi_authority_pilot_v1")}
            if ids != {d["external_id"] for d in documents}:
                raise ValueError("Existing pilot has different document IDs; no changes committed")

            def nearest(case, index):
                rows = conn.execute("""
                    SELECT citation, jurisdiction, metadata FROM legal_pi_authority_pilot_v1
                    WHERE jurisdiction = %s AND claim_type = 'personal_injury'
                      AND metadata->'pi_relevant' = 'true'::jsonb
                      AND metadata->>'pilot_topic' = %s
                    ORDER BY embedding <=> %s, external_id LIMIT %s
                """, (case["jurisdiction"], case["topic"], query_vectors[index], TOP_K))
                return [dict(zip(("citation", "jurisdiction", "metadata"), row, strict=True)) for row in rows]

            results = evaluate(cases, nearest)
            print_results(results)
            if not all(r["passed"] for r in results):
                raise ValueError(f"{target} pgvector gate failed; pilot transaction rolled back")
    except psycopg.Error as exc:
        raise SystemExit(f"{target} pgvector pilot failed ({type(exc).__name__}); check DB access.") from None
    msg = "in a temporary table" if temporary else f"and committed to {QA_TABLE}"
    print(f"{target} pgvector verified {len(documents)} chunks {msg}.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--coverage", type=Path, default=ROOT / "artifacts" / "statute-coverage")
    parser.add_argument("--gold", type=Path, default=ROOT / "evals" / "pi_authority_gold.json")
    parser.add_argument("--bundle", type=Path, default=ROOT / "artifacts" / "pi-authority-pilot")
    target = parser.add_mutually_exclusive_group()
    target.add_argument("--qa-env", type=Path, help="Apply a passing bundle to the isolated QA table")
    target.add_argument("--verify-local-db", action="store_true", help="Test against temporary local pgvector")
    target.add_argument("--reuse-vectors", action="store_true", help="Re-evaluate unchanged texts without embedding")
    args = parser.parse_args()
    if args.qa_env:
        verify_pgvector(args.bundle, qa_url(args.qa_env), temporary=False)
        return
    if args.verify_local_db:
        from src.config import settings

        url = settings.database_url or ""
        parts = urlsplit(url)
        if (parts.scheme not in {"postgres", "postgresql"} or parts.hostname not in {"localhost", "127.0.0.1", "::1"}
                or set(parse_qs(parts.query, keep_blank_values=True)) - {"sslmode"}):
            raise SystemExit("Local DB verification expects a loopback DATABASE_URL")
        verify_pgvector(args.bundle, url, temporary=True)
        return
    if not build(args.coverage, args.gold, args.bundle, reuse=args.reuse_vectors):
        raise SystemExit("Local relevance gate failed; do not load this pilot into QA")


if __name__ == "__main__":
    main()
