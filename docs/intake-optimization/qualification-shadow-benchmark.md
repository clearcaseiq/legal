## All 11 incident categories: live gate today vs proposed qualification (shadow)

- Live gate today: qualified 10, held_for_review 1
- Proposed matching: qualified_with_flags 10, held_for_review 1
- Proposed paid lead: qualified_with_flags 10, held_for_review 1
- Routing decision changes (routes vs does not route): 0 of 11

| # | Scenario | Liability | Care | Injury (corroboration) | Live gate today | Ready | Matching | Paid lead | Blocking | Other flags (class) | Routing changes? |
|---|---|---|---|---|---|---|---|---|---|---|---|
| C1 | Vehicle: rear-end, PT, $2.5k-$10k reported | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational) |  |
| C2 | Slip / trip: grocery spill, PT | Moderate | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational) |  |
| C3 | Workplace: scaffold collapse, contractor named | Moderate | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational) |  |
| C4 | Medical malpractice: wrong-site surgery | Moderate | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational); specialist_review_required (attorney_alignment) |  |
| C5 | Animal bite: forearm, urgent care | Moderate | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational) |  |
| C6 | Defective product: heater burn | Moderate | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational) |  |
| C7 | Assault / negligent security: apartment garage | Moderate | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational) |  |
| C8 | Toxic exposure: rental mold, treated | Moderate | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational) |  |
| C9 | Nursing home abuse: bedsores and falls | Moderate | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational) |  |
| C10 | Wrongful death: spouse, truck ran red light | Moderate | not_treated | WRONGFUL_DEATH (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | serious_injury_uncorroborated (informational); documentation_incomplete (informational); survivor_standing_unconfirmed (attorney_alignment) |  |
| C11 | Catastrophic: spinal fusion completed | Moderate | treated | SOFT_TISSUE (self_reported) | held_for_review (claim type high_severity_surgery unsupported) | yes | held_for_review | held_for_review | claim_type_unsupported | bills_not_documented (informational); documentation_incomplete (informational) |  |

## Edge cases: deadlines, representation, settlement, consent, contact, duplicates, fraud, conflicts

- Live gate today: held_for_review 6, qualified 16, needs_info 1, blocked_at_submit 1
- Proposed matching: held_for_review 8, qualified_with_flags 11, needs_info 5
- Proposed paid lead: held_for_review 8, qualified_with_flags 7, needs_info 9
- Routing decision changes (routes vs does not route): 11 of 24 (E3, E5, E6, E9, E10, E11, E12, E13, E16, E17, E23)

| # | Scenario | Liability | Care | Injury (corroboration) | Live gate today | Ready | Matching | Paid lead | Blocking | Other flags (class) | Routing changes? |
|---|---|---|---|---|---|---|---|---|---|---|---|
| E1 | Vehicle: deadline expired (calculated) | Very Strong | treated | SOFT_TISSUE (self_reported) | held_for_review (deadline expired) | yes | held_for_review | held_for_review | deadline_expired_unverified | bills_not_documented (informational); documentation_incomplete (informational) |  |
| E2 | Slip: deadline could not be calculated | Moderate | treated | SOFT_TISSUE (self_reported) | held_for_review (deadline unknown) | yes | held_for_review | held_for_review | deadline_unknown | bills_not_documented (informational); documentation_incomplete (informational) |  |
| E3 | Dog bite: deadline near | Moderate | treated | SOFT_TISSUE (self_reported) | held_for_review (deadline expiring_soon) | yes | qualified_with_flags | qualified_with_flags | – | deadline_near (attorney_alignment); bills_not_documented (informational); documentation_incomplete (informational) | **held_for_review → qualified_with_flags** |
| E4 | Vehicle: already hired a lawyer | Very Strong | treated | SOFT_TISSUE (self_reported) | held_for_review (represented) | yes | held_for_review | held_for_review | claimant_represented | bills_not_documented (informational); documentation_incomplete (informational) |  |
| E5 | Product: already accepted a settlement | Moderate | treated | SOFT_TISSUE (self_reported) | qualified | yes | held_for_review | held_for_review | settlement_accepted | bills_not_documented (informational); documentation_incomplete (informational) | **qualified → held_for_review** |
| E6 | Vehicle: settlement received | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | held_for_review | held_for_review | settlement_accepted | bills_not_documented (informational); documentation_incomplete (informational) | **qualified → held_for_review** |
| E7 | Vehicle: unsure whether they settled | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | settlement_status_uncertain (informational); bills_not_documented (informational); documentation_incomplete (informational) |  |
| E8 | Workplace: no sharing consent | Moderate | treated | SOFT_TISSUE (self_reported) | needs_info (sharing consent) | yes | needs_info | needs_info | sharing_consent_missing | bills_not_documented (informational); documentation_incomplete (informational); workers_comp_exclusivity (attorney_alignment) |  |
| E9 | Records on file, no HIPAA authorization | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | needs_info | medical_authorization_missing | bills_not_documented (informational); documentation_incomplete (informational) | **qualified → needs_info** |
| E10 | Invalid email | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | needs_info | needs_info | contact_invalid, email_unverified | bills_not_documented (informational); documentation_incomplete (informational) | **qualified → needs_info** |
| E11 | Fake phone 555-555-5555 | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | needs_info | needs_info | contact_invalid, phone_unverified | bills_not_documented (informational); documentation_incomplete (informational) | **qualified → needs_info** |
| E12 | Email verified, phone not verified | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | needs_info | phone_unverified | bills_not_documented (informational); documentation_incomplete (informational) | **qualified → needs_info** |
| E13 | No phone on the case | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | needs_info | phone_unverified | bills_not_documented (informational); documentation_incomplete (informational) | **qualified → needs_info** |
| E14 | Duplicate of a case submitted last week | Very Strong | treated | SOFT_TISSUE (self_reported) | blocked_at_submit (contact duplicate (409 at submit)) | yes | held_for_review | held_for_review | duplicate_case | bills_not_documented (informational); documentation_incomplete (informational) |  |
| E15 | Suspected fraud (score 60) | Very Strong | treated | SOFT_TISSUE (self_reported) | held_for_review (fraud) | yes | held_for_review | held_for_review | suspected_fraud | bills_not_documented (informational); documentation_incomplete (informational) |  |
| E16 | Conflicting: narrative describes a different incident type | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | needs_info | needs_info | conflicting_case_type | bills_not_documented (informational); documentation_incomplete (informational) | **qualified → needs_info** |
| E17 | Conflicting: "no care" but treatment listed | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | needs_info | conflicting_treatment_answers | bills_not_documented (informational); documentation_incomplete (informational) | **qualified → needs_info** |
| E18 | Slip: no treatment yet, no bills | Moderate | not_treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | no_treatment_yet (attorney_alignment); no_damages_reported (attorney_alignment); documentation_incomplete (informational) |  |
| E19 | Toxic: no care yet | Moderate | not_treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | latent_injury_unconfirmed (attorney_alignment); no_damages_reported (attorney_alignment); documentation_incomplete (informational) |  |
| E20 | Workplace: no third party named | Moderate | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational); workers_comp_exclusivity (attorney_alignment) |  |
| E21 | Assault: no property owner or security provider | Moderate | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational); third_party_defendant_unconfirmed (attorney_alignment) |  |
| E22 | Unsupported state (WY) | Very Strong | treated | SOFT_TISSUE (self_reported) | held_for_review (state WY) | yes | held_for_review | held_for_review | jurisdiction_unsupported | bills_not_documented (informational); documentation_incomplete (informational) |  |
| E23 | Wrongful death recorded with injured party "self" | Moderate | not_treated | WRONGFUL_DEATH (self_reported) | qualified | yes | needs_info | needs_info | conflicting_case_type | serious_injury_uncorroborated (informational); documentation_incomplete (informational); survivor_standing_unconfirmed (attorney_alignment) | **qualified → needs_info** |
| E24 | Represented, hold released by an admin | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational) |  |

