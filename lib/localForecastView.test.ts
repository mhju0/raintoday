import assert from "node:assert/strict";
import test from "node:test";
import { noStationGrades } from "./performance/grades.ts";
import type { LocalForecastEvidence, LocalForecastResponse } from "./localForecast.ts";
import { toLocalForecastView } from "./localForecastView.ts";
import type {
  ProviderRecentPerformance,
  RecentPerformanceProfile,
  SeedProviderPerformance,
} from "./performance/types.ts";
import type { HourlyForecast } from "./types.ts";

const REASONS: LocalForecastEvidence["reason"][] = [
  "eligible-station",
  "insufficient-evidence",
  "benchmark-insufficient",
  "benchmark-regression",
  "no-eligible-station",
  "database-not-configured",
  "database-unavailable",
];

function providerScore(
  provider: ProviderRecentPerformance["provider"],
  windowSampleCount: number,
): ProviderRecentPerformance {
  return {
    provider,
    sampleCount: windowSampleCount,
    windowSampleCount,
    wetDays: 10,
    dryDays: 20,
    misses: 2,
    falseAlarms: 3,
    brierScore: 0.15,
    rainyAmountSampleCount: 4,
    rainyAmountMae: 1.5,
    last7Days: { sampleCount: 7, brierScore: 0.12 },
    eligible: true,
  };
}

function profile(providers: ProviderRecentPerformance[]): RecentPerformanceProfile {
  return {
    stationId: "108",
    cohort: "06",
    generatedAt: "2026-08-14T00:00:00.000Z",
    windowStart: "2026-07-15",
    windowEnd: "2026-08-14",
    mode: "learned",
    reason: "learned",
    rampProgress: 1,
    providers,
    effectiveWeights: { "open-meteo": 0.6, kma: 0.4 },
    prospectiveBenchmark: {
      sampleCount: 30,
      adaptiveBrier: 0.14,
      equalBrier: 0.18,
      openMeteoBrier: 0.12,
      kmaBrier: 0.22,
      status: "passing",
    },
    seed: [],
    leadTime: { minHours: 18, maxHours: 18, medianHours: 18, sampleCount: 40 },
  };
}

function response(overrides: Partial<LocalForecastResponse> = {}): LocalForecastResponse {
  return {
    generatedAt: "2026-08-14T00:00:00.000Z",
    location: {
      name: "서울 종로구",
      latitude: 37.5714,
      longitude: 126.9658,
      countryCode: "KR",
      timezone: "Asia/Seoul",
      kmaGrid: { nx: 60, ny: 127 },
    },
    targetDate: "2026-08-15",
    captureCohort: "06",
    current: null,
    hourly: null,
    hourlyComparison: { dates: ["2026-08-14", "2026-08-15"], asOf: Date.parse("2026-08-14T00:00:00Z"), sources: [] },
    blocks: [],
    grades: noStationGrades(),
    today: null,
    recommendation: {
      precipitationProbability: 68,
      precipitationAmountMm: 5,
      amountProviderCount: 2,
      temperatureMax: 31,
      temperatureMin: 24,
      condition: "rain",
    },
    outlook: [],
    providers: [
      { id: "kma", name: "기상청 단기예보 (KMA)", probability: 50, amountMm: null, available: true },
      { id: "open-meteo", name: "Open-Meteo", probability: 80, amountMm: 5, available: true },
      { id: "pirate-weather", name: "Pirate Weather", probability: null, amountMm: null, available: false },
    ],
    effectiveInfluence: { kma: 0.4, "open-meteo": 0.6 },
    performance: {
      status: "active",
      reason: "eligible-station",
      station: { id: "108", name: "서울", distanceKm: 3.2 },
      profile: profile([providerScore("open-meteo", 44), providerScore("kma", 31)]),
    },
    ...overrides,
  };
}

test("evidence proximity uses the unrounded distance at the 25 km boundary", () => {
  for (const [distanceKm, expected] of [[25, "local"], [25.001, "regional"], [100, "regional"]] as const) {
    const input = response();
    input.performance.station!.distanceKm = distanceKm;
    const view = toLocalForecastView(input);
    assert.equal(view.evidence.proximity, expected);
    assert.equal(view.evidence.station!.distanceKm, Math.round(distanceKm * 10) / 10);
  }
  const input = response();
  input.performance.station = null;
  assert.equal(toLocalForecastView(input).evidence.proximity, null);
});

