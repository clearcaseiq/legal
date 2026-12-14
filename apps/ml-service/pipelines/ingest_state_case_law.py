#!/usr/bin/env python3
"""Ingest US case law from docketx ``us-caselaw-*`` packs (full corpus + PI tags).

Store **all** opinions; ``tag_pi()`` sets ``pi_relevant``. Filter later with
``--pi-only`` on embed / ``RetrievalFilter.pi_only`` at query time.

  # Matrix / discovery
  python pipelines/ingest_state_case_law.py --list
  python pipelines/ingest_state_case_law.py --wave priority --jsonl-only --replace

  # One state (full text, not PI-filtered)
  python pipelines/ingest_state_case_law.py --states wa --jsonl-only --replace

  # Legacy PI sample path (prefer full ingest + embed --pi-only)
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
    WAVE_PRIORITY_PI,
    download_state_caselaw_pack,
    iter_state_opinions,
    list_known_packs,
    opinion_to_state_documents,
    resolve_wave,
    source_for_pack,
)


def _resolve_packs(args: argparse.Namespace) -> list[str]:
    if args.wave:
        return resolve_wave(args.wave)
    if args.states.strip().lower() in {"all", "usa", "*"}:
        return resolve_wave("all")
    return [s.strip().lower() for s in args.states.split(",") if s.strip()]


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest multi-jurisdiction US case law (docketx)")
    parser.add_argument(
        "--states",
        default="ny,tx,fl",
        help="Comma-separated pack keys, or 'all'. Ignored when --wave is set.",
    )
    parser.add_argument(
        "--wave",
        default="",
        help="Pack wave: priority|states|federal|all (overrides --states)",
    )
    parser.add_argument("--list", action="store_true", help="Print known packs and exit")
    parser.add_argument("--jsonl-only", action="store_true")
    parser.add_argument("--replace", action="store_true")
    parser.add_argument(
        "--pi-only",
        action="store_true",
        help="Write only PI-tagged chunks (prefer full ingest + embed --pi-only)",
    )
    parser.add_argument("--limit", type=int, default=0, help="Max opinions per pack (0 = all)")
    parser.add_argument(
        "--base-only",
        action="store_true",
        help="Skip delta files; download base snapshot (+ multipart parts) only",
    )
    parser.add_argument(
        "--no-discover",
        action="store_true",
        help="Do not query HF tree API; use default file names",
    )
    args = parser.parse_args()

    if args.list:
        print(f"known_packs={len(list_known_packs())}")
        print(f"wave_priority={','.join(WAVE_PRIORITY_PI)}")
        for pack in list_known_packs():
            dataset, jur = STATE_CASELAW[pack]
            print(f"  {pack:16} jur={jur:4} {dataset}")
        return

    packs = _resolve_packs(args)
    print(
        f"Ingesting packs={packs} pi_only={args.pi_only} limit={args.limit or '∞'} "
        f"deltas={not args.base_only}",
        flush=True,
    )

    for pack in packs:
        if pack not in STATE_CASELAW:
            print(f"skip unsupported pack: {pack}", flush=True)
            continue
        paths = download_state_caselaw_pack(
            pack,
            settings.legal_corpus_cache_dir,
            include_deltas=not args.base_only,
            discover=not args.no_discover,
        )
        if not paths:
            print(f"no files for {pack}", flush=True)
            continue

        source = source_for_pack(pack)
        out = settings.legal_corpus_cache_dir / f"{source}.jsonl"
        dataset = STATE_CASELAW[pack][0]
        ingest_id = record_ingestion_start(
            source_url=f"https://huggingface.co/datasets/{dataset}",
            source_version=dataset,
            content_sha256=None,
            codes=[f"{pack.upper()}-case_law"],
            metadata={"provider": "courtlistener", "pack": pack},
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
                    state=pack,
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
                    print(f"  [{pack}] opinions={opinions} chunks={chunks} pi={pi_chunks}", flush=True)
                if args.limit and opinions >= args.limit:
                    break

        record_ingestion_complete(
            ingest_id,
            section_count=opinions,
            chunk_count=chunks,
            status="completed",
            metadata={"pi_chunks": pi_chunks, "pack": pack},
        )
        write_manifest(
            settings.legal_corpus_cache_dir / f"{source}_manifest.json",
            build_manifest(
                ingest_id=ingest_id,
                source_url=f"https://huggingface.co/datasets/{dataset}",
                source_version=dataset,
                content_sha256=None,
                codes=[f"{pack.upper()}-case_law"],
                section_count=opinions,
                chunk_count=chunks,
                status="completed",
                extra={
                    "pi_chunks": pi_chunks,
                    "output": str(out),
                    "pi_only_write": args.pi_only,
                },
            ),
        )
        print(f"Done [{pack}]: opinions={opinions} chunks={chunks} pi={pi_chunks} → {out}", flush=True)


if __name__ == "__main__":
    main()
