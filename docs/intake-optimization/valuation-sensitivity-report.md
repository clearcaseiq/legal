# Valuation sensitivity benchmark: findings

Status: testing only. No valuation weights, code paths or calibration were changed.
Baseline: `origin/main`, identity calibration, no AI calls (the test config blanks every AI key).
Harness: `api/src/valuation-sensitivity.bench.test.ts`. To regenerate the results, set
`VALUATION_BENCH_OUT` to a file path and run the test.
Full results: `valuation-sensitivity-results.md`.

## How the benchmark works

Each scenario builds the payload the web intake sends
(`IntakeWizardQuick.buildAssessmentPayload`). It applies the create route's schema
(`AssessmentWrite`) and fact enrichment, then runs:
- the heuristic model (`computeFeatures` and `predictViabilityHeuristic`);
- the underwriting engine (`underwriteCase`), which produces the stored settlement band;
- the `/predict` reconciliation of both;
- tier classification against the seeded tier ranges.

Every scenario uses the same facts except the variable under test:
- an auto rear-end collision in Los Angeles, CA;
- the other party at fault;
- urgent care as first care;
- a $2.5k-$10k bills range;
- no wage loss;
- a narrative with no injury keywords.

**Which outputs matter, and who sees them:**
- **Settlement band and tier (underwriting).** This is what is stored, what the plaintiff sees,
  what attorneys see as the value range, and what sets the tier.
- **Lead causation and damages scores (heuristic, then reconciled).** These are copied onto
  `LeadSubmission` at submit and shown to attorneys before purchase as sub-scores.
- **Severity level (heuristic).** It is returned by `/predict`, read by the plaintiff Results
  page (`Results.tsx:2248,2443,2519,3137`), and used as a fallback score on the mobile attorney
  lead view (`lead/[id].tsx:341`).

## Findings

### 1. Body regions (1 to 6)

| Output | 1 region | 6 regions | Mechanism |
|---|---|---|---|
| Settlement expected | $18k | $22k (+22%) | **Not the regions.** Each region's PT adds a treatment entry, and entries are read as months of care. The control (6 regions, no region treatment) values exactly like 1 region ($18k) |
| Estimated medical | $8k | $8k | Unchanged. Regions do not impute bills |
| Injury-supported value (underwriting) | $12k | $12k | Unchanged. Underwriting ignores body parts |
| Liability adjustment | 0.85 | 0.85 | Unchanged |
| Tier | 1 | 1 | Unchanged at this bill level. Could cross the $25k boundary on cases near it |
| Heuristic severity level | 2 (moderate) | 3 (severe) | Regions alone raise it: the control is also level 3 |
| Lead causation / damages | 0.69 / 0.83 | 0.76 / 0.90 | Follow the heuristic severity |

Selecting more regions does not inflate the stored settlement directly. It does inflate the
severity level the plaintiff sees and the causation and damages scores attorneys see, without any
new medical fact.

### 2. Multiple minor reported injuries vs one document-supported serious injury

| | Five minor regions, PT + chiro each, under $2.5k bills, nothing documented | One lower-back herniation, coded (M51.26) + MRI (72148), $30k documented bills |
|---|---|---|
| Settlement | $6k / **$11k** / $15k, tier 1 | $61k / **$108k** / $140k, tier 3 |
| Treatment score | 70 (11 entries read as 11 months) | 60 |
| Documentation score | **45** | **45** |
| Heuristic severity level | 3 (severe) | 4 |
| Lead causation / damages | 0.76 / 0.90 | 0.81 / 0.95 |

The stored value ranks the cases correctly, about 10 to 1. The documentation score and the
attorney-facing sub-scores do not.
- **Documentation score:** 45 for both. `calculateDocumentation` credits "Medical records" for
  any reported injury and "Medical bills" for any self-reported amount
  (`underwriting-engine.ts:740-743`), so documented and undocumented cases score the same. The
  band is also no narrower for the documented case.
- **Attorney-facing sub-scores:** nearly identical (0.76/0.90 vs 0.81/0.95). An attorney comparing
  causation and damages scores could not tell an $11k case from a $108k case.
- **Treatment score:** the minor case scores *higher* on treatment, purely because it has more
  entries.

### 3. Treatment entries are used as treatment months (confirmed)

Both engines do this:
- Heuristic: `treatmentMonths = treatment.length` (`prediction.ts:125`).
- Underwriting: `Math.min(12, treatment.length)` (`underwriting-engine.ts:639-640`).

In the intake, one PT course selected in four region cards becomes four entries, and the first-care
answer and imaging answers add more.

| Scenario (same 4 regions selected) | Entries / "months" | Treatment score | Settlement expected | Difference |
|---|---|---|---|---|
| A. PT for one region | 2 | 30 | $18k | baseline |
| B. Same PT course on 4 regions | 5 | 50 | $20k | +$2k (+11%) from duplicates alone |
| 9. Same PT + one MRI on 4 regions | 10 | 80 | $22k | +$4k (+22%) |
| C. Distinct episodes (PT, chiro, specialist, injection) | 5 | 50 | $23k | Correctly higher than B, but B gets the same duration credit |
| D. MRI only, no treatment duration | 1 | 40 | $19k | +$1k. Imaging credit, no duration |
| G. No treatment yet | 0 | 10 | $16k | — |
| H. Treatment status unknown | 0 | 10 | $16k | **Identical to G. Unknown is treated as "none"** |

