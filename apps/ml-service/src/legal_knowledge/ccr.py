"""California Code of Regulations (CCR) adapter — LDH US/CA-AdminCode equivalent.

OAL does not publish a machine-readable bulk dump of the CCR (official text is
the weekly Westlaw/Barclays online CCR). ClearCaseIQ therefore:

1. Accepts LDH / third-party JSONL exports via ``normalize_ccr_record`` /
   ``ingest_ldh_jsonl.py --expect-ca``.
2. Ships a curated PI-focused seed of regulation *citations* (no invented text)
   so SOL/coach grounding can name the right titles until a full JSONL arrives.

Do not scrape Thomson Reuters Westlaw HTML into the product binary without
counsel review of ToS.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Iterator

from ..schemas import RetrievalDocument
from .leginfo import chunk_text
from .pi_tags import tag_pi

SOURCE_ID = "ca_ccr"
LICENSE_ID = "public_domain_regulation"
LDH_SOURCE = "US/CA-AdminCode"

# Titles most often cited in California personal-injury practice.
PI_CCR_TITLES: dict[int, str] = {
    8: "Industrial Relations (Cal/OSHA, workers' compensation)",
    10: "Investment (insurance)",
    11: "Law (DOJ, peace officers)",
    13: "Motor Vehicles",
    16: "Professional and Vocational Regulations",
    17: "Public Health",
    22: "Social Security (health facilities, community care)",
    25: "Housing and Community Development",
}


@dataclass(frozen=True)
class CcrSeedCite:
    """Citation-only seed — body is a short pointer, not the regulation text."""

    title_num: int
    section: str
    heading: str
    why_pi: str
    url: str


# Curated PI CCR pointers. Bodies tell the model which regulation to look up;
# full text lands when JSONL ingest runs.
PI_CCR_SEED: tuple[CcrSeedCite, ...] = (
    CcrSeedCite(
        8,
        "3203",
        "Injury and Illness Prevention Program",
        "Cal/OSHA IIPP duties often establish workplace safety standards of care.",
        "https://govt.westlaw.com/calregs/Browse/Home/California/CaliforniaCodeofRegulations",
    ),
    CcrSeedCite(
        8,
        "3395",
        "Heat Illness Prevention",
        "Outdoor heat-illness rules are central to construction and farm injury claims.",
        "https://govt.westlaw.com/calregs/Browse/Home/California/CaliforniaCodeofRegulations",
    ),
    CcrSeedCite(
        10,
        "2695.1",
        "Fair Claims Settlement Practices — scope",
        "Insurance claims-handling standards for bad-faith and UM/UIM disputes.",
        "https://govt.westlaw.com/calregs/Browse/Home/California/CaliforniaCodeofRegulations",
    ),
    CcrSeedCite(
        10,
        "2695.7",
        "Fair Claims Settlement Practices — standards",
        "Timely investigation and settlement standards for insurer claims.",
        "https://govt.westlaw.com/calregs/Browse/Home/California/CaliforniaCodeofRegulations",
    ),
    CcrSeedCite(
        13,
        "115.00",
        "Vehicle equipment — general",
        "Vehicle Code regulations used in auto defect and maintenance cases.",
        "https://govt.westlaw.com/calregs/Browse/Home/California/CaliforniaCodeofRegulations",
    ),
    CcrSeedCite(
        22,
        "72501",
        "Skilled nursing — patient care policies",
        "SNF care standards relevant to elder neglect / Elder Abuse Act claims.",
        "https://govt.westlaw.com/calregs/Browse/Home/California/CaliforniaCodeofRegulations",
    ),
    CcrSeedCite(
        22,
        "72523",
        "Skilled nursing — patient care",
        "Nursing facility care requirements cited in custodial neglect cases.",
        "https://govt.westlaw.com/calregs/Browse/Home/California/CaliforniaCodeofRegulations",
    ),
    CcrSeedCite(
        22,
        "101216",
        "Child care center — staffing ratios",
        "Community Care Licensing staff-to-child ratios for daycare injury claims.",
        "https://govt.westlaw.com/calregs/Browse/Home/California/CaliforniaCodeofRegulations",
    ),
)


def citation_for(title_num: int, section: str) -> str:
    sec = section.strip().lstrip("§").strip()
    return f"Cal. Code Regs. tit. {title_num}, § {sec}"


def normalize_ccr_record(raw: dict[str, Any]) -> dict[str, Any] | None:
    """Accept LDH AdminCode or crawler JSONL shapes → LDH-like dict."""
    if not isinstance(raw, dict):
        return None

    # Already LDH-shaped
    if raw.get("_source") == LDH_SOURCE or raw.get("source") == LDH_SOURCE:
        text = str(raw.get("text") or "").strip()
        source_id = str(raw.get("_id") or raw.get("source_id") or "").strip()
        if text and source_id:
            return raw

    # Common crawler fields (section_number / citation / markdown)
    section = str(
        raw.get("section")
        or raw.get("section_number")
        or raw.get("section_num")
        or raw.get("citation")
        or ""
    ).strip()
    title_num = raw.get("title_num") or raw.get("title") or raw.get("ccr_title")
    text = str(raw.get("text") or raw.get("body") or raw.get("markdown") or "").strip()
    url = raw.get("url")
    heading = str(raw.get("heading") or raw.get("title_text") or raw.get("name") or "").strip()

    if not text:
        return None

    # Parse "Title 8, § 3203" style citations
    if not title_num and section:
        m = re.search(r"[Tt]itle\s+(\d+).*?§\s*([0-9.]+)", section)
        if m:
            title_num = int(m.group(1))
            section = m.group(2)

    try:
        title_i = int(str(title_num).strip()) if title_num is not None else 0
    except ValueError:
        title_i = 0

    sec_clean = re.sub(r"^§\s*", "", section)
    if not sec_clean and not title_i:
        source_id = str(raw.get("_id") or hashlib.sha1(text[:120].encode()).hexdigest()[:16])
    else:
        source_id = f"CCR-{title_i}-{sec_clean}" if title_i else f"CCR-{sec_clean or 'unknown'}"

    cite = citation_for(title_i, sec_clean) if title_i and sec_clean else (heading or source_id)
    return {
        "_id": source_id,
        "_source": LDH_SOURCE,
        "_type": "legislation",
        "title": heading or cite,
        "text": text,
        "url": url,
        "law_code": f"CCR{title_i}" if title_i else "CCR",
        "section_num": sec_clean or None,
        "country": "US",
        "jurisdiction": "CA",
        "citation": cite,
    }


def iter_seed_documents(*, ingest_id: str | None = None) -> Iterator[RetrievalDocument]:
    retrieved_at = datetime.now(timezone.utc).isoformat()
    for seed in PI_CCR_SEED:
        cite = citation_for(seed.title_num, seed.section)
        body = (
            f"{cite}\n"
            f"{seed.heading}\n\n"
            f"PI relevance: {seed.why_pi}\n\n"
            f"Official CCR text is published online by OAL (weekly). "
            f"This seed records the citation for retrieval until full CCR JSONL is ingested.\n"
            f"Lookup: {seed.url}"
        )
        pi = tag_pi(
            law_code=f"CCR{seed.title_num}",
            section_num=seed.section,
            title=cite,
            body=body,
            doc_type="legislation",
        )
        digest = hashlib.sha1(f"{SOURCE_ID}:seed:{cite}".encode()).hexdigest()
        yield RetrievalDocument(
            external_id=f"{SOURCE_ID}:seed:{seed.title_num}:{seed.section}:{digest[:12]}",
            source=SOURCE_ID,
            title=f"{cite} — {seed.heading}",
            citation=cite,
            jurisdiction="CA",
            claim_type="personal_injury",
            body=body,
            metadata={
                "provider": "clearcaseiq_seed",
                "ldh_source": LDH_SOURCE,
                "doc_type": "legislation",
                "canonical_url": seed.url,
                "ccr_title": seed.title_num,
                "section_num": seed.section,
                "license": LICENSE_ID,
                "seed": True,
                "pi_relevant": True,
                "pi_tags": list(pi.pi_tags) or ["regulation_seed"],
                "pi_score": max(pi.pi_score, 0.8),
                "pi_reason": "curated_ccr_pi_seed",
                "ingest_id": ingest_id,
                "retrieved_at": retrieved_at,
            },
        )


def record_to_documents(
    normalized: dict[str, Any],
    *,
    ingest_id: str | None = None,
) -> list[RetrievalDocument]:
    from .ldh import parse_ldh_record, ldh_to_documents

    # Prefer LDH path so PI tags / provenance stay consistent
    parsed = parse_ldh_record(normalized)
    if parsed:
        return ldh_to_documents([parsed], ingest_id=ingest_id)

    text = str(normalized.get("text") or "")
    title = str(normalized.get("title") or "CCR")
    cite = str(normalized.get("citation") or title)
    pi = tag_pi(title=title, body=text, doc_type="legislation")
    retrieved_at = datetime.now(timezone.utc).isoformat()
    docs: list[RetrievalDocument] = []
    for chunk_index, chunk in enumerate(chunk_text(text)):
        digest = hashlib.sha1(f"{SOURCE_ID}:{cite}:{chunk_index}".encode()).hexdigest()
        docs.append(
            RetrievalDocument(
                external_id=f"{SOURCE_ID}:{digest[:16]}:{chunk_index}",
                source=SOURCE_ID,
                title=title,
                citation=cite,
                jurisdiction="CA",
                claim_type="personal_injury" if pi.pi_relevant else None,
                body=chunk,
                metadata={
                    "provider": "ca_ccr",
                    "ldh_source": LDH_SOURCE,
                    "doc_type": "legislation",
                    "canonical_url": normalized.get("url"),
                    "license": LICENSE_ID,
                    "chunk_index": chunk_index,
                    "pi_relevant": pi.pi_relevant,
                    "pi_tags": list(pi.pi_tags),
                    "pi_score": pi.pi_score,
                    "ingest_id": ingest_id,
                    "retrieved_at": retrieved_at,
                },
            )
        )
    return docs
