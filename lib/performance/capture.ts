import { selectComparedForecasts } from "../providers/selection.ts";
import { createForecastLocation, type ForecastLocation } from "../location.ts";
import { forecastProviders } from "../providers/registry.ts";
import type { ProviderSnapshot } from "../types.ts";
import { blendPrecipitation, candidatePrecipProbability } from "./influence.ts";
import { buildRecentPerformanceProfile, DEFAULT_PERFORMANCE_POLICY } from "./performance.ts";
import type { PerformanceStore } from "./store.ts";
import type {
  CaptureCohort,
  ForecastCapture,
  ObservationStation,
  PrecipProviderId,
} from "./types.ts";

export interface CaptureStationInput {
  station: ObservationStation;
  cohort: CaptureCohort;
  now: Date;
  store: PerformanceStore;
  readForecasts?: (location: ForecastLocation) => Promise<ProviderSnapshot[]>;
}

/** A compared provider that could not be read, with the reason it reported. */
export interface FaultedProvider {
  provider: PrecipProviderId;
  /** The provider's own explanation. Never carries a key; see WeatherProviderStatus. */
  message: string;
  /** Key-free technical reason from `WeatherProviderStatus.cause`, when the read recorded one. */
  cause?: string;
}

export interface CaptureStationResult {
  status: "inserted" | "existing" | "skipped" | "faulted";
  reason: "captured" | "already-captured" | "no-next-day-probability" | "provider-fault";
  capture: ForecastCapture | null;
  /** Compared providers whose read failed. Non-empty exactly when `faulted`. */
  faultedProviders: FaultedProvider[];
}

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

async function readAllForecasts(location: ForecastLocation): Promise<ProviderSnapshot[]> {
  return Promise.all(forecastProviders.map((provider) => provider.read(location)));
}

/** Freeze one station's next-day provider predictions before the outcome exists. */
export async function captureStationForecast(
  input: CaptureStationInput,
): Promise<CaptureStationResult> {
  const targetDate = addCalendarDays(koreanDate(input.now), 1);
  const location = createForecastLocation({
    name: input.station.name,
    latitude: input.station.latitude,
    longitude: input.station.longitude,
  });
  const snapshots = await (input.readForecasts ?? readAllForecasts)(location);
  // A provider that could not be read is not a provider with nothing to say — the
  // same distinction `absent` and a failed read carry on the observation side. A
  // capture short one provider by fault is indistinguishable from an honest one,
  // and `saveCapture` never overwrites, so storing it makes the loss permanent:
  // three evenings of runner egress failure froze 97 KMA-less captures a retry
  // could never repair. `needs-config` is excluded on purpose; a missing key is
  // permanent, and no runner will ever supply it.
  const { forecasts, faultedProviders } = selectComparedForecasts(snapshots, targetDate);
  if (faultedProviders.length > 0) {
    return { status: "faulted", reason: "provider-fault", capture: null, faultedProviders };
  }
  if (forecasts.length === 0) {
    return {
      status: "skipped",
      reason: "no-next-day-probability",
      capture: null,
      faultedProviders,
    };
  }

  const comparisons = await input.store.loadCompletedComparisons(
    input.station.id,
    input.cohort,
    DEFAULT_PERFORMANCE_POLICY.fullInfluenceSamples,
  );
  const history = {
    stationId: input.station.id,
    cohort: input.cohort,
    captures: comparisons.map((comparison) => comparison.capture),
    observations: comparisons.map((comparison) => comparison.observation),
    asOf: input.now,
  };
  // The benchmark must never learn from retrospective evidence. Only the
  // serving blend can use seeds, and only before live evidence is ready.
  const liveProfile = buildRecentPerformanceProfile(history);
  let servingProfile = liveProfile;
  if (liveProfile.mode === "equal-fallback") {
    const seedComparisons = await input.store.loadSeedComparisons(
      input.station.id,
      DEFAULT_PERFORMANCE_POLICY.fullInfluenceSamples,
    );
    if (seedComparisons.length > 0) {
      servingProfile = buildRecentPerformanceProfile({ ...history, seedComparisons });
    }
  }
  const adaptive = blendPrecipitation(forecasts, servingProfile);
  const equal = blendPrecipitation(forecasts, null);
  const capture: ForecastCapture = {
    stationId: input.station.id,
    targetDate,
    cohort: input.cohort,
    capturedAt: input.now.toISOString(),
    providers: forecasts,
    frozenBlend: {
      adaptiveProbability: adaptive.probability,
      equalProbability: equal.probability,
      candidateProbability: candidatePrecipProbability(forecasts, liveProfile),
      influence: adaptive.influence,
    },
  };
  const status = await input.store.saveCapture(capture);
  return {
    status,
    reason: status === "inserted" ? "captured" : "already-captured",
    capture,
    faultedProviders,
  };
}
