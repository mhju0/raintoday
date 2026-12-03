import { expect, test, type Page } from "@playwright/test";
import { compactCapture, compactForecast, compactPlace, compactUrl } from "./fixtures/compact-forecast.ts";

const firstStart = Date.parse("2026-11-23T12:00:00+09:00");

async function openForecast(page: Page, dry = false) {
  await page.clock.setFixedTime(compactCapture);
  let requests = 0;
  await page.route("**/api/local-forecast", (route) => {
    requests += 1;
    return route.fulfill({ json: compactForecast(dry) });
  });
  await page.goto(compactUrl);
  await expect(page.locator("#forecast-heading")).toBeVisible();
  return () => requests;
}

for (const dry of [false, true]) {
  test(`compact ${dry ? "dry" : "wet"} forecast fits the first 390 × 664 screen`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 664 });
    await openForecast(page, dry);
    const title = page.locator("#forecast-heading");
    await expect(title).toHaveText(dry ? "오늘 비 가능성이 낮아요" : "오늘 우산을 꼭 챙기세요");
    const tiles = page.locator(".local-hourly-grid li");
    const firstFull = tiles.nth(1);
    const compare = page.locator("#forecast-compare");
    for (const item of [title, compare, tiles.first().locator(".local-ribbon-val"),
      firstFull.locator(".local-ribbon-val"), firstFull.locator(".local-hourly-mm")]) {
      await expect(item).toBeInViewport({ ratio: 1 });
    }
    await expect(tiles.first().getByRole("button")).toHaveAttribute("aria-pressed", "true");
    await expect(compare).toHaveText("11월 23일 12:00–15:00 예보 비교");
    await expect(compare).toHaveAttribute("href", `#compare=${firstStart}`);
    if (dry) {
      await expect(page.getByText("오늘 자정까지 남은 온전한 시간대의 예보를 비교했어요.")).toBeVisible();
      await expect(firstFull.locator(".local-hourly-mm")).toHaveText("0 mm");
    } else {
      await expect(page.locator(".local-answer-action").getByText("1.66 mm", { exact: true })).toHaveCSS("white-space", "nowrap");
    }
  });
}

