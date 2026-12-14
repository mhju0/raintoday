import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { JSDOM } from "jsdom";
import type { LocalForecastView } from "../../lib/localForecastView.ts";
import { FIXED_NOW, SEOUL_QUERY, readyGrades, searchCandidate, seoulForecast, thinGrades, tiedGrades } from "../../tests/browser/fixtures/answer.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });
test.after(() => dom.window.close());
for (const [name, value] of Object.entries({
  window: dom.window,
  self: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  Event: dom.window.Event,
  KeyboardEvent: dom.window.KeyboardEvent,
})) {
  Object.defineProperty(globalThis, name, { configurable: true, value });
}
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
// The page's clock is the KST wall clock; pin it to the fixtures' Friday afternoon.
mock.timers.enable({ apis: ["Date"], now: FIXED_NOW });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ForecastSessionProvider } = await import("./ForecastSession.tsx");
const { HomeView } = await import("./HomeView.tsx");
const { GradesPage } = await import("./GradesPage.tsx");
const { MethodPage } = await import("./MethodPage.tsx");
const { EXAMPLE_FORECAST_LOCATIONS } = await import("../../lib/exampleLocations.ts");
const { STORED_LOCATION_KEY } = await import("../../lib/ui/place.ts");

type Responder = (body: { latitude: number; longitude: number; name: string }) => Response | Promise<Response>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

interface Harness {
  container: HTMLElement;
  forecastBodies: Array<{ latitude: number; longitude: number; name: string }>;
  text(): string;
  click(selector: string): Promise<void>;
  clickText(selector: string, text: string | RegExp): Promise<void>;
  unmount(): Promise<void>;
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

async function mount(options: {
  path?: string;
  stored?: object | null;
  page?: "home" | "grades" | "method";
  respond?: Responder;
  search?: (query: string) => Response;
}): Promise<Harness> {
  window.localStorage.clear();
  window.history.replaceState(null, "", options.path ?? "/");
  if (options.stored) window.localStorage.setItem(STORED_LOCATION_KEY, JSON.stringify(options.stored));
  const forecastBodies: Harness["forecastBodies"] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/local-forecast")) {
      const body = JSON.parse(String(init?.body));
      forecastBodies.push(body);
      return (options.respond ?? (() => json(seoulForecast())))(body);
    }
    if (url.includes("/api/locations/search")) return options.search?.(url) ?? json({ results: [searchCandidate] });
    throw new Error(`unexpected request ${url}`);
  }) as typeof fetch;
  document.body.replaceChildren();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <ForecastSessionProvider>{options.page === "grades" ? <GradesPage /> : options.page === "method" ? <MethodPage /> : <HomeView />}</ForecastSessionProvider>,
    );
  });
  await flush();
  const click = async (selector: string) => {
    const element = container.querySelector<HTMLElement>(selector);
    assert.ok(element, `no element for ${selector}`);
    await act(async () => {
      element.click();
    });
    await flush();
  };
  return {
    container,
    forecastBodies,
    text: () => {
      const copy = container.cloneNode(true) as HTMLElement;
      copy.querySelectorAll(".inactive-day").forEach((node) => node.remove());
      return copy.textContent ?? "";
    },
    click,
    async clickText(selector, text) {
      const element = [...container.querySelectorAll<HTMLElement>(selector)].find((candidate) =>
        typeof text === "string" ? candidate.textContent?.includes(text) : text.test(candidate.textContent ?? ""),
      );
      assert.ok(element, `no ${selector} containing ${text}`);
      await act(async () => {
        element.click();
      });
      await flush();
    },
    async unmount() {
      await act(async () => root.unmount());
    },
  };
}

const seoulStored = { name: "서울특별시 종로구", latitude: 37.573, longitude: 126.979, elevationM: null, selection: { kind: "area", areaKind: "administrative-area" } };
const busanStored = { name: "부산광역시", latitude: 35.18, longitude: 129.075, elevationM: null, selection: { kind: "area", areaKind: "administrative-area" } };

