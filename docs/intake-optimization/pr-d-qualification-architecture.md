# PR D: qualification architecture (shadow mode)

**Status: shadow only.** Nothing in routing, billing, notifications or the plaintiff flow reads this output. The live pre-routing gate (`api/src/lib/pre-routing-gate.ts`) is unchanged, and so are pricing, thresholds and attorney eligibility. The shadow is off unless `QUALIFICATION_SHADOW=1`. When it is on, it logs one `Qualification shadow decision` line per gate run and writes nothing.

- Rules: `api/src/lib/qualification.ts` (pure, no I/O)
- Shadow runner: `api/src/lib/qualification-shadow.ts` (reads only; called after both live gate call sites, never awaited)
- Tests: `qualification.test.ts` (56 tests), `qualification-shadow.test.ts` (6 tests, including a guard that every database call is a read)
- Benchmark: `api/src/qualification.bench.test.ts`, output in `qualification-shadow-benchmark.md`

## 1. Three eligibility levels

Passing one level never implies the next. In particular, a completed assessment or a legally eligible case is not automatically a paid Intelligent Lead.

| Level | Question | Blocked by |
|---|---|---|
| **Assessment readiness** | Do we have enough answers to show the claimant a result? | Missing required answers: incident date, state, injury description, whether care was received, whether they already have a lawyer. Wrongful death does not require the claimant's own injury or care. |
| **Matching eligibility** | May the case be introduced to attorneys at all? | All legal-eligibility holds, duplicate, suspected fraud, case-type conflict, missing answers, no contact, invalid contact, no attorney-sharing consent |
| **Paid Intelligent Lead eligibility** | May an attorney be charged for it? | Everything above, **plus**: email verified, phone verified, HIPAA authorization when medical documents are on file, care status known, conflicting treatment answers resolved |

## 2. Outcomes

Each level returns one of these four outcomes:

- `qualified`: no findings.
- `qualified_with_flags`: routes, and the attorney sees the flags. Attorney-alignment flags route only to attorneys whose preferences accept them.
- `needs_info`: the claimant must answer or verify something; the flag says what.
- `held_for_review`: a person decides.

The precedence is: any manual-review flag means `held_for_review`; otherwise any needs-info flag means `needs_info`; otherwise any flag means `qualified_with_flags`; otherwise `qualified`.

## 3. Flag classes: what each one permits

| Class | Permits paid routing? | Flags |
|---|---|---|
| `informational` | **Yes.** The attorney sees it. | `bills_not_documented`, `documentation_incomplete`, `serious_injury_uncorroborated` (already priced as soft tissue under Option A), `liability_unclear` (unsure or shared fault), `coverage_unknown`, `settlement_status_uncertain`, `case_strength_not_modeled` |
| `attorney_alignment` | **Only to attorneys whose preferences accept it** | `no_treatment_yet`, `latent_injury_unconfirmed` (toxic), `liability_weak`, `liability_disputed` (claimant believes they were at fault, or 50%+ comparative), `no_damages_reported`, `deadline_near`, `workers_comp_exclusivity`, `third_party_defendant_unconfirmed` (assault), `specialist_review_required` (medmal), `survivor_standing_unconfirmed` (wrongful death) |
| `needs_info` | No; ask the claimant first | `required_answers_missing`, `care_unknown`, `contact_missing`, `contact_invalid`, `email_unverified`, `phone_unverified`, `sharing_consent_missing`, `medical_authorization_missing`, `conflicting_case_type`, `conflicting_treatment_answers` |
| `manual_review` | No; a person decides | `deadline_expired_unverified`, `deadline_unknown`, `claimant_represented` (until an admin releases it), `settlement_accepted` (`yes` or `yes_received`), `duplicate_case`, `suspected_fraud`, `jurisdiction_unsupported`, `claim_type_unsupported`, `attorney_owned_case` |

**Never held, never rejected, on these alone:**
- *No treatment yet:* an attorney-alignment flag. For toxic exposure it is `latent_injury_unconfirmed` instead, and wrongful death, nursing home abuse and medmal do not measure causation by the claimant's own care.
- *Incomplete documentation:* informational.
- *Disputed comparative fault:* attorney alignment.

The benchmark asserts this.

## 4. The ten dimensions (all returned on every result)

1. **Legal eligibility**: deadline, venue, claim type, representation, settlement, attorney-owned.
2. **Liability**: the underwriting grade, plus the claimant's fault position (other party / shared / self / unsure).
3. **Causation**: care received / no care yet / care not expected (wrongful death, nursing home, medmal) / unknown.
4. **Injury**: the classification and its corroboration (coded / imaging / self-reported). This is the Option A value.
5. **Economic damages**: reported and documented medical amounts, kept separate.
6. **Evidence quality**: provenance of the medical records and bills.
7. **Completeness**: the missing required answers.
8. **Contact verification**: email and phone each tracked as present, verified or invalid.
9. **Consent**: attorney sharing; medical authorization (granted / missing / not applicable).
10. **Collectability**: whether defendant coverage is known.

