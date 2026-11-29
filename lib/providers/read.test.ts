import assert from "node:assert/strict";
import test from "node:test";
import { clearCache } from "../cache.ts";
import { createForecastLocation } from "../location.ts";
import type { CurrentWeather, DailyForecast, HourlyForecast } from "../types.ts";
import { createWeatherProvider, providerFailureCause } from "./read.ts";

const current: CurrentWeather = {
  time: "2026-07-14T00:00:00.000Z",
  temperature: 25,
  apparentTemperature: 26,
  humidity: 60,
  windSpeed: 3,
  windDirection: 180,
  precipitation: 0,
  cloudCover: 20,
  condition: "clear",
};

const hourly: HourlyForecast[] = [
  { time: "2026-07-14T01:00:00.000Z", temperature: 24, precipitationProbability: 0, windSpeed: 2, humidity: 65, condition: "clear" },
];

const daily: DailyForecast[] = [
  { date: "2026-07-14", temperatureMax: 30, temperatureMin: 22, precipitationProbability: 10, condition: "clear", sunrise: null, sunset: null },
];

const messages = {
  ok: "ok",
  stale: "stale",
  needsConfig: "config",
  error: "error",
};

test("createWeatherProvider reads one cached generation with coherent data and status", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-07-14T00:05:00Z") });
  clearCache();
  let calls = 0;
  const provider = createWeatherProvider({
    id: "open-meteo",
    name: "Open-Meteo",
    messages,
    missingConfiguration: () => [],
    ttlMs: 60_000,
    load: async () => {
      calls += 1;
      return { current, hourly, daily };
    },
  });

  const first = await provider.read();
  const second = await provider.read();

  assert.equal(calls, 1);
  assert.equal(first.status.lastUpdated, first.current?.time);
  assert.equal(first.status.fromCache, false);
  assert.equal(first.status.stale, false);
  assert.equal(second.status.lastUpdated, second.current?.time);
  assert.equal(second.status.fromCache, true);
  assert.equal(second.status.stale, false);
  assert.deepEqual(second.daily, daily);
});

test("createWeatherProvider isolates cached generations by forecast location", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-07-14T00:05:00Z") });
  clearCache();
  let calls = 0;
  const provider = createWeatherProvider({
    id: "open-meteo",
    name: "Open-Meteo",
    messages,
    missingConfiguration: () => [],
    ttlMs: 60_000,
    load: async (location) => {
      calls += 1;
      return {
        current: { ...current, temperature: location.latitude },
        hourly,
        daily,
      };
    },
  });
  const seoul = createForecastLocation({ name: "서울", latitude: 37.5665, longitude: 126.978 });
  const busan = createForecastLocation({ name: "부산", latitude: 35.1796, longitude: 129.0756 });

  const firstSeoul = await provider.read(seoul);
  const firstBusan = await provider.read(busan);
  const secondSeoul = await provider.read(seoul);

  assert.equal(calls, 2);
  assert.equal(firstSeoul.current?.temperature, seoul.latitude);
  assert.equal(firstBusan.current?.temperature, busan.latitude);
  assert.equal(secondSeoul.current?.temperature, seoul.latitude);
  assert.equal(secondSeoul.status.fromCache, true);
});

test("createWeatherProvider keeps generation markers coherent across every view in one read", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-07-14T01:05:00Z") });
  clearCache();
  let calls = 0;
  const provider = createWeatherProvider({
    id: "open-meteo",
    name: "Open-Meteo",
    messages,
    missingConfiguration: () => [],
    ttlMs: 0,
    load: async () => {
      calls += 1;
      const date = `2026-07-${13 + calls}`;
      const time = `${date}T0${calls}:00:00.000Z`;
      return {
        current: { ...current, time, temperature: calls },
        hourly: [{ ...hourly[0], time, temperature: calls }],
        daily: [{ ...daily[0], date, temperatureMax: calls }],
      };
    },
  });

  const snapshot = await provider.read();

  assert.equal(snapshot.status.lastUpdated, "2026-07-14T01:00:00.000Z");
  assert.equal(snapshot.current?.time, "2026-07-14T01:00:00.000Z");
  assert.equal(snapshot.current?.temperature, 1);
  assert.equal(snapshot.hourly[0]?.time, "2026-07-14T01:00:00.000Z");
  assert.equal(snapshot.hourly[0]?.temperature, 1);
  assert.equal(snapshot.daily[0]?.date, "2026-07-14");
  assert.equal(snapshot.daily[0]?.temperatureMax, 1);
  assert.equal(calls, 1);
});

