#!/usr/bin/env python3
"""Ingest California Leginfo statutes into the Legal Knowledge Engine corpus.

Default: **every active section** of every CA code (full corpus). PI relevance
is tagged on each chunk so attorneys can filter with pi_only=true later.

Examples:
  # Full CA codes (~162k sections) — collect everything
  python pipelines/ingest_ca_leginfo_statutes.py --download --all-sections

  # Curated PI seed only (fast path / smoke)
  python pipelines/ingest_ca_leginfo_statutes.py --local-zip ./pubinfo_2025.zip --seed-only

  # JSONL without embeddings
  python pipelines/ingest_ca_leginfo_statutes.py --local-zip ./pubinfo_2025.zip --all-sections --jsonl-only
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.config import settings  # noqa: E402
from src.legal_knowledge.leginfo import (  # noqa: E402
    ALL_CA_CODES,
    download_session_zip,
    iter_sections_from_zip,
    sections_to_documents,
    session_zip_url,
)
from src.legal_knowledge.pi_seed import seed_section_keys  # noqa: E402
from src.legal_knowledge.provenance import (  # noqa: E402
    build_manifest,
    default_manifest_path,
    record_ingestion_complete,
    record_ingestion_start,
    write_manifest,
)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Ingest CA Leginfo statutes (full corpus + PI tags) into retrieval."
    )
    parser.add_argument("--local-zip", type=Path, help="Path to an already-downloaded pubinfo_YYYY.zip")
    parser.add_argument("--download", action="store_true", help="Download the current session zip (~1GB)")
    parser.add_argument(
        "--codes",
        default="ALL",
        help="Comma-separated Leginfo law codes, or ALL for every CA code (default: ALL)",
    )
    parser.add_argument(
        "--seed-only",
        action="store_true",
        help="Only curated CA PI seed sections (overrides full-corpus default)",
    )
    parser.add_argument(
        "--all-sections",
        action="store_true",
        default=True,
        help="Index every active section in the selected codes (default)",
    )
    parser.add_argument(
        "--jsonl-only",
        action="store_true",
        help="Append chunks to LEGAL_CORPUS_JSONL without embeddings / pgvector",
    )
    parser.add_argument(
        "--pi-only-index",
        action="store_true",
        help="Drop non-PI chunks at index time (prefer storing full corpus + filter later)",
    )
    parser.add_argument("--limit", type=int, default=0, help="Optional max sections (0 = no limit)")
    args = parser.parse_args()

    if args.seed_only:
        args.all_sections = False

    if args.codes.strip().upper() == "ALL":
        codes = sorted(ALL_CA_CODES.keys())
    else:
        codes = [c.strip().upper() for c in args.codes.split(",") if c.strip()]
    if not codes:
        raise SystemExit("At least one --codes value is required")

    if args.local_zip:
        zip_path = args.local_zip
        if not zip_path.exists():
            raise SystemExit(f"Zip not found: {zip_path}")
        download_meta = {
            "url": session_zip_url(),
            "path": str(zip_path),
            "sha256": "",
            "retrieved_at": "",
        }
    elif args.download:
        zip_path = settings.legal_corpus_cache_dir / Path(session_zip_url()).name
        print(f"Downloading {session_zip_url()} → {zip_path}")
        download_meta = download_session_zip(zip_path)
        print(f"Downloaded sha256={download_meta['sha256'][:16]}…")
    else:
        raise SystemExit("Pass --local-zip PATH or --download")

    source_version = zip_path.name
    mode = "seed_only" if args.seed_only else "all_sections"
    ingest_id = record_ingestion_start(
        source_url=download_meta.get("url"),
        source_version=source_version,
        content_sha256=download_meta.get("sha256") or None,
        codes=codes,
        metadata={"mode": mode, "zip_path": str(zip_path), "collect": "full_corpus_pi_filter"},
    )

    section_keys = seed_section_keys() if args.seed_only else None
    sections = []
    for section in iter_sections_from_zip(zip_path, codes=set(codes), section_keys=section_keys):
        sections.append(section)
        if args.limit and len(sections) >= args.limit:
            break

    documents = sections_to_documents(
        sections,
        ingest_id=ingest_id,
        source_version=source_version,
        retrieved_at=download_meta.get("retrieved_at") or None,
    )
    if args.pi_only_index:
        documents = [d for d in documents if d.metadata.get("pi_relevant")]

    if args.jsonl_only:
        settings.legal_corpus_jsonl.parent.mkdir(parents=True, exist_ok=True)
        # Fresh full-corpus runs replace the prior Leginfo JSONL rather than
        # appending duplicate chunks from repeated collects.
        with settings.legal_corpus_jsonl.open("w", encoding="utf-8") as handle:
            for document in documents:
                handle.write(document.model_dump_json())
                handle.write("\n")
        indexed = len(documents)
    else:
        from src.retrieval import retrieval_store  # heavy deps; only when embedding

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
        section_count=len(sections),
        chunk_count=indexed,
        status="completed",
        metadata={"jsonl_only": args.jsonl_only, "pi_only_index": args.pi_only_index, "mode": mode},
    )
    write_manifest(
        default_manifest_path(),
        build_manifest(
            ingest_id=ingest_id,
            source_url=download_meta.get("url"),
            source_version=source_version,
            content_sha256=download_meta.get("sha256") or None,
            codes=codes,
            section_count=len(sections),
            chunk_count=indexed,
            status="completed",
            extra={"seed_only": args.seed_only, "zip_path": str(zip_path), "mode": mode},
        ),
    )

    pi_chunks = sum(1 for d in documents if d.metadata.get("pi_relevant"))
    print(
        f"Indexed {indexed} chunks from {len(sections)} sections "
        f"(codes={len(codes)}, mode={mode}, pi_tagged_chunks={pi_chunks}, ingest_id={ingest_id})"
    )
    print(f"Manifest: {default_manifest_path()}")
    print("Filter later with RetrievalFilter(pi_only=True, jurisdiction='CA').")


if __name__ == "__main__":
    main()
