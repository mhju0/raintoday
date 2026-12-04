import { expect, test } from "@playwright/test";
import { JSDOM } from "jsdom";
import { FIXED_NOW, SEOUL_QUERY, seoulForecast, thinGrades } from "./fixtures/answer.ts";

const origin = "https://raintoday.vercel.app";
const publicDeployment = process.env.VERCEL_ENV === "production";

test("the 성적표 ranks the services, dates its numbers and explains the scoring", async ({ page }) => {
  await page.clock.setFixedTime(FIXED_NOW);
  await page.route("**/api/local-forecast", (route) => route.fulfill({ json: seoulForecast() }));
  await page.goto(`/grades${SEOUL_QUERY}`);
  await expect(page.locator("#grades-heading")).toBeVisible();
  await expect(page.getByText("2026년 12월 4일 기준 · 최근 30일").first()).toBeVisible();
  await expect(page.locator(".def > p")).toHaveText([/^비 올 때 맞힘/, /^안 올 때 빗나감/]);
  await expect(page.locator(".rank li").first()).toContainText("Open-Meteo");
  await expect(page.locator(".rank li").first()).toContainText(/비 올 때 맞힘\s\d+%.*안 올 때 빗나감\s\d+%/);
  await expect(page.getByRole("heading", { name: "채점은 이렇게 해요" })).toBeVisible();
  await expect(page.getByText("16일 이상")).toBeVisible();
  await expect(page.locator(".said li")).toHaveCount(7);
});

test("with thin evidence the 성적표 ranks nobody and says it is still collecting", async ({ page }) => {
  await page.clock.setFixedTime(FIXED_NOW);
  await page.route("**/api/local-forecast", (route) => route.fulfill({ json: seoulForecast({ grades: thinGrades }) }));
  await page.goto(`/grades${SEOUL_QUERY}`);
  await expect(page.getByText("아직 성적을 매기는 중이에요")).toBeVisible();
  await expect(page.locator(".sc")).toHaveCount(0);
  await expect(page.getByText(/\d위/)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "채점은 이렇게 해요" })).toBeVisible();
});

test("/behind-the-data redirects permanently to the 성적표", async ({ request }) => {
  const response = await request.get("/behind-the-data?station=108", { maxRedirects: 0 });
  expect(response.status()).toBe(308);
  expect(new URL(response.headers().location, origin).pathname).toBe("/grades");
});

test("the forecast and 성적표 pages share clean, page-specific metadata", async ({ request }) => {
  for (const [route, canonical] of [
    ["/", origin],
    [`/${SEOUL_QUERY}&utm_source=test`, origin],
    ["/grades", `${origin}/grades`],
    [`/grades${SEOUL_QUERY}`, `${origin}/grades`],
  ]) {
    const response = await request.get(route, { headers: { "User-Agent": "facebookexternalhit/1.1" } });
    expect(response.status()).toBe(200);
    const { window } = new JSDOM(await response.text());
    const { document } = window;
    const meta = (selector: string) => document.head.querySelector<HTMLMetaElement>(selector)?.content;
    expect(document.documentElement.lang).toBe("ko");
    expect(document.head.querySelector("link[rel=canonical]")?.getAttribute("href")).toBe(canonical);
    expect(meta('meta[property="og:url"]')).toBe(canonical);
    expect(meta('meta[property="og:title"]')).toBe(document.title);
    expect(new URL(meta('meta[property="og:image"]')!).pathname).toBe("/opengraph-image");
    if (publicDeployment) expect(meta('meta[name="robots"]') ?? "").not.toContain("noindex");
    else expect(meta('meta[name="robots"]')).toContain("noindex");
    window.close();
  }
  const image = await request.get("/opengraph-image");
  expect(image.status()).toBe(200);
  expect(image.headers()["content-type"]).toContain("image/png");
});

test("crawl routes only advertise the forecast and the 성적표 on production", async ({ request }) => {
  const sitemap = await (await request.get("/sitemap.xml")).text();
  const locations = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1]);
  expect(locations).toEqual(publicDeployment ? [`${origin}/`, `${origin}/grades`] : []);
  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toMatch(/User-Agent: \*\r?\nAllow: \/\r?\nDisallow: \/api\//);
});

test("an unknown page is a calm Korean 404 with a way back", async ({ page }) => {
  const response = await page.goto("/no-such-page");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("link", { name: /처음으로|예보/ }).first()).toBeVisible();
});

test("a build served off Vercel does not ask for the analytics script", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => { if (/_vercel\/(insights|speed-insights)/.test(request.url())) asked.push(request.url()); });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(asked).toEqual([]);
});
