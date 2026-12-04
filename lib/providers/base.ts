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

/** One upstream response normalized into every forecast view consumers need. */
export interface NormalizedForecast {
  forecastIssuedAt?: string | null;
  current: CurrentWeather;
  hourly: HourlyForecast[];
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
