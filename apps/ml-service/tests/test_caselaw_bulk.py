from __future__ import annotations

import gzip
import json
from pathlib import Path

from src.legal_knowledge.caselaw_bulk import iter_bulk_opinions, opinion_to_documents


def test_iter_and_pi_tag_bulk_opinion(tmp_path: Path):
    path = tmp_path / "opinions.jsonl.gz"
    row = {
        "id": "cl-1",
        "doc_type": "case_law",
        "jurisdiction": "CA",
        "title": "Doe v. Roe",
        "text": "The defendant was negligent and caused personal injury damages to the plaintiff.",
        "source": "courtlistener",
        "license": "cc0-1.0",
        "citation": "123 Cal.App.5th 1",
        "court": "calctapp",
        "date": "2020-01-15",
        "extra": {"cluster_id": "999", "opinion_id": "1"},
    }
    with gzip.open(path, "wt", encoding="utf-8") as handle:
        handle.write(json.dumps(row) + "\n")

    opinions = list(iter_bulk_opinions(path))
    assert len(opinions) == 1
    docs = opinion_to_documents(opinions[0], ingest_id="t")
    assert docs
    assert docs[0].source == "courtlistener_ca"
    assert docs[0].jurisdiction == "CA"
    assert docs[0].metadata["pi_relevant"] is True
    assert docs[0].metadata["ldh_source"] == "US/CA-Courts"
