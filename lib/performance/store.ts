import { COMPARED_PROVIDER_IDS } from "../providers/selection.ts";
import type {
  CaptureCohort,
  CompletedComparison,
  DailyGradingRow,
  EveningCapture,
  ForecastCapture,
  HourlyGradingPair,
  HourlyPrecipObservation,
  HourlySlot,
  MorningCapture,
  ObservationStation,
  PrecipObservation,
  PrecipProviderId,
  SeedComparison,
} from "./types.ts";

export type CaptureWriteResult = "inserted" | "existing";

const CATALOG_DROP_GUARD_MIN_ACTIVE_STATIONS = 20;
const CATALOG_DROP_GUARD_MIN_RETAINED_RATIO = 0.8;
function hasValidProviderProbability(
  comparison: CompletedComparison,
  provider: PrecipProviderId,
): boolean {
  const probability = comparison.capture.providers.find(
    (forecast) => forecast.provider === provider,
  )?.probability;
  return probability !== null && probability !== undefined &&
    Number.isFinite(probability) && probability >= 0 && probability <= 100;
}

export function assertSafeStationCatalogSync(
  currentActiveIds: ReadonlySet<string>,
  stations: readonly ObservationStation[],
): void {
  if (currentActiveIds.size < CATALOG_DROP_GUARD_MIN_ACTIVE_STATIONS) return;
  const nextActiveIds = new Set(stations.map((station) => station.id));
  const retained = Array.from(currentActiveIds).filter((id) => nextActiveIds.has(id)).length;
  if (retained / currentActiveIds.size < CATALOG_DROP_GUARD_MIN_RETAINED_RATIO) {
    throw new Error("station catalog drop exceeds the retirement safety threshold");
  }
}

/**
 * Durable boundary for forecast evidence. User coordinates never cross it.
 *
 * Two evidence classes live behind it and are kept in separate stores on purpose:
 * prospective Forecast Captures, frozen at capture time and eligible for the
 * benchmark, and retrospective Seed Comparisons rebuilt from public archives.
 * Seed evidence carries no probability and no cohort, so it can never be read
 * back as a Capture or reach the prospective benchmark.
 */
export interface PerformanceStore {
  initialize(): Promise<void>;
  syncStations(stations: readonly ObservationStation[], catalogDate: string): Promise<void>;
  listStations(): Promise<ObservationStation[]>;
  saveCapture(capture: ForecastCapture): Promise<CaptureWriteResult>;
  /**
   * Stations that already hold a capture for one slot's target date. Read-only; a
   * retry attempt uses it to skip provider reads for rows it could never rewrite.
   */
  loadCapturedStationIds(slot: CaptureCohort | HourlySlot, targetDate: string): Promise<string[]>;
  /** Insert one Morning Capture; an existing one for the station and date is kept. */
  saveMorningCapture(capture: MorningCapture): Promise<CaptureWriteResult>;
  /** Insert one Evening Capture; an existing one for the station and target date is kept. */
  saveEveningCapture(capture: EveningCapture): Promise<CaptureWriteResult>;
  saveObservation(observation: PrecipObservation): Promise<void>;
  /** Store one station-day of hourly rainfall, replacing an earlier read of it. */
  saveHourlyObservation(observation: HourlyPrecipObservation): Promise<void>;
  /**
   * Every capture of one hourly slot whose target day has hourly rainfall, paired
   * with it, oldest first. Read-only; for grading and the amount-weight report.
   * `from` (YYYY-MM-DD) keeps only target dates on or after it, in the query.
   */
  loadHourlyGradingPairs(slot: HourlySlot, from?: string): Promise<HourlyGradingPair[]>;
  loadCompletedComparisons(
    stationId: string,
    cohort: CaptureCohort,
    limit: number,
  ): Promise<CompletedComparison[]>;
  /**
   * One station's cohort-18 next-day captures with target dates from `from` to `to`
   * (YYYY-MM-DD, inclusive), each with its observation or null. Read-only; feeds the
   * grades, so a read fault must reach the caller rather than read as dry days.
   */
  loadDailyGradingWindow(stationId: string, from: string, to: string): Promise<DailyGradingRow[]>;
  /** One station's Evening Captures with their hourly rain, target dates `from` to `to`, oldest first. */
  loadHourlyGradingWindow(stationId: string, from: string, to: string): Promise<HourlyGradingPair[]>;
  /** Insert retrospective seed evidence. Returns the number newly stored. */
  saveSeedComparisons(comparisons: readonly SeedComparison[]): Promise<number>;
  /** Most recent seed evidence for one station, oldest first, bounded by `limit`. */
  loadSeedComparisons(stationId: string, limit: number): Promise<SeedComparison[]>;
  close(): Promise<void>;
}

