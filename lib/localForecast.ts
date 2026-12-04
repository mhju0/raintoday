import type { AnswerDayBlocks, GradesView } from "./answerView.ts";
import { buildAnswerBlocks } from "./forecast/answerBlocks.ts";
import { buildHourlyComparison, type HourlyComparison } from "./forecast/hourlyComparison.ts";
import { isFreshProvider } from "./providers/read.ts";
import { selectComparedForecasts } from "./providers/selection.ts";
import { cachedFetch } from "./cache.ts";
import type { ForecastLocation } from "./location.ts";
import {
  buildGradesView,
  gradeWindow,
  noStationGrades,
  unavailableGrades,
} from "./performance/grades.ts";
import { blendPrecipitation } from "./performance/influence.ts";
import {
  buildRecentPerformanceProfile,
  DEFAULT_PERFORMANCE_POLICY,
} from "./performance/performance.ts";
import { PostgresPerformanceStore } from "./performance/postgres.ts";
import { findStationMatch, STATION_POLICY } from "./performance/stations.ts";
import type { PerformanceStore } from "./performance/store.ts";
import type {
  CaptureCohort,
  RecentPerformanceProfile,
  PrecipProviderId,
} from "./performance/types.ts";
import { providerDisplayName } from "./localForecastView.ts";
import { forecastProviders } from "./providers/registry.ts";
import type { HourlyForecast, ProviderSnapshot, WeatherCondition } from "./types.ts";

let runtimePerformanceStore: PostgresPerformanceStore | null = null;

export interface LocalForecastEvidence {
  status: "active" | "collecting" | "unavailable";
  reason:
    | "eligible-station"
    | "insufficient-evidence"
    | "benchmark-insufficient"
    | "benchmark-regression"
    | "seed-evidence"
    | "no-eligible-station"
    | "database-not-configured"
    | "database-unavailable";
  station: { id: string; name: string; distanceKm: number } | null;
  profile: RecentPerformanceProfile | null;
}

export interface LocalForecastDay {
  date: string;
  precipitationProbability: number | null;
  /** Optional for readers using an older saved response. */
  probabilityProviderCount?: number;
  precipitationAmountMm: number | null;
  /**
   * Providers behind the amount, which is not always the number behind the
   * probability: two of the compared services publish no daily amount. The page
   * must not print one provider count over both numbers.
   */
  amountProviderCount: number;
  temperatureMax: number | null;
  temperatureMin: number | null;
  condition: WeatherCondition;
  /**
   * Each compared provider's own daily numbers for this date, in registry order,
   * so the page can name who said what beside the blend. Unavailable providers are
   * listed with nulls rather than dropped. Optional for older saved responses.
   */
  members?: Array<{
    id: PrecipProviderId;
    name: string;
    probability: number | null;
    amountMm: number | null;
  }>;
}

export interface LocalForecastResponse {
  generatedAt: string;
  location: ForecastLocation;
  targetDate: string | null;
  captureCohort: CaptureCohort;
  /**
   * Current conditions from the first fresh provider in registry order.
   * Null when no provider has current weather.
   */
  current: {
    temperature: number;
    apparentTemperature: number | null;
    condition: WeatherCondition;
    observedAt: string;
    sourceName: string;
  } | null;
  /**
   * The next ~24 hours, from the first provider in registry order that
   * publishes an hourly series. Every provider anchors its series on "now", so
   * entries[0] always covers the current hour.
   *
   * Single-source on purpose. The headline probability is a blend across
   * providers, but their hourly series are not mutually comparable — different
   * issue times, resolutions and precipitation definitions — so averaging them
   * would draw a curve no provider ever issued. `sourceName` exists so the page
   * can say whose series it is rather than implying consensus. Null when nobody
   * publishes one.
   */
  hourly: { entries: HourlyForecast[]; sourceName: string } | null;
  hourlyComparison: HourlyComparison;
  /**
   * Today's and tomorrow's eight fixed 3-hour blocks, each with the mean chance and
   * amount of the services that covered it. Built through the grading rules.
   */
  blocks: AnswerDayBlocks[];
  /**
   * The station's 성적표. Any fault reading the records is `unavailable`; the
   * forecast itself is unaffected.
   */
  grades: GradesView;
  recommendation: {
    precipitationProbability: number | null;
    precipitationAmountMm: number | null;
    amountProviderCount: number;
    temperatureMax: number | null;
    temperatureMin: number | null;
    condition: WeatherCondition;
  };
  /**
   * Today, always on equal weighting. The Recent Performance Profile scores
   * next-day forecasts only, so carrying it onto today's number would be an
   * accuracy claim nothing has verified. Null when no provider still publishes
   * a daily entry for today.
   */
  today: LocalForecastDay | null;
  outlook: LocalForecastDay[];
  providers: Array<{
    id: PrecipProviderId;
    name: string;
    probability: number | null;
    amountMm: number | null;
    available: boolean;
  }>;
  effectiveInfluence: Record<string, number>;
  performance: LocalForecastEvidence;
}

