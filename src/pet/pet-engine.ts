import {
  PET_ATLAS_COLS,
  PET_ATLAS_ROWS,
  PET_CELL_SIZE,
  PET_DISPLAY_SCALE,
  PET_FOOT_OFFSET,
  PET_METADATA,
  PET_SLEEP_TIMEOUT_MS,
  type FrameStep,
  type PetMeta,
  type PetVariant,
} from "./pet-config";

type PetState = "enter" | "idle" | "walk" | "sleep" | "surprised" | "reading";

const ROW_IDLE = 0;
const ROW_WALK = 1;
const ROW_SLEEP = 2;
const ROW_ENTER = 3;

const WALK_FRAMES = 12;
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
  { frame: 5, ms: 140, lift: 0 },
];

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const randInt = (min: number, max: number) => min + Math.floor(Math.random() * (max - min + 1));

/**
 * Self-contained single-timer sprite companion engine that walks along the top
 * edge of the composer. Zero polling loops, zero canvas, zero harness coupling.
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
  private scale = PET_DISPLAY_SCALE;
  private size = PET_CELL_SIZE * PET_DISPLAY_SCALE;
  private limit = 0;
  private x = 0;
  private dir: -1 | 1 = -1;

  private state: PetState = "idle";
  private index = 0;
  private sequence: readonly FrameStep[] = [];
  private idleLoopsLeft = 1;
  private walkCyclesLeft = 0;
  private jumpFrom = 0;
  private jumpTravel = 0;
  private readingDir: -1 | 1 = 1;
  private readingStepTick = 0;

  private isRunning = false;
  private lastActivityAt = Date.now();
  private timer: ReturnType<typeof setTimeout> | null = null;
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
    this.startEnter();
  }

  setVariant(next: PetVariant): void {
    if (this.variant === next || this.destroyed) return;
    this.variant = next;
    this.applyAtlas();
    this.markActivity();
    this.startEnter();
  }

  setRunning(running: boolean): void {
    if (this.isRunning === running || this.destroyed) return;
    this.isRunning = running;
    this.markActivity();

    if (running) {
      // Keep an active enter or surprised animation running — it will chain into reading
      if (this.state !== "enter" && this.state !== "surprised") {
        this.startReading();
      }
    } else if (this.state === "reading") {
      this.startIdle();
    }
  }

  triggerSend(): void {
    if (this.destroyed) return;
    this.markActivity();
    if (this.state === "enter") return;
    this.startSurprised();
  }

  destroy(): void {
    this.destroyed = true;
    this.clearTimer();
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
    this.size = PET_CELL_SIZE * this.scale;
    this.host.style.width = `${this.size}px`;
    this.host.style.height = `${this.size}px`;
    this.host.style.bottom = `${-PET_FOOT_OFFSET * this.scale}px`;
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
    // Force restart CSS animation cleanly
    void this.emote.offsetWidth;
    this.emote.className = "pet-emote pet-emote-bang";
  }

  private showSleepEmote(): void {
    this.emote.className = "pet-emote pet-emote-z";
    this.emote.textContent = "z";
  }

  private syncPlayback(): void {
    this.clearTimer();
    if (this.paused()) {
      this.applyHorizontal(false, 0);
      this.applyLift(0, false, 0);
      this.clearEmote();
      this.draw(ROW_IDLE, 0);
      return;
    }
    this.markActivity();
    if (this.isRunning) {
      this.startReading();
    } else {
      this.startIdle();
    }
  }

  private startEnter(): void {
    this.clearTimer();
    this.clearEmote();
    this.state = "enter";
    this.index = 0;

    if (this.motionQuery.matches) {
      this.applyLift(0, false, 0);
      this.draw(ROW_IDLE, 0);
      this.state = "idle";
      return;
    }

    const enter = this.meta().enter;
    const desired = enter.jumpDistance * this.size;
    let available = this.dir === 1 ? this.limit - this.x : this.x;
    const opposite = this.dir === 1 ? this.x : this.limit - this.x;
    if (available < desired && opposite > available) {
      this.applyFacing((this.dir === 1 ? -1 : 1) as -1 | 1);
      available = opposite;
    }
    this.jumpFrom = this.x;
    this.jumpTravel = Math.max(0, Math.min(desired, available));
    this.applyLift(enter.vertical[0], false, 0);
    this.stepEnter();
  }

  private stepEnter(): void {
    const enter = this.meta().enter;
    if (this.index >= enter.frames.length) {
      this.applyLift(0, false, 0);
      this.applyFacing(this.dir);
      if (this.isRunning) this.startReading();
      else this.startIdle();
      return;
    }
    const ms = enter.durations[this.index];
    this.draw(ROW_ENTER, enter.frames[this.index]);
    this.x = clamp(this.jumpFrom + this.dir * this.jumpTravel * enter.horizontal[this.index], 0, this.limit);
    this.applyHorizontal(true, ms);
    this.applyLift(enter.vertical[this.index], true, ms);
    this.index++;
    this.schedule(ms, () => this.stepEnter());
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
      if (this.isRunning) this.startReading();
      else this.startIdle();
      return;
    }
    const step = SURPRISE_STEPS[this.index];
    this.draw(ROW_IDLE, step.frame);
    this.applyFacing(this.dir, step.squash ?? "");
    this.applyLift(step.lift, true, step.ms);
    this.index++;
    this.schedule(step.ms, () => this.stepSurprised());
  }

  private startReading(): void {
    this.clearTimer();
    this.clearEmote();
    this.state = "reading";
    this.readingDir = 1;
    this.readingStepTick = 0;
    this.applyLift(0, false, 0);
    this.stepReading();
  }

  private stepReading(): void {
    if (!this.isRunning) {
      this.startIdle();
      return;
    }
    const margin = Math.min(28, this.limit * 0.08);
    const minX = margin;
    const maxX = Math.max(minX, this.limit - margin);

    // Occasional subtle blink simulating a line break while scanning left-to-right
    const isLineWrap = this.x >= maxX - 1;
    if (isLineWrap && maxX > minX + 12) {
      this.draw(ROW_IDLE, 3);
      this.applyFacing(1);
      this.applyLift(0, false, 0);
      this.x = minX;
      this.applyHorizontal(true, 420);
      this.schedule(440, () => this.stepReading());
      return;
    }

    const stepPx = maxX > minX ? 14 : 0;
    const ms = 240;
    const poseFrame = this.readingStepTick % 3 === 1 ? 1 : 2; // upward reading gaze
    const bob = this.readingStepTick % 2 === 0 ? 0 : -0.04;
    this.readingStepTick++;

    this.draw(ROW_IDLE, poseFrame);
    this.applyFacing(this.readingDir);
    this.x = clamp(this.x + this.readingDir * stepPx, minX, maxX);
    this.applyHorizontal(true, ms);
    this.applyLift(bob, true, ms);
    this.schedule(ms, () => this.stepReading());
  }

  private startIdle(): void {
    this.clearTimer();
    this.clearEmote();
    this.state = "idle";
    this.index = 0;
    this.applyLift(0, false, 0);
    this.applyFacing(this.dir);
    const options = this.meta().idleSequences;
    this.sequence = options[Math.floor(Math.random() * options.length)];
    this.idleLoopsLeft = randInt(1, 2);
    this.stepIdle();
  }

  private stepIdle(): void {
    if (this.shouldSleep()) {
      this.startSleep();
      return;
    }
    if (this.index >= this.sequence.length) {
      if (--this.idleLoopsLeft <= 0) {
        this.chooseAutonomousAction();
        return;
      }
      this.index = 0;
      const options = this.meta().idleSequences;
      this.sequence = options[Math.floor(Math.random() * options.length)];
    }
    const item = this.sequence[this.index++];
    this.draw(ROW_IDLE, item.frame);
    this.schedule(item.ms, () => this.stepIdle());
  }

  private startWalk(): void {
    this.clearTimer();
    this.clearEmote();
    this.state = "walk";
    this.index = 0;
    this.walkCyclesLeft = randInt(2, 5);
    this.applyLift(0, false, 0);
    this.ensureWalkRoom();
    this.stepWalk();
  }

  private ensureWalkRoom(): void {
    const stride = this.meta().stridePixels * this.scale;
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
    const step = meta.rootMotion * this.scale;
    this.x = clamp(this.x + this.dir * step, 0, this.limit);
    this.applyHorizontal(true, ms);
    this.index++;
    this.schedule(ms, () => this.stepWalk());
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
    const durations = this.meta().sleepDurations;
    if (this.index >= durations.length) {
      // Loop peaceful breathing frames (2..5) until woken by user or AI activity
      this.index = 2;
    }
    const ms = durations[this.index];
    this.draw(ROW_SLEEP, this.index);
    this.index++;
    this.schedule(ms, () => this.stepSleep());
  }

  private shouldSleep(): boolean {
    return !this.isRunning && Date.now() - this.lastActivityAt >= PET_SLEEP_TIMEOUT_MS;
  }

  private chooseAutonomousAction(): void {
    if (this.shouldSleep()) {
      this.startSleep();
      return;
    }
    const hasRoom = this.limit > this.meta().stridePixels * this.scale;
    if (hasRoom && Math.random() < 0.68) {
      this.applyFacing(Math.random() < 0.5 ? -1 : 1);
      this.startWalk();
    } else {
      this.startIdle();
    }
  }
}
