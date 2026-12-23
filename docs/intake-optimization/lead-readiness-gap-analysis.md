# Lead readiness gap analysis: can an attorney decide to buy a $750 Intelligent Lead?

Status: analysis only. No code changed. Awaiting approval before implementation.
Baseline: `origin/main` as of 2026-12-23. Separate from PR #44.
Companion document: `phase3-impact-analysis.md` (question-by-question intake inventory).

---

## 0. Answer

**No, not consistently.** The intake collects enough for a plausible preliminary valuation of a
straightforward auto case, but ClearCaseIQ cannot today guarantee that a lead an attorney is asked
to buy is contactable, unrepresented, unsettled, within its filing deadline, and documented well
enough to evaluate. Four problems drive that answer:

1. **Attorneys see almost nothing before buying.** The server de-identifies the lead correctly and
   builds a structured pre-purchase summary (`api/src/lib/pre-purchase-summary.ts:151`), but no web or
   mobile screen renders it. The web pre-acceptance screen reads fields the server has already
   stripped (narrative, location, carrier), so attorneys mostly see "Not provided" or "Details on file".
2. **Critical facts are collected and then discarded or never asked.**
   - Attorney status and settlement answers are dropped by server validation
     (`api/src/lib/validators.ts:98-102`) and survive only in `intakeData`.
   - No insurance question is rendered for any incident type.
   - Contact details are optional at intake.
3. **No persisted qualification state exists.** "Qualified", "listable" and "purchasable" are not
   represented anywhere. The only gate (`runPreRoutingGate`) is skipped on the default path, where
   the claimant ranks no attorneys (`routing-lifecycle.ts:192,593`), on escalation waves, and on admin release.
4. **Unknown is routinely turned into a value.**
   - A missing prediction scores as 0.5.
   - "Not sure" on fault becomes 15% comparative negligence.
   - Unanswered coverage booleans become `false`.
   - Self-reported injuries count as "medical records" in underwriting.

Completeness is not measured separately from viability anywhere that gates routing.

Context that shapes the recommendations:
- **"Intelligent Lead" is not a code concept.** The product is a flat case routing fee charged when
  an attorney accepts. Accepting reveals the client's identity, so purchase and contact are one event.
- **Price.** $750 is configured (`COMMERCIAL_ROUTING_FEE_CENTS`) but coerced to $1
  (`matching-rules-config.ts:50-53,266-268`), and fee payments are off by default.
- **There is no browseable marketplace.** Leads are pushed as offers to attorneys the claimant
  ranked or approved.
- **Disputes** cover six reasons within 30 days, for one pilot firm only.

---

## 1. Current plaintiff intake (summary)

The full inventory of every question, its control, required/optional status and conditional logic
is in `phase3-impact-analysis.md` sections 1-3. The live web intake has three steps: incident
(`injury_type`), injuries and damages (`injury_severity`), and review and consent (`consent`).

| Required at intake today | Optional at intake today | Never asked (field exists, no control) |
|---|---|---|
| Incident type and subtype; incident date; state; county; injury severity; first care; medical bills range; fault belief; attorney status (`hired`/`no` only); ToS, privacy and AI-use consent; type-specific "what happened" for Other | ZIP, city, narrative, who was injured (collapsed), body regions, diagnoses, treatment detail, imaging, surgery, future treatment, recovery and daily-life impact, missed work and lost wages, exact bills, vehicle damage, all category branch questions, all case-type modules, settlement accepted, **email, phone**, HIPAA consent | Insurance of any kind (at-fault carrier, limits, claim number, own auto, UM/UIM, PIP, MedPay, health insurance); approximate month/year date; date of birth; discovery date; defendant identity for any category; defendant type outside vehicle; employment status |

Collected after the assessment (results page or documents step): first name, preferred contact method,
submit one-time code (verifies **one** channel), attorney-share consent (versioned `Consent` row),
uploads (OCR into `ExtractedData`/`DocumentFinding`), treatment status updates, damage estimates.

---

