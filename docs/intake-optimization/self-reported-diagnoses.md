# Self-reported diagnoses: how they drive injury type and value

Analysis only; no valuation change. Measured on the integration branch with `api/src/qualification.bench.test.ts`. All scenarios are auto rear-end in Los Angeles, CA, with the other party at fault, urgent care, $2.5k–$10k reported bills, and "serious" severity unless stated.

## How the injury type is chosen
`getPrimaryInjury` in `underwriting-engine.ts` matches regular expressions against the claimant's diagnosis answers **and the whole text of the case, including the free-text narrative**. The first match wins, in this order:
1. death;
2. spinal cord;
3. brain injury (TBI);
4. "fracture", "broken bone" or the bare word "broken";
5. radiculopathy;
6. herniation;
7. bulge;
8. otherwise, soft tissue.

Diagnosis codes from records override the text when they point to a more severe injury.

Only imaging-dependent diagnoses are valued as soft tissue until something objective corroborates them: herniation, bulge, radiculopathy and mild TBI. A fracture is not on that list.

## Benchmark across evidence levels

| # | Evidence level | Classified as | Priced as | Corroboration | Diagnosis source | Underwriting severity | Heuristic level | Settlement exp. | Tier |
|---|---|---|---|---|---|---|---|---|---|
| F0 | Fracture symptoms only, no diagnosis named | Soft tissue | Soft tissue | none | missing | 20 | 2 | $17k | 1 |
| F1 | Claimant names "fracture" | Fracture | **Fracture** | none | self-reported | 60 | 2 | **$48k** | **2** |
| F2 | Named + X-ray reported | Fracture | Fracture | none | self-reported | 60 | 2 | $51k | 2 |
| F3 | Named + records uploaded, not read | Fracture | Fracture | none | uploaded | 60 | 2 | $48k | 2 |
| F4 | Coded in records (S52.501A, X-ray 73090), $12k documented | Fracture | Fracture | coded | verified | 70 | 3 | $55k | 2 |
| H1 | Claimant names herniation | Herniation | Soft tissue | none | self-reported | 50 | 2 | $17k | 1 |
| H2 | Named + MRI reported | Herniation | Soft tissue | none | self-reported | 50 | 2 | $18k | 1 |
| H3 | Coded (M51.26, MRI 72148), $30k documented | Herniation | Herniation | coded | verified | 57 | 3 | $92k | 2 |
| T1 | Claimant names concussion | Mild TBI | Soft tissue | none | self-reported | 70 | 2 | $17k | 1 |
| T2 | Coded (S06.0X0A), $8k documented | Mild TBI | Mild TBI | coded | verified | 77 | 2 | $90k | 2 |
| N1 | Soft tissue; narrative mentions a "broken taillight" | **Fracture** | **Fracture** | none | missing | 60 | **3** | **$42k** | **2** |
| N2 | Soft tissue; narrative says "I thought I would die" | Soft tissue | Soft tissue | none | missing | 20 | 2 | $14k | 1 |

## Findings
1. **An uncorroborated fracture is valued at 87% of a coded one.**
   - Typing "fracture" moves the case from $17k (F0) to $48k (F1) and from Tier 1 to Tier 2. Records with a fracture code reach $55k (F4).
   - Herniation and concussion behave as intended. Self-reported, they are valued as soft tissue ($17k) until coded ($92k and $90k).
2. **A word in the narrative can classify the injury.**
   - "Broken taillight" (N1) makes a soft-tissue claim a fracture: $42k, Tier 2, heuristic severity 3.
   - The narrative also reaches the death pattern ("death", "fatal", "deceased") and the TBI pattern ("concussion").
   - "Die" does not match (N2), but "the other driver nearly caused my death" would.
3. **Uploaded-but-unread records (F3) and a reported X-ray (F2) change nothing.** That is correct: neither is corroboration until the record is read.
4. **The underwriting severity score already separates the levels** (60 self-reported vs 70 coded), but the settlement prices the injury type, and the type is not marked down.
5. **Attorney matching sees severity 0 for every scenario** (see the qualification analysis, defect 1). Neither the claimant's answer nor the codes reach the attorney severity filter.

## Options
These need a decision; none were implemented.

**Option A (recommended): treat fractures like the other imaging-dependent diagnoses.**
- Without a fracture code, a fracture or X-ray bill, or attorney confirmation, value the case as soft tissue.
- Keep the classification visible as "Fracture (self-reported)". The attorney case facts already show this.
- Benchmark effect:
  - F1–F3 move from about $48k (Tier 2) to about $17k (Tier 1);
  - F4 is unchanged;
  - no scenario with documentation changes.

**Option B: a partial value for a self-reported fracture.** Price it between soft tissue and fracture (for example, the bulge level) until corroborated. This is a smaller swing but an arbitrary midpoint.

**Narrative fix (needed under either option):**
- Classify from the diagnosis answers and record codes only, not from the narrative. The narrative can still raise a "possible fracture mentioned" prompt for the claimant to confirm.
- Benchmark effect: N1 returns to soft tissue ($17k, Tier 1).

**Either option needs:**
- a before/after run of the valuation and qualification benchmarks;
- a count of stored cases whose injury type came from narrative text or a self-reported fracture, which requires a read-only query against production;
- the same no-automatic-backfill handling as the other valuation changes: existing cases change only when they are next recalculated.
