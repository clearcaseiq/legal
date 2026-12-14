"""Curated California personal-injury seed sections for first ingest.

These drive SOL, liability, damages, and public-entity claim workflows in
ClearCaseIQ. Full CIV/CCP/GOV ingest can expand later; this list is the
minimum high-value set for cite-backed product surfaces.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class SeedSection:
    law_code: str
    section_num: str
    topic: str
    claim_types: tuple[str, ...]
    notes: str = ""


# Keys are (law_code, normalized section_num) — section numbers match Leginfo
# LAW_SECTION_TBL.section_num (e.g. "335.1", "1714.").
CA_PI_SEED_SECTIONS: tuple[SeedSection, ...] = (
    # --- Statutes of limitations / procedure ---
    SeedSection("CCP", "335.1", "Two-year personal injury / wrongful death SOL", ("personal_injury", "wrongful_death", "auto")),
    SeedSection("CCP", "340.5", "Medical malpractice limitations / repose", ("medical_malpractice",)),
    SeedSection("CCP", "338", "Three-year property damage / fraud theories", ("personal_injury",)),
    SeedSection("CCP", "352", "Minor tolling of limitations", ("personal_injury", "medical_malpractice")),
    SeedSection("CCP", "360", "Acknowledgment restarting limitations", ("personal_injury",)),
    SeedSection("CCP", "377.60", "Wrongful death standing", ("wrongful_death",)),
    SeedSection("CCP", "377.61", "Wrongful death damages framework", ("wrongful_death",)),
    # --- Duty / comparative fault / damages ---
    SeedSection("CIV", "1714", "General negligence duty of care", ("personal_injury", "premises_liability", "auto")),
    SeedSection("CIV", "1431.2", "Prop 51 several liability for noneconomic damages", ("personal_injury",)),
    SeedSection("CIV", "3333", "Measure of damages for tort", ("personal_injury",)),
    SeedSection("CIV", "3333.1", "MICRA collateral source", ("medical_malpractice",)),
    SeedSection("CIV", "3333.2", "MICRA noneconomic damages cap", ("medical_malpractice",)),
    SeedSection("CIV", "3294", "Punitive damages standard", ("personal_injury",)),
    SeedSection("CIV", "3345.1", "Enhanced remedies / elder contexts (when applicable)", ("personal_injury",)),
    # --- Premises / dog / product touchpoints ---
    SeedSection("CIV", "3342", "Dog bite strict liability", ("dog_bite", "personal_injury")),
    SeedSection("CIV", "3479", "Nuisance definition (premises overlap)", ("premises_liability",)),
    # --- Public entity claims ---
    SeedSection("GOV", "810", "Government Claims Act definitions", ("personal_injury",)),
    SeedSection("GOV", "911.2", "Claim presentation deadline (6 months)", ("personal_injury",)),
    SeedSection("GOV", "945.4", "Suit barred until claim presented", ("personal_injury",)),
    SeedSection("GOV", "945.6", "Suit filing after claim rejection", ("personal_injury",)),
)


def seed_section_keys() -> set[tuple[str, str]]:
    """Normalized (law_code, section_num) keys for filtering Leginfo rows."""
    return {(s.law_code.upper(), _normalize_section_num(s.section_num)) for s in CA_PI_SEED_SECTIONS}


def claim_types_for(law_code: str, section_num: str) -> tuple[str, ...]:
    key = (law_code.upper(), _normalize_section_num(section_num))
    for seed in CA_PI_SEED_SECTIONS:
        if (seed.law_code.upper(), _normalize_section_num(seed.section_num)) == key:
            return seed.claim_types
    return ("personal_injury",)


def topic_for(law_code: str, section_num: str) -> str | None:
    key = (law_code.upper(), _normalize_section_num(section_num))
    for seed in CA_PI_SEED_SECTIONS:
        if (seed.law_code.upper(), _normalize_section_num(seed.section_num)) == key:
            return seed.topic
    return None


def _normalize_section_num(value: str) -> str:
    return value.strip().rstrip(".")