test("every reason the evidence can be missing has its own copy", () => {
  const messages = REASONS.map((reason) =>
    toLocalForecastView(
      response({
        performance: { status: "unavailable", reason, station: null, profile: null },
      }),
    ).evidence.emptyMessage,
  );

  assert.ok(messages.every((message) => typeof message === "string" && message.length > 0));
  assert.equal(new Set(messages).size, REASONS.length, "two reasons share the same copy");
});

test("an unreachable database does not claim evidence is still accumulating", () => {
  const unavailable = toLocalForecastView(
    response({
      performance: {
        status: "unavailable",
        reason: "database-unavailable",
        station: null,
        profile: null,
      },
    }),
  );
  const collecting = toLocalForecastView(
    response({
      performance: {
        status: "collecting",
        reason: "insufficient-evidence",
        station: null,
        profile: null,
      },
    }),
  );

  assert.notEqual(unavailable.evidence.emptyMessage, collecting.evidence.emptyMessage);
});

test("influence arrives sorted, named, and joined to each provider's probability", () => {
  const view = toLocalForecastView(response());

  assert.deepEqual(view.influence.map((entry) => entry.id), ["open-meteo", "kma"]);
  // The compact name, not the long provider status name, so the bars still fit.
  assert.equal(view.influence[1].name, "기상청");
  assert.equal(view.influence[1].probability, 50);
  assert.equal(view.comparedProviderCount, 2);
  assert.equal(view.blendMode, "learned");
});

test("the comparison count shown is the weakest provider's, not the best", () => {
  const view = toLocalForecastView(response());

  assert.equal(view.evidence.comparisonSampleCount, 31);
});

test("the view carries no station coordinates or raw profile", () => {
  const view = toLocalForecastView(response());
  const serialized = JSON.stringify(view);

  assert.equal("profile" in view.evidence, false);
  assert.equal(serialized.includes("effectiveWeights"), false);
  assert.equal(serialized.includes("126.9658"), false);
  assert.deepEqual(view.evidence.station, { id: "108", name: "서울", distanceKm: 3.2 });
});

test("scores are omitted rather than faked when no profile exists", () => {
  const view = toLocalForecastView(
    response({
      performance: {
        status: "collecting",
        reason: "insufficient-evidence",
        station: { id: "108", name: "서울", distanceKm: 3.2 },
        profile: null,
      },
    }),
  );

  assert.deepEqual(view.evidence.scores, []);
  assert.equal(view.evidence.benchmark, null);
  assert.equal(view.evidence.comparisonSampleCount, 0);
});

test("observed conditions reach the client unchanged", () => {
  const view = toLocalForecastView(
    response({
      current: {
        temperature: 24.4,
        apparentTemperature: 26.1,
        condition: "overcast",
        observedAt: "2026-08-14T09:00:00+09:00",
        sourceName: "Open-Meteo",
      },
    }),
  );

  assert.deepEqual(view.current, {
    temperature: 24.4,
    apparentTemperature: 26.1,
    condition: "overcast",
    observedAt: "2026-08-14T09:00:00+09:00",
    sourceName: "Open-Meteo",
  });
});

test("a missing observation stays null rather than borrowing tomorrow's blend", () => {
  const view = toLocalForecastView(response({ current: null }));

  assert.equal(view.current, null);
  // The target-date recommendation is still present, so a client that fell back
  // to it would render tomorrow's sky as if it were happening outside now.
  assert.notEqual(view.recommendation.condition, undefined);
});

test("the sample-size explanation appears only where sample size is the reason", () => {
  const detailFor = (reason: LocalForecastEvidence["reason"]) =>
    toLocalForecastView(
      response({ performance: { status: "unavailable", reason, station: null, profile: null } }),
    ).evidence.emptyDetail;

  assert.match(detailFor("insufficient-evidence") ?? "", /30개/);
  assert.match(detailFor("benchmark-insufficient") ?? "", /30개/);
  // Jeju has no eligible station, so no amount of waiting produces 30 samples.
  assert.doesNotMatch(detailFor("no-eligible-station") ?? "", /30개/);
  assert.doesNotMatch(detailFor("database-not-configured") ?? "", /30개/);
});

