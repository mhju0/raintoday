import assert from "node:assert/strict";
import test from "node:test";
import { koreanDateAndHour } from "./koreanHour.ts";

test("Korean hours survive midnight, equivalent offsets and cache turnover", () => {
  const midnight = new Date("2027-01-01T00:00:00+09:00");
  const expected = { date: "2027-01-01", hour: 0 };
  assert.deepEqual(koreanDateAndHour(new Date(midnight.getTime() - 1)), { date: "2026-12-31", hour: 23 });
  assert.deepEqual(koreanDateAndHour(midnight), expected);
  assert.deepEqual(koreanDateAndHour(new Date("2026-12-31T15:00:00Z")), expected);
  for (let hour = 1; hour <= 1100; hour++) {
    const at = new Date(midnight.getTime() + hour * 3_600_000);
    assert.equal(koreanDateAndHour(at).hour, hour % 24);
  }
  assert.deepEqual(koreanDateAndHour(midnight), expected);
});
