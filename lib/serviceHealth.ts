import { DEFAULT_FAILURE_RETRY_MS } from "./cache.ts";
import { HOURLY_ALIGNMENT, hourlyRibbon, type HourlyComparison } from "./forecast/hourlyComparison.ts";
import type { LocalForecastEvidence } from "./localForecast.ts";

export const EXPECTED_FORECAST_PROVIDER_IDS = [
  "open-meteo",
  "kma",
  "pirate-weather",
  "weather-api",
  "visual-crossing",
] as const;

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_REQUESTS = 3;
const TRANSPORT_RETRY_GAP_MS = 5_000;
const SEMANTIC_CONFIRMATION_GAP_MS = DEFAULT_FAILURE_RETRY_MS + 1_000;

type FetchImplementation = (input: string, init?: RequestInit) => Promise<Response>;

interface ForecastCheckDependencies {
  fetchImpl?: FetchImplementation;
  delay?: (ms: number) => Promise<void>;
  requestTimeoutMs?: number;
  requestInit?: RequestInit;
  now?: () => number;
  onIncomplete?: (detail: string, attempt: number) => void;
}

function transportFailure(error: unknown): string {
  return error instanceof DOMException && error.name === "TimeoutError"
    ? "request timed out"
    : "request failed";
}

export type ForecastCheckResult =
  | {
      ok: true;
      attempts: number;
      providerCount: number;
      probability: number;
      diagnostics: string;
      recovered: boolean;
      firstFailure: string | null;
    }
  | {
      ok: false;
      attempts: number;
      detail: string;
      firstFailure: string | null;
    };

const STATION_EVIDENCE_HEALTH = {
  "eligible-station": true,
  "insufficient-evidence": true,
  "benchmark-insufficient": true,
  "benchmark-regression": true,
  "seed-evidence": true,
  "no-eligible-station": true,
  "database-not-configured": false,
  "database-unavailable": false,
} satisfies Record<LocalForecastEvidence["reason"], boolean>;

function inspectHourlyCoverage(comparison: HourlyComparison | undefined, at: number) {
  if (!Array.isArray(comparison?.dates) || comparison.dates.length !== 2 ||
      !comparison.dates.every((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)) ||
      !Array.isArray(comparison.sources) || comparison.sources.some((source) =>
        !source || !Object.hasOwn(HOURLY_ALIGNMENT, source.id) || !source.hours ||
        !["fresh", "stale", "unavailable"].includes(source.status)) ||
      new Set(comparison.sources.map((source) => source.id)).size !== comparison.sources.length) {
    return { ok: false, detail: "hourly coverage unreadable" };
  }
  const blocks = hourlyRibbon(comparison, at);
  const completeHours = blocks.reduce((total, block) => total + block.completeHours, 0);
  const chanceHours = blocks.reduce((total, block) => total + block.chanceHours, 0);
  const fullBlocks = blocks.filter((block) => block.completeHours === 3);
  const amountBlocks = fullBlocks.filter((block) => block.sum !== null).length;
  const sources = Object.keys(HOURLY_ALIGNMENT).map((id) =>
    `${id}=${comparison.sources.find((source) => source.id === id)?.status ?? "absent"}`);
  return {
    ok: chanceHours > 0 && amountBlocks > 0,
    detail: `hourly chance ${chanceHours}/${completeHours} hours; hourly amount ${amountBlocks}/${fullBlocks.length} blocks; hourly sources ${sources.join(", ")}`,
  };
}

