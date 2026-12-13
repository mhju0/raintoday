import { readResponseBytes } from "../httpResponse.ts";
import { kmaGridCacheKey, type ForecastLocation } from "../location.ts";
import { CACHE_TTL_MS } from "../providerCache.ts";
import type {
  CurrentWeather,
  DailyForecast,
} from "../types";
import { amountFromKmaPcp, amountRangeFromKmaPcp, conditionFromKma } from "./kma-mapping.ts";
import { forecastHours, type NormalizedForecast } from "./base.ts";
import { createWeatherProvider } from "./read.ts";

/**
 * 기상청 (Korea Meteorological Administration) — optional provider.
 *
 * Uses the official 단기예보 조회서비스 (VilageFcstInfoService_2.0) from 공공데이터포털
 * (data.go.kr), a free 활용신청:
 *
 *  - KMA_SHORT_TERM_API_KEY → VilageFcstInfoService_2.0 (단기예보 조회서비스)
 *      · getUltraSrtNcst (초단기실황): live obs → current
 *      · getVilageFcst   (단기예보):   3-day → hourly + daily
 *
 * There was a second, independent service here — WthrWrnInfoService (기상특보), with
 * its own 활용신청 and its own key. Its only consumer was the retired cinematic
 * scene, so it was removed with it; nothing served ever displayed a warning.
 *
 * Both the "Encoding" and "Decoding" key formats work; the key is used
 * server-side only and is never logged, serialized, or returned to the client.
 * A missing key disables only the KMA enrichment — Open-Meteo is the zero-key
 * fallback, so the forecast still answers.
 */

const API_BASE = "https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0";
const KMA_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;

/**
 * data.go.kr issues both URL-encoded ("Encoding") and plain ("Decoding") keys;
 * normalize to plain so URLSearchParams encodes it exactly once (no double
 * encoding). Never logs or returns the value.
 */
function normalizeServiceKey(raw: string | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  return v.includes("%") ? decodeURIComponent(v) : v;
}

/** Short-term forecast service key (VilageFcstInfoService_2.0) — obs/forecast only. */
function shortTermServiceKey(): string | null {
  return normalizeServiceKey(process.env.KMA_SHORT_TERM_API_KEY);
}

/**
 * Classification of a data.go.kr response that NEVER receives the API key, so it
 * is safe by construction — it inspects only HTTP status and the response body
 * (XML/JSON/plain-text error pages). Lets status/diagnostics distinguish an
 * empty-but-successful answer from a real authorization failure, a rate limit,
 * or a malformed request, instead of swallowing everything into "[]".
 */
export type KmaResultClass = "ok" | "empty" | "forbidden" | "rate-limited" | "error";

export interface KmaClassification {
  class: KmaResultClass;
  /** Short, key-free human detail for diagnostics/logs. */
  detail: string;
  /** Parsed JSON body when the response was valid JSON; undefined otherwise. */
  json?: KmaJsonResponse;
}

interface KmaJsonResponse {
  response: {
    header: { resultCode: string; resultMsg?: string };
    body?: { totalCount?: number | string; items?: { item?: unknown[] } };
  };
}

/** data.go.kr returnReasonCode / resultCode → our class. Key-free. */
function codeToClass(code: string): KmaResultClass {
  switch (code) {
    case "00":
      return "ok";
    case "03": // NODATA — a real success that simply has no rows
      return "empty";
    case "22": // LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS
      return "rate-limited";
    case "30": // SERVICE_KEY_IS_NOT_REGISTERED
    case "31": // DEADLINE_HAS_EXPIRED
    case "32": // UNREGISTERED_IP
      return "forbidden";
    default:
      return "error";
  }
}

/**
 * Classify a data.go.kr response from its HTTP status and raw body text. The key
 * is NOT a parameter, so it can never be leaked through this path.
 */
