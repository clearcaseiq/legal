# PR A: treatment courses and duration

Both valuation engines used the number of `treatment` entries as months of care. The intake writes one entry per injured region, plus entries for imaging, surgery status and future recommendations. One physical therapy course for a neck and back injury therefore read as two months, and the same course across four regions read as five. This PR counts courses of care and measures duration from recorded or dated evidence. When neither exists, it reports duration as unknown.

## 1. Existing behavior and root cause

- `prediction.ts` `calculateInjurySeverity`: `treatmentMonths = treatment.length` ("assume each treatment entry = ~1 month").
- `underwriting-engine.ts` `calculateTreatmentQuality`: `treatmentDurationMonths = recorded || Math.min(12, treatment.length)`. It also printed "`N` month treatment profile" as a positive.
- `treatment[]` mixes care with non-care signals (`imaging`, `surgery_status`, `procedure`, `future_treatment`, findings) and with diagnostics (`mri`). All of these counted as months.
- In the baseline, the same PT course entered on 4 regions (scenario B) scored 5 months against A's 2. Six regions (scenario 6) scored 7 months.

## 2. Algorithm

New `api/src/lib/treatment-episodes.ts`, used by both engines:

- **Course:** one kind of care (aliases folded, e.g. `physical_therapy` = `pt`) from one provider. Free-text "other" entries are told apart by their text.
  - Region is ignored, so one course mentioned across several regions counts once.
  - Different kinds of care or different providers stay separate.
  - Dated visits of one kind split into a new course only after a break of more than 90 days, so visits within a course never become separate courses.
- **Not care:** imaging and other diagnostics (`mri`, `ct`, `xray`, `imaging`), surgery (`surgery`, `arthroscopy`, `plastic_surgery`, `skin_graft`, `surgery_status`), `procedure`, `future_treatment` and findings. None of these count as courses or duration.
- **Ongoing versus single visit:** ongoing kinds are PT, chiropractic, pain management, therapy, psychiatry, medication, brace, massage and acupuncture. Everything else (ER, urgent care, primary care, specialist, injection, stitches) is a single encounter and adds no duration.
- **Documented care:** entries derived from uploaded records have no `type` but carry a provider, diagnosis, service date and `visitDates`. They count as `documented_care`, and all their visit dates count toward duration.
- **Duration**, in order:
  1. `treatmentProfile.durationMonths` / `treatmentDurationMonths` (recorded). No client writes these fields today, and the request validator strips them from create and update requests, so only legacy rows can carry them (see "Duration question").
  2. **Dated:** the days covered by dated courses of ongoing care, with overlapping courses counted once and the time between separate courses not counted (months = covered days / 30.4, capped at 12).
     - Single visits contribute no duration, however far apart.
     - A record-derived entry is ongoing care when its record shows two or more visit dates.
     - When some ongoing courses are dated and others are not, the dated total is a lower bound.
  3. Ongoing care with no dates → `months: null`, basis `unknown`.
  4. Single visits only → 0 months (`visits_only`).
  5. No care → 0 (`none`).
- **Scoring:**
  - Ongoing care of unknown duration, or dated care shorter than one month, scores at the lowest band ("some ongoing care", the 1-month band).
  - It is labelled "Ongoing care reported; duration not recorded" or "Ongoing care under one month", never as a month count.
  - Unknown duration (score 30) stays distinct from no treatment (score 10).
  - Duration bands and their weights are unchanged.
- **Clinical significance kept:** imaging, injections, specialist and pain-management visits, and surgery are not months, but each keeps its existing credit:
  - objective imaging +10;
  - completed surgery +10, plus surgery severity;
  - specialist or pain-management care +10. This bonus used to be read only from free text (narrative, tags, file names), so a structured `injection` / `specialist` / `pain_management` entry never earned it. It now also comes from the structured entry, at the existing +10.