## 5. Contact verification: what exists today

Both email and phone must be verified for a paid lead. The shadow reads verification from two places:
- `User.emailVerified`, when the account email matches the case email;
- verified `CaseSubmitOtp` rows, matched to the destination.

**Gap:** the submit code is sent on one channel only (SMS, or email when SMS is unavailable or not preferred). So today no claimant has both channels verified, unless they also have a verified account email. Turned on today, the paid-lead level would return `needs_info` for nearly every case.

Enforcing this needs a second verification step in the intake. That is a product change, and it is not in this PR.

## 6. Consent

- **Attorney sharing:** read from the audited Consent table, with the legacy `facts.consents.attorneyShare` record as fallback. The shadow reads both directly. It does **not** call `getShareAuthorization`, because that function writes a Consent row when it migrates a legacy record.
- **Medical authorization:** `facts.consents.hipaa`. It is required for a paid lead when medical records or bills are on file, and is `not_applicable` otherwise.

## 7. Placeholder 0.5 scores

The stored scores are now classified as `modeled`, `placeholder` (all four exactly 0.5) or `missing`. A placeholder raises `case_strength_not_modeled` instead of being read as a measurement. The writers are **not** changed in this PR, because each reader below would change behavior. Every writer and reader on this branch:

| Writes 0.5 | Where |
|---|---|
| All four scores | `manual-review-release.ts:46-49`, `routing-lifecycle.ts:847-850`, `attorney-case-factory.ts:296-299`, `assessment-routing.ts:203-206` |
| `causationScore` on a gate hold | `assessment-routing.ts:73`, `routing-engine.ts:434` |
| `?? 0.5` when a prediction value is missing | `routes/assessments.ts:1927-1930`, `routing-engine.ts:836-839` |

| Reads with a 0.5 fallback | Effect |
|---|---|
| `case-normalization.ts:182, 210, 212` | The gate case score and urgency treat "unknown" as middling |
| `routes/case-routing.ts:96, 108` | Liability label and displayed case score |
| `case-command-center.ts:805` | Attorney liability story |

**Proposed next step (needs approval):**
1. Write `null` with a `scoreSource: 'not_modeled'` marker in the 7 writers.
2. Make the 4 readers show "not scored" instead of 0.5.
3. Make the gate skip its case-score check when the score is not modeled, which is where qualification replaces it.

## 8. Hot-case threshold

The hot-case threshold is not changed and not lowered. The shadow does not use it. Lowering it to make up for lower case-strength scores would make "hot" mean something different without anyone deciding that. It needs its own review: what "hot" should predict (time-sensitive deadline, severity, documented damages), measured against attorney response outcomes.

## 9. Benchmark summary (`qualification-shadow-benchmark.md`)

- **All 11 incident categories:** 0 of 11 routing decisions change.
  - Ten route with flags.
  - Catastrophic injury (`high_severity_surgery`) is held **by the live gate today as well**: that claim type is not in the gate's supported list and has no alias. This is a known issue, not changed here.
- **24 edge cases:** 11 routing decisions change.
  - Now held:
    - **E5, E6:** the claimant already accepted or received a settlement. The live gate routes these today.
  - Now need info:
    - **E9:** records on file with no HIPAA authorization; paid lead only, matching still allowed.
    - **E10, E11:** invalid email, or a fake phone number.
    - **E12, E13:** phone unverified or missing; paid lead only.
    - **E16, E17, E23:** conflicting answers.
  - Now routes:
    - **E3:** deadline near. Today it is held for manual review; proposed, it routes only to attorneys who take urgent filings. **This loosens a live hold and needs your decision.**
- **10 vehicle scenarios from the original analysis:** 1 changes. Q6 (care status unknown) becomes `needs_info`.

## 10. Before switching from shadow to live (each needs approval)

1. Run the shadow in production with `QUALIFICATION_SHADOW=1` for an agreed period, and review the disagreements.
2. Decide E3: whether a near deadline should route to urgent-capable attorneys or stay held.
3. Build second-channel contact verification (section 5) before paid-lead eligibility can be enforced.
4. Add attorney preference fields for attorney-alignment flags (accepts pre-treatment, disputed fault, workers' comp third-party, urgent deadline).
5. Replace the placeholder 0.5 writers and readers (section 7).
6. Add `high_severity_surgery` to supported claim types, or alias it.
7. Store a `qualification` record per case, instead of only logging it.
