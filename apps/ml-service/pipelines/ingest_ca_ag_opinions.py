#!/usr/bin/env python3
"""Ingest California AG formal opinions (LDH US/CA-AGOpinions equivalent).

Public source: https://oag.ca.gov/opinions/yearly-index

Examples:
  # Recent years, index text only (fast; no pypdf needed)
  python pipelines/ingest_ca_ag_opinions.py --jsonl-only --years 2024,2025,2026 --no-pdf

  # Sample of 25 with PDF text when pypdf is installed
  python pipelines/ingest_ca_ag_opinions.py --jsonl-only --limit 25

  # Full corpus (1976–present) — slow; rate-limited
  python pipelines/ingest_ca_ag_opinions.py --jsonl-only --replace
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.config import settings  # noqa: E402
from src.legal_knowledge.ag_opinions import (  # noqa: E402
    SOURCE_ID,
    iter_ag_opinions,
    opinion_to_documents,
)
from src.legal_knowledge.provenance import (  # noqa: E402
    build_manifest,
    record_ingestion_complete,
    record_ingestion_start,
    write_manifest,
)


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest CA AG opinions into legal corpus")
    parser.add_argument("--jsonl-only", action="store_true", help="Write JSONL only (no pgvector)")
    parser.add_argument("--replace", action="store_true", help="Overwrite output JSONL")
    parser.add_argument("--limit", type=int, default=0, help="Max opinions (0 = all)")
    parser.add_argument(
        "--years",
        type=str,
        default="",
        help="Comma-separated years (default: 1976–current)",
    )
    parser.add_argument("--no-pdf", action="store_true", help="Skip PDF download; use index Q&A")
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Output JSONL (default: artifacts/corpus/ca_ag_opinions.jsonl)",
    )
    args = parser.parse_args()

    years = [int(y.strip()) for y in args.years.split(",") if y.strip()] or None
    out = args.output or (settings.legal_corpus_cache_dir / "ca_ag_opinions.jsonl")
    out.parent.mkdir(parents=True, exist_ok=True)

    ingest_id = record_ingestion_start(
        source_url="https://oag.ca.gov/opinions/yearly-index",
        source_version="ca_oag_yearly_index",
        content_sha256=None,
        codes=["CA-AGOpinions"],
        metadata={
            "provider": "ca_oag",
            "ldh_equivalent": "US/CA-AGOpinions",
            "years": years,
            "fetch_pdf": not args.no_pdf,
        },
    )

    if args.replace and out.exists():
        out.unlink()

    opinions = 0
    chunks = 0
    pi_chunks = 0

    with out.open("a" if not args.replace else "w", encoding="utf-8") as handle:
        for opinion in iter_ag_opinions(
            years=years,
            limit=args.limit,
            fetch_pdf=not args.no_pdf,
        ):
            docs = opinion_to_documents(opinion, ingest_id=ingest_id)
            for document in docs:
                handle.write(document.model_dump_json())
                handle.write("\n")
                chunks += 1
                if document.metadata.get("pi_relevant"):
                    pi_chunks += 1
            opinions += 1
            if opinions % 25 == 0:
                print(f"  … opinions={opinions} chunks={chunks} pi_chunks={pi_chunks}", flush=True)

    record_ingestion_complete(
        ingest_id,
        section_count=opinions,
        chunk_count=chunks,
        status="completed",
        metadata={"pi_chunks": pi_chunks, "source": SOURCE_ID},
    )
    write_manifest(
        settings.legal_corpus_cache_dir / "ca_ag_opinions_manifest.json",
        build_manifest(
            ingest_id=ingest_id,
            source_url="https://oag.ca.gov/opinions/yearly-index",
            source_version="ca_oag_yearly_index",
            content_sha256=None,
            codes=["CA-AGOpinions"],
            section_count=opinions,
            chunk_count=chunks,
            status="completed",
            extra={"pi_chunks": pi_chunks, "output": str(out)},
        ),
    )
    print(
        f"Done: opinions={opinions} chunks={chunks} pi_chunks={pi_chunks} → {out}",
        flush=True,
    )

    if not args.jsonl_only:
        print(
            "Note: pass --jsonl-only for file-only; use embed_corpus_jsonl.py to load pgvector.",
            flush=True,
        )


if __name__ == "__main__":
    main()
