#!/usr/bin/env python3
"""Ingest California WCAB decisions (LDH US/CA-WCAB equivalent).

Public DIR listings — en banc, significant panel, and ordinary panel decisions.

Examples:
  # Precedential series + first 500 panel decisions (index/summary text)
  python pipelines/ingest_ca_wcab.py --jsonl-only --replace --panel-limit 500

  # All series, index text only (no PDF)
  python pipelines/ingest_ca_wcab.py --jsonl-only --replace

  # Sample smoke
  python pipelines/ingest_ca_wcab.py --jsonl-only --limit 30 --series en_banc,significant_panel
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.config import settings  # noqa: E402
from src.legal_knowledge.provenance import (  # noqa: E402
    build_manifest,
    record_ingestion_complete,
    record_ingestion_start,
    write_manifest,
)
from src.legal_knowledge.wcab import SOURCE_ID, decision_to_documents, iter_wcab_decisions  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest CA WCAB decisions")
    parser.add_argument("--jsonl-only", action="store_true")
    parser.add_argument("--replace", action="store_true")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument(
        "--panel-limit",
        type=int,
        default=0,
        help="Cap ordinary panel decisions only (0 = all). En banc/SPD always full.",
    )
    parser.add_argument(
        "--series",
        type=str,
        default="en_banc,significant_panel,panel",
        help="Comma-separated: en_banc,significant_panel,panel",
    )
    parser.add_argument("--fetch-pdf", action="store_true", help="Download PDFs (needs pypdf)")
    parser.add_argument("--output", type=Path, default=None)
    args = parser.parse_args()

    series = tuple(s.strip() for s in args.series.split(",") if s.strip())
    out = args.output or (settings.legal_corpus_cache_dir / "ca_wcab.jsonl")
    out.parent.mkdir(parents=True, exist_ok=True)

    ingest_id = record_ingestion_start(
        source_url="https://www.dir.ca.gov/wcab/",
        source_version="ca_dir_wcab_listings",
        content_sha256=None,
        codes=["CA-WCAB"],
        metadata={
            "provider": "ca_dir_wcab",
            "ldh_equivalent": "US/CA-WCAB",
            "series": list(series),
            "fetch_pdf": args.fetch_pdf,
            "panel_limit": args.panel_limit,
        },
    )

    if args.replace and out.exists():
        out.unlink()

    decisions = 0
    chunks = 0
    pi_chunks = 0
    by_series: dict[str, int] = {}

    with out.open("a" if not args.replace else "w", encoding="utf-8") as handle:
        for decision in iter_wcab_decisions(
            series=series,
            limit=args.limit,
            fetch_pdf=args.fetch_pdf,
            panel_limit=args.panel_limit,
        ):
            docs = decision_to_documents(decision, ingest_id=ingest_id)
            for document in docs:
                handle.write(document.model_dump_json())
                handle.write("\n")
                chunks += 1
                if document.metadata.get("pi_relevant"):
                    pi_chunks += 1
            decisions += 1
            by_series[decision.series] = by_series.get(decision.series, 0) + 1
            if decisions % 100 == 0:
                print(
                    f"  … decisions={decisions} chunks={chunks} by_series={by_series}",
                    flush=True,
                )

    record_ingestion_complete(
        ingest_id,
        section_count=decisions,
        chunk_count=chunks,
        status="completed",
        metadata={"pi_chunks": pi_chunks, "by_series": by_series, "source": SOURCE_ID},
    )
    write_manifest(
        settings.legal_corpus_cache_dir / "ca_wcab_manifest.json",
        build_manifest(
            ingest_id=ingest_id,
            source_url="https://www.dir.ca.gov/wcab/",
            source_version="ca_dir_wcab_listings",
            content_sha256=None,
            codes=["CA-WCAB"],
            section_count=decisions,
            chunk_count=chunks,
            status="completed",
            extra={"pi_chunks": pi_chunks, "by_series": by_series, "output": str(out)},
        ),
    )
    print(
        f"Done: decisions={decisions} chunks={chunks} pi_chunks={pi_chunks} "
        f"by_series={by_series} → {out}",
        flush=True,
    )


if __name__ == "__main__":
    main()
