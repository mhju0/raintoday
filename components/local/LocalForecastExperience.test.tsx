import assert from "node:assert/strict";
import test from "node:test";
import type { Root } from "react-dom/client";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});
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
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const {
  LocationChooser,
  COMPARED_PROVIDER_NAMES,
  VERIFICATION_STATION_COUNT,
  default: LocalForecastExperience,
} = await import("./LocalForecastExperience");
const { EXAMPLE_FORECAST_LOCATIONS } = await import("../../lib/exampleLocations.ts");

function kakaoResult(input: {
  id: string;
  name: string;
  label: string;
  latitude: number;
  longitude: number;
}) {
  return {
    ...input,
    elevationM: null,
    kind: "administrative-area" as const,
    administrativeCode: input.id,
    source: "kakao" as const,
  };
}

async function changeInput(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(
    dom.window.HTMLInputElement.prototype,
    "value",
  )?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
}

async function settleDebounce(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
}

async function mountChooser(fetchImpl: typeof fetch) {
  globalThis.fetch = fetchImpl;
  document.body.replaceChildren();
  const container = document.createElement("div");
  document.body.append(container);
  const choices: Array<{
    name: string;
    latitude: number;
    longitude: number;
    elevationM: number | null;
  }> = [];
  let root: Root | null = null;
  await act(async () => {
    root = createRoot(container);
    root.render(<LocationChooser onChoose={(input) => choices.push(input)} />);
  });
  return {
    choices,
    input: container.querySelector<HTMLInputElement>("[role=combobox]")!,
    container,
    async cleanup() {
      await act(async () => root?.unmount());
    },
  };
}

test("keyboard navigation selects one fully qualified duplicate candidate", async () => {
  const view = await mountChooser(async () => Response.json({
    results: [
      kakaoResult({
        id: "1168058000",
        name: "삼성1동",
        label: "서울특별시 강남구 삼성1동",
        latitude: 37.5143,
        longitude: 127.0628,
      }),
      kakaoResult({
        id: "3011063000",
        name: "삼성동",
        label: "대전광역시 동구 삼성동",
        latitude: 36.3442,
        longitude: 127.4227,
      }),
    ],
  }));

  await changeInput(view.input, "삼성동");
  await settleDebounce();
  assert.deepEqual(
    [...view.container.querySelectorAll("[role=option]")].map((option) => option.textContent),
    ["서울특별시 강남구 삼성1동대표 위치", "대전광역시 동구 삼성동대표 위치"],
  );

  await act(async () => {
    view.input.dispatchEvent(new dom.window.KeyboardEvent("keydown", {
      bubbles: true,
      key: "ArrowDown",
    }));
  });
  await act(async () => {
    view.input.dispatchEvent(new dom.window.KeyboardEvent("keydown", {
      bubbles: true,
      key: "Enter",
    }));
  });
  // The whole label travels to the dashboard, not the leaf. Dozens of Korean
  // towns have a 삼성동, so "삼성동" alone could not confirm the right place.
  assert.equal(view.choices[0]?.name, "대전광역시 동구 삼성동");
  await view.cleanup();
});

test("a stale response cannot replace results for the newer query", async () => {
  let resolveFirst: ((response: Response) => void) | undefined;
  const view = await mountChooser(async (input) => {
    const query = new URL(String(input), "http://localhost").searchParams.get("q");
    if (query === "삼성동") {
      return new Promise<Response>((resolve) => {
        resolveFirst = resolve;
      });
    }
    return Response.json({
      results: [kakaoResult({
        id: "1100000000",
        name: "서울특별시",
        label: "서울특별시",
        latitude: 37.5665,
        longitude: 126.978,
      })],
    });
  });

  await changeInput(view.input, "삼성동");
  await settleDebounce();
  await changeInput(view.input, "서울시");
  await settleDebounce();
  assert.match(view.container.textContent ?? "", /서울특별시/);

  await act(async () => {
    resolveFirst?.(Response.json({
      results: [kakaoResult({
        id: "1168058000",
        name: "삼성1동",
        label: "서울특별시 강남구 삼성1동",
        latitude: 37.5143,
        longitude: 127.0628,
      })],
    }));
    await Promise.resolve();
  });
  assert.equal(view.container.querySelectorAll("[role=option]").length, 1);
  assert.equal(view.container.querySelector("[role=option]")?.textContent?.startsWith("서울특별시"), true);
  await view.cleanup();
});

test("empty and failed searches expose distinct status and retry UI", async () => {
  let shouldFail = false;
  const view = await mountChooser(async () => {
    if (shouldFail) throw new Error("provider unavailable");
    return Response.json({ results: [] });
  });

  await changeInput(view.input, "없는동");
  await settleDebounce();
  assert.match(view.container.textContent ?? "", /일치하는 행정구역을 찾지 못했어요/);
  assert.equal(view.container.querySelector(".local-form-status button"), null);

  shouldFail = true;
  await changeInput(view.input, "오류동");
  await settleDebounce();
  assert.match(view.container.textContent ?? "", /지역 검색이 잠시 원활하지 않아요/);
  assert.equal(view.container.querySelector(".local-form-status button")?.textContent, "다시 시도");
  shouldFail = false;
  await act(async () => view.container.querySelector<HTMLButtonElement>(".local-form-status button")!.click());
  await settleDebounce();
  assert.equal(view.input.value, "오류동", "retry keeps the same query");
  assert.match(view.container.textContent ?? "", /일치하는 행정구역을 찾지 못했어요/);
  assert.equal(view.container.querySelector(".local-form-status button"), null);
  await view.cleanup();
});

test("device accuracy is displayed but not sent to the forecast API", async () => {
  let requestBody = "";
  globalThis.fetch = async (_input, init) => {
    requestBody = String(init?.body ?? "");
    return Response.json({
      generatedAt: "2026-08-14T00:00:00.000Z",
      locationName: "현재 위치",
      targetDate: "2026-08-15",
      recommendation: {
        precipitationProbability: 30,
        precipitationAmountMm: 0,
        amountProviderCount: 4,
        temperatureMax: 30,
        temperatureMin: 22,
        condition: "clear",
      },
      outlook: [],
      blendMode: "equal",
      comparedProviderCount: 0,
      influence: [],
      evidence: {
        status: "unavailable",
        statusLabel: "근거 준비 중",
        proximity: null,
        station: null,
        comparisonSampleCount: 0,
        emptyMessage: "지역 성능 데이터베이스를 연결하면 이곳에 실제 비교가 표시됩니다.",
        scores: [],
        seedScores: [],
        benchmark: null,
      },
    });
  };
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: {
      getCurrentPosition(success: PositionCallback) {
        success({
          coords: {
            latitude: 37.5,
            longitude: 127,
            altitude: null,
            accuracy: 27,
          },
        } as GeolocationPosition);
      },
    },
  });

  document.body.replaceChildren();
  const container = document.createElement("div");
  document.body.append(container);
  let root: Root | null = null;
  await act(async () => {
    root = createRoot(container);
    root.render(<LocalForecastExperience />);
  });
  const locationButton = [...container.querySelectorAll("button")]
    .find((button) => button.textContent?.includes("내 위치로 보기"));
  await act(async () => {
    locationButton?.click();
    await Promise.resolve();
  });

  assert.match(container.querySelector(".local-strip-place")?.textContent ?? "", /위치 오차 약 30 m/);
  // The horizontal-accuracy estimate is shown to the user but must never reach
  // the server, so assert on the whole body rather than on one absent key.
  assert.deepEqual(
    Object.keys(JSON.parse(requestBody)).sort(),
    ["elevationM", "latitude", "longitude", "name"],
  );
  await act(async () => root?.unmount());
});

test("a rejected query is not reported as a temporary outage", async () => {
  const view = await mountChooser(async () =>
    Response.json({ error: "invalid_query" }, { status: 400 }),
  );

  await changeInput(view.input, "가".repeat(90));
  await settleDebounce();

  const text = view.container.textContent ?? "";
  assert.doesNotMatch(text, /잠시 원활하지 않아요/, "a 400 is not an outage");
  assert.match(text, /검색어/, "the user is told the query itself was rejected");
  assert.equal(
    view.container.querySelector(".local-form-status button"),
    null,
    "retrying an identical rejected query cannot help",
  );
  await view.cleanup();
});

function forecastPayload(overrides: Record<string, unknown> = {}) {
  return {
    generatedAt: "2026-08-17T00:00:00.000Z",
    locationName: "서울특별시 강남구 역삼1동",
    targetDate: "2026-08-18",
    current: {
      temperature: 27.4,
      apparentTemperature: 30,
      condition: "partly-cloudy",
      observedAt: "2026-08-17T09:00:00+09:00",
      sourceName: "Open-Meteo",
    },
    cohortLabel: "오전 6시 발표 기준",
    today: {
      date: "2026-08-17",
      precipitationProbability: 85,
      precipitationAmountMm: 2.7,
      amountProviderCount: 4,
      temperatureMax: 28,
      temperatureMin: 23,
      condition: "rain",
    },
    recommendation: {
      precipitationProbability: 41,
      precipitationAmountMm: 0.7,
      amountProviderCount: 4,
      temperatureMax: 31,
      temperatureMin: 23,
      condition: "drizzle",
    },
    outlook: [],
    blendMode: "equal",
    comparedProviderCount: 4,
    influence: [
      { id: "open-meteo", name: "Open-Meteo", probability: 31, influence: 0.25 },
      { id: "kma", name: "기상청", probability: 57, influence: 0.25 },
    ],
    evidence: {
      status: "unavailable",
      statusLabel: "근거 준비 중",
      proximity: null,
      station: null,
      comparisonSampleCount: 0,
      emptyMessage: "이 지역의 최근 성능 기록이 아직 없어, 서비스를 똑같은 비중으로 평균했습니다.",
      emptyDetail: null,
      scores: [],
      seedScores: [],
      benchmark: null,
    },
    ...overrides,
  };
}

async function mountExperience(fetchImpl: typeof fetch) {
  globalThis.fetch = fetchImpl;
  window.history.replaceState(null, "", window.location.href);
  document.body.replaceChildren();
  const container = document.createElement("div");
  document.body.append(container);
  let root: Root | null = null;
  await act(async () => {
    root = createRoot(container);
    root.render(<LocalForecastExperience />);
  });
  return {
    container,
    async cleanup() {
      await act(async () => root?.unmount());
      window.localStorage.clear();
      dom.reconfigure({ url: "http://localhost/" });
    },
  };
}

