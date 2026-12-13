# Forecast contract and architecture

This reference contains the detailed behavior behind the [project overview](../README.md).

## Product contract

- Requests use the submitted coordinate, validated against the supported South Korea service area; coordinate-based providers receive it rounded to three decimals while the KMA grid and station match use it exactly. Search results use an administrative area's representative point.
- Browser geolocation requires an explicit button press. The app does not infer location from an IP address.
- Coordinates are sent to the server, and to weather providers rounded to three decimal places, for the forecast. They are not written to the performance database. The device remembers the last selection at reduced precision; coordinate-based forecasts may be cached temporarily in server memory.
- Performance evidence comes from a KMA ASOS Station Match: local at up to 25 km, regional beyond 25 km within the existing 100 km eligibility limit. Conditions there can differ from those at the selected location.
- Probability accuracy and rain-amount error are scored separately.
- Tomorrow uses recent-performance weights only when evidence and benchmark checks pass. While recent evidence is immature, eligible archive evidence can provide a limited adjustment. Otherwise the responding providers receive equal influence.
- An unavailable provider is omitted. An unavailable evidence store causes equal weighting; a forecast that cannot be loaded displays an error and retry control.

## How recent performance works

The [`local-performance`](../.github/workflows/local-performance.yml) workflow collects for a 06:10 and an 18:10 KST slot. GitHub starts schedules hours late, so the evening trigger fires at 12:40 KST and the run waits until 18:10 before it reads anything; the morning trigger fires at 06:10 and has started between 08:10 and 11:31. The early trigger does not guarantee the slot: on October 13, 2026 GitHub started the evening run at 20:06 KST, so it captured about two hours late. For each active KMA ASOS station it can read, a run:

1. stores completed daily observations, using yesterday for the 18 KST group and two days back for the 06 KST group;
2. captures provider forecasts for the next day;
3. computes the adaptive and equal-weight forecasts before the outcome exists;
4. stores the immutable forecasts and station-day observations in PostgreSQL.

