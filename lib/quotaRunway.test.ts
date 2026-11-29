import assert from "node:assert/strict";
import test from "node:test";

import { evaluateQuotaRunway } from "./quotaRunway.ts";

const DAY = 86_400;
const observedAt = new Date("2026-11-28T00:00:00+09:00");

test("quota that exactly covers the projected burn and the reserve passes", () => {
  // 10 days left at 194/day = 1,940, plus a 1,000 reserve.
  const runway = evaluateQuotaRunway({
    remaining: 2_940,
    resetSeconds: 10 * DAY,
    observedAt,
    callsPerCohort: 97,
    reserve: 1_000,
  });
  assert.equal(runway.needed, 2_940);
  assert.equal(runway.ok, true);
  assert.equal(runway.shortfall, 0);
});

test("one call below the requirement fails, and reports how far short", () => {
  const runway = evaluateQuotaRunway({
    remaining: 2_939,
    resetSeconds: 10 * DAY,
    observedAt,
    callsPerCohort: 97,
    reserve: 1_000,
  });
  assert.equal(runway.ok, false);
  assert.equal(runway.shortfall, 1);
});

test("a large balance still fails when the period has long enough left to spend it", () => {
  // The point of runway over a fixed threshold: 5,000 left is comfortable with
  // three days to go and not nearly enough with thirty.
  const early = evaluateQuotaRunway({
    remaining: 5_000,
    resetSeconds: 30 * DAY,
    observedAt,
    callsPerCohort: 97,
    reserve: 1_000,
  });
  const late = evaluateQuotaRunway({
    remaining: 5_000,
    resetSeconds: 3 * DAY,
    observedAt,
    callsPerCohort: 97,
    reserve: 1_000,
  });
  assert.equal(early.ok, false);
  assert.equal(late.ok, true);
});

test("a cohort within the final hour consumes one full station roster before reset", () => {
  const runway = evaluateQuotaRunway({
    remaining: 1_020,
    observedAt: new Date("2026-11-28T17:30:00+09:00"),
    resetSeconds: 3_600,
    callsPerCohort: 97,
    reserve: 1_000,
  });
  assert.equal(runway.scheduledCohorts, 1);
  assert.equal(runway.needed, 1_097);
  assert.equal(runway.ok, false);
});

test("a slot at reset belongs to the new period and the overnight KST slot is counted", () => {
  const input = {
    remaining: 1_020,
    observedAt: new Date("2026-11-28T23:50:00+09:00"),
    resetSeconds: (6 * 60 + 20) * 60,
    callsPerCohort: 97,
    reserve: 1_000,
  };
  assert.equal(evaluateQuotaRunway(input).scheduledCohorts, 0);
  assert.equal(evaluateQuotaRunway({ ...input, resetSeconds: input.resetSeconds + 1 }).scheduledCohorts, 1);
});

test("at the moment of reset only the reserve is required", () => {
  const runway = evaluateQuotaRunway({
    remaining: 1_000,
    resetSeconds: 0,
    observedAt,
    callsPerCohort: 97,
    reserve: 1_000,
  });
  assert.equal(runway.needed, 1_000);
  assert.equal(runway.ok, true);
  assert.equal(runway.daysLeft, 0);
});

test("an unusable header value is rejected rather than silently passing", () => {
  // Fail closed: a quota we cannot read is not a quota we can vouch for.
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    assert.throws(
      () =>
        evaluateQuotaRunway({
          remaining: bad,
          resetSeconds: DAY,
          observedAt,
        callsPerCohort: 97,
          reserve: 1_000,
        }),
      RangeError,
    );
  }
  assert.throws(
    () =>
      evaluateQuotaRunway({
        remaining: 1_000,
        resetSeconds: Number.NaN,
        observedAt,
        callsPerCohort: 97,
        reserve: 1_000,
      }),
    RangeError,
  );
});
