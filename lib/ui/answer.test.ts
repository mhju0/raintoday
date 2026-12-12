import assert from "node:assert/strict";
import test from "node:test";
import type { AnswerBlock, GradeRecentDay } from "../answerView.ts";
import {
  asOfLine,
  blockClock,
  describeRainWindow,
  forecastRange,
  hourlyEnd,
  hourLabel,
  mmText,
  percentText,
  recentVerdict,
  rollingBlocks,
  serviceCount,
  umbrellaCopy,
} from "./answer.ts";

test("the umbrella line has two thresholds, at 35 and 60 percent", () => {
  assert.equal(umbrellaCopy(34)?.title, "우산 없어도 괜찮아요");
  assert.equal(umbrellaCopy(35)?.title, "작은 우산 하나 챙기면 좋아요");
  assert.equal(umbrellaCopy(59)?.title, "작은 우산 하나 챙기면 좋아요");
  assert.equal(umbrellaCopy(60)?.title, "우산 꼭 챙기세요");
  assert.equal(umbrellaCopy(0)?.level, 0);
  assert.equal(umbrellaCopy(100)?.level, 2);
});

test("the umbrella line reads the number that is printed, so copy and percentage never disagree", () => {
  assert.equal(percentText(34.6), "35%");
  assert.equal(umbrellaCopy(34.6)?.level, 1);
  assert.equal(percentText(59.4), "59%");
  assert.equal(umbrellaCopy(59.4)?.level, 1);
});

test("a missing chance prints a dash and gives no umbrella advice", () => {
  assert.equal(umbrellaCopy(null), null);
  assert.equal(umbrellaCopy(undefined), null);
  assert.equal(umbrellaCopy(Number.NaN), null);
  assert.equal(percentText(null), "—");
  assert.equal(percentText(undefined), "—");
});

test("a missing amount is a dash, never zero; a real zero stays zero", () => {
  assert.equal(mmText(null), "—");
  assert.equal(mmText(undefined), "—");
  assert.equal(mmText(0), "0mm");
  assert.equal(mmText(6.4), "6.4mm");
  assert.equal(mmText(15.24), "15mm", "ten and up drops the decimal");
  assert.equal(mmText(9.96), "10mm");
  assert.equal(mmText(0.04), "0.1mm", "a trace is not printed as a dry 0");
});

test("hours read the way people say them", () => {
  assert.deepEqual([0, 9, 12, 15, 21].map(hourLabel), ["오전 12시", "오전 9시", "오후 12시", "오후 3시", "오후 9시"]);
});

test("the number of services is spoken, then counted past five", () => {
  assert.equal(serviceCount(5), "다섯 곳");
  assert.equal(serviceCount(2), "두 곳");
  assert.equal(serviceCount(6), "6곳");
});

test("public numbers carry their date and window", () => {
  assert.equal(asOfLine("2026-12-04", 30), "2026년 12월 4일 기준 · 최근 30일");
});

function block(startHour: number, probability: number | null): AnswerBlock {
  return { date: "2026-12-05", startHour, probability, amountMm: null, members: [], past: false, current: false };
}

test("the rain window names the strong hours, or the umbrella hours when none are strong", () => {
  const strong = [0, 3, 6, 9, 12, 15, 18, 21].map((h, i) => block(h, [20, 22, 30, 45, 72, 85, 70, 38][i]));
  assert.deepEqual(describeRainWindow(strong), { words: "오후부터 저녁까지 비가 올 가능성이 높아요", window: "오후 12시 ~ 오후 9시" });
  const mild = [0, 3, 6, 9, 12, 15, 18, 21].map((h, i) => block(h, [5, 5, 10, 40, 45, 20, 10, 5][i]));
  assert.deepEqual(describeRainWindow(mild), { words: "오전부터 오후까지 비가 올 수 있어요", window: "오전 9시 ~ 오후 3시" });
  const dry = [0, 3, 6, 9, 12, 15, 18, 21].map((h) => block(h, 8));
  assert.deepEqual(describeRainWindow(dry), { words: "비 소식 없어요", window: null });
});

test("without block data the page claims nothing about timing", () => {
  assert.deepEqual(describeRainWindow(undefined), { words: null, window: null });
  assert.deepEqual(describeRainWindow([block(0, null), block(3, null)]), { words: null, window: null });
});