## Vehicle scenarios from the original analysis

- Live gate today: qualified 10
- Proposed matching: qualified_with_flags 8, qualified 1, needs_info 1
- Proposed paid lead: qualified_with_flags 8, qualified 1, needs_info 1
- Routing decision changes (routes vs does not route): 1 of 10 (Q6)

| # | Scenario | Liability | Care | Injury (corroboration) | Live gate today | Ready | Matching | Paid lead | Blocking | Other flags (class) | Routing changes? |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Q1 | Rear-end, PT on 1 region, $2.5k-$10k reported | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational) |  |
| Q2 | Same, PT on 5 regions | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational) |  |
| Q3 | Minor, under $2.5k, nothing documented | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational) |  |
| Q4 | Coded herniation + MRI, $30k documented | Very Strong | treated | DISC_HERNIATION (coded) | qualified | yes | qualified | qualified | – | – |  |
| Q5 | No treatment, no bills | Very Strong | not_treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | no_treatment_yet (attorney_alignment); no_damages_reported (attorney_alignment); documentation_incomplete (informational) |  |
| Q6 | Treatment status unknown | Very Strong | unknown | SOFT_TISSUE (self_reported) | qualified | no | needs_info | needs_info | required_answers_missing, care_unknown | no_damages_reported (attorney_alignment); documentation_incomplete (informational) | **qualified → needs_info** |
| Q7 | Claimant believes they were at fault | Weak | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | liability_weak (attorney_alignment); liability_disputed (attorney_alignment); bills_not_documented (informational); documentation_incomplete (informational) |  |
| Q8 | Fault unsure, 50% comparative | Weak | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | liability_weak (attorney_alignment); liability_disputed (attorney_alignment); bills_not_documented (informational); documentation_incomplete (informational) |  |
| Q9 | Missed work, no amount (placeholder $5k) | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational) |  |
| Q10 | Surgery recommended, over $50k reported | Very Strong | treated | SOFT_TISSUE (self_reported) | qualified | yes | qualified_with_flags | qualified_with_flags | – | bills_not_documented (informational); documentation_incomplete (informational) |  |

## Self-reported diagnoses across evidence levels

