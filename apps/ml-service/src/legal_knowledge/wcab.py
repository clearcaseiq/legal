"""California WCAB decisions (LDH US/CA-WCAB equivalent).

Public listings from the Department of Industrial Relations:
  - En banc: https://www.dir.ca.gov/wcab/wcab_enbanc.htm
  - Significant panel: https://www.dir.ca.gov/WCAB/wcab_panel.htm
  - Panel decisions: https://www.dir.ca.gov/WCAB/wcab-Decisions.htm

License: public domain government edicts. First-party collector — no AGPL import.
"""

from __future__ import annotations

import hashlib
import html as html_lib
import io
import re
import time
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Iterator, Literal
from urllib.parse import quote, urljoin, urlsplit, urlunsplit

from ..schemas import RetrievalDocument
from .leginfo import chunk_text
from .pi_tags import tag_pi

SOURCE_ID = "ca_wcab"
LICENSE_ID = "public_domain_wcab"
LDH_SOURCE = "US/CA-WCAB"
USER_AGENT = "ClearCaseIQ-LegalKnowledge/1.0 (+https://clearcaseiq.com)"
BASE = "https://www.dir.ca.gov"

LISTINGS: dict[str, tuple[str, Literal["en_banc", "significant_panel", "panel"]]] = {
    "en_banc": (f"{BASE}/wcab/wcab_enbanc.htm", "en_banc"),
    "significant_panel": (f"{BASE}/WCAB/wcab_panel.htm", "significant_panel"),
    "panel": (f"{BASE}/WCAB/wcab-Decisions.htm", "panel"),
}

DecisionSeries = Literal["en_banc", "significant_panel", "panel"]


@dataclass(frozen=True)
class WcabDecision:
    decision_id: str
    series: DecisionSeries
    title: str
    text: str
    date: str | None
    url: str
    citation: str | None
    reporter_citation: str | None
    case_numbers: tuple[str, ...]
    summary: str | None


def _http_get(url: str, *, binary: bool = False, retries: int = 3, delay: float = 0.35) -> bytes | str:
    last_err: Exception | None = None
    for attempt in range(retries + 1):
        time.sleep(delay if attempt else 0.05)
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "application/pdf,*/*" if binary else "text/html,application/xhtml+xml",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=120) as response:
                data = response.read()
            return data if binary else data.decode("utf-8", errors="replace")
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            time.sleep(min(8, 2**attempt))
    if last_err:
        raise last_err
    return b"" if binary else ""


def _clean(text: str) -> str:
    text = html_lib.unescape(text or "")
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _quote_pdf_url(url: str) -> str:
    """Percent-encode path spaces/unsafe chars; DIR panel filenames often contain spaces."""
    parts = urlsplit(url)
    path = quote(parts.path, safe="/")
    return urlunsplit((parts.scheme, parts.netloc, path, parts.query, parts.fragment))


def _normalize_pdf_url(href: str, page_url: str) -> str | None:
    href = (href or "").strip()
    if not href or ".pdf" not in href.lower():
        return None
    # DIR staging host appears in a few anchors and does not resolve publicly.
    if "oak01web" in href.lower():
        return None
    if href.startswith("http://") or href.startswith("https://"):
        return _quote_pdf_url(href.replace("http://", "https://", 1))
    if href.startswith("/"):
        return _quote_pdf_url(urljoin(BASE, href))
    return _quote_pdf_url(urljoin(page_url, href))


def _path_digest(url: str) -> str:
    # Filenames are not unique keys across path variants; digest the case-folded path.
    path = re.sub(r"^https?://[^/]+", "", url).lower()
    path = re.sub(r"/+", "/", path)
    return hashlib.sha1(path.encode()).hexdigest()[:6]


def _parse_date(raw: str) -> str | None:
    raw = (raw or "").strip()
    m = re.match(r"(\d{1,2})/(\d{1,2})/(\d{4})", raw)
    if m:
        mm, dd, yyyy = int(m.group(1)), int(m.group(2)), int(m.group(3))
        return f"{yyyy}-{mm:02d}-{dd:02d}"
    m = re.match(
        r"(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s+(\d{4})",
        raw,
        re.I,
    )
    if not m:
        return None
    months = {
        "january": 1,
        "february": 2,
        "march": 3,
        "april": 4,
        "may": 5,
        "june": 6,
        "july": 7,
        "august": 8,
        "september": 9,
        "october": 10,
        "november": 11,
        "december": 12,
    }
    mm = months[m.group(1).lower()]
    return f"{int(m.group(3))}-{mm:02d}-{int(m.group(2)):02d}"


def _extract_case_numbers(text: str) -> tuple[str, ...]:
    found = re.findall(r"\bADJ\d+\b", text or "", flags=re.I)
    # Preserve order, unique
    seen: set[str] = set()
    out: list[str] = []
    for item in found:
        key = item.upper()
        if key not in seen:
            seen.add(key)
            out.append(key)
    return tuple(out)


