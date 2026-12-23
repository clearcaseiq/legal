## Qualification: production gate today vs proposed separated qualification

| # | Scenario | Liability grade | Care | Injury (source) | Stored overall / liab / caus / dmg | Gate case score | Passes gate today | Hot case | Proposed outcome | Proposed flags | Changes? |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Q1 | Rear-end, PT on 1 region, $2.5k-$10k reported | Very Strong | treated | SOFT_TISSUE (self-reported) | 0.38 / 0.85 / 0.69 / 0.83 | 0.84 | yes | no | route_flagged | bills not documented | **route → route_flagged** |
| Q2 | Same, PT on 5 regions | Very Strong | treated | SOFT_TISSUE (self-reported) | 0.38 / 0.85 / 0.76 / 0.9 | 0.88 | yes | no | route_flagged | bills not documented | **route → route_flagged** |
| Q3 | Minor, under $2.5k, nothing documented | Very Strong | treated | SOFT_TISSUE (self-reported) | 0.32 / 0.85 / 0.63 / 0.77 | 0.81 | yes | no | route_flagged | bills not documented | **route → route_flagged** |
| Q4 | Coded herniation + MRI, $30k documented | Very Strong | treated | DISC_HERNIATION (corroborated) | 0.66 / 0.85 / 0.81 / 0.95 | 0.9 | yes | no | route | – |  |
| Q5 | No treatment, no bills | Very Strong | not_treated | SOFT_TISSUE (self-reported) | 0.29 / 0.85 / 0.58 / 0.72 | 0.79 | yes | no | needs_info | – | **route → needs_info** |
| Q6 | Treatment status unknown | Very Strong | unknown | SOFT_TISSUE (self-reported) | 0.29 / 0.85 / 0.58 / 0.72 | 0.79 | yes | no | needs_info | – | **route → needs_info** |
| Q7 | Claimant believes they were at fault | Weak | treated | SOFT_TISSUE (self-reported) | 0.1 / 0 / 0.69 / 0.83 | 0.41 | yes | no | route_flagged | liability weak; bills not documented | **route → route_flagged** |
| Q8 | Fault unsure, 50% comparative | Weak | treated | SOFT_TISSUE (self-reported) | 0.1 / 0 / 0.69 / 0.83 | 0.41 | yes | no | route_flagged | liability weak; bills not documented | **route → route_flagged** |
| Q9 | Missed work, no amount (placeholder $5k) | Very Strong | treated | SOFT_TISSUE (self-reported) | 0.38 / 0.85 / 0.69 / 0.83 | 0.84 | yes | no | route_flagged | bills not documented | **route → route_flagged** |
| Q10 | Surgery recommended, over $50k reported | Very Strong | treated | SOFT_TISSUE (self-reported) | 0.42 / 0.85 / 0.81 / 0.95 | 0.9 | yes | no | route_flagged | bills not documented | **route → route_flagged** |

## Self-reported diagnoses across evidence levels

| # | Evidence level | Classified as | Priced as | Corroboration | Diagnosis source | UW severity | Heuristic level | Settlement exp. | Tier | Stored dmg | Hot case | Matcher severity |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| F0 | Fracture: symptoms only (serious, no diagnosis named) | SOFT_TISSUE | SOFT_TISSUE | none | missing | Soft Tissue 20 | 2 | $17k | 1 | 0.83 | no | 0 |
| F1 | Fracture: claimant names "fracture" | BROKEN_BONE | BROKEN_BONE | none | self_reported | Moderate 60 | 2 | $48k | 2 | 0.83 | no | 0 |
| F2 | Fracture: named + X-ray reported | BROKEN_BONE | BROKEN_BONE | none | self_reported | Moderate 60 | 2 | $51k | 2 | 0.83 | no | 0 |
| F3 | Fracture: named + records uploaded, not read | BROKEN_BONE | BROKEN_BONE | none | uploaded_unverified | Moderate 60 | 2 | $48k | 2 | 0.83 | no | 0 |
| F4 | Fracture: coded in records (S52.501A, X-ray 73090), $12k documented | BROKEN_BONE | BROKEN_BONE | coded | verified | Moderate-Severe 70 | 3 | $55k | 2 | 0.9 | no | 0 |
| H1 | Herniation: claimant names it | DISC_HERNIATION | SOFT_TISSUE | none | self_reported | Moderate 50 | 2 | $17k | 1 | 0.83 | no | 0 |
| H2 | Herniation: named + MRI reported | DISC_HERNIATION | SOFT_TISSUE | none | self_reported | Moderate 50 | 2 | $18k | 1 | 0.83 | no | 0 |
| H3 | Herniation: coded (M51.26, MRI 72148), $30k documented | DISC_HERNIATION | DISC_HERNIATION | coded | verified | Moderate 57 | 3 | $92k | 2 | 0.9 | no | 0 |
| T1 | Concussion: claimant names it | TBI_MILD | SOFT_TISSUE | none | self_reported | Moderate-Severe 70 | 2 | $17k | 1 | 0.83 | no | 0 |
| T2 | Concussion: coded (S06.0X0A), $8k documented | TBI_MILD | TBI_MILD | coded | verified | Moderate-Severe 77 | 2 | $90k | 2 | 0.83 | no | 0 |
| N1 | Soft tissue, narrative mentions a "broken taillight" | BROKEN_BONE | BROKEN_BONE | none | missing | Moderate 60 | 3 | $42k | 2 | 0.9 | no | 0 |
| N2 | Soft tissue, narrative says "I thought I would die" | SOFT_TISSUE | SOFT_TISSUE | none | missing | Soft Tissue 20 | 2 | $14k | 1 | 0.83 | no | 0 |

Wage proof counted for routing (`wage_loss_present`) in Q9: false
