import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkForecastResponse,
  EXPECTED_FORECAST_PROVIDER_IDS,
} from "./serviceHealth.ts";

const now = new Date("2026-11-28T23:20:00+09:00");
const hours = Object.fromEntries(Array.from({ length: 26 }, (_, i) => [
  Date.parse("2026-11-29T00:00:00+09:00") + i * 3_600_000, { chance: 0, amount: 0 },
]));
type Block = { probability: number | null; amountMm: number | null };
const day = (date: string, block: (index: number) => Block) => ({
  date,
  blocks: Array.from({ length: 8 }, (_, index) => ({
    date, startHour: index * 3, members: [], past: false, current: false, ...block(index),
  })),
});
const fullBlocks = [
  day("2026-11-28", () => ({ probability: 10, amountMm: 0 })),
  day("2026-11-29", (index) => ({ probability: 20 + index, amountMm: index === 0 ? null : 0.4 })),
];
const table = (unit: "day" | "block") => ({ unit, status: "ranked", matchedDays: 27, units: 27, wetUnits: 5, rows: [] });
const readyGrades = {
  status: "ready", stationName: "서울", asOf: "2026-11-27", windowDays: 30, minimumMatchedDays: 16, minimumWetDays: 3,
  daily: table("day"), hourly: table("block"), leader: { id: "weather-api", name: "WeatherAPI" }, recentDays: [],
};
const fullForecast = {
  influence: EXPECTED_FORECAST_PROVIDER_IDS.map((id) => ({ id })),
  recommendation: { precipitationProbability: 42 },
  hourlyComparison: {
    dates: ["2026-11-28", "2026-11-29"],
    asOf: +now,
    sources: ["open-meteo", "kma", "visual-crossing", "weather-api"].map((id) => ({ id, status: "fresh", hours })),
  },
  blocks: fullBlocks,
  grades: readyGrades,
  evidence: { reason: "benchmark-regression" },
};

test("a complete forecast passes on the first request", async () => {
  let calls = 0;
  const delays: number[] = [];
  const result = await checkForecastResponse("https://example.test/forecast", {
    fetchImpl: async () => {
      calls += 1;
      return Response.json(fullForecast);
    },
    delay: async (ms) => { delays.push(ms); },
  });

  assert.equal(calls, 1);
  assert.deepEqual(delays, []);
  assert.deepEqual(result, {
    ok: true,
    attempts: 1,
    providerCount: 5,
    probability: 42,
    diagnostics: "tomorrow's blocks chance 8/8, amount 7/8; hourly sources open-meteo=fresh, kma=fresh, weather-api=fresh, visual-crossing=fresh; station evidence benchmark-regression; grades days ranked, blocks ranked",
    recovered: false,
    firstFailure: null,
  });
});

test("an incomplete 200 is confirmed once after the provider failure cooldown", async () => {
  let calls = 0;
  const delays: number[] = [];
  const result = await checkForecastResponse("https://example.test/forecast", {
    fetchImpl: async () => Response.json(calls++ === 0
      ? { ...fullForecast, influence: fullForecast.influence.slice(0, 4) }
      : fullForecast),
    delay: async (ms) => { delays.push(ms); },
  });

  assert.equal(calls, 2);
  assert.deepEqual(delays, [31_000]);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.recovered, true);
    assert.match(result.firstFailure ?? "", /missing visual-crossing/);
  }
});

test("duplicate provider ids cannot make a partial response pass", async () => {
  let calls = 0;
  const duplicate = {
    ...fullForecast,
    influence: [
      ...fullForecast.influence.slice(0, 4),
      { id: "open-meteo" },
    ],
  };
  const result = await checkForecastResponse("https://example.test/forecast", {
    fetchImpl: async () => {
      calls += 1;
      return Response.json(duplicate);
    },
    delay: async () => {},
  });

  assert.equal(calls, 2);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.detail, /missing visual-crossing/);
});

test("an absent recommendation probability cannot pass", async () => {
  let calls = 0;
  const result = await checkForecastResponse("https://example.test/forecast", {
    fetchImpl: async () => {
      calls += 1;
      return Response.json({ influence: fullForecast.influence, recommendation: {} });
    },
    delay: async () => {},
  });

  assert.equal(calls, 2);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.detail, /probability not usable/);
});

test("retryable HTTP failures cancel their bodies and do not expose fetch errors", async () => {
  let cancelled = false;
  let calls = 0;
  const result = await checkForecastResponse("https://example.test/forecast", {
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(new ReadableStream({
          cancel() { cancelled = true; },
        }), { status: 503 });
      }
      throw new Error("secret-bearing diagnostic");
    },
    delay: async () => {},
  });

  assert.equal(calls, 3);
  assert.equal(cancelled, true);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.detail, "request failed");
    assert.doesNotMatch(JSON.stringify(result), /secret-bearing/);
  }
});

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

