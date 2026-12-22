# Run the deadline impact assessment

Read `README.md` first. Use normal Windows PowerShell windows, **not a terminal inside Cursor**. Do not paste passwords, output with case IDs, or the report into Cursor.

You need:

- A **non-root** AWS administrator profile. The `default` profile on this computer is the root user, so do not use it.
- The `clearcaseiq-release-operator` profile, already set up.
- The production database owner's login.
- No production deploy or host restart until step 12 is done. The API updates the schema when it starts and can fail while these views exist.

If anything looks wrong, go straight to step 11.

## 1. Settings (window A)

Replace the first value. Keep this window open throughout.

```powershell
$Admin   = 'YOUR-NON-ROOT-ADMIN-PROFILE'
$Repo    = 'C:\Business\Legal'
$Account = '302524629649'
$Region  = 'us-east-1'
$Target  = "arn:aws:ec2:${Region}:${Account}:instance/i-04eb8893cb09f1222"
$Role    = 'ClearCaseIQ-ImpactAssessment'
$Tunnel  = 'ClearCaseIQ-ImpactTunnel'
$Psql    = 'C:\Program Files\PostgreSQL\16\bin\psql.exe'
$Safe    = "$env:USERPROFILE\ClearCaseIQ-Confidential"
$Expiry  = (Get-Date).ToUniversalTime().AddHours(3).ToString('yyyy-MM-ddTHH:mm:ssZ')
Set-Location $Repo
git fetch origin
git status --short --branch
git rev-parse HEAD origin/fix/p0-sol-calculation-fl-la
```

Continue only if the branch is `fix/p0-sol-calculation-fl-la`, no changed files are listed, and both commit IDs match.

## 2. Confirm the administrator is not root

```powershell
$Arn = aws sts get-caller-identity --profile $Admin --query Arn --output text
if (-not $Arn -or $Arn -match ':root$') { Write-Warning 'STOP: missing or root identity.' } else { "OK: $Arn" }
```

## 3. Confirm existing access cannot bypass the tunnel

```powershell
$Tag = 'ContextKeyName=ssm:resourceTag/DeployTarget,ContextKeyValues=clearcaseiq,ContextKeyType=string'
aws iam simulate-principal-policy --profile $Admin --policy-source-arn "arn:aws:iam::${Account}:user/clearcaseiq-release-operator" --action-names ssm:StartSession ssm:SendCommand ec2-instance-connect:SendSSHPublicKey --resource-arns $Target --context-entries $Tag --query 'EvaluationResults[].[EvalActionName,EvalDecision]' --output table
aws iam simulate-principal-policy --profile $Admin --policy-source-arn "arn:aws:iam::${Account}:user/clearcaseiq-release-operator" --action-names sts:AssumeRole iam:PutUserPolicy iam:AttachUserPolicy iam:PutRolePolicy iam:UpdateAssumeRolePolicy iam:CreateAccessKey ssm:CreateDocument ssm:UpdateDocument secretsmanager:GetSecretValue ssm:GetParameter --query 'EvaluationResults[].[EvalActionName,EvalDecision]' --output table
```

Every line must say `implicitDeny` or `explicitDeny`. **If any says `allowed`, stop.** That user can already get around the restricted tunnel, and an administrator must narrow it first.

The simulator does not cover roles whose own trust policy names this user. List any:

```powershell
aws iam list-roles --profile $Admin --query "Roles[?contains(to_string(AssumeRolePolicyDocument), 'clearcaseiq-release-operator') || contains(to_string(AssumeRolePolicyDocument), '${Account}:root')].RoleName" --output table
```

The list should be empty. If not, stop and have the administrator review those roles.

## 4. Confirm the database is private and get its name

```powershell
aws rds describe-db-instances --profile $Admin --region $Region --query 'DBInstances[].{Id:DBInstanceIdentifier,Host:Endpoint.Address,Port:Endpoint.Port,Database:DBName,Public:PubliclyAccessible,CA:CACertificateIdentifier,Version:EngineVersion}' --output table
```

Production must show `Public` as `False` and `Port` as `5432`. Copy its host. If `Database` is blank, ask the database owner for the name.

```powershell
$DbHost = 'PASTE-PRODUCTION-HOST'
$DbName = 'PASTE-DATABASE-NAME'
```

## 5. Private folder and database certificate

