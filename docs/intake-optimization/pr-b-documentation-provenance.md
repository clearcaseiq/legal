# PR B: documentation provenance

Builds on PR #32. Documentation credit now comes only from what is on file: a verified upload, an amount read from one, or a labelled upload that recalculation has not read yet. Medical records, bills and wage proof no longer earn credit from answers the claimant typed or picked. Each item also reports its provenance, so attorney-facing views can tell "verified" from "the claimant said so".

## 1. Existing behavior and root cause
`calculateDocumentation` (`underwriting-engine.ts`) awarded points for answers:
- **Medical records (+25):** for any injury answer. PR #32 removed this.
- **Medical bills (+20):** for `med_charges`, which holds the intake range midpoint. PR #32 removed this for `self_reported`, but a typed figure with no source flag, or a client-asserted `partially_documented` / `documented` flag, still counted, as did `med_paid`.
- **Wage proof (+10):** for a self-reported `wage_loss` / `estimated_wage_loss`. PR #32 flagged this and left it in place.

In the baseline, every undocumented benchmark case scored 45, the same as the documented serious injury.

## 2. Change
- **Provenance per item** (`documentation.provenance`): `verified` (in the recalculated evidence set, or an amount extracted from a document), `uploaded_unverified` (labelled upload, recalculation not yet run), `self_reported` (the claimant gave an answer or figure) or `missing`. Only the first two earn credit.
- **Bills:** a verified bills upload, an extracted amount, or a labelled bills upload. Typed or asserted amounts and `med_paid` never count, whatever their source flag. `med_charges_source` is set by recalculation from extracted amounts, and the client can send any value at intake.
- **Wage proof:** a readable wage document (`wage_verification` / `wage_loss` category; new `wage_proof` entry in the verified evidence set, written by `mergeEvidenceIntoFacts` like bills and records), an extracted wage amount, or a labelled pay stub before recalculation. Reported lost wages never count.
- **Daily impact (+15)** is the claimant's own statement by nature. It keeps its credit but is labelled `self_reported`, never as a record.
- **Unchanged:** point weights, grade thresholds, the settlement formula, attorney-acceptance rules and tier thresholds.

Self-reported diagnoses that depend on imaging (disc herniation and similar) are already priced as soft tissue until a diagnosis code or advanced-imaging code corroborates them (`injuryCorroboration` / `valuationInjury`). Other self-reported diagnoses (e.g. fracture) still drive the injury type without corroboration. That's a valuation change outside documentation scoring, flagged for a separate review and not changed here.

## 3–6. Benchmark before and after
Baseline: original benchmark commit `67b041b1` (same baseline as PR A). After: PR #32 plus this PR. Scenarios and fixtures are unchanged. **Bold** marks a changed value. Columns that did not change (care courses, duration, treatment score, severities) belong to other PRs.

