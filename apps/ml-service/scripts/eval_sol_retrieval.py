#!/usr/bin/env python3
"""Precision@k eval for SOL gold queries against live retrieval.

  set DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/injury_intelligence
  python scripts/eval_sol_retrieval.py --top-k 5
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.retrieval import retrieval_store  # noqa: E402
from src.schemas import RetrievalFilter  # noqa: E402


def hit(citations: list[str], expect_any: list[str]) -> bool:
    hay = " | ".join(citations).lower()
    return any(token.lower() in hay for token in expect_any)


def main() -> None:
    parser = argparse.ArgumentParser(description="Eval SOL retrieval precision@k")
    parser.add_argument(
        "--gold",
        type=Path,
        default=ROOT / "evals" / "sol_gold.json",
    )
    parser.add_argument("--top-k", type=int, default=5)
    parser.add_argument("--pi-only", action="store_true", default=True)
    args = parser.parse_args()

    cases = json.loads(args.gold.read_text(encoding="utf-8"))
    results = []
    for case in cases:
        response = retrieval_store.search(
            case["query"],
            filters=RetrievalFilter(jurisdiction=case.get("jurisdiction"), pi_only=args.pi_only),
            top_k=args.top_k,
        )
        cites = [m.citation or m.title or "" for m in response.matches]
        ok = hit(cites, case["expect_any"])
        results.append(
            {
                "id": case["id"],
                "pass": ok,
                "backend": response.backend,
                "citations": cites,
            }
        )
        status = "PASS" if ok else "FAIL"
        print(f"{status} {case['id']} backend={response.backend} → {cites[:3]}", flush=True)

    passed = sum(1 for r in results if r["pass"])
    total = len(results)
    precision = passed / total if total else 0.0
    summary = {"passed": passed, "total": total, "precision_at_k": round(precision, 4), "top_k": args.top_k}
    print(json.dumps(summary, indent=2), flush=True)
    if passed < total:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
