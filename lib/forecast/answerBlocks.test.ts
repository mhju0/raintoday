import assert from "node:assert/strict";
import test from "node:test";
import { buildAnswerBlocks } from "./answerBlocks.ts";
import { forecastHours, HOURLY_HORIZON_HOURS } from "../providers/base.ts";
import type { HourlyForecast, ProviderSnapshot } from "../types.ts";

const TODAY = "2026-12-04";
const TOMORROW = "2026-12-05";
const stamp = (date: string, hour: number) =>
  hour === 24
    ? `${new Date(Date.parse(`${date}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10)}T00:00:00+09:00`
    : `${date}T${String(hour).padStart(2, "0")}:00:00+09:00`;

/** Hour-ending stamps: the hour with index i (i:00 to i+1:00) is stamped i+1. */
function series(from: number, chance: (index: number, day: string) => number | null, amount: (index: number) => number | null = () => null, range?: (index: number) => HourlyForecast["precipitationAmountRange"]): HourlyForecast[] {
  return [TODAY, TOMORROW].flatMap((day) =>
    Array.from({ length: 24 }, (_, index): HourlyForecast[] => {
      if (day === TODAY && index < from) return [];
      return [{
        time: stamp(day, index + 1),
        temperature: 5,
        precipitationProbability: chance(index, day),
        precipitationAmount: amount(index),
        ...(range ? { precipitationAmountRange: range(index) } : {}),
        windSpeed: null,
        humidity: null,
        condition: "cloudy",
      }];
    }).flat());
}

function snapshot(id: ProviderSnapshot["id"], hourly: HourlyForecast[], stale = false): ProviderSnapshot {
  return {
    id,
    status: {
      id, name: id, availability: "ok", message: "ok", missingEnvVars: [],
      lastUpdated: "2026-12-04T09:00:00+09:00", fromCache: false, stale,
    },
    current: null,
    hourly,
    daily: [],
  };
}

test("always eight blocks for today and for tomorrow, from the response time", () => {
  const now = new Date("2026-12-04T14:20:00+09:00");
  const days = buildAnswerBlocks([], now);
  assert.deepEqual(days.map((day) => day.date), [TODAY, TOMORROW]);
  for (const day of days) {
    assert.deepEqual(day.blocks.map((block) => block.startHour), [0, 3, 6, 9, 12, 15, 18, 21]);
    assert.ok(day.blocks.every((block) => block.date === day.date && block.members.length === 4));
    assert.ok(day.blocks.every((block) => block.probability === null && block.amountMm === null));
  }
  assert.deepEqual(days[0].blocks.map((block) => [block.past, block.current]), [
    [true, false], [true, false], [true, false], [true, false], [false, true], [false, false], [false, false], [false, false],
  ]);
  assert.ok(days[1].blocks.every((block) => !block.past && !block.current));
  // A block that ends exactly now is past, and the next one is current.
  const edge = buildAnswerBlocks([], new Date("2026-12-04T15:00:00+09:00"))[0].blocks;
  assert.deepEqual([edge[4].past, edge[4].current, edge[5].current], [true, false, true]);
});

test("members are the four hourly services in registry order, with their own block chances", () => {
  const now = new Date("2026-12-04T00:30:00+09:00");
  const day = buildAnswerBlocks([
    snapshot("open-meteo", series(0, (index) => (index === 4 ? 80 : 10))),
    snapshot("kma", series(0, () => 20)),
    snapshot("pirate-weather", series(0, () => 99)),
    snapshot("weather-api", series(0, () => 30)),
    snapshot("visual-crossing", series(0, () => 40)),
  ], now)[0];
  const block = day.blocks[1]; // hours 3, 4, 5
  assert.deepEqual(block.members.map((member) => [member.id, member.probability]), [
    ["open-meteo", 80], ["kma", 20], ["weather-api", 30], ["visual-crossing", 40],
  ]);
  assert.equal(block.probability, 42.5, "the plain mean, never weighted");
  assert.equal(day.blocks[0].members[0].probability, 10);
});

test("a stamp for hour 8 belongs to the 6-9 block and the next midnight closes the last one", () => {
  const now = new Date("2026-12-04T00:30:00+09:00");
  const days = buildAnswerBlocks([snapshot("open-meteo", series(0, (index) => (index === 23 ? 66 : index === 8 ? 77 : 1)))], now);
  assert.equal(days[0].blocks[2].members[0].probability, 77);
  assert.equal(days[0].blocks[3].members[0].probability, 1);
  assert.equal(days[0].blocks[7].members[0].probability, 66, "the tomorrow 00:00 stamp is today's hour 23");
  assert.equal(days[1].blocks[0].members[0].probability, 1, "and tomorrow's first block starts at its own 01:00 stamp");
});

test("a block missing an hour has no chance, except the block holding now keeps the hours left", () => {
  const now = new Date("2026-12-04T14:20:00+09:00");
  // Series begin at hour 13, as providers start from the present: the 12-15 block lacks hour 12.
  const days = buildAnswerBlocks([snapshot("open-meteo", series(13, (index) => index))], now);
  const [today] = days;
  assert.equal(today.blocks[3].members[0].probability, null, "an elapsed block with missing hours");
  assert.equal(today.blocks[4].current, true);
  assert.equal(today.blocks[4].members[0].probability, 14, "highest of hours 13 and 14");
  assert.equal(today.blocks[4].members[0].amountMm, null, "an amount still needs all three hours");
  assert.equal(today.blocks[5].members[0].probability, 17);
});

test("a block amount is the mean of the members that state all three hours; bands are never numbers", () => {
  const now = new Date("2026-12-04T00:30:00+09:00");
  const days = buildAnswerBlocks([
    snapshot("open-meteo", series(0, () => 50, () => 1)),
    snapshot("kma", series(0, () => 50, () => null, () => ({ lowMm: 0, highMm: 1 }))),
    snapshot("weather-api", series(0, () => 50, () => 2)),
    snapshot("visual-crossing", series(0, () => 50, (index) => (index === 4 ? null : 3))),
  ], now);
  const block = days[0].blocks[1];
  assert.deepEqual(block.members.map((member) => member.amountMm), [3, null, 6, null]);
  assert.equal(block.amountMm, 4.5);
  assert.equal(days[0].blocks[0].amountMm, (3 + 6 + 9) / 3);
});

test("a stale service is listed with nulls and leaves the mean to the others", () => {
  const now = new Date("2026-12-04T00:30:00+09:00");
  const [today] = buildAnswerBlocks([
    snapshot("open-meteo", series(0, () => 60)),
    snapshot("weather-api", series(0, () => 10), true),
  ], now);
  const members = today.blocks[2].members;
  assert.deepEqual(members.map((member) => member.probability), [60, null, null, null]);
  assert.equal(today.blocks[2].probability, 60);
});

test("adapters keep enough hours for tomorrow's last block from any hour of today", () => {
  // At 00:xx KST, tomorrow's 21–24 block needs the hour-ending stamp at 00:00 two days on: 49 entries.
  assert.ok(HOURLY_HORIZON_HOURS >= 49);
});

test("a fresh response retains the full current total without reviving elapsed chances", () => {
  const rows = series(12, (index) => index === 12 ? 90 : 20, () => 1);
  for (const minutes of [80, 100, 170]) {
    const now = new Date(Date.parse(stamp(TODAY, 12)) + minutes * 60_000);
    const { hourly, elapsedBlockHours } = forecastHours(rows, +now, (row) => Date.parse(row.time), (row) => row);
    const source = { ...snapshot("open-meteo", hourly), elapsedBlockHours };
    const block = buildAnswerBlocks([source], now)[0].blocks[4];
    assert.equal(block.amountMm, 3);
    assert.equal(block.probability, minutes === 80 ? 90 : 20);
    if (minutes > 90) {
      assert.equal(buildAnswerBlocks([snapshot("open-meteo", hourly)], now)[0].blocks[4].amountMm, null);
    }
  }
});