| # | Evidence level | Classified as | Priced as | Corroboration | Diagnosis source | UW severity | Heuristic level | Settlement exp. | Tier | Stored dmg | Hot case | Matcher severity |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| F0 | Fracture: symptoms only (serious, no diagnosis named) | SOFT_TISSUE | SOFT_TISSUE | none | missing | Soft Tissue 20 | 2 | $17k | 1 | 0.83 | no | 0 |
| F1 | Fracture: claimant names "fracture" | BROKEN_BONE | SOFT_TISSUE | none | self_reported | Moderate 60 | 2 | $17k | 1 | 0.83 | no | 0 |
| F2 | Fracture: named + X-ray reported | BROKEN_BONE | SOFT_TISSUE | none | self_reported | Moderate 60 | 2 | $18k | 1 | 0.83 | no | 0 |
| F3 | Fracture: named + records uploaded, not read | BROKEN_BONE | SOFT_TISSUE | none | uploaded_unverified | Moderate 60 | 2 | $17k | 1 | 0.83 | no | 0 |
| F4 | Fracture: coded in records (S52.501A, X-ray 73090), $12k documented | BROKEN_BONE | BROKEN_BONE | coded | verified | Moderate-Severe 70 | 3 | $55k | 2 | 0.9 | no | 0 |
| H1 | Herniation: claimant names it | DISC_HERNIATION | SOFT_TISSUE | none | self_reported | Moderate 50 | 2 | $17k | 1 | 0.83 | no | 0 |
| H2 | Herniation: named + MRI reported | DISC_HERNIATION | SOFT_TISSUE | none | self_reported | Moderate 50 | 2 | $18k | 1 | 0.83 | no | 0 |
| H3 | Herniation: coded (M51.26, MRI 72148), $30k documented | DISC_HERNIATION | DISC_HERNIATION | coded | verified | Moderate 57 | 3 | $92k | 2 | 0.9 | no | 0 |
| T1 | Concussion: claimant names it | TBI_MILD | SOFT_TISSUE | none | self_reported | Moderate-Severe 70 | 2 | $17k | 1 | 0.83 | no | 0 |
| T2 | Concussion: coded (S06.0X0A), $8k documented | TBI_MILD | TBI_MILD | coded | verified | Moderate-Severe 77 | 2 | $90k | 2 | 0.83 | no | 0 |
| N1 | Soft tissue, narrative mentions a "broken taillight" | SOFT_TISSUE | SOFT_TISSUE | none | missing | Soft Tissue 20 | 2 | $14k | 1 | 0.83 | no | 0 |
| N2 | Soft tissue, narrative says "I thought I would die" | SOFT_TISSUE | SOFT_TISSUE | none | missing | Soft Tissue 20 | 2 | $14k | 1 | 0.83 | no | 0 |
| F5 | Fracture: named + X-ray charge on documented bills, no diagnosis code | BROKEN_BONE | SOFT_TISSUE | imaging | self_reported | Moderate 63 | 2 | $18k | 1 | 0.83 | no | 0 |
| H4 | Herniation: named + MRI charge on documented bills, no diagnosis code | DISC_HERNIATION | SOFT_TISSUE | imaging | self_reported | Moderate 53 | 2 | $18k | 1 | 0.83 | no | 0 |
| R1 | Radiculopathy: claimant names it | RADICULOPATHY | SOFT_TISSUE | none | self_reported | Moderate 55 | 2 | $17k | 1 | 0.83 | no | 0 |
| R2 | Radiculopathy: coded (M54.16), $15k documented | RADICULOPATHY | RADICULOPATHY | coded | verified | Moderate 63 | 3 | $50k | 2 | 0.9 | no | 0 |
| N3 | Narrative: "broke my windshield" | SOFT_TISSUE | SOFT_TISSUE | none | missing | Soft Tissue 20 | 2 | $14k | 1 | 0.83 | no | 0 |
| N4 | Narrative: "no fracture" (negated) | SOFT_TISSUE | SOFT_TISSUE | none | missing | Soft Tissue 20 | 2 | $14k | 1 | 0.83 | no | 0 |
| N5 | Narrative: passenger broke her arm | SOFT_TISSUE | SOFT_TISSUE | none | missing | Soft Tissue 20 | 2 | $14k | 1 | 0.83 | no | 0 |
| N6 | Narrative: prior fracture years ago | SOFT_TISSUE | SOFT_TISSUE | none | missing | Soft Tissue 20 | 2 | $14k | 1 | 0.83 | no | 0 |
| N7 | Narrative: suspected fracture | SOFT_TISSUE | SOFT_TISSUE | none | missing | Soft Tissue 20 | 2 | $14k | 1 | 0.83 | no | 0 |
| N8 | Narrative only: "I fractured my wrist", not in answers | SOFT_TISSUE | SOFT_TISSUE | none | missing | Soft Tissue 20 | 2 | $14k | 1 | 0.83 | no | 0 |
| N9 | Narrative: "it nearly killed me" | SOFT_TISSUE | SOFT_TISSUE | none | missing | Soft Tissue 20 | 2 | $14k | 1 | 0.83 | no | 0 |

Wage proof counted for routing (`wage_loss_present`) in Q9: false
