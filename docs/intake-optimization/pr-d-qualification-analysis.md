# PR D: Commercial qualification and scoring analysis

Analysis only. No threshold, gate, routing rule or price is changed. Measured on the integration branch, which contains #34, #45, #32, #46 and #47 on top of `main`. The benchmark is `api/src/qualification.bench.test.ts`, run with:

```
QUALIFICATION_BENCH_OUT=report.md npx vitest run src/qualification.bench.test.ts
```

## 1. What the stored scores actually are

| Stored score | What it is | Independent measure? |
|---|---|---|
| `viabilityScore` (overall) | Underwriting case strength ÷ 100 | Partly. It blends liability, severity, treatment and documentation |
| `liabilityScore` | Underwriting liability score ÷ 100 | Yes. Rules-based, from fault answers and evidence |
| `causationScore` | Old heuristic overall − 0.06. Underwriting does not override it | **No.** It is a constant offset of a score made of severity, bills paid, any treatment, narrative length, venue and claim type |
| `damagesScore` | The larger of (heuristic overall + 0.08) and underwriting severity ÷ 100 | **No.** The first term is the same offset, never below 0.13 and typically 0.72–0.95 |
| Prediction severity level (0–4) | From the claimant's severity answer and injury text | Self-reported |

The heuristic's base is 0.45. It adds:
- a severity lift;
- bills paid;
- +0.08 for any treatment;
- narrative length;
- +0.05 for CA, NY or TX, marked "mock" in the code;
- a claim-type factor.

Nothing in causation looks at timing, gaps or prior conditions, though the old tooltips said it did.

**Placeholder scores.** Several paths write 0.5 for every score, and these placeholders look like real scores to every consumer listed below:
- manual-review release (`manual-review-release.ts:46-49`);
- lifecycle-created leads (`routing-lifecycle.ts:847-850`);
- attorney-created cases (`attorney-case-factory.ts:296-299`);
- missing prediction values (`?? 0.5` in `routing-engine.ts:833-836` and `case-normalization.ts:210-212`).

Two more paths write mislabeled scores:
- **Gate-held cases** (`assessment-routing.ts:68-71`, `routing-engine.ts:429-432`) store `viabilityScore = liability` and `causationScore = 0.5`.

## 2. Who reads the scores

| Category | Where | Reads | Threshold / fallback | Effect |
|---|---|---|---|---|
| **Routing gate** | `pre-routing-gate.ts:176` | (liability + damages) ÷ 2 | ≥ 0.25 (`minCaseScore`); missing values become 0.5 | Holds the case for review or more information |
| **Routing gate** | `pre-routing-gate.ts:185` | `evidence_score` (narrative 0.25, location 0.15, 0.1 per file, any bill or wage figure 0.2) | ≥ 0.10 | The narrative alone passes |
| **Fraud gate** | `fraud-gate.ts:189-207` | `estimated_case_value_high`, liability, record / police / wage presence | ≥ $100k with thin evidence; liability ≥ 0.8 with no narrative | Flags for review |
| **Attorney filter** | `routing.ts:180-191` | `facts.severity` or `injuries[0].severity`, else **0** | Attorney `minInjurySeverity` (0–4) | Excludes the attorney |
| **Attorney filter** | `routing.ts:195-217` | Median value band, else `med_charges` | Attorney `minDamagesRange` / `maxDamagesRange` | Excludes the attorney |
| **Ranking** | `routing.ts:778-843` | The same value and severity | Fit = tier 0.6 + damages fit 0.25 + severity fit 0.15 | Orders the candidates |
| **Urgency** | `routing.ts:341` | Overall | ≥ 0.75 makes a case "hot" | Only attorneys responding within 24h qualify |
| **Urgency** | `case-normalization.ts:191-194` | Overall + days since incident | 0.8 / 0.7 / 0.4 | Urgency level |
| **Attorney recommendation** | `case-command-center.ts:241-250` | Liability | 0.7 Strong, 0.45 Mixed | Liability story |
| **Attorney recommendation** | `PreAcceptanceView.tsx` | `caseScore` + risk count | ≥ 70 "Strong accept candidate", ≥ 45 conditional | Recommendation text |
| **Attorney recommendation** | Mobile `lead/[id].tsx`, `Results.tsx` | Client-side acceptance % from severity (which falls back to damages) | Fee-spread bands | Acceptance % shown |
| **Pricing** | `matching-rules-config.ts:382` | **None** | Flat fee per accepted case | Not score-driven |
| **Analytics** | `admin-analytics.ts`, `admin-cases.ts`, `correction-learning.ts` | All four | – | Reports and learning signals |

## 3. Benchmark: production gate today vs proposed qualification
These are the ten qualification scenarios in the benchmark, all auto rear-end in Los Angeles, CA.