test("a first visit sees the landing page: search, device location and the example places", async () => {
  const app = await mount({});
  assert.match(app.text(), /우산이 필요한 날/);
  assert.ok(app.container.querySelector('input[role="combobox"]'));
  assert.match(app.text(), /현재 위치 사용/);
  for (const example of EXAMPLE_FORECAST_LOCATIONS) assert.match(app.text(), new RegExp(example.short));
  assert.equal(app.forecastBodies.length, 0, "nothing is requested before a place is chosen");
  await app.unmount();
});

test("an example place loads its forecast and leaves the landing page", async () => {
  const app = await mount({});
  await app.clickText("button.chip", "부산");
  assert.equal(app.forecastBodies.length, 1);
  assert.equal(app.forecastBodies[0].name, "부산광역시");
  assert.match(app.text(), /비가 올 확률/);
  assert.equal(window.location.search, `?${new URLSearchParams({ lat: "35.17974", lon: "129.07507", name: "부산광역시", area: "h" })}`);
  await app.unmount();
});

test("a returning visitor opens at the last place without being asked", async () => {
  const app = await mount({ stored: seoulStored });
  assert.equal(app.forecastBodies.length, 1);
  assert.equal(app.forecastBodies[0].name, seoulStored.name);
  assert.match(app.text(), /서울특별시 종로구/);
  await app.unmount();
});

test("a place named in the address wins over the remembered place", async () => {
  const app = await mount({ path: `/${SEOUL_QUERY}`, stored: busanStored });
  assert.equal(app.forecastBodies.length, 1);
  assert.equal(app.forecastBodies[0].name, "서울특별시 종로구");
  assert.equal(app.forecastBodies[0].latitude, 37.573);
  await app.unmount();
});

test("asking for the landing page shows it even when a place is remembered", async () => {
  const app = await mount({ path: "/?choose=1", stored: busanStored });
  assert.equal(app.forecastBodies.length, 0);
  assert.match(app.text(), /우산이 필요한 날/);
  await app.unmount();
});

test("an unreadable address says so and does not quietly open the remembered place", async () => {
  const app = await mount({ path: "/?lat=abc&lon=1&name=x", stored: busanStored });
  assert.equal(app.forecastBodies.length, 0);
  assert.match(app.text(), /링크의 예보 위치를 확인할 수 없어요/);
  await app.unmount();
});

test("the answer is the blend's chance, the umbrella line and the printed percentage", async () => {
  const app = await mount({ path: `/${SEOUL_QUERY}` });
  assert.match(app.text(), /오늘 비가 올 확률/);
  assert.match(app.text(), /우산 없어도 괜찮아요/);
  assert.equal(app.container.querySelector(".big:not(.inactive-day)")?.textContent, "15%");
  await app.clickText(".tabs button", "내일");
  assert.match(app.text(), /우산 꼭 챙기세요/);
  assert.equal(app.container.querySelector(".big:not(.inactive-day)")?.textContent, "78%");
  assert.match(app.text(), /오후부터 저녁까지 비가 올 가능성이 높아요/);
  await app.unmount();
});

test("the middle umbrella level reads 작은 우산 and still shows the percentage", async () => {
  const forecast = seoulForecast();
  forecast.week![0] = { ...forecast.week![0], probability: 35 };
  const app = await mount({ path: `/${SEOUL_QUERY}`, respond: () => json(forecast) });
  assert.match(app.text(), /작은 우산 하나 챙기면 좋아요/);
  assert.equal(app.container.querySelector(".big:not(.inactive-day)")?.textContent, "35%");
  await app.unmount();
});

