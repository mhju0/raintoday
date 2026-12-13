import type {
  CurrentWeather,
  DailyForecast,
  HourlyForecast,
  ProviderSnapshot,
  WeatherProviderStatus,
} from "../types.ts";
import type { ForecastLocation } from "../location.ts";

/**
 * Hours of hourly series an adapter keeps, counted from the current hour. The page
 * shows every 3-hour block of today and tomorrow, and tomorrow's last block reads the
 * hour-ending stamp at 00:00 the day after: up to 49 hours ahead at 00:xx KST.
 */
export const HOURLY_HORIZON_HOURS = 50;

// KST is UTC+9, so fixed three-hour boundaries coincide with UTC multiples.
// Keep the original forward series for captures, current conditions and the API.
export function forecastHours<T>(
  rows: T[], now: number, timestamp: (row: T) => number, normalize: (row: T, index: number) => HourlyForecast,
) {
  const block = 3 * 3_600_000;
  const start = Math.floor(now / block) * block;
  const cutoff = now - 30 * 60_000;
  const hourly: HourlyForecast[] = [];
  const elapsedBlockHours: HourlyForecast[] = [];
  for (const [index, row] of rows.entries()) {
    const at = timestamp(row);
    if (at >= cutoff) {
      hourly.push(normalize(row, index));
      if (hourly.length === HOURLY_HORIZON_HOURS) break;
    } else if (at > start) {
      elapsedBlockHours.push({ ...normalize(row, index), precipitationProbability: null });
    }
  }
  return { hourly, elapsedBlockHours };
}

/** One upstream response normalized into every forecast view consumers need. */
export interface NormalizedForecast {
  forecastIssuedAt?: string | null;
  /** Null when the source answered with a forecast but no current observation. */
  current: CurrentWeather | null;
  hourly: HourlyForecast[];
  /** Earlier hour-ending amounts in this response, for the current block only. */
  elapsedBlockHours?: HourlyForecast[];
  daily: DailyForecast[];
}

/**
 * Contract every weather source must implement.
 *
 * Providers created by lib/providers/read.ts cache one upstream load per window
 * and isolate failures as non-ok snapshots. Consumers receive every normalized
 * view and the status describing that same cached generation in one read.
 */
export interface WeatherProvider {
  readonly id: WeatherProviderStatus["id"];
  /** Korean display name */
  readonly name: string;
  /** Missing variable names, without fetching weather or exposing credential values. */
  missingConfiguration(): string[];
  read(location?: ForecastLocation): Promise<ProviderSnapshot>;
}
