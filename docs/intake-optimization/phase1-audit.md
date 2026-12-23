# Plaintiff intake optimization: Phase 1 audit

Status: analysis only. No code, schema, valuation or eligibility change is proposed for
implementation until the decisions in section 8 are approved. Baseline: `main` at `72f22660`
plus draft PR #34 (`fix/screen2-applicability`, `f58a0232`).

Line references: `W:` = `app/src/pages/IntakeWizardQuick.tsx`. Others are repo-relative.

---

## 1. Current architecture

| Layer | What exists |
|---|---|
| Screens | `STEPS_V2` = `injury_type` (Screen 1), `injury_severity` (Screen 2), `consent` (Screen 3) (W:797-801). Older step keys are folded in by `V2_MERGED_INTO` / `LEGACY_STEP_MAP`. The legacy `case_details` renderer (W:5358+) is unreachable. |
| Progress | "Step N of 3" plus a percentage from `stepFieldFraction`, which counts optional fields (W:1429-1475). |
| Draft / resume | localStorage `intake_quick_draft_v2` (debounced 400 ms). A server `IntakeLead` is created once contact exists (`buildLeadSnapshot`, `syncLead`) and is resumable by `?lead=`. Consents reset on resume. |
| AI | Screen 1 narrative goes to `POST /v1/incident-extraction` (auto-fill with clear buttons). On submit, ChatGPT analysis is started by the server (`assessments.ts:272-297`) **and again** by the client (W:3151). |
| Submit | `buildAssessmentPayload` (now via `applicableIntakeAnswers`, #34) to `POST /v1/assessments`. Zod `AssessmentWrite` validates the top-level shape. `liability`, `injuries`, `treatment`, `insurance` and `intakeData` are `z.any()`. Facts are stored as one JSON text column. |
| Valuation | Two engines: `prediction.ts` (stored prediction, settlement band) and `underwriting-engine.ts` (preview + documentation score). `case-recalculation.ts` merges documented bills and wages later. |
| Routing | No marketplace pool. A case reaches attorneys only after the claimant runs `submit-for-review` (OTP, duplicate check, share consent), then `runPreRoutingGate`, then `Introduction` offers to ranked attorneys. Accept requires the paid routing fee. |
| Attorney lead view | `GET /attorney-dashboard/leads/:id`, `case-routing/introductions/:id/summary`, `PreAcceptanceView.tsx`. De-identified by `deidentifyAssessmentForOffer` until status is `contacted`/`consulted`/`retained`. "Intelligent Lead" is not a named module. |
| Demands | Self-help (`self-help-demand.ts`), attorney letter and Super Demand (`demand-letter.ts`, `super-demand.ts`). |

---

## 2. Open PRs that overlap this work

| PR | Scope | Status vs `main` | Relationship |
|---|---|---|---|
| #34 Screen 2 applicability | Client-side sanitizer, region pruning, 18 tests | Clean | Foundation for this work. Gaps listed in section 6. |
| #32 Valuation: intake answers aren't records | Documentation score stops crediting self-report | Clean, 6 behind | Prerequisite for estimated vs documented separation. |
| #31 Attorney letter / Super Demand facts | No severity-as-injury, no model chronology, estimate not "incurred" | Clean, 5 behind | Fixes the "sustained moderate" output. Does not fix the intake field mapping. **Conflicts with #20** in `demand-letter.ts`. |
| #30 Attorney calendar dates | Nov 2 shown as Nov 1 on attorney screens | Clean | Covers web. `case-intelligence.ts:776` (server) is still open. |
| #29 Guest read access | Contact out of id-only reads, AI analysis access | Clean | Related to the pre-purchase leak (P0-1), different path. |
| #25 SOL curated authority outside CA | Stacked on merged #24 | Clean | Deadline display only. |
| #20 Super Demand quality | Large (+1,679) | **Conflicts with `main`** (17 behind) and with #31 | Must be rebased. Merge order needs a decision. |
| #21 Case Command Center | Attorney overview | **Conflicts with `main`** | Outside intake (feature freeze). Not touched. |

Proposed merge order: #29, #30, #32, #31, #34, then this work on top. #20 is rebased after #31.

---

## 3. Question applicability matrix

### Legend

**Downstream:**
- V = valuation (`prediction.ts` / `underwriting-engine.ts`)
- L = liability scoring
- T = taxonomy / case type / matching
- R = pre-routing gate
- S = filing deadline
- M = medical profile
- D = demands (self-help / attorney / Super)
- N = composite `incident.narrative` and LLM analysis
- A = attorney lead view

**Need A / Need C:** is the answer needed for an assessment (A), and for a marketplace-ready lead (C)?
- Y = required
- R = needed, but an "unknown" answer is acceptable
- O = optional

**Source:** all intake answers are plaintiff-reported. "AI" means it can be pre-filled by narrative extraction; the filled value is still plaintiff-reported once accepted.

**Inapplicable:** what happens to the answer when it stops applying.
- `#34` = excluded by PR #34 (client only)
- `kept` = still sent
- `n/a` = always applicable

### 3.1 Screen 1 today

| Question | Field (persisted path) | Now / proposed | Types | Visible when | Req now | Need A / C | Downstream | Unknown option | Inapplicable |
|---|---|---|---|---|---|---|---|---|---|
| Incident type | `injuryType` → `claimType`, `caseTaxonomy` | S1 / S1 | all | always | Y | Y / Y | V L T R S D N A | "Other" tile | n/a |
| Subtype | `incidentSubtype` → `intakeData`, `caseSubtype` (vehicle, NH, WD only) | S1 / S1 | all but other | panel open | Y if the type has subtypes | Y / Y | T N | none ("not sure" supported, never defined) | `kept` on type change? (cleared by subtype panel) |
| Other description | `otherInjuryDescription` | S1 / S1 | other | type = other | Y (other) | Y / Y | N | n/a | **`kept` when type changes** |
| Incident date (exact + shortcuts) | `customDate`, `incidentDate` → `incident.date` | S1 / S1 | all | always | Y | Y / Y | S V D A | **none; shortcuts become exact dates** | n/a |
| Approximate month/year | `incidentDatePreset='month_year'`, `incidentDateApproximate` | — (no UI) / S1 | all | never rendered | — | R / R | S | — | — |
| ZIP | `venue.zip` → `intakeData.incidentZip` | S1 / S1 | all | location panel | N (5 digits) | O / R | T A | — | not cleared when the state changes |
| State | `venue.state` → `venueState` | S1 / S1 | all | manual or ZIP | Y | Y / Y | S R T V | none | n/a |
| County | `venue.county` → `venueCounty` | S1 / S1 | all | manual or ZIP | Y | Y / Y | R T V | none | n/a |
| City | `venue.city`, only inside the `incident.location` string | S1 / S1 | all | manual | N | O / O | D (printed as the incident location) | — | n/a |
| Detected-location banner | IP geolocation (claimant's current location) | S1 / S1 | all | detected and not accepted | — | — | — | "Change" | — |
| Email | `contact.email` → `intakeData.contact`, `plaintiffContext` | S1 / **S3** (keep the S1 save-and-resume opt-in) | all | always | optional | O / Y (verified) | R A (**not de-identified**, P0-1) | — | n/a |
| Phone | `contact.phone` | S1 / **S3** | all | always | optional | O / Y (verified) | R A (P0-1) | — | n/a |
| Contact method radio | component state only | S1 / S3 | all | always | — | O / O | **not persisted** | — | — |
| Who was injured | `injuredParty` (self / child / dependent / deceased) | S1 optional / **S1 core** | all | optional accordion | N (defaults to self) | Y / Y | S (minor), #34 (deceased) | none | n/a |
| Narrative | `narrative` → `intakeData.narrative`; composite → `incident.narrative` | S1 optional / **S1 core, may be skipped** | all | optional accordion | N | O / Y (or equivalent facts) | N V(regex) T D A (**raw text not scrubbed**, P0-1) | — | n/a |
| AI auto-fill | date, venue, severity, care, timing, EMS, bodyParts, crashType, faultParty, police, witnesses, photos | S1 / S1 confirm card | all | narrative ≥40 chars | — | — | as target fields | clear per item | **clearing `faultParty` leaves `faultBelief`** |

### 3.2 Screen 2 today: required core

| Question | Field | Now / proposed | Req | Need A / C | Downstream | Unknown | Notes |
|---|---|---|---|---|---|---|---|
| Severity | `injurySeverity` → **`injuries[0].description`** | S2 / S2 core | Y | Y / Y | V (floor 0.5–2.5) D (**"sustained moderate"**) | "Not sure yet" | Wrong field mapping (P0-5). Not stored in `intakeData`. |
| First care | `medicalTreatment[]` → `treatment[]`, `initialCare.facility` | S2 / S2 core | Y | Y / Y | V M D | **no "not sure"** | Does not set severity (correct). |
| Medical bills range | `insuranceCoverage.medicalBillRange` → `damages.med_charges` (point value) | S2 / S2 core | Y | Y / R | V D A | "Not sure" (V imputes by severity) | The range becomes a point value with inconsistent anchors. |
| Exact bills | `medicalBillExact` | S2 / S2 | N | O / O | V | — | `#34`; the $120k leak is fixed client-side only. |
| Fault | `casePosture.faultBelief` → `liability.*`, `comparativeNegligence` 0.15/0.35 | S2 / **S1** | Y | Y / Y | L V A | "Not sure" (**no "mostly me" option**, yet the payload tests for it) | |
| Attorney status | `casePosture.attorneyStatus` → `plaintiffContext` (**stripped by Zod**) | S2 / **S3** | Y | Y / Y | R (`hired` = manual review) | **no "not sure" / "previously"** | `representationStage` is always undefined. |

### 3.3 Screen 2 today: incident questions (optional, rendered in Screen 2)

Proposed: liability-relevant ones move to **Screen 1**. Evidence goes to an S1 "Evidence" section.

| Type | Questions (field in `branch`) | Proposed | Need A / C | Downstream | Unknown | Inapplicable |
|---|---|---|---|---|---|---|
| Vehicle | `crashType`; `propertyDamage`, then `propertyDamageCostRange`, `rentalCostRange`; evidence checklist (`policeReport`, `ticketIssued`, `witnesses`, `photosVideo`, `videoEvidence`, `redLightViolation`, `duiOtherDriver`); `defendantType` (incl. government) | S1 liability + S1 evidence. Damage stays in S1 liability per spec. | crash/defendant R / R; damage O / R | L V T S (government) A | crash/defendant yes; damage no; checklist has no "none/not sure" | `#34` (repair/rental). Subtype vs crash/defendant **never reconciled** |
| Slip / fall | `hazardType`; `employeesKnew`, `warningSigns`, `hazardDuration`; `incidentReport`, `slipPhotos` | S1 | R / R | L T A | hazard yes; checkboxes no | branch cleared on type change |
| Workplace | `workplaceCause`; `reportedToEmployer`, `wcClaimFiled`; `thirdParty` | S1 | R / R (a third party drives PI viability) | L T A | thirdParty has no "not sure" | same |
| Med-mal | `providerType`; `anotherDoctorConfirmed` (+ module: harm, systems, what happened) | S1 (module stays at the top of S2 or moves to S1) | R / R | L T A | provider has no "not sure" | `#34` (module) |
| Dog bite | `dogOwned`, `priorAggression` (+ module: bite findings) | S1 | R / R | L T A | yes | `#34` (module) |
| Product | malfunction, recalled; has product / packaging / receipt / photos | S1 | R / R | L T A | no | same |
| Assault | `priorIncidents`; security present / cameras / lighting; police called / arrested | S1 | R / R | L T A | partial | same |
| Nursing home | `nhReported`, `nhStillResident`, `nhPriorComplaints` | S1 | R / R | L T A | yes | same |
| Other | `whoCaused`, `otherPhotos` | S1 | R / R | L T A | yes | same |
| Toxic, wrongful death | none in branch (modules only) | — | — | — | — | — |
| **Public entity (non-vehicle)** | **does not exist** | **S1 (new use of the existing `defendantType` value)** | R / Y | S (short notice deadlines) R | must allow unknown | — |

### 3.4 Screen 2 today: optional injury, care and money

| Question | Field | Proposed section | Visible when | Need A / C | Downstream | Unknown | Inapplicable |
|---|---|---|---|---|---|---|---|
| EMS | `emsResponded` | Core: initial care | living claimant | O / O | M | **no** | `#34` (deceased) |
| Care timing | `initialCareTiming` | **Core** | care received | R / R | M D | yes | `#34` |
| Body regions | `injuryDetails.bodyParts` → `injuries[0].bodyParts` | **Core** (with "No physical injury" / "Not sure") | always (incl. deceased) | Y / Y | V (**$6k each, ≤$35k**; +0.25 each severity; +0.6 head/neck/back) M A | **none** | `#34` prunes cards |
| Other body part text | `bodyPartsOther` | Core | other selected | O | A | — | `#34` |
| Region cards (side, symptoms, findings, treatment, overlays) | `regionDetail[region]` → derived `diagnoses`, `imaging`, `treatment[]`, concussion / shoulder / back findings | A. Symptoms & diagnoses; B. Treatment | region selected, living | O / R | V M D | overlays have no "not sure" | `#34` |
| Diagnoses (generic) | `diagnoses` → `injuries[0].diagnoses`, `fracture`, `tbi` (**flags unread by V**) | A | no body-map region; care or answered | O / R | V(text) M D | none | `#34` |
| Symptoms (generic) | `currentSymptoms` | A | no region; living | O / O | M | none | `#34` |
| Recovery | `recoveryStatus` | **Core** | living | R / R | M | "too early" | `#34` (deceased) |
| Still treating | `treatmentStatus` | **Core** | living | R / R | M | yes | `#34` |
| Daily life | `lifestyleImpact`, `lifestyleOther`, `lifeImpactDetail` | D. Daily life | living | O / O | V (+0.6) M A | **no "no limitations"** | `#34` |
| Future treatment | `futureTreatment` → `treatment[]` (**including none / not_sure**) | B (behind a "recommended? Y/N/NS" gate) | living, not fully recovered unless answered | O / R | V M D | "not sure" **not exclusive** | `#34` |
| Future-care cost | `futureMedicalRange` → `damages.future_medical` (**read by neither V engine at intake**; `prediction.ts:664` reads `estimated_future_med_charges`) | B | real future treatment | O / O | V (broken) D | yes | `#34` |
| Injections | `procedures` | B | injection signal **or already answered** | O | V (+0.9) | — | **not sanitized by #34** |
| Surgery status | `surgeryStatus` | B | surgery signal or answered | O | V (+1.2/+1.6) | "not discussed" | **not sanitized by #34** |
| Case-type modules | `caseTypeDetail` (toxic, med-mal, WD, dog bite) | Toxic / med-mal / WD: S1 or top of S2; dog bite: A | type match | O / R | M T | yes/no fields have no "not sure" | `#34` |
| Missed work | `casePosture.missedWork` | C. Lost income (behind "affected work? Y/N/NA/NS") | always | O / R | V | **no "not sure"** | n/a |
| Lost income | `lostWagesRange` / `Estimate` → `damages.wage_loss` | C | missed work (**shown for "retired", then discarded**) | O / O | V D | no | `#34` |
| Out-of-pocket | `outOfPocketRange` → `estimated_out_of_pocket` | C. Other expenses | always | O / O | V (**added to medical, overlap risk**) | "none" | n/a |
| Accepted settlement | `casePosture.acceptedSettlement` → `plaintiffContext` (**stripped**) | **S3** | always | Y / Y | **nothing reads it** | yes | `#34` (amount) |

### 3.5 Screen 3 today

| Item | Field | Need A / C | Notes |
|---|---|---|---|
| Incident, injury and financial cards with Edit | — | — | No story, injured party, subtype, contact or deadline shown. Date shown as raw ISO. Large dead review logic (W:6956-7092). |
| ToS + Privacy (one checkbox) | `consents.tos`, `.privacy` | Y / Y | Boolean only; no version, hash or Consent row. |
| AI use | `consents.ml_use` | Y / Y | Collected **after** Screen 1 AI extraction already ran. |
| Attorney sharing | `Consent` `attorney_share` (versioned) | — / Y | Correctly separate; collected at `submit-for-review`, not at assessment. |
| HIPAA | `consents.hipaa` | O / O | Collected at upload, versioned. |
| Platform "not a law firm" acknowledgement | `platformDisclosureAckAt` | — / Y | Server supports it; **wizard never sends it.** |

### 3.6 Defined but never asked (unused existing questions)

- **`insuranceCoverage`:** `healthCoverage`, `otherPartyInsured`, `coverageTypes`, `medicarePlanType`,
  `healthInsurancePaid`, `billPaymentSources`, `accidentExpenses`, `defendantCoverageLimits`,
  `billsComplete`, `umUimCoverage`, `pipCoverage`, `medPayCoverage`, `plaintiffAutoCarrier`.
  The helpers and option metadata still exist (W:3484-3538, 4001-4023). They are always sent empty or false.
- **`casePosture`:** `comparativeFault`, `settlementOfferStatus`, `settlementOffer`, `insuranceContact`,
  `financialHardship`, `secondOpinionInterest`, `deadlineWarning`, `autoInsuranceStatus`, `attorneyName`.
- **`injuryDetails`:** `priorInjury`, `bodyPartSeverity`, `recoveryPercent`, `symptomFrequency`, `symptomTrend`,
  `biggestImpact`.
- **Regions:** `vision` and `hearing` are never offered by the picker.

Reuse candidates for section 5.11 (insurance): `otherPartyInsured`, `umUimCoverage`, `pipCoverage`,
`medPayCoverage`, `healthCoverage`, `plaintiffAutoCarrier`. The prior-settlement offer status reuses
`settlementOfferStatus` / `settlementOffer`, which `prediction.ts` already reads as an offer anchor once it
survives validation.

### 3.7 Question density

For a vehicle case, with the claimant as the injured party:
- **Today:** 5 required plus 16 optional prompts. That rises to 33 with all follow-ups open, 65 with all 8 regions selected, and up to 89 with every "Other" box opened.
- **Proposed:** Screen 2 core is 6 questions. The rest move to 5 independent sections, and the liability and evidence questions move to Screen 1.

---

## 4. Question to business requirement

| Attorney underwriting need | Intake source today | Gap |
|---|---|---|
| What happened | narrative (optional), type / subtype, branch | Narrative optional and buried. Composite `incident.narrative` embeds raw ids (`crashType: rear_end`). |
| Who is responsible | `faultBelief`, `defendantType` (vehicle), `whoCaused` (other), branch | No responsible-party question for premises, workplace or product beyond checklists. No public entity outside vehicle. No "mostly me". |
| Who was injured | `injuredParty` | Optional. No minor DOB, guardian / representative, relationship or date of death outside the WD module. WD type is not linked to deceased. |
| Injuries and severity | severity, body regions, cards | Severity mis-mapped. Regions optional but heavily weighted in value. |
| Treatment | first care, timing, cards, future | "None" / "not sure" counted as treatment. Multi-counted imaging and surgery. |
| Economic damages | bill range, exact, wages, out-of-pocket, property | Ranges become points. Estimated and documented blended by `max()`. Future medical dropped. |
| Insurance | **nothing asked** | All coverage fields unused. |
| Evidence available / missing | vehicle, premises and product checklists | No evidence states (reported / requested / uploaded / reviewed / verified). No "none / not sure". |
| Value | prediction + preview | Two engines disagree (property damage, future medical). |
| Weaknesses | — | Conflicts (severity vs care, recovery vs treating) are not detected. |
| Deadline status | deadline engine (labelled provisional) | Approximate date not representable. Minor DOB stripped. Public entity is vehicle only. |
| Contactability | optional email / phone; OTP at submit | OTP can be disabled by env. The gate does not require contact. |
| Representation / settlement | `attorneyStatus`, `acceptedSettlement` | Both stripped by server validation. Settlement never checked. |

---

## 5. Assessment-ready vs marketplace-ready

None of states A, B or C exists today as an explicit status. `Assessment.status = COMPLETED` only means a
prediction was written. The existing pieces to reuse are `runPreRoutingGate`, `LeadSubmission.lifecycleState`,
`CaseAssistance.status`, the submit OTP, `Consent` `attorney_share` and `findRecentSubmittedCaseForContact`.

Blocker types:
- **Block** = genuine eligibility blocker
- **Review** = human review
- **Evidence** = missing evidence (never blocks)
- **Confidence** = reduces confidence only

| Item | A: assessment | C: marketplace | Enforced today | Proposed handling |
|---|---|---|---|---|
| Incident type | Y | Y | client + Zod enum | — |
| Narrative or equivalent facts | N | Y | gate `requireNarrative` = false | Review if both are missing |
| Jurisdiction (state, county) | Y | Y | client; server allows `""` | Block if missing; Review if unsupported (existing) |
| Incident date + deadline status | Y (approximate OK) | Y | string only | Review if approximate, expired or near expiry (existing) |
| Liability circumstances / fault | Y (unknown OK) | Y (unknown OK) | client | Confidence |
| Potential defendant | N | Y (unknown → Review) | — | Review |
| Injury information | Y | Y | severity required | Confidence |
| Treatment status | Y | Y (none yet is OK) | client | Confidence |
| Damages + uncertainty | Y (range or unknown) | Y | client | Confidence |
| Insurance | N | N (unknown OK) | not asked | Confidence |
| Evidence availability | N | R | — | Evidence |
| Representation | Y | Y | gate: `hired` → manual review | Block if represented (after confirmation); Review if previously represented or not sure |
| Prior settlement / release | Y | Y | **never checked** | Block if a release is signed; Review if accepted or not sure |
| Verified contact | N | Y | OTP at submit (env-toggle) | Block |
| Plaintiff wants an attorney | N | Y | implied by clicking Send | Block |
| Attorney-sharing consent | N | Y | gate checks `Consent` | Block (existing) |

Gaps:
1. Self-submit routes immediately. There is no "qualification in progress" step. Specialist `CaseAssistance` covers only part of it.
2. Accept sets `status: contacted` before any contact, so purchase and contact can't be told apart.
3. The fee is held at $1 (`matching-rules-config.ts:53`, overriding the $75,000-cent commercial value). Flagged, not changed.

---

## 6. Findings

### P0: data integrity, privacy and correctness

1. **Pre-purchase contact and narrative exposure (likely, needs a live reproduction).**
   - `deidentifyAssessmentForOffer` scrubs `plaintiffContext` and `incident.narrative`, but not `facts.intakeData.contact.{email,phone}`, the raw `intakeData.narrative`, `incidentZip` or `incident.location`.
   - `plaintiffContextFromIntake` copies the contact without removing it from `intakeData`.
   - `sanitizeAssessmentForAttorney` spreads `facts` through unchanged.
   - Files: `api/src/lib/offer-deidentify.ts:31-66`, `claimant-contact.ts:347`, `attorney-dashboard.ts:2531-2543`.
2. **Settled and represented cases aren't screened properly.**
   - Zod `PlaintiffContext` strips `attorneyStatus`, `representationStage`, `acceptedSettlement` and `settlementOffer*` (`validators.ts:98-102`).
   - No API code reads `acceptedSettlement`, so a settled claimant is routed as normal.
   - The `settlementOffer` anchor in `prediction.ts` is dead.
3. **Future medical is ignored by the stored valuation.** The intake sends `damages.future_medical`; `prediction.ts:664` reads only `estimated_future_med_charges`.
4. **No server-side applicability or consistency enforcement.**
   - PR #34 is client-only. A direct API call can still send, for example, property damage on a dog bite, `med_charges: 40000` with `under_2500`, deceased plus future surgery, negative dollars, an arbitrary `comparativeNegligence`, or `med_charges_source: 'documented'` with nothing uploaded.
   - `POST /:id/damage-estimates` accepts optional auth, so anyone with the id can write `med_charges` on a guest case.
5. **Severity stored as the injury** (`injuries[0].description = injurySeverity`, W:2898). It produces "our client sustained moderate" in the attorney letter and Super Demand. #31 fixes the output; the mapping itself remains.
6. **Estimated and documented money are blended.**
   - Medical: the intake sends `max(estimate, browserOCR)` labelled `partially_documented`; recalculation does the same.
   - Wages: `max(intake, extracted)` with no source label, and the browser pay-stub figure becomes a permanent floor because `intake_wage_loss` is never sent.
   - Documentation score: credits self-report (+25 records for any injury, +20 bills, +10 wages). #32 fixes part of this.
7. **"None yet" and "not sure" future treatment are sent as treatment entries.** That makes `hasTreatment` true (same class as CP-415). MRI and surgery are also triple-counted, and surgery received is relabelled `surgery_recommended`.
8. **AI and server processing before AI consent.**
   - The narrative goes to `incident-extraction` on Screen 1, but `ml_use` consent is collected on Screen 3.
   - The lead snapshot, including the narrative, is synced to the server once contact is typed.
   - The IP and email domain go to ipapi.co, FCC and dns.google before any consent.
9. **Duplicate submissions.** There is no idempotency key or in-flight guard, so a retry after a timeout creates a second case. The ChatGPT analysis is also triggered twice per submit (a paid duplicate).
10. **Wrongful-death applicability.** The WD type does not imply deceased, so a WD case is asked about the decedent's current symptoms, recovery and future treatment. The body map is still shown for deceased claimants.

### P1: material quality

11. No approximate or unknown date. Shortcuts become exact dates, and `incidentDateApproximate` is always false.
12. Extraction resolves "yesterday" against the UTC date. `case-intelligence.ts:776` shows Nov 2 as Nov 1 on a US-timezone server (#30 covers web only).
13. Incident location in letters is the venue string (`incident.location = formatVenueLocation`). City is not structured.
14. ZIP is not cleared when the state changes. There is no ZIP / city / county consistency check.
15. Vehicle subtype, `crashType` and `defendantType` are never reconciled (for example, rideshare with trucking, or car with pedestrian).
16. A late AI extraction can write into the next incident type's branch. Clearing AI fault does not clear the required `faultBelief`.
17. No "mostly me" fault option, although the payload logic expects one.
18. Attorney question: no "previously represented" or "not sure", and `representationStage` is always undefined.
19. Public entity is captured only through the vehicle defendant type.
20. Gaps in #34: `procedures`, `surgeryStatus` and `otherInjuryDescription` are not sanitized; "not sure" in future treatment is not exclusive; "retired" shows the lost-income question.
21. Raw ids appear in `incident.narrative` (`crashType: rear_end`), which feeds valuation regex, case-type validation, LLM analysis and the lead view.
22. Letters hard-code "collision" for every claim type (`demand-letter.ts:564,740,800,1011`).
23. Intake consents are unversioned booleans. ToS and Privacy share one checkbox. SMS consent is passive text. The platform disclosure acknowledgement is never sent.
24. The duplicate-contact check tells anonymous visitors whether an email or phone has an account.
25. The initial create writes no `CaseFactChange` baseline, so audit history starts at the first edit.
26. Conflicts are not detected: severity vs care, recovery vs still treating, surgery "not discussed" vs recommended surgery.
27. The `fracture` and `tbi` booleans are unread by valuation.

### P2: hygiene

28. Range-to-point anchors are inconsistent (the top of one band, the floor of another).
29. Many questions lack "not sure": EMS, missed work, rental, overlays, module yes/no, vehicle damage, workplace third party.
30. No "no limitations" answer for daily life, and no "none" for body regions.
31. Overlapping questions: slip-and-fall head overlay "ambulance" vs EMS, region CT vs overlay CT, assault "police" twice, dog-bite module vs bite-wound card.
32. Dead code: the review screen (W:6956-7092, 2364-2418), the `case_details` renderer, the live valuation that is computed but not rendered, unreachable regions, `MISSED_WORK_WEEKS.several_weeks`.
33. `?step=evidence` shows "Step 0 of 3". The progress percentage counts optional fields.
34. Analytics: there is no third-party screen 1 / 2 event or qualification event. GTM blocking on sensitive routes depends on console configuration outside the repo. `case_type` (for example `medmal`) is sent to GTM.

---

## 7. Valuation sensitivity: confirmed mechanics (scenario runs pending, Phase 2)

Confirmed in `prediction.ts`:
- Severity score: `bodyParts.length >= 2` adds `min(1.2, n × 0.25)`; head, neck or lower back adds 0.6.
- Settlement: `bodyPartSeveritySupport = min(bodyParts × 6000, 35000)` is added inside `injurySupportedValue`. It is then multiplied by treatment credibility and procedure leverage, then by the liability, evidence, venue and other modifiers.
- Imputed medical when the bill is unknown: $3.5k / $12k / $35k / $90k by severity level.

**Risk:** a claimant who ticks 6 regions with no diagnosis, care or documents adds about $35k of pre-modifier support plus about +1.8 severity. That suggests unsupported region counts are over-weighted. The 12-scenario deterministic run (section 9 of the brief) needs only the existing engines and mocked data, with no AI calls. It is queued as the first Phase 2 task, and its results come back before any weight change.

---

## 8. Implementation plan and approval gates

**Phase 2: P0 correctness.** Code changes; no UI redesign.

| # | Work | Needs approval? |
|---|---|---|
| 2.1 | Reproduce P0-1 against a QA lead. If confirmed, de-identify `intakeData.contact`, `intakeData.narrative`, `incidentZip` and `incident.location` before purchase. Add tests. | No (security fix) |
| 2.2 | Server-side applicability: run one shared rules module on the API at create, preview and PATCH (port of `intakeApplicability`, plus `procedures` / `surgeryStatus` / `otherInjuryDescription`). Store raw answers under `intakeData.raw`; derive the active answers. | **Yes**: storage shape (additive, no migration) |
| 2.3 | Let `plaintiffContext` keep `attorneyStatus`, `acceptedSettlement` and offer fields. Gate: release signed = block; accepted or not sure = review. | **Yes**: eligibility rule |
| 2.4 | Map `future_medical` to `estimated_future_med_charges`, and stop sending none / not_sure as treatment. | **Yes**: changes valuations |
| 2.5 | Severity to its own field (`injuries[0].severity`, keep `description` for old cases, readers prefer `severity`) | **Yes**: schema (additive) |
| 2.6 | Money provenance: `reported_range`, `reported_exact`, `modeled`, `documented`, `attorney_verified` as separate fields. No `max()` blending; valuation may still use `modeled`. Builds on #32. | **Yes**: financial schema + valuation |
| 2.7 | Link wrongful death to deceased, and capture relationship / representative | No (applicability) |
| 2.8 | Public-entity question for all types (unknown allowed) | No (reuses `defendantType` value) |
| 2.9 | Idempotency key on `POST /assessments` and remove the duplicate client ChatGPT call | No |
| 2.10 | Move AI extraction behind a just-in-time AI consent on Screen 1, or defer it | **Yes**: consent design |
| 2.11 | Valuation sensitivity: 12 scenarios with a report | No (read-only); weight changes need **Yes** |
| 2.12 | Full-screen intake tests that drive the UI and assert the submitted payload; run the full API suite | No |

**Phase 3: UI (three screens), after the Phase 2 decisions.**
- Screen 1: type cards, subtype, injured party (core), date (exact / approximate / unknown), location, narrative with an extracted-facts confirmation card, liability and responsible party (moved from Screen 2, with vehicle reconciliation), evidence section.
- Screen 2: 6 core questions plus 5 independent sections (symptoms and diagnoses, treatment and future care, lost income and expenses, daily life, insurance reusing the unused fields).
- Screen 3: editable cards with provenance labels (reported / estimated / modeled / documented / verified / unknown), representation, settlement, contact (with the save-and-resume opt-in kept on Screen 1), report explanation, separated and versioned consents, one-shot submit.
- Progress indicator: step completion rather than a percentage of optional fields.

**Phase 4 / 5:** regression suites, browser QA at 375 / 390 / tablet / 1280 / 1440, before-and-after lead packages for the 5 synthetic leads, Azad review package, draft PR, GO / NO-GO.

### Decisions needed before Phase 2 code

1. Storage for raw vs active answers (2.2) and for severity (2.5). Both are additive JSON keys; no Prisma migration.
2. Money provenance fields (2.6) and whether valuation keeps using modeled amounts internally.
3. The settled / represented eligibility rule (2.3).
4. The AI-consent timing for Screen 1 extraction (2.10).
5. The merge order for #29 → #30 → #32 → #31 → #34, and whether #20 is rebased now or later.
6. Whether the $1 routing fee is intentional (pilot) or should be $750. Not changed in this work.
