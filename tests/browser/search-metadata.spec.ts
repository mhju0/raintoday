import { expect, test } from "@playwright/test";
import { JSDOM } from "jsdom";

const origin = "https://raintoday.vercel.app";
const publicDeployment = process.env.VERCEL_ENV === "production";

test("forecast and station links share clean, page-specific metadata", async ({ request }) => {
  for (const [route, canonical, title] of [
    ["/", origin, "오늘비: 내 위치의 오늘·내일 비 예보"],
    ["/?lat=37.5665&lon=126.978&name=Seoul&area=h&utm_source=test", origin, "오늘비: 내 위치의 오늘·내일 비 예보"],
    ["/behind-the-data", `${origin}/behind-the-data`, "이 예보를 어떻게 채점하는가: 오늘비"],
    ["/behind-the-data?station=108&origin=%3Flat%3D37.56%26lon%3D126.97", `${origin}/behind-the-data`, "이 예보를 어떻게 채점하는가: 오늘비"],
  ]) {
    const response = await request.get(route, { headers: { "User-Agent": "facebookexternalhit/1.1" } });
    expect(response.status()).toBe(200);
    const { window } = new JSDOM(await response.text());
    const { document } = window;
    const meta = (selector: string) => document.head.querySelector<HTMLMetaElement>(selector)?.content;

    expect(document.title).toBe(title);
    expect(document.head.querySelector("link[rel=canonical]")?.getAttribute("href")).toBe(canonical);
    expect(meta('meta[property="og:url"]')).toBe(canonical);
    expect(meta('meta[property="og:title"]')).toBe(title);
    expect(meta('meta[name="twitter:title"]')).toBe(title);
    expect(meta('meta[property="og:description"]')).toBe(meta('meta[name="description"]'));
    expect(meta('meta[name="twitter:description"]')).toBe(meta('meta[name="description"]'));
    const image = meta('meta[property="og:image"]');
    expect(image).toBeDefined();
    expect(new URL(image!).origin).toBe(origin);
    expect(new URL(image!).pathname).toBe("/opengraph-image");
    expect(meta('meta[name="twitter:image"]')).toBe(image);
    if (publicDeployment) {
      expect(meta('meta[name="robots"]') ?? "").not.toContain("noindex");
    } else {
      expect(meta('meta[name="robots"]')).toContain("noindex");
    }
    window.close();
  }
  const image = await request.get("/opengraph-image");
  expect(image.status()).toBe(200);
  expect(image.headers()["content-type"]).toContain("image/png");
});

test("crawl routes only advertise the two clean URLs on production", async ({ request }) => {
  const robots = await request.get("/robots.txt");
  const sitemap = await request.get("/sitemap.xml");
  expect(robots.status()).toBe(200);
  expect(sitemap.status()).toBe(200);
  expect(robots.headers()["content-type"]).toContain("text/plain");
  expect(sitemap.headers()["content-type"]).toContain("application/xml");
  const rules = await robots.text();
  const contents = await sitemap.text();
  expect(rules).toMatch(/User-Agent: \*\r?\nAllow: \/\r?\nDisallow: \/api\//);
  const locations = [...contents.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1]);
  if (publicDeployment) {
    expect(rules).toContain(`Sitemap: ${origin}/sitemap.xml`);
    expect(locations).toEqual([`${origin}/`, `${origin}/behind-the-data`]);
  } else {
    expect(rules).not.toContain("Sitemap:");
    expect(locations).toEqual([]);
  }
});
