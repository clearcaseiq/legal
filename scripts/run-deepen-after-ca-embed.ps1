# Wait for the in-flight CA CourtListener embed terminal to finish, then deepen.
$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$term = Join-Path $env:USERPROFILE ".cursor\projects\c-ClearCaseIQ\terminals\163196.txt"

Write-Host "Waiting for CA CourtListener embed (terminal 163196)…"
while ($true) {
  if (-not (Test-Path $term)) { break }
  $header = Get-Content $term -TotalCount 8 -ErrorAction SilentlyContinue
  $statusLine = $header | Where-Object { $_ -match '^status:' } | Select-Object -First 1
  if ($statusLine -match 'succeeded|failed|error') { break }
  Start-Sleep -Seconds 30
}

Write-Host "Starting deepen-lke-pgvector.ps1…"
& (Join-Path $repoRoot "scripts\deepen-lke-pgvector.ps1")
