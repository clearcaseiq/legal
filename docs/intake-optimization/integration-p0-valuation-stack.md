# Integration branch: P0 stabilization and valuation correctness

Branch `integration/p0-valuation-stack`, built from `main` at `194aa4e3`. **For verification only. Not for merging or deploying.**

## Merge order applied
1. #34 `fix/screen2-applicability`: intake applicability
   - Conflict in `api/src/routes/assessments.ts` imports.
   - Resolved by keeping `main`'s `canWriteClaimantIntake` access helpers and #34's applicability imports.
2. #45 `fix/treatment-episode-dedup`: treatment courses and tri-state care. Clean.
3. #32 `fix/valuation-self-reported-docs`: documentation credit only from documents. Clean.
4. #46 `fix/documentation-provenance`: per-item provenance and who confirmed it. Clean.
5. #47 `fix/attorney-facing-scores`: attorney case facts
   - Conflict in the lead-quality route.
   - Resolved by keeping `main`'s closed-offer de-identification (#42) and #47's indicators.
   - The claimant `userId` read for the HIPAA check is removed from the response before de-identification. That fix is also on #47 (`994d277e`).

## Integration-only changes
These must land with or after the PRs named:
- **`underwriting-documentation.self-reported.test.ts`:**
  - QA case 4 is a single urgent-care visit with nothing uploaded.
  - It values at $7k–$19k on #32 alone and at $6k–$18k once #45 is in, because one visit adds no treatment duration (treatment score 30 → 20).
  - The assertion is updated. When #32 and #46 are rebased after #45, the same change is needed there.
- **`prediction-lineage.postgres.test.ts`:**
  - It fails on **`main` too** (403).
  - Since #39, the identified case opens only after acceptance locks it, and the fixture lead was never accepted.
  - The fixture now sets `routingLocked: true`. This is a fix for `main`, independent of this stack.
- **Analysis (no production change):**
  - `api/src/qualification.bench.test.ts`
  - `pr-d-qualification-analysis.md`
  - `self-reported-diagnoses.md`

## Results

| Suite | Result |
|---|---|
| API `tsc` | clean |
| API vitest | 4,600 passed, 1 failed before the QA case 4 update, 21 skipped (DB suites run separately). The failing file passes after the update |
| API Postgres (`with-test-db.mjs`) | 21 / 21 after the fixture fix. `main` alone: 20 / 21 |
| Web `tsc` / vitest | clean / 1,210 passed (119 files) |
| Mobile `tsc` / vitest | clean / 222 passed (31 files) |
| Valuation benchmark, `main` → integration | `integration-cumulative-benchmark.md` |
| Qualification and diagnoses benchmark | `qualification-benchmark-output.md` |

Browser end-to-end tests were not run here. They need the full app stack running.

## Cumulative valuation effect (all 12 core and 9 treatment scenarios)
- **Documentation score:** 45 → 0 for every scenario without uploads. Scenario 8, the documented herniation, keeps 45.
- **Settlement expected:**
  - unchanged or down $1k–$4k for single-course soft-tissue cases;
  - repeated entries no longer add value: scenario 5 goes from $22k to $18k, scenario 9 from $22k to $19k;
  - scenario 12 (surgery recommended) goes from $54k to $44k;
  - scenario 8 goes from $108k to $98k, Tier 3 → 2.
- **Case strength:** 47–54 → 35–42 for undocumented cases.
- **Underwriting attorney acceptance:** 45 → 35, and 15 → 5 for low-value cases.
- **Stored causation / damages:** only drops where repeated entries had inflated severity (for example 0.81 / 0.95 → 0.76 / 0.90).
- **Pricing:** unaffected. The fee is flat and reads no score.

## Rollback
- Each PR is a separate merge commit. Revert in reverse order: #47, #46, #32, #45, #34.
- **#47 is display-only.** Reverting it restores the percentage tiles. `viabilityBreakdown` was never removed from the API.
- **#45, #32 and #46 change valuation only when a case is next recalculated.**
  - No backfill runs, and stored predictions keep their values and lineage.
  - After a revert, the next recalculation of a case restores the old figures.
- **#34 rejects contradictory intake writes with 400.** Reverting it restores the old permissive writes. Facts already sanitized stay sanitized, which is harmless.
- No schema migrations are in the stack.

## Before any merge
1. Rebase #32 onto `main` after #34 and #45, update the QA case 4 assertion, then rebase #46 and #47.
2. Land the lineage fixture fix on `main` separately.
3. Get approval for:
   - the valuation changes (Tier 3 → 2 for scenario 8; documentation credit removed for self-reported cases);
   - the plaintiff Results page fixes;
   - the self-reported fracture and narrative options.
4. Fix the attorney minimum-severity defect separately (see the qualification analysis). It changes routing today regardless of this stack.
