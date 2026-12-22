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
| `US/CA-Courts` | CA Supreme / Court of Appeal opinions (CourtListener) | First-party `ingest_ca_case_law.py` (`docketx/us-caselaw-ca`) |
| `US/CA-AdminCode` | California Code of Regulations | Nemotron CCR parquet via `ingest_ca_ccr_nemotron.py` (full text) + seed fallback |
| `US/CA-AGOpinions` | CA Attorney General formal opinions | First-party `ingest_ca_ag_opinions.py` (oag.ca.gov) |
| `US/CA-WCAB` | WCAB en banc / significant / panel decisions | First-party `ingest_ca_wcab.py` (dir.ca.gov) |
| `US/CourtListenerBulk` | National opinions bulk | Filter courts `cal*` for CA; later all US |

### USA expansion (same pattern)

**Preferred path (docketx CourtListener packs, CC0):** store **full** opinions,
tag with `tag_pi()`, filter PI at embed/query — do **not** build a separate
PI-only collection.

```bash
cd apps/ml-service
python pipelines/ingest_state_case_law.py --list
# Priority PI jurisdictions (CA/NY/TX/FL + major states + SCOTUS + fed appellate)
python pipelines/ingest_state_case_law.py --wave priority --jsonl-only --replace
# Or every state + federal pack (~55+):
python pipelines/ingest_state_case_law.py --wave all --jsonl-only --replace

# Windows helper
# .\scripts\ingest-usa-caselaw-matrix.ps1 -Wave priority

# Embed PI only into pgvector
python pipelines/embed_corpus_jsonl.py --pi-only --files courtlistener_wa.jsonl
```

`STATE_CASELAW` covers all `docketx/us-caselaw-{state}` packs plus SCOTUS /
federal / territories / tribal. Pack file lists are discovered from the HF
datasets API (base snapshot + deltas).

Optional LDH path: for each source in `LDH_USA_PRIORITY_SOURCES`, run the LDH
collector → JSONL → `ingest_ldh_jsonl.py`, or call Search API with
`country: ["US"]` while bulk ingest catches up.

## What shipped

| Piece | Path |
|---|---|
| Full CA code list | `apps/ml-service/src/legal_knowledge/leginfo.py` → `ALL_CA_CODES` |
| PI tagging | `apps/ml-service/src/legal_knowledge/pi_tags.py` |
| LDH adapter + Search client | `apps/ml-service/src/legal_knowledge/ldh.py` |
| CA full-corpus ingest | `apps/ml-service/pipelines/ingest_ca_leginfo_statutes.py` |
| CA case law ingest | `apps/ml-service/pipelines/ingest_ca_case_law.py` |
| CA AG opinions ingest | `apps/ml-service/pipelines/ingest_ca_ag_opinions.py` |
| CA CCR seed / JSONL | `apps/ml-service/pipelines/ingest_ca_ccr.py` |
| CA WCAB ingest | `apps/ml-service/pipelines/ingest_ca_wcab.py` |
| CA CCR Nemotron ingest | `apps/ml-service/pipelines/ingest_ca_ccr_nemotron.py` |
| NY/TX/FL/US statutes | `apps/ml-service/pipelines/ingest_state_statutes.py` |
| NY/TX/FL case law | `apps/ml-service/pipelines/ingest_state_case_law.py` |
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

## Run — CA AG opinions (LDH US/CA-AGOpinions equivalent)

Official public PDFs from oag.ca.gov (public domain). Index Q&A is always
collected; full PDF text needs `pypdf` (`pip install pypdf`).

```bash
cd apps/ml-service
# Fast path: recent years, index question + conclusion only
python pipelines/ingest_ca_ag_opinions.py --jsonl-only --years 2024,2025,2026 --no-pdf --replace

# Broader pull (rate-limited; optional PDF text)
python pipelines/ingest_ca_ag_opinions.py --jsonl-only --limit 100
```

## Run — CA Code of Regulations (LDH US/CA-AdminCode equivalent)

OAL does **not** publish a structured bulk dump of the CCR. Until LDH or
another open JSONL export is available:

