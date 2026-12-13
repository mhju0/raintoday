import type { ForecastLocation } from "../location.ts";
import type { ProviderSnapshot } from "../types.ts";
import { DEFAULT_FAILURE_RETRY_MS } from "../cache.ts";
// `failureMessage` used to be `error.message`, which is empty on an AggregateError:
// run 35351001382 reported `4 x observation: ` and failed a 93-of-97 cohort on a
// reason nobody could read. Observations have zero fault tolerance. See #170.
import { failureDetail as failureMessage } from "./errorDetail.ts";
import { captureStationForecast, type CaptureStationResult } from "./capture.ts";
import { captureTargetDate } from "./captureTarget.ts";
import {
  fetchAsosHourlyObservations,
  fetchAsosObservation,
  fetchKmaAsosStations,
  type AsosHourlyRead,
  type AsosObservationRead,
} from "./kma.ts";
import {
  captureStationEveningForecast,
  captureStationMorningForecast,
  type MorningCaptureResult,
} from "./morning.ts";
import type { PerformanceStore } from "./store.ts";
import type { CaptureCohort, ObservationStation } from "./types.ts";

export interface PerformanceBatchFailure {
  stationId: string;
  phase: "observation" | "capture";
  /**
   * `provider-fault` is a capture refused because a provider could not be read:
   * nothing was stored, so a few of them are missing data rather than wrong
   * data. `error` is anything else, and is never tolerated.
   */
  kind: "provider-fault" | "error";
  message: string;
}

export interface PerformanceBatchResult {
  stationCount: number;
  observationsStored: number;
  /** Stations ASOS has no row for. A fact about the record, not a fault. */
  observationsAbsent: number;
  /** Stations whose observation could not be read. Always also in `failures`. */
  observationsFailed: number;
  /** Failed observation reads resolved during the one end-of-batch retry pass. */
  observationsRecovered: number;
  /** Stations whose observation was never attempted because ASOS was proven down. */
  observationsAbandoned: number;
  capturesInserted: number;
  capturesExisting: number;
  capturesSkipped: number;
  /** Stations whose capture was refused because a provider read failed. */
  capturesFaulted: number;
  /** Faulted provider reads resolved during the one end-of-batch retry pass. */
  capturesRecovered: number;
  /** Stations whose capture was never attempted because a provider was proven down. */
  capturesAbandoned: number;
  /** How the pass stopped calling a proven-down source, or null if it never did. */
  abandonedReason: string | null;
  failures: PerformanceBatchFailure[];
  /** Where the run's station list came from. `store` means the cohort ran degraded. */
  catalogSource: "kma" | "store";
  /** Why the live catalog was abandoned, so a degraded run is never silent. */
  catalogError: string | null;
}

/**
 * Which forecast the pass freezes. A cohort reads one published observation day
 * and captures the next day; the Morning Slot captures the rest of today and reads
 * the hourly rainfall of the last two days the hourly service has published; the
 * Evening Slot captures all of tomorrow hour by hour and reads nothing, because the
 * Morning Slot already collects the hourly rainfall both are graded against.
 */
type BatchSlot =
  | { cohort: CaptureCohort; morning?: never; evening?: never }
  | { morning: true; cohort?: never; evening?: never }
  | { evening: true; cohort?: never; morning?: never };

type PerformanceBatchInput = BatchSlot & {
  now: Date;
  store: PerformanceStore;
  fetchStations?: (at: Date) => Promise<ObservationStation[]>;
  fetchObservation?: (
    stationId: string,
    date: string,
    now: Date,
  ) => Promise<AsosObservationRead>;
  fetchHourlyObservations?: (
    stationId: string,
    startDate: string,
    endDate: string,
    now: Date,
  ) => Promise<AsosHourlyRead>;
  readForecasts?: (location: ForecastLocation) => Promise<ProviderSnapshot[]>;
  concurrency?: number;
  retryDelay?: (ms: number) => Promise<void>;
};

function koreanDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function addCalendarDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/**
 * ASOS compiles a calendar day's summary hours after midnight, not at it. Every
 * scheduled 06 KST cohort reading yesterday found 5, 10, 15, 17 and 19 of 97 rows on
 * consecutive days, while every 18 KST cohort at the same one-day offset found 97 —
 * and one manual 06 cohort run at midday found 97 too. An uncompiled day answers
 * NODATA, which is indistinguishable from a station that has no row, so the early
 * cohort reported up to 92 absences a day that were nothing of the kind. Reach one
 * day further back at 06 KST: both cohorts then read a published day, every date
 * still gets two reads, and the later one is a real second chance rather than a
 * premature one.
 */
function observationDate(cohort: CaptureCohort, now: Date): string {
  return addCalendarDays(koreanDate(now), cohort === "06" ? -2 : -1);
}

/**
 * The KMA days the Morning Slot reads hourly rainfall for. The hourly service
 * publishes up to yesterday, and a KMA day ends at the next date's 00:00, so the
 * newest complete day is two days back. Reading the day before it too means one
 * failed morning is filled in by the next.
 */
function hourlyObservationWindow(now: Date): { startDate: string; endDate: string } {
  const today = koreanDate(now);
  return { startDate: addCalendarDays(today, -3), endDate: addCalendarDays(today, -2) };
}

const PARTIAL_FAILURE_RETRY_DELAY_MS = DEFAULT_FAILURE_RETRY_MS + 1_000;

/**
 * Consecutive transport failures — with nothing having succeeded anywhere in the
 * pass — that prove a source is down rather than flaking.
 *
 * A station costs about 47 seconds once KMA stops answering: three 15s ASOS
 * attempts with backoff, then a 10s provider timeout. Walking all 97 of them at
 * concurrency 4 therefore takes ~1140s whatever the route is doing, which is
 * exactly what five failed runs spent (1139, 1141, 1141, 1139, 1141 seconds).
 * That cost is what actually breaks the retry schedule: the workflow aims its
 * attempts at +0/+10/+25 minutes, but attempt 1 does not return until +19, so
 * only two samples of the route ever happen. Establishing an outage once, and
 * cheaply, is what buys the later attempts. See #175.
 *
 * It must stay *above* the cohort's fault tolerance, so that tripping is only
 * ever possible in a run already destined to fail and abandoning can never
 * discard a cohort that would have passed; `cli.test.ts` binds the two. The
 * workflow's next attempt re-walks every station from scratch, so the cost of a
 * false trip is one cheap extra attempt, never lost evidence.
 */
export const OUTAGE_EVIDENCE_THRESHOLD = 12;

type SourceName = "observation" | "capture";

