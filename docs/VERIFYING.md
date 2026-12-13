# Verifying changes

Use Node 24.15+ in the 24.x line (`nvm use`) and `npm ci`. The lockfile is authoritative. `npm run verify`
runs lint → route type generation/TypeScript → the dependency compatibility test → library, component and
route tests → build.
Tests use fixtures and do not load `.env.local`. No forecast credentials are required.
Leave `PERFORMANCE_STORE_CONTRACT_URL` unset for ordinary checks.

For a short feedback loop:

```sh
node --test lib/localForecast.test.ts
npm exec --no -- tsx --test --test-name-pattern="device location" components/rain/rain.test.tsx
npm run test:routes
npm run typecheck
```

`typecheck` generates Next route types before invoking TypeScript, so a fresh checkout
needs neither an old `.next` directory nor a running dev server. The route tests call the
actual handlers and stub upstream HTTP, covering parsing/status codes and request concurrency.
JSDOM tests cover interaction and state; they cannot verify layout or hydration in a browser.

## Isolated worktrees

```sh
git worktree add ../raintoday-task -b fix/task origin/main
cd ../raintoday-task
nvm use
npm ci
npm run verify
npm run dev -- --port 3100
```

Each worktree needs its own dependencies, `.next` output and port. Do not run a build and
Next dev in the same worktree at the same time. Check the printed URL: Next can choose
another port if its default is occupied. Start with no `.env.local`; use worked examples
for keyless forecasts. Configure only the credentials needed for a live check and never
copy credential values into logs, fixtures or commits. `.env.example` documents their roles.

## Browser checks

Use the production build when checking hydration, security headers or shipped behavior:

```sh
npm run build
npm start -- --port 3100
```

Open `http://localhost:3100` at desktop and 390px mobile widths. Check:

- A first visit shows the search page; a worked example loads a forecast, and a place named in the
  address wins over the remembered place. Back restores the right place.
- GPS requests permission only after a click. The address bar never contains device coordinates.
- The three-hour gauges respond to arrow keys, Home and End; a tap opens the per-service comparison.
- The 성적표 page prints its "기준 · 최근 30일" date and station, and shows no ranking while the record is short.
- 채점 방식 (`/grades/method`) opens from the 성적표 with the same place, shows the sample counts and
  period, and Back returns without a new request, including after 현재 위치 사용.
- `/behind-the-data` redirects permanently to `/grades`.
- Light and dark follow the device; there is no toggle. With reduced motion the water is a still frame.
- Browser console has no hydration or runtime errors.

For user-visible changes, inspect the affected screens and other affected uses of shared
components. Check spacing, horizontal and vertical alignment, rounded-box insets, and
Korean line breaks with English provider names. Cover compact and desktop widths,
relevant intermediate widths, and enlarged text. Check overflow inside cards and chart
cells, even when the page width fits. Check common chart scales, visible search labels and
actions, and stable chart placement across tabs and optional states. Report the rendered
states, sizes and any verification gaps in the PR.

A pinned Playwright regression suite uses fixed forecast and search responses,
without provider credentials or a performance database:

```sh
npm run build
npx playwright install chromium
npm run test:browser
```

It checks the landing page, URL-over-remembered-place precedence, the answer and gauge
comparison, keyboard block navigation, the leader badge's gating, thin-evidence 성적표,
the 성적표 tables' shared column edges (1440, 768, 390 and 320 px at 200% text) and exact
rank/tie/no-score states, the 채점 방식 page's navigation, direct visits and device-location privacy,
API error states, the `/behind-the-data` redirect, metadata, reduced motion, and the absence
of horizontal overflow at 320 px (also at 200% text) through 1440 px. It runs against the last `npm run build`,
so rebuild after changing CSS or components. CI installs only Chromium's headless shell
(`--with-deps --only-shell chromium`), with no headed/full Chrome download, and runs the
suite after the production build. The full suite runs with full parallelism across two workers
in CI; local runs default to one worker. Retries stay disabled, and CI rejects `test.only`.
On failure, retained traces and other `test-results/` evidence are uploaded as a run-specific
artifact for seven days; no artifact is uploaded on success.
The suite starts its own server on port 3101; leave that port free. It supplements
manual scoring-page, responsive and assistive-technology checks rather than proving
full accessibility conformance. Browser output belongs in ignored test directories.

## PostgreSQL contract

CI's `store-contract` job starts a disposable PostgreSQL 17 service and runs the same
behavioral contract as the in-memory store. It needs no repository secrets. Locally, use a
disposable database only:

```sh
PERFORMANCE_STORE_CONTRACT_URL=postgres://… node --test lib/performance/storeContract.test.ts
```

This suite **TRUNCATEs tables**. Unset `PERFORMANCE_DATABASE_URL` first. The suite refuses to run when both variables are set. Never point the test URL at a shared database.
Without the test URL, the SQL contract is reported as skipped. A passing in-memory suite
alone does not establish SQL behavior.

## Live operations

`npm run service:health` reads the deployed forecast and quota headers; it consumes provider
quota. `-- --target=local` checks port 3000 and requires the same configured services.
Capture, seed and observation scripts write evidence and are not validation commands.
Never dispatch extra production cohorts to accelerate evidence, or backfill frozen forecasts.

GitHub PRs get CI and Vercel previews; merging main deploys to production. There is no
separate staging promotion gate. Review the actual diff and checks before merging. Keep
schema, scoring-policy and evidence-writing changes separate from routine cleanup.
