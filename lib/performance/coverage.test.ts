import assert from "node:assert/strict";
import test from "node:test";
import { captureCoverage, closedTargets, coverageWarning } from "./coverage.ts";

const now = new Date("2026-12-11T00:08:00+09:00");

test("only a closed KST collection date can be missing, including across New Year", () => {
  const midnight = new Date("2026-12-31T15:00:00Z");
  const before = new Date(+midnight - 1);
  for (const slot of ["06", "18", "evening"] as const) {
    assert.deepEqual(closedTargets(slot, before, 1), ["2026-12-31"]);
    assert.deepEqual(closedTargets(slot, midnight, 2), ["2026-12-31", "2027-01-01"]);
  }
  assert.deepEqual(closedTargets("morning", before, 1), ["2026-12-30"]);
  assert.deepEqual(closedTargets("morning", midnight, 1), ["2026-12-31"]);
  assert.throws(() => closedTargets("morning", midnight, 0), RangeError);
});

test("a successful post-midnight capture for tomorrow cannot hide today's gap", async () => {
  const store = {
    async loadCaptureCounts(slot: string, from: string, to: string) {
      assert.deepEqual([slot, from, to], ["evening", "2026-12-10", "2026-12-11"]);
      return [{ targetDate: from, stations: 95, firstCaptureKst: "2026-12-09 21:25" }];
    },
  };
  const rows = await captureCoverage(store, "evening", now, 2);
  assert.equal(rows[0].stations, 95);
  assert.deepEqual(rows[1], { targetDate: "2026-12-11", stations: 0, firstCaptureKst: null });
  assert.match((await coverageWarning(store, "evening", now))!, /evening.*2026-12-11/);
});

test("read faults remain faults and never become missing dates or leak error details", async () => {
  const store = { async loadCaptureCounts() { throw new Error("private failure"); } };
  await assert.rejects(captureCoverage(store, "morning", now, 14), /private failure/);
  const warning = await coverageWarning(store, "morning", now);
  assert.match(warning!, /Could not check morning/);
  assert.doesNotMatch(warning!, /private failure|No stored/);
});

test("a partial station count is reported without declaring a whole date missing", async () => {
  const store = {
    async loadCaptureCounts() {
      return ["2026-12-10", "2026-12-11"].map((targetDate) => ({
        targetDate, stations: 1, firstCaptureKst: "2026-12-09 18:10",
      }));
    },
  };
  assert.equal(await coverageWarning(store, "18", now), null);
});

test("absent coverage configuration exits as unavailable, not a gap", async () => {
  const { spawnSync } = await import("node:child_process");
  const result = spawnSync(process.execPath, ["scripts/capture-coverage.ts"], {
    env: { ...process.env, PERFORMANCE_DATABASE_URL: "" }, encoding: "utf8",
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Coverage unavailable/);
});
