"""Ingest California case law from public bulk JSONL (docketx / CourtListener slices).

Primary pack: Hugging Face `docketx/us-caselaw-ca` (CC0) — CourtListener bulk
export filtered to CA appellate courts. Same content LDH US/CA-Courts targets,
without AGPL collectors or a CourtListener API token.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from ..schemas import RetrievalDocument
from .leginfo import chunk_text
from .pi_tags import tag_pi

HF_DATASET = "docketx/us-caselaw-ca"
HF_BASE = f"https://huggingface.co/datasets/{HF_DATASET}/resolve/main"

# Base + deltas listed in the dataset README (as of 2026-12-13).
CA_CASELAW_FILES: tuple[str, ...] = (
    "data/opinions-2026-06-30.jsonl.gz",
    "data/ca-delta-2026-06-29-to-2026-09-11.jsonl.gz",
    "data/opinions-2026-09-30-delta.jsonl.gz",
    "data/opinions-api-2026-12-01-delta.jsonl.gz",
    "data/opinions-api-2026-12-05-delta.jsonl.gz",
    "data/opinions-api-2026-12-13-delta.jsonl.gz",
)


@dataclass(frozen=True)
class BulkOpinion:
    opinion_id: str
    title: str
    text: str
    citation: str | None
    court: str | None
    date: str | None
    url: str | None
    source: str
    license: str | None
    raw: dict[str, Any]


def download_hf_file(rel_path: str, dest: Path, *, timeout: int = 600) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    url = f"{HF_BASE}/{rel_path}"
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "ClearCaseIQ-LegalKnowledge/1.0"},
    )
    print(f"Downloading {url} → {dest}", flush=True)
    with urllib.request.urlopen(req, timeout=timeout) as response, dest.open("wb") as out:
        while True:
            block = response.read(1024 * 1024)
            if not block:
                break
            out.write(block)
    print(f"  saved {dest.stat().st_size} bytes", flush=True)
    return dest


def download_ca_caselaw_pack(cache_dir: Path) -> list[Path]:
    paths: list[Path] = []
    for rel in CA_CASELAW_FILES:
        name = Path(rel).name
        paths.append(download_hf_file(rel, cache_dir / "hf_ca_caselaw" / name))
    return paths


def iter_bulk_opinions(path: Path) -> Iterator[BulkOpinion]:
    opener = gzip.open if path.suffix == ".gz" or path.name.endswith(".jsonl.gz") else open
    with opener(path, "rt", encoding="utf-8", errors="replace") as handle:  # type: ignore[arg-type]
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                raw = json.loads(line)
            except json.JSONDecodeError:
                continue
            text = str(raw.get("text") or "").strip()
            if not text:
                continue
            opinion_id = str(raw.get("id") or raw.get("opinion_id") or "").strip()
            if not opinion_id:
                digest = hashlib.sha1(text[:200].encode()).hexdigest()[:16]
                opinion_id = f"anon-{digest}"
            extra = raw.get("extra") if isinstance(raw.get("extra"), dict) else {}
            cluster_id = extra.get("cluster_id") if isinstance(extra, dict) else None
            url = None
            if cluster_id:
                url = f"https://www.courtlistener.com/opinion/{cluster_id}/"
            elif extra.get("opinion_id"):
                url = f"https://www.courtlistener.com/opinion/{extra.get('opinion_id')}/"
            yield BulkOpinion(
                opinion_id=opinion_id,
                title=str(raw.get("title") or opinion_id),
                text=text,
                citation=(str(raw["citation"]).strip() if raw.get("citation") else None),
                court=(str(raw["court"]).strip() if raw.get("court") else None),
                date=(str(raw["date"]).strip() if raw.get("date") else None),
                url=url,
                source=str(raw.get("source") or "courtlistener"),
                license=(str(raw["license"]).strip() if raw.get("license") else "cc0-1.0"),
                raw=raw,
            )


def opinion_to_documents(
    opinion: BulkOpinion,
    *,
    ingest_id: str | None = None,
    source_file: str | None = None,
) -> list[RetrievalDocument]:
    pi = tag_pi(title=opinion.title, body=opinion.text, doc_type="case_law")
    retrieved_at = datetime.now(timezone.utc).isoformat()
    docs: list[RetrievalDocument] = []
    for chunk_index, chunk in enumerate(chunk_text(opinion.text)):
        digest = hashlib.sha1(
            f"courtlistener_ca:{opinion.opinion_id}:{chunk_index}".encode()
        ).hexdigest()
        docs.append(
            RetrievalDocument(
                external_id=f"courtlistener_ca:{opinion.opinion_id}:{chunk_index}:{digest[:12]}",
                source="courtlistener_ca",
                title=opinion.title,
                citation=opinion.citation or opinion.title,
                jurisdiction="CA",
                claim_type="personal_injury" if pi.pi_relevant else None,
                body=chunk,
                metadata={
                    "provider": "courtlistener",
                    "ldh_source": "US/CA-Courts",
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
