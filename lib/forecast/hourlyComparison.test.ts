import assert from "node:assert/strict";
import test from "node:test";
import { kstStamp } from "./kstStamp.ts";
import { buildHourlyComparison } from "./hourlyComparison.ts";
import { seoulCaptureTime, seoulHourlySnapshots } from "../../tests/browser/fixtures/seoul-hourly.ts";

const at = (stamp: string) => Date.parse(`${stamp}:00+09:00`);

test("the Seoul replay preserves published stamps, numeric readings and ranges", () => {
  const comparison = buildHourlyComparison(seoulHourlySnapshots, seoulCaptureTime);
  assert.deepEqual(comparison.dates, ["2026-11-22", "2026-11-23"]);
  const wet = at("2026-11-23T15:00");
  const [open, kma, weather, visual] = comparison.sources;
  assert.deepEqual(open.hours[wet], { chance: 100, amount: 1.28 });
  assert.deepEqual(kma.hours[wet], { chance: 60, amount: 3 });
  assert.equal(weather.hours[wet].chance, 71);
  assert.equal(visual.hours[wet].amount, 0.7);
  assert.deepEqual(kma.hours[at("2026-11-23T18:00")].amount, { lowMm: 0, highMm: 1 });
  assert.equal(kstStamp(wet), "2026-11-23T15:00");
});

test("comparison preserves stale status, precision, invalid readings and gaps", () => {
  const snapshots = structuredClone(seoulHourlySnapshots);
  const [open, kma, , visual] = snapshots;
  visual.status.stale = true;
  open.hourly[15].precipitationAmountUnrounded = 0.0025;
  kma.hourly[15].precipitationAmount = 0;
  kma.hourly[16].precipitationProbability = 101;
  kma.hourly.push({ ...kma.hourly[17] });
  open.hourly = open.hourly.filter((hour) => !hour.time.includes("T19:00:00"));
  const asOf = new Date("2026-11-23T14:30:00+09:00");
  const data = buildHourlyComparison(snapshots, asOf);
  const [fresh, duplicate, , stale] = data.sources;
  assert.equal(stale.status, "stale");
  assert.equal(fresh.hours[Date.parse(open.hourly[15].time)].amount, 0.0025);
  assert.equal(duplicate.hours[Date.parse(kma.hourly[16].time)].chance, "invalid");
  assert.deepEqual(duplicate.hours[Date.parse(kma.hourly[17].time)], { chance: "invalid", amount: "invalid" });
  assert.equal(fresh.hours[at("2026-11-23T19:00")], undefined);
});
