# Warm QA RDS pgvector from this machine's local corpus JSONL.
# Requires outbound access to QA RDS (VPN/SSM tunnel) and QA DATABASE_URL.
#
# Do NOT paste the password into chat. Either:
#   1) Put DATABASE_URL=... in repo-root .env.qa.local (gitignored), or
#   2) Set $env:DATABASE_URL in your own shell, then:
#        .\scripts\warm-qa-pgvector.ps1
#
# For SSM, keep the QA RDS hostname in DATABASE_URL, set its port to the
# forwarded local port (e.g. 15432), and add hostaddr=127.0.0.1 to its query.
# Optional: LKE_QA_LIMIT (default 8000) caps total chunks for a first warm.

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$qaEnvFile = Join-Path $repoRoot ".env.qa.local"

function Test-LoopbackDatabaseUrl([string]$DatabaseUrl) {
  $uri = $null
  if ([Uri]::TryCreate($DatabaseUrl, [UriKind]::Absolute, [ref]$uri)) {
    return $uri.IsLoopback
  }
  return $false
}

if ((-not $env:DATABASE_URL -or (Test-LoopbackDatabaseUrl $env:DATABASE_URL)) -and (Test-Path $qaEnvFile)) {
  Get-Content $qaEnvFile | ForEach-Object {
    if ($_ -match '^\s*DATABASE_URL\s*=\s*(.+)\s*$') {
      $env:DATABASE_URL = $Matches[1].Trim().Trim('"').Trim("'")
    }
  }
}
if (-not $env:DATABASE_URL) {
  throw "Set DATABASE_URL to the QA RDS connection string (shell or .env.qa.local) before warming."
}
if (Test-LoopbackDatabaseUrl $env:DATABASE_URL) {
  throw "DATABASE_URL must use the QA RDS hostname. For an SSM tunnel, set hostaddr in the URL query."
}

Set-Location (Join-Path $repoRoot "apps\ml-service")
$limit = if ($env:LKE_QA_LIMIT) { [int]$env:LKE_QA_LIMIT } else { 8000 }

Write-Host "Warming QA pgvector (limit=$limit) against DATABASE_URL host…" -ForegroundColor Cyan
# Sample across authority shards before indexing a CA case-law PI sample.
python pipelines/embed_corpus_jsonl.py --pi-only --require-database --round-robin-files `
  --files legal_corpus.jsonl,ca_ccr.jsonl,ca_wcab.jsonl,ca_ag_opinions.jsonl,statutes_ny.jsonl,statutes_tx.jsonl,statutes_fl.jsonl `
  --jurisdiction= --limit $limit --batch-size 32
if ($LASTEXITCODE -ne 0) { throw "statute/authority embed failed" }

python pipelines/embed_corpus_jsonl.py --pi-only --require-database `
  --files courtlistener_ca.jsonl --limit ([Math]::Min(2000, $limit)) --batch-size 32
if ($LASTEXITCODE -ne 0) { throw "CA case-law embed failed" }

Write-Host "QA warm complete. Re-test POST /v1/sol/calculate for non-local: citations." -ForegroundColor Green
