# Warm Legal Knowledge Engine pgvector (port 5433) and embed PI shards.
# Requires Docker Desktop running (first launch may ask you to accept the license in the GUI).

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$docker = Join-Path $env:ProgramFiles "Docker\Docker\resources\bin\docker.exe"
if (-not (Test-Path $docker)) {
  throw "Docker CLI not found at $docker. Install Docker Desktop and relaunch."
}

Set-Location $repoRoot
& $docker compose -f docker-compose.pgvector.yml up -d
& $docker compose -f docker-compose.pgvector.yml ps

$env:DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:5433/injury_intelligence"
Set-Location (Join-Path $repoRoot "apps\ml-service")

Write-Host "Embedding CA PI statutes/CCR/WCAB sample…"
python pipelines/embed_corpus_jsonl.py --pi-only --sources leginfo_ca,ca_ccr,ca_wcab,ca_ag_opinions --limit 25000

Write-Host "Embedding NY/TX/FL PI statutes sample…"
python pipelines/embed_corpus_jsonl.py --pi-only --files statutes_ny.jsonl,statutes_tx.jsonl,statutes_fl.jsonl,statutes_us.jsonl --jurisdiction "" --limit 20000

Write-Host "Done. DATABASE_URL for ML service: $env:DATABASE_URL"
