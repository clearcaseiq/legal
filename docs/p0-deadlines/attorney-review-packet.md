# Filing deadline rules: attorney review

**For:** Azad
**Rule version:** `2026-12-21.1` (`api/src/lib/deadline-engine.ts`, PR #27)
**Status: not attorney-approved.** Prepared by an AI coding assistant from official legislative text. Please check each rule against the source, not against this summary.

## What is needed from you

For each rule in the checklist at the end: approve, correct or reject it. Approval covers this rule version only. If a rule changes, the version changes and it needs review again.

## How to read the dates

| Date | Meaning |
| --- | --- |
| Earliest | Shortest reading of the facts and law. New deadline tasks use this date. |
| Applied | The reading the recorded facts support. |
| Latest | Longest plausible reading. "Open" means the software cannot bound it. |

A case is called expired only after the latest date passes. Even then it goes to manual review and is not rejected. Docketed dates are never moved by the software.

## Florida

| Rule | Period used | Source |
| --- | --- | --- |
| F1. Negligence accruing on or before March 24, 2023 | 4 years | Former Fla. Stat. § 95.11(3)(a); ch. 2023-15, § 28 |
| F2. Negligence accruing after March 24, 2023 | 2 years | Fla. Stat. § 95.11(5)(a); ch. 2023-15, § 28 |
| F3. Medical malpractice | 2 years from incident or discovery; 4-year outer limit; up to 7 with fraud or concealment; minors to 8th birthday | § 95.11(5)(c) |
| F4. Wrongful death | 2 years from death; earliest date runs from injury | § 95.11(5)(e) |
| F5. Public entity | Written claim within 3 years (2 for wrongful death) | § 768.28(6)(a), (14) |
| F6. Product and dog bite | 2 years docketed, 4 years shown as latest | § 95.11(3)(d), (e), (5)(a) |
| F7. Minors, not medical malpractice | Date unchanged; latest extended to 7 years | § 95.051(1)(i) |

## Louisiana

| Rule | Period used | Source |
| --- | --- | --- |
| L1. General tort arising before July 1, 2024 | 1 year | Former La. C.C. art. 3492; Acts 2024, No. 423, § 3 |
| L2. General tort arising after July 1, 2024 | 2 years | La. C.C. art. 3493.1; Acts 2024, No. 423 |
| L3. General tort arising **on** July 1, 2024 | 1 year docketed, 2 years shown as latest | Same; the text does not settle this day |
| L4. Wrongful death and survival, death on or after August 1, 2025 | Longer of 1 year from death and 2 years from injury; 1 year from death docketed | La. C.C. arts. 2315.1, 2315.2; Acts 2025, No. 176 |
| L5. Wrongful death and survival, earlier death | 1 year from death. The longer period is shown as latest if the claim had not prescribed by August 1, 2025 | Same |
| L6. Medical malpractice | 1 year from act or discovery, at most 3 years from the act, including minors | La. R.S. 9:5628 |

## California

| Rule | Period used | Source |
| --- | --- | --- |
| C1. Injury and wrongful death | 2 years | Code Civ. Proc. § 335.1 |
| C2. Medical malpractice, adult | 1 year from discovery, at most 3 years from injury | § 340.5 |
| C3. Medical malpractice, minor | 3 years from the act; under 6, the later of that and the 8th birthday | § 340.5 |
| C4. Minors, not medical malpractice | 2 years from 18th birthday; not applied to public entities | § 352 |
| C5. Public entity | Written claim within 6 months | Gov. Code § 911.2 |

## Example cases

Produced by the software as of December 21, 2026. "Your answer" is blank for you.

| # | Facts | Earliest | Applied | Latest | Public entity claim | Your answer |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | FL auto, March 24, 2023 | 2027-03-24 | 2027-03-24 | 2027-03-24 | | |
| 2 | FL auto, March 25, 2023 | 2025-03-25 | 2025-03-25 | 2025-03-25 | | |
| 3 | FL auto, "March 2023", day unknown | 2025-03-25 | 2025-03-25 | 2027-03-24 | | |
| 4 | FL auto, May 10, 2025, public entity | 2027-05-10 | 2027-05-10 | 2029-05-10 | 2028-05-10 | |
| 5 | FL malpractice, February 1, 2024, discovered June 1, 2025 | 2026-02-01 | 2027-06-01 | 2031-02-01 | | |
| 6 | FL death April 15, 2025, injured March 1, 2025 | 2027-03-01 | 2027-04-15 | 2027-04-15 | | |
| 7 | FL product, June 1, 2024 | 2026-06-01 | 2026-06-01 | 2028-06-01 | | |
| 8 | LA auto, June 30, 2024 | 2025-06-30 | 2025-06-30 | 2025-06-30 | | |
| 9 | LA auto, July 1, 2024 | 2025-07-01 | 2025-07-01 | 2026-07-01 | | |
| 10 | LA auto, July 2, 2024 | 2026-07-02 | 2026-07-02 | 2026-07-02 | | |
| 11 | LA death September 1, 2025, injured July 1, 2025 | 2026-09-01 | 2027-07-01 | 2027-07-01 | | |
| 12 | LA death May 10, 2025, injured May 1, 2025 | 2026-05-10 | 2026-05-10 | 2027-05-01 | | |
| 13 | LA malpractice, March 1, 2024, discovered June 1, 2026, child born 2015 | 2025-03-01 | 2027-03-01 | 2027-03-01 | | |
| 14 | CA auto, August 31, 2025, public entity | 2027-08-31 | 2027-08-31 | 2027-08-31 | 2026-02-28 | |
| 15 | CA malpractice, February 1, 2025, discovered October 1, 2025 | 2026-02-01 | 2026-10-01 | 2028-02-01 | | |
| 16 | CA malpractice, May 1, 2024, child born March 15, 2021 | 2025-05-01 | 2029-03-15 | 2029-03-15 | | |
| 17 | CA auto, May 1, 2024, child born March 15, 2012 | 2026-05-01 | 2032-03-15 | 2032-03-15 | | |
| 18 | No state recorded | none | none | none | | |

## Questions we could not settle

1. **Louisiana, July 1, 2024 (example 9).** One year or two for an injury on the effective date itself?
2. **Louisiana Act 176 (example 12).** Does it reach deaths before August 1, 2025 that had not yet prescribed?
3. **Louisiana medical malpractice deaths.** Should these stay at one year from death? They are not separated from other deaths today.
4. **Florida medical malpractice (example 5).** Is it right to show the seven-year fraud limit as the latest date when no fraud is alleged? It keeps old cases out of "expired".
5. **Florida wrongful death (example 6).** Is docketing two years from injury, not death, too cautious?
6. **California discovery outside malpractice.** It is not modeled. Should a recorded discovery date keep such a case out of "expired"?

## Known limits

- Other states use a general table that has not been checked against statutes. Every such date carries a warning.
- Not modeled: incapacity, defendant's absence, bankruptcy, military service, pre-suit notice tolling, estoppel, contractual limits, federal claims and maritime law.
- Public entity claim dates exist only for California and Florida.
- Weekends and court holidays are not applied. The calendar date is shown.
- Facts come from claimants and may be wrong or incomplete.

## Checklist

Record approval here, or in a signed copy kept with this version.

| Rule | Approve / correct / reject | Correction | Initials and date |
| --- | --- | --- | --- |
| F1 | | | |
| F2 | | | |
| F3 | | | |
| F4 | | | |
| F5 | | | |
| F6 | | | |
| F7 | | | |
| L1 | | | |
| L2 | | | |
| L3 | | | |
| L4 | | | |
| L5 | | | |
| L6 | | | |
| C1 | | | |
| C2 | | | |
| C3 | | | |
| C4 | | | |
| C5 | | | |

Name, bar number and state: ______________________  Rule version: ______________  Date: ____________
