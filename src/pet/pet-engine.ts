import {
  CUTE_SEQUENCE,
  PET_ATLAS,
  PET_ATLAS_COLS,
  PET_ATLAS_ROWS,
  PET_CELL_SIZE,
  PET_DEEP_SLEEP_AFTER_REPS,
  PET_FADE_MS,
  PET_FOOT_OFFSET,
  PET_NAP_DURATION_MS,
  PET_PACE_MAX_RATIO,
  PET_PACE_MIN_RATIO,
  PET_ROOT_MOTION,
  PET_SCALE,
  PET_STRIDE_PIXELS,
  PET_WALK_DURATION_MS,
  READING_SEQUENCE,
  SLEEP_DURATIONS,
} from "./pet-config";

type PetState = "walk" | "cute" | "sleep" | "surprised" | "reading";

const ROW_IDLE = 0;
const ROW_WALK = 1;
const ROW_SLEEP = 2;
const ROW_READING = 3;
const WALK_FRAMES = 12;
const WALK_CYCLES_PER_PATROL = 2;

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
 * Self-contained single-mascot engine confined to 10%–30% of the composer
 * width. Cycles: walk → random action (cute / short nap) → repeat, entering
 * deep sleep after 4 repetitions until new activity arrives.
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

  private readonly size = Math.round(PET_CELL_SIZE * PET_SCALE);
  private minX = 0;
  private maxX = 0;
  private x = 0;
  private dir: -1 | 1 = 1;

  private state: PetState = "walk";
  private index = 0;
  private walkCyclesLeft = WALK_CYCLES_PER_PATROL;
  private repetitions = 0;
  private napUntil = 0;
  private deepSleeping = false;
  private isRunning = false;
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

  constructor(track: HTMLElement, options: { isRunning?: boolean } = {}) {
    this.track = track;
    this.isRunning = Boolean(options.isRunning);

    this.viewport = document.createElement("div");
    this.viewport.className = "pet-viewport";
    this.viewport.setAttribute("aria-hidden", "true");

    this.host = document.createElement("div");
    this.host.className = "pet-host";
    this.host.style.width = `${this.size}px`;
    this.host.style.height = `${this.size}px`;
    this.host.style.bottom = `${-Math.round(PET_FOOT_OFFSET * PET_SCALE)}px`;

    this.lift = document.createElement("div");
    this.lift.className = "pet-lift";

    this.sprite = document.createElement("div");
    this.sprite.className = "pet-sprite";
    this.sprite.style.width = `${this.size}px`;
    this.sprite.style.height = `${this.size}px`;
    this.sprite.style.backgroundImage = `url("${PET_ATLAS}")`;
    this.sprite.style.backgroundSize = `${PET_ATLAS_COLS * this.size}px ${PET_ATLAS_ROWS * this.size}px`;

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

    this.handleResize();
    this.x = (this.minX + this.maxX) / 2;
    this.applyHorizontal(false, 0);
    this.draw(ROW_IDLE, 0);

    requestAnimationFrame(() => {
      if (!this.destroyed) this.viewport.classList.add("is-visible");
    });

    this.startCurrentDefault();
  }

  setRunning(running: boolean): void {
    if (this.isRunning === running || this.destroyed) return;
    this.isRunning = running;
    this.wake();

    if (running) {
      if (this.state !== "surprised") this.startReading();
    } else if (this.state === "reading") {
      this.startWalk();
    }
  }

  triggerSend(): void {
    if (this.destroyed) return;
    this.wake();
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

  private paused(): boolean {
    return this.destroyed || this.hidden || this.motionQuery.matches;
  }

  private wake(): void {
    this.repetitions = 0;
    this.deepSleeping = false;
    this.napUntil = 0;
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

  private handleResize(): void {
    const width = this.track.clientWidth;
    const maxTrackX = Math.max(0, width - this.size);
    this.minX = clamp(width * PET_PACE_MIN_RATIO, 0, maxTrackX);
    this.maxX = clamp(width * PET_PACE_MAX_RATIO - this.size, this.minX, maxTrackX);
    this.x = clamp(this.x, this.minX, this.maxX);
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
    if (this.isRunning) {
      this.startReading();
    } else if (this.deepSleeping) {
      this.startSleep(true);
    } else {
      this.startWalk();
    }
  }

  private syncPlayback(): void {
    this.clearTimer();
    if (this.paused()) {
      this.applyHorizontal(false, 0);
      this.applyLift(0, false, 0);
      this.clearEmote();
      this.draw(this.isRunning ? ROW_READING : ROW_IDLE, 0);
      return;
    }
    this.startCurrentDefault();
  }

  /** Triggered on message send: quick anticipation hop + `!` emote. */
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

  /** Reading: calm sweep left→right, 3s pause, sweep right→left, 3s pause. */
  private startReading(): void {
    this.clearTimer();
    this.clearEmote();
    this.state = "reading";
    this.index = 0;
    this.applyHorizontal(false, 0);
    this.applyLift(0, false, 0);
    this.applyFacing(-1);
    this.stepReading();
  }

  private stepReading(): void {
    if (!this.isRunning) {
      this.startWalk();
      return;
    }
    const step = READING_SEQUENCE[this.index % READING_SEQUENCE.length];
    this.index++;
    this.draw(step.row, step.frame);
    this.schedule(step.ms, () => this.stepReading());
  }

  /** Walk inside [minX, maxX] (10%–30% of composer width), turning cleanly at edges. */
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
    if (this.maxX <= this.minX) {
      this.applyFacing(this.dir);
      return;
    }
    if (this.dir === 1 && this.maxX - this.x < PET_STRIDE_PIXELS) this.applyFacing(-1);
    else if (this.dir === -1 && this.x - this.minX < PET_STRIDE_PIXELS) this.applyFacing(1);
    else this.applyFacing(this.dir);
  }

  private stepWalk(): void {
    if (this.index >= WALK_FRAMES) {
      if (--this.walkCyclesLeft <= 0) {
        this.pickNextAction();
        return;
      }
      this.index = 0;
      this.ensureWalkRoom();
    }
    this.draw(ROW_WALK, this.index);
    if (this.maxX > this.minX) {
      this.x = clamp(this.x + this.dir * PET_ROOT_MOTION, this.minX, this.maxX);
      this.applyHorizontal(true, PET_WALK_DURATION_MS);
    }
    this.index++;
    this.schedule(PET_WALK_DURATION_MS, () => this.stepWalk());
  }

  /** Randomly choose between cute (frequent) and a short nap (no jump). */
  private pickNextAction(): void {
    if (Math.random() < 0.7) {
      this.startCute();
    } else {
      this.startSleep(false);
    }
  }

  private afterAction(): void {
    this.repetitions++;
    if (this.repetitions >= PET_DEEP_SLEEP_AFTER_REPS) {
      this.startSleep(true);
      return;
    }
    this.startWalk();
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
    if (this.index >= CUTE_SEQUENCE.length) {
      this.afterAction();
      return;
    }
    const step = CUTE_SEQUENCE[this.index++];
    this.draw(step.row, step.frame);
    this.schedule(step.ms, () => this.stepCute());
  }

  private startSleep(permanent: boolean): void {
    this.clearTimer();
    this.state = "sleep";
    this.index = 0;
    this.deepSleeping = permanent;
    this.napUntil = permanent ? 0 : Date.now() + PET_NAP_DURATION_MS;
    this.applyHorizontal(false, 0);
    this.applyLift(0, false, 0);
    this.applyFacing(this.dir);
    this.showSleepEmote();
    this.stepSleep();
  }

  private stepSleep(): void {
    if (!this.deepSleeping && this.napUntil > 0 && Date.now() >= this.napUntil) {
      this.afterAction();
      return;
    }
    if (this.index >= SLEEP_DURATIONS.length) {
      this.index = 2; // loop peaceful breathing frames 2..5
    }
    const ms = SLEEP_DURATIONS[this.index];
    this.draw(ROW_SLEEP, this.index);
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
