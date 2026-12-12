import { HOURLY_BLEND_PROVIDER_IDS } from "../performance/hourlyAmount.ts";
import type { ProviderSnapshot } from "../types.ts";

const HOUR_MS = 3_600_000;
const KST_OFFSET = 9 * HOUR_MS;

export type HourlyProviderId = typeof HOURLY_BLEND_PROVIDER_IDS[number];
type Amount = number | { lowMm: number; highMm: number | null } | "invalid" | null;
type Chance = number | "invalid" | null;

interface HourlyReading {
  chance: Chance;
  amount: Amount;
}

export interface HourlyProviderSeries {
  id: HourlyProviderId;
  name: string;
  status: "fresh" | "stale" | "unavailable";
  fetchedAt?: string;
  forecastIssuedAt?: string | null;
  hours: Record<number, HourlyReading>;
}

export interface HourlyComparison {
  dates: [string, string];
  asOf: number;
  sources: HourlyProviderSeries[];
}

export function kstStamp(at: number): string {
  return new Date(at + KST_OFFSET).toISOString().slice(0, 16);
}

function validNumber(value: number | null | undefined, max = Infinity): Chance {
  if (value == null) return null;
  return Number.isFinite(value) && value >= 0 && value <= max ? value : "invalid";
}

function isHourlyProvider(id: string): id is HourlyProviderId {
  return HOURLY_BLEND_PROVIDER_IDS.some((provider) => provider === id);
}

export function buildHourlyComparison(snapshots: readonly ProviderSnapshot[], now: Date): HourlyComparison {
  const asOf = now.getTime();
  const dates: HourlyComparison["dates"] = [
    kstStamp(asOf).slice(0, 10),
    kstStamp(asOf + 24 * HOUR_MS).slice(0, 10),
  ];
  const dayStart = Date.parse(`${dates[0]}T00:00:00+09:00`);
  const sources = snapshots.flatMap((snapshot): HourlyProviderSeries[] => {
    if (!isHourlyProvider(snapshot.id)) return [];
    const hours: HourlyProviderSeries["hours"] = {};
    for (const hour of snapshot.hourly) {
      const stamp = Date.parse(hour.time);
      if (!Number.isFinite(stamp) || stamp % HOUR_MS !== 0 || stamp < dayStart || stamp > dayStart + 48 * HOUR_MS) continue;
      const chance = validNumber(hour.precipitationProbability, 100);
      const range = hour.precipitationAmountRange;
      const amount = range
        ? Number.isFinite(range.lowMm) && range.lowMm >= 0 &&
          (range.highMm === null || (Number.isFinite(range.highMm) && range.highMm > range.lowMm))
          ? range : "invalid"
        : validNumber(hour.precipitationAmountUnrounded ?? hour.precipitationAmount);
      // Conflicting duplicate timestamps cannot be attributed to an exact hour.
      hours[stamp] = hours[stamp] ? { chance: "invalid", amount: "invalid" } : { chance, amount };
    }
    return [{
      id: snapshot.id,
      name: snapshot.status.name,
      status: snapshot.status.availability !== "ok" ? "unavailable" : snapshot.status.stale ? "stale" : "fresh",
      ...(snapshot.status.fetchedAt ? { fetchedAt: snapshot.status.fetchedAt } : {}),
      ...(snapshot.forecastIssuedAt !== undefined ? { forecastIssuedAt: snapshot.forecastIssuedAt } : {}),
      hours,
    }];
  });
  return { dates, asOf, sources };
}
