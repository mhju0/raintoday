import { coverageWarning } from "../lib/performance/coverage.ts";
import { runPerformanceBatch } from "../lib/performance/batch.ts";
import {
  assertCaptureProvidersConfigured,
  cohortRunFailed,
  manualCohortHourMismatch,
  manualEveningHourMismatch,
  manualMorningHourMismatch,
  resolveCaptureCohort,
} from "../lib/performance/cli.ts";
import { failureDetail } from "../lib/performance/errorDetail.ts";
import { PostgresPerformanceStore } from "../lib/performance/postgres.ts";

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  // `--morning` freezes the rest of today at the Morning Slot instead of a cohort;
  // `--evening` freezes all of tomorrow, hour by hour, at the Evening Slot.
  const morning = argv.includes("--morning");
  const evening = argv.includes("--evening");
  if (morning && evening) throw new Error("--morning and --evening are separate slots; pass one");
  const cohort = morning || evening ? null : resolveCaptureCohort(argv);
  const now = new Date();
  // A delayed scheduled run still writes; a hand-picked label the clock
  // contradicts does not. See #118.
  const mismatch = morning
    ? manualMorningHourMismatch(argv, now)
    : evening
      ? manualEveningHourMismatch(argv, now)
      : manualCohortHourMismatch(argv, now);
  if (mismatch) throw new Error(mismatch);
  if (argv.includes("--require-all-providers")) assertCaptureProvidersConfigured();
  const connectionUrl = process.env.PERFORMANCE_DATABASE_URL?.trim();
  if (!connectionUrl) throw new Error("PERFORMANCE_DATABASE_URL is required");
  const store = new PostgresPerformanceStore(connectionUrl, {
    retryConnectionFailures: true,
  });
  try {
    const result = cohort !== null
      ? await runPerformanceBatch({ cohort, now, store })
      : morning
        ? await runPerformanceBatch({ morning: true, now, store })
        : await runPerformanceBatch({ evening: true, now, store });
    const slot = cohort ?? (morning ? "morning" : "evening");
    console.log(JSON.stringify({ slot, ...result }, null, 2));
    // 97 stations failing the same way prints 97 near-identical entries, which
    // buries the one thing worth reading: what actually went wrong, and how often.
    if (result.failures.length > 0) {
      const byReason = new Map<string, number>();
      for (const failure of result.failures) {
        const label = `${failure.phase}: ${failure.message}`;
        byReason.set(label, (byReason.get(label) ?? 0) + 1);
      }
      console.warn(`FAILURES (${result.failures.length} across ${byReason.size} distinct causes):`);
      for (const [label, count] of [...byReason].sort((a, b) => b[1] - a[1])) {
        console.warn(`  ${String(count).padStart(4)} x ${label}`);
      }
    }
    // An abandoned pass is the loudest thing in the log, because the counts above
    // are deliberately short: unattempted stations are neither failures nor
    // absences, so without this line a cohort that stopped after 12 stations
    // reads as a small one. #170 is what silence here costs.
    if (result.abandonedReason) {
      console.warn(
        `OUTAGE: the pass stopped early — ${result.abandonedReason} ` +
          "Establishing this once is deliberate: re-proving it station by station " +
          "used to spend the attempt's whole 20-minute budget, which is why only " +
          "two of the three scheduled attempts ever sampled the route. See #175.",
      );
    }
    // The cohort was captured, so the run is not a failure — but it ran on a
    // station list nothing re-verified today, and a green run reports nothing.
    if (result.catalogSource === "store") {
      console.warn(
        `WARNING: the KMA station catalog was unreachable (${result.catalogError}). ` +
          `This cohort ran on the ${result.stationCount} stations already recorded. ` +
          "Station activations and retirements are not applied until a catalog read succeeds.",
      );
    }
    // A handful of refused captures is missing data, never wrong data, and the
    // retry on a fresh runner fills most of them in. Say so loudly, then let the
    // run stand: an alert that fires on three stations out of 97 is one nobody
    // reads by the time it matters.
    const failed = cohortRunFailed(result);
    if (result.capturesFaulted > 0 && !failed) {
      console.warn(
        `WARNING: ${result.capturesFaulted} of ${result.stationCount} stations could not be ` +
          "captured because a provider read failed. Nothing was stored for them, so the record " +
          "is short rather than wrong, and the next cohort continues normally.",
      );
    }
    if (failed) process.exitCode = 1;
    else if (argv.some((arg) => arg.startsWith("--schedule=") && arg !== "--schedule=")) {
      // Keep the collector's write session free of reporting queries. The reader
      // bounds connection time and sets a 15-second statement timeout.
      try {
        const reader = new PostgresPerformanceStore(connectionUrl, { readOnly: true });
        try {
          const warning = await coverageWarning(reader, slot, now);
          if (warning) console.warn(`::warning title=Capture coverage::${warning}`);
        } finally {
          await reader.close();
        }
      } catch {
        console.warn("::warning title=Capture coverage::Coverage reader unavailable.");
      }
    }
  } finally {
    await store.close();
  }
}

main().catch((error: unknown) => {
  console.error(failureDetail(error));
  process.exitCode = 1;
});
