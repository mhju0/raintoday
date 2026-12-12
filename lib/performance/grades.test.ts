import assert from "node:assert/strict";
import test from "node:test";
import {
  buildGradesView,
  GRADE_MINIMUM_MATCHED_DAYS,
  GRADE_MINIMUM_WET_DAYS,
  gradeScore,
  gradeTable,
  noStationGrades,
  replayBlockGrades,
  scoreUnits,
  unavailableGrades,
  type GradedUnit,
} from "./grades.ts";
import type {
  DailyGradingRow,
  ForecastCapture,
  HourlyGradingPair,
  HourlyPrecipObservation,
  MorningProviderForecast,
  PrecipProviderId,
} from "./types.ts";

const now = new Date("2026-12-04T10:00:00+09:00");
const station = { id: "108", name: "서울" };
const nameOf = (id: string) => id;

function dateAt(offset: number): string {
  // offset 1 = yesterday (2026-12-03), the newest completed target date.
  return new Date(Date.parse("2026-12-04T00:00:00.000Z") - offset * 86_400_000).toISOString().slice(0, 10);
}

function dailyRow(
  date: string,
  probabilities: Partial<Record<PrecipProviderId, number | null>>,
  observedMm: number | null,
  blend: Partial<ForecastCapture["frozenBlend"]> = {},
): DailyGradingRow {
  return {
    capture: {
      stationId: "108",
      targetDate: date,
      cohort: "18",
      capturedAt: `${date}T00:00:00+09:00`,
      providers: Object.entries(probabilities).map(([provider, probability]) => ({
        provider: provider as PrecipProviderId,
        probability: probability ?? null,
        amountMm: null,
      })),
      frozenBlend: { adaptiveProbability: null, equalProbability: null, influence: {}, ...blend },
    },
    observation: observedMm === null
      ? null
      : { stationId: "108", date, observedMm, observedAt: `${date}T23:59:00+09:00`, source: "kma-asos" },
  };
}

/** `count` completed days ending yesterday; every third day is wet. */
function dailyRows(count: number, chance: (wet: boolean, provider: PrecipProviderId) => number, providers: PrecipProviderId[]): DailyGradingRow[] {
  return Array.from({ length: count }, (_, index) => {
    const wet = index % 3 === 0;
    return dailyRow(
      dateAt(index + 1),
      Object.fromEntries(providers.map((provider) => [provider, chance(wet, provider)])),
      wet ? 5 : 0,
    );
  });
}

test("the score is 100 × (1 − Brier / (w × (1 − w))), clamped, and undefined without both outcomes", () => {
  assert.equal(gradeScore(0, 0.25), 100);
  assert.equal(gradeScore(0.1875 / 2, 0.25), 50);
  assert.equal(gradeScore(0.5, 0.25), 0, "worse than the usual chance clamps at 0");
  assert.equal(gradeScore(-0.1, 0.25), 100, "cannot pass 100");
  const noWet = scoreUnits([{ wet: false, chance: 10 }, { wet: false, chance: 20 }]);
  assert.equal(noWet.score, null);
  assert.notEqual(noWet.brier, null);
  assert.equal(scoreUnits([{ wet: true, chance: 80 }]).score, null);
  assert.equal(scoreUnits([]).score, null);
});

test("caught and needless use the 35% line on the wet and the dry units", () => {
  const score = scoreUnits([
    { wet: true, chance: 35 }, { wet: true, chance: 34 }, { wet: true, chance: 90 },
    { wet: false, chance: 35 }, { wet: false, chance: 10 }, { wet: false, chance: 0 }, { wet: false, chance: 0 },
  ]);
  assert.equal(score.caughtPct, 67);
  assert.equal(score.needlessPct, 25);
});

function units(count: number, providers: PrecipProviderId[], chance: (wet: boolean, provider: PrecipProviderId) => number): GradedUnit[] {
  return Array.from({ length: count }, (_, index) => {
    const wet = index % 3 === 0;
    return {
      day: dateAt(index + 1),
      wet,
      chances: Object.fromEntries(providers.map((provider) => [provider, chance(wet, provider)])),
    };
  });
}

