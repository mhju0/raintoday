/**
 * Browser-test fixtures for the 3.0 pages, built from the prototype's sample
 * data (.scratch/redesign-3.0/data.js): Friday 2026-12-04 is dry, Saturday is a
 * wet afternoon. Tests pin the clock to `FIXED_NOW` (KST 15:10 on the 4th).
 * The shapes are the server's own (`LocalForecastView`), so a contract change
 * breaks the type check here first.
 */
import type { AnswerBlock, AnswerDayBlocks, GradesView } from "../../../lib/answerView.ts";
import type { LocalForecastView } from "../../../lib/localForecastView.ts";

export const FIXED_NOW = new Date("2026-12-04T15:10:00+09:00");

const PROVIDERS = [
  { id: "open-meteo", name: "Open-Meteo" },
  { id: "kma", name: "기상청" },
  { id: "pirate-weather", name: "Pirate Weather" },
  { id: "weather-api", name: "WeatherAPI" },
  { id: "visual-crossing", name: "Visual Crossing" },
] as const;

type By = ReadonlyArray<readonly [number, number | null]>;

function members(by: By) {
  return PROVIDERS.map((provider, index) => ({
    id: provider.id,
    name: provider.name,
    probability: by[index][0],
    amountMm: by[index][1],
  }));
}

function blocks(date: string, list: ReadonlyArray<readonly [number, number, number, By]>): AnswerDayBlocks {
  const result: AnswerBlock[] = list.map(([startHour, probability, amountMm, by]) => {
    const start = Date.parse(`${date}T${String(startHour).padStart(2, "0")}:00:00+09:00`);
    return {
      date,
      startHour,
      probability,
      amountMm,
      members: members(by),
      past: FIXED_NOW.getTime() >= start + 3 * 3_600_000,
      current: FIXED_NOW.getTime() >= start && FIXED_NOW.getTime() < start + 3 * 3_600_000,
    };
  });
  return { date, blocks: result };
}

const TODAY = "2026-12-04";
const TOMORROW = "2026-12-05";

const todayBlocks = blocks(TODAY, [
  [0, 5, 0, [[2, 0], [0, null], [0, 0], [11, 0], [0, 0]]],
  [3, 5, 0, [[0, 0], [0, null], [3, 0], [12, 0], [0, 0]]],
  [6, 8, 0, [[5, 0], [20, null], [2, 0], [10, 0], [0, 0]]],
  [9, 10, 0, [[8, 0], [20, null], [6, 0], [14, 0], [0, 0]]],
  [12, 12, 0, [[10, 0], [20, null], [8, 0], [15, 0], [3, 0]]],
  [15, 15, 0, [[12, 0], [20, null], [10, 0], [18, 0], [6, 0]]],
  [18, 12, 0, [[9, 0], [20, null], [7, 0], [16, 0], [4, 0]]],
  [21, 18, 0, [[15, 0], [30, null], [12, 0], [20, 0], [10, 0]]],
]);

const tomorrowBlocks = blocks(TOMORROW, [
  [0, 20, 0, [[18, 0], [30, null], [15, 0], [24, 0], [12, 0]]],
  [3, 22, 0, [[20, 0], [30, null], [18, 0], [25, 0], [15, 0]]],
  [6, 30, 0.1, [[28, 0], [30, null], [25, 0.1], [38, 0.2], [30, 0]]],
  [9, 45, 0.4, [[48, 0.5], [60, null], [40, 0.3], [42, 0.4], [38, 0.3]]],
  [12, 72, 1.6, [[78, 1.9], [60, null], [70, 1.4], [66, 1.2], [85, 2.1]]],
  [15, 85, 2.8, [[90, 3.1], [60, null], [84, 2.6], [80, 2.2], [95, 3.4]]],
  [18, 70, 1.5, [[74, 1.7], [60, null], [66, 1.2], [68, 1.3], [80, 1.8]]],
  [21, 38, 0.3, [[35, 0.3], [30, null], [40, 0.4], [45, 0.5], [30, 0.2]]],
]);

