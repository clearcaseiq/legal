# Rotate the QA Postgres password using the current .env.qa.local connection,
# then rewrite .env.qa.local. Update the QA host .env.qa with the same value
# and recreate api/ml afterward.
#
#   .\scripts\rotate-qa-db-password.ps1
#
# Does not print the new password unless -ShowPassword is passed.

param(
  [switch]$ShowPassword
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $repoRoot ".env.qa.local"
if (-not (Test-Path $envFile)) { throw "Missing $envFile" }

$oldUrl = $null
Get-Content $envFile | ForEach-Object {
  if ($_ -match '^\s*DATABASE_URL\s*=\s*(.+)\s*$') {
    $oldUrl = $Matches[1].Trim().Trim('"').Trim("'")
  }
}
if (-not $oldUrl) { throw "DATABASE_URL not set in .env.qa.local" }

$uri = [Uri]($oldUrl -replace '^postgresql://', 'http://')
$userInfo = $uri.UserInfo.Split(':', 2)
$dbUser = [Uri]::UnescapeDataString($userInfo[0])
# Generate 32-char URL-safe password
$bytes = New-Object byte[] 24
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$newPass = [Convert]::ToBase64String($bytes) -replace '[+/=]', { param($m) @{'+'='x';'/'='y';'='='z'}[$m.Value] }

$psql = Get-Command psql -ErrorAction SilentlyContinue
if (-not $psql) {
  $psqlPath = "C:\Program Files\PostgreSQL\16\bin\psql.exe"
  if (-not (Test-Path $psqlPath)) { throw "psql not found" }
} else {
  $psqlPath = $psql.Source
}

$env:PGPASSWORD = ([Uri]::UnescapeDataString($userInfo[1]))
$hostName = $uri.Host
$port = if ($uri.Port -gt 0) { $uri.Port } else { 5432 }
$dbName = $uri.AbsolutePath.Trim('/')
if (-not $dbName) { $dbName = 'postgres' }

$escaped = $newPass -replace "'", "''"
& $psqlPath -h $hostName -p $port -U $dbUser -d $dbName -v ON_ERROR_STOP=1 -c "ALTER USER `"$dbUser`" WITH PASSWORD '$escaped';"
if ($LASTEXITCODE -ne 0) { throw "ALTER USER failed" }

$newUrl = "postgresql://${dbUser}:${newPass}@${hostName}:${port}/${dbName}?sslmode=require"
Set-Content -Path $envFile -Value "DATABASE_URL=$newUrl" -Encoding ascii
Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue

Write-Host "Rotated QA DB password and updated .env.qa.local" -ForegroundColor Green
Write-Host "NEXT: update DATABASE_URL on the QA host .env.qa to match, then:" -ForegroundColor Yellow
Write-Host "  docker compose -f docker-compose.deploy.yml --env-file .env.qa up -d --force-recreate api ml"
if ($ShowPassword) {
  Write-Host "New password: $newPass"
} else {
  Write-Host "New password written only to .env.qa.local (use -ShowPassword to print once)."
}
