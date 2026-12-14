"""Ingest provenance records for the Legal Knowledge Engine."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ..config import settings
from .leginfo import LICENSE_ID, SOURCE_ID


def write_manifest(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def record_ingestion_start(
    *,
    source_url: str | None,
    source_version: str | None,
    content_sha256: str | None,
    codes: list[str],
    metadata: dict[str, Any] | None = None,
) -> str | None:
    """Insert a started provenance row when DATABASE_URL is configured.

    Returns the ingest id as a string, or None when falling back to files only.
    """
    if not settings.database_url:
        return None
    try:
        import psycopg

        with psycopg.connect(settings.database_url) as conn:
            row = conn.execute(
                """
                INSERT INTO legal_source_ingestions
                  (source, source_url, source_version, content_sha256, jurisdiction, license, codes, status, metadata)
                VALUES (%s, %s, %s, %s, 'CA', %s, %s::jsonb, 'started', %s::jsonb)
                RETURNING id
                """,
                (
                    SOURCE_ID,
                    source_url,
                    source_version,
                    content_sha256,
                    LICENSE_ID,
                    json.dumps(codes),
                    json.dumps(metadata or {}),
                ),
            ).fetchone()
            conn.commit()
            return str(row[0]) if row else None
    except Exception:
        return None


def record_ingestion_complete(
    ingest_id: str | None,
    *,
    section_count: int,
    chunk_count: int,
    status: str = "completed",
    metadata: dict[str, Any] | None = None,
) -> None:
    if not ingest_id or not settings.database_url:
        return
    try:
        import psycopg

        with psycopg.connect(settings.database_url) as conn:
            conn.execute(
                """
                UPDATE legal_source_ingestions
                SET section_count = %s,
                    chunk_count = %s,
                    status = %s,
                    completed_at = NOW(),
                    metadata = COALESCE(metadata, '{}'::jsonb) || %s::jsonb
                WHERE id = %s
                """,
                (section_count, chunk_count, status, json.dumps(metadata or {}), int(ingest_id)),
            )
            conn.commit()
    except Exception:
        return


def default_manifest_path() -> Path:
    return settings.legal_corpus_cache_dir / "leginfo_ca_manifest.json"


def build_manifest(
    *,
    ingest_id: str | None,
    source_url: str | None,
    source_version: str | None,
    content_sha256: str | None,
    codes: list[str],
    section_count: int,
    chunk_count: int,
    status: str,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    payload = {
        "ingest_id": ingest_id,
        "source": SOURCE_ID,
        "license": LICENSE_ID,
        "jurisdiction": "CA",
        "source_url": source_url,
        "source_version": source_version,
        "content_sha256": content_sha256,
        "codes": codes,
        "section_count": section_count,
        "chunk_count": chunk_count,
        "status": status,
        "completed_at": datetime.now(timezone.utc).isoformat(),
    }
    if extra:
        payload.update(extra)
    return payload