async function runHealthScript(mode: "recover" | "persistent") {
  const preload = `
    Date.now = () => ${+now};
    const fullForecast = ${JSON.stringify(fullForecast)};
    const ids = ["open-meteo", "kma", "pirate-weather", "weather-api", "visual-crossing"];
    let forecastCalls = 0;
    globalThis.setTimeout = (callback) => { queueMicrotask(callback); return 1; };
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/local-forecast")) {
        forecastCalls += 1;
        const complete = process.env.HEALTH_FIXTURE_MODE === "recover" && forecastCalls === 2;
        return Response.json({
          ...fullForecast,
          influence: (complete ? ids : ids.slice(0, 4)).map((id) => ({ id })),
          recommendation: { precipitationProbability: 42 },
        });
      }
      if (url.includes("/api/locations/search")) return Response.json({ results: [{}] });
      if (url.startsWith("https://api.pirateweather.net/forecast/")) {
        return new Response("{}", { status: 200, headers: {
          "ratelimit-remaining": "10000",
          "ratelimit-reset": "0",
          "ratelimit-limit": "10000",
        }});
      }
      return new Response("ok", { status: 200 });
    };
  `;
  const importUrl = `data:text/javascript;base64,${Buffer.from(preload).toString("base64")}`;
  const child = spawn(process.execPath, ["--import", importUrl, "scripts/service-health.ts"], {
    cwd: repositoryRoot,
    env: {
      ...process.env,
      HEALTH_FIXTURE_MODE: mode,
      PIRATE_WEATHER_API_KEY: "fixture-key",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const exitCode = await new Promise<number | null>((resolve) => child.once("close", resolve));
  return { exitCode, stdout, stderr };
}

test("the service-health script logs and recovers a transient partial forecast", async () => {
  const result = await runHealthScript("recover");
  assert.equal(result.exitCode, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /forecast attempt 1 incomplete.*missing visual-crossing/);
  assert.match(result.stdout, /forecast.*recovered on attempt 2/);
  assert.match(result.stdout, /5\/5 checks passed/);
});

test("the service-health script fails after one confirmation stays partial", async () => {
  const result = await runHealthScript("persistent");
  assert.equal(result.exitCode, 1, result.stderr || result.stdout);
  assert.match(result.stdout, /forecast attempt 1 incomplete.*missing visual-crossing/);
  assert.match(result.stdout, /FAIL  forecast.*missing visual-crossing/);
  assert.match(result.stdout, /failing: forecast/);
});

test("a daily success with an empty 3-hour row or no working evidence fails health", async () => {
  const result = await checkForecastResponse("https://example.test/forecast", {
    fetchImpl: async () => Response.json({
      ...fullForecast,
      evidence: { reason: "database-unavailable" },
      blocks: [fullBlocks[0], day("2026-11-29", (index) => ({ probability: index < 5 ? 30 : null, amountMm: null }))],
    }),
    delay: async () => {},
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.detail, /tomorrow's blocks chance 5\/8, amount 0\/8/);
    assert.match(result.detail, /station evidence database-unavailable/);
    assert.equal(result.attempts, 2);
  }
});

test("missing block amounts with intentional station absence can recover", async () => {
  let calls = 0;
  const result = await checkForecastResponse("https://example.test/forecast", {
    fetchImpl: async () => Response.json({
      ...fullForecast,
      evidence: { reason: "no-eligible-station" },
      grades: { ...readyGrades, status: "no-station", daily: null, hourly: null, leader: null },
      blocks: calls++ === 0 ? [fullBlocks[0], day("2026-11-29", () => ({ probability: 20, amountMm: null }))] : fullBlocks,
    }),
    delay: async () => {},
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.recovered, true);
    assert.match(result.firstFailure ?? "", /tomorrow's blocks chance 8\/8, amount 0\/8/);
    assert.match(result.diagnostics, /station evidence no-eligible-station; grades no-station/);
  }
});

test("a 성적표 that cannot read its records fails health, the hourly tables included", async () => {
  const cases: [unknown, RegExp][] = [
    [{ ...readyGrades, hourly: null }, /grades days ranked, blocks unreadable/],
    [{ ...readyGrades, status: "unavailable", daily: null, hourly: null }, /grades unavailable/],
    [null, /grades absent/],
    [{ ...readyGrades, blocks: undefined, hourly: table("block"), daily: null }, /grades ready without a daily table/],
  ];
  for (const [grades, pattern] of cases) {
    const result = await checkForecastResponse("https://example.test/forecast", {
      fetchImpl: async () => Response.json({ ...fullForecast, grades }),
      delay: async () => {},
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.detail, pattern);
  }
  const unreadableBlocks = await checkForecastResponse("https://example.test/forecast", {
    fetchImpl: async () => Response.json({ ...fullForecast, blocks: [fullBlocks[0]] }),
    delay: async () => {},
  });
  assert.equal(unreadableBlocks.ok, false);
  if (!unreadableBlocks.ok) assert.match(unreadableBlocks.detail, /3-hour blocks unreadable/);
});