test("the unconfigured-database message asks nothing of the visitor", () => {
  const view = toLocalForecastView(
    response({
      performance: {
        status: "unavailable",
        reason: "database-not-configured",
        station: null,
        profile: null,
      },
    }),
  );

  assert.doesNotMatch(view.evidence.emptyMessage ?? "", /연결|데이터베이스/);
  assert.match(view.evidence.emptyMessage ?? "", /똑같은 비중/);
});

test("the capture cohort is resolved to display copy, not a bare code", () => {
  assert.equal(toLocalForecastView(response({ captureCohort: "06" })).cohortLabel, "오전 수집 기록");
  assert.equal(toLocalForecastView(response({ captureCohort: "18" })).cohortLabel, "오후 수집 기록");
});

/**
 * Hours from 09:00 KST onward, one entry per hour, so buildForecastBlocks folds
 * them into 3-hour blocks starting at 09–12시. `probabilities` is read
 * positionally; null means the provider published no probability for that hour.
 */
function hours(probabilities: (number | null)[]): HourlyForecast[] {
  return probabilities.map((precipitationProbability, index) => ({
    time: `2026-08-14T${String(9 + index).padStart(2, "0")}:00:00+09:00`,
    temperature: 24,
    precipitationProbability,
    windSpeed: 3,
    humidity: 60,
    condition: precipitationProbability !== null && precipitationProbability >= 40 ? "rain" : "cloudy",
  }));
}

test("no provider publishing hourly leaves the timeline absent, not empty", () => {
  assert.equal(toLocalForecastView(response({ hourly: null })).timeline, null);
});

test("the timeline names the one provider it came from", () => {
  // The headline probability blends five providers but these blocks are one
  // provider's, so the page needs the name to avoid implying consensus.
  const view = toLocalForecastView(
    response({ hourly: { entries: hours([10, 10, 10]), sourceName: "Open-Meteo" } }),
  );
  assert.equal(view.timeline?.sourceName, "Open-Meteo");
  assert.equal(view.timeline?.blocks.length, 1);
});

test("rain onset is the first block that reaches the umbrella threshold", () => {
  const view = toLocalForecastView(
    response({
      hourly: {
        // 09–12 dry, 12–15 still under 40, 15–18 crosses it, 18–21 higher still.
        entries: hours([5, 8, 10, 20, 30, 35, 44, 60, 80, 90, 88, 70]),
        sourceName: "Open-Meteo",
      },
    }),
  );
  const blocks = view.timeline?.blocks ?? [];
  assert.equal(blocks.length, 4);
  assert.equal(blocks[2].precipMax, 80);
  // The third block is the first to reach 40, so the run must open there and
  // not merely at the wettest block.
  assert.equal(view.timeline?.reading.firstRun?.startIndex, 2);
  assert.equal(view.timeline?.reading.firstRun?.startLabel, blocks[2].label);
  assert.equal(blocks[2].wet, true);
  assert.equal(blocks[1].wet, false);
});

test("a day that never reaches the threshold reports no onset", () => {
  const view = toLocalForecastView(
    response({ hourly: { entries: hours([5, 10, 39, 12, 8, 3]), sourceName: "Open-Meteo" } }),
  );
  assert.notEqual(view.timeline, null);
  assert.equal(view.timeline?.reading.firstRun, null);
  assert.equal(view.timeline?.blocks.every((block) => !block.wet), true);
});

test("hours with no published probability stay null instead of reading as 0%", () => {
  const view = toLocalForecastView(
    response({ hourly: { entries: hours([null, null, null, 55, 60, 65]), sourceName: "기상청" } }),
  );
  const blocks = view.timeline?.blocks ?? [];
  // A 0 here would tell someone it is certainly not raining, which nobody said.
  assert.equal(blocks[0].precipMax, null);
  assert.equal(blocks[1].precipMax, 65);
  assert.equal(blocks[0].wet, false);
  assert.equal(view.timeline?.reading.firstRun?.startIndex, 1);
});

function seedScore(
  provider: string,
  wetDays: number,
  misses: number,
  eligible = true,
): SeedProviderPerformance {
  return {
    provider: provider as SeedProviderPerformance["provider"],
    sampleCount: 92,
    scoredCount: 45,
    wetDays,
    dryDays: 92 - wetDays,
    misses,
    falseAlarms: 11,
    meanSkill: 0.65,
    eligible,
  };
}

