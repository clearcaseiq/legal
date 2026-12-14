#!/usr/bin/env python3
"""Build a local numpy embedding index for Legal Knowledge retrieval without pgvector.

Writes artifacts/indexes/legal_pi.npz used by retrieval when DATABASE_URL/pgvector
is unavailable. Intended as the Windows warm path when Docker/WSL is blocked.

  python pipelines/build_local_embedding_index.py --pi-only --limit 8000
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.config import settings  # noqa: E402
from src.schemas import RetrievalDocument  # noqa: E402


def iter_docs(paths: list[Path], *, pi_only: bool, jurisdiction: str | None, limit: int):
    count = 0
    for path in paths:
        with path.open("r", encoding="utf-8") as handle:
            for line in handle:
                line = line.strip()
                if not line:
                    continue
                try:
                    doc = RetrievalDocument(**json.loads(line))
                except Exception:
                    continue
                if pi_only and not doc.metadata.get("pi_relevant"):
                    continue
                if jurisdiction and (doc.jurisdiction or "").upper() != jurisdiction.upper():
                    continue
                yield doc
                count += 1
                if limit and count >= limit:
                    return


def main() -> None:
    parser = argparse.ArgumentParser(description="Build local Legal Knowledge embedding index")
    parser.add_argument("--pi-only", action="store_true")
    parser.add_argument("--jurisdiction", default="")
    parser.add_argument("--limit", type=int, default=8000)
    parser.add_argument(
        "--files",
        default="legal_corpus.jsonl,ca_ccr.jsonl,ca_wcab.jsonl,ca_ag_opinions.jsonl,statutes_ny.jsonl,statutes_tx.jsonl,statutes_fl.jsonl,statutes_us.jsonl",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=settings.model_registry_dir.parent / "indexes" / "legal_pi.npz",
    )
    args = parser.parse_args()

    corpus = settings.legal_corpus_dir
    paths = [corpus / name.strip() for name in args.files.split(",") if name.strip()]
    paths = [p for p in paths if p.exists()]
    if not paths:
        raise SystemExit(f"No corpus files under {corpus}")

    docs = list(
        iter_docs(
            paths,
            pi_only=args.pi_only,
            jurisdiction=args.jurisdiction.strip() or None,
            limit=args.limit,
        )
    )
    print(f"Indexing {len(docs)} chunks from {len(paths)} files…", flush=True)
    if not docs:
        raise SystemExit("No documents matched filters")

    from src.embeddings import encode_texts

    batch_size = 32
    parts: list[np.ndarray] = []
    backend = "unknown"
    for start in range(0, len(docs), batch_size):
        batch = docs[start : start + batch_size]
        vectors, backend = encode_texts([d.body for d in batch])
        parts.append(vectors)
        done = min(start + batch_size, len(docs))
        if done == batch_size or done % 256 == 0 or done == len(docs):
            print(f"  … encoded={done}/{len(docs)} encoder={backend}", flush=True)
    embeddings = np.vstack(parts)
    print(f"encoder={backend}", flush=True)
    meta = [
        {
            "external_id": d.external_id,
            "source": d.source,
            "title": d.title,
            "citation": d.citation,
            "jurisdiction": d.jurisdiction,
            "claim_type": d.claim_type,
            "body": d.body[:2000],
            "metadata": d.metadata,
        }
        for d in docs
    ]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(args.output, embeddings=np.asarray(embeddings, dtype=np.float32), meta=np.asarray(meta, dtype=object))
    print(f"Wrote {args.output} ({args.output.stat().st_size} bytes)", flush=True)


if __name__ == "__main__":
    main()
