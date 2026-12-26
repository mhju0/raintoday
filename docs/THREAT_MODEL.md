# Threat model

Read this before you change a route, a provider call, stored data, a workflow or a credential. It says what Rain Today exposes, what protects it today and which limits are accepted, so that each change gets the right amount of care. If it disagrees with the code or [DECISIONS.md](DECISIONS.md), they win.

Checked against the code on 2026-12-26 at 06866eb.

## What is exposed

- Anyone can open `/`, `/grades`, `/grades/method` and `/seoul`, and call `POST /api/local-forecast` and `GET /api/locations/search`. There are no accounts, no signed-in actions and no Server Actions.
- The server asks the forecast providers for weather and Kakao for place names. The browser keeps the last chosen place in local storage and sends visits, page speed and uncaught errors to Vercel and Sentry.
- GitHub Actions jobs write forecasts and observations to PostgreSQL with a collector credential. The site reads them with a separate SELECT-only credential.
- The repository is public. The `maintenance` workflow can write issues, and the Dependabot workflow can turn on auto-merge.

## What matters most

1. The stored forecasts and observations. A forecast capture that is missed or lost cannot be collected again; observations can be read again. The grades use both.
2. The collector credential and the provider keys. The collector can write the evidence, and provider quotas are limited.
3. A visitor's location. Coordinates stay out of the performance database.
4. Honest evidence. A failed observation read stays a fault and never becomes a dry day.

## What can go wrong, and what stops it

| What could happen | What stops it today | Where |
| --- | --- | --- |
| The SQL contract tests truncate a real database | Only a rule: point `PERFORMANCE_STORE_CONTRACT_URL` at a disposable database. The suite refuses to run when `PERFORMANCE_DATABASE_URL` is also set, but it never checks which database it was given | `lib/performance/storeContract.test.ts` |
| A script run on a laptop writes evidence | Only a rule: the capture, seed and observation scripts read `.env.local`, so never run one to check a change | `package.json`, [AGENTS.md](../AGENTS.md) |
| The site writes or alters evidence | A SELECT-only role, and read-only sessions with statement and idle timeouts | `docs/OPERATIONS.md`, `lib/performance/postgres.ts` |
| A rerun overwrites or backfills captures | Capture inserts do nothing on conflict, and the incident steps forbid it | `lib/performance/postgres.ts`, `docs/OPERATIONS.md` |
| The database is lost or damaged | Private backups outside Git, made by hand every month and before significant data changes. Up to a month of evidence could be lost | `docs/OPERATIONS.md` |
| A key is committed or uploaded | `.env` files are ignored, Gitleaks scans new commits in CI, and `.vercelignore` limits CLI uploads | `.gitignore`, `.github/workflows/ci.yml`, `.vercelignore` |
| A key appears in a public Actions log | Error text is redacted or not printed, because some providers take their key in the address | `lib/performance/errorDetail.ts`, `lib/providers/read.ts` |
| Heavy traffic uses up provider quotas | Per-address limits on both API routes and a Vercel firewall rule on `/api/` slow down a single address. Neither guarantees a quota | `lib/rateLimit.ts`, `app/api/`, `docs/OPERATIONS.md` |
| Crafted input reaches a provider | A 4 KiB body limit, bounded names and search text, and a service-area check before any provider call | `lib/localForecastRequest.ts`, `lib/location.ts`, `lib/locationSearch.ts` |
| A provider sends an oversized response | Byte limits on the declared and the streamed body | `lib/httpResponse.ts` |
| A device's exact position spreads further than needed | Forecast providers get three decimals, KMA gets a grid cell, local storage keeps three decimals, and shared links leave it out | `lib/location.ts`, `lib/ui/place.ts` |
| The chosen place reaches analytics or error reports | Reported addresses lose their query, except `utm_` tags, and error reports drop user fields | `lib/analyticsUrl.ts`, `lib/errorReport.ts`, `instrumentation-client.ts` |
| Another site frames the app, or content is injected | Frame denial, production HSTS and React's text escaping. The CSP still allows inline scripts | `next.config.ts` |
| A pull request reaches secrets or `main` | Actions pinned to commits, read-only permissions by default, required checks, and an auto-merge job that never checks out the pull request | `.github/workflows/`, `docs/OPERATIONS.md` |

## Already decided

Do not report these as new findings or fix them in passing.

- Forecast providers get coordinates rounded to three decimals, so a place near the edge of a forecast grid cell can get the next cell's forecast. Kakao still gets the exact position, so the place name stays right ([DECISIONS.md](DECISIONS.md), 2026-12-13).
- Server errors are not sent to Sentry. The Sentry DSN in the source is public and write-only ([DECISIONS.md](DECISIONS.md), 2026-10-13).
- Do not add the `server-only` package to the service-area module or a `LICENSE` file to clear the Scorecard alert, and do not silence the run-failure alert ([DECISIONS.md](DECISIONS.md), standing rejections).
- The `reliability-state` branch and its guard in `vercel.json` stay ([DECISIONS.md](DECISIONS.md), 2026-09-05).
- Per-process rate limits and inline scripts in the CSP are known limits. The [2026-09-06 security audit](audits/security-2026-09-06.md) explains them and lists the others.

## How much care a change needs

Ordinary care is enough for recovery tests built on fixtures, and for client components that need no new server data and do not touch location, shared links, browser storage or analytics. Keep `lib/clientImports.test.ts` passing.

Never start an extra collection run, for a test or to fill a missed slot ([OPERATIONS.md](OPERATIONS.md), Incident response).

Ask the owner first about:

- new product scope, or a major version ([AGENTS.md](../AGENTS.md));
- the scoring rules, or anything in the standing rejections ([DECISIONS.md](DECISIONS.md)).