```bash
cd apps/ml-service
# Curated PI citation seed (Cal/OSHA, insurance claims, SNF, child care, …)
python pipelines/ingest_ca_ccr.py --seed --jsonl-only --replace

# When you have an LDH / crawler export:
python pipelines/ingest_ca_ccr.py --input ./artifacts/ldh/US-CA-AdminCode.jsonl --jsonl-only
```

Do not scrape the Westlaw/Barclays online CCR into the product binary without
counsel review of ToS.

## Run — CA WCAB decisions (LDH US/CA-WCAB equivalent)

Public DIR listings (en banc, significant panel, ordinary panel). Index/summary
text is collected by default; pass `--fetch-pdf` with `pypdf` for full PDF text.

```bash
cd apps/ml-service
# Full listings (captions + en banc/SPD summaries)
python pipelines/ingest_ca_wcab.py --jsonl-only --replace

# Precedential only
python pipelines/ingest_ca_wcab.py --jsonl-only --series en_banc,significant_panel --replace
```


## Run — full CA CCR (Nemotron open pack)

OAL has no official structured dump. Use the CC-BY-4.0 Nemotron CCR parquet (~57k sections):

```bash
cd apps/ml-service
python pipelines/ingest_ca_ccr_nemotron.py --jsonl-only --replace
# Optional PI-only shard:
python pipelines/ingest_ca_ccr_nemotron.py --jsonl-only --pi-only --replace --output ./artifacts/corpus/ca_ccr_pi.jsonl
```

## Run — federal and state code collection (local staging)

From `apps/ml-service`, with PyArrow installed:

```bash
# Pilot: federal statutes, D.C. and NY statutes, and two regulation titles
python pipelines/collect_us_codes.py --states dc,ny --cfr 1,49

# Collect all sources available to this pipeline
python pipelines/collect_us_codes.py
```

The collector saves the U.S. House U.S. Code release-point XML, GovInfo eCFR
XML by title, and pinned state-code snapshots under `artifacts/statute-coverage`.
The state collector prefers the refreshed feed and labels older fallback
snapshots as legacy. GovInfo eCFR is a current editorial compilation; the
download dates and publisher `Last-Modified` headers are recorded per title.
These snapshots do not cover historical editions, state constitutions, session
laws, or state regulations. California regulations use the separate CCR
pipeline above.

The section-level JSONL keeps full text, citations, source links, checksums,
and heuristic `pi_relevant` / `pi_tags` fields. `coverage.json` records actual
artifacts, missing jurisdictions and titles, and any collection errors.
Rerun the same command to resume; use `--output-dir` with a new directory to
collect a fresh rolling eCFR snapshot. The staged JSONL is not retrieval-chunk
JSONL and is never loaded automatically into an index or database.

### Validate the PI authority pilot

From `apps/ml-service`, build the four-jurisdiction statute sample and run the
scenario checks. The answer key is used only for evaluation; section groups
are selected by the pilot script independently.
To test from another checkout without rebuilding vectors, use the
[precomputed QA fixture](../apps/ml-service/evals/fixtures/README.md).

```bash
python scripts/validate_pi_authority_pilot.py
python scripts/validate_pi_authority_pilot.py --verify-local-db
```

The local DB check requires a loopback PostgreSQL URL with pgvector available.
Once the pilot passes, run the following from a machine that can connect to
QA Postgres, using the gitignored QA env file or its equivalent:

```bash
python scripts/validate_pi_authority_pilot.py --qa-env ../../.env.qa.local
```

Only the separate `legal_pi_authority_pilot_v1` table is written. The QA
transaction commits after its cosine search passes the jurisdiction, PI,
legal-topic, and citation checks. The topic is supplied explicitly by each
pilot query, not inferred from free text. This does not change application
search or production.

## Run — NY / TX / FL (+ US Code) expansion

```bash
cd apps/ml-service
# PI-tagged statutes
python pipelines/ingest_state_statutes.py --states ny,tx,fl,us --pi-only --jsonl-only --replace

# PI-tagged case-law samples (full packs are multi-GB)
python pipelines/ingest_state_case_law.py --states ny,tx,fl --pi-only --jsonl-only --limit 2500 --replace
```