### Why 90 days separates courses
- A physical therapy or chiropractic plan of care typically runs 4–12 weeks with re-evaluation about every 30 days. Medicare requires a therapy plan of care to be recertified at least every 90 days. Care resumed more than 90 days after the last visit is therefore outside any single plan of care and is treated as a new course.
- Shorter interruptions (missed weeks, scheduling gaps, a few weeks between a referral and the first visit) stay within one course, so a course is never split by ordinary gaps.
- The split affects course count only. Duration counts the days each course covers and never the time between courses, so a long break can never add months. Gaps inside a course of 90 days or less are counted as part of that course.
- Gaps in care are scored separately by the existing chronology check (`analyzeTreatmentChronology`: a gap of more than 45 days −10; "gapped" continuity −25). That check is unchanged.
- The threshold is one constant (`NEW_COURSE_GAP_DAYS`) and can be revisited with attorney input.
- **Care received:** `careReceived(facts)` gives `treated`, `not_treated` (only when the claimant said so) or `unknown`. Underwriting's weak points now say "Claimant reports no treatment yet" or "Treatment not reported" instead of one shared message. Scores are unchanged.

Unchanged: duration bands (12/6/3/1 months → 90/70/50/30), the treatment-score → settlement-modifier mapping, attorney-cost assumptions, surgery weights, future-medical weights and tier thresholds.

## 3–6. Benchmark before and after

Baseline is the original benchmark commit (`67b041b1`), run in a clean checkout, with only the harness's reporting columns added (scenarios and fixtures identical). It was run twice with byte-identical output. Raw results: `bench-baseline.json`, `bench-pr-a.json`. Regenerate with `api/scripts/valuation-bench-compare.mjs`.

"Care courses" did not exist before the change (n/a). "Duration used" shows months and their basis. **Bold** marks a changed value.

### Core scenarios

| # | Scenario | Care courses | Duration used (months) | Settlement low / exp / high | Tier | Heuristic severity | UW severity | Lead causation / damages | Tx score | Doc score | Case strength | Atty accept % |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 1 region, PT on it | **n/a → 2** | **2 (entry count) → unknown (unknown)** | $10k / $18k / $23k | 1 | moderate (2.00) | Soft Tissue 20 | 0.69 / 0.83 | 30 | 45 | 47 | 45 |
| 2 | 2 regions, PT on each | **n/a → 2** | **3 (entry count) → unknown (unknown)** | **$11k / $20k / $25k → $10k / $18k / $23k** | 1 | **moderate (2.60) → moderate (2.30)** | Soft Tissue 20 | 0.69 / 0.83 | **50 → 30** | 45 | **50 → 47** | 45 |
| 3 | 3 regions, PT on each | **n/a → 2** | **4 (entry count) → unknown (unknown)** | **$11k / $20k / $25k → $10k / $18k / $23k** | 1 | **moderate (2.85) → moderate (2.55)** | Soft Tissue 20 | 0.69 / 0.83 | **50 → 30** | 45 | **50 → 47** | 45 |
| 4 | 4 regions, PT on each | **n/a → 2** | **5 (entry count) → unknown (unknown)** | **$11k / $20k / $25k → $10k / $18k / $23k** | 1 | **severe (3.10) → moderate (2.80)** | Soft Tissue 20 | **0.76 / 0.9 → 0.69 / 0.83** | **50 → 30** | 45 | **50 → 47** | 45 |
| 5 | 5 regions, PT on each | **n/a → 2** | **6 (entry count) → unknown (unknown)** | **$12k / $22k / $28k → $10k / $18k / $23k** | 1 | **severe (3.80) → severe (3.00)** | Soft Tissue 20 | 0.76 / 0.9 | **70 → 30** | 45 | **53 → 47** | 45 |
| 6 | 6 regions, PT on each | **n/a → 2** | **7 (entry count) → unknown (unknown)** | **$12k / $22k / $28k → $10k / $18k / $23k** | 1 | **severe (3.80) → severe (3.00)** | Soft Tissue 20 | 0.76 / 0.9 | **70 → 30** | 45 | **53 → 47** | 45 |
| 6c | Control: 6 regions, no region treatment | **n/a → 1** | **1 (entry count) → 0 (visits_only)** | **$10k / $18k / $23k → $9k / $17k / $22k** | 1 | severe (3.00) | Soft Tissue 20 | 0.76 / 0.9 | **30 → 20** | 45 | **47 → 45** | 45 |
| 7 | Multiple minor injuries (5 regions, PT + chiro each, minor, <$2.5k, nothing documented) | **n/a → 3** | **11 (entry count) → unknown (unknown)** | **$6k / $11k / $15k → $5k / $9k / $12k** | 1 | **severe (3.80) → severe (3.00)** | Soft Tissue 20 | 0.76 / 0.9 | **70 → 30** | 45 | **47 → 41** | 15 |
| 8 | Single document-supported serious injury (lower back, coded herniation + MRI, $30k documented bills) | **n/a → 2** | **4 (entry count) → unknown (unknown)** | **$61k / $108k / $140k → $55k / $98k / $127k** | **3 → 2** | catastrophic (4.00) | Moderate 57 | 0.81 / 0.95 | **60 → 40** | 45 | **69 → 66** | 90 |
| 9 | Duplicate entries: one PT course + one MRI entered on 4 regions | **n/a → 2** | **10 (entry count) → unknown (unknown)** | **$13k / $22k / $29k → $10k / $19k / $24k** | 1 | **catastrophic (4.00) → severe (3.35)** | Soft Tissue 20 | **0.81 / 0.95 → 0.76 / 0.9** | **80 → 40** | 45 | **54 → 48** | 45 |
| 10 | Unknown treatment (no first-care or treatment answers) | **n/a → 0** | **0 (entry count) → 0 (none)** | $9k / $16k / $20k | 1 | moderate (2.60) | Soft Tissue 20 | 0.58 / 0.72 | 10 | 45 | 44 | 45 |
| 11 | Future medical $5k-$25k as sent today | **n/a → 2** | **3 (entry count) → unknown (unknown)** | **$19k / $34k / $44k → $17k / $31k / $40k** | 2 | **moderate (2.60) → moderate (2.30)** | Soft Tissue 20 | 0.69 / 0.83 | **50 → 30** | 45 | **54 → 51** | 65 |
| 11c | Same, heuristic reading the corrected future-medical key | **n/a → 2** | **3 (entry count) → unknown (unknown)** | **$19k / $34k / $44k → $17k / $31k / $40k** | 2 | **moderate (2.60) → moderate (2.30)** | Soft Tissue 20 | 0.69 / 0.83 | **50 → 30** | 45 | **54 → 51** | 65 |
| 12 | Future medical $5k-$25k with surgery recommended | **n/a → 2** | **6 (entry count) → unknown (unknown)** | **$30k / $54k / $70k → $25k / $44k / $57k** | 2 | **catastrophic (4.00) → severe (3.50)** | Developing 35 | **0.81 / 0.95 → 0.76 / 0.9** | **70 → 30** | 45 | **50 → 44** | 15 |