const WEEK: Array<{ date: string; label: string; probability: number; amountMm: number; high: number; low: number; by: By }> = [
  { date: "2026-12-04", label: "오늘", probability: 15, amountMm: 0, high: 9, low: 1, by: [[12, 0], [20, null], [10, 0], [18, 0], [6, 0]] },
  { date: "2026-12-05", label: "내일", probability: 78, amountMm: 6.4, high: 7, low: 3, by: [[80, 7.5], [60, null], [78, 6.0], [74, 5.8], [90, 7.8]] },
  { date: "2026-12-06", label: "일", probability: 40, amountMm: 1.2, high: 5, low: -1, by: [[45, 1.6], [30, null], [38, 1.0], [48, 1.4], [40, 1.1]] },
  { date: "2026-12-07", label: "월", probability: 10, amountMm: 0, high: 4, low: -4, by: [[8, 0], [20, null], [6, 0], [14, 0], [4, 0]] },
  { date: "2026-12-08", label: "화", probability: 5, amountMm: 0, high: 6, low: -3, by: [[3, 0], [0, null], [5, 0], [11, 0], [2, 0]] },
  { date: "2026-12-09", label: "수", probability: 25, amountMm: 0, high: 8, low: 0, by: [[22, 0], [30, null], [18, 0], [30, 0.1], [24, 0]] },
  { date: "2026-12-10", label: "목", probability: 60, amountMm: 3.0, high: 9, low: 2, by: [[64, 3.4], [60, null], [55, 2.6], [58, 2.8], [66, 3.3]] },
];

const RAIN_RECENT = [
  { date: "2026-11-28", probability: 20, wet: false },
  { date: "2026-11-29", probability: 85, wet: true },
  { date: "2026-11-30", probability: 70, wet: true },
  { date: "2026-12-01", probability: 10, wet: false },
  { date: "2026-12-02", probability: 15, wet: false },
  { date: "2026-12-03", probability: 45, wet: false },
  { date: "2026-12-04", probability: 5, wet: false },
];

function row(id: string, state: "ranked" | "unmatched" | "none", score: number | null, rank: number | null, caught: number | null, needless: number | null, units: number) {
  const provider = PROVIDERS.find((entry) => entry.id === id)!;
  return { id, name: provider.name, state, score, rank, caughtPct: caught, needlessPct: needless, units };
}

/** Enough evidence: one leader on the daily table. */
export const readyGrades: GradesView = {
  status: "ready",
  stationName: "서울",
  asOf: "2026-12-04",
  windowDays: 30,
  minimumMatchedDays: 16,
  minimumWetDays: 3,
  daily: {
    unit: "day",
    status: "ranked",
    matchedDays: 30,
    units: 30,
    wetUnits: 9,
    rows: [
      row("open-meteo", "ranked", 91, 1, 100, 10, 30),
      row("visual-crossing", "ranked", 88, 2, 89, 14, 30),
      row("pirate-weather", "ranked", 86, 3, 89, 19, 30),
      row("kma", "ranked", 83, 4, 78, 14, 30),
      row("weather-api", "ranked", 79, 5, 78, 24, 30),
    ],
  },
  hourly: {
    unit: "block",
    status: "ranked",
    matchedDays: 30,
    units: 240,
    wetUnits: 31,
    rows: [
      row("visual-crossing", "ranked", 84, 1, 90, 8, 240),
      row("open-meteo", "ranked", 82, 2, 87, 9, 240),
      row("kma", "ranked", 80, 3, 84, 10, 240),
      row("pirate-weather", "ranked", 77, 4, 81, 11, 240),
      row("weather-api", "ranked", 74, 5, 77, 13, 240),
    ],
  },
  leader: { id: "open-meteo", name: "Open-Meteo" },
  recentDays: RAIN_RECENT,
};

/** Thin evidence, what production most likely shows first: records exist, no ranking, no leader. */
export const thinGrades: GradesView = {
  status: "ready",
  stationName: "서울",
  asOf: "2026-12-04",
  windowDays: 30,
  minimumMatchedDays: 16,
  minimumWetDays: 3,
  daily: {
    unit: "day",
    status: "insufficient",
    matchedDays: 9,
    units: 9,
    wetUnits: 3,
    rows: PROVIDERS.map((provider) => row(provider.id, "unmatched", null, null, null, null, 9)),
  },
  hourly: { unit: "block", status: "absent", matchedDays: 0, units: 0, wetUnits: 0, rows: [] },
  leader: null,
  recentDays: RAIN_RECENT,
};

/**
 * The shape of the owner's 2026-12-05 screenshot: a shared second place (1, 2, 2, 4, 5),
 * the longest names in second and fifth, and Pirate Weather without any 3-hour record
 * (it has no stored hourly capture, DECISIONS 2026-12-04). Scores are illustrative.
 */
