#!/usr/bin/env python3
"""Ingest NY/TX/FL (+ optional US Code) statutes from docketx/us-statutes.

  python pipelines/ingest_state_statutes.py --states ny,tx,fl --pi-only --jsonl-only --replace
  python pipelines/ingest_state_statutes.py --states us --pi-only --jsonl-only --limit 5000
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
from src.legal_knowledge.state_statutes import (  # noqa: E402
    PRIORITY_JURISDICTIONS,
    download_statute_shard,
    iter_statute_rows,
    row_to_documents,
)


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest multi-state statutes")
    parser.add_argument(
        "--states",
        default=",".join(PRIORITY_JURISDICTIONS),
        help="Comma-separated jurisdictions (ny,tx,fl,us,…)",
    )
    parser.add_argument("--jsonl-only", action="store_true")
    parser.add_argument("--replace", action="store_true")
    parser.add_argument("--pi-only", action="store_true")
    parser.add_argument("--limit", type=int, default=0, help="Max sections per state (0=all)")
    parser.add_argument("--output-dir", type=Path, default=None)
    args = parser.parse_args()

    states = [s.strip().lower() for s in args.states.split(",") if s.strip()]
    out_dir = args.output_dir or settings.legal_corpus_cache_dir
    out_dir.mkdir(parents=True, exist_ok=True)

    for jur in states:
        out = out_dir / f"statutes_{jur}.jsonl"
        path = download_statute_shard(jur, settings.legal_corpus_cache_dir)
        ingest_id = record_ingestion_start(
            source_url=f"https://huggingface.co/datasets/docketx/us-statutes/tree/main/data/{jur}",
            source_version="docketx/us-statutes",
            content_sha256=None,
            codes=[jur.upper()],
            metadata={"provider": "docketx_us_statutes", "jurisdiction": jur},
        )
        if args.replace and out.exists():
            out.unlink()

        sections = 0
        chunks = 0
        pi_chunks = 0
        with out.open("a" if not args.replace else "w", encoding="utf-8") as handle:
            for row in iter_statute_rows(path):
                docs = row_to_documents(row, ingest_id=ingest_id)
                if args.pi_only:
                    docs = [d for d in docs if d.metadata.get("pi_relevant")]
                    if not docs:
                        sections += 1
                        if args.limit and sections >= args.limit:
                            break
                        continue
                for document in docs:
                    handle.write(document.model_dump_json())
                    handle.write("\n")
                    chunks += 1
                    if document.metadata.get("pi_relevant"):
                        pi_chunks += 1
                sections += 1
                if sections % 5000 == 0:
                    print(f"  [{jur}] sections={sections} chunks={chunks} pi={pi_chunks}", flush=True)
                if args.limit and sections >= args.limit:
                    break

        record_ingestion_complete(
            ingest_id,
            section_count=sections,
            chunk_count=chunks,
            status="completed",
            metadata={"pi_chunks": pi_chunks, "jurisdiction": jur},
        )
        write_manifest(
            out_dir / f"statutes_{jur}_manifest.json",
            build_manifest(
                ingest_id=ingest_id,
                source_url=f"https://huggingface.co/datasets/docketx/us-statutes",
                source_version="docketx/us-statutes",
                content_sha256=None,
                codes=[jur.upper()],
                section_count=sections,
                chunk_count=chunks,
                status="completed",
                extra={"pi_chunks": pi_chunks, "output": str(out)},
            ),
        )
        print(f"Done [{jur}]: sections={sections} chunks={chunks} pi_chunks={pi_chunks} → {out}", flush=True)


if __name__ == "__main__":
    main()