## 2. What attorneys receive today

### 2.1 Before purchase (offer email/SMS/push, web `PreAcceptanceView`, mobile `lead/[id]`)

Rendered:
- Claim type, state and county.
- Incident month and year.
- Estimated value range (p25-p75).
- Case score and liability, causation and damages sub-scores.
- Confidence.
- Injury severity word.
- Treatment count and billed amount, shown as an exact dollar figure.
- Evidence categories (counts only).
- SOL status and days left.
- Policy limit, if any. It is never collected, so it is always empty.
- Match reasons, conflict flag, medical-sharing status, fee and response countdown.

Built but **never rendered**: the whole `prePurchaseSummary`. That covers subtype and circumstances,
fault belief, liability indicators (police report, citation, witnesses, dashcam), body parts and
diagnoses, fracture/TBI, imaging, surgery, future treatment, bills documented vs self-reported,
wage-loss and future-medical ranges, property damage, other-party insured, coverage flags, and a
weaknesses list.

Not available in any form: prior representation, settlement status, contact verification, whether
the plaintiff consented to attorney contact, still-treating status, and narrative (stripped, with
no de-identified substitute).

Leak: `GET /leads/:id/quality` returns the exact incident date before purchase
(`attorney-dashboard.ts:6838`).

### 2.2 After purchase (`AttorneyDashboardLeadDetail`, mobile, case ZIP, CMS sync)

- Full facts, contact details (name, phone, email, address) and all workstreams.
- Medical files are filtered without HIPAA consent.
- No "verified" flag is returned for email or phone.
- The CMS sync sends raw facts truncated to 1,000 characters as the intake summary.
- The case ZIP contains documents only, with no facts summary.

### 2.3 What attorneys reject and dispute (their own words, as encoded)

- **Decline reasons:** low value, outside practice area, wrong jurisdiction, liability unclear,
  insufficient evidence, conflict, too busy, other.
- **Dispute reasons:** spam, duplicate, unreachable, wrong jurisdiction, misrepresented, other.

Every one of these except "too busy" maps to a gap in sections 3-7.

---

## 3. End-to-end data mapping (attorney-facing fields)

Key:
- Provenance: **P** plaintiff-reported, **AI** AI-inferred, **C** calculated, **V** independently verified.
- "Assessment": the field is present in the stored assessment or prediction.
- "Lead pkg": shown after purchase.
- "Pre-purchase": rendered to the attorney before accepting.

