import assert from "node:assert/strict";
import { test } from "node:test";
import { RECENT_LEADER_MIN_MATCHED_DAYS, recentProbabilityLeader } from "./recentLeader.ts";
import type { ForecastCapture, PrecipObservation, PrecipProviderId } from "./types.ts";

const asOf = new Date("2026-12-02T09:00:00+09:00");
const dates = ["2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01"];

function capture(targetDate: string, probabilities: Partial<Record<PrecipProviderId, number | null>>, extra: Partial<ForecastCapture> = {}): ForecastCapture {
  return {
    stationId: "108",
    targetDate,
    cohort: "18",
    capturedAt: `${targetDate}T00:00:00+09:00`,
    providers: Object.entries(probabilities).map(([provider, probability]) => ({
      provider: provider as PrecipProviderId,
      probability: probability ?? null,
      amountMm: null,
    })),
    frozenBlend: { adaptiveProbability: null, equalProbability: null, influence: {} },
    ...extra,
  };
}

function observation(date: string, observedMm: number): PrecipObservation {
  return { stationId: "108", date, observedMm, observedAt: `${date}T23:59:00+09:00`, source: "kma-asos" };
}

function leader(captures: ForecastCapture[], observations: PrecipObservation[]) {
  return recentProbabilityLeader({
    stationId: "108", cohort: "18", captures, observations, asOf, windowDays: 7, rainThresholdMm: 0.1,
  });
}

const wetOn = new Set(["2026-11-27", "2026-11-30"]);
const observations = dates.map((date) => observation(date, wetOn.has(date) ? 4 : 0));

test("names the single provider with the lowest Brier score on matched days", () => {
  const result = leader(dates.map((date) => capture(date, {
    "open-meteo": wetOn.has(date) ? 60 : 20,
    kma: wetOn.has(date) ? 70 : 30,
    "pirate-weather": wetOn.has(date) ? 90 : 5,
  })), observations);
  assert.equal(result.status, "leader");
  assert.deepEqual(result.leaders, ["pirate-weather"]);
  assert.equal(result.matchedDays, 7);
  assert.equal(result.windowStart, "2026-11-25");
  assert.equal(result.windowEnd, "2026-12-01");
  assert.deepEqual(result.grades.map((grade) => [grade.provider, grade.state, grade.rank]), [
    ["pirate-weather", "ranked", 1],
    ["open-meteo", "ranked", 2],
    ["kma", "ranked", 3],
    ["weather-api", "none", null],
    ["visual-crossing", "none", null],
  ]);
  assert.equal(result.grades[0].brierScore, 0.0046);
});

test("a tie at the printed precision names no single leader", () => {
  const result = leader(dates.map((date) => capture(date, {
    "open-meteo": wetOn.has(date) ? 80 : 10,
    kma: wetOn.has(date) ? 80 : 10,
    "weather-api": 50,
  })), observations);
  assert.equal(result.status, "tie");
  assert.deepEqual(result.leaders, ["open-meteo", "kma"]);
  assert.deepEqual(result.grades.slice(0, 3).map((grade) => grade.rank), [1, 1, 3]);
});

test("scores only days every ranked provider forecast, and lists the rest unranked", () => {
  // Visual Crossing forecast only three of the days, and forecast them perfectly.
  const result = leader(dates.map((date, index) => capture(date, {
    "open-meteo": wetOn.has(date) ? 70 : 20,
    kma: wetOn.has(date) ? 60 : 30,
    ...(index < 3 ? { "visual-crossing": wetOn.has(date) ? 100 : 0 } : {}),
  })), observations);
  assert.equal(result.status, "leader");
  assert.deepEqual(result.leaders, ["open-meteo"]);
  const visualCrossing = result.grades.find((grade) => grade.provider === "visual-crossing")!;
  assert.equal(visualCrossing.state, "unmatched");
  assert.equal(visualCrossing.rank, null);
  assert.equal(visualCrossing.days, 3);
  assert.equal(visualCrossing.brierScore, 0);
});

