# PR C: Attorney-facing case facts in place of model percentages

Branch `fix/attorney-facing-scores`, stacked on `fix/documentation-provenance` (PR #46), which is stacked on PR #32.

**Display-only.** No stored score, routing gate, acceptance recommendation, qualification threshold or price changes. The API still sends `viabilityBreakdown`, so older mobile builds keep working.

## What attorneys saw before
- **Web pre-purchase view:**
  - Causation and Damages tiles showed 0–100% figures.
  - When a sub-score was missing, the tile showed the **overall** viability score as if it were that sub-score.
  - The tooltips described inputs the stored scores do not use, for example "time-to-first-visit, continuity of care".
- **Mobile lead detail:**
  - An "Injury Severity %" tile fell back to the stored damages score.
  - A "Severity factors" checklist marked MRI, injections and surgery as present when the word appeared anywhere in the facts JSON. "No surgery" counted as surgery.
- **Web workstream and post-acceptance views:**
  - A "Severity scoring" line read "catastrophic", "severe", "moderate" or "minor".
  - The label was a band of the medical-bills figure, including amounts the claimant typed in, not a measure of injury.
- **Guides (web, mobile and docs):** described the three sub-scores as measuring things they do not measure.

## What they see now
`GET /v1/attorney-dashboard/leads/:leadId/quality` returns `qualityDetails.indicators`, built by `api/src/lib/case-indicators.ts`. Each indicator has a value and a source:
- **Verified:** a document was read.
- **Uploaded, not yet reviewed:** a document is on file but has not been read.
- **Self-reported:** only the claimant's answer supports it.
- **Missing:** nothing supports it.
- **Needs HIPAA authorization:** the content exists in records but cannot be shown yet.

The labels come from PR B's `PROVENANCE_LABELS`.

| Indicator | Comes from |
|---|---|
| Time to first care | Dated visits; otherwise the intake's first-care timing answer |
| Treatment span | Dated visits |
| Gaps in treatment | Gaps longer than 45 days, the threshold used by `treatment-chronology.ts` |
| Injury classification | `calculateSeverity`, with the value it is priced at when an uncorroborated imaging-dependent diagnosis is valued lower |
| Diagnosis | PR B diagnosis provenance |
| Prior / unrelated conditions | Unrelated codes in records; otherwise the intake's prior-injury answer |
| Medical records | PR B provenance (presence only) |
| Imaging | Advanced-imaging codes or an imaging bill; otherwise a reported imaging visit |
| Medical expenses | Reported and documented amounts, stated separately |
| Lost wages | Reported and documented amounts, stated separately |
| Surgery | A surgery code in records; otherwise the claimant's surgery-status answer |
| Recovery status | Intake answer |

An indicator is flagged for attention (amber) in these cases:
- care began more than 14 days after the incident;
- treatment has gaps;
- the claimant reported a prior injury, or records note an unrelated condition;
- a serious injury rests on the claimant's word alone;
- treatment is reported but no records are on file;
- an amount is reported with no supporting document.

On mobile the flagged items appear in the risk list in place of "Damages support may be thin".

**Where it shows:**
- **Web pre-purchase view:** a Liability tile (unchanged), then the case facts list (`CaseIndicatorList.tsx`).
- **Mobile lead detail:**
  - the Injury tile shows the classification and its source;
  - "Case facts" replaces "Severity factors".
- **Web workstream and post-acceptance views:** "Medical bills (reported or documented): $10,000–$49,999" replaces "Severity scoring: moderate".

## Privacy
- **Pre-purchase safe:**
  - no names, providers, dates, ICD/CPT codes or record text;
  - timing is relative to the incident;
  - records are described by presence, not content.
- **HIPAA:** without authorization (`buildMedicalSharingStatus`), indicators are built from the claimant's account only. This matches `sanitizeAssessmentForAttorney`.
  - Treatment from uploaded records, clinical codes and evidence-file content are excluded.
  - Record-derived facts show "Available after HIPAA authorization".
  - A documented billed amount is withheld; a reported amount is not.
- A test asserts that no code, date or documented amount appears in the withheld output.

## Left unchanged on purpose (needs a decision)
1. **Mobile "Attorney Acceptance %":** computed on the phone (`buildAcceptanceProbability`) from the severity figure, which falls back to the damages score.
   - It is an acceptance estimate, so it was out of scope here.
   - Recommendation: show the server's `underwriting.attorneyAcceptance` or remove the tile.
2. **Liability %:** still shown. Only its tooltip was reworded to say it is a model estimate. The commercial-qualification analysis (PR D) covers whether it should become the liability grade.
3. **Firm views "Severity" (`FirmNewLeadReview`, `FirmCaseDetail`, `CaseIntelligencePanel`):** show the underwriting severity tier as text, not a percentage.
   - The tier comes from the classified injury, so a self-reported fracture reads "Severe".
   - The self-reported-diagnoses review addresses this.
4. **Decision recommendation on the web pre-purchase view** ("Strong accept candidate"): still driven by `caseScore`. It is an acceptance recommendation, so it is out of scope for PR C.

## Finding: a self-reported fracture is valued as a fracture
- Only imaging-dependent diagnoses (disc injuries, radiculopathy) are valued as soft tissue when nothing corroborates them.
- A fracture named only by the claimant classifies and prices as a fracture.
- The indicator states this plainly ("Fracture · Self-reported", flagged for attention). The valuation is the subject of the self-reported-diagnoses review.

## Plaintiff Results page audit (`app/src/pages/Results.tsx`)
No changes were made in this PR. The required changes found:
1. **Self-reported amounts count as documents.**
   - `documentedMedicalCharges` and `documentedWageLoss` take `med_charges`, `estimated_*` and the underwriting total, all of which include self-reported figures.
   - `hasMedicalBills` and `hasWageLossProof` are true whenever those are above zero.
   - Effects:
     - The claimant sees "Medical bills uploaded ✓" after only choosing a bill range.
     - The prompts to upload bills or wage proof are suppressed.
     - Client-side readiness figures rise.
   - The $5,000 placeholder that `question-facts-sync.ts` writes for a bare "yes, I missed work" is enough to tick wage proof.
   - **Proposed fix:** derive both from files on file and `extracted_*`, or from PR B's `documentation.provenance`, and rename the variables.
2. **"Injury Severity" snapshot:**
   - It falls back to `viability.damages` when no severity score exists. It should show "Not scored yet" instead.
   - The medical tab shows a "Severity score N / 100" figure. The same objection applies as on attorney surfaces.
   - **Proposed:** show the injury classification and its source.
3. **Client-side acceptance estimate:** `Results.tsx` has its own copy of the acceptance formula, also fed by the severity percentage. It should follow whatever is decided for mobile.
4. **Terminology:** "confirmed" on the Results page refers to the claimant confirming their own medical story, not to verification. That is accurate and needs no change.

## Tests
- The quality-route test now also asserts that `indicators` is returned.
- Web and mobile guide parity tests pass, and the docs guide was regenerated with `guides:export`.
- `api/src/lib/case-indicators.test.ts` (6 tests) covers:
  - intake-only facts;
  - record-backed facts with reported and documented amounts;
  - claimant-entered dates treated as self-reported;
  - HIPAA withholding;
  - a self-reported fracture;
  - an uncorroborated disc herniation.
- Type checks: API, web and mobile.
