import { koreanDateAndHour } from "./koreanHour.ts";
import type { CaptureCohort, HourlySlot } from "./types.ts";

export type CaptureSlot = CaptureCohort | HourlySlot;

export interface CaptureCount {
  targetDate: string;
  stations: number;
  firstCaptureKst: string;
}

/** Only closed collection dates. A delayed run can still capture until KST midnight. */
export function closedTargets(slot: CaptureSlot, now: Date, days: number): string[] {
  if (!Number.isInteger(days) || days < 1 || days > 31) throw new RangeError("expected 1–31 days");
  const today = koreanDateAndHour(now).date;
  const last = Date.parse(today) - (slot === "morning" ? 86_400_000 : 0);
  return Array.from({ length: days }, (_, i) =>
    new Date(last - (days - 1 - i) * 86_400_000).toISOString().slice(0, 10));
}

interface CoverageReader {
  loadCaptureCounts(slot: CaptureSlot, from: string, to: string): Promise<CaptureCount[]>;
}

export async function captureCoverage(
  store: CoverageReader,
  slot: CaptureSlot,
  now: Date,
  days: number,
) {
  const dates = closedTargets(slot, now, days);
  const counts = await store.loadCaptureCounts(slot, dates[0], dates[dates.length - 1]);
  const byDate = new Map(counts.map((row) => [row.targetDate, row]));
  return dates.map((targetDate) => byDate.get(targetDate) ?? { targetDate, stations: 0, firstCaptureKst: null });
}

/** A missing historical target cannot be repaired by retrying today's collection. */
export async function coverageWarning(
  store: CoverageReader,
  slot: CaptureSlot,
  now: Date,
): Promise<string | null> {
  try {
    const days = await captureCoverage(store, slot, now, 2);
    const gaps = days.filter((row) => row.stations === 0).map((row) => row.targetDate);
    return gaps.length
      ? `No stored ${slot} captures for KST target dates ${gaps.join(", ")}. Check dispatch timing. Do not backfill.`
      : null;
  } catch {
    return `Could not check ${slot} target dates. Run npm run performance:coverage with read access.`;
  }
}
