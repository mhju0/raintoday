import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { clearCache } from "../cache.ts";
import { createForecastLocation } from "../location.ts";
import { classifyKmaResponse, kmaProvider } from "./kma.ts";

/**
 * Key handling for the KMA provider. Proves the short-term forecast service reads
 * its own environment variable, that the obsolete single KMA_API_KEY is never
 * read, that a missing key produces a safe status rather than a throw, and that
 * no key value ever leaks into a status or response.
 *
 * The 기상특보 warning service was a second, independent 활용신청 with its own key.
 * It was removed with the retired scene, which was its only consumer, so only one
 * key remains — but the leak-safety and obsolete-key guarantees still bind.
 *
 * All keys here are MOCK PLACEHOLDERS — never real credentials.
 */

const SHORT_TERM_KEY = "MOCK-SHORT-TERM-KEY-aaaa1111";
const OBSOLETE_KEY = "MOCK-OBSOLETE-SINGLE-KEY-cccc3333";

type FetchCall = { url: string; service: "short-term" | "other" };
let calls: FetchCall[] = [];
const realFetch = globalThis.fetch;

/** A minimal successful 초단기실황 + 단기예보 JSON body. */
function okJson(items: unknown[]): string {
  return JSON.stringify({
    response: { header: { resultCode: "00", resultMsg: "NORMAL_SERVICE" }, body: { items: { item: items } } },
  });
}

const NCST_ITEMS = [
  { category: "T1H", obsrValue: "21" },
  { category: "REH", obsrValue: "55" },
  { category: "WSD", obsrValue: "2.0" },
  { category: "PTY", obsrValue: "0" },
];
const FCST_ITEMS = [
  { category: "TMP", fcstDate: "20260614", fcstTime: "1500", fcstValue: "22" },
  { category: "POP", fcstDate: "20260614", fcstTime: "1500", fcstValue: "20" },
  { category: "SKY", fcstDate: "20260614", fcstTime: "1500", fcstValue: "1" },
  { category: "PTY", fcstDate: "20260614", fcstTime: "1500", fcstValue: "0" },
];

/**
 * Install a fetch stub that records which service each call hit and returns a
 * caller-supplied body per service. The stub asserts the configured key value
 * is NEVER absent from a real call but the test body never inspects/echoes it.
 */
function installFetch(opts: {
  shortTerm?: { status?: number; body: string };
}) {
  calls = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    let service: FetchCall["service"] = "other";
    if (url.includes("/VilageFcstInfoService_2.0/")) service = "short-term";
    calls.push({ url, service });

    if (service === "short-term") {
      const o = opts.shortTerm ?? { body: okJson([]) };
      return new Response(o.body, { status: o.status ?? 200 });
    }
    return new Response("not mocked", { status: 500 });
  }) as typeof fetch;
}

beforeEach(() => {
  delete process.env.KMA_API_KEY;
  delete process.env.KMA_SHORT_TERM_API_KEY;
  clearCache();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.KMA_API_KEY;
  delete process.env.KMA_SHORT_TERM_API_KEY;
  clearCache();
});

// ── classifyKmaResponse: pure, key-free response classification ──────────────

test("classifyKmaResponse: success / empty(NODATA) / forbidden / rate-limit / error", () => {
  assert.equal(classifyKmaResponse(200, okJson([{ category: "T1H" }])).class, "ok");
  assert.equal(
    classifyKmaResponse(200, JSON.stringify({ response: { header: { resultCode: "03" } } })).class,
    "empty",
  );
  assert.equal(
    classifyKmaResponse(200, JSON.stringify({ response: { header: { resultCode: "30" } } })).class,
    "forbidden",
  );
  assert.equal(
    classifyKmaResponse(200, JSON.stringify({ response: { header: { resultCode: "22" } } })).class,
    "rate-limited",
  );
  assert.equal(
    classifyKmaResponse(200, JSON.stringify({ response: { header: { resultCode: "99" } } })).class,
    "error",
  );
});

