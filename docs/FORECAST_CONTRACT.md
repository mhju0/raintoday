# Forecast contract and architecture

This reference contains the detailed behavior behind the [project overview](../README.md).

## Product contract

- Requests use the submitted coordinate, validated against the supported South Korea service area. Search results use an administrative area's representative point.
- Browser geolocation requires an explicit button press. The app does not infer location from an IP address.
- Coordinates are sent to the server and weather providers for the forecast. They are not written to the performance database. The device remembers the last selection at reduced precision; coordinate-based forecasts may be cached temporarily in server memory.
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

Probability scores use completed days, including dry days, within a 60-day operating window and a 7-day half-life. The page reports Brier scores, misses, false alarms, rainy-day amount MAE, and a separate seven-day Brier slice.

Learned influence requires at least 30 comparable captures per provider, with both wet and dry evidence. It increases gradually through 60 captures and uses provider floors and caps. A provider without sufficient history keeps a neutral share. Serving renormalizes influence across providers that supplied the requested value.

The Prospective Benchmark compares adaptive and equal forecasts stored before the outcome. It passes when enough comparable samples exist and the adaptive Brier score is no worse than the equal score, including ties. Insufficient samples or regression suspend learned weighting. The condition is checked when evidence is read.

A separate [`morning-forecast`](../.github/workflows/morning-forecast.yml) workflow takes a Morning Capture at 07:00 KST: each provider's hourly rain chances from 07:00 to midnight for the same day, frozen before any of it falls. Pirate Weather is not read, to keep within its free monthly quota. It fires at 01:30 KST and waits for 07:00, like the evening trigger; a run GitHub starts after 07:00 still captures and keeps its real time. After every station is captured, the same run reads hourly ASOS rainfall for the two newest complete KMA days and stores it per station and day; a re-read replaces the day. Nothing grades Morning Captures against it yet, and the scoring record does not show them.

An [`evening-forecast`](../.github/workflows/evening-forecast.yml) workflow takes an Evening Capture at 19:30 KST: each provider's hourly rain chances for all of tomorrow, frozen the evening before, again without Pirate Weather. It fires at 14:05 KST and waits, and it reads no observations, because the morning run already stores the hourly rainfall both are graded against. Evening Captures are graded (`lib/performance/grades.ts`, DECISIONS 2026-12-04): each provider's chance for a fixed KST 3-hour block is the highest of its three hourly chances, and is graded only when all three exist. Open-Meteo, KMA, WeatherAPI and Visual Crossing stamp the hour ending at the stamp, so a stamp at `HH:00` covers observation hour `HH-1` and the next date's `00:00` covers hour 23; Pirate Weather stamps the hour starting but has no Evening Capture and no block grade. A block is wet when the station's three hours sum to at least 0.1 mm. A dry block holding a qcFlag-9 hour beside a wet block of the same date is left out. The response's `blocks` and `grades` use the same block builder and rules: today's and tomorrow's eight blocks carry each service's chance and amount, the 오늘비 chance is their plain mean, and `grades` ranks days and blocks over the last 30 completed dates, on units every ranked provider graded, once the matched set covers 16 days with at least one wet and one dry unit. A read fault, including a missing table privilege, makes `grades.status` `unavailable` and leaves the forecast untouched. `npm run performance:hourly-grades` replays the stored record read-only.

Learned influence applies only to tomorrow. Today and days 2–7 use equal-provider averages. These records do not yet establish that 오늘비 is more accurate overall across locations and seasons.

### Archive evidence while recent records accumulate

A station can be seeded with retrospective evidence: an underlying model's day-ahead forecast from a public archive, paired with the KMA ASOS observation. This stays separate from prospective Forecast Captures:

- Seed scores use rainfall amount and rain/no-rain outcomes. They never enter the probability Brier score or Prospective Benchmark.
- Seed comparisons have their own table, without a capture group or frozen blend.
- Seed influence moves halfway from equal weights toward the weights calculated from archive scores.
- Mature recent evidence replaces the seed. Seed evidence cannot override a benchmark suspension.
- Providers without a suitable archive proxy keep a neutral share. WeatherAPI has no published model lineage with a public archive. Visual Crossing's hourly archive cost exceeds this project's backfill budget.

The forecast identifies archive-based weighting and shows provider sample counts, missed wet days and false alarms. The separate prospective comparison has its own count and verdict.

Backfill is an offline operation that writes evidence:

```bash
npm run performance:seed -- --start=2025-06-01 --end=2025-08-31
```

## User flow

1. Choose device location, search for a Korean area, or select an example.
2. Read the umbrella advice for the remainder of the KST day. The answer attributes disagreements between primary and comparable same-hour readings, and considers a blended daily total of at least 10 mm before noon. The ribbon is one horizontal scroll of eight clock-aligned three-hour blocks, starting with the current one. Each block prints its chance above a stepped waterline whose height encodes only the rainfall amount, with the mm figure and the time beneath. Each chance is the highest available hourly service average, with amber at 40% or higher. Each average requires at least two fresh numeric values aligned to the same whole hour for that metric. The 2.x ribbon keeps its own alignment table (`HOURLY_ALIGNMENT`), which does not yet follow the hour-ending rule below for WeatherAPI and Visual Crossing; the served `blocks` do. A block shows a total, and a water level, with three complete hourly amount averages; a block without one is hatched, never drawn as dry. Older responses without comparison retain the named single-provider view in the same form.
3. The selected block lists each provider's own chance and amount inline, beside the service average. A provider's chance is its highest aligned hour still ahead; its amount is summed only when all three hours are numbers. KMA bands and natively timed metrics are named but not summed. Open **이 시간대의 예보 비교** for counts, ranges and original source values for the selected absolute period. Native metric timestamps stay labeled. Comparison and retained navigation reuse the current response.
4. Compare today, tomorrow and the week. Each day card names every provider's own probability and amount. The 7-day list starts today and contains only dates a provider published, with each day's provider range and separate chance and amount contributor counts; later dates use equal averages, and only tomorrow can have performance-based or archive-based weights. No daily grade appears on the week.
5. Open tomorrow's disclosure, **{관측소} 관측소 · 최근 7일 내일 강수 확률 1위**, to see every compared provider's Brier score over the last seven completed days at the matched station and cohort, scored only on days every ranked provider forecast; the ranked set is the largest group of providers sharing enough days, then the one with the most shared days, then registry order. A leader is named only when one provider alone has the lowest score at four decimals over at least 4 matched days; ties, too few matched days and an empty week each say so instead. The leader's own forecast for tomorrow is shown separately from the blend. The ranking is display evidence and never changes the weights.
6. Open the station's [`/behind-the-data`](https://raintoday.vercel.app/behind-the-data) record from the applied weights. A record can retain the originating public area or an opaque same-tab reference. Switching the record's location leaves the forecast location unchanged. A shared station-only record offers a place choice.