test("createWeatherProvider keeps stale fallback status and weather from the same cached generation", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-07-14T00:05:00Z") });
  clearCache();
  let calls = 0;
  const provider = createWeatherProvider({
    id: "open-meteo",
    name: "Open-Meteo",
    messages,
    missingConfiguration: () => [],
    ttlMs: 0,
    load: async () => {
      calls += 1;
      if (calls === 2) throw new Error("upstream unavailable");
      return { current, hourly, daily };
    },
  });

  await provider.read();
  const snapshot = await provider.read();

  assert.equal(calls, 2);
  assert.equal(snapshot.status.availability, "ok");
  assert.equal(snapshot.status.message, "stale");
  assert.equal(snapshot.status.lastUpdated, null);
  assert.equal(snapshot.current, null);
  assert.equal(snapshot.status.fetchedAt, "2026-07-14T00:05:00.000Z");
  assert.equal(snapshot.status.fromCache, true);
  assert.equal(snapshot.status.stale, true);
  assert.deepEqual(snapshot.hourly, hourly);
  assert.deepEqual(snapshot.daily, []);
});

test("createWeatherProvider returns needs-config without loading weather", async () => {
  clearCache();
  let calls = 0;
  let missing = ["WEATHERAPI_KEY"];
  const provider = createWeatherProvider({
    id: "weather-api",
    name: "WeatherAPI",
    messages,
    missingConfiguration: () => missing,
    ttlMs: 60_000,
    load: async () => {
      calls += 1;
      return { current, hourly, daily };
    },
  });

  assert.deepEqual(provider.missingConfiguration(), ["WEATHERAPI_KEY"]);
  assert.equal(calls, 0);
  const snapshot = await provider.read();

  assert.equal(calls, 0);
  assert.deepEqual(snapshot, {
    id: "weather-api",
    status: {
      id: "weather-api",
      name: "WeatherAPI",
      availability: "needs-config",
      message: "config",
      missingEnvVars: ["WEATHERAPI_KEY"],
      lastUpdated: null,
      fromCache: false,
    },
    current: null,
    hourly: [],
    daily: [],
  });
  missing = [];
  assert.deepEqual(provider.missingConfiguration(), [], "configuration is checked at call time");
  assert.equal(calls, 0, "configuration checks never fetch weather");
});

test("createWeatherProvider isolates a loader failure as an empty error snapshot", async () => {
  clearCache();
  const provider = createWeatherProvider({
    id: "pirate-weather",
    name: "Pirate Weather",
    messages,
    missingConfiguration: () => [],
    ttlMs: 60_000,
    load: async () => Promise.reject(new Error("upstream unavailable")),
  });

  const snapshot = await provider.read();

  assert.deepEqual(snapshot, {
    id: "pirate-weather",
    status: {
      id: "pirate-weather",
      name: "Pirate Weather",
      availability: "error",
      message: "error",
      cause: "unclassified Error",
      missingEnvVars: [],
      lastUpdated: null,
      fromCache: false,
    },
    current: null,
    hourly: [],
    daily: [],
  });
});

test("createWeatherProvider exposes only a sanitized provider-specific failure message", async () => {
  clearCache();
  const provider = createWeatherProvider({
    id: "kma",
    name: "KMA",
    messages,
    missingConfiguration: () => [],
    ttlMs: 60_000,
    load: async () => Promise.reject(new Error("serviceKey=SECRET")),
    failureMessage: () => "authorization failed",
  });

  const snapshot = await provider.read();

  assert.equal(snapshot.status.message, "authorization failed");
  assert.ok(!JSON.stringify(snapshot).includes("SECRET"));
});

test("createWeatherProvider falls back to the generic error when failure classification throws", async () => {
  clearCache();
  const provider = createWeatherProvider({
    id: "kma",
    name: "KMA",
    messages,
    missingConfiguration: () => [],
    ttlMs: 60_000,
    load: async () => Promise.reject(new Error("serviceKey=SECRET")),
    failureMessage: () => {
      throw new Error("classifier failed");
    },
  });

  const snapshot = await provider.read();

  assert.deepEqual(snapshot, {
    id: "kma",
    status: {
      id: "kma",
      name: "KMA",
      availability: "error",
      message: "error",
      cause: "unclassified Error",
      missingEnvVars: [],
      lastUpdated: null,
      fromCache: false,
    },
    current: null,
    hourly: [],
    daily: [],
  });
});

test("createWeatherProvider preserves distinct adapter and status display names", async () => {
  clearCache();
  const provider = createWeatherProvider({
    id: "kma",
    name: "기상청 (KMA)",
    statusName: "기상청 단기예보 (KMA)",
    messages,
    missingConfiguration: () => ["KMA_SHORT_TERM_API_KEY"],
    ttlMs: 60_000,
    load: async () => ({ current, hourly, daily }),
  });

  const snapshot = await provider.read();

  assert.equal(provider.name, "기상청 (KMA)");
  assert.equal(snapshot.status.name, "기상청 단기예보 (KMA)");
});

