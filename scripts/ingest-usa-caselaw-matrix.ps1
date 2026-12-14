# National US case-law ingest matrix (docketx packs → JSONL with PI tags).
# Full opinions on disk; filter PI later at embed/query.
#
# Examples (repo root):
#   .\scripts\ingest-usa-caselaw-matrix.ps1 -List
#   .\scripts\ingest-usa-caselaw-matrix.ps1 -Wave priority
#   .\scripts\ingest-usa-caselaw-matrix.ps1 -Wave states -BaseOnly
#   .\scripts\ingest-usa-caselaw-matrix.ps1 -Packs wa,il,pa,oh,ga

param(
  [ValidateSet("priority", "states", "federal", "all", "")]
  [string]$Wave = "priority",
  [string]$Packs = "",
  [switch]$List,
  [switch]$BaseOnly,
  [switch]$PiOnlyWrite,
  [int]$Limit = 0,
  [switch]$Replace
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location (Join-Path $repoRoot "apps\ml-service")

if ($List) {
  python pipelines/ingest_state_case_law.py --list
  exit $LASTEXITCODE
}

$argsList = @("pipelines/ingest_state_case_law.py", "--jsonl-only")
if ($Replace -or -not $PiOnlyWrite) { $argsList += "--replace" }
if ($BaseOnly) { $argsList += "--base-only" }
if ($PiOnlyWrite) { $argsList += "--pi-only" }
if ($Limit -gt 0) { $argsList += @("--limit", "$Limit") }

if ($Packs) {
  $argsList += @("--states", $Packs)
} elseif ($Wave) {
  $argsList += @("--wave", $Wave)
} else {
  $argsList += @("--wave", "priority")
}

Write-Host "Running: python $($argsList -join ' ')" -ForegroundColor Cyan
python @argsList
if ($LASTEXITCODE -ne 0) { throw "ingest failed with exit $LASTEXITCODE" }

Write-Host @"

Next: embed PI-only into pgvector, e.g.
  `$env:DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:5432/injury_intelligence'
  python pipelines/embed_corpus_jsonl.py --pi-only --files courtlistener_wa.jsonl --limit 0
"@