test("the gate opens at 16 matched days and not at 15", () => {
  const pair: PrecipProviderId[] = ["open-meteo", "kma"];
  const good = (wet: boolean, provider: PrecipProviderId) => (wet ? (provider === "kma" ? 60 : 80) : provider === "kma" ? 30 : 10);
  const at16 = gradeTable("day", dailyRows(16, good, pair).map((row) => ({
    day: row.capture.targetDate,
    wet: row.observation!.observedMm > 0,
    chances: Object.fromEntries(row.capture.providers.map((p) => [p.provider, p.probability!])),
  })), nameOf);
  assert.equal(at16.status, "ranked");
  assert.equal(at16.matchedDays, 16);
  assert.equal(GRADE_MINIMUM_MATCHED_DAYS, 16);
  const at15 = gradeTable("day", dailyRows(15, good, pair).map((row) => ({
    day: row.capture.targetDate,
    wet: row.observation!.observedMm > 0,
    chances: Object.fromEntries(row.capture.providers.map((p) => [p.provider, p.probability!])),
  })), nameOf);
  assert.equal(at15.status, "insufficient");
  assert.equal(at15.matchedDays, 15, "the table still reports how far along it is");
  assert.deepEqual(at15.rows.filter((row) => row.state === "unmatched").map((row) => [row.id, row.score, row.rank]), [
    ["open-meteo", null, null], ["kma", null, null],
  ]);
});

test("a ranking needs three rainy days: two stay unranked, three rank", () => {
  const withWetDays = (wetDays: number, blocksPerDay = 1) =>
    Array.from({ length: 20 }, (_, index) => Array.from({ length: blocksPerDay }, (_, block): GradedUnit => {
      const wet = index < wetDays && block === 0;
      return { day: dateAt(index + 1), wet, chances: { "open-meteo": wet ? 80 : 10, kma: wet ? 60 : 30 } };
    })).flat();
  assert.equal(GRADE_MINIMUM_WET_DAYS, 3);
  const two = gradeTable("day", withWetDays(2), nameOf);
  assert.equal(two.status, "insufficient");
  assert.equal(two.wetUnits, 2);
  assert.ok(two.rows.every((row) => row.score === null && row.rank === null));
  assert.equal(gradeTable("day", withWetDays(3), nameOf).status, "ranked");
  // Blocks count rainy days, not wet blocks: four wet blocks on two days stay unranked.
  const blocks = gradeTable("block", withWetDays(2, 8).map((row, index) =>
    index === 1 || index === 9 ? { ...row, wet: true } : row), nameOf);
  assert.equal(blocks.wetUnits, 4);
  assert.equal(blocks.status, "insufficient");
  assert.equal(gradeTable("block", withWetDays(3, 8), nameOf).status, "ranked");
});

test("a set with no wet unit or no dry unit is never ranked", () => {
  const providers: PrecipProviderId[] = ["open-meteo", "kma"];
  const dry = Array.from({ length: 20 }, (_, index): GradedUnit => ({
    day: dateAt(index + 1), wet: false, chances: { "open-meteo": 10, kma: 20 },
  }));
  const table = gradeTable("day", dry, nameOf);
  assert.equal(table.status, "insufficient");
  assert.equal(table.matchedDays, 20);
  assert.equal(table.wetUnits, 0);
  assert.ok(providers.every((id) => table.rows.find((row) => row.id === id)!.score === null));
  assert.equal(gradeTable("day", [], nameOf).status, "absent");
});

test("ranks are competition ranks on the printed integer score, and equal first places tie", () => {
  // Same chances for two providers; a third is clearly worse.
  const set = units(24, ["open-meteo", "kma", "weather-api"], (wet, provider) =>
    provider === "weather-api" ? (wet ? 40 : 40) : wet ? 80 : 10);
  const table = gradeTable("day", set, nameOf);
  assert.equal(table.status, "tie");
  assert.deepEqual(table.rows.slice(0, 3).map((row) => [row.id, row.rank]), [["open-meteo", 1], ["kma", 1], ["weather-api", 3]]);
  const lonely = gradeTable("day", units(24, ["open-meteo", "kma"], (wet, provider) => (provider === "kma" ? (wet ? 60 : 30) : wet ? 90 : 5)), nameOf);
  assert.equal(lonely.status, "ranked");
  assert.deepEqual(lonely.rows.slice(0, 2).map((row) => [row.id, row.rank]), [["open-meteo", 1], ["kma", 2]]);
});

