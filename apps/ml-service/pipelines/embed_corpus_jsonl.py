#!/usr/bin/env python3
"""Embed local Legal Knowledge Engine JSONL shards into pgvector.

Requires DATABASE_URL and the sentence-transformers embedding model.

Examples:
  # First wave: PI-tagged California statutes only (recommended start)
  set DATABASE_URL=postgresql://postgres:postgres@localhost:5432/injury_intelligence
  python pipelines/embed_corpus_jsonl.py --pi-only --sources leginfo_ca

  # Then PI-tagged case law (large — use --limit while validating)
  python pipelines/embed_corpus_jsonl.py --pi-only --sources courtlistener_ca --limit 5000

  # Everything under artifacts/corpus/*.jsonl
  python pipelines/embed_corpus_jsonl.py
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path  # noqa: I001

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.config import settings  # noqa: E402
from src.schemas import RetrievalDocument  # noqa: E402


def iter_jsonl_docs(path: Path):
    with path.open("r", encoding="utf-8") as handle:
        for line_no, line in enumerate(handle, start=1):
            line = line.strip()
            if not line:
                continue
            try:
                payload = json.loads(line)
                yield RetrievalDocument(**payload)
            except Exception as exc:
                print(f"skip {path.name}:{line_no}: {exc}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="Embed corpus JSONL into pgvector")
    parser.add_argument(
        "--corpus-dir",
        type=Path,
        default=settings.legal_corpus_dir,
        help="Directory of *.jsonl shards",
    )
    parser.add_argument(
        "--files",
        default="",
        help="Comma-separated filenames (default: all *.jsonl in corpus-dir)",
    )
    parser.add_argument(
        "--sources",
        default="",
        help="Comma-separated source filters (e.g. leginfo_ca,courtlistener_ca)",
    )
    parser.add_argument("--pi-only", action="store_true", help="Only chunks with metadata.pi_relevant")
    parser.add_argument("--jurisdiction", default="CA", help="Optional jurisdiction filter (blank = any)")
    parser.add_argument("--limit", type=int, default=0, help="Max chunks to index (0 = all)")
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Count matching chunks without loading the embedding model",
    )
    args = parser.parse_args()

    if not args.dry_run and not settings.database_url:
        raise SystemExit("DATABASE_URL is required (or pass --dry-run)")

    corpus_dir: Path = args.corpus_dir
    if args.files.strip():
        paths = [corpus_dir / name.strip() for name in args.files.split(",") if name.strip()]
    else:
        paths = sorted(corpus_dir.glob("*.jsonl"))
        # Prefer statutes before the multi-GB case-law shard when listing all.
        paths.sort(key=lambda p: (0 if "legal_corpus" in p.name or "leginfo" in p.name else 1, p.name))

    source_allow = {s.strip() for s in args.sources.split(",") if s.strip()}
    jurisdiction = args.jurisdiction.strip().upper() or None

    matched = 0
    indexed = 0
    batch: list[RetrievalDocument] = []

    if not args.dry_run:
        from src.retrieval import retrieval_store  # heavy import

    print(
        f"Embedding from {corpus_dir} pi_only={args.pi_only} sources={sorted(source_allow) or 'ALL'} "
        f"jurisdiction={jurisdiction or 'ANY'} limit={args.limit or '∞'}",
        flush=True,
    )

    for path in paths:
        if not path.exists():
            print(f"missing {path}", flush=True)
            continue
        print(f"Reading {path.name}…", flush=True)
        for doc in iter_jsonl_docs(path):
            if source_allow and doc.source not in source_allow:
                continue
            if jurisdiction and (doc.jurisdiction or "").upper() != jurisdiction:
                continue
            if args.pi_only and not bool((doc.metadata or {}).get("pi_relevant")):
                continue

            matched += 1
            if args.dry_run:
                if matched % 10000 == 0:
                    print(f"  … matched={matched}", flush=True)
                if args.limit and matched >= args.limit:
                    break
                continue

            batch.append(doc)
            if len(batch) >= args.batch_size:
                indexed += retrieval_store.index_documents(batch)
                batch.clear()
                if indexed == args.batch_size or indexed % 256 == 0:
                    print(f"  … indexed={indexed}", flush=True)
            if args.limit and matched >= args.limit:
                break
        if args.limit and matched >= args.limit:
            break

    if not args.dry_run and batch:
        indexed += retrieval_store.index_documents(batch)

    print(
        json.dumps(
            {
                "matched": matched,
                "indexed": indexed if not args.dry_run else 0,
                "dry_run": args.dry_run,
                "database": bool(settings.database_url),
            },
            indent=2,
        ),
        flush=True,
    )


if __name__ == "__main__":
    main()
