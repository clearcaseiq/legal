from __future__ import annotations

from src.legal_knowledge.state_caselaw import (
    STATE_CASELAW,
    WAVE_PRIORITY_PI,
    jurisdiction_for_pack,
    list_known_packs,
    resolve_wave,
    source_for_pack,
)


def test_registry_covers_fifty_states_plus_dc_and_federal():
    packs = set(list_known_packs())
    assert "ca" in packs and "ny" in packs and "tx" in packs and "fl" in packs
    assert "wa" in packs and "wy" in packs and "dc" in packs
    assert "scotus" in packs and "fed-appellate" in packs
    assert len(packs) >= 55


def test_waves():
    priority = resolve_wave("priority")
    assert priority == list(WAVE_PRIORITY_PI)
    assert "ca" in priority and "scotus" in priority
    states = resolve_wave("states")
    assert "ca" in states and "scotus" not in states
    federal = resolve_wave("federal")
    assert "scotus" in federal and "ca" not in federal
    assert len(resolve_wave("all")) == len(STATE_CASELAW)


def test_source_and_jurisdiction():
    assert jurisdiction_for_pack("wa") == "WA"
    assert jurisdiction_for_pack("scotus") == "US"
    assert jurisdiction_for_pack("fed-appellate") == "US"
    assert source_for_pack("fed-appellate") == "courtlistener_fed_appellate"
    assert source_for_pack("ny") == "courtlistener_ny"
