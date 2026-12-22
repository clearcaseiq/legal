# Deadline safety defects for Jira

Project `CP`, type Bug, labels `deadline-safety`, `auto-created`. Prepared locally because the Jira connection is unavailable. Search for duplicates before creating. All fixes are in PR #27, which is **not merged or deployed**, so production still has every defect below.

| # | Priority | Summary | Effect | Fix |
| --- | --- | --- | --- | --- |
| 1 | Highest | Louisiana cases before July 2024 show a two-year deadline | The deadline can be shown a year late | One-year rule by incident date |
| 2 | Highest | Florida negligence cases before March 25, 2023 show two years | Live claims can be treated as expired | Four-year rule by incident date |
| 3 | Highest | Cases calculated as expired are turned away with no attorney review | Viable claims can be lost | Expired and unknown cases go to manual review |
| 4 | Highest | Attorney workstream assumes two years in every state | Attorney can see a wrong date | Uses the server's date |
| 5 | High | Lead quality and urgent list assume one year in every state | Urgency is wrong | Uses the shared engine |
| 6 | High | Missing state defaults to California on import and intake | Wrong state's deadline | No default; attorney review |
| 7 | High | Louisiana wrongful death ignores the 2025 amendment and date of death | Wrong start date and period | Act 176 rules, earliest date docketed |
| 8 | High | Malpractice deadlines ignore outer limits and rules for minors | Dates can be too late | FL, LA and CA limits applied |
| 9 | High | Public entity claim deadline shown on only one screen, and only for California | A six-month claim can be missed | CA and FL claim dates come from the shared engine and appear in deadline tasks |
| 10 | Medium | Claimant screens leave out recorded facts | Claimant and attorney can see different dates | Same facts sent to the same engine |
| 11 | Medium | Month-only dates are treated as an exact day | Deadline can be late by weeks | Every day in the month is checked |
| 12 | Medium | Periods are calculated as fractions of a year | Off by a day or more | Calendar arithmetic |
| 13 | Medium | API tests could reach the shared QA database and live services | Risk of test data in QA or real messages being sent | Isolated settings and throwaway database |

**Acceptance for each:** the example cases in `attorney-review-packet.md` match, an attorney has approved the rule version, and the production assessment has been reviewed.

## Follow-up, not fixed in PR #27

- **PR #22:** a failed read of deadline history looks the same as "never verified". Fix before that PR merges. Priority High.
- **Other states:** general table not checked against statutes. Priority High.
