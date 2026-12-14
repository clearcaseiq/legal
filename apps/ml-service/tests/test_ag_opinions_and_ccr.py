from __future__ import annotations

from src.legal_knowledge.ag_opinions import (
    opinion_body_from_index,
    opinion_to_documents,
    parse_index_html,
    parse_issued_date,
    AgOpinion,
)
from src.legal_knowledge.ccr import (
    citation_for,
    iter_seed_documents,
    normalize_ccr_record,
)
from src.legal_knowledge.pi_tags import tag_pi


SAMPLE_INDEX = """
<html><body><table>
<tr><th>Opinion</th><th>Question</th><th>Conclusion</th><th>Issued</th></tr>
<tr>
  <td><a href="/system/files/opinions/2024/24-101.pdf">24-101</a></td>
  <td>Does negligence create personal injury liability?</td>
  <td>Yes, under Civil Code section 1714.</td>
  <td>01/15/2024</td>
</tr>
</table></body></html>
"""


def test_parse_issued_date():
    assert parse_issued_date("01/15/2024") == "2024-01-15"
    assert parse_issued_date("bad") is None


def test_parse_index_html():
    rows = parse_index_html(SAMPLE_INDEX)
    assert len(rows) == 1
    assert rows[0]["opinion_number"] == "24-101"
    assert "1714" in rows[0]["conclusion"]
    assert rows[0]["pdf_url"].endswith("24-101.pdf")


def test_opinion_to_documents_pi_tags():
    body = opinion_body_from_index(
        {
            "opinion_number": "24-101",
            "question": "personal injury negligence?",
            "conclusion": "Yes.",
        },
        "",
    )
    opinion = AgOpinion(
        opinion_number="24-101",
        title="California AG Opinion No. 24-101 — personal injury",
        question="personal injury negligence?",
        conclusion="Yes.",
        date="2024-01-15",
        pdf_url="https://oag.ca.gov/system/files/opinions/2024/24-101.pdf",
        text=body,
    )
    docs = opinion_to_documents(opinion, ingest_id="t1")
    assert docs
    assert docs[0].source == "ca_ag_opinions"
    assert docs[0].jurisdiction == "CA"
    assert "Ops.Cal.Atty.Gen" in (docs[0].citation or "")


def test_ccr_seed_and_normalize():
    seeds = list(iter_seed_documents(ingest_id="t1"))
    assert len(seeds) >= 5
    assert all(d.metadata.get("pi_relevant") for d in seeds)
    assert citation_for(8, "3395") == "Cal. Code Regs. tit. 8, § 3395"

    normalized = normalize_ccr_record(
        {
            "title_num": 10,
            "section": "2695.7",
            "heading": "Fair Claims Settlement Practices",
            "text": "Insurer shall adopt fair claims settlement practices for personal injury claims.",
            "url": "https://example.test/2695.7",
        }
    )
    assert normalized is not None
    assert normalized["_source"] == "US/CA-AdminCode"
    assert "2695.7" in normalized["_id"]

    pi = tag_pi(law_code="CCR8", section_num="3395", title="Heat", body="heat illness outdoor workers")
    assert pi.pi_relevant