test("two Brier scores that print as the same integer share first place", () => {
  // 16 wet-share-1/3 days; chances differing by one point give different Brier, same rounded score.
  const set = units(24, ["open-meteo", "kma"], (wet, provider) => (wet ? (provider === "kma" ? 80.4 : 80) : 10));
  const [a, b] = ["open-meteo", "kma"].map((provider) =>
    scoreUnits(set.map((row) => ({ wet: row.wet, chance: row.chances[provider as PrecipProviderId]! }))));
  assert.notEqual(a.brier, b.brier);
  assert.equal(a.score, b.score);
  assert.equal(gradeTable("day", set, nameOf).status, "tie");
});

test("the matched set has the most providers, then the most shared days; scores never choose it", () => {
  // open-meteo and kma cover 20 days, weather-api only the last 10 (and is the best forecaster).
  const set: GradedUnit[] = [];
  for (let day = 1; day <= 20; day += 1) {
    for (let k = 0; k < 3; k += 1) {
      const wet = (day + k) % 3 === 0;
      const chances: GradedUnit["chances"] = { "open-meteo": wet ? 70 : 20, kma: wet ? 60 : 30 };
      if (day <= 10) chances["weather-api"] = wet ? 100 : 0;
      set.push({ day: dateAt(day), wet, chances });
    }
  }
  const table = gradeTable("day", set, nameOf);
  assert.equal(table.matchedDays, 20);
  assert.deepEqual(table.rows.map((row) => [row.id, row.state]), [
    ["open-meteo", "ranked"], ["kma", "ranked"], ["weather-api", "unmatched"], ["pirate-weather", "none"], ["visual-crossing", "none"],
  ]);
  const unmatched = table.rows.find((row) => row.id === "weather-api")!;
  assert.equal(unmatched.score, null);
  assert.equal(unmatched.units, 30);
  assert.equal(table.rows.find((row) => row.id === "open-meteo")!.units, table.units);
  // With 16 shared days among three providers, all three are ranked instead.
  const three = gradeTable("day", units(48, ["open-meteo", "kma", "weather-api"], (wet) => (wet ? 70 : 20)), nameOf);
  assert.equal(three.rows.filter((row) => row.state === "ranked").length, 3);
});

test("the leader is the daily table's single leader only; a tie or a failed gate names nobody", () => {
  const ranked = dailyRows(20, (wet, provider) => (provider === "kma" ? (wet ? 55 : 40) : wet ? 85 : 5), ["open-meteo", "kma"]);
  const view = buildGradesView({ station, now, daily: ranked, hourly: [], nameOf });
  assert.equal(view.status, "ready");
  assert.deepEqual(view.leader, { id: "open-meteo", name: "open-meteo" });
  assert.equal(view.daily!.status, "ranked");
  assert.equal(view.hourly!.status, "absent");
  assert.equal(view.asOf, "2026-12-03");
  assert.equal(view.windowDays, 30);
  assert.equal(view.minimumMatchedDays, 16);
  assert.equal(view.minimumWetDays, 3);
  const tied = buildGradesView({ station, now, daily: dailyRows(20, (wet) => (wet ? 80 : 10), ["open-meteo", "kma"]), hourly: [], nameOf });
  assert.equal(tied.daily!.status, "tie");
  assert.equal(tied.leader, null);
  const thin = buildGradesView({ station, now, daily: ranked.slice(0, 10), hourly: [], nameOf });
  assert.equal(thin.daily!.status, "insufficient");
  assert.equal(thin.leader, null);
});

test("only the last 30 completed dates count, and today is not one of them", () => {
  const rows = dailyRows(40, (wet) => (wet ? 80 : 10), ["open-meteo", "kma"]);
  rows.unshift(dailyRow("2026-12-04", { "open-meteo": 50, kma: 50 }, 3));
  const view = buildGradesView({ station, now, daily: rows, hourly: [], nameOf });
  assert.equal(view.daily!.matchedDays, 30);
});