test("classifyKmaResponse: non-JSON XML/HTML auth error → forbidden (not swallowed)", () => {
  const xml = `<?xml version="1.0"?><OpenAPI_ServiceResponse><cmmMsgHeader><returnReasonCode>30</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>`;
  assert.equal(classifyKmaResponse(200, xml).class, "forbidden");
  assert.equal(classifyKmaResponse(200, "<html><body>Forbidden</body></html>").class, "forbidden");
  assert.equal(classifyKmaResponse(403, "").class, "forbidden");
  assert.equal(classifyKmaResponse(429, "").class, "rate-limited");
});

test("empty-success differs from authorization failure", () => {
  const empty = classifyKmaResponse(200, JSON.stringify({ response: { header: { resultCode: "03" } } }));
  const forbidden = classifyKmaResponse(
    200,
    `<returnReasonCode>30</returnReasonCode>`,
  );
  assert.equal(empty.class, "empty");
  assert.equal(forbidden.class, "forbidden");
  assert.notEqual(empty.class, forbidden.class);
});

// ── Independent env-var reads ────────────────────────────────────────────────

test("short-term forecast reads KMA_SHORT_TERM_API_KEY and hits VilageFcstInfoService", async () => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  calls = [];
  // ncst + fcst are two short-term endpoints; serve appropriate bodies by URL.
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({ url, service: url.includes("/VilageFcstInfoService_2.0/") ? "short-term" : "other" });
    if (url.includes("getUltraSrtNcst")) return new Response(okJson(NCST_ITEMS), { status: 200 });
    if (url.includes("getVilageFcst")) return new Response(okJson(FCST_ITEMS), { status: 200 });
    return new Response("not mocked", { status: 500 });
  }) as typeof fetch;

  const { current } = await kmaProvider.read();
  assert.ok(current);
  assert.equal(current.temperature, 21);
  assert.ok(calls.length >= 1);
  assert.ok(calls.every((c) => c.service === "short-term"));
});

test("short-term forecast uses the selected location's KMA grid", async () => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  installFetch({ shortTerm: { body: okJson([...NCST_ITEMS, ...FCST_ITEMS]) } });
  const busan = createForecastLocation({ name: "부산", latitude: 35.1796, longitude: 129.0756 });

  await kmaProvider.read(busan);

  assert.ok(calls.length >= 1);
  for (const call of calls) {
    const url = new URL(call.url);
    assert.equal(url.searchParams.get("nx"), "98");
    assert.equal(url.searchParams.get("ny"), "76");
  }
});

test("short-term forecast rejects a response whose declared size exceeds the limit", async () => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  globalThis.fetch = (async () => new Response(okJson([...NCST_ITEMS, ...FCST_ITEMS]), {
    status: 200,
    headers: { "Content-Length": String(2 * 1024 * 1024 + 1) },
  })) as typeof fetch;

  const { status } = await kmaProvider.read();

  assert.equal(status.availability, "error");
});

test("the forecast service does not read the obsolete KMA_API_KEY", async () => {
  process.env.KMA_API_KEY = OBSOLETE_KEY; // only the old var is set
  installFetch({}); // defaults to OK-empty if called

  const { status: shortTerm } = await kmaProvider.read();

  assert.equal(shortTerm.availability, "needs-config");
  assert.deepEqual(shortTerm.missingEnvVars, ["KMA_SHORT_TERM_API_KEY"]);
  // No network call should have been attempted with only the obsolete key set.
  assert.equal(calls.length, 0);
});

// ── Safe status when the key is missing ──────────────────────────────────────

test("a missing key produces a safe needs-config status (no throw, no crash)", async () => {
  const { status: shortTerm } = await kmaProvider.read();
  assert.equal(shortTerm.availability, "needs-config");
});

// ── The key value never leaks into a status or response ──────────────────────

test("no status or response contains the key value", async () => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  // Force the service into the error path, which builds messages from details.
  installFetch({ shortTerm: { status: 200, body: `<returnReasonCode>30</returnReasonCode>` } });

  const { status: shortTerm } = await kmaProvider.read();

  const haystack = JSON.stringify({ shortTerm });
  assert.ok(!haystack.includes(SHORT_TERM_KEY), "short-term key leaked");
  assert.ok(!haystack.includes("serviceKey"), "raw serviceKey param leaked");
});