export function classifyKmaResponse(httpStatus: number, body: string): KmaClassification {
  const trimmed = body.trimStart();

  // Transport-level signals first.
  if (httpStatus === 429) return { class: "rate-limited", detail: "HTTP 429" };
  if (httpStatus === 401 || httpStatus === 403) {
    return { class: "forbidden", detail: `HTTP ${httpStatus}` };
  }

  // Non-JSON body: data.go.kr returns XML or plain "Forbidden"/"SERVICE ..."
  // even when dataType=JSON is requested (typically an auth/subscription issue).
  if (!trimmed.startsWith("{")) {
    const reason = /<returnReasonCode>\s*(\d+)\s*<\/returnReasonCode>/.exec(trimmed);
    if (reason) {
      const cls = codeToClass(reason[1]);
      return { class: cls === "ok" ? "error" : cls, detail: `returnReasonCode ${reason[1]}` };
    }
    if (/forbidden|service key|등록되지|미등록|unregistered/i.test(trimmed)) {
      return { class: "forbidden", detail: "non-JSON auth error" };
    }
    if (httpStatus >= 500) return { class: "error", detail: `HTTP ${httpStatus} non-JSON` };
    if (!httpStatus || httpStatus < 200 || httpStatus >= 300) {
      return { class: "error", detail: `HTTP ${httpStatus} non-JSON` };
    }
    return { class: "error", detail: "non-JSON response" };
  }

  // JSON body — trust resultCode.
  let json: KmaJsonResponse;
  try {
    json = JSON.parse(body) as KmaJsonResponse;
  } catch {
    return { class: "error", detail: "invalid JSON" };
  }
  const code = json.response?.header?.resultCode;
  if (typeof code !== "string") {
    if (httpStatus >= 500) return { class: "error", detail: `HTTP ${httpStatus}` };
    return { class: "error", detail: "missing resultCode" };
  }
  return { class: codeToClass(code), detail: `resultCode ${code}`, json };
}

/** Typed error so cached fetches can propagate a classification to status code. */
export class KmaError extends Error {
  readonly klass: Exclude<KmaResultClass, "ok" | "empty">;
  constructor(klass: Exclude<KmaResultClass, "ok" | "empty">, message: string) {
    super(message);
    this.name = "KmaError";
    this.klass = klass;
  }
}

