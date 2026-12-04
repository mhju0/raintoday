import assert from "node:assert/strict";
import test from "node:test";
import {
  HOURLY_BLEND_PROVIDER_IDS,
  amountBlocks,
  amountSwitchVerdict,
  amountWeights,
  blendAmountError,
  blendBlockAmount,
  blockAmount,
  blockChance,
  hoursByIndex,
  hourStampOf,
  isWetBlock,
  observedBlocks,
  providerBlockChances,
  observedHourIndex,
  providerAmountErrors,
  providerBlockRange,
  type AmountBlock,
} from "./hourlyAmount.ts";
import type {
  HourlyGradingPair,
  HourlyPrecipObservation,
  MorningCapture,
  MorningProviderForecast,
} from "./types.ts";

const DATE = "2026-10-24";

function stampAt(date: string, hour: number): string {
  return `${date}T${String(hour).padStart(2, "0")}:00:00+09:00`;
}

/** Provider hours stamped `fromStamp`..`toStamp` on DATE (24 = next date's 00:00). */
function forecast(
  provider: MorningProviderForecast["provider"],
  amounts: Record<number, number | null>,
): MorningProviderForecast {
  return {
    provider,
    probability: 50,
    hours: Object.entries(amounts).map(([stamp, amountMm]) => ({
      time: Number(stamp) === 24 ? stampAt("2026-10-25", 0) : stampAt(DATE, Number(stamp)),
      probability: 50,
      amountMm,
    })),
  };
}

function observation(mm: (number | null)[]): HourlyPrecipObservation {
  return {
    stationId: "106",
    date: DATE,
    hours: Array.from({ length: 24 }, (_, i) => (mm[i] === undefined ? { mm: 0, qcFlag: null } : mm[i] === null ? null : { mm: mm[i], qcFlag: null })),
    observedAt: "2026-10-26T07:00:00+09:00",
    source: "kma-asos",
  };
}

function capture(providers: MorningProviderForecast[]): MorningCapture {
  return {
    stationId: "106",
    targetDate: DATE,
    capturedAt: "2026-10-24T07:00:00+09:00",
    windowStartHour: 7,
    providers,
    equalProbability: 50,
  };
}

test("an hour-ending stamp names the hour before it, and the next date's 00:00 is the day's last hour", () => {
  assert.equal(observedHourIndex(stampAt(DATE, 7), DATE, "ending"), 6);
  assert.equal(observedHourIndex(stampAt("2026-10-25", 0), DATE, "ending"), 23);
  assert.equal(observedHourIndex(stampAt(DATE, 0), DATE, "ending"), null);
  assert.equal(observedHourIndex(stampAt(DATE, 7), DATE, "starting"), 7);
  assert.equal(observedHourIndex(stampAt("2026-10-25", 0), DATE, "starting"), null);
});

test("a block amount needs all three of its hours; a gap is unknown, never dry", () => {
  const full = forecast("open-meteo", { 22: 0.5, 23: 1, 24: 1.5 });
  assert.deepEqual(providerBlockRange(full, DATE, 21, "ending"), { lowMm: 3, highMm: 3 });
  const gap = forecast("open-meteo", { 22: 0.5, 23: null, 24: 1.5 });
  assert.equal(providerBlockRange(gap, DATE, 21, "ending"), null);
});

test("a band fills its hour, and the block's bounds add up; one open band leaves the top open", () => {
  const banded = forecast("kma", { 22: 0.5, 23: null, 24: 1.5 });
  banded.hours[1].amountRangeMm = { lowMm: 0, highMm: 1 };
  assert.deepEqual(providerBlockRange(banded, DATE, 21, "ending"), { lowMm: 2, highMm: 3 });
  banded.hours[2] = { ...banded.hours[2], amountMm: null, amountRangeMm: { lowMm: 50, highMm: null } };
  assert.deepEqual(providerBlockRange(banded, DATE, 21, "ending"), { lowMm: 50.5, highMm: null });
});

test("blocks keep only those every scored provider and the station fill completely", () => {
  const pair: HourlyGradingPair = {
    capture: capture([
      // Open-Meteo stamps the hour ending: stamps 10–12 cover hours 9–11.
      forecast("open-meteo", { 10: 1, 11: 1, 12: 1, 13: 0, 14: 0, 15: 0 }),
      // Visual Crossing is hour-ending too since 2.9.0.
      forecast("visual-crossing", { 10: 2, 11: 2, 12: 2, 13: 0, 14: 0 }),
    ]),
    observation: observation([]),
  };
  const blocks = amountBlocks([pair], ["open-meteo", "visual-crossing"], "starting");
  assert.deepEqual(blocks.map((block) => block.start), [9]);
  assert.deepEqual(blocks[0].forecastMm, { "open-meteo": 3, "visual-crossing": 6 });

  const unknownHour = { ...pair, observation: observation(Object.assign([], { 10: null })) };
  assert.deepEqual(amountBlocks([unknownHour], ["open-meteo", "visual-crossing"], "starting"), []);
});

