# Engineering audit — 2026-12-13 (3.3.2)

Scope: runtime, rendering, network, caching, provider concurrency, database, dependencies,
dead code, maintainability, defensive security and privacy, CI permissions, triggers, cost,
reliability, operations, coverage and docs. Base: `c49b7b6` (3.3.1). No live provider
probes, production reads or writes, captures, secrets or deployments were used.

## Fixed in this change

| # | Severity | Finding | Fix | Evidence |
|---|---|---|---|---|
| 1 | High | The service-area geometry (`lib/locationServiceAreaData.ts`, 1.18 MB of source) shipped to every browser on `/`, and was decoded at module load during hydration. Chain: `ForecastView` → `forecast/hourlyComparison` (for `kstStamp`) → `performance/hourlyAmount` → `performance/performance` → `providers/selection` → `providers/read` → `location` → `locationServiceArea` → data. Introduced by #234 and #276; contradicts "keep the geometry server-side" (AGENTS.md, ADR 0003). | `kstStamp` moved to the import-free `lib/forecast/kstStamp.ts`. New guard `lib/clientImports.test.ts` walks every `"use client"` module's runtime imports and fails on the geometry, the station catalog, `node:` builtins or `postgres`. | Guard fails on `c49b7b6` with the full chain and passes after. Clean rebuild: 0 chunks contain the SGIS payload (was 1). Measurements below. |
| 2 | Low | Open-Meteo's single retry after a 429 or 5xx left the failed response body unread, holding its connection until garbage collection. | The failed body is cancelled before the retry. | The retry test asserts `bodyUsed` and fails without the fix. |
| 3 | High | SQL contract tests truncate tables. Different URLs can point to one database. | Refuse to start when both the contract and production variables are set. | A subprocess regression test covers an omitted database name. Always use a disposable database. |
| 4 | Low | Verdict jobs in `local-performance`, `morning-forecast` and `evening-forecast` had no timeout, so a hung runner could hold for the 360-minute default. | `timeout-minutes: 5`. | YAML parsed; workflow tests pass. |
| 5 | Low | Dead code: `seedObservation` (only its own test), `clearStoredLocation` (no callers), and `public/screenshots/forecast-rain.jpg` (149 KB, unreferenced since #271). | Removed. | Repository-wide grep; type check and tests pass. |
| 6 | Docs | `VERIFYING.md` omitted the dependency compatibility test from `npm run verify`. | Corrected. | Matches `package.json`. |

### Before and after (local production build, headless Chromium, 3 runs each)

| Measure | Before (`c49b7b6`) | After |
|---|---|---|
| Client chunks containing the geometry | 1 (1.66 MB raw, 985 KB gzip) | 0 |
| All client JS chunks, raw / gzip -9 | 2.74 MB / 1.32 MB | 1.10 MB / 0.35 MB |
| JS transferred loading `/` | 1119 KB | 174 KB |
| Script time on `/` (CDP `ScriptDuration`) | 140–173 ms | 56–62 ms |
| Main-thread task time on `/` | 993–1130 ms | 553–696 ms |
| JS heap after `/` loads | 7.6 MB | 3.1 MB |
| JS transferred loading `/grades` | 1119 KB | 174 KB |

These come from a 4-CPU container against `next start`, with no network throttling. They are
not field data. Transfer and timing vary by browser, cache state and device. On `c49b7b6`, `/grades` also requested the geometry
chunk as a script. Its only internal links go to `/`, so this is most likely Next's link
prefetch; the mechanism is inferred, not traced.

## Morning capture timing

The workflow now requires a successful wait before any capture attempt.

**Problem (verified by reading the workflow).** When the `morning-forecast` wait job fails,
every attempt still runs. A failure could be a one-minute checkout timeout, setup, or the
slot-wait script. Attempt 1 then captures at about 01:30 KST with `--schedule`, which skips
the manual-hour guard. Attempt 2 also runs, because it only checks attempt 1's success. The
insert-if-absent row is permanent and is graded as the forecast a reader saw at 07:00.

**Change.** All three attempts require the wait's explicit `opened` gate, as in `evening-forecast`.

**Trade-off.** A failed wait now leaves that day with no Morning Capture rather than a
mistimed one, and a missing capture cannot be backfilled. Morning has one wait job and
no recovery stage; evening has two. The 2026-11-04 decision left the Morning Slot
unchanged, and the test this replaces pinned the ungated condition. The wiring cannot be
exercised on Actions from a branch: a mistake would show up as missing data, not as red CI.

**Evidence.** Two tests in `lib/performance/cli.test.ts` fail on the original workflow and
pass with the change: the attempt dependency and condition check, and a shell run of the
wait with a failing `node` or `sleep`.

## Additional findings

The table records the original behaviour. The following sections describe the fixes and limits.

Each of the eight findings was reproduced with an offline fixture (stubbed `fetch`, the in-memory
store, the JSDOM harness) or on a fresh disposable PostgreSQL 16 database. Ranked by impact:

| Rank | Item | Reproduction | Result | Decision |
|---|---|---|---|---|
| 1 | Capture retries re-read every provider (1) | Batch run twice on one store; the second run's provider reads fault | 2 provider reads; `capturesFaulted=2` and 2 failures although both captures are stored (`capturesExisting=0`) | **Fixed** |
| 2 | ASOS body-read failure skips retries (2) | Daily and hourly ASOS reads; the first body stream errors with `TimeoutError` after the headers | Both throw after 1 request; 2 of 3 attempts unused | **Fixed** |
| 3 | KMA reads one page of 1000 rows (6) | A 1122-row 단기예보 issue (93.5 hours, TMN/TMX) served in pages, against the same issue on one page | Only `pageNo=1` is requested; day+3 drops out of KMA's daily rows; hourly is unaffected (the horizon ends first) | **Fixed**; bound checked against the KMA horizon, not a live probe |
| 4 | An empty 초단기실황 drops KMA (5) | 실황 answers NO_DATA, 단기예보 is valid | `availability=error`, 0 hours: the valid forecast leaves the blend | **Fixed** |
| 5 | Full-precision device fix (3) | JSDOM: geolocation returns 37.5665347, 126.9779692 | Requested with `enableHighAccuracy: true, maximumAge: 0`; all 7 decimals reach `/api/local-forecast`; the server neither rounds nor coarsens (`createForecastLocation`) | **Fixed on the server**; the browser still asks for a high-accuracy fix |
| 6 | KMA cached per coordinate (4) | Two points 300 m apart in grid (60, 127) | 2 requests each; with empty newest issues, 5 each | Fixed. The second point uses cached grid weather. |
| 7 | Extra indexes | Disposable schema and query plans | Both cover primary-key columns. The seed index reverses date order. | Removed from initialization. [Existing installations](duplicate-indexes-2026-12-13.md) retain them. |
| 8 | Unbounded hourly report query (8) | 97 stations × 365 days of evening captures (35,405 rows, 13 MB) | Whole history 630–651 ms before the JavaScript filter; well inside the 15 s read timeout at this size | **Fixed** |

**Hourly report.** `loadHourlyGradingPairs(slot, from?)` applies `from` in SQL, in both stores. The amount
report passes `--from` and keeps its own filter. A 30-day report on the dataset above takes 52–59 ms
instead of 630–651 ms. Report output was compared byte for byte before and after with no bound,
`--from=2026-11-13` and `--from=2026-12-12`: all three are identical. The store contract asserts
the bound on both stores. It fails on the previous implementations and passes now: 38/38 on PostgreSQL.

## Provider and evidence fixes

Each fix has at least one regression
test that fails on the code before the fix and passes after it. Some cases only pin a preserved
fallback, and those pass on both; they are named below. Stored captures are never rewritten,
and observation faults stay faults. Provider order, timeouts and scoring rules are unchanged.
Each fix changes behaviour in the narrow way described here, so none is claimed as
behaviour-neutral. Decisions are recorded in `docs/DECISIONS.md` (2026-12-13).

| Item | Change | Regression evidence |
|---|---|---|
| Capture reruns (1) | A batch loads the station ids already stored for its slot and target date once (`loadCapturedStationIds`, both stores). Those stations count as existing captures with no provider read and no outage-breaker evidence. A failed lookup falls back to reading every station. | Four new `batch.test.ts` cases fail on the old batch: rerun, partial cohort, breaker neutrality over 30 stations, and Morning/Evening. The updated existing-capture case, which now expects no provider read, also fails there. The lookup-failure case pins the fallback and passes on both. The store contract lists stored stations on both stores, 40/40 on PostgreSQL. |
| ASOS body cut off (2) | All three ASOS loops retry a timeout, abort or network error while reading the body, within the existing attempts and timeouts. Oversize still throws at once, and a read that fails every attempt is still a fault. | One `kma.test.ts` case covers the daily, backfill-window and hourly loops. A body cut off after the headers succeeds on attempt 2; on the old code it throws after one request. The same case checks that three cut-off attempts still end as a retryable fault and that an oversized body is not retried. |
| KMA paging (6) | Later pages are read when `totalCount` exceeds the rows received, capped at three pages. All pages share the read's one 10 s deadline, so the worst case is unchanged, and each page keeps the byte limit. A failed later page leaves page 1's rows. | A five-day issue over 1000 rows keeps day+3's daily row, matches the one-page read, and runs both pages under one deadline. A single-page issue makes one request. A failed page 2 keeps page 1, and reads stop at the cap. The first and third tests fail on the old code. A per-page timeout also fails the first test. |
| Empty 실황 (5) | KMA keeps its valid 단기예보 with `current: null`. Serving takes current conditions from the next provider in order, and no forecast hour is turned into an observation. With no forecast either, the read is still an error. | Two tests: the forecast is kept, and an empty forecast is still an error. The first fails on the old code. |
| Device precision (3) | After validation, providers get latitude and longitude rounded to three decimals (`providerRequestLocation`). The KMA grid and the station match keep the exact fix. KMA uses a grid-only cache key. Other providers use the rounded point and grid. | `location.test.ts` uses a fix at 37.51051 whose rounded point lies in the next KMA row; it keeps cell (60, 125) and gets its own cache key. `localForecast.test.ts` asserts the rounded provider request and the exact evidence read. An offline run with a stubbed `fetch` and fix 37.5665347, 126.9779692 recorded the outgoing URLs. Before: Open-Meteo (forecast and ensemble), Pirate Weather, WeatherAPI and Visual Crossing carried all seven decimals. After: they carry 37.567, 126.978. KMA carries only `nx=60&ny=127` in both cases. |

**Limits.**
- KMA paging was checked against the five-day horizon (KMA press release, 2024-11-28) and
  data.go.kr's documented `numOfRows`/`pageNo`/`totalCount`, not against a live issue. It costs
  one or two extra requests only when an issue overflows a page.
- Kakao reverse geocoding still receives the exact fix, because a rounded point can name the
  neighbouring 동 near a boundary.
- Rounding moves the point sent to coordinate-based providers by up to about 70 m. A fix that
  close to one of their model-cell edges can be read from the neighbouring cell. Only the KMA
  grid and the station match are guaranteed not to move.
- `providerRequestLocation` builds a `ForecastLocation` outside `createForecastLocation` on
  purpose. It derives from an already validated location and is never validated again, because
  a rounded point can sit just outside the boundary.
- Open-Meteo is sent no elevation, so it downscales temperature with terrain height at the
  rounded point. In steep terrain that can differ slightly from the fix. This was not measured.

## Integration checks on December 14

- KMA caches by grid cell. A fixture sends two HTTP requests for the first Seoul point,
  none for a second point in its cell and two for Busan. Other providers retain coordinate keys.
- A normal 97-station catalog now takes one upsert instead of 97. A repeated ID keeps the
  sequential path and preserves the original activation date. Both stores test these cases.
- The hourly amount report rejects impossible calendar dates before opening PostgreSQL.
- Removed installation from the weekly audit after running it against the lockfile alone.
  A clean Node-only install used 26 packages and 253 MB versus 405 packages and 545 MB on macOS.
  The SQL contract and scheduled captures use that smaller install. PR verification keeps
  the full install. Schedule and cohort values enter shell steps through quoted environment variables.
- The full local gate runs the destructive SQL suite once in its dedicated step. The in-memory
  contract still runs with the library suite. The dependency review and weekly advisory thresholds stay intact.
- Kept the exported `providerBlockChances` test helper because its tests cover live edge cases.

## CI and Actions

All `uses:` lines are pinned to a commit SHA, and every checkout has `persist-credentials: false`. Workflow-level
permissions are `contents: read`, with write access only where a job needs it. No
`pull_request_target`, and no untrusted event text in shells. Public run history (API,
2026-12-13) shows `ci` medians of 193 s for pull requests (max 218 s, 5 runs) and 163 s for
pushes to main (max 212 s, 3 runs). On four inspected runs, the `verify` job's Gate step took
89–168 s, Chromium install 12–18 s and `npm ci` 6–11 s; `store-contract` ran in parallel in 29–44 s.

The local gate took 101.8 s before and 87.7 s after (browser suite about 68 s and 54 s). That is
a single run each on a shared container, so it is not claimed as a CI speed-up.

Required job names and test coverage were preserved. The browser suite is about two-thirds of the local gate,
and #253 already evaluated two workers. Splitting `verify` would rename a required check.
Caching the Playwright shell would save at most the 12–18 s install, inside run-to-run noise,
and could not be measured on Actions from this session. Scheduled workflows spend roughly
40k runner minutes a month, about 95% of it sleeping through slot waits. That cost is
inherent to the early-fire design, and on a public repository standard runners are not billed.

## Coverage and dependencies

Library suite: 590 tests and 91.8% line coverage before this change. The lowest-covered files are the
canvas engine (`waterEngine.ts`, 19%), `postgres.ts` (45%, exercised by the SQL contract
job instead) and the provider adapters' error branches. All seven runtime and eleven development
dependencies are used. The `minimatch` override is still active for
`@typescript-eslint/typescript-estree`.

## Cloud verification limits

- Gate: `scripts/check.sh` with `PERFORMANCE_STORE_CONTRACT_URL` set to a fresh disposable
  PostgreSQL **16** database. CI uses 17.
- Node 24.24.0. Playwright 1.64.1 expects Chromium headless shell build 1248; the container had
  1243, and the browser suite ran with 1248's path symlinked to it. CI installs the exact build.
- The live npm advisory audit ran as part of the full gate.
- GitHub Actions on this branch could not be observed from the session (see the PR or
  hand-off notes).
