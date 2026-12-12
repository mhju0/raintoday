/**
 * Display rules for the 3.0 pages. Every function here formats a number the
 * server already computed; none of them recomputes a blend or a grade.
 */
import { shownPercent, UMBRELLA_SMALL } from "../forecast/chance.ts";
import { periodNameForHour } from "../forecast/blocks.ts";
import type { AnswerBlock, GradeRecentDay } from "../answerView.ts";

export { shownPercent, UMBRELLA_SMALL };

/** At or above this chance (percent) the page says to bring an umbrella. */
export const UMBRELLA_STRONG = 60;

export interface UmbrellaCopy {
  level: 0 | 1 | 2;
  title: string;
}

/** Two thresholds on the printed chance. Null when the chance is missing. */
export function umbrellaCopy(probability: number | null | undefined): UmbrellaCopy | null {
  const p = shownPercent(probability);
  if (p === null) return null;
  if (p >= UMBRELLA_STRONG) return { level: 2, title: "우산 꼭 챙기세요" };
  if (p >= UMBRELLA_SMALL) return { level: 1, title: "작은 우산 하나 챙기면 좋아요" };
  return { level: 0, title: "우산 없어도 괜찮아요" };
}

/** "78%", or "—" when the service published nothing. */
export function percentText(probability: number | null | undefined): string {
  const p = shownPercent(probability);
  return p === null ? "—" : `${p}%`;
}

/** "6.4mm", "0mm", or "—": a missing amount is never printed as zero. */
export function mmText(mm: number | null | undefined): string {
  if (mm === null || mm === undefined || !Number.isFinite(mm)) return "—";
  if (mm === 0) return "0mm";
  // Ten and up drops the decimal, so four amounts still fit side by side on a phone.
  if (mm >= 9.95) return `${Math.round(mm)}mm`;
  const rounded = Math.round(mm * 10) / 10;
  return `${rounded === 0 ? "0.1" : rounded}mm`;
}

export function hourLabel(hour: number): string {
  if (hour === 0 || hour === 24) return "오전 12시";
  if (hour < 12) return `오전 ${hour}시`;
  if (hour === 12) return "오후 12시";
  return `오후 ${hour - 12}시`;
}

const COUNT_WORDS = ["", "한", "두", "세", "네", "다섯"];
/** "다섯 곳" for the services that published a number. */
export function serviceCount(count: number): string {
  return count >= 1 && count <= 5 ? `${COUNT_WORDS[count]} 곳` : `${count}곳`;
}

/** "2026년 12월 4일 기준 · 최근 30일" */
export function asOfLine(asOf: string, windowDays: number): string {
  const [year, month, day] = asOf.split("-").map(Number);
  return `${year}년 ${month}월 ${day}일 기준 · 최근 ${windowDays}일`;
}

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
export function weekdayOf(date: string): string {
  return WEEKDAYS[new Date(`${date}T12:00:00+09:00`).getUTCDay()];
}

/** "11월 28일" for a KST calendar date (YYYY-MM-DD), read as written: no clock, no zone shift. */
export function monthDay(date: string): string {
  const [, month, day] = date.split("-").map(Number);
  return `${month}월 ${day}일`;
}

/** The calendar date `days` before a YYYY-MM-DD date, computed on the date itself. */
export function shiftDate(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day - days)).toISOString().slice(0, 10);
}

export function monthDayWeekday(date: string): string {
  const [, month, day] = date.split("-").map(Number);
  return `${month}월 ${day}일 ${weekdayOf(date)}요일`;
}

/** Start of a block as an epoch ms. */
export function blockStart(block: Pick<AnswerBlock, "date" | "startHour">): number {
  return Date.parse(`${block.date}T${String(block.startHour).padStart(2, "0")}:00:00+09:00`);
}

const THREE_HOURS = 3 * 3_600_000;