### Core scenarios
| # | Scenario | Care courses | Duration used (months) | Settlement low / exp / high | Tier | Heuristic severity | UW severity | Lead causation / damages | Tx score | Doc score | Case strength | Atty accept % |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 1 region, PT on it | n/a | 2 (entry count) | **$10k / $18k / $23k → $8k / $18k / $23k** | 1 | moderate (2.00) | Soft Tissue 20 | 0.69 / 0.83 | 30 | **45 → 0** | **47 → 38** | **45 → 35** |
| 2 | 2 regions, PT on each | n/a | 3 (entry count) | **$11k / $20k / $25k → $9k / $20k / $25k** | 1 | moderate (2.60) | Soft Tissue 20 | 0.69 / 0.83 | 50 | **45 → 0** | **50 → 41** | **45 → 35** |
| 3 | 3 regions, PT on each | n/a | 4 (entry count) | **$11k / $20k / $25k → $9k / $20k / $25k** | 1 | moderate (2.85) | Soft Tissue 20 | 0.69 / 0.83 | 50 | **45 → 0** | **50 → 41** | **45 → 35** |
| 4 | 4 regions, PT on each | n/a | 5 (entry count) | **$11k / $20k / $25k → $9k / $20k / $25k** | 1 | severe (3.10) | Soft Tissue 20 | 0.76 / 0.9 | 50 | **45 → 0** | **50 → 41** | **45 → 35** |
| 5 | 5 regions, PT on each | n/a | 6 (entry count) | **$12k / $22k / $28k → $10k / $22k / $28k** | 1 | severe (3.80) | Soft Tissue 20 | 0.76 / 0.9 | 70 | **45 → 0** | **53 → 44** | **45 → 35** |
| 6 | 6 regions, PT on each | n/a | 7 (entry count) | **$12k / $22k / $28k → $10k / $22k / $28k** | 1 | severe (3.80) | Soft Tissue 20 | 0.76 / 0.9 | 70 | **45 → 0** | **53 → 44** | **45 → 35** |
| 6c | Control: 6 regions, no region treatment | n/a | 1 (entry count) | **$10k / $18k / $23k → $8k / $18k / $23k** | 1 | severe (3.00) | Soft Tissue 20 | 0.76 / 0.9 | 30 | **45 → 0** | **47 → 38** | **45 → 35** |
| 7 | Multiple minor injuries (5 regions, PT + chiro each, minor, <$2.5k, nothing documented) | n/a | 11 (entry count) | **$6k / $11k / $15k → $5k / $11k / $15k** | 1 | severe (3.80) | Soft Tissue 20 | 0.76 / 0.9 | 70 | **45 → 0** | **47 → 38** | **15 → 5** |
| 8 | Single document-supported serious injury (lower back, coded herniation + MRI, $30k documented bills) | n/a | 4 (entry count) | $61k / $108k / $140k | 3 | catastrophic (4.00) | Moderate 57 | 0.81 / 0.95 | 60 | 45 | 69 | 90 |
| 9 | Duplicate entries: one PT course + one MRI entered on 4 regions | n/a | 10 (entry count) | **$13k / $22k / $29k → $10k / $22k / $29k** | 1 | catastrophic (4.00) | Soft Tissue 20 | 0.81 / 0.95 | 80 | **45 → 0** | **54 → 45** | **45 → 35** |
| 10 | Unknown treatment (no first-care or treatment answers) | n/a | 0 (entry count) | **$9k / $16k / $20k → $7k / $16k / $20k** | 1 | moderate (2.60) | Soft Tissue 20 | 0.58 / 0.72 | 10 | **45 → 0** | **44 → 35** | **45 → 35** |
| 11 | Future medical $5k-$25k as sent today | n/a | 3 (entry count) | **$19k / $34k / $44k → $15k / $34k / $44k** | 2 | moderate (2.60) | Soft Tissue 20 | 0.69 / 0.83 | 50 | **45 → 0** | **54 → 45** | **65 → 55** |
| 11c | Same, heuristic reading the corrected future-medical key | n/a | 3 (entry count) | **$19k / $34k / $44k → $15k / $34k / $44k** | 2 | moderate (2.60) | Soft Tissue 20 | 0.69 / 0.83 | 50 | **45 → 0** | **54 → 45** | **65 → 55** |
| 12 | Future medical $5k-$25k with surgery recommended | n/a | 6 (entry count) | **$30k / $54k / $70k → $24k / $54k / $70k** | 2 | catastrophic (4.00) | Developing 35 | 0.81 / 0.95 | 70 | **45 → 0** | **50 → 42** | **15 → 5** |

