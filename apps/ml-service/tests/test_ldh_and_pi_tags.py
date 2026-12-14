from __future__ import annotations

import json
from pathlib import Path

from src.legal_knowledge.ldh import iter_ldh_jsonl, ldh_to_documents, parse_ldh_record
from src.legal_knowledge.pi_tags import tag_pi
from src.schemas import RetrievalFilter


def test_tag_pi_seed_and_keywords():
    seed = tag_pi(law_code="CCP", section_num="335.1", title="Limitations", body="Within two years")
    assert seed.pi_relevant
    assert "pi_seed" in seed.pi_tags

    unrelated = tag_pi(
        law_code="FGC",
        section_num="1",
        title="Fish and Game definitions",
        body="This code defines fish and game terms for licensing.",
    )
    assert unrelated.pi_relevant is False or unrelated.pi_score < 0.35


def test_parse_ldh_collector_and_search_shapes():
    collector = {
        "_id": "CIV-1714",
        "_source": "US/CA-Legislation",
        "_type": "legislation",
        "title": "Civil Code § 1714",
        "text": "Everyone is responsible for want of ordinary care or skill.",
        "url": "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CIV&sectionNum=1714",
        "date": "1872-01-01",
        "law_code": "CIV",
        "section_num": "1714",
    }
    doc = parse_ldh_record(collector)
    assert doc is not None
    assert doc.source == "US/CA-Legislation"
    assert doc.jurisdiction == "CA"

    hit = {
        "source": "US/CA-Courts",
        "source_id": "12345",
        "title": "Smith v. Jones",
        "snippet": "Negligence and damages for personal injury.",
        "url": "https://www.courtlistener.com/opinion/12345/",
        "country": "US",
        "court": "Cal. Ct. App.",
        "case_number": "A123456",
        "namespace": "case_law",
    }
    case = parse_ldh_record(hit)
    assert case is not None
    assert case.doc_type == "case_law"


def test_ldh_to_documents_sets_pi_metadata(tmp_path: Path):
    path = tmp_path / "sample.jsonl"
    path.write_text(
        json.dumps(
            {
                "_id": "CCP-335.1",
                "_source": "US/CA-Legislation",
                "_type": "legislation",
                "title": "Code of Civil Procedure § 335.1",
                "text": "Within two years: An action for injury to an individual caused by neglect.",
                "url": "https://example.test/ccp-335.1",
                "law_code": "CCP",
                "section_num": "335.1",
                "country": "US",
            }
        )
        + "\n",
        encoding="utf-8",
    )
    docs = list(iter_ldh_jsonl(path))
    chunks = ldh_to_documents(docs, ingest_id="t1")
    assert chunks
    assert chunks[0].source == "ldh:US/CA-Legislation"
    assert chunks[0].jurisdiction == "CA"
    assert chunks[0].metadata["pi_relevant"] is True
    assert chunks[0].metadata["provider"] == "legal_data_hunter"


def test_retrieval_filter_has_pi_only():
    f = RetrievalFilter(jurisdiction="CA", pi_only=True)
    assert f.pi_only is True
