"""CourtListener CA case-law collector (public-domain opinions).

Uses the Free Law Project REST API. Optional COURTLISTENER_API_TOKEN raises
rate limits; anonymous access works with polite delays.

Equivalent LDH source: US/CA-Courts — we collect first-party to avoid linking
AGPL collector code into ClearCaseIQ.
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Iterator

from ..schemas import RetrievalDocument
from .ldh import LdhDocument, ldh_to_documents

API_BASE = os.getenv("COURTLISTENER_API_BASE", "https://www.courtlistener.com/api/rest/v4")
API_TOKEN = os.getenv("COURTLISTENER_API_TOKEN")

# California courts on CourtListener (same set LDH US/CA-Courts targets).
CA_COURT_IDS: tuple[str, ...] = (
    "cal",  # Supreme Court of California
    "calctapp",  # Court of Appeal (combined / legacy)
    "calctapp1d",
    "calctapp2d",
    "calctapp3d",
    "calctapp4d",
    "calctapp5d",
    "calctapp6d",
    "calsuperct",  # published Superior Court (small set)
)


@dataclass(frozen=True)
class FetchStats:
    courts: tuple[str, ...]
    clusters: int
    opinions: int
    with_text: int


def _headers() -> dict[str, str]:
    headers = {
        "User-Agent": "ClearCaseIQ-LegalKnowledge/1.0 (CA case law ingest; contact support@clearcaseiq.com)",
        "Accept": "application/json",
    }
    if API_TOKEN:
        headers["Authorization"] = f"Token {API_TOKEN}"
    return headers


def _get_json(url: str, *, timeout: int = 90) -> dict[str, Any]:
    req = urllib.request.Request(url, headers=_headers())
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"CourtListener HTTP {exc.code} for {url}: {body[:300]}") from exc


def _absolute(url: str) -> str:
    if url.startswith("http"):
        return url
    return urllib.parse.urljoin("https://www.courtlistener.com", url)


def iter_ca_clusters(
    *,
    courts: tuple[str, ...] = CA_COURT_IDS,
    filed_after: str | None = None,
    filed_before: str | None = None,
    max_clusters: int = 0,
    page_delay_sec: float = 1.0,
) -> Iterator[dict[str, Any]]:
    """Yield opinion clusters for California courts (newest first)."""
    yielded = 0
    for court in courts:
        params: dict[str, str] = {
            "docket__court": court,
            "order_by": "-date_filed",
            "page_size": "100",
        }
        if filed_after:
            params["date_filed__gte"] = filed_after
        if filed_before:
            params["date_filed__lte"] = filed_before
        url: str | None = f"{API_BASE}/clusters/?{urllib.parse.urlencode(params)}"
        while url:
            payload = _get_json(url)
            for cluster in payload.get("results") or []:
                yield cluster
                yielded += 1
                if max_clusters and yielded >= max_clusters:
                    return
            url = payload.get("next")
            if url:
                time.sleep(page_delay_sec)


def _opinion_text(opinion: dict[str, Any]) -> str:
    for key in (
        "plain_text",
        "html_with_citations",
        "html_columbia",
        "html_lawbox",
        "html_anon_2020",
        "html",
        "xml_harvard",
    ):
        value = opinion.get(key)
        if isinstance(value, str) and value.strip():
            # Strip crude HTML tags if we picked an HTML field.
            if key.startswith("html") or key.startswith("xml"):
                import re
                from html import unescape

                text = re.sub(r"<br\s*/?>", "\n", value, flags=re.IGNORECASE)
                text = re.sub(r"</p>", "\n\n", text, flags=re.IGNORECASE)
                text = re.sub(r"<[^>]+>", "", text)
                return unescape(text).strip()
            return value.strip()
    return ""


def cluster_to_ldh_documents(cluster: dict[str, Any], *, fetch_opinions: bool = True) -> list[LdhDocument]:
    """Map a CourtListener cluster (+ opinions) into LDH-shaped documents."""
    cluster_id = str(cluster.get("id") or "")
    if not cluster_id:
        return []

    case_name = (
        cluster.get("case_name")
        or cluster.get("case_name_full")
        or cluster.get("slug")
        or f"Cluster {cluster_id}"
    )
    date_filed = cluster.get("date_filed")
    citations = cluster.get("citations") or []
    citation_str = None
    if isinstance(citations, list) and citations:
        first = citations[0]
        if isinstance(first, dict):
            citation_str = first.get("cite") or first.get("volume")
        elif isinstance(first, str):
            citation_str = first

    absolute_url = _absolute(cluster.get("absolute_url") or f"/opinion/{cluster_id}/")
    court_id = None
    docket = cluster.get("docket")
    if isinstance(docket, str) and docket:
        # Would need another fetch; leave court from filter context if missing.
        pass
    if isinstance(docket, dict):
        court_id = docket.get("court_id") or (docket.get("court") or {}).get("id")

    opinion_urls = cluster.get("sub_opinions") or cluster.get("opinions") or []
    docs: list[LdhDocument] = []

    if not fetch_opinions or not opinion_urls:
        # Cluster-only stub — skip empty bodies.
        return []

    for ref in opinion_urls:
        opinion_url = ref if isinstance(ref, str) else (ref.get("url") if isinstance(ref, dict) else None)
        if not opinion_url:
            continue
        opinion = _get_json(_absolute(opinion_url))
        text = _opinion_text(opinion)
        if not text or len(text) < 200:
            continue
        opinion_id = str(opinion.get("id") or "")
        author = opinion.get("author_str") or ""
        title = case_name if not author else f"{case_name} ({author})"
        docs.append(
            LdhDocument(
                source="US/CA-Courts",
                source_id=f"cl-opinion-{opinion_id or cluster_id}",
                doc_type="case_law",
                title=str(title),
                text=text,
                url=_absolute(opinion.get("absolute_url") or absolute_url),
                date=str(date_filed) if date_filed else None,
                country="US",
                jurisdiction="CA",
                court=str(court_id or cluster.get("court") or "California"),
                case_number=(
                    str(cluster.get("docket_number") or cluster.get("slug") or "") or None
                ),
                law_code=None,
                section_num=None,
                raw={
                    "cluster_id": cluster_id,
                    "opinion_id": opinion_id,
                    "citation": citation_str,
                    "precedential_status": cluster.get("precedential_status"),
                    "provider": "courtlistener",
                },
            )
        )
        time.sleep(0.25)
    return docs


def collect_ca_case_law(
    *,
    courts: tuple[str, ...] = CA_COURT_IDS,
    filed_after: str | None = None,
    filed_before: str | None = None,
    max_clusters: int = 0,
    page_delay_sec: float = 1.0,
    ingest_id: str | None = None,
) -> tuple[list[RetrievalDocument], FetchStats]:
    """Fetch CA clusters/opinions and return PI-tagged retrieval chunks."""
    all_ldh: list[LdhDocument] = []
    clusters = 0
    with_text = 0
    for cluster in iter_ca_clusters(
        courts=courts,
        filed_after=filed_after,
        filed_before=filed_before,
        max_clusters=max_clusters,
        page_delay_sec=page_delay_sec,
    ):
        clusters += 1
        docs = cluster_to_ldh_documents(cluster)
        if docs:
            with_text += len(docs)
            all_ldh.extend(docs)
        if clusters % 25 == 0:
            print(
                f"  … clusters={clusters} opinions_with_text={with_text} chunks_pending≈{len(all_ldh)}",
                flush=True,
            )

    retrieved_at = datetime.now(timezone.utc).isoformat()
    chunks = ldh_to_documents(all_ldh, ingest_id=ingest_id, retrieved_at=retrieved_at)
    # Stamp provider explicitly for courtlistener-native path.
    for chunk in chunks:
        chunk.metadata["provider"] = "courtlistener"
        chunk.metadata["ldh_source"] = "US/CA-Courts"
        chunk.source = "courtlistener_ca"

    stats = FetchStats(
        courts=courts,
        clusters=clusters,
        opinions=with_text,
        with_text=with_text,
    )
    return chunks, stats
