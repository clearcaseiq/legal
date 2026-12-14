"""Parse official California Leginfo bulk statute tables (CIV / CCP / GOV).

Source: https://downloads.leginfo.legislature.ca.gov/
License: public domain (Cal. Gov. Code § 10248.5).
"""

from __future__ import annotations

import hashlib
import re
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from html import unescape
from pathlib import Path
from typing import Iterable, Iterator
from zipfile import ZipFile

from ..schemas import RetrievalDocument
from .pi_seed import claim_types_for, seed_section_keys, topic_for
from .pi_tags import tag_pi

LEGINFO_BASE = "https://downloads.leginfo.legislature.ca.gov"
SOURCE_ID = "leginfo_ca"
LICENSE_ID = "public_domain_gov_code_10248_5"

# All California Codes (+ Constitution) in the Leginfo dump — collect every section.
ALL_CA_CODES: dict[str, str] = {
    "BPC": "Business and Professions Code",
    "CIV": "Civil Code",
    "CCP": "Code of Civil Procedure",
    "COM": "Commercial Code",
    "CORP": "Corporations Code",
    "EDC": "Education Code",
    "ELEC": "Elections Code",
    "EVID": "Evidence Code",
    "FAM": "Family Code",
    "FIN": "Financial Code",
    "FGC": "Fish and Game Code",
    "FAC": "Food and Agricultural Code",
    "GOV": "Government Code",
    "HNC": "Harbors and Navigation Code",
    "HSC": "Health and Safety Code",
    "INS": "Insurance Code",
    "LAB": "Labor Code",
    "MVC": "Military and Veterans Code",
    "PEN": "Penal Code",
    "PROB": "Probate Code",
    "PCC": "Public Contract Code",
    "PRC": "Public Resources Code",
    "PUC": "Public Utilities Code",
    "RTC": "Revenue and Taxation Code",
    "SHC": "Streets and Highways Code",
    "UIC": "Unemployment Insurance Code",
    "VEH": "Vehicle Code",
    "WAT": "Water Code",
    "WIC": "Welfare and Institutions Code",
    "CONS": "California Constitution",
}

SECTION_FIELDS = [
    "id",
    "law_code",
    "section_num",
    "op_statues",
    "op_chapter",
    "op_section",
    "effective_date",
    "law_section_version_id",
    "division",
    "title",
    "part",
    "chapter",
    "article",
    "history",
    "lob_file",
    "active_flg",
    "trans_uid",
    "trans_update",
]


@dataclass(frozen=True)
class LeginfoSection:
    law_code: str
    section_num: str
    effective_date: str
    history: str
    body: str
    lob_file: str
    law_section_version_id: str
    division: str = ""
    title: str = ""
    part: str = ""
    chapter: str = ""
    article: str = ""
    trans_update: str = ""

    @property
    def citation(self) -> str:
        code = self.law_code.upper()
        label = {
            "CIV": "Cal. Civ. Code",
            "CCP": "Cal. Code Civ. Proc.",
            "GOV": "Cal. Gov. Code",
            "INS": "Cal. Ins. Code",
            "EVID": "Cal. Evid. Code",
        }.get(code, f"Cal. {code}")
        return f"{label} § {self.section_num.rstrip('.')}"

    @property
    def canonical_url(self) -> str:
        # Leginfo web deep-links use code + section; keep stable for citations.
        sec = self.section_num.rstrip(".")
        return (
            "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml"
            f"?lawCode={self.law_code.upper()}&sectionNum={sec}"
        )


def session_zip_url(as_of: datetime | None = None) -> str:
    """Odd-year legislative session zip (e.g. 2025–2026 → pubinfo_2025.zip)."""
    when = as_of or datetime.now(timezone.utc)
    year = when.year
    session_year = year if year % 2 == 1 else year - 1
    return f"{LEGINFO_BASE}/pubinfo_{session_year}.zip"


def strip_backticks(value: str) -> str:
    if value.startswith("`") and value.endswith("`") and len(value) >= 2:
        return value[1:-1]
    return value


