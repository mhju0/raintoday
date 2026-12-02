import { createForecastLocation } from "../../../lib/location.ts";
import { readLocalForecast } from "../../../lib/localForecast.ts";
import { toLocalForecastView, type LocalForecastView } from "../../../lib/localForecastView.ts";
import { buildRecentPerformanceProfile } from "../../../lib/performance/performance.ts";
import type { ForecastCapture, PrecipObservation, PrecipProviderId } from "../../../lib/performance/types.ts";
import type { DailyForecast, ProviderSnapshot } from "../../../lib/types.ts";
import { seoulCaptureTime, seoulHourlySnapshots } from "./seoul-hourly.ts";

// A fixture for the rain-profile journeys, built through the serving pipeline
// itself: provider snapshots → readLocalForecast → toLocalForecastView. The
// hourly series are the stored Seoul evening capture; the daily values and the
// scored week below are fixture values for the browser checks only.
export const profileUrl = "/?lat=37.5714&lon=126.9658&name=%EC%84%9C%EC%9A%B8&area=h";

const dailyByProvider: Partial<Record<PrecipProviderId, Array<[number | null, number | null]>>> = {
  // [chance, amount] for 11-22 … 11-28; shorter arrays mean a shorter horizon.
  "open-meteo": [[20, 0.1], [70, 6.2], [40, 1.1], [10, 0], [10, 0], [30, 0.4], [60, 3.5]],
  kma: [[30, null], [80, null], [30, null], [20, null]],
  "pirate-weather": [[10, 0], [55, 4.8], [35, 0.9], [5, 0], [10, 0], [20, 0.2], [45, 2.1]],
  "weather-api": [[20, 0.2], [90, 9.4]],
};

const names: Record<string, string> = {
  "open-meteo": "Open-Meteo",
  kma: "기상청 단기예보 (KMA)",
  "pirate-weather": "Pirate Weather",
  "weather-api": "WeatherAPI",
  "visual-crossing": "Visual Crossing",
};

function dateAfter(days: number): string {
  return new Date(Date.parse("2026-11-22T00:00:00Z") + days * 86_400_000).toISOString().slice(0, 10);
}

function snapshots(): ProviderSnapshot[] {
  const hourly = new Map(seoulHourlySnapshots.map((snapshot) => [snapshot.id, snapshot]));
  return (["open-meteo", "kma", "pirate-weather", "weather-api", "visual-crossing"] as const).map((id) => {
    const daily: DailyForecast[] = (dailyByProvider[id] ?? []).map(([chance, amount], index) => ({
      date: dateAfter(index),
      temperatureMax: 9,
      temperatureMin: 1,
      precipitationProbability: chance,
      precipitationAmount: amount,
      condition: (chance ?? 0) >= 50 ? "rain" : "cloudy",
      sunrise: null,
      sunset: null,
    }));
    const base = hourly.get(id);
    return {
      id,
      status: base?.status ?? {
        id, name: names[id], availability: daily.length ? "ok" : "needs-config", message: "", missingEnvVars: [],
        lastUpdated: null, fromCache: false,
      },
      current: null,
      hourly: base?.hourly ?? [],
      daily,
    };
  });
}

/** Seven completed days at station 108, cohort 18, with the chances each provider gave. */
function scoredWeek(variant: "leader" | "tie" | "insufficient") {
  const wet = new Set(["2026-11-17", "2026-11-20"]);
  const captures: ForecastCapture[] = [];
  const observations: PrecipObservation[] = [];
  for (let offset = 7; offset >= 1; offset--) {
    const date = new Date(Date.parse("2026-11-22T00:00:00Z") - offset * 86_400_000).toISOString().slice(0, 10);
    if (variant === "insufficient" && offset > 3) continue;
    const rain = wet.has(date);
    const chances: Partial<Record<PrecipProviderId, number>> = variant === "tie"
      ? { "open-meteo": rain ? 80 : 10, kma: rain ? 80 : 10, "pirate-weather": rain ? 50 : 30 }
      : { "open-meteo": rain ? 60 : 20, kma: rain ? 70 : 30, "pirate-weather": rain ? 90 : 5, "weather-api": rain ? 40 : 10 };
    // Visual Crossing was captured on two days only: listed, never ranked.
    if (offset <= 2) chances["visual-crossing"] = rain ? 100 : 0;
    captures.push({
      stationId: "108", targetDate: date, cohort: "18", capturedAt: `${date}T18:20:00+09:00`,
      providers: Object.entries(chances).map(([provider, probability]) => ({ provider: provider as PrecipProviderId, probability, amountMm: null })),
      frozenBlend: { adaptiveProbability: null, equalProbability: null, influence: {} },
    });
    observations.push({ stationId: "108", date, observedMm: rain ? 6 : 0, observedAt: `${date}T23:59:00+09:00`, source: "kma-asos" });
  }
  return { captures, observations };
}

export async function rainProfileForecast(variant: "leader" | "tie" | "insufficient" | "no-station" = "leader"): Promise<LocalForecastView> {
  const location = createForecastLocation({ name: "서울", latitude: 37.5714, longitude: 126.9658 });
  const response = await readLocalForecast({ location, elevationM: 86 }, {
    now: seoulCaptureTime,
    readForecasts: async () => snapshots(),
    readEvidence: async (_location, _elevation, cohort, now) => {
      if (variant === "no-station") {
        return { status: "unavailable", reason: "no-eligible-station", station: null, profile: null };
      }
      const { captures, observations } = scoredWeek(variant);
      return {
        status: "collecting",
        reason: "insufficient-evidence",
        station: { id: "108", name: "서울", distanceKm: 0.4 },
        profile: buildRecentPerformanceProfile({ stationId: "108", cohort, captures, observations, asOf: now }),
      };
    },
  });
  return toLocalForecastView(response);
}
