from __future__ import annotations

import zipfile
from pathlib import Path

from src.legal_knowledge.leginfo import (
    caml_to_text,
    chunk_text,
    iter_sections_from_zip,
    parse_tsv_row,
    sections_to_documents,
    session_zip_url,
    strip_backticks,
)
from src.legal_knowledge.pi_seed import CA_PI_SEED_SECTIONS, seed_section_keys


def _fixture_zip(path: Path) -> Path:
    """Build a tiny Leginfo-shaped zip with one CIV and one CCP section."""
    civ_lob = "LAW_SECTION_TBL_civ1714.lob"
    ccp_lob = "LAW_SECTION_TBL_ccp3351.lob"
    civ_xml = (
        '<caml:Content><p>Everyone is responsible, not only for the result of his or her willful '
        "acts, but also for an injury occasioned to another by his or her want of ordinary care "
        "or skill in the management of his or her property or person.</p></caml:Content>"
    )
    ccp_xml = (
        "<p>Within two years: An action for assault, battery, or injury to, or for the death of, "
        "an individual caused by the wrongful act or neglect of another.</p>"
    )

    def row(fields: list[str]) -> str:
        return "\t".join(f"`{v}`" for v in fields) + "\n"

    # id law_code section_num op_statues op_chapter op_section effective_date
    # law_section_version_id division title part chapter article history lob_file
    # active_flg trans_uid trans_update
    civ_row = row(
        [
            "1",
            "CIV",
            "1714.",
            "",
            "",
            "",
            "1872-01-01",
            "v-civ-1714",
            "",
            "",
            "",
            "",
            "",
            "Enacted 1872.",
            civ_lob,
            "Y",
            "t1",
            "2024-01-15 00:00:00",
        ]
    )
    ccp_row = row(
        [
            "2",
            "CCP",
            "335.1",
            "",
            "",
            "",
            "2002-01-01",
            "v-ccp-3351",
            "",
            "",
            "",
            "",
            "",
            "Added by Stats. 2002.",
            ccp_lob,
            "Y",
            "t2",
            "2024-01-15 00:00:00",
        ]
    )
    inactive = row(
        [
            "3",
            "CIV",
            "9999.",
            "",
            "",
            "",
            "",
            "v-inactive",
            "",
            "",
            "",
            "",
            "",
            "",
            "missing.lob",
            "N",
            "",
            "",
        ]
    )

    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("LAW_SECTION_TBL.dat", civ_row + ccp_row + inactive)
        zf.writestr(civ_lob, civ_xml)
        zf.writestr(ccp_lob, ccp_xml)
    return path


def test_strip_backticks_and_tsv():
    assert strip_backticks("`335.1`") == "335.1"
    row = parse_tsv_row("`CCP`\t`335.1`\t`Y`", ["law_code", "section_num", "active_flg"])
    assert row["law_code"] == "CCP"
    assert row["section_num"] == "335.1"


def test_caml_to_text_and_chunking():
    text = caml_to_text("<p>First.</p><p>Second &amp; third.</p>")
    assert "First." in text
    assert "Second & third." in text
    chunks = list(chunk_text("abcdefghij", chunk_size=4, overlap=1))
    assert chunks[0] == "abcd"
    assert len(chunks) >= 2


def test_session_zip_url_odd_year():
    from datetime import datetime, timezone

    assert session_zip_url(datetime(2026, 6, 1, tzinfo=timezone.utc)).endswith("pubinfo_2025.zip")
    assert session_zip_url(datetime(2025, 1, 1, tzinfo=timezone.utc)).endswith("pubinfo_2025.zip")


def test_iter_and_documents_from_fixture(tmp_path: Path):
    zip_path = _fixture_zip(tmp_path / "pubinfo_fixture.zip")
    sections = list(iter_sections_from_zip(zip_path, codes={"CIV", "CCP"}))
    assert len(sections) == 2
    assert {s.citation for s in sections} == {
        "Cal. Civ. Code § 1714",
        "Cal. Code Civ. Proc. § 335.1",
    }

    seed_keys = seed_section_keys()
    filtered = list(iter_sections_from_zip(zip_path, codes={"CIV", "CCP"}, section_keys=seed_keys))
    assert len(filtered) == 2

    docs = sections_to_documents(filtered, ingest_id="test-1", source_version="fixture.zip")
    assert docs
    assert all(d.source == "leginfo_ca" for d in docs)
    assert all(d.jurisdiction == "CA" for d in docs)
    assert all(d.metadata.get("license") == "public_domain_gov_code_10248_5" for d in docs)
    assert any(d.citation and "335.1" in d.citation for d in docs)
    assert any(d.metadata.get("is_pi_seed") for d in docs)


def test_pi_seed_covers_sol_and_duty():
    keys = seed_section_keys()
    assert ("CCP", "335.1") in keys
    assert ("CIV", "1714") in keys
    assert ("GOV", "911.2") in keys
    assert len(CA_PI_SEED_SECTIONS) >= 15
