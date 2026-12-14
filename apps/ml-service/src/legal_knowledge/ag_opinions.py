"""California Attorney General formal opinions (LDH US/CA-AGOpinions equivalent).

Source: https://oag.ca.gov/opinions/yearly-index
License: public domain (official California government works).

First-party collector — does not import AGPL Legal Data Hunter code.
"""

from __future__ import annotations

import hashlib
import html as html_lib
import io
import re
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from typing import Iterator
from urllib.parse import urljoin

from ..schemas import RetrievalDocument
from .leginfo import chunk_text
from .pi_tags import tag_pi

BASE_URL = "https://oag.ca.gov"
INDEX_PATH = "/opinions/yearly-index"
EARLIEST_YEAR = 1976
SOURCE_ID = "ca_ag_opinions"
LICENSE_ID = "public_domain_ca_ag"
USER_AGENT = "ClearCaseIQ-LegalKnowledge/1.0 (+https://clearcaseiq.com)"


@dataclass(frozen=True)
class AgOpinion:
    opinion_number: str
    title: str
    question: str
    conclusion: str
    date: str | None
    pdf_url: str
    text: str


class _IndexTableParser(HTMLParser):
    """Minimal table scraper for the OAG yearly opinions index."""

    def __init__(self) -> None:
        super().__init__()
        self.in_table = False
        self.in_row = False
        self.in_cell = False
        self.cell_parts: list[str] = []
        self.cell_href: str | None = None
        self.row_cells: list[tuple[str, str | None]] = []
        self.rows: list[list[tuple[str, str | None]]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr = dict(attrs)
        if tag == "table":
            self.in_table = True
        elif self.in_table and tag == "tr":
            self.in_row = True
            self.row_cells = []
        elif self.in_row and tag in {"td", "th"}:
            self.in_cell = True
            self.cell_parts = []
            self.cell_href = None
        elif self.in_cell and tag == "a" and attr.get("href"):
            self.cell_href = attr["href"]

    def handle_endtag(self, tag: str) -> None:
        if tag == "table":
            self.in_table = False
        elif tag == "tr" and self.in_row:
            if self.row_cells:
                self.rows.append(self.row_cells)
            self.in_row = False
        elif tag in {"td", "th"} and self.in_cell:
            text = html_lib.unescape(" ".join(self.cell_parts))
            text = re.sub(r"\s+", " ", text).strip()
            self.row_cells.append((text, self.cell_href))
            self.in_cell = False

    def handle_data(self, data: str) -> None:
        if self.in_cell:
            self.cell_parts.append(data)


def _http_get(url: str, *, binary: bool = False, retries: int = 3, delay: float = 0.6) -> bytes | str:
    last_err: Exception | None = None
    for attempt in range(retries + 1):
        time.sleep(delay if attempt else 0.15)
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "application/pdf,*/*" if binary else "text/html,application/xhtml+xml",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=90) as response:
                data = response.read()
            return data if binary else data.decode("utf-8", errors="replace")
        except Exception as exc:  # noqa: BLE001 — retry transient OAG truncations
            last_err = exc
            # oag.ca.gov often truncates PDF bodies; prefer index Q&A over abort.
            if binary and "IncompleteRead" in type(exc).__name__:
                time.sleep(min(4, 2**attempt))
                continue
            time.sleep(2**attempt)
    if last_err and not binary:
        raise last_err
    return b"" if binary else ""


def index_url(year: int) -> str:
    return f"{BASE_URL}{INDEX_PATH}?conclusion-year%5Bvalue%5D%5Byear%5D={year}"


def parse_issued_date(raw: str) -> str | None:
    m = re.match(r"(\d{1,2})/(\d{1,2})/(\d{4})", (raw or "").strip())
    if not m:
        return None
    mm, dd, yyyy = m.group(1), m.group(2), m.group(3)
    return f"{yyyy}-{int(mm):02d}-{int(dd):02d}"


def parse_index_html(html: str) -> list[dict[str, str]]:
    parser = _IndexTableParser()
    parser.feed(html)
    docs: list[dict[str, str]] = []
    seen: set[str] = set()
    for row in parser.rows:
        if len(row) < 4:
            continue
        number, href = row[0]
        if not href or ".pdf" not in href.lower():
            continue
        number = re.sub(r"\s+", "", number)
        if not number or number in seen:
            continue
        seen.add(number)
        pdf_url = href if href.startswith("http") else urljoin(BASE_URL, href)
        docs.append(
            {
                "opinion_number": number,
                "question": row[1][0],
                "conclusion": row[2][0],
                "date": parse_issued_date(row[3][0]) or "",
                "pdf_url": pdf_url,
            }
        )
    return docs


