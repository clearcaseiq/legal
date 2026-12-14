#!/usr/bin/env python3
"""Ingest NY/TX/(FL) case law from docketx us-caselaw-* packs.

  python pipelines/ingest_state_case_law.py --states ny,tx --pi-only --jsonl-only --limit 3000 --replace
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
from src.legal_knowledge.state_caselaw import (  # noqa: E402
    STATE_CASELAW,
    download_state_caselaw_pack,
    iter_state_opinions,
    opinion_to_state_documents,
)


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest multi-state case law")
    parser.add_argument("--states", default="ny,tx", help="Comma-separated (ny,tx,fl)")
    parser.add_argument("--jsonl-only", action="store_true")
    parser.add_argument("--replace", action="store_true")
    parser.add_argument("--pi-only", action="store_true")
    parser.add_argument("--limit", type=int, default=0, help="Max opinions per state")
    args = parser.parse_args()

    states = [s.strip().lower() for s in args.states.split(",") if s.strip()]
    for state in states:
        if state not in STATE_CASELAW:
            print(f"skip unsupported state pack: {state}", flush=True)
            continue
        paths = download_state_caselaw_pack(state, settings.legal_corpus_cache_dir)
        if not paths:
            print(f"no files for {state}", flush=True)
            continue
        out = settings.legal_corpus_cache_dir / f"courtlistener_{state}.jsonl"
        ingest_id = record_ingestion_start(
            source_url=f"https://huggingface.co/datasets/docketx/us-caselaw-{state}",
            source_version=f"docketx/us-caselaw-{state}",
            content_sha256=None,
            codes=[f"{state.upper()}-case_law"],
            metadata={"provider": "courtlistener", "state": state},
        )
        if args.replace and out.exists():
            out.unlink()

        opinions = 0
        chunks = 0
        pi_chunks = 0
        seen: set[str] = set()
        with out.open("a" if not args.replace else "w", encoding="utf-8") as handle:
            for path, opinion in iter_state_opinions(paths):
                if opinion.opinion_id in seen:
                    continue
                seen.add(opinion.opinion_id)
                docs = opinion_to_state_documents(
                    opinion,
                    state=state,
                    ingest_id=ingest_id,
                    source_file=path.name,
                )
                if args.pi_only:
                    docs = [d for d in docs if d.metadata.get("pi_relevant")]
                    if not docs:
                        opinions += 1
                        if args.limit and opinions >= args.limit:
                            break
                        continue
                for document in docs:
                    handle.write(document.model_dump_json())
                    handle.write("\n")
                    chunks += 1
                    if document.metadata.get("pi_relevant"):
                        pi_chunks += 1
                opinions += 1
                if opinions % 2000 == 0:
                    print(f"  [{state}] opinions={opinions} chunks={chunks} pi={pi_chunks}", flush=True)
                if args.limit and opinions >= args.limit:
                    break

        record_ingestion_complete(
            ingest_id,
            section_count=opinions,
            chunk_count=chunks,
            status="completed",
            metadata={"pi_chunks": pi_chunks, "state": state},
        )
        write_manifest(
            settings.legal_corpus_cache_dir / f"courtlistener_{state}_manifest.json",
            build_manifest(
                ingest_id=ingest_id,
                source_url=f"https://huggingface.co/datasets/docketx/us-caselaw-{state}",
                source_version=f"docketx/us-caselaw-{state}",
                content_sha256=None,
                codes=[f"{state.upper()}-case_law"],
                section_count=opinions,
                chunk_count=chunks,
                status="completed",
                extra={"pi_chunks": pi_chunks, "output": str(out)},
            ),
        )
        print(f"Done [{state}]: opinions={opinions} chunks={chunks} pi={pi_chunks} → {out}", flush=True)


if __name__ == "__main__":
    main()
