import type { PerformanceMetricsSnapshot } from './types.ts';

class PerformanceManager {
  private coldStartupMs: number | null = null;
  private warmStartupMs: number | null = null;
  private timeToFirstContentMs: number | null = null;
  private selectionStartedAt: number | null = null;
  private lastSelectionToFirstFrameMs: number | null = null;
  private startupSamples: number[] = [];
  private bufferStartedAt: number | null = null;
  private totalBufferingMs = 0;
  private bufferingEvents = 0;
  private networkFailures = 0;
  private playbackFailures = 0;
  private apiLatencies: number[] = [];
  private recoveredErrors = 0;
  private hiddenAt: number | null = null;
  private listenersInstalled = false;

  installBrowserObservers(): void {
    if (typeof window === 'undefined' || this.listenersInstalled) return;
    this.listenersInstalled = true;

    try {
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      if (nav && nav.domInteractive > 0) {
        this.coldStartupMs = Math.round(nav.domInteractive);
      }
    } catch {}

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.hiddenAt = performance.now();
      } else if (this.hiddenAt !== null) {
        const resumeStart = performance.now();
        requestAnimationFrame(() => {
          this.warmStartupMs = Math.round(Math.max(1, performance.now() - resumeStart));
        });
        this.hiddenAt = null;
      }
    });
  }

  markFirstContent(): void {
    if (this.timeToFirstContentMs !== null) return;
    if (typeof performance !== 'undefined') {
      this.timeToFirstContentMs = Math.round(performance.now());
    }
  }

  markMovieSelected(): void {
    this.selectionStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  /**
   * Completes the real selection-to-first-frame measurement and returns elapsed ms (or null if unmeasured).
   */
  markFirstVideoFrame(): number | null {
    if (this.selectionStartedAt === null) return null;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const elapsed = Math.round(Math.max(0, now - this.selectionStartedAt));
    this.selectionStartedAt = null;
    if (elapsed > 120000) return null;
    this.lastSelectionToFirstFrameMs = elapsed;
    this.startupSamples.push(elapsed);
    if (this.startupSamples.length > 30) this.startupSamples.shift();
    return elapsed;
  }

  markBufferStart(): void {
    if (this.bufferStartedAt !== null) return;
    this.bufferStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.bufferingEvents += 1;
  }

  markBufferEnd(): number {
    if (this.bufferStartedAt === null) return 0;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const elapsed = Math.round(Math.max(0, now - this.bufferStartedAt));
    this.bufferStartedAt = null;
    if (elapsed < 120000) {
      this.totalBufferingMs += elapsed;
    }
    return elapsed;
  }

  recordNetworkFailure(): void {
    this.networkFailures += 1;
  }

  recordPlaybackFailure(): void {
    this.playbackFailures += 1;
  }

  recordApiLatency(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0 || ms > 60000) return;
    this.apiLatencies.push(Math.round(ms));
    if (this.apiLatencies.length > 50) this.apiLatencies.shift();
  }

  recordRecoveredError(): void {
    this.recoveredErrors += 1;
  }

  getSnapshot(): PerformanceMetricsSnapshot {
    const avgFirstFrame =
      this.startupSamples.length > 0
        ? Math.round(this.startupSamples.reduce((a, b) => a + b, 0) / this.startupSamples.length)
        : null;
    const avgApi =
      this.apiLatencies.length > 0
        ? Math.round(this.apiLatencies.reduce((a, b) => a + b, 0) / this.apiLatencies.length)
        : null;

    let jsHeapUsedMb: number | null = null;
    try {
      const mem = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory;
      if (mem && typeof mem.usedJSHeapSize === 'number') {
        jsHeapUsedMb = Math.round((mem.usedJSHeapSize / (1024 * 1024)) * 10) / 10;
      }
    } catch {}

    return {
      coldStartupMs: this.coldStartupMs,
      warmStartupMs: this.warmStartupMs,
      timeToFirstContentMs: this.timeToFirstContentMs,
      lastSelectionToFirstFrameMs: this.lastSelectionToFirstFrameMs,
      avgSelectionToFirstFrameMs: avgFirstFrame,
      totalBufferingMs: this.totalBufferingMs,
      bufferingEvents: this.bufferingEvents,
      networkFailures: this.networkFailures,
      playbackFailures: this.playbackFailures,
      apiLatencyAvgMs: avgApi,
      apiSamples: this.apiLatencies.length,
      recoveredErrors: this.recoveredErrors,
      jsHeapUsedMb,
      updatedAt: Date.now(),
    };
  }

  resetForTests(): void {
    this.coldStartupMs = null;
    this.warmStartupMs = null;
    this.timeToFirstContentMs = null;
    this.selectionStartedAt = null;
    this.lastSelectionToFirstFrameMs = null;
    this.startupSamples = [];
    this.bufferStartedAt = null;
    this.totalBufferingMs = 0;
    this.bufferingEvents = 0;
    this.networkFailures = 0;
    this.playbackFailures = 0;
    this.apiLatencies = [];
    this.recoveredErrors = 0;
  }
}

export const performanceEngine = new PerformanceManager();
