import budAtlas from "./assets/bud.png";
import inkAtlas from "./assets/ink.png";
import wireAtlas from "./assets/wire.png";

export const PET_VARIANTS = ["ink", "wire", "bud"] as const;
export type PetVariant = (typeof PET_VARIANTS)[number];

export const PET_CELL_SIZE = 48;
export const PET_ATLAS_COLS = 12;
export const PET_ATLAS_ROWS = 5;
export const PET_DISPLAY_SCALE = 1;
export const PET_FOOT_OFFSET = 4; // planted feet sit at y=44 inside 48×48 cell
export const PET_SLEEP_TIMEOUT_MS = 25_000;

export interface FrameStep {
  frame: number;
  ms: number;
}

export interface PetMeta {
  label: string;
  atlas: string;
  stridePixels: number;
  rootMotion: number;
  idleSequences: readonly (readonly FrameStep[])[];
  walkDurationMs: number;
  sleepDurations: readonly number[];
  enter: {
    frames: readonly number[];
    durations: readonly number[];
    vertical: readonly number[];
    horizontal: readonly number[];
    jumpDistance: number;
  };
}

const SHARED_IDLE_SEQUENCES: readonly (readonly FrameStep[])[] = [
  [
    { frame: 0, ms: 1200 },
    { frame: 1, ms: 500 },
    { frame: 0, ms: 650 },
    { frame: 3, ms: 120 },
    { frame: 0, ms: 1200 },
    { frame: 2, ms: 450 },
    { frame: 4, ms: 380 },
    { frame: 5, ms: 450 },
    { frame: 0, ms: 1300 },
  ],
  [
    { frame: 0, ms: 1500 },
    { frame: 2, ms: 600 },
    { frame: 1, ms: 450 },
    { frame: 0, ms: 650 },
    { frame: 3, ms: 110 },
    { frame: 0, ms: 1150 },
    { frame: 4, ms: 420 },
    { frame: 5, ms: 500 },
  ],
  [
    { frame: 0, ms: 1600 },
    { frame: 3, ms: 130 },
    { frame: 0, ms: 950 },
    { frame: 4, ms: 500 },
    { frame: 2, ms: 400 },
    { frame: 5, ms: 450 },
    { frame: 1, ms: 650 },
    { frame: 0, ms: 1000 },
  ],
];

const SHARED_SLEEP_DURATIONS = [600, 570, 620, 650, 540, 750] as const;
const SHARED_ENTER_FRAMES = [0, 0, 1, 2, 3, 4, 5, 5] as const;
const SHARED_ENTER_DURATIONS = [45, 120, 115, 100, 100, 105, 95, 95] as const;
const SHARED_ENTER_HORIZONTAL = [0, 0.05, 0.13, 0.3, 0.54, 0.76, 0.94, 1] as const;

export const PET_METADATA: Record<PetVariant, PetMeta> = {
  ink: {
    label: "Ink",
    atlas: inkAtlas,
    stridePixels: 13.2,
    rootMotion: 1.1,
    idleSequences: SHARED_IDLE_SEQUENCES,
    walkDurationMs: 92,
    sleepDurations: SHARED_SLEEP_DURATIONS,
    enter: {
      frames: SHARED_ENTER_FRAMES,
      durations: SHARED_ENTER_DURATIONS,
      vertical: [1.08, 0.64, 0.25, -0.265, -0.53, -0.36, -0.12, 0],
      horizontal: SHARED_ENTER_HORIZONTAL,
      jumpDistance: 0.73,
    },
  },
  wire: {
    label: "Wire",
    atlas: wireAtlas,
    stridePixels: 13.2,
    rootMotion: 1.1,
    idleSequences: SHARED_IDLE_SEQUENCES,
    walkDurationMs: 95,
    sleepDurations: SHARED_SLEEP_DURATIONS,
    enter: {
      frames: SHARED_ENTER_FRAMES,
      durations: SHARED_ENTER_DURATIONS,
      vertical: [1.08, 0.64, 0.25, -0.215, -0.43, -0.292, -0.12, 0],
      horizontal: SHARED_ENTER_HORIZONTAL,
      jumpDistance: 0.55,
    },
  },
  bud: {
    label: "Bud",
    atlas: budAtlas,
    stridePixels: 10.8,
    rootMotion: 0.9,
    idleSequences: SHARED_IDLE_SEQUENCES,
    walkDurationMs: 108,
    sleepDurations: SHARED_SLEEP_DURATIONS,
    enter: {
      frames: SHARED_ENTER_FRAMES,
      durations: SHARED_ENTER_DURATIONS,
      vertical: [1.08, 0.64, 0.25, -0.195, -0.39, -0.265, -0.12, 0],
      horizontal: SHARED_ENTER_HORIZONTAL,
      jumpDistance: 0.48,
    },
  },
};