function inspectForecast(body: unknown, at: number):
  | { ok: true; providerCount: number; probability: number; diagnostics: string }
  | { ok: false; detail: string } {
  if (typeof body !== "object" || body === null) {
    return { ok: false, detail: "response body is not an object" };
  }
  const response = body as {
    influence?: unknown;
    recommendation?: { precipitationProbability?: unknown };
    hourlyComparison?: HourlyComparison;
    evidence?: { reason?: unknown };
  };
  const ids = Array.isArray(response.influence)
    ? response.influence.flatMap((provider) =>
        typeof provider === "object" && provider !== null &&
          typeof (provider as { id?: unknown }).id === "string"
          ? [(provider as { id: string }).id]
          : [],
      )
    : [];
  const uniqueIds = new Set(ids);
  const missing = EXPECTED_FORECAST_PROVIDER_IDS.filter((id) => !uniqueIds.has(id));
  const failures: string[] = [];
  const providerCount = EXPECTED_FORECAST_PROVIDER_IDS.length - missing.length;
  if (missing.length > 0) {
    failures.push(`${providerCount}/${EXPECTED_FORECAST_PROVIDER_IDS.length} expected providers; missing ${missing.join(", ")}`);
  }

  const probability = response.recommendation?.precipitationProbability;
  const usableProbability = typeof probability === "number" && Number.isFinite(probability) &&
    probability >= 0 && probability <= 100;
  if (!usableProbability) failures.push(`probability not usable: ${String(probability)}`);

  const hourly = inspectHourlyCoverage(response.hourlyComparison, at);
  const reason = response.evidence?.reason;
  const knownReason = typeof reason === "string" && Object.hasOwn(STATION_EVIDENCE_HEALTH, reason)
    ? reason as LocalForecastEvidence["reason"] : null;
  const evidenceOk = knownReason !== null && STATION_EVIDENCE_HEALTH[knownReason];
  const diagnostics = `${hourly.detail}; station evidence ${knownReason ?? "unreadable"}`;
  if (failures.length || !usableProbability || !hourly.ok || !evidenceOk) {
    return { ok: false, detail: [...failures, diagnostics].join("; ") };
  }
  return { ok: true, providerCount, probability, diagnostics };
}

/**
 * Confirms one semantically incomplete HTTP 200 after the provider failure
 * cache can retry. Transport retries share the same three-request ceiling.
 */
export async function checkForecastResponse(
  url: string,
  dependencies: ForecastCheckDependencies = {},
): Promise<ForecastCheckResult> {
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const delay = dependencies.delay ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const requestTimeoutMs = dependencies.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  let firstFailure: string | null = null;

  for (let attempt = 1; attempt <= MAX_REQUESTS; attempt += 1) {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...dependencies.requestInit,
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
    } catch (error) {
      const detail = transportFailure(error);
      if (attempt === MAX_REQUESTS) return { ok: false, attempts: attempt, detail, firstFailure };
      await delay(TRANSPORT_RETRY_GAP_MS);
      continue;
    }

    if (!response.ok) {
      const detail = `HTTP ${response.status}`;
      await response.body?.cancel();
      if ((response.status < 500 && response.status !== 429) || attempt === MAX_REQUESTS) {
        return { ok: false, attempts: attempt, detail, firstFailure };
      }
      await delay(TRANSPORT_RETRY_GAP_MS);
      continue;
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      const detail = "response body is not valid JSON";
      if (attempt === MAX_REQUESTS) return { ok: false, attempts: attempt, detail, firstFailure };
      await delay(TRANSPORT_RETRY_GAP_MS);
      continue;
    }
    const inspected = inspectForecast(body, (dependencies.now ?? Date.now)());
    if (inspected.ok) {
      return {
        ok: true,
        attempts: attempt,
        providerCount: inspected.providerCount,
        probability: inspected.probability,
        diagnostics: inspected.diagnostics,
        recovered: firstFailure !== null,
        firstFailure,
      };
    }

    if (firstFailure !== null || attempt === MAX_REQUESTS) {
      return { ok: false, attempts: attempt, detail: inspected.detail, firstFailure };
    }
    firstFailure = inspected.detail;
    dependencies.onIncomplete?.(inspected.detail, attempt);
    await delay(SEMANTIC_CONFIRMATION_GAP_MS);
  }

  return { ok: false, attempts: MAX_REQUESTS, detail: "forecast check exhausted", firstFailure };
}
