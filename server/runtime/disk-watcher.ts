import fs from "node:fs";

const WATCH_DEBOUNCE_MS = 350;

export interface DiskWatcherCallbacks {
  getFilePath(): string;
  isEphemeral(): boolean;
  isAlive(): boolean;
  isRunning(): boolean;
  hasSubscribers(): boolean;
  onExternalChange(): void;
}

/**
 * Tracks a persisted session `.jsonl` file's mtime/size watermark and watches
 * for external modifications (e.g. from the terminal `pi` CLI) while idle.
 */
export class SessionDiskWatcher {
  private everExisted = false;
  private lastMtimeMs = 0;
  private lastSize = -1;
  private internalWriteDepth = 0;
  private compactionWriteActive = false;
  private watcher: fs.FSWatcher | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly cb: DiskWatcherCallbacks) {}

  hasEverExisted(): boolean {
    return this.everExisted;
  }

  beginInternalWrite(): void {
    this.internalWriteDepth++;
  }

  endInternalWrite(): void {
    this.internalWriteDepth = Math.max(0, this.internalWriteDepth - 1);
  }

  setCompactionWriteActive(active: boolean): void {
    this.compactionWriteActive = active;
  }

  syncWatermark(): void {
    if (this.cb.isEphemeral()) return;
    const file = this.cb.getFilePath();
    if (!file) return;
    try {
      const stat = fs.statSync(file);
      this.everExisted = true;
      this.lastMtimeMs = stat.mtimeMs;
      this.lastSize = stat.size;
      if (this.cb.hasSubscribers() && !this.watcher) {
        this.start();
      }
    } catch {
      // file not created on disk yet
    }
  }

  hasExternalChange(): boolean {
    if (
      this.cb.isEphemeral() ||
      !this.cb.isAlive() ||
      this.cb.isRunning() ||
      this.internalWriteDepth > 0 ||
      this.compactionWriteActive
    ) {
      return false;
    }
    const file = this.cb.getFilePath();
    if (!file) return false;
    try {
      const stat = fs.statSync(file);
      this.everExisted = true;
      if (this.lastSize === -1) return true;
      return stat.mtimeMs !== this.lastMtimeMs || stat.size !== this.lastSize;
    } catch {
      return false;
    }
  }

  isDeletedOnDisk(): boolean {
    if (this.cb.isEphemeral()) return false;
    const file = this.cb.getFilePath();
    if (!file) return false;
    if (fs.existsSync(file)) {
      this.everExisted = true;
      return false;
    }
    return this.everExisted;
  }

  start(): void {
    if (this.cb.isEphemeral() || this.watcher || !this.cb.isAlive()) return;
    const file = this.cb.getFilePath();
    if (!file || !fs.existsSync(file)) return;
    try {
      const watcher = fs.watch(file, { persistent: false }, () => {
        if (!this.cb.isAlive() || this.cb.isRunning()) return;
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          this.debounceTimer = null;
          if (!this.cb.isAlive() || this.cb.isRunning()) return;
          if (this.hasExternalChange()) this.cb.onExternalChange();
        }, WATCH_DEBOUNCE_MS);
        this.debounceTimer.unref?.();
      });
      watcher.on("error", () => this.stop());
      this.watcher = watcher;
    } catch {
      // fs.watch unavailable for this file
    }
  }

  stop(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore
      }
      this.watcher = null;
    }
  }
}
