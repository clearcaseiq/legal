# Plaintiff intake redesign: impact analysis (before implementation)

Status: analysis only. No code was written or changed for this document.
Baseline: `main` at `194aa4e3` (the production release). PR #34 (`fix/screen2-applicability`) is **not** on
`main`; where it matters, this is called out. PR #44 (submit idempotency) only touches submit plumbing.

Line references: `W:` = `app/src/pages/IntakeWizardQuick.tsx`. Component paths are under `app/src/`.

Target workflow (approved Phase 3 plan):
- **Screen 1 – Incident and liability**
- **Screen 2 – Injuries, treatment and damages**
- **Screen 3 – Review, contact and consent**
- then **Assessment results** and **Supporting documents**

Ground rule used throughout: every existing question is accounted for. A row marked **Move** keeps its label,
options, field path, required/optional setting and conditions exactly as today. Anything that changes behavior is
marked **Approved fix** (with the Phase 2 approval item it comes from) or **Needs approval**. Nothing is removed;
dead code is listed and left in place unless you approve its removal.

---

## 1. Existing screens

| # | Screen (step key) | Title shown | Composition today (W:7275-7337) | Required |
|---|---|---|---|---|
| 1 | `injury_type` | What happened | Incident type + subtype; date; location + filing deadline; contact (save progress, optional); collapsed "Tell us more" (who was injured, story + AI extraction) | 3 (type+subtype, date, state+county) |
| 2 | `injury_severity` | Your injuries & costs | Severity; first care; medical bills; fault; attorney. Collapsed "Improve your estimate": incident questions per type, EMS + care timing, case-type modules, body map + region cards, diagnoses/symptoms/recovery/daily life/future care, work and expenses, accepted settlement | 5 |
| 3 | `consent` | Review & get your report | Completion banner; 3 summary cards with Edit; ToS+Privacy checkbox; AI checkbox; submit | 2 checkboxes (3 consents) |
| – | `evidence` (deep link only) | Documents | Reachable only via `?step=evidence&assessment=<id>` (documents mode, W:1090-1112). Not on any of the 3 screens. | – |
| – | Retired step keys | – | `when`, `narrative`, `case_details`, `injury_details`, `financial_impact`, `legal_status`, `where`, `contact`, `medical_treatment`, `branch_7..10`, `review` are remapped to the 3 screens for old drafts and links (W:806-839) | – |

Not rendered anywhere today, but present in code:
- Valuation preview (`previewAssessmentValuation`): client function and API exist; the wizard never calls it.
- Month/year approximate date: validation, deadline and i18n support exist; no control ever sets it (W:2760, 7387).
- The legacy `case_details` renderer (W:5386-6076), the `legal_status` renderer, the review "snapshot" bar and
  most of the review screen's computed panels (readiness ring, case strength, plan; W:6982-7118).
- Platform "not a law firm" acknowledgement: the API records it (`platformDisclosureAckAt`), the wizard never sends it.

---

## 2. Question mapping (every existing question)

Abbreviations: **Req** required, **Opt** optional, **Ctrl** control (no answer stored), **Disp** display only.
"#34" = handled by the PR #34 client sanitizer (not yet merged).

### 2.1 Screen 1 today