test("Escape collapses the suggestion list without destroying it", async () => {
  const view = await mountChooser(async () => Response.json({
    results: [kakaoResult({
      id: "1168058000",
      name: "삼성1동",
      label: "서울특별시 강남구 삼성1동",
      latitude: 37.5143,
      longitude: 127.0628,
    })],
  }));

  await changeInput(view.input, "삼성동");
  await settleDebounce();
  assert.equal(view.container.querySelectorAll("[role=option]").length, 1);

  await act(async () => {
    view.input.dispatchEvent(new dom.window.KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
  });
  assert.equal(view.container.querySelectorAll("[role=option]").length, 0, "Escape collapses");

  // The matches still exist, so ArrowDown brings them back. Previously the only
  // way to see them again was to retype the whole query.
  await act(async () => {
    view.input.dispatchEvent(new dom.window.KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" }));
  });
  assert.equal(view.container.querySelectorAll("[role=option]").length, 1, "ArrowDown reopens");
  assert.equal(view.input.value, "삼성동", "the query was never cleared");
  await view.cleanup();
});

test("an unconfigured search is not offered a retry that cannot succeed", async () => {
  const view = await mountChooser(async () =>
    Response.json({ error: "search_not_configured" }, { status: 503 }),
  );

  await changeInput(view.input, "역삼동");
  await settleDebounce();

  const text = view.container.textContent ?? "";
  assert.doesNotMatch(text, /잠시 원활하지 않아요/, "configuration is not an outage");
  assert.match(text, /내 위치로 보기/, "the user is pointed at the path that still works");
  assert.equal(view.container.querySelector(".local-form-status button"), null);
  await view.cleanup();
});

test("a coordinate outside Korea is not reported as a temporary failure", async () => {
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: {
      getCurrentPosition(success: PositionCallback) {
        success({
          coords: { latitude: 48.8566, longitude: 2.3522, altitude: null, accuracy: 20 },
        } as GeolocationPosition);
      },
    },
  });
  const view = await mountExperience(async () =>
    Response.json({ error: "invalid_location" }, { status: 400 }),
  );

  const locationButton = [...view.container.querySelectorAll("button")]
    .find((button) => button.textContent?.includes("내 위치로 보기"));
  await act(async () => {
    locationButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

  const text = view.container.textContent ?? "";
  assert.match(text, /서비스 지역 밖/, "the user learns the coordinate itself is out of range");
  assert.doesNotMatch(text, /잠시 후 다시 시도/, "a rejected coordinate never becomes valid by waiting");
  await view.cleanup();
});

test("the last location is restored on the next visit without any interaction", async () => {
  window.localStorage.setItem(
    "raintoday.last-location.v1",
    JSON.stringify({
      name: "현재 위치",
      latitude: 37.5006,
      longitude: 127.0364,
      elevationM: null,
      selection: { kind: "device", accuracyM: 18 },
    }),
  );
  let requests = 0;
  const view = await mountExperience(async () => {
    requests += 1;
    return Response.json(forecastPayload());
  });

  assert.equal(requests, 1, "the stored location is fetched on mount");
  assert.equal(view.container.querySelector("#location-heading"), null, "the chooser is skipped");
  assert.ok(view.container.querySelector("#forecast-heading"), "the forecast is already showing");
  await view.cleanup();
});

test("a device coordinate is never written into the address bar", async () => {
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: {
      getCurrentPosition(success: PositionCallback) {
        success({
          coords: { latitude: 37.5006, longitude: 127.0364, altitude: null, accuracy: 18 },
        } as GeolocationPosition);
      },
    },
  });
  const view = await mountExperience(async () => Response.json(forecastPayload()));

  const locationButton = [...view.container.querySelectorAll("button")]
    .find((button) => button.textContent?.includes("내 위치로 보기"));
  await act(async () => {
    locationButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

  assert.ok(view.container.querySelector("#forecast-heading"), "the forecast rendered");
  // A precise position in the URL would leak into history and any shared link.
  assert.equal(window.location.search, "", "no coordinates in the query string");
  const recordLinks = [...view.container.querySelectorAll<HTMLAnchorElement>('a[href^="/behind-the-data"]')];
  assert.ok(recordLinks.length > 0);
  for (const link of recordLinks) {
    const params = new URL(link.href).searchParams;
    assert.equal(params.get("station"), "none");
    assert.deepEqual([...params.keys()], ["station", "entry"]);
  }
  assert.equal(window.history.state.location, undefined);
  // Remembered, but no finer than the forecast grid can use: a raw fix would
  // pinpoint a dwelling, and anything on this origin can read the store.
  const stored = JSON.parse(window.localStorage.getItem("raintoday.last-location.v1") ?? "{}");
  assert.equal(stored.latitude, 37.501, "coarsened to ~110 m before it is written");
  assert.equal(stored.longitude, 127.036);
  await view.cleanup();
});

test("a shareable area link renders that place without touching stored state", async () => {
  dom.reconfigure({
    url: "http://localhost/?lat=37.51430&lon=127.06280&name=%EC%84%9C%EC%9A%B8%20%EA%B0%95%EB%82%A8&area=h",
  });
  let body = "";
  const view = await mountExperience(async (_input, init) => {
    body = String(init?.body ?? "");
    return Response.json(forecastPayload());
  });

  assert.ok(view.container.querySelector("#forecast-heading"), "the link alone produced a forecast");
  assert.match(body, /37\.5143/, "the linked coordinate was requested");
  // Someone else's link must not overwrite the place this device saved.
  assert.equal(window.localStorage.getItem("raintoday.last-location.v1"), null);
  await view.cleanup();
});

test("equal weighting is stated in words instead of drawn as identical bars", async () => {
  window.localStorage.setItem(
    "raintoday.last-location.v1",
    JSON.stringify({
      name: "현재 위치",
      latitude: 37.5006,
      longitude: 127.0364,
      elevationM: null,
      selection: { kind: "device", accuracyM: 18 },
    }),
  );
  const view = await mountExperience(async () => Response.json(forecastPayload()));

  const text = view.container.textContent ?? "";
  assert.match(text, /똑같은 비중으로/, "the fallback is named");
  assert.equal(
    view.container.querySelectorAll(".local-weight-track").length,
    0,
    "no influence bars are drawn when every weight is identical",
  );
  // The per-provider spread is what actually carries information here.
  assert.match(text, /31%/);
  assert.match(text, /57%/);
  await view.cleanup();
});

test("observed conditions and tomorrow's condition both reach the screen", async () => {
  window.localStorage.setItem(
    "raintoday.last-location.v1",
    JSON.stringify({
      name: "현재 위치",
      latitude: 37.5006,
      longitude: 127.0364,
      elevationM: null,
      selection: { kind: "device", accuracyM: 18 },
    }),
  );
  const view = await mountExperience(async () => Response.json(forecastPayload()));

  assert.match(view.container.querySelector(".local-strip-now")?.textContent ?? "", /27°/);
  assert.match(view.container.querySelector(".local-strip-now")?.textContent ?? "", /구름 조금/);
  // The two day cards are two different calculations, so each carries its own
  // sky rather than sharing one condition line.
  const cards = view.container.querySelectorAll(".local-day");
  assert.match(cards[0].textContent ?? "", /비/);
  assert.match(cards[1].textContent ?? "", /이슬비/);
  await view.cleanup();
});

test("one live region survives the swap and announces the arrival", async () => {
  window.localStorage.setItem(
    "raintoday.last-location.v1",
    JSON.stringify({
      name: "현재 위치",
      latitude: 37.5006,
      longitude: 127.0364,
      elevationM: null,
      selection: { kind: "device", accuracyM: 18 },
    }),
  );
  const view = await mountExperience(async () => Response.json(forecastPayload()));
  const live = view.container.querySelector("[aria-live=polite]");

  assert.ok(live, "the region is mounted outside the views that swap");
  assert.match(live?.textContent ?? "", /역삼1동/);
  await view.cleanup();
});

function stubGeolocation(latitude: number, longitude: number): void {
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: {
      getCurrentPosition(success: PositionCallback) {
        success({
          coords: { latitude, longitude, altitude: null, accuracy: 18 },
        } as GeolocationPosition);
      },
    },
  });
}

