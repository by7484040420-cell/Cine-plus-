import type { EmbedServer } from '../../types/video.ts';
import { getBrowserCodecCapabilities } from '../codecCapabilities.ts';
import { isIframeBlockedHost } from '../providerRegistry.ts';
import { detectNetworkBucket, getEmpiricalProviderScore } from './learningEngine.ts';
import type {
  DataBudgetPreset,
  NetworkBucket,
  RankedSourceCandidate,
} from './types.ts';

const BUDGET_STORAGE_KEY = 'cp_data_budget_mb';

export const DATA_BUDGET_PRESETS: Array<{ value: DataBudgetPreset; label: string; maxHeight: number }> = [
  { value: 'unlimited', label: 'Unlimited', maxHeight: 2160 },
  { value: '150', label: '150 MB / hr (Ultra Saver)', maxHeight: 240 },
  { value: '300', label: '300 MB / hr (Data Saver)', maxHeight: 360 },
  { value: '500', label: '500 MB / hr (Balanced)', maxHeight: 480 },
  { value: '1000', label: '1 GB / hr (HD Cap)', maxHeight: 720 },
];

export function getSavedDataBudget(): DataBudgetPreset {
  if (typeof localStorage === 'undefined') return 'unlimited';
  try {
    const val = localStorage.getItem(BUDGET_STORAGE_KEY);
    if (val === '150' || val === '300' || val === '500' || val === '1000' || val === 'unlimited') {
      return val;
    }
  } catch {}
  return 'unlimited';
}

export function setSavedDataBudget(preset: DataBudgetPreset): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(BUDGET_STORAGE_KEY, preset);
  } catch {}
}

export function getMaxHeightForBudget(dataSaver: boolean, budget: DataBudgetPreset): number {
  const presetInfo = DATA_BUDGET_PRESETS.find((p) => p.value === budget);
  const budgetCap = presetInfo ? presetInfo.maxHeight : 2160;
  // Never exceed 480p automatically when Data Saver is enabled
  return dataSaver ? Math.min(480, budgetCap) : budgetCap;
}

