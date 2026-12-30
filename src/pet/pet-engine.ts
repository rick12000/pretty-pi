import {
  IDLE_SEQUENCE,
  PET_ATLAS_COLS,
  PET_ATLAS_ROWS,
  PET_CELL_SIZE,
  PET_FADE_MS,
  PET_FOOT_OFFSET,
  PET_METADATA,
  PET_SLEEP_TIMEOUT_MS,
  READING_SEQUENCE,
  SLEEP_DURATIONS,
  type PetMeta,
  type PetVariant,
} from "./pet-config";

type PetState = "idle" | "walk" | "sleep" | "surprised" | "reading" | "cute";

const ROW_IDLE = 0;
const ROW_WALK = 1;
const ROW_SLEEP = 2;
const ROW_READING = 3;
const ROW_CUTE = 4;

const WALK_FRAMES = 12;
const WALK_CYCLES_PER_PATROL = 3;

const SURPRISE_STEPS: ReadonlyArray<{
  frame: number;
  ms: number;
  lift: number;
  squash?: string;
}> = [
  { frame: 0, ms: 65, lift: 0.04, squash: "scaleY(0.86) scaleX(1.1)" },
  { frame: 4, ms: 130, lift: -0.38 },
  { frame: 4, ms: 115, lift: -0.24 },
  { frame: 2, ms: 130, lift: -0.05 },
  { frame: 5, ms: 135, lift: 0 },
];

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

/**
 * Self-contained, deterministic sprite companion engine along the top edge of
 * the composer. No autonomy roulette, no jump enter/exit arcs, zero polling.
 */
export class PetEngine {
  private readonly track: HTMLElement;
  private readonly viewport: HTMLDivElement;
  private readonly host: HTMLDivElement;
  private readonly lift: HTMLDivElement;
  private readonly sprite: HTMLDivElement;
  private readonly emote: HTMLDivElement;
  private readonly resizeObserver: ResizeObserver;
  private readonly motionQuery: MediaQueryList;

  private variant: PetVariant;
  private size = PET_CELL_SIZE;
  private limit = 0;
  private x = 0;
  private dir: -1 | 1 = -1;

  private state: PetState = "idle";
  private index = 0;
  private walkCyclesLeft = WALK_CYCLES_PER_PATROL;
  private nextAfterIdle: "walk" | "cute" = "walk";
  private isRunning = false;
  private lastActivityAt = Date.now();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private fadeTimer: ReturnType<typeof setTimeout> | null = null;
  private hidden = document.hidden;
  private destroyed = false;

  private readonly onVisibilityChange = () => {
    this.hidden = document.hidden;
    this.syncPlayback();
  };

  private readonly onMotionChange = () => {
    this.syncPlayback();
  };

  constructor(track: HTMLElement, options: { variant: PetVariant; isRunning?: boolean }) {
    this.track = track;
    this.variant = options.variant;
    this.isRunning = Boolean(options.isRunning);

    this.viewport = document.createElement("div");
    this.viewport.className = "pet-viewport";
    this.viewport.setAttribute("aria-hidden", "true");

    this.host = document.createElement("div");
    this.host.className = "pet-host";

    this.lift = document.createElement("div");
    this.lift.className = "pet-lift";

    this.sprite = document.createElement("div");
    this.sprite.className = "pet-sprite";

    this.emote = document.createElement("div");
    this.emote.className = "pet-emote";

    this.lift.append(this.sprite, this.emote);
    this.host.append(this.lift);
    this.viewport.append(this.host);
    this.track.append(this.viewport);

    this.motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.motionQuery.addEventListener?.("change", this.onMotionChange);
    document.addEventListener("visibilitychange", this.onVisibilityChange);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.track);

    this.applyDimensions();
    this.applyAtlas();
    this.x = this.limit * 0.48;
    this.applyHorizontal(false, 0);
    this.draw(ROW_IDLE, 0);

    // Smooth fade-in
    requestAnimationFrame(() => {
      if (!this.destroyed) this.viewport.classList.add("is-visible");
    });