test("a missing chance prints a dash and no umbrella advice", async () => {
  const forecast = seoulForecast();
  forecast.week![0] = { ...forecast.week![0], probability: null, amountMm: null };
  const app = await mount({ path: `/${SEOUL_QUERY}`, respond: () => json(forecast) });
  assert.equal(app.container.querySelector(".big:not(.inactive-day)")?.textContent, "—");
  assert.doesNotMatch(app.text(), /우산 꼭|작은 우산|우산 없어도/);
  assert.match(app.text(), /예상 강수량 —/);
  await app.unmount();
});

test("the 'lately most accurate here' badge shows only when the server names a leader", async () => {
  const withLeader = await mount({ path: `/${SEOUL_QUERY}`, respond: () => json(seoulForecast({ grades: readyGrades })) });
  assert.doesNotMatch(withLeader.text(), /잘 맞힌 곳/, "the daily grade is about tomorrow, so today shows no badge");
  await withLeader.clickText(".tabs button", "내일");
  assert.match(withLeader.text(), /요즘 이 지역 내일 하루 비 올 확률을 가장 잘 맞힌 곳: Open-Meteo/);
  await withLeader.unmount();
  for (const grades of [thinGrades, null, "missing"] as const) {
    const app = await mount({ path: `/${SEOUL_QUERY}`, respond: () => json(seoulForecast({ grades })) });
    await app.clickText(".tabs button", "내일");
    assert.doesNotMatch(app.text(), /잘 맞힌 곳/, `no badge for ${grades === null ? "null" : typeof grades === "string" ? grades : "thin"} grades`);
    assert.match(app.text(), /우산/, "the page still gives its answer");
    await app.unmount();
  }
});

test("the 3-hour gauges start at the current block, roll into tomorrow and open a comparison on tap", async () => {
  const app = await mount({ path: `/${SEOUL_QUERY}` });
  const tanks = [...app.container.querySelectorAll<HTMLElement>(".gc")];
  assert.equal(tanks.length, 8);
  assert.match(app.text(), /내일 오후 3시까지/);
  assert.match(app.text(), /점선은 60%예요/);
  assert.match(app.text(), /앞으로 7일/);
  assert.match(app.text(), /12월 4일 ~ 10일/);
  assert.equal(app.container.querySelectorAll(".gc.past").length, 0, "past blocks leave the strip");
  assert.equal(app.container.querySelector(".gc .nt")?.textContent, "지금", "the block the clock is in comes first");
  assert.equal(app.container.querySelector(".gc .gt")?.textContent, "15–18시", "each block names its range");
  assert.equal([...app.container.querySelectorAll(".nt")].filter((node) => node.textContent === "내일").length, 1, "the first block after midnight is marked");
  assert.equal(app.container.querySelector<HTMLElement>(".gc:nth-child(1) .wl")?.style.height, "15%");
  const actions: unknown[] = [];
  window.addEventListener("product-action", event => actions.push((event as CustomEvent).detail), { once: true });
  await app.clickText(".gc", "18–21시");
  assert.deepEqual(actions, ["interval_opened"]);
  assert.match(app.text(), /오늘 오후 6시부터 3시간/);
  for (const name of ["오늘비", "Open-Meteo", "기상청", "Pirate Weather", "WeatherAPI", "Visual Crossing"]) assert.match(app.text(), new RegExp(name));
  assert.match(app.text(), /— 는 그곳에서 값을 알려주지 않았다는 뜻이에요/, "a service with no amount says so");
  assert.equal(app.container.querySelector(".gc[aria-expanded=true]")?.textContent?.includes("18–21시"), true);
  await app.clickText(".gc", "0–3시");
  assert.match(app.text(), /내일 오전 12시부터 3시간/, "a block after midnight compares against tomorrow");
  await app.unmount();
});

test("a day's comparison uses each service's whole-day numbers", async () => {
  const app = await mount({ path: `/${SEOUL_QUERY}` });
  await app.clickText(".day", "내일");
  const cmp = app.container.querySelector("#cmp-day-1")?.textContent ?? "";
  assert.match(cmp, /내일 하루 비교/);
  assert.match(cmp, /Open-Meteo80%7\.5mm/);
  assert.match(cmp, /기상청60%발표 없음—/);
  await app.unmount();
});

