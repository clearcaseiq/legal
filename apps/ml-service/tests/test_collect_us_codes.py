import gzip
import hashlib
import io
import json

import pytest

from pipelines import collect_us_codes as codes


def test_usc_keeps_inline_text_and_tags_ftca_section(tmp_path):
    rows = codes.usc_rows(io.BytesIO(b"""
    <uslm xmlns="urn:uslm"><main>
      <section identifier="/us/usc/t28/s2401">
        <num value="2401">2401.</num><heading>Time</heading>
        <content><p>A <i>tort</i> claim.</p><p>Second paragraph.</p></content>
      </section>
      <section identifier="/us/usc/t29/s2401"><heading>Another title</heading></section>
    </main></uslm>"""))
    codes.publish(tmp_path, "us-code", rows, {"url": codes.USLM})
    artifact = tmp_path / "us-code.jsonl"
    first, second = map(json.loads, artifact.read_text(encoding="utf-8").splitlines())
    assert first["citation"] == "28 U.S.C. § 2401"
    assert "A tort claim.\nSecond paragraph." in first["text"]
    assert first["pi_relevant"] and not second["pi_relevant"]
    manifest = json.loads((tmp_path / "us-code.manifest.json").read_text())
    assert manifest["records"] == 2 and manifest["pi_records"] == 1
    assert manifest["sha256"] == hashlib.sha256(artifact.read_bytes()).hexdigest()


def test_cfr_keeps_sections_and_appendices():
    section, appendix = codes.cfr_rows(io.BytesIO(b"""
    <ECFR><DIV1 TYPE="TITLE"><DIV5 TYPE="PART">
      <DIV8 TYPE="SECTION" N="&#167; 1.1" NODE="sec">
        <HEAD>Definitions.</HEAD><P><I>Agency</I> means agency.</P>
        <TABLE><ROW><ENTRY>Column One</ENTRY><ENTRY>Column Two</ENTRY></ROW></TABLE>
      </DIV8>
      <DIV9 TYPE="APPENDIX" N="Appendix A to Part 1" NODE="appendix">
        <HEAD>Appendix A</HEAD><P>Appendix text.</P>
      </DIV9>
    </DIV5></DIV1></ECFR>"""), 1)
    assert section["source_url"].endswith("/title-1/section-1.1")
    assert section["citation"] == "1 CFR § 1.1"
    assert "Agency means agency." in section["text"]
    assert "Column One\nColumn Two" in section["text"]
    assert appendix["citation"] == "1 CFR Appendix A to Part 1"


def test_usc_keeps_grouped_and_appendix_authorities():
    rows = list(codes.usc_rows(io.BytesIO(b"""
    <uslm>
      <section identifier="/us/usc/t18/s1 /us/usc/t18/s2"><heading>Repealed.</heading></section>
      <section identifier="/us/usc/t18a/pl/91/538/s1"><heading>Procedure</heading></section>
      <courtRule identifier="/us/usc/t18a/courtRules/Crim/rule1">
        <num value="1">Rule 1.</num><heading>Scope</heading><content>Text</content>
      </courtRule>
    </uslm>"""), archive_title="18"))
    assert [row["section"] for row in rows] == ["1", "2", "1", "1"]
    assert rows[2]["citation"] == "18 U.S.C. App. § 1 (Pub. L. 91-538)"
    assert rows[3]["kind"] == "court_rule"
    assert rows[3]["citation"].endswith("(Crim)")


def test_state_parser_preserves_text_and_rejects_bad_hash(tmp_path):
    raw = tmp_path / "statutes.jsonl.gz"
    text = "  Be it enacted.\n"
    row = {"id": "test-law", "jurisdiction": "ny", "text": text, "section": "7",
           "citation": "N.Y. Law § 7", "sha256": codes.digest(text)}
    with gzip.open(raw, "wt", encoding="utf-8") as out:
        out.write(json.dumps(row) + "\n")
        out.write(json.dumps({**row, "sha256": "bad"}) + "\n")
    rows = codes.state_rows(raw, "ny")
    assert next(rows)["text"] == text
    with pytest.raises(ValueError, match="checksum"):
        next(rows)
    with pytest.raises(ValueError, match="Unexpected jurisdiction"):
        next(codes.state_rows(raw, "ca"))


def test_bad_download_never_becomes_a_cached_file(tmp_path, monkeypatch):
    class Response(io.BytesIO):
        headers = {"Content-Length": "10"}

    path = tmp_path / "source.xml"
    monkeypatch.setattr(codes, "open_url", lambda _: Response(b"truncated"))
    with pytest.raises(ValueError, match="Incomplete"):
        codes.download("https://example.test/source", path)
    assert not list(tmp_path.iterdir())


def test_curated_pi_citation_is_jurisdiction_scoped(tmp_path):
    base = {"section": "12-301", "citation": "D.C. Code § 12-301",
            "title": "Time", "text": "Three years.", "kind": "statute", "law_code": None}
    codes.publish(tmp_path, "sample", [
        {**base, "id": "dc", "jurisdiction": "DC"},
        {**base, "id": "ca", "jurisdiction": "CA"},
    ], {})
    artifact = (tmp_path / "sample.jsonl").read_text(encoding="utf-8")
    first, second = map(json.loads, artifact.splitlines())
    assert first["pi_relevant"] and "statute_of_limitations" in first["pi_tags"]
    assert not second["pi_relevant"]


def test_resume_skips_matching_complete_shard(tmp_path, monkeypatch):
    calls = []
    requests = []

    class Response(io.BytesIO):
        headers = {"Content-Length": "7"}

    def open_url(url):
        requests.append(url)
        return Response(b"fixture")

    def read(_):
        calls.append(True)
        yield {"id": "1", "section": "1", "title": "Title", "text": "Text",
               "kind": "statute", "law_code": None}

    raw = tmp_path / "local.xml"
    url = "https://example.test/source.xml"
    monkeypatch.setattr(codes, "open_url", open_url)
    codes.collect(tmp_path, "source", url, raw, read)
    codes.collect(tmp_path, "source", url, raw, read)
    assert len(calls) == 1
    (tmp_path / "source.jsonl").write_text("")
    codes.collect(tmp_path, "source", url, raw, read)
    assert len(calls) == 2
    assert requests == [url]


def test_coverage_distinguishes_available_and_missing(tmp_path):
    codes.write_coverage(tmp_path, {"dc": {"feed": "sample"}}, {}, running=True)
    report = json.loads((tmp_path / "coverage.json").read_text(encoding="utf-8"))
    assert report["running"]
    assert report["state_statutes"]["dc"]["status"] == "not_collected"
    assert report["state_statutes"]["ky"]["status"] == "no_source_in_selected_feeds"
    assert len(report["ecfr_titles_not_collected"]) == 49
    assert 35 not in report["ecfr_titles_not_collected"]
