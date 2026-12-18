#!/usr/bin/env python3
"""Stage full-text statute and regulation snapshots locally, without indexing."""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from urllib.parse import quote
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.legal_knowledge.pi_tags import tag_pi  # noqa: E402
from src.legal_knowledge.state_caselaw import resolve_wave  # noqa: E402

HF = "https://huggingface.co"
STATE_FEEDS = (
    ("us-statutes-full", "3daeca4d7e7b571106c8032e636a8c757a2d5f79", "data/parquet"),
    ("us-statutes", "c5d335e0029a65b400fbe37392e9c31e3590dca6", "data?recursive=true"),
)
RELEASE = "119-154"
USLM = f"https://uscode.house.gov/download/releasepoints/us/pl/119/154/xml_uscAll@{RELEASE}.zip"
GOVINFO = "https://www.govinfo.gov/bulkdata/ECFR"
ECFR_TITLES = set(range(1, 51)) - {35}  # Title 35 is reserved.
STATES = set(resolve_wave("states"))
FORMAT = 2
# Exact citations for core PI authorities that general text heuristics can miss.
PI_CITATIONS = {
    ("DC", "D.C. Code § 12-301"): "statute_of_limitations",
    ("US", "49 CFR § 395.8"): "auto",  # Carrier driver hours-of-service records.
}
BLOCKS = {"P", "FP", "PSPACE", "NOTE", "HEAD", "HD", "ROW", "ENTRY", "TD", "TR",
          "SUBSECTION", "PARAGRAPH", "SUBPARAGRAPH", "ITEM", "CLAUSE", "SUBCLAUSE",
          "NUM", "HEADING", "SOURCECREDIT"}


