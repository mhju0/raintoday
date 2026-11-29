import type { CapturedProviderForecast, PrecipProviderId } from "../performance/types.ts";
import type { ProviderSnapshot, WeatherCondition } from "../types.ts";
import { isFreshProvider } from "./read.ts";

/** Active comparisons in presentation order; historical identities remain valid in storage. */
export const COMPARED_PROVIDER_IDS = [
  "open-meteo",
  "kma",
  "pirate-weather",
  "weather-api",
  "visual-crossing",
] as const satisfies readonly PrecipProviderId[];

export type ComparedProviderId = typeof COMPARED_PROVIDER_IDS[number];
const compared = new Set<string>(COMPARED_PROVIDER_IDS);

export function comparedProviderFault(snapshot: ProviderSnapshot) {
  const { status } = snapshot;
  if (!compared.has(snapshot.id) || (status.availability !== "error" && !status.stale)) return null;
  const cause = status.stale ? "stale forecast cache" : status.cause;
  return {
    provider: snapshot.id as ComparedProviderId,
    message: status.message,
    ...(cause ? { cause } : {}),
  };
}

/**
 * Select one day's compared forecasts without losing unavailable providers or faults.
 * Capture refuses faults; serving can still show the remaining forecasts. Input order
 * decides the day's primary weather, independently of probability and amount weighting.
 */
export function selectComparedForecasts(snapshots: readonly ProviderSnapshot[], date: string) {
  const comparedSnapshots = snapshots.filter((snapshot) => compared.has(snapshot.id));
  const rows = comparedSnapshots.map((snapshot) => {
    const daily = isFreshProvider(snapshot) ? snapshot.daily.find((day) => day.date === date) : undefined;
    const probability = daily?.precipitationProbability ?? null;
    const amount = daily?.precipitationAmount;
    return {
      id: snapshot.id as ComparedProviderId,
      name: snapshot.status.name,
      probability,
      amountMm: amount !== null && amount !== undefined && Number.isFinite(amount) && amount >= 0 ? amount : null,
      temperatureMax: daily?.temperatureMax ?? null,
      temperatureMin: daily?.temperatureMin ?? null,
      condition: daily?.condition ?? "unknown" as WeatherCondition,
      available: Boolean(daily && probability !== null && Number.isFinite(probability) && probability >= 0 && probability <= 100),
    };
  });
  const forecasts: CapturedProviderForecast[] = rows.flatMap((row) => row.available
    ? [{ provider: row.id, probability: row.probability, amountMm: row.amountMm }]
    : []);
  const faultedProviders = comparedSnapshots.map(comparedProviderFault).filter((fault) => fault !== null);
  return { rows, forecasts, faultedProviders };
}
