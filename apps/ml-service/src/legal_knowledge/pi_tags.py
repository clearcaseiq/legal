"""Tag full-law documents so attorneys can filter the corpus by PI relevance.

Strategy: store *every* ingested law document, then mark PI relevance in
metadata (`pi_relevant`, `pi_tags`, `pi_score`). Query with `pi_only=true`.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from .pi_seed import seed_section_keys

# Codes that are disproportionately useful for California personal injury.
PI_PRIMARY_CODES = frozenset({"CIV", "CCP", "GOV", "INS", "EVID", "VEH", "LAB", "HSC"})
# CCR title prefixes used by the Admin Code adapter (e.g. CCR8, CCR10, CCR22).
PI_CCR_TITLE_PREFIXES = frozenset({"CCR8", "CCR10", "CCR11", "CCR13", "CCR16", "CCR17", "CCR22", "CCR25"})
# The FTCA limitations section matters even when its text uses "tort claim"
# rather than PI terminology. Scope it to Title 28, not every section 2401.
PI_FEDERAL_SECTIONS = frozenset({("USC28", "2401")})

PI_KEYWORD_PATTERNS: tuple[tuple[str, str], ...] = (
    ("personal_injury", r"\bpersonal injury\b|\binjury to (?:a |an |the )?(?:person|individual)\b"),
    ("negligence", r"\bnegligen(?:ce|t)\b|\bduty of care\b|\bordinary care\b"),
    ("wrongful_death", r"\bwrongful death\b|\bdeath of (?:a |an |the )?person\b"),
    ("statute_of_limitations", r"\blimitation(?:s)? of action\b|\bwithin two years\b|\bstatute of limitations\b"),
    ("damages", r"\bnoneconomic\b|\bpunitive damages\b|\bcompensatory\b|\bmeasure of damages\b"),
    ("comparative_fault", r"\bcomparative (?:fault|negligence)\b|\bseveral liability\b|\bproposition 51\b"),
    ("medical_malpractice", r"\bmedical (?:malpractice|negligence)\b|\bhealth care provider\b|\bMICRA\b"),
    ("premises", r"\bpremises liability\b|\bdangerous condition\b|\bslip and fall\b"),
    ("auto", r"\bmotor vehicle\b|\bautobile\b|\btraffic collision\b|\buninsured motorist\b"),
    ("insurance", r"\binsurer\b|\binsurance polic\w+\b|\bbad faith\b|\bunderinsured\b"),
    ("government_claim", r"\bgovernment claims?\b|\bpresentation of (?:a )?claim\b|\bpublic entity\b"),
    ("evidence", r"\bevidence\b|\bexpert testimony\b|\badmissib\w+\b"),
    ("dog_bite", r"\bdog bite\b|\bown(?:er|ership) of (?:a )?dog\b"),
    ("product_liability", r"\bproduct(?:s)? liability\b|\bdefective product\b"),
    ("workers_comp", r"\bworkers['’]? compensation\b|\bwork(?:ers)?['’]? comp\b"),
)


@dataclass(frozen=True)
class PiTagResult:
    pi_relevant: bool
    pi_tags: tuple[str, ...]
    pi_score: float
    reason: str


def tag_pi(
    *,
    law_code: str | None = None,
    section_num: str | None = None,
    title: str | None = None,
    body: str | None = None,
    doc_type: str | None = None,
) -> PiTagResult:
    """Heuristic PI relevance for any statute / opinion / regulation chunk."""
    tags: list[str] = []
    score = 0.0
    reasons: list[str] = []

    code = (law_code or "").upper().strip()
    sec = (section_num or "").strip().rstrip(".")
    if code and sec and ((code, sec) in PI_FEDERAL_SECTIONS or (code, sec) in seed_section_keys()):
        tags.append("pi_seed")
        score += 1.0
        reasons.append("curated_pi_seed")

    if code in PI_PRIMARY_CODES:
        tags.append(f"code:{code.lower()}")
        score += 0.35
        reasons.append("pi_primary_code")

    if code in PI_CCR_TITLE_PREFIXES:
        tags.append(f"ccr:{code.lower()}")
        score += 0.4
        reasons.append("pi_ccr_title")

    haystack = f"{title or ''}\n{body or ''}"
    for tag, pattern in PI_KEYWORD_PATTERNS:
        if re.search(pattern, haystack, flags=re.IGNORECASE):
            if tag not in tags:
                tags.append(tag)
            score += 0.2
            reasons.append(f"kw:{tag}")

    if doc_type == "case_law" and any(t in tags for t in ("negligence", "personal_injury", "damages", "wrongful_death")):
        score += 0.15
        reasons.append("case_law_pi_theme")

    if doc_type == "doctrine" and score >= 0.2:
        score += 0.1
        reasons.append("doctrine_advisory")

    score = min(score, 1.0)
    # Seed always relevant; otherwise require a modest score so the full
    # corpus stays queryable without drowning PI filters in noise.
    relevant = ("pi_seed" in tags) or score >= 0.35
    return PiTagResult(
        pi_relevant=relevant,
        pi_tags=tuple(tags),
        pi_score=round(score, 3),
        reason=",".join(reasons) if reasons else "none",
    )