test("providerFailureCause names timeouts, network codes, HTTP statuses and data.go.kr codes", () => {
  const timeout = new DOMException("The operation was aborted due to timeout", "TimeoutError");
  const reset = new TypeError("fetch failed", {
    cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
  });
  const connectTimeout = new TypeError("fetch failed", {
    cause: Object.assign(new Error("Connect Timeout Error"), { code: "UND_ERR_CONNECT_TIMEOUT" }),
  });
  const refused = new TypeError("fetch failed", {
    cause: new AggregateError([Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })]),
  });

  assert.equal(providerFailureCause(timeout), "timeout");
  assert.equal(providerFailureCause(reset), "network ECONNRESET");
  assert.equal(providerFailureCause(connectTimeout), "timeout UND_ERR_CONNECT_TIMEOUT");
  assert.equal(providerFailureCause(refused), "network ECONNREFUSED");
  assert.equal(providerFailureCause(new Error("KMA short-term getVilageFcst: HTTP 503 non-JSON")), "HTTP 503");
  assert.equal(providerFailureCause(new Error("KMA short-term getUltraSrtNcst: resultCode 99")), "resultCode 99");
  assert.equal(providerFailureCause(new Error("KMA short-term getVilageFcst: non-JSON response")), "non-JSON response");
  assert.equal(providerFailureCause(new Error("WeatherAPI 401 — invalid or expired API key")), "HTTP 401");
  assert.equal(providerFailureCause(new Error("Open-Meteo HTTP 502")), "HTTP 502");
  assert.equal(providerFailureCause(new Error("response body too large")), "response body too large");
  assert.equal(providerFailureCause("not an error"), "unclassified unknown");
});

test("providerFailureCause never echoes error text that could hold a key", () => {
  const leaky = new Error("GET https://api.example/v1?key=SECRET123&q=seoul failed", {
    cause: new Error("serviceKey=SECRET123"),
  });
  const cause = providerFailureCause(leaky);

  assert.equal(cause, "unclassified Error");
  assert.ok(!cause.includes("SECRET123"));
});

test("createWeatherProvider records the key-free cause of a failed read", async () => {
  clearCache();
  const provider = createWeatherProvider({
    id: "kma",
    name: "KMA",
    messages,
    missingConfiguration: () => [],
    ttlMs: 60_000,
    load: async () => Promise.reject(new TypeError("fetch failed", {
      cause: Object.assign(new Error("read ECONNRESET serviceKey=SECRET"), { code: "ECONNRESET" }),
    })),
  });

  const snapshot = await provider.read();

  assert.equal(snapshot.status.message, "error");
  assert.equal(snapshot.status.cause, "network ECONNRESET");
  assert.ok(!JSON.stringify(snapshot).includes("SECRET"));
});

test("a failed refresh crossing the fallback deadline exposes no expired weather and retains cooldown", async (t) => {
  clearCache();
  t.mock.timers.enable({ apis: ["Date"], now: new Date(current.time) });
  let calls = 0;
  const provider = createWeatherProvider({
    id: "open-meteo", name: "Open-Meteo", messages,
    missingConfiguration: () => [],
    ttlMs: 300_000,
    load: async () => {
      if (++calls === 2) {
        t.mock.timers.tick(1);
        throw new Error("offline");
      }
      return { current, hourly, daily };
    },
  });
  await provider.read();
  t.mock.timers.tick(599_999);
  const expired = await provider.read();
  assert.equal(expired.status.availability, "error");
  assert.equal(expired.status.cause, "expired forecast cache");
  assert.equal(expired.current, null);
  assert.deepEqual(expired.daily, []);
  assert.deepEqual(expired.hourly, []);
  assert.equal((await provider.read()).status.cause, "expired forecast cache");
  assert.equal(calls, 2);
  t.mock.timers.tick(30_000);
  assert.equal((await provider.read()).status.availability, "ok");
  assert.equal(calls, 3);
});

test("a fresh forecast can carry an expired observation without losing its forecast data", async (t) => {
  clearCache();
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-07-14T02:00:00Z") });
  const provider = createWeatherProvider({
    id: "open-meteo", name: "Open-Meteo", messages,
    missingConfiguration: () => [], ttlMs: 300_000,
    load: async () => ({ current, hourly, daily }),
  });
  const result = await provider.read();
  assert.equal(result.current, null);
  assert.deepEqual(result.daily, daily);
  assert.deepEqual(result.hourly, hourly);
  assert.equal(result.status.availability, "ok");
});