### Treatment duplication scenarios
| # | Scenario | Care courses | Duration used (months) | Settlement low / exp / high | Tier | Heuristic severity | UW severity | Lead causation / damages | Tx score | Doc score | Case strength | Atty accept % |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A | PT for one region | n/a | 2 (entry count) | **$10k / $18k / $23k → $8k / $18k / $23k** | 1 | moderate (2.80) | Soft Tissue 20 | 0.69 / 0.83 | 30 | **45 → 0** | **47 → 38** | **45 → 35** |
| B | Same PT course entered on 4 regions | n/a | 5 (entry count) | **$11k / $20k / $25k → $9k / $20k / $25k** | 1 | severe (3.10) | Soft Tissue 20 | 0.76 / 0.9 | 50 | **45 → 0** | **50 → 41** | **45 → 35** |
| C | Genuinely distinct episodes (PT, chiro, specialist, injection) | n/a | 5 (entry count) | **$13k / $23k / $30k → $11k / $23k / $30k** | 1 | severe (3.10) | Developing 25 | 0.76 / 0.9 | 50 | **45 → 0** | **45 → 36** | **15 → 5** |
| D | MRI only, no treatment duration | n/a | 1 (entry count) | **$10k / $19k / $24k → $8k / $19k / $24k** | 1 | moderate (2.80) | Soft Tissue 20 | 0.69 / 0.83 | 40 | **45 → 0** | **48 → 39** | **45 → 35** |
| E | Surgery recommended, not performed | n/a | 4 (entry count) | **$11k / $20k / $25k → $9k / $20k / $25k** | 1 | catastrophic (4.00) | Developing 35 | 0.81 / 0.95 | 50 | **45 → 0** | **47 → 39** | **15 → 5** |
| E2 | Surgery tile selected, status question unanswered | n/a | 3 (entry count) | **$11k / $20k / $25k → $9k / $20k / $25k** | 1 | severe (3.10) | Soft Tissue 20 | 0.76 / 0.9 | 50 | **45 → 0** | **50 → 41** | **45 → 35** |
| F | Surgery performed | n/a | 4 (entry count) | **$16k / $29k / $37k → $13k / $29k / $37k** | 2 | catastrophic (4.00) | Moderate 50 | 0.81 / 0.95 | 60 | **45 → 0** | **53 → 44** | **15 → 5** |
| G | No treatment yet | n/a | 0 (entry count) | **$9k / $16k / $20k → $7k / $16k / $20k** | 1 | moderate (2.60) | Soft Tissue 20 | 0.58 / 0.72 | 10 | **45 → 0** | **44 → 35** | **45 → 35** |
| H | Treatment status unknown | n/a | 0 (entry count) | **$9k / $16k / $20k → $7k / $16k / $20k** | 1 | moderate (2.60) | Soft Tissue 20 | 0.58 / 0.72 | 10 | **45 → 0** | **44 → 35** | **45 → 35** |

**PR B on top of PR #32:** identical on all 23 benchmark scenarios, because none reports lost wages or a typed bill amount. A probe on scenario A's facts (fixtures unchanged) shows the difference:

| Case | Doc score: baseline → PR #32 → PR B | Settlement low / exp / high (PR B) | Atty accept %: baseline → PR B |
|---|---|---|---|
| Self-reported $4k lost wages, nothing uploaded | 55 → 10 → **0** | $10k / $21k / $27k (baseline $12k low) | 45 → 35 |
| Typed bill amount, no source flag | 45 → 20 → **0** | $8k / $18k / $23k (baseline $10k low) | 45 → 35 |
| Readable pay stub, $3.6k read from it | 35 → 10 → 10 | $10k / $21k / $27k | 45 → 35 |

## Explanation of material changes
- **Documented and undocumented cases now differ (the goal).** The documented serious injury (8) keeps 45. Every undocumented case drops from 45 to 0. Before, an undocumented whiplash claim and a records-backed herniation had the same documentation score.
- **Only the low end of the band moves.** Expected and high values are unchanged in every scenario. The engine widens the bottom of the band for thin documentation (`UNEVIDENCED_DOWNSIDE`). Tiers are unchanged.
- **Attorney acceptance drops 10 points** for every undocumented case (45 → 35; 65 → 55; 15 → 5). This is the engine's existing penalty for documentation below 35, which now applies. It is not a new weight.
- **Case strength drops about 9 points** for undocumented cases, through the documentation component.
- **Unexpected impact:** none beyond the above. The verified pay stub case scores 10 rather than the baseline's 35 because the baseline also credited records and bills from answers.

