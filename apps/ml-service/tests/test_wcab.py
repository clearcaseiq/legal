from __future__ import annotations

from src.legal_knowledge.wcab import (
    decision_body,
    decision_to_documents,
    parse_listing_html,
    WcabDecision,
)

ENBANC_SNIPPET = """
<html><body>
<h2>2024 en banc decisions</h2>
<table>
<tr>
<td><a href="EnBancdecisions2024/Steve_Hoddinott.pdf">Steve Hoddinott</a>, et al.<br>vs.<br>Bravo Security</td>
<td>November 14, 2024</td>
<td>2024-EB-10</td>
<td>89 Cal.Comp.Case</td>
<td>Case No. ADJ15760386</td>
<td>The Appeals Board previously ordered consolidation of these matters for workers compensation.</td>
</tr>
</table>
</body></html>
"""

PANEL_SNIPPET = """
<html><body>
<table>
<tr>
<td>11/30/2026</td>
<td><a href="/wcab/Panel-Decisions-2026/Michealle-HAMMAR ROGERS-ADJ15901238.pdf">Hammar Rogers, Michealle</a>, Applicant <br> vs.<br> JOHN MUIR HEALTH</td>
</tr>
</table>
</body></html>
"""


def test_parse_enbanc_and_panel():
    rows = parse_listing_html(
        ENBANC_SNIPPET,
        page_url="https://www.dir.ca.gov/wcab/wcab_enbanc.htm",
        series="en_banc",
    )
    assert len(rows) == 1
    assert rows[0]["citation"] == "2024-EB-10"
    assert "ADJ15760386" in rows[0]["case_numbers"]
    assert rows[0]["url"].endswith("Steve_Hoddinott.pdf")
    assert rows[0]["date"] == "2024-11-14"

    panel = parse_listing_html(
        PANEL_SNIPPET,
        page_url="https://www.dir.ca.gov/WCAB/wcab-Decisions.htm",
        series="panel",
    )
    assert len(panel) == 1
    assert panel[0]["date"] == "2026-11-30"
    assert "Hammar Rogers" in panel[0]["title"]
    assert "%20" in panel[0]["url"]
    assert " " not in panel[0]["url"]


def test_decision_to_documents_marks_pi():
    meta = {
        "series": "en_banc",
        "title": "Steve Hoddinott vs Bravo",
        "citation": "2024-EB-10",
        "reporter_citation": "89 Cal.Comp.Case",
        "case_numbers": ["ADJ15760386"],
        "summary": "Workers compensation settlement adequacy.",
        "url": "https://www.dir.ca.gov/wcab/EnBancdecisions2024/Steve_Hoddinott.pdf",
    }
    text = decision_body(meta, "")
    decision = WcabDecision(
        decision_id="US-CA-WCAB-2024-EB-10-abc123",
        series="en_banc",
        title=meta["title"],
        text=text,
        date="2024-11-14",
        url=meta["url"],
        citation="2024-EB-10",
        reporter_citation="89 Cal.Comp.Case",
        case_numbers=("ADJ15760386",),
        summary=meta["summary"],
    )
    docs = decision_to_documents(decision, ingest_id="t1")
    assert docs
    assert docs[0].source == "ca_wcab"
    assert docs[0].metadata["pi_relevant"] is True
    assert docs[0].claim_type == "workers_comp"