test("a forecast that resolves after the user leaves does not paint over the chooser", async () => {
  stubGeolocation(37.5006, 127.0364);
  let release: (() => void) | null = null;
  const view = await mountExperience(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return Response.json(forecastPayload());
  });

  const locationButton = [...view.container.querySelectorAll("button")]
    .find((button) => button.textContent?.includes("내 위치로 보기"));
  await act(async () => {
    locationButton?.click();
    await Promise.resolve();
  });
  assert.ok(view.container.querySelector(".local-loading"), "the loading screen is showing");

  // Leave while the request is still in flight.
  const header = view.container.querySelector<HTMLButtonElement>(".local-site-header button");
  await act(async () => {
    header?.click();
    await Promise.resolve();
  });
  assert.ok(view.container.querySelector("#location-heading"), "back on the chooser");

  await act(async () => {
    release?.();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

  assert.equal(
    view.container.querySelector("#forecast-heading"),
    null,
    "the abandoned response must not replace the view the user chose",
  );
  assert.ok(view.container.querySelector("#location-heading"), "still the chooser");
  await view.cleanup();
});

test("Back returns to a device forecast whose URL is identical to the chooser's", async () => {
  stubGeolocation(37.5006, 127.0364);
  const view = await mountExperience(async () => Response.json(forecastPayload()));

  const locationButton = [...view.container.querySelectorAll("button")]
    .find((button) => button.textContent?.includes("내 위치로 보기"));
  await act(async () => {
    locationButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  assert.ok(view.container.querySelector("#forecast-heading"), "forecast showing");

  const reset = [...view.container.querySelectorAll(".local-strip-now button")][0];
  await act(async () => {
    (reset as HTMLButtonElement).click();
    await Promise.resolve();
  });
  assert.ok(view.container.querySelector("#location-heading"), "chooser showing");

  // A device fix carries no query string, so only the pushed history state can
  // tell this entry apart from the chooser's.
  await act(async () => {
    window.history.back();
    await new Promise((resolve) => setTimeout(resolve, 120));
  });

  assert.ok(
    view.container.querySelector("#forecast-heading"),
    "Back reached the forecast rather than another chooser",
  );
  await view.cleanup();
});

test("a coordinate that fails is never saved for the next visit", async () => {
  stubGeolocation(48.8566, 2.3522);
  const view = await mountExperience(async () =>
    Response.json({ error: "invalid_location" }, { status: 400 }),
  );

  const locationButton = [...view.container.querySelectorAll("button")]
    .find((button) => button.textContent?.includes("내 위치로 보기"));
  await act(async () => {
    locationButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

  assert.match(view.container.textContent ?? "", /서비스 지역 밖/);
  // Saving before the request resolved made a rejected coordinate reproduce its
  // own dead-end error on every later visit.
  assert.equal(window.localStorage.getItem("raintoday.last-location.v1"), null);
  await view.cleanup();
});

test("a transient failure offers a retry and keeps the saved location", async () => {
  window.localStorage.setItem(
    "raintoday.last-location.v1",
    JSON.stringify({
      name: "역삼1동",
      latitude: 37.5006,
      longitude: 127.0364,
      elevationM: null,
      selection: { kind: "device", accuracyM: 18 },
    }),
  );
  let attempts = 0;
  const view = await mountExperience(async () => {
    attempts += 1;
    return attempts === 1
      ? Response.json({ error: "forecast_unavailable" }, { status: 503 })
      : Response.json(forecastPayload());
  });

  const retry = [...view.container.querySelectorAll("button")]
    .find((button) => button.textContent === "다시 시도");
  assert.ok(retry, "a retryable failure offers a retry");
  assert.ok(
    window.localStorage.getItem("raintoday.last-location.v1"),
    "a provider being briefly down says nothing about the location",
  );

  await act(async () => {
    retry?.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  assert.ok(view.container.querySelector("#forecast-heading"), "the retry recovered");
  await view.cleanup();
});

test("an out-of-area failure offers no retry", async () => {
  stubGeolocation(48.8566, 2.3522);
  const view = await mountExperience(async () =>
    Response.json({ error: "invalid_location" }, { status: 400 }),
  );
  const locationButton = [...view.container.querySelectorAll("button")]
    .find((button) => button.textContent?.includes("내 위치로 보기"));
  await act(async () => {
    locationButton?.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });

  assert.equal(
    [...view.container.querySelectorAll("button")].find((b) => b.textContent === "다시 시도"),
    undefined,
    "the same coordinate can never become valid",
  );
  await view.cleanup();
});

test("dismissing someone else's link leaves this device's saved location alone", async () => {
  window.localStorage.setItem(
    "raintoday.last-location.v1",
    JSON.stringify({
      name: "역삼1동",
      latitude: 37.5006,
      longitude: 127.0364,
      elevationM: null,
      selection: { kind: "device", accuracyM: 18 },
    }),
  );
  dom.reconfigure({
    url: "http://localhost/?lat=36.34420&lon=127.42270&name=%EB%8C%80%EC%A0%84%20%EB%8F%99%EA%B5%AC&area=h",
  });
  const view = await mountExperience(async () => Response.json(forecastPayload()));

  const reset = [...view.container.querySelectorAll(".local-strip-now button")][0];
  await act(async () => {
    (reset as HTMLButtonElement).click();
    await Promise.resolve();
  });

  assert.match(
    window.localStorage.getItem("raintoday.last-location.v1") ?? "",
    /역삼1동/,
    "the user's own place survives dismissing a shared one",
  );
  await view.cleanup();
});

test("a link stripped of its coordinates lands on the chooser, not an error", async () => {
  dom.reconfigure({ url: "http://localhost/?name=%EC%84%9C%EC%9A%B8" });
  let requested = 0;
  const view = await mountExperience(async () => {
    requested += 1;
    return Response.json(forecastPayload());
  });

  // Number(null) is 0, which would have requested a forecast for (0, 0).
  assert.equal(requested, 0, "no forecast is requested for a malformed link");
  assert.ok(view.container.querySelector("#location-heading"), "the chooser is shown");
  await view.cleanup();
});

test("a provider with no seven-day record is not ranked against ones that have it", async () => {
  window.localStorage.setItem(
    "raintoday.last-location.v1",
    JSON.stringify({
      name: "역삼1동",
      latitude: 37.5006,
      longitude: 127.0364,
      elevationM: null,
      selection: { kind: "device", accuracyM: 18 },
    }),
  );
  const view = await mountExperience(async () => Response.json(forecastPayload({
    evidence: {
      status: "active",
      statusLabel: "가중치 반영 중",
      proximity: "local",
      station: { id: "108", name: "서울", distanceKm: 3.2 },
      comparisonSampleCount: 40,
      emptyMessage: null,
      emptyDetail: null,
      scores: [
        // No recent record, but the best 30-day score — this must not win a
        // ranking presented under a 최근 7일 heading.
        { id: "kma", name: "기상청", last7DaysBrier: null, windowBrier: 0.12, windowSampleCount: 30, misses: 1, falseAlarms: 1, rainyAmountMae: null, rainyAmountSampleCount: 0 },
        { id: "open-meteo", name: "Open-Meteo", last7DaysBrier: 0.2, windowBrier: 0.3, windowSampleCount: 40, misses: 4, falseAlarms: 2, rainyAmountMae: 1.5, rainyAmountSampleCount: 9 },
      ],
      seedScores: [],
      benchmark: null,
    },
  })));

  const rows = [...view.container.querySelectorAll(".local-score-table:not(.is-raw) .local-score-row")]
    .slice(1)
    .map((row) => [...row.children].map((cell) => cell.textContent));

  assert.deepEqual(rows[0]?.[0], "Open-Meteo", "the only provider with a 7-day record leads");
  assert.equal(rows[0]?.[1], "1위");
  assert.equal(rows[0]?.[2], "0.20000");
  assert.match(view.container.querySelector(".local-score-table.is-raw")?.textContent ?? "", /60일 누락.*30일 비교/);
  assert.equal(rows[1]?.[0], "기상청");
  assert.equal(rows[1]?.[1], "최근 7일 기록 없음", "and the other is not given a rank");
  await view.cleanup();
});

test("the headline number is today's, not tomorrow's", async () => {
  window.localStorage.setItem(
    "raintoday.last-location.v1",
    JSON.stringify({
      name: "역삼1동", latitude: 37.5006, longitude: 127.0364,
      elevationM: null, selection: { kind: "device", accuracyM: 18 },
    }),
  );
  const view = await mountExperience(async () => Response.json(forecastPayload()));

  assert.equal(view.container.querySelector("#forecast-heading")?.textContent?.replace(/\u00a0/g, " "), "오늘 강수확률 85%");
  // 85 is today; 41 is tomorrow. Today leads because the two cards are read in
  // order, and someone opening a weather app is asking about today first.
  const values = [...view.container.querySelectorAll(".local-day-value")];
  assert.match(values[0].textContent ?? "", /85%/);
  assert.match(values[1].textContent ?? "", /41%/);
  await view.cleanup();
});

test("today's number is never presented as performance-weighted", async () => {
  window.localStorage.setItem(
    "raintoday.last-location.v1",
    JSON.stringify({
      name: "역삼1동", latitude: 37.5006, longitude: 127.0364,
      elevationM: null, selection: { kind: "device", accuracyM: 18 },
    }),
  );
  // Learned weighting is active, but it is trained and validated on next-day
  // forecasts only, so claiming it for today would assert unmeasured accuracy.
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({ blendMode: "learned" })),
  );

  const tags = [...view.container.querySelectorAll(".local-tag")];
  assert.match(tags[0].textContent ?? "", /동일 비중/);
  assert.doesNotMatch(tags[0].textContent ?? "", /성능 가중/);
  // Only tomorrow's card may claim the weighting, and it must say so on itself
  // rather than leaving the reader to infer which number it applies to.
  assert.match(tags[1].textContent ?? "", /성능 가중/);
  await view.cleanup();
});

test("the hero falls back to tomorrow when today is no longer published", async () => {
  window.localStorage.setItem(
    "raintoday.last-location.v1",
    JSON.stringify({
      name: "역삼1동", latitude: 37.5006, longitude: 127.0364,
      elevationM: null, selection: { kind: "device", accuracyM: 18 },
    }),
  );
  const view = await mountExperience(async () => Response.json(forecastPayload({ today: null })));

  assert.equal(view.container.querySelector("#forecast-heading")?.textContent?.replace(/\u00a0/g, " "), "내일 강수확률 41%");
  const cards = view.container.querySelectorAll(".local-day");
  assert.equal(cards.length, 1, "no empty 오늘 card when nobody still publishes today");
  assert.match(cards[0].textContent ?? "", /내일/);
  assert.match(view.container.querySelector(".local-day-value")?.textContent ?? "", /41%/);
  await view.cleanup();
});

test("an unnamed device fix shows its accuracy rather than repeating itself", async () => {
  window.localStorage.setItem(
    "raintoday.last-location.v1",
    JSON.stringify({
      name: "현재 위치", latitude: 37.5006, longitude: 127.0364,
      elevationM: null, selection: { kind: "device", accuracyM: 18 },
    }),
  );
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({ locationName: "현재 위치" })),
  );

  const place = view.container.querySelector(".local-strip-place")?.textContent ?? "";
  // "현재 위치 · 현재 기기 위치" told the reader nothing they did not already see.
  assert.doesNotMatch(place, /현재 기기 위치/);
  assert.match(place, /위치 오차 약 20 m/);
  await view.cleanup();
});

test("an unnamed device fix is qualified by its accuracy", async () => {
  window.localStorage.setItem(
    "raintoday.last-location.v1",
    JSON.stringify({
      name: "현재 위치", latitude: 37.5006, longitude: 127.0364,
      elevationM: null, selection: { kind: "device", accuracyM: 18 },
    }),
  );
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({ locationName: "현재 위치" })),
  );

  const meta = view.container.querySelector(".local-strip-place .local-strip-meta");
  assert.equal(meta?.textContent, "위치 오차 약 20 m");
  await view.cleanup();
});

test("a named device fix keeps its accuracy next to the place", async () => {
  window.localStorage.setItem(
    "raintoday.last-location.v1",
    JSON.stringify({
      name: "현재 위치", latitude: 37.5006, longitude: 127.0364,
      elevationM: null, selection: { kind: "device", accuracyM: 18 },
    }),
  );
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({ locationName: "서울특별시 강남구 역삼1동" })),
  );

  const meta = view.container.querySelector(".local-strip-place .local-strip-meta");
  assert.match(meta?.textContent ?? "", /위치 오차 약 20 m/);
  await view.cleanup();
});

test("a resolved place name keeps the provenance label", async () => {
  window.localStorage.setItem(
    "raintoday.last-location.v1",
    JSON.stringify({
      name: "현재 위치", latitude: 37.5006, longitude: 127.0364,
      elevationM: null, selection: { kind: "device", accuracyM: 18 },
    }),
  );
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({ locationName: "서울특별시 강남구 역삼1동" })),
  );

  const place = view.container.querySelector(".local-strip-place")?.textContent ?? "";
  assert.match(place, /서울특별시 강남구 역삼1동/);
  assert.match(place, /현재 기기 위치/, "with a real name, how we got it is useful");
  await view.cleanup();
});

test("the announcement names the day actually on screen", async () => {
  const seed = JSON.stringify({
    name: "역삼1동", latitude: 37.5006, longitude: 127.0364,
    elevationM: null, selection: { kind: "device", accuracyM: 18 },
  });

  window.localStorage.setItem("raintoday.last-location.v1", seed);
  const withToday = await mountExperience(async () => Response.json(forecastPayload()));
  assert.match(
    withToday.container.querySelector("[aria-live=polite]")?.textContent ?? "",
    /오늘 예보를 표시했습니다/,
    "saying 내일 while today is on screen misleads a screen-reader user",
  );
  await withToday.cleanup();

  window.localStorage.setItem("raintoday.last-location.v1", seed);
  const withoutToday = await mountExperience(async () =>
    Response.json(forecastPayload({ today: null })),
  );
  assert.match(
    withoutToday.container.querySelector("[aria-live=polite]")?.textContent ?? "",
    /내일 예보를 표시했습니다/,
  );
  await withoutToday.cleanup();
});

test("a collapsed row shows the 법정동 name instead of a jargon tag", async () => {
  const view = await mountChooser(async () => Response.json({
    results: [{
      ...kakaoResult({
        id: "1168058000",
        name: "삼성1동",
        label: "서울특별시 강남구 삼성1동",
        latitude: 37.5143,
        longitude: 127.0628,
      }),
      alternateName: "삼성동",
    }],
  }));

  await changeInput(view.input, "삼성동");
  await settleDebounce();

  const option = view.container.querySelector("[role=option]")?.textContent ?? "";
  assert.match(option, /서울특별시 강남구 삼성1동/);
  // Both names on one row: the two used to be separate candidates with
  // identical coordinates, so the choice between them changed nothing.
  assert.match(option, /법정동 삼성동/);
  assert.doesNotMatch(option, /행정구역|법정구역/);
  await view.cleanup();
});

