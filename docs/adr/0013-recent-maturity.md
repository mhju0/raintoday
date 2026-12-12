# 0013 — Count only recent evidence toward provider maturity

Accepted 2026-12-12. Supersedes the cumulative eligibility assumption in
[ADR 0011](0011-widen-the-operating-window-past-the-sample-bar.md). The 60-day
window and 30-comparison minimum remain in force.

A provider returning after a gap could have five recent comparisons and 55 old
ones. Only five determined skill, yet all 60 could determine its influence.
Use the same window for both. Require at least 30 valid comparisons with wet
and dry days for each of at least two providers. Ramp to full influence at 60
using the smallest eligible sample. Leave the seven-day skill half-life and
the prospective benchmark unchanged. Missing a day can prevent full influence.
When too few providers qualify, existing seed and equal fallback rules apply.

## Read-only comparison

For targets November 12 through December 11, 2026, replayed completed station
forecasts against the same stored observations and frozen benchmark in each
variant. Used history from August 1 and limited observations to two days before
capture for 06 and one day before for 18. Bias is mean forecast minus observed
wet frequency, in percentage points. Lower Brier is better.

| Cohort | Forecasts | Changed | Active in both | Suspended in both | Brier before → after | Bias before → after |
|---|---:|---:|---:|---:|---:|---:|
| 06 | 2,508 | 442 | 442 | 2,066 | 0.080098 → 0.080109 | −0.326 → −0.337 |
| 18 | 2,496 | 301 | 301 | 2,195 | 0.071276 → 0.071269 | −0.846 → −0.863 |

All 743 active cases remained in the ramp under the new rule. Changes were
small and mixed. The reason for adoption is consistency after gaps. No overall
accuracy gain is established. The comparison uses final observations, nominal
publication cutoffs and the historical benchmark. It cannot recreate every
original publication delay or simulate future benchmark feedback. No archived
seed data was required for the evaluated cases. Preserve immutable history.