| Field | Origin | Intake question | Req? | Provenance | Persisted | Assessment | Lead pkg | Pre-purchase | Missing / incomplete |
|---|---|---|---|---|---|---|---|---|---|
| Claim type / subtype | Screen 1 type cards | Incident type | Req | P (AI can suggest) | `claimType` column + facts | Yes | Yes | Type yes; subtype no | Several subtypes never set (`propertyType`, `errorType`, `productType`) |
| Incident date | Screen 1 | Date | Req | P (AI prefill, untagged) | facts | Yes | Yes | Month/year (exact date leaks via quality endpoint) | Approximate dates impossible; AI-filled values indistinguishable |
| State / county | Screen 1 | ZIP/state/county | Req | P (AI/IP suggest) | columns | Yes | Yes | Yes | — |
| Incident location detail | Screen 1 | City/narrative | Opt | P | facts | Yes | Yes | No (free text stripped) | No de-identified substitute (e.g., "intersection", "grocery store") |
| Statute of limitations | Calculated | date, state, type, injured party, defendant type | — | C (`attorney_review_pending`) | Computed on read | Yes | Yes | Yes | No DOB, discovery date or death date reaches the engine; defendant type only for vehicle; "expiring soon" = ≤365 days |
| Government defendant / notice | Screen 1 vehicle only | Other driver type | Opt | P | facts `branch.defendantType` | Yes | Yes | Only via SOL | Not asked for slip/fall, med-mal (VA/county hospital), workplace, assault, other |
| Liability / fault belief | Screen 3 | Fault | Req | P | facts `liability.faultBelief` | Yes | Yes | No (summary only) | — |
| Comparative fault % | Calculated in browser | from fault | — | C | facts | Yes | Yes | Sub-score only | "Not sure" becomes 15%, the same as shared fault |
| Liability evidence (police report, witnesses, photos, citation) | Screen 1 branch checkboxes | Category evidence | Opt | P | facts | Yes | Yes | No (summary only) | Unchecked means both "no" and "not asked" |
| Defendant identity | — | none | — | — | — | No | Post-purchase workstream | No | Not collected for any category |
| Injuries (severity) | Screen 2 | Severity | Req | P | facts `injuries[0].description` | Yes | Yes | Yes | Numeric severity read by routing is never set (always 1) |
| Body parts / diagnoses | Screen 2 (collapsed) | Body map, diagnoses | Opt | P (AI prefill); V after OCR | facts; `ExtractedData` | Yes | Yes | No | Optional and collapsed |
| Treatment / first care | Screen 2 | First care, EMS, timing | Req (first care) | P | facts | Yes | Yes | Count only | — |
| Still treating / recovery | Screen 2 | Recovery status | Opt | P | facts `intakeData` | Yes | Yes | No | Not in summary |
| Medical bills | Screen 2 | Bills range / exact | Req (range) | P; V if bills uploaded | facts `damages.*` | Yes | Yes | Exact amount (should be range) | "Not sure" becomes 0, then imputed from severity |
| Lost wages | Screen 2 | Missed work, range | Opt | P; V via pay-stub OCR | facts (some keys stripped) | Partly | Yes | No | Retired/unemployed asked and then discarded; `estimated_wage_loss` likely stripped |
| Future medical | Screen 2 | Future treatment | Opt | P → C midpoint | facts | Yes | Yes | No | — |
| Property damage | Screen 1 vehicle | Damage, repair, rental | Opt | P → C | facts | Yes | Yes | No | Vehicle only |
| Non-economic | Screen 2 | Daily-life impact | Opt | P inputs; C value | facts; `Prediction` | Yes | Yes | Within value range only | — |
| At-fault insurance / limits | — | **none** | — | V only post-purchase (OCR → attorney accept) | `InsuranceDetail` | No | Post-purchase only | Policy limit slot always empty | **Not collected** |
| Own coverage (UM/UIM, PIP, MedPay, health) | — | **none** | — | — | facts default `''`/`false` | Wrong (`false`) | Wrong | No | **Not collected; unknown stored as `false`** |
| Collectability | — | defendant type (vehicle only) | Opt | P | facts | Partly | Partly | No | No defendant type (individual, business, government, uninsured) outside vehicle |
| Documents (police report, records, photos) | Documents step (deep link only) | Uploads | Opt | V (OCR, vision) | `EvidenceFile`, `ExtractedData` | Yes | Yes (filtered by HIPAA) | Category counts | Not reachable from the 3-step intake |
| Attorney representation | Screen 3 | Attorney status | Req | P | `intakeData.casePosture` only (stripped from `plaintiffContext`) | Yes (raw) | Raw only | **No** | Only `hired`/`no`; no "consulted", "fired", "not sure" |
| Settlement status | Screen 3 | Accepted settlement | Opt | P | `intakeData` only (stripped) | Raw | Raw | **No** | **No gate**; offer received / release signed not asked |
| Name | Results page | First name | Results | P | facts | Yes | Yes | Hidden (correct) | Last name not required |
| Email | Screen 3 / results | Email | **Opt** | P; V if OTP used email | facts, `IntakeLead`, `User` | Yes | Yes | Hidden (correct) | Not required; verified flag not exposed |
| Phone | Screen 3 / results | Phone | **Opt** | P; V only if OTP used SMS | facts | Yes | Yes | Hidden (correct) | Not required; usually unverified; no line-type check |
| Consent: ToS/privacy/AI | Screen 3 | Checkboxes | Req | P attest | facts booleans only (no `Consent` row) | Yes | No | No | Not a versioned consent record |
| Consent: attorney sharing | Results submit | Share authorization | Submit | P attest | `Consent` row (versioned) | Yes | No | No | — |
| Consent: attorney may call/text (TCPA) | — | **none** | — | — | — | No | No | No | **Not collected** |
| HIPAA authorization | Documents step | HIPAA | Opt | P attest | facts / `Consent` | Yes | Drives filtering | Sharing status | — |
| Valuation range / case score | Calculated | — | — | C | `Prediction` | Yes | Yes | Yes | Mixes unknowns in as 0, 0.5 or imputed; no completeness or confidence basis shown |