test("the location button reports that it is working", async () => {
  let settle: ((position: GeolocationPosition) => void) | null = null;
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: {
      getCurrentPosition(success: PositionCallback) {
        settle = success;
      },
    },
  });
  const view = await mountExperience(async () => Response.json(forecastPayload()));

  const button = [...view.container.querySelectorAll("button")]
    .find((b) => b.textContent?.includes("내 위치로 보기")) as HTMLButtonElement;
  await act(async () => {
    button.click();
    await Promise.resolve();
  });

  const busy = [...view.container.querySelectorAll("button")]
    .find((b) => b.textContent?.includes("위치 확인 중")) as HTMLButtonElement | undefined;
  assert.ok(busy, "a high-accuracy fix can take 12s; the button must not look idle");
  assert.equal(busy?.getAttribute("aria-disabled"), "true");

  await act(async () => {
    settle?.({
      coords: { latitude: 37.5006, longitude: 127.0364, altitude: null, accuracy: 18 },
    } as GeolocationPosition);
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  assert.ok(view.container.querySelector("#forecast-heading"));
  await view.cleanup();
});

test("the chooser stays on screen while a forecast loads", async () => {
  let release: (() => void) | null = null;
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: {
      getCurrentPosition(success: PositionCallback) {
        success({
          coords: { latitude: 37.5006, longitude: 127.0364, altitude: null, accuracy: 18 },
        } as GeolocationPosition);
      },
    },
  });
  const view = await mountExperience(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return Response.json(forecastPayload());
  });

  const button = [...view.container.querySelectorAll("button")]
    .find((b) => b.textContent?.includes("내 위치로 보기")) as HTMLButtonElement;
  await act(async () => {
    button.click();
    await Promise.resolve();
  });

  // Unmounting the whole page left a black screen with one line on it.
  const chooser = view.container.querySelector(".local-chooser");
  assert.ok(chooser, "the chooser is still mounted under the overlay");
  assert.ok(chooser?.className.includes("is-busy"));
  assert.ok(view.container.querySelector(".local-loading.is-overlay"));
  assert.ok(
    view.container.querySelector(".local-loading .local-instrument-empty.is-waiting"),
    "the wait shows the empty instrument, never per-provider progress",
  );

  await act(async () => {
    release?.();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  assert.equal(view.container.querySelector(".local-chooser"), null, "replaced once ready");
  await view.cleanup();
});

test("a location saved before the rename is still restored", async () => {
  // The storage key moved with the product name. Dropping the old one would
  // have silently sent every returning visitor back to the empty chooser.
  window.localStorage.setItem(
    "seoulsky.last-location.v1",
    JSON.stringify({
      name: "역삼1동", latitude: 37.5006, longitude: 127.0364,
      elevationM: null, selection: { kind: "device", accuracyM: 18 },
    }),
  );
  let requests = 0;
  const view = await mountExperience(async () => {
    requests += 1;
    return Response.json(forecastPayload());
  });

  assert.equal(requests, 1, "the pre-rename location was read");
  assert.ok(view.container.querySelector("#forecast-heading"));
  await view.cleanup();
});

const SEED_LOCATION = JSON.stringify({
  name: "역삼1동", latitude: 37.5006, longitude: 127.0364,
  elevationM: null, selection: { kind: "device", accuracyM: 18 },
});

/**
 * A ribbon fixture. `reading` is what the view model derives from the blocks;
 * it is passed explicitly so a test can state the window it means to render
 * without re-deriving it here.
 */
function timeline(overrides: Record<string, unknown> = {}) {
  return {
    sourceName: "Open-Meteo",
    threshold: 40,
    blocks: [
      { label: "지금", rangeLabel: "9–12시", startHour: 9, endHour: 12, precipMax: 10, condition: "cloudy", wet: false, dayTag: null },
      { label: "오후", rangeLabel: "12–15시", startHour: 12, endHour: 15, precipMax: 75, condition: "rain", wet: true, dayTag: null },
      { label: "저녁", rangeLabel: "18–21시", startHour: 18, endHour: 21, precipMax: 40, condition: "rain", wet: true, dayTag: null },
    ],
    reading: {
      firstRun: {
        startIndex: 1, endIndex: 2, startHour: 12, endHour: 21, startLabel: "오후",
        startsTomorrow: false, durationHours: 6, endsWithinWindow: true, peakProbability: 75,
      },
      laterRun: null,
      peak: { probability: 75, rangeLabel: "12–15시", startsTomorrow: false },
    },
    ...overrides,
  };
}

test("the answer sentence names both ends of the rain window", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({ timeline: timeline() })),
  );

  // The series knows when rain starts and when it stops, so the sentence says
  // exactly that and nothing else.
  assert.equal(
    view.container.querySelector("#forecast-heading")?.textContent,
    "오후 12시부터 밤 9시까지 비 예상",
  );
  assert.equal(view.container.querySelectorAll(".local-ribbon-col").length, 3);
  await view.cleanup();
});

/** Eight contiguous three-hour blocks: the full 24-hour series a provider sends. */
function fullDay(precip: (index: number) => number | null) {
  return Array.from({ length: 8 }, (_, index) => {
    const startHour = (9 + index * 3) % 24;
    const probability = precip(index);
    return {
      label: "블록", rangeLabel: `${startHour}–${(startHour + 3) % 24}시`, startHour, endHour: (startHour + 3) % 24,
      precipMax: probability, condition: "cloudy", wet: (probability ?? 0) >= 40, dayTag: null,
    };
  });
}

test("a dry, fully published day says how long it covers, in plain words", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      timeline: timeline({
        blocks: fullDay(() => 10),
        reading: { firstRun: null, laterRun: null, peak: { probability: 10, rangeLabel: "9–12시", startsTomorrow: false } },
      }),
    })),
  );
  assert.equal(view.container.querySelector("#forecast-heading")?.textContent, "앞으로 24시간 비 예상 없음");
  await view.cleanup();
});

test("a dry day with an unpublished block never claims the full 24 hours", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      timeline: timeline({
        blocks: fullDay((index) => (index === 5 ? null : 10)),
        reading: { firstRun: null, laterRun: null, peak: { probability: 10, rangeLabel: "9–12시", startsTomorrow: false } },
      }),
    })),
  );
  assert.equal(view.container.querySelector("#forecast-heading")?.textContent, "발표된 시간대에 비 예상 없음");
  await view.cleanup();
});

test("a series with a gap between blocks never claims a length", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      timeline: timeline({
        blocks: fullDay(() => 10).filter((_, index) => index !== 3),
        reading: { firstRun: null, laterRun: null, peak: { probability: 10, rangeLabel: "9–12시", startsTomorrow: false } },
      }),
    })),
  );
  assert.equal(view.container.querySelector("#forecast-heading")?.textContent, "발표된 시간대에 비 예상 없음");
  await view.cleanup();
});

test("rain across the whole series reads as the whole series", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      timeline: timeline({
        blocks: fullDay(() => 80),
        reading: {
          firstRun: {
            startIndex: 0, endIndex: 7, startHour: 9, endHour: 9, startLabel: "블록",
            startsTomorrow: false, durationHours: 24, endsWithinWindow: false, peakProbability: 80,
          },
          laterRun: null,
          peak: { probability: 80, rangeLabel: "9–12시", startsTomorrow: false },
        },
      }),
    })),
  );
  assert.equal(view.container.querySelector("#forecast-heading")?.textContent, "앞으로 24시간 내내 비 예상");
  await view.cleanup();
});

test("a second rain window reads on the same 12-hour clock as the headline", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      timeline: timeline({
        reading: {
          firstRun: {
            startIndex: 1, endIndex: 1, startHour: 12, endHour: 15, startLabel: "오후",
            startsTomorrow: false, durationHours: 3, endsWithinWindow: true, peakProbability: 75,
          },
          laterRun: {
            startIndex: 2, endIndex: 2, startHour: 18, endHour: 21, startLabel: "저녁",
            startsTomorrow: false, durationHours: 3, endsWithinWindow: true, peakProbability: 40,
          },
          peak: { probability: 75, rangeLabel: "12–15시", startsTomorrow: false },
        },
      }),
    })),
  );
  const action = view.container.querySelector(".local-answer-action")?.textContent ?? "";
  assert.match(action, /이후 저녁 6시부터 다시 비가 예상됩니다/);
  assert.doesNotMatch(action, /18시/);
  await view.cleanup();
});

test("a run that never stops inside the series does not claim an end time", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      timeline: timeline({
        reading: {
          firstRun: {
            startIndex: 1, endIndex: 2, startHour: 12, endHour: 21, startLabel: "오후",
            startsTomorrow: false, durationHours: 6, endsWithinWindow: false, peakProbability: 75,
          },
          laterRun: null,
          peak: { probability: 75, rangeLabel: "12–15시", startsTomorrow: false },
        },
      }),
    })),
  );

  const heading = view.container.querySelector("#forecast-heading")?.textContent ?? "";
  assert.equal(heading, "오후 12시부터 비 예상");
  assert.doesNotMatch(heading, /까지/, "nothing published showed the rain stopping");
  await view.cleanup();
});

test("the ribbon says whose forecast it is, because it is not the blend", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({ timeline: timeline({ sourceName: "기상청" }) })),
  );

  assert.match(
    view.container.querySelector(".local-ribbon-src")?.textContent ?? "",
    /기상청/,
    "attributing the ribbon to the blend would overstate what the bars are",
  );
  await view.cleanup();
});

test("the rain window is marked on the ribbon, and only once rain is actually likely", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const dry = await mountExperience(async () =>
    Response.json(forecastPayload({
      timeline: timeline({
        blocks: [
          { label: "지금", rangeLabel: "9–12시", startHour: 9, endHour: 12, precipMax: 5, condition: "cloudy", wet: false, dayTag: null },
          { label: "오후", rangeLabel: "12–15시", startHour: 12, endHour: 15, precipMax: 22, condition: "cloudy", wet: false, dayTag: null },
        ],
        reading: {
          firstRun: null,
          laterRun: null,
          peak: { probability: 22, rangeLabel: "12–15시", startsTomorrow: false },
        },
      }),
    })),
  );
  // Marking the least-dry hour of a dry day reads as a rain warning.
  assert.equal(dry.container.querySelectorAll(".local-ribbon-col.is-wet").length, 0);
  assert.match(
    dry.container.querySelector("#forecast-heading")?.textContent ?? "",
    /^앞으로 6시간 비 예상 없음$/,
    "a short series names its own length, never 24 hours",
  );
  await dry.cleanup();

  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const wet = await mountExperience(async () =>
    Response.json(forecastPayload({ timeline: timeline() })),
  );
  const marked = wet.container.querySelectorAll(".local-ribbon-col.is-wet");
  assert.equal(marked.length, 2, "every block the rain covers is marked, not just the peak");
  assert.match(marked[0].textContent ?? "", /75%/);
  await wet.cleanup();
});

/**
 * A 24-hour series opened at `startHour`, eight three-hour blocks with the
 * given probabilities, and its reading worked out the way the view model does:
 * the first run of blocks at or above 40%.
 */
