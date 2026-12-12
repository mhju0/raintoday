import type { RecentProbabilityLeader } from "./recentLeader.ts";

export type CaptureCohort = "06" | "18";

export type PrecipProviderId =
  | "open-meteo"
  | "met-norway"
  | "kma"
  | "pirate-weather"
  | "weather-api"
  | "visual-crossing";

export interface CapturedProviderForecast {
  provider: PrecipProviderId;
  probability: number | null;
  amountMm: number | null;
}

/** One immutable next-day forecast comparison captured at a fixed KST cohort. */
export interface ForecastCapture {
  stationId: string;
  targetDate: string;
  cohort: CaptureCohort;
  capturedAt: string;
  providers: CapturedProviderForecast[];
  /** Frozen at capture time so later observations cannot leak into the benchmark. */
  frozenBlend: {
    /** The blend the page served: including seed influence when live evidence is scarce. */
    adaptiveProbability: number | null;
    equalProbability: number | null;
    /**
     * The performance-weighted blend the profile would serve if the Prospective
     * Benchmark allowed it, frozen even while weighting is suspended so the benchmark
     * keeps scoring it. Before live weights are ready this stays equal, even in seed mode.
     * Absent on captures frozen before 3.2.0.
     */
    candidateProbability?: number | null;
    influence: Record<string, number>;
  };
}

/** One provider hour inside a Morning Capture's window. */
export interface MorningHourForecast {
  /** The provider's own hour stamp, ISO 8601 with offset. */
  time: string;
  probability: number | null;
  amountMm: number | null;
  /**
   * The amount as a band when the provider gave one instead of a value (KMA, from
   * 2.5.1); `amountMm` is then null. Absent on older captures and on stated values.
   */
  amountRangeMm?: { lowMm: number; highMm: number | null };
}

/** One provider's rain chances for the rest of the day, hour by hour. */
export interface MorningProviderForecast {
  provider: PrecipProviderId;
  /** The highest hourly chance in the window, as a daily chance is the day's highest. */
  probability: number;
  hours: MorningHourForecast[];
}

/**
 * One immutable same-day forecast taken at the Morning Slot: the rain a reader was
 * told to expect from the window's first hour to midnight KST, before any of it fell.
 * Deliberately not a ForecastCapture: it has no cohort, targets the day it is taken
 * on, and is graded against hourly observations rather than the day's total.
 */
export interface MorningCapture {
  stationId: string;
  /** The KST date the capture was taken on and forecasts. */
  targetDate: string;
  capturedAt: string;
  /** First KST hour of the window; the window ends at midnight. */
  windowStartHour: number;
  providers: MorningProviderForecast[];
  /** Mean of the providers' window chances, frozen like a cohort's equal blend. */
  equalProbability: number | null;
}

/**
 * One immutable next-day forecast taken at the Evening Slot: every provider's rain
 * chances for all of tomorrow, hour by hour. The same shape as a Morning Capture,
 * with `targetDate` the day after it was taken and `windowStartHour` 0.
 */
export type EveningCapture = MorningCapture;

export interface PrecipObservation {
  stationId: string;
  date: string;
  observedMm: number;
  observedAt: string;
  source: "kma-asos";
}

/** One hour of ASOS rainfall, as KMA published it. */
export interface HourlyRain {
  /** Millimetres in the hour. A blank `rn` is 0; see DECISIONS 2026-10-21. */
  mm: number | null;
  /** KMA's `rnQcflg`, kept so the blank-is-dry reading can be revisited. */
  qcFlag: string | null;
}

/**
 * One station's hourly rainfall for one KMA day: the 24 hours ending 01:00 through
 * 24:00 KST, the same day the daily `sumRn` totals. `hours[0]` is 00:00–01:00 and
 * `hours[23]` is 23:00–24:00. A null entry is an hour ASOS published no row for,
 * which is unknown, never dry.
 */
export interface HourlyPrecipObservation {
  stationId: string;
  date: string;
  hours: (HourlyRain | null)[];
  observedAt: string;
  source: "kma-asos";
}

/** Which hourly slot a Morning or Evening Capture was taken in. */
export type HourlySlot = "morning" | "evening";

/** One Morning or Evening Capture paired with the hourly rainfall of its target day. */
export interface HourlyGradingPair {
  capture: MorningCapture;
  observation: HourlyPrecipObservation;
}

/**
 * One next-day Forecast Capture with its official observation once there is one.
 * The page's "what was said, what fell" list needs the capture before the day is
 * observed; the score uses the observed ones only.
 */
export interface DailyGradingRow {
  capture: ForecastCapture;
  observation: PrecipObservation | null;
}

/** One Forecast Capture paired with its later official observation. */
export interface CompletedComparison {
  capture: ForecastCapture;
  observation: PrecipObservation;
}