interface SourceHealth {
  consecutive: number;
  succeeded: boolean;
  down: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Run one bounded nationwide ASOS observation-and-capture cohort. */
export async function runPerformanceBatch(
  input: PerformanceBatchInput,
): Promise<PerformanceBatchResult> {
  await input.store.initialize();
  // The catalog is the cohort's only apihub call: the forecast captures read the
  // weather providers and the observations read data.go.kr, so an apihub outage used
  // to discard a nationwide run that never needed it. Fall back to the active
  // stations the last successful sync recorded, and make no retirement decisions
  // from a list that could not be verified.
  let stations: ObservationStation[];
  let catalogSource: "kma" | "store" = "kma";
  let catalogError: string | null = null;
  try {
    stations = await (input.fetchStations ?? fetchKmaAsosStations)(input.now);
  } catch (error) {
    stations = (await input.store.listStations()).filter((station) => station.activeTo === null);
    // With nothing recorded yet there is no cohort to run, and reporting zero
    // stations would read as a successful empty run rather than a failed one.
    if (stations.length === 0) throw error;
    catalogSource = "store";
    catalogError = failureMessage(error);
  }
  // Only a catalog we actually read may retire a station, so the sync — and the
  // drop guard inside it, which is meant to halt a run on a suspicious catalog —
  // is skipped entirely on the fallback path rather than fed the recorded list.
  if (catalogSource === "kma") {
    await input.store.syncStations(stations, koreanDate(input.now));
  }
  const result: PerformanceBatchResult = {
    stationCount: stations.length,
    observationsStored: 0,
    observationsAbsent: 0,
    observationsFailed: 0,
    observationsRecovered: 0,
    observationsAbandoned: 0,
    capturesInserted: 0,
    capturesExisting: 0,
    capturesSkipped: 0,
    capturesFaulted: 0,
    capturesRecovered: 0,
    capturesAbandoned: 0,
    abandonedReason: null,
    failures: [],
    catalogSource,
    catalogError,
  };
  const cohort = input.cohort ?? null;
  const captureSlot = cohort ?? (input.morning ? "morning" : "evening");
  // Captures are insert-if-absent and never rewritten, so a retry attempt that
  // re-read every provider for a station already stored could only spend quota and
  // report that station's provider faults as failures. Skip those reads. A store
  // that cannot answer leaves the set empty: every station is read as before and
  // the insert still refuses to overwrite.
  let alreadyCaptured: ReadonlySet<string>;
  try {
    alreadyCaptured = new Set(
      await input.store.loadCapturedStationIds(captureSlot, captureTargetDate(captureSlot, input.now)),
    );
  } catch {
    alreadyCaptured = new Set();
  }
  const targetObservationDate = cohort === null ? null : observationDate(cohort, input.now);
  const hourlyWindow = input.morning ? hourlyObservationWindow(input.now) : null;
  const fetchObservation = input.fetchObservation ?? fetchAsosObservation;
  const fetchHourly = input.fetchHourlyObservations ?? fetchAsosHourlyObservations;
  const concurrency = Math.max(1, Math.min(input.concurrency ?? 4, stations.length || 1));
  type RetryCandidate = {
    station: ObservationStation;
    failure: PerformanceBatchFailure;
    failedAt: number;
  };
  const observationRetries = new Map<string, RetryCandidate>();
  const captureRetries = new Map<string, RetryCandidate>();
  let observationSequence = 0;
  let captureSequence = 0;
  let latestObservationProgress = 0;
  let latestCaptureProgress = 0;
  const health: Record<SourceName, SourceHealth> = {
    observation: { consecutive: 0, succeeded: false, down: false },
    capture: { consecutive: 0, succeeded: false, down: false },
  };
  /** One success proves the source is reachable, and reachable sources are never abandoned. */
  const noteReached = (source: SourceName): void => {
    health[source].succeeded = true;
    health[source].consecutive = 0;
  };
  /**
   * Only transport exhaustion counts towards an outage. A refusal or a NODATA is
   * the service answering, which proves the route works and must not trip this.
   */
  const noteTransportFailure = (source: SourceName): void => {
    const state = health[source];
    state.consecutive += 1;
    if (!state.succeeded && state.consecutive >= OUTAGE_EVIDENCE_THRESHOLD) state.down = true;
  };
  const noteAnswered = (source: SourceName): void => {
    health[source].consecutive = 0;
  };

  const removeFailure = (failure: PerformanceBatchFailure): void => {
    const index = result.failures.indexOf(failure);
    if (index >= 0) result.failures.splice(index, 1);
  };

  type ObservationOutcome =
    | { status: "observed"; save: () => Promise<void>; reason?: undefined; retryable?: undefined }
    | { status: "absent"; reason?: undefined; retryable?: undefined }
    | Extract<AsosObservationRead, { status: "failed" }>;
  /** One station's observation read, daily for a cohort and hourly for the Morning Slot. */
  const readObservation = async (station: ObservationStation): Promise<ObservationOutcome> => {
    if (hourlyWindow !== null) {
      const read = await fetchHourly(station.id, hourlyWindow.startDate, hourlyWindow.endDate, input.now);
      if (read.status === "failed") return read;
      if (read.observations.length === 0) return { status: "absent" };
      return {
        status: "observed",
        save: async () => {
          for (const observation of read.observations) await input.store.saveHourlyObservation(observation);
        },
      };
    }
    const read = await fetchObservation(station.id, targetObservationDate as string, input.now);
    if (read.status !== "observed") return read;
    return { status: "observed", save: () => input.store.saveObservation(read.observation) };
  };

  const processObservation = async (
    station: ObservationStation,
    retry?: RetryCandidate,
  ): Promise<void> => {
    let read: ObservationOutcome;
    try {
      read = await readObservation(station);
    } catch (error) {
      if (!retry) noteTransportFailure("observation");
      const message = failureMessage(error);
      if (retry) {
        retry.failure.message = message;
      } else {
        result.observationsFailed += 1;
        result.failures.push({ stationId: station.id, phase: "observation", kind: "error", message });
      }
      return;
    }
    const completedAt = ++observationSequence;
    if (read.status === "observed" || read.status === "absent") {
      latestObservationProgress = completedAt;
      if (!retry) noteReached("observation");
    }
    if (read.status === "observed") {
      try {
        await read.save();
      } catch (error) {
        const message = failureMessage(error);
        if (retry) retry.failure.message = message;
        else {
          result.observationsFailed += 1;
          result.failures.push({ stationId: station.id, phase: "observation", kind: "error", message });
        }
        return;
      }
      if (retry) {
        result.observationsFailed -= 1;
        result.observationsRecovered += 1;
        removeFailure(retry.failure);
      }
      result.observationsStored += 1;
      return;
    }
    if (read.status === "absent") {
      if (retry) {
        result.observationsFailed -= 1;
        result.observationsRecovered += 1;
        removeFailure(retry.failure);
      }
      result.observationsAbsent += 1;
      return;
    }
    if (retry) {
      retry.failure.message = read.reason;
      return;
    }
    if (!retry) {
      if (read.retryable === true) noteTransportFailure("observation");
      else noteAnswered("observation");
    }
    // Not the same as `absent`. Only transport exhaustion is eligible for the
    // later recovery pass; configuration and API responses are terminal.
    const failure: PerformanceBatchFailure = {
      stationId: station.id,
      phase: "observation",
      kind: "error",
      message: read.reason,
    };
    result.observationsFailed += 1;
    result.failures.push(failure);
    if (read.retryable === true) {
      observationRetries.set(station.id, { station, failure, failedAt: completedAt });
    }
  };

  const processCapture = async (
    station: ObservationStation,
    retry?: RetryCandidate,
  ): Promise<void> => {
    try {
      const capture: CaptureStationResult | MorningCaptureResult = cohort === null
        ? await (input.evening ? captureStationEveningForecast : captureStationMorningForecast)({
          station,
          now: input.now,
          store: input.store,
          readForecasts: input.readForecasts,
        })
        : await captureStationForecast({
          station,
          cohort,
          now: input.now,
          store: input.store,
          readForecasts: input.readForecasts,
        });
      const completedAt = ++captureSequence;
      if (capture.status !== "faulted") latestCaptureProgress = completedAt;
      if (!retry) {
        if (capture.status === "faulted") noteTransportFailure("capture");
        else noteReached("capture");
      }
      if (capture.status === "faulted") {
        const message = `could not read ${capture.faultedProviders
          .map((fault) => `${fault.provider} (${fault.message}${fault.cause ? `; ${fault.cause}` : ""})`)
          .join(", ")}`;
        if (retry) {
          retry.failure.message = message;
        } else {
          const failure: PerformanceBatchFailure = {
            stationId: station.id,
            phase: "capture",
            kind: "provider-fault",
            message,
          };
          result.capturesFaulted += 1;
          result.failures.push(failure);
          captureRetries.set(station.id, { station, failure, failedAt: completedAt });
        }
        return;
      }
      if (retry) {
        result.capturesFaulted -= 1;
        result.capturesRecovered += 1;
        removeFailure(retry.failure);
      }
      if (capture.status === "inserted") result.capturesInserted += 1;
      if (capture.status === "existing") result.capturesExisting += 1;
      if (capture.status === "skipped") result.capturesSkipped += 1;
    } catch (error) {
      const message = failureMessage(error);
      if (retry) {
        result.capturesFaulted -= 1;
        retry.failure.kind = "error";
        retry.failure.message = message;
      } else {
        result.failures.push({ stationId: station.id, phase: "capture", kind: "error", message });
      }
    }
  };

  const runStations = async (
    selected: readonly ObservationStation[],
    process: (station: ObservationStation) => Promise<void>,
  ): Promise<void> => {
    let nextIndex = 0;
    const worker = async (): Promise<void> => {
      while (nextIndex < selected.length) await process(selected[nextIndex++]);
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, selected.length || 1) }, () => worker()));
  };

  // A proven-down source is not called again. Everything it would have read is
  // counted as unattempted, which is neither a failed read nor an absence — an
  // absence is a claim about the weather record and this makes no such claim.
  const observeStation = async (station: ObservationStation): Promise<void> => {
    if (health.observation.down) result.observationsAbandoned += 1;
    else await processObservation(station);
  };
  const captureStation = async (station: ObservationStation): Promise<void> => {
    // Neutral for the outage breaker and the recovery pass: no provider was asked,
    // so this proves nothing about whether providers are reachable.
    if (alreadyCaptured.has(station.id)) result.capturesExisting += 1;
    else if (health.capture.down) result.capturesAbandoned += 1;
    else await processCapture(station);
  };
  if (cohort === null) {
    // A Morning Capture is graded as the forecast people saw at 07:00, so every
    // station's capture comes first; a slow ASOS must not push the last one late.
    await runStations(stations, captureStation);
    if (input.morning) await runStations(stations, observeStation);
  } else {
    await runStations(stations, async (station) => {
      await observeStation(station);
      await captureStation(station);
    });
  }
  const abandoned = [
    result.observationsAbandoned > 0
      ? `observation (${result.observationsAbandoned} stations not attempted)`
      : null,
    result.capturesAbandoned > 0
      ? `capture (${result.capturesAbandoned} stations not attempted)`
      : null,
  ].filter((entry): entry is string => entry !== null);
  if (abandoned.length > 0) {
    result.abandonedReason =
      `${OUTAGE_EVIDENCE_THRESHOLD} consecutive transport failures with no success — ` +
      `${abandoned.join("; ")}. The next attempt re-reads every station.`;
  }

  const retryableObservationIds = new Set(
    [...observationRetries.values()]
      .filter((candidate) => candidate.failedAt < latestObservationProgress)
      .map((candidate) => candidate.station.id),
  );
  const retryableCaptureIds = new Set(
    [...captureRetries.values()]
      .filter((candidate) => candidate.failedAt < latestCaptureProgress)
      .map((candidate) => candidate.station.id),
  );
  const retryStations = stations.filter((station) =>
    retryableObservationIds.has(station.id) || retryableCaptureIds.has(station.id));
  if (retryStations.length > 0) {
    await (input.retryDelay ?? sleep)(PARTIAL_FAILURE_RETRY_DELAY_MS);
    await runStations(retryStations, async (station) => {
      const observationRetry = observationRetries.get(station.id);
      if (observationRetry && retryableObservationIds.has(station.id)) {
        await processObservation(station, observationRetry);
      }
      const captureRetry = captureRetries.get(station.id);
      if (captureRetry && retryableCaptureIds.has(station.id)) {
        await processCapture(station, captureRetry);
      }
    });
  }
  return result;
}