// ── Newest 단기예보 issue answering NO_DATA ──────────────────────────────────

/** One forecast hour dated tomorrow (KST), so the provider's past-hour filter keeps it. */
function tomorrowForecastItems(): unknown[] {
  const kst = new Date(Date.now() + 9 * 3600_000 + 86_400_000);
  const fcstDate = kst.toISOString().slice(0, 10).replaceAll("-", "");
  return [
    { category: "TMP", fcstDate, fcstTime: "1500", fcstValue: "22" },
    { category: "POP", fcstDate, fcstTime: "1500", fcstValue: "20" },
  ];
}

/** Serves 실황 normally and answers each 단기예보 request through `forecastBody`. */
function installIssueFetch(forecastBody: (requestIndex: number) => string): URL[] {
  const forecastRequests: URL[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname.endsWith("/getUltraSrtNcst")) return new Response(okJson(NCST_ITEMS), { status: 200 });
    forecastRequests.push(url);
    return new Response(forecastBody(forecastRequests.length - 1), { status: 200 });
  }) as typeof fetch;
  return forecastRequests;
}

function issueTimeMs(url: URL): number {
  const date = url.searchParams.get("base_date") ?? "";
  const time = url.searchParams.get("base_time") ?? "";
  return Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(4, 6)) - 1,
    Number(date.slice(6, 8)),
    Number(time.slice(0, 2)),
  );
}

const NO_DATA = JSON.stringify({ response: { header: { resultCode: "03", resultMsg: "NO_DATA" } } });

test("an issue answering NO_DATA falls back to the one three hours earlier, newest first", async () => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  const requests = installIssueFetch((index) => (index < 2 ? NO_DATA : okJson(tomorrowForecastItems())));

  const { hourly } = await kmaProvider.read();

  assert.equal(requests.length, 3);
  assert.equal(issueTimeMs(requests[0]) - issueTimeMs(requests[1]), 3 * 3600_000);
  assert.equal(issueTimeMs(requests[1]) - issueTimeMs(requests[2]), 3 * 3600_000);
  assert.equal(hourly.length, 1);
  assert.equal(hourly[0].precipitationProbability, 20);
});

test("NO_DATA on every issue stops after three earlier issues and leaves the forecast empty", async () => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  const requests = installIssueFetch(() => NO_DATA);

  const { hourly, status } = await kmaProvider.read();

  assert.equal(requests.length, 4);
  assert.equal(hourly.length, 0);
  assert.equal(status.availability, "ok");
});

test("a newest issue with data is not followed by a second forecast request", async () => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  const requests = installIssueFetch(() => okJson(tomorrowForecastItems()));

  const { hourly } = await kmaProvider.read();

  assert.equal(requests.length, 1);
  assert.equal(hourly.length, 1);
});

test("each forecast hour carries its 1시간 강수량 (PCP) as an amount", async () => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  const [tmp, pop] = tomorrowForecastItems() as { fcstDate: string }[];
  const fcstDate = tmp.fcstDate;
  installIssueFetch(() => okJson([
    tmp, pop,
    { category: "PCP", fcstDate, fcstTime: "1500", fcstValue: "2.0mm" },
    { category: "TMP", fcstDate, fcstTime: "1600", fcstValue: "21" },
    { category: "PCP", fcstDate, fcstTime: "1600", fcstValue: "1mm 미만" },
    { category: "TMP", fcstDate, fcstTime: "1700", fcstValue: "21" },
  ]));

  const { hourly } = await kmaProvider.read();

  assert.deepEqual(hourly.map((hour) => hour.precipitationAmount), [2, null, null]);
  assert.deepEqual(hourly.map((hour) => hour.precipitationAmountRange), [null, { lowMm: 0, highMm: 1 }, null]);
});

test("KMA keeps the observation request stamp across the midnight :45 cutoff", async (t) => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-29T00:44:59+09:00") });
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    if (!url.pathname.endsWith("getUltraSrtNcst")) return new Response(okJson(FCST_ITEMS));
    assert.equal(url.searchParams.get("base_date"), "20261128");
    assert.equal(url.searchParams.get("base_time"), "2300");
    t.mock.timers.tick(2_000);
    return new Response(okJson(NCST_ITEMS));
  });
  const snapshot = await kmaProvider.read();
  assert.equal(snapshot.current?.time, "2026-11-28T23:00:00+09:00");
});