test("the average renormalizes over the providers that carry an amount", () => {
  assert.equal(blendBlockAmount({ "open-meteo": 2, "visual-crossing": 4 }, null), 3);
  assert.equal(blendBlockAmount({ "open-meteo": 2, "visual-crossing": 4 }, { "open-meteo": 0.75, "visual-crossing": 0.25 }), 2.5);
  assert.equal(blendBlockAmount({ "open-meteo": 2 }, { "open-meteo": 0.6, "visual-crossing": 0.4 }), 2);
});

function block(date: string, observedMm: number, om: number, vc: number, stationId = "106"): AmountBlock {
  return {
    stationId,
    targetDate: date,
    start: 9,
    observedMm,
    forecastMm: { "open-meteo": om, "visual-crossing": vc },
    forecastRangeMm: {},
  };
}

function banded(observedMm: number, lowMm: number, highMm: number | null): AmountBlock {
  return { ...block(DATE, observedMm, 0, 0), forecastRangeMm: { kma: { lowMm, highMm } } };
}

test("a band misses by its distance to the measured rain, and nothing when the rain falls inside it", () => {
  const blocks = [banded(2, 1, 3), banded(5, 1, 3), banded(60, 50, null), banded(0, 1, 3)];
  // A band always forecasts rain, so even the dry block is wet.
  assert.ok(blocks.every(isWetBlock));
  const kma = providerAmountErrors(blocks, ["kma"]).kma;
  assert.equal(kma?.wetBlocks, 4);
  assert.equal(kma?.bandBlocks, 4);
  // Misses 0, 2 (under), 0, 1 (over).
  assert.equal(kma?.meanAbsErrorMm, 0.75);
  assert.equal(kma?.biasMm, -0.25);
});

test("the averages leave out blocks with a band, since a band is never turned into a number", () => {
  const blocks = [banded(2, 1, 3), block(DATE, 2, 3, 5)];
  const plain = blendAmountError(blocks, null);
  assert.equal(plain.wetBlocks, 1);
  assert.equal(plain.meanAbsErrorMm, 2);
});

test("the provider that misses by less gets more weight, held under the cap", () => {
  const blocks = [block(DATE, 2, 2.5, 4), block(DATE, 0, 0, 0)];
  const errors = providerAmountErrors(blocks, ["open-meteo", "visual-crossing"]);
  // The dry block is not wet for anyone and is left out.
  assert.equal(errors["open-meteo"]?.wetBlocks, 1);
  assert.equal(errors["open-meteo"]?.meanAbsErrorMm, 0.5);
  assert.equal(errors["visual-crossing"]?.meanAbsErrorMm, 2);
  const weights = amountWeights(errors, 0.05, 0.6);
  assert.ok(Math.abs((weights["open-meteo"] ?? 0) - 0.6) < 1e-12);
  assert.ok(Math.abs((weights["visual-crossing"] ?? 0) - 0.4) < 1e-12);
});

function dates(count: number): string[] {
  return Array.from({ length: count }, (_, i) =>
    new Date(Date.UTC(2026, 9, 1) + i * 86_400_000).toISOString().slice(0, 10));
}

function stationDays(make: (stationId: string) => AmountBlock): AmountBlock[] {
  return ["90", "106", "143"].map((stationId) => make(stationId));
}

test("the switch rule holds when one provider is better day after day", () => {
  const blocks = dates(60).flatMap((date) =>
    stationDays((stationId) => block(date, 2, 2.2, 3.5, stationId)));
  const verdict = amountSwitchVerdict(blocks, ["open-meteo", "visual-crossing"], 0.05, 0.6);
  assert.deepEqual(verdict.reasons, []);
  assert.equal(verdict.ready, true);
  assert.equal(verdict.outOfSample.datesWon, 30);
});

test("the switch rule refuses too few days, even when the weights help", () => {
  const blocks = dates(5).flatMap((date) =>
    stationDays((stationId) => block(date, 2, 2.2, 3.5, stationId)));
  const verdict = amountSwitchVerdict(blocks, ["open-meteo", "visual-crossing"], 0.05, 0.6);
  assert.equal(verdict.ready, false);
  assert.ok(verdict.reasons.includes("5 of 60 days"));
});

