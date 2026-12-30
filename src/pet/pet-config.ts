import budAtlas from "./assets/bud.png";
import inkAtlas from "./assets/ink.png";
import wireAtlas from "./assets/wire.png";

export const PET_VARIANTS = ["ink", "wire", "bud"] as const;
export type PetVariant = (typeof PET_VARIANTS)[number];

export const PET_CELL_SIZE = 48;
export const PET_ATLAS_COLS = 12;
export const PET_ATLAS_ROWS = 5; // 0: idle, 1: walk, 2: sleep, 3: reading, 4: cute
export const PET_FOOT_OFFSET = 4; // planted feet sit at y=44 inside 48×48 cell
export const PET_SLEEP_TIMEOUT_MS = 25_000;
export const PET_FADE_MS = 240;

export interface FrameStep {
  frame: number;
  ms: number;
}

export interface PetMeta {
  label: string;
  atlas: string;
  scale: number;
  stridePixels: number;
  rootMotion: number;
  walkDurationMs: number;
}

/** Single calm, deterministic idle sequence (breathing, curious glance, blink). */
export const IDLE_SEQUENCE: readonly FrameStep[] = [
  { frame: 0, ms: 1300 },
  { frame: 1, ms: 520 },
  { frame: 0, ms: 850 },
  { frame: 3, ms: 130 },
  { frame: 0, ms: 1200 },
  { frame: 2, ms: 460 },
  { frame: 5, ms: 500 },
];

/** 3/4 upturned reading sequence while AI generates (left → right → blink return). */
export const READING_SEQUENCE: readonly FrameStep[] = [
  { frame: 0, ms: 320 },
  { frame: 1, ms: 230 },
  { frame: 2, ms: 250 },
  { frame: 3, ms: 230 },
  { frame: 4, ms: 340 },
  { frame: 5, ms: 220 },
];

/** Signature cute animation (Ink: pawing, Wire: ear grooming, Bud: flower bloom). */
export const CUTE_SEQUENCE: readonly FrameStep[] = [
  { frame: 0, ms: 165 },
  { frame: 1, ms: 145 },
  { frame: 2, ms: 155 },
  { frame: 3, ms: 165 },
  { frame: 4, ms: 210 },
  { frame: 5, ms: 185 },
];

export const SLEEP_DURATIONS: readonly number[] = [560, 540, 660, 720, 620, 760];

export const PET_METADATA: Record<PetVariant, PetMeta> = {
  ink: {
    label: "Ink",
    atlas: inkAtlas,
    scale: 1,
    stridePixels: 28.8,
    rootMotion: 2.4,
    walkDurationMs: 78,
  },
  wire: {
    label: "Wire",
    atlas: wireAtlas,
    scale: 0.7,
    stridePixels: 18.6,
    rootMotion: 1.55,
    walkDurationMs: 70,
  },
  bud: {
    label: "Bud",
    atlas: budAtlas,
    scale: 0.85,
    stridePixels: 9.8,
    rootMotion: 0.82,
    walkDurationMs: 105,
  },
};