def _extract_wcab_citation(text: str, series: DecisionSeries) -> str | None:
    if series == "en_banc":
        m = re.search(r"\b(\d{4}-EB-?\d+)\b", text, re.I)
        if not m:
            return None
        raw = m.group(1).upper()
        return re.sub(r"EB(?!-)", "EB-", raw)
    if series == "significant_panel":
        m = re.search(r"\b(\d{4}-SPD-?\d+)\b", text, re.I)
        if not m:
            return None
        raw = m.group(1).upper()
        return re.sub(r"SPD(?!-)", "SPD-", raw)
    return None


def _extract_reporter(text: str) -> str | None:
    m = re.search(r"\b(\d+\s+Cal\.?\s*Comp\.?\s*Cases?\s*\d*)\b", text, re.I)
    return re.sub(r"\s+", " ", m.group(1)).strip() if m else None


def _row_cells(row_html: str) -> list[str]:
    cells = re.findall(r"<td\b[^>]*>(.*?)</td>", row_html, flags=re.I | re.S)
    return cells


def parse_listing_html(html: str, *, page_url: str, series: DecisionSeries) -> list[dict]:
    """Parse DIR WCAB listing tables into decision metadata dicts."""
    # Recover rows even when some opening <tr> tags are missing (panel page).
    parts = re.split(r"</tr\s*>", html, flags=re.I)
    rows: list[dict] = []
    seen_urls: set[str] = set()

    for part in parts:
        if ".pdf" not in part.lower():
            continue
        # Ensure we only look at the last table-row fragment
        row = part
        if "<tr" in part.lower():
            row = re.split(r"<tr\b[^>]*>", part, flags=re.I)[-1]
        cells = _row_cells(row)
        if not cells:
            continue

        href_m = re.search(r'href=["\']([^"\']+\.pdf)["\']', row, flags=re.I)
        if not href_m:
            continue
        pdf_url = _normalize_pdf_url(href_m.group(1), page_url)
        if not pdf_url:
            continue
        # Dedup path variants of the same file (…/Steve_Hoddinott.pdf vs SteveHoddinott.pdf
        # still kept as distinct if paths differ after normalize).
        key = pdf_url.lower()
        if key in seen_urls:
            continue
        seen_urls.add(key)

        link_text = _clean(re.search(r"<a\b[^>]*>(.*?)</a>", row, flags=re.I | re.S).group(1)) if re.search(r"<a\b", row, re.I) else ""
        cell_texts = [_clean(c) for c in cells]
        joined = "\n".join(cell_texts)

        date = None
        if series == "panel" and cell_texts:
            date = _parse_date(cell_texts[0])
        if not date:
            for ct in cell_texts:
                date = _parse_date(ct)
                if date:
                    break

        title = link_text or (cell_texts[1] if len(cell_texts) > 1 else cell_texts[0])
        title = re.sub(r"\s+", " ", title).strip()
        # Caption often continues after the anchor in the same cell
        if series == "panel" and len(cell_texts) > 1:
            caption = cell_texts[1]
            if caption and caption.lower() not in title.lower():
                title = f"{title} — {caption}" if title else caption

        citation = _extract_wcab_citation(joined, series)
        reporter = _extract_reporter(joined)
        case_numbers = _extract_case_numbers(joined)

        # Summary: longest cell that isn't the date/title/citation line
        summary = None
        for ct in sorted(cell_texts, key=len, reverse=True):
            if len(ct) < 80:
                continue
            if ct == title or _parse_date(ct):
                continue
            if re.fullmatch(r"\d{4}-(EB|SPD)-?\d+", ct, re.I):
                continue
            summary = ct
            break

        digest = _path_digest(pdf_url)
        series_tag = {"en_banc": "EN_BANC", "significant_panel": "SPD", "panel": "PANEL"}[series]
        decision_id = f"US-CA-WCAB-{series_tag}-{digest}"
        if citation:
            decision_id = f"US-CA-WCAB-{citation.upper()}-{digest}"

        rows.append(
            {
                "decision_id": decision_id,
                "series": series,
                "title": title[:400] or decision_id,
                "date": date,
                "url": pdf_url,
                "citation": citation,
                "reporter_citation": reporter,
                "case_numbers": list(case_numbers),
                "summary": summary,
            }
        )
    return rows


def extract_pdf_text(pdf_bytes: bytes) -> str:
    if not pdf_bytes:
        return ""
    try:
        from pypdf import PdfReader  # type: ignore
    except ImportError:
        return ""
    try:
        reader = PdfReader(io.BytesIO(pdf_bytes))
        parts = [page.extract_text() or "" for page in reader.pages]
        return _clean("\n".join(parts))
    except Exception:
        return ""