Duplicated entries also inflate the heuristic severity: from level 2 to level 4 ("catastrophic") in
scenario 9. That lifts lead causation and damages from 0.69/0.83 to 0.81/0.95.

### 4. Surgery

| Scenario | Settlement expected | Tier | Attorney acceptance |
|---|---|---|---|
| B. PT only (reference) | $20k | 1 | 45% |
| E. Surgery recommended, not performed | $20k | 1 | **15%** |
| E2. Surgery tile selected, status question unanswered | $20k | 1 | 45% |
| F. Surgery performed | $29k | 2 | **15%** |

- **Recommended surgery.** Without future medical, it correctly earns no settlement premium,
  because a recommendation is not a procedure. It does still push the heuristic severity to level 4.
- **The surgery tile alone does nothing.** It is stored as treatment type `surgery`, which neither
  engine reads, and the tier classifier doesn't read it either. Credit depends entirely on the
  follow-up surgery-status question.
- **Surgery lowers attorney acceptance.** Any surgery factor sets the estimated attorney cost at
  $20k (`costForSeverity`). Acceptance drops from 45% to 15%, even when the surgery was performed
  and the value rose. Acceptance feeds case strength and viability.

### 5. Future medical

| Scenario | Future medical as used | Settlement expected | Tier | Attorney acceptance |
|---|---|---|---|---|
| 2 regions, no future medical | $0 | $20k | 1 | 45% |
| 11. $5k-$25k selected (midpoint $15k), no surgery | Underwriting $6k (×0.4); heuristic $0 | $34k (+70%) | **2** | 65% |
| 11c. Same, heuristic reading the corrected key | Underwriting $6k; heuristic $15k | $34k | 2 | 65% |
| 12. Same, surgery recommended | Underwriting $12k (×0.8) | $54k | 2 | 15% |

- **A self-reported range moves the most money.** It is unverified and selected from a range, yet
  it alone moves the case up a tier. The engine discounts it to 40%, but then multiplies the
  discounted figure by the general-damages multiplier.
- **The field-mapping bug has no effect on the stored value.** The heuristic reads
  `estimated_future_med_charges` while the intake sends `future_medical`, but the stored
  settlement comes from underwriting, which reads `future_medical` correctly. Fixing the mapping
  changes only internal heuristic figures; the stored value, tier and sub-scores are unchanged
  (11 vs 11c). This is low priority.

### 6. Other observations

- **The heuristic's injury-supported value inflates heavily.** It runs from $45k to $125k to $350k
  as entries and regions are added. It is carried inside the stored value bands
  (`economics.injurySupportedValue`), but I found no reader in the web, mobile or API code, so it
  is latent rather than displayed.
- **Liability was 0.85 in every scenario.** Treatment and injury inputs do not leak into liability.
- **The benchmark is deterministic.** Two runs produced identical results, and the test asserts this.

## Summary for decision

| # | Finding | Direction | Who sees it | Severity |
|---|---|---|---|---|
| 1 | Treatment entries counted as months; duplicated region treatments add 11-22% to settlement | Inflation | Plaintiff, attorney value range | **High** |
| 2 | Duplicates and region count push heuristic severity to "severe" or "catastrophic" and lift lead causation/damages scores | Inflation | Plaintiff Results, attorney pre-purchase sub-scores, mobile fallback | **High** |
| 3 | Documentation score identical for documented and undocumented cases | Masks verification | Attorney, band width | **High** |
| 4 | Unknown treatment valued identically to no treatment | Unknown treated as negative | Plaintiff, attorney | **Medium** |
| 5 | Surgery tile without the status answer gets no credit anywhere | Understatement | Plaintiff, attorney, tier | **Medium** |
| 6 | Surgery cuts attorney-acceptance probability from 45% to 15% even when performed | Understatement of attractiveness | Case strength, viability | **Medium** |
| 7 | Self-reported future-medical range can move a case up a tier | Inflation, unverified | Tier, value range | **Medium** |
| 8 | Heuristic future-medical key mismatch | None on stored value | Internal only | **Low** |
| 9 | Heuristic injury-supported value inflates to $350k | Latent | No reader found | **Low** |

## Proposed corrections (for separate approval; none applied)

1. **Count treatment by distinct episode.** Deduplicate by treatment type across regions, and
   derive duration from dates or an explicit duration answer, never from the entry count. This
   affects both engines.
2. **Separate verified from reported documentation.** Credit medical records and bills only from
   uploads, extracted totals or codes. Report self-reported items as "reported" in the
   completeness checklist (dimension 2 of the gap analysis).
3. **Stop using heuristic severity and causation in attorney-facing scores.** Use the underwriting
   severity, or show "not scored". Keep body-region count out of severity unless the regions are
   corroborated.
4. **Store treatment status as three states (none, unknown, treated).** An unknown status should
   widen the band, not lower it.
5. **Map the `surgery` tile to a surgery status of "unknown".** Make the follow-up question
   required when the tile is chosen.
6. **Review the attorney-cost model** so a completed surgery doesn't reduce acceptance when value
   rises proportionally.
7. **Require a reason for a self-reported future-medical range,** such as a provider
   recommendation, before it can change the tier. Otherwise, show it as unverified.
8. **Fix the future-medical key mismatch** for consistency (low priority).

Each of these changes valuation behaviour, so each needs your approval and before-and-after results
from this harness.
