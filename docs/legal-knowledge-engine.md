# ClearCaseIQ Legal Knowledge Engine

**Goal:** collect **every** open US law document, start with California, and let
attorneys **filter by personal injury (PI)** at query time.

Model: **full corpus in storage** + **`pi_relevant` / `pi_tags` metadata**.  
PI is a filter, not a separate incomplete collection.

## How we use Legal Data Hunter

[Legal Data Hunter](https://legaldatahunter.com/)
([worldwidelaw/legal-sources](https://github.com/worldwidelaw/legal-sources))
is the **collector fleet**. ClearCaseIQ is the **product index + attorney UX**.

| Layer | Who | Role |
|---|---|---|
| Collect | LDH collectors (AGPL) or our first-party Leginfo pipeline | Pull official gazettes / bulk dumps |
| Normalize | LDH `{_id,_source,_type,title,text,date,url}` or our Leginfo parser | Stable document shape |
| Index | ClearCaseIQ `legal_document_chunks` + provenance | Embeddings, PI tags, firm retrieval |
| Query | `RetrievalFilter(jurisdiction="CA", pi_only=True)` | Attorney-facing answers with citations |
| Bridge (optional) | LDH Search API `POST /v1/search` | Gap-fill until a source is fully indexed |

**AGPL rule:** run LDH collectors **out of process** (clone + `bootstrap.py`),
export JSONL, then `ingest_ldh_jsonl.py`. Do not link AGPL collector code into
the ClearCaseIQ app binary unless counsel clears it. Hosted Search API is fine
as a separate HTTP client.

### CA first (LDH sources)

| LDH source | Content | ClearCaseIQ action |
|---|---|---|
| `US/CA-Legislation` | All 29 CA codes + Constitution (~162k sections) via Leginfo zip | Prefer our `ingest_ca_leginfo_statutes.py` (same dump) **or** LDH JSONL → `ingest_ldh_jsonl.py` |
| `US/CA-Courts` | CA Supreme / Court of Appeal opinions (CourtListener) | LDH collect → JSONL ingest (Phase 2) |
| `US/CA-AdminCode` | California Code of Regulations | LDH JSONL ingest |
| `US/CourtListenerBulk` | National opinions bulk | Filter courts `cal*` for CA; later all US |

### USA expansion (same pattern)

1. For each state / federal source in `LDH_USA_PRIORITY_SOURCES`, run the LDH
   collector → JSONL → `ingest_ldh_jsonl.py`.
2. Keep tagging with `tag_pi()` so `pi_only=true` works nationwide.
3. Optionally call Search API with `country: ["US"]` while bulk ingest catches up.

## What shipped

| Piece | Path |
|---|---|
| Full CA code list | `apps/ml-service/src/legal_knowledge/leginfo.py` → `ALL_CA_CODES` |
| PI tagging | `apps/ml-service/src/legal_knowledge/pi_tags.py` |
| LDH adapter + Search client | `apps/ml-service/src/legal_knowledge/ldh.py` |
| CA full-corpus ingest | `apps/ml-service/pipelines/ingest_ca_leginfo_statutes.py` |
| LDH JSONL ingest | `apps/ml-service/pipelines/ingest_ldh_jsonl.py` |
| Provenance | `legal_source_ingestions` in `sql/init_pgvector.sql` |
| Query filter | `RetrievalFilter.pi_only` |

## Run — collect all CA statutes (recommended start)

```bash
cd apps/ml-service
psql "$DATABASE_URL" -f sql/init_pgvector.sql   # once

# Download ~1GB Leginfo zip and index EVERY active section in EVERY CA code.
# Chunks are PI-tagged; filter later with pi_only=true.
python pipelines/ingest_ca_leginfo_statutes.py --download --all-sections

# Smoke / fast path: curated PI seed only
python pipelines/ingest_ca_leginfo_statutes.py --local-zip ./artifacts/corpus/pubinfo_2025.zip --seed-only
```

## Run — CA case law (LDH US/CA-Courts equivalent)

CourtListener’s REST API now requires a token. Default path uses the public CC0
bulk pack `docketx/us-caselaw-ca` (~245k CA appellate opinions from CourtListener):

```bash
cd apps/ml-service
python pipelines/ingest_ca_case_law.py --jsonl-only --replace
# → artifacts/corpus/courtlistener_ca.jsonl + courtlistener_ca_manifest.json
```

Optional live API (needs `COURTLISTENER_API_TOKEN`):

```bash
python pipelines/ingest_ca_case_law.py --api --max-clusters 100 --jsonl-only
```

JSONL fallback search loads **all** `artifacts/corpus/*.jsonl` shards (statutes + case law).

## Run — Legal Data Hunter collectors (other sources)

```bash
# Separate clone (AGPL stays outside ClearCaseIQ)
git clone https://github.com/worldwidelaw/legal-sources.git
cd legal-sources
# e.g. US/CA-AdminCode, then export JSONL

cd ../ClearCaseIQ/apps/ml-service
python pipelines/ingest_ldh_jsonl.py --input ./artifacts/ldh/US-CA-AdminCode.jsonl --expect-ca
```

Optional Search API bridge (needs `LDH_API_KEY`):

```python
from src.legal_knowledge.ldh import search_ldh, ldh_to_documents
hits = search_ldh(
    "California personal injury statute of limitations",
    namespace="legislation",
    country=["US"],
    source=["US/CA-Legislation"],
    result_detail="full_text",
)
chunks = ldh_to_documents(hits)
```

## Query PI-only

```python
from src.retrieval import retrieval_store
from src.schemas import RetrievalFilter

retrieval_store.search(
    "two year personal injury limitation California",
    filters=RetrievalFilter(jurisdiction="CA", pi_only=True),
    top_k=8,
)
```

## Provenance / license

- CA Leginfo statutes: public domain (Gov. Code § 10248.5)
- Court opinions: public domain government edicts (CourtListener / LDH)
- Every chunk should carry `canonical_url`, `provider`, `ingest_id`, `pi_relevant`

## Tests

```bash
cd apps/ml-service
python -m pytest tests/test_leginfo_parser.py tests/test_ldh_and_pi_tags.py -q
```