export function extractHost(rawUrl: string): string {
  if (!rawUrl) return '';
  if (rawUrl.startsWith('/api/')) return 'cinepulse-api';
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isAllowedPlaybackUrl(rawUrl: string): boolean {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/api/')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function estimateQualityHeight(qualityLabel?: string): number {
  const m = String(qualityLabel || '').match(/\b(144|240|360|480|720|1080|1440|2160)p?\b/i);
  if (m) return Number(m[1]);
  if (/\b4k\b|\buhd\b/i.test(String(qualityLabel || ''))) return 2160;
  return 0;
}

export interface RankSourcesOptions {
  dataSaver?: boolean;
  dataBudget?: DataBudgetPreset;
  networkBucket?: NetworkBucket;
  failedSourceIds?: Set<string>;
}

/**
 * Ranks candidate sources for the SAME movie using real format compatibility,
 * Data Saver budget constraints, and empirical provider health when real data exists.
 */
export function rankAuthorizedSources(
  servers: EmbedServer[],
  options: RankSourcesOptions = {}
): RankedSourceCandidate[] {
  const dataSaver = Boolean(options.dataSaver);
  const budget = options.dataBudget ?? 'unlimited';
  const maxHeight = getMaxHeightForBudget(dataSaver, budget);
  const network = options.networkBucket ?? detectNetworkBucket(dataSaver);
  const failed = options.failedSourceIds ?? new Set<string>();
  const caps = getBrowserCodecCapabilities();

  const ranked = servers.map((server): RankedSourceCandidate => {
    const reasons: string[] = [];
    const host = server.sourceHost || extractHost(server.embedUrl);
    let score = 50;
    let blockedReason: string | undefined;

    if (!isAllowedPlaybackUrl(server.embedUrl)) {
      return {
        server,
        score: -1000,
        reasons: [],
        blockedReason: 'Unsupported or unsafe playback URL scheme.',
        empiricalSuccessRate: null,
        empiricalAvgStartupMs: null,
      };
    }

    if (failed.has(server.id) || failed.has(server.embedUrl)) {
      score -= 120;
      blockedReason = 'Previously failed during this session.';
    }

    // Prefer direct adaptive streams (HLS/MP4) over opaque cross-origin iframes
    const urlLower = server.embedUrl.toLowerCase();
    if (server.kind === 'video') {
      if (urlLower.includes('.m3u8') || urlLower.includes('hls')) {
        score += 32;
        reasons.push('Adaptive HLS stream supports ABR and instant quality switching.');
      } else if (urlLower.includes('.mpd')) {
        score += 20;
        reasons.push('DASH adaptive stream.');
      } else {
        score += 22;
        reasons.push('Direct video stream supports full controls and Watch Party sync.');
      }
    } else if (/youtube\.com|youtu\.be/i.test(host)) {
      score += 18;
      reasons.push('Official YouTube embedded player.');
    } else if (isIframeBlockedHost(host || server.embedUrl)) {
      score -= 80;
      blockedReason = blockedReason || 'Host blocks iframe embedding (X-Frame-Options/CSP).';
      reasons.push('Demoted: confirmed X-Frame-Options/CSP iframe block.');
    } else {
      score += 8;
      reasons.push('Embedded web player.');
    }

    // Respect device codec compatibility
    if (/hevc|h265|x265/i.test(`${server.label} ${server.quality}`) && !caps.hevc) {
      score -= 40;
      reasons.push('HEVC codec may not be supported on this device.');
    }
    if (/av1/i.test(`${server.label} ${server.quality}`) && !caps.av1) {
      score -= 30;
      reasons.push('AV1 codec may not be supported on this device.');
    }

    // Data Saver & budget preference: never auto-promote high-bitrate streams
    const estH = estimateQualityHeight(server.quality);
    if (dataSaver || budget !== 'unlimited') {
      if (estH > 0 && estH <= maxHeight) {
        score += 18;
        reasons.push(`Fits data cap (${estH}p ≤ ${maxHeight}p).`);
      } else if (estH > maxHeight) {
        score -= 28;
        reasons.push(`Above data cap (${estH}p > ${maxHeight}p).`);
      }
    } else if (estH >= 720) {
      score += 6;
    }

    // Empirical provider learning (applied ONLY when real samples exist)
    const empirical = getEmpiricalProviderScore(host, network);
    if (empirical && empirical.samples >= 1) {
      const reliabilityBoost = Math.round((empirical.successRate - 0.5) * 40);
      score += reliabilityBoost;
      reasons.push(
        `Measured reliability: ${Math.round(empirical.successRate * 100)}% across ${empirical.samples} play(s).`
      );
      if (empirical.avgStartupMs !== null) {
        if (empirical.avgStartupMs < 2000) score += 10;
        else if (empirical.avgStartupMs > 6000) score -= 12;
      }
    }

    if (server.healthStatus === 'available') score += 12;
    else if (server.healthStatus === 'slow') score -= 8;
    else if (
      server.healthStatus === 'unavailable' ||
      server.healthStatus === 'unsupported' ||
      server.healthStatus === 'auth_required'
    ) {
      score -= 60;
    }

    return {
      server,
      score,
      reasons,
      blockedReason,
      empiricalSuccessRate: empirical ? empirical.successRate : null,
      empiricalAvgStartupMs: empirical ? empirical.avgStartupMs : null,
    };
  });

  return ranked.sort((a, b) => b.score - a.score);
}

const preconnectedOrigins = new Set<string>();

/**
 * Safely warms up TCP/TLS connection for an authorized source origin without downloading movie files.
 */
export function preconnectAuthorizedOrigin(rawUrl: string): void {
  if (typeof document === 'undefined' || !isAllowedPlaybackUrl(rawUrl)) return;
  if (rawUrl.startsWith('/api/')) return;
  try {
    const origin = new URL(rawUrl).origin;
    if (!origin || origin === window.location.origin || preconnectedOrigins.has(origin)) return;
    if (preconnectedOrigins.size >= 16) return;
    preconnectedOrigins.add(origin);
    const link = document.createElement('link');
    link.rel = 'preconnect';
    link.href = origin;
    link.crossOrigin = 'anonymous';
    document.head.appendChild(link);
  } catch {
    // Ignore malformed URLs
  }
}

/**
 * Lightly preloads poster imagery for zero-wait detail transitions without wasting mobile data.
 */
export function preloadPosterHint(posterUrl?: string, dataSaver?: boolean): void {
  if (typeof Image === 'undefined' || dataSaver || !posterUrl) return;
  if (!/^https?:\/\//i.test(posterUrl)) return;
  const img = new Image();
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  img.src = posterUrl;
}
