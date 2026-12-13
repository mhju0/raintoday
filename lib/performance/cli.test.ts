import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { OUTAGE_EVIDENCE_THRESHOLD } from "./batch.ts";
import {
  CAPTURE_FAULT_TOLERANCE,
  cohortRunFailed,
  EVENING_SCHEDULE,
  manualCohortHourMismatch,
  manualEveningHourMismatch,
  manualMorningHourMismatch,
  MORNING_SCHEDULE,
  OUTAGE_SAFE_COHORT_LIMIT,
  resolveCaptureCohort,
  SCHEDULE_COHORTS,
  SCHEDULE_SLOT_OPENS,
  secondsUntilSlotOpens,
} from "./cli.ts";
import { FALLBACK_STATION_CATALOG } from "./stationCatalog.ts";

test("the hourly amount report validates date bounds before opening PostgreSQL", () => {
  for (const input of ["--from=2026-02-30", "--from=0000-01-01", "--from", "--from=2024-02-29"]) {
    const result = spawnSync(process.execPath, [
      join(import.meta.dirname, "../../scripts/hourly-amount-report.ts"), input,
    ], { encoding: "utf8", timeout: 10_000, env: { ...process.env, PERFORMANCE_DATABASE_URL: "" } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, input.endsWith("02-29") ? /PERFORMANCE_DATABASE_URL is required/ : /--from must be a calendar date/);
  }
});

test("the SQL contract refuses to start with a production URL in the environment", () => {
  const result = spawnSync(process.execPath, [join(import.meta.dirname, "storeContract.test.ts")], {
    encoding: "utf8",
    timeout: 10_000,
    env: {
      ...process.env,
      PERFORMANCE_STORE_CONTRACT_URL: "postgres://audit@127.0.0.1:1/audit",
      PERFORMANCE_DATABASE_URL: "postgres://audit@127.0.0.1:1",
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unset PERFORMANCE_DATABASE_URL/);
});

test("strict capture rejects missing or blank provider credentials before opening the store", () => {
  const env = {
    ...process.env,
    PERFORMANCE_DATABASE_URL: "",
    KMA_SHORT_TERM_API_KEY: "test-only-credential-not-for-logging",
    PIRATE_WEATHER_API_KEY: "test-only-credential-not-for-logging",
    WEATHERAPI_KEY: "test-only-credential-not-for-logging",
    VISUAL_CROSSING_API_KEY: "test-only-credential-not-for-logging",
  };
  const run = (environment: NodeJS.ProcessEnv, strict = true) => spawnSync(
    process.execPath,
    [
      join(import.meta.dirname, "..", "..", "scripts", "local-performance.ts"),
      "--schedule=10 21 * * *",
      ...(strict ? ["--require-all-providers"] : []),
    ],
    { env: environment, encoding: "utf8", timeout: 10_000 },
  );

  for (const [name, value] of [
    ["VISUAL_CROSSING_API_KEY", undefined],
    ["VISUAL_CROSSING_API_KEY", ""],
    ["VISUAL_CROSSING_API_KEY", " \t "],
    ["KMA_SHORT_TERM_API_KEY", ""],
    ["PIRATE_WEATHER_API_KEY", ""],
    ["WEATHERAPI_KEY", ""],
  ] as const) {
    const result = run({ ...env, [name]: value });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Capture provider configuration is missing/);
    assert.ok(result.stderr.includes(name), `report the missing ${name}`);
    assert.doesNotMatch(result.stderr, /PERFORMANCE_DATABASE_URL is required/);
    assert.doesNotMatch(result.stdout + result.stderr, /test-only-credential-not-for-logging/);
  }

  // A configured cohort reaches the next prerequisite. This never opens a DB.
  const configured = run(env);
  assert.ifError(configured.error);
  assert.equal(configured.status, 1);
  assert.match(configured.stderr, /PERFORMANCE_DATABASE_URL is required/);

  // Partial local capture keeps its existing contract unless strict mode is requested.
  const partial = run({ ...env, VISUAL_CROSSING_API_KEY: "" }, false);
  assert.ifError(partial.error);
  assert.equal(partial.status, 1);
  assert.match(partial.stderr, /PERFORMANCE_DATABASE_URL is required/);
});

test("manual capture cohort takes precedence over schedule metadata", () => {
  assert.equal(
    resolveCaptureCohort(["--cohort=18", "--schedule=10 21 * * *"]),
    "18",
  );
});

test("scheduled cohort comes from the triggering cron, not the delayed start hour", () => {
  assert.equal(resolveCaptureCohort(["--cohort=", "--schedule=10 21 * * *"]), "06");
  assert.equal(resolveCaptureCohort(["--cohort=", "--schedule=40 3 * * *"]), "18");
});

test("capture cohort rejects unknown or missing trigger metadata", () => {
  assert.throws(() => resolveCaptureCohort([]), /cohort/);
  assert.throws(() => resolveCaptureCohort(["--schedule=10 8 * * *"]), /schedule/);
  assert.throws(() => resolveCaptureCohort(["--cohort=07"]), /cohort/);
});

test("every scheduled cron in the capture workflow resolves to a cohort", () => {
  const workflow = readFileSync(
    join(import.meta.dirname, "..", "..", ".github", "workflows", "local-performance.yml"),
    "utf8",
  );
  const crons = Array.from(workflow.matchAll(/^\s*-\s*cron:\s*"([^"]+)"/gm), (m) => m[1]);

  assert.ok(crons.length > 0, "workflow declares no cron schedules");
  for (const cron of crons) {
    assert.equal(
      resolveCaptureCohort([`--schedule=${cron}`]),
      SCHEDULE_COHORTS[cron],
      `workflow cron ${cron} has no capture cohort`,
    );
  }
  assert.deepEqual(
    crons.slice().sort(),
    Object.keys(SCHEDULE_COHORTS).sort(),
    "capture cohort table and workflow crons have drifted",
  );
});

/**
 * A blackout is not a property of the hour: three probe rounds lost every Korean
 * host at 22:28, 08:15 and 06:29 KST while three non-Korean controls answered
 * from the same VM. It is not purely a property of the egress address either,
 * which is what #103 concluded and what later runs falsified — run 34910557704
 * lost one runner at 23:49:49 and reached ASOS from a second twelve seconds
 * later, run 35351001382 was reachable at 13:34:33 and gone by 13:37:56, and run
 * 35444845449 lost three distinct addresses inside 83 seconds. The route flaps on
 * a scale of tens of seconds, so recovery needs fresh jobs *and* distance in time
 * between them; neither alone survives what has actually been observed. All three
 * attempts must stay identically credentialled, because a retry missing one
 * secret would fail in a way that looks like the outage it exists to survive.
 */
/**
 * A credential the capture path reads but the workflow never passes is invisible
 * from both ends: the secret exists in the repository settings, the code reads
 * `process.env`, and the run goes green while the provider reports needs-config —
 * an honest absence, so nothing is refused and nothing is reported. Captures are
 * frozen and never rewritten, so every cohort that runs in that gap is
 * permanently short of the source, and indistinguishable from one where the
 * provider genuinely had nothing to give. That is exactly what adding Visual
 * Crossing did: the secret was set, the workflow was not updated, and only this
 * test would have caught it.
 *
 * This catches missing declarations; strict capture's runtime preflight also
 * catches a declared secret resolving to an empty value.
 */
test("the capture workflow passes every credential the capture path reads", () => {
  const root = join(import.meta.dirname, "..", "..");
  const sources = [join(root, "lib", "providers"), join(root, "lib", "performance")]
    .flatMap((dir) =>
      readdirSync(dir)
        .filter((name) => name.endsWith(".ts") && !name.includes(".test."))
        .map((name) => join(dir, name)),
    );
  const read = new Set<string>();
  for (const file of sources) {
    for (const match of readFileSync(file, "utf8").matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) {
      read.add(match[1]);
    }
  }
  assert.ok(read.size > 0, "found no credentials to check — the scan is broken");

  // The Morning and Evening Slots run the same capture path from their own workflows.
  for (const file of ["local-performance.yml", "morning-forecast.yml", "evening-forecast.yml"]) {
    const workflow = readFileSync(join(root, ".github", "workflows", file), "utf8");
    const passed = new Set(
      Array.from(
        workflow.matchAll(/^\s*([A-Z][A-Z0-9_]*):\s*\$\{\{\s*secrets\./gm),
        (match) => match[1],
      ),
    );
    const missing = [...read].filter((name) => !passed.has(name)).sort();
    assert.deepEqual(
      missing,
      [],
      `the capture reads ${missing.join(", ")} but ${file} never passes it`,
    );
  }
});

test("every capture passes schedule and manual inputs through the environment", () => {
  for (const file of ["local-performance.yml", "morning-forecast.yml", "evening-forecast.yml"]) {
    const workflow = readFileSync(join(import.meta.dirname, "../../.github/workflows", file), "utf8");
    const attempts = workflow.split("      - name: ").filter((step) => step.includes("npm run performance:capture"));
    assert.equal(attempts.length, file === "local-performance.yml" ? 5 : 3);
    for (const step of attempts) {
      assert.ok(step.includes("SCHEDULE: ${{ github.event.schedule }}"));
      assert.ok(step.includes('--schedule="$SCHEDULE"'));
      if (file === "local-performance.yml") {
        assert.ok(step.includes("COHORT: ${{ inputs.cohort }}"));
        assert.ok(step.includes('--cohort="$COHORT"'));
      }
    }
  }
});

test("the capture workflow makes five spaced fresh-runner attempts, identically credentialled", () => {
  const workflow = readFileSync(
    join(import.meta.dirname, "..", "..", ".github", "workflows", "local-performance.yml"),
    "utf8",
  );
  const ATTEMPTS = ["capture_1", "capture_2", "capture_3", "capture_4", "capture_5"];
  // Everything that waits before it probes, which is every attempt but the first.
  const RETRIES = ATTEMPTS.slice(1);
  const jobsBody = workflow.slice(workflow.indexOf("\njobs:"));
  const jobNames = Array.from(jobsBody.matchAll(/^ {2}([a-z][\w-]*):$/gm), (m) => m[1]);
  assert.deepEqual(
    jobNames,
    ["wait", "capture_1", "capture_2", "capture_3", "capture_4", "capture_5", "verdict"],
    "capture workflow jobs have drifted",
  );

  const bodyOf = (name: string): string => {
    const start = jobsBody.indexOf(`\n  ${name}:\n`);
    const rest = jobsBody.slice(start + 1);
    const next = rest.slice(1).search(/^ {2}[a-z][\w-]*:$/m);
    return next < 0 ? rest : rest.slice(0, next + 1);
  };
  assert.match(bodyOf("capture_2"), /needs:\s*capture_1/);
  assert.match(bodyOf("capture_3"), /needs:\s*\[capture_1, capture_2\]/);
  assert.match(bodyOf("capture_4"), /needs:\s*\[capture_1, capture_2, capture_3\]/);
  assert.match(bodyOf("capture_5"), /needs:\s*\[capture_1, capture_2, capture_3, capture_4\]/);
  for (const name of RETRIES) {
    assert.match(bodyOf(name), /always\(\) && !cancelled\(\)/, `${name} must stop on cancellation`);
  }

  const secretsOf = (name: string): string[] =>
    Array.from(bodyOf(name).matchAll(/^\s*([A-Z][A-Z0-9_]*):\s*\$\{\{\s*secrets\./gm), (m) => m[1])
      .sort();
  assert.ok(secretsOf("capture_1").length > 0, "the capture job reads no secrets");
  for (const name of RETRIES) {
    assert.deepEqual(
      secretsOf(name),
      secretsOf("capture_1"),
      `${name}'s credentials have drifted from the first attempt's`,
    );
  }
  // A retry waits before it probes, so its job budget must clear that wait on top
  // of the bounded steps. A budget that does not is worse than none: GitHub keeps
  // a job killed by its own timeout marked cancelled even if a later attempt
  // captures. The offsets these cover are asserted below.
  const JOB_BUDGET_MINUTES: Readonly<Record<string, number>> = {
    capture_1: 35,
    capture_2: 47,
    capture_3: 62,
    capture_4: 77,
    capture_5: 92,
  };
  for (const name of ATTEMPTS) {
    const body = bodyOf(name);
    assert.match(
      body,
      new RegExp(`timeout-minutes: ${JOB_BUDGET_MINUTES[name]}\\n\\s*continue-on-error: true`),
      `${name} needs headroom above its bounded steps`,
    );
    for (const [step, minutes] of [["checkout", 1], ["setup", 2], ["preflight", 3], ["egress", 1], ["install", 3], ["capture", 20]] as const) {
      assert.match(
        body,
        new RegExp(`id: ${step}[\\s\\S]*?timeout-minutes: ${minutes}`),
        `${name} must bound its ${step} step`,
      );
    }
    assert.match(body, /node scripts\/performance-transport-preflight\.ts/);
    assert.ok(
      body.indexOf("performance-transport-preflight.ts") < body.indexOf("npm ci"),
      `${name} installs dependencies before checking the runner's route`,
    );
    assert.match(
      body,
      /npm run performance:capture -- \\\n\s*--require-all-providers \\/,
      `${name} must validate provider configuration before writing evidence`,
    );
    assert.match(body, /succeeded: \$\{\{ steps\.capture\.outcome == 'success' \}\}/);
  }

  // The attempts must be separated in time, not only by runner. Run 35444845449
  // discarded three distinct egress addresses between 13:07:50 and 13:09:13 and
  // called an 83-second outage permanent; without these waits three fresh runners
  // sample one moment of the route. Each offset is measured from attempt 1, so a
  // slow first failure cannot collapse the spacing.
  assert.match(
    bodyOf("capture_1"),
    /started_at: \$\{\{ steps\.began\.outputs\.at \}\}/,
    "attempt 1 must publish when collection began, or the retries cannot space themselves",
  );
  const ATTEMPT_OFFSET_SECONDS: Readonly<Record<string, number>> = {
    capture_2: 600,
    capture_3: 1500,
    capture_4: 2400,
    capture_5: 3300,
  };
  for (const name of RETRIES) {
    const body = bodyOf(name);
    const offset = ATTEMPT_OFFSET_SECONDS[name];
    assert.match(
      body,
      new RegExp(`id: spacing[\\s\\S]*?ATTEMPT_OFFSET_SECONDS: "${offset}"`),
      `${name} must aim at a distinct offset before probing`,
    );
    assert.match(
      body,
      /COLLECTION_BEGAN_AT: \$\{\{ needs\.capture_1\.outputs\.started_at \}\}/,
      `${name} must measure its wait from attempt 1, not from its predecessor's death`,
    );
    assert.ok(
      body.indexOf("id: spacing") < body.indexOf("performance-transport-preflight.ts"),
      `${name} probes the route before waiting out the flap`,
    );
    const waitBudget = Number(/id: spacing[\s\S]*?timeout-minutes: (\d+)/.exec(body)?.[1]);
    assert.ok(
      waitBudget * 60 > offset,
      `${name}'s wait step times out after ${waitBudget}min, before its own ${offset}s offset elapses`,
    );
    assert.ok(
      JOB_BUDGET_MINUTES[name] >= offset / 60 + JOB_BUDGET_MINUTES.capture_1,
      `${name} cannot wait ${offset}s and still afford a full capture inside its job budget`,
    );
  }

  const verdict = bodyOf("verdict");
  assert.match(verdict, /needs:\s*\[capture_1, capture_2, capture_3, capture_4, capture_5\]/);
  assert.match(verdict, /always\(\) && !cancelled\(\)/);
  assert.match(verdict, /No capture attempt succeeded/);
});

/**
 * A capture fault stores nothing, so a handful of them is missing data, never
 * wrong data. Failing the whole cohort over three transient provider blips out
 * of 97 stations trains the reader to ignore the alert — which is the same way
 * #103's daily red runs stopped meaning anything. The alarm belongs to an
 * outage; a blip is reported and survived.
 */
test("a cohort survives a few faulted stations and fails on an outage", () => {
  const base = {
    stationCount: 97,
    observationsStored: 97,
    observationsAbsent: 0,
    observationsFailed: 0,
    observationsRecovered: 0,
    capturesInserted: 94,
    capturesExisting: 0,
    capturesSkipped: 0,
    capturesFaulted: 0,
    capturesRecovered: 0,
    observationsAbandoned: 0,
    capturesAbandoned: 0,
    abandonedReason: null,
    failures: [],
    catalogSource: "kma" as const,
    catalogError: null,
  };

  assert.equal(cohortRunFailed({ ...base, capturesFaulted: 0 }), false, "a clean run passes");
  assert.equal(
    cohortRunFailed({ ...base, capturesFaulted: 3 }),
    false,
    "3 of 97 is a blip, not an outage",
  );
  assert.equal(
    cohortRunFailed({ ...base, capturesInserted: 0, capturesFaulted: 97 }),
    true,
    "a whole cohort that could not be captured must go red",
  );
  assert.equal(
    cohortRunFailed({ ...base, capturesFaulted: Math.ceil(97 * CAPTURE_FAULT_TOLERANCE) + 1 }),
    true,
    "just past the tolerance is an outage",
  );
});

/**
 * The invariant that makes the #175 outage breaker safe to abandon on. Tripping
 * it needs `OUTAGE_EVIDENCE_THRESHOLD` consecutive transport failures, and a
 * cohort is already red once faults pass `CAPTURE_FAULT_TOLERANCE` of its
 * stations. While the threshold is the larger, abandoning can only ever discard
 * a run that was failing anyway — and the workflow's next attempt re-walks every
 * station, so nothing is lost but the nineteen minutes it took to re-prove.
 *
 * Bind it to the real catalog rather than to a literal: if the nationwide list
 * ever grows past the safe limit, this fails instead of quietly letting the
 * breaker start eating green cohorts.
 */
test("declaring an outage is impossible before the cohort would already have failed", () => {
  assert.ok(
    OUTAGE_EVIDENCE_THRESHOLD > FALLBACK_STATION_CATALOG.length * CAPTURE_FAULT_TOLERANCE,
    `${FALLBACK_STATION_CATALOG.length} stations tolerate ` +
      `${FALLBACK_STATION_CATALOG.length * CAPTURE_FAULT_TOLERANCE} faults, which the ` +
      `${OUTAGE_EVIDENCE_THRESHOLD}-failure outage threshold must stay above`,
  );
  assert.ok(
    FALLBACK_STATION_CATALOG.length < OUTAGE_SAFE_COHORT_LIMIT,
    `cohorts are safe to abandon up to ${OUTAGE_SAFE_COHORT_LIMIT} stations`,
  );
});

test("an abandoned pass fails its run on its own account", () => {
  // Unattempted stations are deliberately in neither `capturesFaulted` nor
  // `failures`, so without this a cohort that stopped after 12 stations would
  // report the same counts as a clean one and go green.
  const base = {
    stationCount: 97,
    observationsStored: 0,
    observationsAbsent: 0,
    observationsFailed: 0,
    observationsRecovered: 0,
    observationsAbandoned: 85,
    capturesInserted: 0,
    capturesExisting: 0,
    capturesSkipped: 0,
    capturesFaulted: 0,
    capturesRecovered: 0,
    capturesAbandoned: 85,
    abandonedReason: null as string | null,
    failures: [],
    catalogSource: "kma" as const,
    catalogError: null,
  };

  assert.equal(cohortRunFailed({ ...base, abandonedReason: "ASOS down" }), true);
  // And the counts alone, without the reason, would not have caught it.
  assert.equal(cohortRunFailed(base), false);
});

test("a failed observation still fails the cohort at any count", () => {
  // Unchanged by the capture tolerance: observations kept zero tolerance before
  // it and have not been noisy. #87 is why their alarm stays loud.
  const result = {
    stationCount: 97,
    observationsStored: 96,
    observationsAbsent: 0,
    observationsFailed: 1,
    observationsRecovered: 0,
    capturesInserted: 97,
    capturesExisting: 0,
    capturesSkipped: 0,
    capturesFaulted: 0,
    capturesRecovered: 0,
    observationsAbandoned: 0,
    capturesAbandoned: 0,
    abandonedReason: null,
    failures: [{
      stationId: "108",
      phase: "observation" as const,
      kind: "error" as const,
      message: "fetch failed",
    }],
    catalogSource: "kma" as const,
    catalogError: null,
  };
  assert.equal(cohortRunFailed(result), true);
});

test("a failure that is neither an observation nor a tolerated capture fault fails the run", () => {
  const result = {
    stationCount: 97,
    observationsStored: 97,
    observationsAbsent: 0,
    observationsFailed: 0,
    observationsRecovered: 0,
    capturesInserted: 96,
    capturesExisting: 0,
    capturesSkipped: 0,
    capturesFaulted: 0,
    capturesRecovered: 0,
    observationsAbandoned: 0,
    capturesAbandoned: 0,
    abandonedReason: null,
    failures: [{
      stationId: "108",
      phase: "capture" as const,
      kind: "error" as const,
      message: "boom",
    }],
    catalogSource: "kma" as const,
    catalogError: null,
  };
  assert.equal(cohortRunFailed(result), true, "an unexpected capture error is not a fault blip");
});

/**
 * A cohort label is a claim about when a forecast was issued, and scoring reads
 * it as one. A delayed scheduled run is the platform's doing and its capture is
 * still worth keeping; a manual dispatch is a person choosing a label, and
 * nothing stopped them choosing one the clock contradicts. The 2026-08-30
 * dispatch would have written cohort-06 rows at 13 KST had it not faulted every
 * station. See #118.
 */
test("a manual dispatch may not label a cohort the clock contradicts", () => {
  const at = (hour: number): Date => new Date(`2026-08-31T${String(hour).padStart(2, "0")}:20:00+09:00`);

  assert.equal(manualCohortHourMismatch(["--cohort=06"], at(6)), null, "on time is fine");
  assert.equal(manualCohortHourMismatch(["--cohort=06"], at(11)), null, "modestly late is fine");
  assert.equal(manualCohortHourMismatch(["--cohort=18"], at(23)), null);

  assert.match(
    manualCohortHourMismatch(["--cohort=06"], at(13)) ?? "",
    /06/,
    "13 KST is not the morning cohort",
  );
  assert.match(manualCohortHourMismatch(["--cohort=18"], at(4)) ?? "", /18/);
});

test("a delayed scheduled run is never refused, however far it drifted", () => {
  // The measured drift is the scheduler's, not a mislabelling: cohort 06 has run
  // as late as 14 KST and cohort 18 as late as 04. Refusing those would discard
  // real captures to tidy a label.
  const at = (hour: number): Date => new Date(`2026-08-31T${String(hour).padStart(2, "0")}:20:00+09:00`);
  assert.equal(manualCohortHourMismatch(["--schedule=10 21 * * *"], at(14)), null);
  assert.equal(manualCohortHourMismatch(["--schedule=40 3 * * *"], at(4)), null);
});

test("a forced manual dispatch is allowed, so the guard is never a dead end", () => {
  const at = new Date("2026-08-31T13:20:00+09:00");
  assert.equal(manualCohortHourMismatch(["--cohort=06", "--force"], at), null);
});


test("an evening run that starts ahead of its slot waits for 18:10 KST", () => {
  // The scheduler started the old 18:10 KST cron 4.4 to 9.2 hours late, so twelve
  // of nineteen evening captures landed after midnight and targeted a day later
  // than the rest. The cron now fires at 12:40 KST and the run waits out the gap.
  const evening = ["--schedule=40 3 * * *"];
  const at = (time: string): Date => new Date(`2026-10-12T${time}+09:00`);
  assert.equal(secondsUntilSlotOpens(evening, at("12:40:00")), 5.5 * 3600);
  assert.equal(secondsUntilSlotOpens(evening, at("16:55:30")), 74 * 60 + 30);
  assert.equal(secondsUntilSlotOpens(evening, at("18:09:59")), 1);
});

test("a run that starts once its slot is open, or past midnight, does not wait", () => {
  const evening = ["--schedule=40 3 * * *"];
  const at = (time: string): Date => new Date(`2026-10-12T${time}+09:00`);
  assert.equal(secondsUntilSlotOpens(evening, at("18:10:00")), 0);
  assert.equal(secondsUntilSlotOpens(evening, at("21:40:00")), 0);
  // Before the cron's own hour means the scheduler slipped past midnight: the
  // slot opened yesterday, and waiting again would cost most of another day.
  assert.equal(secondsUntilSlotOpens(evening, at("02:15:00")), 0);
  assert.equal(secondsUntilSlotOpens(evening, at("12:39:59")), 0);
});

test("only a cron fired ahead of its slot waits; the morning run and a dispatch do not", () => {
  const noon = new Date("2026-10-12T13:00:00+09:00");
  assert.equal(secondsUntilSlotOpens(["--schedule=10 21 * * *"], noon), 0);
  assert.equal(secondsUntilSlotOpens(["--schedule="], noon), 0);
  assert.equal(secondsUntilSlotOpens(["--cohort=18", "--schedule=40 3 * * *"], noon), 0);
  assert.equal(secondsUntilSlotOpens([], noon), 0);
});

test("every early-fired cron is a known capture cron and its wait fits its runner jobs", () => {
  for (const [cron, opensAtKstMinute] of Object.entries(SCHEDULE_SLOT_OPENS)) {
    assert.ok(
      cron in SCHEDULE_COHORTS || cron === MORNING_SCHEDULE || cron === EVENING_SCHEDULE,
      `${cron} waits for a slot but is neither a cohort cron nor the Morning or Evening Slot's`,
    );
    const [minute, hour] = cron.split(" ").map(Number);
    const firesAt = new Date(Date.UTC(2026, 9, 12, hour, minute));
    const longest = secondsUntilSlotOpens([`--schedule=${cron}`], firesAt);
    assert.equal(longest, (opensAtKstMinute - ((hour * 60 + minute + 540) % 1440)) * 60);
    // Evening has two wait jobs; each job's actual shell budget is exercised separately.
    const budget = cron === EVENING_SCHEDULE ? (300 + 330) * 60 : 330 * 60;
    assert.ok(longest > 0 && longest <= budget, `${cron} waits ${longest}s`);
  }
});

test("the capture workflow holds its first attempt behind the slot wait without depending on it", () => {
  const workflow = readFileSync(
    join(import.meta.dirname, "..", "..", ".github", "workflows", "local-performance.yml"),
    "utf8",
  );
  const wait = workflow.slice(workflow.indexOf("\n  wait:\n"), workflow.indexOf("\n  capture_1:\n"));
  const first = workflow.slice(workflow.indexOf("\n  capture_1:\n"), workflow.indexOf("\n  capture_2:\n"));
  assert.match(wait, /performance-slot-wait\.ts --cohort="\$COHORT" --schedule="\$SCHEDULE"/);
  assert.match(wait, /SCHEDULE: \$\{\{ github\.event\.schedule \}\}/);
  assert.match(wait, /continue-on-error: true/);
  assert.match(wait, /timeout-minutes: 345/);
  assert.match(first, /needs: wait/);
  // A wait that failed or timed out must not cost the capture it was pacing.
  assert.match(first, /if: \$\{\{ always\(\) && !cancelled\(\) \}\}/);
});

const workflowFile = (file: string): string => readFileSync(
  join(import.meta.dirname, "..", "..", ".github", "workflows", file),
  "utf8",
);
const hourlySlots = [
  { slot: "Morning", file: "morning-forecast.yml", cron: MORNING_SCHEDULE, flag: "--morning" },
  { slot: "Evening", file: "evening-forecast.yml", cron: EVENING_SCHEDULE, flag: "--evening" },
] as const;

for (const { slot, file, cron } of hourlySlots) {
  test(`the ${file} workflow fires on the ${slot} Slot's cron and nothing else`, () => {
    const crons = Array.from(workflowFile(file).matchAll(/^\s*-\s*cron:\s*"([^"]+)"/gm), (m) => m[1]);
    assert.deepEqual(crons, [cron]);
    assert.ok(!(cron in SCHEDULE_COHORTS), `the ${slot} Slot must not resolve to a cohort`);
  });
}

test("the Morning Slot waits from its early fire until 07:00 KST, and a late start does not wait", () => {
  const argv = [`--schedule=${MORNING_SCHEDULE}`];
  const at = (time: string) => new Date(`2026-10-22T${time}+09:00`);
  assert.equal(secondsUntilSlotOpens(argv, at("01:30:00")), 330 * 60);
  assert.equal(secondsUntilSlotOpens(argv, at("04:00:00")), 180 * 60);
  assert.equal(secondsUntilSlotOpens(argv, at("07:00:00")), 0);
  assert.equal(secondsUntilSlotOpens(argv, at("09:15:00")), 0);
  // A manual dispatch carries an empty schedule and never waits.
  assert.equal(secondsUntilSlotOpens(["--schedule="], at("04:00:00")), 0);
});

test("the Evening Slot waits from its early fire until 19:30 KST, and a late start does not wait", () => {
  const argv = [`--schedule=${EVENING_SCHEDULE}`];
  const at = (time: string) => new Date(`2026-10-28T${time}+09:00`);
  assert.equal(secondsUntilSlotOpens(argv, at("10:05:00")), 565 * 60);
  assert.equal(secondsUntilSlotOpens(argv, at("14:05:00")), 325 * 60);
  assert.equal(secondsUntilSlotOpens(argv, at("19:00:00")), 30 * 60);
  assert.equal(secondsUntilSlotOpens(argv, at("19:30:00")), 0);
  assert.equal(secondsUntilSlotOpens(argv, at("22:10:00")), 0);
  assert.equal(secondsUntilSlotOpens(["--schedule="], at("15:00:00")), 0);
});

test("a manual Evening Capture runs only in the evening; a late scheduled one always runs", () => {
  const at = (time: string) => new Date(`2026-10-28T${time}+09:00`);
  assert.equal(manualEveningHourMismatch(["--schedule="], at("19:35:00")), null);
  assert.equal(manualEveningHourMismatch(["--schedule="], at("20:59:00")), null);
  assert.match(manualEveningHourMismatch(["--schedule="], at("14:00:00")) ?? "", /19:00 and 20:59 KST/);
  assert.match(manualEveningHourMismatch([], at("22:00:00")) ?? "", /Evening Capture/);
  assert.equal(manualEveningHourMismatch(["--schedule=", "--force"], at("14:00:00")), null);
  assert.equal(manualEveningHourMismatch([`--schedule=${EVENING_SCHEDULE}`], at("23:30:00")), null);
});

test("a manual Morning Capture runs only in the morning; a late scheduled one always runs", () => {
  const at = (time: string) => new Date(`2026-10-22T${time}+09:00`);
  assert.equal(manualMorningHourMismatch(["--schedule="], at("07:05:00")), null);
  assert.equal(manualMorningHourMismatch(["--schedule="], at("08:59:00")), null);
  assert.match(manualMorningHourMismatch(["--schedule="], at("14:00:00")) ?? "", /7:00 and 8:59 KST/);
  assert.match(manualMorningHourMismatch([], at("06:30:00")) ?? "", /Morning Capture/);
  assert.equal(manualMorningHourMismatch(["--schedule=", "--force"], at("14:00:00")), null);
  assert.equal(manualMorningHourMismatch([`--schedule=${MORNING_SCHEDULE}`], at("11:30:00")), null);
});

for (const { slot, file, flag } of hourlySlots) {
  test(`the ${file} workflow holds its first attempt behind the wait and spaces three identical attempts`, () => {
    const workflow = workflowFile(file);
    const jobsBody = workflow.slice(workflow.indexOf("\njobs:"));
    const jobNames = Array.from(jobsBody.matchAll(/^ {2}([a-z][\w-]*):$/gm), (m) => m[1]);
    assert.deepEqual(jobNames, [
      ...(slot === "Evening" ? ["wait_early"] : []),
      "wait", "capture_1", "capture_2", "capture_3", "verdict",
    ]);
    const bodyOf = (name: string): string => {
      const start = jobsBody.indexOf(`\n  ${name}:\n`);
      const rest = jobsBody.slice(start + 1);
      const next = rest.slice(1).search(/^ {2}[a-z][\w-]*:$/m);
      return next < 0 ? rest : rest.slice(0, next + 1);
    };
    const wait = bodyOf("wait");
    assert.match(wait, /performance-slot-wait\.ts --schedule="\$SCHEDULE"/);
    assert.match(wait, /continue-on-error: true/);
    assert.match(wait, /timeout-minutes: 345/);
    assert.match(bodyOf("capture_1"), /needs: wait/);
    // A capture graded as the forecast seen at the slot must never run before the slot:
    // every attempt requires the wait's explicit gate, so a failed wait captures nothing.
    assert.match(wait, /opened: \$\{\{ steps\.open\.outputs\.opened \}\}/);
    for (const attempt of [1, 2, 3]) {
      const body = bodyOf(`capture_${attempt}`);
      const dependencies = body.match(/needs: (.+)/)![1].replace(/[[\] ]/g, "").split(",");
      assert.deepEqual(dependencies, ["wait", ...Array.from({ length: attempt - 1 }, (_, i) => `capture_${i + 1}`)]);
      assert.equal(body.match(/if: \$\{\{ (.+) \}\}/)![1], [
        "always()",
        "!cancelled()",
        "needs.wait.outputs.opened == 'true'",
        ...Array.from({ length: attempt - 1 }, (_, i) => `needs.capture_${i + 1}.outputs.succeeded != 'true'`),
      ].join(" && "), `${slot} attempt ${attempt} must require an open slot and no previous success`);
    }
    assert.match(bodyOf("capture_2"), /ATTEMPT_OFFSET_SECONDS: "600"/);
    assert.match(bodyOf("capture_3"), /ATTEMPT_OFFSET_SECONDS: "1500"/);
    const secretsOf = (name: string): string[] =>
      Array.from(bodyOf(name).matchAll(/^\s*([A-Z][A-Z0-9_]*):\s*\$\{\{\s*secrets\./gm), (m) => m[1]).sort();
    for (const name of ["capture_1", "capture_2", "capture_3"]) {
      assert.ok(bodyOf(name).includes(flag), `${name} must capture the ${slot} Slot`);
      assert.match(bodyOf(name), /--require-all-providers/, `${name} must refuse a missing provider key`);
      assert.deepEqual(secretsOf(name), secretsOf("capture_1"), `${name} is credentialled differently`);
    }
  });
}

test("the Morning wait opens its gate only after the whole wait succeeds", () => {
  const workflow = workflowFile("morning-forecast.yml");
  const wait = workflow.slice(workflow.indexOf("\n  wait:\n"), workflow.indexOf("\n  capture_1:\n"));
  const shell = wait.match(/        run: \|\n((?:          .*\n|\n)+)/)![1].replace(/^ {10}/gm, "");
  const directory = mkdtempSync(join(tmpdir(), "morning-wait-"));
  try {
    const run = (failing: "node" | "sleep" | null) => {
      const output = join(directory, `output-${failing ?? "none"}`);
      const script = join(directory, "wait.sh");
      writeFileSync(script, `
node() { if [[ "$FAILING" == node ]]; then return 1; fi; echo 19800; }
sleep() { if [[ "$FAILING" == sleep ]]; then return 1; fi; }
${shell}`);
      const result = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", script], {
        encoding: "utf8",
        timeout: 5_000,
        env: { ...process.env, SCHEDULE: MORNING_SCHEDULE, FAILING: failing ?? "", GITHUB_OUTPUT: output },
      });
      assert.ifError(result.error);
      let opened = "";
      try { opened = readFileSync(output, "utf8"); } catch { /* nothing written */ }
      return { status: result.status, opened };
    };
    const ok = run(null);
    assert.equal(ok.status, 0);
    assert.match(ok.opened, /^opened=true$/m);
    for (const failing of ["node", "sleep"] as const) {
      const failed = run(failing);
      assert.notEqual(failed.status, 0, `a failing ${failing} must fail the wait`);
      assert.doesNotMatch(failed.opened, /opened=true/, `a failing ${failing} must leave the gate closed`);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