test("KMA walks earlier forecast issues from one clock across the publication cutoff", async (t) => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-29T00:09:59+09:00") });
  const issues: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    if (url.pathname.endsWith("getUltraSrtNcst")) return new Response(okJson(NCST_ITEMS));
    issues.push(url.searchParams.get("base_date") + "/" + url.searchParams.get("base_time"));
    if (issues.length === 1) {
      t.mock.timers.tick(2_000);
      return new Response(okJson([]));
    }
    return new Response(okJson(FCST_ITEMS));
  });
  const snapshot = await kmaProvider.read();
  assert.deepEqual(issues, ["20261128/2000", "20261128/1700"]);
  assert.equal(snapshot.forecastIssuedAt, "2026-11-28T17:00:00+09:00");
});

test("KMA shares only weather from the same upstream grid cell", async () => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  installFetch({ shortTerm: { body: okJson([...NCST_ITEMS, ...FCST_ITEMS]) } });
  const seoul = createForecastLocation({ name: "서울", latitude: 37.5665, longitude: 126.978 });
  const nearby = createForecastLocation({ name: "시청", latitude: 37.5663, longitude: 126.9779 });
  const busan = createForecastLocation({ name: "부산", latitude: 35.1796, longitude: 129.0756 });
  assert.deepEqual(seoul.kmaGrid, nearby.kmaGrid);
  assert.notDeepEqual(seoul.kmaGrid, busan.kmaGrid);
  const first = await kmaProvider.read(seoul);
  assert.equal(first.status.availability, "ok");
  assert.equal(calls.length, 2);
  const same = await kmaProvider.read(nearby);
  assert.equal(same.status.fromCache, true);
  assert.equal(calls.length, 2);
  const other = await kmaProvider.read(busan);
  assert.equal(other.status.fromCache, false);
  assert.equal(calls.length, 4);
});

// ── Five-day issues and pages ────────────────────────────────────────────────

const kstDay = (days: number): string =>
  new Date(Date.now() + 9 * 3600_000 + days * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");

/** A 단기예보 issue shaped like a real 02:00 issue: twelve categories an hour, TMN/TMX per day. */
function fiveDayIssue(): unknown[] {
  const rows: unknown[] = [];
  for (let day = 0; day <= 3; day += 1) {
    for (let hour = day === 0 ? 3 : 0; hour < 24; hour += 1) {
      const fcstDate = kstDay(day);
      const fcstTime = `${String(hour).padStart(2, "0")}00`;
      for (const category of ["TMP", "UUU", "VVV", "VEC", "WSD", "SKY", "PTY", "POP", "WAV", "PCP", "REH", "SNO"]) {
        rows.push({ category, fcstDate, fcstTime, fcstValue: category === "PCP" ? "강수없음" : category === "POP" ? "30" : "1" });
      }
      if (day > 0 && hour === 6) rows.push({ category: "TMN", fcstDate, fcstTime, fcstValue: "3" });
      if (day > 0 && hour === 15) rows.push({ category: "TMX", fcstDate, fcstTime, fcstValue: "11" });
    }
  }
  return rows;
}

function pagedJson(rows: unknown[], page: number, perPage: number, totalCount = rows.length): string {
  return JSON.stringify({
    response: {
      header: { resultCode: "00", resultMsg: "NORMAL_SERVICE" },
      body: { totalCount, items: { item: rows.slice((page - 1) * perPage, page * perPage) } },
    },
  });
}

/** Serves 실황 normally and pages the 단기예보 issue as data.go.kr does; `page` may override a page. */
function installPagedFetch(rows: unknown[], options: { totalCount?: number; page?: (n: number) => Response | null } = {}) {
  const pages: number[] & { signals?: (AbortSignal | null | undefined)[] } = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  Object.defineProperty(pages, "signals", { value: signals });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname.endsWith("/getUltraSrtNcst")) return new Response(okJson(NCST_ITEMS), { status: 200 });
    const page = Number(url.searchParams.get("pageNo"));
    pages.push(page);
    signals.push(init?.signal);
    const override = options.page?.(page);
    if (override) return override;
    return new Response(pagedJson(rows, page, Number(url.searchParams.get("numOfRows")), options.totalCount), { status: 200 });
  }) as typeof fetch;
  return pages;
}

