# Repository essentials

Execution: CLOUD-OK

- For cloud browser checks, use headless Playwright in the cloud environment or the PR preview.
- Create worktrees beside the main checkout so recursive lint and type checks stay within one worktree.

- Maintenance scope is correctness, security, compatibility and operations. New product scope requires an explicit owner request. `README.md` is the public overview; `CONTEXT.md` is the domain glossary. For deployment, credentials, backups or incident response, read `docs/OPERATIONS.md`.

- Resolve conflicting evidence in this order: source/tests → Git → `docs/DECISIONS.md` → `docs/ROADMAP.md` → `.memory/handoff.md`.
- Use Node 24 (the CI version) and npm with `package-lock.json`.
- Install: `npm ci`. Develop: `npm run dev`. Production: `npm run build`, then `npm start`.
- Verify a checkout with `scripts/check.sh --part verify` (includes browser tests). On local machines with the heavy-work wrapper, prefix browser checks with `~/.agents/bin/heavy browser --`. Run the full `scripts/check.sh` gate when `PERFORMANCE_STORE_CONTRACT_URL` points to a disposable database. Stop uses `scripts/check.sh --fast`. Report the command and its final GATE line. `npm run typecheck` generates Next route types first, including in fresh worktrees. Targeted tests and browser/DB verification: `docs/VERIFYING.md`.
- Before you commit a change to what the site does or shows, follow `.claude/skills/verify/SKILL.md`. Before you change a route, a provider call, stored data, a workflow or a credential, read `docs/THREAT_MODEL.md`.
- Library tests execute TypeScript directly in Node; relative runtime imports in test-reachable `lib/` modules need explicit `.ts` extensions.

<!-- BEGIN:nextjs-agent-rules -->
- For Next.js API or configuration changes, read the relevant installed guide in
  `node_modules/next/dist/docs/`. These guides match the installed framework version.
<!-- END:nextjs-agent-rules -->

- Construct forecast locations through `createForecastLocation` in `lib/location.ts`: service-area validation precedes grid conversion and provider requests. Weather dates use `Asia/Seoul`. Keep user coordinates out of the performance database.
- Serving and capture share `forecastProviders` and `WeatherProvider.read()` snapshots. Provider order selects the primary source; preserve it. Each 3-hour block's served chance is the mean of the providers' block chances (`docs/DECISIONS.md` 2026-12-04); performance weighting applies only to tomorrow's blend, and to the hourly blend once its switch rule in `docs/DECISIONS.md` 2026-10-28 holds. Grades are display evidence and never enter the weights.
- Forecast captures are immutable. Retrospective seed comparisons stay separate from prospective captures and benchmarks. Observation read failures must remain faults, never dry days or absent observations.
- `lib/locationServiceAreaData.ts` and `lib/performance/stationCatalog.ts` are generated. Use `npm run service-area:generate -- <official-SGIS-shapefile>` and `npm run performance:catalog`; recheck island coverage after geometry regeneration. Keep the geometry server-side and raw SGIS files out of Git.
- `PERFORMANCE_STORE_CONTRACT_URL` must point only to a disposable database: its tests **TRUNCATE tables**. Capture, seed, and observation scripts write evidence; they are not ordinary validation commands.

## Releases

Every change merged to `main` ships as a release; read-only investigations do not. Pick the version by what a user of the site would notice:

- **Patch** (`2.0.0` → `2.0.1`): fixes, copy, layout, docs, screenshots, dependency updates and operations work.
- **Minor** (`2.0.1` → `2.1.0`): a new or clearly changed capability, such as a provider, page, forecast rule or scoring rule.
- **Major** (`3.0.0`): only when the owner decides the product itself has changed.

In the change's own PR, run `npm version <x.y.z> --no-git-tag-version` and commit `package.json` and `package-lock.json`. After the merge, confirm that production serves the merge commit and that CI on `main` passed. Then push an annotated `vX.Y.Z` tag on that commit and publish a GitHub release marked Latest, covering what changed, how it was verified, and its limits. Dependabot merges wait for the next release rather than getting their own.

<!-- antislop:start -->
## antislop

For UI work or visual audits, use the installed antislop core and relevant UI/copywriting skill from the current tool's skill catalog. If unavailable, apply the repository's visual direction, verify responsive and error states, and report the missing tool; a personal filesystem path is not a checkout requirement.
For every UI or copy change, apply the visual checklist in [Browser checks](docs/VERIFYING.md#browser-checks) before opening the PR, including from cloud sessions.
Use `docs/adr/0012-one-answer-with-the-comparison-one-tap-behind.md` for the visual direction; it supersedes ADR 0009 and 0010.
Before starting, ask whether antislop applies during implementation or as an after-work audit, unless the user has already selected a mode in the session. In after mode, report numbered findings and implement only the findings the user approves.
Store durable audit findings and follow-ups in `docs/audits/ui/`; put temporary dumps and drafts in ignored `.scratch/`. This repository location supersedes a skill's default `anti-slop/` output path.
<!-- antislop:end -->

## Agent memory

- At session start, read `.memory/README.md` (private, git-ignored).
- Before ending a session that changed something or left work unfinished, update `.memory/handoff.md`.
- Product and engineering decisions go in `docs/DECISIONS.md` and `docs/adr/`; the owner's preferences about agent work go in `.memory/decisions.md`.
