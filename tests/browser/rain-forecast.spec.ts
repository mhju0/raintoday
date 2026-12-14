import { expect, test, type Page } from "@playwright/test";
import { FIXED_NOW, SEOUL_QUERY, searchCandidate, seoulForecast, type ForecastFixtureOptions } from "./fixtures/answer.ts";

async function open(page: Page, path: string, options: ForecastFixtureOptions = {}) {
  await page.clock.setFixedTime(FIXED_NOW);
  const bodies: Array<{ name: string }> = [];
  await page.route("**/api/local-forecast", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ json: seoulForecast(options) });
  });
  await page.route("**/api/locations/search**", (route) => route.fulfill({ json: { results: [searchCandidate] } }));
  await page.goto(path);
  return bodies;
}

async function noOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test("a first visit lands on the search page and an example chip opens its forecast", async ({ page }) => {
  const bodies = await open(page, "/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("우산이 필요한 날");
  await expect(page.getByRole("combobox", { name: "지역 검색" })).toBeVisible();
  await expect(page.getByRole("button", { name: "현재 위치 사용" })).toBeVisible();
  for (const name of ["서울", "부산", "제주", "강릉"]) await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  expect(bodies).toHaveLength(0);
  await page.getByRole("button", { name: "부산", exact: true }).click();
  await expect(page.locator("#forecast-heading")).toBeVisible();
  expect(bodies[0].name).toBe("부산광역시");
});

test("the landing search keeps room for a query at 320px and 200% text", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await open(page, "/");
  await page.evaluate(async () => {
    document.documentElement.style.fontSize = "200%";
    await document.fonts.ready;
  });
  const input = page.getByRole("combobox", { name: "지역 검색" });
  const submit = page.getByRole("button", { name: "검색", exact: true });
  const label = page.locator('label[for="location-search"]');
  expect((await label.boundingBox())!.height).toBeGreaterThan(20);
  const inputBox = (await input.boundingBox())!;
  expect(inputBox.width).toBeGreaterThan(200);
  expect(inputBox.y + inputBox.height).toBeLessThanOrEqual(680);
  expect((await submit.boundingBox())!.y).toBeGreaterThanOrEqual(inputBox.y + inputBox.height);
  await input.fill("서울");
  await expect(page.getByRole("option").first()).toBeVisible();
  await input.press("Enter");
  await expect(page.locator("#forecast-heading")).toBeVisible();
});

for (const previous of [false, true]) {
  test(`the loading action stays visible and cancels ${previous ? "back to the previous forecast" : "back to the chooser"}`, async ({ page }) => {
    const path = previous ? `/${SEOUL_QUERY}` : "/";
    await page.setViewportSize(previous ? { width: 320, height: 960 } : { width: 1440, height: 900 });
    if (previous) {
      await page.addInitScript(() => {
        document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = "200%"; });
      });
    }
    const bodies = await open(page, path);
    if (previous) {
      await expect(page.locator("#forecast-heading")).toBeVisible();
      await page.getByRole("button", { name: "다른 지역 보기" }).last().click();
    }

    const jejuRequest = page.waitForRequest(request =>
      request.url().endsWith("/api/local-forecast") && request.postDataJSON()?.name === "제주특별자치도 제주시",
    );
    const { promise: delayed, resolve: releaseForecast } = Promise.withResolvers<void>();
    await page.route("**/api/local-forecast", async route => {
      await delayed;
      await route.fallback();
    });

    try {
      await page.getByRole("button", { name: "제주", exact: true }).click();
      const pending = await jejuRequest;
      const cancel = page.getByRole("button", { name: previous ? "취소하고 이전 예보 보기" : "취소", exact: true });
      await expect(cancel).toBeFocused();
      await page.evaluate(() => document.fonts.ready);
      await expect(cancel).toBeInViewport({ ratio: 1 });
      await noOverflow(page);

      if (!previous) {
        const header = (await page.getByRole("banner").boundingBox())!;
        const location = (await page.getByText("제주특별자치도 제주시", { exact: true }).boundingBox())!;
        const button = (await cancel.boundingBox())!;
        const belowHeader = header.y + header.height;
        const midpoint = (location.y + button.y + button.height) / 2;
        expect(Math.abs((midpoint - belowHeader) / (900 - belowHeader) - 0.4)).toBeLessThan(0.05);
        expect(location.x + location.width / 2).toBeCloseTo(720, 0);
      }

      const aborted = page.waitForEvent("requestfailed", request => request === pending);
      await cancel.press("Enter");
      await aborted;

      if (previous) {
        await expect(page).toHaveURL(path);
        await expect(page.locator(".big:visible")).toHaveText("15%");
        expect(bodies.map(body => body.name)).toEqual(["서울특별시 종로구"]);
      } else {
        await expect(page.getByRole("combobox", { name: "지역 검색" })).toBeVisible();
        expect(bodies).toHaveLength(0);
      }
    } finally {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      releaseForecast();
    }
  });
}