---

## 4. Incident-specific qualification adequacy

Rating key:
- **Adequate:** an attorney could triage without a call.
- **Partial:** a screening call is needed for a key fact.
- **Inadequate:** a deal-breaker fact is absent, or its absence is invisible.

| Category | Rating | What decides purchase for this type | Collected | Critical missing |
|---|---|---|---|---|
| Vehicle | **Partial** | Liability, other driver insured, limits, treatment, property damage | Crash type, other driver type incl. government, 7 evidence items, vehicle damage | Other driver insured (yes/no/unsure), claimant's own auto policy (UM/UIM, PIP state), seatbelt, rideshare/commercial vehicle |
| Slip / fall | **Partial** | Notice of hazard, owner identity, public vs private property | Hazard, notice, warnings, duration, report, photos | Property type (commercial, residential, government); business name; video |
| Workplace | **Inadequate** | Workers' comp exclusivity vs third-party claim | Cause, reported, WC filed, third party | Employee vs contractor; **no exclusivity logic**, so every case is tagged both WC-possible and third-party-possible; third-party identity |
| Medical malpractice | **Inadequate** | Discovery date, provider (incl. public/VA), causation opinion, caps, damages threshold | Provider type, "another doctor confirmed", harm and body systems | **Discovery date** (engine supports it; intake never sends it), facility/provider name, government provider, date of procedure vs discovery |
| Dog bite | **Partial** | Owner identity and insurance (homeowner/renter), provocation, location | Owned, prior aggression, bite module | Owner known, homeowner/renter insured, trespass/provocation |
| Product | **Inadequate** | Product identity, retention, manufacturer | Malfunction, recall, product retained, packaging/receipt | **Manufacturer / product / model**, purchase date |
| Assault (negligent security) | **Partial** | Property owner/operator, foreseeability | Prior incidents, security, cameras, lighting, police, arrest | Venue type and operator, criminal case status |
| Toxic exposure | **Inadequate** | Substance, source/defendant, diagnosis date (discovery rule), medical causation | Module: symptoms, substance (free text), duration, doctor linked, testing | Source/defendant, diagnosis date; module stores `caseTypeDetail.substance` but taxonomy reads `branch.substance` |
| Nursing home abuse | **Inadequate** | Facility, resident status/alive, who has authority to act, reporting | Reported, still living there, prior complaints | **Facility name**, resident alive/deceased, reporter's authority (POA, guardian, family), injured party not auto-set |
| Wrongful death | **Inadequate** | Standing (statutory beneficiary / personal representative), date of death (SOL runs from death), cause | Decedent name, date of death, relationship, cause, dependents | Estate / personal representative status; **date of death never reaches the deadline engine** (stored at `caseTypeDetail.date_of_death`, engine reads `incident.dateOfDeath`); injured party not set to deceased |
| Other | **Inadequate** | Whether a viable defendant exists at all | Free-text description, who caused, photos | Defendant type/identity, public entity |

Auto-accident requirements are not sufficient for the complex categories. Several types have a
deal-breaker fact that is never collected: med-mal discovery date, workplace exclusivity, product
identity, wrongful-death standing, and nursing-home facility. Attorneys can't screen these before
buying, so a sale on those types becomes a coin flip followed by a dispute.

---

## 5. Assessment readiness versus marketplace readiness