test("blocks are past, current or ahead by the live KST clock", () => {
  const b = { date: "2026-12-04", startHour: 12 };
  const at = (hh: string) => Date.parse(`2026-12-04T${hh}:00+09:00`);
  assert.deepEqual(blockClock(b, at("11:59")), { past: false, current: false });
  assert.deepEqual(blockClock(b, at("12:00")), { past: false, current: true });
  assert.deepEqual(blockClock(b, at("14:59")), { past: false, current: true });
  assert.deepEqual(blockClock(b, at("15:00")), { past: true, current: false });
});

test("the today strip starts at the block the clock is in and rolls across midnight", () => {
  const day = (date: string) => [0, 3, 6, 9, 12, 15, 18, 21].map((startHour) => ({ date, startHour }));
  const today = day("2026-12-05");
  const tomorrow = day("2026-12-06");
  const at = (stamp: string) => Date.parse(`${stamp}+09:00`);
  const hours = (strip: ReturnType<typeof rollingBlocks>) => strip.map(({ block, tomorrow: next }) => `${next ? "+" : ""}${block.startHour}`);

  assert.deepEqual(hours(rollingBlocks([today, tomorrow], at("2026-12-05T03:40"))), ["3", "6", "9", "12", "15", "18", "21", "+0"]);
  assert.deepEqual(hours(rollingBlocks([today, tomorrow], at("2026-12-05T08:59"))), ["6", "9", "12", "15", "18", "21", "+0", "+3"]);
  assert.deepEqual(hours(rollingBlocks([today, tomorrow], at("2026-12-05T09:00"))), ["9", "12", "15", "18", "21", "+0", "+3", "+6"]);
  assert.deepEqual(hours(rollingBlocks([today, tomorrow], at("2026-12-05T22:30"))), ["21", "+0", "+3", "+6", "+9", "+12", "+15", "+18"]);
  // A page loaded yesterday and left open past midnight: its "tomorrow" is now today, so nothing is marked as the next day.
  assert.deepEqual(hours(rollingBlocks([day("2026-12-04"), today], at("2026-12-05T00:10"))), ["0", "3", "6", "9", "12", "15", "18", "21"]);
  // Without tomorrow's blocks the strip is shorter, never padded.
  assert.deepEqual(hours(rollingBlocks([today, undefined], at("2026-12-05T19:00"))), ["18", "21"]);
  assert.deepEqual(rollingBlocks([today, undefined], at("2026-12-06T01:00")), []);
  assert.equal(rollingBlocks([today, tomorrow], at("2026-12-05T03:40"))[0].key, "2026-12-05-3");
});

test("a recent day is judged against the umbrella line, and unknown without a record", () => {
  const day = (probability: number | null, wet: boolean | null): GradeRecentDay => ({ date: "2026-12-01", probability, wet });
  assert.equal(recentVerdict(day(85, true)), "right");
  assert.equal(recentVerdict(day(45, false)), "wrong");
  assert.equal(recentVerdict(day(34, false)), "right");
  assert.equal(recentVerdict(day(null, true)), "unknown");
  assert.equal(recentVerdict(day(50, null)), "unknown");
});

test("separate showers never bridge low, unknown or absent blocks", () => {
  for (const middle of [[block(9, 30)], [block(9, null)], []]) {
    assert.deepEqual(describeRainWindow([block(6, 60), ...middle, block(12, 70)]),
      { words: "아침, 오후에 비가 올 가능성이 높아요", window: null });
  }
});

test("range labels follow the supplied dates and last available KST block", () => {
  assert.equal(forecastRange("2026-12-29", "2027-01-04"), "12월 29일 ~ 1월 4일");
  assert.equal(forecastRange("2026-12-31", "2026-12-31"), "12월 31일");
  const now = Date.parse("2026-12-04T17:59:00+09:00");
  assert.equal(hourlyEnd(block(12, 10), now), "내일 오후 3시까지");
  assert.equal(hourlyEnd(block(0, 10), now), "내일 오전 3시까지");
  assert.equal(hourlyEnd(block(21, 10), Date.parse("2026-12-05T00:00:00+09:00")), "오늘 자정까지");
});