test("the switch rule refuses weights that win on one storm and lose on most days", () => {
  const all = dates(60);
  const blocks = all.flatMap((date, i) => stationDays((stationId) => {
    // Earlier dates teach the weights to favour Open-Meteo.
    if (i < 30) return block(date, 2, 2.2, 3.5, stationId);
    // One later storm where Open-Meteo is far closer…
    if (i === 30) return block(date, 40, 38, 10, stationId);
    // …and every other later day Visual Crossing is closer.
    return block(date, 2, 3, 2.1, stationId);
  }));
  const verdict = amountSwitchVerdict(blocks, ["open-meteo", "visual-crossing"], 0.05, 0.6);
  assert.ok((verdict.outOfSample.weighted.meanAbsErrorMm ?? 1e9) < (verdict.outOfSample.equal.meanAbsErrorMm ?? 0));
  assert.equal(verdict.ready, false);
  assert.ok(verdict.reasons.some((reason) => reason.startsWith("weights win on 1 of 30")));
});

// ---- Block chances, stamps and the unknown-hour rule (DECISIONS 2026-12-04) ----

const hourAt = (date: string, hour: number, probability: number | null) => ({
  time: stampAt(date, hour),
  probability,
});
const NEXT = "2026-10-25";

test("stamps map to observation hours: ending, starting, and the midnight hour", () => {
  assert.equal(observedHourIndex(stampAt(DATE, 1), DATE, "ending"), 0);
  assert.equal(observedHourIndex(stampAt(DATE, 14), DATE, "ending"), 13);
  assert.equal(observedHourIndex(stampAt(DATE, 0), DATE, "ending"), null, "the day's own 00:00 ends the previous day's last hour");
  assert.equal(observedHourIndex(stampAt(NEXT, 0), DATE, "ending"), 23);
  assert.equal(observedHourIndex(stampAt(NEXT, 1), DATE, "ending"), null);
  assert.equal(observedHourIndex(stampAt(DATE, 0), DATE, "starting"), 0);
  assert.equal(observedHourIndex(stampAt(DATE, 23), DATE, "starting"), 23);
  assert.equal(observedHourIndex(stampAt(NEXT, 0), DATE, "starting"), null);
});

test("every compared hourly provider but Pirate Weather reads hour-ending", () => {
  for (const provider of HOURLY_BLEND_PROVIDER_IDS) assert.equal(hourStampOf(provider), "ending", provider);
  assert.equal(hourStampOf("pirate-weather"), "starting");
  assert.deepEqual([...HOURLY_BLEND_PROVIDER_IDS], ["open-meteo", "kma", "weather-api", "visual-crossing"]);
});

test("a block chance is the highest of its three hours and null when any is missing", () => {
  // Hour-ending: stamps 22, 23 and the next 00:00 cover hours 21, 22 and 23, the last block.
  const ending = [hourAt(DATE, 22, 10), hourAt(DATE, 23, 70), hourAt(NEXT, 0, 30)];
  assert.deepEqual(providerBlockChances(ending, DATE, "ending"), [null, null, null, null, null, null, null, 70]);
  // Hour-starting reads stamps 21, 22, 23 as block 7; the next date's 00:00 is outside.
  const starting = [hourAt(DATE, 21, 5), hourAt(DATE, 22, 90), hourAt(DATE, 23, 5), hourAt(NEXT, 0, 99)];
  assert.deepEqual(providerBlockChances(starting, DATE, "starting")[7], 90);
  // A hole inside the block voids it.
  assert.equal(providerBlockChances([hourAt(DATE, 22, 10), hourAt(NEXT, 0, 30)], DATE, "ending")[7], null);
  assert.equal(providerBlockChances([hourAt(DATE, 22, 10), hourAt(DATE, 23, null), hourAt(NEXT, 0, 30)], DATE, "ending")[7], null);
  // Out-of-range chances are not chances.
  assert.equal(providerBlockChances([hourAt(DATE, 22, 10), hourAt(DATE, 23, 101), hourAt(NEXT, 0, 30)], DATE, "ending")[7], null);
});

test("the first block reads stamps 01:00 to 03:00 when hour-ending, 00:00 to 02:00 when hour-starting", () => {
  const ending = [1, 2, 3].map((hour) => hourAt(DATE, hour, hour * 10));
  assert.equal(providerBlockChances(ending, DATE, "ending")[0], 30);
  const starting = [0, 1, 2].map((hour) => hourAt(DATE, hour, hour * 10 + 5));
  assert.equal(providerBlockChances(starting, DATE, "starting")[0], 25);
});

test("serving may let the current block keep the hours that remain; grading never does", () => {
  const byIndex = hoursByIndex([hourAt(DATE, 14, 40), hourAt(DATE, 15, 20)], DATE, "ending");
  assert.equal(blockChance(byIndex, 12), null);
  assert.equal(blockChance(byIndex, 12, true), 40);
  assert.equal(blockChance(hoursByIndex([], DATE, "ending"), 12, true), null);
});