test("recent days are the last seven dates, with the blend that was served and what fell", () => {
  const rows = [
    dailyRow(dateAt(1), { "open-meteo": 10 }, 0, { adaptiveProbability: 12, equalProbability: 9 }),
    dailyRow(dateAt(2), { "open-meteo": 70 }, 8, { adaptiveProbability: null, equalProbability: 64 }),
    dailyRow(dateAt(3), { "open-meteo": 70 }, null, { adaptiveProbability: 71, equalProbability: 64 }),
    dailyRow(dateAt(5), { "open-meteo": 50 }, 0.1, { adaptiveProbability: 150, equalProbability: null }),
  ];
  const { recentDays } = buildGradesView({ station, now, daily: rows, hourly: [], nameOf });
  assert.equal(recentDays.length, 7);
  assert.deepEqual(recentDays.map((day) => day.date), [dateAt(7), dateAt(6), dateAt(5), dateAt(4), dateAt(3), dateAt(2), dateAt(1)]);
  assert.deepEqual(recentDays.slice(-3), [
    { date: dateAt(3), probability: 71, wet: null },
    { date: dateAt(2), probability: 64, wet: true },
    { date: dateAt(1), probability: 12, wet: false },
  ]);
  assert.deepEqual(recentDays[0], { date: dateAt(7), probability: null, wet: null });
  assert.deepEqual(recentDays[2], { date: dateAt(5), probability: null, wet: true }, "an invalid chance is no chance");
});

// ---- Blocks ----

