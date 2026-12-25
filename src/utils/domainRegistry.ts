import type { EmbedServer, VideoItem } from '../types/video.ts';

export type MirrorHealthStatus = 'healthy' | 'slow' | 'down' | 'unknown';

export interface DomainHealthRecord {
  host: string;
  status: MirrorHealthStatus;
  httpCode?: number | null;
  avgLatencyMs?: number | null;
  okCount: number;
  failCount: number;
  lastCheckedAt: number;
}

export interface DomainRegistrySnapshot {
  aliases: Record<string, string>;
  hosts: Record<string, DomainHealthRecord>;
  updatedAt: number;
  lastProbeAt: number;
}

const REGISTRY_STORAGE_KEY = 'openframe_domain_registry_v1';

// Baseline canonical mappings for known rotated/redirected streaming hosts.
// Any live override returned by /api/domain-registry wins automatically without rebuilding the app.
export const DEFAULT_DOMAIN_ALIASES: Record<string, string> = {
  'vidcore.io': 'vidcore.to',
  'vidcore.net': 'vidcore.to',
  'vidfast.pro': 'vidfast.vc',
  'embed.cinelite.xyz': 'embed.cinelite.st',
  'hdplay4u.tv': 'hdplay4u.net',
  'arrowtv.in': 'arrowtv.net',
  'framextv.com': 'framextv.app',
  'autoembed.co': 'autoembed.me',
  'vidsrc.pm': 'vidprime.top',
  'vidsrc.me': 'vidprime.top',
};

export const MONITORED_MIRROR_HOSTS: string[] = [
  'vidprime.top',
  'framextv.app',
  'autoembed.me',
  'vidsrc.to',
  'embed.cinelite.st',
  'embed.cinelite.wtf',
  'hnembed.cc',
  'vaplayer.ru',
  'vidcore.to',
  'vidfast.vc',
  'vidsrc.sh',
  'vidlink.pro',
  'arrowtv.net',
  'hdplay4u.net',
];

let memorySnapshot: DomainRegistrySnapshot = loadInitialSnapshot();
const listeners = new Set<(snap: DomainRegistrySnapshot) => void>();

function normalizeHost(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .split('/')[0]
    .split(':')[0]
    .trim();
  if (!cleaned || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(cleaned)) return '';
  return cleaned;
}

function loadInitialSnapshot(): DomainRegistrySnapshot {
  const fallback: DomainRegistrySnapshot = {
    aliases: { ...DEFAULT_DOMAIN_ALIASES },
    hosts: {},
    updatedAt: 0,
    lastProbeAt: 0,
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(REGISTRY_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<DomainRegistrySnapshot>;
    const mergedAliases: Record<string, string> = { ...DEFAULT_DOMAIN_ALIASES };
    if (parsed.aliases && typeof parsed.aliases === 'object') {
      for (const [k, v] of Object.entries(parsed.aliases)) {
        const nk = normalizeHost(k);
        const nv = normalizeHost(String(v));
        if (nk && nv && nk !== nv) mergedAliases[nk] = nv;
      }
    }
    const mergedHosts: Record<string, DomainHealthRecord> = {};
    if (parsed.hosts && typeof parsed.hosts === 'object') {
      for (const [k, rec] of Object.entries(parsed.hosts)) {
        const nk = normalizeHost(k);
        if (nk && rec && typeof rec === 'object') {
          mergedHosts[nk] = {
            host: nk,
            status:
              rec.status === 'healthy' || rec.status === 'slow' || rec.status === 'down'
                ? rec.status
                : 'unknown',
            httpCode: typeof rec.httpCode === 'number' ? rec.httpCode : null,
            avgLatencyMs: typeof rec.avgLatencyMs === 'number' ? rec.avgLatencyMs : null,
            okCount: Number(rec.okCount) || 0,
            failCount: Number(rec.failCount) || 0,
            lastCheckedAt: Number(rec.lastCheckedAt) || 0,
          };
        }
      }
    }
    return {
      aliases: mergedAliases,
      hosts: mergedHosts,
      updatedAt: Number(parsed.updatedAt) || 0,
      lastProbeAt: Number(parsed.lastProbeAt) || 0,
    };
  } catch {
    return fallback;
  }
}

function persistSnapshot() {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(memorySnapshot));
    } catch {
      // Ignore storage quota errors
    }
  }
  for (const fn of listeners) {
    try {
      fn(memorySnapshot);
    } catch {
      // Ignore listener errors
    }
  }
}

