# Operating 오늘비

The project is maintained for correctness, security and provider compatibility.
New features need an explicit scope decision. Security support covers current `main`;
see the [reporting policy](../.github/SECURITY.md).

PR CI runs `npm run test:dependency-audit` (offline validator tests) and the separate
required Dependency review check. The weekly `dependency-audit` workflow runs
`npm run audit:dependencies`, the complete `npm audit --json --audit-level=high` with
developer, optional and peer dependencies included. Any high/critical finding, malformed
report or command failure fails that run. There is no exception list; lower-severity findings stay visible in the output.
The temporary braces exception (GHSA-vfj7-8cjw-p6xm) expired on 2026-10-25 and was removed
after the Next.js 16.4.3 upgrade cleared the chain.

The audit validator accepts dependency cycles only when their severity can be traced
to a real advisory. Missing dependency references, unanchored cycles, contradictory
severities and invalid reported effects still fail. npm can omit reverse `effects`
entries, so the validator checks the entries it supplies without requiring a complete
reverse map. This compatibility rule does not exempt any high/critical finding.
Package-level `range` strings can be empty, as emitted by npm's range simplifier;
missing or non-string ranges still fail, and direct-advisory ranges remain nonempty.

## Routine review

The `maintenance` workflow runs after collection/health runs and every six hours.
It opens or updates one incident per failing workflow and closes it after a fresh
successful monitored run. Collection monitoring uses scheduled runs only; service
health monitoring also accepts manual read-only checks. The weekly `dependency-audit` run is
monitored the same way: a failed audit opens or updates its incident, the next successful
run (scheduled or manual) closes it, and no completed run in 8 days counts as missing. It flags a missing completed collection after 18 hours,
measured from when the last one finished, and a missing health check after 10 hours, including disabled workflows. The evening
collection is triggered at 12:40 KST and shows as in progress, in its `wait` job, until
18:10 KST; that is not a hang. When GitHub starts it after 18:10 the wait is zero and the
capture is late (October 13, 2026: started 20:06 KST). `morning-forecast` is triggered at
01:30 KST and waits in the same way until 07:00 KST; it is flagged after 30 hours without a
completed scheduled run. After every station's Morning Capture it reads ASOS hourly
rainfall for the two newest complete days, so an ASOS failure fails the run without
delaying a capture. `evening-forecast` is triggered at 10:05 KST and waits until 19:30 KST
to take every station's Evening Capture of tomorrow, hour by hour; it reads no
observations and is flagged after 30 hours without a completed scheduled run. Its two wait
jobs split the potentially 9-hour-25-minute wait so neither exceeds the hosted runner's
six-hour limit. The first sleeps at most five hours; the final wait must finish before
any capture attempt can run. If the first wait fails, the final wait can recover only
when the remaining delay fits its 330-minute sleep budget; otherwise the run fails
without writing an early capture. GitHub created all six runs on October 29–November 3
after the old 19:30 target, with trigger delays of 5 hours 44 minutes to 8 hours 16 minutes.
The earlier trigger absorbs those observed delays, but a longer delay, a dropped schedule
or a runner outage can still make a capture late or missing. Check stored `captured_at`
values after the next scheduled run; setup and provider reads also take time.
The workflow also
creates weekly and monthly review issues; an unfinished checklist remains open
instead of being duplicated. Check off each task with evidence before closing it.

Service health now flags even one missing provider. The site can remain usable
while this check is red. A collection failure still refuses faulted forecast captures.

- Weekly: inspect failed `local-performance`, `morning-forecast`, `evening-forecast`, `service-health` and `dependency-audit` runs, provider gaps,
  Dependabot PRs and Vercel/Neon usage. Check the final attempt and stored coverage for the intended date.
- Monthly and before significant data changes: take a private backup and restore it to
  an isolated database. Check provider accounts' credential expiry dates and quotas.
- After deployment: open a forecast and its scoring record, check headers and errors,
  then confirm the next scheduled service-health result. Never collect extra production
  evidence as a deployment test.