export interface ObservationStation {
  id: string;
  name: string;
  network: "ASOS";
  latitude: number;
  longitude: number;
  elevationM: number | null;
  activeFrom: string;
  activeTo: string | null;
}

export interface PerformancePolicy {
  windowDays: number;
  halfLifeDays: number;
  reportDays: number;
  minimumSamples: number;
  fullInfluenceSamples: number;
  rainThresholdMm: number;
  decisionThreshold: number;
  weightFloor: number;
  weightCap: number;
  scoreSharpness: number;
}

export interface PerformanceSlice {
  sampleCount: number;
  brierScore: number | null;
}

export interface ProviderRecentPerformance {
  provider: PrecipProviderId;
  /** Comparable captures in the operating window, capped at full influence. */
  sampleCount: number;
  /** Comparable captures inside the operating lookback. */
  windowSampleCount: number;
  wetDays: number;
  dryDays: number;
  misses: number;
  falseAlarms: number;
  brierScore: number;
  rainyAmountSampleCount: number;
  rainyAmountMae: number | null;
  last7Days: PerformanceSlice;
  eligible: boolean;
}

export interface ProspectiveBenchmark {
  sampleCount: number;
  adaptiveBrier: number | null;
  equalBrier: number | null;
  openMeteoBrier: number | null;
  kmaBrier: number | null;
  status: "passing" | "regression" | "insufficient";
}

/** One provider's retrospective skill over the Seed Comparisons at a station. */
export interface SeedProviderPerformance {
  provider: PrecipProviderId;
  /** Seed days on which the provider supplied an amount. */
  sampleCount: number;
  /** Of those, the informative days; a correct-dry day carries no skill. */
  scoredCount: number;
  wetDays: number;
  dryDays: number;
  misses: number;
  falseAlarms: number;
  /** Mean amount-and-outcome skill in [0,1], or null with nothing informative. */
  meanSkill: number | null;
  eligible: boolean;
}

/**
 * How far ahead the scored captures were actually made.
 *
 * A Capture Cohort names the scheduled slot, not the hour a run started, and the
 * scheduler is best-effort. Measuring the spread is what keeps that from being
 * invisible: it is common to every provider inside one capture, so it does not
 * bias provider-against-provider comparison, but it does bound what the cohort's
 * own label can honestly claim.
 */
export interface LeadTimeSummary {
  /** Hours from the capture to the start of its target day, in Asia/Seoul. */
  minHours: number;
  maxHours: number;
  medianHours: number;
  sampleCount: number;
}

export interface RecentPerformanceProfile {
  stationId: string;
  cohort: CaptureCohort;
  generatedAt: string;
  windowStart: string;
  windowEnd: string;
  /** `seed` applies retrospective archive evidence at capped influence, only
   *  while live prospective evidence is still immature. */
  mode: "equal-fallback" | "ramping" | "learned" | "suspended" | "seed";
  reason:
    | "insufficient-evidence"
    | "benchmark-insufficient"
    | "benchmark-regression"
    | "ramping"
    | "learned"
    | "seed-evidence";
  rampProgress: number;
  providers: ProviderRecentPerformance[];
  effectiveWeights: Record<string, number>;
  /**
   * The weights live evidence earns (ramp included), whether or not the benchmark
   * lets them be served; null until at least two providers are measured. Captures
   * freeze a blend under them so a suspended profile can earn its way back.
   * Absent on profiles built before 3.2.0.
   */
  candidateWeights?: Record<string, number> | null;
  prospectiveBenchmark: ProspectiveBenchmark;
  /** Retrospective seed evidence, when any was supplied. Never benchmarked. */
  seed: SeedProviderPerformance[];
  /** Observed lead-time spread of the scored captures; null when there are none. */
  leadTime: LeadTimeSummary | null;
  /**
   * The last seven completed days ranked on matched days only. Display evidence:
   * it never feeds `effectiveWeights`. Absent on profiles built before 2.8.0.
   */
  recentLeader?: RecentProbabilityLeader;
}

/**
 * One provider's archived day-ahead precipitation forecast for a completed date.
 *
 * Retrospective archives publish an amount but no probability, so this carries no
 * probability field rather than inventing one. See `seed.ts`.
 */
export interface SeedProviderForecast {
  provider: PrecipProviderId;
  amountMm: number | null;
}

/**
 * One retrospective day-ahead forecast/observation pair rebuilt from public
 * archives. Deliberately NOT a ForecastCapture: it was never frozen at capture
 * time, carries no cohort, and must never enter the prospective benchmark.
 */
export interface SeedComparison {
  stationId: string;
  targetDate: string;
  providers: SeedProviderForecast[];
  observedMm: number;
  builtAt: string;
}