| # | Scenario | Liability grade | Care | Stored overall / liability / causation / damages | Gate case score | Passes today | Proposed |
|---|---|---|---|---|---|---|---|
| Q1 | PT on 1 region, $2.5k–$10k reported | Very Strong | treated | 0.38 / 0.85 / 0.69 / 0.83 | 0.84 | yes | route, flagged: bills not documented |
| Q2 | PT on 5 regions | Very Strong | treated | 0.38 / 0.85 / 0.76 / 0.90 | 0.88 | yes | route, flagged: bills not documented |
| Q3 | Minor, under $2.5k | Very Strong | treated | 0.32 / 0.85 / 0.63 / 0.77 | 0.81 | yes | route, flagged: bills not documented |
| Q4 | Coded herniation + MRI, $30k documented | Very Strong | treated | 0.66 / 0.85 / 0.81 / 0.95 | 0.90 | yes | route |
| Q5 | No treatment, no bills | Very Strong | not treated | 0.29 / 0.85 / 0.58 / 0.72 | 0.79 | yes | **needs info** |
| Q6 | Treatment status unknown | Very Strong | unknown | 0.29 / 0.85 / 0.58 / 0.72 | 0.79 | yes | **needs info** |
| Q7 | Claimant believes they were at fault (80%) | Weak | treated | 0.10 / **0.00** / 0.69 / 0.83 | **0.41** | **yes** | route, flagged: liability weak |
| Q8 | Fault unsure, 50% comparative | Weak | treated | 0.10 / **0.00** / 0.69 / 0.83 | **0.41** | **yes** | route, flagged: liability weak |
| Q9 | Missed work, no amount ($5k placeholder) | Very Strong | treated | 0.38 / 0.85 / 0.69 / 0.83 | 0.84 | yes | route, flagged: bills not documented |
| Q10 | Surgery recommended, over $50k reported | Very Strong | treated | 0.42 / 0.85 / 0.81 / 0.95 | 0.90 | yes | route, flagged: bills not documented |

**What this shows:**
- **The gate cannot hold a case on its scores.**
  - Damages is never below 0.72 in these scenarios.
  - So (liability + damages) ÷ 2 stays above 0.25 even with liability at 0, as in Q7 and Q8.
  - The evidence threshold passes on the narrative alone.
  - In practice the gate only stops cases on its non-score checks: jurisdiction, claim type, statute of limitations, contact, narrative, duplicates and fraud.
- **Causation and damages do not move with what they are named for:**
  - causation reads 0.69 for Q1 and Q7 alike;
  - damages reads 0.83 for $7.5k reported and 0.95 for $30k documented.
- **No scenario is "hot".** Overall now comes from underwriting case strength, which tops out around 0.66 here, so the 0.75 threshold is effectively unreachable for typical cases.

**Effect of the proposed rules on the 10 scenarios:**
- No case becomes ineligible. Only legal eligibility can stop a case, and all 10 are eligible.
- Two cases (Q5, Q6) move from "route" to "needs info": the claimant had no care, or did not say, and there are no damages.
- Seven cases route with an explicit flag instead of an unexplained percentage.
- Q4 routes unchanged.

## 4. Proposed qualification architecture
Separate dimensions, each stated with its source as the case-facts indicators do, in place of the single (liability + damages) ÷ 2 number:

| Dimension | Inputs | Can stop routing? |
|---|---|---|
| Legal eligibility | Statute of limitations, supported jurisdiction and claim type, not already represented | **Yes** (hold) |
| Liability | Liability grade and its evidence (police report, witnesses, comparative fault) | No. Flag when weak; attorney filter by grade |
| Causation evidence | Care received (treated / not treated / unknown), time to first care, gaps, prior or unrelated conditions | Only "unknown", which means needs info |
| Injury severity evidence | Classification + corroboration (coded / imaging / self-reported) | No. Flag when serious and uncorroborated |
| Economic damages | Reported and documented amounts, separately | No. "None" with no care means needs info |
| Evidence quality | Documentation provenance (verified / uploaded / self-reported / missing) | No |
| Completeness | Required intake answers present | Needs info |
| Contact verification | Verified email or phone | Yes (existing check) |
| Consent | Terms, privacy, HIPAA | Yes for medical sharing; terms and privacy already required |
| Collectability | Defendant coverage known, policy limits, UM/UIM | No. Flag for the attorney |

**Attorney preferences would filter on dimensions, not percentages.** For example:
- "liability at least Strong";
- "documented injury only";
- "documented bills ≥ $X".

## 5. Defects found
These need decisions; none were changed here.
1. **Attorney minimum-severity filter excludes every intake case** (`routing.ts:183-191`).
   - The matcher reads `facts.severity` or `injuries[0].severity`, and neither is ever written: the intake sends `injuries[0].description`.
   - So severity is always 0, and any attorney who sets "Minimum Injury Severity" of 1 or more is filtered out of every case.
   - Severity fit in ranking is also 0 for every case. The benchmark confirms 0 for all 22 scenarios.
2. **The routing gate cannot hold on scores** (section 3).
3. **Placeholder 0.5 scores** are indistinguishable from real ones in every consumer (section 1).
4. **The hot-case threshold (0.75) is now unreachable** for typical cases, because overall comes from case strength.
5. **Client-side acceptance percentages** on mobile and the Results page are computed from severity, which falls back to damages (see the attorney-facing PR).

## 6. What it would take
These are proposals, not implemented:
- **Defect 1 is a correctness fix.** Feed the matcher the underwriting severity tier, or the injury classification, mapped to 0–4. It changes which attorneys receive cases, so it needs approval and a dry run against current attorney preferences.
- **The gate replacement** needs:
  - the dimension outputs above, mostly already computed by the underwriting engine and `careReceived`;
  - a `qualification` record stored with the reason for each dimension;
  - a shadow-mode period that logs both decisions before switching.
- **Stop writing `causationScore` and `damagesScore`**, or write `null` with a "not modeled" reason, once no consumer reads them.
