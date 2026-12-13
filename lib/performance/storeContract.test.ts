import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryPerformanceStore } from "./store.ts";
import { runPerformanceStoreContract } from "./storeContract.ts";

/**
 * The PostgreSQL adapter re-implements bounded selection and station retirement
 * in SQL. Point PERFORMANCE_STORE_CONTRACT_URL at a disposable database to run
 * the identical contract against it — the suite truncates its tables, so it must
 * never be the production URL.
 */
const contractUrl = process.env.PERFORMANCE_STORE_CONTRACT_URL?.trim();

// URLs can alias the same database through pooling, DNS or driver defaults.
// Never make destructive tests depend on inferring database identity from URLs.
if (contractUrl && process.env.PERFORMANCE_DATABASE_URL?.trim()) {
  throw new Error("Unset PERFORMANCE_DATABASE_URL before running the destructive SQL contract.");
}

runPerformanceStoreContract("in-memory store", async () => new InMemoryPerformanceStore());

if (contractUrl) {
  const { PostgresPerformanceStore } = await import("./postgres.ts");
  const { default: postgres } = await import("postgres");

  runPerformanceStoreContract("postgresql store", async () => {
    const sql = postgres(contractUrl, { max: 1 });
    try {
      await sql.unsafe(`
        truncate table
          performance_captures,
          performance_observations,
          performance_stations
        restart identity cascade
      `);
    } catch {
      // First run against an empty database: initialize() creates the tables.
    } finally {
      await sql.end({ timeout: 5 });
    }
    return new PostgresPerformanceStore(contractUrl);
  });

  test("coverage isolates all slots, target dates and first KST capture times", async () => {
    const writer = new PostgresPerformanceStore(contractUrl);
    const reader = new PostgresPerformanceStore(contractUrl, { readOnly: true });
    try {
      await writer.initialize();
      const stations = ["901", "902"].map((id) => ({
        id, network: "ASOS" as const, name: id, latitude: 37, longitude: 127,
        elevationM: 10, activeFrom: "2026-01-01", activeTo: null,
      }));
      await writer.syncStations([...await writer.listStations(), ...stations], "2026-12-12");
      const targetDate = "2099-01-02";
      const base = { stationId: "901", targetDate, providers: [], capturedAt: "2099-01-01T16:00:00Z" };
      const frozenBlend = { adaptiveProbability: null, equalProbability: null, influence: {} };
      await writer.saveCapture({ ...base, cohort: "06", frozenBlend });
      await writer.saveCapture({ ...base, cohort: "18", frozenBlend, capturedAt: "2099-01-01T09:00:00Z" });
      await writer.saveCapture({ ...base, cohort: "06", frozenBlend, stationId: "902" });
      await writer.saveMorningCapture({ ...base, windowStartHour: 7, equalProbability: null });
      await writer.saveEveningCapture({ ...base, windowStartHour: 0, equalProbability: null,
        capturedAt: "2099-01-01T10:30:00Z" });
      for (const [slot, stations, firstCaptureKst] of [
        ["06", 2, "2099-01-02 01:00"], ["18", 1, "2099-01-01 18:00"],
        ["morning", 1, "2099-01-02 01:00"], ["evening", 1, "2099-01-01 19:30"],
      ] as const) {
        const rows = await reader.loadCaptureCounts(slot, targetDate, targetDate);
        assert.deepEqual([...rows], [{ targetDate, stations, firstCaptureKst }]);
        assert.equal((await reader.loadCaptureCounts(slot, "2099-01-01", "2099-01-01")).length, 0);
      }
    } finally {
      await Promise.all([writer.close(), reader.close()]);
    }
  });

  test("serving sessions can read but reject writes even with a writable credential", async () => {
    const writer = new PostgresPerformanceStore(contractUrl);
    const reader = new PostgresPerformanceStore(contractUrl, { readOnly: true });
    try {
      await writer.initialize();
      assert.ok(Array.isArray(await reader.listStations()));
      await assert.rejects(reader.saveObservation({
        stationId: "108", date: "2026-09-01", observedMm: 0,
        observedAt: "2026-09-02T00:00:00.000Z", source: "kma-asos",
      }), { code: "25006" });
    } finally {
      await Promise.all([writer.close(), reader.close()]);
    }
  });
} else {
  test("postgresql store contract", { skip: "set PERFORMANCE_STORE_CONTRACT_URL to run" }, () => {});
}