def extract_pdf_text(pdf_bytes: bytes) -> str:
    """Extract PDF text when pypdf is installed; otherwise return empty."""
    if not pdf_bytes:
        return ""
    try:
        from pypdf import PdfReader  # type: ignore
    except ImportError:
        return ""
    try:
        reader = PdfReader(io.BytesIO(pdf_bytes))
        parts: list[str] = []
        for page in reader.pages:
            parts.append(page.extract_text() or "")
        text = "\n".join(parts)
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        text = re.sub(r"[ \t]+", " ", text)
        text = re.sub(r"\n{3,}", "\n\n", text)
        return text.strip()
    except Exception:
        return ""


def opinion_body_from_index(meta: dict[str, str], pdf_text: str) -> str:
    """Prefer full PDF text; fall back to question + conclusion from the index."""
    if pdf_text and len(pdf_text) >= 200:
        return pdf_text
    question = meta.get("question") or ""
    conclusion = meta.get("conclusion") or ""
    parts = [
        f"California Attorney General Opinion No. {meta['opinion_number']}",
        "",
        "Question:",
        question,
        "",
        "Conclusion:",
        conclusion,
    ]
    return "\n".join(parts).strip()


def fetch_year_index(year: int) -> list[dict[str, str]]:
    html = str(_http_get(index_url(year), binary=False))
    return parse_index_html(html)


def iter_ag_opinions(
    *,
    start_year: int | None = None,
    end_year: int | None = None,
    limit: int = 0,
    fetch_pdf: bool = True,
    years: list[int] | None = None,
) -> Iterator[AgOpinion]:
    current = datetime.now(timezone.utc).year
    if years:
        year_list = sorted(years, reverse=True)
    else:
        end = end_year or current
        start = start_year or EARLIEST_YEAR
        year_list = list(range(end, start - 1, -1))

    emitted = 0
    for year in year_list:
        try:
            rows = fetch_year_index(year)
        except Exception as exc:  # noqa: BLE001
            print(f"warn: year {year} index failed: {exc}", flush=True)
            continue
        print(f"Year {year}: {len(rows)} opinions", flush=True)
        for meta in rows:
            pdf_text = ""
            if fetch_pdf:
                try:
                    pdf_bytes = _http_get(meta["pdf_url"], binary=True)
                    if isinstance(pdf_bytes, bytes):
                        pdf_text = extract_pdf_text(pdf_bytes)
                except (urllib.error.URLError, TimeoutError, OSError) as exc:
                    print(f"  warn: PDF fetch failed for {meta['opinion_number']}: {exc}", flush=True)

            text = opinion_body_from_index(meta, pdf_text)
            if len(text) < 80:
                continue
            number = meta["opinion_number"]
            question = meta.get("question") or ""
            short_q = question if len(question) <= 160 else question[:157] + "..."
            title = f"California AG Opinion No. {number}"
            if short_q:
                title = f"{title} — {short_q}"
            yield AgOpinion(
                opinion_number=number,
                title=title,
                question=question,
                conclusion=meta.get("conclusion") or "",
                date=meta.get("date") or None,
                pdf_url=meta["pdf_url"],
                text=text,
            )
            emitted += 1
            if limit and emitted >= limit:
                return


def opinion_to_documents(
    opinion: AgOpinion,
    *,
    ingest_id: str | None = None,
) -> list[RetrievalDocument]:
    pi = tag_pi(title=opinion.title, body=opinion.text, doc_type="doctrine")
    retrieved_at = datetime.now(timezone.utc).isoformat()
    citation = f"{opinion.opinion_number} Ops.Cal.Atty.Gen."
    docs: list[RetrievalDocument] = []
    for chunk_index, chunk in enumerate(chunk_text(opinion.text)):
        digest = hashlib.sha1(
            f"{SOURCE_ID}:{opinion.opinion_number}:{chunk_index}".encode()
        ).hexdigest()
        docs.append(
            RetrievalDocument(
                external_id=f"{SOURCE_ID}:{opinion.opinion_number}:{chunk_index}:{digest[:12]}",
                source=SOURCE_ID,
                title=opinion.title,
                citation=citation,
                jurisdiction="CA",
                claim_type="personal_injury" if pi.pi_relevant else None,
                body=chunk,
                metadata={
                    "provider": "ca_oag",
                    "ldh_source": "US/CA-AGOpinions",
                    "doc_type": "doctrine",
                    "canonical_url": opinion.pdf_url,
                    "date": opinion.date,
                    "opinion_number": opinion.opinion_number,
                    "license": LICENSE_ID,
                    "chunk_index": chunk_index,
                    "pi_relevant": pi.pi_relevant,
                    "pi_tags": list(pi.pi_tags),
                    "pi_score": pi.pi_score,
                    "pi_reason": pi.reason,
                    "ingest_id": ingest_id,
                    "retrieved_at": retrieved_at,
                    "question": opinion.question[:500] if opinion.question else None,
                },
            )
        )
    return docs


def cache_index_sample(cache_dir: Path, *, year: int = 2024) -> Path:
    """Write a small JSONL of index rows for offline tests / smoke."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    out = cache_dir / f"ca_ag_opinions_index_{year}.jsonl"
    rows = fetch_year_index(year)
    with out.open("w", encoding="utf-8") as handle:
        import json

        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    return out