const clone = <T>(value: T): T => structuredClone(value);

/** Deterministic adapter for tests and local orchestration; production uses PostgreSQL. */
export class InMemoryPerformanceStore implements PerformanceStore {
  readonly #stations = new Map<string, ObservationStation>();
  readonly #captures = new Map<string, ForecastCapture>();
  readonly #morningCaptures = new Map<string, MorningCapture>();
  readonly #eveningCaptures = new Map<string, EveningCapture>();
  readonly #hourlyObservations = new Map<string, HourlyPrecipObservation>();
  readonly #observations = new Map<string, PrecipObservation>();
  readonly #seedComparisons = new Map<string, SeedComparison>();

  async initialize(): Promise<void> {}

  async syncStations(
    stations: readonly ObservationStation[],
    catalogDate: string,
  ): Promise<void> {
    if (stations.length === 0) return;
    const activeIds = new Set(stations.map((station) => station.id));
    assertSafeStationCatalogSync(
      new Set(
        Array.from(this.#stations.values())
          .filter((station) => station.activeTo === null)
          .map((station) => station.id),
      ),
      stations,
    );
    const previousDate = new Date(Date.parse(`${catalogDate}T00:00:00.000Z`) - 86_400_000)
      .toISOString()
      .slice(0, 10);
    for (const [id, existing] of this.#stations) {
      if (existing.activeTo === null && !activeIds.has(id)) {
        this.#stations.set(id, { ...existing, activeTo: previousDate });
      }
    }
    for (const station of stations) {
      const existing = this.#stations.get(station.id);
      this.#stations.set(station.id, clone({
        ...station,
        activeFrom: existing?.activeFrom ?? station.activeFrom,
        activeTo: null,
      }));
    }
  }

  async listStations(): Promise<ObservationStation[]> {
    return Array.from(this.#stations.values())
      .sort((a, b) => Number(a.id) - Number(b.id))
      .map(clone);
  }

  async saveCapture(capture: ForecastCapture): Promise<CaptureWriteResult> {
    const key = `${capture.stationId}:${capture.targetDate}:${capture.cohort}`;
    if (this.#captures.has(key)) return "existing";
    this.#captures.set(key, clone(capture));
    return "inserted";
  }

  async saveMorningCapture(capture: MorningCapture): Promise<CaptureWriteResult> {
    const key = `${capture.stationId}:${capture.targetDate}`;
    if (this.#morningCaptures.has(key)) return "existing";
    this.#morningCaptures.set(key, clone(capture));
    return "inserted";
  }

  async loadMorningCaptures(stationId: string): Promise<MorningCapture[]> {
    return Array.from(this.#morningCaptures.values())
      .filter((capture) => capture.stationId === stationId)
      .sort((a, b) => a.targetDate.localeCompare(b.targetDate))
      .map(clone);
  }

  async saveEveningCapture(capture: EveningCapture): Promise<CaptureWriteResult> {
    const key = `${capture.stationId}:${capture.targetDate}`;
    if (this.#eveningCaptures.has(key)) return "existing";
    this.#eveningCaptures.set(key, clone(capture));
    return "inserted";
  }

  async loadEveningCaptures(stationId: string): Promise<EveningCapture[]> {
    return Array.from(this.#eveningCaptures.values())
      .filter((capture) => capture.stationId === stationId)
      .sort((a, b) => a.targetDate.localeCompare(b.targetDate))
      .map(clone);
  }

  async saveObservation(observation: PrecipObservation): Promise<void> {
    this.#observations.set(`${observation.stationId}:${observation.date}`, clone(observation));
  }

  async saveHourlyObservation(observation: HourlyPrecipObservation): Promise<void> {
    this.#hourlyObservations.set(`${observation.stationId}:${observation.date}`, clone(observation));
  }

  async loadHourlyObservations(stationId: string): Promise<HourlyPrecipObservation[]> {
    return Array.from(this.#hourlyObservations.values())
      .filter((observation) => observation.stationId === stationId)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(clone);
  }

  async loadCapturedStationIds(slot: CaptureCohort | HourlySlot, targetDate: string): Promise<string[]> {
    const captures: Iterable<{ stationId: string; targetDate: string; cohort?: CaptureCohort }> =
      slot === "morning" ? this.#morningCaptures.values()
        : slot === "evening" ? this.#eveningCaptures.values()
          : Array.from(this.#captures.values()).filter((capture) => capture.cohort === slot);
    return Array.from(captures)
      .filter((capture) => capture.targetDate === targetDate)
      .map((capture) => capture.stationId)
      .sort();
  }

  async loadHourlyGradingPairs(slot: HourlySlot, from?: string): Promise<HourlyGradingPair[]> {
    const captures = slot === "morning" ? this.#morningCaptures : this.#eveningCaptures;
    return Array.from(captures.values())
      .filter((capture) => from === undefined || capture.targetDate >= from)
      .flatMap((capture) => {
        const observation = this.#hourlyObservations.get(`${capture.stationId}:${capture.targetDate}`);
        return observation ? [{ capture: clone(capture), observation: clone(observation) }] : [];
      })
      .sort((a, b) =>
        a.capture.targetDate.localeCompare(b.capture.targetDate) ||
        a.capture.stationId.localeCompare(b.capture.stationId));
  }

  async loadCaptures(stationId: string, cohort: CaptureCohort): Promise<ForecastCapture[]> {
    return Array.from(this.#captures.values())
      .filter((capture) => capture.stationId === stationId && capture.cohort === cohort)
      .sort((a, b) => a.targetDate.localeCompare(b.targetDate))
      .map(clone);
  }

  async loadObservations(stationId: string): Promise<PrecipObservation[]> {
    return Array.from(this.#observations.values())
      .filter((observation) => observation.stationId === stationId)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(clone);
  }

  async loadCompletedComparisons(
    stationId: string,
    cohort: CaptureCohort,
    limit: number,
  ): Promise<CompletedComparison[]> {
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("invalid comparison limit");
    const observations = new Map(
      Array.from(this.#observations.values())
        .filter((observation) => observation.stationId === stationId)
        .map((observation) => [observation.date, observation]),
    );
    const completed = Array.from(this.#captures.values())
      .filter((capture) => capture.stationId === stationId && capture.cohort === cohort)
      .flatMap((capture) => {
        const observation = observations.get(capture.targetDate);
        return observation ? [{ capture, observation }] : [];
      })
      .sort((a, b) => b.capture.targetDate.localeCompare(a.capture.targetDate));
    const selected = new Map<string, CompletedComparison>();
    for (const provider of COMPARED_PROVIDER_IDS) {
      let providerSamples = 0;
      for (const comparison of completed) {
        if (!hasValidProviderProbability(comparison, provider)) continue;
        selected.set(comparison.capture.targetDate, comparison);
        providerSamples += 1;
        if (providerSamples === limit) break;
      }
    }
    return Array.from(selected.values())
      .sort((a, b) => a.capture.targetDate.localeCompare(b.capture.targetDate))
      .map(clone);
  }

  async loadDailyGradingWindow(stationId: string, from: string, to: string): Promise<DailyGradingRow[]> {
    return Array.from(this.#captures.values())
      .filter((capture) =>
        capture.stationId === stationId && capture.cohort === "18" && capture.targetDate >= from && capture.targetDate <= to)
      .sort((a, b) => a.targetDate.localeCompare(b.targetDate))
      .map((capture) => clone({
        capture,
        observation: this.#observations.get(`${stationId}:${capture.targetDate}`) ?? null,
      }));
  }

  async loadHourlyGradingWindow(stationId: string, from: string, to: string): Promise<HourlyGradingPair[]> {
    return (await this.loadHourlyGradingPairs("evening")).filter((pair) =>
      pair.capture.stationId === stationId && pair.capture.targetDate >= from && pair.capture.targetDate <= to);
  }

  async saveSeedComparisons(comparisons: readonly SeedComparison[]): Promise<number> {
    let inserted = 0;
    for (const comparison of comparisons) {
      const key = `${comparison.stationId}:${comparison.targetDate}`;
      if (this.#seedComparisons.has(key)) continue;
      this.#seedComparisons.set(key, clone(comparison));
      inserted += 1;
    }
    return inserted;
  }

  async loadSeedComparisons(stationId: string, limit: number): Promise<SeedComparison[]> {
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("invalid comparison limit");
    return Array.from(this.#seedComparisons.values())
      .filter((comparison) => comparison.stationId === stationId)
      .sort((a, b) => b.targetDate.localeCompare(a.targetDate))
      .slice(0, limit)
      .sort((a, b) => a.targetDate.localeCompare(b.targetDate))
      .map(clone);
  }

  async close(): Promise<void> {}
}
