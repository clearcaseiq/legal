#!/usr/bin/env python3
"""Ingest full CA CCR from Nemotron open parquet (CC-BY-4.0).

  python pipelines/ingest_ca_ccr_nemotron.py --jsonl-only --replace
  python pipelines/ingest_ca_ccr_nemotron.py --jsonl-only --pi-only --replace
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.config import settings  # noqa: E402
from src.legal_knowledge.ccr_bulk import (  # noqa: E402
    download_ccr_parquet,
    iter_nemotron_ccr,
    record_to_documents,
)
from src.legal_knowledge.provenance import (  # noqa: E402
    build_manifest,
    record_ingestion_complete,
    record_ingestion_start,
    write_manifest,
)


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest Nemotron CA CCR parquet")
    parser.add_argument("--jsonl-only", action="store_true")
    parser.add_argument("--replace", action="store_true")
    parser.add_argument("--pi-only", action="store_true", help="Write only PI-tagged chunks")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--output", type=Path, default=None)
    args = parser.parse_args()

    parquet = download_ccr_parquet(settings.legal_corpus_cache_dir)
    out = args.output or (settings.legal_corpus_cache_dir / "ca_ccr.jsonl")
    out.parent.mkdir(parents=True, exist_ok=True)

    ingest_id = record_ingestion_start(
        source_url="https://huggingface.co/datasets/nvidia/Nemotron-Pretraining-Legal-v1",
        source_version="Nemotron-Pretraining-Legal-California-Code-Of-Regulations",
        content_sha256=None,
        codes=["CA-CCR"],
        metadata={"provider": "nemotron_ccr", "ldh_equivalent": "US/CA-AdminCode"},
    )

    if args.replace and out.exists():
        out.unlink()

    sections = 0
    chunks = 0
    pi_chunks = 0

    with out.open("a" if not args.replace else "w", encoding="utf-8") as handle:
        for row in iter_nemotron_ccr(parquet):
            docs = record_to_documents(row, ingest_id=ingest_id)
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
            if sections % 2000 == 0:
                print(f"  … sections={sections} chunks={chunks} pi_chunks={pi_chunks}", flush=True)
            if args.limit and sections >= args.limit:
                break

    record_ingestion_complete(
        ingest_id,
        section_count=sections,
        chunk_count=chunks,
        status="completed",
        metadata={"pi_chunks": pi_chunks},
    )
    write_manifest(
        settings.legal_corpus_cache_dir / "ca_ccr_manifest.json",
        build_manifest(
            ingest_id=ingest_id,
            source_url="https://huggingface.co/datasets/nvidia/Nemotron-Pretraining-Legal-v1",
            source_version="Nemotron-CCR",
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