    this.startCurrentDefault();
  }

  setVariant(next: PetVariant): void {
    if (this.variant === next || this.destroyed) return;
    this.variant = next;
    this.markActivity();
    if (this.fadeTimer !== null) clearTimeout(this.fadeTimer);

    if (this.motionQuery.matches) {
      this.applyDimensions();
      this.applyAtlas();
      this.draw(this.isRunning ? ROW_READING : ROW_IDLE, 0);
      return;
    }

    // Smooth cross-fade swap (no jump animation)
    this.viewport.classList.remove("is-visible");
    this.fadeTimer = setTimeout(() => {
      this.fadeTimer = null;
      if (this.destroyed) return;
      this.applyDimensions();
      this.applyAtlas();
      this.startCurrentDefault();
      requestAnimationFrame(() => {
        if (!this.destroyed) this.viewport.classList.add("is-visible");
      });
    }, PET_FADE_MS);
  }

  setRunning(running: boolean): void {
    if (this.isRunning === running || this.destroyed) return;
    this.isRunning = running;
    this.markActivity();

    if (running) {
      if (this.state !== "surprised") this.startReading();
    } else if (this.state === "reading") {
      this.startIdle();
    }
  }

  triggerSend(): void {
    if (this.destroyed) return;
    this.markActivity();
    this.startSurprised();
  }

  fadeOut(onDone: () => void): void {
    if (this.destroyed) return;
    this.clearTimer();
    if (this.fadeTimer !== null) clearTimeout(this.fadeTimer);
    if (this.motionQuery.matches) {
      onDone();
      return;
    }
    this.viewport.classList.remove("is-visible");
    this.fadeTimer = setTimeout(() => {
      this.fadeTimer = null;
      onDone();
    }, PET_FADE_MS);
  }

  destroy(): void {
    this.destroyed = true;
    this.clearTimer();
    if (this.fadeTimer !== null) {
      clearTimeout(this.fadeTimer);
      this.fadeTimer = null;
    }
    this.resizeObserver.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.motionQuery.removeEventListener?.("change", this.onMotionChange);
    this.viewport.remove();
  }

  private meta(): PetMeta {
    return PET_METADATA[this.variant];
  }

  private paused(): boolean {
    return this.destroyed || this.hidden || this.motionQuery.matches;
  }

  private markActivity(): void {
    this.lastActivityAt = Date.now();
  }

  private shouldSleep(): boolean {
    return !this.isRunning && Date.now() - this.lastActivityAt >= PET_SLEEP_TIMEOUT_MS;
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private schedule(ms: number, cb: () => void): void {
    this.clearTimer();
    if (this.paused()) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.paused()) cb();
    }, Math.max(16, ms));
  }

  private applyDimensions(): void {
    const scale = this.meta().scale;
    this.size = Math.round(PET_CELL_SIZE * scale);
    this.host.style.width = `${this.size}px`;
    this.host.style.height = `${this.size}px`;
    this.host.style.bottom = `${-Math.round(PET_FOOT_OFFSET * scale)}px`;
    this.sprite.style.width = `${this.size}px`;
    this.sprite.style.height = `${this.size}px`;
    this.sprite.style.backgroundSize = `${PET_ATLAS_COLS * this.size}px ${PET_ATLAS_ROWS * this.size}px`;
    this.handleResize();
  }

  private applyAtlas(): void {
    this.sprite.style.backgroundImage = `url("${this.meta().atlas}")`;
  }

  private handleResize(): void {
    this.limit = Math.max(0, this.track.clientWidth - this.size);
    this.x = clamp(this.x, 0, this.limit);
    this.applyHorizontal(false, 0);
  }

  private applyHorizontal(tween: boolean, ms: number): void {
    this.host.style.transition = tween ? `transform ${ms}ms linear` : "none";
    this.host.style.transform = `translate3d(${this.x}px, 0, 0)`;
  }

  private applyLift(fraction: number, tween: boolean, ms: number): void {
    this.lift.style.transition = tween ? `transform ${ms}ms linear` : "none";
    this.lift.style.transform = `translate3d(0, ${fraction * this.size}px, 0)`;
  }

  private applyFacing(dir: -1 | 1, extraTransform = ""): void {
    this.dir = dir;
    const flip = dir === 1 ? "scaleX(-1)" : "scaleX(1)";
    this.sprite.style.transform = extraTransform ? `${flip} ${extraTransform}` : flip;
  }

  private draw(row: number, frame: number): void {
    this.sprite.style.backgroundPosition = `${-frame * this.size}px ${-row * this.size}px`;
  }

  private clearEmote(): void {
    this.emote.className = "pet-emote";
    this.emote.textContent = "";
  }

  private showBangEmote(): void {
    this.emote.className = "pet-emote";
    this.emote.textContent = "!";
    void this.emote.offsetWidth;
    this.emote.className = "pet-emote pet-emote-bang";
  }

  private showSleepEmote(): void {
    this.emote.className = "pet-emote pet-emote-z";
    this.emote.textContent = "z";
  }

  private startCurrentDefault(): void {
    if (this.isRunning) this.startReading();
    else this.startIdle();
  }

  private syncPlayback(): void {
    this.clearTimer();
    if (this.paused()) {
      this.applyHorizontal(false, 0);
      this.applyLift(0, false, 0);
      this.clearEmote();
      this.draw(this.isRunning ? ROW_READING : ROW_IDLE, this.isRunning ? 2 : 0);
      return;
    }
    this.markActivity();
    this.startCurrentDefault();
  }

  private startSurprised(): void {
    this.clearTimer();
    this.state = "surprised";
    this.index = 0;
    this.showBangEmote();
    if (this.paused()) {
      this.applyLift(0, false, 0);
      this.draw(ROW_IDLE, 4);
      return;
    }
    this.stepSurprised();
  }

  private stepSurprised(): void {
    if (this.index >= SURPRISE_STEPS.length) {
      this.applyLift(0, false, 0);
      this.applyFacing(this.dir);
      this.startCurrentDefault();
      return;
    }
    const step = SURPRISE_STEPS[this.index++];
    this.draw(ROW_IDLE, step.frame);
    this.applyFacing(this.dir, step.squash ?? "");
    this.applyLift(step.lift, true, step.ms);
    this.schedule(step.ms, () => this.stepSurprised());
  }

  /**
   * Reading mode: stays planted horizontally, turns BACK toward the viewer so
   * the companion faces the text above it, and pans only its head left-to-right.
   */
  private startReading(): void {
    this.clearTimer();
    this.clearEmote();
    this.state = "reading";
    this.index = 0;
    this.applyHorizontal(false, 0);
    this.applyLift(0, false, 0);
    this.sprite.style.transform = "scaleX(1)";
    this.stepReading();
  }

  private stepReading(): void {
    if (!this.isRunning) {
      this.startIdle();
      return;
    }
    const step = READING_SEQUENCE[this.index % READING_SEQUENCE.length];
    this.index++;
    this.draw(ROW_READING, step.frame);
    this.schedule(step.ms, () => this.stepReading());
  }

  private startIdle(): void {
    this.clearTimer();
    this.clearEmote();
    this.state = "idle";
    this.index = 0;
    this.applyLift(0, false, 0);
    this.applyFacing(this.dir);
    this.stepIdle();
  }

  private stepIdle(): void {
    if (this.shouldSleep()) {
      this.startSleep();
      return;
    }
    if (this.index >= IDLE_SEQUENCE.length) {
      if (this.nextAfterIdle === "cute") {
        this.nextAfterIdle = "walk";
        this.startCute();
        return;
      }
      if (this.limit > this.meta().stridePixels) {
        this.nextAfterIdle = "cute";
        this.startWalk();
        return;
      }
      this.nextAfterIdle = "cute";
      this.index = 0;
    }
    const step = IDLE_SEQUENCE[this.index++];
    this.draw(ROW_IDLE, step.frame);
    this.schedule(step.ms, () => this.stepIdle());
  }

  private startWalk(): void {
    this.clearTimer();
    this.clearEmote();
    this.state = "walk";
    this.index = 0;
    this.walkCyclesLeft = WALK_CYCLES_PER_PATROL;
    this.applyLift(0, false, 0);
    this.ensureWalkRoom();
    this.stepWalk();
  }

  private ensureWalkRoom(): void {
    const stride = this.meta().stridePixels;
    if (this.dir === 1 && this.limit - this.x < stride) this.applyFacing(-1);
    else if (this.dir === -1 && this.x < stride) this.applyFacing(1);
    else this.applyFacing(this.dir);
  }

  private stepWalk(): void {
    if (this.shouldSleep()) {
      this.startSleep();
      return;
    }
    if (this.index >= WALK_FRAMES) {
      if (--this.walkCyclesLeft <= 0) {
        this.startIdle();
        return;
      }
      this.index = 0;
      this.ensureWalkRoom();
    }
    const meta = this.meta();
    const ms = meta.walkDurationMs;
    this.draw(ROW_WALK, this.index);
    this.x = clamp(this.x + this.dir * meta.rootMotion, 0, this.limit);
    this.applyHorizontal(true, ms);
    this.index++;
    this.schedule(ms, () => this.stepWalk());
  }

  private startCute(): void {
    this.clearTimer();
    this.clearEmote();
    this.state = "cute";
    this.index = 0;
    this.applyHorizontal(false, 0);
    this.applyLift(0, false, 0);
    this.applyFacing(this.dir);
    this.stepCute();
  }

  private stepCute(): void {
    if (this.shouldSleep()) {
      this.startSleep();
      return;
    }
    const sequence = this.meta().cuteSequence;
    if (this.index >= sequence.length) {
      this.startIdle();
      return;
    }
    const step = sequence[this.index++];
    this.draw(ROW_CUTE, step.frame);
    this.schedule(step.ms, () => this.stepCute());
  }

  private startSleep(): void {
    this.clearTimer();
    this.state = "sleep";
    this.index = 0;
    this.applyLift(0, false, 0);
    this.applyFacing(this.dir);
    this.showSleepEmote();
    this.stepSleep();
  }

  private stepSleep(): void {
    if (this.index >= SLEEP_DURATIONS.length) {
      this.index = 2; // loop peaceful breathing frames 2..5
    }
    const ms = SLEEP_DURATIONS[this.index];
    this.draw(ROW_SLEEP, this.index);
    // Subtle breathing squash-and-expand follow-through on loop frames
    const breath =
      this.index === 2 || this.index === 4
        ? "scaleY(1.03) scaleX(0.99)"
        : this.index === 3 || this.index === 5
          ? "scaleY(0.97) scaleX(1.02)"
          : "";
    this.applyFacing(this.dir, breath);
    this.index++;
    this.schedule(ms, () => this.stepSleep());
  }
}
