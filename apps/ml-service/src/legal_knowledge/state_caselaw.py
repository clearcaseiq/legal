"""Multi-jurisdiction case law from ``docketx/us-caselaw-*`` packs (CC0).

Design: download **full** opinion packs → tag every chunk with ``pi_relevant`` →
filter at query/embed time with ``--pi-only`` / ``RetrievalFilter.pi_only``.
"""

from __future__ import annotations

import hashlib
import json
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

from ..schemas import RetrievalDocument
from .caselaw_bulk import BulkOpinion, iter_bulk_opinions
from .leginfo import chunk_text
from .pi_tags import tag_pi

# Pack key → (HF dataset id, jurisdiction code for RetrievalFilter).
# Keys match the Hugging Face suffix after ``docketx/us-caselaw-``.
_STATE_ABBREVS = (
    "ak",
    "al",
    "ar",
    "az",
    "ca",
    "co",
    "ct",
    "dc",
    "de",
    "fl",
    "ga",
    "hi",
    "ia",
    "id",
    "il",
    "in",
    "ks",
    "ky",
    "la",
    "ma",
    "md",
    "me",
    "mi",
    "mn",
    "mo",
    "ms",
    "mt",
    "nc",
    "nd",
    "ne",
    "nh",
    "nj",
    "nm",
    "nv",
    "ny",
    "oh",
    "ok",
    "or",
    "pa",
    "ri",
    "sc",
    "sd",
    "tn",
    "tx",
    "ut",
    "va",
    "vt",
    "wa",
    "wi",
    "wv",
    "wy",
)

_FEDERAL_PACKS: dict[str, str] = {
    "scotus": "US",
    "fed-appellate": "US",
    "fed-district": "US",
    "fed-bankruptcy": "US",
    "fed-special": "US",
    "territories": "US",
    "tribal": "US",
}

# First-wave PI product jurisdictions (states + SCOTUS + fed appellate).
WAVE_PRIORITY_PI: tuple[str, ...] = (
    "ca",
    "ny",
    "tx",
    "fl",
    "wa",
    "il",
    "pa",
    "oh",
    "ga",
    "nj",
    "az",
    "nv",
    "co",
    "or",
    "ma",
    "mi",
    "nc",
    "va",
    "md",
    "scotus",
    "fed-appellate",
)

STATE_CASELAW: dict[str, tuple[str, str]] = {
    **{abbr: (f"docketx/us-caselaw-{abbr}", abbr.upper()) for abbr in _STATE_ABBREVS},
    **{key: (f"docketx/us-caselaw-{key}", jur) for key, jur in _FEDERAL_PACKS.items()},
}

# Fallback when the HF tree API is unreachable (base + common deltas).
_DEFAULT_FILES: tuple[str, ...] = (
    "data/opinions-2026-06-30.jsonl.gz",
    "data/opinions-2026-09-30-delta.jsonl.gz",
)


def list_known_packs() -> list[str]:
    return sorted(STATE_CASELAW.keys())


def resolve_wave(name: str) -> list[str]:
    key = name.strip().lower()
    if key in {"all", "usa", "*"}:
        return list_known_packs()
    if key in {"states", "state"}:
        return sorted(_STATE_ABBREVS)
    if key in {"federal", "fed"}:
        return sorted(_FEDERAL_PACKS.keys())
    if key in {"priority", "wave1", "pi"}:
        return list(WAVE_PRIORITY_PI)
    raise ValueError(f"Unknown wave: {name} (use all|states|federal|priority)")


def jurisdiction_for_pack(pack: str) -> str:
    _dataset, jur = STATE_CASELAW[pack.lower().strip()]
    return jur


def source_for_pack(pack: str) -> str:
    return f"courtlistener_{pack.lower().strip().replace('-', '_')}"


