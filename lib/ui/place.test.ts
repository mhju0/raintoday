import assert from "node:assert/strict";
import test from "node:test";
import {
  coarsenForStorage,
  locationFromSearch,
  parseStoredLocation,
  placeQuery,
  resolveStartPlace,
  shareableSearch,
  type ChosenForecastLocation,
} from "./place.ts";

const seoul: ChosenForecastLocation = {
  name: "서울특별시 종로구",
  latitude: 37.573,
  longitude: 126.979,
  elevationM: null,
  selection: { kind: "area", areaKind: "administrative-area" },
};
const busan: ChosenForecastLocation = { ...seoul, name: "부산광역시", latitude: 35.1797, longitude: 129.0750 };

test("a shared link keeps the format it has always had", () => {
  const search = shareableSearch(seoul)!;
  assert.match(search, /^\?lat=37\.57300&lon=126\.97900&name=/);
  assert.ok(search.endsWith("&area=h"));
  assert.deepEqual(locationFromSearch(search), seoul);
  assert.equal(shareableSearch({ ...seoul, selection: { kind: "area", areaKind: "legal-area" } })?.endsWith("&area=b"), true);
});

test("a device fix is never written into an address", () => {
  const device: ChosenForecastLocation = { ...seoul, name: "현재 위치", selection: { kind: "device", accuracyM: 20 } };
  assert.equal(shareableSearch(device), null);
  assert.equal(placeQuery(device), "");
  assert.equal(placeQuery(null), "");
});

test("a malformed place in the address is refused rather than guessed", () => {
  for (const search of [
    "?lat=&lon=126.9&name=a",
    "?lat=37.5&lon=126.9",
    "?lat=0&lon=0&name=a",
    "?lat=37.5&lon=126.9&name=a&area=x",
    "?lat=37.5&lat=38&lon=126.9&name=a",
    `?lat=37.5&lon=126.9&name=${"가".repeat(81)}`,
  ]) {
    assert.equal(locationFromSearch(search), null, search);
  }
});

test("a place named in the address always wins over the remembered place", () => {
  const result = resolveStartPlace(shareableSearch(seoul)!, busan);
  assert.equal(result.kind, "url");
  assert.equal(result.kind === "url" && result.location.name, seoul.name);
});

test("an unreadable place in the address does not fall back to the remembered place", () => {
  assert.deepEqual(resolveStartPlace("?lat=abc&lon=1&name=x", busan), { kind: "invalid-url" });
});

test("a returning visitor opens at the remembered place, unless they asked for the landing page", () => {
  assert.deepEqual(resolveStartPlace("", busan), { kind: "stored", location: busan });
  assert.deepEqual(resolveStartPlace("?utm_source=x", busan), { kind: "stored", location: busan });
  assert.deepEqual(resolveStartPlace("?choose=1", busan), { kind: "choose" });
  assert.deepEqual(resolveStartPlace("", null), { kind: "none" });
});

test("what is stored is coarse and survives a round trip; garbage is ignored", () => {
  const coarse = coarsenForStorage({ ...seoul, latitude: 37.57312345, longitude: 126.97912345 });
  assert.equal(coarse.latitude, 37.573);
  assert.equal(coarse.longitude, 126.979);
  assert.deepEqual(parseStoredLocation(JSON.stringify(seoul)), seoul);
  assert.equal(parseStoredLocation("not json"), null);
  assert.equal(parseStoredLocation(JSON.stringify({ name: "x" })), null);
  assert.equal(parseStoredLocation(null), null);
});
