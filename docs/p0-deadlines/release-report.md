# P0 filing deadlines: acceptance report

**Date:** December 21, 2026
**Rule version:** `2026-12-21.1`

## Recommendation: NO-GO for production

The code passes its tests, but these are still open:

1. **No attorney has approved the rules.** Azad's packet is ready: [attorney-review-packet.md](attorney-review-packet.md).
2. **The effect on production cases is unknown.** The assessment has not been run.
3. **Some cases may need an attorney now.** Anything the assessment lists under "For an attorney today" must be handled whether or not this release ships.

The read-only assessment can go ahead once its conditions in [RUNBOOK.md](../../deploy/impact-access/RUNBOOK.md) are met. It does not depend on merging anything.

**This becomes a GO when** Azad has approved or corrected every rule, any corrections are made and retested, the assessment results have been reviewed, urgent cases are with an attorney, QA has been checked in a browser, and the owner authorizes the deployment.

## Test results

Run locally on December 21, 2026. CI results are on [PR #27](https://github.com/clearcaseiq/legal/pull/27).

| Suite | Result |
| --- | --- |
| API | 4,395 passed, 21 skipped (the database suites below) |
| Database suites, throwaway server | 21 passed |
| Web | 1,172 passed |
| Mobile | 222 passed |
| Type checks (API, web, mobile) | Clean |
| Web lint | 46 errors on `main`, the same 46 on this branch |

The API run includes `api/src/lib/deadline-history.test.ts`: Florida, Louisiana and California incidents from 2010 to 2026, each side of every law change, and all 18 examples in Azad's packet.

Not tested: the AWS access steps, and the changed screens in a browser.

## PR dependencies

Each PR contains the ones before it.

| Order | PR | Merges into | Contains |
| --- | --- | --- | --- |
| 1 | [#24](https://github.com/clearcaseiq/legal/pull/24) | `main` | California citations, QA vector warm-up |
| 2 | [#25](https://github.com/clearcaseiq/legal/pull/25) | #24's branch | Curated citations only outside California |
| 3 | [#26](https://github.com/clearcaseiq/legal/pull/26) | `main` | Source-checked citations, attorney verification notice |
| 4 | [#27](https://github.com/clearcaseiq/legal/pull/27) | `main` | Deadline engine, assessment, this report |

- **Merging #26 or #27 also brings in everything above it.**
- **Any merge to `main` deploys to QA automatically**, then waits for production approval. Do not give that approval until this report says GO.
- #26 without #27 would show source-checked citations beside the old, wrong dates. Release them together.
- [#22](https://github.com/clearcaseiq/legal/pull/22) (draft) conflicts with #27 in `api/src/routes/attorney-dashboard.ts`. Merge #27 first, then update #22 and use the shared engine there.

## Rollback

There are no database schema changes, so a rollback changes the code only.

**Before deploying:** write down the full commit SHA running in production, and confirm that both its images are still in ECR.

**If a deployment fails its health checks,** `deploy/deploy.sh` returns that host to the previous version by itself.

**If a problem is found later:**

1. In GitHub Actions, run **Deploy a specific tag** with `production` and the SHA you wrote down. It needs the normal production approval.
2. Check that the site and API are healthy.
3. Revert the merge on `main`. Otherwise the next merge ships the same code again.
4. Record the deployment and rollback times. Have an attorney review every deadline task created between them.

**What a rollback does not undo:**

- Deadline tasks created by the new version keep their dates. Do not bulk-delete or bulk-edit them.
- The old version **brings back the wrong Florida and Louisiana dates** and can again turn claimants away as expired. If one rule is wrong, correcting it is usually safer than rolling back.
