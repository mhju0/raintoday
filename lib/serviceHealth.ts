import { DEFAULT_FAILURE_RETRY_MS } from "./cache.ts";
import type { AnswerDayBlocks, GradesView } from "./answerView.ts";
import { HOURLY_BLEND_PROVIDER_IDS } from "./performance/hourlyAmount.ts";
import type { HourlyComparison } from "./forecast/hourlyComparison.ts";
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

/** Each hourly source's freshness, as the page's "some services are late" note reads it. */
function hourlySources(comparison: HourlyComparison | undefined): string {
  const sources = Array.isArray(comparison?.sources) ? comparison.sources : [];
  return HOURLY_BLEND_PROVIDER_IDS.map((id) =>
    `${id}=${sources.find((source) => source?.id === id)?.status ?? "absent"}`).join(", ");
}

/**
 * The 3-hour row the page draws: tomorrow's eight blocks must all carry a chance
 * (the 50-hour horizon covers them at any hour), and at least one an amount, so a
 * provider that drops its amounts is noticed.
 */
function inspectAnswerBlocks(days: unknown) {
  const readable = Array.isArray(days) && days.length === 2 && days.every((day) =>
    typeof day === "object" && day !== null && Array.isArray((day as AnswerDayBlocks).blocks) &&
    (day as AnswerDayBlocks).blocks.length === 8);
  if (!readable) return { ok: false, detail: "3-hour blocks unreadable" };
  const tomorrow = (days as AnswerDayBlocks[])[1].blocks;
  const chance = tomorrow.filter((block) => typeof block?.probability === "number").length;
  const amount = tomorrow.filter((block) => typeof block?.amountMm === "number").length;
  return {
    ok: chance === 8 && amount > 0,
    detail: `tomorrow's blocks chance ${chance}/8, amount ${amount}/8`,
  };
}

/**
 * The 성적표. Records that cannot be read fail health, including a ready view whose
 * hourly table is null: that is how a missing read grant on the hourly tables shows.
 */
function inspectGrades(grades: unknown) {
  if (typeof grades !== "object" || grades === null) return { ok: false, detail: "grades absent" };
  const view = grades as Partial<GradesView>;
  if (view.status === "no-station") return { ok: true, detail: "grades no-station" };
  if (view.status !== "ready") return { ok: false, detail: `grades ${String(view.status)}` };
  if (!view.daily) return { ok: false, detail: "grades ready without a daily table" };
  if (!view.hourly) return { ok: false, detail: `grades days ${view.daily.status}, blocks unreadable` };
  return { ok: true, detail: `grades days ${view.daily.status}, blocks ${view.hourly.status}` };
}

function inspectForecast(body: unknown):
  | { ok: true; providerCount: number; probability: number; diagnostics: string }
  | { ok: false; detail: string } {
  if (typeof body !== "object" || body === null) {
    return { ok: false, detail: "response body is not an object" };
  }
  const response = body as {
    influence?: unknown;
    recommendation?: { precipitationProbability?: unknown };
    hourlyComparison?: HourlyComparison;
    blocks?: unknown;
    grades?: unknown;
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

  const blocks = inspectAnswerBlocks(response.blocks);
  const grades = inspectGrades(response.grades);
  const reason = response.evidence?.reason;
  const knownReason = typeof reason === "string" && Object.hasOwn(STATION_EVIDENCE_HEALTH, reason)
    ? reason as LocalForecastEvidence["reason"] : null;
  const evidenceOk = knownReason !== null && STATION_EVIDENCE_HEALTH[knownReason];
  const diagnostics = `${blocks.detail}; hourly sources ${hourlySources(response.hourlyComparison)}; ` +
    `station evidence ${knownReason ?? "unreadable"}; ${grades.detail}`;
  if (failures.length || !usableProbability || !blocks.ok || !grades.ok || !evidenceOk) {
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
    const inspected = inspectForecast(body);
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
