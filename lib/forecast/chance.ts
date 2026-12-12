/** At or above this chance the page suggests a small umbrella. */
export const UMBRELLA_SMALL = 35;

/** The chance as printed: whole percent, so the copy and the number never disagree. */
export function shownPercent(probability: number | null | undefined): number | null {
  return probability === null || probability === undefined || !Number.isFinite(probability)
    ? null
    : Math.round(probability);
}