### Treatment duplication scenarios (same 4 regions selected in every row)

| # | Scenario | Care courses | Duration used (months) | Settlement low / exp / high | Tier | Heuristic severity | UW severity | Lead causation / damages | Tx score | Doc score | Case strength | Atty accept % |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A | PT for one region | **n/a → 2** | **2 (entry count) → unknown (unknown)** | $10k / $18k / $23k | 1 | moderate (2.80) | Soft Tissue 20 | 0.69 / 0.83 | 30 | 45 | 47 | 45 |
| B | Same PT course entered on 4 regions | **n/a → 2** | **5 (entry count) → unknown (unknown)** | **$11k / $20k / $25k → $10k / $18k / $23k** | 1 | **severe (3.10) → moderate (2.80)** | Soft Tissue 20 | **0.76 / 0.9 → 0.69 / 0.83** | **50 → 30** | 45 | **50 → 47** | 45 |
| C | Genuinely distinct episodes (PT, chiro, specialist, injection) | **n/a → 5** | **5 (entry count) → unknown (unknown)** | **$13k / $23k / $30k → $13k / $22k / $29k** | 1 | **severe (3.10) → moderate (2.80)** | Developing 25 | **0.76 / 0.9 → 0.69 / 0.83** | **50 → 40** | 45 | **45 → 43** | 15 |
| D | MRI only, no treatment duration | **n/a → 0** | **1 (entry count) → 0 (none)** | **$10k / $19k / $24k → $10k / $18k / $23k** | 1 | **moderate (2.80) → moderate (2.60)** | Soft Tissue 20 | 0.69 / 0.83 | **40 → 30** | 45 | **48 → 47** | 45 |
| E | Surgery recommended, not performed | **n/a → 2** | **4 (entry count) → unknown (unknown)** | **$11k / $20k / $25k → $10k / $18k / $23k** | 1 | catastrophic (4.00) | Developing 35 | 0.81 / 0.95 | **50 → 30** | 45 | **47 → 44** | 15 |
| E2 | Surgery tile selected, status question unanswered | **n/a → 2** | **3 (entry count) → unknown (unknown)** | **$11k / $20k / $25k → $10k / $18k / $23k** | 1 | **severe (3.10) → moderate (2.80)** | Soft Tissue 20 | **0.76 / 0.9 → 0.69 / 0.83** | **50 → 30** | 45 | **50 → 47** | 45 |
| F | Surgery performed | **n/a → 2** | **4 (entry count) → unknown (unknown)** | **$16k / $29k / $37k → $15k / $26k / $34k** | 2 | catastrophic (4.00) | Moderate 50 | 0.81 / 0.95 | **60 → 40** | 45 | **53 → 50** | 15 |
| G | No treatment yet | **n/a → 0** | **0 (entry count) → 0 (none)** | $9k / $16k / $20k | 1 | moderate (2.60) | Soft Tissue 20 | 0.58 / 0.72 | 10 | 45 | 44 | 45 |
| H | Treatment status unknown | **n/a → 0** | **0 (entry count) → 0 (none)** | $9k / $16k / $20k | 1 | moderate (2.60) | Soft Tissue 20 | 0.58 / 0.72 | 10 | 45 | 44 | 45 |

