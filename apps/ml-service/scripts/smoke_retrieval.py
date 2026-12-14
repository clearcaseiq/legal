#!/usr/bin/env python3
"""Smoke-test Legal Knowledge retrieval (pgvector or JSONL fallback)."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.retrieval import retrieval_store  # noqa: E402
from src.schemas import RetrievalFilter  # noqa: E402


def main() -> None:
    queries = [
        ("CA CCP 335.1 personal injury statute of limitations", RetrievalFilter(jurisdiction="CA", pi_only=True)),
        ("California workers compensation heat illness WCAB", RetrievalFilter(jurisdiction="CA", pi_only=True)),
        ("New York CPLR personal injury limitations", RetrievalFilter(jurisdiction="NY", pi_only=True)),
    ]
    for query, filters in queries:
        result = retrieval_store.search(query, filters=filters, top_k=3)
        print(f"\nQ: {query}")
        print(f"backend={result.backend} matches={len(result.matches)}")
        for match in result.matches:
            print(
                json.dumps(
                    {
                        "citation": match.citation,
                        "source": match.source,
                        "score": match.score,
                        "title": match.title,
                    },
                    ensure_ascii=False,
                )
            )


if __name__ == "__main__":
    main()