```powershell
New-Item -ItemType Directory -Force $Safe | Out-Null
icacls $Safe /inheritance:r /grant:r "${env:USERNAME}:(OI)(CI)F"
cipher /e $Safe
Invoke-WebRequest -UseBasicParsing 'https://truststore.pki.rds.amazonaws.com/us-east-1/us-east-1-bundle.pem' -OutFile "$Safe\rds-ca.pem"
$Ca = "$Safe\rds-ca.pem".Replace('\', '/')
```

If `cipher` reports an error, this edition of Windows cannot encrypt folders. Continue only if BitLocker is on for this drive.

## 6. Create the temporary AWS identity

```powershell
foreach ($f in 'iam-policy.json', 'trust-policy.json', 'ssm-document.json') {
  $text = [IO.File]::ReadAllText("$Repo\deploy\impact-access\$f").Replace('REPLACE_WITH_EXPIRY_UTC', $Expiry).Replace('REPLACE_WITH_RDS_ENDPOINT', $DbHost)
  [IO.File]::WriteAllText("$Safe\$f", $text)
}
aws ssm create-document --profile $Admin --region $Region --name $Tunnel --document-type Session --document-format JSON --content "file://$Safe\ssm-document.json" --query DocumentDescription.Status --output text
aws iam create-role --profile $Admin --role-name $Role --max-session-duration 3600 --assume-role-policy-document "file://$Safe\trust-policy.json" --query Role.Arn --output text
aws iam put-role-policy --profile $Admin --role-name $Role --policy-name tunnel-only --policy-document "file://$Safe\iam-policy.json"
```

Check what the new identity can do:

```powershell
$Now = 'ContextKeyName=aws:CurrentTime,ContextKeyValues=' + (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') + ',ContextKeyType=date'
$Doc = 'ContextKeyName=ssm:SessionDocumentAccessCheck,ContextKeyValues=true,ContextKeyType=boolean'
$RoleArn = "arn:aws:iam::${Account}:role/$Role"
aws iam simulate-principal-policy --profile $Admin --policy-source-arn $RoleArn --action-names ssm:StartSession --resource-arns "arn:aws:ssm:${Region}:${Account}:document/$Tunnel" "arn:aws:ssm:${Region}::document/AWS-StartPortForwardingSessionToRemoteHost" "arn:aws:ssm:${Region}:${Account}:document/SSM-SessionManagerRunShell" --context-entries $Now $Doc --query 'EvaluationResults[0].ResourceSpecificResults[].[EvalResourceName,EvalResourceDecision]' --output table
aws iam simulate-principal-policy --profile $Admin --policy-source-arn $RoleArn --action-names ssm:SendCommand sts:AssumeRole iam:PutRolePolicy secretsmanager:GetSecretValue s3:GetObject rds:ModifyDBInstance --query 'EvaluationResults[].[EvalActionName,EvalDecision]' --output table
```

Only `ClearCaseIQ-ImpactTunnel` may say `allowed`. Everything else must say `explicitDeny`. Otherwise go to step 11.

## 7. Open the tunnel (window B)

In window A, set up the profile. The identity must end in `assumed-role/ClearCaseIQ-ImpactAssessment/impact-assessment`. If it is refused, wait 30 seconds and run the last line again.

```powershell
aws configure set role_arn "arn:aws:iam::${Account}:role/$Role" --profile clearcaseiq-impact
aws configure set source_profile clearcaseiq-release-operator --profile clearcaseiq-impact
aws configure set role_session_name impact-assessment --profile clearcaseiq-impact
aws configure set duration_seconds 3600 --profile clearcaseiq-impact
aws configure set region us-east-1 --profile clearcaseiq-impact
aws sts get-caller-identity --profile clearcaseiq-impact --query Arn --output text
```

Open a second PowerShell window and leave it running:

```powershell
aws ssm start-session --profile clearcaseiq-impact --region us-east-1 --target i-04eb8893cb09f1222 --document-name ClearCaseIQ-ImpactTunnel
```

Wait for `Waiting for connections`. If it closes later, run it again.

## 8. Create the read-only database login (window A)

Enter the owner's password when asked. Then choose a new random password of at least 24 characters for `impact_reader` and keep it in a password manager.

```powershell
$Owner = Read-Host 'Database owner user name'
$Base  = "host=$DbHost hostaddr=127.0.0.1 port=15432 dbname=$DbName sslmode=verify-full sslrootcert='$Ca'"
& $Psql -X -d "$Base user=$Owner" -v ON_ERROR_STOP=1 -v "valid_until=$Expiry" -f "$Repo\deploy\impact-access\grant.sql"
& $Psql -X -d "$Base user=$Owner" -c '\password impact_reader'
```