Trial ranges move with settlement (e.g. B $24k–$81k → $22k–$75k; scenario 8 $137k–$455k → $124k–$413k). The settlement treatment modifier comes from the unchanged score mapping: 1.0–1.15 before falls to 0.9 for undated ongoing care and 0.85 for visits only.

## Explanation of material changes

- **Duplication is neutralized (the goal).** Core 1–6, B and E2 now all value at A's $10k / $18k / $23k with a treatment score of 30. Before, they climbed to $22k expected and a score of 70 purely with region count. Scenario 9 (one PT course plus one MRI on 4 regions) falls from a score of 80 and catastrophic heuristic severity to 40 and severe.
- **Distinct courses stay distinct but no longer imply duration (C).** C is recognized as 5 courses, but none has a date or duration, so it is at the "some ongoing care" duration band like A. Its injection and specialist entries now earn the existing specialist/pain-management credit (+10), which used to be missed for structured entries. Result: $22k expected (baseline $23k), above A's $18k. Rewarding course count itself would be a new weight, so it is not done here.
- **Diagnostics and single visits are not months.** D (MRI only) loses its "1 month" (40 → 30). 6c (urgent care only) is now visits-only (30 → 20, $18k → $17k).
- **Surgery is not duration (E, F, 12).** `surgery` and `surgery_status` no longer add months. Surgery value is unchanged; completed surgery still adds its +10 and its severity. F drops $29k → $26k and 12 drops $54k → $44k, because their extra "months" were the surgery entries.
- **Unexpected: documented serious injury (8) moves Tier 3 → Tier 2 ($108k → $98k expected).** The benchmark fixture has records and codes but no dated visits, so its 4 "months" were the same entry-count inflation (PT, MRI, imaging, urgent care). In production, record uploads produce a record-derived treatment entry with the service and visit dates the record prints, which this PR now reads. A probe of the same case with record-derived dates (fixtures unchanged) gives:
  - about 1 month of visits: $100k expected;
  - about 4 months: $110k;
  - about 6.5 months: $121k.

  Documented duration therefore restores and exceeds the old value, and only undocumented duration loses the inflated credit. Recommend reviewing this before merge, because tier boundaries sit at $100k.
- **Unchanged:** attorney-acceptance estimates (all rows); documentation score (45 everywhere, addressed in PR B); underwriting severity (all rows); G vs H settlements (identical as before). Underwriting severity doesn't use treatment count. Care received is now stored as `not_treated` / `unknown`, and the weak-point text differs, but no weight distinguishes them.
- **Still inflated (out of scope):** heuristic severity still rises with body-region count (6c is "severe" with no treatment) and reaches "catastrophic" for surgery or coded herniation. That is PR C.

