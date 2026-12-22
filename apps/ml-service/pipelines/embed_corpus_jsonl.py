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
from collections.abc import Iterable, Iterator
from itertools import chain, zip_longest
from pathlib import Path  # noqa: I001

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.config import settings  # noqa: E402
from src.schemas import RetrievalDocument  # noqa: E402


def iter_jsonl_docs(path: Path) -> Iterator[RetrievalDocument]:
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


def iter_matching_docs(
    path: Path, sources: set[str], jurisdiction: str | None, pi_only: bool
) -> Iterator[RetrievalDocument]:
    if not path.exists():
        print(f"missing {path}", flush=True)
        return
    print(f"Reading {path.name}…", flush=True)
    for doc in iter_jsonl_docs(path):
        if sources and doc.source not in sources:
            continue
        if jurisdiction and (doc.jurisdiction or "").upper() != jurisdiction:
            continue
        if pi_only and not bool((doc.metadata or {}).get("pi_relevant")):
            continue
        yield doc


def round_robin_unique(shards: Iterable[Iterable[RetrievalDocument]]) -> Iterator[RetrievalDocument]:
    seen: set[str] = set()
    for docs in zip_longest(*shards):
        for doc in docs:
            if doc is None or doc.external_id in seen:
                continue
            seen.add(doc.external_id)
            yield doc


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
        "--round-robin-files",
        action="store_true",
        help="Sample across input shards before reaching the total limit; skip duplicate external IDs",
    )
    parser.add_argument(
        "--require-database",
        action="store_true",
        help="Check pgvector before embedding and require committed writes; never append to JSONL",
    )
    parser.add_argument(
        "--skip-existing",
        action="store_true",
        help="Do not re-embed external IDs that already have a stored vector",
    )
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
    skipped = 0
    batch: list[RetrievalDocument] = []
    existing: set[str] = set()

    if not args.dry_run:
        from src.retrieval import retrieval_store  # heavy import

        if args.require_database:
            try:
                retrieval_store.check_database_index()
            except Exception as exc:
                # Driver errors can contain connection details. Report only the error type.
                raise SystemExit(
                    f"pgvector preflight failed ({type(exc).__name__}); "
                    "no embeddings attempted. Check database access and schema."
                ) from None

        if args.skip_existing:
            try:
                import psycopg

                with psycopg.connect(settings.database_url, connect_timeout=10) as conn:
                    existing = {
                        row[0]
                        for row in conn.execute(
                            "SELECT external_id FROM legal_document_chunks WHERE embedding IS NOT NULL"
                        )
                    }
            except Exception as exc:
                raise SystemExit(
                    f"skip-existing lookup failed ({type(exc).__name__}); no embeddings attempted."
                ) from None
            print(f"skip_existing={len(existing)}", flush=True)

    def index_batch() -> int:
        try:
            return retrieval_store.index_documents(batch, require_database=args.require_database)
        except Exception as exc:
            if not args.require_database:
                raise
            # Driver errors can contain connection details. Report only the error type.
            raise SystemExit(
                f"Indexing batch failed ({type(exc).__name__}); "
                f"{indexed} chunks committed to pgvector before failure."
            ) from None

    print(
        f"Embedding from {corpus_dir} pi_only={args.pi_only} sources={sorted(source_allow) or 'ALL'} "
        f"jurisdiction={jurisdiction or 'ANY'} limit={args.limit or '∞'}",
        flush=True,
    )

    shards = (iter_matching_docs(path, source_allow, jurisdiction, args.pi_only) for path in paths)
    documents = round_robin_unique(shards) if args.round_robin_files else chain.from_iterable(shards)
    matched_by_source: dict[str, int] = {}
    for doc in documents:
        if doc.external_id in existing:
            skipped += 1
            continue
        matched += 1
        if args.round_robin_files:
            matched_by_source[doc.source] = matched_by_source.get(doc.source, 0) + 1
        if args.dry_run:
            if matched % 10000 == 0:
                print(f"  … matched={matched}", flush=True)
        else:
            batch.append(doc)
            if len(batch) >= args.batch_size:
                indexed += index_batch()
                batch.clear()
                if indexed == args.batch_size or indexed % 256 == 0:
                    print(f"  … indexed={indexed}", flush=True)
        if args.limit and matched >= args.limit:
            break

    if not args.dry_run and batch:
        indexed += index_batch()

    if args.require_database and not args.dry_run and indexed == 0:
        raise SystemExit("No matching chunks committed to pgvector; check the corpus shards and filters.")

    print(
        json.dumps(
            {
                "matched": matched,
                "skipped_existing": skipped,
                "indexed": indexed if not args.dry_run else 0,
                "dry_run": args.dry_run,
                "database": bool(settings.database_url),
                **({"matched_by_source": matched_by_source} if args.round_robin_files else {}),
            },
            indent=2,
        ),
        flush=True,
    )


if __name__ == "__main__":
    main()