The first command must end with `COMMIT`. `verify-full` refuses any server that cannot prove it is the production database. Do not lower it.

## 9. Verify the permissions

```powershell
& $Psql -X -d "$Base user=impact_reader" -v ON_ERROR_STOP=1 -f "$Repo\deploy\impact-access\verify.sql"
```

Continue only if it says `ACCESS CHECK PASSED`. This covers direct, inherited and PUBLIC permissions. `NOTE` lines are for information. If it says `ACCESS CHECK FAILED`, go to step 11.

## 10. Run the assessment and protect the report

```powershell
$Report = "$Safe\impact-$(Get-Date -Format yyyyMMdd-HHmm).json"
$env:IMPACT_DB_HOST = $DbHost
$env:IMPACT_DB_NAME = $DbName
$env:IMPACT_DB_CA_FILE = $Ca
$env:IMPACT_DB_PASSWORD = [Net.NetworkCredential]::new('', (Read-Host 'impact_reader password' -AsSecureString)).Password
Set-Location "$Repo\api"
node ..\node_modules\tsx\dist\cli.mjs scripts\deadline-impact-assessment.ts --out $Report
Remove-Item Env:IMPACT_DB_*
Set-Location $Repo
Get-FileHash $Report -Algorithm SHA256
```

It must say `ASSESSMENT COMPLETE`. The window shows counts only. Make a list for the attorney:

```powershell
$Data = Get-Content $Report -Raw | ConvertFrom-Json
$Data.cases | Where-Object attorneyToday | Select-Object priority, caseId, state, claimType, incidentDate, nextOpenDate, daysLeft, @{n='activeDocket';e={$_.docket.active -join '; '}}, @{n='noticeDue';e={$_.governmentNotice.due}}, @{n='reasons';e={$_.reasons -join '; '}} | Export-Csv "$Safe\attorney-today.csv" -NoTypeInformation -Encoding UTF8
```

**Send `attorney-today.csv` to the authorized attorney the same day**, through your firm's approved secure channel. Do not email it unencrypted, or put it in OneDrive, Jira, Git or Cursor. No date in it is attorney-verified, and no case in it should be told that its claim has expired.

## 11. Revoke access

The tunnel must still be open for the first command. Use the owner's login.

```powershell
& $Psql -X -d "$Base user=$Owner" -v ON_ERROR_STOP=1 -f "$Repo\deploy\impact-access\revoke.sql"
```

`roles_left`, `schemas_left` and `sessions_left` must all be `0`. Press Ctrl+C in window B, then:

```powershell
$Open = aws ssm describe-sessions --profile $Admin --region $Region --state Active --query "Sessions[?DocumentName=='$Tunnel'].SessionId" --output text
if ($Open) { $Open -split '\s+' | ForEach-Object { aws ssm terminate-session --profile $Admin --region $Region --session-id $_ } }
aws iam delete-role-policy --profile $Admin --role-name $Role --policy-name tunnel-only
aws iam delete-role --profile $Admin --role-name $Role
aws ssm delete-document --profile $Admin --region $Region --name $Tunnel
```

## 12. Verify the cleanup

```powershell
aws iam get-role --profile $Admin --role-name $Role
aws ssm describe-document --profile $Admin --region $Region --name $Tunnel
aws ssm describe-sessions --profile $Admin --region $Region --state Active --query "Sessions[?DocumentName=='$Tunnel'].SessionId" --output text
aws sts get-caller-identity --profile clearcaseiq-impact
Get-ChildItem Env:IMPACT_DB_* -ErrorAction SilentlyContinue
```

Expected: `NoSuchEntity`, `InvalidDocument`, nothing, `AccessDenied`, nothing.

Remove the local leftovers. In Notepad, delete the `[profile clearcaseiq-impact]` block and save.

```powershell
Remove-Item "$Safe\iam-policy.json", "$Safe\trust-policy.json", "$Safe\ssm-document.json", "$Safe\rds-ca.pem"
Remove-Item "$env:USERPROFILE\.aws\cli\cache\*" -ErrorAction SilentlyContinue
notepad "$env:USERPROFILE\.aws\config"
```

Delete the `impact_reader` entry from the password manager. Delete the report and the CSV once the attorney confirms receipt and your retention policy allows.

## If a step is missed

At the expiry time, no new tunnel or database login can start. **A session that is already open does not close by itself at that time**, so step 11 is always required.