## Run — warm pgvector

**Windows native (recommended when Docker Desktop / VMP is blocked):** install
`pgvector` into local Postgres 16, `CREATE EXTENSION vector`, then:

```powershell
# From repo root — falls back to :5432 when Docker CLI is missing
.\scripts\warm-lke-pgvector.ps1
```

**Docker on :5433** (when Docker Desktop is available):

```bash
# From repo root
docker compose -f docker-compose.pgvector.yml up -d

cd apps/ml-service
set DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5433/injury_intelligence
python pipelines/embed_corpus_jsonl.py --pi-only --sources leginfo_ca,ca_ccr,ca_wcab --limit 20000
python pipelines/embed_corpus_jsonl.py --pi-only --files statutes_ny.jsonl,statutes_tx.jsonl,statutes_fl.jsonl --jurisdiction= --limit 15000
```

### QA deploy path

1. On QA RDS: `CREATE EXTENSION IF NOT EXISTS vector;` then apply
   `apps/ml-service/sql/init_pgvector.sql`.
2. Bring up the optional ML service:
   `docker compose -f docker-compose.deploy.yml --env-file .env.qa --profile ml up -d ml`
3. In `.env.qa`: `ML_SERVICE_URL=http://ml:8000`, `ML_RETRIEVAL_ENABLED=true`.
4. Warm embeddings against the QA `DATABASE_URL` (same scripts as local).
5. Smoke: `python apps/ml-service/scripts/eval_sol_retrieval.py` and
   `POST /v1/sol/calculate` for CA/NY/TX/FL.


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

## Product wiring (SOL + case coach)

The API attaches primary-authority citations when `ML_RETRIEVAL_ENABLED=true`
and `ML_SERVICE_URL` points at the ML service:

- `POST /v1/sol/calculate` → `citations[]`
- Case coach SOL insights → `citations[]` + authority line in `why`
- Case analysis ChatGPT grounding → `pi_only` + normalized jurisdiction

Helpers live in `api/src/lib/legal-grounding.ts`.

## Embed into pgvector

```bash
# Start local pgvector (repo root) — requires Docker Desktop
docker compose up -d db

# Host-side embed (PI statutes first)
cd apps/ml-service
set DATABASE_URL=postgresql://postgres:postgres@localhost:5432/injury_intelligence
python pipelines/embed_corpus_jsonl.py --pi-only --sources leginfo_ca

# Optional: sample of PI case law
python pipelines/embed_corpus_jsonl.py --pi-only --sources courtlistener_ca --limit 5000
```

`ON CONFLICT (external_id)` makes re-runs safe.

SOL citations (SOL calculator and case coach) do not use pgvector. They come
only from the curated, source-checked rows in `api/data/sol-authority.json`.
Each row records its jurisdiction, claim types, defendant types, official
source URL, accrual-date window, last verification date, applicability
conditions, exceptions and attorney-review status. When no row applies, the
API returns no citations, the message "Legal authority not yet verified for
this jurisdiction and claim type." and `requiresAttorneyDeadlineVerification:
true`. The calculated deadline is unaffected.

## Eval — SOL gold precision@k

```bash
cd apps/ml-service
set DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/injury_intelligence
python scripts/eval_sol_retrieval.py --top-k 5
```

Gold cases live in `evals/sol_gold.json` (CCP 335.1, CPLR 214(5), TX 16.003, FL 95.11, …).

## Provenance / license

- CA Leginfo statutes: public domain (Gov. Code § 10248.5)
- Court opinions: public domain government edicts (CourtListener / LDH)
- Every chunk should carry `canonical_url`, `provider`, `ingest_id`, `pi_relevant`

## Tests

```bash
cd apps/ml-service
python -m pytest tests/test_leginfo_parser.py tests/test_ldh_and_pi_tags.py tests/test_ag_opinions_and_ccr.py tests/test_wcab.py -q
```