test("the loading column wraps a long place name from a shared URL", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 800 });
  const name = "n".repeat(80);
  const params = new URLSearchParams(SEOUL_QUERY);
  params.set("name", name);
  // Keep the forecast pending so the shared-link loading state stays on screen.
  await page.route("**/api/local-forecast", () => {});
  await page.goto(`/?${params}`);
  const location = page.locator(".loading-state .loc");
  await expect(location).toHaveText(name);
  await page.evaluate(() => document.fonts.ready);
  await noOverflow(page);
  const fitsColumn = await location.evaluate((label) => {
    const text = document.createRange();
    text.selectNodeContents(label);
    return text.getBoundingClientRect().right <= label.getBoundingClientRect().right;
  });
  expect(fitsColumn).toBe(true);
});

for (const [link, heading] of [["서울 예보 보기", "#forecast-heading"], ["서울 예보 성적표 보기", "#grades-heading"]]) {
  for (const returning of [false, true]) {
    test(`Seoul guide opens ${link} without loading a previous place (returning: ${returning})`, async ({ page }) => {
      if (returning) {
        await page.addInitScript(() => {
          localStorage.setItem("raintoday.last-location.v1", JSON.stringify({
            name: "부산광역시", latitude: 35.18, longitude: 129.075, elevationM: null, selection: { kind: "area", areaKind: "administrative-area" },
          }));
        });
      }
      const bodies = await open(page, "/seoul");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      expect(bodies).toHaveLength(0);
      await page.getByRole("link", { name: link, exact: true }).click();
      await expect(page.locator(heading)).toBeVisible();
      expect(bodies.map((body) => body.name)).toEqual(["서울특별시"]);
    });
  }
}

test("a place in the address wins over the remembered place, and a returning visitor opens at the remembered one", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("raintoday.last-location.v1", JSON.stringify({
      name: "부산광역시", latitude: 35.18, longitude: 129.075, elevationM: null, selection: { kind: "area", areaKind: "administrative-area" },
    }));
  });
  let bodies = await open(page, `/${SEOUL_QUERY}`);
  await expect(page.locator("#forecast-heading")).toBeVisible();
  expect(bodies.map((body) => body.name)).toEqual(["서울특별시 종로구"]);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  bodies = await open(page, "/");
  await expect(page.locator("#forecast-heading")).toBeVisible();
  expect(bodies.map((body) => body.name)).toEqual(["부산광역시"]);
});

test("the answer, the gauges and the comparison read from the blend, one tap deep", async ({ page }) => {
  await open(page, `/${SEOUL_QUERY}`);
  await expect(page.locator(".big:visible")).toHaveText("15%");
  await expect(page.locator("#forecast-heading")).toHaveText("우산 없어도 괜찮아요");
  await page.getByRole("tab", { name: /내일/ }).or(page.getByRole("button", { name: /내일/ }).first()).click();
  await expect(page.locator(".big:visible")).toHaveText("78%");
  await expect(page.locator("#forecast-heading")).toHaveText("우산 꼭 챙기세요");
  await expect(page.locator(".gc")).toHaveCount(8);
  await page.locator(".gc").nth(5).click();
  await expect(page.locator(".gc").nth(5)).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#cmp-block")).toContainText("오후 3시부터 3시간");
  await expect(page.locator("#cmp-block")).toContainText("Open-Meteo");
  await expect(page.locator("#cmp-block")).toContainText("—");
  await page.locator(".gc").nth(5).click();
  await expect(page.locator(".gc").nth(5)).toHaveAttribute("aria-expanded", "false");
});