| Stage | Exists today? | How it is represented | Gaps |
|---|---|---|---|
| 1. Completed plaintiff intake | Implicit | Assessment row exists (`DRAFT`); `IntakeLead.status='completed'` | No flag; editing sets status back to `IN_PROGRESS` and drops the case from the admin routing queue |
| 2. Generated AI assessment | Yes | `Assessment.status='COMPLETED'` + `Prediction`; `chatgptAnalysis` separate | Not tied to data sufficiency |
| 3. Qualified attorney lead | **No** | Gate passes are never stored, only failures | No definition, no record |
| 4. Eligible for marketplace listing | **No** | Offers are pushed to ranked or approved firms | No listing concept; gate skipped on default path |
| 5. Eligible for attorney purchase | Attorney-side only | `getAcceptBlocker`: agreement, response window, conflict acknowledgement, fee | Nothing about the case is re-checked at purchase (SOL, representation, reachability) |

Existing rules and how well they hold:
- **Kill switch and share authorization:** enforced on every path. Good.
- **Represented claimant:** holds only on an exact `hired`.
- **Accepted settlement:** no gate.
- **Case score ≥ 0.25:** passes when there is no prediction, because both inputs default to 0.5.
- **Evidence score ≥ 0.10:** effectively never fails, because `facts.venue` alone earns 0.15.
- **Supported state and claim type:** the two default lists disagree.
- **SOL expired or unknown:** held on the ranked path; skipped on the unranked path and on admin release.
- **Contact complete and narrative required:** both disabled and not configurable.
- **Fraud score ≥ 45:** duplicate checks run only when `userId` is set.
- **Submit OTP:** on by default, can be disabled by an environment variable, and verifies one channel.
- **Attorney filters** (minimum severity, value): unknown becomes 0.
- **`minValueThreshold`:** never read.
- **Underwriting `minimumMatchScore`:** computed, not enforced (unverified).

---

## 6. Lead quality and completeness

### Current state
- **No separate completeness metric gates routing.** `gap-readiness.ts` computes a completeness
  figure for attorney-side case work after purchase. Underwriting blends documentation into case
  strength at 15%, which mixes completeness into viability.
- **Unknowns are handled inconsistently:**
  - Neutral: a missing prediction scores 0.5.
  - Negative: unknown severity becomes 0 for attorney filters.
  - Imputed: unknown bills are filled in at $3.5k-$90k from severity.
  - Converted: "not sure" fault becomes 15%; unanswered coverage becomes `false`.
  - Over-credited: self-reported injuries count as medical records.
- **AI provenance is lost at submit.** Values filled by AI extraction look like plaintiff answers.

### Recommended framework: three independent dimensions, five persisted states

Keep these three dimensions separate. None may substitute for another.

1. **Eligibility** (hard gates; each result is `pass`, `fail` or `unknown`; `unknown` holds, never passes).
   - Supported jurisdiction and claim type.
   - SOL not expired. A government notice deadline that has passed holds the lead for review.
   - Not represented, and no settlement accepted or release signed.
   - Not a duplicate by contact, IP or device; fraud score below threshold.
   - Attorney-share consent and attorney call/text (TCPA) consent recorded.
   - **Email and phone both present and verified** (SMS code for phone plus a line-type check; email code or link).