## 7. Backward compatibility and existing cases
- No schema change. Stored predictions are not rewritten. A case's value changes the next time it is recalculated (document upload, claimant edit, attorney action or backfill).
- Cases most affected: web intakes with several region cards and no uploaded records. Their treatment score drops to the band their evidence supports.
- Cases with a recorded `treatmentProfile.durationMonths` are unchanged. Cases with dated records now use the real visit span instead of the entry count. That raises long documented courses and lowers short ones with many visits.

## 8. Regression results
- `treatment-episodes.test.ts`: 23 tests, covering:
  - one course across regions;
  - separate courses for different kinds or providers;
  - visits within a course;
  - a split after a long break;
  - free-text "other" entries;
  - exclusions (imaging, surgery, recommendations, findings);
  - recorded, dated and record-derived duration;
  - overlapping courses counted once;
  - time between courses not counted;
  - dated single visits giving no duration;
  - care under one month;
  - unknown duration distinct from no treatment in underwriting;
  - imaging, injection, specialist and surgery credit kept without months;
  - unknown duration preserved;
  - single visits;
  - care received.
- Existing prediction, underwriting and chronology suites: pass. API full suite and type check: see the PR description.
- Web and mobile: no client code changed. Both display the stored values these engines produce.

## Impact on case tiers and lead pricing when cases are recalculated
- **Lead pricing is unaffected.** The case fee is one flat amount for every accepted case (`getCaseRoutingFee`, `matching-rules-config.ts`), by design independent of claim type, severity or value.
- **Tier labels** (`case-tier-classifier.ts`) and **routing fit** (`routing.ts`) read the expected value.
  - Routing fit uses value tiers: under $25k → Tier 1, $25k–$100k → Tier 2, $100k–$500k → Tier 3, above $500k → Tier 4. Tiers 2 and 3 score 1.0; Tiers 1 and 4 score 0.7. Attorneys' damages-range preferences also apply.
  - In the benchmark, scenario 8 moves Tier 3 → 2. Its routing fit stays 1.0, but it can fall below an attorney's minimum damages range.
  - No other benchmark case changes tier: the cases that fell were already Tier 1 (under $25k), and 11, 12 and F stay in Tier 2.
- **Production estimate:** most affected are web intakes with ongoing care on several region cards and no dated records. Their expected value falls by roughly 10–20%. Cases whose expected value sits just above $25k or $100k can drop one tier.
  - The number of such cases can only be measured with a read-only dry run over stored cases. It has not been run, and should be run (without writing) before merge.
- Values change only when a case is recalculated. No backfill is proposed.

## Duration question (review only, no UI change)
Screen 2 already asks "Are you still treating?" (`RecoveryImpactSection`, chips: yes / completed / paused / no / not sure). A conditional follow-up can reuse the same `Chip` component and layout:
- **Shown only when** ongoing care was selected (PT, chiropractic, pain management or therapy on a region card) and the answer is "yes", "completed" or "paused".
- **Question:** "About how long have you been treating (or did you treat)?" with options: under 1 month / 1–3 months / 3–6 months / 6–12 months / over 12 months / not sure.
- **Stored as a self-reported duration** (e.g. `intakeData.injuryDetails.treatmentDuration`) with its own basis `reported`. It ranks below documented dates and is labelled self-reported to attorneys. It never fills the `recorded` slot.
- **Not sure** keeps the duration `unknown`.
- **Expected benefit:** undated cases would carry a claimant estimate instead of no duration, and attorneys could compare it with the records once uploaded.
- **Cost:** one optional tap for claimants in ongoing care.
- Needs product review before any UI change.

## 9. Migration and rollback
- **Migration:** none. Rollback is a revert; the next recalculation restores the old figures.
- **Risk:** undated, undocumented treatment values lower until records arrive. Lead tiers near a boundary can drop one tier on recalculation (scenario 8). How a tier change interacts with leads already offered or sold has not been reviewed in this PR.
