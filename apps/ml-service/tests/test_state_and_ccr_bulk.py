from __future__ import annotations

from src.legal_knowledge.ccr_bulk import _parse_title_section, record_to_documents
from src.legal_knowledge.state_statutes import row_to_documents


def test_parse_ccr_title_section():
    title, section = _parse_title_section(
        "California Code of Regulations Title 8. Industrial Relations\nCites: 8 CCR § 3395\n§ 3395. Heat Illness Prevention."
    )
    assert title == 8
    assert section == "3395"


def test_ccr_record_to_documents():
    docs = record_to_documents(
        {
            "uuid": "test-uuid",
            "text": "Title 10 Investment\nCites: 10 CCR § 2695.7\nFair claims settlement practices for personal injury claims.",
            "license": "cc-by-4.0",
            "title_num": 10,
            "section": "2695.7",
            "heading": "Cal. Code Regs. tit. 10, § 2695.7",
        },
        ingest_id="t1",
    )
    assert docs
    assert docs[0].source == "ca_ccr"
    assert docs[0].jurisdiction == "CA"


def test_state_statute_row_to_documents():
    docs = row_to_documents(
        {
            "id": "ny-cplr-214",
            "jurisdiction": "ny",
            "code": "Civil Practice Law and Rules",
            "section": "214",
            "citation": "N.Y. C.P.L.R. § 214",
            "title": "Actions to be commenced within three years",
            "text": "An action to recover damages for a personal injury must be commenced within three years.",
            "source": "https://example.test/214",
            "license": "cc0-1.0",
            "level": "state",
        },
        ingest_id="t1",
    )
    assert docs
    assert docs[0].jurisdiction == "NY"
    assert docs[0].metadata.get("pi_relevant") is True