test("long place and umbrella heading fit at 320px with 200% text", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = "200%"; });
  });
  await openForecast(page, true);
  await expect(page.getByText(compactPlace, { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#forecast-heading")).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test.use({ hasTouch: true, reducedMotion: "reduce" });

test("touch controls keep one absolute period through midnight comparison and return", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  const requests = await openForecast(page);
  const compare = page.locator("#forecast-compare");
  const next = page.getByRole("button", { name: "다음 시간대" });
  const previous = page.getByRole("button", { name: "앞 시간대" });
  const scroller = page.locator(".local-ribbon-scroll");
  const pressed = page.locator(".local-hourly-hit[aria-pressed=true]");
  const details = page.locator("summary").filter({ hasText: "위치와 현재 기온" });
  await details.tap();
  await expect(page.locator(".local-strip time")).toBeVisible();
  await expect(page.locator(".local-strip time")).toHaveText("관측 2026-11-23 13:05 KST");
  await expect(previous).toHaveAttribute("aria-disabled", "true");
  for (let index = 0; index < 4; index += 1) await next.tap();
  const midnight = Date.parse("2026-11-24T00:00:00+09:00");
  await expect(compare).toHaveAttribute("href", `#compare=${midnight}`);
  await expect(compare).toHaveAccessibleName("11월 24일 00:00–03:00 예보 비교");
  await expect(pressed).toHaveAccessibleName(/11월 24일 00:00–03:00/);
  const left = await scroller.evaluate((element) => element.scrollLeft);
  const top = await page.evaluate(() => scrollY);
  expect(left).toBeGreaterThan(0);
  await compare.tap();
  await expect(page.getByRole("heading", { name: "시간대별 예보 비교", exact: true })).toBeFocused();
  await expect(page.getByText(`${compactPlace} · 11월 24일 00:00–03:00 KST`)).toBeVisible();
  await page.getByRole("combobox", { name: "서비스별 예보 보기" }).selectOption("kma");
  await expect(page.getByRole("region", { name: "서비스 원값" }).getByRole("table")).toBeVisible();
  await page.goBack();
  await expect(compare).toBeFocused();
  await expect(pressed).toHaveAccessibleName(/11월 24일 00:00–03:00/);
  expect(await scroller.evaluate((element) => element.scrollLeft)).toBe(left);
  expect(await page.evaluate(() => scrollY)).toBe(top);
  await expect(page.locator(".local-strip time")).toBeVisible();
  await details.tap();
  await expect(page.locator(".local-strip time")).toBeHidden();
  expect(requests()).toBe(1);
});

test("keyboard users can recover from denied location and retry the same search result", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "geolocation", { value: {
      getCurrentPosition(_success: PositionCallback, fail: PositionErrorCallback) {
        setTimeout(() => fail({ code: 1 } as GeolocationPositionError), 30);
      },
    } });
  });
  await page.clock.setFixedTime(compactCapture);
  const candidate = { id: "1168010100", name: "역삼동", label: compactPlace, latitude: 37.4999, longitude: 127.0366,
    kind: "legal-area", districtName: "강남구", elevationM: null };
  await page.route("**/api/locations/search?*", (route) => route.fulfill({ json: {
    results: new URL(route.request().url()).searchParams.get("q") === "역삼동" ? [candidate] : [],
  } }));
  const requests: unknown[] = [];
  await page.route("**/api/local-forecast", (route) => {
    requests.push(route.request().postDataJSON());
    return requests.length === 1 ? route.fulfill({ status: 503, json: { error: "forecast_unavailable" } })
      : route.fulfill({ json: compactForecast(true) });
  });

  await page.goto("/");
  await expect(page.getByRole("button", { name: /오늘비/ })).toBeVisible();
  const gps = page.getByRole("button", { name: "내 위치로 보기" });
  await gps.focus();
  await gps.press("Enter");
  const status = page.locator(".local-location-notice");
  await expect(status).toHaveText("위치 권한이 꺼져 있어요. 지역 이름을 검색해 주세요.");
  expect(await status.evaluate((element) => element.previousElementSibling?.textContent)).toContain("내 위치로 보기");
  await expect(gps).toBeFocused();
  await page.keyboard.press("Tab");
  const search = page.getByRole("combobox", { name: "대한민국 지역 검색" });
  await expect(search).toBeFocused();
  await search.fill("없는동");
  await expect(page.getByText(/일치하는 행정구역을 찾지 못했어요/)).toBeVisible();
  await search.fill("역삼동");
  await expect(page.getByRole("option", { name: /역삼동/ })).toBeVisible();
  await search.press("Enter");
  await expect(page.locator("#forecast-error")).toBeFocused();
  await page.getByRole("button", { name: "다시 시도" }).press("Enter");
  await expect(page.locator("#forecast-heading")).toBeFocused();
  expect(requests).toHaveLength(2);
  expect(requests[0]).toEqual(requests[1]);
});

test("320 CSS px reflow preserves keyboard targets with reduced motion", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 256 });
  const requests = await openForecast(page);
  const first = page.locator(".local-hourly-hit").first();
  await first.focus();
  await page.keyboard.press("End");
  const last = page.locator(".local-hourly-hit").last();
  await expect(last).toBeFocused();
  await expect(last).toHaveAttribute("aria-pressed", "true");
  await expect(last).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Home");
  await expect(first).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  const compare = page.locator("#forecast-compare");
  const steps = page.locator(".local-hourly-steps");
  const [compareBox, stepsBox] = await Promise.all([compare.boundingBox(), steps.boundingBox()]);
  expect(compareBox!.x).toBeGreaterThanOrEqual(stepsBox!.x + stepsBox!.width);
  expect(compareBox!.y + compareBox!.height / 2).toBeCloseTo(stepsBox!.y + stepsBox!.height / 2, 0);
  await compare.press("Enter");
  await expect(page.locator("#comparison-heading")).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.getByRole("link", { name: "← 예보로 돌아가기" }).press("Enter");
  await expect(compare).toBeFocused();
  expect(requests()).toBe(1);
});