test("when gaps leave too few days for everyone, the largest qualifying subset is ranked", () => {
  // KMA and Pirate Weather each forecast four days, but share only one; each
  // shares four with Open-Meteo. Registry order breaks the tie between pairs.
  const result = leader(dates.map((date, index) => capture(date, {
    "open-meteo": wetOn.has(date) ? 70 : 20,
    kma: index <= 3 ? (wetOn.has(date) ? 100 : 0) : null,
    "pirate-weather": index >= 3 ? (wetOn.has(date) ? 60 : 30) : null,
  })), observations);
  assert.equal(result.status, "leader");
  assert.equal(result.matchedDays, 4);
  assert.deepEqual(result.leaders, ["kma"]);
  const pirate = result.grades.find((grade) => grade.provider === "pirate-weather")!;
  assert.equal(pirate.state, "unmatched");
  assert.equal(pirate.rank, null);
});

test("too few matched days names no leader", () => {
  const few = dates.slice(0, RECENT_LEADER_MIN_MATCHED_DAYS - 1);
  const result = leader(few.map((date) => capture(date, { "open-meteo": 10, kma: 90 })), observations);
  assert.equal(result.status, "insufficient");
  assert.deepEqual(result.leaders, []);
  assert.equal(result.matchedDays, 0);
  assert.equal(result.completedDays, 3);
  assert.ok(result.grades.every((grade) => grade.rank === null));
});

test("one scored provider is not a ranking", () => {
  const result = leader(dates.map((date) => capture(date, { "open-meteo": 10 })), observations);
  assert.equal(result.status, "insufficient");
  assert.deepEqual(result.leaders, []);
});

test("captures without an observation, outside the window, or for another cohort are absent", () => {
  const result = leader([
    capture("2026-12-01", { "open-meteo": 10, kma: 20 }),
    capture("2026-11-24", { "open-meteo": 10, kma: 20 }),
    capture("2026-12-02", { "open-meteo": 10, kma: 20 }),
    capture("2026-11-29", { "open-meteo": 10, kma: 20 }, { cohort: "06" }),
  ], [observation("2026-11-24", 0), observation("2026-12-02", 0), observation("2026-11-29", 0)]);
  assert.equal(result.status, "absent");
  assert.equal(result.completedDays, 0);
  assert.deepEqual(result.leaders, []);
});

test("retired providers and invalid probabilities are never scored", () => {
  const result = leader(dates.map((date) => capture(date, {
    "met-norway": wetOn.has(date) ? 100 : 0,
    "open-meteo": wetOn.has(date) ? 70 : 20,
    kma: wetOn.has(date) ? 60 : 30,
    "weather-api": 140,
  })), observations);
  assert.deepEqual(result.leaders, ["open-meteo"]);
  assert.ok(!result.grades.some((grade) => grade.provider === "met-norway"));
  assert.equal(result.grades.find((grade) => grade.provider === "weather-api")!.state, "none");
});

test("equal coverage on disjoint dates still finds the pair that shares enough days", () => {
  // Every provider forecast four days. Open-Meteo and Pirate Weather share all
  // four; KMA shares one with each. Dropping by coverage alone cannot tell
  // them apart and used to end on KMA plus one other, sharing a single day.
  const result = leader(dates.map((date, index) => capture(date, {
    ...(index <= 3 ? { "open-meteo": wetOn.has(date) ? 70 : 20 } : {}),
    ...(index >= 3 ? { kma: wetOn.has(date) ? 90 : 5 } : {}),
    ...(index <= 3 ? { "pirate-weather": wetOn.has(date) ? 60 : 30 } : {}),
  })), observations);
  assert.equal(result.status, "leader");
  assert.equal(result.matchedDays, 4);
  assert.deepEqual(result.leaders, ["open-meteo"]);
  assert.equal(result.grades.find((grade) => grade.provider === "kma")!.state, "unmatched");
});

test("two disjoint qualifying pairs of equal size and days resolve by registry order", () => {
  const result = leader(dates.map((date, index) => capture(date, {
    ...(index <= 3 ? { "open-meteo": 20, kma: 30 } : {}),
    ...(index >= 3 ? { "pirate-weather": 20, "weather-api": 30 } : {}),
  })), observations);
  assert.equal(result.matchedDays, 4);
  assert.deepEqual(result.grades.filter((grade) => grade.state === "ranked").map((grade) => grade.provider), ["open-meteo", "kma"]);
});