function seedResponse(seed: SeedProviderPerformance[]): LocalForecastResponse {
  return response({
    performance: {
      status: "active",
      reason: "seed-evidence",
      station: { id: "108", name: "서울", distanceKm: 3.2 },
      profile: {
        ...profile([]),
        mode: "seed",
        reason: "seed-evidence",
        seed,
      },
    },
  });
}

test("seed mode is not described as measured local performance", () => {
  const view = toLocalForecastView(seedResponse([seedScore("kma", 34, 13)]));
  assert.equal(view.blendMode, "seed", "seed must not be reported as learned");
});

test("seed evidence surfaces the wet-day miss rate instead of an empty message", () => {
  const view = toLocalForecastView(
    seedResponse([seedScore("kma", 34, 13), seedScore("open-meteo", 34, 5)]),
  );

  assert.equal(view.evidence.seedScores.length, 2);
  const kma = view.evidence.seedScores.find((score) => score.id === "kma");
  assert.equal(kma?.wetDays, 34);
  assert.equal(kma?.misses, 13);
  assert.equal(
    view.evidence.emptyMessage,
    null,
    "populated seed rows must not sit under a 'still collecting' message",
  );
});

test("an immature seed provider is not shown as evidence", () => {
  const view = toLocalForecastView(
    seedResponse([seedScore("kma", 34, 13), seedScore("weather-api", 2, 1, false)]),
  );
  assert.deepEqual(view.evidence.seedScores.map((score) => score.id), ["kma"]);
});

test("live evidence never leaves stale seed rows beside it", () => {
  const view = toLocalForecastView(response());
  assert.equal(view.blendMode, "learned");
  assert.deepEqual(view.evidence.seedScores, [], "the seed is superseded, not shown alongside");
});

// --- the attributed amount range on the tomorrow card ------------------------

test("tomorrowAmountRange attributes the extremes to the providers that said them", () => {
  const view = toLocalForecastView(
    response({
      providers: [
        { id: "kma", name: "기상청 단기예보 (KMA)", probability: 50, amountMm: null, available: true },
        { id: "open-meteo", name: "Open-Meteo", probability: 80, amountMm: 5, available: true },
        { id: "weather-api", name: "WeatherAPI", probability: 60, amountMm: 1, available: true },
        { id: "pirate-weather", name: "Pirate Weather", probability: 70, amountMm: 9, available: true },
      ],
    }),
  );
  assert.deepEqual(view.tomorrowAmountRange, {
    minMm: 1,
    minName: "WeatherAPI",
    maxMm: 9,
    maxName: "Pirate Weather",
  });
});

test("tomorrowAmountRange is null under two amount publishers, or when they agree", () => {
  // The base fixture has a single amount publisher — min/max of one is theater.
  assert.equal(toLocalForecastView(response()).tomorrowAmountRange, null);
  const agreeing = toLocalForecastView(
    response({
      providers: [
        { id: "open-meteo", name: "Open-Meteo", probability: 80, amountMm: 5, available: true },
        { id: "weather-api", name: "WeatherAPI", probability: 60, amountMm: 5, available: true },
      ],
    }),
  );
  assert.equal(agreeing.tomorrowAmountRange, null);
});

test("an unavailable provider's amount never reaches the range", () => {
  const view = toLocalForecastView(
    response({
      providers: [
        { id: "open-meteo", name: "Open-Meteo", probability: 80, amountMm: 5, available: true },
        { id: "weather-api", name: "WeatherAPI", probability: 60, amountMm: 2, available: true },
        // Omitted from consensus by the Snapshot boundary; its amount is not evidence.
        { id: "pirate-weather", name: "Pirate Weather", probability: null, amountMm: 99, available: false },
      ],
    }),
  );
  assert.deepEqual(view.tomorrowAmountRange, {
    minMm: 2,
    minName: "WeatherAPI",
    maxMm: 5,
    maxName: "Open-Meteo",
  });
});

function day(date: string, probability: number | null, members: Array<[string, number | null, number | null]>) {
  return {
    date,
    precipitationProbability: probability,
    probabilityProviderCount: members.filter(([, chance]) => chance !== null).length,
    precipitationAmountMm: null,
    amountProviderCount: 0,
    temperatureMax: 20,
    temperatureMin: 10,
    condition: "cloudy" as const,
    members: members.map(([id, chance, amountMm]) => ({ id: id as "kma", name: id, probability: chance, amountMm })),
  };
}

