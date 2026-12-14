# Warm Legal Knowledge Engine pgvector and embed PI shards.
# Prefer Docker on :5433 when available; otherwise use native Postgres+pgvector on :5432.
#
# Optional env:
#   LKE_CA_CL_LIMIT   (default 5000)  — CourtListener CA PI chunks
#   LKE_STATE_CL_LIMIT (default 2000) — CourtListener NY/TX/FL each
#   LKE_SKIP_CL=1                     — skip case-law embeds

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$docker = Join-Path $env:ProgramFiles "Docker\Docker\resources\bin\docker.exe"
$useDocker = Test-Path $docker

$caClLimit = if ($env:LKE_CA_CL_LIMIT) { [int]$env:LKE_CA_CL_LIMIT } else { 5000 }
$stateClLimit = if ($env:LKE_STATE_CL_LIMIT) { [int]$env:LKE_STATE_CL_LIMIT } else { 2000 }
$skipCl = $env:LKE_SKIP_CL -eq "1"

Set-Location $repoRoot

if ($useDocker) {
  Write-Host "Starting Docker pgvector on :5433…"
  & $docker compose -f docker-compose.pgvector.yml up -d
  & $docker compose -f docker-compose.pgvector.yml ps
  $env:DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:5433/injury_intelligence"
} else {
  Write-Host "Docker CLI not found — using native Postgres/pgvector on :5432."
  $env:DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:5432/injury_intelligence"
}

Set-Location (Join-Path $repoRoot "apps\ml-service")

Write-Host "Embedding CA PI statutes/CCR/WCAB/AG sample…"
python pipelines/embed_corpus_jsonl.py --pi-only --files legal_corpus.jsonl,ca_ccr.jsonl,ca_wcab.jsonl,ca_ag_opinions.jsonl,ca_wcab_panel_pdf.jsonl --limit 25000 --batch-size 32

Write-Host "Embedding NY/TX/FL/US PI statutes sample…"
python pipelines/embed_corpus_jsonl.py --pi-only --jurisdiction= --files statutes_ny.jsonl,statutes_tx.jsonl,statutes_fl.jsonl,statutes_us.jsonl --limit 20000 --batch-size 32

if (-not $skipCl) {
  Write-Host "Embedding CourtListener CA PI (limit=$caClLimit)…"
  python pipelines/embed_corpus_jsonl.py --pi-only --files courtlistener_ca.jsonl --limit $caClLimit --batch-size 32

  Write-Host "Embedding CourtListener NY/TX/FL PI (limit=$stateClLimit each)…"
  python pipelines/embed_corpus_jsonl.py --pi-only --jurisdiction= --files courtlistener_ny.jsonl --limit $stateClLimit --batch-size 32
  python pipelines/embed_corpus_jsonl.py --pi-only --jurisdiction= --files courtlistener_tx.jsonl --limit $stateClLimit --batch-size 32
  python pipelines/embed_corpus_jsonl.py --pi-only --jurisdiction= --files courtlistener_fl.jsonl --limit $stateClLimit --batch-size 32
}

Write-Host "Done. DATABASE_URL for ML service: $env:DATABASE_URL"