test("arrow keys move between the gauge blocks", async () => {
  const app = await mount({ path: `/${SEOUL_QUERY}` });
  const buttons = [...app.container.querySelectorAll<HTMLButtonElement>(".gc")];
  buttons[2].focus();
  const press = async (key: string) => {
    await act(async () => {
      document.activeElement?.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
  };
  await press("ArrowRight");
  assert.equal(document.activeElement, buttons[3]);
  await press("ArrowLeft");
  await press("ArrowLeft");
  assert.equal(document.activeElement, buttons[1]);
  await press("End");
  assert.equal(document.activeElement, buttons[7]);
  await press("ArrowRight");
  assert.equal(document.activeElement, buttons[7], "no wrapping past the last block");
  await press("Home");
  assert.equal(document.activeElement, buttons[0]);
  await app.unmount();
});

test("without block data the page says the hours could not be loaded and invents no gauges", async () => {
  const app = await mount({ path: `/${SEOUL_QUERY}`, respond: () => json(seoulForecast({ blocks: false })) });
  assert.equal(app.container.querySelectorAll(".gc").length, 0);
  assert.match(app.text(), /시간대별 예보를 불러오지 못했어요/);
  assert.match(app.text(), /우산 없어도 괜찮아요/, "the daily answer still stands");
  assert.doesNotMatch(app.text(), /오늘 오후/);
  await app.unmount();
});

test("an out-of-area place is explained and offers no retry that cannot work", async () => {
  const app = await mount({ path: `/${SEOUL_QUERY}`, respond: () => json({ error: "invalid_location" }, 400) });
  assert.match(app.text(), /서비스 지역 밖이에요/);
  assert.doesNotMatch(app.text(), /다시 시도/);
  assert.match(app.text(), /지역 다시 고르기/);
  await app.unmount();
});

test("429 and 503 have their own words, and retry asks again", async () => {
  let calls = 0;
  const app = await mount({
    path: `/${SEOUL_QUERY}`,
    respond: () => (++calls === 1 ? json({ error: "rate_limited" }, 429) : calls === 2 ? json({ error: "forecast_unavailable" }, 503) : json(seoulForecast())),
  });
  assert.match(app.text(), /요청이 많아서 잠시 쉬고 있어요/);
  await app.clickText("button", "다시 시도");
  assert.match(app.text(), /예보를 불러오지 못했어요/);
  await app.clickText("button", "다시 시도");
  assert.equal(calls, 3);
  assert.match(app.text(), /비가 올 확률/);
  await app.unmount();
});

function stubGeolocation(result: { code: number } | { latitude: number; longitude: number } | "missing") {
  Object.defineProperty(window.navigator, "geolocation", {
    configurable: true,
    value: result === "missing" ? undefined : {
      getCurrentPosition(ok: (position: unknown) => void, fail: (error: unknown) => void) {
        if ("code" in result) fail({ code: result.code });
        else ok({ coords: { latitude: result.latitude, longitude: result.longitude, accuracy: 25, altitude: null } });
      },
    },
  });
}

test("device location: a granted fix is forecast without writing coordinates into the address", async () => {
  stubGeolocation({ latitude: 37.5, longitude: 127 });
  const app = await mount({});
  await app.clickText("button", "현재 위치 사용");
  assert.equal(app.forecastBodies[0].latitude, 37.5);
  assert.equal(window.location.search, "", "a device fix never reaches the address");
  await app.unmount();
});

test("device location errors are named: denied, unavailable, unsupported", async () => {
  stubGeolocation({ code: 1 });
  let app = await mount({});
  await app.clickText("button", "현재 위치 사용");
  assert.match(app.text(), /위치 권한이 꺼져 있어요/);
  await app.unmount();
  stubGeolocation({ code: 2 });
  app = await mount({});
  await app.clickText("button", "현재 위치 사용");
  assert.match(app.text(), /위치를 확인하지 못했어요/);
  await app.unmount();
  stubGeolocation("missing");
  app = await mount({});
  await app.clickText("button", "현재 위치 사용");
  assert.match(app.text(), /이 브라우저에서는 위치 기능을 쓸 수 없어요/);
  await app.unmount();
});

test("search: short queries, empty results and rate limits each have a message", async () => {
  const app = await mount({
    search: (url) => (url.includes(encodeURIComponent("없는곳")) ? json({ results: [] }) : url.includes(encodeURIComponent("많은요")) ? json({}, 429) : json({ results: [searchCandidate] })),
  });
  const input = app.container.querySelector<HTMLInputElement>("input")!;
  const type = async (value: string) => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
    await act(async () => {
      setter?.call(input, value);
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
  };
  await type("종");
  assert.match(app.text(), /두 글자 이상/);
  await type("없는곳");
  assert.match(app.text(), /일치하는 행정구역을 찾지 못했어요/);
  await type("많은요");
  assert.match(app.text(), /검색 요청이 많아요/);
  assert.match(app.text(), /다시 시도/);
  await type("종로");
  assert.equal(app.container.querySelectorAll('[role="option"]').length, 1);
  await act(async () => {
    input.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  await flush();
  assert.equal(app.forecastBodies[0].name, "서울특별시 종로구", "Enter commits the highlighted result with its full label");
  await app.unmount();
});

test("a gap in published dates does not imply consecutive forecast coverage", async () => {
  const forecast = seoulForecast();
  forecast.week = forecast.week.filter((day) => day.date !== "2026-12-06");
  const app = await mount({ path: `/${SEOUL_QUERY}`, respond: () => json(forecast) });
  assert.equal(app.container.querySelector("#h-week")?.textContent, "날짜별 예보");
  assert.match(app.text(), /12월 4일 ~ 10일/);
  await app.unmount();
});

test("a response from yesterday says the date changed and offers a fresh load", async () => {
  mock.timers.setTime(Date.parse("2026-12-05T00:30:00+09:00"));
  try {
    const app = await mount({ path: `/${SEOUL_QUERY}` });
    assert.match(app.text(), /날짜가 바뀌었어요/);
    assert.equal(app.container.querySelector("#h-week")?.textContent, "날짜별 예보");
    assert.match(app.text(), /새로 불러오기/);
    await app.unmount();
  } finally {
    mock.timers.setTime(FIXED_NOW.getTime());
  }
});

test("a service that has gone quiet is named on the page rather than hidden", async () => {
  const forecast: LocalForecastView = seoulForecast();
  forecast.hourlyComparison = { ...forecast.hourlyComparison!, sources: [{ id: "kma", name: "기상청", status: "stale", hours: {} }] } as LocalForecastView["hourlyComparison"];
  const app = await mount({ path: `/${SEOUL_QUERY}`, respond: () => json(forecast) });
  assert.match(app.text(), /한 곳은 최신 예보를 받지 못해/);
  await app.unmount();
});

test("the 성적표 prints its date and window, ranks, defines the rates and links to the 채점 방식", async () => {
  const app = await mount({ path: `/grades${SEOUL_QUERY}`, page: "grades" });
  assert.match(app.text(), /2026년 12월 4일 기준 · 최근 30일/);
  assert.match(app.text(), /서울 관측소/, "the station stays on the main page");
  assert.match(app.text(), /1위\s*Open-Meteo/);
  assert.match(app.text(), /91점/);
  assert.match(app.text(), /비 올 때 맞힘\s\d+%/, "the high-is-good rate is labelled plainly");
  assert.match(app.text(), /안 올 때 빗나감\s\d+%/, "the low-is-good rate is labelled plainly");
  const method = app.container.querySelector<HTMLAnchorElement>('a[href^="/grades/method"]');
  assert.ok(method, "one link leads to the 채점 방식");
  assert.equal(method.textContent, "채점 방식");
  assert.equal(new URL(method.href, "http://localhost").pathname, "/grades/method");
  assert.deepEqual([...new URL(method.href, "http://localhost").searchParams], [...new URLSearchParams(SEOUL_QUERY)]);
  assert.doesNotMatch(app.text(), /같은 \d+일을 놓고 견줬어요/, "sample counts moved to the 채점 방식");
  assert.equal(app.container.querySelectorAll(".said li").length, 7);
  assert.match(app.text(), /빗나갔어요/, "a wrong call is said plainly");
  assert.match(app.text(), /11월 28일/, "the 7-day rows carry a real date");
  await app.unmount();
});

test("ranks print as the server gave them: a shared second place, and a provider with no 3-hour record has no score", async () => {
  const app = await mount({ path: `/grades${SEOUL_QUERY}`, page: "grades", respond: () => json(seoulForecast({ grades: tiedGrades })) });
  const rows = (table: string) => [...app.container.querySelectorAll(`section[aria-labelledby=${table}] .rank li`)].map((row) => ({
    rank: row.querySelector(".gr-rk")?.textContent,
    name: row.querySelector(".gr-nm")?.textContent,
    score: row.querySelector(".sc, .gr-empty")?.textContent,
  }));
  assert.deepEqual(rows("g-daily"), [
    { rank: "1위", name: "WeatherAPI", score: "72점" },
    { rank: "2위", name: "Open-Meteo", score: "68점" },
    { rank: "2위", name: "Visual Crossing", score: "68점" },
    { rank: "4위", name: "기상청", score: "61점" },
    { rank: "5위", name: "Pirate Weather", score: "55점" },
  ]);
  const hourly = rows("g-hourly");
  assert.deepEqual(hourly.at(-1), { rank: "", name: "Pirate Weather", score: "—점수 없음" });
  assert.match(app.text(), /Pirate Weather시간대별로 견줄 기록이 없어요/);
  assert.doesNotMatch(app.text(), /기록 없음(?!.)/, "no bare 기록 없음");
  assert.doesNotMatch(app.text(), /Pirate Weather[^가-힣]*0점/, "no made-up zero");
  // Unknown days stay unknown.
  assert.match(app.text(), /예보 기록 없음/);
  assert.match(app.text(), /관측 기록 없음/);
  assert.equal((app.text().match(/견줄 수 없어요/g) ?? []).length, 2);
  await app.unmount();
});

test("a real tie keeps competition ranks and says no single leader is named", async () => {
  const daily = {
    ...readyGrades.daily!,
    status: "tie" as const,
    rows: readyGrades.daily!.rows.map((row, index) => ({ ...row, score: [90, 90, 86, 83, 79][index], rank: [1, 1, 3, 4, 5][index] })),
  };
  const app = await mount({ path: `/grades${SEOUL_QUERY}`, page: "grades", respond: () => json(seoulForecast({ grades: { ...readyGrades, daily, leader: null } })) });
  const ranks = [...app.container.querySelectorAll("section[aria-labelledby=g-daily] .gr-rk")].map((node) => node.textContent);
  assert.deepEqual(ranks, ["1위", "1위", "3위", "4위", "5위"]);
  assert.match(app.text(), /점수가 같은 곳이 있어서 한 곳만 꼽지 않아요/);
  await app.unmount();
});

test("the 채점 방식 explains the score, the gate and the sample behind this place's tables", async () => {
  const app = await mount({ path: `/grades/method${SEOUL_QUERY}`, page: "method" });
  assert.match(app.text(), /채점 방식/);
  assert.match(app.text(), /2026년 12월 4일 기준 · 최근 30일/);
  assert.match(app.text(), /11월 5일부터 12월 4일까지/, "the comparison period is a real date range");
  assert.match(app.text(), /견준 날30일/);
  assert.match(app.text(), /그중 비 온 날9일/);
  assert.match(app.text(), /견준 칸240칸/);
  assert.match(app.text(), /그중 비 온 칸31칸/);
  assert.match(app.text(), /0점은 .*평소 비가 오는 정도만 알고/);
  assert.match(app.text(), /100점은 완벽하게 맞혔다/);
  assert.match(app.text(), /최근 30일/);
  assert.match(app.text(), /16일 이상/);
  assert.match(app.text(), /비 온 날이 3일 이상 있어야 순위를 정해요/);
  assert.match(app.text(), /예시/, "illustrative numbers are marked as examples");
  assert.match(app.text(), /오늘비 답의 비중을 이 점수로 정하지는 않아요/, "grades never set the weights");
  assert.match(app.text(), /오늘과 내일의 하루 예보는\s*다섯 곳을 똑같이 반영해요/, "equal mode says so");
  const back = app.container.querySelector<HTMLAnchorElement>(".m-back a");
  assert.equal(new URL(back!.href, "http://localhost").pathname, "/grades");
  assert.deepEqual([...new URL(back!.href, "http://localhost").searchParams], [...new URLSearchParams(SEOUL_QUERY)]);
  await app.unmount();
});

test("the 채점 방식 with learned weights says only tomorrow is weighted", async () => {
  const app = await mount({ path: `/grades/method${SEOUL_QUERY}`, page: "method", respond: () => json(seoulForecast({ blendMode: "learned" })) });
  assert.match(app.text(), /내일 하루 예보는 이 관측소의 최근 기록에 따라 비중을 달리해요/);
  assert.match(app.text(), /오늘 하루 예보는 다섯 곳을 똑같이 반영해요/);
  await app.unmount();
});

test("seed weighting is never described as learned on the 채점 방식", async () => {
  const app = await mount({ path: `/grades/method${SEOUL_QUERY}`, page: "method", respond: () => json(seoulForecast({ blendMode: "seed" })) });
  assert.match(app.text(), /지난 모델 기록을 일부 참고해 비중을 정해요/);
  assert.doesNotMatch(app.text(), /최근 기록에 따라 비중을 달리해요/);
  await app.unmount();
});

test("a provider scored outside the matched set keeps its record and gets no rank or score", async () => {
  const daily = {
    ...readyGrades.daily!,
    rows: [...readyGrades.daily!.rows.slice(0, 4), { ...readyGrades.daily!.rows[4], state: "unmatched" as const, score: null, rank: null, caughtPct: null, needlessPct: null, units: 12 }],
  };
  const app = await mount({ path: `/grades${SEOUL_QUERY}`, page: "grades", respond: () => json(seoulForecast({ grades: { ...readyGrades, daily } })) });
  const last = app.container.querySelector("section[aria-labelledby=g-daily] .rank li:last-child")!;
  assert.match(last.textContent ?? "", /WeatherAPI12일 기록 · 다른 곳과 같은 기간으로 견주지 못해 순위에서 빠졌어요/);
  assert.equal(last.querySelector(".gr-rk")?.textContent, "");
  assert.equal(last.querySelector(".sc"), null);
  assert.doesNotMatch(last.textContent ?? "", /없어요/);
  await app.unmount();
});

test("the 채점 방식 with thin, missing or unreadable records says so and never prints zeros", async () => {
  const thin = await mount({ path: `/grades/method${SEOUL_QUERY}`, page: "method", respond: () => json(seoulForecast({ grades: thinGrades })) });
  assert.match(thin.text(), /견준 날9일/);
  assert.match(thin.text(), /기록이 모자라서 아직 순위를 매기지 않았어요/);
  assert.match(thin.text(), /아직 맞춰 볼 기록이 없어요/, "the absent 3-hour table is not a count of zero");
  assert.doesNotMatch(thin.text(), /견준 칸0칸/);
  await thin.unmount();
  const unavailable = { ...thinGrades, status: "unavailable" as const, asOf: null, daily: null, hourly: null, recentDays: [] };
  const broken = await mount({ path: `/grades/method${SEOUL_QUERY}`, page: "method", respond: () => json(seoulForecast({ grades: unavailable })) });
  assert.match(broken.text(), /기록을 지금 불러오지 못했어요/);
  assert.doesNotMatch(broken.text(), /견준 날\d/);
  await broken.unmount();
});

test("the 채점 방식 with no place chosen still explains the method without asking the server", async () => {
  const app = await mount({ path: "/grades/method", page: "method" });
  assert.match(app.text(), /지역을 고르면 그 지역에서 견준 날 수를 함께 보여드려요/);
  assert.match(app.text(), /16일 이상/);
  assert.equal(app.forecastBodies.length, 0);
  await app.unmount();
});

test("with thin evidence the 성적표 shows no ranking and no score, and says so calmly", async () => {
  const app = await mount({ path: `/grades${SEOUL_QUERY}`, page: "grades", respond: () => json(seoulForecast({ grades: thinGrades })) });
  assert.match(app.text(), /아직 성적을 매기는 중이에요/);
  assert.doesNotMatch(app.text(), /\d위/);
  assert.doesNotMatch(app.text(), /\d+점(?!은|에서|까지)/, "no score is printed; only the method text names the 0 to 100 scale");
  assert.equal(app.container.querySelectorAll(".sc").length, 0);
  assert.match(app.text(), /9일 기록/);
  assert.match(app.text(), /기록이 짧거나 비 온 날이 적어서/);
  assert.ok(app.container.querySelector('a[href^="/grades/method"]'), "the method is still one tap away");
  await app.unmount();
});

test("unreadable hourly records keep the daily ranking and say the 3-hour table could not be read", async () => {
  const grades = { ...readyGrades, hourly: null };
  const app = await mount({ path: `/grades${SEOUL_QUERY}`, page: "grades", respond: () => json(seoulForecast({ grades })) });
  assert.match(app.text(), /1위/);
  assert.match(app.text(), /3시간 단위 기록을 지금 불러오지 못했어요/);
  assert.doesNotMatch(app.text(), /모으는 중|쌓이면/);
  await app.unmount();
});

test("a 성적표 the server did not send is the still-collecting state, never an empty table of zeros", async () => {
  const app = await mount({ path: `/grades${SEOUL_QUERY}`, page: "grades", respond: () => json(seoulForecast({ grades: "missing" })) });
  assert.match(app.text(), /성적표를 준비하고 있어요/);
  assert.equal(app.container.querySelectorAll(".rank").length, 0);
  assert.equal(app.container.querySelectorAll(".sc").length, 0);
  assert.doesNotMatch(app.text(), /\d+점(?!은|에서|까지)/);
  await app.unmount();
});

test("unreadable records are not presented as a dry spell", async () => {
  const unavailable = { ...thinGrades, status: "unavailable" as const, asOf: null, daily: null, hourly: null, recentDays: [] };
  const app = await mount({ path: `/grades${SEOUL_QUERY}`, page: "grades", respond: () => json(seoulForecast({ grades: unavailable })) });
  assert.match(app.text(), /기록을 지금 불러오지 못했어요/);
  assert.doesNotMatch(app.text(), /비 안 왔어요|비 소식 없어요/);
  await app.unmount();
});

test("the 성적표 with no place chosen asks for one instead of guessing", async () => {
  const app = await mount({ path: "/grades", page: "grades" });
  assert.match(app.text(), /지역을 고른 뒤에 볼 수 있어요/);
  assert.equal(app.forecastBodies.length, 0);
  await app.unmount();
});