function stamp(date: string, hour: number) {
  const d = hour === 24 ? new Date(Date.parse(`${date}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10) : date;
  return `${d}T${String(hour % 24).padStart(2, "0")}:00:00+09:00`;
}

/** Hour-ending stamps 1..24 of `date`; hour index i carries chance(i). */
function endingHours(date: string, chance: (index: number) => number | null) {
  return Array.from({ length: 24 }, (_, index) => ({
    time: stamp(date, index + 1), probability: chance(index), amountMm: null,
  }));
}

function observation(date: string, wetHours: number[], flags: Record<number, string> = {}, stationId = "108"): HourlyPrecipObservation {
  return {
    stationId,
    date,
    hours: Array.from({ length: 24 }, (_, index) => ({ mm: wetHours.includes(index) ? 1 : 0, qcFlag: flags[index] ?? null })),
    observedAt: `${date}T23:59:00+09:00`,
    source: "kma-asos",
  };
}

function pairOf(date: string, providers: MorningProviderForecast[], obs: HourlyPrecipObservation): HourlyGradingPair {
  return {
    capture: {
      stationId: obs.stationId,
      targetDate: date,
      capturedAt: `${date}T00:00:00+09:00`,
      windowStartHour: 0,
      providers,
      equalProbability: null,
    },
    observation: obs,
  };
}

const forecaster = (provider: PrecipProviderId, chance: (index: number) => number | null, date: string): MorningProviderForecast => ({
  provider, probability: 50, hours: endingHours(date, chance),
});

test("blocks align stamps with the observed hours: a forecast stamped for hour 8 lands in the 6-9 block", () => {
  // Wet in hour 8 only (block 2). A hour-ending forecaster says 90 at the stamp ending hour 8 (09:00).
  const date = dateAt(1);
  const pair = pairOf(date, [forecaster("open-meteo", (index) => (index === 8 ? 90 : 5), date)], observation(date, [8]));
  const replay = replayBlockGrades([pair]);
  const open = replay.providers.find((row) => row.provider === "open-meteo")!;
  assert.equal(open.units, 8);
  assert.equal(open.wetUnits, 1);
  assert.equal(open.caughtPct, 100);
  assert.equal(open.needlessPct, 0);
  // Misaligned by one hour (hour-starting reading) the 90 would land in block 3 and miss.
  const shifted = replayBlockGrades([pairOf(date, [forecaster("open-meteo", (index) => (index === 9 ? 90 : 5), date)], observation(date, [8]))]);
  assert.equal(shifted.providers.find((row) => row.provider === "open-meteo")!.caughtPct, 0);
});

test("the midnight stamp grades the day's last block, and a missing hour leaves a block ungraded", () => {
  const date = dateAt(1);
  const pair = pairOf(date, [forecaster("open-meteo", (index) => (index === 23 ? 80 : 5), date)], observation(date, [23]));
  assert.equal(replayBlockGrades([pair]).providers.find((row) => row.provider === "open-meteo")!.caughtPct, 100);
  const hole = pairOf(date, [forecaster("open-meteo", (index) => (index === 4 ? null : 5), date)], observation(date, []));
  const row = replayBlockGrades([hole]).providers.find((entry) => entry.provider === "open-meteo")!;
  assert.equal(row.units, 7, "block 1 needs all three hours");
});

test("rule b drops excluded blocks for every provider and the replay counts them", () => {
  const date = dateAt(1);
  // Block 1 wet; block 0 dry with an unknown hour and so excluded.
  const obs = observation(date, [4], { 1: "9" });
  const replay = replayBlockGrades([pairOf(date, [forecaster("open-meteo", () => 20, date), forecaster("kma", () => 30, date)], obs)]);
  assert.equal(replay.stationDays, 1);
  assert.equal(replay.totalBlocks, 8);
  assert.equal(replay.excludedBlocks, 1);
  assert.equal(replay.gradedBlocks, 7);
  assert.equal(replay.providers.find((row) => row.provider === "open-meteo")!.units, 7);
});

test("the replay scores each provider on its own blocks and the equal blend on blocks all four covered", () => {
  const date = dateAt(1);
  const all = (["open-meteo", "kma", "weather-api", "visual-crossing"] as const).map((provider) =>
    forecaster(provider, () => 40, date));
  const partial = pairOf(dateAt(2), [forecaster("open-meteo", () => 40, dateAt(2))], observation(dateAt(2), [10]));
  const replay = replayBlockGrades([pairOf(date, all, observation(date, [10])), partial]);
  assert.equal(replay.totalBlocks, 16);
  assert.equal(replay.providers.find((row) => row.provider === "open-meteo")!.units, 16);
  assert.equal(replay.providers.find((row) => row.provider === "kma")!.units, 8);
  assert.equal(replay.equalBlend.units, 8);
  assert.equal(replay.equalBlend.brier, replay.providers.find((row) => row.provider === "kma")!.brier);
});

test("Pirate Weather gets no block grade even when a capture carries it", () => {
  const date = dateAt(1);
  const view = buildGradesView({
    station, now, daily: [], nameOf,
    hourly: Array.from({ length: 20 }, (_, index) => {
      const day = dateAt(index + 1);
      return pairOf(day, [
        forecaster("open-meteo", (hour) => (hour === 8 ? 90 : 5), day),
        forecaster("kma", (hour) => (hour === 8 ? 70 : 10), day),
        forecaster("pirate-weather", () => 50, day),
      ], observation(day, index % 2 === 0 ? [8] : []));
    }),
  });
  assert.equal(view.hourly!.unit, "block");
  assert.equal(view.hourly!.status === "ranked" || view.hourly!.status === "tie", true);
  assert.equal(view.hourly!.matchedDays, 20);
  assert.equal(view.hourly!.rows.find((row) => row.id === "pirate-weather")!.state, "none");
  assert.equal(view.leader, null, "the leader comes from the daily table");
  assert.ok(date);
});

test("a station-day whose observation does not match its capture is not graded", () => {
  const date = dateAt(1);
  const pair = pairOf(date, [forecaster("open-meteo", () => 40, date)], observation(date, [], {}, "999"));
  pair.capture.stationId = "108";
  assert.equal(replayBlockGrades([pair]).stationDays, 0);
});

test("no-station and unavailable views carry no tables and never a record of dry days", () => {
  for (const view of [noStationGrades(), unavailableGrades("서울")]) {
    assert.equal(view.daily, null);
    assert.equal(view.hourly, null);
    assert.equal(view.leader, null);
    assert.deepEqual(view.recentDays, []);
    assert.equal(view.asOf, null);
  }
  assert.equal(noStationGrades().status, "no-station");
  assert.equal(unavailableGrades("서울").status, "unavailable");
  assert.equal(unavailableGrades("서울").stationName, "서울");
});

test("binary rates use the printed chance while Brier keeps full precision", () => {
  for (const chance of [34.49, 34.5, 34.99, 35, 35.01]) {
    const score = scoreUnits([{ chance, wet: true }, { chance, wet: false }]);
    const expected = chance < 34.5 ? 0 : 100;
    assert.equal(score.caughtPct, expected);
    assert.equal(score.needlessPct, expected);
    const p = chance / 100;
    assert.equal(score.brier, ((1 - p) ** 2 + p ** 2) / 2);
  }
});
