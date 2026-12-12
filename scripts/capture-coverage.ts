import { captureCoverage } from "../lib/performance/coverage.ts";
import { PostgresPerformanceStore } from "../lib/performance/postgres.ts";

async function main() {
  const url = process.env.PERFORMANCE_DATABASE_URL?.trim();
  if (!url) throw new Error("PERFORMANCE_DATABASE_URL is required");
  const store = new PostgresPerformanceStore(url, { readOnly: true });
  const now = new Date();
  try {
    for (const slot of ["06", "18", "morning", "evening"] as const) {
      try {
        const days = await captureCoverage(store, slot, now, 14);
        console.log(JSON.stringify({ slot, days }));
        if (days.some((day) => day.stations === 0)) process.exitCode ||= 1;
      } catch {
        console.error(`Coverage unavailable for ${slot}. Check connectivity and table read permissions.`);
        process.exitCode = 2;
      }
    }
  } finally {
    await store.close();
  }
}

main().catch(() => {
  console.error("Coverage unavailable. Check PERFORMANCE_DATABASE_URL and database access.");
  process.exitCode = 2;
});