function seriesFrom(startHour: number, probabilities: number[]) {
  const blocks = probabilities.map((precipMax, index) => {
    const start = (startHour + index * 3) % 24;
    return {
      label: "블록", rangeLabel: `${start}–${(start + 3) % 24}시`, startHour: start, endHour: (start + 3) % 24,
      precipMax, precipSumMm: 0, condition: "cloudy", wet: precipMax >= 40,
      dayTag: index > 0 && start === 0 ? "9. 18. (화)" : null,
    };
  });
  const firstDay = blocks.findIndex((block) => block.dayTag);
  const tomorrowFrom = firstDay === -1 ? blocks.length : firstDay;
  const start = blocks.findIndex((block) => block.wet);
  let end = start;
  while (end >= 0 && end + 1 < blocks.length && blocks[end + 1].wet) end += 1;
  const peak = Math.max(...probabilities);
  return timeline({
    blocks,
    reading: {
      firstRun: start === -1 ? null : {
        startIndex: start, endIndex: end, startHour: blocks[start].startHour, endHour: blocks[end].endHour,
        startLabel: "블록", startsTomorrow: start >= tomorrowFrom, durationHours: (end - start + 1) * 3,
        endsWithinWindow: end < blocks.length - 1, peakProbability: Math.max(...probabilities.slice(start, end + 1)),
      },
      laterRun: null,
      peak: { probability: peak, rangeLabel: "", startsTomorrow: false },
    },
  });
}

const dryToday = {
  date: "2026-08-17", precipitationProbability: 10, precipitationAmountMm: 0,
  amountProviderCount: 4, temperatureMax: 28, temperatureMin: 23, condition: "cloudy",
};

async function adviceFor(payload: Record<string, unknown>): Promise<string> {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () => Response.json(forecastPayload(payload)));
  const advice = view.container.querySelector(".local-answer-action")?.textContent ?? "";
  await view.cleanup();
  return advice;
}

test("umbrella: a morning check with rain later today says to take one", async () => {
  // 9시 check, rain 15–21시 today.
  const advice = await adviceFor({ today: dryToday, timeline: seriesFrom(9, [10, 20, 80, 75, 10, 10, 10, 10]) });
  assert.equal(advice, "오늘 우산을 꼭 챙기세요.");
});

test("umbrella: a 3 a.m. check with rain in the evening still says to take one", async () => {
  const advice = await adviceFor({ today: dryToday, timeline: seriesFrom(3, [5, 5, 5, 10, 10, 50, 20, 10]) });
  assert.equal(advice, "오늘 작은 우산을 챙기면 마음이 놓여요.");
});

test("umbrella: an evening check with rain only tomorrow says today is fine", async () => {
  // 18시 check: today's 18–0시 is dry; rain opens at midnight.
  const advice = await adviceFor({ today: dryToday, timeline: seriesFrom(18, [10, 20, 60, 80, 70, 20, 10, 10]) });
  assert.equal(advice, "오늘은 우산 없이 괜찮아요. 내일 자정부터는 챙기세요.");
});

test("umbrella: a dry hourly series cannot hide a heavy day total in the morning", async (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-08-17T09:00:00+09:00"));
  const advice = await adviceFor({
    today: { ...dryToday, precipitationProbability: 80, precipitationAmountMm: 12.4 },
    timeline: seriesFrom(9, [10, 20, 20, 10, 10, 10, 10, 10]),
  });
  assert.equal(advice, "시간대별 예보에는 없지만 여러 서비스가 오늘 12.4mm를 예상해요. 우산을 챙기세요.");
});

test("umbrella: in the evening a heavy day total may already have fallen, so the hours decide", async (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-08-17T21:00:00+09:00"));
  const advice = await adviceFor({
    today: { ...dryToday, precipitationProbability: 82, precipitationAmountMm: 33.1 },
    timeline: seriesFrom(21, [31, 10, 10, 10, 10, 10, 10, 10]),
  });
  assert.equal(advice, "우산 없이 나서도 괜찮아 보여요.");
});

test("an old modern response cannot apply its 10 mm safeguard to today's advice", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const hourlyComparison = { dates: ["2026-08-17", "2026-08-18"], asOf: Date.parse("2026-08-17T11:00:00+09:00"), sources: [] };
  const today = { ...dryToday, precipitationProbability: 80, precipitationAmountMm: 10 };
  const view = await mountExperience(async () => Response.json(forecastPayload({ today, hourlyComparison })));
  assert.match(view.container.querySelector("#forecast-heading")?.textContent ?? "", /새로 확인/);
  assert.doesNotMatch(view.container.querySelector(".local-answer-action")?.textContent ?? "", /10mm|꼭 챙기세요/);
  await view.cleanup();
});

test("the umbrella advice never contradicts the headline above it", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  // The blended day probability is high while the window this section describes
  // peaks at 22%. Advising an umbrella here would sit directly under a headline
  // that just said there is no rain coming.
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      today: {
        date: "2026-08-17",
        precipitationProbability: 85,
        precipitationAmountMm: 0.4,
        amountProviderCount: 4,
        temperatureMax: 28,
        temperatureMin: 23,
        condition: "cloudy",
      },
      timeline: timeline({
        blocks: [
          { label: "지금", rangeLabel: "9–12시", startHour: 9, endHour: 12, precipMax: 5, condition: "cloudy", wet: false, dayTag: null },
          { label: "오후", rangeLabel: "12–15시", startHour: 12, endHour: 15, precipMax: 22, condition: "cloudy", wet: false, dayTag: null },
        ],
        reading: {
          firstRun: null,
          laterRun: null,
          peak: { probability: 22, rangeLabel: "12–15시", startsTomorrow: false },
        },
      }),
    })),
  );

  assert.match(
    view.container.querySelector("#forecast-heading")?.textContent ?? "",
    /비 예상 없음/,
  );
  assert.match(
    view.container.querySelector(".local-answer-action")?.textContent ?? "",
    /우산 없이/,
  );
  await view.cleanup();
});

test("each service's bar is that service's own probability, not its blend weight", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      influence: [
        { id: "open-meteo", name: "Open-Meteo", probability: 51, influence: 0.27 },
        { id: "kma", name: "기상청", probability: 14, influence: 0.25 },
      ],
    })),
  );

  // Drawing the weights here put near-identical bars beside 51% and 14%.
  const meters = view.container.querySelectorAll<HTMLElement>(".local-meter");
  assert.equal(meters[0].style.getPropertyValue("--w"), "51%");
  assert.equal(meters[1].style.getPropertyValue("--w"), "14%");
  await view.cleanup();
});

test("a block nobody forecast is drawn empty rather than as a confident 0%", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      timeline: timeline({
        blocks: [
          { label: "지금", rangeLabel: "9–12시", startHour: 9, endHour: 12, precipMax: null, condition: "cloudy", wet: false, dayTag: null },
          { label: "오후", rangeLabel: "12–15시", startHour: 12, endHour: 15, precipMax: 75, condition: "rain", wet: true, dayTag: null },
        ],
      }),
    })),
  );

  const first = view.container.querySelector(".local-ribbon-col");
  assert.ok(first?.querySelector(".rp-chance.is-na"), "an unpublished chance is printed as missing");
  assert.match(first?.querySelector(".rp-chance")?.textContent ?? "", /미발표/);
  assert.equal(
    first?.querySelector(".local-ribbon-bar"),
    null,
    "the chance is printed, never drawn as a bar",
  );
  // A published 0% is a real statement and keeps a real, if thin, bar.
  const zero = await mountExperience(async () =>
    Response.json(forecastPayload({
      timeline: timeline({
        blocks: [
          { label: "지금", rangeLabel: "9–12시", startHour: 9, endHour: 12, precipMax: 0, condition: "clear", wet: false, dayTag: null },
        ],
      }),
    })),
  );
  assert.equal(zero.container.querySelector(".rp-chance")?.textContent, "0%");
  await zero.cleanup();
  await view.cleanup();
});

test("no hourly series leaves the answer on the probability, with no ribbon", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({ timeline: null })),
  );

  assert.equal(view.container.querySelector(".local-ribbon"), null);
  assert.equal(view.container.querySelector("#forecast-heading")?.textContent?.replace(/\u00a0/g, " "), "오늘 강수확률 85%");
  await view.cleanup();
});


test("regional evidence does not claim a nearby observation station", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const payload = forecastPayload();
  const view = await mountExperience(async () => Response.json(forecastPayload({
    evidence: { ...payload.evidence, proximity: "regional", station: { id: "119", name: "수원", distanceKm: 30.2 } },
  })));
  const content = view.container.querySelector(".local-evidence-section")?.textContent ?? "";
  assert.match(content, /광역 관측소/);
  assert.match(content, /30.2/);
  assert.doesNotMatch(content, /근처 관측소/);
  await view.cleanup();
});

test("seed evidence shows the wet-day miss rate rather than claiming measured performance", async () => {
  window.localStorage.setItem(
    "raintoday.last-location.v1",
    JSON.stringify({
      name: "역삼1동", latitude: 37.5006, longitude: 127.0364,
      elevationM: null, selection: { kind: "device", accuracyM: 18 },
    }),
  );
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      blendMode: "seed",
      evidence: {
        status: "active",
        statusLabel: "과거 기록 반영 중",
        proximity: "local",
        station: { id: "108", name: "서울", distanceKm: 3.2 },
        comparisonSampleCount: 14,
        emptyMessage: null,
        emptyDetail: null,
        scores: [],
        seedScores: [
          { id: "kma", name: "기상청", wetDays: 34, misses: 13, falseAlarms: 5, sampleCount: 92 },
          { id: "open-meteo", name: "Open-Meteo", wetDays: 34, misses: 5, falseAlarms: 11, sampleCount: 92 },
        ],
        benchmark: null,
      },
    })),
  );

  const evidence = view.container.textContent ?? "";
  assert.match(evidence, /비 온 34일 중 13일/, "the wet-day miss rate must be on screen");
  assert.match(evidence, /과거 비교 기록\s· 서비스별 최소92일/);
  assert.match(evidence, /전체 92일 비교/);
  assert.doesNotMatch(evidence, /14일/);
  // The whole point of a separate seed mode: this is a retrospective estimate,
  // so the page must not claim it measured this station's recent performance.
  assert.ok(!evidence.includes("최근 관측 성능 반영"), "seed must not read as measured skill");
  assert.match(evidence, /과거 모델 예보와 관측을 비교한 결과를 일부 반영했습니다/);
  // The recency half-life is a live-capture rule; a flat archive sample must not
  // borrow it, and the heading must not claim this is recent local measurement.
  assert.ok(!evidence.includes("최근 예보일수록 크게 반영"));
  assert.match(evidence, /기간 전체를 같은 비중으로 반영/);
});

test("learned weighting cites the benchmark count the scoring record shows, not the weakest provider's", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", JSON.stringify({
    name: "서울특별시", latitude: 37.5668, longitude: 126.9786,
    elevationM: null, selection: { kind: "area", areaKind: "administrative-area" },
  }));
  const base = forecastPayload();
  const view = await mountExperience(async () => Response.json(forecastPayload({
    blendMode: "learned",
    evidence: {
      ...base.evidence,
      status: "active",
      station: { id: "108", name: "서울", distanceKm: 1.3 },
      comparisonSampleCount: 15,
      benchmark: { adaptiveBrier: 0.041, equalBrier: 0.041, sampleCount: 32, status: "passing" },
    },
  })));
  const text = view.container.textContent ?? "";
  // The record page this card links to says 32 comparisons; "15일" contradicted it.
  assert.match(text, /관측소 서울의 비교 기록 32건을 반영했습니다/);
  assert.doesNotMatch(text, /15일 기록/);
  // The weakest provider's count stays visible, labelled as what it is.
  assert.match(text, /비교한 예보\s· 서비스별 최소15회/);
});