/** KST wall clock (UTC+9, no DST). Read components with getUTC* only. */
function kstClock(at: number): Date {
  return new Date(at + 9 * 3600_000);
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function ymd(d: Date): string {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

/** 초단기실황 is published ~40 min past each hour. */
function ncstBase(at: number) {
  const t = kstClock(at);
  if (t.getUTCMinutes() < 45) t.setUTCHours(t.getUTCHours() - 1);
  return { baseDate: ymd(t), baseTime: `${pad(t.getUTCHours())}00` };
}

/**
 * 단기예보 is issued at 02,05,…,23 KST; allow a 70-minute publication margin.
 * `issuesBack` steps to an earlier issue, three hours apart.
 */
function vilageBase(at: number, issuesBack: number) {
  const t = kstClock(at);
  t.setUTCMinutes(t.getUTCMinutes() - 70);
  const sinceIssue = (((t.getUTCHours() - 2) % 3) + 3) % 3;
  t.setUTCHours(t.getUTCHours() - sinceIssue - 3 * issuesBack);
  return { baseDate: ymd(t), baseTime: `${pad(t.getUTCHours())}00` };
}

interface KmaItem {
  category: string;
  obsrValue?: string;
  fcstValue?: string;
  fcstDate?: string;
  fcstTime?: string;
}

/** Rows KMA returns per page. A 5-day 단기예보 issue carries more than this. */
const SHORT_TERM_PAGE_ROWS = 1000;
/** Pages read for one issue at most; three cover a full 5-day issue with room to spare. */
const SHORT_TERM_MAX_PAGES = 3;
/** One deadline for every page of an issue, so paging never extends a read's worst case. */
const SHORT_TERM_TIMEOUT_MS = 10_000;

async function callShortTermPage(
  endpoint: string,
  base: { baseDate: string; baseTime: string },
  location: ForecastLocation,
  key: string,
  page: number,
  signal: AbortSignal,
): Promise<{ items: KmaItem[]; totalCount: number | null }> {
  const params = new URLSearchParams({
    serviceKey: key,
    dataType: "JSON",
    numOfRows: String(SHORT_TERM_PAGE_ROWS),
    pageNo: String(page),
    base_date: base.baseDate,
    base_time: base.baseTime,
    nx: String(location.kmaGrid.nx),
    ny: String(location.kmaGrid.ny),
  });
  const res = await fetch(`${API_BASE}/${endpoint}?${params}`, { signal });
  const bytes = await readResponseBytes(res, { maxBytes: KMA_RESPONSE_MAX_BYTES });
  const text = new TextDecoder().decode(bytes);
  const c = classifyKmaResponse(res.status, text);
  if (c.class === "ok") {
    const body = c.json?.response.body;
    const items = (body?.items?.item ?? []) as KmaItem[];
    const totalCount = Number(body?.totalCount);
    return { items, totalCount: Number.isSafeInteger(totalCount) && totalCount >= 0 ? totalCount : null };
  }
  if (c.class === "empty") return { items: [], totalCount: 0 };
  // forbidden | rate-limited | error — never include the key (it isn't in `detail`).
  throw new KmaError(c.class, `KMA short-term ${endpoint}: ${c.detail}`);
}

async function callShortTerm(
  endpoint: string,
  base: { baseDate: string; baseTime: string },
  location: ForecastLocation,
): Promise<KmaItem[]> {
  const key = shortTermServiceKey();
  if (!key) throw new KmaError("forbidden", "KMA_SHORT_TERM_API_KEY not configured");
  // Later pages share page 1's deadline: a slow page 2 costs at most what one
  // request always could, and when it runs out page 1's rows are kept.
  const signal = AbortSignal.timeout(SHORT_TERM_TIMEOUT_MS);
  const first = await callShortTermPage(endpoint, base, location, key, 1, signal);
  // Since 2024-11-28 a 단기예보 issue runs five days, about twelve rows an hour, so
  // page 1 ends partway through the fourth day and that day's TMX never arrives.
  // Read the rest only when the service says there is more than it sent.
  if (first.totalCount === null || first.items.length < SHORT_TERM_PAGE_ROWS || first.totalCount <= first.items.length) {
    return first.items;
  }
  const pages = Math.min(Math.ceil(first.totalCount / SHORT_TERM_PAGE_ROWS), SHORT_TERM_MAX_PAGES);
  const rest = await Promise.allSettled(
    Array.from({ length: pages - 1 }, (_, index) => callShortTermPage(endpoint, base, location, key, index + 2, signal)),
  );
  // A later page that fails leaves the rows already read, which is what a single
  // page always returned; it never discards page 1 or fails the forecast.
  return [...first.items, ...rest.flatMap((page) => (page.status === "fulfilled" ? page.value.items : []))];
}

/** Earlier 단기예보 issues tried when the newest returns no rows: three, nine hours back. */
const EARLIER_ISSUES_TRIED = 3;

/**
 * KMA can answer NO_DATA for its newest issues long after the publication margin
 * while older ones are served normally, so an empty issue is read again from the
 * one before it, newest first.
 */
async function callVilageForecast(location: ForecastLocation, at: number) {
  for (let issuesBack = 0; issuesBack <= EARLIER_ISSUES_TRIED; issuesBack += 1) {
    const base = vilageBase(at, issuesBack);
    const items = await callShortTerm("getVilageFcst", base, location);
    if (items.length > 0) return { items, issuedAt: kstIso(base.baseDate, base.baseTime) };
  }
  return { items: [], issuedAt: null };
}

function kstIso(yyyymmdd: string, hhmm: string): string {
  return `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}T${hhmm.slice(0, 2)}:${hhmm.slice(2, 4)}:00+09:00`;
}

const num = (v: string | undefined): number | null => {
  const n = Number(v);
  return v !== undefined && Number.isFinite(n) ? n : null;
};

async function fetchSnapshot(location: ForecastLocation): Promise<NormalizedForecast> {
  const nowMs = Date.now();
  const ncst = ncstBase(nowMs);
  const [ncstItems, { items: fcstItems, issuedAt }] = await Promise.all([
    callShortTerm("getUltraSrtNcst", ncst, location),
    callVilageForecast(location, nowMs),
  ]);

  // --- hourly from 단기예보: pivot category rows into per-hour records ---
  const byHour = new Map<string, Record<string, string>>();
  for (const item of fcstItems) {
    if (!item.fcstDate || !item.fcstTime || item.fcstValue === undefined) continue;
    const key = `${item.fcstDate}${item.fcstTime}`;
    const slot = byHour.get(key) ?? {};
    slot[item.category] = item.fcstValue;
    byHour.set(key, slot);
  }

  const rows = [...byHour.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, v]) => ({ key, v, time: kstIso(key.slice(0, 8), key.slice(8)) }))
    .filter(({ v }) => v.TMP !== undefined);
  const { hourly, elapsedBlockHours } = forecastHours(
    rows, nowMs, ({ time }) => Date.parse(time), ({ time, v }) => ({
        time,
        temperature: Number(v.TMP),
        precipitationProbability: num(v.POP),
        // 1시간 강수량 for the hour ending at the stamp; a band is kept only as a band.
        precipitationAmount: amountFromKmaPcp(v.PCP),
        precipitationAmountRange: amountRangeFromKmaPcp(v.PCP),
        windSpeed: num(v.WSD) !== null ? Math.round(Number(v.WSD) * 3.6 * 10) / 10 : null,
        humidity: num(v.REH),
        condition: conditionFromKma(Number(v.PTY ?? 0), Number(v.SKY ?? 0)),
    }),
  );

  // --- daily: aggregate forecast days that carry TMN/TMX ---
  const byDate = new Map<string, Record<string, string>[]>();
  for (const [key, v] of byHour) {
    const date = key.slice(0, 8);
    const list = byDate.get(date) ?? [];
    list.push({ ...v, _time: key.slice(8) });
    byDate.set(date, list);
  }
  const daily: DailyForecast[] = [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([date, slots]) => {
      const tmn = slots.map((s) => num(s.TMN)).find((n) => n !== null);
      const tmx = slots.map((s) => num(s.TMX)).find((n) => n !== null);
      if (tmn == null || tmx == null) return [];
      const pops = slots.map((s) => num(s.POP)).filter((n): n is number => n !== null);
      const midday =
        slots.find((s) => s._time === "1200") ?? slots[Math.floor(slots.length / 2)];
      return [
        {
          date: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`,
          temperatureMax: tmx,
          temperatureMin: tmn,
          precipitationProbability: pops.length ? Math.max(...pops) : null,
          condition: conditionFromKma(Number(midday?.PTY ?? 0), Number(midday?.SKY ?? 0)),
          sunrise: null,
          sunset: null,
        },
      ];
    });

  // --- current from 초단기실황 ---
  const obs: Record<string, string> = {};
  for (const item of ncstItems) {
    if (item.obsrValue !== undefined) obs[item.category] = item.obsrValue;
  }
  if (obs.T1H === undefined) {
    // 초단기실황 can answer NO_DATA for an hour while 단기예보 is served normally. A
    // valid forecast is still KMA's forecast; serving takes current conditions from
    // the next provider in order. Nothing is filled in from a forecast hour. With
    // no forecast either, this is a failed read, as before.
    if (hourly.length === 0 && daily.length === 0) {
      throw new KmaError("error", "KMA: no observation data returned");
    }
    return { current: null, hourly, elapsedBlockHours, daily, forecastIssuedAt: issuedAt };
  }
  const pty = Number(obs.PTY ?? 0);
  const current: CurrentWeather = {
    time: kstIso(ncst.baseDate, ncst.baseTime),
    temperature: Number(obs.T1H),
    apparentTemperature: null,
    humidity: num(obs.REH),
    windSpeed: num(obs.WSD) !== null ? Math.round(Number(obs.WSD) * 3.6 * 10) / 10 : null,
    windDirection: num(obs.VEC),
    precipitation: num(obs.RN1),
    cloudCover: null,
    // 실황 has no SKY category — when it isn't raining, borrow the nearest forecast hour.
    condition: pty > 0 ? conditionFromKma(pty, 0) : (hourly[0]?.condition ?? "unknown"),
  };

  return { current, hourly, elapsedBlockHours, daily, forecastIssuedAt: issuedAt };
}

export const kmaProvider = createWeatherProvider({
  id: "kma",
  name: "기상청 (KMA)",
  statusName: "기상청 단기예보 (KMA)",
  messages: {
    ok: "대한민국 기상청 공식 관측·예보 데이터",
    stale: "일시적 연결 오류 — 최근 캐시 데이터 표시 중",
    needsConfig: "단기예보 조회서비스 키가 없습니다 (data.go.kr 활용신청 필요)",
    error: "기상청 API 호출에 실패했습니다",
  },
  missingConfiguration: () => shortTermServiceKey() ? [] : ["KMA_SHORT_TERM_API_KEY"],
  ttlMs: CACHE_TTL_MS,
  locationKey: kmaGridCacheKey,
  load: fetchSnapshot,
  failureMessage(error) {
    const klass = error instanceof KmaError ? error.klass : "error";
    return klass === "forbidden"
      ? "단기예보 키가 승인되지 않았습니다 (활용신청 상태를 확인하세요)"
      : klass === "rate-limited"
        ? "단기예보 API 호출 한도를 초과했습니다"
        : "기상청 API 호출에 실패했습니다";
  },
});
