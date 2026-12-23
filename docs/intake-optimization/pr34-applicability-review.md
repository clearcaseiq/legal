# PR #34 review: intake applicability on web and API

## 1. Combined rules

The web wizard (`app/src/lib/intakeApplicability.ts`, `applicableIntakeAnswers`) filters answers before building the payload. The API (`api/src/lib/intake-applicability.ts`, `enforceIntakeApplicability`) applies the same rules to whatever it receives on create, preview and claimant update.

| Hidden question / rule | Governing answer | Web | API | Notes |
|---|---|---|---|---|
| Region cards and their treatments | Body regions selected | Keeps cards for selected regions; re-derives diagnoses, symptoms, imaging, findings from them | Drops `treatment[]` entries and `regionDetail` for unselected regions | API does not re-derive `injuries[0].diagnoses` (gap A) |
| "Other" body-part text | `other` selected | Cleared | Cleared | |
| "Other" symptom text | `other_symptom` selected (no body-map regions) | Cleared | Not handled | Gap B: narrative text only, no valuation input |
| Deceased claimant: symptoms, recovery, life impact, future care, ambulance, region cards | `injuredParty = deceased` | Cleared | Cleared; `future_treatment` entries removed | |
| Care timing | Care received | Cleared | Cleared | |
| Case-type module answers | Incident type | Filtered to the module's fields | Filtered to the module's fields | Parity test against web definitions |
| Exact bill amount | Bill range `over_50000` | Cleared | Cleared; self-reported `med_charges` reset to the range estimate | Documented bill totals are never touched |
| Future-care cost | Real future treatment chosen | Cleared | `future_medical` zeroed | |
| Lost-income range / estimate | Missed work | Cleared | `wage_loss` zeroed, estimates cleared | |
| Settlement amount | Accepted settlement = yes | Cleared | Cleared | |
| Repair / rental cost | Vehicle case with vehicle damage | Cleared | `estimated_property_damage` zeroed | |
| Comparative fault % | Fault answer | Derived when building the payload | Re-derived; a sent percentage is ignored | |
| Claim type vs incident type | Incident type | Derived | Contradiction rejected (400) | |
| Fracture / TBI flags | Coded diagnoses | Derived | Re-derived when intake answers are present | |

Gaps found in review. None lets a hidden answer reach valuation that a visible answer could not also supply:
- **A.** A direct request can send `injuries[0].diagnoses` that no selected region card supports. The API keeps them, because re-deriving needs the web injury library. Such a diagnosis is a self-reported diagnosis, which the claimant can legitimately give through a visible card. It is covered by the diagnosis-provenance work (section 6 of the review request), not by applicability.
- **B.** The "other symptom" text is not cleared server-side. It only feeds narrative text.
- **C.** Claimant answers to follow-up questions (`question-facts-sync.ts`) write damages fields outside these routes, so the applicability rules do not run on them. One of these writes is a fabricated value, reported separately below.

## 2. Legacy and direct API callers
- Every API rule runs only when its governing answer is present. A payload with no `intakeData` (legacy web, direct API callers) keeps what it sent.
  - Covered by `intake-applicability.test.ts` ("passes a legacy payload through") and the route test "keeps a mobile or legacy case's answers when it is edited".
  - The legacy test includes a region-tagged treatment, free-text diagnoses with a fracture flag, an "other" description and a comparative-negligence figure.
- The mobile app does not create or update assessments; it only reads them (`apps/mobile/src/lib/api.ts`). The browser extension does not call these routes.
- The only intentional rejection is a request whose `claimType` contradicts its own answered incident type (`400 inconsistent_incident_type`). The web client always sends matching values.

## 3. Existing cases
- Nothing rewrites stored facts in bulk. The rules run only on create, preview and **claimant** update (`PATCH /v1/assessments/:id`).
- **Explicit recalculation does not apply them.** `runCaseRecalculation` reads stored facts as they are. A stored case therefore keeps any hidden answers it already holds until the claimant edits it. Uploads, attorney actions and admin recalculations do not change that.
- **Other writers do not apply them either:** attorney insights, follow-up questions, contact updates, HIPAA consent, case claim and reconciliation. None of these write intake answers.
- **A claimant edit does apply the rules to the whole merged case**, including sections the edit did not send. That is intended (requirement 4) but is a visible change: the next edit of an old case can lower its value. The change is recorded as a normal case revision with per-field change rows, and the usual value-change notifications fire.

## 4. Impact of a future backfill (not run)
A backfill would apply `enforceIntakeApplicability` to every stored case that has `intakeData` and recalculate it. Expected effects, by rule:
- **Value can fall:** `wage_loss` zeroed where missed work is no or retired; vehicle damage zeroed where not selected; future medical zeroed where no real future care was chosen; self-reported `med_charges` reset to the range estimate where an exact figure was left over; treatments for deselected regions removed (lower treatment score; with PR A, fewer courses); comparative negligence re-derived (can raise or lower value).
- **Matching inputs change:** case-type details from a previous incident type are removed.
- **Cases that cannot be cleaned:** where the stored claim type contradicts the answered incident type, the function throws. A backfill must report these cases for review, not skip or "fix" them silently.

Operational requirements for any future backfill:
- Dry run first, reporting per-case before/after facts and value bands.
- Suppress plaintiff and attorney value-change notifications.
- Write a dedicated `lastWriteSource` so the change can be audited and reversed from the stored per-field change rows.
- Confirm with lead operations how a lower value on an already-offered or sold lead should be handled.
- Run it only after explicit approval.

## 5. Skipped database tests
The 21 tests skipped in the normal run are the three PostgreSQL suites:
- `prediction-lineage.postgres.test.ts` (recalculation, prediction versions, concurrent writes, case-fact revisions);
- `impact-access.pg.test.ts` (read-only production impact access);
- `demand-generation-lock.pg.test.ts` (demand generation lease).

Only the lineage suite touches code these PRs change (case-fact writes and recalculation). All three were run on this branch with `node api/scripts/with-test-db.mjs`, which uses a throwaway local PostgreSQL server: **21/21 passed**.

## Found during review (separate fix, needs approval)
`question-facts-sync.ts` (`applyDamagesInsurancePatch`): when a claimant answers a follow-up question with "yes, I missed work" but gives no amount, it sets `estimated_wage_loss = 5000`. Underwriting uses `max(wage_loss, estimated_wage_loss)` as lost wages, so a bare "yes" adds an invented $5,000 to economic damages. Proposed fix: record missed work, leave the amount unknown, and prompt for it. This changes valuation for affected cases, so it is not included in any open PR.
