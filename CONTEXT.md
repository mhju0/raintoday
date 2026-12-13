# 오늘비

오늘비 presents a South Korea local rain forecast whose provider influence can adapt to recently observed performance at a nearby official station. The exact-coordinate forecast and station-based evidence are distinct concepts and must remain visibly distinct.

## Language

**Forecast Location**:
The user-selected coordinate where every provider forecast is requested. Validation, the KMA grid and the station match use it exactly; coordinate-based providers are sent it rounded to three decimals.
_Avoid_: User station, saved location

**Location Candidate**:
A selectable, fully qualified Korean administrative or legal area with a representative coordinate and source-scoped identity.
_Avoid_: Search hit, exact location

**Area Representative**:
The provider-supplied coordinate used as the Forecast Location after a Location Candidate is selected. It represents the named area, not the user's position.
_Avoid_: User location, neighborhood center

**Device Location Selection**:
A Forecast Location supplied by browser geolocation together with the browser's temporary horizontal-accuracy estimate.
_Avoid_: Exact address, saved location

**Observation Station**:
An official KMA station supplying completed precipitation ground truth.
_Avoid_: User location, exact local weather

**Station Match**:
The nearest active observation station that passes distance and elevation representation gates for a Forecast Location.
_Avoid_: Nearest station, local truth

**Capture Cohort**:
One next-day forecast issue group, named for the scheduled 06 or 18 KST slot it belongs to. Cohorts are evaluated independently. The label identifies the slot, not the clock hour a capture was taken at: the scheduler is best-effort and can start a run hours late, so lead time varies within a cohort. The Recent Performance Profile measures that spread rather than assuming it away.
_Avoid_: Morning data, forecast batch, fixed issue hour

**Morning Capture**:
One immutable set of provider rain chances and amounts for the rest of the day, hour by hour from 07:00 through the hour ending at midnight KST, taken at the Morning Slot for an Observation Station before any of that rain is observed. It leaves out Pirate Weather, whose free quota covers only the cohorts. It targets the day it is taken on, has no Capture Cohort and no learned blend, and is stored apart from Forecast Captures. It is graded against hourly observations for its window, never the day's total.
_Avoid_: 07 cohort, same-day cohort, today's capture

**Evening Capture**:
One immutable set of provider rain chances and amounts for all of tomorrow, hour by hour, taken at the Evening Slot for an Observation Station. It leaves out Pirate Weather for the same quota reason as a Morning Capture, has no Capture Cohort and no learned blend, and is stored apart from both Forecast Captures and Morning Captures. It is graded against hourly observations, as the evening-before moment for each hour of the target day.
_Avoid_: 19 cohort, evening cohort, next-day hourly cohort

**Hourly Observation**:
One station's ASOS rainfall for one KMA day, hour by hour: the 24 hours ending 01:00 through 24:00 KST, the span the daily total covers. It is the ground truth for Morning and Evening Captures. An hour ASOS published no row for is unknown, never dry. The hourly service publishes up to yesterday only, so a day is readable two calendar days after it.

**Morning Slot**:
07:00 KST, the moment a reader decides about an umbrella for the day. A Morning Capture keeps the time it was actually taken; one taken well after the slot is a different, easier forecast.
_Avoid_: Morning cohort

**Evening Slot**:
19:30 KST, when the Evening Capture freezes tomorrow hour by hour. It follows the 18 cohort's slot rather than sharing it, so the two runs do not read every provider at once.
_Avoid_: Evening cohort

**Forecast Capture**:
One immutable set of next-day provider predictions and prospectively frozen blend outputs for an Observation Station and Capture Cohort.
_Avoid_: Current forecast, historical API response

**Completed Comparison**:
A Forecast Capture joined to the later station-day observation for its target date.
_Avoid_: Accuracy sample when the observation is missing

**Seed Comparison**:
One retrospective day-ahead provider forecast, rebuilt from a public archive and joined to the station-day observation for its target date. Carries an amount but no probability, no Capture Cohort, and no frozen blend, so it is never a Forecast Capture and never enters the Prospective Benchmark.
_Avoid_: Backfilled capture, historical forecast, synthetic sample

**Provider Fault**:
A compared provider whose read failed, as distinct from one that had nothing to publish. A fault refuses the Forecast Capture outright, because a capture is frozen and never rewritten, so one short a provider is permanent and indistinguishable from an honest one. A missing credential is an absence, not a fault.
_Avoid_: Missing provider, provider outage, skipped source

**Recent Performance Profile**:
The cohort-specific provider metrics, evidence state, effective weights, prospective benchmark, and any retrospective seed evidence for one Observation Station.
_Avoid_: Accuracy ranking, trained model

**Recent Record**:
The last seven completed days of next-day probability scores at one Observation Station and Capture Cohort, ranked only on days every ranked provider forecast. Display evidence on tomorrow's card; it never sets Effective Influence.
_Avoid_: Best provider, accuracy winner, ranking weights

**Effective Influence**:
The normalized provider weights actually used for the current request after evidence gates and present-provider renormalization.
_Avoid_: Accuracy percentage, confidence

**Equal Fallback**:
Equal influence among providers with valid current values when local evidence is missing, insufficient, suspended, or unavailable.
_Avoid_: Zero state, failed forecast

**Prospective Benchmark**:
The adaptive and equal-weight probabilities frozen before outcomes and later scored on the identical completed comparison set. The adaptive side is the weighted blend the evidence would serve, frozen even while it is suspended.
_Avoid_: Backtest, simulated improvement

**Benchmark Suspension**:
The state that prevents learned influence when the prospective adaptive blend regresses against equal weighting or lacks enough fair comparisons. A live verdict, so Seed Comparisons never lift it.
_Avoid_: Provider failure, no forecast