def digest(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def now():
    return datetime.now(timezone.utc).isoformat()


def open_url(url):
    request = Request(url, headers={"User-Agent": "ClearCaseIQ-CodeSnapshots/1.0"})
    return urlopen(request, timeout=90)


@contextmanager
def atomic(path, mode="w"):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(
        dir=path.parent, prefix=f".{path.name}.", suffix=".part", delete=False
    ) as temp:
        partial = Path(temp.name)
    try:
        with partial.open(mode, **({"encoding": "utf-8", "newline": "\n"} if mode == "w" else {})) as out:
            yield out
        partial.replace(path)
    finally:
        partial.unlink(missing_ok=True)


def write_json(path, data):
    with atomic(path) as out:
        json.dump(data, out, ensure_ascii=False, indent=2)
        out.write("\n")


def download(url, path, *, size=None, sha256=None):
    info_path = path.with_suffix(path.suffix + ".source.json")
    if path.is_file() and info_path.is_file():
        info = json.loads(info_path.read_text(encoding="utf-8"))
        if (info["url"] == url and path.stat().st_size == info["bytes"] > 0
                and (size is None or size == info["bytes"])
                and (sha256 is None or sha256 == info["sha256"])):
            return info
    sha = hashlib.sha256()
    received = 0
    with atomic(path, "wb") as out, open_url(url) as response:
        length = response.headers.get("Content-Length")
        for block in iter(lambda: response.read(1024 * 1024), b""):
            out.write(block)
            sha.update(block)
            received += len(block)
        if not received or (length is not None and received != int(length)) or (
            size is not None and received != size
        ) or (sha256 is not None and sha.hexdigest() != sha256):
            raise ValueError(f"Incomplete or invalid download: {url}")
        info = {"url": url, "bytes": received, "sha256": sha.hexdigest(),
                "last_modified": response.headers.get("Last-Modified"), "downloaded_at": now()}
    write_json(info_path, info)
    return info


def state_catalog(output):
    sources = {}
    for feed, revision, tree in STATE_FEEDS:
        url = f"{HF}/api/datasets/docketx/{feed}/tree/{revision}/{tree}"
        cached = output / "raw" / f"{feed}-{revision}-tree.json"
        download(url, cached)
        for item in json.loads(cached.read_text(encoding="utf-8")):
            path = item["path"]
            fresh = tree == "data/parquet"
            match = re.fullmatch(
                r"data/parquet/([a-z]{2})-statutes\.parquet" if fresh
                else r"data/([a-z]{2})/statutes\.jsonl\.gz", path,
            )
            if not match or match[1] not in STATES or match[1] in sources:
                continue
            sources[match[1]] = {
                "url": f"{HF}/datasets/docketx/{feed}/resolve/{revision}/{path}",
                "feed": feed, "revision": revision, "tier": "refreshed" if fresh else "legacy",
                "name": path.rsplit("/", 1)[-1], "size": item["size"],
                "sha256": item.get("lfs", {}).get("oid"),
            }
    return sources


def state_rows(path, jurisdiction):
    if path.suffix == ".parquet":
        from pyarrow.parquet import ParquetFile

        rows = (row for batch in ParquetFile(path).iter_batches(batch_size=2048)
                for row in batch.to_pylist())
    else:
        def legacy():
            with gzip.open(path, "rt", encoding="utf-8") as handle:
                for line in handle:
                    if line.strip():
                        yield json.loads(line)

        rows = legacy()
    for row in rows:
        if row["jurisdiction"].lower() != jurisdiction:
            raise ValueError(f"Unexpected jurisdiction {row['jurisdiction']} in {path.name}")
        text = row["text"]
        if row.get("sha256") and digest(text) != row["sha256"]:
            raise ValueError(f"Text checksum differs for {row['id']}")
        code = row.get("code") or ""
        citation = row.get("citation") or ""
        section = row.get("section") or citation.partition("§")[-1].strip()
        yield {
            "id": f"statute:{jurisdiction}:{row['id']}", "kind": "statute",
            "jurisdiction": jurisdiction.upper(), "code": code, "section": section,
            "citation": citation, "title": row.get("title"), "text": text,
            "source_url": row.get("source"), "source_date": row.get("source_doc_date"),
            "source_retrieved_at": row.get("retrieved_at"), "license": row.get("license"),
            "law_code": code.upper() if jurisdiction == "ca" else None,
        }


def local_name(element):
    return element.tag.rsplit("}", 1)[-1]


def xml_text(element):
    parts = []

    def visit(node):
        if node.text:
            parts.append(node.text)
        for child in node:
            block = local_name(child).upper() in BLOCKS
            if block:
                parts.append("\n")
            visit(child)
            if block:
                parts.append("\n")
            if child.tail:
                parts.append(child.tail)

    if element is not None:
        visit(element)
    return "\n".join(line.strip() for line in "".join(parts).splitlines() if line.strip())


def xml_units(handle, match):
    """Keep only the current legal unit in memory, including its inline markup."""
    stack = []
    unit = None
    for event, elem in ET.iterparse(handle, events=("start", "end")):
        if event == "start":
            stack.append(elem)
            if unit is None and match(elem):
                unit = elem
            continue
        if elem is unit:
            yield elem
            unit = None
        if unit is None and len(stack) > 1:
            stack[-2].remove(elem)
        stack.pop()


def usc_rows(handle, archive_title=None):
    pattern = re.compile(r"/us/usc/t(\d+)([a-z]?)((?:/[^/\s]+)*)/s([^/\s]+)")
    for elem in xml_units(handle, lambda e: local_name(e) in {"section", "courtRule", "reorganizationPlan"}):
        identifiers = elem.get("identifier", "").split()
        if not identifiers:
            continue
        heading = xml_text(elem.find("{*}heading"))
        text = xml_text(elem)
        for identifier in identifiers:
            match = pattern.fullmatch(identifier)
            kind = local_name(elem)
            law_code = None
            if kind == "section" and match:
                title, suffix, path, section = match.groups()
                label = f"{title} U.S.C." + (" App." if suffix or path else "")
                citation = f"{label} § {section}"
                if path.startswith("/pl/"):
                    citation += f" (Pub. L. {path.removeprefix('/pl/').replace('/', '-')})"
                if title == "28" and not (suffix or path):
                    law_code = "USC28"
            elif kind in {"courtRule", "reorganizationPlan"} and archive_title:
                label = f"{archive_title} U.S.C. App."
                num = elem.find("{*}num")
                section = num.get("value", "") if num is not None else ""
                citation = f"{label}, {heading}" if not section else f"{label}, {xml_text(num)}"
                # Rules with the same number in different court rule sets are not interchangeable.
                rule_set = re.search(r"/courtRules/([^/]+)/", identifier)
                if rule_set:
                    citation += f" ({rule_set[1]})"
            else:
                continue
            yield {
                "id": f"uslm:{identifier}", "kind": {
                    "section": "statute", "courtRule": "court_rule",
                    "reorganizationPlan": "reorganization_plan",
                }[kind], "jurisdiction": "US", "code": label, "section": section,
                "citation": citation, "title": heading, "text": text, "source_url": USLM,
                "law_code": law_code,
            }


def cfr_rows(handle, title):
    types = {"SECTION", "APPENDIX"}
    for elem in xml_units(handle, lambda e: e.get("TYPE") in types and local_name(e).startswith("DIV")):
        number = elem.get("N", "").removeprefix("§").strip()
        heading = xml_text(elem.find("HEAD"))
        appendix = elem.get("TYPE") == "APPENDIX"
        citation = (f"{title} CFR {number}" if appendix else f"{title} CFR § {number}")
        canonical = f"https://www.ecfr.gov/current/title-{title}"
        if not appendix and number:
            canonical += f"/section-{quote(number, safe='.-')}"
        yield {
            "id": f"regulation:uscfr:{elem.attrib['NODE']}", "kind": "regulation",
            "jurisdiction": "US", "code": f"{title} CFR", "section": number,
            "citation": citation, "title": heading, "text": xml_text(elem),
            "source_url": canonical, "law_code": None,
        }


def publish(output, name, rows, info):
    data = output / f"{name}.jsonl"
    count = pi_count = duplicates = empty = 0
    seen = set()
    file_hash = hashlib.sha256()
    with atomic(data) as out:
        for row in rows:
            if not row["text"] or not row["text"].strip():
                empty += 1
                continue
            sha = digest(row["text"])
            key = (row["id"], sha)
            if key in seen:
                duplicates += 1
                continue
            seen.add(key)
            row["id"] = f"{row['id']}:{sha}"
            law_code = row.pop("law_code")
            pi = tag_pi(law_code=law_code, section_num=row["section"], title=row["title"],
                        body=row["text"], doc_type=row["kind"])
            seed = PI_CITATIONS.get((row.get("jurisdiction"), row.get("citation")))
            tags = tuple(dict.fromkeys((*pi.pi_tags, "pi_seed", seed))) if seed else pi.pi_tags
            row.update(
                text_sha256=sha, pi_relevant=bool(seed) or pi.pi_relevant, pi_tags=tags,
                pi_score=1.0 if seed else pi.pi_score,
                pi_reason="curated_pi_citation" if seed else pi.reason,
            )
            line = json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n"
            out.write(line)
            file_hash.update(line.encode("utf-8"))
            count += 1
            pi_count += row["pi_relevant"]
            if count % 10_000 == 0:
                print(f"{name}: normalized {count:,} records so far", flush=True)
        if not count:
            raise ValueError(f"No legal text found in {name}")
    manifest = {
        "format": FORMAT, "artifact": data.name, "bytes": data.stat().st_size,
        "sha256": file_hash.hexdigest(), "records": count, "pi_records": pi_count,
        "duplicates": duplicates, "empty": empty, "source": info, "completed_at": now(),
    }
    write_json(output / f"{name}.manifest.json", manifest)
    print(f"{name}: {count:,} records ({pi_count:,} PI-tagged)", flush=True)


def collect(output, name, url, raw, read, **source):
    manifest_path = output / f"{name}.manifest.json"
    data = output / f"{name}.jsonl"
    if manifest_path.exists() and data.exists():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if (manifest["format"] == FORMAT and manifest["source"]["url"] == url
                and manifest["bytes"] == data.stat().st_size):
            print(f"{name}: already collected", flush=True)
            return
    info = download(url, raw, size=source.pop("size", None), sha256=source.pop("sha256", None))
    publish(output, name, read(raw), {**source, **info})


def read_usc_archive(raw):
    with zipfile.ZipFile(raw) as archive:
        names = [(name, match[1]) for name in archive.namelist()
                 if (match := re.search(r"(?:^|/)usc0*(\d+)[a-z]*\.xml$", name, re.I))]
        if len(names) < 50:
            raise ValueError("Expected the U.S. Code all-title archive")
        for name, title in names:
            with archive.open(name) as handle:
                yield from usc_rows(handle, archive_title=title)


def read_cfr_file(raw, title):
    with raw.open("rb") as handle:
        yield from cfr_rows(handle, title)


def write_coverage(output, sources, failures, *, running):
    records = {}
    for manifest_path in sorted(output.glob("*.manifest.json")):
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        artifact = output / manifest["artifact"]
        if manifest["format"] == FORMAT and artifact.is_file() and artifact.stat().st_size == manifest["bytes"]:
            records[artifact.stem] = manifest
    states = {code: {
        "status": ("collected" if f"statutes-{code}" in records else
                   "catalog_unavailable" if "state_catalog" in failures else
                   "not_collected" if code in sources else "no_source_in_selected_feeds"),
        "source": sources.get(code),
    } for code in sorted(STATES)}
    write_json(output / "coverage.json", {
        "updated_at": now(), "running": running, "state_statutes": states,
        "federal_statutes": "collected" if "us-code" in records else "not_collected",
        "ecfr_titles_collected": sorted(int(name[4:]) for name in records if name.startswith("cfr-")),
        "ecfr_titles_not_collected": sorted(n for n in ECFR_TITLES if f"cfr-{n}" not in records),
        "ecfr_reserved_titles": [35],
        "state_regulations": "not collected by this pipeline",
        "scope": "Code sections, not historical editions, session laws, or constitutions. "
                 "Coverage is collection status, not a claim of jurisdictional completeness.",
        "artifacts": records, "last_run_errors": failures,
    })


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=ROOT / "artifacts" / "statute-coverage")
    parser.add_argument("--states", default="all", help="all, none, or comma-separated state/DC codes")
    parser.add_argument("--skip-us-code", action="store_true")
    parser.add_argument("--cfr", default="all", help="all, none, or comma-separated non-reserved titles")
    args = parser.parse_args()
    states = STATES if args.states == "all" else set() if args.states == "none" else set(args.states.split(","))
    try:
        titles = ECFR_TITLES if args.cfr == "all" else set() if args.cfr == "none" else {
            int(title) for title in args.cfr.split(",")
        }
    except ValueError:
        parser.error("--cfr takes all, none, or comma-separated title numbers")
    if states - STATES or titles - ECFR_TITLES:
        parser.error("Unknown state/DC code or unsupported CFR title")
    output = args.output_dir
    raw = output / "raw"
    failures = {}
    sources = {}
    try:
        sources = state_catalog(output)
    except Exception as exc:
        failures["state_catalog"] = str(exc)
    jobs = {"states": [], "usc": [], "cfr": []}
    print(f"Sources queued: {len(states & sources.keys())} state/DC snapshots, "
          f"{int(not args.skip_us_code)} U.S. Code archive, {len(titles)} eCFR titles", flush=True)
    for code in sorted(states & sources.keys()):
        item = sources[code]
        jobs["states"].append((f"statutes-{code}", item["url"],
                               raw / item["revision"] / code / item["name"],
                               lambda path, code=code: state_rows(path, code),
                               {k: v for k, v in item.items() if k not in {"url", "name"}}))
    if not args.skip_us_code:
        jobs["usc"].append(("us-code", USLM, raw / f"usc-{RELEASE}.zip", read_usc_archive,
                            {"release": RELEASE, "provider": "OLRC"}))
    for n in sorted(titles):
        jobs["cfr"].append((f"cfr-{n}", f"{GOVINFO}/title-{n}/ECFR-title{n}.xml",
                            raw / f"ecfr-title{n}.xml", lambda path, n=n: read_cfr_file(path, n),
                            {"title": n, "provider": "GovInfo eCFR"}))

    coverage_lock = Lock()
    write_coverage(output, sources, failures, running=True)

    def run(group):
        for name, url, path, read, metadata in group:
            error = None
            try:
                collect(output, name, url, path, read, **metadata)
            except Exception as exc:
                error = str(exc)
                print(f"{name} failed: {exc}", file=sys.stderr, flush=True)
            with coverage_lock:
                if error is not None:
                    failures[name] = error
                write_coverage(output, sources, failures, running=True)

    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(run, jobs.values()))
    write_coverage(output, sources, failures, running=False)
    if failures:
        print(f"Collection finished with {len(failures)} error(s); see coverage.json", file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