The page follows the system light or dark preference. Tap a ribbon block or use the arrow keys to inspect it. The ribbon advances using the existing response. The page offers manual refresh when its day or forecast coverage expires, or when an hour-old response has no comparable values left. Labeling keeps retrieval time and observed conditions separate.

## Architecture

```mermaid
flowchart TB
  Browser["Browser /"] --> Search["/api/locations/search"]
  Browser --> Local["/api/local-forecast"]
  Browser --> Behind["/behind-the-data"]
  Behind --> Database
  Search --> Geocoding["Kakao Map administrative search · KR only"]
  Local --> Providers["Forecast provider snapshots at user coordinates"]
  Local --> Match["ASOS Station Match"]
  Match --> Database["PostgreSQL performance evidence"]
  Providers --> Blend["Equal or evidence-based influence"]
  Database --> Profile["Capture-group Brier profile and benchmark"]
  Profile --> Blend
  Blend --> Browser
  Schedule["06:10 and 18:10 KST workflow"] --> Catalog["KMA ASOS station catalog"]
  Schedule --> Captures["Immutable next-day provider captures"]
  Schedule --> Observations["Completed KMA ASOS observations"]
  Morning["07:00 KST workflow"] --> Today["Immutable rest-of-today hourly captures"]
  Evening["19:30 KST workflow"] --> Tomorrow["Immutable next-day hourly captures"]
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
| `lib/performance/recentLeader.ts` | The seven-day matched-day ranking shown on tomorrow's disclosure; never a weight input |
| `lib/performance/store.ts`, `postgres.ts` | Persistence contract and production adapter |
| `lib/performance/capture.ts`, `morning.ts`, `batch.ts` | Immutable cohort, Morning and Evening Captures, and nationwide collection |
| `lib/performance/influence.ts` | Shared blend calculation for capture and serving |
| `lib/performance/seed.ts`, `seedScore.ts`, `precipSkill.ts`, `backfill.ts` | Archive reconstruction, scoring and offline backfill |
| `lib/localForecast.ts` | Coordinate forecasts, nearby-station evidence and shared record reads |
| `lib/localForecastView.ts` | Public forecast response and display fields |
| `lib/forecast/` | Three-hour blocks and threshold-based rain windows |
| `app/api/` | Rate-limited forecast and location-search HTTP adapters |
| `app/behind-the-data`, `lib/behindTheData.ts` | Per-request scoring page and its view model |
| `lib/quotaRunway.ts` | Provider quota runway used by the service-health check |

The served surface is `/`, `/behind-the-data`, `/api/local-forecast`, `/api/locations/search`, `/icon.svg`, `/opengraph-image`, and a Korean 404 page. Retired `/atmosphere` and `/diagnostics` URLs redirect to `/`.


## Limits

- South Korea and precipitation only.
- Service-area admission uses official SGIS 시도 geometry simplified to a 10 m tolerance. Decisions within roughly 25 m of the coastline may differ from the unsimplified geometry. Manual search is country-filtered to Korea.
- ASOS is the observation network. AWS adoption remains outside the current scope.
- Scoring policy defaults are: rain at 0.1 mm; miss/false-alarm decisions at 50%; at least 30 comparable captures with both wet and dry evidence; influence ramping through 60 captures; provider influence bounded to 5–60%; and an `exp(-24 × Brier)` score transform. A test checks these documented values against the policy object.
- Station eligibility requires distance at most 100 km and elevation difference at most 400 m. The coverage study's 36 administrative centres had a maximum nearest-station distance of 30.2 km; this is not a measurement of every inhabited location. See [ADR 0005](adr/0005-station-proximity-is-language-not-eligibility.md), [ADR 0006](adr/0006-the-elevation-gate-is-non-binding.md), and the [coverage study](research/nationwide-verification-coverage.md).
- A location can have forecasts but no eligible observation station.
- Provider availability and horizon vary. Missing values are omitted, never treated as zero.
- Prospective evidence takes time to accumulate. A station uses eligible archive evidence while recent evidence is immature, and equal influence otherwise.
- Seed evidence uses underlying models, such as GFS for Pirate Weather and KMA's model for KMA, as proxies for the provider's published product.
- KMA publishes a short-term issue every three hours. When the newest one returns no data, an earlier issue is used, up to three issues back, so the KMA forecast can be up to nine hours older than usual; the page does not mark this.
- Offline backfill falls back to the committed station catalog when KMA apihub `stn_inf` is unavailable. Regenerate it with `npm run performance:catalog` before nationwide seeding.
- Weather information is not suitable for safety-critical decisions.

