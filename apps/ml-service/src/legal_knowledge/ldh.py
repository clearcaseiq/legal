"""Legal Data Hunter adapter — normalize their exports into ClearCaseIQ chunks.

Legal Data Hunter (https://legaldatahunter.com / worldwidelaw/legal-sources)
collects official law worldwide. Collectors are AGPL-3.0: run them *out of
process* (or use the hosted Search API) and import only normalized JSON here.
Do not import LDH Python packages into the ClearCaseIQ app binary.
"""

from __future__ import annotations

import hashlib
import json
import os
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Iterator

from ..schemas import RetrievalDocument
from .leginfo import chunk_text
from .pi_tags import tag_pi

LDH_SEARCH_URL = os.getenv("LDH_SEARCH_URL", "https://legaldatahunter.com/v1/search")
LDH_API_KEY = os.getenv("LDH_API_KEY")

# First-wave USA sources to collect (CA first, then expand).
LDH_USA_PRIORITY_SOURCES: tuple[str, ...] = (
    # California — start here
    "US/CA-Legislation",
    "US/CA-Courts",
    "US/CA-AdminCode",
    "US/CA-AGOpinions",
    # National bulk useful for CA PI + later states
    "US/CourtListenerBulk",
    "US/CourtListener",
    "US/USCode",
    "US/eCFR",
    "US/FederalRegister",
    "US/LegiScan",
    "US/OpenStates",
    "US/GovInfo",
)

CA_LDH_SOURCES: tuple[str, ...] = (
    "US/CA-Legislation",
    "US/CA-Courts",
    "US/CA-AdminCode",
    "US/CA-AGOpinions",
    "US/CA-CPUC",
    "US/CA-LegalEthics",
    "US/CA-WCAB",
)


@dataclass(frozen=True)
class LdhDocument:
    source: str
    source_id: str
    doc_type: str
    title: str
    text: str
    url: str | None
    date: str | None
    country: str
    jurisdiction: str | None
    court: str | None
    case_number: str | None
    law_code: str | None
    section_num: str | None
    raw: dict[str, Any]


def parse_ldh_record(raw: dict[str, Any]) -> LdhDocument | None:
    """Accept LDH collector normalize() output or Search API hit shapes."""
    if not isinstance(raw, dict):
        return None

    # Collector schema
    source = str(raw.get("_source") or raw.get("source") or "").strip()
    source_id = str(raw.get("_id") or raw.get("source_id") or "").strip()
    doc_type = str(raw.get("_type") or raw.get("namespace") or "legislation").strip()
    title = str(raw.get("title") or "").strip()
    text = str(raw.get("text") or raw.get("snippet") or "").strip()
    if not source or not source_id or not text:
        return None

    country = str(raw.get("country") or _country_from_source(source)).upper()
    jurisdiction = raw.get("jurisdiction")
    if not jurisdiction and country == "US":
        jurisdiction = _subdivision_from_source(source) or "US"

    return LdhDocument(
        source=source,
        source_id=source_id,
        doc_type=doc_type if doc_type in {"legislation", "case_law", "doctrine"} else "legislation",
        title=title or source_id,
        text=text,
        url=(str(raw["url"]).strip() if raw.get("url") else None),
        date=(str(raw["date"]).strip() if raw.get("date") else None),
        country=country,
        jurisdiction=str(jurisdiction) if jurisdiction else None,
        court=(str(raw["court"]).strip() if raw.get("court") else None),
        case_number=(str(raw.get("case_number") or "").strip() or None),
        law_code=(str(raw.get("law_code") or "").strip().upper() or None),
        section_num=(str(raw.get("section_num") or "").strip() or None),
        raw=raw,
    )


