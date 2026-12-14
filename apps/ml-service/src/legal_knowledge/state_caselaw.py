"""Multi-state case law from ``docketx/us-caselaw-{state}`` packs (CC0)."""

from __future__ import annotations

from pathlib import Path
from typing import Iterator

from ..schemas import RetrievalDocument
import hashlib
from datetime import datetime, timezone

from .caselaw_bulk import BulkOpinion, iter_bulk_opinions
from .leginfo import chunk_text
from .pi_tags import tag_pi

# File lists from dataset READMEs (2026-12). Base slice is enough for first wave;
# deltas are optional and downloaded when present.
STATE_CASELAW: dict[str, tuple[str, tuple[str, ...]]] = {
    "ny": (
        "docketx/us-caselaw-ny",
        (
            "data/opinions-2026-06-30.jsonl.gz",
            "data/opinions-2026-09-30-delta.jsonl.gz",
        ),
    ),
    "tx": (
        "docketx/us-caselaw-tx",
        (
            "data/opinions-2026-06-30.jsonl.gz",
            "data/opinions-2026-09-30-delta.jsonl.gz",
        ),
    ),
    "fl": (
        "docketx/us-caselaw-fl",
        (
            "data/opinions-2026-06-30.jsonl.gz",
            "data/opinions-2026-09-30-delta.jsonl.gz",
        ),
    ),
}


def download_state_caselaw_pack(state: str, cache_dir: Path) -> list[Path]:
    key = state.lower().strip()
    if key not in STATE_CASELAW:
        raise ValueError(f"Unsupported state caselaw pack: {state}")
    dataset, files = STATE_CASELAW[key]
    base = f"https://huggingface.co/datasets/{dataset}/resolve/main"
    paths: list[Path] = []
    for rel in files:
        name = Path(rel).name
        dest = cache_dir / f"hf_{key}_caselaw" / name
        # Temporarily point download_hf_file via direct URL by monkeypatching HF_BASE usage —
        # reimplement thin download with dataset-specific base.
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not (dest.exists() and dest.stat().st_size > 0):
            url = f"{base}/{rel}"
            print(f"Downloading {url} → {dest}", flush=True)
            import urllib.request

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
    jur = state.upper()
    source = f"courtlistener_{state.lower()}"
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
                    "ldh_source": f"US/{jur}-Courts",
                    "doc_type": "case_law",
                    "canonical_url": opinion.url,
                    "date": opinion.date,
                    "court": opinion.court,
                    "license": opinion.license or "public_domain_opinion",
                    "bulk_source": opinion.source,
                    "source_file": source_file,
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
