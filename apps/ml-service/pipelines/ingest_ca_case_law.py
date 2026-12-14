#!/usr/bin/env python3
"""Ingest California case law into the legal corpus (LDH US/CA-Courts equivalent).

Default path: public Hugging Face `docketx/us-caselaw-ca` bulk (CC0 / CourtListener).
Optional: live CourtListener API when COURTLISTENER_API_TOKEN is set (--api).

Examples:
  python pipelines/ingest_ca_case_law.py --jsonl-only
  python pipelines/ingest_ca_case_law.py --jsonl-only --limit 500
  python pipelines/ingest_ca_case_law.py --api --max-clusters 50 --jsonl-only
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
from src.legal_knowledge.caselaw_bulk import (  # noqa: E402
    CA_CASELAW_FILES,
    download_ca_caselaw_pack,
    iter_bulk_opinions,
    opinion_to_documents,
)
from src.legal_knowledge.provenance import (  # noqa: E402
    build_manifest,
    record_ingestion_complete,
    record_ingestion_start,
    write_manifest,
)


def _ingest_bulk(args: argparse.Namespace) -> dict:
    cache = settings.legal_corpus_cache_dir
    paths = download_ca_caselaw_pack(cache)
    out = args.output or (cache / "courtlistener_ca.jsonl")
    out.parent.mkdir(parents=True, exist_ok=True)

    ingest_id = record_ingestion_start(
        source_url=f"https://huggingface.co/datasets/docketx/us-caselaw-ca",
        source_version="docketx/us-caselaw-ca",
        content_sha256=None,
        codes=["CA-case_law"],
        metadata={"provider": "courtlistener", "ldh_equivalent": "US/CA-Courts", "files": list(CA_CASELAW_FILES)},
    )

    mode = "w" if args.replace else "a"
    if args.replace and out.exists():
        out.unlink()

    opinions = 0
    chunks = 0
    pi_chunks = 0
    seen_ids: set[str] = set()

    with out.open(mode, encoding="utf-8") as handle:
        for path in paths:
            print(f"Parsing {path.name}…", flush=True)
            for opinion in iter_bulk_opinions(path):
                if opinion.opinion_id in seen_ids:
                    continue
                seen_ids.add(opinion.opinion_id)
                docs = opinion_to_documents(
                    opinion,
                    ingest_id=ingest_id,
                    source_file=path.name,
                )
                for document in docs:
                    handle.write(document.model_dump_json())
                    handle.write("\n")
                    chunks += 1
                    if document.metadata.get("pi_relevant"):
                        pi_chunks += 1
                opinions += 1
                if opinions % 5000 == 0:
                    print(f"  … opinions={opinions} chunks={chunks} pi_chunks={pi_chunks}", flush=True)
                if args.limit and opinions >= args.limit:
                    break
            if args.limit and opinions >= args.limit:
                break

    record_ingestion_complete(
        ingest_id,
        section_count=opinions,
        chunk_count=chunks,
        status="completed",
        metadata={"pi_chunks": pi_chunks},
    )
    write_manifest(
        cache / "courtlistener_ca_manifest.json",
        build_manifest(
            ingest_id=ingest_id,
            source_url="https://huggingface.co/datasets/docketx/us-caselaw-ca",
            source_version="docketx/us-caselaw-ca",
            content_sha256=None,
            codes=["CA-case_law"],
            section_count=opinions,
            chunk_count=chunks,
            status="completed",
            extra={"pi_chunks": pi_chunks, "output": str(out), "ldh_equivalent": "US/CA-Courts"},
        ),
    )
    return {"opinions": opinions, "chunks": chunks, "pi_chunks": pi_chunks, "output": str(out)}


def _ingest_api(args: argparse.Namespace) -> dict:
    from src.legal_knowledge.courtlistener import CA_COURT_IDS, collect_ca_case_law

    courts = tuple(c.strip() for c in args.courts.split(",") if c.strip()) or CA_COURT_IDS
    out = args.output or (settings.legal_corpus_cache_dir / "courtlistener_ca.jsonl")
    out.parent.mkdir(parents=True, exist_ok=True)

    ingest_id = record_ingestion_start(
        source_url="https://www.courtlistener.com/",
        source_version="courtlistener_v4_clusters",
        content_sha256=None,
        codes=list(courts),
        metadata={"provider": "courtlistener", "ldh_equivalent": "US/CA-Courts", "mode": "api"},
    )
    chunks, stats = collect_ca_case_law(
        courts=courts,
        filed_after=args.filed_after,
        filed_before=args.filed_before,
        max_clusters=args.max_clusters,
        page_delay_sec=args.page_delay,
        ingest_id=ingest_id,
    )
    mode = "w" if args.replace else "a"
    with out.open(mode, encoding="utf-8") as handle:
        for document in chunks:
            handle.write(document.model_dump_json())
            handle.write("\n")
    pi_chunks = sum(1 for d in chunks if d.metadata.get("pi_relevant"))
    record_ingestion_complete(
        ingest_id,
        section_count=stats.clusters,
        chunk_count=len(chunks),
        status="completed",
        metadata={"opinions": stats.opinions, "pi_chunks": pi_chunks},
    )
    write_manifest(
        settings.legal_corpus_cache_dir / "courtlistener_ca_manifest.json",
        build_manifest(
            ingest_id=ingest_id,
            source_url="https://www.courtlistener.com/",
            source_version="courtlistener_v4_clusters",
            content_sha256=None,
            codes=list(courts),
            section_count=stats.clusters,
            chunk_count=len(chunks),
            status="completed",
            extra={"opinions": stats.opinions, "pi_chunks": pi_chunks, "output": str(out)},
        ),
    )
    return {
        "clusters": stats.clusters,
        "opinions": stats.opinions,
        "chunks": len(chunks),
        "pi_chunks": pi_chunks,
        "output": str(out),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest CA case law (bulk HF or CourtListener API)")
    parser.add_argument("--api", action="store_true", help="Use CourtListener API (needs COURTLISTENER_API_TOKEN)")
    parser.add_argument("--courts", default="", help="API mode: court ids")
    parser.add_argument("--filed-after", default=None)
    parser.add_argument("--filed-before", default=None)
    parser.add_argument("--max-clusters", type=int, default=0)
    parser.add_argument("--page-delay", type=float, default=1.0)
    parser.add_argument("--jsonl-only", action="store_true", help="Write JSONL (default without DATABASE_URL)")
    parser.add_argument("--output", type=Path, default=None)
    parser.add_argument("--replace", action="store_true", help="Overwrite output JSONL")
    parser.add_argument("--limit", type=int, default=0, help="Max opinions (bulk mode)")
    args = parser.parse_args()

    if args.api:
        result = _ingest_api(args)
    else:
        result = _ingest_bulk(args)
    print(json.dumps(result, indent=2), flush=True)


if __name__ == "__main__":
    main()
