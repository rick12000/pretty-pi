import budAtlas from "./assets/bud.png";
import wireAtlas from "./assets/wire.png";

export const PET_VARIANTS = ["wire", "bud"] as const;
export type PetVariant = (typeof PET_VARIANTS)[number];

export const PET_CELL_SIZE = 48;
export const PET_ATLAS_COLS = 12;
export const PET_ATLAS_ROWS = 5;
export const PET_FOOT_OFFSET = 4; // planted feet sit at y=44 inside 48×48 cell
export const PET_FADE_MS = 240;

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
  /** Optional explicit horizontal facing override (-1 left, 1 right). */
  flip?: -1 | 1;
}

export interface PetMeta {
  label: string;
  atlas: string;
  scale: number;
  stridePixels: number;
  rootMotion: number;
  walkDurationMs: number;
  readingSequence: readonly FrameStep[];
  cuteSequence: readonly FrameStep[];
  jumpFrames: readonly number[];
}

export const SLEEP_DURATIONS: readonly number[] = [560, 540, 660, 720, 620, 760];

/** Wire reading: smooth left→right sweep, 3s pause, right→left sweep, 3s pause. */
const WIRE_READING_SEQUENCE: readonly FrameStep[] = [
  { row: 3, frame: 0, ms: 3_000, flip: -1 },
  { row: 3, frame: 1, ms: 160, flip: -1 },
  { row: 3, frame: 2, ms: 160, flip: -1 },
  { row: 3, frame: 3, ms: 160, flip: -1 },
  { row: 3, frame: 4, ms: 3_000, flip: -1 },
  { row: 3, frame: 3, ms: 160, flip: -1 },
  { row: 3, frame: 2, ms: 160, flip: -1 },
  { row: 3, frame: 1, ms: 160, flip: -1 },
];

/** Bud reading (original round atlas): gaze left 3s → turn → gaze right 3s. */
const BUD_READING_SEQUENCE: readonly FrameStep[] = [
  { row: 0, frame: 2, ms: 3_000, flip: -1 },
  { row: 0, frame: 1, ms: 160, flip: -1 },
  { row: 0, frame: 3, ms: 140, flip: -1 },
  { row: 0, frame: 2, ms: 3_000, flip: 1 },
  { row: 0, frame: 1, ms: 160, flip: 1 },
  { row: 0, frame: 3, ms: 140, flip: 1 },
];

/** Extended 12-frame Wire ear-scratching sequence (row 4). */
const WIRE_CUTE_SEQUENCE: readonly FrameStep[] = [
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

/** Bud cute sequence using original round playful hop/bounce poses (row 3). */
const BUD_CUTE_SEQUENCE: readonly FrameStep[] = [
  { row: 3, frame: 0, ms: 150 },
  { row: 3, frame: 1, ms: 140 },
  { row: 3, frame: 2, ms: 150 },
  { row: 3, frame: 3, ms: 170 },
  { row: 3, frame: 4, ms: 150 },
  { row: 3, frame: 5, ms: 190 },
  { row: 4, frame: 0, ms: 150 },
  { row: 4, frame: 1, ms: 145 },
  { row: 4, frame: 2, ms: 160 },
  { row: 4, frame: 5, ms: 185 },
];

export const PET_METADATA: Record<PetVariant, PetMeta> = {
  wire: {
    label: "Wire",
    atlas: wireAtlas,
    scale: 0.7,
    stridePixels: 18.6,
    rootMotion: 1.55,
    walkDurationMs: 88, // ~20% slower than 70ms
    readingSequence: WIRE_READING_SEQUENCE,
    cuteSequence: WIRE_CUTE_SEQUENCE,
    jumpFrames: [0, 4, 4, 2, 5],
  },
  bud: {
    label: "Bud",
    atlas: budAtlas,
    scale: 0.85,
    stridePixels: 9.8,
    rootMotion: 0.82,
    walkDurationMs: 78, // ~35% faster than 105ms
    readingSequence: BUD_READING_SEQUENCE,
    cuteSequence: BUD_CUTE_SEQUENCE,
    jumpFrames: [0, 4, 4, 2, 5],
  },
};