## Provenance states and terminology
Every documentation item (`medicalRecords`, `medicalBills`, `diagnoses`, `policeReport`, `photos`, `wageProof`, `dailyImpact`) is in exactly one of four states. Labels come from `PROVENANCE_LABELS` in `underwriting-engine.ts` and are the only words any surface should use:

| State | Label | Meaning | Credit |
|---|---|---|---|
| `verified` | Verified | A document is on file and its content was read and classified | Yes |
| `uploaded_unverified` | Uploaded, not yet reviewed | A document is on file but has not been read yet | Yes, until recalculation reads it |
| `self_reported` | Self-reported | Only the claimant's answer or figure supports it | No |
| `missing` | Missing | Nothing supports it | No |

**Who confirmed a verified item** (`confirmedBy`, labels in `CONFIRMATION_LABELS`):
- `automated_extraction` ("read automatically"): text extraction and document classification found usable content of the right kind.
- `attorney_review` ("reviewed by an attorney"): an attorney marked a supporting file reviewed (`POST /leads/:leadId/evidence/:fileId/review`, `EvidenceFile.isVerified`).
- Neither one is authentication of the document. The platform does not authenticate documents, so no surface may say "authenticated" or imply that automated reading confirms a document is genuine.
- Attorney review does not change the score. It changes only what the attorney sees.

**Diagnoses:**
- A diagnosis code read from the records (`clinical.icdCodes`) is `verified`.
- A diagnosis the claimant named (intake diagnoses, fracture or TBI flags) is `self_reported`.
- Records that are uploaded but not yet read make it `uploaded_unverified`.
- No diagnosis state earns documentation points. How self-reported diagnoses affect valuation is a separate review.

**Where these terms must be used:**
- plaintiff assessment (Results page documentation checklist);
- attorney pre-purchase preview and lead detail (the attorney-facing PR, stacked on this one);
- Intelligent Lead packages;
- the documentation inputs to qualification. The commercial-qualification analysis maps these and proposes using the states rather than the scores.

## Dependency and merge order
This PR is stacked on PR #32 (`fix/valuation-self-reported-docs`), whose base is an older `main` (`facea52d`). Proposed order:
1. PR #34 (intake applicability). Independent of #32.
2. PR #45 (treatment courses). Touches `underwriting-engine.ts`, `prediction.ts` and the benchmark harness.
3. PR #32, rebased onto `main` after #34 and #45. Conflicts expected in `underwriting-engine.ts` (`calculateDocumentation` only).
4. This PR, rebased onto the merged #32.
5. The attorney-facing PR, which uses this PR's provenance states and labels.

The integration branch applies them in this order. Its combined benchmark and test results are the basis for merge approval, not the per-PR results.

## 7. Backward compatibility and existing cases
- No schema change. `documentation.provenance` is a new field in the underwriting output. Readers that ignore it are unaffected.
- Stored predictions change on each case's next recalculation. Cases with readable uploads are unaffected.
- Cases that relied on typed bill or wage figures lose that credit and show the item as a documentation gap, prompting an upload.
- A wage document that recalculation cannot read now counts toward "re-upload unreadable documents", like bills and records already do.

## 8. Regression results
- `underwriting-documentation.self-reported.test.ts`: 11 tests (PR #32's 4, with the typed-amount case now expecting no credit, plus bills provenance and wage proof).
- `case-recalculation.wage.test.ts`: 3 new tests. A readable pay stub joins the verified set; an unreadable one does not and counts for re-upload; removing the document removes the credit.
- API full suite and type check: see the PR description. Web and mobile: no client code changed; they display the stored documentation score.

## 9. Migration and rollback
No migration. Rollback is a revert; the next recalculation restores the old scores. The risk is lower attorney-interest percentages on undocumented leads until documents are uploaded, which is the intended signal.