/** Past / current against the live clock, so a page left open keeps marking the right block. */
export function blockClock(block: Pick<AnswerBlock, "date" | "startHour">, now: number): { past: boolean; current: boolean } {
  const start = blockStart(block);
  return { past: now >= start + THREE_HOURS, current: now >= start && now < start + THREE_HOURS };
}

export interface StripBlock<T> {
  block: T;
  /** Stable across re-renders as the strip rolls: "YYYY-MM-DD-H". */
  key: string;
  /** The block falls on the day after the clock's own KST date. */
  tomorrow: boolean;
}

const KST_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" });

/**
 * The today strip: the block the clock is in comes first, then the following
 * ones across midnight, up to `count`. Past blocks drop out as the clock moves,
 * so a page left open keeps rolling. Returns an empty list when nothing is left.
 */
export function rollingBlocks<T extends Pick<AnswerBlock, "date" | "startHour">>(
  dayBlocks: readonly (readonly T[] | undefined)[],
  now: number,
  count = 8,
): StripBlock<T>[] {
  const today = KST_DATE.format(new Date(now));
  return dayBlocks
    .flatMap((blocks) => blocks ?? [])
    .filter((block) => !blockClock(block, now).past)
    .sort((a, b) => blockStart(a) - blockStart(b))
    .slice(0, count)
    .map((block) => ({ block, key: `${block.date}-${block.startHour}`, tomorrow: block.date > today }));
}

export function forecastRange(first: string, last: string): string {
  if (first === last) return monthDay(first);
  const end = first.slice(0, 7) === last.slice(0, 7) ? `${Number(last.slice(8))}일` : monthDay(last);
  return `${monthDay(first)} ~ ${end}`;
}

export function hourlyEnd(block: Pick<AnswerBlock, "date" | "startHour">, now: number): string {
  const today = KST_DATE.format(new Date(now));
  const day = block.date === today ? "오늘" : block.date === shiftDate(today, -1) ? "내일" : monthDay(block.date);
  const end = block.startHour + 3;
  return `${day} ${end === 24 ? "자정" : hourLabel(end)}까지`;
}

/** Only give a continuous time range when every intervening block qualifies. */
export function describeRainWindow(blocks: readonly AnswerBlock[] | undefined): { words: string | null; window: string | null } {
  if (!blocks || blocks.every((block) => block.probability === null)) return { words: null, window: null };
  const chances = blocks.map((block) => shownPercent(block.probability) ?? 0);
  // Name the hours that carry the day: the strong ones when there are any, otherwise the ones that call for an umbrella.
  const line = chances.some((chance) => chance >= UMBRELLA_STRONG) ? UMBRELLA_STRONG : UMBRELLA_SMALL;
  const wet = blocks.filter((_, index) => chances[index] >= line);
  if (wet.length === 0) return { words: "비 소식 없어요", window: null };
  const likelihood = line === UMBRELLA_STRONG ? "비가 올 가능성이 높아요" : "비가 올 수 있어요";
  if (wet.some((block, i) => i > 0 && block.startHour !== wet[i - 1].startHour + 3)) {
    const periods = [...new Set(wet.map((block) => periodNameForHour(block.startHour)))];
    return { words: `${periods.join(", ")}에 ${likelihood}`, window: null };
  }
  const first = wet[0];
  const last = wet[wet.length - 1];
  const from = hourLabel(first.startHour);
  const to = last.startHour + 3 >= 24 ? "자정" : hourLabel(last.startHour + 3);
  const start = periodNameForHour(first.startHour);
  const end = periodNameForHour(last.startHour);
  const words = start === end ? `${start}에 ${likelihood}` : `${start}부터 ${end}까지 ${likelihood}`;
  return { words, window: `${from} ~ ${to}` };
}

/** One of the 7-day strip's verdicts: the umbrella call against what fell. */
export function recentVerdict(day: GradeRecentDay): "right" | "wrong" | "unknown" {
  const p = shownPercent(day.probability);
  if (p === null || day.wet === null) return "unknown";
  return (p >= UMBRELLA_SMALL) === day.wet ? "right" : "wrong";
}