export const tiedGrades: GradesView = {
  ...readyGrades,
  daily: {
    unit: "day",
    status: "ranked",
    matchedDays: 28,
    units: 28,
    wetUnits: 6,
    rows: [
      row("weather-api", "ranked", 72, 1, 83, 9, 28),
      row("open-meteo", "ranked", 68, 2, 83, 14, 28),
      row("visual-crossing", "ranked", 68, 2, 67, 9, 28),
      row("kma", "ranked", 61, 4, 67, 14, 28),
      row("pirate-weather", "ranked", 55, 5, 50, 18, 28),
    ],
  },
  hourly: {
    unit: "block",
    status: "ranked",
    matchedDays: 28,
    units: 224,
    wetUnits: 27,
    rows: [
      row("open-meteo", "ranked", 65, 1, 83, 5, 224),
      row("visual-crossing", "ranked", 51, 2, 85, 9, 224),
      row("weather-api", "ranked", 48, 3, 79, 5, 224),
      row("kma", "ranked", 41, 4, 73, 3, 224),
      row("pirate-weather", "none", null, null, null, null, 0),
    ],
  },
  leader: { id: "weather-api", name: "WeatherAPI" },
  recentDays: [
    { date: "2026-11-28", probability: 20, wet: false },
    { date: "2026-11-29", probability: 85, wet: true },
    { date: "2026-11-30", probability: null, wet: true },
    { date: "2026-12-01", probability: 10, wet: null },
    { date: "2026-12-02", probability: 15, wet: false },
    { date: "2026-12-03", probability: 45, wet: false },
    { date: "2026-12-04", probability: 35, wet: true },
  ],
};

export interface ForecastFixtureOptions {
  /** `"missing"` leaves the field out, as a server without the grades builder does. */
  grades?: GradesView | null | "missing";
  /** `false` leaves `blocks` out. */
  blocks?: boolean;
  blendMode?: LocalForecastView["blendMode"];
  locationName?: string;
}

/** The view the API returns for Seoul on the pinned day. */
export function seoulForecast(options: ForecastFixtureOptions = {}): LocalForecastView {
  const week = WEEK.map((day) => ({
    date: day.date,
    label: day.label,
    dateLabel: `${Number(day.date.slice(5, 7))}월 ${Number(day.date.slice(8))}일`,
    probability: day.probability,
    probabilityProviderCount: 5,
    amountMm: day.amountMm,
    amountProviderCount: 4,
    probabilityRange: { min: Math.min(...day.by.map((entry) => entry[0])), max: Math.max(...day.by.map((entry) => entry[0])) },
    amountRange: null,
    weighting: "equal" as const,
    members: members(day.by),
  }));
  const daily = (day: (typeof WEEK)[number]) => ({
    date: day.date,
    precipitationProbability: day.probability,
    probabilityProviderCount: 5,
    precipitationAmountMm: day.amountMm,
    amountProviderCount: 4,
    temperatureMax: day.high,
    temperatureMin: day.low,
    condition: day.probability >= 35 ? ("rain" as const) : ("cloudy" as const),
    members: members(day.by),
  });
  const grades = options.grades === "missing" ? undefined : options.grades === undefined ? readyGrades : options.grades;
  const equal = options.blendMode === undefined || options.blendMode === "equal";
  return {
    generatedAt: FIXED_NOW.toISOString(),
    locationName: options.locationName ?? "서울특별시 종로구",
    targetDate: TOMORROW,
    current: null,
    today: daily(WEEK[0]),
    cohortLabel: "오후 수집 기록",
    recommendation: {
      precipitationProbability: WEEK[1].probability,
      precipitationAmountMm: WEEK[1].amountMm,
      amountProviderCount: 4,
      temperatureMax: WEEK[1].high,
      temperatureMin: WEEK[1].low,
      condition: "rain",
    },
    outlook: WEEK.slice(1).map(daily),
    blendMode: options.blendMode ?? "equal",
    comparedProviderCount: 5,
    tomorrowAmountRange: null,
    timeline: null,
    hourlyComparison: { dates: [TODAY, TOMORROW], asOf: FIXED_NOW.getTime(), sources: [] },
    influence: PROVIDERS.map((provider, index) => ({
      id: provider.id,
      name: provider.name,
      probability: WEEK[1].by[index][0],
      influence: equal ? 0.2 : [0.27, 0.17, 0.2, 0.13, 0.23][index],
    })),
    evidence: {
      status: "collecting",
      statusLabel: "근거 수집 중",
      proximity: null,
      station: null,
      comparisonSampleCount: 0,
      emptyMessage: null,
      emptyDetail: null,
      scores: [],
      seedScores: [],
      benchmark: null,
    },
    week,
    recentRecord: null,
    blocks: options.blocks === false ? [] : [todayBlocks, tomorrowBlocks],
    grades: grades ?? null,
  };
}

/** One search candidate, in the shape /api/locations/search returns. */
export const searchCandidate = {
  id: "1111000000",
  name: "종로구",
  label: "서울특별시 종로구",
  latitude: 37.573,
  longitude: 126.979,
  elevationM: null,
  kind: "administrative-area",
  administrativeCode: "1111000000",
  source: "kakao",
} as const;

/** The query a shared link carries for the fixture's place. */
export const SEOUL_QUERY = `?lat=37.57300&lon=126.97900&name=${encodeURIComponent("서울특별시 종로구")}&area=h`;
