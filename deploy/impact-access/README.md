# Temporary read-only access for the deadline impact assessment

**Status: proposed. Nothing here has been applied.** Each step that changes AWS
or the production database needs approval first.

## What is being approved

| Change | Where | Lasts |
| --- | --- | --- |
| One inline IAM policy on `clearcaseiq-release-operator` | AWS account 302524629649 | Until the expiry in the policy, then deleted |
| One SSM document, `ClearCaseIQ-ImpactTunnel` | us-east-1 | Deleted after the run |
| One role, one schema, three views, one function | Production database | Role login expires; all dropped after the run |

Not changed: security groups, RDS settings or public access, application
secrets, existing tables, existing data. No root credentials are used.

## Who can see case data

"Do not transmit production case data to external AI providers" includes the
coding assistant. **Run step 4 in a normal PowerShell window, not a terminal
inside the editor, and save the output outside the repository.** The assistant
does not need the results; the report already contains the reasons and urgency.

## Tables and columns

The login can read three views and nothing else. It has no privilege on any
table in the `public` schema.

| View | Table | Columns read |
| --- | --- | --- |
| `impact_ro.cases` | `assessments` | `id`, `claimType`, `venueState`, `status`, `manualReviewStatus`, `manualReviewReason`, and selected keys of `facts` |
| `impact_ro.deadline_tasks` | `case_tasks` | `assessmentId`, `dueDate`, `status` (filtered on `mergedIntoId`, `deadlineType`, `taskType`) |
| `impact_ro.leads` | `lead_submissions` | `assessmentId`, `status`, `lifecycleState` |

Keys exposed from `facts`: incident, discovery and death dates; whether the
incident date is approximate; state; claim type; who was injured (self, child,
deceased); defendant type; whether a public entity is involved (yes/no); and
date of birth. Date of birth is needed for the rules on minors. It is used in
memory and is **not** in the report.

Not exposed: names, contact details, narrative, injuries, treatment, documents,
insurance, money.

## PostgreSQL privileges

`USAGE` on schema `impact_ro`, `SELECT` on the three views, `EXECUTE` on the one
JSON-parsing function. The role is not a superuser, cannot create roles or
databases, and is limited to two connections. Sessions default to read-only,
with a 10-second statement limit and a 1-second lock limit.

The script reads 200 cases at a time over one connection, each page in its own
read-only transaction, with a pause between pages. It refuses to start if the
login can write to anything or can read `assessments` directly.

## Before starting

- A **non-root** IAM administrator to run steps 1 and 5.
- The database owner's own login to run steps 2 and 5. It is never shared.
- The RDS endpoint and database name, put into `ssm-document.json` and the
  commands below. The operator profile cannot look these up, and does not need to.
- On the operator's computer: `winget install Amazon.SessionManagerPlugin` and
  the PostgreSQL `psql` program.
- No production deploy or host restart until step 5 is done. The API runs
  `prisma db push` at startup, and PostgreSQL refuses to change the type of a
  column that a view uses, which would stop the API from starting.

## 1. AWS access (IAM administrator)

Replace the endpoint in `ssm-document.json` and the expiry in `iam-policy.json`
(for example four hours ahead, `2026-12-22T22:00:00Z`).

```powershell
cd deploy/impact-access
aws ssm create-document --region us-east-1 --name ClearCaseIQ-ImpactTunnel --document-type Session --document-format JSON --content file://ssm-document.json
aws iam put-user-policy --user-name clearcaseiq-release-operator --policy-name temp-impact-tunnel --policy-document file://iam-policy.json
```

The document fixes the destination, so this access cannot open a shell or reach
any other host. AWS's own port-forwarding document would allow any destination.

## 2. Tunnel and database role

Operator, in one window, left open:

```powershell
aws ssm start-session --profile clearcaseiq-release-operator --region us-east-1 --target i-04eb8893cb09f1222 --document-name ClearCaseIQ-ImpactTunnel
```

No inbound rule is needed. The host already reaches the database as part of
normal operation.

Database owner, in a second window. Use the same expiry as the policy:

```powershell
psql -d "host=127.0.0.1 port=15432 dbname=clearcaseiq user=<owner> sslmode=require" -v ON_ERROR_STOP=1 -v valid_until="2026-12-22 22:00+00" -f deploy/impact-access/grant.sql
psql -d "host=127.0.0.1 port=15432 dbname=clearcaseiq user=<owner> sslmode=require" -c "\password impact_reader"
```

Use a new random password of 24 or more characters. `\password` sends only a
hash, so it does not appear in database logs. Give it to the operator through a
password manager, not chat, email or the repository.

## 3. Check the access

```powershell
psql -d "host=127.0.0.1 port=15432 dbname=clearcaseiq user=impact_reader sslmode=require" -c "SELECT count(*) FROM impact_ro.cases" -c "SELECT id FROM public.assessments LIMIT 1"
```

The first must return a count. The second must fail with `permission denied`.

## 4. Run the assessment (outside the editor)

```powershell
cd C:\Business\Legal\api
$out = "$env:USERPROFILE\clearcaseiq-impact"; New-Item -ItemType Directory -Force $out | Out-Null
$pw = [Net.NetworkCredential]::new('', (Read-Host 'impact_reader password' -AsSecureString)).Password
$env:IMPACT_DATABASE_URL = "postgresql://impact_reader:$([uri]::EscapeDataString($pw))@127.0.0.1:15432/clearcaseiq?sslmode=require"
npx tsx scripts/deadline-impact-assessment.ts > "$out\impact.json"
Remove-Item Env:IMPACT_DATABASE_URL; Remove-Variable pw
```

Cases marked `POSSIBLY LATE` or `critical` are listed in the window as it
finishes, with the earliest possible deadline and the docketed date. **Send
those to the authorized attorney the same day.** Every date is provisional.

## 5. Revoke (same day, or immediately if anything looks wrong)

Database owner, while the tunnel is still open:

```powershell
psql -d "host=127.0.0.1 port=15432 dbname=clearcaseiq user=<owner> sslmode=require" -v ON_ERROR_STOP=1 -f deploy/impact-access/revoke.sql
```

The two final queries must return no rows. Then the IAM administrator:

```powershell
aws iam delete-user-policy --user-name clearcaseiq-release-operator --policy-name temp-impact-tunnel
aws ssm describe-sessions --region us-east-1 --state Active
aws ssm terminate-session --region us-east-1 --session-id <any session still listed for this user>
aws ssm delete-document --region us-east-1 --name ClearCaseIQ-ImpactTunnel
```

If step 5 is missed, the policy date stops new tunnels and the role's expiry
stops new logins. Neither closes a session that is already open, which is why
the cleanup is still required.

## What was tested

`api/src/impact-access.pg.test.ts` runs `grant.sql`, the assessment and
`revoke.sql` against a throwaway local PostgreSQL server. The AWS policy and
document have not been tested, because that would mean applying them.