2. **Completeness** (per category, separate from value).
   - Each category defines its *minimum purchasable fields* (section 7).
   - Each field is one of: **known** (answer given), **explicit unknown** (the plaintiff said "not
     sure"), or **not asked / missing**.
   - Score = (known + explicit unknown) / required.
   - Shown to attorneys as a checklist ("Reported / Not sure / Not provided"), never as a number
     that implies facts.
   - Documentation is a separate tier: none, self-reported, partially documented, documented.
3. **Viability and valuation** (existing engine), with explicit uncertainty.
   - An unknown input widens the range and lowers confidence. It is never 0, never "no", and never
     a silent 0.5.
   - Imputed figures are labeled as imputed.

Persisted lead states, each with timestamp, rule version and the reasons attached:

| State | Entry criteria |
|---|---|
| `intake_complete` | Required intake questions answered (explicit "not sure" counts as answered) |
| `assessed` | Prediction generated |
| `qualified` | Eligibility all `pass`; completeness meets the category minimum |
| `listable` | Qualified, consents recorded, contact verified, no fraud or manual-review hold, attorney-facing summary generated |
| `purchasable` | Listable and **re-validated at accept time**: SOL still open, no change in representation or settlement, contact verified within N days, not already accepted elsewhere |

Rules:
- The gate runs on **every** routing path: batch proposal, approval, escalation and admin release.
- An admin release overrides only the specific reason recorded, not the whole gate.
- Leads below `qualified` may still get a plaintiff-facing assessment, but are not offered as
  Intelligent Leads.
- Leads below `qualified` can be routed only as clearly labeled "needs review" referrals, and only
  if you choose to keep that channel. That is a pricing decision for you.

---

## 7. Gap table and recommendations

Priority key:
- **Critical:** blocks selling a $750 lead responsibly.
- **High:** a frequent decline or dispute cause.
- **Medium:** materially improves conversion or trust.
- **Low:** polish.

| # | Attorney purchasing requirement | Existing intake question | Data availability | Verification status | Attorney visibility | Gap | Priority | Recommended action |
|---|---|---|---|---|---|---|---|---|
| 1 | Reach the client (unreachable dispute) | Email, phone (optional) | Often missing | One channel at most via submit code; phone usually unverified | Post-purchase; no verified flag | Not required; not both verified | **Critical** | Require email **and** phone (your directive); verify phone by SMS code + line-type check and email by code; persist `emailVerifiedAt`/`phoneVerifiedAt`; show "Verified contact" badge pre-purchase |
| 2 | Not already represented | Attorney status (`hired`/`no`) | Collected; stripped from `plaintiffContext`, kept in `intakeData` | P | **Not shown** | Two options only; not visible; checked only on exact `hired` | **Critical** | Options: no / consulted, not hired / hired / previously had one / not sure; persist in validated schema; eligibility gate; show "No current attorney (self-reported)" pre-purchase; re-confirm at accept |
| 3 | No accepted settlement / signed release | Accepted settlement (optional) | Collected; stripped | P | **Not shown** | No gate; release and offer not asked | **Critical** | Make required, options none / offer received / accepted / signed release / not sure; accepted or signed → ineligible (hold for review, no irreversible reject); offer received → show |
| 4 | Pre-purchase view shows the evaluated facts | — | Server builds `prePurchaseSummary` | — | **Not rendered**; UI reads stripped fields | Attorneys buy blind | **Critical** | Render `prePurchaseSummary` on web and mobile with the completeness checklist; remove dead reads of stripped fields |
| 5 | Within filing deadline | Date, state, type, injured party | Partial | C, review pending | Yes | DOB, discovery date, death date and defendant type missing from inputs; gate skipped on several paths; not re-checked at accept | **Critical** | Run gate on all paths; re-check at accept; wire wrongful-death `date_of_death` and med-mal discovery date into the engine; per-state "expiring soon" |
| 6 | Persisted qualification states | — | — | — | — | No `qualified`/`listable`/`purchasable` | **Critical** | Implement section 6 state model with reasons and rule version |
| 7 | Consent to share with attorneys | Share authorization at results submit | Recorded as `Consent` row | P attest, versioned | Not shown | Collected after the intake, not in it | **High** | Move to Screen 3 (before submit) with plain-language attorney list; keep versioned row |
| 8 | Consent for attorneys to call/text (TCPA) | none | Missing | — | — | Not collected | **Critical** (legal) | Add express written consent on Screen 3 next to phone; record versioned `Consent` (legal review of wording) |
| 9 | Liability picture | Fault (required), category evidence (optional) | Collected | P | Sub-score only | "Not sure" becomes 15%; evidence checkboxes can't say "no" | **High** | Store "not sure" as unknown; tri-state evidence (yes/no/not sure); show fault belief and evidence indicators pre-purchase |
| 10 | Insurance / collectability | none | **Missing** | Post-purchase OCR only | Empty slot | Not asked; unknown stored as `false` | **High** | Conditional: vehicle "Did the other driver have insurance? yes/no/not sure" and "Do you have your own auto insurance?"; defendant type (individual / business / government / not sure) for all types; limits and carrier after assessment; never store unanswered as `false` |
| 11 | Defendant type / government entity | Vehicle only | Partial | P | Via SOL only | Missing for 10 of 11 types; government notice deadlines missed | **High** | Add defendant type conditional question to every category on Screen 1 |
| 12 | Injury and diagnosis | Severity (required); body/diagnoses (optional, collapsed) | Partial | P; V after OCR | Severity only | Diagnoses not shown; routing reads unset numeric severity | **High** | Decide body regions after the valuation benchmark (already deferred); show body parts and diagnoses pre-purchase; fix numeric severity mapping |
| 13 | Treatment and recovery | First care (required), status (optional) | Partial | P | Count only | Still-treating not shown | **Medium** | Make "currently treating? yes/no/finished/not sure" a core Screen 2 question; show pre-purchase |
| 14 | Medical bills | Range (required) | Collected | P / partially documented | Exact amount pre-purchase | Exact figure reveals more than needed; "not sure" imputed silently | **Medium** | Show range and source label (self-reported / documented); label imputed values |
| 15 | Lost wages | Missed work (optional) | Partial; keys stripped | P; pay-stub OCR | No | Asked of retired claimants and discarded; schema drops keys | **Medium** | Fix validator to persist; hide for retired / not employed; show range pre-purchase |
| 16 | Med-mal qualification | Provider type, confirmation | Partial | P | No | Discovery date, provider/facility, public provider | **High** | Conditional: discovery date, procedure date, facility type (private / public / VA); facility name after authorization |
| 17 | Workplace qualification | WC filed, third party | Partial | P | No | Employee vs contractor; exclusivity | **High** | Conditional: employment status and third-party involvement; mark WC-only leads as not purchasable by PI firms unless third party exists |
| 18 | Product qualification | Malfunction, retained | Partial | P | No | Product / manufacturer identity | **High** | Conditional: product category and brand known (yes/no); details after authorization |
| 19 | Wrongful death standing | Module: relationship, date of death | Partial | P | No | Personal representative status; death date unused; injured party not deceased | **Critical** (deadline + standing) | Conditional: "Has a personal representative been appointed / are you the spouse, child, parent?"; auto-set deceased; wire date of death |
| 20 | Nursing home qualification | Reported, living there, complaints | Partial | P | No | Facility, resident alive, reporter authority | **High** | Conditional: resident alive, reporter relationship / authority, facility type; facility name after authorization |
| 21 | Toxic exposure qualification | Module | Partial | P | No | Source, diagnosis date; substance key mismatch | **High** | Conditional: source type, diagnosis date; fix substance key |
| 22 | Slip/fall, dog bite, assault specifics | Branch questions | Partial | P | No | Property / owner / venue type | **Medium** | Conditional: property type; owner known / insured; venue type |
| 23 | Evidence and documents | Documents step (deep link only) | Rare at intake | V when uploaded | Counts only | Not reachable from 3-step intake | **Medium** | Offer uploads after assessment with a request list per category; show "documented" tiers pre-purchase |
| 24 | Duplicate / fraud | Contact duplicate check (OTP path) | Partial | C | No | Duplicate checks keyed on `userId` only | **High** | Dedupe by verified phone, email, IP and device at `listable` and again at purchase |
| 25 | Completeness separate from value | — | — | — | — | Not measured | **Critical** | Implement section 6 dimension 2, shown as checklist |
| 26 | Unknown ≠ zero / no / neutral | — | — | — | — | Defaults 0, 0.5, `false`, 15%, imputed | **High** | Tri-state storage; valuation widens range, lowers confidence, labels imputations |
| 27 | AI provenance | AI extraction prefill | Lost at submit | AI | No | AI-filled values look plaintiff-confirmed | **Medium** | Persist per-field source (plaintiff / AI-confirmed / AI-unconfirmed) |
| 28 | Pre-purchase privacy | — | — | — | Exact date leaks | `/leads/:id/quality` returns exact incident date | **High** | Truncate to month/year like the rest of the offer view |
| 29 | Consent records | ToS/privacy/AI booleans | Facts only | P | — | No versioned `Consent` row; platform disclosure never sent | **Medium** | Write versioned consent rows at create |
| 30 | Gate configuration drift | — | — | — | — | Supported claim types differ between gate and config; `minValueThreshold` unused | **Medium** | Single source of truth; enforce or remove threshold |
| 31 | Purchase revalidation and dispute fit | — | — | — | — | Nothing case-related re-checked at accept | **High** | Revalidate at accept; align dispute reasons with eligibility rules (unreachable, represented, settled, SOL, wrong type) |
| 32 | Pricing reality | — | — | — | — | $750 configured but charged $1; payments off by default | **Low** (business decision) | Decide when $750 applies, and to which lead state (`purchasable` only) |

### Where each piece of information should be collected

All of this preserves the existing UI. These are placements, not redesigns.

- **Three-screen intake (core, all categories)**
  - Incident type and subtype, date (with month/year approximate), state, county and ZIP.
  - Who was injured (visible, as you decided), fault, and defendant type (individual / business /
    government / not sure).
  - Severity, first care, currently treating, bills range.
  - Attorney status (expanded options) and settlement status (required, expanded options).
  - **Name, email and phone (all required)**, attorney-share consent and call/text consent.
- **Conditional questions (on the same screens, only when the category applies)**
  - Vehicle insurance basics.
  - Med-mal discovery date and facility type.
  - Workplace employment status.
  - Product brand known.
  - Nursing home resident alive and reporter authority.
  - Wrongful death relationship and representative status, with injured party automatically set to deceased.
  - Toxic exposure source and diagnosis date.
  - Property, owner or venue type for slip/fall, dog bite and assault.
  - Wages only if employed.
- **After the initial assessment**
  - Documents (police report, medical records and bills, declarations page, pay stubs, photos).
  - Policy limits, carrier and claim number.
  - Provider list and treatment updates.
  - Defendant names and facility or product details.
- **Verified before marketplace listing**
  - Phone (SMS code plus line type) and email (code).
  - SOL status and government notice.
  - Representation and settlement re-confirmed.
  - Duplicate and fraud checks.
  - Consents recorded.
  - Category minimum completeness.
- **Disclosed only after authorization (purchase, plus HIPAA where medical)**
  - Name, contact details and address.
  - Exact dates.
  - Free-text narrative. Show an AI-written, de-identified summary before purchase instead.
  - Defendant, facility, provider and product names.
  - Decedent name, claim and policy numbers, medical records.

---

## 8. Decisions needed before implementation

1. **Who can buy what.** Confirm only `purchasable` leads are sold as Intelligent Leads at $750.
   Decide whether leads that are not qualified are held, sent back to the plaintiff for follow-up,
   or routed at a different price or label.
2. **Phone verification.** An SMS code at submit is the recommendation. Confirm you accept the
   added step, and the SMS cost per lead.
3. **TCPA consent wording.** Legal must approve the attorney call/text consent text and its placement.
4. **Representation and settlement.** Approve the expanded options, and approve holding (not
   rejecting) leads where the claimant answered "hired", "accepted" or "signed release".
5. **Category minimum fields.** Approve the per-category minimums in section 4 and item rows 16-22.
6. **Pre-purchase disclosure.** Approve which `prePurchaseSummary` fields attorneys see, and the
   AI-written de-identified narrative.
7. **Sequencing.** My recommendation is to finish P0, then add the persisted qualification states
   and run the gate on every path, then the contact and consent requirements, then the pre-purchase
   view, then the category conditionals inside the three-screen consolidation.