def parse_tsv_row(line: str, field_names: list[str]) -> dict[str, str]:
    parts = line.rstrip("\n").rstrip("\r").split("\t")
    row: dict[str, str] = {}
    for i, name in enumerate(field_names):
        row[name] = strip_backticks(parts[i]) if i < len(parts) else ""
    return row


def caml_to_text(xml_content: str) -> str:
    """Convert Legislative Counsel CAML/HTML-ish LOB content to plain text."""
    if not xml_content:
        return ""
    text = xml_content
    text = re.sub(r"<caml:Content[^>]*>", "", text, flags=re.IGNORECASE)
    text = re.sub(r"</caml:Content>", "", text, flags=re.IGNORECASE)
    text = re.sub(r'<span\s+class="EnSpace"\s*/?\s*>', " ", text, flags=re.IGNORECASE)
    text = re.sub(r"</?p[^>]*>", "\n\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"</?(?:i|b|em|strong|u|span|div|font)[^>]*>", "", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", "", text)
    text = unescape(text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def chunk_text(text: str, chunk_size: int = 1600, overlap: int = 200) -> Iterable[str]:
    start = 0
    length = len(text)
    while start < length:
        end = min(length, start + chunk_size)
        yield text[start:end]
        if end >= length:
            break
        start = max(0, end - overlap)


def download_session_zip(dest: Path, url: str | None = None, timeout: int = 600) -> dict[str, str]:
    """Download Leginfo session zip with stdlib urllib (OS trust store)."""
    target_url = url or session_zip_url()
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(target_url, headers={"User-Agent": "ClearCaseIQ-LegalKnowledge/1.0"})
    hasher = hashlib.sha256()
    last_modified = ""
    content_length = ""
    with urllib.request.urlopen(req, timeout=timeout) as response, dest.open("wb") as out:
        last_modified = response.headers.get("Last-Modified", "")
        content_length = response.headers.get("Content-Length", "")
        while True:
            block = response.read(1024 * 1024)
            if not block:
                break
            hasher.update(block)
            out.write(block)
    return {
        "url": target_url,
        "path": str(dest),
        "sha256": hasher.hexdigest(),
        "last_modified": last_modified,
        "content_length": content_length,
        "retrieved_at": datetime.now(timezone.utc).isoformat(),
    }


def _read_lob(zf: ZipFile, lob_name: str) -> str:
    name = lob_name.strip()
    if not name:
        return ""
    # Leginfo stores LOBs at zip root; tolerate nested paths.
    candidates = [name, name.lstrip("./")]
    for candidate in candidates:
        try:
            with zf.open(candidate) as handle:
                raw = handle.read()
        except KeyError:
            continue
        if raw[:2] == b"PK":
            # Unexpected binary (docx); skip rather than corrupt the corpus.
            return ""
        return caml_to_text(raw.decode("utf-8", errors="replace"))
    return ""


def iter_sections_from_zip(
    zip_path: Path,
    *,
    codes: set[str] | None = None,
    section_keys: set[tuple[str, str]] | None = None,
    active_only: bool = True,
) -> Iterator[LeginfoSection]:
    """Yield active statute sections from a Leginfo pubinfo_*.zip."""
    codes_upper = {c.upper() for c in codes} if codes else None
    with ZipFile(zip_path) as zf:
        names = {n.upper(): n for n in zf.namelist()}
        dat_name = names.get("LAW_SECTION_TBL.DAT")
        if not dat_name:
            raise FileNotFoundError("LAW_SECTION_TBL.dat not found in Leginfo zip")

        with zf.open(dat_name) as handle:
            for raw_line in handle:
                line = raw_line.decode("utf-8", errors="replace")
                if not line.strip():
                    continue
                row = parse_tsv_row(line, SECTION_FIELDS)
                if active_only and row.get("active_flg", "Y") != "Y":
                    continue
                law_code = row.get("law_code", "").upper()
                if codes_upper and law_code not in codes_upper:
                    continue
                section_num = row.get("section_num", "").strip()
                if not section_num:
                    continue
                if section_keys is not None:
                    key = (law_code, section_num.rstrip("."))
                    if key not in section_keys:
                        continue

                body = _read_lob(zf, row.get("lob_file", ""))
                if not body:
                    continue

                yield LeginfoSection(
                    law_code=law_code,
                    section_num=section_num,
                    effective_date=row.get("effective_date", "").strip(),
                    history=row.get("history", "").strip(),
                    body=body,
                    lob_file=row.get("lob_file", "").strip(),
                    law_section_version_id=row.get("law_section_version_id", "").strip(),
                    division=row.get("division", "").strip(),
                    title=row.get("title", "").strip(),
                    part=row.get("part", "").strip(),
                    chapter=row.get("chapter", "").strip(),
                    article=row.get("article", "").strip(),
                    trans_update=row.get("trans_update", "").strip(),
                )


def sections_to_documents(
    sections: Iterable[LeginfoSection],
    *,
    ingest_id: str | None = None,
    source_version: str | None = None,
    retrieved_at: str | None = None,
    seed_only_claim_types: bool = True,
) -> list[RetrievalDocument]:
    """Convert statute sections into retrieval chunks with provenance + PI tags.

    Full corpus is stored. `pi_relevant` / `pi_tags` enable PI filtering later.
    """
    documents: list[RetrievalDocument] = []
    seed_keys = seed_section_keys()
    retrieved_at = retrieved_at or datetime.now(timezone.utc).isoformat()

    for section in sections:
        key = (section.law_code.upper(), section.section_num.rstrip("."))
        is_seed = key in seed_keys
        claim_types = claim_types_for(section.law_code, section.section_num) if is_seed else ()
        topic = topic_for(section.law_code, section.section_num)
        code_name = ALL_CA_CODES.get(section.law_code.upper(), section.law_code)
        title = topic or f"{code_name} § {section.section_num.rstrip('.')}"

        history_suffix = f"\n\n(History: {section.history})" if section.history else ""
        full_body = f"{section.citation}\n\n{section.body}{history_suffix}".strip()
        pi = tag_pi(
            law_code=section.law_code,
            section_num=section.section_num,
            title=title,
            body=full_body,
            doc_type="legislation",
        )

        for chunk_index, chunk in enumerate(chunk_text(full_body)):
            digest = hashlib.sha1(
                f"{SOURCE_ID}:{section.law_code}:{section.section_num}:{section.law_section_version_id}:{chunk_index}".encode()
            ).hexdigest()
            if is_seed and claim_types:
                primary_claim = claim_types[0] if seed_only_claim_types else ",".join(claim_types)
            elif pi.pi_relevant:
                primary_claim = "personal_injury"
            else:
                primary_claim = None
            documents.append(
                RetrievalDocument(
                    external_id=f"leginfo:{section.law_code}:{section.section_num.rstrip('.')}:{chunk_index}:{digest[:12]}",
                    source=SOURCE_ID,
                    title=title,
                    citation=section.citation,
                    jurisdiction="CA",
                    claim_type=primary_claim,
                    body=chunk,
                    metadata={
                        "license": LICENSE_ID,
                        "doc_type": "legislation",
                        "law_code": section.law_code,
                        "code_name": code_name,
                        "section_num": section.section_num,
                        "effective_date": section.effective_date or None,
                        "canonical_url": section.canonical_url,
                        "lob_file": section.lob_file,
                        "law_section_version_id": section.law_section_version_id,
                        "trans_update": section.trans_update or None,
                        "chunk_index": chunk_index,
                        "is_pi_seed": is_seed,
                        "claim_types": list(claim_types) if claim_types else list(pi.pi_tags),
                        "pi_relevant": pi.pi_relevant,
                        "pi_tags": list(pi.pi_tags),
                        "pi_score": pi.pi_score,
                        "pi_reason": pi.reason,
                        "ingest_id": ingest_id,
                        "source_version": source_version,
                        "retrieved_at": retrieved_at,
                        "division": section.division or None,
                        "chapter": section.chapter or None,
                        "article": section.article or None,
                        "provider": "leginfo_ca",
                    },
                )
            )
    return documents