def decision_body(meta: dict, pdf_text: str) -> str:
    if pdf_text and len(pdf_text) >= 200:
        return pdf_text
    parts = [
        f"WCAB {meta['series'].replace('_', ' ')} decision",
        meta.get("title") or "",
    ]
    if meta.get("citation"):
        parts.append(f"Citation: {meta['citation']}")
    if meta.get("reporter_citation"):
        parts.append(f"Reporter: {meta['reporter_citation']}")
    if meta.get("case_numbers"):
        parts.append("Case numbers: " + ", ".join(meta["case_numbers"]))
    if meta.get("summary"):
        parts.extend(["", "Summary:", meta["summary"]])
    parts.extend(
        [
            "",
            "Full decision PDF:",
            meta.get("url") or "",
        ]
    )
    return "\n".join(p for p in parts if p is not None).strip()


def fetch_listing(series_key: str) -> list[dict]:
    url, series = LISTINGS[series_key]
    html = str(_http_get(url, binary=False))
    return parse_listing_html(html, page_url=url, series=series)


def iter_wcab_decisions(
    *,
    series: tuple[str, ...] = ("en_banc", "significant_panel", "panel"),
    limit: int = 0,
    fetch_pdf: bool = False,
    panel_limit: int = 0,
) -> Iterator[WcabDecision]:
    emitted = 0
    for key in series:
        if key not in LISTINGS:
            continue
        print(f"Fetching WCAB listing: {key}…", flush=True)
        try:
            rows = fetch_listing(key)
        except Exception as exc:  # noqa: BLE001
            print(f"warn: listing {key} failed: {exc}", flush=True)
            continue
        print(f"  {key}: {len(rows)} decisions", flush=True)

        series_emitted = 0
        for meta in rows:
            if key == "panel" and panel_limit and series_emitted >= panel_limit:
                break
            pdf_text = ""
            if fetch_pdf:
                try:
                    pdf_bytes = _http_get(meta["url"], binary=True)
                    if isinstance(pdf_bytes, bytes):
                        pdf_text = extract_pdf_text(pdf_bytes)
                except Exception as exc:  # noqa: BLE001
                    print(f"  warn: PDF failed {meta['decision_id']}: {exc}", flush=True)

            text = decision_body(meta, pdf_text)
            if len(text) < 60:
                continue
            yield WcabDecision(
                decision_id=meta["decision_id"],
                series=meta["series"],
                title=meta["title"],
                text=text,
                date=meta.get("date"),
                url=meta["url"],
                citation=meta.get("citation"),
                reporter_citation=meta.get("reporter_citation"),
                case_numbers=tuple(meta.get("case_numbers") or ()),
                summary=meta.get("summary"),
            )
            emitted += 1
            series_emitted += 1
            if limit and emitted >= limit:
                return


def decision_to_documents(
    decision: WcabDecision,
    *,
    ingest_id: str | None = None,
) -> list[RetrievalDocument]:
    # Workers' comp is always PI-adjacent for ClearCaseIQ retrieval.
    pi = tag_pi(title=decision.title, body=decision.text, doc_type="case_law")
    if not pi.pi_relevant:
        # Force workers_comp tag for WCAB corpus
        from .pi_tags import PiTagResult

        tags = list(pi.pi_tags) + (["workers_comp"] if "workers_comp" not in pi.pi_tags else [])
        pi = PiTagResult(
            pi_relevant=True,
            pi_tags=tuple(tags),
            pi_score=max(pi.pi_score, 0.7),
            reason=(pi.reason + ",wcab_source" if pi.reason != "none" else "wcab_source"),
        )

    retrieved_at = datetime.now(timezone.utc).isoformat()
    citation = decision.citation or decision.reporter_citation or decision.title
    docs: list[RetrievalDocument] = []
    for chunk_index, chunk in enumerate(chunk_text(decision.text)):
        digest = hashlib.sha1(
            f"{SOURCE_ID}:{decision.decision_id}:{chunk_index}".encode()
        ).hexdigest()
        docs.append(
            RetrievalDocument(
                external_id=f"{SOURCE_ID}:{decision.decision_id}:{chunk_index}:{digest[:12]}",
                source=SOURCE_ID,
                title=decision.title,
                citation=citation,
                jurisdiction="CA",
                claim_type="workers_comp",
                body=chunk,
                metadata={
                    "provider": "ca_dir_wcab",
                    "ldh_source": LDH_SOURCE,
                    "doc_type": "case_law",
                    "decision_series": decision.series,
                    "canonical_url": decision.url,
                    "date": decision.date,
                    "court": "California Workers' Compensation Appeals Board",
                    "case_numbers": list(decision.case_numbers),
                    "reporter_citation": decision.reporter_citation,
                    "license": LICENSE_ID,
                    "chunk_index": chunk_index,
                    "pi_relevant": True,
                    "pi_tags": list(pi.pi_tags),
                    "pi_score": pi.pi_score,
                    "pi_reason": pi.reason,
                    "ingest_id": ingest_id,
                    "retrieved_at": retrieved_at,
                    "decision_id": decision.decision_id,
                },
            )
        )
    return docs
