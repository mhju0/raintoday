import type { WeatherCondition } from "./types";

/** WMO weather interpretation codes (used by Open-Meteo). */
export function conditionFromWmoCode(code: number): WeatherCondition {
  if (code === 0) return "clear";
  if (code === 1 || code === 2) return "partly-cloudy";
  if (code === 3) return "overcast";
  if (code === 45 || code === 48) return "fog";
  if (code >= 51 && code <= 57) return "drizzle";
  if (code === 65 || code === 82) return "heavy-rain";
  if ((code >= 61 && code <= 64) || code === 80 || code === 81) return "rain";
  if (code === 66 || code === 67) return "sleet";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code >= 95) return "thunderstorm";
  return "unknown";
}
