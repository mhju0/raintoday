import { classifyKmaResponse } from "../providers/kma.ts";
import { readResponseBytes } from "../httpResponse.ts";
import { transportFailure } from "../maintenance.ts";
import { parseAsosHourlyRows, parseAsosRows } from "./asosRows.ts";
import type { HourlyPrecipObservation, ObservationStation, PrecipObservation } from "./types.ts";

const STATION_CATALOG_URL = "https://apihub.kma.go.kr/api/typ01/url/stn_inf.php";
const ASOS_DAILY_URL =
  "https://apis.data.go.kr/1360000/AsosDalyInfoService/getWthrDataList";
const ASOS_HOURLY_URL =
  "https://apis.data.go.kr/1360000/AsosHourlyInfoService/getWthrDataList";
const MAX_STATION_CATALOG_BYTES = 1024 * 1024;
const STATION_CATALOG_ATTEMPTS = 3;
const STATION_CATALOG_RETRY_BASE_MS = 3_000;
const MAX_ASOS_OBSERVATION_BYTES = 256 * 1024;
const ASOS_OBSERVATION_ATTEMPTS = 3;
// Shorter than the catalog's, because this runs once per station rather than once
// per cohort: 97 stations each waiting the catalog's 3s and 6s would add minutes
// to a run whose whole point is to finish inside the cohort's hour.
const ASOS_OBSERVATION_RETRY_BASE_MS = 750;
/** One window is one request, so it is bounded by what a single response can carry. */
export const MAX_OBSERVATION_WINDOW_DAYS = 31;
const MAX_ASOS_WINDOW_BYTES = 1024 * 1024;
/** Hourly rows carry every surface element, so a window stays a few days long. */
export const MAX_HOURLY_WINDOW_DAYS = 3;
const DAY_MS = 86_400_000;

function koreanDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function koreanTimestamp(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}${value("month")}${value("day")}${value("hour")}${value("minute")}`;
}

function serviceKey(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  return value.includes("%") ? decodeURIComponent(value) : value;
}

/** Parse KMA's whitespace-delimited current surface-station catalog. */
export function parseKmaStationCatalog(body: string, at: Date): ObservationStation[] {
  const activeFrom = koreanDate(at);
  return body.split(/\r?\n/).flatMap((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return [];
    const columns = trimmed.split(/\s+/);
    if (columns.length < 11) return [];
    const id = columns[0];
    const longitude = Number(columns[1]);
    const latitude = Number(columns[2]);
    const elevation = Number(columns[4]);
    const name = columns[10];
    if (
      !/^\d+$/.test(id) ||
      !Number.isFinite(longitude) ||
      !Number.isFinite(latitude) ||
      !name ||
      latitude < 32 ||
      latitude > 39.5 ||
      longitude < 124 ||
      longitude > 132
    ) {
      return [];
    }
    return [{
      id,
      name,
      network: "ASOS" as const,
      latitude,
      longitude,
      elevationM: Number.isFinite(elevation) && elevation >= 0 ? elevation : null,
      activeFrom,
      activeTo: null,
    }];
  });
}

export type RetryDelay = (ms: number) => Promise<void>;

const sleep: RetryDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The catalog runs before any station is read, so a single dropped connection used to
 * discard the whole run. Scheduled runners reach apihub only intermittently, so retry a
 * thrown transport error — a connect failure or a timeout. A refusal is the server's
 * actual answer and is never retried.
 *
 * The attempts back off rather than firing back to back: the runner failures this
 * exists for are blips lasting seconds, and three immediate retries all land inside
 * the same one. Backing off is not a guarantee either, which is why the batch can
 * still proceed without a live catalog.
 */
async function fetchCatalog(
  url: string,
  fetchImpl: typeof fetch,
  delay: RetryDelay,
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < STATION_CATALOG_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await delay(STATION_CATALOG_RETRY_BASE_MS * 2 ** (attempt - 1));
    try {
      return await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/**
 * apihub serves the typ01 catalog as EUC-KR, not UTF-8. Decoding it as UTF-8 turns
 * every Korean station name into replacement characters, and those names are shown
 * to the reader, so honour the declared charset and fall back to EUC-KR.
 */
function decodeCatalog(response: Response, bytes: Uint8Array): string {
  const declared = /charset=([\w-]+)/i.exec(response.headers.get("content-type") ?? "")?.[1];
  try {
    return new TextDecoder(declared ?? "euc-kr").decode(bytes);
  } catch {
    return new TextDecoder("euc-kr").decode(bytes);
  }
}

export async function fetchKmaAsosStations(
  at: Date,
  fetchImpl: typeof fetch = fetch,
  delay: RetryDelay = sleep,
): Promise<ObservationStation[]> {
  const key = serviceKey(process.env.KMA_APIHUB_KEY);
  if (!key) throw new Error("KMA_APIHUB_KEY is required for the ASOS station catalog");
  const params = new URLSearchParams({
    inf: "SFC",
    stn: "0",
    tm: koreanTimestamp(at),
    help: "0",
    authKey: key,
  });
  const response = await fetchCatalog(`${STATION_CATALOG_URL}?${params}`, fetchImpl, delay);
  if (!response.ok) throw new Error(`KMA station catalog returned HTTP ${response.status}`);
  const catalog = await readResponseBytes(response, { maxBytes: MAX_STATION_CATALOG_BYTES });
  const stations = parseKmaStationCatalog(decodeCatalog(response, catalog), at);
  if (stations.length === 0) throw new Error("KMA station catalog contained no usable ASOS rows");
  return stations;
}

/**
 * The outcome of one station-day observation read.
 *
 * `absent` and `failed` used to be the same bare `null`, so a refused request was
 * indistinguishable from a station ASOS simply has no row for. A run once stored 10
 * of 97 observations and reported no failures at all, and nothing in the output said
 * why. Only `absent` is a real answer; `failed` is a fault and must be reported.
 */
export type AsosObservationRead =
  | { status: "observed"; observation: PrecipObservation; reason?: undefined }
  | { status: "absent"; observation?: undefined; reason?: undefined }
  | {
      status: "failed";
      observation?: undefined;
      reason: string;
      /** True only when the final internal attempt failed before an HTTP response. */
      retryable?: boolean;
    };

function transportReason(error: unknown): string {
  return transportFailure(error);
}

/** A response body lost to a timeout, an abort or a dropped connection; not one this code refused. */
function isBodyTransportFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "TimeoutError" || error.name === "AbortError" || error instanceof TypeError;
}

export async function fetchAsosObservation(
  stationId: string,
  date: string,
  now: Date,
  fetchImpl: typeof fetch = fetch,
  delay: RetryDelay = sleep,
): Promise<AsosObservationRead> {
  const key = serviceKey(
    process.env.KMA_OBSERVATION_API_KEY ?? process.env.KMA_SHORT_TERM_API_KEY,
  );
  // Reporting this per station is noisy, but an unset key silently scoring every
  // station as unobserved is how a whole pipeline stalls without anyone noticing.
  if (!key) {
    return {
      status: "failed",
      reason: "KMA_OBSERVATION_API_KEY is not configured",
      retryable: false,
    };
  }
  const compactDate = date.replace(/-/g, "");
  const params = new URLSearchParams({
    serviceKey: key,
    dataType: "JSON",
    dataCd: "ASOS",
    dateCd: "DAY",
    startDt: compactDate,
    endDt: compactDate,
    stnIds: stationId,
    numOfRows: "10",
    pageNo: "1",
  });

  let reason = "observation request failed";
  let retryable = false;
  for (let attempt = 0; attempt < ASOS_OBSERVATION_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await delay(ASOS_OBSERVATION_RETRY_BASE_MS * 2 ** (attempt - 1));
    let response: Response;
    try {
      response = await fetchImpl(`${ASOS_DAILY_URL}?${params}`, {
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      reason = transportReason(error);
      retryable = true;
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await readResponseBytes(response, { maxBytes: MAX_ASOS_OBSERVATION_BYTES });
    } catch (error) {
      // The attempt's timeout covers the body. A body cut off in transit is the same
      // transport failure as a request that never connected; an oversized body is
      // not, and still throws as before.
      if (!isBodyTransportFailure(error)) throw error;
      reason = transportReason(error);
      retryable = true;
      continue;
    }
    const classified = classifyKmaResponse(response.status, new TextDecoder().decode(bytes));
    // NODATA is the service answering that the row does not exist. That is a fact
    // about the weather record, not a fault, and must not turn the run red.
    if (classified.class === "empty") return { status: "absent" };
    if (classified.class === "forbidden") {
      // A key the service refuses will be refused again; retrying only spends quota.
      return {
        status: "failed",
        reason: `forbidden — ${classified.detail}`,
        retryable: false,
      };
    }
    if (classified.class !== "ok") {
      reason = `${classified.class} — ${classified.detail}`;
      // An HTTP response proves this runner can reach ASOS. Do not carry a
      // previous transport attempt's eligibility across a terminal API answer.
      retryable = false;
      continue;
    }
    let rows: Map<string, number>;
    try {
      rows = parseAsosRows(classified.json, stationId, date, date);
    } catch (error) {
      return { status: "failed", reason: error instanceof Error ? error.message : "ASOS response is malformed", retryable: false };
    }
    const observedMm = rows.get(date);
    if (observedMm === undefined) return { status: "absent" };
    return {
      status: "observed",
      observation: {
        stationId,
        date,
        observedMm,
        observedAt: now.toISOString(),
        source: "kma-asos",
      },
    };
  }
  return { status: "failed", reason, retryable };
}

function parseIsoDate(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new RangeError(`${value} is not YYYY-MM-DD`);
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed)) throw new RangeError(`${value} is not YYYY-MM-DD`);
  return parsed;
}

/**
 * Bound a window where the request is built, not only where it is orchestrated.
 *
 * One request carries at most `numOfRows` days. An over-long window would come back
 * truncated and perfectly well-formed, and every day past the cut would be reported
 * as a station-day with no row — a read that failed to cover the range, presenting as
 * an absence. That is the one conflation this module exists to prevent, so it must
 * not depend on a caller in another file remembering to check first.
 */
export function assertObservationWindowSpan(startDate: string, endDate: string): number {
  const start = parseIsoDate(startDate);
  const end = parseIsoDate(endDate);
  if (start > end) throw new RangeError("the window ends before it starts — check the order");
  const days = (end - start) / DAY_MS + 1;
  if (days > MAX_OBSERVATION_WINDOW_DAYS) {
    throw new RangeError(
      `a window of ${days} days exceeds the ${MAX_OBSERVATION_WINDOW_DAYS}-day per-request bound`,
    );
  }
  return days;
}

/**
 * The outcome of one station's observation window.
 *
 * A window that could not be read is `failed`, never an empty list. The seed path
 * answers an unusable window with an empty map on purpose — a skipped seed window
 * costs only evidence — but a backfilled observation is benchmark ground truth, and
 * an empty window is indistinguishable from a station-day ASOS has no row for. One
 * would leave a hole that every later read reports as filled.
 */
export type AsosObservationWindowRead =
  | { status: "observed"; observations: PrecipObservation[]; reason?: undefined }
  | { status: "failed"; observations?: undefined; reason: string };

/**
 * Read one station's observed daily precipitation across a past date range.
 *
 * The ASOS daily service accepts a range, so a whole window costs one request rather
 * than one per station-day. Dates missing from the response are simply absent: the
 * request itself succeeded, so the record has no row for them.
 */
export async function fetchAsosObservationWindow(
  stationId: string,
  startDate: string,
  endDate: string,
  now: Date,
  fetchImpl: typeof fetch = fetch,
  delay: RetryDelay = sleep,
): Promise<AsosObservationWindowRead> {
  assertObservationWindowSpan(startDate, endDate);
  const key = serviceKey(
    process.env.KMA_OBSERVATION_API_KEY ?? process.env.KMA_SHORT_TERM_API_KEY,
  );
  if (!key) return { status: "failed", reason: "KMA_OBSERVATION_API_KEY is not configured" };
  const params = new URLSearchParams({
    serviceKey: key,
    dataType: "JSON",
    dataCd: "ASOS",
    dateCd: "DAY",
    startDt: startDate.replace(/-/g, ""),
    endDt: endDate.replace(/-/g, ""),
    stnIds: stationId,
    numOfRows: String(MAX_OBSERVATION_WINDOW_DAYS + 1),
    pageNo: "1",
  });

  let reason = "observation window request failed";
  for (let attempt = 0; attempt < ASOS_OBSERVATION_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await delay(ASOS_OBSERVATION_RETRY_BASE_MS * 2 ** (attempt - 1));
    let response: Response;
    try {
      response = await fetchImpl(`${ASOS_DAILY_URL}?${params}`, {
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      reason = transportReason(error);
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await readResponseBytes(response, { maxBytes: MAX_ASOS_WINDOW_BYTES });
    } catch (error) {
      // The attempt's timeout covers the body. A body cut off in transit is the same
      // transport failure as a request that never connected; an oversized body is
      // not, and still throws as before.
      if (!isBodyTransportFailure(error)) throw error;
      reason = transportReason(error);
      continue;
    }
    const classified = classifyKmaResponse(response.status, new TextDecoder().decode(bytes));
    // NODATA over a whole window is the service answering that it holds no row for
    // any of those days. That is a fact about the record, not a fault.
    if (classified.class === "empty") return { status: "observed", observations: [] };
    if (classified.class === "forbidden") {
      return { status: "failed", reason: `forbidden — ${classified.detail}` };
    }
    if (classified.class !== "ok") {
      reason = `${classified.class} — ${classified.detail}`;
      continue;
    }
    const observedAt = now.toISOString();
    // Validate every returned row before exposing the window. An out-of-range row
    // or a malformed total is a failed read, never partial ground truth.
    let rows: Map<string, number>;
    try {
      rows = parseAsosRows(classified.json, stationId, startDate, endDate);
    } catch (error) {
      return { status: "failed", reason: error instanceof Error ? error.message : "ASOS response is malformed" };
    }
    const observations = Array.from(rows)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, observedMm]) => ({
        stationId,
        date,
        observedMm,
        observedAt,
        source: "kma-asos" as const,
      }));
    return { status: "observed", observations };
  }
  return { status: "failed", reason };
}

export type AsosHourlyRead =
  | { status: "observed"; observations: HourlyPrecipObservation[]; reason?: undefined; retryable?: undefined }
  | {
      status: "failed";
      observations?: undefined;
      reason: string;
      /** True only when the final internal attempt failed before an HTTP response. */
      retryable?: boolean;
    };

/**
 * Read one station's hourly rainfall for whole KMA days, oldest first.
 *
 * The service publishes up to yesterday only and answers anything later with an
 * error, and a KMA day ends with the next date's `00:00` row, so a day is readable
 * two calendar days after it. Days ASOS has no rows for are left out; hours it has
 * no row for stay null inside their day. A refused or malformed read is a fault,
 * never a day of no rain.
 */
export async function fetchAsosHourlyObservations(
  stationId: string,
  startDate: string,
  endDate: string,
  now: Date,
  fetchImpl: typeof fetch = fetch,
  delay: RetryDelay = sleep,
): Promise<AsosHourlyRead> {
  const days = assertObservationWindowSpan(startDate, endDate);
  if (days > MAX_HOURLY_WINDOW_DAYS) {
    throw new RangeError(`an hourly window of ${days} days exceeds ${MAX_HOURLY_WINDOW_DAYS}`);
  }
  const key = serviceKey(process.env.KMA_OBSERVATION_API_KEY ?? process.env.KMA_SHORT_TERM_API_KEY);
  if (!key) {
    return { status: "failed", reason: "KMA_OBSERVATION_API_KEY is not configured", retryable: false };
  }
  const dayAfter = new Date(parseIsoDate(endDate) + DAY_MS).toISOString().slice(0, 10);
  const params = new URLSearchParams({
    serviceKey: key,
    dataType: "JSON",
    dataCd: "ASOS",
    dateCd: "HR",
    startDt: startDate.replace(/-/g, ""),
    startHh: "01",
    endDt: dayAfter.replace(/-/g, ""),
    endHh: "00",
    stnIds: stationId,
    numOfRows: String(days * 24 + 1),
    pageNo: "1",
  });

  let reason = "hourly observation request failed";
  let retryable = false;
  for (let attempt = 0; attempt < ASOS_OBSERVATION_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await delay(ASOS_OBSERVATION_RETRY_BASE_MS * 2 ** (attempt - 1));
    let response: Response;
    try {
      response = await fetchImpl(`${ASOS_HOURLY_URL}?${params}`, {
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      reason = transportReason(error);
      retryable = true;
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await readResponseBytes(response, { maxBytes: MAX_ASOS_WINDOW_BYTES });
    } catch (error) {
      // The attempt's timeout covers the body. A body cut off in transit is the same
      // transport failure as a request that never connected; an oversized body is
      // not, and still throws as before.
      if (!isBodyTransportFailure(error)) throw error;
      reason = transportReason(error);
      retryable = true;
      continue;
    }
    const classified = classifyKmaResponse(response.status, new TextDecoder().decode(bytes));
    if (classified.class === "empty") return { status: "observed", observations: [] };
    if (classified.class === "forbidden") {
      return { status: "failed", reason: `forbidden — ${classified.detail}`, retryable: false };
    }
    if (classified.class !== "ok") {
      reason = `${classified.class} — ${classified.detail}`;
      retryable = false;
      continue;
    }
    let grouped: Map<string, (HourlyPrecipObservation["hours"][number])[]>;
    try {
      grouped = parseAsosHourlyRows(classified.json, stationId, startDate, endDate);
    } catch (error) {
      return {
        status: "failed",
        reason: error instanceof Error ? error.message : "ASOS response is malformed",
        retryable: false,
      };
    }
    const observedAt = now.toISOString();
    const observations = Array.from(grouped)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([date, hours]) => ({ stationId, date, hours, observedAt, source: "kma-asos" as const }));
    return { status: "observed", observations };
  }
  return { status: "failed", reason, retryable };
}
