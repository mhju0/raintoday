/**
 * The view contract the 3.0.0 page reads: 3-hour answer blocks and the 성적표.
 * Types only. The server builds them (docs/DECISIONS.md 2026-12-04); the page
 * formats them and never recomputes a grade or a blend.
 */

/** One provider's own numbers for a block. */
export interface AnswerBlockMember {
  id: string;
  /** Short display name, as `providerDisplayName` gives it. */
  name: string;
  /** Highest hourly chance inside the block, 0–100; null when it published none. */
  probability: number | null;
  /** Rain summed over the block's three hours, mm; null unless all three state an amount. */
  amountMm: number | null;
}

/** One fixed KST block, 00–03 … 21–24. */
export interface AnswerBlock {
  /** KST date the block belongs to (YYYY-MM-DD). */
  date: string;
  /** 0, 3, 6, … 21. */
  startHour: number;
  /** 오늘비's chance: the mean of the members' block chances; null with none. */
  probability: number | null;
  /** Mean of the members' block amounts that are not null; null with none. */
  amountMm: number | null;
  members: AnswerBlockMember[];
  /** The block has ended (KST). */
  past: boolean;
  /** The block holds the response's own time. */
  current: boolean;
}

export interface AnswerDayBlocks {
  date: string;
  /** Always the eight fixed blocks, in order. A block nobody covered has a null chance. */
  blocks: AnswerBlock[];
}

/** One provider's line in a grade table. */
export interface GradeRow {
  id: string;
  name: string;
  /** `ranked`: scored on the matched set. `unmatched`: scored, but not on the matched set. `none`: no graded unit. */
  state: "ranked" | "unmatched" | "none";
  /** 0–100, `round(100 × (1 − Brier / (w × (1 − w))))` clamped; null unless ranked. */
  score: number | null;
  /** Competition rank on the printed score (1, 1, 3); null unless ranked. */
  rank: number | null;
  /** Wet units it gave a chance ≥ 35%, percent rounded; null unless ranked. */
  caughtPct: number | null;
  /** Dry units it gave a chance ≥ 35%, percent rounded; null unless ranked. */
  needlessPct: number | null;
  /** Units behind its numbers: the matched set when ranked, its own otherwise. */
  units: number;
}

/** Days or blocks over the window. */
export interface GradeTable {
  unit: "day" | "block";
  /**
   * `ranked`: one leader. `tie`: shared first place on the printed score.
   * `insufficient`: some evidence, gate not met (too few days, too few rainy days, or no dry unit). `absent`: nothing graded.
   */
  status: "ranked" | "tie" | "insufficient" | "absent";
  /** Days the matched set covers. */
  matchedDays: number;
  /** Units in the matched set, and how many of them were wet. */
  units: number;
  wetUnits: number;
  /** In registry order for `insufficient`/`absent`; by rank, then registry order, otherwise. */
  rows: GradeRow[];
}

/** One recent day: what 오늘비 said the evening before, and what happened. */
export interface GradeRecentDay {
  date: string;
  /** The frozen blend's chance (cohort 18), 0–100; null without a capture. */
  probability: number | null;
  /** Observed wet at 0.1 mm; null without an observation. */
  wet: boolean | null;
}

export interface GradesView {
  /**
   * `ready`: graded tables exist (each table still has its own status).
   * `no-station`: no eligible Observation Station near the place.
   * `unavailable`: the records could not be read; never shown as "dry" or "no rain".
   */
  status: "ready" | "no-station" | "unavailable";
  stationName: string | null;
  /** Last completed target date in the window (KST), the "기준" date; null unless ready. */
  asOf: string | null;
  windowDays: number;
  minimumMatchedDays: number;
  /** Rainy days the matched set needs before anyone is ranked. */
  minimumWetDays: number;
  daily: GradeTable | null;
  /** Null when `status` is `ready` means the hourly records could not be read: say so, never "still collecting". */
  hourly: GradeTable | null;
  /** The single daily leader under the gate; null on a tie, a failed gate or no station. */
  leader: { id: string; name: string } | null;
  /** The last seven target dates up to `asOf`, oldest first. */
  recentDays: GradeRecentDay[];
}
