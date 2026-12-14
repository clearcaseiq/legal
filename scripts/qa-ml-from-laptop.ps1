# After `aws login`, enable QA ML over SSM and apply pgvector schema.
# Requires: AWS CLI + Session Manager plugin; QA instance id in QA_INSTANCE_ID
# or discovered via Name=clearcaseiq-qa-ec2.
#
#   .\scripts\qa-ml-from-laptop.ps1

$ErrorActionPreference = "Stop"

aws sts get-caller-identity | Out-Null

$instanceId = $env:QA_INSTANCE_ID
if (-not $instanceId) {
  $instanceId = aws ec2 describe-instances `
    --filters "Name=tag:Name,Values=clearcaseiq-qa-ec2" "Name=instance-state-name,Values=running" `
    --query "Reservations[0].Instances[0].InstanceId" --output text
}
if (-not $instanceId -or $instanceId -eq "None") {
  throw "Could not resolve QA instance id. Set QA_INSTANCE_ID."
}

Write-Host "QA instance: $instanceId"
$commands = @(
  "set -euo pipefail",
  "cd `${APP_DIR:-`$HOME/clearcaseiq/legal}",
  "git fetch origin main && git checkout main && git pull --ff-only origin main",
  "bash scripts/enable-qa-ml-lke.sh"
)

$params = @{ commands = $commands } | ConvertTo-Json -Compress
$tmp = [System.IO.Path]::GetTempFileName()
# SSM expects JSON object with "commands" array
@"
{
  "commands": [
    "set -euo pipefail",
    "export APP_DIR=`${APP_DIR:-`$HOME/clearcaseiq/legal}",
    "cd `$APP_DIR",
    "git fetch origin main && git checkout main && git pull --ff-only origin main",
    "bash scripts/enable-qa-ml-lke.sh"
  ]
}
"@ | Set-Content -Path $tmp -Encoding utf8

$cmdId = aws ssm send-command `
  --instance-ids $instanceId `
  --document-name "AWS-RunShellScript" `
  --parameters "file://$tmp" `
  --query "Command.CommandId" --output text

Write-Host "SSM command: $cmdId"
aws ssm wait command-executed --command-id $cmdId --instance-id $instanceId
aws ssm get-command-invocation --command-id $cmdId --instance-id $instanceId `
  --query "{Status:Status,Stdout:StandardOutputContent,Stderr:StandardErrorContent}" --output json

Remove-Item $tmp -ErrorAction SilentlyContinue
Write-Host "Host ML profile enabled. Warm embeddings next against QA DATABASE_URL (SSM tunnel)."