test("arrow keys move focus between the blocks, Home and End jump to the ends", async ({ page }) => {
  await open(page, `/${SEOUL_QUERY}`);
  const blocks = page.locator(".gc");
  await blocks.nth(2).focus();
  await page.keyboard.press("ArrowRight");
  await expect(blocks.nth(3)).toBeFocused();
  await page.keyboard.press("End");
  await expect(blocks.nth(7)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(blocks.nth(6)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(blocks.nth(0)).toBeFocused();
});

test("every control is at least 44px tall or wide to tap", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, `/${SEOUL_QUERY}`);
  await expect(page.locator("#forecast-heading")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const controls = page.locator("button:visible, nav a:visible");
  await expect.poll(() => controls.evaluateAll((nodes) =>
    nodes.map((node) => ({ label: node.textContent?.trim().slice(0, 20), box: node.getBoundingClientRect() }))
      .filter(({ box }) => box.height < 43.5 && box.width < 43.5)
      .map(({ label }) => label),
  )).toEqual([]);
});

test("a missing block feed leaves the answer and says the hours could not load", async ({ page }) => {
  await open(page, `/${SEOUL_QUERY}`, { blocks: false });
  await expect(page.getByText("시간대별 예보를 불러오지 못했어요")).toBeVisible();
  await expect(page.locator(".gc")).toHaveCount(0);
  await expect(page.locator("#forecast-heading")).toHaveText("우산 없어도 괜찮아요");
});

test("opening an offscreen hourly comparison moves focus to it and Escape returns to the block", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await open(page, `/${SEOUL_QUERY}`);
  await expect(page.locator("#forecast-heading")).toBeVisible();
  await page.evaluate(async () => {
    document.documentElement.style.fontSize = "200%";
    await document.fonts.ready;
  });
  const blocks = page.locator(".gc");
  await blocks.first().focus();
  await page.keyboard.press("Enter");
  const heading = page.locator("#cmp-block h3");
  await expect(heading).toBeInViewport();
  await expect(heading).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(heading).toHaveCount(0);
  await expect(blocks.first()).toBeFocused();
  await expect(blocks.first()).toBeInViewport();
  await page.keyboard.press("ArrowRight");
  await expect(blocks.nth(1)).toBeFocused();
  await expect(blocks.nth(1)).toBeInViewport();
});

test("Escape also closes an in-view hourly comparison from its focused block", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1400 });
  await open(page, `/${SEOUL_QUERY}`);
  const block = page.locator(".gc").first();
  await block.focus();
  await page.keyboard.press("Enter");
  const heading = page.locator("#cmp-block h3");
  await expect(heading).toBeInViewport();
  await expect(block).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(heading).toHaveCount(0);
  await expect(block).toBeFocused();
});

for (const [width, scale] of [[320, "200%"], [384, "100%"], [390, "100%"], [768, "100%"]] as const) {
  test(`hourly labels and comparison tracks stay within their columns at ${width}px and ${scale} text`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await open(page, `/${SEOUL_QUERY}`);
    await expect(page.locator("#forecast-heading")).toBeVisible();
    await page.evaluate(async (size) => {
      document.documentElement.style.fontSize = size;
      await document.fonts.ready;
    }, scale);
    await page.getByRole("button", { name: /^내일 / }).click();
    const blocks = page.locator(".gc");
    await expect(blocks).toHaveCount(8);
    const clipped = await blocks.evaluateAll((tiles) => tiles.flatMap((tile) => {
      const cell = tile.getBoundingClientRect();
      return [...tile.querySelectorAll(".gp, .gt, .gm")].filter((label) => {
        const range = document.createRange();
        range.selectNodeContents(label);
        const bounds = range.getBoundingClientRect();
        return bounds.left < cell.left - 0.5 || bounds.right > cell.right + 0.5;
      }).map((label) => label.textContent);
    }));
    expect(clipped).toEqual([]);

    await blocks.last().click();
    const tracks = page.locator("#cmp-block .bar");
    await expect(tracks).toHaveCount(6);
    const edges = await tracks.evaluateAll((bars) => bars.map((bar) => {
      const rect = bar.getBoundingClientRect();
      return [rect.left, rect.right];
    }));
    for (const [left, right] of edges) {
      expect(left).toBeCloseTo(edges[0][0], 1);
      expect(right).toBeCloseTo(edges[0][1], 1);
    }
    const amount = page.locator("#cmp-block .me .v").last();
    await expect(amount).toHaveText("0.3mm");
    const amountLines = await amount.evaluate((label) => {
      const range = document.createRange();
      range.selectNodeContents(label);
      return range.getClientRects().length;
    });
    expect(amountLines).toBe(1);
    await noOverflow(page);
  });
}

for (const [name, grades, badge] of [["with a leader", undefined, true], ["with thin evidence", "thin", false], ["without grades", "missing", false]] as const) {
  test(`the leader badge is ${badge ? "shown" : "hidden"} ${name}`, async ({ page }) => {
    const { thinGrades } = await import("./fixtures/answer.ts");
    await open(page, `/${SEOUL_QUERY}`, { grades: grades === "thin" ? thinGrades : grades });
    await expect(page.locator("#forecast-heading")).toBeVisible();
    await expect(page.locator(".badge:visible")).toHaveCount(0);
    await page.locator(".tabs button", { hasText: "내일" }).click();
    await expect(page.locator(".badge:visible")).toHaveCount(badge ? 1 : 0);
  });
}

