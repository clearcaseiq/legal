"""Ingest California Code of Regulations from open bulk packs.

Primary pack: Hugging Face ``nvidia/Nemotron-Pretraining-Legal-v1`` subset
``Nemotron-Pretraining-Legal-California-Code-Of-Regulations`` (CC-BY-4.0).
Each row is a CCR section (or multi-section block) with verbatim regulation text.

This is the practical full-corpus path while OAL has no official structured dump.
"""

from __future__ import annotations

import hashlib
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator
from urllib.request import Request, urlopen

from ..schemas import RetrievalDocument
from .ccr import SOURCE_ID, LICENSE_ID, LDH_SOURCE, citation_for
from .leginfo import chunk_text
from .pi_tags import tag_pi

HF_PARQUET = (
    "https://huggingface.co/datasets/nvidia/Nemotron-Pretraining-Legal-v1/"
    "resolve/refs%2Fconvert%2Fparquet/"
    "Nemotron-Pretraining-Legal-California-Code-Of-Regulations/train/0000.parquet"
)
CITE_RE = re.compile(
    r"(?:Cites:\s*)?(?:(\d+)\s+CCR\s*§\s*([0-9.]+)|Title\s+(\d+)\b.*?§\s*([0-9.]+))",
    re.I | re.S,
)


def download_ccr_parquet(cache_dir: Path) -> Path:
    dest = cache_dir / "hf_ca_ccr" / "ccr_0000.parquet"
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    print(f"Downloading {HF_PARQUET} → {dest}", flush=True)
    req = Request(HF_PARQUET, headers={"User-Agent": "ClearCaseIQ-LegalKnowledge/1.0"})
    with urlopen(req, timeout=600) as response, dest.open("wb") as out:
        while True:
            block = response.read(1024 * 1024)
            if not block:
                break
            out.write(block)
    print(f"  saved {dest.stat().st_size} bytes", flush=True)
    return dest


def _parse_title_section(text: str) -> tuple[int | None, str | None]:
    m = CITE_RE.search(text[:2000] if text else "")
    if not m:
        return None, None
    if m.group(1) and m.group(2):
        return int(m.group(1)), m.group(2)
    if m.group(3) and m.group(4):
        return int(m.group(3)), m.group(4)
    return None, None


def iter_nemotron_ccr(path: Path) -> Iterator[dict[str, Any]]:
    import pyarrow.parquet as pq

    table = pq.read_table(path)
    cols = {name: table.column(name) for name in table.column_names}
    n = table.num_rows
    for i in range(n):
        text = str(cols["text"][i].as_py() or "").strip()
        if not text:
            continue
        uuid = str(cols["uuid"][i].as_py()) if "uuid" in cols else f"row-{i}"
        license_id = str(cols["license"][i].as_py()) if "license" in cols else "cc-by-4.0"
        title_num, section = _parse_title_section(text)
        heading = text.split("\n", 1)[0][:240]
        yield {
            "uuid": uuid,
            "text": text,
            "license": license_id,
            "title_num": title_num,
            "section": section,
            "heading": heading,
        }


def record_to_documents(
    row: dict[str, Any],
    *,
    ingest_id: str | None = None,
) -> list[RetrievalDocument]:
    title_num = row.get("title_num")
    section = row.get("section")
    cite = (
        citation_for(int(title_num), str(section))
        if title_num and section
        else (row.get("heading") or "Cal. Code Regs.")
    )
    law_code = f"CCR{title_num}" if title_num else "CCR"
    pi = tag_pi(
        law_code=law_code,
        section_num=str(section) if section else None,
        title=cite,
        body=row["text"],
        doc_type="legislation",
    )
    retrieved_at = datetime.now(timezone.utc).isoformat()
    docs: list[RetrievalDocument] = []
    for chunk_index, chunk in enumerate(chunk_text(row["text"])):
        digest = hashlib.sha1(f"{SOURCE_ID}:nemotron:{row['uuid']}:{chunk_index}".encode()).hexdigest()
        docs.append(
            RetrievalDocument(
                external_id=f"{SOURCE_ID}:nemotron:{row['uuid']}:{chunk_index}:{digest[:12]}",
                source=SOURCE_ID,
                title=cite if len(cite) < 200 else cite[:197] + "...",
                citation=cite,
                jurisdiction="CA",
                claim_type="personal_injury" if pi.pi_relevant else None,
                body=chunk,
                metadata={
                    "provider": "nemotron_ccr",
                    "ldh_source": LDH_SOURCE,
                    "doc_type": "legislation",
                    "canonical_url": "https://oal.ca.gov/publications/ccr/",
                    "ccr_title": title_num,
                    "section_num": section,
                    "license": row.get("license") or LICENSE_ID,
                    "dataset": "nvidia/Nemotron-Pretraining-Legal-v1",
                    "uuid": row["uuid"],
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
    return docs