test("the week keeps only published days from today, names members and their spread", () => {
  const view = toLocalForecastView(response({
    today: day("2026-08-14", 30, [["open-meteo", 20, 1], ["kma", 40, null]]),
    outlook: [
      day("2026-08-15", 68, [["open-meteo", 80, 5], ["kma", 50, null]]),
      // 08-16 was published by nobody: it must stay absent, not become a blank day.
      day("2026-08-17", 10, [["open-meteo", 10, 0]]),
      day("2026-08-21", 10, [["open-meteo", 10, 0]]),
    ],
  }));
  assert.deepEqual(view.week.map((entry) => [entry.date, entry.label, entry.weighting]), [
    ["2026-08-14", "오늘", "equal"],
    ["2026-08-15", "내일", "performance"],
    ["2026-08-17", "월", "equal"],
  ]);
  assert.deepEqual(view.week[0].probabilityRange, { min: 20, max: 40 });
  assert.equal(view.week[0].amountRange, null);
  assert.equal(view.week[2].probabilityRange, null);
  assert.deepEqual(view.week[1].members.map((member) => member.name), ["Open-Meteo", "기상청"]);
  assert.equal(view.week[1].dateLabel, "8월 15일");
  // An amount from a provider with no chance is shown by name but stays out of the range.
  const amountOnly = toLocalForecastView(response({
    today: day("2026-08-14", 30, [["open-meteo", 20, 1], ["kma", 40, 2], ["pirate-weather", null, 9]]),
  })).week[0];
  assert.deepEqual(amountOnly.amountRange, { min: 1, max: 2 });
  assert.equal(amountOnly.members.find((member) => member.id === "pirate-weather")!.amountMm, 9);
});

test("the recent record names a single leader and that leader's own forecast", () => {
  const input = response();
  input.performance.profile!.recentLeader = {
    windowStart: "2026-08-07", windowEnd: "2026-08-13", windowDays: 7, completedDays: 6, matchedDays: 6,
    minimumMatchedDays: 4, status: "leader", leaders: ["open-meteo"],
    grades: [
      { provider: "open-meteo", state: "ranked", brierScore: 0.05, days: 6, rank: 1 },
      { provider: "kma", state: "ranked", brierScore: 0.09, days: 6, rank: 2 },
      { provider: "pirate-weather", state: "none", brierScore: null, days: 0, rank: null },
    ],
  };
  const record = toLocalForecastView(input).recentRecord!;
  assert.equal(record.stationName, "서울");
  assert.deepEqual(record.leaders, [{ id: "open-meteo", name: "Open-Meteo" }]);
  assert.deepEqual(record.leaderForecast, { name: "Open-Meteo", probability: 80, amountMm: 5, available: true });
  assert.deepEqual(record.grades.map((grade) => grade.name), ["Open-Meteo", "기상청", "Pirate Weather"]);
  const leader = input.providers.find((provider) => provider.id === "open-meteo")!;
  leader.probability = null;
  leader.available = false;
  assert.deepEqual(toLocalForecastView(input).recentRecord?.leaderForecast, {
    name: "Open-Meteo", probability: null, amountMm: 5, available: true,
  });
});

test("a tie, too little evidence or no station never produce a leader forecast", () => {
  for (const status of ["tie", "insufficient", "absent"] as const) {
    const input = response();
    input.performance.profile!.recentLeader = {
      windowStart: "2026-08-07", windowEnd: "2026-08-13", windowDays: 7, completedDays: 5,
      matchedDays: status === "tie" ? 5 : 0, minimumMatchedDays: 4, status,
      leaders: status === "tie" ? ["open-meteo", "kma"] : [],
      grades: [],
    };
    assert.equal(toLocalForecastView(input).recentRecord!.leaderForecast, null);
  }
  const unmatched = response({ performance: { status: "unavailable", reason: "no-eligible-station", station: null, profile: null } });
  assert.equal(toLocalForecastView(unmatched).recentRecord, null);
  // A profile built before the ranking existed shows no record rather than an empty one.
  assert.equal(toLocalForecastView(response()).recentRecord, null);
});
