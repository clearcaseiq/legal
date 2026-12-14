# Warm Legal Knowledge Engine pgvector and embed PI shards.
# Prefer Docker on :5433 when available; otherwise use native Postgres+pgvector on :5432.

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$docker = Join-Path $env:ProgramFiles "Docker\Docker\resources\bin\docker.exe"
$useDocker = Test-Path $docker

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

Write-Host "Embedding NY/TX/FL PI statutes sample…"
python pipelines/embed_corpus_jsonl.py --pi-only --jurisdiction= --files statutes_ny.jsonl,statutes_tx.jsonl,statutes_fl.jsonl,statutes_us.jsonl --limit 20000 --batch-size 32

Write-Host "Done. DATABASE_URL for ML service: $env:DATABASE_URL"
