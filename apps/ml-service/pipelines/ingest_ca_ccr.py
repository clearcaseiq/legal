#!/usr/bin/env python3
"""Ingest California Code of Regulations (LDH US/CA-AdminCode equivalent).

OAL has no public bulk XML/JSON dump. Paths:

  # Curated PI citation seed (ships offline; no scrape)
  python pipelines/ingest_ca_ccr.py --seed --jsonl-only --replace

  # Full / partial CCR JSONL from LDH collector or third-party export
  python pipelines/ingest_ca_ccr.py --input ./artifacts/ldh/US-CA-AdminCode.jsonl --jsonl-only

Do not crawl Westlaw/Barclays HTML without counsel review.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.config import settings  # noqa: E402
from src.legal_knowledge.ccr import (  # noqa: E402
    SOURCE_ID,
    iter_seed_documents,
    normalize_ccr_record,
    record_to_documents,
)
from src.legal_knowledge.provenance import (  # noqa: E402
    build_manifest,
    record_ingestion_complete,
    record_ingestion_start,
    write_manifest,
)


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest CA CCR into legal corpus")
    parser.add_argument("--seed", action="store_true", help="Write curated PI CCR citation seed")
    parser.add_argument("--input", type=Path, help="CCR / LDH JSONL export")
    parser.add_argument("--jsonl-only", action="store_true")
    parser.add_argument("--replace", action="store_true")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Default: artifacts/corpus/ca_ccr.jsonl",
    )
    args = parser.parse_args()

    if not args.seed and not args.input:
        raise SystemExit("Provide --seed and/or --input JSONL")

    out = args.output or (settings.legal_corpus_cache_dir / "ca_ccr.jsonl")
    out.parent.mkdir(parents=True, exist_ok=True)

    ingest_id = record_ingestion_start(
        source_url="https://oal.ca.gov/publications/ccr/",
        source_version="ca_ccr_seed_or_jsonl",
        content_sha256=None,
        codes=["CA-CCR"],
        metadata={
            "provider": "ca_ccr",
            "ldh_equivalent": "US/CA-AdminCode",
            "seed": args.seed,
            "input": str(args.input) if args.input else None,
        },
    )

    if args.replace and out.exists():
        out.unlink()

    sections = 0
    chunks = 0
    pi_chunks = 0

    with out.open("a" if not args.replace else "w", encoding="utf-8") as handle:
        if args.seed:
            for document in iter_seed_documents(ingest_id=ingest_id):
                handle.write(document.model_dump_json())
                handle.write("\n")
                sections += 1
                chunks += 1
                if document.metadata.get("pi_relevant"):
                    pi_chunks += 1

        if args.input:
            if not args.input.exists():
                raise SystemExit(f"Input not found: {args.input}")
            with args.input.open("r", encoding="utf-8") as src:
                for line in src:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        raw = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    normalized = normalize_ccr_record(raw)
                    if not normalized:
                        continue
                    docs = record_to_documents(normalized, ingest_id=ingest_id)
                    for document in docs:
                        handle.write(document.model_dump_json())
                        handle.write("\n")
                        chunks += 1
                        if document.metadata.get("pi_relevant"):
                            pi_chunks += 1
                    sections += 1
                    if args.limit and sections >= args.limit:
                        break

    record_ingestion_complete(
        ingest_id,
        section_count=sections,
        chunk_count=chunks,
        status="completed",
        metadata={"pi_chunks": pi_chunks, "source": SOURCE_ID},
    )
    write_manifest(
        settings.legal_corpus_cache_dir / "ca_ccr_manifest.json",
        build_manifest(
            ingest_id=ingest_id,
            source_url="https://oal.ca.gov/publications/ccr/",
            source_version="ca_ccr_seed_or_jsonl",
            content_sha256=None,
            codes=["CA-CCR"],
            section_count=sections,
            chunk_count=chunks,
            status="completed",
            extra={"pi_chunks": pi_chunks, "output": str(out)},
        ),
    )
    print(f"Done: sections={sections} chunks={chunks} pi_chunks={pi_chunks} → {out}", flush=True)


if __name__ == "__main__":
    main()
