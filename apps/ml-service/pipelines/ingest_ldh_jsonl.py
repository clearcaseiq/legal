#!/usr/bin/env python3
"""Ingest Legal Data Hunter JSONL exports into ClearCaseIQ retrieval.

Run LDH collectors out-of-process (AGPL), then point this at their JSONL:

  # After cloning worldwidelaw/legal-sources and running US/CA-Legislation:
  python pipelines/ingest_ldh_jsonl.py --input ./artifacts/ldh/US-CA-Legislation.jsonl

Each line must be an LDH normalized document (_id, _source, _type, title, text, ...).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.config import settings  # noqa: E402
from src.legal_knowledge.ldh import CA_LDH_SOURCES, iter_ldh_jsonl, ldh_to_documents  # noqa: E402
from src.legal_knowledge.provenance import (  # noqa: E402
    build_manifest,
    default_manifest_path,
    record_ingestion_complete,
    record_ingestion_start,
    write_manifest,
)
from src.retrieval import retrieval_store  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest LDH JSONL into legal_document_chunks")
    parser.add_argument("--input", type=Path, required=True, help="Path to LDH JSONL export")
    parser.add_argument(
        "--pi-only-index",
        action="store_true",
        help="Only index chunks tagged pi_relevant (still prefer storing full corpus)",
    )
    parser.add_argument("--jsonl-only", action="store_true", help="Append to LEGAL_CORPUS_JSONL only")
    parser.add_argument("--limit", type=int, default=0, help="Max source documents (0 = all)")
    parser.add_argument(
        "--expect-ca",
        action="store_true",
        help=f"Warn if sources are outside known CA LDH set ({', '.join(CA_LDH_SOURCES[:3])}…)",
    )
    args = parser.parse_args()

    if not args.input.exists():
        raise SystemExit(f"Input not found: {args.input}")

    docs = []
    for doc in iter_ldh_jsonl(args.input):
        if args.expect_ca and doc.source not in CA_LDH_SOURCES and not doc.source.startswith("US/CA"):
            print(f"warn: unexpected source for --expect-ca: {doc.source}")
        docs.append(doc)
        if args.limit and len(docs) >= args.limit:
            break

    ingest_id = record_ingestion_start(
        source_url="https://legaldatahunter.com",
        source_version=args.input.name,
        content_sha256=None,
        codes=sorted({d.source for d in docs}),
        metadata={"provider": "legal_data_hunter", "input": str(args.input)},
    )

    documents = ldh_to_documents(docs, ingest_id=ingest_id)
    if args.pi_only_index:
        documents = [d for d in documents if d.metadata.get("pi_relevant")]

    if args.jsonl_only:
        settings.legal_corpus_jsonl.parent.mkdir(parents=True, exist_ok=True)
        with settings.legal_corpus_jsonl.open("a", encoding="utf-8") as handle:
            for document in documents:
                handle.write(document.model_dump_json())
                handle.write("\n")
        indexed = len(documents)
    else:
        indexed = 0
        batch = []
        for document in documents:
            batch.append(document)
            if len(batch) >= 32:
                indexed += retrieval_store.index_documents(batch)
                batch.clear()
        if batch:
            indexed += retrieval_store.index_documents(batch)

    record_ingestion_complete(
        ingest_id,
        section_count=len(docs),
        chunk_count=indexed,
        status="completed",
        metadata={"pi_only_index": args.pi_only_index},
    )
    manifest_path = settings.legal_corpus_cache_dir / "ldh_ingest_manifest.json"
    write_manifest(
        manifest_path,
        build_manifest(
            ingest_id=ingest_id,
            source_url="https://legaldatahunter.com",
            source_version=args.input.name,
            content_sha256=None,
            codes=sorted({d.source for d in docs}),
            section_count=len(docs),
            chunk_count=indexed,
            status="completed",
            extra={"input": str(args.input), "pi_only_index": args.pi_only_index},
        ),
    )
    print(f"Indexed {indexed} chunks from {len(docs)} LDH documents → {manifest_path}")
    print(f"(also see {default_manifest_path()} for Leginfo runs)")


if __name__ == "__main__":
    main()
