import assert from "node:assert/strict";
import test from "node:test";
import nextConfig from "../next.config.ts";

test("permissions policy allows the user-triggered same-origin location flow", async () => {
  assert.equal(typeof nextConfig.headers, "function");
  const rules = await nextConfig.headers!();
  const policy = rules
    .flatMap((rule) => rule.headers)
    .find((header) => header.key === "Permissions-Policy")?.value;

  assert.equal(
    policy,
    "camera=(), microphone=(), geolocation=(self), payment=()",
  );
});

test("the content security policy needs no CDN: fonts are self-hosted", async () => {
  const rules = await nextConfig.headers!();
  const csp = rules.flatMap((rule) => rule.headers).find((header) => header.key === "Content-Security-Policy")?.value;
  assert.ok(csp);
  assert.match(csp, /font-src 'self' data:(;|$)/);
  assert.match(csp, /style-src 'self' 'unsafe-inline'/);
  assert.ok(!/https?:\/\/(?!.*sentry)[^\s;]*(jsdelivr|googleapis|gstatic)/.test(csp));
});

test("/behind-the-data is a permanent redirect to the 성적표", async () => {
  const redirects = await nextConfig.redirects!();
  assert.deepEqual(
    redirects.find((rule) => rule.source === "/behind-the-data"),
    { source: "/behind-the-data", destination: "/grades", permanent: true },
  );
});

test("the retired weather routes still land on the forecast", async () => {
  const redirects = await nextConfig.redirects!();
  for (const source of ["/atmosphere", "/diagnostics"]) {
    assert.equal(redirects.find((rule) => rule.source === source)?.destination, "/");
  }
});

test("the sitemap advertises the forecast, grades and Seoul guide", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../app/sitemap.ts", import.meta.url), "utf8");
  assert.match(source, /\["\/", "\/grades", "\/seoul"\]/);
  assert.ok(!source.includes("behind-the-data"));
});