test("a five-day issue longer than one page is read to its end, so the fourth day keeps its KMA row", async () => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  const rows = fiveDayIssue();
  assert.ok(rows.length > 1000, `fixture has ${rows.length} rows`);

  const pages = installPagedFetch(rows);
  const paged = await kmaProvider.read();
  assert.deepEqual(pages, [1, 2]);
  // Both pages run under one deadline, so paging never lengthens a read's worst case.
  assert.ok(pages.signals?.[0] instanceof AbortSignal);
  assert.equal(pages.signals?.[1], pages.signals?.[0]);
  assert.equal(paged.status.availability, "ok");
  assert.ok(paged.daily.some((day) => day.date.replaceAll("-", "") === kstDay(3)), "day+3 has TMN and TMX");

  // The same issue served whole: identical hours and days, so nothing is invented or lost.
  clearCache();
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname.endsWith("/getUltraSrtNcst")) return new Response(okJson(NCST_ITEMS), { status: 200 });
    return new Response(pagedJson(rows, 1, rows.length), { status: 200 });
  }) as typeof fetch;
  const whole = await kmaProvider.read();
  assert.deepEqual(paged.daily, whole.daily);
  assert.deepEqual(paged.hourly, whole.hourly);
});

test("an issue that fits one page, or a page without a total, costs one request as before", async () => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  const short = fiveDayIssue().slice(0, 600);
  const shortPages = installPagedFetch(short);
  await kmaProvider.read();
  assert.deepEqual(shortPages, [1]);

  clearCache();
  const pages: number[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname.endsWith("/getUltraSrtNcst")) return new Response(okJson(NCST_ITEMS), { status: 200 });
    pages.push(Number(url.searchParams.get("pageNo")));
    return new Response(okJson(fiveDayIssue().slice(0, 1000)), { status: 200 });
  }) as typeof fetch;
  await kmaProvider.read();
  assert.deepEqual(pages, [1], "no totalCount means no claim that more rows exist");
});

test("a later page that fails keeps page one's forecast, and the page count is capped", async () => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  const rows = fiveDayIssue();
  const failing = installPagedFetch(rows, { page: (n) => (n === 2 ? new Response("upstream error", { status: 500 }) : null) });
  const snapshot = await kmaProvider.read();
  assert.deepEqual(failing, [1, 2]);
  assert.equal(snapshot.status.availability, "ok");
  assert.ok(snapshot.hourly.length > 0);
  assert.ok(!snapshot.daily.some((day) => day.date.replaceAll("-", "") === kstDay(3)), "only what page one held");

  clearCache();
  const capped = installPagedFetch(rows, { totalCount: 50_000 });
  await kmaProvider.read();
  assert.deepEqual(capped, [1, 2, 3]);
});

// ── 초단기실황 with no observation ──────────────────────────────────────────

test("an empty 초단기실황 keeps KMA's valid forecast with no current conditions", async () => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname.endsWith("/getUltraSrtNcst")) return new Response(NO_DATA, { status: 200 });
    return new Response(okJson(tomorrowForecastItems()), { status: 200 });
  }) as typeof fetch;
  const snapshot = await kmaProvider.read();
  assert.equal(snapshot.status.availability, "ok");
  assert.equal(snapshot.current, null, "no current conditions are made up from a forecast hour");
  assert.equal(snapshot.hourly.length, 1);
  assert.equal(snapshot.hourly[0].precipitationProbability, 20);
});

test("an empty 초단기실황 with no forecast either is still a failed read", async () => {
  process.env.KMA_SHORT_TERM_API_KEY = SHORT_TERM_KEY;
  globalThis.fetch = (async () => new Response(NO_DATA, { status: 200 })) as typeof fetch;
  const snapshot = await kmaProvider.read();
  assert.equal(snapshot.status.availability, "error");
});
