import type { AnswerBlock, AnswerBlockMember, AnswerDayBlocks } from "../answerView.ts";
import {
  BLOCK_HOURS,
  BLOCK_STARTS,
  blockAmount,
  blockChance,
  HOURLY_BLEND_PROVIDER_IDS,
  hoursByIndex,
  hourStampOf,
} from "../performance/hourlyAmount.ts";
import { morningWindowHours } from "../performance/morning.ts";
import { providerDisplayName } from "../localForecastView.ts";
import { isFreshProvider } from "../providers/read.ts";
import type { ProviderSnapshot } from "../types.ts";

const HOUR_MS = 3_600_000;

function koreanDate(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

function nextDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
}

const mean = (values: readonly (number | null)[]): number | null => {
  const numbers = values.filter((value): value is number => value !== null);
  return numbers.length > 0 ? numbers.reduce((sum, value) => sum + value, 0) / numbers.length : null;
};

/**
 * One provider's hours for `date` as an Evening Capture would store them
 * (`morningWindowHours`, from midnight), with each hour's amount at full precision
 * where the adapter keeps one, as the ribbon's comparison reads it.
 */
function servedHours(source: ProviderSnapshot, date: string) {
  const snapshot = source.elapsedBlockHours?.length
    ? { ...source, hourly: [...source.elapsedBlockHours, ...source.hourly] }
    : source;
  const unrounded = new Map(snapshot.hourly.map((hour) => [hour.time, hour.precipitationAmountUnrounded]));
  return morningWindowHours(snapshot, date, 0).map((hour) => {
    const exact = unrounded.get(hour.time);
    return exact !== null && exact !== undefined && Number.isFinite(exact) && exact >= 0
      ? { ...hour, amountMm: exact }
      : hour;
  });
}

/**
 * Today's and tomorrow's eight fixed KST 3-hour blocks, built from the same
 * snapshots as the ribbon and through the same block rules grading uses
 * (docs/DECISIONS.md 2026-12-04).
 *
 * - A member's chance is the highest hourly chance of the block's three hours, null
 *   when any is missing (stamps aligned by `hourStampOf`, the same call grading
 *   makes). The block that holds `now` is the one exception: use the highest remaining chance.
 *   Earlier stamps retained for full totals contribute no chance.
 * - A member's amount is the sum of the three hours, null unless all three state an
 *   exact amount. A KMA band is never turned into a number, so KMA's amount is null
 *   for any block that holds one, as in the ribbon's averages.
 * - The block's chance is the plain mean of the members' chances; its amount is the
 *   mean of the members' amounts that are not null.
 * - Members are the four services the hourly answer blends, in registry order. A
 *   stale, unavailable or missing service is listed with nulls. Pirate Weather has no
 *   hourly series in the Evening Slot, so it is neither graded nor served here.
 */
export function buildAnswerBlocks(snapshots: readonly ProviderSnapshot[], now: Date): AnswerDayBlocks[] {
  const today = koreanDate(now);
  const nowMs = now.getTime();
  return [today, nextDate(today)].map((date): AnswerDayBlocks => {
    const dayStart = Date.parse(`${date}T00:00:00+09:00`);
    const series = HOURLY_BLEND_PROVIDER_IDS.map((id) => {
      const snapshot = snapshots.find((candidate) => candidate.id === id);
      return {
        id,
        name: providerDisplayName(id, snapshot?.status.name ?? id),
        byIndex: snapshot && isFreshProvider(snapshot)
          ? hoursByIndex(servedHours(snapshot, date), date, hourStampOf(id))
          : null,
      };
    });
    const blocks = BLOCK_STARTS.map((startHour): AnswerBlock => {
      const start = dayStart + startHour * HOUR_MS;
      const end = start + BLOCK_HOURS * HOUR_MS;
      const current = start <= nowMs && nowMs < end;
      const members = series.map(({ id, name, byIndex }): AnswerBlockMember => ({
        id,
        name,
        probability: byIndex ? blockChance(byIndex, startHour, current) : null,
        amountMm: byIndex ? blockAmount(byIndex, startHour) : null,
      }));
      return {
        date,
        startHour,
        probability: mean(members.map((member) => member.probability)),
        amountMm: mean(members.map((member) => member.amountMm)),
        members,
        past: end <= nowMs,
        current,
      };
    });
    return { date, blocks };
  });
}
