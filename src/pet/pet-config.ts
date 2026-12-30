import wireAtlas from "./assets/wire.png";

export const PET_ATLAS = wireAtlas;
export const PET_CELL_SIZE = 48;
export const PET_ATLAS_COLS = 12;
export const PET_ATLAS_ROWS = 5;
export const PET_SCALE = 0.7;
export const PET_FOOT_OFFSET = 4; // planted feet sit at y=44 inside 48×48 cell
export const PET_FADE_MS = 240;

export const PET_STRIDE_PIXELS = 18.6;
export const PET_ROOT_MOTION = 1.55;
export const PET_WALK_DURATION_MS = 88;

/** Horizontal pacing zone as fractions of the composer width (10%–30%). */
export const PET_PACE_MIN_RATIO = 0.1;
export const PET_PACE_MAX_RATIO = 0.3;

/** Walk→action repetitions before entering deep sleep until next activity. */
export const PET_DEEP_SLEEP_AFTER_REPS = 4;

/** Duration of a temporary nap when sleep is picked mid-cycle. */
export const PET_NAP_DURATION_MS = 5_500;

export interface FrameStep {
  row: number;
  frame: number;
  ms: number;
}

export const SLEEP_DURATIONS: readonly number[] = [560, 540, 660, 720, 620, 760];

/** Calm reading sweep: left→right, 3s pause, right→left, 3s pause. */
export const READING_SEQUENCE: readonly FrameStep[] = [
  { row: 3, frame: 0, ms: 3_000 },
  { row: 3, frame: 1, ms: 160 },
  { row: 3, frame: 2, ms: 160 },
  { row: 3, frame: 3, ms: 160 },
  { row: 3, frame: 4, ms: 3_000 },
  { row: 3, frame: 3, ms: 160 },
  { row: 3, frame: 2, ms: 160 },
  { row: 3, frame: 1, ms: 160 },
];

/** Extended 12-frame ear-scratching sequence (reach → pull → scratch → rebound). */
export const CUTE_SEQUENCE: readonly FrameStep[] = [
  { row: 4, frame: 0, ms: 140 },
  { row: 4, frame: 1, ms: 125 },
  { row: 4, frame: 2, ms: 120 },
  { row: 4, frame: 3, ms: 125 },
  { row: 4, frame: 4, ms: 145 },
  { row: 4, frame: 5, ms: 125 },
  { row: 4, frame: 6, ms: 115 },
  { row: 4, frame: 7, ms: 115 },
  { row: 4, frame: 8, ms: 120 },
  { row: 4, frame: 9, ms: 130 },
  { row: 4, frame: 10, ms: 135 },
  { row: 4, frame: 11, ms: 160 },
];
