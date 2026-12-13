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
| 3 | Low | `storeContract.test.ts` truncates whatever `PERFORMANCE_STORE_CONTRACT_URL` names, and nothing stopped it from naming the production database. | The suite refuses before registering any test when the contract URL names the same host, port and database as `PERFORMANCE_DATABASE_URL`, regardless of credentials or options. | On a disposable PostgreSQL 16: a matching URL ran 0 tests and the rows survived. With a different `PERFORMANCE_DATABASE_URL` set, and with it unset, the suite passed 38/38. |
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
not field data. The transfer reduction carries over directly to devices; the time
reductions scale with device speed. On `c49b7b6`, `/grades` also requested the geometry
chunk as a script. Its only internal links go to `/`, so this is most likely Next's link
prefetch; the mechanism is inferred, not traced.

## Proposed, needs owner sign-off: gate the Morning Capture on its wait

This is the branch's last commit, kept separate so it can be dropped.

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

## Reported, not changed

These change what providers receive, cache identity, blend membership, evidence-collection
semantics, schemas or schedules. Each needs an owner decision. Items 1–10 come from subagent code
reading. Their file references were spot-checked; their runtime impact was not reproduced.

1. **Retries re-read every provider for stations already captured** (`capture.ts`, `batch.ts`). Each retry attempt re-reads every compared provider for up to about 97 stations. That is five providers for cohorts and evening; Pirate Weather is excluded from the Morning Slot. Pirate Weather's monthly quota is the tight one. A provider fault on an already-stored station can turn a run red. A fix is to query the existing station IDs first; that changes capture flow and fault accounting.
2. **An ASOS body-read failure skips the in-loop retry** (`lib/performance/kma.ts`, both observation loops). A mid-body abort throws past the attempt loop, and is counted as a transport failure without a recovery-pass retry. The failure stays a fault either way; making it retryable changes how the outage breaker sees it.
3. **Device fixes are sent at full GPS precision** (`LocationSearch.tsx`, `enableHighAccuracy: true`). The exact point reaches five providers and Kakao, and is also the forecast cache key. Rounding it to the storage precision (3 decimals, about 110 m) would reduce third-party precision and improve cache sharing, but it moves the forecast point.
4. **KMA cache keyed by coordinate, not grid cell** (`providers/read.ts`, `providers/kma.ts`). Points in the same 5 km cell repeat 2–5 data.go.kr calls, including the empty-issue fallback.
5. **One empty 초단기실황 response drops KMA from the blend** (`kma.ts`, missing `T1H` throws). This changes blend membership.
6. **KMA `numOfRows: 1000` reads page 1 only** and never checks `totalCount`. This is not verifiable without a live probe.
7. **Duplicate indexes**: `performance_observations_station_date` duplicates the primary key, and `performance_seed_station_date` is redundant with it. Removing them is a schema change needing a backup and `DROP INDEX CONCURRENTLY`.
8. **`loadHourlyGradingPairs` has no bound in SQL**: fixed in the follow-up below.
9. **Station sync** makes about 97 sequential upserts per attempt; a single `unnest` insert would do.
10. **Hardening only**: `${{ inputs.cohort }}` and `${{ github.event.schedule }}` are interpolated into `run:`. Neither is attacker-controlled (a choice input needing write access, and the workflow's own cron), but they could move to `env:`. In the morning and evening workflows the step timeouts add up to more than their job timeouts.
11. **`providerBlockChances`** is exported only for tests, but its tests pin edge cases of the live `blockChance`/`hoursByIndex`. Kept.

## Follow-up: the eight pending findings reproduced offline

Every pending item from items 1–8 was reproduced with an offline fixture (stubbed `fetch`, the in-memory
store, the JSDOM harness) or on a fresh disposable PostgreSQL 16 database. Ranked by impact:

| Rank | Item | Reproduction | Result | Decision |
|---|---|---|---|---|
| 1 | Capture retries re-read every provider (1) | Batch run twice on one store; the second run's provider reads fault | 2 provider reads; `capturesFaulted=2` and 2 failures although both captures are stored (`capturesExisting=0`) | Pending: capture flow, provider calls and fault accounting |
| 2 | ASOS body-read failure skips retries (2) | Daily and hourly ASOS reads; the first body stream errors with `TimeoutError` after the headers | Both throw after 1 request; 2 of 3 attempts unused | Pending: retry eligibility and outage-breaker accounting |
| 3 | KMA reads one page of 1000 rows (6) | A 1122-row 단기예보 issue (93.5 hours, TMN/TMX) served in pages, against the same issue on one page | Only `pageNo=1` is requested; day+3 drops out of KMA's daily rows; hourly is unaffected (the horizon ends first) | Pending: provider requests. Whether real issues exceed 1000 rows needs a live probe |
| 4 | An empty 초단기실황 drops KMA (5) | 실황 answers NO_DATA, 단기예보 is valid | `availability=error`, 0 hours: the valid forecast leaves the blend | Pending: blend membership |
| 5 | Full-precision device fix (3) | JSDOM: geolocation returns 37.5665347, 126.9779692 | Requested with `enableHighAccuracy: true, maximumAge: 0`; all 7 decimals reach `/api/local-forecast`; the server neither rounds nor coarsens (`createForecastLocation`) | Pending: privacy, and the cache key's documented "never merges two distinct coordinates" |
| 6 | KMA cached per coordinate (4) | Two points 300 m apart in grid (60, 127) | 2 requests each; with empty newest issues, 5 each | Pending: provider requests and the same cache-identity rule |
| 7 | Duplicate indexes (7) | Schema from `initialize()`, compared through `pg_index` | `performance_observations_station_date` and `performance_seed_station_date` have their primary keys' exact columns | Pending: schema |
| 8 | Unbounded hourly report query (8) | 97 stations × 365 days of evening captures (35,405 rows, 13 MB) | Whole history 630–651 ms before the JavaScript filter; well inside the 15 s read timeout at this size | **Fixed** |

**Fix for item 8.** `loadHourlyGradingPairs(slot, from?)` applies `from` in SQL, in both stores. The amount
report passes `--from` and keeps its own filter. A 30-day report on the dataset above takes 52–59 ms
instead of 630–651 ms. Report output was compared byte for byte before and after with no bound,
`--from=2026-11-13` and `--from=2026-12-12`: all three are identical. The store contract asserts
the bound on both stores. It fails on the previous implementations and passes now: 38/38 on PostgreSQL.

## CI and Actions

All `uses:` lines are pinned to a commit SHA, and every checkout has `persist-credentials: false`. Workflow-level
permissions are `contents: read`, with write access only where a job needs it. No
`pull_request_target`, and no untrusted event text in shells. Public run history (API,
2026-12-13) shows `ci` medians of 193 s for pull requests (max 218 s, 5 runs) and 163 s for
pushes to main (max 212 s, 3 runs). On four inspected runs, the `verify` job's Gate step took
89–168 s, Chromium install 12–18 s and `npm ci` 6–11 s; `store-contract` ran in parallel in 29–44 s.

The local gate took 101.8 s before and 87.7 s after (browser suite about 68 s and 54 s). That is
a single run each on a shared container, so it is not claimed as a CI speed-up.

No CI structure change was made. The browser suite is about two-thirds of the local gate,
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

## Verification limits

- Gate: `scripts/check.sh` with `PERFORMANCE_STORE_CONTRACT_URL` set to a fresh disposable
  PostgreSQL **16** database. CI uses 17.
- Node 24.24.0. Playwright 1.64.1 expects Chromium headless shell build 1248; the container had
  1243, and the browser suite ran with 1248's path symlinked to it. CI installs the exact build.
- The live npm advisory audit ran as part of the full gate.
- GitHub Actions on this branch could not be observed from the session (see the PR or
  hand-off notes).