test("one rainfall format and one language across the header and hero", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", JSON.stringify({
    name: "서울특별시", latitude: 37.5668, longitude: 126.9786,
    elevationM: null, selection: { kind: "area", areaKind: "administrative-area" },
  }));
  const view = await mountExperience(async () => Response.json(forecastPayload({
    timeline: timeline({
      blocks: [
        { label: "지금", rangeLabel: "9–12시", startHour: 9, endHour: 12, precipMax: 5, condition: "cloudy", wet: false, dayTag: null },
      ],
      reading: { firstRun: null, laterRun: null, peak: { probability: 5, rangeLabel: "9–12시", startsTomorrow: false } },
    }),
  })));
  const text = view.container.textContent ?? "";
  // The cards print "0.7mm"; the hero printed "0.7 mm" beside them.
  assert.match(text, /내일 예상 강수량 0\.7mm/);
  assert.doesNotMatch(text, /\d mm/);
  assert.doesNotMatch(text, /LIVE SOURCES/);
  assert.doesNotMatch(text, /구름 조금 · KST/);
});

// --- the chooser's three claims ---------------------------------------------

test("a GPS scoring record links to the matched station without a device coordinate", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", JSON.stringify({
    name: "현재 위치", latitude: 37.5006, longitude: 127.0364,
    elevationM: null, selection: { kind: "device", accuracyM: 18 },
  }));
  const payload = forecastPayload({ evidence: { ...forecastPayload().evidence,
    station: { id: "108", name: "서울", distanceKm: 3.2 },
  } });
  const view = await mountExperience(async () => Response.json(payload));
  const links = [...view.container.querySelectorAll<HTMLAnchorElement>('a[href^="/behind-the-data"]')];
  assert.ok(links.length > 0);
  for (const link of links) {
    const params = new URL(link.href).searchParams;
    assert.equal(params.get("station"), "108");
    assert.deepEqual([...params.keys()], ["station", "entry"]);
  }
  await view.cleanup();
});

test("the station count on the chooser tracks the generated catalog", async () => {
  const { FALLBACK_STATION_CATALOG } = await import("@/lib/performance/stationCatalog");
  // The chooser prints this number before anyone commits a coordinate, and the
  // catalog is a large generated module that must not reach the client bundle —
  // so the literal is guarded here rather than imported there.
  assert.equal(VERIFICATION_STATION_COUNT, FALLBACK_STATION_CATALOG.length);
});

test("the chooser counts the providers it names rather than carrying a number", async () => {
  // A stored location from an earlier test would skip the chooser entirely and
  // leave every assertion below reading an empty string.
  window.localStorage.clear();
  const view = await mountExperience(async () => Response.json(forecastPayload()));
  // Names are bound with no-break spaces so none splits across a line.
  const facts = (view.container.querySelector(".local-chooser-facts")?.textContent ?? "").replace(/\u00a0/g, " ");
  assert.match(facts, new RegExp(`${COMPARED_PROVIDER_NAMES.length}곳`));
  // Every provider the count claims must actually be listed beside it.
  for (const name of COMPARED_PROVIDER_NAMES) assert.match(facts, new RegExp(name));
  assert.match(facts, new RegExp(`${VERIFICATION_STATION_COUNT}개`));
  await view.cleanup();
});

test("the amount says how many services it came from when that is not the card's count", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  // The tag over the card names the probability's provider count. Two of the
  // compared services publish no daily amount, so printing that one count over both
  // numbers claims a consensus the amount does not have.
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      comparedProviderCount: 4,
      today: {
        date: "2026-08-17",
        precipitationProbability: 85,
        precipitationAmountMm: 2.7,
        amountProviderCount: 2,
        probabilityProviderCount: 3,
        temperatureMax: 28,
        temperatureMin: 23,
        condition: "rain",
      },
      recommendation: {
        precipitationProbability: 41,
        precipitationAmountMm: 0.7,
        amountProviderCount: 4,
        temperatureMax: 31,
        temperatureMin: 23,
        condition: "drizzle",
      },
    })),
  );

  const mms = [...view.container.querySelectorAll(".local-day-mm")].map(
    (cell) => cell.textContent ?? "",
  );
  assert.match(mms[0], /2\.7mm/);
  assert.match(mms[0], /2곳 평균\u00a0· 확률은 3곳/, "today's amount and chance each use today's count");
  assert.match(mms[1], /0\.7mm/);
  assert.match(mms[1], /4곳 평균/);
  assert.doesNotMatch(mms[1], /확률은/, "no redundant marker when nothing is being narrowed");
});

test("the verdict sentence carries the window's own total, and the mm lane rides the ribbon", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      timeline: timeline({
        blocks: [
          { label: "지금", rangeLabel: "9–12시", startHour: 9, endHour: 12, precipMax: 10, precipSumMm: 0, condition: "cloudy", wet: false, dayTag: null },
          { label: "오후", rangeLabel: "12–15시", startHour: 12, endHour: 15, precipMax: 75, precipSumMm: 1.7, condition: "rain", wet: true, dayTag: null },
          { label: "저녁", rangeLabel: "18–21시", startHour: 18, endHour: 21, precipMax: 40, precipSumMm: 0.4, condition: "rain", wet: true, dayTag: null },
        ],
        reading: {
          firstRun: {
            startIndex: 1, endIndex: 2, startHour: 12, endHour: 21, startLabel: "오후",
            startsTomorrow: false, durationHours: 6, endsWithinWindow: true, peakProbability: 75,
            sumMm: 2.1,
          },
          laterRun: null,
          peak: { probability: 75, rangeLabel: "12–15시", startsTomorrow: false },
        },
      }),
    })),
  );
  // The total is the run's own sum from the ribbon's provider — the same claim
  // as the window itself, never the blended day amount.
  // The headline stays a plain window; the total moves to the line under it.
  assert.equal(
    view.container.querySelector("#forecast-heading")?.textContent,
    "오후 12시부터 밤 9시까지 비 예상",
  );
  assert.match(view.container.querySelector(".local-answer-sub")?.textContent ?? "", /구간 합계 2\.1mm/);
  assert.equal(view.container.querySelectorAll(".rp-water").length, 3);
  // Each clause is its own unit, so a phone breaks the headline between them
  // and the line break does the separating a comma used to.
  assert.deepEqual(
    [...view.container.querySelectorAll("#forecast-heading .local-answer-clause")]
      .map((clause) => clause.textContent),
    ["오후 12시부터", "밤 9시까지 비 예상"],
  );
  const label = view.container.querySelector(".rp-legend")?.textContent ?? "";
  assert.match(label, /물높이는 강수량만/, "the waterline encodes the amount and nothing else");
  assert.match(label, /최고 2mm/, "the waterline wears its own scale, never the probability's");
  assert.match(view.container.querySelector("#ribbon-heading")?.textContent ?? "", /Open-Meteo 단독 예보/,
    "the single-source series names its source");
  await view.cleanup();
});

test("a rain window whose total rounds to nothing never reads 모두 0mm", async () => {
  for (const sumMm of [0, 0.04]) {
    window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
    const view = await mountExperience(async () =>
      Response.json(forecastPayload({
        timeline: timeline({
          blocks: [
            { label: "오후", rangeLabel: "12–15시", startHour: 12, endHour: 15, precipMax: 60, precipSumMm: sumMm, condition: "cloudy", wet: true, dayTag: null },
          ],
          reading: {
            firstRun: {
              startIndex: 0, endIndex: 0, startHour: 12, endHour: 15, startLabel: "오후",
              startsTomorrow: false, durationHours: 3, endsWithinWindow: true, peakProbability: 60,
              sumMm,
            },
            laterRun: null,
            peak: { probability: 60, rangeLabel: "12–15시", startsTomorrow: false },
          },
        }),
      })),
    );
    // "비 예상 … 합계 0mm" contradicts itself. The published amount is still a
    // fact worth stating, so it is stated as the bound it is.
    assert.equal(
      view.container.querySelector(".local-answer-total")?.textContent,
      "구간 합계 0.1mm 미만",
      `sumMm ${sumMm}`,
    );
    await view.cleanup();
  }
});

test("the mm lane keeps a gap hatched and a published zero real", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      timeline: timeline({
        blocks: [
          { label: "지금", rangeLabel: "9–12시", startHour: 9, endHour: 12, precipMax: 10, precipSumMm: null, condition: "cloudy", wet: false, dayTag: null },
          { label: "오후", rangeLabel: "12–15시", startHour: 12, endHour: 15, precipMax: 75, precipSumMm: 0, condition: "rain", wet: true, dayTag: null },
          { label: "저녁", rangeLabel: "18–21시", startHour: 18, endHour: 21, precipMax: 40, precipSumMm: 1.2, condition: "rain", wet: true, dayTag: null },
        ],
      }),
    })),
  );
  const cells = [...view.container.querySelectorAll(".local-ribbon-col")];
  assert.equal(cells.length, 3);
  assert.equal(cells[0].querySelector(".local-ribbon-mmval")?.textContent, "미발표");
  assert.equal(cells[0].querySelector(".rp-water")?.getAttribute("data-state"), "none", "no published amount is a hatched gap");
  assert.equal(cells[1].querySelector(".local-ribbon-mmval")?.textContent, "0mm");
  assert.equal(cells[1].querySelector(".rp-water")?.getAttribute("data-state"), "zero", "a published 0 keeps a real line");
  assert.equal(cells[2].querySelector(".local-ribbon-mmval")?.textContent, "1.2mm");
  assert.equal(cells[2].querySelector(".rp-water")?.getAttribute("style"), "--fill: 60%;",
    "height is the amount on the waterline's own scale (1.2 of 2 mm)");
  await view.cleanup();
});

test("a series with no published amounts shows no mm lane at all", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({ timeline: timeline() })),
  );
  assert.equal(view.container.querySelector(".local-ribbon-mm"), null);
  assert.equal(view.container.querySelector(".local-ribbon-mmlab"), null);
  await view.cleanup();
});

test("a run that outruns the series never claims a total amount", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      timeline: timeline({
        reading: {
          firstRun: {
            startIndex: 1, endIndex: 2, startHour: 12, endHour: 21, startLabel: "오후",
            startsTomorrow: false, durationHours: 6, endsWithinWindow: false, peakProbability: 75,
            sumMm: 5,
          },
          laterRun: null,
          peak: { probability: 75, rangeLabel: "12–15시", startsTomorrow: false },
        },
      }),
    })),
  );
  assert.equal(
    view.container.querySelector(".local-answer-total"),
    null,
    "more rain may fall after the series ends — a total would over-claim",
  );
  await view.cleanup();
});

test("the tomorrow card attributes its amount range to the providers that said it", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      tomorrowAmountRange: { minMm: 1, minName: "WeatherAPI", maxMm: 9, maxName: "Pirate Weather" },
    })),
  );
  const cells = [...view.container.querySelectorAll(".local-day-mm")].map((c) => c.textContent ?? "");
  // cells[0] is today (plain count), cells[1] is tomorrow (the range).
  // Keep each bound attributed, while letting its provider move to a new line
  // when the whole clause cannot fit with larger text.
  assert.match(cells[1], /많으면\u00a09mm \(Pirate Weather\)/);
  assert.match(cells[1], /적으면\u00a01mm \(WeatherAPI\)/);
  assert.deepEqual(
    [...view.container.querySelectorAll(".local-amount-provider")].map((provider) => provider.textContent),
    ["(Pirate Weather)", "(WeatherAPI)"],
  );
  await view.cleanup();
});

