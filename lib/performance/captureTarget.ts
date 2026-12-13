import { koreanDateAndHour } from "./koreanHour.ts";
import type { CaptureCohort, HourlySlot } from "./types.ts";

/**
 * The Korean date a capture slot freezes a forecast for at `now`: tomorrow for a
 * cohort and the Evening Slot, today for the Morning Slot. The capture functions
 * and the batch's already-captured check share it, so the two cannot disagree
 * about which row a run would write.
 */
export function captureTargetDate(slot: CaptureCohort | HourlySlot, now: Date): string {
  const today = koreanDateAndHour(now).date;
  if (slot === "morning") return today;
  return new Date(Date.parse(`${today}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
}