test("a block amount needs all three exact hours; a band is never a number", () => {
  const exact = hoursByIndex([1, 2, 3].map((hour) => ({ ...hourAt(DATE, hour, 10), amountMm: 0.5 })), DATE, "ending");
  assert.equal(blockAmount(exact, 0), 1.5);
  const banded = hoursByIndex(
    [{ ...hourAt(DATE, 1, 10), amountMm: 0.5 }, { ...hourAt(DATE, 2, 10), amountMm: null }, { ...hourAt(DATE, 3, 10), amountMm: 0.5 }],
    DATE,
    "ending",
  );
  assert.equal(blockAmount(banded, 0), null);
});

function hoursOf(spec: Record<number, { mm: number | null; flag?: string | null }>): HourlyPrecipObservation {
  return {
    stationId: "108",
    date: DATE,
    hours: Array.from({ length: 24 }, (_, index) => {
      const entry = spec[index];
      return entry === undefined ? { mm: 0, qcFlag: null } : { mm: entry.mm, qcFlag: entry.flag ?? null };
    }),
    observedAt: "2026-10-26T07:00:00+09:00",
    source: "kma-asos",
  };
}

const excludedOf = (observation: HourlyPrecipObservation) => observedBlocks(observation).map((block) => block.excluded);

test("rule b: a dry block with an unknown hour beside a wet block is excluded", () => {
  // Block 1 (hours 3-5) wet; blocks 0 and 2 dry, each with a flag-9 hour.
  const observation = hoursOf({ 4: { mm: 2 }, 1: { mm: 0, flag: "9" }, 7: { mm: 0, flag: "9" } });
  assert.deepEqual(excludedOf(observation), [true, false, true, false, false, false, false, false]);
});

test("rule b at the edges: block 0 and block 7 each have one neighbor", () => {
  const first = hoursOf({ 0: { mm: 0, flag: "9" }, 4: { mm: 1 } });
  assert.deepEqual(excludedOf(first), [true, false, false, false, false, false, false, false]);
  const last = hoursOf({ 23: { mm: 0, flag: "9" }, 19: { mm: 1 } });
  assert.deepEqual(excludedOf(last), [false, false, false, false, false, false, false, true]);
  // A wet block 0 does not wrap around to block 7.
  const wrap = hoursOf({ 23: { mm: 0, flag: "9" }, 1: { mm: 3 } });
  assert.equal(excludedOf(wrap)[7], false);
});

test("rule b: a wet block on the next date does not count, since blocks are compared inside one date", () => {
  // Block 7 is dry with an unknown hour and nothing on this date is wet; the next
  // date's block 0 belongs to another observation.
  assert.deepEqual(excludedOf(hoursOf({ 23: { mm: 0, flag: "9" } })), Array(8).fill(false));
});

test("rule b: only a dry block with an unknown hour, and only beside a wet one", () => {
  // The flagged blocks are wet themselves, so they are graded.
  assert.deepEqual(excludedOf(hoursOf({ 4: { mm: 2, flag: "9" }, 22: { mm: 0.1, flag: "9" } })), Array(8).fill(false));
  // A dry block next to a wet one with no unknown hour stays graded.
  assert.equal(excludedOf(hoursOf({ 4: { mm: 2 } }))[0], false);
  // A flag 9 away from any wet block stays graded and counts as 0 mm.
  assert.deepEqual(excludedOf(hoursOf({ 10: { mm: 0, flag: "9" }, 22: { mm: 1 } })), Array(8).fill(false));
});

test("rule b: a wet neighbor whose own hours are all unknown still triggers it, and is never excluded itself", () => {
  const observation = hoursOf({
    3: { mm: 0.1, flag: "9" }, 4: { mm: 0.1, flag: "9" }, 5: { mm: 0.1, flag: "9" },
    2: { mm: 0, flag: "9" },
  });
  const blocks = observedBlocks(observation);
  assert.equal(blocks[1].wet, true);
  assert.equal(blocks[1].excluded, false);
  assert.equal(blocks[0].excluded, true);
});

test("observed blocks: null mm counts as 0, the wet bar is 0.1 mm, a missing hour row is only reported", () => {
  const observation = hoursOf({ 0: { mm: null }, 1: { mm: 0.05 }, 2: { mm: 0.05 }, 9: { mm: 0.1 } });
  observation.hours[20] = null;
  const blocks = observedBlocks(observation);
  assert.equal(blocks.length, 8);
  assert.equal(blocks[0].wet, true, "0.05 + 0.05 reaches 0.1");
  assert.equal(blocks[3].wet, true);
  assert.equal(blocks[6].missingHourRow, true);
  assert.equal(blocks[6].wet, false);
  assert.equal(blocks[6].excluded, false);
});