test("a first visit shows the evidence in full, with no density control", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({ timeline: timeline() })),
  );
  assert.ok(view.container.querySelector(".local-evidence-cards"), "the blend evidence is open");
  assert.ok(view.container.querySelector(".local-evidence-section"), "the score section is open");
  assert.ok(!view.container.querySelector(".local-stubs"), "nothing is folded into a summary row");
  assert.ok(!view.container.querySelector(".local-minibar"), "nothing floats over the page");
  await view.cleanup();
});

test("without a timeline the evidence still shows", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () => Response.json(forecastPayload()));
  assert.ok(view.container.querySelector(".local-evidence-cards"));
  await view.cleanup();
});

test("each stratum opens with a kicker naming whose number it carries (D-11)", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({ timeline: timeline() })),
  );
  const kickers = [...view.container.querySelectorAll(".local-kicker")].map((k) => k.textContent ?? "");
  assert.ok(kickers.some((k) => k === "비 예보"), "the verdict names itself");
  assert.ok(
    kickers.some((k) => k.includes("여러 서비스의 예보")),
    "the day cards say they are the blend — the ribbon attribution rule, at first contact",
  );
  assert.ok(kickers.some((k) => k.startsWith("근거")), "the evidence stratum is labeled");
  assert.ok(kickers.some((k) => k.startsWith("기록")), "the record stratum is labeled");
  await view.cleanup();
});

test("the receipts shelf holds the evidence cards and the record, not the day cards", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({ timeline: timeline() })),
  );
  const shelf = view.container.querySelector(".local-receipts");
  assert.ok(shelf, "the receipts live on their own shelf");
  assert.ok(shelf.querySelector(".local-evidence-cards"), "the shelf holds the evidence cards");
  assert.ok(shelf.querySelector(".local-evidence-section"), "…and the record section");
  const days = view.container.querySelector(".local-days");
  assert.ok(days, "the day cards render");
  assert.ok(
    !days.closest(".local-receipts"),
    "the day cards are the answer, not a receipt — they stay off the shelf",
  );
  await view.cleanup();
});

test("every period prints its chance, amount and time in its own column", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () =>
    Response.json(forecastPayload({
      timeline: timeline({
        blocks: [
          { label: "지금", rangeLabel: "9–12시", startHour: 9, endHour: 12, precipMax: 10, precipSumMm: 0, condition: "cloudy", wet: false, dayTag: null },
          { label: "오후", rangeLabel: "12–15시", startHour: 12, endHour: 15, precipMax: 75, precipSumMm: 1.7, condition: "rain", wet: true, dayTag: null },
          { label: "저녁", rangeLabel: "18–21시", startHour: 18, endHour: 21, precipMax: null, precipSumMm: null, condition: "rain", wet: false, dayTag: null },
        ],
      }),
    })),
  );
  const columns = [...view.container.querySelectorAll(".local-ribbon-col")].map((column) => [
    column.querySelector(".rp-chance")?.textContent,
    column.querySelector(".local-ribbon-mmval")?.textContent,
    column.querySelector(".local-ribbon-rng")?.textContent,
  ]);
  assert.deepEqual(columns, [
    ["10%", "0mm", "9–12시"],
    ["75%", "1.7mm", "12–15시"],
    // A gap is read as a gap, never a value.
    ["미발표", "미발표", "18–21시"],
  ]);
  // One scroll, no lens and no second graph of the same numbers.
  assert.equal(view.container.querySelector(".local-ribbon-readout"), null);
  assert.equal(view.container.querySelectorAll(".local-ribbon-scroll").length, 1);
  await view.cleanup();
});


/**
 * #121: Kakao's administrative search matches Hangul only, and geolocation from
 * outside Korea is refused, so before the worked examples existed a visitor who
 * had neither was handed two errors that pointed at each other. This asserts the
 * way through, and that a chip commits the coordinate the module declares rather
 * than one the markup rounded or transposed.
 */
test("a visitor who cannot type Hangul still has a way in", async () => {
  const view = await mountChooser(async () => Response.json({ results: [] }));

  const chips = [...view.container.querySelectorAll<HTMLButtonElement>(".local-examples button")];
  assert.equal(chips.length, EXAMPLE_FORECAST_LOCATIONS.length);

  const busan = EXAMPLE_FORECAST_LOCATIONS.find((example) => example.short === "부산");
  assert.ok(busan, "the example set covers somewhere that is not Seoul");
  const chip = chips.find((button) => button.textContent === busan.short);
  assert.ok(chip, "the chip reads as the short leaf");

  await act(async () => chip.click());

  assert.deepEqual(view.choices, [{
    name: busan.name,
    latitude: busan.latitude,
    longitude: busan.longitude,
    // An area representative point carries no measured elevation, exactly as a
    // search result does not.
    elevationM: null,
    selection: busan.selection,
  }]);
  assert.notEqual(busan.name, busan.short, "the fully qualified name is committed, not the leaf");

  await view.cleanup();
});

test("the chooser previews the instrument it is about to fill, empty and honest", async () => {
  const view = await mountChooser(async () => Response.json({ results: [] }));
  const preview = view.container.querySelector(".local-chooser .local-instrument-empty");
  assert.ok(preview, "the empty timeline frame previews the product");
  assert.ok(!preview.className.includes("is-waiting"), "nothing is loading yet, so nothing pulses");
  assert.match(preview.textContent ?? "", /위치를 고르면 여기 그려집니다/);
  await view.cleanup();
});

const { RecordStationPicker } = await import("./RecordStationPicker");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");

async function mountRecordPicker(fetchImpl: typeof fetch) {
  globalThis.fetch = fetchImpl;
  document.body.replaceChildren();
  const container = document.createElement("div");
  document.body.append(container);
  const destinations: string[] = [];
  const router = {
    bfcacheId: "test",
    back() {}, forward() {}, refresh() {}, hmrRefresh() {},
    push(href: string) { destinations.push(href); },
    replace() {}, prefetch() {},
  };
  const root = createRoot(container);
  await act(async () => root.render(
    <AppRouterContext.Provider value={router}>
      <RecordStationPicker stationName="서울" />
    </AppRouterContext.Provider>,
  ));
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
  return {
    container,
    input: container.querySelector<HTMLInputElement>("input")!,
    destinations,
    async cleanup() { await act(async () => root.unmount()); },
  };
}

const searchResult = kakaoResult({
  id: "1168058000", name: "삼성1동", label: "서울특별시 강남구 삼성1동",
  latitude: 37.5143123, longitude: 127.0628123,
});

for (const [label, mount] of [["chooser", mountChooser], ["record picker", mountRecordPicker]] as const) {
  test(`${label}: normalizes Location Candidate queries and ignores an older error body`, async (t) => {
    let finishBody!: () => void;
    let firstSignal: AbortSignal | null | undefined;
    const queries: string[] = [];
    const view = await mount(async (input, options) => {
      queries.push(new URL(String(input), "http://localhost").searchParams.get("q")!);
      if (queries.length === 1) {
        firstSignal = options?.signal;
        return new Response(new ReadableStream({
          start(controller) {
            finishBody = () => {
              controller.enqueue(new TextEncoder().encode(JSON.stringify({ error: "search_not_configured" })));
              controller.close();
            };
          },
        }), { status: 503 });
      }
      return Response.json({ results: [searchResult] });
    });
    t.after(() => view.cleanup());
    await changeInput(view.input, "  서울　　강남  ");
    await settleDebounce();
    assert.equal(queries[0], "서울 강남");
    await changeInput(view.input, "삼성동");
    assert.equal(firstSignal?.aborted, true);
    await settleDebounce();
    await act(async () => { finishBody(); });
    assert.match(view.container.textContent ?? "", /서울특별시 강남구 삼성1동/);
    assert.doesNotMatch(view.container.textContent ?? "", /이곳에서는 지역 검색을 쓸 수 없어요/);
  });

  test(`${label}: shortening a query clears results and cancels pending work`, async (t) => {
    let finish!: (response: Response) => void;
    const signals: AbortSignal[] = [];
    const view = await mount(async (_input, options) => {
      signals.push(options!.signal!);
      return signals.length === 1
        ? Response.json({ results: [searchResult] })
        : new Promise<Response>((resolve) => { finish = resolve; });
    });
    t.after(() => view.cleanup());
    await changeInput(view.input, "삼성동");
    await settleDebounce();
    assert.match(view.container.textContent ?? "", /서울특별시 강남구 삼성1동/);
    await changeInput(view.input, "서울시");
    assert.doesNotMatch(view.container.textContent ?? "", /서울특별시 강남구 삼성1동/);
    await settleDebounce();
    await changeInput(view.input, "서");
    assert.equal(signals[1].aborted, true);
    await act(async () => { finish(Response.json({ results: [searchResult] })); });
    assert.doesNotMatch(view.container.textContent ?? "", /서울특별시 강남구 삼성1동/);
    await settleDebounce();
    assert.equal(signals.length, 2, "a short query never requests candidates");
  });

  test(`${label}: unmount aborts an outstanding search`, async () => {
    let signal: AbortSignal | null | undefined;
    let finish!: (response: Response) => void;
    const view = await mount(async (_input, options) => {
      signal = options?.signal;
      return new Promise<Response>((resolve) => { finish = resolve; });
    });
    await changeInput(view.input, "삼성동");
    await settleDebounce();
    await view.cleanup();
    assert.equal(signal?.aborted, true);
    await act(async () => { finish(Response.json({ results: [searchResult] })); });
    assert.equal(view.container.textContent, "");
  });
}

test("record picker distinguishes rejected queries, throttling, configuration, and transient failures", async (t) => {
  const responses = [
    Response.json({ error: "invalid_query" }, { status: 400 }),
    Response.json({}, { status: 429 }),
    Response.json({ error: "search_not_configured" }, { status: 503 }),
    new Response("upstream failed", { status: 502 }),
    Response.json({ results: [] }),
  ];
  const messages = [/검색어를 인식하지 못했어요/, /검색 요청이 많아요/, /이곳에서는 지역 검색을 쓸 수 없어요/, /잠시 후 다시 시도해 주세요/, /일치하는 행정구역이 없어요/];
  const view = await mountRecordPicker(async () => responses.shift()!);
  t.after(() => view.cleanup());
  for (const [index, message] of messages.entries()) {
    await changeInput(view.input, `서울${index}`);
    await settleDebounce();
    assert.match(view.container.textContent ?? "", message);
  }
});

test("record picker selects an Area Representative and keeps its navigation destination", async (t) => {
  const view = await mountRecordPicker(async () => Response.json({ results: [searchResult] }));
  t.after(() => view.cleanup());
  assert.equal(document.activeElement, view.input);
  await changeInput(view.input, "삼성동");
  await settleDebounce();
  await act(async () => view.container.querySelector<HTMLButtonElement>("li button")!.click());
  const destination = new URL(view.destinations[0], "http://localhost");
  assert.equal(destination.pathname, "/behind-the-data");
  assert.equal(destination.searchParams.get("lat"), "37.51431");
  assert.equal(destination.searchParams.get("lon"), "127.06281");
  assert.equal(destination.searchParams.get("name"), "삼성1동");
  assert.equal(view.container.querySelector("input"), null);
});