for (const [width, scale] of [[320, "200%"], [390, "100%"], [768, "100%"], [1440, "100%"]] as const) {
  test(`switching forecast days keeps the summary in place at ${width}px and ${scale} text`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, `/${SEOUL_QUERY}`);
    await expect(page.locator("#forecast-heading")).toBeVisible();
    await page.evaluate(async (size) => {
      document.documentElement.style.fontSize = size;
      await document.fonts.ready;
    }, scale);

    const positions = () => page.locator(".big:visible, #forecast-heading, .trust, #h-hours").evaluateAll((nodes) =>
      nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        return [rect.left, rect.top + window.scrollY];
      }),
    );
    const today = await positions();
    expect(today).toHaveLength(4);

    await page.getByRole("button", { name: /^내일 / }).click();
    await expect(page.locator(".badge")).toBeVisible();
    const gauge = (await page.locator(".gauge").boundingBox())!;
    expect((await page.locator(".badge").boundingBox())!.y).toBeGreaterThan(gauge.y + gauge.height);
    expect(await positions()).toEqual(today);
    await noOverflow(page);

    await page.getByRole("button", { name: /^오늘 / }).click();
    await expect(page.locator(".badge")).toBeHidden();
    expect(await positions()).toEqual(today);
  });
}

test("100% fits the forecast summary at 320px with 250% text", async ({ page }) => {
  const forecast = seoulForecast();
  forecast.week![1].probability = 100;
  await page.setViewportSize({ width: 320, height: 850 });
  await page.clock.setFixedTime(FIXED_NOW);
  await page.route("**/api/local-forecast", (route) => route.fulfill({ json: forecast }));
  await page.goto(`/${SEOUL_QUERY}`);
  await expect(page.locator("#forecast-heading")).toBeVisible();
  await page.evaluate(async () => {
    document.documentElement.style.fontSize = "250%";
    await document.fonts.ready;
  });

  const answer = page.locator(".answer");
  const overflow = () => answer.evaluate((node) => node.scrollWidth - node.clientWidth);
  expect(await overflow()).toBe(0);
  const tomorrow = page.getByRole("button", { name: "내일 100%" });
  await tomorrow.click();
  await expect(page.locator(".big:visible")).toHaveText("100%");
  expect(await overflow()).toBe(0);

  const today = page.getByRole("button", { name: "오늘 15%" });
  for (const style of ['font-family: "Times New Roman", serif', "font-family: monospace; letter-spacing: .04em"]) {
    await page.addStyleTag({ content: `.big { ${style} }` });
    await today.click();
    expect(await overflow()).toBe(0);
    await tomorrow.click();
    expect(await overflow()).toBe(0);
  }
});

for (const [status, text] of [[400, "서비스 지역 밖이에요"], [429, "요청이 많아서"], [503, "예보를 불러오지 못했어요"]] as const) {
  test(`the API answering ${status} is explained in its own words`, async ({ page }) => {
    await page.clock.setFixedTime(FIXED_NOW);
    await page.route("**/api/local-forecast", (route) => route.fulfill({ status, json: { error: "x" } }));
    await page.goto(`/${SEOUL_QUERY}`);
    await expect(page.getByText(text).first()).toBeVisible();
  });
}

for (const [width, scale] of [[320, "100%"], [320, "200%"], [390, "100%"], [768, "100%"], [1440, "100%"]] as const) {
  for (const [label, path] of [["landing", "/"], ["forecast", `/${SEOUL_QUERY}`], ["grades", `/grades${SEOUL_QUERY}`]] as const) {
    test(`no horizontal overflow at ${width}px, text ${scale}, ${label}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.addInitScript((size) => {
        document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = size; });
      }, scale);
      await open(page, path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await noOverflow(page);
    });
  }
}

test("under reduced motion the water is a single still frame and nothing animates", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page, "/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const state = await page.locator("canvas").first().getAttribute("data-water");
  expect(["still", "off"]).toContain(state);
  const running = await page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === "running").length);
  expect(running).toBe(0);
});

test("the water pauses when the tab is hidden", async ({ page }) => {
  await open(page, "/");
  const canvas = page.locator("canvas").first();
  test.skip((await canvas.getAttribute("data-water")) === "off", "no WebGL in this browser");
  await expect(canvas).toHaveAttribute("data-water", "running");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(canvas).toHaveAttribute("data-water", "paused");
});

test("the page follows the device's colour scheme, with no toggle", async ({ page }) => {
  await open(page, "/");
  await expect(page.getByRole("button", { name: /테마|다크|라이트/ })).toHaveCount(0);
  const bgs: string[] = [];
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    bgs.push(await page.evaluate(() => getComputedStyle(document.body).backgroundColor));
  }
  expect(bgs[0]).not.toBe(bgs[1]);
});