def list_pack_files(dataset: str, *, timeout: int = 60) -> list[str]:
    """List ``data/*.jsonl.gz`` paths for a docketx pack via the HF datasets API."""
    url = f"https://huggingface.co/api/datasets/{dataset}/tree/main/data"
    req = urllib.request.Request(url, headers={"User-Agent": "ClearCaseIQ-LegalKnowledge/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as response:
        tree = json.loads(response.read().decode("utf-8"))
    files = [
        item["path"]
        for item in tree
        if item.get("type") == "file" and str(item.get("path", "")).endswith(".jsonl.gz")
    ]
    # Prefer base snapshot, then dated deltas, then API catch-up deltas.
    def sort_key(path: str) -> tuple[int, str]:
        name = Path(path).name
        if name.startswith("opinions-") and "-delta" not in name and "-part" not in name:
            return (0, name)
        if "-part" in name and "-delta" not in name:
            return (1, name)
        if name.endswith("-delta.jsonl.gz") and "api" not in name:
            return (2, name)
        return (3, name)

    return sorted(files, key=sort_key)


def download_state_caselaw_pack(
    state: str,
    cache_dir: Path,
    *,
    include_deltas: bool = True,
    discover: bool = True,
) -> list[Path]:
    key = state.lower().strip()
    if key not in STATE_CASELAW:
        raise ValueError(f"Unsupported caselaw pack: {state}. Known: {', '.join(list_known_packs())}")
    dataset, _jur = STATE_CASELAW[key]
    base = f"https://huggingface.co/datasets/{dataset}/resolve/main"

    rels: list[str]
    if discover:
        try:
            rels = list_pack_files(dataset)
            if not rels:
                rels = list(_DEFAULT_FILES)
        except Exception as exc:  # noqa: BLE001
            print(f"  warn: HF tree discover failed for {dataset}: {exc}; using defaults", flush=True)
            rels = list(_DEFAULT_FILES)
    else:
        rels = list(_DEFAULT_FILES)

    if not include_deltas:
        rels = [r for r in rels if "-delta" not in Path(r).name]

    # Fed packs ship multipart base files; keep those even when skipping named deltas.
    paths: list[Path] = []
    for rel in rels:
        name = Path(rel).name
        dest = cache_dir / f"hf_{key.replace('-', '_')}_caselaw" / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not (dest.exists() and dest.stat().st_size > 0):
            url = f"{base}/{rel}"
            print(f"Downloading {url} → {dest}", flush=True)
            req = urllib.request.Request(url, headers={"User-Agent": "ClearCaseIQ-LegalKnowledge/1.0"})
            try:
                with urllib.request.urlopen(req, timeout=600) as response, dest.open("wb") as out:
                    while True:
                        block = response.read(1024 * 1024)
                        if not block:
                            break
                        out.write(block)
                print(f"  saved {dest.stat().st_size} bytes", flush=True)
            except Exception as exc:  # noqa: BLE001
                print(f"  warn: skip {rel}: {exc}", flush=True)
                if dest.exists():
                    dest.unlink()
                continue
        if dest.exists() and dest.stat().st_size > 0:
            paths.append(dest)
    return paths


def opinion_to_state_documents(
    opinion: BulkOpinion,
    *,
    state: str,
    ingest_id: str | None = None,
    source_file: str | None = None,
) -> list[RetrievalDocument]:
    pack = state.lower().strip()
    jur = jurisdiction_for_pack(pack) if pack in STATE_CASELAW else pack.upper()
    source = source_for_pack(pack)
    pi = tag_pi(title=opinion.title, body=opinion.text, doc_type="case_law")
    retrieved_at = datetime.now(timezone.utc).isoformat()
    docs: list[RetrievalDocument] = []
    for chunk_index, chunk in enumerate(chunk_text(opinion.text)):
        digest = hashlib.sha1(f"{source}:{opinion.opinion_id}:{chunk_index}".encode()).hexdigest()
        docs.append(
            RetrievalDocument(
                external_id=f"{source}:{opinion.opinion_id}:{chunk_index}:{digest[:12]}",
                source=source,
                title=opinion.title,
                citation=opinion.citation or opinion.title,
                jurisdiction=jur,
                claim_type="personal_injury" if pi.pi_relevant else None,
                body=chunk,
                metadata={
                    "provider": "courtlistener",
                    "ldh_source": f"US/{jur}-Courts" if jur != "US" else "US/CourtListenerBulk",
                    "doc_type": "case_law",
                    "canonical_url": opinion.url,
                    "date": opinion.date,
                    "court": opinion.court,
                    "license": opinion.license or "public_domain_opinion",
                    "bulk_source": opinion.source,
                    "source_file": source_file,
                    "pack": pack,
                    "chunk_index": chunk_index,
                    "pi_relevant": pi.pi_relevant,
                    "pi_tags": list(pi.pi_tags),
                    "pi_score": pi.pi_score,
                    "pi_reason": pi.reason,
                    "ingest_id": ingest_id,
                    "retrieved_at": retrieved_at,
                    "opinion_id": opinion.opinion_id,
                },
            )
        )
    return docs


def iter_state_opinions(paths: list[Path]) -> Iterator[tuple[Path, BulkOpinion]]:
    for path in paths:
        for opinion in iter_bulk_opinions(path):
            yield path, opinion
