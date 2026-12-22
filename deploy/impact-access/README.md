# Temporary read-only access for the deadline impact assessment

**Status: conditionally approved, not applied.** Nothing here exists in AWS or the production database yet. To run it, follow [RUNBOOK.md](RUNBOOK.md).

## What is created, and removed afterwards

| Item | Where | Ends |
| --- | --- | --- |
| Role `ClearCaseIQ-ImpactAssessment` (`iam-policy.json`, `trust-policy.json`) | AWS account 302524629649 | No new sessions after the expiry. Deleted in step 11. |
| SSM document `ClearCaseIQ-ImpactTunnel` (`ssm-document.json`) | us-east-1 | Deleted in step 11 |
| Login `impact_reader`, schema `impact_ro` with five views and two functions (`grant.sql`) | Production database | No new logins after the expiry. Dropped in step 11. |

Not changed: security groups, RDS settings or public access, application secrets, existing tables and existing data. No root credentials are used.

**Expiry stops new sessions only.** A tunnel or database session that is already open stays open until it is closed, so step 11 is always required.

## What the login can read

It has no privilege on any table in the `public` schema. Apart from record IDs, every value is a date, a yes/no, or a word from a fixed list. Anything else is withheld, and only the field's name is reported.

| View | Table | Returned |
| --- | --- | --- |
| `cases` | `assessments` | ID, claim type, state, status, manual review status, and the deadline facts below |
| `deadline_tasks` | `case_tasks` | Case ID, due date, status, and whether it is merged, awaiting review or a government notice |
| `leads` | `lead_submissions` | Case ID, status, lifecycle state |
| `deadline_rejections` | `routing_analytics` | Case ID, where the software recorded an expired deadline |
| `unfinished_intakes` | `intake_leads` | Intake ID, state, and the deadline facts below |

Deadline facts: incident, discovery and death dates; whether the incident date is approximate; state; claim type; who was injured; defendant type; and whether a public entity is involved (yes/no). A birth date is returned only if the person may have been a minor, or if the incident date is missing or not in year-first form. It is not in the report.

Not returned: names, contact details, narrative, injuries, treatment, documents, insurance, money, task titles and manual review reasons.

## Safeguards

- **Tunnel:** the role can open one SSM document, which fixes the destination to the production database. Every other action is denied.
- **Identity of the server:** the assessment checks the RDS certificate and host name through the tunnel. There is no option to turn this off.
- **Permissions:** `verify.sql` runs before any case is read. It stops the run if the login has any extra direct, inherited or PUBLIC privilege, or lasts more than 24 hours.
- **Load:** 200 records at a time, each page in a read-only transaction, with a pause between pages, a 10-second statement limit and a 1-second lock limit.
- **Case data:** it must not go to external AI providers, and that includes the coding assistant. Run everything outside Cursor.

## What was tested

`api/src/impact-access.pg.test.ts` runs `grant.sql`, `verify.sql`, the assessment and `revoke.sql` against a throwaway local PostgreSQL server with TLS on.

**Not tested:** the AWS role, trust policy, SSM document and runbook commands, because testing them means creating them. Runbook steps 3 and 6 check the AWS permissions before the tunnel is opened.
