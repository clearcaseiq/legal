# Long-running local deepen after the base warm. Safe to leave overnight.
# ON CONFLICT (external_id) makes re-runs idempotent.
#
# Usage (repo root):
#   .\scripts\deepen-lke-pgvector.ps1

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$env:DATABASE_URL = if ($env:DATABASE_URL) { $env:DATABASE_URL } else { "postgresql://postgres:postgres@127.0.0.1:5432/injury_intelligence" }

Set-Location (Join-Path $repoRoot "apps\ml-service")

$jobs = @(
  @{ Name = "courtlistener_ca"; Files = "courtlistener_ca.jsonl"; Limit = 5000; Jur = "CA" },
  @{ Name = "courtlistener_tx"; Files = "courtlistener_tx.jsonl"; Limit = 2000; Jur = "" },
  @{ Name = "courtlistener_ny"; Files = "courtlistener_ny.jsonl"; Limit = 2000; Jur = "" },
  @{ Name = "courtlistener_fl"; Files = "courtlistener_fl.jsonl"; Limit = 2000; Jur = "" },
  @{ Name = "ca_ccr"; Files = "ca_ccr.jsonl"; Limit = 10000; Jur = "CA" },
  @{ Name = "ca_ag_opinions"; Files = "ca_ag_opinions.jsonl"; Limit = 5000; Jur = "CA" },
  @{ Name = "ca_wcab"; Files = "ca_wcab.jsonl,ca_wcab_panel_pdf.jsonl"; Limit = 4000; Jur = "CA" }
)

foreach ($job in $jobs) {
  Write-Host "`n=== $($job.Name) limit=$($job.Limit) ===" -ForegroundColor Cyan
  $jurArgs = @()
  if ($job.Jur -eq "") { $jurArgs = @("--jurisdiction=") }
  python pipelines/embed_corpus_jsonl.py --pi-only @jurArgs --files $job.Files --limit $job.Limit --batch-size 32
  if ($LASTEXITCODE -ne 0) { throw "Embed failed for $($job.Name)" }
}

Write-Host "`nRunning SOL gold eval…" -ForegroundColor Cyan
python scripts/eval_sol_retrieval.py --top-k 5
Write-Host "Deepen complete."