test("record search announces loading and completion without moving focus", async (t) => {
  let finish!: (response: Response) => void;
  const view = await mountRecordPicker(() => new Promise<Response>((resolve) => { finish = resolve; }));
  t.after(() => view.cleanup());
  const status = view.container.querySelector<HTMLElement>("[role=status]")!;
  assert.equal(status.getAttribute("aria-live"), "polite");
  assert.equal(view.input.getAttribute("aria-describedby"), status.id);
  await changeInput(view.input, "서울");
  assert.equal(view.input.getAttribute("aria-busy"), "true");
  assert.match(status.textContent ?? "", /지역을 찾는 중/);
  await settleDebounce();
  await act(async () => finish(Response.json({ results: [searchResult] })));
  assert.equal(view.input.getAttribute("aria-busy"), "false");
  assert.match(status.textContent ?? "", /지역 1곳을 찾았어요/);
  assert.equal(view.container.querySelector("[role=status]"), status, "one live region survives the transition");
  assert.equal(document.activeElement, view.input);
  await changeInput(view.input, "서");
  assert.equal(status.textContent, "");
  assert.equal(view.input.getAttribute("aria-busy"), "false");
});

test("an entirely unpublished hourly series cannot announce a dry forecast", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () => Response.json(forecastPayload({
    timeline: timeline({
      blocks: [{ label: "지금", rangeLabel: "9–12시", startHour: 9, endHour: 12, precipMax: null, precipSumMm: null, condition: "cloudy", wet: false, dayTag: null }],
      reading: { firstRun: null, laterRun: null, peak: null },
    }),
  })));
  assert.equal(view.container.querySelector("#forecast-heading")?.textContent?.replace(/\u00a0/g, " "), "시간대별 강수확률 미발표");
  assert.doesNotMatch(view.container.textContent ?? "", /비 소식 없음|모두 40% 미만/);
  await view.cleanup();
});

test("a forecast opens at the top of the page, not where the chooser was scrolled", async () => {
  stubGeolocation(37.5006, 127.0364);
  const scrolls: unknown[] = [];
  const original = window.scrollTo;
  window.scrollTo = ((...args: unknown[]) => scrolls.push(args)) as typeof window.scrollTo;
  try {
    const view = await mountExperience(async () => Response.json(forecastPayload()));
    scrolls.length = 0;
    const locationButton = [...view.container.querySelectorAll("button")]
      .find((button) => button.textContent?.includes("내 위치로 보기"));
    await act(async () => {
      locationButton?.click();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    assert.ok(view.container.querySelector("#forecast-heading"), "the forecast is showing");
    assert.deepEqual(scrolls.at(-1), [{ top: 0, behavior: "instant" }], "the forecast view starts at its top");
    await view.cleanup();
  } finally {
    window.scrollTo = original;
  }
});

test("the location controls come before the service facts, so a phone reaches them first", async () => {
  const view = await mountChooser(async () => Response.json([]));
  const actions = view.container.querySelector(".local-location-actions");
  const facts = view.container.querySelector(".local-chooser-facts");
  const heading = view.container.querySelector("#location-heading");

  assert.ok(actions && facts && heading);
  assert.ok(heading.compareDocumentPosition(actions) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.ok(actions.compareDocumentPosition(facts) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
  await view.cleanup();
});

function recentRecord(overrides: Record<string, unknown> = {}) {
  return {
    stationName: "서울",
    cohortLabel: "오후 수집 기록",
    windowStart: "2026-08-10",
    windowEnd: "2026-08-16",
    windowDays: 7,
    completedDays: 7,
    matchedDays: 7,
    minimumMatchedDays: 4,
    status: "leader",
    leaders: [{ id: "pirate-weather", name: "Pirate Weather" }],
    grades: [
      { id: "pirate-weather", name: "Pirate Weather", state: "ranked", brierScore: 0.0046, days: 7, rank: 1 },
      { id: "open-meteo", name: "Open-Meteo", state: "ranked", brierScore: 0.0743, days: 7, rank: 2 },
      { id: "visual-crossing", name: "Visual Crossing", state: "unmatched", brierScore: 0, days: 2, rank: null },
      { id: "weather-api", name: "WeatherAPI", state: "none", brierScore: null, days: 0, rank: null },
    ],
    leaderForecast: { name: "Pirate Weather", probability: 55, amountMm: 4.8, available: true },
    ...overrides,
  };
}

test("tomorrow's disclosure names the recent leader, reveals every grade in place and keeps the blend separate", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const view = await mountExperience(async () => Response.json(forecastPayload({ recentRecord: recentRecord() })));
  const tomorrow = view.container.querySelector("section[aria-labelledby='tomorrow-heading']")!;
  const details = tomorrow.querySelector<HTMLDetailsElement>("details.rp-record");
  assert.ok(details, "the disclosure is attached to tomorrow");
  assert.equal(view.container.querySelectorAll("details.rp-record").length, 1, "and to tomorrow only");
  assert.equal(details.open, false, "it opens closed");
  const summary = details.querySelector("summary")!;
  assert.equal(summary.textContent?.replace(/ /g, " "), "서울 관측소 · 최근 7일 내일 강수 확률 1위★ Pirate Weather ★ 채점 기록 보기");
  const stars = [...summary.querySelectorAll(".rp-star")];
  assert.equal(stars.length, 2);
  assert.ok(stars.every((star) => star.getAttribute("aria-hidden") === "true"), "both stars are decorative");
  const rows = [...details.querySelectorAll(".rp-grades tbody tr")].map((row) => [...row.children].map((cell) => cell.textContent));
  assert.deepEqual(rows, [
    ["1위", "Pirate Weather", "0.0046", "7일"],
    ["2위", "Open-Meteo", "0.0743", "7일"],
    ["제외", "Visual Crossing", "0.000", "2일 날짜가 달라 순위 제외"],
    ["없음", "WeatherAPI", "채점 없음", "0일"],
  ]);
  const forecasts = [...details.querySelectorAll(".rp-record-forecast")].map((row) => row.textContent);
  // This payload has no hourly comparison, so the page keeps its older "0.7mm" format throughout.
  assert.deepEqual(forecasts, ["Pirate Weather의 내일 예보55% 4.8mm", "전체 예보 · 서비스 4곳 동일 비중41% 0.7mm"]);
  await view.cleanup();
});

test("a tie, too few days or no record never shows a single leader", async () => {
  const cases = [
    [recentRecord({ status: "tie", leaders: [{ id: "open-meteo", name: "Open-Meteo" }, { id: "kma", name: "기상청" }], leaderForecast: null }),
      "서울 관측소 · 최근 7일 내일 강수 확률 공동 1위Open-Meteo · 기상청 채점 기록 보기"],
    [recentRecord({ status: "insufficient", matchedDays: 0, completedDays: 3, leaders: [], leaderForecast: null }),
      "서울 관측소 · 최근 7일 내일 강수 확률 순위 없음채점 기록 보기"],
    [recentRecord({ status: "absent", matchedDays: 0, completedDays: 0, leaders: [], grades: [], leaderForecast: null }),
      "서울 관측소 · 최근 7일 내일 강수 확률 기록 없음채점 기록 보기"],
  ] as const;
  for (const [record, expected] of cases) {
    window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
    const view = await mountExperience(async () => Response.json(forecastPayload({ recentRecord: record })));
    const details = view.container.querySelector("details.rp-record")!;
    assert.equal(details.querySelector("summary")?.textContent?.replace(/ /g, " "), expected);
    assert.equal(details.querySelectorAll(".rp-star").length, 0, `${record.status}: no star without a single leader`);
    assert.equal(details.querySelector(".rp-record-forecast:not(.is-blend)"), null, `${record.status}: no leader forecast`);
    await view.cleanup();
  }
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const none = await mountExperience(async () => Response.json(forecastPayload()));
  assert.equal(none.container.querySelector("details.rp-record"), null, "no station record, no disclosure");
  await none.cleanup();
});

test("the week lists only published days with named sources and no daily grades", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const member = (id: string, name: string, probability: number | null, amountMm: number | null) => ({ id, name, probability, amountMm });
  const view = await mountExperience(async () => Response.json(forecastPayload({
    recentRecord: recentRecord(),
    week: [
      { date: "2026-08-17", label: "오늘", dateLabel: "8월 17일", probability: 85, probabilityProviderCount: 2, amountMm: 2.7,
        amountProviderCount: 1, probabilityRange: { min: 80, max: 90 }, amountRange: null, weighting: "equal",
        members: [member("open-meteo", "Open-Meteo", 80, 2.7), member("kma", "기상청", 90, null)] },
      { date: "2026-08-19", label: "수", dateLabel: "8월 19일", probability: null, probabilityProviderCount: 0, amountMm: null,
        amountProviderCount: 0, probabilityRange: null, amountRange: null, weighting: "equal",
        members: [member("open-meteo", "Open-Meteo", null, null)] },
    ],
  })));
  const week = view.container.querySelector("section[aria-labelledby='week-heading']")!;
  const days = [...week.querySelectorAll(".rp-week-day")];
  assert.equal(days.length, 2);
  assert.match(days[0].textContent ?? "", /오늘 8월 17일강수확률85%확률 2곳 · 서비스 80–90%강수량2.7mm강수량 1곳동일 비중 · Open-Meteo, 기상청/);
  assert.match(days[1].textContent ?? "", /강수확률미발표/);
  assert.match(week.textContent ?? "", /서비스가 발표한 2일만 표시합니다/);
  assert.doesNotMatch(week.textContent ?? "", /위|점수|채점/, "daily grades never reach the week");
  const today = view.container.querySelector("section[aria-labelledby='today-heading']")!;
  assert.deepEqual([...today.querySelectorAll(".rp-members li")].map((row) => row.textContent), ["Open-Meteo80%2.7mm", "기상청90%미발표"]);
  await view.cleanup();
});

test("an amount-only day shows the provider reading and distinguishes it from an absent blend", async () => {
  window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
  const base = forecastPayload();
  const view = await mountExperience(async () => Response.json(forecastPayload({
    today: { ...base.today, precipitationProbability: null, probabilityProviderCount: 0,
      precipitationAmountMm: null, amountProviderCount: 0,
      members: [{ id: "kma", name: "기상청", probability: null, amountMm: 2.5 }] },
  })));
  for (const selector of ["section[aria-labelledby='today-heading']", ".rp-week-day"]) {
    const text = view.container.querySelector(selector)?.textContent ?? "";
    assert.match(text, /평균 없음/);
    assert.match(text, /2\.5mm/);
    assert.doesNotMatch(text, /양을 발표한 서비스 없음|동일 비중/);
  }
  await view.cleanup();
});

test("the disclosure states the weighting the blend actually uses, never a 60-day claim it is not under", async () => {
  for (const [blendMode, expected, absent] of [
    ["seed", /과거 모델 예보와 관측을 비교한 기록/, /60일/],
    ["equal", /같은 비중으로 평균합니다/, /60일/],
    ["learned", /최근 60일 채점 규칙/, /과거 모델/],
  ] as const) {
    window.localStorage.setItem("raintoday.last-location.v1", SEED_LOCATION);
    const view = await mountExperience(async () => Response.json(forecastPayload({ blendMode, recentRecord: recentRecord() })));
    const notes = [...view.container.querySelectorAll("details.rp-record .rp-note")].map((note) => note.textContent).join(" ");
    assert.match(notes, expected, blendMode);
    assert.doesNotMatch(notes, absent, blendMode);
    await view.cleanup();
  }
});
