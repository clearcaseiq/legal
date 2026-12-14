"""Multi-state + federal statutes from ``docketx/us-statutes`` (CC0).

Downloads per-jurisdiction ``data/{jurisdiction}/statutes.jsonl.gz`` shards and
normalizes into ClearCaseIQ retrieval chunks with PI tags.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from ..schemas import RetrievalDocument
from .leginfo import chunk_text
from .pi_tags import tag_pi

HF_DATASET = "docketx/us-statutes"
HF_BASE = f"https://huggingface.co/datasets/{HF_DATASET}/resolve/main"

# First expansion wave after California.
PRIORITY_JURISDICTIONS: tuple[str, ...] = ("ny", "tx", "fl", "us")


def download_statute_shard(jurisdiction: str, cache_dir: Path) -> Path:
    jur = jurisdiction.lower().strip()
    rel = f"data/{jur}/statutes.jsonl.gz"
    dest = cache_dir / "hf_us_statutes" / jur / "statutes.jsonl.gz"
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    url = f"{HF_BASE}/{rel}"
    print(f"Downloading {url} → {dest}", flush=True)
    req = urllib.request.Request(url, headers={"User-Agent": "ClearCaseIQ-LegalKnowledge/1.0"})
    with urllib.request.urlopen(req, timeout=600) as response, dest.open("wb") as out:
        while True:
            block = response.read(1024 * 1024)
            if not block:
                break
            out.write(block)
    print(f"  saved {dest.stat().st_size} bytes", flush=True)
    return dest


def iter_statute_rows(path: Path) -> Iterator[dict[str, Any]]:
    with gzip.open(path, "rt", encoding="utf-8", errors="replace") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                continue


def row_to_documents(
    row: dict[str, Any],
    *,
    ingest_id: str | None = None,
) -> list[RetrievalDocument]:
    text = str(row.get("text") or "").strip()
    if not text:
        return []
    jurisdiction = str(row.get("jurisdiction") or "US").upper()
    if jurisdiction == "US":
        jurisdiction = "US"
    code = str(row.get("code") or "").strip()
    section = str(row.get("section") or "").strip()
    citation = str(row.get("citation") or "").strip() or f"{code} § {section}".strip()
    title = str(row.get("title") or citation)
    source_url = str(row.get("source") or "").strip() or None
    row_id = str(row.get("id") or hashlib.sha1(text[:160].encode()).hexdigest()[:16])

    # Map common code names into short tags for PI primary-code scoring when possible.
    law_code = None
    code_u = code.upper()
    if "CIVIL PRACTICE" in code_u or code_u.startswith("CPLR") or "C.P.L.R" in code_u:
        law_code = "CCP"
    elif "CIVIL CODE" in code_u or code_u in {"CIV", "CIVIL"}:
        law_code = "CIV"
    elif "INSURANCE" in code_u:
        law_code = "INS"
    elif "VEHICLE" in code_u or "TRANSPORTATION" in code_u:
        law_code = "VEH"
    elif "EVIDENCE" in code_u:
        law_code = "EVID"
    elif "LABOR" in code_u or "WORKERS" in code_u:
        law_code = "LAB"
    elif jurisdiction == "US" and (code.startswith("42") or "PUBLIC HEALTH" in code_u):
        law_code = "HSC"

    pi = tag_pi(
        law_code=law_code,
        section_num=section,
        title=title,
        body=text,
        doc_type="legislation",
    )
    retrieved_at = datetime.now(timezone.utc).isoformat()
    source_id = f"docketx_statutes_{jurisdiction.lower()}"
    docs: list[RetrievalDocument] = []
    for chunk_index, chunk in enumerate(chunk_text(text)):
        digest = hashlib.sha1(f"{source_id}:{row_id}:{chunk_index}".encode()).hexdigest()
        docs.append(
            RetrievalDocument(
                external_id=f"{source_id}:{row_id}:{chunk_index}:{digest[:12]}",
                source=source_id,
                title=title[:300],
                citation=citation,
                jurisdiction=jurisdiction,
                claim_type="personal_injury" if pi.pi_relevant else None,
                body=chunk,
                metadata={
                    "provider": "docketx_us_statutes",
                    "ldh_source": "US/USCode" if jurisdiction == "US" else f"US/{jurisdiction}-Legislation",
                    "doc_type": "legislation",
                    "canonical_url": source_url,
                    "code": code,
                    "section_num": section,
                    "license": str(row.get("license") or "cc0-1.0"),
                    "level": row.get("level"),
                    "chunk_index": chunk_index,
                    "pi_relevant": pi.pi_relevant,
                    "pi_tags": list(pi.pi_tags),
                    "pi_score": pi.pi_score,
                    "pi_reason": pi.reason,
                    "ingest_id": ingest_id,
                    "retrieved_at": retrieved_at,
                    "statute_id": row_id,
                },
            )
        )
    return docs