def ldh_to_documents(
    docs: Iterable[LdhDocument],
    *,
    ingest_id: str | None = None,
    retrieved_at: str | None = None,
) -> list[RetrievalDocument]:
    retrieved_at = retrieved_at or datetime.now(timezone.utc).isoformat()
    out: list[RetrievalDocument] = []
    for doc in docs:
        pi = tag_pi(
            law_code=doc.law_code,
            section_num=doc.section_num,
            title=doc.title,
            body=doc.text,
            doc_type=doc.doc_type,
        )
        citation = _citation_for(doc)
        jurisdiction = _normalize_jurisdiction(doc)
        for chunk_index, chunk in enumerate(chunk_text(doc.text)):
            digest = hashlib.sha1(
                f"ldh:{doc.source}:{doc.source_id}:{chunk_index}:{chunk[:80]}".encode()
            ).hexdigest()
            out.append(
                RetrievalDocument(
                    external_id=f"ldh:{doc.source}:{doc.source_id}:{chunk_index}:{digest[:12]}",
                    source=f"ldh:{doc.source}",
                    title=doc.title,
                    citation=citation,
                    jurisdiction=jurisdiction,
                    claim_type="personal_injury" if pi.pi_relevant else None,
                    body=chunk,
                    metadata={
                        "provider": "legal_data_hunter",
                        "ldh_source": doc.source,
                        "ldh_id": doc.source_id,
                        "doc_type": doc.doc_type,
                        "canonical_url": doc.url,
                        "date": doc.date,
                        "country": doc.country,
                        "court": doc.court,
                        "case_number": doc.case_number,
                        "law_code": doc.law_code,
                        "section_num": doc.section_num,
                        "chunk_index": chunk_index,
                        "pi_relevant": pi.pi_relevant,
                        "pi_tags": list(pi.pi_tags),
                        "pi_score": pi.pi_score,
                        "pi_reason": pi.reason,
                        "ingest_id": ingest_id,
                        "retrieved_at": retrieved_at,
                    },
                )
            )
    return out


def iter_ldh_jsonl(path: Path) -> Iterator[LdhDocument]:
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                raw = json.loads(line)
            except json.JSONDecodeError:
                continue
            # Some exporters wrap records
            if isinstance(raw, dict) and "document" in raw and isinstance(raw["document"], dict):
                raw = raw["document"]
            parsed = parse_ldh_record(raw)
            if parsed:
                yield parsed


def search_ldh(
    query: str,
    *,
    namespace: str = "legislation",
    country: list[str] | None = None,
    source: list[str] | None = None,
    top_k: int = 10,
    result_detail: str = "full_text",
    api_key: str | None = None,
    subdivision: str | None = None,
) -> list[LdhDocument]:
    """Call Legal Data Hunter hosted Search API (optional bridge).

    Requires LDH_API_KEY (or api_key=). Used for gap-fill / demos — production
    attorney answers should prefer first-party indexed chunks with provenance.
    """
    key = api_key or LDH_API_KEY
    if not key:
        raise RuntimeError("LDH_API_KEY is not set")

    payload: dict[str, Any] = {
        "q": query,
        "namespace": namespace,
        "top_k": top_k,
        "result_detail": result_detail,
    }
    if country:
        payload["country"] = country
    if source:
        payload["source"] = source
    if subdivision:
        payload["subdivision"] = subdivision

    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        LDH_SEARCH_URL,
        data=data,
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "User-Agent": "ClearCaseIQ-LegalKnowledge/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as response:
            body = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"LDH search failed ({exc.code}): {detail[:400]}") from exc

    hits = body.get("hits") or []
    out: list[LdhDocument] = []
    for hit in hits:
        if isinstance(hit, dict):
            hit.setdefault("country", (country or ["US"])[0] if country else "US")
            hit.setdefault("_type", namespace)
            parsed = parse_ldh_record(hit)
            if parsed:
                out.append(parsed)
    return out


def _country_from_source(source: str) -> str:
    if "/" in source:
        return source.split("/", 1)[0]
    return "US"


def _subdivision_from_source(source: str) -> str | None:
    # US/CA-Legislation → CA
    if not source.startswith("US/"):
        return None
    rest = source.split("/", 1)[1]
    if rest.startswith("CA-") or rest == "CA":
        return "CA"
    # US/CourtListenerBulk is national
    if "-" in rest and len(rest.split("-", 1)[0]) == 2:
        prefix = rest.split("-", 1)[0]
        if prefix.isalpha() and prefix.upper() == prefix:
            return prefix
    return None


def _normalize_jurisdiction(doc: LdhDocument) -> str:
    if doc.jurisdiction:
        j = str(doc.jurisdiction).strip()
        if j.upper() in {"CA", "CALIFORNIA"}:
            return "CA"
        if len(j) == 2:
            return j.upper()
        return j
    return doc.country or "US"


def _citation_for(doc: LdhDocument) -> str | None:
    if doc.law_code and doc.section_num:
        return f"Cal. {doc.law_code} § {doc.section_num.rstrip('.')}"
    if doc.case_number and doc.court:
        return f"{doc.court}, {doc.case_number}"
    if doc.case_number:
        return doc.case_number
    return doc.title or None
