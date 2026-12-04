/**
 * Read-only replay: how well each provider's chance of rain did in the fixed KST
 * 3-hour blocks, graded the way the page grades them (docs/DECISIONS.md 2026-12-04).
 *
 *     npm run performance:hourly-grades
 *
 * Runs the library grading over every stored Evening Capture that has hourly rain,
 * pooled across stations: the same block builder, the same unknown-hour rule and the
 * same score the forecast page uses. Each provider is scored on the blocks it graded,
 * with its own wet share; the equal-blend row is the mean of the four providers'
 * chances on the blocks all four graded. Opens the database read-only (every session
 * statement is a read-only transaction) and writes nothing.
 */
import { replayBlockGrades, type BlockReplayRow } from "../lib/performance/grades.ts";
import { PostgresPerformanceStore } from "../lib/performance/postgres.ts";

const connectionUrl = process.env.PERFORMANCE_DATABASE_URL?.trim();
if (!connectionUrl) {
  console.error("PERFORMANCE_DATABASE_URL is required");
  process.exit(1);
}

const store = new PostgresPerformanceStore(connectionUrl, { readOnly: true });
try {
  // The slot's table is created by its first scheduled run; until then it has no captures.
  const pairs = await store.loadHourlyGradingPairs("evening").catch((error: unknown) => {
    if ((error as { code?: string }).code === "42P01") return null;
    throw error;
  });
  if (pairs === null) {
    console.log("no table yet: the Evening Slot has not run");
  } else {
    const replay = replayBlockGrades(pairs);
    const dates = pairs.map((pair) => pair.capture.targetDate).sort();
    console.log(`target dates   ${dates[0] ?? "-"} to ${dates[dates.length - 1] ?? "-"}`);
    console.log(`station-days   ${replay.stationDays}`);
    console.log(`total blocks   ${replay.totalBlocks}`);
    console.log(`excluded       ${replay.excludedBlocks} (unknown hour beside a wet block, rule b)`);
    console.log(`graded blocks  ${replay.gradedBlocks}`);
    console.log(`blocks with an hour ASOS published no row for  ${replay.blocksWithMissingHourRow} (counted as 0 mm)`);
    console.log("");
    const line = (row: BlockReplayRow) => [
      String(row.provider).padEnd(16),
      String(row.units).padStart(7),
      (row.units === 0 ? "-" : `${((100 * row.wetUnits) / row.units).toFixed(1)}%`).padStart(7),
      (row.brier === null ? "-" : row.brier.toFixed(4)).padStart(8),
      (row.score === null ? "-" : String(row.score)).padStart(6),
      (row.caughtPct === null ? "-" : `${row.caughtPct}%`).padStart(8),
      (row.needlessPct === null ? "-" : `${row.needlessPct}%`).padStart(8),
    ].join("");
    console.log(["provider".padEnd(16), "blocks".padStart(7), "wet".padStart(7), "Brier".padStart(8), "score".padStart(6), "caught".padStart(8), "needless".padStart(8)].join(""));
    for (const row of [...replay.providers, replay.equalBlend]) console.log(line(row));
  }
} finally {
  await store.close();
}