interface LocalForecastDependencies {
  now?: Date;
  /** Reads the station's grades; defaults to the performance database. */
  readGrades?: (station: { id: string; name: string }, now: Date) => Promise<GradesView>;
  readForecasts?: (location: ForecastLocation) => Promise<ProviderSnapshot[]>;
  readEvidence?: (
    location: ForecastLocation,
    elevationM: number | null,
    cohort: CaptureCohort,
    now: Date,
  ) => Promise<LocalForecastEvidence>;
}

function koreanHour(date: Date): number {
  return Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Seoul",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(date),
  );
}

function koreanDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function nextCalendarDate(date: Date): string {
  return new Date(Date.parse(`${koreanDate(date)}T00:00:00.000Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** Which fixed capture cohort's evidence a read at this instant is scored against. */
export function captureCohortAt(date: Date): CaptureCohort {
  const hour = koreanHour(date);
  return hour >= 6 && hour < 18 ? "06" : "18";
}

function buildForecastDay(
  date: string,
  snapshots: readonly ProviderSnapshot[],
  profile: RecentPerformanceProfile | null,
): LocalForecastDay | null {
  const { rows, forecasts } = selectComparedForecasts(snapshots, date);
  const primary = rows.find((row) => row.available) ?? rows.find((row) => row.amountMm !== null);
  if (!primary) return null;
  const blend = blendPrecipitation(forecasts, profile);
  return {
    date,
    precipitationProbability: blend.probability,
    probabilityProviderCount: forecasts.length,
    precipitationAmountMm: blend.amountMm,
    amountProviderCount: blend.amountProviderCount,
    temperatureMax: primary.temperatureMax,
    temperatureMin: primary.temperatureMin,
    condition: primary.condition,
    members: rows.map((row) => ({
      id: row.id,
      name: row.name,
      probability: row.available ? row.probability : null,
      // A valid amount is shown even when the same provider published no chance.
      // Display only: the blend still takes amounts from providers with a chance.
      amountMm: row.amountMm,
    })),
  };
}

async function readAllForecasts(location: ForecastLocation): Promise<ProviderSnapshot[]> {
  return Promise.all(forecastProviders.map((provider) => provider.read(location)));
}

/**
 * Hours of the hourly series the response carries. Adapters keep more so the
 * Evening Capture can read all of tomorrow; the ribbon shows the next 24.
 */
const RIBBON_HOURS = 24;

export async function readDatabaseEvidence(
  location: ForecastLocation,
  elevationM: number | null,
  cohort: CaptureCohort,
  now: Date,
): Promise<LocalForecastEvidence> {
  return (await readEvidenceFromStore(performanceStore(), location, elevationM, cohort, now)).evidence;
}

function performanceStore(): PerformanceStore | null {
  const connectionUrl = process.env.PERFORMANCE_DATABASE_URL?.trim();
  if (!connectionUrl) return null;
  return runtimePerformanceStore ??= new PostgresPerformanceStore(connectionUrl, { readOnly: true });
}

/** Record pages reuse station history for ten minutes and report its actual read time. */
export const RECORD_EVIDENCE_TTL_MS = 10 * 60_000;
const recordStoreIds = new WeakMap<PerformanceStore, number>();
let nextRecordStoreId = 0;

/** Station ids let GPS visitors open their record without sharing device coordinates. */
export async function readRecordEvidence(
  location: ForecastLocation | string,
  cohort: CaptureCohort,
  now: Date,
  store: PerformanceStore | null = performanceStore(),
): Promise<{ evidence: LocalForecastEvidence; readAt: Date }> {
  let cachePrefix: string | undefined;
  if (store) {
    if (!recordStoreIds.has(store)) recordStoreIds.set(store, ++nextRecordStoreId);
    cachePrefix = `record:${recordStoreIds.get(store)}:${koreanDate(now)}`;
  }
  return readEvidenceFromStore(store, location, null, cohort, now, cachePrefix);
}

export async function readPerformanceEvidenceFromStore(
  store: PerformanceStore,
  location: ForecastLocation,
  elevationM: number | null,
  cohort: CaptureCohort,
  now: Date,
): Promise<LocalForecastEvidence> {
  return (await readEvidenceFromStore(store, location, elevationM, cohort, now)).evidence;
}

async function readEvidenceFromStore(
  store: PerformanceStore | null,
  location: ForecastLocation | string,
  elevationM: number | null,
  cohort: CaptureCohort,
  now: Date,
  cachePrefix?: string,
): Promise<{ evidence: LocalForecastEvidence; readAt: Date }> {
  const unavailable = (reason: LocalForecastEvidence["reason"]) => ({
    evidence: { status: "unavailable" as const, reason, station: null, profile: null },
    readAt: now,
  });
  if (!store) return unavailable("database-not-configured");
  try {
    const stations = cachePrefix
      ? (await cachedFetch(`${cachePrefix}:stations`, RECORD_EVIDENCE_TTL_MS, () => store.listStations(), { staleIfError: false })).value
      : await store.listStations();
    const requested = typeof location === "string"
      ? stations.find((station) => station.id === location)
      : location;
    if (!requested) return unavailable("no-eligible-station");
    const stationMatch = findStationMatch({
      location: { ...requested, elevationM },
      stations: typeof location === "string" ? stations.filter((station) => station.id === location) : stations,
      at: now,
      policy: STATION_POLICY,
    });
    if (!stationMatch.station || stationMatch.distanceKm === null) {
      return unavailable("no-eligible-station");
    }
    const stationId = stationMatch.station.id;
    const loadProfile = async () => {
      const [comparisons, seedComparisons] = await Promise.all([
        store.loadCompletedComparisons(stationId, cohort, DEFAULT_PERFORMANCE_POLICY.fullInfluenceSamples),
        store.loadSeedComparisons(stationId, DEFAULT_PERFORMANCE_POLICY.fullInfluenceSamples),
      ]);
      return buildRecentPerformanceProfile({
        stationId,
        cohort,
        captures: comparisons.map((comparison) => comparison.capture),
        observations: comparisons.map((comparison) => comparison.observation),
        asOf: now,
        seedComparisons,
      });
    };
    // Cache only station history. Distance and eligibility belong to this request.
    const profile = cachePrefix
      ? (await cachedFetch(`${cachePrefix}:${stationId}:${cohort}`, RECORD_EVIDENCE_TTL_MS, loadProfile, { staleIfError: false })).value
      : await loadProfile();
    const active =
      profile.mode === "learned" || profile.mode === "ramping" || profile.mode === "seed";
    const inactiveReason =
      profile.reason === "benchmark-insufficient" || profile.reason === "benchmark-regression"
        ? profile.reason
        : "insufficient-evidence";
    return {
      evidence: {
        status: active ? "active" : "collecting",
        reason: profile.mode === "seed" ? "seed-evidence" : active ? "eligible-station" : inactiveReason,
        station: {
          id: stationId,
          name: stationMatch.station.name,
          distanceKm: stationMatch.distanceKm,
        },
        profile,
      },
      readAt: new Date(profile.generatedAt),
    };
  } catch {
    return unavailable("database-unavailable");
  }
}

/**
 * One station's grades from a store. A fault on the daily records, a missing table
 * privilege (SQLSTATE 42501) included, makes the grades `unavailable`; a fault on the
 * hourly records only leaves `hourly` null, so the daily table and the badge still show.
 * Neither is ever turned into dry days or an empty record.
 */
export async function readGradesFromStore(
  store: PerformanceStore,
  station: { id: string; name: string },
  now: Date,
): Promise<GradesView> {
  try {
    const { start, end } = gradeWindow(now);
    const [daily, hourly] = await Promise.all([
      store.loadDailyGradingWindow(station.id, start, end),
      store.loadHourlyGradingWindow(station.id, start, end).catch(() => null),
    ]);
    return buildGradesView({ station, now, daily, hourly, nameOf: (id) => providerDisplayName(id, id) });
  } catch {
    return unavailableGrades(station.name);
  }
}

class UncachedGrades extends Error {
  readonly view: GradesView;
  constructor(view: GradesView) {
    super("grades-partial");
    this.view = view;
  }
}

/** Grades are station history, so they share the record pages' ten-minute cache. */
async function readDatabaseGrades(station: { id: string; name: string }, now: Date): Promise<GradesView> {
  const store = performanceStore();
  if (!store) return unavailableGrades(station.name);
  const { end } = gradeWindow(now);
  // A fault is never cached as a verdict: `unavailable`, or a view missing its hourly
  // table, is a fresh read away.
  try {
    const { value } = await cachedFetch(`grades:${end}:${station.id}`, RECORD_EVIDENCE_TTL_MS, async () => {
      const view = await readGradesFromStore(store, station, now);
      if (view.status === "unavailable") throw new Error("grades-unavailable");
      if (view.status === "ready" && view.hourly === null) throw new UncachedGrades(view);
      return view;
    }, { staleIfError: false });
    return value;
  } catch (error) {
    if (error instanceof UncachedGrades) return error.view;
    throw error;
  }
}

async function readGrades(
  performance: LocalForecastEvidence,
  now: Date,
  read: LocalForecastDependencies["readGrades"],
): Promise<GradesView> {
  if (!performance.station) {
    return performance.reason === "no-eligible-station" ? noStationGrades() : unavailableGrades();
  }
  if (!read) return unavailableGrades(performance.station.name);
  try {
    return await read(performance.station, now);
  } catch {
    return unavailableGrades(performance.station.name);
  }
}

/** Build the user-facing exact-location forecast with nearby-station evidence. */
export async function readLocalForecast(
  input: { location: ForecastLocation; elevationM: number | null },
  dependencies: LocalForecastDependencies = {},
): Promise<LocalForecastResponse> {
  const now = dependencies.now ?? new Date();
  const cohort = captureCohortAt(now);
  const snapshotsPromise = (dependencies.readForecasts ?? readAllForecasts)(input.location);
  const performancePromise = (dependencies.readEvidence ?? readDatabaseEvidence)(
    input.location,
    input.elevationM,
    cohort,
    now,
  );
  // Grades wait only for the station the evidence read found, and run beside the
  // provider reads. They never reject, so a fault cannot take the forecast with it.
  // A caller that injects its own evidence is isolated from the database, so it gets
  // no database grades unless it injects those too.
  const gradesReader = dependencies.readGrades ?? (dependencies.readEvidence ? undefined : readDatabaseGrades);
  const gradesPromise = performancePromise.then((evidence) => readGrades(evidence, now, gradesReader));
  const [snapshots, performance, grades] = await Promise.all([snapshotsPromise, performancePromise, gradesPromise]);
  const targetDate = nextCalendarDate(now);
  const { rows: providerRows, forecasts } = selectComparedForecasts(snapshots, targetDate);
  // Learned influence is evidence for one cohort's next day, so only the target
  // date operates under the profile; later outlook days stay on Equal Fallback.
  const operatingProfile =
    performance.status === "active" ? performance.profile : null;
  const effectiveInfluence = blendPrecipitation(forecasts, operatingProfile).influence;
  const outlook = Array.from(
    new Set(
      snapshots.filter(isFreshProvider).flatMap((snapshot) => snapshot.daily.map((day) => day.date))
        .filter((date) => date >= targetDate),
    ),
  )
    .sort()
    .slice(0, 7)
    .flatMap((date) => {
      const day = buildForecastDay(date, snapshots, date === targetDate ? operatingProfile : null);
      return day ? [day] : [];
    });
  const recommendation = outlook.find((day) => day.date === targetDate) ?? {
    date: targetDate,
    precipitationProbability: null,
    precipitationAmountMm: null,
    amountProviderCount: 0,
    temperatureMax: null,
    temperatureMin: null,
    condition: "unknown" as const,
  };
  const currentSource = snapshots.find((snapshot) => isFreshProvider(snapshot) && snapshot.current !== null);
  const hourlySource = snapshots.find((snapshot) => isFreshProvider(snapshot) && snapshot.hourly.length > 0);
  // Equal weighting on purpose — see the `today` field docs.
  const today = buildForecastDay(koreanDate(now), snapshots, null);
  return {
    generatedAt: now.toISOString(),
    location: input.location,
    targetDate,
    captureCohort: cohort,
    current: currentSource?.current
      ? {
          temperature: currentSource.current.temperature,
          apparentTemperature: currentSource.current.apparentTemperature,
          condition: currentSource.current.condition,
          observedAt: currentSource.current.time,
          sourceName: currentSource.status.name,
        }
      : null,
    hourly: hourlySource
      ? { entries: hourlySource.hourly.slice(0, RIBBON_HOURS), sourceName: hourlySource.status.name }
      : null,
    hourlyComparison: buildHourlyComparison(snapshots, now),
    blocks: buildAnswerBlocks(snapshots, now),
    grades,
    recommendation: {
      precipitationProbability: recommendation.precipitationProbability,
      precipitationAmountMm: recommendation.precipitationAmountMm,
      amountProviderCount: recommendation.amountProviderCount,
      temperatureMax: recommendation.temperatureMax,
      temperatureMin: recommendation.temperatureMin,
      condition: recommendation.condition,
    },
    today,
    outlook,
    providers: providerRows.map((provider) => ({
      id: provider.id,
      name: provider.name,
      probability: provider.probability,
      amountMm: provider.amountMm,
      available: provider.available,
    })),
    effectiveInfluence,
    performance,
  };
}