| Existing screen | Existing question | Required/Optional | Conditional logic | Proposed screen | Component | Change required |
|---|---|---|---|---|---|---|
| 1 What happened | What type of incident caused your injury? (`injuryType`; 11 tiles) | Req | Always. Wording varies by injured party (`__child`, `__dependent`, `__deceased`). Choosing a type resets subtype and all incident-specific answers (`branch`) | 1 | Inline tile buttons W:4323 | None (Move) |
| 1 | Incident subtype (`incidentSubtype`; options per type, section 3) | Req when the type has subtypes (10 of 11) | Panel opens after type pick; auto-closes 400 ms after a choice | 1 | `renderSubtypePicker` W:4186 | None. Note: no "Not sure" chip; an unused `subtype_vehicle_notSure` label exists. Adding it = **Needs approval** |
| 1 | Briefly describe your injury (`otherInjuryDescription`) | Req for `other` | Type = other | 1 | Inline textarea W:4276 | **Approved fix** (item 2, extend #34 to Other descriptions): today the text survives a type change and is still submitted |
| 1 | Choose another incident | Ctrl | Panel open | 1 | Inline button W:4262 | None |
| 1 | When did the incident happen? exact date (`incidentDate`, `incidentDatePreset='custom'`) | Req | Always; future and pre-1900 dates rejected | 1 | Inline date input W:4482 | None |
| 1 | Date shortcuts: Today / Last week / Last month / Last year | Req (same field) | Always; each becomes an exact date | 1 | Inline buttons W:4540 | None. Audit P1-11 (shortcuts store a guess as an exact date) is **Needs approval** |
| 1 | Approximate month/year (`incidentDatePreset='month_year'`) | — (never rendered) | No control sets it | 1 | Missing control; logic at W:2760, 7387 | **Needs approval**: restore it, plus an "I don't know the date" option. Deadline engine already accepts an approximate flag; legal review of how approximate dates affect deadlines required |
| 1 | We detected your location: Use / Change | Ctrl | Shown when IP geolocation found a US location and no state chosen; calls `ipapi.co`, then `geo.fcc.gov` | 1 | Inline banner W:4570 | **Approved investigation** (item 6, pre-consent external processing). Keeping the banner before any consent is a decision: **Needs approval** |
| 1 | ZIP code (`venue.zip`) | Opt (fills required state/county) | Hidden while the banner is shown; 5 digits triggers ZIP lookup | 1 | Inline input W:4605 | None. Known gap: ZIP not cleared when state is changed manually (audit P1-14): **Needs approval** |
| 1 | Which county? (ZIP crosses counties) (`venue.county`) | Satisfies required county | ZIP resolved to >1 county | 1 | Inline buttons W:4635 | None |
| 1 | Change / Don't know the ZIP? | Ctrl | ZIP resolved / no ZIP | 1 | Inline links W:4621-4630 | None |
| 1 | State (`venue.state`) | Req | Manual entry shown | 1 | Inline select W:4663 | None |
| 1 | County (`venue.county`) | Req | Manual entry; select or text depending on state data | 1 | Inline select/input W:4683 | None |
| 1 | City (optional) (`venue.city`) | Opt | Manual entry | 1 | Inline input W:4694 | None |
| 1 | Estimated filing deadline | Disp | Date + state known | 1 | Inline + `LegalVerificationNotice` W:4708 | None |
| 1 | How can we reach you? Email (`contact.email`) | Opt (format and deliverability checked) | Always; on blur creates/updates the intake lead (Turnstile on first save); DNS check via `dns.google` | 1 (save-progress opt-in) **and** 3 (contact for the report and attorneys) | `renderSaveProgress` W:3709 | **Move/duplicate per approved plan**: keep the Screen 1 save-and-resume opt-in; Screen 3 shows and confirms contact. Contact stays optional for an assessment; required only for marketplace eligibility (item 5). The lead snapshot sync before AI consent is under the approved item 6 investigation |
| 1 | Did you mean …? (email typo) | Ctrl | Likely domain typo | 1 and 3 | Inline button W:3773 | None |
| 1 | Phone (`contact.phone`) | Opt (validated) | Always; adds SMS consent to the lead | 1 and 3 | `renderSaveProgress` W:3738 | Same as Email |
| 1 | Captcha | Ctrl | First lead save with Turnstile configured | 1 | `TurnstileWidget` W:3808 | None |
| 1 | You may already have an account (dialog) | Ctrl | Email or phone matches an account at Next | 1 | Portal dialog W:7839 | None in the redesign. Account-existence disclosure (audit P1-24) is a separate open security review |
| 1 | This happened to (`injuredParty`: myself / my child / someone I care for / someone who passed away) | Opt (default myself) | Inside the collapsed "Tell us more" section | 1 | Inline select W:4757 | **Needs approval**: show it outside the collapsed section (still optional, still defaults to myself). **Approved fix** (item 8): wrongful-death type confirms the person is deceased and asks the relationship |
| 1 | Briefly describe what happened (`narrative`, 1000 chars) | Opt | Inside "Tell us more"; placeholder and hint chips vary by type | 1 | Inline textarea W:4782 | **Approved fix** (item 6): just-in-time AI consent before extraction runs; typing a story without consent stays possible |
| 1 | AI: Reading your description… / error + Try again | Ctrl | Story ≥ 40 chars | 1 | Inline W:4819 | Gated by the AI consent above (item 6) |
| 1 | AI: Filled in from your description (panel + dismiss) | Ctrl | Extraction filled any empty field | 1 | Inline W:4836 | **Approved plan**: becomes the "extracted facts" confirmation card (Phase 3 plan) |
| 1 | AI: Clear buttons (date, location, severity, first care, care timing, ambulance, injured areas, crash type, likely at fault, police report, witnesses, photos) | Ctrl | Each filled item | 1 | Inline W:4857 | **Approved fix** (audit P1-16 under item 2): clearing "likely at fault" must also clear the fault answer; clearing location leaves ZIP/city behind (**Needs approval**) |

### 2.2 Screen 2 today: required part

| Existing screen | Existing question | Required/Optional | Conditional logic | Proposed screen | Component | Change required |
|---|---|---|---|---|---|---|
| 2 Injuries & costs | How serious are your injuries so far? (`injurySeverity`: minor / moderate / serious / surgery / not sure yet) | Req | Always; wording varies by injured party | 2 | `ChoiceTile` W:5109 | UI none. **Approved fix** (item 3): stored in its own field instead of `injuries[0].description` |
| 2 | Where did you first receive care? (`medicalTreatment`: ER / urgent care / primary care / other / no treatment yet) | Req | Always; deceased wording "Died at the scene / no treatment" | 2 | `ChoiceTile` W:4910 | None. Deceased helper text says "select all" but only one can be chosen (copy fix: **Needs approval**). No "Not sure" (**Needs approval**) |
| 2 | Medical bills so far (`medicalBillRange`: <2.5k / 2.5-10k / 10-50k / >50k / not sure) | Req | Always | 2 | `ChoiceTile` W:6832 | UI none. **Approved fix** (item 4): kept as plaintiff-reported range, never shown as incurred |
| 2 | Approximate total, if you know it (`medicalBillExact`) | Opt | Range = over $50k | 2 | Inline input W:6850 | **Approved fix** (items 2, 4): dropped server-side when the range changes; labelled plaintiff-reported exact |
| 2 | Who was mostly at fault? (`faultBelief`: other party (label varies by type) / shared / not sure) | Req | Always; also writes `branch.faultParty` | **1** | `ChoiceTile` W:4078 (`renderInsuranceStatus('fault')`) | **Move** (approved Phase 3 plan: liability on Screen 1). Stays required, so Screen 1 goes from 3 to 4 required. No "mostly me" option although the payload handles one (**Needs approval**) |
| 2 | Do you currently have an attorney? (`attorneyStatus`: yes / no) | Req | Always; "yes" routes to manual review today | **3** | `ChoiceTile` W:4052 (`renderInsuranceStatus('attorney')`) | **Move** (approved plan). **Approved fix** (item 5): add "previously represented" and "not sure", keep the answer server-side (today it is stripped). Eligibility rules go to attorney review first |

### 2.3 Screen 2 today: optional "Improve your estimate" — incident questions by type (`renderIncidentDetails`, W:3831)

All are optional single-selects or checkboxes stored under `branch`, reset when the incident type changes.

| Existing screen | Existing question | Required/Optional | Conditional logic | Proposed screen | Component | Change required |
|---|---|---|---|---|---|---|
| 2 (optional) | Which best describes the crash? (`crashType`) | Opt | Vehicle; AI can prefill | 1 (liability) | `ChoiceTile` W:3859 | **Move**. Reconciling it with subtype and other-driver type (audit P1-15) is **Needs approval** |
| 2 (optional) | How severe was the vehicle damage? (`propertyDamage`) | Opt | Vehicle, not pedestrian (kept if already answered) | 2 (damages) | `ChoiceTile` W:3860 | **Move**. The audit placed it on Screen 1; your current spec puts damages on Screen 2. **Needs approval** on which |
| 2 (optional) | Approximate repair or replacement cost? (`propertyDamageCostRange`) | Opt | Vehicle damage answered | 2 (damages) | `ChoiceTile` W:3867 | **Move** + **Approved fix** (item 4 provenance) |
| 2 (optional) | Rental car or transportation costs? (`rentalCostRange`) | Opt | Vehicle damage answered | 2 (damages) | `ChoiceTile` W:3871 | **Move** + item 4 provenance |
| 2 (optional) | Liability evidence: police report, ticket issued, witnesses, photos/video, video evidence, red-light violation, other driver DUI | Opt | Vehicle; 3 of them AI-prefillable | 1 (evidence) | `ChoiceTile` checkboxes W:3876 | **Move**. No "none / not sure" (audit P2-29): **Needs approval** |
| 2 (optional) | Who was driving the other vehicle? (`defendantType`: private / rideshare / delivery / trucking / company / government / not sure) | Opt | Vehicle. Feeds filing deadline (government) | 1 (liability) | `ChoiceTile` W:3885 | **Move**. **Approved fix** (item 8): a public-entity question for all other types, unknown allowed; deadline-logic change goes to attorney review |
| 2 (optional) | Workplace: What happened? (`workplaceCause`) | Opt | Workplace | 1 | `ChoiceTile` W:3890 | **Move** |
| 2 (optional) | Workplace: Reporting & work status (reported to employer; workers' comp claim filed) | Opt | Workplace | 1 | `ChoiceTile` W:3891 | **Move** |
| 2 (optional) | Workplace: Was a third party involved? (`thirdParty`) | Opt | Workplace | 1 | `ChoiceTile` W:3895 | **Move**. No "not sure" (**Needs approval**) |
| 2 (optional) | Slip/fall: What caused the fall? (`hazardType`) | Opt | Slip/fall | 1 | `ChoiceTile` W:3899 | **Move** |
| 2 (optional) | Slip/fall: Hazard awareness (staff knew; warning signs; how long hazard present) | Opt | Slip/fall | 1 | `ChoiceTile` W:3900 | **Move** |
| 2 (optional) | Slip/fall: Documentation (incident report; photos) | Opt | Slip/fall | 1 (evidence) | `ChoiceTile` W:3905 | **Move** |
| 2 (optional) | Product: Product failure (malfunctioned; recalled) | Opt | Product | 1 | `ChoiceTile` W:3912 | **Move** |
| 2 (optional) | Product: Do you still have product / packaging / receipt / photos | Opt | Product | 1 (evidence) | `ChoiceTile` W:3916 | **Move** |
| 2 (optional) | Assault: Any prior incidents known? (`priorIncidents`) | Opt | Assault | 1 | `ChoiceTile` W:3925 | **Move** |
| 2 (optional) | Assault: Security conditions (security present; cameras; poor lighting) | Opt | Assault | 1 | `ChoiceTile` W:3926 | **Move** |
| 2 (optional) | Assault: Police report (police called; arrest made) | Opt | Assault | 1 (evidence) | `ChoiceTile` W:3931 | **Move** |
| 2 (optional) | Dog bite: Was the dog owned by someone? (`dogOwned`) | Opt | Dog bite | 1 | `ChoiceTile` W:3938 | **Move** |
| 2 (optional) | Dog bite: History of aggression? (`priorAggression`) | Opt | Dog bite | 1 | `ChoiceTile` W:3939 | **Move** |
| 2 (optional) | Med-mal: Where did the treatment occur? (`providerType`) | Opt | Med-mal | 1 | `ChoiceTile` W:3943 | **Move**. No "not sure" (**Needs approval**) |
| 2 (optional) | Med-mal: Did another doctor say a mistake occurred? (`anotherDoctorConfirmed`) | Opt | Med-mal | 1 | `ChoiceTile` W:3944 | **Move** |
| 2 (optional) | Nursing home: Reported to facility or state? (`nhReported`) | Opt | Nursing home | 1 | `ChoiceTile` W:3948 | **Move** |
| 2 (optional) | Nursing home: Still living at the facility? (`nhStillResident`) | Opt | Nursing home | 1 | `ChoiceTile` W:3949 | **Move** |
| 2 (optional) | Nursing home: Earlier warning signs or complaints? (`nhPriorComplaints`) | Opt | Nursing home | 1 | `ChoiceTile` W:3950 | **Move** |
| 2 (optional) | Other: Who caused the injury? (`whoCaused`) | Opt | Other | 1 | `ChoiceTile` W:3954 | **Move** |
| 2 (optional) | Other: I have photos (`otherPhotos`) | Opt | Other | 1 (evidence) | `ChoiceTile` W:3955 | **Move** |

### 2.4 Screen 2 today: optional — care, case-type modules, injuries

| Existing screen | Existing question | Required/Optional | Conditional logic | Proposed screen | Component | Change required |
|---|---|---|---|---|---|---|
| 2 (optional) | Did an ambulance or EMS respond? (`emsResponded`) | Opt | Not deceased | 2 | Inline buttons W:4878 | None. No "not sure" (**Needs approval**). Duplicated by the slip/fall head overlay "Was an ambulance called?" (see below) |
| 2 (optional) | How soon after the incident did you receive care? (`initialCareTiming`) | Opt | First care is not "none" | 2 | Inline buttons W:4926 | **Needs approval**: show next to first care instead of in the collapsed group (stays optional). #34 drops it when care = none |
| 2 (optional) | Toxic module: Respiratory / Neurological / Skin / Gastrointestinal / Other effects (+ other text); What substance?; How long were you exposed?; Has a doctor linked it?; Any testing done? | Opt | Toxic; module leads the optional section | 2 (top) | `CaseTypeIntakePanel` W:5136 | None (stays top of Screen 2). #34 filters module answers to the current type |
| 2 (optional) | Med-mal module: Harm (9 + other); Body systems (6 + other); Briefly, what happened? | Opt | Med-mal; leads | 2 (top) | `CaseTypeIntakePanel` W:5136 | None. "What happened" overlaps the Screen 1 story (**Needs approval** to merge) |
| 2 (optional) | Wrongful death module: Their name; Date of death; Your relationship; Cause of death; Treated before passing?; Dependents? | Opt | Wrongful death; leads | Name, relationship, date of death → **1**; rest → 2 (top) | `CaseTypeIntakePanel` W:5136 | **Approved fix** (item 8): confirm the deceased person and the relationship on Screen 1. Splitting the module needs a component change |
| 2 (optional) | Dog bite module: Where bitten?; skin broken; puncture wounds; stitches; infection; nerve damage; scarring; plastic surgery recommended; fear or anxiety | Opt | Dog bite; after body map | 2 | `CaseTypeIntakePanel` W:5191 | None. Overlaps the bite-wound region card (audit P2-31): **Needs approval** to merge |
| 2 (optional) | Where are you injured? (`bodyParts`; regions offered per type, section 3) | Opt | Always | 2 | `BodyRegionPicker` W:5152 | **Needs approval**: make it a core (visible) question with "No physical injury" and "Not sure" options. Pending the valuation benchmark (body-region weighting) |
| 2 (optional) | Describe your injuries in your own words (`bodyPartsOther`) | Opt | Region "other" chosen | 2 | Inline textarea W:5158 | None (#34) |
| 2 (optional) | Region card: Side (left/right/both) | Opt | Per selected region with a side; not deceased | 2 | `DynamicInjuryCards` | None |
| 2 (optional) | Region card: Symptoms (+ other text) | Opt | Per region; not deceased | 2 | `DynamicInjuryCards` | None |
| 2 (optional) | Region card: Findings you were told about (+ other text) | Opt | Per region; not deceased | 2 | `DynamicInjuryCards` | UI none. **Approved fix** (item 3): stored as reported diagnosis, separate from document-supported |
| 2 (optional) | Region card: Treatment for this area (+ other text) | Opt | Per region; not deceased | 2 | `DynamicInjuryCards` | UI none. **Approved fix** (item 3 / approved P0-7): deduplicate MRI/surgery/treatment entries across regions |
| 2 (optional) | Head overlays, vehicle: head strike; airbag; lost consciousness (+ how long); memory gap; concussion diagnosed | Opt | Head region + vehicle | 2 | `DynamicInjuryCards` overlays | None |
| 2 (optional) | Head overlays, slip/fall: head hit ground; lost consciousness (+ how long); witnessed; ambulance called; CT scan | Opt | Head region + slip/fall | 2 | `DynamicInjuryCards` overlays | None. "Ambulance called" duplicates EMS; "CT scan" duplicates region treatment CT (**Needs approval** to dedupe) |
| 2 (optional) | Head overlays, assault: struck with object; repeated blows; lost consciousness (+ how long); police involved | Opt | Head region + assault | 2 | `DynamicInjuryCards` overlays | None. "Police involved" duplicates assault police question (**Needs approval**) |
| 2 (optional) | Have doctors mentioned any of these diagnoses? (`diagnoses`) | Opt | No region selected and (care received or already answered). Shown to deceased | 2 | Inline W:5207 | **Approved fix** (item 8): not asked about a deceased person's current state where inappropriate; history kept |
| 2 (optional) | What symptoms are you experiencing now? (+ other text) (`currentSymptoms`) | Opt | No region selected; not deceased | 2 | Inline W:5236 | None |
| 2 (optional) | How is your recovery going? (`recoveryStatus`) | Opt | Not deceased | 2 | `RecoveryImpactSection` | Heading rendered twice (W:5268 and the component): copy fix, **Needs approval** |
| 2 (optional) | Are you still treating? (`treatmentStatus`) | Opt | Not deceased | 2 | `RecoveryImpactSection` | None |
| 2 (optional) | How has the injury affected your daily life? (11 areas + other text) | Opt | Not deceased | 2 | `RecoveryImpactSection` | No "no limitations" option (**Needs approval**). "Other" text not cleared on deselect (approved item 2 fix) |
| 2 (optional) | Daily-life follow-ups: Work / Driving / Personal care / Walking — how affected | Opt | Parent area chosen | 2 | `RecoveryImpactSection` | None |
| 2 (optional) | Has a doctor recommended future treatment? (`futureTreatment`; "None yet" exclusive, "Not sure" not exclusive) | Opt | Not deceased; not fully recovered unless answered | 2 | Inline W:5289 | **Approved fix** (item 2): "Not sure" becomes exclusive; none/not sure no longer sent as treatment |
| 2 (optional) | How much more treatment do you expect to need? (`futureMedicalRange`) | Opt | A real future treatment chosen | 2 | Inline W:5316 | **Approved fix** (item 4): correct field mapping so valuation reads it; labelled plaintiff-reported |
| 2 (optional) | Tell us more about the injections (`procedures`) | Opt | Injection treatment on any region or already answered; shown to deceased | 2 | Inline W:5340 | **Approved fix** (item 2): sanitized server-side; hidden for deceased |
| 2 (optional) | Has surgery been discussed? (`surgeryStatus`) | Opt | Surgery signal or already answered | 2 | Inline W:5357 | **Approved fix** (items 2, 3): sanitized; surgery received no longer relabelled "recommended" |
| 2 (optional) | Work impact (`missedWork`) | Opt | Always | 2 (damages) | Inline W:6882 | None. No "not sure" (**Needs approval**) |
| 2 (optional) | Approximate lost income (`lostWagesRange`) | Opt | Missed work answered and not "no" (includes "retired") | 2 (damages) | Inline W:6913 | **Approved fix** (item 2): hidden for "retired" (today asked, then discarded); item 4 provenance |
| 2 (optional) | Approximate out-of-pocket expenses? (`outOfPocketRange`) | Opt | Always | 2 (damages) | Inline W:6943 | Item 4 provenance; overlap with medical bills flagged by the benchmark |
| 2 (optional) | Have you accepted a settlement offer? (`acceptedSettlement`: no / yes received / yes accepted / not sure) | Opt | Always | **3** | Inline W:4103 | **Move** (approved plan). **Approved fix** (item 5): answer kept server-side and used for review routing; rules go to attorney review. "Signed a release" question is new: **Needs approval** of wording |

### 2.5 Screen 3 today

| Existing screen | Existing question | Required/Optional | Conditional logic | Proposed screen | Component | Change required |
|---|---|---|---|---|---|---|
| 3 Review | Your intake is complete (banner) | Disp | Always | 3 | Inline W:7139 | None |
| 3 | Incident summary card + Edit | Disp | Always | 3 | `renderCard` W:7149 | **Approved plan**: add story, injured party, subtype, deadline; show the date as a readable date; Edit targets Screen 1 |
| 3 | Injury summary card + Edit | Disp | Always | 3 | `renderCard` W:7152 | **Approved plan**: show severity, body regions, diagnoses with source labels (reported / documented) |
| 3 | Financial summary card + Edit / "Add financial details" | Disp | When any money answer exists | 3 | `renderCard` W:7155, W:7166 | **Approved fix** (item 4): label each figure reported / estimated / documented / unknown |
| 3 | I agree to the Terms & Privacy Policy (`consents.tos` + `.privacy`, one box) | Req | Always; reset on draft resume | 3 | Inline checkbox W:7187 | **Approved** (item 6: consent history and versioning). Splitting into two boxes is **Needs approval** |
| 3 | I consent to AI-assisted case analysis (`consents.ml_use`) | Req | Always | 3 | Inline checkbox W:7200 | Stays for the assessment. A separate just-in-time consent for story extraction is added on Screen 1 (item 6) |
| 3 | Your assessment was already created (replayed submit with changed answers) | Disp | PR #44 only | 3 | Inline alert W:7217 | Comes with PR #44 |
| 3 | Some documents failed to upload: Retry / Continue | Ctrl | Upload failures after submit | 3 | Inline W:7238 | None |
| 3 | Generate My Free Report (submit) | Ctrl | Always | 3 | Nav bar W:7800 | Re-checks all required answers incl. those moved between screens (today it re-checks only bills, fault, attorney, venue, consents) |
| 3 | Contact (email/phone) | — (not on Screen 3 today) | — | 3 | Reuse `renderSaveProgress` inputs | **Approved plan**: contact shown and confirmed on Screen 3 |
| 3 | Platform "not a law firm" acknowledgement | — (never sent) | — | 3 | — | **Needs approval**: send `platformDisclosureAckAt` (API already records it) |

### 2.6 Outside the three screens

| Existing screen | Existing question | Required/Optional | Conditional logic | Proposed screen | Component | Change required |
|---|---|---|---|---|---|---|
| Documents (deep link) | Document categories: photos, video, police/incident report, medical bills, medical records, insurance declarations, insurance letters, wage verification (+ notes) | Opt | `?step=evidence&assessment=` | Supporting documents | Evidence block W:6078, `InlineEvidenceUpload` | None to behavior; becomes the post-assessment "Supporting documents" stage. "Step 0 of 3" header bug (audit P2-33) fixed there |
| Documents | HIPAA authorization (modal before medical records and bills) | Opt | Medical uploads, not yet authorized | Supporting documents | Modal W:6684 → versioned consent | None |
| Documents | Attorney-requested documents | Opt | Signed-in, requests exist | Supporting documents | W:6523 | None |
| — | Valuation preview | — (never called) | — | Results | `previewAssessmentValuation` (client), `/assessments/preview` (API) | **Needs approval**: whether a preliminary range shows before submit or only on Results |

### 2.7 Defined but never asked (kept, not removed)

These have no live control. They are accounted for here so nothing disappears silently.

| Where | Fields | Status | Proposal |
|---|---|---|---|
| Legacy `case_details` renderer (W:5386-6076) | 35 branch fields: `errorType`, `animalType`, `productType`, `assaultType`, `substance`, `exposureLocation`, `otherDetails`, `missedWorkWC`, `propertyType`, `biteLocation`, `injuriesTreated`, `exposureDuration`, `additionalTreatment`, `permanentInjury`, `injuryCause`, `symptoms`, `otherMedicalTreatment`, `hitHead`, `ambulance`, `hasMedicalRecords`, `knowDoctorHospital`, `dogMedical`, `brokeSkin`, `dogPhotos`, `productMedicalTreatment`, `propertyOwner`, `doctorLinked`, `reportedTo`, `nineOneOneCalled`, `emergencyCallTime`, `responderPolice`, `responderEms`, `responderFire`, `responderNone`, plus a `faultParty` picker | Unreachable | Leave in place. Deleting it is **Needs approval** (old drafts may still hold these values; the payload still forwards `branch`) |
| `insuranceCoverage` | `healthCoverage`, `otherPartyInsured`, `coverageTypes`, `medicarePlanType`, `healthInsurancePaid`, `billPaymentSources`, `defendantCoverageLimits`, `accidentExpenses`, `billsComplete`, `umUimCoverage`, `pipCoverage`, `medPayCoverage`, `plaintiffAutoCarrier` | Always sent empty | **Needs approval**: reuse 6 of them for an optional "Insurance" section on Screen 2 (Phase 3 plan) |
| `casePosture` | `comparativeFault`, `insuranceContact`, `autoInsuranceStatus`, `settlementOfferStatus`, `settlementOffer`, `financialHardship`, `deadlineWarning`, `attorneyName`, `secondOpinionInterest`, `acceptedSettlementAmount` | Never written (last three only cleared) | `settlementOfferStatus` / `settlementOffer` reused for item 5 (approved). Others unchanged |
| `injuryDetails` | `priorInjury`, `bodyPartSeverity`, `recoveryPercent`, `symptomFrequency`, `symptomTrend`, `biggestImpact` | Never written | Unchanged |
| Body regions | `vision`, `hearing` | In the library, never offered | Unchanged |
| Review screen | readiness ring, case strength, AI insights, plan, settlement breakdown (W:6982-7118) | Computed, never rendered | Unchanged; candidates for the Results page (**Needs approval**) |

---

## 3. Conditional dependencies for the 11 incident categories

| Category | Subtypes (Screen 1) | Incident questions (today Screen 2 optional) | Case-type module | Body regions offered | Head overlays | Fault label | Other dependencies |
|---|---|---|---|---|---|---|---|
| Vehicle | car, truck, motorcycle, rideshare, pedestrian, bicycle, bus, multi-vehicle, something else | crash type; vehicle damage → repair cost, rental; 7 evidence checkboxes; other driver type | — | neck, lower back, upper back, shoulder, knee, head, hand/wrist, other | 6 | Other driver | Government driver changes deadline; pedestrian hides vehicle damage; police label "police report" |
| Slip / fall | store, apartment, sidewalk, workplace, hotel, private home | hazard; 3 awareness checkboxes; 2 documentation checkboxes | — | lower back, hip, knee, shoulder, hand/wrist, ankle/foot, head, other | 6 | Property owner/business | "Incident report" label |
| Workplace | construction, warehouse, office, delivery, repetitive | cause; reported / comp claim; third party | — | fallback: neck, lower back, shoulder, knee, head, hand/wrist, other | — | Other party | — |
| Medical malpractice | misdiagnosis, surgery error, medication error, birth injury, delayed treatment | provider type; another doctor confirmed | Leads: harm, body systems, what happened | abdomen, internal organs, head, psychological, other | — | Provider/facility | Deadline rules differ (medmal) |
| Animal bite | dog bite, knock down, other animal | dog owned; prior aggression | After body map: bite details (9) | bite wounds, lacerations, scarring, hand/wrist, arm/elbow, leg, psychological, other | — | Other party | — |
| Product | vehicle, medication, medical device, consumer product | malfunction / recalled; still have product, packaging, receipt, photos | — | fallback | — | Other party | — |
| Assault / security | apartment, hotel, nightclub/bar, parking lot, business | prior incidents; 3 security checkboxes; police called / arrest | — | head, face, lacerations, arm/elbow, chest/ribs, psychological, other | 5 | Other party | — |
| Toxic exposure | workplace, chemical spill, mold, asbestos, product | **none** | Leads: symptoms by system, substance, duration, doctor linked, testing | chest/ribs, head, burns, abdomen, psychological, other | — | Other party | — |
| Nursing home | fall, neglect, pressure sore, medication error, physical abuse | reported; still resident; prior complaints | — | fallback | — | Other party | Usually a third party is the injured person (`injuredParty` is not set automatically) |
| Wrongful death | vehicle, medical, workplace, premises, product | **none** | Leads: name, date of death, relationship, cause, treated before death, dependents | fallback (body map shown even when deceased) | — | Other party | Type does not imply `injuredParty = deceased` today (approved fix, item 8) |
| Other | free-text description (required) | who caused; I have photos | — | fallback | — | Other party | — |

Cross-cutting conditions (all types): `injuredParty` changes wording everywhere and, when deceased, hides EMS, symptoms,
recovery, treatment status, daily life, future treatment and region cards. First care = none hides care timing.
State, county, date, claim type, `injuredParty`, approximate-date flag and `defendantType` feed the filing-deadline
calculation.

---

## 4. Components

### 4.1 Reusable without modification
- Layout and inputs: `SectionHeader`, `RequiredTag`, `ChoiceTile`, `OptionalSection`, `ReportGeneratingOverlay` (all in W).
- Screen 1 blocks: subtype picker, date block, location block (ZIP, county chooser, manual entry), filing-deadline card,
  `LegalVerificationNotice`, `TurnstileWidget`, duplicate-contact dialog.
- Injury blocks: `BodyRegionPicker` and `DynamicInjuryCards` (unless the "No physical injury / Not sure" options or the
  overlay de-duplication are approved).
- Documents: `InlineEvidenceUpload`, `SuggestedDocumentsSection`, HIPAA modal.
- Helpers: `caseTaxonomy.ts` (subtypes), `intakeQuickHelpers.ts` (taxonomy, claim type, AI fill plan),
  `injuryQuestionLibrary.ts`, `caseTypeIntake.ts`.

### 4.2 Requiring modification
| Component / function | Why |
|---|---|
| `renderStep` (W:7275) | Move fault and incident questions to Screen 1; attorney, settlement and contact confirmation to Screen 3 |
| `validateAndNext`, `missingRequired`, `handleSubmit` | Required questions change screens (fault → 1, attorney → 3); submit must re-check every required answer |
| `RequiredSummary` counts | Hard-coded "3" and "5" |
| `renderIncidentDetails` (W:3831) | Split liability/evidence (Screen 1) from vehicle damage (Screen 2); add public-entity question for all types |
| `renderInsuranceStatus` (W:3967) | Attorney options (previously represented, not sure); settlement / release on Screen 3 |
| Story section (`when`/`story`) and `runIncidentDetection` | Just-in-time AI consent; confirmation card |
| `CaseTypeIntakePanel` | Wrongful-death identity fields on Screen 1 (item 8); i18n (labels are inline English today) |
| `RecoveryImpactSection` | Duplicate heading; i18n; optional "no limitations" |
| Review (`consent` case) | Richer cards with source labels; contact; consent split and versioning |
| `buildAssessmentPayload` (W:2846) | Severity field, future-medical mapping, money provenance, representation/settlement (Phase 2; no UI change) |
| `hasOptionalAnswers`, `V2_MERGED_INTO`, `LEGACY_STEP_MAP`, Edit jumps | Questions change screens; old drafts and Edit links must land on the new screen |
| Locale files `en-app.json`, `es.json`, `zh.json` | New and moved labels in all three languages |
| `app/src/lib/intakeApplicability.ts` (PR #34) | Must merge first; then mirrored server-side (item 2) |

---

## 5. Frontend, backend, database and API impact

| Layer | Impact of the redesign | Impact of the Phase 2 prerequisites |
|---|---|---|
| Frontend | Screen composition, validation, review, i18n, tests. `formData` shape unchanged, so drafts and leads stay compatible | Payload builder changes (severity, future medical, provenance, representation) |
| Backend | None for moves. JIT AI consent must be enforced on `POST /v1/incident-extraction` | Server-side applicability at create/PATCH/preview; `plaintiffContext` keeps attorney/settlement fields; pre-routing gate review rules; valuation reads the corrected future-medical field |
| Database | **No migration for the redesign.** JIT AI consent reuses the versioned `consents` table | Phase 2 items are additive JSON keys inside `facts` (no migration). PR #44 adds one new table (separate release) |
| API contract | Additive only: new optional fields; old clients and mobile keep working | Same; existing cases readable (readers prefer new fields, fall back to old) |

Downstream readers affected by the moved or remapped fields: `prediction.ts`, `underwriting-engine.ts`,
`case-recalculation.ts`, `demand-letter.ts`, `self-help-demand.ts`, `offer-deidentify.ts`, `pre-routing-gate.ts` /
`case-normalization.ts`, `routing.ts` (numeric severity never set), `case-intelligence.ts` (reads top-level
`injuryDetails`, which wizard cases store under `intakeData`), `deadline-engine.ts`, `medical-profile.ts`,
`case-type-validation.ts`. Moving a question between screens changes none of these as long as the payload is unchanged.

---

## 6. Regressions and risks

1. **Silent behavior change from a "move".** Guard: for every move-only change, the submitted payload for the same
   answers must be byte-identical before and after (golden payloads for all 11 types).
2. **Hidden-answer leakage.** Moving questions changes when they are visible. Without the server-side applicability
   contract (item 2), stale answers from a hidden question still reach valuation and routing. Dependency: PR #34 +
   server applicability land first.
3. **Screen 1 length and fatigue.** Fault plus the incident questions add 1 to 4 question groups to Screen 1 depending
   on type (1 for toxic and wrongful death, 4 for vehicle, workplace, slip/fall and nursing home), some of them
   checkbox groups of 2 to 7 items.
   Must be measured against the 2.5-4 minute target; the incident questions stay optional and collapsed.
4. **Old drafts and links.** Saved step keys and `furthestReachedStepIndex` assume today's layout; Edit buttons jump
   by section key. Needs remapping tests.
5. **Required-field enforcement drift.** Submit re-checks only some required answers today; after moves, a draft could
   reach submit with a required answer missing.
6. **AI consent decline path.** Declining extraction must leave the full manual flow working and must not send the story
   to `/incident-extraction` (enforced server-side).
7. **i18n gaps.** Spanish and Chinese must ship with every new or moved label; three components are English-only today.
8. **Merge conflicts.** PR #34, PR #44 and the Phase 2 branches all edit `IntakeWizardQuick.tsx`.
9. **Analytics.** Step events and GTM blocking depend on step keys; moved questions change per-screen completion data.
10. **Deadline display.** `defendantType` moves earlier (good), but a new public-entity question for all types changes
    deadline inputs and needs attorney review (item 8).

---

## 7. Implementation and testing plan

Order (each step is its own PR; no merge or deploy without approval):

0. **Prerequisites (Phase 2, in progress):** PR #44; PR #34 merged; server-side applicability; severity and money
   provenance; representation/settlement handling; JIT AI consent (P0 blocker, may ship before the redesign).
1. **Screen 1 moves (move-only):** fault and incident questions to Screen 1; vehicle damage stays/moves per decision.
   Tests: golden payloads unchanged for 11 types; UI walk per type; old-draft resume.
2. **Screen 3 moves:** attorney, settlement, contact confirmation; option additions only after the eligibility rules
   are approved by attorney review.
3. **Review screen:** richer cards with source labels, consent split/versioning, disclosure acknowledgement (if approved).
4. **Approved option changes** (not-sure options, "no limitations", body-region core question) one group at a time, each
   with before/after valuation comparison where valuation reads the field.
5. **Results and Supporting documents:** next three most valuable missing items; documents stage; preview decision.
6. **QA:** full API and web suites; UI-to-API tests asserting submitted and persisted data; browser QA at 375, 390,
   tablet, 1280 and 1440; timed walkthroughs for 5 synthetic cases against the 2.5-4 minute target; before/after lead
   packages for attorney review.

---

## 8. Decisions needed

Grouped from the "Needs approval" rows above:
1. Vehicle damage questions on Screen 1 (audit) or Screen 2 (current spec).
2. Who was injured as a visible core question (still optional, default myself).
3. Body regions as a core question with "No physical injury" and "Not sure" (after the valuation benchmark).
4. Approximate and unknown incident dates (needs legal review of deadline handling).
5. Adding "Not sure" / "None" options to the questions that lack them (first care, EMS, work impact, third party,
   provider type, evidence checklists, daily life).
6. Splitting Terms and Privacy into separate checkboxes; sending the platform disclosure acknowledgement.
7. De-duplicating overlapping questions (EMS vs head-overlay ambulance, region CT vs overlay CT, assault police twice,
   dog-bite module vs bite card, med-mal "what happened" vs story).
8. Whether a preliminary value appears before submit or only on Results.
9. Removing the unreachable legacy renderer and dead review panels.
10. IP geolocation before any consent.

### Decided (2026-12-22)
- (1) Vehicle damage, repair cost and rental go on **Screen 2** with the other damages.
- (2) Who was injured becomes a **visible, optional** question on Screen 1, defaulting to "myself".
- (3) Body regions: **deferred until after the valuation benchmark**.
- Sequencing: **finish P0 first** (PR #44 migration rehearsal, valuation benchmark, PR #34 plus server-side
  filtering), then start the move-only redesign.