export function getDomainRegistrySnapshot(): DomainRegistrySnapshot {
  return memorySnapshot;
}

export function subscribeDomainRegistry(fn: (snap: DomainRegistrySnapshot) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function mergeDomainRegistrySnapshot(partial: Partial<DomainRegistrySnapshot>): DomainRegistrySnapshot {
  const nextAliases: Record<string, string> = { ...DEFAULT_DOMAIN_ALIASES, ...memorySnapshot.aliases };
  if (partial.aliases && typeof partial.aliases === 'object') {
    for (const [k, v] of Object.entries(partial.aliases)) {
      const nk = normalizeHost(k);
      const nv = normalizeHost(String(v));
      if (nk && nv && nk !== nv) nextAliases[nk] = nv;
    }
  }
  const nextHosts: Record<string, DomainHealthRecord> = { ...memorySnapshot.hosts };
  if (partial.hosts && typeof partial.hosts === 'object') {
    for (const [k, rec] of Object.entries(partial.hosts)) {
      const nk = normalizeHost(k);
      if (!nk || !rec || typeof rec !== 'object') continue;
      const existing = nextHosts[nk];
      nextHosts[nk] = {
        host: nk,
        status:
          rec.status === 'healthy' || rec.status === 'slow' || rec.status === 'down'
            ? rec.status
            : existing?.status ?? 'unknown',
        httpCode: typeof rec.httpCode === 'number' ? rec.httpCode : existing?.httpCode ?? null,
        avgLatencyMs:
          typeof rec.avgLatencyMs === 'number' ? rec.avgLatencyMs : existing?.avgLatencyMs ?? null,
        okCount: Math.max(Number(rec.okCount) || 0, existing?.okCount || 0),
        failCount: Math.max(Number(rec.failCount) || 0, existing?.failCount || 0),
        lastCheckedAt: Math.max(Number(rec.lastCheckedAt) || 0, existing?.lastCheckedAt || 0),
      };
    }
  }
  memorySnapshot = {
    aliases: nextAliases,
    hosts: nextHosts,
    updatedAt: Math.max(Number(partial.updatedAt) || 0, memorySnapshot.updatedAt),
    lastProbeAt: Math.max(Number(partial.lastProbeAt) || 0, memorySnapshot.lastProbeAt),
  };
  persistSnapshot();
  return memorySnapshot;
}

/**
 * Rewrites any old/rotated host using the live dynamic domain registry (with cycle guard).
 */
export function applyDynamicDomainMapping(rawUrl: string): string {
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    let host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const visited = new Set<string>();
    let changed = false;
    while (memorySnapshot.aliases[host] && !visited.has(host) && visited.size < 4) {
      visited.add(host);
      host = memorySnapshot.aliases[host];
      changed = true;
    }
    if (!changed) return rawUrl;
    parsed.hostname = host;
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function extractHostFromUrl(rawUrl: string): string {
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return '';
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function recordMirrorResult(rawUrl: string, ok: boolean, latencyMs?: number): void {
  const host = extractHostFromUrl(rawUrl);
  if (!host) return;
  const prev = memorySnapshot.hosts[host] ?? {
    host,
    status: 'unknown' as const,
    httpCode: null,
    avgLatencyMs: null,
    okCount: 0,
    failCount: 0,
    lastCheckedAt: 0,
  };
  const nextOk = prev.okCount + (ok ? 1 : 0);
  const nextFail = prev.failCount + (ok ? 0 : 1);
  const nextLatency =
    typeof latencyMs === 'number' && latencyMs > 0
      ? prev.avgLatencyMs
        ? Math.round(prev.avgLatencyMs * 0.65 + latencyMs * 0.35)
        : Math.round(latencyMs)
      : prev.avgLatencyMs;
  const recentRatio = nextOk / Math.max(1, nextOk + nextFail);
  const nextStatus: MirrorHealthStatus = ok
    ? nextLatency && nextLatency > 3500
      ? 'slow'
      : 'healthy'
    : recentRatio < 0.35 && nextFail >= 2
    ? 'down'
    : prev.status === 'healthy'
    ? 'slow'
    : 'down';

  memorySnapshot = {
    ...memorySnapshot,
    hosts: {
      ...memorySnapshot.hosts,
      [host]: {
        ...prev,
        status: nextStatus,
        okCount: nextOk,
        failCount: nextFail,
        avgLatencyMs: nextLatency,
        lastCheckedAt: Date.now(),
      },
    },
    updatedAt: Date.now(),
  };
  persistSnapshot();
}

export function getHostHealthScore(rawUrl: string): number {
  const host = extractHostFromUrl(rawUrl);
  if (!host) return 50;
  const rec = memorySnapshot.hosts[host];
  if (!rec) return 50;
  let score =
    rec.status === 'healthy' ? 90 : rec.status === 'slow' ? 55 : rec.status === 'down' ? 10 : 50;
  const total = rec.okCount + rec.failCount;
  if (total >= 2) {
    score = Math.round(score * 0.6 + (rec.okCount / total) * 40);
  }
  if (rec.avgLatencyMs && rec.avgLatencyMs < 900) score += 8;
  if (rec.avgLatencyMs && rec.avgLatencyMs > 3000) score -= 12;
  return score;
}

/**
 * Sorts mirror servers so healthy/fast hosts are always tried first, and down hosts last.
 */
export function sortServersByDomainHealth(servers: EmbedServer[]): EmbedServer[] {
  if (!Array.isArray(servers) || servers.length <= 1) return servers;
  return [...servers]
    .map((srv, idx) => ({ srv, idx, score: getHostHealthScore(srv.embedUrl) }))
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .map((x) => x.srv);
}

export function countHealthyMonitoredHosts(): { healthy: number; total: number; lastProbeAt: number } {
  const total = MONITORED_MIRROR_HOSTS.length;
  let healthy = 0;
  for (const h of MONITORED_MIRROR_HOSTS) {
    const rec = memorySnapshot.hosts[h];
    if (rec && (rec.status === 'healthy' || rec.status === 'slow')) {
      healthy += 1;
    }
  }
  return { healthy, total, lastProbeAt: memorySnapshot.lastProbeAt };
}

/**
 * Accurate check for whether a movie/video truly supports direct in-app file download.
 */
export function isVideoDirectDownloadable(video: VideoItem): boolean {
  const servers = video.servers ?? [];
  for (const s of servers) {
    const u = String(s.embedUrl || '').trim();
    if (!u) continue;
    if (/\.(mp4|webm|m4v|mov)(\?.*)?$/i.test(u)) return true;
    if (s.kind === 'video' && !/\.m3u8(\?.*)?$/i.test(u) && !/^\/api\/stream\/hdplay\//i.test(u)) {
      return true;
    }
    if (
      u.startsWith('/api/vegamovies/stream?') ||
      u.startsWith('/api/filmyfly/stream?') ||
      u.startsWith('/api/hdhub4u/stream?')
    ) {
      return true;
    }
  }
  return false;
}

export async function syncDomainRegistryFromServer(apiUrlFn: (path: string) => string): Promise<void> {
  try {
    const res = await fetch(apiUrlFn('/api/domain-registry'), {
      cache: 'no-store',
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return;
    const data = (await res.json()) as Partial<DomainRegistrySnapshot> & { ok?: boolean };
    if (data && data.ok !== false) {
      mergeDomainRegistrySnapshot(data);
    }
  } catch {
    // Keep cached registry when offline
  }
}