Morning and evening capture groups are scored separately. A group identifies the scheduled slot; collection may start late. Evening captures taken before October 13, 2026 started between 22:00 and 04:00 KST, and those that began after midnight forecast a day later than the rest; they stay in the record unchanged and leave the 60-day window by mid-December. The scoring record reports the measured time between collection and the target day. Providers within a capture share the collection time, but their different update schedules and forecast horizons can still affect the comparison. [Issue 118](https://github.com/mhju0/raintoday/issues/118) records the investigation and decision.

The morning group reads an older observation date because the previous day's ASOS summary may not yet be published. Observation request failures are faults, never missing observations or dry days. Transient failures receive bounded retries; rejected credentials are not retried.

The station catalog is the collector's only KMA apihub request. If catalog retries fail, collection can continue using stored stations without activating or retiring any. Forecast providers and the data.go.kr observation API are read separately.

A compared provider's read fault prevents that capture from being stored. A retry cannot fill in an immutable capture later. The run tolerates a limited share of failed captures and allows up to five fresh-runner attempts, targeting 0, 10, 25, 40 and 55 minutes from the first attempt. The authoritative verdict fails if no attempt succeeds. An outage breaker can abandon an already-failing pass after sustained transport faults; abandoned work cannot make a cohort pass. See [operations](OPERATIONS.md) for recovery details.

Probability scores use completed days, including dry days, within a 60-day operating window and a 7-day half-life. The profile computes Brier scores, misses, false alarms, rainy-day amount MAE and a seven-day Brier slice. The public grades have a separate 30-day window.

Learning requires two eligible providers. Each needs 30 valid comparisons including both wet and dry days in the 60-day scoring window. Learned influence ramps from zero at 30 to full at 60, using the smallest sample among eligible providers. Older comparisons contribute neither maturity nor skill. A provider without sufficient history keeps a neutral share. Serving renormalizes influence across providers that supplied the requested value. A projected 60% share can therefore become 85.7% when only that provider and a 10% provider remain. Reads from 06:00 up to 18:00 KST use cohort 06. Other reads, including after midnight, use cohort 18.

New captures freeze the serving probability and influence, including any eligible seed adjustment, separately from the seed-free candidate. The Prospective Benchmark compares adaptive and equal forecasts stored before the outcome. The adaptive side is the performance-weighted blend each capture freezes whether or not it was served (`candidateProbability`, since 3.2.0; older captures use the served blend), so a suspension can lift on new evidence. It passes when enough comparable samples exist and the adaptive Brier score is no worse than the equal score, including ties. Insufficient samples or regression suspend learned weighting. The condition is checked when evidence is read.

A separate [`morning-forecast`](../.github/workflows/morning-forecast.yml) workflow takes a Morning Capture at 07:00 KST: each provider's available hourly rain chances and amounts for the rest of the same day, from the 07:00 window through midnight. Pirate Weather is not read, to keep within its free monthly quota. It fires at 01:30 KST and waits for 07:00, like the evening trigger; a run GitHub starts after 07:00 still captures and keeps its real time. After every station is captured, the same run reads hourly ASOS rainfall for the two newest complete KMA days and stores it per station and day; a re-read replaces the day. The offline `performance:hourly-amounts` report evaluates Morning Captures. The public grades use Evening Captures, paired with the observations collected by this morning job.

An [`evening-forecast`](../.github/workflows/evening-forecast.yml) workflow takes an Evening Capture at 19:30 KST: each provider's hourly rain chances and amounts for all of tomorrow, frozen the evening before, again without Pirate Weather. It fires at 10:05 KST and waits in two stages, and it reads no observations, because the morning run already stores the hourly rainfall both are graded against. Evening Captures are graded (`lib/performance/grades.ts`, DECISIONS 2026-12-04): each provider's chance for a fixed KST 3-hour block is the highest of its three hourly chances, and is graded only when all three exist. Serving and grading interpret Open-Meteo, KMA, WeatherAPI and Visual Crossing as hour-ending (an empirical choice for the latter two), so a stamp at `HH:00` covers observation hour `HH-1` and the next date's `00:00` covers hour 23; Pirate Weather stamps the hour starting but has no Evening Capture and no block grade. A block is wet when the station's three hours sum to at least 0.1 mm. A dry block holding a qcFlag-9 hour beside a wet block of the same date is left out. The response's `blocks` and `grades` use the same block builder and rules: today's and tomorrow's eight blocks carry each service's chance and amount, the 오늘비 chance is their plain mean, and `grades` ranks days and blocks over the last 30 completed dates, on units every ranked provider graded, once at least two providers share 16 or more matched days with at least three distinct wet days and one dry unit. A read fault, including a missing table privilege, makes `grades.status` `unavailable` and leaves the forecast untouched. `npm run performance:hourly-grades` replays the stored record read-only.

For the current block only, chance can use the remaining reported hours. A service contributes an amount only with three exact values, including earlier hours still published in the same fresh response. A missing hour or a band never becomes zero.

Learned influence applies only to tomorrow. Today and days 2–7 use equal-provider averages. These records do not yet establish that 오늘비 is more accurate overall across locations and seasons.

### Archive evidence while recent records accumulate

A station can be seeded with retrospective evidence: an underlying model's day-ahead forecast from a public archive, paired with the KMA ASOS observation. This stays separate from prospective Forecast Captures:

- Seed scores use rainfall amount and rain/no-rain outcomes. They never enter the probability Brier score or Prospective Benchmark.
- Seed comparisons have their own table, without a capture group or frozen blend.
- Seed influence moves halfway from equal weights toward the weights calculated from archive scores.
- Mature recent evidence replaces the seed. Seed evidence cannot override a benchmark suspension.
- Providers without a suitable archive proxy keep a neutral share. WeatherAPI has no published model lineage with a public archive. Visual Crossing's hourly archive cost exceeds this project's backfill budget.

The profile distinguishes archive influence from prospective performance. The prospective comparison has its own count and verdict.

Backfill is an offline operation that writes evidence:

```bash
npm run performance:seed -- --start=2025-06-01 --end=2025-08-31
```

## User flow

The page follows ADR 0012.

1. A first visit opens on the landing page: search for a Korean area, use the device location, or pick an example place (서울, 부산, 제주, 강릉). A returning visitor opens at the last place, unless the address names a place (`?lat&lon&name&area`), which always wins. `?choose=1` reopens the landing page.
2. The forecast opens on one answer: today's or tomorrow's blended chance, printed as a percentage, with an umbrella line at two levels (60% and up, 35–59%, below 35%). Tomorrow may use performance or archive weights; every other day is an equal average. When the 성적표 has a single daily leader under its gate, tomorrow's view names it below the hourly comparison. Without a single leader, nobody is named.
3. The 3-hour blocks (`blocks`, fixed KST 00–03 … 21–24 per date) are gauges filled to the block's chance, with a dashed 60% line, each labelled with its range on one line (3–6시). The gauges use fewer columns when the available width or text size requires it. On 오늘 the row is 앞으로 24시간: it starts at the block the live clock is in, drops blocks as they end and continues into tomorrow's blocks, up to eight, with the first one after midnight marked 내일; the current block is marked 지금. Other days show their eight fixed blocks. If no block is left, 오늘 falls back to its fixed blocks with past ones faded. A block's chance is the mean of the services' block chances (each the highest aligned hour in the block); its amount is the mean of the services' complete three-hour sums. Tap a block or use the arrow keys to see each service's own chance and amount beside 오늘비's. Missing values print "—".
4. The week lists up to seven published days; selecting a day compares each service's whole-day chance and amount.
5. The 성적표 (`/grades`) scores each service over the last 30 completed days at the matched Observation Station, for days (cohort 18) and for 3-hour blocks (Evening Captures), on a 0–100 scale with 비 올 때 맞힘 (hit rate, POD) / 안 올 때 빗나감 (false positive rate, POFD) rates at 35% using the displayed whole percentage, ranked only when the matched set covers at least 16 days for two or more providers, including three distinct rainy dates and at least one dry unit (DECISIONS 2026-12-04). It also shows each service's share in tomorrow's blend, the last seven days of what 오늘비 said against what happened, and how grading works. `/behind-the-data` redirects to it permanently.

The page follows the system light or dark preference. It offers a manual refresh when the day changes or a refresh fails, and labels a service whose values are not fresh.

## Architecture

```mermaid
flowchart TB
  Browser["Browser /"] --> Search["/api/locations/search"]
  Browser --> Local["/api/local-forecast"]
  Search --> Geocoding["Kakao Map administrative search · KR only"]
  Local --> Providers["Forecast provider snapshots at user coordinates"]
  Local --> Match["ASOS Station Match"]
  Match --> Database["PostgreSQL performance evidence"]
  Providers --> Blend["Equal or evidence-based influence"]
  Database --> Profile["Capture-group Brier profile and benchmark"]
  Profile --> Blend
  Blend --> Browser
  Schedule["06:10 and 12:40 KST triggers → 06:10 and 18:10 slots"] --> Catalog["KMA ASOS station catalog"]
  Schedule --> Captures["Immutable next-day provider captures"]
  Schedule --> Observations["Completed KMA ASOS observations"]
  Morning["01:30 KST trigger → 07:00 slot"] --> Today["Immutable rest-of-today hourly captures"]
  Evening["10:05 KST trigger → 19:30 slot"] --> Tomorrow["Immutable next-day hourly captures"]
  Morning --> HourlyASOS["Two completed hourly ASOS days"]
  HourlyASOS --> Database
  Today --> Database
  Tomorrow --> Database
  Catalog --> Database
  Captures --> Database
  Observations --> Database
```

| Module | Responsibility |
| --- | --- |
| `lib/location.ts` | Service-area admission before KMA grid conversion or provider requests |
| `lib/exampleLocations.ts` | Tested examples using Kakao representative points |
| `lib/providers/` | Provider snapshots and the ordered registry shared by capture and serving |
| `lib/performance/performance.ts` | Scores, evidence requirements, weights and the Prospective Benchmark |
| `lib/performance/grades.ts`, `rankedSet.ts` | The 30-day daily and 3-hour grades behind the 성적표 and the badge; never a weight input |
| `lib/performance/store.ts`, `postgres.ts` | Persistence contract and production adapter |
| `lib/performance/capture.ts`, `morning.ts`, `batch.ts` | Immutable cohort, Morning and Evening Captures, and nationwide collection |
| `lib/performance/influence.ts` | Shared blend calculation for capture and serving |
| `lib/performance/seed.ts`, `seedScore.ts`, `precipSkill.ts`, `backfill.ts` | Archive reconstruction, scoring and offline backfill |
| `lib/localForecast.ts` | Coordinate forecasts, in-flight station and profile reads, and a ten-minute grade cache |
| `lib/localForecastView.ts` | Public forecast response and display fields |
| `lib/forecast/answerBlocks.ts` | The served 3-hour answer blocks |
| `components/rain/`, `lib/ui/` | The landing, forecast and 성적표 pages and their display helpers |
| `app/api/` | Rate-limited forecast and location-search HTTP adapters |
| `lib/quotaRunway.ts` | Provider quota runway used by the service-health check |

The served surface is `/`, `/grades`, `/api/local-forecast`, `/api/locations/search`, `/icon.svg`, `/opengraph-image`, and a Korean 404 page. Retired `/atmosphere` and `/diagnostics` URLs redirect to `/`, and `/behind-the-data` to `/grades`.


## Limits

- South Korea and precipitation only.
- Service-area admission uses official SGIS 시도 geometry simplified to a 10 m tolerance. Decisions within roughly 25 m of the coastline may differ from the unsimplified geometry. Manual search is country-filtered to Korea.
- ASOS is the observation network. AWS adoption remains outside the current scope.
- Scoring policy defaults are: rain at 0.1 mm; miss/false-alarm decisions at 50%; at least 30 comparable captures with both wet and dry evidence inside the 60-day window; influence ramping through 60 captures; provider influence bounded to 5–60%; and an `exp(-24 × Brier)` score transform. A test checks these documented values against the policy object.
- Station eligibility requires distance at most 100 km and elevation difference at most 400 m. The coverage study's 36 administrative centres had a maximum nearest-station distance of 30.2 km; this is not a measurement of every inhabited location. See [ADR 0005](adr/0005-station-proximity-is-language-not-eligibility.md), [ADR 0006](adr/0006-the-elevation-gate-is-non-binding.md), and the [coverage study](research/nationwide-verification-coverage.md).
- A location can have forecasts but no eligible observation station.
- Provider availability and horizon vary. Missing values are omitted, never treated as zero.
- Prospective evidence takes time to accumulate. A station uses eligible archive evidence while recent evidence is immature, and equal influence otherwise.
- Seed evidence uses underlying models, such as GFS for Pirate Weather and KMA's model for KMA, as proxies for the provider's published product.
- KMA publishes a short-term issue every three hours. When the newest one returns no data, an earlier issue is used, up to three issues back, so the KMA forecast can be up to nine hours older than usual; the page does not mark this.
- Offline backfill falls back to the committed station catalog when KMA apihub `stn_inf` is unavailable. Regenerate it with `npm run performance:catalog` before nationwide seeding.
- Weather information is not suitable for safety-critical decisions.

