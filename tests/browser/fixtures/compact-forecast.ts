import { readFileSync } from "node:fs";
import { buildHourlyComparison } from "../../../lib/forecast/hourlyComparison.ts";
import { seoulHourlySnapshots } from "./seoul-hourly.ts";

const baseline = JSON.parse(readFileSync(new URL("./rain-forecast.json", import.meta.url), "utf8"));
export const compactCapture = new Date("2026-11-23T13:08:00+09:00");
export const compactPlace = "서울특별시 강남구 역삼동";
export const compactUrl = `/?lat=37.4999&lon=127.0366&name=${encodeURIComponent(compactPlace)}&area=b`;

export function compactForecast(dry: boolean) {
  const hourlyComparison = buildHourlyComparison(seoulHourlySnapshots, compactCapture);
  if (dry) {
    for (const source of hourlyComparison.sources) {
      for (const hour of Object.values(source.hours)) {
        if (typeof hour.chance === "number") hour.chance = 0;
        if (typeof hour.amount === "number") hour.amount = 0;
      }
    }
  }
  return {
    ...baseline,
    locationName: compactPlace,
    today: { ...baseline.today, date: "2026-11-23", ...(dry ? { precipitationAmountMm: 0, precipitationProbability: 0 } : {}) },
    targetDate: "2026-11-24",
    current: { ...baseline.current, observedAt: "2026-11-23T13:05:00+09:00" },
    hourlyComparison,
  };
}
