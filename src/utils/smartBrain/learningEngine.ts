import { apiUrl } from '../appRuntime.ts';
import type {
  NetworkBucket,
  PlaybackOutcomeEvent,
  ProviderHealthStats,
} from './types.ts';

const STORAGE_KEY = 'cp_brain_stats_v1';
const MAX_HOSTS = 120;

export function detectNetworkBucket(dataSaver?: boolean): NetworkBucket {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
  if (dataSaver) return 'slow';
  if (typeof navigator !== 'undefined') {
    const conn = (navigator as Navigator & {
      connection?: { effectiveType?: string; downlink?: number; saveData?: boolean };
    }).connection;
    if (conn) {
      if (conn.saveData || conn.effectiveType === '2g' || conn.effectiveType === 'slow-2g') {
        return 'slow';
      }
      if (conn.effectiveType === '3g' || (typeof conn.downlink === 'number' && conn.downlink < 2.2)) {
        return 'cellular';
      }
      return 'wifi_fast';
    }
  }
  return 'cellular';
}

function readStatsMap(): Record<string, ProviderHealthStats> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, ProviderHealthStats>)
      : {};
  } catch {
    return {};
  }
}

function writeStatsMap(map: Record<string, ProviderHealthStats>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const entries = Object.entries(map);
    if (entries.length > MAX_HOSTS) {
      entries.sort((a, b) => (b[1]?.lastUpdatedAt ?? 0) - (a[1]?.lastUpdatedAt ?? 0));
      const trimmed = Object.fromEntries(entries.slice(0, MAX_HOSTS));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
      return;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore quota errors
  }
}

let flushQueue: PlaybackOutcomeEvent[] = [];
let flushTimer: number | null = null;

function scheduleTelemetryFlush(): void {
  if (typeof window === 'undefined' || flushTimer !== null) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    if (flushQueue.length === 0) return;
    const batch = flushQueue.splice(0, 15);
    void fetch(apiUrl('/api/brain/telemetry'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events: batch }),
      keepalive: true,
    }).catch(() => {
      // Telemetry is strictly best-effort; never interrupt playback
    });
  }, 4500);
}

/**
 * Records a real, privacy-safe aggregated playback outcome (no PII, no user IDs, no GPS).
 */
export function recordPlaybackOutcome(
  event: Omit<PlaybackOutcomeEvent, 'timestamp'> & { timestamp?: number },
  options?: { sendRemote?: boolean }
): ProviderHealthStats {
  const host = (event.providerHost || 'unknown').trim().toLowerCase().slice(0, 80);
  const ts = event.timestamp ?? Date.now();
  const map = readStatsMap();
  const existing: ProviderHealthStats = map[host] ?? {
    providerHost: host,
    samples: 0,
    successes: 0,
    failures: 0,
    successRate: 0,
    avgStartupMs: null,
    lastUpdatedAt: ts,
    failureCounts: {},
    networkStats: {},
  };

  existing.samples += 1;
  if (event.success) {
    existing.successes += 1;
  } else {
    existing.failures += 1;
    if (event.failureCategory) {
      existing.failureCounts[event.failureCategory] =
        (existing.failureCounts[event.failureCategory] ?? 0) + 1;
    }
  }
  existing.successRate = existing.samples > 0 ? existing.successes / existing.samples : 0;

  if (typeof event.startupMs === 'number' && Number.isFinite(event.startupMs) && event.startupMs > 0 && event.startupMs < 60000) {
    const prevAvg = existing.avgStartupMs;
    existing.avgStartupMs =
      prevAvg === null ? Math.round(event.startupMs) : Math.round(prevAvg * 0.75 + event.startupMs * 0.25);
  }

  const net = existing.networkStats[event.networkBucket] ?? { samples: 0, successes: 0 };
  net.samples += 1;
  if (event.success) net.successes += 1;
  existing.networkStats[event.networkBucket] = net;
  existing.lastUpdatedAt = ts;

  map[host] = existing;
  writeStatsMap(map);

  if (options?.sendRemote !== false && typeof window !== 'undefined') {
    flushQueue.push({
      providerHost: host,
      format: event.format,
      networkBucket: event.networkBucket,
      startupMs: event.startupMs,
      bufferDurationMs: event.bufferDurationMs,
      success: event.success,
      failureCategory: event.failureCategory,
      height: event.height,
      timestamp: ts,
    });
    if (flushQueue.length > 40) flushQueue = flushQueue.slice(-40);
    scheduleTelemetryFlush();
  }

  return existing;
}

/**
 * Returns real collected stats for a provider host, or null if no real playback samples exist yet.
 */
export function getProviderHealthStats(providerHost: string): ProviderHealthStats | null {
  const host = (providerHost || '').trim().toLowerCase();
  if (!host) return null;
  const map = readStatsMap();
  return map[host] ?? null;
}

export function getAllProviderHealthStats(): ProviderHealthStats[] {
  return Object.values(readStatsMap()).sort((a, b) => b.samples - a.samples);
}

/**
 * Returns an empirical reliability score in [0..1] only when real samples exist (otherwise null).
 */
export function getEmpiricalProviderScore(
  providerHost: string,
  networkBucket: NetworkBucket
): { successRate: number; avgStartupMs: number | null; samples: number } | null {
  const stats = getProviderHealthStats(providerHost);
  if (!stats || stats.samples === 0) return null;
  const net = stats.networkStats[networkBucket];
  const successRate =
    net && net.samples >= 3 ? net.successes / net.samples : stats.successRate;
  return {
    successRate,
    avgStartupMs: stats.avgStartupMs,
    samples: stats.samples,
  };
}

export function clearBrainLearningStats(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage error
  }
}