- When recent samples mature: inspect one real station/cohort's mode, benchmark,
  sample counts and effective weights. Record the seed-to-live transition without
  forcing it or promising a date. The benchmark can legitimately retain equal weighting.

GitHub Actions notifications depend on the owner's account settings. Watch this repository
for workflow failures and verify delivery in GitHub notification settings. These are
best-effort checks, not an on-call service or an uptime guarantee.

Three services outside GitHub watch the live site. They live in the owner's accounts and
are not configured from this repository:

- UptimeRobot requests the home page every 5 minutes and emails the owner when it stops
  answering. It cannot see a provider or database failure behind a normal page; that is
  `service-health`'s job.
- Sentry project `raintoday` receives uncaught browser errors from `raintoday.vercel.app`
  only (`instrumentation-client.ts`). Server errors stay in Vercel's logs. A browser with a
  tracker blocker sends nothing.
- Vercel Web Analytics and Speed Insights report visits and page speed from real visitors.
  NEXT_PUBLIC_ACTION_METRICS=1 enables counts of Seoul guide clicks and three-hour comparisons.
  Events contain no custom fields. Only the root or /seoul is sent with each action.

GitHub can disable scheduled workflows in public repositories after 60 days without
repository activity. A monitor on GitHub cannot report a platform-wide outage or its
own disabled schedule. Keep an independent monthly calendar reminder to visit Actions,
check `maintenance` itself and re-enable schedules when necessary. See
[GitHub's schedule limitations](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).

## Check capture coverage

Run `npm run performance:coverage` with a database role that can read all three
capture tables. Use the collector environment if the web role lacks Morning
Capture access. The command opens read-only sessions, makes no provider calls
and prints one JSON object per slot. It checks the last 14 closed collection
dates in Korea. Morning forecasts target the collection date, so the last
closed target is yesterday. Daily 06, daily 18 and Evening forecasts target
the next day, so the last closed target is today.

Each day shows the number of stations with a capture and the earliest capture
time in KST. Exit 0 means every target has at least one station. Exit 1 means a
whole target is missing. Exit 2 means at least one slot could not be read and
takes precedence over missing dates. A partial station count still needs the
usual failure review. The report does not measure observation availability.

After a successful scheduled collection, one read-only aggregate query checks
the two latest closed targets for that slot. A warning annotation identifies
gaps or an unreadable check. It does not mark the capture failed, trigger
retries or open an incident. Review annotations alongside workflow freshness.
A run delayed past midnight can be green while skipping a target date. Compare
the first capture time with the job start and the intended slot. Do not replay
missed forecasts. If no job starts, use the existing stale-run monitor.

## Incident response

1. Open the linked run and distinguish configuration, transport, quota, database and
   code failures. A timeout before connection is not proof that an API key expired.
   Observation logs retain safe transport causes without request URLs or keys.
2. For an upstream outage, retain the incident and inspect the next scheduled cohort.
   The collector makes at most five fresh-runner attempts, separated in time as
   well as by machine: attempts 2–5 target 10, 25, 40 and 55 minutes after
   collection began before they probe. The offsets are measured from attempt 1, so
   a slow first failure does not collapse the spacing, and an attempt whose offset
   has already passed probes immediately. Checkout, setup, spacing, preflight,
   install and capture have individual timeouts so an ordinary step hang can hand
   off to the next runner, and each retry's job budget covers its own wait.
   Before installing dependencies, each runner makes up to four credential-free
   10-second requests to the exact ASOS endpoint, spaced 20 seconds apart; a
   reachable route answers the first and waits for nothing.
   Any HTTP response proves that transport path is reachable; it does not prove that
   credentials, the database, other providers or the eventual capture will work.
   After 12 consecutive station transport failures for a source with no successful
   read in that pass, the outage breaker abandons further work for that source.
   Abandoned observations/captures are reported separately and fail the cohort.
   Even one unresolved provider fault fails the attempt. Check the Incomplete
   capture annotation for station IDs and FAILURES for provider causes. Fresh
   runners skip saved forecasts for the same target but repeat observation reads.
   Exhausting all attempts fails the workflow and triggers maintenance monitoring.
   If later reads show that a failed phase has recovered, the batch waits past the
   provider failure cooldown and retries eligible earlier failures once before
   changing runners.
   Successful records are not revisited; unresolved failures still fail the cohort
   under the existing rules. Authentication, parsing and database errors are not
   treated as recoverable observation transport failures.
   Do not dispatch missed cohorts, substitute dry observations, overwrite captures,
   or drop required providers to make a run pass.
3. For credentials, renew access in the provider account, update every consuming
   secret store, redeploy if needed and perform read-only health checks. API Hub
   station access does not imply permission for its forecast APIs.
4. For a code regression, reproduce it with a focused test, fix it in a PR, pass the
   required checks and confirm deployment. Dependency failures go through the same
   review; the maintenance workflow never generates or merges arbitrary fixes.
5. For database trouble, check Neon availability and connection/role settings first.
   Restore only after backing up the current state and rehearsing in isolation.
6. Record recovery and any permanent evidence gaps. Closing the automated incident
   means the workflow recovered, not that every missed station or date was restored.

September 6 incident: `apis.data.go.kr` connections timed out from the local probe,
and scheduled collection and the served KMA forecast failed as well. A separate
HTTPS probe reached `apihub.kma.go.kr`. Its documented forecast endpoints rejected
the current API Hub key with HTTP 403, so no gateway switch was made. The next scheduled
cohort recovered that night. The 403 was later traced to the account never being approved
for forecast endpoints (see Credentials below), not to the key or its expiry.
This identifies the failing connection boundary, not the provider's internal root cause.

September 13 incident, run #64: the first collector attempt and its single fresh-runner
retry both exhausted their capture windows. The first reported transport timeouts for
all 97 ASOS observations and provider faults for all 97 forecast captures; the retry
also stored no cohort evidence. The next scheduled run recovered on its retry. Run #64
did not record the first runner's egress address, so it does not establish that the two
attempts used distinct addresses or locate the fault inside GitHub or KMA. The transport
preflight and third runner reduce time spent on a known-bad ASOS route; they cannot
guarantee collection when failures are correlated or occur after that probe. A hard
GitHub job or runner timeout marks the workflow cancelled; GitHub retains that final
state even if a later attempt captures successfully.

September 15 incident: [collection run 34910557704](https://github.com/mhju0/raintoday/actions/runs/34910557704)
rejected two unreachable runners. The middle runner reached ASOS, then lost early
station reads before recovering: it saved 77 observations and 69 captures, leaving
20 observation failures and 28 refused captures. The collector now gives those
failed reads one recovery pass on a runner that has demonstrated progress. The pass
keeps the original cohort and dates and never overwrites existing captures.

[Health run 34900117003](https://github.com/mhju0/raintoday/actions/runs/34900117003)
received HTTP 200 with Visual Crossing missing. Health checks now confirm an
incomplete forecast once after the provider failure-cache cooldown. They still
require all five expected providers and a valid probability. Since 3.0.0 they
check what the page shows instead of the retired ribbon: all eight of tomorrow's
3-hour blocks carry a chance and at least one carries an amount, and the 성적표 can
read both its daily and its hourly records (a ready 성적표 without an hourly table
fails, which is how a missing read grant on the hourly tables shows). Logs include
block coverage, hourly source freshness, the station-evidence reason and the grade
table states. Intentional equal weighting or an ineligible station can pass.
Database access and configuration faults fail the check.
The script logs the first incomplete result before retrying and the final coverage after recovery.

Credential-free [runner diagnostics](https://github.com/mhju0/raintoday/actions/runs/34972383553)
reached ASOS with both Node 24 and IPv4 curl on three runners. These samples do not
identify the earlier network failure or justify forcing a different IP family.
Recovery tests use fixtures; never dispatch an extra production cohort to test them.

September 18 incident: [collection run 35351001382](https://github.com/mhju0/raintoday/actions/runs/35351001382)
stored 93 observations and 93 captures, but ended with seven errors whose messages
were blank and one Open-Meteo provider fault. The first runner collected those
records; the subsequent two runners failed the KMA preflight. The PostgreSQL driver
can produce a blank top-level `AggregateError` when every
candidate socket fails before connecting; this mechanism was reproduced separately,
but the historical run does not contain enough detail to prove it caused all seven
errors. Collector database diagnostics now retain credential-redacted child causes.
The collector also retries the exact observation write, capture write or completed-
comparison read once after one second only when every error leaf proves a pre-connect
socket refusal, timeout or unreachable host/network. SQL and authentication errors,
unknown or mixed aggregates, and failures after a connection was established remain
terminal. At the time of this incident, initialization and catalog operations did not opt in.
Since #171, initialization, station listing and catalog synchronization also use this
pre-connect-only retry. Seed writes and other callers remain outside it. There are no schema changes and no historical records are rewritten.

September 19 incident: [collection run 35444845449](https://github.com/mhju0/raintoday/actions/runs/35444845449)
captured nothing. All three runners failed the credential-free ASOS preflight with
`request timed out` from three distinct egress addresses — `20.120.164.100`,
`4.246.135.198` and `40.75.131.21` — so no key, database or provider was involved.
The same endpoint answered a local probe with HTTP 401 in about 50ms.

The run's entire retry budget ran from 13:07:50 to 13:09:13, so three fresh runners
sampled one 83-second moment of the route and treated it as permanent. Earlier runs
show that route flapping on a much shorter scale than the collector allowed for:
run 34910557704 lost a runner at 23:49:49 and reached ASOS from a second twelve
seconds later, and run 35351001382 was reachable at 13:34:33 and gone by 13:37:56.
This also qualifies #103's conclusion that a blackout follows the egress address;
that holds for a sustained outage, but the flap observed here is partly time-bound,
and three addresses inside 83 seconds is close to one sample either way.

Attempts are now separated in time as well as by machine, and the preflight spreads
up to four probes across about 90 seconds instead of two inside 20. Neither change
reruns a missed cohort, relabels one, or relaxes a required provider or the
observation failure rules: a scheduled cohort is never refused on the hour, so a
capture that lands later is still evidence for the slot it was issued in. A run
whose route is down for the full spread still fails, which is the intended outcome.

### September 23 correction to the outage interpretation

The early "all-provider egress blackout" diagnosis in #175 was superseded by the
provider-level log review. Pirate Weather and WeatherAPI succeeded; KMA and part of
Open-Meteo failed. Repeated ~19-minute attempts measured the collector's own full
station walk, not the duration of a network outage. They also delayed the intended
retry offsets. PR #177 added the outage breaker and expanded the schedule to five
attempts so abandoning a pass early would not shorten the recovery window.

A later successful collection proves recovery for that run, not the breaker under
an outage. No real outage has exercised the breaker at this review. Do not infer
an outage's cause or duration from job wall time alone. Earlier incident entries
above retain what was known at their dates; this correction and the current
incident-response procedure take precedence.

## Credentials and request limits

Vercel production and preview use `raintoday_web`, a SELECT-only PostgreSQL role with
access to the performance tables the site reads: the original four, plus
`performance_evening_captures` and `performance_hourly_observations` (granted 2026-12-04
with the owner's approval, for the 3-hour 성적표). It has no grant on
`performance_morning_captures`, which nothing served reads yet; grant SELECT when
something does. The serving adapter also requests read-only
sessions, a 15-second statement timeout and a 10-second idle transaction timeout.
GitHub Actions retains the separate collector credential. Only scheduled collection needs
`KMA_APIHUB_KEY` and `KMA_OBSERVATION_API_KEY`; they do not belong in Vercel.

Rotate a key in every store that consumes it, then deploy and inspect the relevant
scheduled health result. Do not paste credentials into issues, logs or command arguments.
No date can be inferred from a key itself, so the 활용기간 end dates are recorded in
`CREDENTIAL_EXPIRIES` (`lib/maintenance.ts`) and the maintenance workflow opens a
renewal issue 30 days out and escalates it at 7. Read from the portals 2026-09-07:

| Variable | Subscription | Portal | 만료예정일 |
| --- | --- | --- | --- |
| `KMA_SHORT_TERM_API_KEY` | 기상청_단기예보 조회서비스 | data.go.kr | 2028-03-27 |
| `KMA_OBSERVATION_API_KEY` | 기상청_지상(종관, ASOS) 일자료 조회서비스 | data.go.kr | 2028-06-18 |
| `KMA_OBSERVATION_API_KEY` | 기상청_지상(종관, ASOS) 시간자료 조회서비스 (read 2026-10-21) | data.go.kr | 2028-10-21 |
| `KMA_APIHUB_KEY` | 지상관측 지점정보 조회 (`stn_inf`) | apihub.kma.go.kr | 2028-08-19 |

Renewal is a person's job in the portal and is invisible from CI, so the issue closes
by hand; update the table and `CREDENTIAL_EXPIRIES` together when it does.

The account also holds approved subscriptions this project no longer calls: 기상특보
(retired with the second KMA key), 레이더영상 and apihub 레이더 강수량(HSR) (retired
with the radar routes), and 한국환경공단 에어코리아 대기오염정보. They are deliberately
absent from the table — let them lapse rather than renewing them.

The apihub account is approved for `stn_inf` station-information endpoints and radar
only. That is the documented reason the September 6 forecast probe returned HTTP 403:
the key was never approved for forecast endpoints, so no expiry or rotation would have
changed the result. Treat the apihub forecast fallback as unavailable until a
corresponding 활용신청 is approved.

Pirate Weather allows 10,000 calls a month. Collection spends one per station per cohort
run, 194 a day. The Morning and Evening Slots omit Pirate Weather
(`MORNING_SKIPPED_PROVIDERS` in `lib/performance/morning.ts`). The health script
counts the nominal 06:10 and 18:10 KST slots before the provider's header-based
reset and adds the existing 1,000-call visitor reserve. Slots at reset belong to
the next period. The forecast excludes delayed work, retries and visitor usage
beyond the reserve, so it estimates runway from known scheduled work.
[Pirate Weather quota headers](https://docs.pirateweather.net/en/latest/API/alerts-flags-errors/)

Application limits are process-local. The Vercel firewall's **Dynamic request volume**
rule answers `/api/` traffic above 150 requests per IP per 60 seconds with Deny (403); the
owner switched it from Log on October 21, 2026. The 429 action requires the Pro plan. Inspect the [firewall traffic](https://vercel.com/mhju0s-projects/raintoday/firewall)
before changing enforcement. Test a restrictive rule in preview before production.
Vercel counters are regional; neither these rules nor caches guarantee a provider budget.

## Backup and restore

Use PostgreSQL client tools matching the server major version (18 at this review).
Keep credentials in a protected environment or password file and backups outside Git.
For Neon, verify the public TLS connection (`PGSSLMODE=verify-full` and a trusted root
store, such as `PGSSLROOTCERT=system`). The compute's `show ssl` value describes its
internal side of Neon's proxy and does not establish the client's wire encryption.

```sh
umask 077
# PGHOST, PGDATABASE, PGUSER and authentication come from the private environment.
pg_dump --format=custom --no-owner --no-acl --file="$BACKUP_FILE"
# Restore only into a NEW, isolated database; change the connection environment first.
pg_restore --exit-on-error --no-owner --no-acl --dbname="$RESTORE_DATABASE" "$BACKUP_FILE"
```

Verify station, capture, observation and seed row counts and deterministic row checksums.
Set both sessions to UTC before comparing timestamp representations, and order rows with
`COLLATE "C"`. Initialise the restore cluster with `initdb --locale=C`: Neon runs
`C.UTF-8`, and under a macOS default locale (`en_US.UTF-8`) the row-to-text rendering
double-quotes some Hangul station names, so identical data produces a different checksum.
On September 28, 2026, a private backup restored successfully into local PostgreSQL 18:
97 stations, 6,565 captures, 3,860 observations and 8,822 seed comparisons matched the
source by count and checksum (the September 6 backup matched 97, 3,077, 1,746 and 8,822).
This proves that backup's recovery, not a future backup or a managed retention policy.
The Neon dashboard showed a six-hour history retention window on September 6, 2026.
This is short-term recovery, not a substitute for private backups. With monthly manual
backups, an older incident could lose up to a month of evidence; take backups more often
if that loss is unacceptable. Recheck retention after plan or project-setting changes.

`PERFORMANCE_STORE_CONTRACT_URL` is only for a separate disposable test database.
Its suite truncates tables. Never use the production or recovery database for that suite.

## Deployment and rollback

Server functions run in Seoul (`regions` in `vercel.json`); the Hobby plan allows one
region. The `x-vercel-id` response header names the entry and function regions, for
example `icn1::icn1`.

Dependabot opens security-fix PRs only. Routine npm and GitHub Actions version
updates are disabled with `open-pull-requests-limit: 0`; the required schedule
entries do not enable routine PRs while that limit is zero. Keep vulnerability
alerts and Dependabot security updates enabled in repository settings. Review
ordinary upgrades quarterly or when a compatibility fix or support deadline
requires one.

The minimatch override applies only to the affected `>=7 <11.0.1` family. Legacy
lint plugins retain their callable 3.x API; typescript-estree uses the patched named
API. `npm run test:dependency-compatibility` exercises those resolutions and real
lint-rule branches in local verification and CI. Recheck consumer APIs before
broadening a transitive override. TypeScript 7 and ESLint 10 remain held by lint-stack
peer compatibility; Node type definitions follow the Node 24 runtime. Postgres.js 4
requires a separate review of its parameter-inference and transaction changes.

PRs require `verify`, `store-contract` and `Dependency review`. Patch/minor Dependabot
updates with one verified Dependabot commit can enable auto-merge after those checks;
majors and additional commits require manual review. The privileged automation never
checks out PR code and disables auto-merge when additional commits appear.
The repository action allowlist permits the exact reviewed `fetch-metadata` SHA.
Review a helper update before adding its new SHA to that allowlist.

September 15: the workflow used `dependabot/fetch-metadata` v3.1.0 while the
repository allowlist still permitted only the older pin. This blocked workflows
before job conditions were evaluated, including non-Dependabot PRs. Added only the
verified v3.1.0 commit `25dd0e34f4fe68f24cc83900b1fe3fe149efef98` to the existing
allowlist; selected-action restrictions and required SHA pinning remain enabled.
When updating this helper, review both the workflow pin and the repository setting.

December 3: GitHub began restricting `pull_request_target` on public repositories by
default, so the helper failed at startup on every PR (a red run, not a required check).
It now runs on `pull_request`, GitHub's documented Dependabot auto-merge pattern:
Dependabot-authored runs receive the job's write permissions, fork PRs stay read-only,
and the job is skipped for every other author. The repository keeps the default
`pull_request_target` restriction; do not loosen that policy for this helper.

Keep `.vercelignore` aligned with private/local exclusions in `.gitignore`; the CLI
upload must not include local archives or agent state. Prefer the Git integration.

After merging, verify Vercel's deployed Git SHA matches `main`; a successful merge is
not proof that the deployment webhook ran. If necessary, deploy the verified commit
through Vercel and check the production alias before publishing a release.

For a frontend regression, use Vercel's previous known-good deployment or redeploy its
Git commit with current environment variables. Prefer redeployment after credential
changes: older deployments retain older environment values. A frontend rollback does
not call for restoring or editing immutable forecast evidence. Database recovery is a
separate incident decision, with a fresh backup and an isolated restore rehearsal first.

## Releases

Use annotated `vMAJOR.MINOR.PATCH` tags for tested product milestones. For this hosted
application, these are release identifiers, not a promise of a public API compatibility
contract. Describe user-visible changes, validation and limitations in the GitHub release.
Retain `v1.0.0` at its original SeoulSky commit. `v1.1.0` was the first 오늘비 maintenance
release. `v2.0.0` marks 오늘비 as the successor to SeoulSky: a different product on the same
repository. The versioning rule for every later change is in `AGENTS.md` under "Releases".
Do not archive the repository while the hosted service and scheduled collectors operate.
