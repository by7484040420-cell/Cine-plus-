import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { GoogleGenAI, LiveServerMessage, Modality, Type } from '@google/genai';
import { WebSocketServer, type WebSocket } from 'ws';
import { deduplicateCinemaItems, getCanonicalMovieTitleKey } from './src/utils/movieDedupe.ts';
import { hasExplicitHindiTag, isExplicitlyNonHindi, isHindiCinemaVideo, isHindiSafeServer, isNonMovieTrailerOrNewsTitle, isStrictNewTrendingMovie } from './src/utils/brandSanitizer.ts';
import { isSameMovieIdentity, isStrictTitleMatch, normalizeMovieSearchTitle } from './src/utils/titleMatch.ts';
import { detectStreamCodecTag } from './src/utils/codecCapabilities.ts';
import { CINEPULSE_PROVIDER_INVENTORY, listDynamicProviderPlugins, validateProviderPluginConfig } from './src/utils/providerRegistry.ts';

const PARTY_UPLOAD_DIR = path.join(os.tmpdir(), 'openframe-party-media');
const MAX_PARTY_UPLOAD_BYTES = 180 * 1024 * 1024;
const ytSearchCache = new Map<string, { expiresAt: number; payload: { items: unknown[]; page: number; hasMore: boolean } }>();
const ottShelvesCache = new Map<string, { expiresAt: number; payload: Record<string, unknown[]> }>();
const archiveMoviesCache = new Map<
  string,
  { expiresAt: number; payload: { items: unknown[]; numFound: number; page: number; hasMore: boolean } }
>();

const BLOCKED_ADULT_RE =
  /\b(ullu|kooku|altbalaji|uncut|18\+|adult\s*film|hot\s*affair|sexy\s*scene|romance\s*uncut|bold\s*web\s*series|softcore|erotic|sex\s+and\s+games)\b/i;

function ensurePartyUploadDir() {
  if (!fs.existsSync(PARTY_UPLOAD_DIR)) {
    fs.mkdirSync(PARTY_UPLOAD_DIR, { recursive: true });
  }
}

function pruneOldPartyUploads() {
  try {
    ensurePartyUploadDir();
    const entries = fs
      .readdirSync(PARTY_UPLOAD_DIR)
      .map((name) => {
        const full = path.join(PARTY_UPLOAD_DIR, name);
        const stat = fs.statSync(full);
        return { name, full, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    const cutoff = Date.now() - 6 * 60 * 60 * 1000;
    for (let i = 0; i < entries.length; i++) {
      if (i >= 15 || entries[i].mtimeMs < cutoff) {
        fs.unlinkSync(entries[i].full);
      }
    }
  } catch {
    // Ignore cleanup errors
  }
}

function parseDurationSeconds(label: string): number {
  const parts = label.split(':').map((n) => Number(n));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

function formatClockDuration(secondsInput: number): string {
  const totalSec = Math.max(0, Math.floor(Number(secondsInput) || 0));
  if (!totalSec) return 'HD';
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return hrs > 0
    ? `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
    : `${mins}:${String(secs).padStart(2, '0')}`;
}

function sanitizeExternalTitle(rawTitle: string): string {
  const cleaned = rawTitle
    .replace(/#[\p{L}\p{N}_-]+/gu, ' ')
    .replace(/@[\p{L}\p{N}._-]+/gu, ' ')
    .replace(
      /\s*[|•·\-–—]\s*(goldmines[^|]*|t-series[^|]*|saregama[^|]*|tips\s*official[^|]*|zee\s*music[^|]*|aaj\s*tak[^|]*|abp\s*news[^|]*|ndtv[^|]*|india\s*tv[^|]*|news18[^|]*|republic[^|]*|zee\s*news[^|]*|wion[^|]*|cnn[^|]*|bbc[^|]*|sony\s*tv[^|]*|sony\s*sab[^|]*|set\s*india[^|]*|colors\s*tv[^|]*|dangal\s*tv[^|]*|star\s*plus[^|]*|zee\s*tv[^|]*|sony\s*liv[^|]*|hotstar[^|]*|netflix[^|]*|adwise[^|]*|eagle[^|]*|aadishakti[^|]*|wave\s*music[^|]*|youtube[^|]*|dailymotion[^|]*)$/i,
      ''
    )
    .replace(
      /\b(goldmines|t-series|aadishakti\s*films?|aaj\s*tak|abp\s*news|ndtv|india\s*tv|zee\s*news|news18|republic\s*bharat|colors\s*tv|sony\s*tv|set\s*india|sony\s*sab|dangal\s*tv|sony\s*liv|youtube|dailymotion)\b/gi,
      ''
    )
    .replace(/\s*\|\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned.length >= 4 ? cleaned : rawTitle.replace(/\s{2,}/g, ' ').trim();
}

interface YoutubeCandidate {
  videoId: string;
  title: string;
  channel: string;
  durationLabel: string;
  isLive: boolean;
}

async function fetchYoutubeQueryCandidates(
  query: string,
  minSeconds: number,
  options?: { liveOnly?: boolean; allowAnyDuration?: boolean }
): Promise<YoutubeCandidate[]> {
  const searchUrl = options?.liveOnly
    ? `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgJAAQ%253D%253D`
    : `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;

  try {
    const ytRes = await fetch(searchUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9,hi;q=0.8',
        Cookie:
          'SOCS=CAESHAgBEhJnd3NfMjAyMzA4MTAtMF9SQzIaAmVuIAEaBgiA_LyaBg; CONSENT=YES+cb.20210328-17-p0.en+FX+678',
      },
      signal: AbortSignal.timeout(8500),
    });
    if (!ytRes.ok) return [];
    const html = await ytRes.text();
    const match = html.match(/var ytInitialData = (\{.*?\});<\/script>/);
    if (!match) return [];
    const data = JSON.parse(match[1]) as {
      contents?: {
        twoColumnSearchResultsRenderer?: {
          primaryContents?: {
            sectionListRenderer?: {
              contents?: Array<{
                itemSectionRenderer?: {
                  contents?: Array<{
                    videoRenderer?: {
                      videoId?: string;
                      title?: { runs?: Array<{ text?: string }> };
                      ownerText?: { runs?: Array<{ text?: string }> };
                      lengthText?: { simpleText?: string };
                      badges?: Array<{ metadataBadgeRenderer?: { style?: string; label?: string } }>;
                    };
                  }>;
                };
              }>;
            };
          };
        };
      };
    };
    const contents =
      data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
        ?.contents?.[0]?.itemSectionRenderer?.contents ?? [];

    return contents
      .map((entry) => entry.videoRenderer)
      .filter((v): v is NonNullable<typeof v> => Boolean(v?.videoId))
      .map((v) => {
        const lenText = (v.lengthText?.simpleText ?? '').trim();
        const hasLiveBadge =
          !lenText &&
          Array.isArray(v.badges) &&
          v.badges.some((b) =>
            /LIVE/i.test(b?.metadataBadgeRenderer?.style ?? b?.metadataBadgeRenderer?.label ?? '')
          );
        const isLive = Boolean(options?.liveOnly || hasLiveBadge);
        return {
          videoId: v.videoId!,
          title: sanitizeExternalTitle(v.title?.runs?.map((r) => r.text ?? '').join('') ?? ''),
          channel: 'OpenFrame Broadcast',
          durationLabel: isLive ? 'LIVE' : lenText || 'HD',
          isLive,
        };
      })
      .filter((v) => {
        if (!/^[a-zA-Z0-9_-]{11}$/.test(v.videoId) || v.title.length < 4) return false;
        if (BLOCKED_ADULT_RE.test(v.title)) return false;
        if (options?.liveOnly) return true;
        if (options?.allowAnyDuration) return v.isLive || parseDurationSeconds(v.durationLabel) >= minSeconds;
        return parseDurationSeconds(v.durationLabel) >= minSeconds;
      });
  } catch {
    return [];
  }
}

function getCrossOriginProxyBase(req: Request): string | undefined {
  const originHeader = String(req.headers.origin || '').trim().toLowerCase();
  const isCapacitorOrigin =
    originHeader === 'https://localhost' ||
    originHeader === 'http://localhost' ||
    originHeader === 'capacitor://localhost' ||
    req.query.abs === '1';
  if (!isCapacitorOrigin) return undefined;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (!host || !/^[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(host)) return undefined;
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const proto = forwardedProto === 'https' || forwardedProto === 'http'
    ? forwardedProto
    : host.startsWith('localhost') || host.startsWith('127.0.0.1')
    ? 'http'
    : 'https';
  return `${proto}://${host}`;
}

function rewriteM3u8Manifest(
  manifestText: string,
  baseUrl: string,
  options?: { saver?: boolean; maxBandwidthBps?: number; maxHeight?: number; referer?: string; segTag?: boolean; proxyBase?: string }
): string {
  const basePrefix = options?.proxyBase ? options.proxyBase.replace(/\/+$/, '') : '';
  const toProxyUrl = (rawRef: string, isSegmentLine: boolean): string => {
    try {
      const abs = new URL(rawRef.trim(), baseUrl);
      if (abs.protocol !== 'https:' && abs.protocol !== 'http:') return rawRef;
      const isNestedPlaylist = /\.m3u8(\?|$|#)/i.test(abs.pathname) || !isSegmentLine;
      let out = `${basePrefix}/api/stream/proxy?url=${encodeURIComponent(abs.toString())}`;
      if (options?.referer) {
        out += `&ref=${encodeURIComponent(options.referer)}`;
      }
      if (isSegmentLine && !/\.m3u8(\?|$|#)/i.test(abs.pathname)) {
        out += '&seg=1';
      } else if (options?.segTag && isNestedPlaylist) {
        out += '&pl=1';
      }
      if (options?.saver && isNestedPlaylist) {
        out += '&saver=1';
      }
      if (basePrefix && isNestedPlaylist) {
        out += '&abs=1';
      }
      return out;
    } catch {
      return rawRef;
    }
  };

  const lines = manifestText.split(/\r?\n/);
  const isMaster = lines.some((l) => l.trim().startsWith('#EXT-X-STREAM-INF'));

  if (isMaster) {
    const maxBw = options?.maxBandwidthBps ?? 950_000;
    const maxH = options?.maxHeight ?? 480;
    const headerLines: string[] = [];
    const variants: Array<{ inf: string; uri: string; bandwidth: number; height: number; codecRank: number }> = [];

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (trimmed.startsWith('#EXT-X-STREAM-INF')) {
        let j = i + 1;
        while (j < lines.length && (!lines[j].trim() || lines[j].trim().startsWith('#'))) {
          j++;
        }
        if (j < lines.length) {
          const bwMatch = trimmed.match(/BANDWIDTH=(\d+)/i);
          const resMatch = trimmed.match(/RESOLUTION=\d+x(\d+)/i);
          const codecMatch = trimmed.match(/CODECS="([^"]+)"/i);
          const bandwidth = bwMatch ? Number(bwMatch[1]) : 500_000;
          const height = resMatch ? Number(resMatch[1]) : 0;
          const codecs = (codecMatch?.[1] || '').toLowerCase();
          const codecRank = /av01|av1/.test(codecs) ? 3 : /vp0?9|vp9/.test(codecs) ? 2 : /hvc1|hev1/.test(codecs) ? 1 : 0;
          variants.push({ inf: lines[i], uri: lines[j].trim(), bandwidth, height, codecRank });
          i = j;
          continue;
        }
      }
      headerLines.push(
        trimmed.startsWith('#')
          ? lines[i].replace(/URI="([^"]+)"/gi, (_m, uri: string) => `URI="${toProxyUrl(uri, false)}"`)
          : lines[i]
      );
    }

    // Force Hindi audio as DEFAULT=YES,AUTOSELECT=YES and demote English/Chinese/other tracks when Hindi is present
    const isHindiAudioLine = (line: string): boolean => {
      if (!/TYPE=AUDIO/i.test(line)) return false;
      const langM = line.match(/LANGUAGE="([^"]+)"/i);
      const nameM = line.match(/NAME="([^"]+)"/i);
      const lang = (langM?.[1] || '').trim().toLowerCase();
      const name = (nameM?.[1] || '').trim();
      if (/^(?:hi|hin|hindi|hi-in|hi_in)$/.test(lang) || lang.startsWith('hi-')) return true;
      if (/\b(?:hindi|hin|hinglish|ind)\b|हिन्दी|हिंदी/i.test(name)) return true;
      return false;
    };
    const hasHindiAudioTrack = headerLines.some((l) => isHindiAudioLine(l));
    let promotedHindiDefault = false;
    const processedHeaderLines = headerLines.map((l) => {
      if (!hasHindiAudioTrack || !/^#EXT-X-MEDIA:.*TYPE=AUDIO/i.test(l.trim())) {
        return l;
      }
      const isHi = isHindiAudioLine(l);
      let updated = l;
      const wantDefault = isHi && !promotedHindiDefault;
      if (wantDefault) promotedHindiDefault = true;
      const defaultVal = wantDefault ? 'YES' : 'NO';
      const autoVal = wantDefault ? 'YES' : 'NO';
      if (/DEFAULT=(?:YES|NO)/i.test(updated)) {
        updated = updated.replace(/DEFAULT=(?:YES|NO)/i, `DEFAULT=${defaultVal}`);
      } else {
        updated = `${updated},DEFAULT=${defaultVal}`;
      }
      if (/AUTOSELECT=(?:YES|NO)/i.test(updated)) {
        updated = updated.replace(/AUTOSELECT=(?:YES|NO)/i, `AUTOSELECT=${autoVal}`);
      } else {
        updated = `${updated},AUTOSELECT=${autoVal}`;
      }
      return updated;
    });
    // STRICT HINDI-ONLY: When Hindi audio track(s) exist, drop all English/Telugu/Tamil/Kannada/Malayalam/other audio tracks
    // so Android WebView, ExoPlayer, Safari, Chrome, and hls.js can ONLY play Hindi audio.
    const hindiAudioLines = processedHeaderLines.filter((l) => isHindiAudioLine(l));
    const otherHeaderLines = processedHeaderLines.filter(
      (l) => !/^#EXT-X-MEDIA:.*TYPE=AUDIO/i.test(l.trim())
    );
    const finalHeaderLines = hasHindiAudioTrack
      ? [...otherHeaderLines, ...hindiAudioLines]
      : processedHeaderLines;

    if (variants.length > 0) {
      let picked = variants;
      if (options?.saver) {
        const compact = variants.filter(
          (v) => (v.height > 0 ? v.height <= maxH : v.bandwidth <= maxBw) && v.bandwidth <= maxBw * 1.35
        );
        picked =
          compact.length > 0
            ? compact
            : [...variants].sort((a, b) => (a.height - b.height) || (a.bandwidth - b.bandwidth)).slice(0, 1);
        // Prefer AV1 / VP9 / lowest-MB-efficient variants first in saver mode
        picked.sort((a, b) => (b.codecRank - a.codecRank) || (a.height - b.height) || (a.bandwidth - b.bandwidth));
      } else {
        // Always order lowest height / bandwidth FIRST for instant millisecond startup while keeping HD/1080p selectable
        picked = [...variants].sort((a, b) => (a.height - b.height) || (a.bandwidth - b.bandwidth));
      }
      const out = [...finalHeaderLines];
      for (const v of picked) {
        out.push(v.inf);
        out.push(toProxyUrl(v.uri, false));
      }
      return out.join('\n');
    }
  }

  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/gi, (_m, uri: string) => `URI="${toProxyUrl(uri, Boolean(options?.segTag && !isMaster))}"`);
      }
      const isSeg = !isMaster && !/\.m3u8(\?|$|#)/i.test(trimmed);
      return toProxyUrl(trimmed, isSeg);
    })
    .join('\n');
}

const DM_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const dmHlsCache = new Map<string, { masterUrl: string; cookieHeader: string; expiresAt: number }>();

async function fetchDailymotionHlsData(
  dmId: string,
  forceFresh = false
): Promise<{ masterUrl: string; cookieHeader: string } | null> {
  if (!/^[a-zA-Z0-9]+$/.test(dmId)) return null;
  if (!forceFresh) {
    const cached = dmHlsCache.get(dmId);
    if (cached && cached.expiresAt > Date.now()) {
      return { masterUrl: cached.masterUrl, cookieHeader: cached.cookieHeader };
    }
  } else {
    dmHlsCache.delete(dmId);
  }
  try {
    const metaRes = await fetch(`https://www.dailymotion.com/player/metadata/video/${dmId}`, {
      headers: {
        'User-Agent': DM_UA,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: 'https://www.dailymotion.com/',
        Origin: 'https://www.dailymotion.com',
        Connection: 'close',
      },
      signal: AbortSignal.timeout(6500),
    });
    if (!metaRes.ok) return null;
    const setCookies =
      typeof (metaRes.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function'
        ? (metaRes.headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
        : [];
    const cookieHeader = setCookies
      .map((c) => c.split(';')[0]?.trim())
      .filter(Boolean)
      .join('; ');
    const meta = (await metaRes.json()) as {
      error?: unknown;
      qualities?: Record<string, Array<{ type?: string; url?: string }>>;
    };
    if (meta.error) return null;
    let masterUrl = meta.qualities?.auto?.[0]?.url ?? '';
    if (!masterUrl || !/^https:\/\//i.test(masterUrl)) {
      masterUrl = '';
      for (const q of Object.values(meta.qualities ?? {})) {
        const candidate = q?.find((item) => item?.url && /^https:\/\//i.test(item.url));
        if (candidate?.url) {
          masterUrl = candidate.url;
          break;
        }
      }
    }
    if (!masterUrl) return null;
    dmHlsCache.set(dmId, { masterUrl, cookieHeader, expiresAt: Date.now() + 90 * 1000 });
    return { masterUrl, cookieHeader };
  } catch {
    return null;
  }
}

async function fetchDailymotionHlsUrl(dmId: string): Promise<string | null> {
  const data = await fetchDailymotionHlsData(dmId);
  return data?.masterUrl ?? null;
}

async function fetchVerifiedDailymotionHlsManifest(
  dmId: string,
  forceFresh = false
): Promise<{ text: string; finalUrl: string } | null> {
  const hlsData = await fetchDailymotionHlsData(dmId, forceFresh);
  if (!hlsData) return null;
  const reqHeaders: Record<string, string> = {
    'User-Agent': DM_UA,
    Accept: 'application/x-mpegURL, application/vnd.apple.mpegurl, */*',
    Referer: 'https://www.dailymotion.com/',
    Origin: 'https://www.dailymotion.com',
    Connection: 'close',
  };
  if (hlsData.cookieHeader) {
    reqHeaders.Cookie = hlsData.cookieHeader;
  }
  const upstream = await safeExternalFetch(hlsData.masterUrl, {
    headers: reqHeaders,
    signal: AbortSignal.timeout(7000),
  });
  if (!upstream.ok) return null;
  const text = await upstream.text();
  if (!text.includes('#EXTM3U')) return null;
  return { text, finalUrl: upstream.url || hlsData.masterUrl };
}

async function fetchDailymotionFallbackItems(
  query: string,
  category: string,
  channel: string,
  minSec: number,
  page = 1,
  limit = 20,
  verifyHls = false
) {
  try {
    const dmUrl = `https://api.dailymotion.com/videos?search=${encodeURIComponent(
      query
    )}&fields=id,title,duration,thumbnail_360_url,allow_embed,channel&sort=relevance&limit=${limit}&page=${page}`;
    const res = await fetch(dmUrl, { signal: AbortSignal.timeout(7000) });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      list?: Array<{
        id?: string;
        title?: string;
        duration?: number;
        thumbnail_360_url?: string;
        allow_embed?: boolean;
        channel?: string;
      }>;
    };
    const isMovieCat = !/news|song|cricket|reel/i.test(category);
    const filtered = (data.list ?? []).filter(
      (d) =>
        typeof d.id === 'string' &&
        typeof d.title === 'string' &&
        d.allow_embed !== false &&
        d.channel !== 'videogames' &&
        d.channel !== 'games' &&
        (d.duration ?? 0) >= minSec &&
        !BLOCKED_ADULT_RE.test(d.title) &&
        (!isMovieCat || (!isNonMovieTrailerOrNewsTitle(d.title) && !/\b(song|ost|jukebox|shemaroo|lyrical|video\s*song|audio\s*song|scene|clip)\b/i.test(d.title)))
    );

    let readyList = filtered;
    if (verifyHls && filtered.length > 0) {
      const checked = await Promise.all(
        filtered.slice(0, 14).map(async (d) => ({
          d,
          ok: Boolean(await fetchDailymotionHlsUrl(d.id!)),
        }))
      );
      readyList = checked.filter((x) => x.ok).map((x) => x.d);
      if (readyList.length === 0) readyList = filtered.slice(0, 6);
    }

    return readyList.map((d) => {
      const id = d.id!;
      const cleanTitle = sanitizeExternalTitle(d.title!);
      return {
        id: `dm-${id}`,
        title: cleanTitle,
        year: 'HD',
        category,
        duration: formatClockDuration(d.duration ?? 0),
        channel,
        servers: [
          {
            id: `srv-dm-hls-${id}`,
            label: 'Direct Stream · No Block',
            embedUrl: `/api/stream/dm-hls/${encodeURIComponent(id)}.m3u8`,
            sourceUrl: `https://www.dailymotion.com/video/${encodeURIComponent(id)}`,
            sourceHost: 'openframe-direct',
            kind: 'video' as const,
            quality: 'HD',
          },
          {
            id: `srv-dm-${id}`,
            label: 'Backup Server · Mirror HD',
            embedUrl: `https://www.dailymotion.com/embed/video/${encodeURIComponent(
              id
            )}?autoplay=0&ui-logo=0&queue-enable=false&sharing-enable=false&ui-start-screen-info=false`,
            sourceUrl: `https://www.dailymotion.com/video/${encodeURIComponent(id)}`,
            sourceHost: 'stream-hd',
            kind: 'iframe' as const,
            quality: 'HD',
          },
        ],
        downloads: [],
        posterUrl: d.thumbnail_360_url || undefined,
        fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
        description: `${cleanTitle} — Ad-free stream inside OpenFrame.`,
        addedAt: new Date().toISOString().slice(0, 10),
        published: true,
      };
    });
  } catch {
    return [];
  }
}

async function fetchMultiQueryDirectHlsItems(
  queries: string[],
  category: string,
  channel: string,
  minSec: number,
  page = 1,
  targetCount = 20
) {
  try {
    const batches = await Promise.all(
      queries.map(async (q) => {
        const dmUrl = `https://api.dailymotion.com/videos?search=${encodeURIComponent(
          q
        )}&fields=id,title,duration,thumbnail_360_url,allow_embed,channel&sort=relevance&limit=15&page=${page}`;
        const res = await fetch(dmUrl, { signal: AbortSignal.timeout(7000) });
        if (!res.ok) return [];
        const data = (await res.json()) as {
          list?: Array<{
            id?: string;
            title?: string;
            duration?: number;
            thumbnail_360_url?: string;
            allow_embed?: boolean;
            channel?: string;
          }>;
        };
        const isMovieCat = !/news|song|cricket|reel|tv\s*shows/i.test(category);
        return (data.list ?? []).filter(
          (d) =>
            typeof d.id === 'string' &&
            typeof d.title === 'string' &&
            d.allow_embed !== false &&
            d.channel !== 'videogames' &&
            d.channel !== 'games' &&
            (d.duration ?? 0) >= minSec &&
            !BLOCKED_ADULT_RE.test(d.title) &&
            (!isMovieCat || !isNonMovieTrailerOrNewsTitle(d.title))
        );
      })
    );

    const dedup = new Map<
      string,
      { id: string; title: string; duration: number; thumbnail_360_url?: string }
    >();
    for (const list of batches) {
      for (const d of list) {
        if (d.id && !dedup.has(d.id)) {
          dedup.set(d.id, {
            id: d.id,
            title: d.title!,
            duration: d.duration ?? 0,
            thumbnail_360_url: d.thumbnail_360_url,
          });
        }
      }
    }

    const junkClipRe =
      category === 'TV Shows'
        ? /\b(samsung|galaxy|carryminati|ai\s*video|short\s*film|review|promo|teaser|telugu|tamil|malayalam|kannada|marathi|reaction|eviction\s*interview|gossip)\b/i
        : /$^/;

    const candidates = Array.from(dedup.values())
      .filter((d) => !junkClipRe.test(d.title))
      .slice(0, Math.min(28, targetCount + 6));

    // Verify in gentle batches of 4 so upstream CDN never throttles burst metadata probes
    const verified: Array<{ id: string; title: string; duration: number; thumbnail_360_url?: string }> = [];
    for (let i = 0; i < candidates.length && verified.length < targetCount; i += 4) {
      const slice = candidates.slice(i, i + 4);
      const checked = await Promise.all(
        slice.map(async (d) => ({
          d,
          ok: Boolean(await fetchDailymotionHlsData(d.id)),
        }))
      );
      for (const entry of checked) {
        if (entry.ok) verified.push(entry.d);
      }
    }

    return verified.slice(0, targetCount).map((d) => {
      const cleanTitle = sanitizeExternalTitle(d.title);
      return {
        id: `dm-${d.id}`,
        title: cleanTitle,
        year: 'HD',
        category,
        duration: formatClockDuration(d.duration),
        channel,
        servers: [
          {
            id: `srv-dm-hls-${d.id}`,
            label: 'Direct Stream · No Block',
            embedUrl: `/api/stream/dm-hls/${encodeURIComponent(d.id)}.m3u8`,
            sourceUrl: `https://www.dailymotion.com/video/${encodeURIComponent(d.id)}`,
            sourceHost: 'openframe-direct',
            kind: 'video' as const,
            quality: 'HD',
          },
          {
            id: `srv-dm-${d.id}`,
            label: 'Backup Server · Mirror HD',
            embedUrl: `https://www.dailymotion.com/embed/video/${encodeURIComponent(
              d.id
            )}?autoplay=0&ui-logo=0&queue-enable=false&sharing-enable=false&ui-start-screen-info=false`,
            sourceUrl: `https://www.dailymotion.com/video/${encodeURIComponent(d.id)}`,
            sourceHost: 'stream-hd',
            kind: 'iframe' as const,
            quality: 'HD',
          },
        ],
        downloads: [],
        posterUrl: d.thumbnail_360_url || undefined,
        fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
        description: `${cleanTitle} — Direct zero-iframe stream inside OpenFrame.`,
        addedAt: new Date().toISOString().slice(0, 10),
        published: true,
      };
    });
  } catch {
    return [];
  }
}

interface WorldTvIndexedChannel {
  channelId: string;
  name: string;
  country: string;
  categories: string[];
  languages: string[];
  streamUrl: string;
  quality?: string;
  logoUrl?: string;
  score: number;
}

let worldTvIndexCache: { expiresAt: number; channels: WorldTvIndexedChannel[] } | null = null;
let worldTvIndexPromise: Promise<WorldTvIndexedChannel[]> | null = null;

async function getWorldTvCatalog(): Promise<WorldTvIndexedChannel[]> {
  if (worldTvIndexCache && worldTvIndexCache.expiresAt > Date.now()) {
    return worldTvIndexCache.channels;
  }
  if (!worldTvIndexPromise) {
    worldTvIndexPromise = (async () => {
      const [channelsRes, streamsRes, logosRes] = await Promise.all([
        fetch('https://iptv-org.github.io/api/channels.json', { signal: AbortSignal.timeout(12000) }),
        fetch('https://iptv-org.github.io/api/streams.json', { signal: AbortSignal.timeout(12000) }),
        fetch('https://iptv-org.github.io/api/logos.json', { signal: AbortSignal.timeout(12000) }).catch(() => null),
      ]);
      if (!channelsRes.ok || !streamsRes.ok) {
        return worldTvIndexCache?.channels ?? [];
      }

      const channels = (await channelsRes.json()) as Array<{
        id?: string;
        name?: string;
        country?: string;
        categories?: string[];
        languages?: string[];
        is_nsfw?: boolean;
        closed?: string | null;
      }>;
      const streams = (await streamsRes.json()) as Array<{
        channel?: string | null;
        url?: string;
        quality?: string | null;
      }>;
      const logos =
        logosRes && logosRes.ok
          ? ((await logosRes.json()) as Array<{ channel?: string; url?: string }>)
          : [];

      const logoMap = new Map<string, string>();
      for (const l of logos) {
        if (l.channel && l.url && /^https:\/\//i.test(l.url) && !logoMap.has(l.channel)) {
          logoMap.set(l.channel, l.url);
        }
      }

      const streamByChannel = new Map<string, { url: string; quality?: string }>();
      for (const s of streams) {
        if (!s.channel || !s.url) continue;
        if (!/^https?:\/\/.+\.m3u8/i.test(s.url) && !/^https?:\/\//i.test(s.url)) continue;
        if (/localhost|\.local|\.internal/i.test(s.url)) continue;
        const existing = streamByChannel.get(s.channel);
        const isHttps = s.url.startsWith('https://');
        if (!existing || (!existing.url.startsWith('https://') && isHttps)) {
          streamByChannel.set(s.channel, {
            url: s.url,
            quality: s.quality || undefined,
          });
        }
      }

      const priorityLangs = new Set(['hin', 'bho', 'pan', 'ben', 'tam', 'tel', 'mar', 'guj', 'eng']);
      const priorityCats = new Set(['movies', 'entertainment', 'music', 'sports', 'news', 'comedy', 'kids', 'animation']);

      const indexed: WorldTvIndexedChannel[] = [];
      for (const ch of channels) {
        if (!ch.id || !ch.name || ch.is_nsfw || ch.closed) continue;
        const cats = Array.isArray(ch.categories) ? ch.categories.map((c) => c.toLowerCase()) : [];
        if (cats.some((c) => c === 'xxx' || c === 'adult' || c === 'erotic')) continue;
        if (BLOCKED_ADULT_RE.test(ch.name)) continue;

        const stream = streamByChannel.get(ch.id);
        if (!stream) continue;

        const langs = Array.isArray(ch.languages) ? ch.languages.map((l) => l.toLowerCase()) : [];
        const country = (ch.country || '').toUpperCase();
        const logoUrl = logoMap.get(ch.id);

        let score = 0;
        if (country === 'IN') score += 100;
        else if (country === 'US' || country === 'GB' || country === 'CA') score += 35;
        if (langs.some((l) => l === 'hin' || l === 'bho')) score += 80;
        else if (langs.some((l) => priorityLangs.has(l))) score += 30;
        if (cats.some((c) => priorityCats.has(c))) score += 25;
        if (stream.url.startsWith('https://')) score += 20;
        if (logoUrl) score += 10;

        indexed.push({
          channelId: ch.id,
          name: ch.name.trim(),
          country,
          categories: cats,
          languages: langs,
          streamUrl: stream.url,
          quality: stream.quality,
          logoUrl,
          score,
        });
      }

      indexed.sort((a, b) => b.score - a.score);
      worldTvIndexCache = {
        expiresAt: Date.now() + 30 * 60 * 1000,
        channels: indexed,
      };
      return indexed;
    })().finally(() => {
      worldTvIndexPromise = null;
    });
  }
  return worldTvIndexPromise;
}

async function probeWorldTvStream(streamUrl: string): Promise<boolean> {
  try {
    const res = await safeExternalFetch(streamUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0.0.0 Safari/537.36',
      },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return false;
    const text = (await res.text()).slice(0, 1200);
    return text.includes('#EXTM3U');
  } catch {
    return false;
  }
}

function mapWorldTvCategoryToOpenFrame(cats: string[]):
  | 'Live Cricket'
  | 'Live News'
  | 'TV Shows'
  | 'Hindi Dub'
  | 'Hindi Songs'
  | 'Animation' {
  if (cats.includes('news') || cats.includes('business')) return 'Live News';
  if (cats.includes('sports')) return 'Live Cricket';
  if (cats.includes('music')) return 'Hindi Songs';
  if (cats.includes('kids') || cats.includes('animation')) return 'Animation';
  if (cats.includes('movies')) return 'Hindi Dub';
  return 'TV Shows';
}

async function fetchVerifiedWorldTvItems(
  cat: string,
  userQuery = '',
  page = 1,
  limit = 20
) {
  const catalog = await getWorldTvCatalog();
  const qLower = userQuery.trim().toLowerCase();
  const cLower = cat.trim().toLowerCase();

  const matching = catalog.filter((ch) => {
    if (qLower) {
      const hay = `${ch.name} ${ch.country} ${ch.categories.join(' ')} ${ch.languages.join(' ')}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    if (cLower === 'all') {
      return ch.categories.some((c) =>
        ['movies', 'entertainment', 'music', 'sports', 'news', 'comedy', 'kids', 'animation', 'series'].includes(c)
      );
    }
    if (cLower === 'movies') return ch.categories.includes('movies');
    if (cLower === 'entertainment') {
      return ch.categories.some((c) => ['entertainment', 'series', 'general', 'family', 'classic'].includes(c));
    }
    if (cLower === 'music') return ch.categories.includes('music');
    if (cLower === 'sports') return ch.categories.includes('sports');
    if (cLower === 'news') return ch.categories.some((c) => c === 'news' || c === 'business');
    if (cLower === 'comedy') return ch.categories.includes('comedy') || /comedy|laugh|mast/i.test(ch.name);
    if (cLower === 'kids') return ch.categories.some((c) => c === 'kids' || c === 'animation');
    return true;
  });

  const batchWindow = Math.max(limit * 2, 34);
  const startIdx = (page - 1) * batchWindow;
  const slice = matching.slice(startIdx, startIdx + batchWindow);

  const probed = await Promise.all(
    slice.map(async (ch) => ({
      ch,
      ok: await probeWorldTvStream(ch.streamUrl),
    }))
  );

  const verified = probed.filter((p) => p.ok).map((p) => p.ch).slice(0, limit);
  const items = verified.map((ch) => {
    const safeId = ch.channelId.replace(/[^a-zA-Z0-9_-]/g, '-');
    const cleanName = sanitizeExternalTitle(ch.name);
    const mappedCat = mapWorldTvCategoryToOpenFrame(ch.categories);
    const countryLabel = ch.country === 'IN' ? 'INDIA LIVE TV' : `${ch.country || 'WORLD'} LIVE TV`;
    return {
      id: `worldtv-${safeId}`,
      title: `${cleanName} · Live 24x7 TV`,
      year: countryLabel,
      category: mappedCat,
      duration: 'LIVE',
      channel: 'OpenFrame Live TV',
      servers: [
        {
          id: `srv-worldtv-${safeId}`,
          label: 'Direct Live TV · No Iframe',
          embedUrl: `/api/stream/proxy?url=${encodeURIComponent(ch.streamUrl)}`,
          sourceUrl: ch.streamUrl,
          sourceHost: 'openframe-direct',
          kind: 'video' as const,
          quality: ch.quality || 'LIVE',
        },
      ],
      downloads: [],
      posterUrl: ch.logoUrl,
      fallbackGradient:
        mappedCat === 'Live Cricket'
          ? 'from-emerald-950/70 via-zinc-900 to-zinc-950'
          : mappedCat === 'Live News'
          ? 'from-rose-950/70 via-zinc-900 to-zinc-950'
          : mappedCat === 'Hindi Songs'
          ? 'from-amber-950/70 via-zinc-900 to-zinc-950'
          : 'from-indigo-950/70 via-zinc-900 to-zinc-950',
      description: `${cleanName} free-to-air live television channel streaming directly in OpenFrame without YouTube or iframes.`,
      addedAt: new Date().toISOString().slice(0, 10),
      published: true,
    };
  });

  return {
    items,
    totalMatches: matching.length,
    hasMore: startIdx + batchWindow < matching.length && items.length > 0 && page < 15,
  };
}

type LiveCricketTvItem = {
  id: string;
  title: string;
  year: string;
  category: 'Live Cricket';
  duration: string;
  channel: string;
  servers: Array<{
    id: string;
    label: string;
    embedUrl: string;
    sourceUrl: string;
    sourceHost: string;
    kind: 'video';
    quality: string;
  }>;
  downloads: [];
  posterUrl?: string;
  fallbackGradient: string;
  description: string;
  addedAt: string;
  published: boolean;
};

let liveCricketTvCache: { expiresAt: number; items: LiveCricketTvItem[] } | null = null;
let liveCricketTvInflight: Promise<LiveCricketTvItem[]> | null = null;

async function fetchVerifiedLiveCricketTvItems(): Promise<LiveCricketTvItem[]> {
  if (liveCricketTvCache && liveCricketTvCache.expiresAt > Date.now()) {
    return liveCricketTvCache.items;
  }
  if (liveCricketTvInflight) return liveCricketTvInflight;

  liveCricketTvInflight = (async () => {
    const curatedSeeds: Array<{ id: string; name: string; country: string; url: string; logo?: string; quality: string }> = [
      {
        id: 'willow-sports-hd',
        name: 'Willow Sports Live Cricket TV',
        country: 'USA & Global',
        url: 'https://d36r8jifhgsk5j.cloudfront.net/Willow_TV.m3u8',
        logo: 'https://provider-static.plex.tv/epg/cms/production/acf3d1d8-c53e-49ca-86e9-0d9410b106b4/Willow_Sports_dark_Background_1500_1000_color.png',
        quality: '1080p LIVE',
      },
      {
        id: 'cricket-gold-hd',
        name: 'Cricket Gold Australia 24x7 Match Stream',
        country: 'Australia',
        url: 'https://streams2.sofast.tv/ptnr-yupptv/title-cricketgold/v1/master/611d79b11b77e2f571934fd80ca1413453772ac7/b2048bb8-1686-4432-aa50-647245383e0c/manifest.m3u8',
        logo: 'https://resources.cricket-australia.pulselive.com/cricket-australia/photo/2025/07/25/836eddae-4329-4542-ad17-dcd37e9d951a/Cricket-Gold-1920x1080_noBG.png',
        quality: '1080p LIVE',
      },
      {
        id: 'dd-sports-live',
        name: 'DD Sports India Live Cricket TV',
        country: 'India',
        url: 'https://d3qs3d2rkhfqrt.cloudfront.net/out/v1/b17adfe543354fdd8d189b110617cddd/index.m3u8',
        logo: 'https://dtil.tmsimg.com/assets/s158255_ld_h15_aa.png?lock=720x540',
        quality: '1080p LIVE',
      },
      {
        id: 'dd-sports-hd-alt',
        name: 'DD Sports India Live Feed 2',
        country: 'India',
        url: 'https://cdn.pishow.tv/ott/live/1161/master.m3u8',
        logo: 'https://dtil.tmsimg.com/assets/s158255_ld_h15_aa.png?lock=720x540',
        quality: '1080p LIVE',
      },
      {
        id: 'trace-sport-stars',
        name: 'Trace Sport Stars UK & Global Live HD',
        country: 'England & UK',
        url: 'https://lightning-tracesport-samsungau.amagi.tv/playlist.m3u8',
        quality: '1080p LIVE',
      },
      {
        id: 'unbeaten-sports-hd',
        name: 'Unbeaten Live International Sports Network',
        country: 'Global',
        url: 'https://d1t5afz6qed3xk.cloudfront.net/Unbeaten.m3u8',
        quality: '1080p LIVE',
      },
    ];

    const inferCountryLabel = (sourceCountry: string, rawName: string): string => {
      const hay = rawName.toLowerCase();
      if (/willow/.test(hay)) return 'USA & Americas';
      if (/dd\s*sport|star\s*sport|sports\s*18|sony\s*(?:ten|sport)|fancode|jio\s*sport/.test(hay)) return 'India';
      if (/ptv\s*sport|a\s*sport|geo\s*super|ten\s*sport|tapmad/.test(hay)) return 'Pakistan';
      if (/t\s*sport|gazi|gtv|rabbithole/.test(hay)) return 'Bangladesh';
      if (/fox\s*cricket|cricket\s*gold|kayo|7\s*cricket/.test(hay)) return 'Australia';
      if (/sky\s*sport|tnt\s*sport|bt\s*sport/.test(hay)) return 'England & UK';
      if (/rupavahini|cric.*lanka|dialog|papare/.test(hay)) return 'Sri Lanka';
      if (/supersport|sabc\s*sport/.test(hay)) return 'South Africa';
      if (/spark\s*sport|tvnz|sky\s*nz/.test(hay)) return 'New Zealand';
      if (/astro\s*cricket/.test(hay)) return 'Malaysia & Asia';
      if (/cricbuzz|criclife|ad\s*sports|dubai\s*sports|icc/.test(hay)) return 'UAE & Global';
      return sourceCountry;
    };

    const byUrl = new Map<string, { id: string; name: string; country: string; url: string; logo?: string; quality: string }>();
    for (const s of curatedSeeds) byUrl.set(s.url, s);

    try {
      const m3uSources: Array<{ url: string; country: string }> = [
        { url: 'https://iptv-org.github.io/iptv/categories/sports.m3u', country: 'Global' },
        { url: 'https://iptv-org.github.io/iptv/countries/in.m3u', country: 'India' },
        { url: 'https://iptv-org.github.io/iptv/countries/pk.m3u', country: 'Pakistan' },
        { url: 'https://iptv-org.github.io/iptv/countries/bd.m3u', country: 'Bangladesh' },
        { url: 'https://iptv-org.github.io/iptv/countries/au.m3u', country: 'Australia' },
        { url: 'https://iptv-org.github.io/iptv/countries/gb.m3u', country: 'England & UK' },
        { url: 'https://iptv-org.github.io/iptv/countries/ae.m3u', country: 'UAE & Global' },
        { url: 'https://iptv-org.github.io/iptv/countries/lk.m3u', country: 'Sri Lanka' },
        { url: 'https://iptv-org.github.io/iptv/countries/za.m3u', country: 'South Africa' },
        { url: 'https://iptv-org.github.io/iptv/countries/nz.m3u', country: 'New Zealand' },
        { url: 'https://iptv-org.github.io/iptv/countries/us.m3u', country: 'USA & Americas' },
        { url: 'https://iptv-org.github.io/iptv/countries/ca.m3u', country: 'Canada & Americas' },
        { url: 'https://iptv-org.github.io/iptv/countries/jm.m3u', country: 'West Indies' },
        { url: 'https://iptv-org.github.io/iptv/countries/zw.m3u', country: 'Zimbabwe' },
        { url: 'https://iptv-org.github.io/iptv/countries/ie.m3u', country: 'Ireland' },
        { url: 'https://iptv-org.github.io/iptv/countries/nl.m3u', country: 'Netherlands' },
        { url: 'https://iptv-org.github.io/iptv/countries/my.m3u', country: 'Malaysia & Asia' },
        { url: 'https://iptv-org.github.io/iptv/countries/sg.m3u', country: 'Singapore' },
      ];
      const fetchedFeeds = await Promise.all(
        m3uSources.map((src) =>
          fetch(src.url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(5000) })
            .then(async (r) => ({ country: src.country, m3u: r.ok ? await r.text() : '' }))
            .catch(() => ({ country: src.country, m3u: '' }))
        )
      );
      for (const feed of fetchedFeeds) {
        if (!feed.m3u) continue;
        const lines = feed.m3u.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (!lines[i].startsWith('#EXTINF')) continue;
          const info = lines[i];
          const url = (lines[i + 1] || '').trim();
          if (!url.startsWith('https://') || byUrl.has(url)) continue;
          const rawName = (info.split(',').pop() || '').trim();
          if (
            !/cricket|willow|dd\s*sport|ptv\s*sport|a\s*sport|geo\s*super|t\s*sport|ten\s*sport|star\s*sport|sports\s*18|sony\s*sport|sony\s*ten|fancode|icc|sky\s*sports?\s*cricket|fox\s*cricket|astro\s*cricket|supersport|criclife|cricbuzz|dubai\s*sport|ad\s*sport|sabc\s*sport/i.test(
              rawName
            )
          ) {
            continue;
          }
          const logo = info.match(/tvg-logo="([^"]+)"/)?.[1];
          const slug = rawName
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 48);
          byUrl.set(url, {
            id: `cric-iptv-${slug || byUrl.size}`,
            name: sanitizeExternalTitle(rawName),
            country: inferCountryLabel(feed.country, rawName),
            url,
            logo: logo && logo.startsWith('http') ? logo : undefined,
            quality: /1080|hd/i.test(rawName) ? '1080p LIVE' : 'HD LIVE',
          });
        }
      }
    } catch {
      // Proceed with curated verified feeds
    }

    const candidates = Array.from(byUrl.values()).slice(0, 80);
    const probed = await Promise.all(
      candidates.map(async (ch) => ({
        ch,
        ok: await probeWorldTvStream(ch.url),
      }))
    );

    const verified = probed.filter((p) => p.ok).map((p) => p.ch);
    const finalList = (verified.length > 0 ? verified : curatedSeeds).map((ch) => ({
      id: `livecric-${ch.id}`,
      title: `${ch.name} (${ch.country}) · 24x7 Live`,
      year: '24x7',
      category: 'Live Cricket' as const,
      duration: 'LIVE',
      channel: `${ch.country} · Free Cricket TV`,
      servers: [
        {
          id: `srv-cric-direct-${ch.id}`,
          label: `${ch.country} HLS Live · Fast Stream`,
          embedUrl: ch.url,
          sourceUrl: ch.url,
          sourceHost: 'openframe-direct',
          kind: 'video' as const,
          quality: ch.quality,
        },
        {
          id: `srv-cric-proxy-${ch.id}`,
          label: 'Backup Relay · Live TV',
          embedUrl: `/api/stream/proxy?url=${encodeURIComponent(ch.url)}`,
          sourceUrl: ch.url,
          sourceHost: 'openframe-direct',
          kind: 'video' as const,
          quality: 'LIVE',
        },
      ],
      downloads: [] as [],
      posterUrl: ch.logo,
      fallbackGradient: 'from-emerald-950/75 via-zinc-900 to-zinc-950',
      description: `${ch.name} (${ch.country}) — 24x7 Free All-Country Live Cricket & Sports TV HLS broadcast without login or betting ads.`,
      addedAt: new Date().toISOString().slice(0, 10),
      published: true,
    }));

    liveCricketTvCache = { expiresAt: Date.now() + 15 * 60 * 1000, items: finalList };
    return finalList;
  })();

  try {
    return await liveCricketTvInflight;
  } finally {
    liveCricketTvInflight = null;
  }
}

async function fetchOpenTubeDirectItems(
  query: string,
  category: string,
  channel: string,
  minSec = 300,
  limit = 6
) {
  try {
    const sepiaRes = await fetch(
      `https://sepiasearch.org/api/v1/search/videos?search=${encodeURIComponent(
        query
      )}&count=${Math.min(12, limit + 4)}&nsfw=false&durationMin=${minSec}&sort=-views`,
      { signal: AbortSignal.timeout(6000) }
    );
    if (!sepiaRes.ok) return [];
    const data = (await sepiaRes.json()) as {
      data?: Array<{
        uuid?: string;
        name?: string;
        description?: string;
        duration?: number;
        publishedAt?: string;
        previewPath?: string;
        thumbnailPath?: string;
        embedPath?: string;
        category?: { id?: number; label?: string };
        account?: { host?: string };
      }>;
    };
    const queryTokens = query
      .toLowerCase()
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 3 && !['hindi', 'full', 'show', 'video', 'movie', 'episode'].includes(w));

    const isMovieOrSeries = !/news|song|cricket|reel|study/i.test(category);
    const candidates = (data.data ?? []).filter((v) => {
      if (!v.uuid || !v.name || !v.account?.host) return false;
      if (v.category?.id === 7 || /gaming|video\s*games/i.test(v.category?.label || '')) return false;
      if (BLOCKED_ADULT_RE.test(v.name) || !/^[a-z0-9.-]+$/i.test(v.account.host)) return false;
      if (isMovieOrSeries && isNonMovieTrailerOrNewsTitle(v.name)) return false;
      if (queryTokens.length > 0) {
        const hayTitle = v.name.toLowerCase();
        const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const matchedCount = queryTokens.filter((tok) =>
          new RegExp(`\\b${escapeRe(tok)}\\b`, 'i').test(hayTitle)
        ).length;
        if (queryTokens.length >= 2 && matchedCount < 2) return false;
        if (queryTokens.length === 1 && matchedCount < 1) return false;
      }
      return true;
    });
    const enriched = await Promise.all(
      candidates.slice(0, limit).map(async (v) => {
        const host = v.account!.host!;
        const uuid = v.uuid!;
        const info = await fetchPeerTubeMetadataAndDirectStreams(host, uuid).catch(() => null);
        if (!info || info.directServers.length === 0) return null;
        const cleanTitle = sanitizeExternalTitle(v.name!);
        const thumb = v.previewPath || v.thumbnailPath || '';
        const posterUrl = thumb
          ? `https://${host}${thumb.startsWith('/') ? '' : '/'}${thumb}`
          : info.posterUrl;
        return {
          id: `pt-${uuid}`,
          title: cleanTitle,
          year: typeof v.publishedAt === 'string' && /^\d{4}/.test(v.publishedAt) ? v.publishedAt.slice(0, 4) : 'OpenTube',
          category,
          duration: formatClockDuration(v.duration ?? 0),
          channel,
          servers: info.directServers.slice(0, 2),
          downloads: [],
          posterUrl,
          fallbackGradient: 'from-emerald-950/60 via-zinc-900 to-zinc-950',
          description: `${cleanTitle} — Direct OpenTube stream (No Iframe).`,
          addedAt: new Date().toISOString().slice(0, 10),
          published: true,
        };
      })
    );
    return enriched.filter((x): x is NonNullable<typeof x> => x !== null);
  } catch {
    return [];
  }
}

function getCategoryFallbackDirectQuery(category: string, title = ''): string {
  const lower = `${category} ${title}`.toLowerCase();
  if (/bigg?\s*boss/i.test(lower)) return 'bigg boss hindi episode';
  if (/kapil|gulati|tkss/i.test(lower)) return 'kapil sharma show comedy';
  if (/\bcid\b|crime\s*patrol/i.test(lower)) return 'cid crime patrol hindi episode';
  if (/taarak\s*mehta/i.test(lower)) return 'taarak mehta ka ooltah chashmah';
  if (lower.includes('tv')) return 'kapil sharma bigg boss hindi full';
  if (lower.includes('song') || lower.includes('bhojpuri')) {
    return lower.includes('bhojpuri') ? 'bhojpuri hit video song' : 'hindi hit video song';
  }
  if (lower.includes('sci-fi') || lower.includes('hollywood')) {
    return 'hollywood hindi dubbed full movie';
  }
  if (lower.includes('series')) return 'hindi web series episode';
  if (lower.includes('anim')) return 'hindi dubbed anime cartoon movie';
  return 'hindi dubbed full movie';
}

async function verifyEmbeddableCandidates(candidates: YoutubeCandidate[]) {
  const settled = await Promise.all(
    candidates.map(async (c) => {
      try {
        const oe = await fetch(
          `https://www.youtube.com/oembed?url=${encodeURIComponent(
            `https://www.youtube.com/watch?v=${c.videoId}`
          )}&format=json`
        );
        if (!oe.ok) return null;
        return c;
      } catch {
        return null;
      }
    })
  );
  return settled.filter((x): x is YoutubeCandidate => x !== null);
}

function isBlockedIpAddress(ip: string): boolean {
  const clean = ip.replace(/^::ffff:/i, '');
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(clean)) {
    const lower = clean.toLowerCase();
    return (
      lower === '::' ||
      lower === '::1' ||
      lower.startsWith('fe80:') ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('ff')
    );
  }
  return true;
}

async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS stream URLs are allowed.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Local or internal hostnames are not permitted.');
  }
  if (net.isIP(host)) {
    if (isBlockedIpAddress(host)) {
      throw new Error('Private IP addresses are not permitted.');
    }
    return parsed;
  }
  const records = await dns.lookup(host, { all: true });
  if (!records || records.length === 0) {
    throw new Error('Could not resolve stream host.');
  }
  for (const rec of records) {
    if (isBlockedIpAddress(rec.address)) {
      throw new Error('Stream host resolved to a restricted network address.');
    }
  }
  return parsed;
}

async function safeExternalFetch(rawUrl: string, init?: RequestInit, maxRedirects = 3): Promise<globalThis.Response> {
  let current = await assertSafeExternalUrl(rawUrl);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const resp = await fetch(current.toString(), {
      ...init,
      redirect: 'manual',
    });
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      if (!loc) return resp;
      current = await assertSafeExternalUrl(new URL(loc, current).toString());
      continue;
    }
    return resp;
  }
  throw new Error('Too many redirects while resolving stream URL.');
}

function extractYoutubeIdFromUrl(rawUrl: string): string {
  const m = rawUrl.match(
    /(?:(?:www\.|m\.|music\.)?youtube\.com|youtube-nocookie\.com|youtu\.be)\/(?:embed\/|watch\?v=|shorts\/|live\/)?([a-zA-Z0-9_-]{11})/i
  );
  return m?.[1] ?? '';
}

function extractDailymotionIdFromUrl(rawUrl: string): string {
  const m = rawUrl.match(/(?:dailymotion\.com\/(?:embed\/)?video\/|dai\.ly\/)([a-zA-Z0-9]+)/i);
  return m?.[1] ?? '';
}

function extractPeerTubeTarget(rawUrl: string): { host: string; id: string } | null {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    if (!host || /(?:youtube|youtu\.be|dailymotion|dai\.ly|vimeo|archive\.org)/i.test(host)) {
      return null;
    }
    const watchMatch = parsed.pathname.match(/^\/videos\/(?:watch|embed)\/([a-zA-Z0-9-]{8,64})/i);
    if (watchMatch?.[1]) return { host, id: watchMatch[1] };
    const shortMatch = parsed.pathname.match(/^\/w\/([a-zA-Z0-9]{10,40})/i);
    if (shortMatch?.[1]) return { host, id: shortMatch[1] };
    return null;
  } catch {
    return null;
  }
}

interface ResolvedStreamServer {
  id: string;
  label: string;
  embedUrl: string;
  sourceUrl: string;
  sourceHost: string;
  kind: 'video' | 'iframe';
  quality?: string;
  codec?: string;
}

async function fetchPeerTubeMetadataAndDirectStreams(
  host: string,
  videoId: string
): Promise<{
  title: string;
  posterUrl?: string;
  duration: string;
  directServers: ResolvedStreamServer[];
} | null> {
  try {
    const apiEndpoint = `https://${host}/api/v1/videos/${encodeURIComponent(videoId)}`;
    const ptRes = await safeExternalFetch(apiEndpoint, {
      headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
    });
    if (!ptRes.ok) return null;
    const data = (await ptRes.json()) as {
      name?: string;
      uuid?: string;
      duration?: number;
      thumbnailPath?: string;
      previewPath?: string;
      files?: Array<{ fileUrl?: string; size?: number; resolution?: { label?: string; id?: number } }>;
      streamingPlaylists?: Array<{
        playlistUrl?: string;
        files?: Array<{ fileUrl?: string; size?: number; resolution?: { label?: string; id?: number } }>;
      }>;
    };

    const directServers: ResolvedStreamServer[] = [];
    const seenUrls = new Set<string>();
    const addVerifiedVideo = async (
      rawFileUrl: string,
      label: string,
      quality: string,
      suffix: string,
      codec?: string
    ) => {
      if (!rawFileUrl || seenUrls.has(rawFileUrl)) return;
      try {
        const verified = await assertSafeExternalUrl(rawFileUrl);
        seenUrls.add(verified.toString());
        directServers.push({
          id: `srv-pt-${suffix}-${videoId.slice(0, 12)}`,
          label,
          embedUrl: verified.toString(),
          sourceUrl: `https://${host}/videos/watch/${encodeURIComponent(videoId)}`,
          sourceHost: verified.hostname,
          kind: 'video',
          quality,
          codec: codec || detectStreamCodecTag(`${rawFileUrl} ${label}`),
        });
      } catch {
        // Ignore unsafe URL
      }
    };

    const compactScore = (f: { fileUrl?: string; size?: number; resolution?: { id?: number } }): number => {
      const h = f.resolution?.id ?? 720;
      const isWebm = /\.webm(\?|$)/i.test(f.fileUrl || '');
      // Prefer compact 360p/480p and WebM (VP9/AV1) before heavy 1080p
      const resPenalty = h >= 240 && h <= 480 ? h : h + 1200;
      return resPenalty - (isWebm ? 60 : 0) + Math.min(200, Math.round((f.size ?? 0) / (5 * 1024 * 1024)));
    };

    for (const pl of data.streamingPlaylists ?? []) {
      if (pl.playlistUrl) {
        await addVerifiedVideo(pl.playlistUrl, 'Direct HLS Stream (Adaptive)', 'HLS', `hls-${directServers.length}`, 'HLS');
      }
      const plFiles = [...(pl.files ?? [])].sort((a, b) => compactScore(a) - compactScore(b));
      for (const f of plFiles.slice(0, 4)) {
        if (f.fileUrl) {
          const q = f.resolution?.label || 'HD';
          const codec = detectStreamCodecTag(f.fileUrl);
          const tag = codec === 'AV1' || codec === 'VP9' ? `${codec} · ${q}` : q;
          await addVerifiedVideo(f.fileUrl, `Direct ${codec} · ${q}`, q, `mp4-${directServers.length}`, codec === 'MP4' ? 'MP4' : tag);
        }
      }
    }

    const rootFiles = [...(data.files ?? [])].sort((a, b) => compactScore(a) - compactScore(b));
    for (const f of rootFiles.slice(0, 4)) {
      if (f.fileUrl) {
        const q = f.resolution?.label || 'HD';
        const codec = detectStreamCodecTag(f.fileUrl);
        await addVerifiedVideo(f.fileUrl, `Direct ${codec} · ${q}`, q, `raw-${directServers.length}`, codec);
      }
    }

    const thumbPath = data.previewPath || data.thumbnailPath || '';
    const posterUrl = thumbPath ? `https://${host}${thumbPath.startsWith('/') ? '' : '/'}${thumbPath}` : undefined;

    return {
      title: sanitizeExternalTitle(data.name || 'OpenTube Stream'),
      posterUrl,
      duration: formatClockDuration(data.duration ?? 0),
      directServers,
    };
  } catch {
    return null;
  }
}

const NOISE_TITLE_WORDS = new Set([
  'full',
  'movie',
  'movies',
  'official',
  'video',
  'song',
  'songs',
  'hindi',
  'dubbed',
  'hd',
  '4k',
  '1080p',
  '720p',
  'new',
  'latest',
  'jukebox',
  'live',
  'stream',
  'series',
  'web',
  'season',
  'episode',
  'episodes',
  'complete',
  'south',
  'bollywood',
  'hollywood',
  'indian',
  'film',
  'jio',
  'jiohotstar',
  'jiocinema',
  'hotstar',
  'netflix',
  'prime',
  'zee5',
  'sonyliv',
  'disney',
  'ott',
]);

function extractRelatedKeywords(title: string): string {
  const normalized = normalizeMovieSearchTitle(sanitizeExternalTitle(title));
  const words = normalized
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !NOISE_TITLE_WORDS.has(w.toLowerCase()));
  return words.slice(0, 5).join(' ');
}

const PORT = Number(process.env.PORT) || 3000;
const DEMO_VIDEO_SOURCE_URL = 'https://media.w3.org/2010/05/sintel/trailer.mp4';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const ALLOWED_VOICES = new Set(['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr']);
const LANGUAGE_LABELS: Record<string, string> = {
  hi: 'natural spoken conversational Hindi (Devanagari script)',
  ta: 'natural spoken conversational Tamil',
  te: 'natural spoken conversational Telugu',
  bn: 'natural spoken conversational Bengali',
  mr: 'natural spoken conversational Marathi (Devanagari script)',
  es: 'natural spoken conversational Spanish',
  fr: 'natural spoken conversational French',
};

let cachedDemoVideoBuffer: Buffer | null = null;
let demoVideoFetchPromise: Promise<Buffer> | null = null;

async function getDemoVideoBuffer(): Promise<Buffer> {
  if (cachedDemoVideoBuffer) return cachedDemoVideoBuffer;
  if (!demoVideoFetchPromise) {
    demoVideoFetchPromise = (async () => {
      const res = await fetch(DEMO_VIDEO_SOURCE_URL);
      if (!res.ok) {
        throw new Error(`Failed to fetch demo English video (${res.status}).`);
      }
      const arr = await res.arrayBuffer();
      const buf = Buffer.from(arr);
      cachedDemoVideoBuffer = buf;
      return buf;
    })().finally(() => {
      demoVideoFetchPromise = null;
    });
  }
  return demoVideoFetchPromise;
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return 'Unexpected server error while calling API.';
}

function stripHtmlTags(raw: string): string {
  return raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function mapGenreToCategory(genres: string[]): 'Sci-Fi' | 'Animation' | 'Documentary' | 'Series' | 'Classic' | 'Custom' {
  const joined = genres.join(' ').toLowerCase();
  if (joined.includes('animation') || joined.includes('anime')) return 'Animation';
  if (joined.includes('documentary')) return 'Documentary';
  if (joined.includes('sci-fi') || joined.includes('science fiction') || joined.includes('fantasy')) {
    return 'Sci-Fi';
  }
  if (joined.includes('classic') || joined.includes('horror') || joined.includes('drama')) {
    return 'Classic';
  }
  return 'Custom';
}

function normalizeLookupQuery(raw: string): string {
  const imdbMatch = raw.match(/\b(tt\d{5,})\b/i);
  if (imdbMatch && (raw.includes('http://') || raw.includes('https://') || raw.includes('imdb.com') || raw.includes('omdbapi.com'))) {
    return imdbMatch[1].toLowerCase();
  }
  return raw;
}

function toHttpsUrl(url?: string): string | undefined {
  if (!url || url === 'N/A') return undefined;
  const trimmed = url.trim();
  if (trimmed.startsWith('https://')) return trimmed;
  if (trimmed.startsWith('http://')) return `https://${trimmed.slice(7)}`;
  return undefined;
}

async function lookupOmdb(query: string, apiKey: string) {
  const isImdbId = /^tt\d{5,}$/i.test(query);
  const url = isImdbId
    ? `https://www.omdbapi.com/?apikey=${encodeURIComponent(apiKey)}&i=${encodeURIComponent(query)}&plot=short`
    : `https://www.omdbapi.com/?apikey=${encodeURIComponent(apiKey)}&t=${encodeURIComponent(query)}&plot=short`;

  const res = await fetch(url);
  if (!res.ok) return [];
  const data = (await res.json()) as {
    Response?: string;
    Title?: string;
    Year?: string;
    imdbID?: string;
    imdbRating?: string;
    Runtime?: string;
    Director?: string;
    Actors?: string;
    Genre?: string;
    Plot?: string;
    Poster?: string;
    Type?: string;
  };
  if (data.Response !== 'True' || !data.Title) return [];

  const genres = (data.Genre ?? '').split(',').map((g) => g.trim());
  const category =
    data.Type === 'series' ? 'Series' : mapGenreToCategory(genres);

  return [
    {
      source: 'OMDb (IMDb)' as const,
      title: data.Title,
      year: (data.Year ?? '2024').slice(0, 4),
      imdbId: data.imdbID,
      rating: data.imdbRating && data.imdbRating !== 'N/A' ? data.imdbRating : undefined,
      duration: data.Runtime && data.Runtime !== 'N/A' ? data.Runtime : 'Feature',
      director: data.Director && data.Director !== 'N/A' ? data.Director : undefined,
      cast: data.Actors && data.Actors !== 'N/A' ? data.Actors : undefined,
      category,
      description: data.Plot && data.Plot !== 'N/A' ? data.Plot : '',
      posterUrl: toHttpsUrl(data.Poster),
      suggestedServers: [],
      suggestedDownloads: [],
    },
  ];
}

async function lookupTmdb(query: string, apiKey: string) {
  const res = await fetch(
    `https://api.themoviedb.org/3/search/multi?api_key=${encodeURIComponent(apiKey)}&query=${encodeURIComponent(query)}`
  );
  if (!res.ok) return [];
  const data = (await res.json()) as {
    results?: Array<{
      id: number;
      media_type?: string;
      title?: string;
      name?: string;
      release_date?: string;
      first_air_date?: string;
      vote_average?: number;
      overview?: string;
      backdrop_path?: string | null;
      poster_path?: string | null;
    }>;
  };
  const items = (data.results ?? [])
    .filter((r) => r.media_type === 'movie' || r.media_type === 'tv')
    .slice(0, 4);

  return items.map((r) => ({
    source: 'TMDb' as const,
    title: r.title || r.name || 'Untitled',
    year: (r.release_date || r.first_air_date || '2024').slice(0, 4),
    rating: typeof r.vote_average === 'number' && r.vote_average > 0 ? r.vote_average.toFixed(1) : undefined,
    duration: r.media_type === 'tv' ? 'Series' : 'Feature',
    category: r.media_type === 'tv' ? ('Series' as const) : ('Custom' as const),
    description: r.overview ?? '',
    posterUrl: r.backdrop_path
      ? `https://image.tmdb.org/t/p/w780${r.backdrop_path}`
      : r.poster_path
      ? `https://image.tmdb.org/t/p/w500${r.poster_path}`
      : undefined,
    suggestedServers: [],
    suggestedDownloads: [],
  }));
}

async function lookupTvMaze(query: string) {
  const isImdbId = /^tt\d{5,}$/i.test(query);
  const endpoint = isImdbId
    ? `https://api.tvmaze.com/lookup/shows?imdb=${encodeURIComponent(query)}`
    : `https://api.tvmaze.com/search/shows?q=${encodeURIComponent(query)}`;

  const res = await fetch(endpoint);
  if (!res.ok) return [];

  if (isImdbId) {
    const show = (await res.json()) as {
      name?: string;
      premiered?: string;
      runtime?: number;
      averageRuntime?: number;
      genres?: string[];
      summary?: string;
      rating?: { average?: number };
      externals?: { imdb?: string };
      image?: { medium?: string; original?: string };
    };
    if (!show?.name) return [];
    return [
      {
        source: 'TVmaze (IMDb)' as const,
        title: show.name,
        year: (show.premiered ?? '2024').slice(0, 4),
        imdbId: show.externals?.imdb ?? query,
        rating:
          typeof show.rating?.average === 'number' ? show.rating.average.toFixed(1) : undefined,
        duration: `${show.runtime ?? show.averageRuntime ?? 45}m`,
        category: 'Series' as const,
        description: show.summary ? stripHtmlTags(show.summary) : '',
        posterUrl: toHttpsUrl(show.image?.original || show.image?.medium),
        suggestedServers: [],
        suggestedDownloads: [],
      },
    ];
  }

  const list = (await res.json()) as Array<{
    show?: {
      name?: string;
      premiered?: string;
      runtime?: number;
      averageRuntime?: number;
      genres?: string[];
      summary?: string;
      rating?: { average?: number };
      externals?: { imdb?: string };
      image?: { medium?: string; original?: string };
    };
  }>;

  return list.slice(0, 3).flatMap((entry) => {
    const show = entry.show;
    if (!show?.name) return [];
    return [
      {
        source: 'TVmaze (IMDb)' as const,
        title: show.name,
        year: (show.premiered ?? '2024').slice(0, 4),
        imdbId: show.externals?.imdb,
        rating:
          typeof show.rating?.average === 'number' ? show.rating.average.toFixed(1) : undefined,
        duration: `${show.runtime ?? show.averageRuntime ?? 45}m`,
        category: 'Series' as const,
        description: show.summary ? stripHtmlTags(show.summary) : '',
        posterUrl: toHttpsUrl(show.image?.original || show.image?.medium),
        suggestedServers: [],
        suggestedDownloads: [],
      },
    ];
  });
}

type ArchiveDirectMediaResult = {
  mp4File?: string;
  fastMp4File?: string;
  hdMp4File?: string;
  srtFile?: string;
  qualities?: Array<{ label: string; quality: string; file: string; rank: number; codec?: string; sizeMb?: number }>;
};
const archiveDirectMediaCache = new Map<string, { expiresAt: number; value: ArchiveDirectMediaResult }>();
const archiveDirectMediaInflight = new Map<string, Promise<ArchiveDirectMediaResult>>();

async function fetchArchiveDirectMedia(identifier: string): Promise<ArchiveDirectMediaResult> {
  const cached = archiveDirectMediaCache.get(identifier);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  const inflight = archiveDirectMediaInflight.get(identifier);
  if (inflight) return inflight;

  const task = (async (): Promise<ArchiveDirectMediaResult> => {
    try {
      const res = await fetch(`https://archive.org/metadata/${encodeURIComponent(identifier)}/files`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return {};
      const data = (await res.json()) as {
        result?: Array<{ name?: string; size?: string; height?: string; format?: string }>;
      };
      const files = data.result ?? [];

      const mp4Candidates = files.filter((f) => typeof f.name === 'string' && /\.(mp4|webm|m4v)$/i.test(f.name));
      const qualityMap = new Map<
        string,
        { label: string; quality: string; file: string; rank: number; codec?: string; sizeMb?: number }
      >();
      for (const f of mp4Candidates) {
        const name = f.name!;
        const h = Number(f.height);
        const hint = `${name} ${f.format || ''}`.toLowerCase();
        const bytes = Number(f.size);
        const sizeMb = Number.isFinite(bytes) && bytes > 0 ? Math.max(1, Math.round(bytes / (1024 * 1024))) : undefined;
        let rank = Number.isFinite(h) && h > 0 ? h : 0;
        if (!rank) {
          if (/2160|4k/.test(hint)) rank = 2160;
          else if (/1080/.test(hint)) rank = 1080;
          else if (/720/.test(hint)) rank = 720;
          else if (/480/.test(hint)) rank = 480;
          else if (/360|512kb/.test(hint)) rank = 360;
          else if (/240/.test(hint)) rank = 240;
          else rank = /\.ia\.mp4$/i.test(name) ? 480 : 720;
        }
        const quality =
          rank >= 2160 ? '4K' : rank >= 1080 ? '1080p' : rank >= 720 ? '720p' : rank >= 480 ? '480p' : `${rank}p`;
        const detectedCodec = detectStreamCodecTag(hint);
        const codec = detectedCodec === 'AV1' || detectedCodec === 'VP9' || detectedCodec === 'HEVC' ? detectedCodec : 'MP4';
        const key = `${rank}-${codec}`;
        const existing = qualityMap.get(key);
        const sizeTag = sizeMb ? ` (${sizeMb} MB)` : '';
        if (!existing || (sizeMb && (!existing.sizeMb || sizeMb < existing.sizeMb))) {
          qualityMap.set(key, {
            label: `Direct ${codec} · ${quality}${sizeTag}`,
            quality,
            file: name,
            rank,
            codec,
            sizeMb,
          });
        }
      }

      const codecEfficiencyOrder = (c?: string) => (c === 'AV1' ? 0 : c === 'VP9' ? 1 : c === 'HEVC' ? 2 : 3);
      const sortedQualities = Array.from(qualityMap.values()).sort(
        (a, b) => (a.rank - b.rank) || (codecEfficiencyOrder(a.codec) - codecEfficiencyOrder(b.codec))
      );
      const fastMp4 =
        sortedQualities.find((q) => q.rank <= 480 && (q.codec === 'AV1' || q.codec === 'VP9')) ??
        sortedQualities.find((q) => q.rank <= 480) ??
        sortedQualities[0];
      const hdMp4 = [...sortedQualities].reverse().find((q) => q.rank >= 720) ?? sortedQualities[sortedQualities.length - 1];
      const preferredMp4 =
        mp4Candidates.find((f) => /720p|480p|512kb/i.test(f.name!)) ?? mp4Candidates[0];

      const srtCandidates = files.filter((f) => typeof f.name === 'string' && /\.(srt|vtt)$/i.test(f.name));
      const preferredSrt =
        srtCandidates.find((f) => /\.en\.|\.eng\.|asr/i.test(f.name!)) ?? srtCandidates[0];

      const result: ArchiveDirectMediaResult = {
        mp4File: preferredMp4?.name ?? hdMp4?.file ?? fastMp4?.file,
        fastMp4File: fastMp4?.file,
        hdMp4File: hdMp4?.file,
        srtFile: preferredSrt?.name,
        qualities: sortedQualities,
      };
      if (archiveDirectMediaCache.size > 2500) {
        archiveDirectMediaCache.clear();
      }
      archiveDirectMediaCache.set(identifier, {
        expiresAt: Date.now() + 30 * 60 * 1000,
        value: result,
      });
      return result;
    } catch {
      return {};
    } finally {
      archiveDirectMediaInflight.delete(identifier);
    }
  })();

  archiveDirectMediaInflight.set(identifier, task);
  return task;
}

async function lookupInternetArchive(query: string) {
  const searchUrl = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(
    `${query} AND mediatype:movies`
  )}&fl[]=identifier,title,year,description,runtime&rows=4&output=json`;
  const res = await fetch(searchUrl);
  if (!res.ok) return [];
  const data = (await res.json()) as {
    response?: {
      docs?: Array<{
        identifier?: string;
        title?: string;
        year?: string | number;
        description?: string | string[];
        runtime?: string;
      }>;
    };
  };

  const docs = (data.response?.docs ?? []).filter((d) => {
    if (!d.identifier || !d.title) return false;
    if (BLOCKED_ADULT_RE.test(d.title) || isNonMovieTrailerOrNewsTitle(d.title)) return false;
    if (/youtube-|mirrortube|joblo/i.test(d.identifier)) return false;
    const rt = String(d.runtime || '').trim();
    const minMatch = rt.match(/^(\d{1,3}):(\d{2})/);
    const justMin = rt.match(/^(\d{1,3})\s*m/i);
    if (minMatch && !rt.includes('h') && Number(minMatch[1]) < 30 && rt.split(':').length === 2) return false;
    if (justMin && Number(justMin[1]) < 30) return false;
    return true;
  });
  const enriched = await Promise.all(
    docs.map(async (d) => {
      const id = d.identifier!;
      const media = await fetchArchiveDirectMedia(id);
      const descRaw = Array.isArray(d.description) ? d.description.join(' ') : d.description ?? '';

      const servers: Array<{
        id: string;
        label: string;
        embedUrl: string;
        sourceUrl: string;
        sourceHost: string;
        kind: 'iframe' | 'video';
        quality: string;
      }> = [];

      const pickedFile = media.fastMp4File || media.mp4File;
      if (pickedFile) {
        const mp4Url = `https://archive.org/download/${encodeURIComponent(id)}/${pickedFile
          .split('/')
          .map(encodeURIComponent)
          .join('/')}`;
        servers.push({
          id: `srv-ia-mp4-${id}`,
          label: 'Server 1 · Direct MP4 (Fast Low-MB)',
          embedUrl: mp4Url,
          sourceUrl: `https://archive.org/details/${encodeURIComponent(id)}`,
          sourceHost: 'archive.org',
          kind: 'video',
          quality: media.fastMp4File ? '480p' : 'MP4',
        });
      }

      servers.push({
        id: `srv-ia-${id}`,
        label: media.mp4File ? 'Server 2 · Archive Embed' : 'Server 1 · Archive Embed',
        embedUrl: `https://archive.org/embed/${encodeURIComponent(id)}`,
        sourceUrl: `https://archive.org/details/${encodeURIComponent(id)}`,
        sourceHost: 'archive.org',
        kind: 'iframe',
        quality: 'SD/HD',
      });

      const srtUrl = media.srtFile
        ? `https://archive.org/download/${encodeURIComponent(id)}/${media.srtFile
            .split('/')
            .map(encodeURIComponent)
            .join('/')}`
        : undefined;

      return {
        source: 'Internet Archive' as const,
        title: String(d.title),
        year: d.year ? String(d.year).slice(0, 4) : 'Public',
        duration: d.runtime ? String(d.runtime) : 'Open Film',
        category: 'Classic' as const,
        description: stripHtmlTags(descRaw).slice(0, 320),
        srtUrl,
        suggestedServers: servers,
        suggestedDownloads: [
          {
            id: `dl-ia-${id}`,
            label: 'Archive.org Files Page',
            quality: 'Original',
            format: 'MP4 / WebM',
            url: `https://archive.org/details/${encodeURIComponent(id)}`,
            license: 'Public Domain / Open License',
          },
        ],
      };
    })
  );

  return enriched;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '24mb' }));

  // Lightweight gzip compression for JSON API payloads (cuts slow-net load size by ~75-85%)
  app.use((req, res, next) => {
    const p = req.path || '';
    if (
      !p.startsWith('/api/') ||
      /\/(stream|proxy|poster|download|party\/upload)\b/i.test(p) ||
      !String(req.headers['accept-encoding'] || '').includes('gzip')
    ) {
      next();
      return;
    }
    const origJson = res.json.bind(res);
    res.json = (body: unknown) => {
      try {
        const payload = JSON.stringify(body);
        if (payload.length < 1024 || res.headersSent) {
          return origJson(body);
        }
        const gz = zlib.gzipSync(Buffer.from(payload, 'utf8'));
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Length', String(gz.length));
        res.end(gz);
        return res;
      } catch {
        return origJson(body);
      }
    };
    next();
  });

  app.use((_req: Request, res: Response, next) => {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.removeHeader('X-Powered-By');
    next();
  });

  // Allow Capacitor Android APK (https://localhost / capacitor://localhost) and browser access to /api/*
  app.use('/api', (req: Request, res: Response, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range, Authorization, Accept, If-Range');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/dub/status', (_req: Request, res: Response) => {
    res.json({
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      omdbConfigured: Boolean(process.env.OMDB_API_KEY),
      tmdbConfigured: Boolean(process.env.TMDB_API_KEY),
    });
  });

  // Official Movie/Series Metadata Importer (OMDb/TMDb when configured + TVmaze IMDb + Internet Archive Public Domain)
  app.get('/api/metadata/lookup', async (req: Request, res: Response) => {
    const rawInput = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const rawQ = normalizeLookupQuery(rawInput);
    if (!rawQ || rawInput.length > 260) {
      res.status(400).json({ error: 'Enter a movie/series title or IMDb ID (e.g. tt3896198).' });
      return;
    }

    try {
      const omdbKey = process.env.OMDB_API_KEY;
      const tmdbKey = process.env.TMDB_API_KEY;

      const tasks: Promise<unknown[]>[] = [
        lookupTvMaze(rawQ).catch(() => []),
        lookupInternetArchive(rawQ).catch(() => []),
      ];
      if (omdbKey) {
        tasks.unshift(lookupOmdb(rawQ, omdbKey).catch(() => []));
      }
      if (tmdbKey) {
        tasks.unshift(lookupTmdb(rawQ, tmdbKey).catch(() => []));
      }

      const settled = await Promise.all(tasks);
      const results = settled.flat();

      res.json({
        query: rawQ,
        omdbConfigured: Boolean(omdbKey),
        tmdbConfigured: Boolean(tmdbKey),
        results,
      });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Safe proxy for Archive.org .srt/.vtt subtitle files (enables direct dubbing on public-domain Archive films)
  app.get('/api/dub/archive-srt', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      res.status(400).json({ error: 'Invalid subtitle URL.' });
      return;
    }
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname !== 'archive.org' ||
      !parsed.pathname.startsWith('/download/')
    ) {
      res.status(403).json({ error: 'Only archive.org/download/ subtitle files are permitted.' });
      return;
    }

    try {
      const upstream = await fetch(parsed.toString());
      if (!upstream.ok) {
        res.status(upstream.status).json({ error: 'Could not fetch subtitle track from Archive.org.' });
        return;
      }
      const text = await upstream.text();
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.send(text);
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Batch Lip-Timed Subtitle Cue Translator (uses Gemini for strict duration/syllable matching if configured, else MyMemory)
  app.post('/api/dub/translate-cues', async (req: Request, res: Response) => {
    const targetLang =
      typeof req.body?.targetLang === 'string' && LANGUAGE_LABELS[req.body.targetLang]
        ? req.body.targetLang
        : 'hi';
    const rawCues: unknown[] = Array.isArray(req.body?.cues) ? req.body.cues : [];
    const cues: Array<{ text: string; durationSec?: number }> = rawCues
      .slice(0, 45)
      .filter(
        (c): c is { text: string; durationSec?: number } =>
          Boolean(c && typeof (c as { text?: unknown }).text === 'string')
      );

    if (cues.length === 0) {
      res.status(400).json({ error: 'No subtitle lines provided.' });
      return;
    }

    if (process.env.GEMINI_API_KEY) {
      try {
        const promptLines = cues
          .map(
            (c, idx) =>
              `${idx}: (${Math.max(1, Number(c.durationSec) || 3).toFixed(1)}s) ${c.text}`
          )
          .join('\n');

        const response = await ai.models.generateContent({
          model: 'gemini-3-flash-preview',
          contents: [
            `Translate each numbered movie subtitle line into ${LANGUAGE_LABELS[targetLang]}. CRITICAL FOR LIP-SYNC DUBBING: Keep each translated line concise so its spoken syllable duration naturally fits inside the indicated seconds in parentheses. Return JSON only.\n\n${promptLines}`,
          ],
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                translations: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
              },
              required: ['translations'],
            },
          },
        });

        const parsed = JSON.parse(response.text || '{}') as { translations?: string[] };
        if (Array.isArray(parsed.translations) && parsed.translations.length === cues.length) {
          res.json({ translations: parsed.translations, provider: 'gemini-lip-sync' });
          return;
        }
      } catch {
        // Fall through to MyMemory zero-key translation below
      }
    }

    try {
      const translations = await Promise.all(
        cues.map(async (c) => {
          const mmRes = await fetch(
            `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
              c.text.slice(0, 450)
            )}&langpair=en|${encodeURIComponent(targetLang)}`
          );
          if (!mmRes.ok) return c.text;
          const mmJson = (await mmRes.json()) as {
            responseData?: { translatedText?: string };
          };
          return mmJson.responseData?.translatedText || c.text;
        })
      );
      res.json({ translations, provider: 'mymemory' });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Same-origin English open-movie demo video (supports Range requests for mobile & Safari <video>)
  app.get('/api/dub/demo-video.mp4', async (req: Request, res: Response) => {
    try {
      const videoBuffer = await getDemoVideoBuffer();
      const total = videoBuffer.length;
      const rangeHeader = req.headers.range;

      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'public, max-age=3600');

      if (rangeHeader) {
        const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
        if (match) {
          const start = Number(match[1]);
          const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
          if (start >= total || start > end) {
            res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
            return;
          }
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
          res.setHeader('Content-Length', String(end - start + 1));
          res.end(videoBuffer.subarray(start, end + 1));
          return;
        }
      }

      res.setHeader('Content-Length', String(total));
      res.end(videoBuffer);
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Upload a video file from phone/PC for synced Watch Party playback
  app.post('/api/party/upload', (req: Request, res: Response) => {
    ensurePartyUploadDir();
    pruneOldPartyUploads();

    const contentType = String(req.headers['content-type'] ?? 'video/mp4').toLowerCase();
    if (
      !contentType.startsWith('video/') &&
      !contentType.startsWith('application/octet-stream')
    ) {
      res.status(400).json({ error: 'Only MP4, WebM, or MOV video files are supported.' });
      return;
    }

    const rawName = typeof req.query.filename === 'string' ? req.query.filename : 'movie.mp4';
    const ext = contentType.includes('webm') || /\.webm$/i.test(rawName) ? '.webm' : '.mp4';
    const safeFileId = `${crypto.randomUUID()}${ext}`;
    const destPath = path.join(PARTY_UPLOAD_DIR, safeFileId);
    const writeStream = fs.createWriteStream(destPath);

    let totalBytes = 0;
    let aborted = false;

    const cleanup = () => {
      try {
        writeStream.destroy();
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      } catch {
        // Ignore cleanup errors
      }
    };

    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_PARTY_UPLOAD_BYTES) {
        aborted = true;
        cleanup();
        res.status(413).json({ error: 'Video exceeds 180 MB upload limit for Watch Party.' });
        req.destroy();
      }
    });

    req.on('aborted', cleanup);
    writeStream.on('error', () => {
      if (!aborted) {
        aborted = true;
        cleanup();
        if (!res.headersSent) {
          res.status(500).json({ error: 'Failed to store uploaded video.' });
        }
      }
    });

    req.pipe(writeStream);
    writeStream.on('finish', () => {
      if (aborted) return;
      const cleanTitle =
        rawName
          .replace(/\.[a-z0-9]{2,5}$/i, '')
          .replace(/[_-]+/g, ' ')
          .trim()
          .slice(0, 60) || 'Uploaded Watch Party Video';
      res.json({
        ok: true,
        url: `/api/party/media/${safeFileId}`,
        title: cleanTitle,
        sizeBytes: totalBytes,
      });
    });
  });

  // Stream uploaded Watch Party video with HTTP Range support (seeking & iOS/Android compatible)
  app.get('/api/party/media/:filename', (req: Request, res: Response) => {
    const filename = String(req.params.filename ?? '');
    if (!/^[a-f0-9-]+\.(mp4|webm)$/i.test(filename)) {
      res.status(400).json({ error: 'Invalid media ID.' });
      return;
    }

    const filePath = path.join(PARTY_UPLOAD_DIR, filename);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Uploaded video expired or not found.' });
      return;
    }

    const stat = fs.statSync(filePath);
    const total = stat.size;
    const mime = filename.endsWith('.webm') ? 'video/webm' : 'video/mp4';
    const rangeHeader = req.headers.range;

    res.setHeader('Content-Type', mime);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=3600');

    if (rangeHeader) {
      const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
        if (start >= total || start > end) {
          res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
          return;
        }
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(end - start + 1));
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }

    res.setHeader('Content-Length', String(total));
    fs.createReadStream(filePath).pipe(res);
  });

  // Upload any video directly to External Free Fast S3 Cloud (Filebin.net S3 CDN) and play seamlessly in OpenFrame
  const MAX_CLOUD_VIDEO_UPLOAD_BYTES = 200 * 1024 * 1024;
  app.post('/api/videos/external-upload', async (req: Request, res: Response) => {
    const contentType = String(req.headers['content-type'] ?? 'video/mp4').toLowerCase();
    if (
      !contentType.startsWith('video/') &&
      !contentType.startsWith('application/octet-stream')
    ) {
      res.status(400).json({ error: 'Only MP4, WebM, or MOV video files are supported.' });
      return;
    }

    const rawName = typeof req.query.filename === 'string' ? req.query.filename : 'video.mp4';
    const ext = contentType.includes('webm') || /\.webm$/i.test(rawName) ? '.webm' : '.mp4';
    const cleanSlug =
      rawName
        .replace(/\.[a-z0-9]{2,5}$/i, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'openframe-video';
    const safeFilename = `${cleanSlug}${ext}`;
    const tempPath = path.join(os.tmpdir(), `of-cloud-${crypto.randomUUID()}${ext}`);
    const writeStream = fs.createWriteStream(tempPath);

    let totalBytes = 0;
    let aborted = false;

    const cleanupTemp = () => {
      try {
        writeStream.destroy();
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch {
        // Ignore cleanup errors
      }
    };

    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_CLOUD_VIDEO_UPLOAD_BYTES) {
        aborted = true;
        cleanupTemp();
        if (!res.headersSent) {
          res.status(413).json({ error: 'Video exceeds 200 MB free cloud upload limit.' });
        }
        req.destroy();
      }
    });

    req.on('aborted', cleanupTemp);

    await new Promise<void>((resolve, reject) => {
      writeStream.on('error', reject);
      writeStream.on('finish', resolve);
      req.pipe(writeStream);
    }).catch(() => {
      aborted = true;
    });

    if (aborted || totalBytes === 0) {
      cleanupTemp();
      if (!res.headersSent) {
        res.status(400).json({ error: 'Empty or interrupted video upload.' });
      }
      return;
    }

    try {
      const binId = `of-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
      const targetUrl = `https://filebin.net/${binId}/${encodeURIComponent(safeFilename)}`;
      const streamNode = fs.createReadStream(tempPath);
      const { Readable } = await import('node:stream');
      const webBody = Readable.toWeb(streamNode) as unknown as BodyInit;

      const upRes = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': ext === '.webm' ? 'video/webm' : 'video/mp4',
          'Content-Length': String(totalBytes),
          cid: 'openframe',
        },
        body: webBody,
        // @ts-expect-error Node 22 fetch supports duplex streaming
        duplex: 'half',
        signal: AbortSignal.timeout(120000),
      });

      if (!upRes.ok) {
        // Fallback cleanly to local relay cache if external CDN rejected upload
        ensurePartyUploadDir();
        pruneOldPartyUploads();
        const localFileId = `${crypto.randomUUID()}${ext}`;
        const localDest = path.join(PARTY_UPLOAD_DIR, localFileId);
        fs.copyFileSync(tempPath, localDest);
        cleanupTemp();
        const fallbackTitle = cleanSlug.replace(/[-_]+/g, ' ').trim() || 'Uploaded Video';
        res.json({
          ok: true,
          hostName: 'OpenFrame Media Relay',
          streamUrl: `/api/party/media/${localFileId}`,
          externalUrl: `/api/party/media/${localFileId}`,
          title: fallbackTitle,
          sizeBytes: totalBytes,
        });
        return;
      }

      cleanupTemp();
      const proxiedStreamUrl = `/api/stream/proxy?url=${encodeURIComponent(targetUrl)}`;
      const cleanTitle = cleanSlug.replace(/[-_]+/g, ' ').trim() || 'Uploaded Cloud Video';
      res.json({
        ok: true,
        hostName: 'External Cloud S3 CDN',
        streamUrl: proxiedStreamUrl,
        externalUrl: targetUrl,
        title: cleanTitle,
        sizeBytes: totalBytes,
      });
    } catch {
      cleanupTemp();
      if (!res.headersSent) {
        res.status(502).json({ error: 'External cloud upload server timed out — please retry.' });
      }
    }
  });

  // Live Cricket & IPL Match Center (Real-time international, domestic & IPL live scores + scorecards)
  interface LiveCricketMatchCard {
    id: string;
    leagueId: string;
    leagueName: string;
    shortName: string;
    name: string;
    status: 'live' | 'upcoming' | 'result';
    statusDetail: string;
    summary: string;
    isIpl: boolean;
    competitors: Array<{
      name: string;
      abbreviation: string;
      score: string;
      logo?: string;
    }>;
  }

  const cricketCenterCache = new Map<
    string,
    {
      expiresAt: number;
      payload: unknown;
    }
  >();

  async function fetchCricketScoreboardData(): Promise<{
    matches: LiveCricketMatchCard[];
    ticker: string[];
    updatedAt: number;
  }> {
    const cached = cricketCenterCache.get('scoreboard') as
      | {
          expiresAt: number;
          payload: { matches: LiveCricketMatchCard[]; ticker: string[]; updatedAt: number };
        }
      | undefined;
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload;
    }

    const [espnRes, rssRes] = await Promise.all([
      fetch('https://site.web.api.espn.com/apis/v2/scoreboard/header?sport=cricket', {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(5500),
      }).catch(() => null),
      fetch('https://static.cricinfo.com/rss/livescores.xml', {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(4500),
      }).catch(() => null),
    ]);

    const matches: LiveCricketMatchCard[] = [];
    if (espnRes && espnRes.ok) {
      const data = (await espnRes.json()) as {
        sports?: Array<{
          leagues?: Array<{
            id?: string;
            name?: string;
            events?: Array<{
              id?: string;
              shortName?: string;
              name?: string;
              status?: string;
              summary?: string;
              fullStatus?: { type?: { state?: string; detail?: string; description?: string } };
              competitors?: Array<{
                displayName?: string;
                abbreviation?: string;
                score?: string;
                logo?: string;
              }>;
            }>;
          }>;
        }>;
      };

      for (const league of data.sports?.[0]?.leagues ?? []) {
        const leagueId = String(league.id ?? '');
        const leagueName = String(league.name ?? 'International Cricket');
        for (const ev of league.events ?? []) {
          if (!ev.id) continue;
          const stateRaw = String(ev.fullStatus?.type?.state ?? ev.status ?? '').toLowerCase();
          const status: 'live' | 'upcoming' | 'result' =
            stateRaw === 'in' ? 'live' : stateRaw === 'post' ? 'result' : 'upcoming';
          const statusDetail =
            ev.fullStatus?.type?.detail ||
            ev.fullStatus?.type?.description ||
            (status === 'live' ? 'Live Now' : 'Scheduled');
          const summary = String(ev.summary ?? statusDetail);
          const hay = `${leagueName} ${ev.name ?? ''} ${ev.shortName ?? ''}`.toLowerCase();
          const isIpl = /\b(ipl|indian premier league|wpl|women's premier league)\b/i.test(hay);

          matches.push({
            id: String(ev.id),
            leagueId,
            leagueName,
            shortName: String(ev.shortName || ev.name || 'Match'),
            name: String(ev.name || ev.shortName || 'Cricket Match'),
            status,
            statusDetail,
            summary,
            isIpl,
            competitors: (ev.competitors ?? []).slice(0, 2).map((c) => ({
              name: String(c.displayName || c.abbreviation || 'Team'),
              abbreviation: String(c.abbreviation || c.displayName || 'TM'),
              score: String(c.score || '').trim(),
              logo: typeof c.logo === 'string' && c.logo.startsWith('http') ? c.logo : undefined,
            })),
          });
        }
      }
    }

    matches.sort((a, b) => {
      const rank = (m: LiveCricketMatchCard) => {
        const isIndia = /\b(india|indian|ind\s+vs|vs\s+ind|ind-w|ind\s+u19|team\s+india)\b/i.test(
          `${m.shortName} ${m.name}`
        );
        const isIndiaLeague = /\bindia\b/i.test(m.leagueName) || m.isIpl;
        let s = 0;
        if (isIndia) s += 1000;
        else if (isIndiaLeague) s += 300;
        if (m.status === 'live') s += 400;
        else if (m.status === 'upcoming') s += 100;
        return s;
      };
      return rank(b) - rank(a);
    });

    const rssTicker: string[] = [];
    if (rssRes && rssRes.ok) {
      const xml = await rssRes.text();
      const titleMatches = Array.from(xml.matchAll(/<item>[\s\S]*?<title>([^<]+)<\/title>/gi));
      for (const m of titleMatches.slice(0, 12)) {
        const clean = m[1].trim().replace(/\s+/g, ' ');
        if (clean) rssTicker.push(clean);
      }
    }

    const payload = {
      matches: matches.slice(0, 36),
      ticker: rssTicker,
      updatedAt: Date.now(),
    };
    cricketCenterCache.set('scoreboard', { expiresAt: Date.now() + 25 * 1000, payload });
    return payload;
  }

  app.get('/api/cricket/live-center', async (_req: Request, res: Response) => {
    const cached = cricketCenterCache.get('scoreboard');
    res.setHeader('Cache-Control', 'public, max-age=25');
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ ...(cached.payload as Record<string, unknown>), cached: true });
      return;
    }
    try {
      const payload = await fetchCricketScoreboardData();
      res.json({ ...payload, cached: false });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Live Match Auto-Stream Finder (All-Countries Free Live Cricket TV + Multi-Mirror HLS, Zero YouTube)
  app.get('/api/cricket/watch-match', async (req: Request, res: Response) => {
    const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const rawName = typeof req.query.name === 'string' ? req.query.name.trim() : '';
    const isIplHint = req.query.isIpl === '1';

    try {
      const [scoreboard, cricketTvDirect, worldSportsTv] = await Promise.all([
        fetchCricketScoreboardData().catch(() => ({ matches: [] as LiveCricketMatchCard[], ticker: [], updatedAt: Date.now() })),
        fetchVerifiedLiveCricketTvItems().catch(() => []),
        fetchVerifiedWorldTvItems('sports', '', 1, 8).catch(() => ({ items: [] })),
      ]);

      const pickedMatch =
        scoreboard.matches.find((m) => m.status === 'live' && (/india|\bind\b/i.test(`${m.shortName} ${m.name}`) || m.isIpl)) ??
        scoreboard.matches.find((m) => m.status === 'live') ??
        scoreboard.matches.find((m) => /india|\bind\b/i.test(`${m.shortName} ${m.name}`) || m.isIpl) ??
        scoreboard.matches[0];

      const matchTitle = rawName || rawQ || pickedMatch?.name || 'All-Country Live Cricket Match';
      const searchBase =
        rawQ ||
        pickedMatch?.shortName ||
        pickedMatch?.name ||
        (isIplHint ? 'IPL live cricket match' : 'international cricket match highlights');

      const [dmLiveItems, ptItems] = await Promise.all([
        fetchDailymotionFallbackItems(
          `${searchBase} cricket`,
          'Live Cricket',
          'CinePulse Sports',
          90,
          1,
          6,
          true
        ).catch(() => []),
        fetchOpenTubeDirectItems(`${searchBase} cricket`, 'Live Cricket', 'CinePulse Sports', 90, 4).catch(() => []),
      ]);

      const servers: ResolvedStreamServer[] = [];
      const seenEmbed = new Set<string>();

      for (const ch of cricketTvDirect) {
        for (const srv of ch.servers) {
          if (seenEmbed.has(srv.embedUrl)) continue;
          seenEmbed.add(srv.embedUrl);
          servers.push({
            ...srv,
            label: `${ch.title.replace(/\s*·\s*24x7 Live$/i, '')} (${srv.quality || 'LIVE'})`,
          });
        }
      }

      for (const sp of worldSportsTv.items) {
        const srv = sp.servers?.[0];
        if (srv && !seenEmbed.has(srv.embedUrl)) {
          seenEmbed.add(srv.embedUrl);
          servers.push({
            ...srv,
            label: `${sp.title.slice(0, 28)} · Live TV`,
          });
        }
      }

      for (const dm of dmLiveItems.slice(0, 4)) {
        const srv = dm.servers?.[0];
        if (srv && !seenEmbed.has(srv.embedUrl)) {
          seenEmbed.add(srv.embedUrl);
          servers.push({
            ...srv,
            label: `Direct Match Stream · ${dm.title.slice(0, 24)}`,
          });
        }
      }

      for (const pt of ptItems.slice(0, 3)) {
        const srv = pt.servers?.[0];
        if (srv && !seenEmbed.has(srv.embedUrl)) {
          seenEmbed.add(srv.embedUrl);
          servers.push(srv);
        }
      }

      const slugId =
        matchTitle
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 48) || 'live-cricket';

      const item = {
        id: `live-match-${slugId}`,
        title: `LIVE · ${matchTitle}`,
        year: 'LIVE',
        category: 'Live Cricket',
        duration: 'LIVE',
        channel: pickedMatch?.leagueName || 'All-Country Free Live Cricket',
        servers,
        downloads: [],
        posterUrl: cricketTvDirect[0]?.posterUrl,
        fallbackGradient: 'from-emerald-950/75 via-zinc-900 to-zinc-950',
        description: `${matchTitle}${pickedMatch?.summary ? ` — ${pickedMatch.summary}` : ' — Auto-discovered multi-country Live Cricket HLS & sports TV stream.'}`,
        addedAt: new Date().toISOString().slice(0, 10),
        published: true,
      };

      res.json({
        ok: true,
        item,
        matchesCount: scoreboard.matches.length,
      });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/cricket/match', async (req: Request, res: Response) => {
    const leagueId = typeof req.query.leagueId === 'string' ? req.query.leagueId.replace(/[^0-9]/g, '') : '';
    const eventId = typeof req.query.eventId === 'string' ? req.query.eventId.replace(/[^0-9]/g, '') : '';
    if (!leagueId || !eventId) {
      res.status(400).json({ error: 'Missing leagueId or eventId.' });
      return;
    }

    const cacheKey = `match:${leagueId}:${eventId}`;
    const cached = cricketCenterCache.get(cacheKey);
    res.setHeader('Cache-Control', 'public, max-age=20');
    if (cached && cached.expiresAt > Date.now()) {
      res.json(cached.payload);
      return;
    }

    try {
      const sumRes = await fetch(
        `https://site.web.api.espn.com/apis/site/v2/sports/cricket/${leagueId}/summary?event=${eventId}`,
        { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(6000) }
      );
      if (!sumRes.ok) {
        res.status(sumRes.status).json({ error: 'Unable to load match scorecard.' });
        return;
      }
      const data = (await sumRes.json()) as {
        header?: {
          competitions?: Array<{
            status?: { summary?: string; session?: string; type?: { detail?: string } };
            competitors?: Array<{
              team?: { displayName?: string; abbreviation?: string };
              score?: string;
              linescores?: Array<{ runs?: number; wickets?: number; overs?: number }>;
            }>;
          }>;
        };
        gameInfo?: { venue?: { fullName?: string; city?: string } };
        notes?: Array<{ text?: string }>;
        matchcards?: Array<{
          headline?: string;
          teamName?: string;
          playerDetails?: Array<{
            playerName?: string;
            runsScored?: string;
            ballsFaced?: string;
            fours?: string;
            sixes?: string;
            strikeRate?: string;
            dismissal?: string;
            overs?: string;
            wickets?: string;
            conceded?: string;
            economyRate?: string;
          }>;
        }>;
      };

      const comp = data.header?.competitions?.[0];
      const payload = {
        statusDetail: comp?.status?.type?.detail || comp?.status?.summary || '',
        session: comp?.status?.session || '',
        venue: data.gameInfo?.venue?.fullName || '',
        note: data.notes?.[0]?.text || '',
        competitors: (comp?.competitors ?? []).map((c) => ({
          name: c.team?.displayName || c.team?.abbreviation || 'Team',
          abbreviation: c.team?.abbreviation || '',
          score: c.score || '',
        })),
        matchcards: (data.matchcards ?? []).slice(0, 6).map((card) => ({
          headline: card.headline || card.teamName || 'Innings',
          players: (card.playerDetails ?? []).slice(0, 11).map((p) => ({
            name: p.playerName || 'Player',
            runs: p.runsScored,
            balls: p.ballsFaced,
            fours: p.fours,
            sixes: p.sixes,
            sr: p.strikeRate,
            dismissal: p.dismissal,
            overs: p.overs,
            wickets: p.wickets,
            conceded: p.conceded,
            econ: p.economyRate,
          })),
        })),
      };
      cricketCenterCache.set(cacheKey, { expiresAt: Date.now() + 20 * 1000, payload });
      res.json(payload);
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  interface HdPlay4uApiItem {
    id?: number;
    title?: string;
    imdb_id?: string;
    imdb?: string;
    key?: string;
    year?: string | number;
    runtime?: string;
    overview?: string;
    poster?: string;
    poster_sm?: string;
    poster_url?: string;
    backdrop?: string;
    media_type?: string;
    watch?: string;
    quality?: string;
    age_rating?: string;
    langs?: string[];
    genre_names?: string[];
    industry_names?: string[];
    series_badge?: string;
  }

  interface DiscoveredDomainsMap {
    hdplay?: string;
    vega?: string;
    filmyfly?: string;
    hdhub4u?: string;
    arrowtv?: string;
    framextv?: string;
    alrounderlive?: string;
    updatedAt: number;
  }

  let persistedDiscoveredDomains: DiscoveredDomainsMap = { updatedAt: 0 };
  let onDiscoveredDomainUpdate: ((domains: DiscoveredDomainsMap) => void) | null = null;

  function recordDiscoveredDomain(
    key: 'hdplay' | 'vega' | 'filmyfly' | 'hdhub4u' | 'arrowtv' | 'framextv' | 'alrounderlive',
    origin: string
  ): void {
    const clean = origin.replace(/\/+$/, '');
    if (!clean || persistedDiscoveredDomains[key] === clean) return;
    persistedDiscoveredDomains = {
      ...persistedDiscoveredDomains,
      [key]: clean,
      updatedAt: Date.now(),
    };
    onDiscoveredDomainUpdate?.(persistedDiscoveredDomains);
  }

  const HDPLAY_CANDIDATES = [
    'https://hdplay4u.net',
    'https://hdplay4u.net',
    'https://hdplay4u.cc',
    'https://hdplay4u.to',
    'https://hdplay4u.lol',
    'https://hdplay4u.vip',
    'https://hdplay4u.in',
    'https://hdplay4u.live',
    'https://hdplay4u.club',
  ];
  let cachedHdPlayOrigin: { origin: string; expiresAt: number } | null = null;
  let hdPlayOriginInflight: Promise<string> | null = null;
  let hdPlayUnavailableUntil = 0;

  function getCurrentHdPlayOrigin(): string {
    return cachedHdPlayOrigin?.origin || persistedDiscoveredDomains.hdplay || 'https://hdplay4u.net';
  }

  async function resolveActiveHdPlayDomain(forceRefresh = false): Promise<string> {
    if (!forceRefresh && cachedHdPlayOrigin && cachedHdPlayOrigin.expiresAt > Date.now()) {
      return cachedHdPlayOrigin.origin;
    }
    if (!forceRefresh && hdPlayUnavailableUntil > Date.now()) {
      return getCurrentHdPlayOrigin();
    }
    if (hdPlayOriginInflight && !forceRefresh) {
      return hdPlayOriginInflight;
    }

    hdPlayOriginInflight = (async () => {
      const candidates = Array.from(
        new Set(
          [
            cachedHdPlayOrigin?.origin,
            persistedDiscoveredDomains.hdplay,
            ...HDPLAY_CANDIDATES,
          ].filter((x): x is string => Boolean(x))
        )
      );
      const found = await raceFirstTruthy(
        candidates.slice(0, 6).map((cand) => async () => {
          try {
            const r = await safeExternalFetch(
              `${cand}/api/search.php?page=1`,
              {
                headers: { 'User-Agent': DM_UA, Accept: 'application/json' },
                signal: AbortSignal.timeout(2800),
              },
              3
            );
            if (!r.ok) return null;
            const data = (await r.json().catch(() => null)) as { items?: unknown[] } | null;
            if (data && Array.isArray(data.items) && data.items.length > 0) {
              return new URL(r.url || cand).origin;
            }
          } catch {
            // Ignore failed HDPlay probe
          }
          return null;
        })
      );
      if (found) {
        hdPlayUnavailableUntil = 0;
        cachedHdPlayOrigin = { origin: found, expiresAt: Date.now() + 25 * 60 * 1000 };
        recordDiscoveredDomain('hdplay', found);
        return found;
      }
      hdPlayUnavailableUntil = Date.now() + 10 * 60 * 1000;
      const fallback = getCurrentHdPlayOrigin();
      cachedHdPlayOrigin = { origin: fallback, expiresAt: Date.now() + 10 * 60 * 1000 };
      return fallback;
    })();

    try {
      return await hdPlayOriginInflight;
    } finally {
      hdPlayOriginInflight = null;
    }
  }

  // --- Auto-Rotating Domain Resolvers: ArrowTV, FrameXTV & AllrounderLive ---
  const ARROWTV_CANDIDATES = [
    'https://arrowtv.net',
    'https://arrowtv.app',
    'https://arrowtv.live',
    'https://arrowtv.pro',
    'https://arrowtv.cc',
    'https://arrowtv.to',
    'https://arrowtv.tv',
  ];
  const FRAMEXTV_CANDIDATES = [
    'https://framextv.app',
    'https://framextv.fun',
    'https://framextv.pro',
    'https://framextv.tech',
    'https://framextv.tv',
    'https://framextv.live',
    'https://framextv.cc',
  ];
  const ALROUNDERLIVE_CANDIDATES = [
    'https://alrounderlive.in',
    'https://allrounderlive.live',
    'https://allrounderlive.com',
    'https://matchdekho.in',
    'https://allrounderlive.in',
  ];

  let cachedArrowTvOrigin: { origin: string; expiresAt: number } | null = null;
  let arrowTvOriginInflight: Promise<string> | null = null;
  let arrowTvUnavailableUntil = 0;

  let cachedFrameXTvOrigin: { origin: string; expiresAt: number } | null = null;
  let frameXTvOriginInflight: Promise<string> | null = null;
  let frameXTvUnavailableUntil = 0;

  let cachedAlrounderLiveOrigin: { origin: string; expiresAt: number } | null = null;
  let alrounderLiveOriginInflight: Promise<string> | null = null;
  let alrounderLiveUnavailableUntil = 0;

  function getCurrentArrowTvOrigin(): string {
    return cachedArrowTvOrigin?.origin || persistedDiscoveredDomains.arrowtv || 'https://arrowtv.net';
  }
  function getCurrentFrameXTvOrigin(): string {
    return cachedFrameXTvOrigin?.origin || persistedDiscoveredDomains.framextv || 'https://framextv.app';
  }
  function getCurrentAlrounderLiveOrigin(): string {
    return (
      cachedAlrounderLiveOrigin?.origin ||
      persistedDiscoveredDomains.alrounderlive ||
      'https://alrounderlive.in'
    );
  }

  function extractCanonicalOrigin(html: string, fallbackUrl: string): string {
    try {
      const m = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["'](https?:\/\/[^"']+)["']/i);
      if (m && m[1]) {
        return new URL(m[1]).origin;
      }
    } catch {
      // Ignore invalid canonical URL
    }
    try {
      return new URL(fallbackUrl).origin;
    } catch {
      return '';
    }
  }

  async function resolveActiveArrowTvDomain(forceRefresh = false): Promise<string> {
    if (!forceRefresh && cachedArrowTvOrigin && cachedArrowTvOrigin.expiresAt > Date.now()) {
      return cachedArrowTvOrigin.origin;
    }
    if (!forceRefresh && arrowTvUnavailableUntil > Date.now()) {
      return getCurrentArrowTvOrigin();
    }
    if (arrowTvOriginInflight && !forceRefresh) return arrowTvOriginInflight;
    arrowTvOriginInflight = (async () => {
      const candidates = Array.from(
        new Set(
          [
            cachedArrowTvOrigin?.origin,
            persistedDiscoveredDomains.arrowtv,
            ...ARROWTV_CANDIDATES,
          ].filter((x): x is string => Boolean(x))
        )
      );
      const found = await raceFirstTruthy(
        candidates.slice(0, 7).map((cand) => async () => {
          try {
            const r = await safeExternalFetch(
              `${cand}/`,
              {
                headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
                signal: AbortSignal.timeout(4500),
              },
              4
            );
            if (!r.ok) return null;
            const html = await r.text();
            if (/arrowtv|\/watch\/movie\/\d+|\/movie\/\d+/i.test(html)) {
              return extractCanonicalOrigin(html, r.url || cand) || new URL(r.url || cand).origin;
            }
          } catch {
            // Ignore failed ArrowTV probe
          }
          return null;
        })
      );
      if (found) {
        arrowTvUnavailableUntil = 0;
        cachedArrowTvOrigin = { origin: found, expiresAt: Date.now() + 90 * 60 * 1000 };
        recordDiscoveredDomain('arrowtv', found);
        return found;
      }
      arrowTvUnavailableUntil = Date.now() + 5 * 60 * 1000;
      const fallback = getCurrentArrowTvOrigin();
      cachedArrowTvOrigin = { origin: fallback, expiresAt: Date.now() + 5 * 60 * 1000 };
      return fallback;
    })();
    try {
      return await arrowTvOriginInflight;
    } finally {
      arrowTvOriginInflight = null;
    }
  }

  async function resolveActiveFrameXTvDomain(forceRefresh = false): Promise<string> {
    if (!forceRefresh && cachedFrameXTvOrigin && cachedFrameXTvOrigin.expiresAt > Date.now()) {
      return cachedFrameXTvOrigin.origin;
    }
    if (!forceRefresh && frameXTvUnavailableUntil > Date.now()) {
      return getCurrentFrameXTvOrigin();
    }
    if (frameXTvOriginInflight && !forceRefresh) return frameXTvOriginInflight;
    frameXTvOriginInflight = (async () => {
      const candidates = Array.from(
        new Set(
          [
            cachedFrameXTvOrigin?.origin,
            persistedDiscoveredDomains.framextv,
            ...FRAMEXTV_CANDIDATES,
          ].filter((x): x is string => Boolean(x))
        )
      );
      const found = await raceFirstTruthy(
        candidates.slice(0, 7).map((cand) => async () => {
          try {
            const r = await safeExternalFetch(
              `${cand}/`,
              {
                headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
                signal: AbortSignal.timeout(4500),
              },
              4
            );
            if (!r.ok) return null;
            const html = await r.text();
            if (/framextv|\/embed\//i.test(html)) {
              return extractCanonicalOrigin(html, r.url || cand) || new URL(r.url || cand).origin;
            }
          } catch {
            // Ignore failed FrameXTV probe
          }
          return null;
        })
      );
      if (found) {
        frameXTvUnavailableUntil = 0;
        cachedFrameXTvOrigin = { origin: found, expiresAt: Date.now() + 90 * 60 * 1000 };
        recordDiscoveredDomain('framextv', found);
        return found;
      }
      frameXTvUnavailableUntil = Date.now() + 5 * 60 * 1000;
      const fallback = getCurrentFrameXTvOrigin();
      cachedFrameXTvOrigin = { origin: fallback, expiresAt: Date.now() + 5 * 60 * 1000 };
      return fallback;
    })();
    try {
      return await frameXTvOriginInflight;
    } finally {
      frameXTvOriginInflight = null;
    }
  }

  async function resolveActiveAlrounderLiveDomain(forceRefresh = false): Promise<string> {
    if (!forceRefresh && cachedAlrounderLiveOrigin && cachedAlrounderLiveOrigin.expiresAt > Date.now()) {
      return cachedAlrounderLiveOrigin.origin;
    }
    if (!forceRefresh && alrounderLiveUnavailableUntil > Date.now()) {
      return getCurrentAlrounderLiveOrigin();
    }
    if (alrounderLiveOriginInflight && !forceRefresh) return alrounderLiveOriginInflight;
    alrounderLiveOriginInflight = (async () => {
      const candidates = Array.from(
        new Set(
          [
            cachedAlrounderLiveOrigin?.origin,
            persistedDiscoveredDomains.alrounderlive,
            ...ALROUNDERLIVE_CANDIDATES,
          ].filter((x): x is string => Boolean(x))
        )
      );
      const found = await raceFirstTruthy(
        candidates.slice(0, 7).map((cand) => async () => {
          try {
            const r = await safeExternalFetch(
              `${cand}/api/cricket.json`,
              {
                headers: { 'User-Agent': DM_UA, Accept: 'application/json' },
                signal: AbortSignal.timeout(4000),
              },
              3
            );
            if (r.ok) {
              const txt = await r.text();
              if (txt.includes('dashStreams') || txt.includes('hlsStreams') || txt.includes('slug')) {
                return new URL(r.url || cand).origin;
              }
            }
            const hr = await safeExternalFetch(
              `${cand}/`,
              {
                headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
                signal: AbortSignal.timeout(4000),
              },
              3
            );
            if (!hr.ok) return null;
            const html = await hr.text();
            if (/allrounderlive|alrounderlive|matchdekho|cricket\.json/i.test(html)) {
              return extractCanonicalOrigin(html, hr.url || cand) || new URL(hr.url || cand).origin;
            }
          } catch {
            // Ignore failed AllrounderLive probe
          }
          return null;
        })
      );
      if (found) {
        alrounderLiveUnavailableUntil = 0;
        cachedAlrounderLiveOrigin = { origin: found, expiresAt: Date.now() + 45 * 60 * 1000 };
        recordDiscoveredDomain('alrounderlive', found);
        return found;
      }
      alrounderLiveUnavailableUntil = Date.now() + 3 * 60 * 1000;
      const fallback = getCurrentAlrounderLiveOrigin();
      cachedAlrounderLiveOrigin = { origin: fallback, expiresAt: Date.now() + 3 * 60 * 1000 };
      return fallback;
    })();
    try {
      return await alrounderLiveOriginInflight;
    } finally {
      alrounderLiveOriginInflight = null;
    }
  }

  const hdPlayCache = new Map<string, { expiresAt: number; payload: { items: unknown[]; hasMore: boolean; pages: number } }>();
  const hdPlayStreamCache = new Map<
    string,
    {
      expiresAt: number;
      data: {
        m3u8Url: string;
        rvHosts: string[];
        title: string;
        episodeTitle?: string;
        posterUrl?: string;
        origin: string;
      };
    }
  >();
  const hdPlayStreamInflight = new Map<
    string,
    Promise<{
      m3u8Url: string;
      rvHosts: string[];
      title: string;
      episodeTitle?: string;
      posterUrl?: string;
      origin: string;
    } | null>
  >();
  const hdPlaySeriesEpisodesCache = new Map<
    string,
    { expiresAt: number; episodes: NonNullable<ReturnType<typeof mapHdPlayEpisodeToVideo>>[] }
  >();
  const hdPlaySeriesEpisodesInflight = new Map<
    string,
    Promise<NonNullable<ReturnType<typeof mapHdPlayEpisodeToVideo>>[]>
  >();

  function matchesSearchQueryStrict(query: string, title: string, extraText = ''): boolean {
    const cleanQ = query.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    if (!cleanQ) return true;
    const normTitle = title.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    const normExtra = extraText.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    if (normTitle.includes(cleanQ)) return true;
    const tokens = cleanQ.split(' ').filter((t) => t.length >= 2 || /^\d+$/.test(t));
    if (tokens.length === 0) return normTitle.includes(cleanQ) || normExtra.includes(cleanQ);
    const titleWords = normTitle.split(' ');
    const titleAllHit = tokens.every((tok) =>
      normTitle.includes(tok) || titleWords.some((w) => w.startsWith(tok))
    );
    if (titleAllHit) return true;
    if (cleanQ.length >= 4 && tokens.length >= 2) {
      const combined = `${normTitle} ${normExtra}`;
      return tokens.every((tok) => combined.includes(tok));
    }
    return false;
  }

  function scoreSearchTitleRelevance(query: string, title: string): number {
    const cleanQ = query.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    if (!cleanQ) return 0;
    const normTitle = title.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
    if (normTitle === cleanQ) return 120;
    if (normTitle.startsWith(cleanQ)) return 95;
    if (normTitle.includes(cleanQ)) return 75;
    const tokens = cleanQ.split(' ').filter((t) => t.length >= 2 || /^\d+$/.test(t));
    if (tokens.length === 0) return 0;
    const hits = tokens.filter((t) => normTitle.includes(t)).length;
    return Math.round((hits / tokens.length) * 60);
  }

  const HDPLAY_SEAL_SALT = 'f7329be5140bfa12d1865b74cb5b39a310bf83344e86a977dce89065d549f926';

  function extractBalancedJsonAt(html: string, marker: string): Record<string, unknown> | null {
    const idx = html.indexOf(marker);
    if (idx < 0) return null;
    const start = html.indexOf('{', idx + marker.length);
    if (start < 0) return null;
    let depth = 0;
    let inStr = false;
    let esc = false;
    const maxEnd = Math.min(html.length, start + 250_000);
    for (let i = start; i < maxEnd; i++) {
      const c = html[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else {
        if (c === '"') inStr = true;
        else if (c === '{') depth++;
        else if (c === '}') {
          depth--;
          if (depth === 0) {
            try {
              return JSON.parse(html.slice(start, i + 1)) as Record<string, unknown>;
            } catch {
              return null;
            }
          }
        }
      }
    }
    return null;
  }

  function decryptHdPlaySeal(k: { s?: string; c?: string; m?: number; b?: string }): Array<[Array<string | number>, unknown]> {
    if (!k?.s || !k?.c || !k?.b) return [];
    const maxN = Math.min(Math.max(1, Number(k.m) || 200_000), 350_000);
    let foundN = -1;
    for (let n = 0; n <= maxN; n++) {
      const digest = crypto.createHash('sha256').update(`${k.s}${n}`).digest('hex');
      if (digest === k.c) {
        foundN = n;
        break;
      }
    }
    if (foundN < 0) return [];
    const key = crypto.createHash('sha256').update(`${k.s}:${foundN}:${HDPLAY_SEAL_SALT}`).digest();
    const cipher = Buffer.from(k.b, 'base64');
    const out = Buffer.allocUnsafe(cipher.length);
    const cbuf = Buffer.allocUnsafe(4);
    for (let off = 0, ctr = 0; off < cipher.length; off += 32, ctr++) {
      cbuf.writeUInt32BE(ctr, 0);
      const blk = crypto.createHash('sha256').update(Buffer.concat([key, cbuf])).digest();
      const limit = Math.min(32, cipher.length - off);
      for (let j = 0; j < limit; j++) {
        out[off + j] = cipher[off + j] ^ blk[j];
      }
    }
    const parsed = JSON.parse(out.toString('utf8'));
    return Array.isArray(parsed) ? (parsed as Array<[Array<string | number>, unknown]>) : [];
  }

  async function resolveHdPlayDirectStream(
    keyOrId: string,
    opts?: { season?: number; episode?: number; forceFresh?: boolean; expectedTitle?: string }
  ): Promise<{
    m3u8Url: string;
    rvHosts: string[];
    title: string;
    episodeTitle?: string;
    posterUrl?: string;
    origin: string;
  } | null> {
    const cleanKey = keyOrId.trim().toLowerCase();
    if (!/^(?:tt\d{6,10}|tmdb-(?:tv|movie)-\d+)$/.test(cleanKey)) return null;
    const sNum = opts?.season && Number.isFinite(opts.season) ? Math.max(1, Math.floor(opts.season)) : 0;
    const eNum = opts?.episode && Number.isFinite(opts.episode) ? Math.max(1, Math.floor(opts.episode)) : 0;
    const cacheKey = `${cleanKey}:${sNum}:${eNum}`;

    if (!opts?.forceFresh) {
      const cached = hdPlayStreamCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        if (
          opts?.expectedTitle &&
          cached.data.title &&
          cached.data.title !== cleanKey &&
          !/^tt\d{6,10}$/.test(cleanKey) &&
          !isStrictTitleMatch(cached.data.title, opts.expectedTitle)
        ) {
          return null;
        }
        return cached.data;
      }
    }
    const inflight = hdPlayStreamInflight.get(cacheKey);
    if (inflight) return inflight;

    const work = (async () => {
      const tryPaths =
        sNum > 0 && eNum > 0
          ? [`/series/${cleanKey}/s-${sNum}/ep-${eNum}`, `/series/${cleanKey}`]
          : cleanKey.startsWith('tmdb-tv-')
          ? [`/series/${cleanKey}`]
          : [`/${cleanKey}`, `/series/${cleanKey}`];

      const discoveredOrigin = await resolveActiveHdPlayDomain().catch(() => 'https://hdplay4u.net');
      const originsToTry = Array.from(
        new Set(['https://hdplay4u.net', discoveredOrigin].filter((o) => !/hdplay4u\.live/i.test(o)))
      );

      for (const origin of originsToTry) {
        for (const relPath of tryPaths) {
          try {
            const pageUrl = `${origin}${relPath}`;
            await assertSafeExternalUrl(pageUrl);
            const resp = await safeExternalFetch(
              pageUrl,
              {
                headers: { 'User-Agent': DM_UA, Accept: 'text/html', Referer: `${origin}/` },
                signal: AbortSignal.timeout(6500),
              },
              3
            );
            if (!resp.ok) continue;
            const effectiveOrigin = new URL(resp.url || origin).origin;
            const html = await resp.text();
            const playObj = extractBalancedJsonAt(html, 'window.__PA_PLAY__ =');
            if (!playObj) continue;

            const itemObj = (playObj.item ?? {}) as Record<string, unknown>;
            const streamsArr = Array.isArray(playObj.streams) ? (playObj.streams as Array<Record<string, unknown>>) : [];
            let m3u8Url =
              (typeof streamsArr[0]?.m3u8_url === 'string' && streamsArr[0].m3u8_url.trim()) ||
              (typeof itemObj.video_url === 'string' && itemObj.video_url.trim()) ||
              '';
            let rvHosts: string[] = [];

            const seal = playObj.k as { s?: string; c?: string; m?: number; b?: string } | undefined;
            if (seal && typeof seal === 'object' && seal.b) {
              const patches = decryptHdPlaySeal(seal);
              for (const [pth, val] of patches) {
                const keyPath = pth.join('.');
                if (keyPath === 'p.rv' && Array.isArray(val)) {
                  rvHosts = val.filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u));
                } else if (
                  sNum > 0 &&
                  eNum > 0 &&
                  keyPath === `c.seasons.${sNum}.episodes.${eNum}.hls` &&
                  typeof val === 'string' &&
                  /^https?:\/\//i.test(val)
                ) {
                  m3u8Url = val;
                } else if (
                  !m3u8Url &&
                  (keyPath === 'p.streams.0.m3u8_url' || keyPath === 'p.item.video_url' || keyPath === 'c.hls') &&
                  typeof val === 'string' &&
                  /^https?:\/\//i.test(val)
                ) {
                  m3u8Url = val;
                }
              }
            }

            if (!m3u8Url || !/^https?:\/\//i.test(m3u8Url)) continue;
            await assertSafeExternalUrl(m3u8Url);
            const itemImdbId =
              typeof itemObj.imdb_id === 'string' ? itemObj.imdb_id.trim().toLowerCase() : '';
            // Strict identity verification: reject upstream redirects to a different IMDb title
            if (/^tt\d{6,10}$/.test(cleanKey) && itemImdbId && itemImdbId !== cleanKey) {
              continue;
            }
            const title =
              (typeof itemObj.show_title === 'string' && itemObj.show_title.trim()) ||
              (typeof itemObj.title === 'string' && itemObj.title.trim()) ||
              cleanKey;
            if (
              opts?.expectedTitle &&
              !itemImdbId &&
              title !== cleanKey &&
              !isStrictTitleMatch(title, opts.expectedTitle)
            ) {
              continue;
            }
            const episodeTitle =
              typeof itemObj.episode_title === 'string' ? itemObj.episode_title.trim() : undefined;
            const posterUrl =
              (typeof itemObj.poster === 'string' && itemObj.poster.trim()) ||
              (typeof itemObj.thumbnail === 'string' && itemObj.thumbnail.trim()) ||
              undefined;

            const result = {
              m3u8Url,
              rvHosts,
              title,
              episodeTitle,
              posterUrl,
              origin: effectiveOrigin,
            };
            hdPlayStreamCache.set(cacheKey, {
              expiresAt: Date.now() + 90 * 60 * 1000,
              data: result,
            });
            return result;
          } catch {
            // Try next path or origin
          }
        }
      }
      return null;
    })();

    hdPlayStreamInflight.set(cacheKey, work);
    try {
      return await work;
    } finally {
      hdPlayStreamInflight.delete(cacheKey);
    }
  }

  function mapHdPlayEpisodeToVideo(opts: {
    seriesKey: string;
    showTitle: string;
    season: number;
    episode: number;
    epTitle: string;
    overview?: string;
    runtime?: string;
    posterUrl?: string;
    category?: string;
    channel?: string;
  }) {
    const cleanKey = opts.seriesKey.trim().toLowerCase();
    const s = Math.max(1, Math.floor(opts.season));
    const ep = Math.max(1, Math.floor(opts.episode));
    const title = `${opts.showTitle} S${String(s).padStart(2, '0')} · EP ${ep}${
      opts.epTitle && !/^episode\s*\d+$/i.test(opts.epTitle.trim()) ? ` — ${opts.epTitle.trim()}` : ''
    }`;
    const hlsUrl = `/api/stream/hdplay/${encodeURIComponent(cleanKey)}.m3u8?s=${s}&ep=${ep}`;
    const sourceUrl = `${getCurrentHdPlayOrigin()}/series/${cleanKey}/s-${s}/ep-${ep}`;
    const isImdb = /^tt\d{6,10}$/.test(cleanKey);

    const servers: Array<{
      id: string;
      label: string;
      embedUrl: string;
      sourceUrl: string;
      sourceHost: string;
      kind: 'video' | 'iframe';
      quality: string;
      codec?: string;
    }> = [
      {
        id: `srv-hp4u-hls-${cleanKey}-s${s}e${ep}`,
        label: 'Server 1 · Direct HLS (Hindi HD · No Block)',
        embedUrl: hlsUrl,
        sourceUrl,
        sourceHost: 'openframe-direct',
        kind: 'video',
        quality: '1080p',
        codec: 'HLS',
      },
    ];
    if (isImdb) {
      const fxOrigin = getCurrentFrameXTvOrigin();
      servers.push({
        id: `srv-fx-${cleanKey}-s${s}e${ep}`,
        label: 'Backup Server · FrameXTV HD',
        embedUrl: `${fxOrigin}/embed/tv/${cleanKey}/${s}/${ep}`,
        sourceUrl,
        sourceHost: new URL(fxOrigin).hostname,
        kind: 'iframe',
        quality: '1080p',
      });
    }

    return {
      id: `hp4u-${cleanKey}-s${s}e${ep}`,
      title,
      year: '2026',
      imdbId: isImdb ? cleanKey : undefined,
      category: opts.category || 'TV Shows',
      duration: opts.runtime || 'Full Episode',
      channel: opts.channel || 'OpenFrame TV · Hindi HD',
      servers,
      downloads: [],
      posterUrl: opts.posterUrl,
      fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
      description: opts.overview || `${title} — Direct instant HLS stream inside CinePulse.`,
      addedAt: new Date().toISOString().slice(0, 10),
      published: true,
    };
  }

  async function fetchHdPlay4uSeriesEpisodes(
    seriesKey: string,
    showTitleOverride?: string,
    category = 'TV Shows'
  ): Promise<NonNullable<ReturnType<typeof mapHdPlayEpisodeToVideo>>[]> {
    const cleanKey = seriesKey.trim().toLowerCase();
    if (!/^(?:tt\d{6,10}|tmdb-tv-\d+)$/.test(cleanKey)) return [];
    const cacheKey = `${cleanKey}:${category}`;
    const cached = hdPlaySeriesEpisodesCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.episodes;
    }
    const inflight = hdPlaySeriesEpisodesInflight.get(cacheKey);
    if (inflight) return inflight;

    const work = (async () => {
      try {
        const origin = await resolveActiveHdPlayDomain().catch(() => getCurrentHdPlayOrigin());
        const pageUrl = `${origin}/series/${cleanKey}`;
        await assertSafeExternalUrl(pageUrl);
        const res = await safeExternalFetch(
          pageUrl,
          {
            headers: { 'User-Agent': DM_UA, Accept: 'text/html', Referer: `${origin}/` },
            signal: AbortSignal.timeout(7000),
          },
          3
        );
        if (!res.ok) return [];
        const html = await res.text();
        const playObj = extractBalancedJsonAt(html, 'window.__PA_PLAY__ =');
        const itemObj = (playObj?.item ?? {}) as Record<string, unknown>;
        const showTitle =
          showTitleOverride ||
          (typeof itemObj.show_title === 'string' && itemObj.show_title.trim()) ||
          'Series';
        const fallbackPoster =
          (typeof itemObj.poster === 'string' && itemObj.poster.trim()) ||
          (typeof itemObj.thumbnail === 'string' && itemObj.thumbnail.trim()) ||
          undefined;

        const out: NonNullable<ReturnType<typeof mapHdPlayEpisodeToVideo>>[] = [];
        const seenEp = new Set<string>();
        const epRe =
          /<a[^>]*class="[^"]*\bep\b[^"]*"[^>]*data-s="(\d+)"[^>]*data-ep="(\d+)"[^>]*href="[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
        let em: RegExpExecArray | null;
        while ((em = epRe.exec(html)) !== null) {
          const s = Number(em[1]);
          const ep = Number(em[2]);
          const body = em[3];
          if (!Number.isFinite(s) || !Number.isFinite(ep)) continue;
          const key = `${s}-${ep}`;
          if (seenEp.has(key)) continue;
          seenEp.add(key);

          const stillMatch = body.match(/background-image\s*:\s*url\(['"]?([^'")]+)['"]?\)/i);
          const epNameRaw =
            body.match(/<h[34][^>]*>([\s\S]*?)<\/h[34]>/i)?.[1] ||
            body.match(/class="[^"]*ep-t[^"]*"[^>]*>([\s\S]*?)<\/[^>]+>/i)?.[1] ||
            '';
          const descRaw = body.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] || '';
          const rtRaw = body.match(/class="[^"]*\brt\b[^"]*"[^>]*>([\s\S]*?)<\/[^>]+>/i)?.[1] || '';

          const epTitle = decodeHtmlEntities(epNameRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
          const overview = decodeHtmlEntities(descRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
          const runtime = decodeHtmlEntities(rtRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
          const poster = stillMatch?.[1] ? decodeHtmlEntities(stillMatch[1]) : fallbackPoster;

          out.push(
            mapHdPlayEpisodeToVideo({
              seriesKey: cleanKey,
              showTitle,
              season: s,
              episode: ep,
              epTitle,
              overview,
              runtime: runtime || 'Full Episode',
              posterUrl: poster,
              category,
            })
          );
        }

        // Fallback if current episode wasn't listed inside <a class="ep">
        const curS = Number(itemObj.season || 0);
        const curEp = Number(itemObj.episode || 0);
        if (curS > 0 && curEp > 0 && !seenEp.has(`${curS}-${curEp}`)) {
          out.unshift(
            mapHdPlayEpisodeToVideo({
              seriesKey: cleanKey,
              showTitle,
              season: curS,
              episode: curEp,
              epTitle: typeof itemObj.episode_title === 'string' ? itemObj.episode_title : '',
              overview: typeof itemObj.overview === 'string' ? itemObj.overview : undefined,
              posterUrl: fallbackPoster,
              category,
            })
          );
        }

        // Sort newest season/episode first
        out.sort((a, b) => {
          const ma = a.id.match(/-s(\d+)e(\d+)$/);
          const mb = b.id.match(/-s(\d+)e(\d+)$/);
          const sa = ma ? Number(ma[1]) * 10000 + Number(ma[2]) : 0;
          const sb = mb ? Number(mb[1]) * 10000 + Number(mb[2]) : 0;
          return sb - sa;
        });

        if (out.length > 0) {
          hdPlaySeriesEpisodesCache.set(cacheKey, {
            expiresAt: Date.now() + 20 * 60 * 1000,
            episodes: out,
          });
        }
        return out;
      } catch {
        return [];
      }
    })();

    hdPlaySeriesEpisodesInflight.set(cacheKey, work);
    try {
      return await work;
    } finally {
      hdPlaySeriesEpisodesInflight.delete(cacheKey);
    }
  }

  function mapHdPlayItemToVideo(raw: HdPlay4uApiItem, forcedCategory?: string) {
    const watchSlug = String(raw.watch || '').replace(/^\/(?:watch|series)\//i, '').trim().toLowerCase();
    const rawKey = String(raw.imdb_id || raw.imdb || raw.key || watchSlug || '').trim().toLowerCase();
    const rawTitle = String(raw.title || '').trim();
    if (!/^(?:tt\d{6,10}|tmdb-(?:tv|movie)-\d+)$/.test(rawKey) || !rawTitle) return null;
    if (BLOCKED_ADULT_RE.test(rawTitle) || BLOCKED_ADULT_RE.test(String(raw.overview || ''))) return null;
    if (isNonMovieTrailerOrNewsTitle(rawTitle)) return null;

    const rawLangs = Array.isArray(raw.langs) ? raw.langs.map((l) => String(l).trim().toLowerCase()) : [];
    const industryJoined = Array.isArray(raw.industry_names) ? raw.industry_names.join(' ') : '';
    if (
      rawLangs.length > 0 &&
      !rawLangs.some((l) => l === 'hi' || l.startsWith('hi-') || l.includes('hindi')) &&
      !/\b(bollywood|bhojpuri|hindi|dubbed)\b/i.test(`${rawTitle} ${raw.overview || ''} ${industryJoined}`)
    ) {
      return null;
    }

    const isSeries = raw.media_type === 'series' || String(raw.watch || '').startsWith('/series/') || rawKey.startsWith('tmdb-tv-');
    const genres = Array.isArray(raw.genre_names) ? raw.genre_names.map((g) => g.toLowerCase()) : [];
    const category =
      forcedCategory ||
      (isSeries
        ? 'Series'
        : genres.includes('animation')
        ? 'Animation'
        : genres.some((g) => g.includes('sci-fi') || g.includes('science fiction'))
        ? 'Sci-Fi'
        : 'Hindi Dub');

    const langs = Array.isArray(raw.langs) && raw.langs.length > 0 ? raw.langs.slice(0, 6).join(', ').toUpperCase() : 'HI';
    const quality = raw.quality || '1080p';
    const hpOrigin = getCurrentHdPlayOrigin();
    const hpHost = hpOrigin.replace(/^https?:\/\//i, '');
    const isImdb = /^tt\d{6,10}$/.test(rawKey);
    const verifiedMirrors = isImdb
      ? buildThirdPartyStreamingMirrors(rawKey, isSeries).map((m) => ({
          id: m.id,
          label: m.label,
          embedUrl: m.embedUrl,
          sourceUrl: m.sourceUrl,
          sourceHost: m.sourceHost,
          kind: m.kind,
          quality: m.quality || quality,
        }))
      : [];
    const hpEmbedUrl = isSeries ? `${hpOrigin}/series/${rawKey}?embed=1` : `${hpOrigin}/${rawKey}`;
    const hpWatchUrl = isSeries ? `${hpOrigin}/series/${rawKey}` : `${hpOrigin}/watch/${rawKey}`;
    const hpDirectHlsUrl = `/api/stream/hdplay/${encodeURIComponent(rawKey)}.m3u8`;
    const industryLabel = Array.isArray(raw.industry_names) && raw.industry_names[0]
      ? raw.industry_names[0]
      : 'HD Cinema';
    const ratingVal = (raw as { rating?: string | number }).rating;

    return {
      id: `hp4u-${rawKey}`,
      title: rawTitle,
      year: raw.year ? String(raw.year) : '2026',
      imdbId: isImdb ? rawKey : undefined,
      rating: ratingVal ? String(ratingVal) : undefined,
      category,
      duration: raw.runtime || (isSeries ? raw.series_badge || 'Full Series' : 'Full Movie'),
      channel: `${industryLabel} · ${quality}`,
      servers: [
        {
          id: `srv-hp4u-hls-${rawKey}`,
          label: `Server 1 · Direct HLS (${langs})`,
          embedUrl: hpDirectHlsUrl,
          sourceUrl: hpWatchUrl,
          sourceHost: 'openframe-direct',
          kind: 'video' as const,
          quality,
          codec: 'HLS',
        },
        {
          id: `srv-hp4u-${rawKey}`,
          label: `HDPlay4u · ${langs} ${quality}`,
          embedUrl: hpEmbedUrl,
          sourceUrl: hpWatchUrl,
          sourceHost: hpHost,
          kind: 'iframe' as const,
          quality,
        },
        ...verifiedMirrors,
      ],
      downloads: [],
      posterUrl: raw.poster || raw.poster_sm || raw.poster_url || raw.backdrop || undefined,
      fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
      description:
        (raw.overview && raw.overview.trim()) ||
        `${rawTitle} — Watch full ${isSeries ? 'web series' : 'movie'} in ${quality} (${langs} audio).`,
      addedAt: new Date().toISOString().slice(0, 10),
      published: true,
    };
  }

  async function fetchHdPlay4uHomeHighlights(forcedCategory?: string) {
    const cacheKey = `hp4u:home:${forcedCategory || 'auto'}`;
    const cached = hdPlayCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload.items as NonNullable<ReturnType<typeof mapHdPlayItemToVideo>>[];
    }
    try {
      const hpOrigin = await resolveActiveHdPlayDomain();
      const res = await fetch(`${hpOrigin}/`, {
        headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
        signal: AbortSignal.timeout(7000),
      });
      if (!res.ok) return [];
      const html = await res.text();
      const items: NonNullable<ReturnType<typeof mapHdPlayItemToVideo>>[] = [];
      const seen = new Set<string>();
      const cardRe = /data-title="([^"]+)"[\s\S]{0,600}?<a[^>]+class="poster-link"[^>]+href="\/(watch|series)\/(tt\d{6,10}|tmdb-(?:tv|movie)-\d+)"[\s\S]{0,600}?<img[^>]+src="([^"]+)"/gi;
      const chunks = html.split(/class="poster-card\b/i);
      for (const chunk of chunks.slice(1)) {
        const titleMatch = chunk.match(/data-title="([^"]+)"/i);
        const linkMatch = chunk.match(/href="\/(watch|series)\/(tt\d{6,10}|tmdb-(?:tv|movie)-\d+)"/i);
        const imgMatch = chunk.match(/<img[^>]+src="([^"]+)"/i);
        const yearMatch = chunk.match(/data-year="([^"]+)"/i);
        const qualMatch = chunk.match(/data-quality="([^"]+)"/i);
        const langsMatch = chunk.match(/data-langs="([^"]+)"/i);
        const genresMatch = chunk.match(/data-genres="([^"]+)"/i);
        if (!titleMatch?.[1] || !linkMatch?.[1] || !linkMatch?.[2]) continue;
        const keyId = linkMatch[2].toLowerCase();
        if (seen.has(keyId)) continue;
        seen.add(keyId);
        const mapped = mapHdPlayItemToVideo(
          {
            key: keyId,
            title: decodeHtmlEntities(titleMatch[1]),
            media_type: linkMatch[1].toLowerCase() === 'series' ? 'series' : 'movie',
            watch: `/${linkMatch[1].toLowerCase()}/${keyId}`,
            year: yearMatch?.[1] || '2026',
            quality: qualMatch?.[1] || '1080p',
            langs: langsMatch?.[1] ? langsMatch[1].split(',').map((s) => s.trim()) : ['hi'],
            genre_names: genresMatch?.[1] ? genresMatch[1].split(',').map((s) => s.trim()) : [],
            poster: imgMatch?.[1]?.replace('/w342/', '/w500/') || undefined,
          },
          forcedCategory
        );
        if (mapped) items.push(mapped);
      }
      if (items.length === 0) {
        let m: RegExpExecArray | null;
        while ((m = cardRe.exec(html)) !== null) {
          const keyId = m[3].toLowerCase();
          if (seen.has(keyId)) continue;
          seen.add(keyId);
          const mapped = mapHdPlayItemToVideo(
            {
              key: keyId,
              title: decodeHtmlEntities(m[1]),
              media_type: m[2].toLowerCase() === 'series' ? 'series' : 'movie',
              watch: `/${m[2].toLowerCase()}/${keyId}`,
              poster: m[4].replace('/w342/', '/w500/'),
            },
            forcedCategory
          );
          if (mapped) items.push(mapped);
        }
      }
      hdPlayCache.set(cacheKey, { expiresAt: Date.now() + 10 * 60 * 1000, payload: { items, hasMore: false, pages: 1 } });
      return items;
    } catch {
      return [];
    }
  }

  interface HdPlayIndexedEntry {
    item: NonNullable<ReturnType<typeof mapHdPlayItemToVideo>>;
    isSeries: boolean;
    industries: string[];
    genres: string[];
    langs: string[];
    tags: string[];
  }

  let hdPlayMasterCache: { expiresAt: number; entries: HdPlayIndexedEntry[] } | null = null;
  let hdPlayMasterInflight: Promise<HdPlayIndexedEntry[]> | null = null;

  async function queryHdPlay4uRawApi(
    paramsObj: Record<string, string>
  ): Promise<{ rawItems: HdPlay4uApiItem[]; pages: number }> {
    if (hdPlayUnavailableUntil > Date.now()) {
      return { rawItems: [], pages: 1 };
    }
    const params = new URLSearchParams(paramsObj);
    const hpOrigin = await resolveActiveHdPlayDomain();
    if (hdPlayUnavailableUntil > Date.now()) {
      return { rawItems: [], pages: 1 };
    }
    const apiRes = await fetch(`${hpOrigin}/api/search.php?${params.toString()}`, {
      headers: {
        'User-Agent': DM_UA,
        Accept: 'application/json',
        Referer: `${hpOrigin}/`,
      },
      signal: AbortSignal.timeout(3500),
    });
    if (!apiRes.ok) {
      if (apiRes.status >= 500 || apiRes.status === 404 || apiRes.status === 403) {
        cachedHdPlayOrigin = null;
        hdPlayUnavailableUntil = Date.now() + 8 * 60 * 1000;
      }
      return { rawItems: [], pages: 1 };
    }
    const data = (await apiRes.json()) as { items?: HdPlay4uApiItem[]; pages?: number };
    return {
      rawItems: Array.isArray(data.items) ? data.items : [],
      pages: Number(data.pages) || 1,
    };
  }

  async function queryHdPlay4uSearchApi(
    paramsObj: Record<string, string>,
    forcedCategory?: string
  ): Promise<{ items: NonNullable<ReturnType<typeof mapHdPlayItemToVideo>>[]; pages: number }> {
    const { rawItems, pages } = await queryHdPlay4uRawApi(paramsObj);
    const mapped = rawItems
      .map((it) => mapHdPlayItemToVideo(it, forcedCategory))
      .filter((it): it is NonNullable<typeof it> => Boolean(it));
    return { items: mapped, pages };
  }

  async function getHdPlay4uMasterIndex(): Promise<HdPlayIndexedEntry[]> {
    if (hdPlayMasterCache && hdPlayMasterCache.expiresAt > Date.now()) {
      return hdPlayMasterCache.entries;
    }
    if (hdPlayMasterInflight) return hdPlayMasterInflight;

    hdPlayMasterInflight = (async () => {
      const byId = new Map<string, HdPlayIndexedEntry>();
      const ingestRaw = (rawList: HdPlay4uApiItem[], tagHint?: string) => {
        for (const raw of rawList) {
          const item = mapHdPlayItemToVideo(raw);
          if (!item) continue;
          const existing = byId.get(item.id);
          if (existing) {
            if (tagHint && !existing.tags.includes(tagHint)) {
              existing.tags.push(tagHint);
            }
            continue;
          }
          const isSeries =
            item.category === 'Series' ||
            raw.media_type === 'series' ||
            String(raw.watch || '').startsWith('/series/');
          byId.set(item.id, {
            item,
            isSeries,
            industries: Array.isArray(raw.industry_names)
              ? raw.industry_names.map((s) => s.toLowerCase())
              : [],
            genres: Array.isArray(raw.genre_names)
              ? raw.genre_names.map((s) => s.toLowerCase())
              : [],
            langs: Array.isArray(raw.langs) ? raw.langs.map((s) => s.toLowerCase()) : [],
            tags: tagHint ? [tagHint] : [],
          });
        }
      };

      const fetchAllPagesForFilter = async (
        baseParams: Record<string, string>,
        maxPagesCap: number,
        tagHint?: string
      ) => {
        const first = await queryHdPlay4uRawApi({ ...baseParams, page: '1' }).catch(() => ({
          rawItems: [],
          pages: 1,
        }));
        ingestRaw(first.rawItems, tagHint);
        const totalP = Math.min(maxPagesCap, Math.max(1, first.pages));
        const pageNums: number[] = [];
        for (let p = 2; p <= totalP; p++) pageNums.push(p);
        for (let i = 0; i < pageNums.length; i += 8) {
          const batch = pageNums.slice(i, i + 8);
          const settled = await Promise.all(
            batch.map((p) =>
              queryHdPlay4uRawApi({ ...baseParams, page: String(p) }).catch(() => ({
                rawItems: [],
                pages: 1,
              }))
            )
          );
          for (const res of settled) ingestRaw(res.rawItems, tagHint);
        }
      };

      await Promise.all([
        fetchAllPagesForFilter({ tag: 'netflix', lang: 'hi' }, 15, 'netflix'),
        fetchAllPagesForFilter({ tag: 'netflix' }, 12, 'netflix'),
        fetchAllPagesForFilter({ tag: 'jiohotstar', lang: 'hi' }, 14, 'jiohotstar'),
        fetchAllPagesForFilter({ tag: 'jiohotstar' }, 12, 'jiohotstar'),
        fetchAllPagesForFilter({ tag: 'hotstar', lang: 'hi' }, 8, 'jiohotstar'),
        fetchAllPagesForFilter({}, 30),
        fetchAllPagesForFilter({ lang: 'hi' }, 45),
        fetchAllPagesForFilter({ lang: 'hi', type: 'series' }, 15),
        fetchAllPagesForFilter({ industry: 'bollywood' }, 12),
        fetchAllPagesForFilter({ industry: 'hollywood', lang: 'hi' }, 12),
        fetchAllPagesForFilter({ industry: 'tollywood', lang: 'hi' }, 10),
      ]);

      const entries = Array.from(byId.values());
      if (entries.length > 0) {
        hdPlayMasterCache = { expiresAt: Date.now() + 20 * 60 * 1000, entries };
      }
      return entries;
    })();

    try {
      return await hdPlayMasterInflight;
    } finally {
      hdPlayMasterInflight = null;
    }
  }

  function matchesHdPlayCategory(entry: HdPlayIndexedEntry, cat: string): boolean {
    if (!cat || cat === 'all') return true;
    const hay = `${entry.item.title} ${entry.item.description} ${entry.industries.join(' ')} ${entry.genres.join(' ')} ${entry.tags.join(' ')}`.toLowerCase();
    switch (cat) {
      case 'netflix':
        return entry.tags.includes('netflix') || /\bnetflix\b/.test(hay);
      case 'hotstar':
      case 'jiohotstar':
        return (
          entry.tags.includes('jiohotstar') ||
          entry.tags.includes('hotstar') ||
          /\b(jiohotstar|hotstar|jiocinema|jio\s*cinema|disney\+)\b/.test(hay)
        );
      case 'webseries':
        return entry.isSeries;
      case 'bollywood':
        return entry.industries.some((i) => i.includes('bollywood')) || /\bbollywood\b/.test(hay);
      case 'hollywood':
        return entry.industries.some((i) => i.includes('hollywood')) || /\bhollywood\b/.test(hay);
      case 'south':
        return (
          entry.industries.some((i) => /tollywood|kollywood|mollywood|sandalwood|south/i.test(i)) ||
          /\b(south|telugu|tamil|malayalam|kannada)\b/.test(hay)
        );
      case 'action':
        return entry.genres.some((g) => g.includes('action'));
      case 'thriller':
        return entry.genres.some((g) => g.includes('thriller') || g.includes('crime') || g.includes('mystery'));
      case 'comedy':
        return entry.genres.some((g) => g.includes('comedy'));
      case 'horror':
        return entry.genres.some((g) => g.includes('horror'));
      case 'anime':
        return entry.genres.some((g) => g.includes('animation') || g.includes('anime'));
      case 'punjabi':
        return entry.langs.includes('pa') || /\bpunjabi\b/.test(hay);
      case 'bhojpuri_movies':
        return entry.langs.includes('bho') || /\bbhojpuri\b/.test(hay);
      case 'ott_hits':
        return entry.tags.length > 0 || entry.isSeries || /\b(netflix|jiohotstar|hotstar|prime|jiocinema)\b/.test(hay);
      default:
        return true;
    }
  }

  async function fetchHdPlay4uCatalog(opts: {
    q?: string;
    cat?: string;
    letter?: string;
    year?: string;
    page?: number;
    forcedCategory?: string;
  }): Promise<{
    items: ReturnType<typeof mapHdPlayItemToVideo> extends (infer T) | null ? NonNullable<T>[] : never[];
    hasMore: boolean;
    pages: number;
    totalCount?: number;
  }> {
    const q = (opts.q ?? '').trim();
    const cat = (opts.cat ?? 'all').trim().toLowerCase();
    const letter = (opts.letter ?? 'ALL').trim().toUpperCase();
    const year = (opts.year ?? 'ALL').trim();
    const page = Math.max(1, Math.min(60, Number(opts.page) || 1));

    const cacheKey = `hp4u:v4:${cat}:${letter}:${year}:${page}:${q.toLowerCase()}`;
    const cached = hdPlayCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload as {
        items: ReturnType<typeof mapHdPlayItemToVideo> extends (infer T) | null ? NonNullable<T>[] : never[];
        hasMore: boolean;
        pages: number;
        totalCount?: number;
      };
    }

    try {
      let merged: NonNullable<ReturnType<typeof mapHdPlayItemToVideo>>[] = [];
      let totalPages = 1;
      let totalCount = 0;

      if (letter !== 'ALL' || (year && year !== 'ALL')) {
        const [master, liveSearch, netflixRes, hotstarRes] = await Promise.all([
          getHdPlay4uMasterIndex(),
          q || (letter !== 'ALL' && letter !== '0-9' && page === 1)
            ? queryHdPlay4uSearchApi({ q: q || letter, page: '1' }, opts.forcedCategory).catch(() => ({
                items: [],
                pages: 1,
              }))
            : Promise.resolve({ items: [], pages: 1 }),
          cat === 'netflix'
            ? queryHdPlay4uSearchApi({ tag: 'netflix', page: String(Math.min(page, 12)) }, opts.forcedCategory).catch(() => ({ items: [], pages: 1 }))
            : Promise.resolve({ items: [], pages: 1 }),
          cat === 'hotstar' || cat === 'jiohotstar' || cat === 'ott_hits'
            ? queryHdPlay4uSearchApi({ tag: 'jiohotstar', page: String(Math.min(page, 9)) }, opts.forcedCategory).catch(() => ({ items: [], pages: 1 }))
            : Promise.resolve({ items: [], pages: 1 }),
        ]);

        const qLower = q.toLowerCase();
        const filteredMaster = master
          .filter((e) => matchesHdPlayCategory(e, cat))
          .filter((e) => matchesAZLetter(e.item.title, letter))
          .filter((e) => matchesYearFilter(e.item.year, e.item.title, year))
          .filter((e) => !qLower || `${e.item.title} ${e.item.description}`.toLowerCase().includes(qLower))
          .map((e) => (opts.forcedCategory ? { ...e.item, category: opts.forcedCategory } : e.item));

        const seen = new Set<string>();
        const combined: NonNullable<ReturnType<typeof mapHdPlayItemToVideo>>[] = [];
        for (const it of [
          ...netflixRes.items,
          ...hotstarRes.items,
          ...filteredMaster,
          ...liveSearch.items,
        ]) {
          if (!matchesAZLetter(it.title, letter)) continue;
          if (!matchesYearFilter(it.year, it.title, year)) continue;
          if (qLower && !`${it.title} ${it.description}`.toLowerCase().includes(qLower)) continue;
          if (!seen.has(it.id)) {
            seen.add(it.id);
            combined.push(it);
          }
        }
        if (letter !== 'ALL') {
          combined.sort((a, b) => a.title.localeCompare(b.title));
        } else {
          combined.sort((a, b) => Number(b.year || 0) - Number(a.year || 0));
        }
        totalCount = combined.length;
        const pageSize = 24;
        totalPages = Math.max(1, Math.ceil(combined.length / pageSize));
        merged = combined.slice((page - 1) * pageSize, page * pageSize);
      } else if (q) {
        const [res, master] = await Promise.all([
          queryHdPlay4uSearchApi({ q, page: String(page) }, opts.forcedCategory),
          page === 1 ? getHdPlay4uMasterIndex().catch(() => []) : Promise.resolve([]),
        ]);
        const strictPool = [...res.items, ...master.filter((e) => matchesHdPlayCategory(e, cat)).map((e) => (opts.forcedCategory ? { ...e.item, category: opts.forcedCategory } : e.item))]
          .filter((it) => matchesSearchQueryStrict(q, it.title, it.description));
        const seen = new Set<string>();
        const deduped: NonNullable<ReturnType<typeof mapHdPlayItemToVideo>>[] = [];
        for (const it of strictPool) {
          if (!seen.has(it.id)) {
            seen.add(it.id);
            deduped.push(it);
          }
        }
        deduped.sort((a, b) => scoreSearchTitleRelevance(q, b.title) - scoreSearchTitleRelevance(q, a.title));
        merged = deduped;
        totalPages = Math.max(1, Math.ceil(merged.length / 24));
        totalCount = merged.length;
      } else if (cat === 'all') {
        const [homeItems, hiRes, hiSeriesRes] = await Promise.all([
          page === 1 ? fetchHdPlay4uHomeHighlights(opts.forcedCategory) : Promise.resolve([]),
          queryHdPlay4uSearchApi({ lang: 'hi', page: String(page) }, opts.forcedCategory).catch(() => ({ items: [], pages: 1 })),
          queryHdPlay4uSearchApi({ lang: 'hi', type: 'series', page: String(page) }, opts.forcedCategory).catch(() => ({ items: [], pages: 1 })),
        ]);
        const seen = new Set<string>();
        for (const it of [...homeItems, ...hiRes.items, ...hiSeriesRes.items]) {
          if (!seen.has(it.id)) {
            seen.add(it.id);
            merged.push(it);
          }
        }
        totalPages = Math.max(hiRes.pages, hiSeriesRes.pages);
        totalCount = Math.max(hdPlayMasterCache?.entries.length ?? 0, totalPages * 24);
      } else if (cat === 'netflix') {
        const netHiRes = await queryHdPlay4uSearchApi({ tag: 'netflix', lang: 'hi', page: String(page) }, opts.forcedCategory).catch(() => ({ items: [], pages: 1 }));
        const seen = new Set<string>();
        for (const it of netHiRes.items) {
          if (!seen.has(it.id)) {
            seen.add(it.id);
            merged.push(it);
          }
        }
        totalPages = netHiRes.pages;
        totalCount = totalPages * 24;
      } else if (cat === 'south') {
        const [tagRes, tollyRes, kollyRes] = await Promise.all([
          queryHdPlay4uSearchApi({ tag: 'south', lang: 'hi', page: String(page) }, opts.forcedCategory).catch(() => ({ items: [], pages: 1 })),
          queryHdPlay4uSearchApi({ industry: 'tollywood', lang: 'hi', page: String(page) }, opts.forcedCategory).catch(() => ({ items: [], pages: 1 })),
          queryHdPlay4uSearchApi({ industry: 'kollywood', lang: 'hi', page: String(page) }, opts.forcedCategory).catch(() => ({ items: [], pages: 1 })),
        ]);
        const seen = new Set<string>();
        for (const it of [...tagRes.items, ...tollyRes.items, ...kollyRes.items]) {
          if (!seen.has(it.id)) {
            seen.add(it.id);
            merged.push(it);
          }
        }
        totalPages = Math.max(tagRes.pages, tollyRes.pages, kollyRes.pages);
      } else if (cat === 'hotstar' || cat === 'jiohotstar') {
        const [jioHiRes, hotTagRes] = await Promise.all([
          queryHdPlay4uSearchApi({ tag: 'jiohotstar', lang: 'hi', page: String(page) }, opts.forcedCategory).catch(() => ({ items: [], pages: 1 })),
          queryHdPlay4uSearchApi({ tag: 'hotstar', lang: 'hi', page: String(page) }, opts.forcedCategory).catch(() => ({ items: [], pages: 1 })),
        ]);
        const seen = new Set<string>();
        for (const it of [...jioHiRes.items, ...hotTagRes.items]) {
          if (!seen.has(it.id)) {
            seen.add(it.id);
            merged.push(it);
          }
        }
        totalPages = Math.max(jioHiRes.pages, hotTagRes.pages);
        totalCount = totalPages * 24;
      } else if (cat === 'ott_hits') {
        const [jioRes, netRes, primeRes] = await Promise.all([
          queryHdPlay4uSearchApi({ tag: 'jiohotstar', lang: 'hi', page: String(page) }, opts.forcedCategory).catch(() => ({ items: [], pages: 1 })),
          queryHdPlay4uSearchApi({ tag: 'netflix', lang: 'hi', page: String(page) }, opts.forcedCategory).catch(() => ({ items: [], pages: 1 })),
          queryHdPlay4uSearchApi({ tag: 'prime-video', lang: 'hi', page: String(page) }, opts.forcedCategory).catch(() => ({ items: [], pages: 1 })),
        ]);
        const seen = new Set<string>();
        for (const it of [...jioRes.items, ...netRes.items, ...primeRes.items]) {
          if (!seen.has(it.id)) {
            seen.add(it.id);
            merged.push(it);
          }
        }
        totalPages = Math.max(jioRes.pages, netRes.pages, primeRes.pages);
      } else {
        const filterParams: Record<string, string> = { page: String(page), lang: 'hi' };
        switch (cat) {
          case 'bollywood':
            filterParams.industry = 'bollywood';
            break;
          case 'hollywood':
            filterParams.industry = 'hollywood';
            break;
          case 'webseries':
            filterParams.type = 'series';
            break;
          case 'action':
            filterParams.genre = 'action';
            break;
          case 'thriller':
            filterParams.genre = 'thriller';
            break;
          case 'comedy':
            filterParams.genre = 'comedy';
            break;
          case 'horror':
            filterParams.genre = 'horror';
            break;
          case 'anime':
            filterParams.genre = 'animation';
            break;
          case 'punjabi':
            filterParams.lang = 'pa';
            break;
          case 'bhojpuri_movies':
            filterParams.lang = 'bho';
            break;
          default:
            filterParams.lang = 'hi';
            break;
        }
        const res = await queryHdPlay4uSearchApi(filterParams, opts.forcedCategory);
        merged = res.items;
        totalPages = res.pages;
      }

      const payload = {
        items: merged,
        hasMore: page < totalPages && merged.length > 0,
        pages: totalPages,
        totalCount,
      };
      hdPlayCache.set(cacheKey, { expiresAt: Date.now() + 10 * 60 * 1000, payload });
      return payload;
    } catch {
      return { items: [], hasMore: false, pages: 1, totalCount: 0 };
    }
  }

  app.get('/api/hdplay/catalog', async (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const cat = typeof req.query.cat === 'string' ? req.query.cat.trim().toLowerCase() : 'all';
    const letter = typeof req.query.letter === 'string' ? req.query.letter.trim().toUpperCase() : 'ALL';
    const year = typeof req.query.year === 'string' ? req.query.year.trim() : 'ALL';
    const page = Math.max(1, Math.min(60, Number(req.query.page) || 1));
    const result = await fetchHdPlay4uCatalog({ q, cat, letter, year, page });
    res.json({
      items: result.items,
      page,
      hasMore: result.hasMore,
      pages: result.pages,
      totalCount: result.totalCount ?? result.items.length,
    });
  });

  // ============================================================================
  // VegaMovies Dynamic Rotating-Domain Auto-Resolver, Scraper & Fast Streamer
  // ============================================================================
  const VEGA_STATIC_CANDIDATES = [
    'https://vegamovies29.co.in',
    'https://vegamovies30.co.in',
    'https://vegamovies31.co.in',
    'https://vegamovies32.co.in',
    'https://vegamovies33.co.in',
    'https://vegamovies34.co.in',
    'https://vegamovies35.co.in',
    'https://vegamovies36.co.in',
    'https://vegamovies37.co.in',
    'https://vegamovies38.co.in',
    'https://vegamovies39.co.in',
    'https://vegamovies40.co.in',
    'https://vegamovies28.co.in',
    'https://vegamovies.nl',
    'https://vegamovies.dad',
    'https://vegamovies.to',
    'https://vegamovies.rs',
    'https://vegamovies.ms',
    'https://vegamovies.lol',
    'https://vegamovies.cfd',
    'https://vegamovies.store',
    'https://vegamovies.vip',
    'https://vegamovies.mov',
    'https://vegamovies.tv',
    'https://vegamovies.cc',
    'https://vegamovies.sx',
    'https://vegamovies.bz',
    'https://vegamovies.re',
    'https://vegamovies.se',
    'https://vegamovies.ink',
    'https://vegamovies.club',
    'https://vegamovies.live',
    'https://vegamovies.hot',
    'https://vegamovies.ws',
    'https://vegamovies.lat',
    'https://vegamovies.click',
    'https://vegamovies.cam',
  ];
  let cachedVegaOrigin: { origin: string; expiresAt: number } | null = null;
  let vegaOriginInflight: Promise<string> | null = null;
  const vegaCatalogCache = new Map<string, { expiresAt: number; payload: { items: unknown[]; hasMore: boolean; domain: string } }>();
  const vegaPostCache = new Map<
    string,
    {
      expiresAt: number;
      data: {
        title: string;
        year: string;
        posterUrl?: string;
        imdbId?: string;
        description: string;
        isSeries: boolean;
        nexdriveLinks: Array<{ label: string; url: string }>;
        hdPlayEmbed?: { embedUrl: string; sourceUrl: string };
      };
    }
  >();
  const vegaStreamUrlCache = new Map<string, { url: string; filename?: string; expiresAt: number }>();
  const vegaStreamInflight = new Map<string, Promise<{ url: string; qualityLabel: string } | null>>();
  const vegaNexdriveCache = new Map<string, { links: Array<{ label: string; url: string }>; expiresAt: number }>();
  let customStreamMirrorOrigin = '';
  let customAppOrigin = '';

  function decodeHtmlEntities(input: string): string {
    return input
      .replace(/&#038;|&amp;/g, '&')
      .replace(/&#8211;|&ndash;/g, '-')
      .replace(/&#8217;|&#039;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function buildVegaCandidateOrigins(): string[] {
    const out = new Set<string>();
    if (customStreamMirrorOrigin) out.add(customStreamMirrorOrigin);
    if (cachedVegaOrigin?.origin) out.add(cachedVegaOrigin.origin);
    if (persistedDiscoveredDomains.vega) out.add(persistedDiscoveredDomains.vega);
    for (const c of VEGA_STATIC_CANDIDATES) out.add(c);
    // Probe forward and backward numbered domains if current origin uses vegamovies<N>.<tld>
    const currentOrigin = cachedVegaOrigin?.origin || persistedDiscoveredDomains.vega || '';
    const m = currentOrigin.match(/vegamovies(\d+)\.([a-z.]+)$/i);
    if (m) {
      const baseNum = Number(m[1]);
      const tld = m[2];
      for (let d = baseNum + 1; d <= baseNum + 10; d++) {
        out.add(`https://vegamovies${d}.${tld}`);
      }
    }
    return Array.from(out);
  }

  function looksLikeVegaHtml(html: string): boolean {
    return /post-item|entry-title|vegamovies|uploads\/posts\/covers|IndStreamPlayer/i.test(html);
  }

  async function resolveActiveVegaDomain(forceRefresh = false): Promise<string> {
    if (!forceRefresh && cachedVegaOrigin && cachedVegaOrigin.expiresAt > Date.now()) {
      return cachedVegaOrigin.origin;
    }
    if (vegaOriginInflight && !forceRefresh) {
      return vegaOriginInflight;
    }
    vegaOriginInflight = (async () => {
      const candidates = buildVegaCandidateOrigins();
      const probeCandidate = async (candidate: string): Promise<string | null> => {
        try {
          const resp = await safeExternalFetch(candidate, {
            headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
            signal: AbortSignal.timeout(3800),
          }, 4);
          if (!resp.ok) return null;
          const html = (await resp.text()).slice(0, 120000);
          if (!looksLikeVegaHtml(html)) return null;
          const finalOrigin = new URL(resp.url || candidate).origin;
          const canonMatch = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["'](https?:\/\/[^"']+)["']/i);
          let chosenOrigin = finalOrigin;
          if (canonMatch?.[1]) {
            try {
              const canonUrl = new URL(canonMatch[1]);
              if (/vegamovies/i.test(canonUrl.hostname)) {
                chosenOrigin = canonUrl.origin;
              }
            } catch {
              // Keep finalOrigin
            }
          }
          return chosenOrigin;
        } catch {
          return null;
        }
      };

      for (let i = 0; i < candidates.length; i += 6) {
        const batch = candidates.slice(i, i + 6);
        const results = await Promise.all(batch.map((c) => probeCandidate(c)));
        const winner = results.find(Boolean);
        if (winner) {
          cachedVegaOrigin = { origin: winner, expiresAt: Date.now() + 15 * 60 * 1000 };
          recordDiscoveredDomain('vega', winner);
          return winner;
        }
      }
      const fallback = cachedVegaOrigin?.origin || persistedDiscoveredDomains.vega || 'https://vegamovies29.co.in';
      cachedVegaOrigin = { origin: fallback, expiresAt: Date.now() + 2 * 60 * 1000 };
      return fallback;
    })();
    try {
      return await vegaOriginInflight;
    } finally {
      vegaOriginInflight = null;
    }
  }

  function normalizeVegaPath(rawPathOrUrl: string): string {
    const trimmed = rawPathOrUrl.trim();
    if (!trimmed) return '/';
    if (/^https?:\/\//i.test(trimmed)) {
      try {
        const parsed = new URL(trimmed);
        return `${parsed.pathname}${parsed.search}` || '/';
      } catch {
        return '/';
      }
    }
    return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  }

  function cleanVegaDisplayTitle(rawTitle: string): string {
    const decoded = decodeHtmlEntities(rawTitle);
    return sanitizeExternalTitle(
      decoded
        .replace(/\b(720p|480p|1080p|2160p|4k|x264|x265|10bit|hevc|web-?dl|webrip|hdrip|hdtc|bluray|dvdrip|brrip|esubs|hc-esubs|all episodes|ep-\d+\s*added)\b/gi, ' ')
        .replace(/\s*[-–|]+\s*(?=[-–|\[]|$)/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .replace(/\s*[-–|]+\s*$/g, '')
        .trim()
    );
  }

  function inferVegaCategory(rawTitle: string, forcedCategory?: string): string {
    if (forcedCategory) return forcedCategory;
    const t = rawTitle.toLowerCase();
    if (/season(?:\s*\d+)?\b|s\d{1,2}\s*e\d{1,2}|\bs\d{1,2}\b|all\s*episodes?|ep[-–]?\d+|web\s*series/i.test(t)) return 'Series';
    if (/anime|animated|cartoon|animation/i.test(t)) return 'Animation';
    if (/sci-?fi|marvel|avengers|hollywood/i.test(t)) return 'Sci-Fi';
    return 'Hindi Dub';
  }

  function parseVegaArticlesFromHtml(html: string, origin: string, forcedCategory?: string) {
    const items: Array<{
      id: string;
      title: string;
      year: string;
      category: string;
      duration: string;
      channel: string;
      servers: Array<{
        id: string;
        label: string;
        embedUrl: string;
        sourceUrl: string;
        sourceHost: string;
        kind: 'video' | 'iframe';
        quality: string;
      }>;
      downloads: Array<{ label: string; url: string; quality?: string }>;
      posterUrl?: string;
      fallbackGradient: string;
      description: string;
      addedAt: string;
      published: boolean;
    }> = [];
    const seenIds = new Set<string>();
    const articleRe = /<article\b[^>]*class="[^"]*post-item[^"]*"[^>]*>([\s\S]*?)<\/article>/gi;
    let m: RegExpExecArray | null;
    while ((m = articleRe.exec(html)) !== null) {
      const block = m[1];
      const hrefMatch =
        block.match(/<a[^>]+data-post-id="(\d+)"[^>]+href="([^"]+)"[^>]*title="([^"]+)"/i) ||
        block.match(/<a[^>]+href="([^"]+)"[^>]*title="([^"]+)"/i);
      if (!hrefMatch) continue;
      const postId = hrefMatch.length === 4 ? hrefMatch[1] : '';
      const rawHref = hrefMatch.length === 4 ? hrefMatch[2] : hrefMatch[1];
      const rawTitle = decodeHtmlEntities(hrefMatch.length === 4 ? hrefMatch[3] : hrefMatch[2]);
      if (!rawHref || !rawTitle || BLOCKED_ADULT_RE.test(rawTitle)) continue;

      const postPath = normalizeVegaPath(rawHref);
      const idNumMatch = postPath.match(/\/(\d+)-/);
      const stableId = `vega-${postId || idNumMatch?.[1] || Buffer.from(postPath).toString('base64url').slice(0, 12)}`;
      if (seenIds.has(stableId)) continue;
      seenIds.add(stableId);

      const badgeMatch = block.match(/<span[^>]*class="[^"]*video-label[^"]*"[^>]*>([^<]+)<\/span>/i);
      const qualityBadge = decodeHtmlEntities(badgeMatch?.[1] ?? 'HD') || 'HD';
      const imgMatch =
        block.match(/<img[^>]+(?:data-src|src)="([^"]+)"/i) ||
        block.match(/<img[^>]+src='([^']+)'/i);
      const rawImg = imgMatch?.[1]?.trim() || '';
      const posterPath = rawImg ? normalizeVegaPath(rawImg) : '';
      const posterUrl = posterPath
        ? `/api/vega/poster?path=${encodeURIComponent(posterPath)}`
        : undefined;

      const yearMatch = rawTitle.match(/\b(19\d\d|20[0-2]\d)\b/);
      const year = yearMatch?.[1] ?? '2026';
      const cleanTitle = cleanVegaDisplayTitle(rawTitle) || rawTitle;
      const category = inferVegaCategory(rawTitle, forcedCategory);
      const sourceUrl = new URL(postPath, origin).toString();
      const streamUrl = `/api/vegamovies/stream?path=${encodeURIComponent(postPath)}&title=${encodeURIComponent(cleanTitle)}`;

      items.push({
        id: stableId,
        title: cleanTitle,
        year,
        category,
        duration: category === 'Series' ? 'Full Series' : 'Full Movie',
        channel: `Cinema HD · ${qualityBadge}`,
        servers: [
          {
            id: `srv-vega-${stableId}`,
            label: `Server 1 · Direct HD (${qualityBadge})`,
            embedUrl: streamUrl,
            sourceUrl,
            sourceHost: 'vegamovies',
            kind: 'video',
            quality: qualityBadge,
          },
        ],
        downloads: [],
        posterUrl,
        fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
        description: `${decodeHtmlEntities(rawTitle)} — Watch full ${category === 'Series' ? 'series' : 'movie'} directly in CinePulse.`,
        addedAt: new Date().toISOString().slice(0, 10),
        published: true,
      });
    }
    return items;
  }

  let vegaMasterCache: { expiresAt: number; items: ReturnType<typeof parseVegaArticlesFromHtml>; domain: string } | null = null;
  let vegaMasterInflight: Promise<{ items: ReturnType<typeof parseVegaArticlesFromHtml>; domain: string }> | null = null;

  async function getVegaMasterIndex(): Promise<{ items: ReturnType<typeof parseVegaArticlesFromHtml>; domain: string }> {
    if (vegaMasterCache && vegaMasterCache.expiresAt > Date.now()) {
      return { items: vegaMasterCache.items, domain: vegaMasterCache.domain };
    }
    if (vegaMasterInflight) return vegaMasterInflight;

    vegaMasterInflight = (async () => {
      const origin = await resolveActiveVegaDomain();
      const targetUrls: string[] = [
        `${origin}/`,
        `${origin}/page/2/`,
        `${origin}/page/3/`,
        `${origin}/page/4/`,
        `${origin}/page/5/`,
        `${origin}/page/6/`,
        `${origin}/page/7/`,
        `${origin}/page/8/`,
        `${origin}/page/9/`,
        `${origin}/page/10/`,
        `${origin}/bollywood-movies/`,
        `${origin}/bollywood-movies/page/2/`,
        `${origin}/bollywood-movies/page/3/`,
        `${origin}/hollywood-movies/`,
        `${origin}/hollywood-movies/page/2/`,
        `${origin}/hollywood-movies/page/3/`,
        `${origin}/dual-audio-hindi-english-movies/south-indian-dubbed-movies-download/`,
        `${origin}/dual-audio-hindi-english-movies/south-indian-dubbed-movies-download/page/2/`,
        `${origin}/dual-audio-hindi-english-movies/south-indian-dubbed-movies-download/page/3/`,
        `${origin}/web-series/`,
        `${origin}/web-series/page/2/`,
        `${origin}/web-series/page/3/`,
      ];

      const seen = new Set<string>();
      const allItems: ReturnType<typeof parseVegaArticlesFromHtml> = [];
      let effectiveOrigin = origin;

      for (let i = 0; i < targetUrls.length; i += 6) {
        const batch = targetUrls.slice(i, i + 6);
        const settled = await Promise.all(
          batch.map(async (u) => {
            try {
              const resp = await safeExternalFetch(u, {
                headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
                signal: AbortSignal.timeout(6500),
              }, 4);
              if (!resp.ok) return [];
              const html = await resp.text();
              if (!looksLikeVegaHtml(html)) return [];
              effectiveOrigin = new URL(resp.url || origin).origin;
              return parseVegaArticlesFromHtml(html, effectiveOrigin);
            } catch {
              return [];
            }
          })
        );
        for (const list of settled) {
          for (const it of list) {
            if (!seen.has(it.id)) {
              seen.add(it.id);
              allItems.push(it);
            }
          }
        }
      }

      if (allItems.length > 0) {
        vegaMasterCache = { expiresAt: Date.now() + 15 * 60 * 1000, items: allItems, domain: effectiveOrigin };
      }
      return { items: allItems, domain: effectiveOrigin };
    })();

    try {
      return await vegaMasterInflight;
    } finally {
      vegaMasterInflight = null;
    }
  }

  async function fetchVegaMoviesCatalog(opts: {
    q?: string;
    cat?: string;
    letter?: string;
    year?: string;
    page?: number;
    forcedCategory?: string;
  }): Promise<{ items: ReturnType<typeof parseVegaArticlesFromHtml>; hasMore: boolean; domain: string; totalCount?: number }> {
    const q = (opts.q ?? '').trim();
    const cat = (opts.cat ?? 'all').trim().toLowerCase();
    const letter = (opts.letter ?? 'ALL').trim().toUpperCase();
    const year = (opts.year ?? 'ALL').trim();
    const page = Math.max(1, Math.min(25, Number(opts.page) || 1));
    const cacheKey = `vega:v3:${cat}:${letter}:${year}:${page}:${q.toLowerCase()}`;
    const cached = vegaCatalogCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload as { items: ReturnType<typeof parseVegaArticlesFromHtml>; hasMore: boolean; domain: string; totalCount?: number };
    }

    const buildTargetUrl = (origin: string, searchStory = q) => {
      if (searchStory) {
        return `${origin}/?do=search&subaction=search&story=${encodeURIComponent(searchStory)}&search_start=${page}`;
      }
      const catPathMap: Record<string, string> = {
        bollywood: '/bollywood-movies/',
        south: '/dual-audio-hindi-english-movies/south-indian-dubbed-movies-download/',
        webseries: '/web-series/',
        netflix: '/web-series/',
        hotstar: '/bollywood-movies/',
        hollywood: '/hollywood-movies/',
        thriller: '/thriller/',
        action: '/action/',
        comedy: '/comedy/',
        horror: '/horror/',
        anime: '/animation/',
      };
      const basePath = catPathMap[cat] || '/';
      return page > 1 ? `${origin}${basePath.replace(/\/+$/, '')}/page/${page}/` : `${origin}${basePath}`;
    };

    if (letter !== 'ALL' || (year && year !== 'ALL')) {
      const origin = await resolveActiveVegaDomain();
      const yearSearchTerm = /^\d{4}$/.test(year) ? year : '';
      const searchTerm = [q, yearSearchTerm, letter !== 'ALL' && letter !== '0-9' ? letter : '']
        .filter(Boolean)
        .join(' ')
        .trim();
      const [master, liveSearchItems] = await Promise.all([
        getVegaMasterIndex().catch(() => ({ items: [], domain: origin })),
        (async () => {
          if (!searchTerm || page > 3) return [];
          try {
            const resp = await safeExternalFetch(buildTargetUrl(origin, searchTerm), {
              headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
              signal: AbortSignal.timeout(6500),
            }, 4);
            if (!resp.ok) return [];
            const html = await resp.text();
            if (!looksLikeVegaHtml(html)) return [];
            return parseVegaArticlesFromHtml(html, new URL(resp.url || origin).origin, opts.forcedCategory);
          } catch {
            return [];
          }
        })(),
      ]);

      const qLower = q.toLowerCase();
      const catMatches = (it: ReturnType<typeof parseVegaArticlesFromHtml>[number]) => {
        if (!cat || cat === 'all' || cat === 'ott_hits' || cat === 'hotstar') return true;
        const hay = `${it.title} ${it.description} ${it.category}`.toLowerCase();
        if (cat === 'webseries' || cat === 'netflix') return it.category === 'Series' || /season|series|ep-|netflix/.test(hay);
        if (cat === 'anime') return it.category === 'Animation' || /anime|animation|cartoon/.test(hay);
        if (cat === 'south') return /south|telugu|tamil|malayalam|kannada/.test(hay);
        if (cat === 'bollywood') return /bollywood|hindi movie/.test(hay);
        if (cat === 'hollywood') return /hollywood|english/.test(hay);
        if (cat === 'punjabi') return /punjabi/.test(hay);
        if (cat === 'bhojpuri_movies') return /bhojpuri/.test(hay);
        return hay.includes(cat);
      };

      const seen = new Set<string>();
      const matched: ReturnType<typeof parseVegaArticlesFromHtml> = [];
      for (const it of [...liveSearchItems, ...master.items]) {
        if (!matchesAZLetter(it.title, letter)) continue;
        if (!matchesYearFilter(it.year, it.title, year)) continue;
        if (!catMatches(it)) continue;
        if (qLower && !`${it.title} ${it.description}`.toLowerCase().includes(qLower)) continue;
        if (seen.has(it.id)) continue;
        seen.add(it.id);
        matched.push(opts.forcedCategory ? { ...it, category: opts.forcedCategory } : it);
      }
      if (letter !== 'ALL') {
        matched.sort((a, b) => a.title.localeCompare(b.title));
      }
      const pageSize = 24;
      const sliced = matched.slice((page - 1) * pageSize, page * pageSize);
      const payload = {
        items: sliced,
        hasMore: page * pageSize < matched.length,
        domain: master.domain || origin,
        totalCount: matched.length,
      };
      vegaCatalogCache.set(cacheKey, { expiresAt: Date.now() + 5 * 60 * 1000, payload });
      return payload;
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      const origin = await resolveActiveVegaDomain(attempt > 0);
      const targetUrl = buildTargetUrl(origin);
      try {
        const resp = await safeExternalFetch(targetUrl, {
          headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
          signal: AbortSignal.timeout(7000),
        }, 4);
        if (!resp.ok) {
          cachedVegaOrigin = null;
          continue;
        }
        const effectiveOrigin = new URL(resp.url || origin).origin;
        const html = await resp.text();
        if (!looksLikeVegaHtml(html)) {
          cachedVegaOrigin = null;
          continue;
        }
        cachedVegaOrigin = { origin: effectiveOrigin, expiresAt: Date.now() + 15 * 60 * 1000 };
        const parsedItems = parseVegaArticlesFromHtml(html, effectiveOrigin, opts.forcedCategory);
        const items = q
          ? parsedItems
              .filter((it) => matchesSearchQueryStrict(q, it.title, it.description))
              .sort((a, b) => scoreSearchTitleRelevance(q, b.title) - scoreSearchTitleRelevance(q, a.title))
          : parsedItems;
        const payload = {
          items,
          hasMore: !q && items.length >= 12 && page < 20,
          domain: effectiveOrigin,
          totalCount: q ? items.length : Math.max(vegaMasterCache?.items.length ?? 0, items.length),
        };
        vegaCatalogCache.set(cacheKey, { expiresAt: Date.now() + 5 * 60 * 1000, payload });
        return payload;
      } catch {
        cachedVegaOrigin = null;
      }
    }

    return { items: [], hasMore: false, domain: cachedVegaOrigin?.origin ?? '', totalCount: 0 };
  }

  async function raceFirstTruthy<T>(tasks: Array<() => Promise<T | null>>): Promise<T | null> {
    if (tasks.length === 0) return null;
    return new Promise((resolve) => {
      let pending = tasks.length;
      let settled = false;
      for (const task of tasks) {
        Promise.resolve()
          .then(task)
          .then((res) => {
            if (!settled && res !== null && res !== undefined) {
              settled = true;
              resolve(res);
            }
          })
          .catch(() => {})
          .finally(() => {
            pending -= 1;
            if (!settled && pending <= 0) {
              resolve(null);
            }
          });
      }
    });
  }

  async function resolveFastDlDirectUrl(fastDlUrl: string): Promise<{ url: string; filename?: string } | null> {
    const cacheKey = `fastdl:${fastDlUrl}`;
    const cached = vegaStreamUrlCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { url: cached.url, filename: cached.filename };
    }
    try {
      const pageRes = await safeExternalFetch(fastDlUrl, {
        headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
        signal: AbortSignal.timeout(4500),
      }, 4);
      if (!pageRes.ok) return null;
      const finalFastDlUrl = pageRes.url || fastDlUrl;
      const html = await pageRes.text();
      const btnMatch =
        html.match(/id=["']download-button["'][^>]*href=["']([^"']+)["']/i) ||
        html.match(/href=["']([^"']+)["'][^>]*id=["']download-button["']/i);
      if (!btnMatch?.[1]) return null;
      const rawPrepareHref = decodeHtmlEntities(btnMatch[1]);
      const prepUrl = new URL(rawPrepareHref, finalFastDlUrl);
      prepUrl.searchParams.set('prepare', '1');
      prepUrl.searchParams.set('hash', crypto.randomUUID().replace(/-/g, '').slice(0, 24));
      prepUrl.searchParams.set('cfs', crypto.randomUUID().replace(/-/g, '').slice(0, 16));

      const jsonRes = await safeExternalFetch(prepUrl.toString(), {
        headers: {
          'User-Agent': DM_UA,
          Accept: 'application/json',
          Referer: finalFastDlUrl,
        },
        signal: AbortSignal.timeout(4800),
      }, 3);
      if (!jsonRes.ok) return null;
      const payload = (await jsonRes.json()) as { ok?: boolean; url?: string; filename?: string };
      if (!payload?.ok || !payload.url || !/^https?:\/\//i.test(payload.url)) return null;
      if (payload.filename && /\.(?:zip|rar|7z|tar|gz|iso|apk)(?:\?|$)/i.test(payload.filename)) return null;
      await assertSafeExternalUrl(payload.url);
      vegaStreamUrlCache.set(cacheKey, {
        url: payload.url,
        filename: payload.filename,
        expiresAt: Date.now() + 120 * 60 * 1000,
      });
      return { url: payload.url, filename: payload.filename };
    } catch {
      return null;
    }
  }

  async function resolveNexdriveDirectLinks(nexdriveUrl: string): Promise<Array<{ label: string; url: string }>> {
    const cached = vegaNexdriveCache.get(nexdriveUrl);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.links;
    }
    try {
      const res = await safeExternalFetch(nexdriveUrl, {
        headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
        signal: AbortSignal.timeout(4200),
      }, 4);
      if (!res.ok) return [];
      const html = await res.text();
      const links: Array<{ label: string; url: string }> = [];
      const linkRe = /<a[^>]+href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let m: RegExpExecArray | null;
      while ((m = linkRe.exec(html)) !== null) {
        const href = decodeHtmlEntities(m[1]);
        const text = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, ' '));
        if (/fast-dl\.|gdflix|vcloud|hubcloud|filepress/i.test(href)) {
          links.push({ label: text || 'Fast Direct', url: href });
        }
      }
      if (links.length > 0) {
        vegaNexdriveCache.set(nexdriveUrl, {
          links,
          expiresAt: Date.now() + 20 * 60 * 1000,
        });
      }
      return links;
    } catch {
      return [];
    }
  }

  async function resolveVegaPostDetails(
    postPathOrUrl: string,
    opts?: { skipHdPlayProbe?: boolean; titleHint?: string }
  ) {
    const postPath = normalizeVegaPath(postPathOrUrl);
    const cached = vegaPostCache.get(postPath);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    const fetchVegaPostHtml = async (origin: string, relPath: string): Promise<{ html: string; effectiveOrigin: string } | null> => {
      try {
        const targetUrl = new URL(relPath, origin).toString();
        const resp = await safeExternalFetch(targetUrl, {
          headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
          signal: AbortSignal.timeout(5000),
        }, 4);
        if (!resp.ok) return null;
        const effectiveOrigin = new URL(resp.url || origin).origin;
        const html = await resp.text();
        if (!looksLikeVegaHtml(html)) return null;
        return { html, effectiveOrigin };
      } catch {
        return null;
      }
    };

    for (let attempt = 0; attempt < 2; attempt++) {
      const origin = await resolveActiveVegaDomain(attempt > 0);
      let fetched = await fetchVegaPostHtml(origin, postPath);
      if (!fetched) {
        // Fallback: if post slug moved across rotating domains, search active domain by titleHint or slug words
        const slugWords = postPath
          .replace(/^\/(?:\d+-)?/, '')
          .replace(/\/.*$/, '')
          .replace(/[-_]+/g, ' ')
          .replace(/\b(download|full|movie|hindi|dubbed|720p|480p|1080p|bluray|web-dl)\b/gi, ' ')
          .trim()
          .split(/\s+/)
          .slice(0, 5)
          .join(' ');
        const queryTerm = (opts?.titleHint || slugWords || '').trim();
        if (queryTerm.length >= 3) {
          try {
            const searchRes = await safeExternalFetch(
              `${origin}/?do=search&subaction=search&story=${encodeURIComponent(queryTerm)}`,
              { headers: { 'User-Agent': DM_UA, Accept: 'text/html' }, signal: AbortSignal.timeout(5000) },
              4
            );
            if (searchRes.ok) {
              const sHtml = await searchRes.text();
              const matchedItems = parseVegaArticlesFromHtml(sHtml, origin);
              const strictItem = matchedItems.find((it) => isStrictTitleMatch(it.title, queryTerm));
              const firstServerUrl = strictItem?.servers?.[0]?.sourceUrl;
              if (firstServerUrl) {
                const relocatedPath = normalizeVegaPath(firstServerUrl);
                fetched = await fetchVegaPostHtml(origin, relocatedPath);
              }
            }
          } catch {
            // Ignore search relocation failure
          }
        }
      }
      if (!fetched) {
        cachedVegaOrigin = null;
        continue;
      }

      const { html, effectiveOrigin } = fetched;
      cachedVegaOrigin = { origin: effectiveOrigin, expiresAt: Date.now() + 15 * 60 * 1000 };
      recordDiscoveredDomain('vega', effectiveOrigin);

      const ogTitleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<title>([^<]+)<\/title>/i);
      const rawTitle = decodeHtmlEntities(ogTitleMatch?.[1] ?? '')
        .replace(/\s*[-|–]\s*Vegamovies.*$/i, '')
        .replace(/^Download\s+/i, '')
        .trim();
      const title = cleanVegaDisplayTitle(rawTitle) || opts?.titleHint || 'HD Cinema Stream';
      const yearMatch = rawTitle.match(/\b(19\d\d|20[0-2]\d)\b/);
      const year = yearMatch?.[1] ?? '2026';
      const isSeries = /season\s*\d+|all\s*episodes|ep-\d+|web\s*series/i.test(rawTitle);

      const imdbMatch = html.match(/IndStreamPlayerConfigs[\s\S]{0,240}?src:\s*['"](tt\d{6,10})['"]/i) ||
        html.match(/\b(tt\d{6,10})\b/i);
      const imdbId = imdbMatch?.[1]?.toLowerCase();

      const ogImg = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
        html.match(/<img[^>]+class="[^"]*blog-picture[^"]*"[^>]+src=["']([^"']+)["']/i)?.[1];
      const posterPath = ogImg ? normalizeVegaPath(ogImg) : '';
      const posterUrl = imdbId
        ? `https://images.metahub.space/poster/medium/${imdbId}/img`
        : posterPath
        ? `/api/vega/poster?path=${encodeURIComponent(posterPath)}`
        : undefined;

      const nexdriveLinks: Array<{ label: string; url: string }> = [];
      const nexRe = /<a[^>]+href=["'](https?:\/\/nexdrive\.[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let nm: RegExpExecArray | null;
      while ((nm = nexRe.exec(html)) !== null) {
        const url = decodeHtmlEntities(nm[1]);
        const btnText = decodeHtmlEntities(nm[2].replace(/<[^>]+>/g, ' '));
        const qMatch = btnText.match(/\[([^\]]+)\]/);
        let resolvedTag = qMatch?.[1]?.trim() ?? '';
        if (!resolvedTag) {
          const preCtx = decodeHtmlEntities(
            html.slice(Math.max(0, nm.index - 240), nm.index).replace(/<[^>]+>/g, ' ')
          );
          const resMatch = preCtx.match(/\b(2160p|4k|1080p|720p|480p|360p)\b/gi);
          const sizeMatch = preCtx.match(/(\d+(?:\.\d+)?\s*(?:MB|GB))/gi);
          const parts = [
            resMatch?.[resMatch.length - 1],
            sizeMatch?.[sizeMatch.length - 1],
          ].filter(Boolean);
          if (parts.length > 0) resolvedTag = parts.join(' ');
        }
        if (!nexdriveLinks.some((x) => x.url === url)) {
          nexdriveLinks.push({
            label: resolvedTag ? `Fast Stream (${resolvedTag})` : `Fast Stream ${nexdriveLinks.length + 1}`,
            url,
          });
        }
      }
      const inferApproxMb = (label: string): number => {
        const gb = label.match(/(\d+(?:\.\d+)?)\s*gb/i);
        if (gb) return Number(gb[1]) * 1024;
        const mb = label.match(/(\d+(?:\.\d+)?)\s*mb/i);
        if (mb) return Number(mb[1]);
        if (/480p/i.test(label)) return 450;
        if (/720p/i.test(label)) return 950;
        if (/1080p/i.test(label)) return 1800;
        if (/2160p|4k/i.test(label)) return 4000;
        return 900;
      };
      nexdriveLinks.sort((a, b) => inferApproxMb(a.label) - inferApproxMb(b.label));

      let hdPlayEmbed: { embedUrl: string; sourceUrl: string; isDirectHls?: boolean } | undefined;
      if (imdbId && !opts?.skipHdPlayProbe) {
        try {
          const resolvedHp = await Promise.race([
            resolveHdPlayDirectStream(imdbId, isSeries ? { season: 1, episode: 1 } : undefined),
            new Promise<null>((r) => setTimeout(() => r(null), 2200)),
          ]);
          if (resolvedHp) {
            hdPlayEmbed = {
              embedUrl: `/api/stream/hdplay/${encodeURIComponent(imdbId)}.m3u8${isSeries ? '?s=1&ep=1' : ''}`,
              sourceUrl: `${resolvedHp.origin}${isSeries ? `/series/${imdbId}` : `/watch/${imdbId}`}`,
              isDirectHls: true,
            };
          }
        } catch {
          // Ignore hdplay probe error
        }
      }

      const data = {
        title,
        year,
        posterUrl,
        imdbId,
        description: `${rawTitle || title} — Watch full ${isSeries ? 'series' : 'movie'} directly in CinePulse.`,
        isSeries,
        nexdriveLinks,
        hdPlayEmbed,
      };
      if (!opts?.skipHdPlayProbe || !imdbId) {
        vegaPostCache.set(postPath, { expiresAt: Date.now() + 30 * 60 * 1000, data });
      }
      return data;
    }
    return null;
  }

  const vidaraaStreamCache = new Map<string, { origin: string; streamingUrl: string; expiresAt: number }>();

  const ARCHIVE_EXT_RE = /\.(?:zip|rar|7z|tar|gz|bz2|xz|iso|apk|exe|msi)(?:$|[?"'&#])/i;

  function isArchiveOrNonMediaHeaders(candidateUrl: string, resp: globalThis.Response): boolean {
    if (!resp.ok || !resp.body) return true;
    const finalUrl = resp.url || candidateUrl;
    if (ARCHIVE_EXT_RE.test(candidateUrl) || ARCHIVE_EXT_RE.test(finalUrl)) return true;
    const ctype = (resp.headers.get('content-type') ?? '').toLowerCase();
    const cdisp = (resp.headers.get('content-disposition') ?? '').toLowerCase();
    if (
      ctype.includes('text/html') ||
      ctype.includes('application/json') ||
      ctype.includes('xml') ||
      ctype.includes('application/zip') ||
      ctype.includes('x-zip') ||
      ctype.includes('x-rar') ||
      ctype.includes('x-7z') ||
      ctype.includes('compressed')
    ) {
      return true;
    }
    if (ARCHIVE_EXT_RE.test(cdisp)) return true;
    return false;
  }

  function isArchiveOrHtmlMagic(bytes: Uint8Array): boolean {
    if (bytes.length >= 4) {
      // ZIP (PK\x03\x04 / PK\x05\x06), RAR (Rar!), 7z (7z\xBC\xAF), GZIP (\x1f\x8b)
      if (bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05)) return true;
      if (bytes[0] === 0x52 && bytes[1] === 0x61 && bytes[2] === 0x72 && bytes[3] === 0x21) return true;
      if (bytes[0] === 0x37 && bytes[1] === 0x7a && bytes[2] === 0xbc && bytes[3] === 0xaf) return true;
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) return true;
    }
    if (bytes.length >= 5) {
      const head = Buffer.from(bytes.subarray(0, 64)).toString('utf8').trimStart().toLowerCase();
      if (head.startsWith('<!doc') || head.startsWith('<html') || head.startsWith('{"error')) return true;
    }
    return false;
  }

  async function openVerifiedMediaUpstream(
    candidateUrl: string,
    headers: Record<string, string>,
    signal: AbortSignal
  ): Promise<{ resp: globalThis.Response; firstChunk: Uint8Array | null } | null> {
    try {
      await assertSafeExternalUrl(candidateUrl);
      const resp = await safeExternalFetch(candidateUrl, { headers, signal }, 3);
      if (isArchiveOrNonMediaHeaders(candidateUrl, resp) || !resp.body) {
        await resp.body?.cancel().catch(() => {});
        return null;
      }
      const reader = resp.body.getReader();
      const firstRead = await reader.read();
      const firstChunk = firstRead.done || !firstRead.value ? null : firstRead.value;
      if (firstChunk && isArchiveOrHtmlMagic(firstChunk)) {
        await reader.cancel().catch(() => {});
        return null;
      }
      const { Readable } = await import('node:stream');
      const nodeStream = new Readable({
        async read() {
          try {
            const { done, value } = await reader.read();
            if (done) this.push(null);
            else this.push(Buffer.from(value));
          } catch (err) {
            this.destroy(err instanceof Error ? err : new Error(String(err)));
          }
        },
        destroy(err, cb) {
          void reader.cancel().catch(() => {}).finally(() => cb(err));
        },
      });
      if (firstChunk) {
        nodeStream.unshift(Buffer.from(firstChunk));
      }
      const wrappedResp = {
        ...resp,
        status: resp.status,
        headers: resp.headers,
        ok: resp.ok,
        url: resp.url,
        body: nodeStream,
      } as unknown as globalThis.Response;
      return { resp: wrappedResp, firstChunk };
    } catch {
      return null;
    }
  }

  async function probePlayableStreamUrl(candidateUrl: string, headersOverride?: Record<string, string>): Promise<boolean> {
    if (ARCHIVE_EXT_RE.test(candidateUrl)) return false;
    try {
      await assertSafeExternalUrl(candidateUrl);
      const probe = await safeExternalFetch(candidateUrl, {
        headers: { 'User-Agent': DM_UA, Range: 'bytes=0-1023', ...(headersOverride || {}) },
        signal: AbortSignal.timeout(4500),
      }, 4);
      if (isArchiveOrNonMediaHeaders(candidateUrl, probe) || !probe.body) {
        await probe.body?.cancel().catch(() => {});
        return false;
      }
      const reader = probe.body.getReader();
      const firstRead = await reader.read().catch(() => ({ done: true, value: undefined }));
      await reader.cancel().catch(() => {});
      if (firstRead.value && isArchiveOrHtmlMagic(firstRead.value)) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  async function resolveVidaraaHlsStream(
    embedUrl: string,
    forceFresh = false
  ): Promise<{ filecode: string; origin: string; streamingUrl: string } | null> {
    try {
      const safe = await assertSafeExternalUrl(embedUrl);
      const fcMatch = safe.pathname.match(/\/(?:e|embed|v)\/([a-zA-Z0-9_-]{4,40})/i);
      const filecode = fcMatch?.[1] || '';
      if (!filecode) return null;
      const cacheKey = `${filecode}`;
      if (!forceFresh) {
        const cached = vidaraaStreamCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) {
          return { filecode, origin: cached.origin, streamingUrl: cached.streamingUrl };
        }
      }

      let targetOrigin = safe.origin;
      let pageReferer = safe.toString();
      try {
        const pageRes = await safeExternalFetch(safe.toString(), {
          headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
          signal: AbortSignal.timeout(4800),
        }, 4);
        if (pageRes.ok) {
          const finalUrl = pageRes.url || safe.toString();
          const finalParsed = new URL(finalUrl);
          targetOrigin = finalParsed.origin;
          pageReferer = finalUrl;
          const html = await pageRes.text();
          const mirrorMatch = html.match(/var\s+MIRROR\s*=\s*['"](https?:\/\/[^'"]+)['"]/i);
          if (mirrorMatch?.[1]) {
            const mirrorSafe = await assertSafeExternalUrl(mirrorMatch[1]);
            targetOrigin = mirrorSafe.origin;
            pageReferer = mirrorSafe.toString();
          }
        }
      } catch {
        // Fallback directly to origin/api/stream
      }

      const originsToTry = Array.from(new Set([targetOrigin, 'https://vjobaio.com', 'https://vidaraa.cc']));
      for (const apiOrigin of originsToTry) {
        try {
          await assertSafeExternalUrl(apiOrigin);
          const apiRes = await safeExternalFetch(`${apiOrigin}/api/stream`, {
            method: 'POST',
            headers: {
              'User-Agent': DM_UA,
              'Content-Type': 'application/json',
              Accept: 'application/json',
              Referer: pageReferer.startsWith(apiOrigin) ? pageReferer : `${apiOrigin}/e/${filecode}`,
              Origin: apiOrigin,
            },
            body: JSON.stringify({ filecode, device: 'web', codecs: ['av1', 'h265'] }),
            signal: AbortSignal.timeout(5200),
          }, 3);
          if (!apiRes.ok) continue;
          const json = (await apiRes.json()) as { streaming_url?: string };
          if (json.streaming_url && /^https?:\/\//i.test(json.streaming_url)) {
            await assertSafeExternalUrl(json.streaming_url);
            vidaraaStreamCache.set(cacheKey, {
              origin: apiOrigin,
              streamingUrl: json.streaming_url,
              expiresAt: Date.now() + 10 * 60 * 1000,
            });
            return { filecode, origin: apiOrigin, streamingUrl: json.streaming_url };
          }
        } catch {
          // Try next Vidaraa/Vjobaio origin
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  async function resolveHubCloudDirectUrls(startUrl: string): Promise<string[]> {
    const out: string[] = [];
    const seenVisited = new Set<string>();
    const cleanExtractedUrl = (raw: string): string =>
      decodeHtmlEntities(raw)
        .replace(/\\u0026/gi, '&')
        .replace(/\\\//g, '/')
        .replace(/["'\\]+$/g, '')
        .trim();

    const collectCandidatesFromHtml = async (html: string, baseUrl: string) => {
      const pdMatches = Array.from(html.matchAll(/https?:\/\/[^"'\s<>]*pixeldrain\.(?:dev|com|net)\/u\/([a-zA-Z0-9]+)/gi));
      for (const m of pdMatches) {
        if (m[1]) out.push(`https://pixeldrain.dev/api/file/${m[1]}`);
      }
      const r2Matches = Array.from(
        html.matchAll(/https?:\/\/[^"'\s<>]*\.r2\.cloudflarestorage\.com\/[^"'\s<>]+/gi)
      );
      for (const m of r2Matches) {
        out.push(cleanExtractedUrl(m[0]));
      }
      const mediaMatches = Array.from(
        html.matchAll(/https?:\/\/[^"'\s<>]+\.(?:mp4|mkv|webm|m3u8)(?:\?[^"'\s<>]*)?/gi)
      );
      for (const m of mediaMatches) {
        const u = cleanExtractedUrl(m[0]);
        if (!/vidaraa|fonts|googleapis|cloudflare/i.test(u)) {
          out.push(u);
        }
      }
      const t3Match = html.match(/https?:\/\/[^"'\s<>]*hubcloud\.[^"'\s<>]+\/drive\/t3dl\.php\?[^"'\s<>]+/i);
      if (t3Match?.[0]) {
        try {
          const t3Url = cleanExtractedUrl(t3Match[0]);
          await assertSafeExternalUrl(t3Url);
          const redir = await fetch(t3Url, {
            headers: { 'User-Agent': DM_UA, Referer: baseUrl },
            redirect: 'manual',
            signal: AbortSignal.timeout(4000),
          });
          const loc = redir.headers.get('location');
          if (loc && /^https?:\/\//i.test(loc)) {
            await assertSafeExternalUrl(loc);
            out.push(loc);
          }
        } catch {
          // Ignore failed t3dl redirect
        }
      }
      const fastDlMatches = Array.from(html.matchAll(/https?:\/\/[^"'\s<>]*fast-dl\.[^"'\s<>]+/gi));
      for (const m of fastDlMatches.slice(0, 2)) {
        const fastRes = await resolveFastDlDirectUrl(cleanExtractedUrl(m[0])).catch(() => null);
        if (fastRes?.url) out.push(fastRes.url);
      }
    };

    const followHop = async (urlToFetch: string, referer: string, depth: number): Promise<void> => {
      if (depth > 3 || seenVisited.has(urlToFetch)) return;
      seenVisited.add(urlToFetch);
      try {
        await assertSafeExternalUrl(urlToFetch);
        const resp = await safeExternalFetch(urlToFetch, {
          headers: { 'User-Agent': DM_UA, Accept: 'text/html', Referer: referer },
          signal: AbortSignal.timeout(4800),
        }, 4);
        if (!resp.ok) return;
        const ctype = (resp.headers.get('content-type') ?? '').toLowerCase();
        if (ctype.startsWith('video/') || ctype.includes('octet-stream')) {
          await resp.body?.cancel().catch(() => {});
          out.push(resp.url || urlToFetch);
          return;
        }
        const html = await resp.text();
        const curUrl = resp.url || urlToFetch;
        await collectCandidatesFromHtml(html, curUrl);

        // Follow gamerxyt.com/hubcloud.php, var url='...', or hubcloud.* /drive/ links cleanly
        const jsVarUrl = html.match(/var\s+url\s*=\s*['"](https?:\/\/[^'"]+)['"]/i)?.[1];
        const nextHopMatches = [
          ...(jsVarUrl ? [cleanExtractedUrl(jsVarUrl)] : []),
          ...Array.from(html.matchAll(/https?:\/\/[^"'\s<>]*gamerxyt\.com\/hubcloud\.php[^"'\s<>]*/gi)).map((m) => cleanExtractedUrl(m[0])),
          ...Array.from(html.matchAll(/href=["'](https?:\/\/[^"']*hubcloud\.[^"']+\/drive\/[^"']+)["']/gi)).map((m) => cleanExtractedUrl(m[1])),
          ...Array.from(html.matchAll(/href=["'](https?:\/\/[^"']*hubdrive\.[^"']+\/file\/[^"']+)["']/gi)).map((m) => cleanExtractedUrl(m[1])),
        ];
        for (const nextUrl of Array.from(new Set(nextHopMatches)).slice(0, 3)) {
          if (!seenVisited.has(nextUrl)) {
            await followHop(nextUrl, curUrl, depth + 1);
          }
        }
      } catch {
        // Ignore broken hop
      }
    };

    const initialRef = (cachedHdHubOrigin?.origin || 'https://hdhub4u.cl') + '/';
    await followHop(startUrl, initialRef, 0);
    // Prioritize Cloudflare R2 (preferring 480p/720p smaller streams) then Pixeldrain then other direct URLs
    const unique = Array.from(new Set(out));
    const scoreCand = (u: string): number => {
      const l = u.toLowerCase();
      let s = 500;
      if (l.includes('r2.cloudflarestorage.com')) s = 100;
      else if (l.includes('pixeldrain.')) s = 150;
      if (/480p/.test(l)) s -= 40;
      else if (/720p/.test(l)) s -= 20;
      else if (/1080p/.test(l)) s += 20;
      if (l.includes('googleusercontent.com')) s += 300;
      return s;
    };
    return unique.sort((a, b) => scoreCand(a) - scoreCand(b));
  }

  async function resolveVegaFastStreamUrl(
    postPath: string,
    linkIndex = 0,
    titleHint?: string
  ): Promise<{ url: string; qualityLabel: string } | null> {
    const cacheKey = `vegastream:${postPath}:${linkIndex}`;
    const cached = vegaStreamUrlCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { url: cached.url, qualityLabel: cached.filename || 'HD' };
    }
    const existingInflight = vegaStreamInflight.get(cacheKey);
    if (existingInflight) {
      return existingInflight;
    }

    const work = (async (): Promise<{ url: string; qualityLabel: string } | null> => {
      const details = await resolveVegaPostDetails(postPath, { skipHdPlayProbe: true, titleHint });
      if (!details || details.nexdriveLinks.length === 0) return null;

      const resolveEntry = async (entry: { label: string; url: string }) => {
        const hosts = await resolveNexdriveDirectLinks(entry.url);
        const fastDlCandidates = hosts.filter((h) => /fast-dl\./i.test(h.url)).slice(0, 3);
        const hubCandidates = hosts.filter((h) => /hubcloud\.|hubdrive\./i.test(h.url)).slice(0, 2);
        const directMedia = hosts.find((h) => /\.(?:mp4|mkv|webm|m3u8)(?:\?|$)/i.test(h.url));
        const pdHost = hosts.find((h) => /pixeldrain\.(?:dev|com|net)\/u\/([a-zA-Z0-9]+)/i.test(h.url));
        const tasks: Array<() => Promise<{ url: string; qualityLabel: string } | null>> = [];

        if (pdHost) {
          const m = pdHost.url.match(/pixeldrain\.(?:dev|com|net)\/u\/([a-zA-Z0-9]+)/i);
          if (m?.[1]) {
            const pdApi = `https://pixeldrain.dev/api/file/${m[1]}`;
            tasks.push(async () => ((await probePlayableStreamUrl(pdApi)) ? { url: pdApi, qualityLabel: entry.label } : null));
          }
        }
        for (const hc of hubCandidates) {
          tasks.push(async () => {
            const urls = await resolveHubCloudDirectUrls(hc.url);
            for (const cand of urls.slice(0, 3)) {
              if (await probePlayableStreamUrl(cand)) {
                return { url: cand, qualityLabel: entry.label };
              }
            }
            return null;
          });
        }
        for (const candidate of fastDlCandidates) {
          tasks.push(async () => {
            const res = await resolveFastDlDirectUrl(candidate.url);
            if (res?.url && (await probePlayableStreamUrl(res.url))) {
              return { url: res.url, qualityLabel: entry.label };
            }
            return null;
          });
        }
        if (directMedia) {
          tasks.push(async () =>
            (await probePlayableStreamUrl(directMedia.url)) ? { url: directMedia.url, qualityLabel: entry.label } : null
          );
        }
        return raceFirstTruthy(tasks);
      };

      const primaryEntry = details.nexdriveLinks[linkIndex] ?? details.nexdriveLinks[0];
      const fallbackEntries = details.nexdriveLinks.filter((_, idx) => idx !== linkIndex).slice(0, 2);
      const racedList = [primaryEntry, ...fallbackEntries].filter(Boolean);
      const hit = await raceFirstTruthy(racedList.slice(0, 2).map((entry) => () => resolveEntry(entry)));
      const finalHit =
        hit ??
        (racedList.length > 2 ? await raceFirstTruthy(racedList.slice(2).map((entry) => () => resolveEntry(entry))) : null);
      if (finalHit?.url) {
        vegaStreamUrlCache.set(cacheKey, {
          url: finalHit.url,
          filename: finalHit.qualityLabel,
          expiresAt: Date.now() + 120 * 60 * 1000,
        });
        return finalHit;
      }
      return null;
    })();

    vegaStreamInflight.set(cacheKey, work);
    try {
      return await work;
    } finally {
      vegaStreamInflight.delete(cacheKey);
    }
  }

  app.get('/api/vegamovies/catalog', async (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const cat = typeof req.query.cat === 'string' ? req.query.cat.trim().toLowerCase() : 'all';
    const letter = typeof req.query.letter === 'string' ? req.query.letter.trim().toUpperCase() : 'ALL';
    const year = typeof req.query.year === 'string' ? req.query.year.trim() : 'ALL';
    const page = Math.max(1, Math.min(25, Number(req.query.page) || 1));
    const result = await fetchVegaMoviesCatalog({ q, cat, letter, year, page });
    const hindiItems = result.items.filter((it) => isHindiCinemaVideo(it));
    res.json({
      items: hindiItems,
      page,
      hasMore: result.hasMore,
      domain: result.domain,
      totalCount: hindiItems.length,
    });
  });

  app.get('/api/vegamovies/resolve', async (req: Request, res: Response) => {
    const rawPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const titleHint = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    const postPath = normalizeVegaPath(rawPath || rawUrl);
    if (!postPath || postPath === '/') {
      res.status(400).json({ error: 'Missing VegaMovies post path or url.' });
      return;
    }
    const details = await resolveVegaPostDetails(postPath, { titleHint });
    if (!details) {
      res.status(404).json({ error: 'Unable to load VegaMovies post details.' });
      return;
    }
    const servers: ResolvedStreamServer[] = [];
    if (details.hdPlayEmbed) {
      const isDirectHp = details.hdPlayEmbed.embedUrl.startsWith('/api/stream/hdplay/');
      servers.push({
        id: `srv-vega-hp-${details.imdbId || 'hd'}`,
        label: isDirectHp ? 'Server 1 · Direct HLS (Multi-Audio · No Block)' : 'Server 1 · Adaptive HLS (Multi-Audio)',
        embedUrl: details.hdPlayEmbed.embedUrl,
        sourceUrl: details.hdPlayEmbed.sourceUrl,
        sourceHost: isDirectHp ? 'openframe-direct' : getCurrentHdPlayOrigin().replace(/^https?:\/\//i, ''),
        kind: isDirectHp ? 'video' : 'iframe',
        quality: '1080p',
        ...(isDirectHp ? { codec: 'HLS' } : {}),
      });
    }
    function inferVegaQualityTag(labelText: string): string {
      const lower = labelText.toLowerCase();
      if (/2160p|4k|uhd/.test(lower)) return '4K';
      if (/1080p|fhd|full\s*hd/.test(lower)) return '1080p';
      if (/720p/.test(lower)) return '720p';
      if (/480p/.test(lower)) return '480p';
      if (/360p/.test(lower)) return '360p';
      const gbMatch = lower.match(/(\d+(?:\.\d+)?)\s*gb/);
      if (gbMatch) {
        const gb = Number(gbMatch[1]);
        if (gb >= 3.0) return '4K';
        if (gb >= 1.25) return '1080p';
        return '720p';
      }
      const mbMatch = lower.match(/(\d+(?:\.\d+)?)\s*mb/);
      if (mbMatch) {
        const mb = Number(mbMatch[1]);
        if (mb >= 1250) return '1080p';
        if (mb >= 650) return '720p';
        return '480p';
      }
      return 'HD';
    }

    details.nexdriveLinks.slice(0, 4).forEach((link, idx) => {
      servers.push({
        id: `srv-vega-dl-${idx}`,
        label: `${link.label} · Direct Stream`,
        embedUrl: `/api/vegamovies/stream?path=${encodeURIComponent(postPath)}&q=${idx}&title=${encodeURIComponent(details.title)}`,
        sourceUrl: details.hdPlayEmbed?.sourceUrl || link.url,
        sourceHost: 'vegamovies',
        kind: 'video',
        quality: inferVegaQualityTag(link.label),
      });
    });
    res.json({
      title: details.title,
      year: details.year,
      posterUrl: details.posterUrl,
      imdbId: details.imdbId,
      description: details.description,
      isSeries: details.isSeries,
      servers,
    });
  });

  app.get('/api/vega/poster', async (req: Request, res: Response) => {
    const rawPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    if (!rawPath) {
      res.status(400).end();
      return;
    }
    const cleanPath = normalizeVegaPath(rawPath);
    for (let attempt = 0; attempt < 2; attempt++) {
      const origin = await resolveActiveVegaDomain(attempt > 0);
      try {
        const target = new URL(cleanPath, origin).toString();
        const upstream = await safeExternalFetch(target, {
          headers: { 'User-Agent': DM_UA, Referer: `${origin}/` },
          signal: AbortSignal.timeout(5500),
        }, 3);
        if (!upstream.ok || !upstream.body) {
          cachedVegaOrigin = null;
          continue;
        }
        const ctype = (upstream.headers.get('content-type') || '').toLowerCase();
        if (!ctype.startsWith('image/')) {
          try { await upstream.body.cancel(); } catch {}
          cachedVegaOrigin = null;
          continue;
        }
        res.setHeader('Content-Type', ctype);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        const { Readable } = await import('node:stream');
        Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res);
        return;
      } catch {
        cachedVegaOrigin = null;
      }
    }
    res.status(404).end();
  });

  app.get('/api/vegamovies/stream', async (req: Request, res: Response) => {
    const rawPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    const qIdx = Math.max(0, Math.min(4, Number(req.query.q) || 0));
    const isDownload = req.query.download === '1';
    const rawTitle = typeof req.query.title === 'string' ? req.query.title.trim() : 'cinepulse-movie';
    if (!rawPath) {
      res.status(400).json({ error: 'Missing path parameter.' });
      return;
    }
    const postPath = normalizeVegaPath(rawPath);
    const titleHint = rawTitle !== 'cinepulse-movie' ? rawTitle : undefined;
    const controller = new AbortController();
    const connectTimer = setTimeout(() => controller.abort(), 5500);
    req.on('close', () => {
      clearTimeout(connectTimer);
      controller.abort();
    });

    try {
      const headers: Record<string, string> = { 'User-Agent': DM_UA };
      if (!isDownload && typeof req.headers.range === 'string') {
        headers.Range = req.headers.range;
      }

      let opened: { resp: globalThis.Response; firstChunk: Uint8Array | null } | null = null;
      const allowFallback = req.query.fallback !== '0';
      const resolved = await resolveVegaFastStreamUrl(postPath, qIdx, titleHint);
      if (resolved?.url) {
        opened = await openVerifiedMediaUpstream(resolved.url, headers, controller.signal);
      }

      // Automatic atomic same-movie cross-source fallback (HDHub4u) whenever Vega upstream fails
      if (!opened && allowFallback && titleHint) {
        const hubHits = await fetchHdHub4uCatalog({ q: titleHint, page: 1 }).catch(() => ({ items: [] }));
        const strictHub = hubHits.items?.find((it) => isStrictTitleMatch(it.title, titleHint));
        const hubSrc = strictHub?.servers?.[0]?.sourceUrl;
        if (hubSrc) {
          const hubRes = await resolveHdHubFastStreamUrl(normalizeVegaPath(hubSrc), 0, titleHint).catch(() => null);
          if (hubRes?.url) {
            opened = await openVerifiedMediaUpstream(hubRes.url, headers, controller.signal);
          }
        }
      }
      clearTimeout(connectTimer);

      if (!opened) {
        res.status(404).json({ error: 'Direct stream temporarily unavailable for this title.' });
        return;
      }
      const upstream = opened.resp;

      const rawCtype = (upstream.headers.get('content-type') ?? '').toLowerCase();
      const firstBytes = opened.firstChunk;
      const isEbmlMkv =
        firstBytes !== null &&
        firstBytes.length >= 4 &&
        firstBytes[0] === 0x1a &&
        firstBytes[1] === 0x45 &&
        firstBytes[2] === 0xdf &&
        firstBytes[3] === 0xa3;
      const normalizedCtype =
        rawCtype.includes('mkv') || rawCtype.includes('matroska') || isEbmlMkv
          ? 'video/webm'
          : !rawCtype || rawCtype.includes('octet-stream')
          ? 'video/mp4'
          : rawCtype;

      res.status(upstream.status);
      res.setHeader('Content-Type', normalizedCtype);
      if (isDownload) {
        const slug =
          rawTitle
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 60) || 'cinepulse-movie';
        res.setHeader('Content-Disposition', `attachment; filename="${slug}.mp4"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
      }
      if (rawCtype.includes('mkv') || rawCtype.includes('matroska') || isEbmlMkv) {
        res.setHeader('X-CinePulse-Container', 'mkv');
      }
      const acceptRanges = upstream.headers.get('accept-ranges');
      res.setHeader('Accept-Ranges', acceptRanges || 'bytes');
      const contentLen = upstream.headers.get('content-length');
      if (contentLen) res.setHeader('Content-Length', contentLen);
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
      res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, X-CinePulse-Container');
      res.setHeader('Cache-Control', 'no-store');

      const nodeStream = upstream.body as unknown as NodeJS.ReadableStream;
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });
      nodeStream.pipe(res);
    } catch (err) {
      clearTimeout(connectTimer);
      if (!res.headersSent) {
        res.status(502).json({ error: getErrorMessage(err) });
      }
    }
  });


  // ============================================================================
  // FilmyFly Rotating Domain Auto-Discovery, Blogger Feed Indexer & Multi-Mirror Stream Resolver
  // ============================================================================
  const FILMYFLY_CANDIDATES = [
    'https://filmyfly.ml',
    'https://www.filmyfly.ml',
    'https://filmyfly.gifts',
    'https://www.filmyfly.gifts',
    'https://filmyfly.ca',
    'https://filmyfly.eat',
    'https://filmyfly.ee',
    'https://www.filmyfly.bike',
    'https://www.filmyfly.lat',
    'https://www.filmyfly.earth',
    'https://www.filmyfly.win',
    'https://www.filmyfly.vet',
    'https://www.filmyfly.cab',
    'https://www.filmyfly.buzz',
    'https://www.filmyfly.vip',
    'https://www.filmyfly.wiki',
    'https://www.filmyfly.app',
  ];
  const FILMYFLY_REDIRECTOR_API = 'https://google.analytis.top/analytisaa';
  let cachedFilmyFlyOrigin: { origin: string; expiresAt: number } | null = null;
  let filmyFlyOriginInflight: Promise<string> | null = null;

  interface FilmyFlyIndexedEntry {
    postId: string;
    title: string;
    rawTitle: string;
    year: string;
    category: string;
    labels: string[];
    posterUrl?: string;
    sourceUrl: string;
    linkmakeUrls: string[];
    qualityBadge: string;
    addedAt: string;
    description: string;
    imdbId?: string;
    item: SharedVideoRecord;
  }

  let filmyFlyMasterCache: { expiresAt: number; entries: FilmyFlyIndexedEntry[]; domain: string } | null = null;
  let filmyFlyMasterInflight: Promise<{ entries: FilmyFlyIndexedEntry[]; domain: string }> | null = null;
  const filmyFlyLinkCache = new Map<string, { expiresAt: number; links: Array<{ label: string; url: string; quality: string }> }>();
  const filmyFlyStreamCache = new Map<string, { expiresAt: number; url: string; qualityLabel: string }>();

  async function resolveFilmyFlyFromRedirectorApi(): Promise<string | null> {
    try {
      const apiRes = await safeExternalFetch(
        FILMYFLY_REDIRECTOR_API,
        { headers: { 'User-Agent': DM_UA, Accept: 'application/json' }, signal: AbortSignal.timeout(3500) },
        2
      );
      if (!apiRes.ok) return null;
      const data = (await apiRes.json()) as { c?: string };
      if (!data?.c || typeof data.c !== 'string') return null;
      const decoded = Buffer.from(data.c, 'base64').toString('utf8').trim();
      const parsed = new URL(decoded);
      if (parsed.protocol === 'https:' && /filmyfly\./i.test(parsed.hostname)) {
        return `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      // Redirector API temporarily unreachable
    }
    return null;
  }

  async function resolveActiveFilmyFlyDomain(forceRefresh = false): Promise<string> {
    if (!forceRefresh && cachedFilmyFlyOrigin && cachedFilmyFlyOrigin.expiresAt > Date.now()) {
      return cachedFilmyFlyOrigin.origin;
    }
    if (filmyFlyOriginInflight && !forceRefresh) return filmyFlyOriginInflight;

    filmyFlyOriginInflight = (async () => {
      const liveRedirectOrigin = await resolveFilmyFlyFromRedirectorApi();
      const candidates = Array.from(
        new Set(
          [
            liveRedirectOrigin,
            cachedFilmyFlyOrigin?.origin,
            persistedDiscoveredDomains.filmyfly,
            ...FILMYFLY_CANDIDATES,
          ].filter((u): u is string => Boolean(u && /^https?:\/\//i.test(u)))
        )
      );
      for (const candidate of candidates) {
        try {
          const base = candidate.replace(/\/+$/, '');
          // Prefer modern official FilmyFly clone (serves /rss.xml + /movie/{id}/...html)
          const rssProbe = await safeExternalFetch(
            `${base}/rss.xml`,
            { headers: { 'User-Agent': DM_UA, Accept: 'application/rss+xml,application/xml,text/xml' }, signal: AbortSignal.timeout(3500) },
            3
          );
          if (rssProbe.ok) {
            const rssSample = (await rssProbe.text()).slice(0, 2000);
            if (/<rss[\s>]|<item>/i.test(rssSample) && /filmyfly/i.test(rssSample)) {
              const effOrigin = (() => {
                try {
                  return rssProbe.url ? new URL(rssProbe.url).origin : base;
                } catch {
                  return base;
                }
              })();
              cachedFilmyFlyOrigin = { origin: effOrigin, expiresAt: Date.now() + 15 * 60 * 1000 };
              recordDiscoveredDomain('filmyfly', effOrigin);
              return effOrigin;
            }
          }
          // Legacy Blogger JSON feed mirror probe
          const probe = await safeExternalFetch(
            `${base}/feeds/posts/summary?alt=json&max-results=1`,
            { headers: { 'User-Agent': DM_UA, Accept: 'application/json,text/html' }, signal: AbortSignal.timeout(3500) },
            2
          );
          if (probe.ok) {
            cachedFilmyFlyOrigin = { origin: base, expiresAt: Date.now() + 15 * 60 * 1000 };
            recordDiscoveredDomain('filmyfly', base);
            return base;
          }
          // Some rotating FilmyFly clones use HTML pages instead of Blogger JSON
          const htmlProbe = await safeExternalFetch(
            base,
            { headers: { 'User-Agent': DM_UA, Accept: 'text/html' }, signal: AbortSignal.timeout(3200) },
            3
          );
          if (htmlProbe.ok) {
            const sample = (await htmlProbe.text()).slice(0, 12000);
            if (/row-title|\/movie\/\d+\/|movie-category/i.test(sample)) {
              const effOrigin = (() => {
                try {
                  return htmlProbe.url ? new URL(htmlProbe.url).origin : base;
                } catch {
                  return base;
                }
              })();
              cachedFilmyFlyOrigin = { origin: effOrigin, expiresAt: Date.now() + 10 * 60 * 1000 };
              recordDiscoveredDomain('filmyfly', effOrigin);
              return effOrigin;
            }
          }
        } catch {
          // Try next FilmyFly domain mirror
        }
      }
      const fallback = liveRedirectOrigin || cachedFilmyFlyOrigin?.origin || persistedDiscoveredDomains.filmyfly || 'https://filmyfly.ml';
      cachedFilmyFlyOrigin = { origin: fallback, expiresAt: Date.now() + 60 * 1000 };
      return fallback;
    })();

    try {
      return await filmyFlyOriginInflight;
    } finally {
      filmyFlyOriginInflight = null;
    }
  }

  function cleanFilmyFlyTitle(raw: string): string {
    return raw
      .replace(/\s*(?:Download|Full Movie|Free|BluRay|ESub|HDTC|WEB-?DL|WEBRip|PreDVD|CAMRip|Dual Audio|Multi Audio).*$/i, '')
      .replace(/\s+/g, ' ')
      .trim() || raw.trim();
  }

  function parseFilmyFlyQuality(raw: string): string {
    if (/\b(2160p|4k|uhd)\b/i.test(raw)) return '4K';
    if (/\b1080p\b/i.test(raw)) return '1080p';
    if (/\b720p\b/i.test(raw)) return '720p';
    if (/\b480p\b/i.test(raw)) return '480p';
    return 'HD';
  }

  function getBundledFilmyFlyFallbackEntries(): FilmyFlyIndexedEntry[] {
    try {
      const snapPath = path.resolve(process.cwd(), 'src/data/bundledCinemaSnapshot.json');
      if (!fs.existsSync(snapPath)) return [];
      const snap = JSON.parse(fs.readFileSync(snapPath, 'utf8')) as { items?: SharedVideoRecord[] };
      const items = (snap.items ?? []).filter((it) => it && typeof it.id === 'string' && /^ff-/i.test(it.id));
      return items.map((item) => ({
        postId: item.id,
        title: item.title,
        rawTitle: item.title,
        year: item.year || '',
        category: item.category || 'Hindi Dub',
        labels: [],
        posterUrl: item.posterUrl,
        sourceUrl: item.servers?.[0]?.sourceUrl || 'https://www.filmyfly.gifts',
        linkmakeUrls: [],
        qualityBadge: item.servers?.[0]?.quality || 'HD',
        addedAt: item.addedAt || new Date().toISOString().slice(0, 10),
        description: item.description || item.title,
        imdbId: item.imdbId,
        item,
      }));
    } catch {
      return [];
    }
  }

  async function getFilmyFlyMasterIndex(): Promise<{ entries: FilmyFlyIndexedEntry[]; domain: string }> {
    // FilmyFly is permanently retired; prevent auto-ingest/backfill callers from re-adding ff-* items.
    const filmyFlyRetired = true;
    if (filmyFlyRetired) return { entries: [], domain: '' };
    if (filmyFlyMasterCache && filmyFlyMasterCache.expiresAt > Date.now()) {
      return { entries: filmyFlyMasterCache.entries, domain: filmyFlyMasterCache.domain };
    }
    if (filmyFlyMasterInflight) return filmyFlyMasterInflight;

    filmyFlyMasterInflight = (async () => {
      const origin = await resolveActiveFilmyFlyDomain();
      const entries: FilmyFlyIndexedEntry[] = [];
      const seenIds = new Set<string>();

      const pushModernEntry = (opts: {
        idNum: string;
        rawTitle: string;
        absUrl: string;
        badge: string;
        posterUrl?: string;
        addedAt?: string;
      }) => {
        const postId = `ff-ml-${opts.idNum}`;
        const posterClean = opts.posterUrl
          ? opts.posterUrl.replace(/webp\/60-65-2x-/i, 'webp/280-380-3x-')
          : undefined;
        if (seenIds.has(postId)) {
          if (posterClean) {
            const existing = entries.find((e) => e.postId === postId);
            if (existing && !existing.posterUrl) {
              existing.posterUrl = posterClean;
              existing.item.posterUrl = posterClean;
            }
          }
          return;
        }
        const cleanRaw = opts.rawTitle
          .replace(/&amp;/g, '&')
          .replace(/&#0?39;/g, "'")
          .replace(/&quot;/g, '"')
          .replace(/\s+/g, ' ')
          .trim();
        if (!cleanRaw || BLOCKED_ADULT_RE.test(cleanRaw)) return;
        seenIds.add(postId);
        const year = (cleanRaw.match(/\b(20[12]\d|19\d\d)\b/) ?? [])[1] || '2026';
        const qualityBadge = parseFilmyFlyQuality(cleanRaw);
        const cleanTitle = cleanFilmyFlyTitle(cleanRaw);
        const isSeries = /series|season\s*\d+|s0?\d+|web\s*series/i.test(`${cleanRaw} ${opts.badge}`);
        const category = isSeries ? 'Series' : /hollywood|sci-?fi/i.test(`${cleanRaw} ${opts.badge}`) ? 'Sci-Fi' : 'Hindi Dub';
        const addedAt = opts.addedAt || new Date().toISOString().slice(0, 10);
        entries.push({
          postId,
          title: cleanTitle,
          rawTitle: cleanRaw,
          year,
          category,
          labels: [opts.badge || 'FilmyFly', 'Latest'].filter(Boolean),
          posterUrl: posterClean,
          sourceUrl: opts.absUrl,
          linkmakeUrls: [],
          qualityBadge,
          addedAt,
          description: `${cleanTitle} — Watch & download ${qualityBadge} fast direct stream inside CinePulse.`,
          item: {
            id: postId,
            title: cleanTitle,
            year,
            category,
            duration: isSeries ? 'Full Series' : 'Full Movie',
            channel: `CinePulse · ${qualityBadge}`,
            servers: [
              {
                id: `srv-${postId}`,
                label: `Server 1 · FilmyFly Direct (${qualityBadge})`,
                embedUrl: `/api/filmyfly/stream?id=${encodeURIComponent(postId)}&title=${encodeURIComponent(cleanTitle)}`,
                sourceUrl: opts.absUrl,
                sourceHost: 'filmyfly',
                kind: 'video',
                quality: qualityBadge,
              },
            ],
            downloads: [],
            posterUrl: posterClean,
            fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
            description: `${cleanTitle} — Watch & download ${qualityBadge} fast direct stream inside CinePulse.`,
            addedAt,
            published: true,
          },
        });
      };

      // 1) Modern official FilmyFly RSS + category pages (e.g. filmyfly.ml via filmyfly.ca/filmyfly.eat)
      const modernPages = [
        `${origin}/rss.xml`,
        `${origin}/movie-category/1/Bollywood-Hindi-Movies.html`,
        `${origin}/movie-category/21/South-Hindi-Dubbed-Movie.html`,
        `${origin}/movie-category/42/Web-Series.html`,
        `${origin}/movie-category/4/Hollywood-Hindi-Movies.html`,
        `${origin}/movie-category/58/HQ-Dubbed-Movies-UnCut.html`,
      ];
      await Promise.allSettled(
        modernPages.map(async (pageUrl) => {
          const isRss = pageUrl.endsWith('/rss.xml');
          const res = await safeExternalFetch(
            pageUrl,
            { headers: { 'User-Agent': DM_UA, Accept: isRss ? 'application/rss+xml,text/xml' : 'text/html,*/*' }, signal: AbortSignal.timeout(6500) },
            3
          );
          if (!res.ok) return;
          const body = await res.text();
          if (isRss) {
            const itemRe = /<item>([\s\S]*?)<\/item>/gi;
            let im: RegExpExecArray | null;
            while ((im = itemRe.exec(body)) !== null) {
              const block = im[1];
              const link = block.match(/<link>([^<]+)<\/link>/i)?.[1]?.trim() || '';
              const idNum = link.match(/\/movie\/(\d+)\//i)?.[1];
              const title = block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i)?.[1]?.trim() || '';
              const badge = block.match(/<category>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/category>/i)?.[1]?.trim() || '';
              const pubRaw = block.match(/<pubDate>([^<]+)<\/pubDate>/i)?.[1]?.trim() || '';
              const pubDate = pubRaw && !Number.isNaN(Date.parse(pubRaw)) ? new Date(pubRaw).toISOString().slice(0, 10) : undefined;
              if (idNum && title && link) {
                pushModernEntry({ idNum, rawTitle: title, absUrl: link, badge, addedAt: pubDate });
              }
            }
          } else {
            const blockRe = /<div class="A10">([\s\S]*?)<\/div>\s*<\/td>\s*<\/tr>\s*<\/table>\s*<\/div>/gi;
            const fallbackAnchorRe = /<a\b[^>]*href=["'](\/movie\/(\d+)\/[^"']+\.html)["'][^>]*>([\s\S]{1,400}?)<\/a>/gi;
            let bm: RegExpExecArray | null;
            let matchedBlock = false;
            while ((bm = blockRe.exec(body)) !== null) {
              matchedBlock = true;
              const chunk = bm[1];
              const hrefMatch = chunk.match(/href=["'](\/movie\/(\d+)\/[^"']+\.html)["']/i);
              if (!hrefMatch) continue;
              const absUrl = `${origin}${hrefMatch[1]}`;
              const idNum = hrefMatch[2];
              const rawTitle = chunk.match(/<div class="row-title"[^>]*>([\s\S]*?)<\/div>/i)?.[1]?.replace(/<[^>]+>/g, '').trim() || '';
              const badge = chunk.match(/<div class="row-badge"[^>]*>([\s\S]*?)<\/div>/i)?.[1]?.replace(/<[^>]+>/g, '').trim() || '';
              const imgUrl = chunk.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i)?.[1];
              if (idNum && rawTitle) {
                pushModernEntry({ idNum, rawTitle, absUrl, badge, posterUrl: imgUrl });
              }
            }
            if (!matchedBlock) {
              let am: RegExpExecArray | null;
              while ((am = fallbackAnchorRe.exec(body)) !== null) {
                const absUrl = `${origin}${am[1]}`;
                const idNum = am[2];
                const inner = am[3];
                const rawTitle =
                  inner.match(/class="row-title"[^>]*>([\s\S]*?)<\/div>/i)?.[1]?.replace(/<[^>]+>/g, '').trim() ||
                  inner.match(/alt=["']([^"']{3,180})["']/i)?.[1]?.trim() ||
                  inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
                const imgUrl = inner.match(/src=["'](https?:\/\/[^"']+)["']/i)?.[1];
                if (idNum && rawTitle.length >= 3) {
                  pushModernEntry({ idNum, rawTitle, absUrl, badge: pageUrl.includes('Web-Series') ? 'Web Series' : 'FilmyFly', posterUrl: imgUrl });
                }
              }
            }
          }
        })
      );

      // 2) Secondary Blogger JSON feed (keeps older filmyfly.gifts catalog alive & merged)
      const bloggerOrigins = Array.from(
        new Set([origin, 'https://www.filmyfly.gifts'])
      );
      for (const bOrigin of bloggerOrigins) {
        if (entries.length >= 260) break;
        for (const startIdx of [1, 151]) {
          try {
            const feedUrl = `${bOrigin}/feeds/posts/default?alt=json&max-results=150&start-index=${startIdx}`;
            const res = await safeExternalFetch(
              feedUrl,
              { headers: { 'User-Agent': DM_UA, Accept: 'application/json' }, signal: AbortSignal.timeout(5500) },
              3
            );
            if (!res.ok) break;
            const ct = (res.headers.get('content-type') || '').toLowerCase();
            if (!ct.includes('json')) break;
            const data = (await res.json()) as {
              feed?: {
                entry?: Array<{
                  id?: { $t?: string };
                  title?: { $t?: string };
                  published?: { $t?: string };
                  content?: { $t?: string };
                  category?: Array<{ term?: string }>;
                  link?: Array<{ rel?: string; href?: string }>;
                  media$thumbnail?: { url?: string };
                }>;
              };
            };
            for (const raw of data.feed?.entry ?? []) {
              const rawIdStr = raw.id?.$t || '';
              const numId = rawIdStr.match(/post-(\d+)/i)?.[1] || String(Date.now());
              const postId = `ff-${numId}`;
              if (seenIds.has(postId)) continue;
              seenIds.add(postId);

              const rawTitle = (raw.title?.$t || '').trim();
              if (!rawTitle) continue;
              const labels = (raw.category ?? []).map((c) => c.term || '').filter(Boolean);
              const html = raw.content?.$t || '';
              const sourceUrl = raw.link?.find((l) => l.rel === 'alternate')?.href || `${bOrigin}/`;
              const posterMatch = html.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
              const posterUrl = posterMatch?.[1] || raw.media$thumbnail?.url?.replace(/\/s\d+[^/]*\//, '/s600/');
              const imdbId = html.match(/\b(tt\d{6,10})\b/i)?.[1]?.toLowerCase();
              const year = (rawTitle.match(/\b(20[12]\d|19\d\d)\b/) ?? [])[1] || '2026';
              const qualityBadge = parseFilmyFlyQuality(rawTitle);
              const cleanTitle = cleanFilmyFlyTitle(rawTitle);
              const isSeries = /series|season\s*\d+|s0?\d+/i.test(`${rawTitle} ${labels.join(' ')}`);
              const category = isSeries ? 'Series' : /hollywood|sci-?fi/i.test(rawTitle) ? 'Sci-Fi' : 'Hindi Dub';

              const linkmakeUrls: string[] = [];
              const lmRe = /href=["'](https?:\/\/[^"']*(?:linkmake|links4u|filmyfly|fast-dl|filesdl|hubcloud|pixeldrain)[^"']*)["']/gi;
              let m: RegExpExecArray | null;
              while ((m = lmRe.exec(html)) !== null && linkmakeUrls.length < 6) {
                const u = m[1].replace(/&amp;/g, '&');
                if (!linkmakeUrls.includes(u)) linkmakeUrls.push(u);
              }

              const streamUrl = `/api/filmyfly/stream?id=${encodeURIComponent(postId)}&title=${encodeURIComponent(cleanTitle)}`;
              const servers: SharedVideoRecord['servers'] = [
                {
                  id: `srv-ff-${postId}`,
                  label: `Server 1 · FilmyFly Direct (${qualityBadge})`,
                  embedUrl: streamUrl,
                  sourceUrl,
                  sourceHost: 'filmyfly',
                  kind: 'video',
                  quality: qualityBadge,
                },
              ];
              if (imdbId) {
                for (const mm of buildThirdPartyStreamingMirrors(imdbId, isSeries)) {
                  servers.push({
                    id: mm.id,
                    label: mm.label,
                    embedUrl: mm.embedUrl,
                    sourceUrl: mm.sourceUrl,
                    sourceHost: mm.sourceHost,
                    kind: mm.kind,
                    quality: mm.quality || '1080p',
                  });
                }
              }

              entries.push({
                postId,
                title: cleanTitle,
                rawTitle,
                year,
                category,
                labels,
                posterUrl,
                sourceUrl,
                linkmakeUrls,
                qualityBadge,
                addedAt: (raw.published?.$t || '').slice(0, 10) || new Date().toISOString().slice(0, 10),
                description: `${cleanTitle} — Watch & download ${qualityBadge} fast direct stream inside CinePulse.`,
                imdbId,
                item: {
                  id: postId,
                  title: cleanTitle,
                  year,
                  category,
                  duration: isSeries ? 'Full Series' : 'Full Movie',
                  channel: `CinePulse · ${qualityBadge}`,
                  servers,
                  downloads: [],
                  posterUrl,
                  fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
                  description: `${cleanTitle} — Watch & download ${qualityBadge} fast direct stream inside CinePulse.`,
                  addedAt: (raw.published?.$t || '').slice(0, 10) || new Date().toISOString().slice(0, 10),
                  published: true,
                  ...(imdbId ? { imdbId } : {}),
                },
              });
            }
          } catch {
            // Ignore single feed page failure
          }
        }
      }

      // HTML listing fallback when Blogger JSON feed is unavailable or empty on a rotating mirror
      if (entries.length === 0) {
        try {
          const htmlRes = await safeExternalFetch(
            origin,
            { headers: { 'User-Agent': DM_UA, Accept: 'text/html,*/*' }, signal: AbortSignal.timeout(5500) },
            2
          );
          if (htmlRes.ok) {
            const pageHtml = await htmlRes.text();
            const cardRe = /<a\b[^>]*href=["']([^"']+\.html[^"']*)["'][^>]*>([\s\S]{1,700}?)<\/a>/gi;
            let cm: RegExpExecArray | null;
            while ((cm = cardRe.exec(pageHtml)) !== null && entries.length < 80) {
              const rawHref = cm[1].replace(/&amp;/g, '&').trim();
              const inner = cm[2] || '';
              if (/dmca|contact|privacy|about|disclaimer|page-download/i.test(rawHref)) continue;
              const absUrl = rawHref.startsWith('http') ? rawHref : `${origin}${rawHref.startsWith('/') ? '' : '/'}${rawHref}`;
              const textTitle = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
              const altTitle = inner.match(/alt=["']([^"']{3,160})["']/i)?.[1]?.trim() || '';
              const rawTitle = (textTitle.length >= 4 ? textTitle : altTitle).slice(0, 180);
              if (!rawTitle || rawTitle.length < 3 || BLOCKED_ADULT_RE.test(rawTitle)) continue;
              if (!/\b(20[12]\d|hindi|dubbed|movie|series|hd|480p|720p|1080p|web-?dl)\b/i.test(rawTitle)) continue;
              const cleanTitle = cleanFilmyFlyTitle(rawTitle);
              const slugKey = absUrl.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(-18) || String(entries.length);
              const postId = `ff-html-${slugKey}`;
              if (seenIds.has(postId)) continue;
              seenIds.add(postId);
              const imgMatch = inner.match(/src=["'](https?:\/\/[^"']+)["']/i);
              const posterUrl = imgMatch?.[1];
              const year = (rawTitle.match(/\b(20[12]\d|19\d\d)\b/) ?? [])[1] || '2026';
              const qualityBadge = parseFilmyFlyQuality(rawTitle);
              const isSeries = /series|season\s*\d+|s0?\d+/i.test(rawTitle);
              const category = isSeries ? 'Series' : /hollywood|sci-?fi/i.test(rawTitle) ? 'Sci-Fi' : 'Hindi Dub';
              const todayIso = new Date().toISOString().slice(0, 10);
              entries.push({
                postId,
                title: cleanTitle,
                rawTitle,
                year,
                category,
                labels: ['FilmyFly', 'Latest'],
                posterUrl,
                sourceUrl: absUrl,
                linkmakeUrls: [absUrl],
                qualityBadge,
                addedAt: todayIso,
                description: `${cleanTitle} — Watch & download ${qualityBadge} fast direct stream inside CinePulse.`,
                item: {
                  id: postId,
                  title: cleanTitle,
                  year,
                  category,
                  duration: isSeries ? 'Full Series' : 'Full Movie',
                  channel: `CinePulse · ${qualityBadge}`,
                  servers: [
                    {
                      id: `srv-${postId}`,
                      label: `Server 1 · FilmyFly Direct (${qualityBadge})`,
                      embedUrl: `/api/filmyfly/stream?id=${encodeURIComponent(postId)}&title=${encodeURIComponent(cleanTitle)}`,
                      sourceUrl: absUrl,
                      sourceHost: 'filmyfly',
                      kind: 'video',
                      quality: qualityBadge,
                    },
                  ],
                  downloads: [],
                  posterUrl,
                  fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
                  description: `${cleanTitle} — Watch & download ${qualityBadge} fast direct stream inside CinePulse.`,
                  addedAt: todayIso,
                  published: true,
                },
              });
            }
          }
        } catch {
          // Ignore HTML scrape fallback error
        }
      }

      const liveCount = entries.length;
      // Always merge bundled FilmyFly entries so every ff-* ID resolves cleanly even offline
      for (const fb of getBundledFilmyFlyFallbackEntries()) {
        if (!seenIds.has(fb.postId)) {
          seenIds.add(fb.postId);
          entries.push(fb);
        }
      }

      // Use short TTL (60s) when falling back to stale snapshot so live updates resume quickly
      filmyFlyMasterCache = {
        expiresAt: Date.now() + (liveCount > 0 ? 5 * 60 * 1000 : 60 * 1000),
        entries,
        domain: origin,
      };
      return { entries, domain: origin };
    })();

    try {
      return await filmyFlyMasterInflight;
    } finally {
      filmyFlyMasterInflight = null;
    }
  }

  async function resolveFilmyFlyPostDetails(
    postIdOrUrl: string,
    titleHint?: string
  ): Promise<{ entry: FilmyFlyIndexedEntry; links: Array<{ label: string; url: string; quality: string }> } | null> {
    const { entries, domain } = await getFilmyFlyMasterIndex();
    let entry = entries.find(
      (e) => e.postId === postIdOrUrl || e.sourceUrl === postIdOrUrl || e.postId === `ff-${postIdOrUrl}`
    );
    if (!entry && titleHint) {
      entry = entries.find((e) => isSameMovieIdentity(e.title, titleHint));
    }
    if (!entry && /^https?:\/\//i.test(postIdOrUrl)) {
      const targetUrl = postIdOrUrl.replace(/^https?:\/\/(?:[a-z0-9-]+\.)*filmyfly\.[a-z.]{2,}/i, domain);
      try {
        const res = await safeExternalFetch(
          targetUrl,
          { headers: { 'User-Agent': DM_UA, Accept: 'text/html,*/*' }, signal: AbortSignal.timeout(6500) },
          3
        );
        if (res.ok) {
          const html = await res.text();
          const title = cleanFilmyFlyTitle(html.match(/<title>([^<]+)<\/title>/i)?.[1] || titleHint || 'FilmyFly Movie');
          const imdbId = html.match(/\b(tt\d{6,10})\b/i)?.[1]?.toLowerCase();
          const lmRe = /href=["'](https?:\/\/[^"']*(?:linkmake|links4u|fast-dl|filesdl|hubcloud|pixeldrain)[^"']*)["']/gi;
          const lmUrls: string[] = [];
          let m: RegExpExecArray | null;
          while ((m = lmRe.exec(html)) !== null && lmUrls.length < 6) {
            lmUrls.push(m[1].replace(/&amp;/g, '&'));
          }
          const postId = `ff-url-${Buffer.from(targetUrl).toString('base64url').slice(0, 14)}`;
          entry = {
            postId,
            title,
            rawTitle: title,
            year: (title.match(/\b(20[12]\d|19\d\d)\b/) ?? [])[1] || '2026',
            category: 'Hindi Dub',
            labels: [],
            sourceUrl: targetUrl,
            linkmakeUrls: lmUrls,
            qualityBadge: parseFilmyFlyQuality(title),
            addedAt: new Date().toISOString().slice(0, 10),
            description: `${title} — Direct stream inside CinePulse.`,
            imdbId,
            item: {
              id: postId,
              title,
              year: (title.match(/\b(20[12]\d|19\d\d)\b/) ?? [])[1] || '2026',
              category: 'Hindi Dub',
              duration: 'Full Movie',
              channel: 'CinePulse · HD',
              servers: [
                {
                  id: `srv-ff-${postId}`,
                  label: 'Server 1 · FilmyFly Direct (HD)',
                  embedUrl: `/api/filmyfly/stream?id=${encodeURIComponent(postId)}&title=${encodeURIComponent(title)}`,
                  sourceUrl: targetUrl,
                  sourceHost: 'filmyfly',
                  kind: 'video',
                  quality: 'HD',
                },
              ],
              downloads: [],
              fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
              description: `${title} — Direct stream inside CinePulse.`,
              addedAt: new Date().toISOString().slice(0, 10),
              published: true,
              ...(imdbId ? { imdbId } : {}),
            },
          };
        }
      } catch {
        // Ignore post fetch failure
      }
    }
    if (!entry) return null;

    const cached = filmyFlyLinkCache.get(entry.postId);
    if (cached && cached.expiresAt > Date.now()) {
      return { entry, links: cached.links };
    }

    const links: Array<{ label: string; url: string; quality: string }> = [];
    const seen = new Set<string>();
    const addLink = (url: string, label: string) => {
      const clean = url.replace(/&amp;/g, '&').trim();
      if (!/^https?:\/\//i.test(clean) || seen.has(clean)) return;
      seen.add(clean);
      links.push({ label, url: clean, quality: parseFilmyFlyQuality(`${label} ${clean}`) });
    };

    // Modern filmyfly.ml movie entries fetch linkmake/filesdl links on demand from their movie page
    if (entry.linkmakeUrls.length === 0 && /^https?:\/\//i.test(entry.sourceUrl)) {
      try {
        const postRes = await safeExternalFetch(
          entry.sourceUrl,
          { headers: { 'User-Agent': DM_UA, Accept: 'text/html,*/*' }, signal: AbortSignal.timeout(5500) },
          3
        );
        if (postRes.ok) {
          const postHtml = await postRes.text();
          if (!entry.imdbId) {
            const foundImdb = postHtml.match(/\b(tt\d{6,10})\b/i)?.[1]?.toLowerCase();
            if (foundImdb) entry.imdbId = foundImdb;
          }
          const lmRe = /href=["'](https?:\/\/[^"']*(?:linkmake\.in|links4u|fast-dl|filesdl|hubcloud|pixeldrain)[^"']*)["']/gi;
          let pm: RegExpExecArray | null;
          while ((pm = lmRe.exec(postHtml)) !== null && entry.linkmakeUrls.length < 6) {
            const u = pm[1].replace(/&amp;/g, '&');
            if (!/\/Tg\/|telegram/i.test(u) && !entry.linkmakeUrls.includes(u)) {
              entry.linkmakeUrls.push(u);
            }
          }
        }
      } catch {
        // Ignore movie page fetch error
      }
    }

    for (const lm of entry.linkmakeUrls.slice(0, 4)) {
      if (/\.(?:mp4|mkv|webm|m3u8)/i.test(lm) || /pixeldrain|fast-dl|filesdl|hubcloud/i.test(lm)) {
        addLink(lm, `FilmyFly ${parseFilmyFlyQuality(lm)}`);
      } else {
        try {
          const lmRes = await safeExternalFetch(
            lm,
            { headers: { 'User-Agent': DM_UA, Accept: 'text/html,*/*' }, signal: AbortSignal.timeout(5500) },
            3
          );
          if (lmRes.ok) {
            const html = await lmRes.text();
            const hrefRe = /href=["'](https?:\/\/[^"']+)["']/gi;
            let m: RegExpExecArray | null;
            while ((m = hrefRe.exec(html)) !== null && links.length < 6) {
              const u = m[1];
              if (/\.(?:mp4|mkv|webm|m3u8)|pixeldrain|fast-dl|filesdl|hubcloud|r2\.dev/i.test(u)) {
                addLink(u, `FilmyFly ${parseFilmyFlyQuality(u)}`);
              }
            }
          }
        } catch {
          // Ignore single linkmake failure
        }
      }
    }

    filmyFlyLinkCache.set(entry.postId, { expiresAt: Date.now() + 20 * 60 * 1000, links });
    return { entry, links };
  }

  async function resolveFilmyFlyFastStreamUrl(
    postIdOrUrl: string,
    qIdx = 0,
    titleHint?: string
  ): Promise<{ url: string; qualityLabel: string } | null> {
    const cacheKey = `${postIdOrUrl}:${qIdx}`;
    const cached = filmyFlyStreamCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { url: cached.url, qualityLabel: cached.qualityLabel };
    }

    const details = await resolveFilmyFlyPostDetails(postIdOrUrl, titleHint);
    if (!details) return null;

    const ordered = [details.links[qIdx], ...details.links.filter((_, idx) => idx !== qIdx)].filter(Boolean);
    for (const link of ordered.slice(0, 4)) {
      if (/\.(?:mp4|mkv|webm|m3u8)(?:[?#]|$)/i.test(link.url) && (await probePlayableStreamUrl(link.url))) {
        filmyFlyStreamCache.set(cacheKey, { expiresAt: Date.now() + 15 * 60 * 1000, url: link.url, qualityLabel: link.quality });
        return { url: link.url, qualityLabel: link.quality };
      }
      if (/pixeldrain\.(?:dev|com|net)\/u\/([a-zA-Z0-9]+)/i.test(link.url)) {
        const pdId = link.url.match(/\/u\/([a-zA-Z0-9]+)/i)?.[1];
        if (pdId) {
          const pdApi = `https://pixeldrain.dev/api/file/${pdId}`;
          if (await probePlayableStreamUrl(pdApi)) {
            filmyFlyStreamCache.set(cacheKey, { expiresAt: Date.now() + 15 * 60 * 1000, url: pdApi, qualityLabel: link.quality });
            return { url: pdApi, qualityLabel: link.quality };
          }
        }
      }
      if (/filesdl\./i.test(link.url)) {
        const dlList = await extractDirectMediaFromFilesDl(link.url);
        for (const cand of dlList.slice(0, 3)) {
          if (await probePlayableStreamUrl(cand)) {
            filmyFlyStreamCache.set(cacheKey, { expiresAt: Date.now() + 15 * 60 * 1000, url: cand, qualityLabel: link.quality });
            return { url: cand, qualityLabel: link.quality };
          }
        }
      }
      if (/fast-dl\./i.test(link.url)) {
        const fastRes = await resolveFastDlDirectUrl(link.url).catch(() => null);
        if (fastRes?.url && (await probePlayableStreamUrl(fastRes.url))) {
          filmyFlyStreamCache.set(cacheKey, { expiresAt: Date.now() + 15 * 60 * 1000, url: fastRes.url, qualityLabel: link.quality });
          return { url: fastRes.url, qualityLabel: link.quality };
        }
      }
      if (/hubdrive\.|gadgetsweb\.|hblinks\.|hubcloud\.|hubcdn\.|gdflix\./i.test(link.url)) {
        const hcList = await resolveHubCloudDirectUrls(link.url).catch(() => []);
        for (const cand of hcList.slice(0, 3)) {
          if (await probePlayableStreamUrl(cand)) {
            filmyFlyStreamCache.set(cacheKey, { expiresAt: Date.now() + 15 * 60 * 1000, url: cand, qualityLabel: link.quality });
            return { url: cand, qualityLabel: link.quality };
          }
        }
      }
    }
    return null;
  }

  async function fetchFilmyFlyCatalog(opts: {
    q?: string;
    cat?: string;
    letter?: string;
    year?: string;
    page?: number;
    forcedCategory?: string;
  }): Promise<{ items: SharedVideoRecord[]; hasMore: boolean; domain: string; totalCount: number }> {
    // FilmyFly retired per user request: rely on HDPlay4u, HDHub4u, VegaMovies, CineLite, VidPrime, FrameXTV, ArrowTV & VidSrc.to
    return { items: [], hasMore: false, domain: '', totalCount: 0 };
    const q = (opts.q || '').trim().toLowerCase();
    const cat = (opts.cat || 'all').trim().toLowerCase();
    const letter = (opts.letter || 'ALL').trim().toUpperCase();
    const year = (opts.year || 'ALL').trim();
    const page = Math.max(1, Number(opts.page) || 1);
    const pageSize = 24;

    const { entries, domain } = await getFilmyFlyMasterIndex();
    const filtered = entries.filter((e) => {
      if (q && !`${e.title} ${e.rawTitle} ${e.labels.join(' ')}`.toLowerCase().includes(q)) return false;
      if (letter !== 'ALL') {
        const first = (e.title[0] || '').toUpperCase();
        if (letter === '0-9' ? !/^\d/.test(e.title) : first !== letter) return false;
      }
      if (year !== 'ALL' && !matchesYearFilter(e.year, e.title, year)) return false;
      if (cat === 'webseries' && e.category !== 'Series') return false;
      if (cat === 'hollywood' && !/hollywood|english|sci-?fi/i.test(`${e.rawTitle} ${e.labels.join(' ')}`)) return false;
      if (cat === 'south' && !/south|telugu|tamil|kannada|malayalam/i.test(`${e.rawTitle} ${e.labels.join(' ')}`)) return false;
      if (cat === 'bollywood' && !/bollywood|hindi/i.test(`${e.rawTitle} ${e.labels.join(' ')}`)) return false;
      if (cat === 'thriller' && !/thriller|crime|mystery|horror/i.test(`${e.rawTitle} ${e.labels.join(' ')}`)) return false;
      return true;
    });

    const start = (page - 1) * pageSize;
    const slice = filtered.slice(start, start + pageSize).map((e) =>
      opts.forcedCategory ? { ...e.item, category: opts.forcedCategory } : e.item
    );
    return {
      items: slice,
      hasMore: start + pageSize < filtered.length,
      domain,
      totalCount: filtered.length,
    };
  }

  app.get('/api/filmyfly/catalog', async (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const cat = typeof req.query.cat === 'string' ? req.query.cat : 'all';
    const letter = typeof req.query.letter === 'string' ? req.query.letter : 'ALL';
    const year = typeof req.query.year === 'string' ? req.query.year : 'ALL';
    const page = Math.max(1, Number(req.query.page) || 1);
    const result = await fetchFilmyFlyCatalog({ q, cat, letter, year, page });
    res.setHeader('Cache-Control', 'public, max-age=180');
    res.json(result);
  });

  app.get('/api/filmyfly/resolve', async (req: Request, res: Response) => {
    const target = typeof req.query.id === 'string' ? req.query.id.trim() : typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const titleHint = typeof req.query.title === 'string' ? req.query.title.trim() : undefined;
    if (!target) {
      res.status(400).json({ error: 'Missing FilmyFly post id or url.' });
      return;
    }
    const details = await resolveFilmyFlyPostDetails(target, titleHint);
    if (!details) {
      res.status(404).json({ error: 'Unable to load FilmyFly movie details.' });
      return;
    }
    const servers = details.links.map((link, idx) => ({
      id: `srv-ff-${details.entry.postId}-${idx}`,
      label: `${link.label} · Direct`,
      embedUrl: `/api/filmyfly/stream?id=${encodeURIComponent(details.entry.postId)}&q=${idx}&title=${encodeURIComponent(details.entry.title)}`,
      sourceUrl: details.entry.sourceUrl,
      sourceHost: 'filmyfly',
      kind: 'video' as const,
      quality: link.quality,
    }));
    res.json({ ok: true, entry: details.entry.item, servers });
  });

  app.get('/api/filmyfly/stream', async (req: Request, res: Response) => {
    const target = typeof req.query.id === 'string' ? req.query.id.trim() : typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const qIdx = Math.max(0, Math.min(5, Number(req.query.q) || 0));
    const titleHint = typeof req.query.title === 'string' ? req.query.title.trim() : undefined;
    if (!target) {
      res.status(400).json({ error: 'Missing FilmyFly id parameter.' });
      return;
    }
    const range = req.headers.range;
    const resolved = await resolveFilmyFlyFastStreamUrl(target, qIdx, titleHint);
    let streamUrl = resolved?.url || '';

    // Atomic cross-source same-movie fallback (HDHub4u / VegaMovies) if direct FilmyFly link is temporarily unavailable
    if (!streamUrl && titleHint) {
      const [hubRes, vgRes] = await Promise.all([
        fetchHdHub4uCatalog({ q: extractRelatedKeywords(titleHint), page: 1 }).catch(() => ({ items: [] })),
        fetchVegaMoviesCatalog({ q: extractRelatedKeywords(titleHint), page: 1 }).catch(() => ({ items: [] })),
      ]);
      const hubHit = (hubRes.items ?? []).find((it) => isSameMovieIdentity(it.title, titleHint));
      if (hubHit?.servers?.[0]?.embedUrl?.includes('path=')) {
        const p = decodeURIComponent(hubHit.servers[0].embedUrl.match(/[?&]path=([^&]+)/i)?.[1] || '');
        const alt = await resolveHdHubFastStreamUrl(normalizeVegaPath(p), 0, titleHint).catch(() => null);
        if (alt?.url) streamUrl = alt.url;
      }
      if (!streamUrl) {
        const vgHit = (vgRes.items ?? []).find((it) => isSameMovieIdentity(it.title, titleHint));
        if (vgHit?.servers?.[0]?.embedUrl?.includes('path=')) {
          const p = decodeURIComponent(vgHit.servers[0].embedUrl.match(/[?&]path=([^&]+)/i)?.[1] || '');
          const alt = await resolveVegaFastStreamUrl(normalizeVegaPath(p), 0, titleHint).catch(() => null);
          if (alt?.url) streamUrl = alt.url;
        }
      }
      if (!streamUrl) {
        const hpRes = await fetchHdPlay4uCatalog({ q: extractRelatedKeywords(titleHint), page: 1 }).catch(() => ({ items: [] }));
        const hpHit = (hpRes.items ?? []).find(
          (it) => Boolean(it.imdbId && /^tt\d+$/i.test(it.imdbId)) && isSameMovieIdentity(it.title, titleHint)
        );
        if (hpHit?.imdbId) {
          const hls = await resolveHdPlayDirectStream(hpHit.imdbId).catch(() => null);
          if (hls?.m3u8Url) {
            res.redirect(302, `/api/stream/hdplay/${encodeURIComponent(hpHit.imdbId)}.m3u8`);
            return;
          }
        }
      }
    }

    if (!streamUrl) {
      res.status(404).json({ error: 'Direct FilmyFly stream temporarily unavailable — please switch to Mirror server.' });
      return;
    }

    const controller = new AbortController();
    req.on('close', () => controller.abort());
    try {
      const headers: Record<string, string> = { 'User-Agent': DM_UA, Accept: '*/*' };
      if (typeof range === 'string') headers.Range = range;
      const upstream = await safeExternalFetch(streamUrl, { headers, signal: controller.signal }, 4);
      if (!upstream.ok || !upstream.body) {
        res.status(upstream.status || 502).end();
        return;
      }
      const reader = upstream.body.getReader();
      const firstRead = await reader.read();
      const firstChunk = firstRead.value ? Buffer.from(firstRead.value) : null;
      const isEbmlMkv =
        firstChunk !== null &&
        firstChunk.length >= 4 &&
        firstChunk[0] === 0x1a &&
        firstChunk[1] === 0x45 &&
        firstChunk[2] === 0xdf &&
        firstChunk[3] === 0xa3;
      res.status(upstream.status);
      const ct = (upstream.headers.get('content-type') || '').toLowerCase();
      const cl = upstream.headers.get('content-length');
      const cr = upstream.headers.get('content-range');
      const isMkvCt = isEbmlMkv || /mkv|matroska/i.test(ct);
      const normalizedCt = isMkvCt ? 'video/webm' : !ct || ct.includes('octet-stream') ? 'video/mp4' : ct;
      res.setHeader('Content-Type', normalizedCt);
      if (isMkvCt) res.setHeader('X-CinePulse-Container', 'mkv');
      if (cl) res.setHeader('Content-Length', cl);
      if (cr) res.setHeader('Content-Range', cr);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, X-CinePulse-Container');
      res.setHeader('Cache-Control', 'no-store');
      if (firstChunk && firstChunk.length > 0) {
        res.write(firstChunk);
      }
      if (!firstRead.done) {
        const pump = async () => {
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done || res.writableEnded || req.destroyed) break;
              if (value && value.length > 0) {
                const ok = res.write(Buffer.from(value));
                if (!ok) await new Promise<void>((r) => res.once('drain', () => r()));
              }
            }
          } catch {
            // Stream closed early
          } finally {
            if (!res.writableEnded) res.end();
          }
        };
        req.on('close', () => {
          try { void reader.cancel(); } catch {}
        });
        await pump();
      } else {
        res.end();
      }
    } catch (err) {
      if (!res.headersSent) res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // ============================================================================
  // HDHub4u Live-Beacon Rotating Domain Auto-Discovery, Scraper & Multi-Mirror Resolver
  // ============================================================================
  const HDHUB_BEACON_URLS = [
    'https://dns.pingora.fyi/v2/host',
    'https://h4.suncdn.org/host/',
    'https://points.topapii.com/host/',
    'https://ml.theapii.org/host/',
  ];
  const HDHUB_STATIC_CANDIDATES = [
    'https://hdhub4u.eat',
    'https://hdhub4u.tv',
    'https://hdhub4u.hot',
    'https://hdhub4u.cl',
    'https://hdhub4u.ms',
    'https://hdhub4u.ag',
    'https://hdhub4u.ec',
    'https://hdhub4u.fans',
    'https://hdhub4u.rehab',
    'https://hdhub4u.lol',
    'https://hdhub4u.vip',
    'https://hdhub4u.to',
    'https://new18.hdhub4u.cl',
    'https://new19.hdhub4u.cl',
    'https://new20.hdhub4u.cl',
    'https://new21.hdhub4u.cl',
    'https://new22.hdhub4u.cl',
    'https://new23.hdhub4u.cl',
    'https://new17.hdhub4u.cl',
    'https://new18.hdhub4u.hot',
    'https://new19.hdhub4u.hot',
  ];
  let cachedHdHubOrigin: { origin: string; expiresAt: number } | null = null;
  let hdHubOriginInflight: Promise<string> | null = null;
  let hdHubUnavailableUntil = 0;
  const hdHubCatalogCache = new Map<
    string,
    { expiresAt: number; payload: { items: ReturnType<typeof parseHdHubArticlesFromHtml>; hasMore: boolean; domain: string; totalCount?: number } }
  >();
  let hdHubMasterCache: { expiresAt: number; items: ReturnType<typeof parseHdHubArticlesFromHtml>; domain: string } | null = null;
  let hdHubMasterInflight: Promise<{ items: ReturnType<typeof parseHdHubArticlesFromHtml>; domain: string }> | null = null;
  const hdHubPostCache = new Map<
    string,
    {
      expiresAt: number;
      data: {
        title: string;
        year: string;
        posterUrl?: string;
        imdbId?: string;
        description: string;
        isSeries: boolean;
        watchEmbedUrl?: string;
        hdPlayEmbed?: { embedUrl: string; sourceUrl: string };
        directLinks: Array<{ label: string; url: string; quality: string }>;
      };
    }
  >();

  function looksLikeHdHubHtml(html: string): boolean {
    return /class="[^"]*thumb[^"]*"/i.test(html) && /hdhub4u|tmdb\.org|full\s*movie|web\s*series|dual\s*audio/i.test(html);
  }

  async function resolveActiveHdHubDomain(forceRefresh = false): Promise<string> {
    if (!forceRefresh && cachedHdHubOrigin && cachedHdHubOrigin.expiresAt > Date.now()) {
      return cachedHdHubOrigin.origin;
    }
    if (!forceRefresh && hdHubUnavailableUntil > Date.now()) {
      return persistedDiscoveredDomains.hdhub4u || 'https://hdhub4u.tv';
    }
    if (hdHubOriginInflight && !forceRefresh) {
      return hdHubOriginInflight;
    }

    hdHubOriginInflight = (async () => {
      // 1. Try HDHub4u live DNS/host beacons first (instant daily rotating origin)
      const beaconHits = await Promise.all(
        HDHUB_BEACON_URLS.map(async (bUrl) => {
          try {
            const bRes = await fetch(bUrl, {
              headers: { 'User-Agent': DM_UA, Accept: 'application/json' },
              signal: AbortSignal.timeout(2400),
            });
            if (!bRes.ok) return null;
            const json = (await bRes.json().catch(() => null)) as { c?: string; h?: string; host?: string; url?: string } | null;
            if (!json) return null;
            if (typeof json.c === 'string' && json.c.trim()) {
              const decoded = Buffer.from(json.c.trim(), 'base64').toString('utf8').trim();
              if (/^https?:\/\//i.test(decoded)) return new URL(decoded).origin;
            }
            const rawHost = json.url || json.host || (json.h ? Buffer.from(json.h.trim(), 'base64').toString('utf8').trim() : '');
            if (rawHost) {
              const withProto = /^https?:\/\//i.test(rawHost) ? rawHost : `https://${rawHost}`;
              return new URL(withProto).origin;
            }
          } catch {
            // Ignore beacon error
          }
          return null;
        })
      );

      const prioritizedCandidates = Array.from(
        new Set(
          [
            ...beaconHits.filter((x): x is string => Boolean(x)),
            cachedHdHubOrigin?.origin,
            persistedDiscoveredDomains.hdhub4u,
            ...HDHUB_STATIC_CANDIDATES,
          ].filter((x): x is string => Boolean(x))
        )
      ).slice(0, 10);

      const probeCandidate = async (candidate: string): Promise<string | null> => {
        try {
          const resp = await safeExternalFetch(candidate, {
            headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
            signal: AbortSignal.timeout(4500),
          }, 3);
          if (!resp.ok) return null;
          const html = (await resp.text()).slice(0, 420000);
          if (!looksLikeHdHubHtml(html)) return null;
          return new URL(resp.url || candidate).origin;
        } catch {
          return null;
        }
      };

      const winner = await raceFirstTruthy(prioritizedCandidates.map((c) => () => probeCandidate(c)));
      if (winner) {
        hdHubUnavailableUntil = 0;
        cachedHdHubOrigin = { origin: winner, expiresAt: Date.now() + 15 * 60 * 1000 };
        recordDiscoveredDomain('hdhub4u', winner);
        return winner;
      }

      hdHubUnavailableUntil = Date.now() + 90 * 1000;
      const fallback = cachedHdHubOrigin?.origin || persistedDiscoveredDomains.hdhub4u || 'https://hdhub4u.tv';
      cachedHdHubOrigin = { origin: fallback, expiresAt: Date.now() + 10 * 60 * 1000 };
      return fallback;
    })();

    try {
      return await hdHubOriginInflight;
    } finally {
      hdHubOriginInflight = null;
    }
  }

  function cleanHdHubDisplayTitle(rawTitle: string): string {
    const decoded = decodeHtmlEntities(rawTitle);
    return sanitizeExternalTitle(
      decoded
        .replace(/\|\s*(Full\s*Movie|Full\s*Series|PrimeVideo\s*Series|Netflix\s*Series|JioHotstar\s*Series|Zee5\s*Series|SonyLiv\s*Series).*$/i, '')
        .replace(/\*?\b(720p|480p|1080p|2160p|4k)\s*(cam|hdcam|tsrip|hdts|hdtc)?\b/gi, ' ')
        .replace(/\b(x264|x265|10bit|hevc|web-?dl|webrip|hdrip|hdtc|hdts|hdcam|camrip|tsrip|ds4k|bluray|dvdrip|brrip|esubs|hc-esubs|dual\s*audio|dd\d\.\d|hq|hindi\s*\(clean\)|hindi\s*audio\s*(tsrip|hdts|hdtc|cam)?|full\s*movie|ep\s*[–-]\s*\d+\s*added)\b/gi, ' ')
        .replace(/\[[\s/&\-–]*\]|\(\s*\)/g, ' ')
        .replace(/&\s*\[\s*\/\s*-\s*\]/g, ' ')
        .replace(/\s*[-–|]+\s*(?=[-–|\[]|$)/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .replace(/\s*[-–|&*]+\s*$/g, '')
        .trim()
    );
  }

  function parseHdHubArticlesFromHtml(html: string, origin: string, forcedCategory?: string) {
    const items: Array<{
      id: string;
      title: string;
      year: string;
      category: string;
      duration: string;
      channel: string;
      servers: Array<{
        id: string;
        label: string;
        embedUrl: string;
        sourceUrl: string;
        sourceHost: string;
        kind: 'video' | 'iframe';
        quality: string;
      }>;
      downloads: Array<{ label: string; url: string; quality?: string }>;
      posterUrl?: string;
      fallbackGradient: string;
      description: string;
      addedAt: string;
      published: boolean;
    }> = [];
    const seenIds = new Set<string>();
    const thumbRe = /<li[^>]*class="[^"]*thumb[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
    let m: RegExpExecArray | null;
    while ((m = thumbRe.exec(html)) !== null) {
      const block = m[1];
      const hrefMatch = block.match(/<a[^>]+href=["']([^"']+)["']/i);
      const figTitle = block.match(/<figcaption[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i)?.[1]?.replace(/<[^>]+>/g, ' ');
      const altMatch = block.match(/<img[^>]+alt=["']([^"']+)["']/i)?.[1];
      const rawTitle = decodeHtmlEntities(figTitle || altMatch || '').trim();
      const rawHref = hrefMatch?.[1]?.trim() || '';
      if (!rawHref || !rawTitle || rawHref === '#' || BLOCKED_ADULT_RE.test(rawTitle)) continue;

      const postPath = normalizeVegaPath(rawHref);
      if (postPath === '/' || /\/page\/\d+|\/category\//i.test(postPath)) continue;
      const slugKey = postPath.replace(/^\/+|\/+$/g, '').toLowerCase();
      const stableId = `hdhub-${Buffer.from(slugKey).toString('base64url').slice(0, 14)}`;
      if (seenIds.has(stableId)) continue;
      seenIds.add(stableId);

      const imgMatch =
        block.match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/i) ||
        block.match(/<img[^>]+src=['"]([^'"]+)['"]/i);
      let posterUrl = imgMatch?.[1]?.trim() || undefined;
      if (posterUrl) {
        if (posterUrl.startsWith('//')) posterUrl = `https:${posterUrl}`;
        else if (posterUrl.startsWith('/')) posterUrl = new URL(posterUrl, origin).toString();
        posterUrl = posterUrl.replace('/w342/', '/w500/');
        if (!/^https:\/\//i.test(posterUrl)) posterUrl = undefined;
      }

      const yearMatch = rawTitle.match(/\b(19\d\d|20[0-2]\d)\b/);
      const year = yearMatch?.[1] ?? '2026';
      const cleanTitle = cleanHdHubDisplayTitle(rawTitle) || rawTitle;
      const category = inferVegaCategory(rawTitle, forcedCategory);
      const qualityBadge = /2160p|4k/i.test(rawTitle)
        ? '4K'
        : /1080p/i.test(rawTitle)
        ? '1080p'
        : /720p/i.test(rawTitle)
        ? '720p'
        : 'HD';
      const sourceUrl = new URL(postPath, origin).toString();
      const streamUrl = `/api/hdhub4u/stream?path=${encodeURIComponent(postPath)}&title=${encodeURIComponent(cleanTitle)}`;

      items.push({
        id: stableId,
        title: cleanTitle,
        year,
        category,
        duration: category === 'Series' ? 'Full Series' : 'Full Movie',
        channel: `CinePulse · ${qualityBadge}`,
        servers: [
          {
            id: `srv-hdhub-${stableId}`,
            label: `Server 1 · HDHub4u Direct (${qualityBadge})`,
            embedUrl: streamUrl,
            sourceUrl,
            sourceHost: 'hdhub4u',
            kind: 'video',
            quality: qualityBadge,
          },
        ],
        downloads: [],
        posterUrl,
        fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
        description: `${decodeHtmlEntities(rawTitle)} — Watch & stream directly inside CinePulse.`,
        addedAt: new Date().toISOString().slice(0, 10),
        published: true,
      });
    }
    return items;
  }

  async function getHdHubMasterIndex(): Promise<{ items: ReturnType<typeof parseHdHubArticlesFromHtml>; domain: string }> {
    if (hdHubMasterCache && hdHubMasterCache.expiresAt > Date.now()) {
      return { items: hdHubMasterCache.items, domain: hdHubMasterCache.domain };
    }
    if (hdHubMasterInflight) return hdHubMasterInflight;

    hdHubMasterInflight = (async () => {
      const origin = await resolveActiveHdHubDomain();
      const targetUrls = [
        `${origin}/`,
        `${origin}/page/2/`,
        `${origin}/page/3/`,
        `${origin}/page/4/`,
        `${origin}/category/bollywood-movies/`,
        `${origin}/category/south-hindi-movies/`,
        `${origin}/category/hollywood-movies/`,
        `${origin}/category/web-series/`,
      ];
      const seen = new Set<string>();
      const allItems: ReturnType<typeof parseHdHubArticlesFromHtml> = [];
      let effectiveOrigin = origin;

      const settled = await Promise.all(
        targetUrls.map(async (u) => {
          try {
            const resp = await safeExternalFetch(u, {
              headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
              signal: AbortSignal.timeout(6500),
            }, 4);
            if (!resp.ok) return [];
            const html = await resp.text();
            if (!looksLikeHdHubHtml(html)) return [];
            effectiveOrigin = new URL(resp.url || origin).origin;
            return parseHdHubArticlesFromHtml(html, effectiveOrigin);
          } catch {
            return [];
          }
        })
      );
      for (const list of settled) {
        for (const it of list) {
          if (!seen.has(it.id)) {
            seen.add(it.id);
            allItems.push(it);
          }
        }
      }
      if (allItems.length > 0) {
        hdHubMasterCache = { expiresAt: Date.now() + 15 * 60 * 1000, items: allItems, domain: effectiveOrigin };
      }
      return { items: allItems, domain: effectiveOrigin };
    })();

    try {
      return await hdHubMasterInflight;
    } finally {
      hdHubMasterInflight = null;
    }
  }

  async function fetchHdHub4uCatalog(opts: {
    q?: string;
    cat?: string;
    letter?: string;
    year?: string;
    page?: number;
    forcedCategory?: string;
  }): Promise<{ items: ReturnType<typeof parseHdHubArticlesFromHtml>; hasMore: boolean; domain: string; totalCount?: number }> {
    const q = (opts.q ?? '').trim();
    const cat = (opts.cat ?? 'all').trim().toLowerCase();
    const letter = (opts.letter ?? 'ALL').trim().toUpperCase();
    const year = (opts.year ?? 'ALL').trim();
    const page = Math.max(1, Math.min(25, Number(opts.page) || 1));
    const cacheKey = `hdhub:v1:${cat}:${letter}:${year}:${page}:${q.toLowerCase()}`;
    const cached = hdHubCatalogCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload;
    }

    const buildTargetUrl = (origin: string, searchStory = q) => {
      if (searchStory) {
        return page > 1
          ? `${origin}/page/${page}/?s=${encodeURIComponent(searchStory)}`
          : `${origin}/?s=${encodeURIComponent(searchStory)}`;
      }
      const catPathMap: Record<string, string> = {
        bollywood: '/category/bollywood-movies/',
        south: '/category/south-hindi-movies/',
        webseries: '/category/web-series/',
        netflix: '/category/web-series/',
        hotstar: '/category/bollywood-movies/',
        hollywood: '/category/hollywood-movies/',
        thriller: '/category/thriller/',
        action: '/category/action/',
        comedy: '/category/comedy/',
        horror: '/category/horror/',
        anime: '/category/anime/',
        punjabi: '/category/punjabi/',
      };
      const basePath = catPathMap[cat] || '/';
      return page > 1 ? `${origin}${basePath.replace(/\/+$/, '')}/page/${page}/` : `${origin}${basePath}`;
    };

    if (letter !== 'ALL' || (year && year !== 'ALL')) {
      const origin = await resolveActiveHdHubDomain();
      const yearSearchTerm = /^\d{4}$/.test(year) ? year : '';
      const searchTerm = [q, yearSearchTerm, letter !== 'ALL' && letter !== '0-9' ? letter : '']
        .filter(Boolean)
        .join(' ')
        .trim();
      const [master, liveSearchItems] = await Promise.all([
        getHdHubMasterIndex().catch(() => ({ items: [], domain: origin })),
        (async () => {
          if (!searchTerm || page > 3) return [];
          try {
            const resp = await safeExternalFetch(buildTargetUrl(origin, searchTerm), {
              headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
              signal: AbortSignal.timeout(6000),
            }, 4);
            if (!resp.ok) return [];
            const html = await resp.text();
            if (!looksLikeHdHubHtml(html)) return [];
            return parseHdHubArticlesFromHtml(html, new URL(resp.url || origin).origin, opts.forcedCategory);
          } catch {
            return [];
          }
        })(),
      ]);

      const qLower = q.toLowerCase();
      const seen = new Set<string>();
      const matched: ReturnType<typeof parseHdHubArticlesFromHtml> = [];
      for (const it of [...liveSearchItems, ...master.items]) {
        if (!matchesAZLetter(it.title, letter)) continue;
        if (!matchesYearFilter(it.year, it.title, year)) continue;
        if (qLower && !`${it.title} ${it.description}`.toLowerCase().includes(qLower)) continue;
        if (seen.has(it.id)) continue;
        seen.add(it.id);
        matched.push(opts.forcedCategory ? { ...it, category: opts.forcedCategory } : it);
      }
      if (letter !== 'ALL') {
        matched.sort((a, b) => a.title.localeCompare(b.title));
      }
      const pageSize = 24;
      const sliced = matched.slice((page - 1) * pageSize, page * pageSize);
      const payload = {
        items: sliced,
        hasMore: page * pageSize < matched.length,
        domain: master.domain || origin,
        totalCount: matched.length,
      };
      hdHubCatalogCache.set(cacheKey, { expiresAt: Date.now() + 6 * 60 * 1000, payload });
      return payload;
    }

    if (hdHubUnavailableUntil > Date.now()) {
      return { items: [], hasMore: false, domain: cachedHdHubOrigin?.origin ?? '', totalCount: 0 };
    }

    for (let attempt = 0; attempt < 1; attempt++) {
      const origin = await resolveActiveHdHubDomain(false);
      if (hdHubUnavailableUntil > Date.now()) break;
      const targetUrl = buildTargetUrl(origin);
      try {
        const resp = await safeExternalFetch(targetUrl, {
          headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
          signal: AbortSignal.timeout(5500),
        }, 3);
        if (!resp.ok) {
          hdHubUnavailableUntil = Date.now() + 90 * 1000;
          continue;
        }
        const effectiveOrigin = new URL(resp.url || origin).origin;
        const html = await resp.text();
        if (!looksLikeHdHubHtml(html)) {
          hdHubUnavailableUntil = Date.now() + 90 * 1000;
          continue;
        }
        cachedHdHubOrigin = { origin: effectiveOrigin, expiresAt: Date.now() + 15 * 60 * 1000 };
        recordDiscoveredDomain('hdhub4u', effectiveOrigin);
        const parsedItems = parseHdHubArticlesFromHtml(html, effectiveOrigin, opts.forcedCategory);
        let items = parsedItems;
        if (q) {
          const strictPageHits = parsedItems.filter((it) => matchesSearchQueryStrict(q, it.title, it.description));
          const master = strictPageHits.length < 3 ? await getHdHubMasterIndex().catch(() => ({ items: [], domain: effectiveOrigin })) : { items: [], domain: effectiveOrigin };
          const seenSearch = new Set<string>();
          const combinedSearch: typeof parsedItems = [];
          for (const it of [...strictPageHits, ...master.items]) {
            if (!matchesSearchQueryStrict(q, it.title, it.description)) continue;
            if (seenSearch.has(it.id)) continue;
            seenSearch.add(it.id);
            combinedSearch.push(opts.forcedCategory ? { ...it, category: opts.forcedCategory } : it);
          }
          combinedSearch.sort((a, b) => scoreSearchTitleRelevance(q, b.title) - scoreSearchTitleRelevance(q, a.title));
          items = combinedSearch;
        }
        const payload = {
          items,
          hasMore: !q && items.length >= 16 && page < 20,
          domain: effectiveOrigin,
          totalCount: q ? items.length : Math.max(hdHubMasterCache?.items.length ?? 0, items.length),
        };
        hdHubCatalogCache.set(cacheKey, { expiresAt: Date.now() + 6 * 60 * 1000, payload });
        return payload;
      } catch {
        hdHubUnavailableUntil = Date.now() + 90 * 1000;
      }
    }

    return { items: [], hasMore: false, domain: cachedHdHubOrigin?.origin ?? '', totalCount: 0 };
  }

  async function resolveHdHubPostDetails(
    postPathOrUrl: string,
    opts?: { skipHdPlayProbe?: boolean; titleHint?: string }
  ) {
    const postPath = normalizeVegaPath(postPathOrUrl);
    const cached = hdHubPostCache.get(postPath);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    const fetchHdHubPostHtml = async (origin: string, relPath: string): Promise<{ html: string; effectiveOrigin: string } | null> => {
      try {
        const targetUrl = new URL(relPath, origin).toString();
        const resp = await safeExternalFetch(targetUrl, {
          headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
          signal: AbortSignal.timeout(5500),
        }, 4);
        if (!resp.ok) return null;
        const html = await resp.text();
        if (!/hubdrive|hubcloud|hubcdn|vidaraa|hdhub4u|IMDb|<title>/i.test(html)) return null;
        return { html, effectiveOrigin: new URL(resp.url || origin).origin };
      } catch {
        return null;
      }
    };

    for (let attempt = 0; attempt < 2; attempt++) {
      const origin = await resolveActiveHdHubDomain(attempt > 0);
      let fetched = await fetchHdHubPostHtml(origin, postPath);
      if (!fetched) {
        const slugWords = postPath
          .replace(/^\/+|\/+$/g, '')
          .replace(/[-_]+/g, ' ')
          .replace(/\b(hindi|full|movie|series|webrip|hdtc|web-dl|480p|720p|1080p)\b/gi, ' ')
          .trim()
          .split(/\s+/)
          .slice(0, 5)
          .join(' ');
        const qTerm = (opts?.titleHint || slugWords || '').trim();
        if (qTerm.length >= 3) {
          try {
            const sRes = await safeExternalFetch(`${origin}/?s=${encodeURIComponent(qTerm)}`, {
              headers: { 'User-Agent': DM_UA, Accept: 'text/html' },
              signal: AbortSignal.timeout(5500),
            }, 4);
            if (sRes.ok) {
              const sHtml = await sRes.text();
              const matched = parseHdHubArticlesFromHtml(sHtml, origin);
              const strictHub = matched.find((it) => isStrictTitleMatch(it.title, qTerm));
              const firstSrc = strictHub?.servers?.[0]?.sourceUrl;
              if (firstSrc) {
                fetched = await fetchHdHubPostHtml(origin, normalizeVegaPath(firstSrc));
              }
            }
          } catch {
            // Ignore search relocation failure
          }
        }
      }
      if (!fetched) {
        cachedHdHubOrigin = null;
        continue;
      }

      const { html, effectiveOrigin } = fetched;
      cachedHdHubOrigin = { origin: effectiveOrigin, expiresAt: Date.now() + 15 * 60 * 1000 };
      recordDiscoveredDomain('hdhub4u', effectiveOrigin);

      const ogTitleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<title>([^<]+)<\/title>/i);
      const rawTitle = decodeHtmlEntities(ogTitleMatch?.[1] ?? '')
        .replace(/\s*[-–|]\s*HDHub4u.*$/i, '')
        .trim();
      const title = cleanHdHubDisplayTitle(rawTitle) || opts?.titleHint || 'HDHub4u Cinema';
      const yearMatch = rawTitle.match(/\b(19\d\d|20[0-2]\d)\b/);
      const year = yearMatch?.[1] ?? '2026';
      const isSeries = /season\s*\d+|all\s*episodes|ep\s*[–-]\s*\d+|web\s*series|series\b/i.test(rawTitle);

      let posterUrl =
        html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
        html.match(/<img[^>]+src=["'](https:\/\/image\.tmdb\.org\/[^"']+)["']/i)?.[1];
      if (posterUrl) posterUrl = posterUrl.replace('/w342/', '/w500/');

      const imdbMatch = html.match(/\b(tt\d{6,10})\b/i);
      const imdbId = imdbMatch?.[1]?.toLowerCase();

      let watchEmbedUrl: string | undefined;
      const directLinks: Array<{ label: string; url: string; quality: string }> = [];
      const linkRe = /<a[^>]+href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let lm: RegExpExecArray | null;
      while ((lm = linkRe.exec(html)) !== null) {
        const href = decodeHtmlEntities(lm[1]);
        const text = decodeHtmlEntities(lm[2].replace(/<[^>]+>/g, ' '));
        if (/vidaraa\.|pioqthn\./i.test(href) || /watch\s*online/i.test(text)) {
          if (!watchEmbedUrl && /^https:\/\//i.test(href)) {
            watchEmbedUrl = href;
          }
          continue;
        }
        if (/hubdrive\.|hubcloud\.|pixeldrain\.|filesdl\.|fast-dl\.|gdflix\.|gadgetsweb\.|hblinks\.|hubcdn\./i.test(href)) {
          if (!directLinks.some((x) => x.url === href)) {
            const qTag = text.match(/2160p|4k|1080p|720p|480p|360p/i)?.[0]?.toUpperCase() || 'HD';
            directLinks.push({
              label: text || `HDHub4u ${qTag}`,
              url: href,
              quality: qTag,
            });
          }
        }
      }
      const inferHubMb = (label: string, quality: string): number => {
        const txt = `${label} ${quality}`;
        const gb = txt.match(/(\d+(?:\.\d+)?)\s*gb/i);
        if (gb) return Number(gb[1]) * 1024;
        const mb = txt.match(/(\d+(?:\.\d+)?)\s*mb/i);
        if (mb) return Number(mb[1]);
        if (/360p/i.test(txt)) return 260;
        if (/480p/i.test(txt)) return 420;
        if (/720p/i.test(txt)) return 900;
        if (/1080p/i.test(txt)) return 1800;
        if (/2160p|4k/i.test(txt)) return 3800;
        return 850;
      };
      directLinks.sort((a, b) => inferHubMb(a.label, a.quality) - inferHubMb(b.label, b.quality));

      let hdPlayEmbed: { embedUrl: string; sourceUrl: string; isDirectHls?: boolean } | undefined;
      if (imdbId && !opts?.skipHdPlayProbe) {
        try {
          const resolvedHp = await Promise.race([
            resolveHdPlayDirectStream(imdbId, isSeries ? { season: 1, episode: 1 } : undefined),
            new Promise<null>((r) => setTimeout(() => r(null), 2200)),
          ]);
          if (resolvedHp) {
            hdPlayEmbed = {
              embedUrl: `/api/stream/hdplay/${encodeURIComponent(imdbId)}.m3u8${isSeries ? '?s=1&ep=1' : ''}`,
              sourceUrl: `${resolvedHp.origin}${isSeries ? `/series/${imdbId}` : `/watch/${imdbId}`}`,
              isDirectHls: true,
            };
          }
        } catch {
          // Ignore hdplay probe failure
        }
      }

      const data = {
        title,
        year,
        posterUrl,
        imdbId,
        description: `${rawTitle || title} — Watch full ${isSeries ? 'series' : 'movie'} directly in CinePulse.`,
        isSeries,
        watchEmbedUrl,
        hdPlayEmbed,
        directLinks,
      };
      if (!opts?.skipHdPlayProbe || !imdbId) {
        hdHubPostCache.set(postPath, { expiresAt: Date.now() + 25 * 60 * 1000, data });
      }
      return data;
    }

    return null;
  }

  async function extractDirectMediaFromFilesDl(filesDlUrl: string): Promise<string[]> {
    const out: string[] = [];
    const seen = new Set<string>();
    const addUrl = (raw: string) => {
      const cleaned = raw.replace(/&amp;/gi, '&').trim();
      if (!/^https?:\/\//i.test(cleaned) || seen.has(cleaned)) return;
      seen.add(cleaned);
      out.push(cleaned);
    };
    try {
      const res = await safeExternalFetch(filesDlUrl, {
        headers: { 'User-Agent': DM_UA, Accept: 'text/html,*/*' },
        signal: AbortSignal.timeout(7500),
      }, 4);
      if (!res.ok) return out;
      const html = await res.text();
      const hrefRe = /href=["'](https?:\/\/[^"']+)["']/gi;
      let m: RegExpExecArray | null;
      while ((m = hrefRe.exec(html)) !== null) {
        const href = m[1];
        if (/\.(?:mp4|mkv|webm|m4v|m3u8)(?:[?#]|$)/i.test(href) || /r2\.dev|workers\.dev|googleusercontent|pixeldrain\.(?:dev|com|net)\/api\/file|fsl\./i.test(href)) {
          addUrl(href);
        }
      }
      const pdRe = /https?:\/\/pixeldrain\.(?:dev|com|net)\/u\/([a-zA-Z0-9]+)/gi;
      while ((m = pdRe.exec(html)) !== null) {
        addUrl(`https://pixeldrain.dev/api/file/${m[1]}`);
      }
    } catch {
      // Ignore upstream errors
    }
    return out;
  }

  async function resolveHdHubFastStreamUrl(
    postPath: string,
    linkIndex = 0,
    titleHint?: string
  ): Promise<{ url: string; qualityLabel: string } | null> {
    const cacheKey = `hdhubstream:${postPath}:${linkIndex}`;
    const cached = vegaStreamUrlCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { url: cached.url, qualityLabel: cached.filename || 'HD' };
    }
    const existing = vegaStreamInflight.get(cacheKey);
    if (existing) return existing;

    const work = (async (): Promise<{ url: string; qualityLabel: string } | null> => {
      const details = await resolveHdHubPostDetails(postPath, { skipHdPlayProbe: true, titleHint });
      if (!details) return null;

      const ordered = [
        details.directLinks[linkIndex],
        ...details.directLinks.filter((_, idx) => idx !== linkIndex),
      ].filter(Boolean);

      const resolveLink = async (link: { label: string; url: string }): Promise<{ url: string; qualityLabel: string } | null> => {
        const pdMatch = link.url.match(/pixeldrain\.(?:dev|com|net)\/u\/([a-zA-Z0-9]+)/i);
        if (pdMatch?.[1]) {
          const pdApi = `https://pixeldrain.dev/api/file/${pdMatch[1]}`;
          if (await probePlayableStreamUrl(pdApi)) {
            return { url: pdApi, qualityLabel: link.label };
          }
        }
        if (/fast-dl\./i.test(link.url)) {
          const fastRes = await resolveFastDlDirectUrl(link.url);
          if (fastRes?.url && (await probePlayableStreamUrl(fastRes.url))) {
            return { url: fastRes.url, qualityLabel: link.label };
          }
        }
        if (/filesdl\./i.test(link.url)) {
          const dlList = await extractDirectMediaFromFilesDl(link.url);
          for (const cand of dlList.slice(0, 3)) {
            if (await probePlayableStreamUrl(cand)) {
              return { url: cand, qualityLabel: link.label };
            }
          }
        }
        if (/hubdrive\.|gadgetsweb\.|hblinks\.|hubcloud\.|hubcdn\.|gdflix\./i.test(link.url)) {
          const hcList = await resolveHubCloudDirectUrls(link.url);
          for (const cand of hcList.slice(0, 4)) {
            if (await probePlayableStreamUrl(cand)) {
              return { url: cand, qualityLabel: link.label };
            }
          }
        }
        return null;
      };

      const raced = await raceFirstTruthy(ordered.slice(0, 2).map((l) => () => resolveLink(l)));
      const hit =
        raced ??
        (ordered.length > 2 ? await raceFirstTruthy(ordered.slice(2, 4).map((l) => () => resolveLink(l))) : null);
      if (hit) {
        vegaStreamUrlCache.set(cacheKey, { url: hit.url, filename: hit.qualityLabel, expiresAt: Date.now() + 120 * 60 * 1000 });
        return hit;
      }
      return null;
    })();

    vegaStreamInflight.set(cacheKey, work);
    try {
      return await work;
    } finally {
      vegaStreamInflight.delete(cacheKey);
    }
  }

  app.get('/api/hdhub4u/catalog', async (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const cat = typeof req.query.cat === 'string' ? req.query.cat.trim().toLowerCase() : 'all';
    const letter = typeof req.query.letter === 'string' ? req.query.letter.trim().toUpperCase() : 'ALL';
    const year = typeof req.query.year === 'string' ? req.query.year.trim() : 'ALL';
    const page = Math.max(1, Math.min(25, Number(req.query.page) || 1));
    const result = await fetchHdHub4uCatalog({ q, cat, letter, year, page });
    const hindiItems = result.items.filter((it) => isHindiCinemaVideo(it));
    res.json({
      items: hindiItems,
      page,
      hasMore: result.hasMore,
      domain: result.domain,
      totalCount: result.totalCount ?? result.items.length,
    });
  });

  app.get('/api/hdhub4u/resolve', async (req: Request, res: Response) => {
    const rawPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const titleHint = typeof req.query.title === 'string' ? req.query.title.trim() : undefined;
    const postPath = normalizeVegaPath(rawPath || rawUrl);
    if (!postPath || postPath === '/') {
      res.status(400).json({ error: 'Missing HDHub4u post path or url.' });
      return;
    }
    const details = await resolveHdHubPostDetails(postPath, { titleHint });
    if (!details) {
      res.status(404).json({ error: 'Unable to load HDHub4u movie details.' });
      return;
    }
    const servers: ResolvedStreamServer[] = [];
    if (details.hdPlayEmbed) {
      const isDirectHp = details.hdPlayEmbed.embedUrl.startsWith('/api/stream/hdplay/');
      servers.push({
        id: `srv-hdhub-hp-${details.imdbId || 'hd'}`,
        label: isDirectHp ? 'Server 1 · Direct HLS (Multi-Audio · No Block)' : 'Server 1 · Adaptive HLS (Multi-Audio)',
        embedUrl: details.hdPlayEmbed.embedUrl,
        sourceUrl: details.hdPlayEmbed.sourceUrl,
        sourceHost: isDirectHp ? 'openframe-direct' : getCurrentHdPlayOrigin().replace(/^https?:\/\//i, ''),
        kind: isDirectHp ? 'video' : 'iframe',
        quality: '1080p',
        ...(isDirectHp ? { codec: 'HLS' } : {}),
      });
    }
    if (details.watchEmbedUrl) {
      servers.push({
        id: `srv-hdhub-watch-${Buffer.from(postPath).toString('base64url').slice(0, 8)}`,
        label: 'Watch Online · Mirror Stream',
        embedUrl: details.watchEmbedUrl,
        sourceUrl: details.watchEmbedUrl,
        sourceHost: 'vidaraa',
        kind: 'iframe',
        quality: 'HD',
      });
    }
    details.directLinks.slice(0, 4).forEach((link, idx) => {
      servers.push({
        id: `srv-hdhub-dl-${idx}`,
        label: `${link.label} · Direct Stream`,
        embedUrl: `/api/hdhub4u/stream?path=${encodeURIComponent(postPath)}&q=${idx}&title=${encodeURIComponent(details.title)}`,
        sourceUrl: details.hdPlayEmbed?.sourceUrl || link.url,
        sourceHost: 'hdhub4u',
        kind: 'video',
        quality: link.quality,
      });
    });
    res.json({
      title: details.title,
      year: details.year,
      posterUrl: details.posterUrl,
      imdbId: details.imdbId,
      description: details.description,
      isSeries: details.isSeries,
      servers,
    });
  });

  app.get('/api/hdhub4u/stream', async (req: Request, res: Response) => {
    const rawPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    const qIdx = Math.max(0, Math.min(4, Number(req.query.q) || 0));
    const isDownload = req.query.download === '1';
    const rawTitle = typeof req.query.title === 'string' ? req.query.title.trim() : 'cinepulse-movie';
    const titleHint = rawTitle !== 'cinepulse-movie' ? rawTitle : undefined;
    if (!rawPath) {
      res.status(400).json({ error: 'Missing HDHub4u path parameter.' });
      return;
    }
    const postPath = normalizeVegaPath(rawPath);
    const controller = new AbortController();
    const connectTimer = setTimeout(() => controller.abort(), 7000);
    req.on('close', () => {
      clearTimeout(connectTimer);
      controller.abort();
    });

    try {
      const headers: Record<string, string> = { 'User-Agent': DM_UA };
      if (!isDownload && typeof req.headers.range === 'string') {
        headers.Range = req.headers.range;
      }

      let opened: { resp: globalThis.Response; firstChunk: Uint8Array | null } | null = null;
      const allowFallback = req.query.fallback !== '0';
      const resolved = await resolveHdHubFastStreamUrl(postPath, qIdx, titleHint);
      if (resolved?.url) {
        opened = await openVerifiedMediaUpstream(resolved.url, headers, controller.signal);
      }

      // Automatic atomic same-movie cross-source fallback (VegaMovies) whenever HDHub4u fails
      if (!opened && allowFallback && titleHint) {
        const vegaHits = await fetchVegaMoviesCatalog({ q: titleHint, page: 1 }).catch(() => ({ items: [] }));
        const strictVg = vegaHits.items?.find((it) => isStrictTitleMatch(it.title, titleHint));
        const vgSrc = strictVg?.servers?.[0]?.sourceUrl;
        if (vgSrc) {
          const vgRes = await resolveVegaFastStreamUrl(normalizeVegaPath(vgSrc), 0, titleHint).catch(() => null);
          if (vgRes?.url) {
            opened = await openVerifiedMediaUpstream(vgRes.url, headers, controller.signal);
          }
        }
      }
      clearTimeout(connectTimer);

      if (!opened) {
        res.status(404).json({ error: 'Direct HDHub4u stream temporarily unavailable; try Adaptive HLS / Watch Mirror server.' });
        return;
      }
      const upstream = opened.resp;

      const rawCtype = (upstream.headers.get('content-type') ?? '').toLowerCase();
      const firstBytes = opened.firstChunk;
      const isEbmlMkv =
        firstBytes !== null &&
        firstBytes.length >= 4 &&
        firstBytes[0] === 0x1a &&
        firstBytes[1] === 0x45 &&
        firstBytes[2] === 0xdf &&
        firstBytes[3] === 0xa3;
      const normalizedCtype =
        rawCtype.includes('mkv') || rawCtype.includes('matroska') || isEbmlMkv
          ? 'video/webm'
          : !rawCtype || rawCtype.includes('octet-stream')
          ? 'video/mp4'
          : rawCtype;

      res.status(upstream.status);
      res.setHeader('Content-Type', normalizedCtype);
      if (isDownload) {
        const slug =
          rawTitle
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 60) || 'cinepulse-movie';
        res.setHeader('Content-Disposition', `attachment; filename="${slug}.mp4"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
      }
      if (rawCtype.includes('mkv') || rawCtype.includes('matroska') || isEbmlMkv) {
        res.setHeader('X-CinePulse-Container', 'mkv');
      }
      const acceptRanges = upstream.headers.get('accept-ranges');
      res.setHeader('Accept-Ranges', acceptRanges || 'bytes');
      const contentLen = upstream.headers.get('content-length');
      if (contentLen) res.setHeader('Content-Length', contentLen);
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
      res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, X-CinePulse-Container');
      res.setHeader('Cache-Control', 'no-store');

      const nodeStream = upstream.body as unknown as NodeJS.ReadableStream;
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });
      nodeStream.pipe(res);
    } catch (err) {
      clearTimeout(connectTimer);
      if (!res.headersSent) {
        res.status(502).json({ error: getErrorMessage(err) });
      }
    }
  });

  // Live zero-video-reencode MKV -> fragmented MP4 remuxer for Chrome & Android WebView compatibility
  // Strictly restricted to internal loopback /api/(vegamovies|filmyfly|hdhub4u)/stream paths (SSRF-safe, no shell)
  let activeRemuxCount = 0;
  const MAX_CONCURRENT_REMUX = 4;
  const detectHindiAudioMapSpec = (inputUrl: string): Promise<string> =>
    new Promise((resolve) => {
      let settled = false;
      const done = (spec: string) => {
        if (!settled) {
          settled = true;
          resolve(spec);
        }
      };
      const timer = setTimeout(() => {
        try { fp.kill('SIGKILL'); } catch {}
        done('0:a:0?');
      }, 4500);
      const fp = spawn(
        'ffprobe',
        ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index:stream_tags=language,title', '-of', 'json', '-i', inputUrl],
        { stdio: ['ignore', 'pipe', 'ignore'] }
      );
      let out = '';
      fp.stdout.on('data', (c: Buffer) => {
        if (out.length < 65536) out += c.toString('utf8');
      });
      fp.on('error', () => {
        clearTimeout(timer);
        done('0:a:0?');
      });
      fp.on('close', () => {
        clearTimeout(timer);
        try {
          const parsed = JSON.parse(out) as { streams?: Array<{ index?: number; tags?: { language?: string; title?: string } }> };
          const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
          const hindiStream = streams.find((st) => {
            const lang = String(st.tags?.language || '').trim().toLowerCase();
            const title = String(st.tags?.title || '').trim();
            return /^(?:hi|hin|hindi|hi-in|hi_in)$/.test(lang) || /\b(?:hindi|hin|hinglish)\b|हिन्दी|हिंदी/i.test(title);
          });
          if (hindiStream && typeof hindiStream.index === 'number') {
            done(`0:${hindiStream.index}`);
            return;
          }
        } catch {
          // Fall back cleanly
        }
        done('0:a:0?');
      });
    });

  app.get('/api/stream/remux', async (req: Request, res: Response) => {
    const rawSrc = typeof req.query.src === 'string' ? req.query.src.trim() : '';
    const isAllowedLocal = /^\/api\/(?:vegamovies|filmyfly|hdhub4u)\/stream\?/i.test(rawSrc) && !rawSrc.includes('..');
    if (!isAllowedLocal || rawSrc.length > 1000) {
      res.status(400).json({ error: 'Invalid remux source path.' });
      return;
    }
    if (activeRemuxCount >= MAX_CONCURRENT_REMUX) {
      res.status(503).json({ error: 'Remux service busy; please retry shortly.' });
      return;
    }
    const rawStart = Number(req.query.ss);
    const startSec = Number.isFinite(rawStart) && rawStart > 0 && rawStart <= 18000 ? rawStart : 0;
    const localPort = Number(process.env.PORT) || 3000;
    const inputUrl = `http://127.0.0.1:${localPort}${rawSrc}`;
    const audioMapSpec = await detectHindiAudioMapSpec(inputUrl);
    if (res.writableEnded || req.destroyed) return;

    const args: string[] = [
      '-hide_banner',
      '-loglevel', 'error',
      '-reconnect', '1',
      '-reconnect_streamed', '1',
      '-reconnect_delay_max', '2',
      ...(startSec > 0 ? ['-ss', startSec.toFixed(2)] : []),
      '-i', inputUrl,
      '-map', '0:v:0',
      '-map', audioMapSpec,
      '-c:v', 'copy',
      '-c:a', 'aac',
      '-ac', '2',
      '-b:a', '128k',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      '-f', 'mp4',
      'pipe:1',
    ];

    activeRemuxCount += 1;
    let released = false;
    let sentHeaders = false;
    const releaseSlot = () => {
      if (released) return;
      released = true;
      activeRemuxCount = Math.max(0, activeRemuxCount - 1);
    };

    const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const stopChild = () => {
      if (!ff.killed) {
        try {
          ff.kill('SIGTERM');
        } catch {}
        killTimer = setTimeout(() => {
          try {
            ff.kill('SIGKILL');
          } catch {}
        }, 1200);
      }
      releaseSlot();
    };

    req.on('aborted', stopChild);
    res.on('close', stopChild);

    ff.stdout.on('data', (chunk: Buffer) => {
      if (!sentHeaders && !res.headersSent) {
        sentHeaders = true;
        res.status(200);
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
      }
      if (!res.writableEnded && !res.destroyed) {
        const ok = res.write(chunk);
        if (!ok) {
          ff.stdout.pause();
          res.once('drain', () => {
            if (!ff.killed && !res.destroyed) {
              ff.stdout.resume();
            }
          });
        }
      }
    });

    ff.on('error', () => {
      if (killTimer) clearTimeout(killTimer);
      releaseSlot();
      if (!res.headersSent) {
        res.status(502).json({ error: 'Stream remuxer unavailable.' });
      } else if (!res.writableEnded) {
        res.end();
      }
    });

    ff.on('close', (code) => {
      if (killTimer) clearTimeout(killTimer);
      releaseSlot();
      if (!res.headersSent) {
        res.status(code === 0 ? 404 : 502).json({ error: 'Unable to remux this stream.' });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  // Fast cached real duration probe (ffprobe, loopback-only, zero shell) for live-remuxed fMP4 movies
  const streamDurationCache = new Map<string, { expiresAt: number; durationSec: number; videoCodec: string; audioCodec: string }>();
  app.get('/api/stream/duration', (req: Request, res: Response) => {
    const rawSrc = typeof req.query.src === 'string' ? req.query.src.trim() : '';
    const isAllowedLocal = /^\/api\/(?:vegamovies|filmyfly|hdhub4u)\/stream\?/i.test(rawSrc) && !rawSrc.includes('..');
    if (!isAllowedLocal || rawSrc.length > 1000) {
      res.status(400).json({ error: 'Invalid duration probe source.' });
      return;
    }
    const cached = streamDurationCache.get(rawSrc);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({
        durationSec: cached.durationSec,
        videoCodec: cached.videoCodec,
        audioCodec: cached.audioCodec,
        cached: true,
      });
      return;
    }
    const localPort = Number(process.env.PORT) || 3000;
    const inputUrl = `http://127.0.0.1:${localPort}${rawSrc}`;
    const ff = spawn(
      'ffprobe',
      [
        '-v', 'error',
        '-show_entries', 'format=duration',
        '-show_entries', 'stream=codec_name,codec_type',
        '-of', 'json',
        inputUrl,
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    );
    let out = '';
    let settled = false;
    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cb();
    };
    const timer = setTimeout(() => {
      try { ff.kill('SIGKILL'); } catch {}
      finish(() => {
        if (!res.headersSent) res.status(504).json({ error: 'Duration probe timed out.' });
      });
    }, 8000);
    ff.stdout.on('data', (chunk: Buffer) => {
      if (out.length < 32768) out += chunk.toString('utf8');
    });
    ff.on('error', () => {
      finish(() => {
        if (!res.headersSent) res.status(502).json({ error: 'Duration probe unavailable.' });
      });
    });
    ff.on('close', () => {
      finish(() => {
        try {
          const parsed = JSON.parse(out) as {
            format?: { duration?: string };
            streams?: Array<{ codec_name?: string; codec_type?: string }>;
          };
          const dur = Number(parsed.format?.duration ?? 0);
          const videoCodec = parsed.streams?.find((s) => s.codec_type === 'video')?.codec_name || '';
          const audioCodec = parsed.streams?.find((s) => s.codec_type === 'audio')?.codec_name || '';
          if (Number.isFinite(dur) && dur > 0) {
            if (streamDurationCache.size >= 400) {
              const oldest = streamDurationCache.keys().next().value;
              if (oldest) streamDurationCache.delete(oldest);
            }
            streamDurationCache.set(rawSrc, {
              expiresAt: Date.now() + 6 * 60 * 60 * 1000,
              durationSec: dur,
              videoCodec,
              audioCodec,
            });
            res.json({ durationSec: dur, videoCodec, audioCodec, cached: false });
            return;
          }
        } catch {}
        if (!res.headersSent) res.status(404).json({ error: 'Duration unavailable.' });
      });
    });
  });

  function matchesAZLetter(title: string, letter: string): boolean {
    const cleanLetter = letter.trim().toUpperCase();
    if (!cleanLetter || cleanLetter === 'ALL') return true;
    const trimmed = title.replace(/^[^a-zA-Z0-9]+/, '').trim();
    if (!trimmed) return false;
    const ch = trimmed[0].toUpperCase();
    if (cleanLetter === '0-9') return /^[0-9]$/.test(ch);
    return ch === cleanLetter;
  }

  function matchesYearFilter(yearStr: string | undefined, title: string, yearFilter: string): boolean {
    const cleanYear = yearFilter.trim().toUpperCase();
    if (!cleanYear || cleanYear === 'ALL') return true;
    const extracted =
      yearStr?.match(/\b(19\d{2}|20\d{2})\b/)?.[1] ||
      title.match(/\b(19\d{2}|20\d{2})\b/)?.[1] ||
      '';
    const num = Number(extracted);
    if (!Number.isFinite(num) || num <= 0) return false;
    if (cleanYear === '2016-2027') return num >= 2016 && num <= 2027;
    if (/^\d{4}$/.test(cleanYear)) return num === Number(cleanYear);
    return true;
  }

  const imdbTitleLookupCache = new Map<string, { expiresAt: number; imdbId: string | null }>();
  async function resolveImdbIdByTitle(rawTitle: string, yearHint?: string): Promise<string | null> {
    const inferredYear = (yearHint && /^\d{4}$/.test(yearHint.trim()) ? yearHint.trim() : '') ||
      (rawTitle.match(/\b(19\d{2}|20\d{2})\b/)?.[1] ?? '');
    const stripped = rawTitle
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\([^)]*(?:hindi|english|tamil|telugu|dual|audio|dub|line|cam|rip|dl|480p|720p|1080p|2160p|4k|season|ep)[^)]*\)/gi, ' ')
      .replace(/\*[^*]*\*/g, ' ')
      .replace(/\b(19\d{2}|20\d{2})\b/g, ' ')
      .replace(/\b(full\s*movie|hindi|english|tamil|telugu|malayalam|kannada|punjabi|bengali|bhojpuri|arabic|dual\s*audio|dubbed|multi\s*audio|line|hdcam|camrip|cam|web-?dl|web-?rip|hd-?rip|blu-?ray|br-?rip|x264|x265|hevc|hq|hd|4k|1080p|720p|480p|uncut|unrated|extended|esub|msub|v2cam)\b/gi, ' ')
      .replace(/[^a-zA-Z0-9\s:.'-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const clean = stripped.length >= 2 ? stripped : extractRelatedKeywords(rawTitle)
      .replace(/\b(full\s*movie|hindi|dubbed|hd|4k|1080p|720p|480p)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean.length < 2) return null;
    const cacheKey = `${clean.toLowerCase()}|${inferredYear}`;
    const cached = imdbTitleLookupCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.imdbId;
    }
    const firstChar = clean[0].toLowerCase().replace(/[^a-z0-9]/, 'x') || 'x';
    try {
      const resp = await fetch(
        `https://v3.sg.media-imdb.com/suggestion/${firstChar}/${encodeURIComponent(clean)}.json`,
        {
          headers: { 'User-Agent': DM_UA, Accept: 'application/json' },
          signal: AbortSignal.timeout(4000),
        }
      );
      if (!resp.ok) {
        imdbTitleLookupCache.set(cacheKey, { expiresAt: Date.now() + 15 * 60 * 1000, imdbId: null });
        return null;
      }
      const data = (await resp.json()) as {
        d?: Array<{ id?: string; l?: string; qid?: string; y?: number }>;
      };
      const candidates = (data.d ?? []).filter(
        (item) =>
          item.id &&
          /^tt\d{6,10}$/i.test(item.id) &&
          item.l &&
          (item.qid === 'movie' || item.qid === 'tvSeries' || item.qid === 'tvMiniSeries' || item.qid === 'tvMovie' || !item.qid)
      );
      const yearNum = inferredYear ? Number(inferredYear) : 0;
      const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const targetNorm = norm(clean);
      const hit =
        (yearNum > 0
          ? candidates.find((c) => c.y === yearNum && norm(c.l!) === targetNorm) ||
            candidates.find((c) => c.y && Math.abs(c.y - yearNum) <= 1 && norm(c.l!) === targetNorm) ||
            candidates.find((c) => c.y === yearNum && isStrictTitleMatch(c.l!, clean))
          : undefined) ||
        candidates.find((c) => norm(c.l!) === targetNorm) ||
        candidates.find((c) => isStrictTitleMatch(c.l!, clean));
      const imdbId = hit?.id?.toLowerCase() ?? null;
      imdbTitleLookupCache.set(cacheKey, {
        expiresAt: Date.now() + (imdbId ? 24 * 60 * 60 * 1000 : 15 * 60 * 1000),
        imdbId,
      });
      return imdbId;
    } catch {
      return null;
    }
  }

  // --- CinePulse Smart Stream Brain: live per-host health & latency learner ---
  type BrainHostStat = {
    ok: number;
    fail: number;
    avgLatencyMs: number;
    lastCheckedAt: number;
    lastOkAt: number;
    blocked: boolean;
  };
  const streamBrainHostStats = new Map<string, BrainHostStat>();
  const brainState = {
    running: false,
    lastCycleAt: 0,
    checkedTotal: 0,
    repairedTotal: 0,
    prewarmedTotal: 0,
    lastTrendingSyncAt: 0,
    deadHiddenTotal: 0,
  };
  const getBrainHostKey = (rawUrl: string): string => {
    try {
      return new URL(rawUrl).hostname.replace(/^www\./i, '').toLowerCase();
    } catch {
      return '';
    }
  };
  const recordBrainHostResult = (rawUrl: string, ok: boolean, latencyMs: number, blocked = false): void => {
    const host = getBrainHostKey(rawUrl);
    if (!host) return;
    const prev = streamBrainHostStats.get(host) ?? {
      ok: 0,
      fail: 0,
      avgLatencyMs: latencyMs,
      lastCheckedAt: 0,
      lastOkAt: 0,
      blocked: false,
    };
    const nextOk = prev.ok + (ok ? 1 : 0);
    const nextFail = prev.fail + (ok ? 0 : 1);
    const clampedLat = Math.max(50, Math.min(8000, Math.round(latencyMs || prev.avgLatencyMs || 900)));
    streamBrainHostStats.set(host, {
      ok: nextOk,
      fail: nextFail,
      avgLatencyMs: Math.round(prev.avgLatencyMs * 0.65 + clampedLat * 0.35),
      lastCheckedAt: Date.now(),
      lastOkAt: ok ? Date.now() : prev.lastOkAt,
      blocked: blocked || (!ok && nextFail >= 4 && nextOk === 0),
    });
  };
  const getBrainHostPenalty = (rawUrl: string): number => {
    const host = getBrainHostKey(rawUrl);
    if (!host) return 0;
    const st = streamBrainHostStats.get(host);
    if (!st) return 0;
    const total = st.ok + st.fail;
    if (total === 0) return 0;
    const failRate = st.fail / total;
    if (st.blocked || (total >= 3 && failRate >= 0.75)) return 50;
    if (failRate >= 0.45) return 8;
    if (st.ok >= 2 && st.avgLatencyMs < 700) return -1.5;
    if (st.ok >= 1 && st.avgLatencyMs < 1400) return -0.5;
    return 0;
  };

  const embedProbeCache = new Map<string, { expiresAt: number; ok: boolean }>();
  async function isEmbedUrlReachableAndEmbeddable(url: string): Promise<boolean> {
    if (!url || !/^https?:\/\//i.test(url)) return true;
    const cached = embedProbeCache.get(url);
    if (cached && cached.expiresAt > Date.now()) return cached.ok;
    const startedAt = Date.now();
    try {
      let resp = await safeExternalFetch(
        url,
        {
          method: 'HEAD',
          headers: { 'User-Agent': DM_UA },
          signal: AbortSignal.timeout(1800),
        },
        2
      ).catch(() => null);
      if (!resp || resp.status >= 400) {
        resp = await safeExternalFetch(
          url,
          {
            method: 'GET',
            headers: { 'User-Agent': DM_UA, Range: 'bytes=0-1023' },
            signal: AbortSignal.timeout(1800),
          },
          2
        ).catch(() => null);
      }
      const latencyMs = Date.now() - startedAt;
      if (!resp) {
        recordBrainHostResult(url, false, latencyMs, false);
        embedProbeCache.set(url, { expiresAt: Date.now() + 30 * 1000, ok: false });
        return false;
      }
      const xfo = (resp.headers.get('x-frame-options') ?? '').toLowerCase();
      const csp = (resp.headers.get('content-security-policy') ?? '').toLowerCase();
      const faMatch = csp.match(/frame-ancestors\s+([^;]+)/i);
      const cspBlocked = Boolean(faMatch && !faMatch[1].includes('*'));
      const finalUrl = (resp.url || url).toLowerCase();
      const isParkedRedirect =
        /(?:^https?:\/\/ww\d+\.|vidjoy\.pro\/\?tkn=)/i.test(finalUrl);
      const blocked = xfo.includes('deny') || xfo.includes('sameorigin') || cspBlocked || isParkedRedirect;
      const ok = resp.status >= 200 && resp.status < 400 && !blocked;
      recordBrainHostResult(url, ok, latencyMs, blocked);
      embedProbeCache.set(url, {
        expiresAt: Date.now() + (ok ? 20 * 60 * 1000 : 45 * 1000),
        ok,
      });
      return ok;
    } catch {
      recordBrainHostResult(url, false, Date.now() - startedAt, false);
      embedProbeCache.set(url, { expiresAt: Date.now() + 30 * 1000, ok: false });
      return false;
    }
  }

  function buildThirdPartyStreamingMirrors(imdbId: string, isSeries = false): ResolvedStreamServer[] {
    const cleanId = imdbId.trim().toLowerCase();
    if (!/^tt\d{6,10}$/.test(cleanId)) return [];
    const fxOrigin = getCurrentFrameXTvOrigin();
    const arrowOrigin = getCurrentArrowTvOrigin();
    const list: ResolvedStreamServer[] = isSeries
      ? [
          {
            id: `srv-tp-vidprime-${cleanId}`,
            label: 'VidPrime · Fast Series HD',
            embedUrl: `https://vidprime.top/embed/tv/${cleanId}/1/1`,
            sourceUrl: `https://vidprime.top/embed/tv/${cleanId}/1/1`,
            sourceHost: 'vidprime.top',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tp-cinelite-${cleanId}`,
            label: 'CineLite · Backup Series HD',
            embedUrl: `https://embed.cinelite.st/tv/${cleanId}/1/1`,
            sourceUrl: `https://embed.cinelite.st/tv/${cleanId}/1/1`,
            sourceHost: 'embed.cinelite.st',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tp-autoembed-${cleanId}`,
            label: 'AutoEmbed · Backup Series HD',
            embedUrl: `https://autoembed.me/tv/imdb/${cleanId}-1-1`,
            sourceUrl: `https://autoembed.me/tv/imdb/${cleanId}-1-1`,
            sourceHost: 'autoembed.me',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tp-vaplayer-${cleanId}`,
            label: 'MeowTV · Series Backup HD',
            embedUrl: `https://vaplayer.ru/embed/tv/${cleanId}/1/1`,
            sourceUrl: `https://vaplayer.ru/embed/tv/${cleanId}/1/1`,
            sourceHost: 'vaplayer.ru',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tp-cinelitewtf-${cleanId}`,
            label: 'CineLite Backup · Series HD',
            embedUrl: `https://embed.cinelite.wtf/tv/${cleanId}/1/1`,
            sourceUrl: `https://embed.cinelite.wtf/tv/${cleanId}/1/1`,
            sourceHost: 'embed.cinelite.wtf',
            kind: 'iframe',
            quality: '1080p',
          },

          {
            id: `srv-tp-framextv-${cleanId}`,
            label: 'FrameXTV · Backup Series HD',
            embedUrl: `${fxOrigin}/embed/tv/${cleanId}/1/1`,
            sourceUrl: `${fxOrigin}/embed/tv/${cleanId}/1/1`,
            sourceHost: new URL(fxOrigin).hostname,
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tp-vidsrc-${cleanId}`,
            label: 'VidSrc · Backup Series HD',
            embedUrl: `https://vidsrc.to/embed/tv/${cleanId}`,
            sourceUrl: `https://vidsrc.to/embed/tv/${cleanId}`,
            sourceHost: 'vidsrc.to',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tp-vidsrcsh-${cleanId}`,
            label: 'VidSrcSH · Backup Series HD',
            embedUrl: `https://vidsrc.sh/embed/tv?imdb=${cleanId}`,
            sourceUrl: `https://vidsrc.sh/embed/tv?imdb=${cleanId}`,
            sourceHost: 'vidsrc.sh',
            kind: 'iframe',
            quality: '1080p',
          },
        ]
      : [
          {
            id: `srv-tp-cinelite-${cleanId}`,
            label: 'CineLite · Verified HD',
            embedUrl: `https://embed.cinelite.st/movie/${cleanId}`,
            sourceUrl: `https://embed.cinelite.st/movie/${cleanId}`,
            sourceHost: 'embed.cinelite.st',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tp-autoembed-${cleanId}`,
            label: 'AutoEmbed · Backup HD',
            embedUrl: `https://autoembed.me/movie/imdb/${cleanId}`,
            sourceUrl: `https://autoembed.me/movie/imdb/${cleanId}`,
            sourceHost: 'autoembed.me',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tp-vaplayer-${cleanId}`,
            label: 'MeowTV · Backup HD',
            embedUrl: `https://vaplayer.ru/embed/movie/${cleanId}`,
            sourceUrl: `https://vaplayer.ru/embed/movie/${cleanId}`,
            sourceHost: 'vaplayer.ru',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tp-cinelitewtf-${cleanId}`,
            label: 'CineLite Backup · HD',
            embedUrl: `https://embed.cinelite.wtf/movie/${cleanId}`,
            sourceUrl: `https://embed.cinelite.wtf/movie/${cleanId}`,
            sourceHost: 'embed.cinelite.wtf',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tp-vidprime-${cleanId}`,
            label: 'VidPrime · Fast HD Player',
            embedUrl: `https://vidprime.top/embed/movie/${cleanId}`,
            sourceUrl: `https://vidprime.top/embed/movie/${cleanId}`,
            sourceHost: 'vidprime.top',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tp-framextv-${cleanId}`,
            label: 'FrameXTV · Backup HD Player',
            embedUrl: `${fxOrigin}/embed/movie/${cleanId}`,
            sourceUrl: `${fxOrigin}/embed/movie/${cleanId}`,
            sourceHost: new URL(fxOrigin).hostname,
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tp-vidsrc-${cleanId}`,
            label: 'VidSrc · Backup Mirror HD',
            embedUrl: `https://vidsrc.to/embed/movie/${cleanId}`,
            sourceUrl: `https://vidsrc.to/embed/movie/${cleanId}`,
            sourceHost: 'vidsrc.to',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tp-vidsrcsh-${cleanId}`,
            label: 'VidSrcSH · Backup Mirror HD',
            embedUrl: `https://vidsrc.sh/embed/movie?imdb=${cleanId}`,
            sourceUrl: `https://vidsrc.sh/embed/movie?imdb=${cleanId}`,
            sourceHost: 'vidsrc.sh',
            kind: 'iframe',
            quality: '1080p',
          },
        ];
    return list.sort((a, b) => getBrainHostPenalty(a.embedUrl) - getBrainHostPenalty(b.embedUrl));
  }

  function buildTmdbStreamingMirrors(tmdbId: string, isSeries = false): ResolvedStreamServer[] {
    const cleanId = tmdbId.trim();
    if (!/^\d{2,10}$/.test(cleanId)) return [];
    const fxOrigin = getCurrentFrameXTvOrigin();
    const list: ResolvedStreamServer[] = isSeries
      ? [
          {
            id: `srv-tmdb-autoembed-${cleanId}`,
            label: 'AutoEmbed · Verified Series HD',
            embedUrl: `https://autoembed.me/tv/tmdb/${cleanId}-1-1`,
            sourceUrl: `https://autoembed.me/tv/tmdb/${cleanId}-1-1`,
            sourceHost: 'autoembed.me',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tmdb-cinelite-${cleanId}`,
            label: 'CineLite · Verified Series HD',
            embedUrl: `https://embed.cinelite.st/tv/${cleanId}/1/1`,
            sourceUrl: `https://embed.cinelite.st/tv/${cleanId}/1/1`,
            sourceHost: 'embed.cinelite.st',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tmdb-vaplayer-${cleanId}`,
            label: 'MeowTV · Series Backup HD',
            embedUrl: `https://vaplayer.ru/embed/tv/${cleanId}/1/1`,
            sourceUrl: `https://vaplayer.ru/embed/tv/${cleanId}/1/1`,
            sourceHost: 'vaplayer.ru',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tmdb-cinelitewtf-${cleanId}`,
            label: 'CineLite Backup · Series HD',
            embedUrl: `https://embed.cinelite.wtf/tv/${cleanId}/1/1`,
            sourceUrl: `https://embed.cinelite.wtf/tv/${cleanId}/1/1`,
            sourceHost: 'embed.cinelite.wtf',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tmdb-vidcore-${cleanId}`,
            label: 'VidCore · Series HD',
            embedUrl: `https://vidcore.io/tv/${cleanId}/1/1`,
            sourceUrl: `https://vidcore.io/tv/${cleanId}/1/1`,
            sourceHost: 'vidcore.io',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tmdb-vidprime-${cleanId}`,
            label: 'VidPrime · Direct Series HD',
            embedUrl: `https://vidprime.top/embed/tv/${cleanId}/1/1`,
            sourceUrl: `https://vidprime.top/embed/tv/${cleanId}/1/1`,
            sourceHost: 'vidprime.top',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tmdb-framextv-${cleanId}`,
            label: 'FrameXTV · Backup Series HD',
            embedUrl: `${fxOrigin}/embed/tv/${cleanId}/1/1`,
            sourceUrl: `${fxOrigin}/embed/tv/${cleanId}/1/1`,
            sourceHost: new URL(fxOrigin).hostname,
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tmdb-vidsrc-${cleanId}`,
            label: 'VidSrc · Backup Series HD',
            embedUrl: `https://vidsrc.to/embed/tv/${cleanId}`,
            sourceUrl: `https://vidsrc.to/embed/tv/${cleanId}`,
            sourceHost: 'vidsrc.to',
            kind: 'iframe',
            quality: '1080p',
          },
        ]
      : [
          {
            id: `srv-tmdb-autoembed-${cleanId}`,
            label: 'AutoEmbed · Verified HD',
            embedUrl: `https://autoembed.me/movie/tmdb/${cleanId}`,
            sourceUrl: `https://autoembed.me/movie/tmdb/${cleanId}`,
            sourceHost: 'autoembed.me',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tmdb-cinelite-${cleanId}`,
            label: 'CineLite · Verified HD',
            embedUrl: `https://embed.cinelite.st/movie/${cleanId}`,
            sourceUrl: `https://embed.cinelite.st/movie/${cleanId}`,
            sourceHost: 'embed.cinelite.st',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tmdb-vaplayer-${cleanId}`,
            label: 'MeowTV · Backup HD',
            embedUrl: `https://vaplayer.ru/embed/movie/${cleanId}`,
            sourceUrl: `https://vaplayer.ru/embed/movie/${cleanId}`,
            sourceHost: 'vaplayer.ru',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tmdb-cinelitewtf-${cleanId}`,
            label: 'CineLite Backup · HD',
            embedUrl: `https://embed.cinelite.wtf/movie/${cleanId}`,
            sourceUrl: `https://embed.cinelite.wtf/movie/${cleanId}`,
            sourceHost: 'embed.cinelite.wtf',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tmdb-vidcore-${cleanId}`,
            label: 'VidCore · HD Backup',
            embedUrl: `https://vidcore.io/movie/${cleanId}`,
            sourceUrl: `https://vidcore.io/movie/${cleanId}`,
            sourceHost: 'vidcore.io',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tmdb-2embed-${cleanId}`,
            label: '2Embed · HD Backup',
            embedUrl: `https://www.2embed.cc/embed/${cleanId}`,
            sourceUrl: `https://www.2embed.cc/embed/${cleanId}`,
            sourceHost: '2embed.cc',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tmdb-vidprime-${cleanId}`,
            label: 'VidPrime · Fast HD Player',
            embedUrl: `https://vidprime.top/embed/movie/${cleanId}`,
            sourceUrl: `https://vidprime.top/embed/movie/${cleanId}`,
            sourceHost: 'vidprime.top',
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tmdb-framextv-${cleanId}`,
            label: 'FrameXTV · Backup HD Player',
            embedUrl: `${fxOrigin}/embed/movie/${cleanId}`,
            sourceUrl: `${fxOrigin}/embed/movie/${cleanId}`,
            sourceHost: new URL(fxOrigin).hostname,
            kind: 'iframe',
            quality: '1080p',
          },
          {
            id: `srv-tmdb-vidsrc-${cleanId}`,
            label: 'VidSrc · Backup Mirror HD',
            embedUrl: `https://vidsrc.to/embed/movie/${cleanId}`,
            sourceUrl: `https://vidsrc.to/embed/movie/${cleanId}`,
            sourceHost: 'vidsrc.to',
            kind: 'iframe',
            quality: '1080p',
          },
        ];
    return list.sort((a, b) => getBrainHostPenalty(a.embedUrl) - getBrainHostPenalty(b.embedUrl));
  }

  // --- RedFlix HD Live Catalog & IMDb Resolver (https://redflix.biz/movies-hd) ---
  const REDFLIX_BASE = 'https://redflix.biz';
  const redFlixImdbCache = new Map<string, { expiresAt: number; imdbId: string | null }>();
  const redFlixCatalogCache = new Map<string, { expiresAt: number; payload: { items: SharedVideoRecord[]; hasMore: boolean; totalCount: number } }>();

  async function resolveRedFlixImdbByUrl(movieUrl: string): Promise<string | null> {
    const cleanUrl = movieUrl.startsWith('http') ? movieUrl : `${REDFLIX_BASE}${movieUrl.startsWith('/') ? '' : '/'}${movieUrl}`;
    const cached = redFlixImdbCache.get(cleanUrl);
    if (cached && cached.expiresAt > Date.now()) return cached.imdbId;
    try {
      const res = await safeExternalFetch(
        cleanUrl,
        { headers: { 'User-Agent': DM_UA, Accept: 'text/html,*/*' }, signal: AbortSignal.timeout(5500) },
        3
      );
      if (!res.ok) return null;
      const html = await res.text();
      const imdbId = html.match(/\b(tt\d{6,10})\b/i)?.[1]?.toLowerCase() ?? null;
      redFlixImdbCache.set(cleanUrl, { expiresAt: Date.now() + 24 * 3600 * 1000, imdbId });
      return imdbId;
    } catch {
      redFlixImdbCache.set(cleanUrl, { expiresAt: Date.now() + 30 * 60 * 1000, imdbId: null });
      return null;
    }
  }

  async function fetchRedFlixCatalog(opts: {
    page?: number;
    sort?: 'popular' | 'rating' | 'latest';
    q?: string;
    year?: string;
    limit?: number;
  }): Promise<{ items: SharedVideoRecord[]; hasMore: boolean; totalCount: number }> {
    const page = Math.max(1, Math.min(20, Number(opts.page) || 1));
    const sort = opts.sort || 'latest';
    const q = (opts.q || '').trim().toLowerCase();
    const yearFilter = (opts.year || '').trim();
    const limit = Math.max(6, Math.min(30, Number(opts.limit) || 18));
    const cacheKey = `rf:${sort}:${page}:${yearFilter}:${q}:${limit}`;
    const cached = redFlixCatalogCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.payload;

    const listUrl =
      /^\d{4}$/.test(yearFilter)
        ? `${REDFLIX_BASE}/movies-hd/year/${yearFilter}${page > 1 ? `?page=${page}` : ''}`
        : `${REDFLIX_BASE}/movies-hd${
            sort === 'popular' || sort === 'rating'
              ? `?sort=${sort}${page > 1 ? `&page=${page}` : ''}`
              : page > 1
              ? `?page=${page}`
              : ''
          }`;
    try {
      const res = await safeExternalFetch(
        listUrl,
        { headers: { 'User-Agent': DM_UA, Accept: 'text/html,*/*' }, signal: AbortSignal.timeout(7000) },
        3
      );
      if (!res.ok) return { items: [], hasMore: false, totalCount: 0 };
      const html = await res.text();
      const rawCards: Array<{ href: string; title: string; posterUrl?: string; year: string; slug: string }> = [];
      const seen = new Set<string>();
      const cardRe =
        /<a[^>]+href=["'](https?:\/\/redflix\.biz\/movie\/([^"'#?]+)|\/movie\/([^"'#?]+))["'][^>]*aria-label=["']([^"']+)["'][^>]*>[\s\S]{0,600}?<img[^>]+src=["']([^"']+)["']/gi;
      let m: RegExpExecArray | null;
      while ((m = cardRe.exec(html)) !== null && rawCards.length < 48) {
        const slug = (m[2] || m[3] || '').trim();
        if (!slug || seen.has(slug)) continue;
        seen.add(slug);
        const title = m[4].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
        if (!title || BLOCKED_ADULT_RE.test(title) || isNonMovieTrailerOrNewsTitle(title)) continue;
        if (q && !title.toLowerCase().includes(q)) continue;
        const year = (slug.match(/\b(20[12]\d|19\d\d)\b/) ?? title.match(/\b(20[12]\d|19\d\d)\b/) ?? [])[1] || '2026';
        const imgSrc = m[5] || '';
        const posterUrl = imgSrc.startsWith('http')
          ? imgSrc
          : imgSrc.startsWith('/') && !imgSrc.includes('no-poster')
          ? `${REDFLIX_BASE}${imgSrc}`
          : undefined;
        rawCards.push({
          href: `${REDFLIX_BASE}/movie/${slug}`,
          title,
          posterUrl,
          year,
          slug,
        });
      }

      const selected = rawCards.slice(0, limit);
      const enriched = await Promise.all(
        selected.map(async (card) => {
          const imdbId = await resolveRedFlixImdbByUrl(card.href);
          if (!imdbId) return null;
          const servers = buildThirdPartyStreamingMirrors(imdbId, false).map((s) => ({
            ...s,
            kind: 'iframe' as const,
          }));
          if (servers.length === 0) return null;
          return {
            id: `rf-${imdbId}`,
            title: card.title,
            year: card.year,
            category: 'Action' as const,
            duration: 'Full Movie',
            channel: 'CinePulse Cinema HD',
            imdbId,
            servers,
            downloads: [],
            posterUrl: card.posterUrl,
            fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
            description: `${card.title} (${card.year}) — Streaming on CinePulse Cinema HD.`,
            addedAt: new Date().toISOString().slice(0, 10),
            published: true,
          } as SharedVideoRecord;
        })
      );

      const items = enriched.filter((x): x is SharedVideoRecord => Boolean(x));
      const payload = {
        items,
        hasMore: rawCards.length >= 16 && page < 20,
        totalCount: Math.max(items.length, rawCards.length * 10),
      };
      redFlixCatalogCache.set(cacheKey, { expiresAt: Date.now() + 20 * 60 * 1000, payload });
      return payload;
    } catch {
      return { items: [], hasMore: false, totalCount: 0 };
    }
  }

  async function resolveRedFlixImdbByTitle(title: string): Promise<string | null> {
    const clean = normalizeMovieSearchTitle(title).toLowerCase();
    if (!clean) return null;
    const cat = await fetchRedFlixCatalog({ q: clean, page: 1, limit: 6 }).catch(() => ({ items: [] }));
    const hit = cat.items.find((it) => isSameMovieIdentity(it.title, title));
    return hit?.imdbId ?? null;
  }

  app.get('/api/redflix/catalog', async (req: Request, res: Response) => {
    const page = Math.max(1, Math.min(20, Number(req.query.page) || 1));
    const sort = req.query.sort === 'popular' || req.query.sort === 'rating' ? req.query.sort : 'latest';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const year = typeof req.query.year === 'string' ? req.query.year.trim() : '';
    const payload = await fetchRedFlixCatalog({ page, sort, q, year, limit: 18 });
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ ...payload, page, source: 'redflix.biz' });
  });

  // --- Net27 Watch Live Catalog & TMDB Resolver (https://net27.watch/ & /hi/) ---
  const NET27_BASE = 'https://net27.watch';
  const net27CatalogCache = new Map<string, { expiresAt: number; payload: { items: SharedVideoRecord[]; hasMore: boolean; totalCount: number } }>();

  async function fetchNet27Catalog(opts: {
    lang?: 'hi' | 'en' | 'ur' | 'bn';
    q?: string;
    page?: number;
  }): Promise<{ items: SharedVideoRecord[]; hasMore: boolean; totalCount: number }> {
    const lang = opts.lang || 'hi';
    const q = (opts.q || '').trim().toLowerCase();
    const page = Math.max(1, Math.min(5, Number(opts.page) || 1));
    const cacheKey = `net27:${lang}:${page}:${q}`;
    const cached = net27CatalogCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.payload;

    const urls =
      lang === 'hi'
        ? [`${NET27_BASE}/hi/`, `${NET27_BASE}/`]
        : lang === 'ur'
        ? [`${NET27_BASE}/ur/`]
        : lang === 'bn'
        ? [`${NET27_BASE}/bn/`]
        : [`${NET27_BASE}/`];

    try {
      const htmls = await Promise.all(
        urls.map((u) =>
          safeExternalFetch(
            u,
            { headers: { 'User-Agent': DM_UA, Accept: 'text/html,*/*' }, signal: AbortSignal.timeout(7000) },
            3
          )
            .then((r) => (r.ok ? r.text() : ''))
            .catch(() => '')
        )
      );
      const items: SharedVideoRecord[] = [];
      const seenTmdb = new Set<string>();
      const posterByTmdb = new Map<string, string>();
      for (const html of htmls) {
        if (!html) continue;
        for (const pm of html.matchAll(/href=["']\/(?:movies|tv)\/[^"'#?]+?-(\d{3,9})\/?["'][^>]*>[\s\S]{0,450}?src=["'](https:\/\/image\.tmdb\.org\/t\/p\/[^"']+)["']/gi)) {
          if (!posterByTmdb.has(pm[1])) {
            posterByTmdb.set(pm[1], pm[2].replace('/w185/', '/w342/'));
          }
        }
      }
      for (const html of htmls) {
        if (!html) continue;
        const re =
          /<a[^>]+href=["'](\/(?:movies|tv)\/([^"'#?]+?)-(\d{3,9})\/?)["'][^>]*>([\s\S]{0,600}?)<\/a>/gi;
        let m: RegExpExecArray | null;
        while ((m = re.exec(html)) !== null && items.length < 80) {
          const path = m[1];
          const slugRaw = m[2];
          const tmdbId = m[3];
          if (!tmdbId || seenTmdb.has(tmdbId)) continue;
          const isSeries = path.startsWith('/tv/');
          const inner = m[4];
          const rawTitle =
            (inner.match(/alt=["']([^"']+)["']/i)?.[1] || '')
              .replace(/\s*poster\s*$/i, '')
              .trim() ||
            (m[0].match(/aria-label=["']([^"']+)["']/i)?.[1] || '').trim() ||
            slugRaw.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
          const title = rawTitle
            .replace(/^more\s+info\s+about\s+/i, '')
            .replace(/^watch\s+/i, '')
            .replace(/^number\s+\d+:\s*/i, '')
            .replace(/&amp;/g, '&')
            .replace(/&#39;/g, "'")
            .replace(/&quot;/g, '"')
            .trim();
          if (!title || title.length < 2 || BLOCKED_ADULT_RE.test(title) || isNonMovieTrailerOrNewsTitle(title)) continue;
          if (q && !title.toLowerCase().includes(q)) continue;
          seenTmdb.add(tmdbId);
          const posterRaw = inner.match(/src=["'](https:\/\/image\.tmdb\.org\/t\/p\/[^"']+)["']/i)?.[1];
          const posterUrl = posterRaw ? posterRaw.replace('/w185/', '/w342/') : posterByTmdb.get(tmdbId);
          const servers = buildTmdbStreamingMirrors(tmdbId, isSeries).map((s) => ({
            ...s,
            kind: 'iframe' as const,
          }));
          if (servers.length === 0) continue;
          items.push({
            id: `n27-${tmdbId}`,
            title,
            year: '2026',
            category: isSeries ? ('Series' as const) : ('Hindi Dub' as const),
            duration: isSeries ? 'Full Series' : 'Full Movie',
            channel: lang === 'hi' ? 'CinePulse · Hindi & Global' : 'CinePulse Global',
            servers,
            downloads: [],
            posterUrl,
            fallbackGradient: 'from-indigo-950/60 via-zinc-900 to-zinc-950',
            description: `${title} — Streaming on CinePulse with verified multi-mirror playback.`,
            addedAt: new Date().toISOString().slice(0, 10),
            published: true,
          });
        }
      }
      const start = (page - 1) * 24;
      const sliced = items.slice(start, start + 24);
      const payload = {
        items: sliced,
        hasMore: start + 24 < items.length,
        totalCount: items.length,
      };
      net27CatalogCache.set(cacheKey, { expiresAt: Date.now() + 20 * 60 * 1000, payload });
      return payload;
    } catch {
      return { items: [], hasMore: false, totalCount: 0 };
    }
  }

  async function resolveNet27TmdbByTitle(title: string): Promise<{ tmdbId: string; isSeries: boolean } | null> {
    const clean = normalizeMovieSearchTitle(title).toLowerCase();
    if (!clean) return null;
    const cat = await fetchNet27Catalog({ lang: 'hi', q: clean, page: 1 }).catch(() => ({ items: [] }));
    const hit = cat.items.find((it) => isSameMovieIdentity(it.title, title));
    if (!hit) return null;
    const tmdbId = hit.id.replace(/^n27-/, '');
    if (!/^\d{2,10}$/.test(tmdbId)) return null;
    return { tmdbId, isSeries: hit.category === 'Series' };
  }

  app.get('/api/net27/catalog', async (req: Request, res: Response) => {
    const langParam = typeof req.query.lang === 'string' ? req.query.lang.trim().toLowerCase() : 'hi';
    const lang = langParam === 'en' || langParam === 'ur' || langParam === 'bn' ? langParam : 'hi';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const page = Math.max(1, Math.min(5, Number(req.query.page) || 1));
    const payload = await fetchNet27Catalog({ lang, q, page });
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ ...payload, page, source: 'net27.watch' });
  });

  // --- WatchTV.gd Open Catalog Pages & TMDB Resolver (https://watchtv.gd/) ---
  // Note: watchtv.gd sends X-Frame-Options: SAMEORIGIN (cannot be embedded directly) and /search or /country/in
  // present bot challenges (which are NOT bypassed). We only read open public catalog pages (/to, /movies, /tv,
  // /trending, /most-watched) and map discovered TMDB IDs to CinePulse's playable multi-mirror embeds.
  const WATCHTV_BASE = 'https://watchtv.gd';
  const watchTvCatalogCache = new Map<
    string,
    { expiresAt: number; payload: { items: SharedVideoRecord[]; hasMore: boolean; totalCount: number } }
  >();
  function decodeHtmlEntitiesBasic(str: string): string {
    return str
      .replace(/&amp;/g, '&')
      .replace(/&#0*39;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .trim();
  }
  async function fetchWatchTvCatalog(opts: {
    q?: string;
    type?: 'all' | 'movie' | 'tv';
    page?: number;
  }): Promise<{ items: SharedVideoRecord[]; hasMore: boolean; totalCount: number }> {
    const q = (opts.q || '').trim().toLowerCase();
    const typeFilter = opts.type === 'movie' || opts.type === 'tv' ? opts.type : 'all';
    const page = Math.max(1, Math.min(8, Number(opts.page) || 1));
    const cacheKey = `watchtv:v1:${typeFilter}:${page}:${q}`;
    const cached = watchTvCatalogCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.payload;

    const urls =
      typeFilter === 'movie'
        ? [`${WATCHTV_BASE}/movies`, `${WATCHTV_BASE}/trending`, `${WATCHTV_BASE}/most-watched`]
        : typeFilter === 'tv'
        ? [`${WATCHTV_BASE}/tv`, `${WATCHTV_BASE}/to`]
        : [
            `${WATCHTV_BASE}/to`,
            `${WATCHTV_BASE}/movies`,
            `${WATCHTV_BASE}/tv`,
            `${WATCHTV_BASE}/trending`,
            `${WATCHTV_BASE}/most-watched`,
          ];

    try {
      const htmls = await Promise.all(
        urls.map((u) =>
          safeExternalFetch(
            u,
            {
              headers: {
                'User-Agent': DM_UA,
                Accept: 'text/html,application/xhtml+xml,*/*',
              },
              signal: AbortSignal.timeout(7000),
            },
            3
          )
            .then((r) => (r.ok ? r.text() : ''))
            .then((txt) => (/<title>\s*Quick check\s*<\/title>/i.test(txt) ? '' : txt))
            .catch(() => '')
        )
      );

      const items: SharedVideoRecord[] = [];
      const seenKeys = new Set<string>();
      const yearByKey = new Map<string, string>();
      const posterByKey = new Map<string, string>();
      const titleByKey = new Map<string, string>();

      for (const html of htmls) {
        if (!html) continue;
        // 1. Parse watchlist button payloads (cleanest title + TMDB ID + poster)
        const wlRe =
          /toggleWatchlist\(\s*['"](movie|tv)['"]\s*,\s*(\d{2,10})\s*,\s*&quot;([\s\S]{1,180}?)&quot;\s*,\s*&quot;(https?:\\?\/\\?\/image\.tmdb\.org\\?\/t\\?\/p\\?\/[^&"]+)&quot;\s*\)/gi;
        let wm: RegExpExecArray | null;
        while ((wm = wlRe.exec(html)) !== null) {
          const mediaType = wm[1].toLowerCase() === 'tv' ? 'tv' : 'movie';
          const tmdbId = wm[2];
          const key = `${mediaType}:${tmdbId}`;
          const decodedTitle = decodeHtmlEntitiesBasic(wm[3]);
          const decodedPoster = wm[4].replace(/\\\//g, '/').replace('/w185/', '/w342/');
          if (decodedTitle && !titleByKey.has(key)) titleByKey.set(key, decodedTitle);
          if (decodedPoster && !posterByKey.has(key)) posterByKey.set(key, decodedPoster);
        }

        // 2. Capture year & poster fallback from <img ... alt="Watch Title (YEAR) online free in HD">
        const imgRe =
          /src=["'](https:\/\/image\.tmdb\.org\/t\/p\/[^"']+)["'][^>]*alt=["']Watch\s+([^"']+?)(?:\s+\((19\d{2}|20\d{2})\))?\s+online\s+free/gi;
        let im: RegExpExecArray | null;
        while ((im = imgRe.exec(html)) !== null) {
          const pUrl = im[1].replace('/w185/', '/w342/');
          const tName = decodeHtmlEntitiesBasic(im[2]);
          const yr = im[3] || '';
          for (const [k, existingTitle] of titleByKey.entries()) {
            if (existingTitle.toLowerCase() === tName.toLowerCase()) {
              if (yr && !yearByKey.has(k)) yearByKey.set(k, yr);
              if (!posterByKey.has(k)) posterByKey.set(k, pUrl);
            }
          }
        }
      }

      for (const [key, title] of titleByKey.entries()) {
        if (seenKeys.has(key)) continue;
        const [mediaType, tmdbId] = key.split(':');
        const isSeries = mediaType === 'tv';
        if (typeFilter === 'movie' && isSeries) continue;
        if (typeFilter === 'tv' && !isSeries) continue;
        if (!title || title.length < 2 || BLOCKED_ADULT_RE.test(title) || isNonMovieTrailerOrNewsTitle(title)) continue;
        if (q && !title.toLowerCase().includes(q)) continue;
        seenKeys.add(key);

        const servers = buildTmdbStreamingMirrors(tmdbId, isSeries).map((s) => ({
          ...s,
          kind: 'iframe' as const,
        }));
        if (servers.length === 0) continue;

        const year = yearByKey.get(key) || '2026';
        items.push({
          id: `wtv-${mediaType}-${tmdbId}`,
          title,
          year,
          category: isSeries ? ('Series' as const) : ('Sci-Fi' as const),
          duration: isSeries ? 'Full Series' : 'Full Movie',
          channel: 'CinePulse · Movies & Series',
          servers,
          downloads: [],
          posterUrl: posterByKey.get(key),
          fallbackGradient: isSeries
            ? 'from-amber-950/60 via-zinc-900 to-zinc-950'
            : 'from-rose-950/50 via-zinc-900 to-zinc-950',
          description: `${title} (${year}) — Streaming on CinePulse with multi-mirror playback.`,
          addedAt: new Date().toISOString().slice(0, 10),
          published: true,
        });
      }

      const start = (page - 1) * 24;
      const sliced = items.slice(start, start + 24);
      const payload = {
        items: sliced,
        hasMore: start + 24 < items.length,
        totalCount: items.length,
      };
      watchTvCatalogCache.set(cacheKey, { expiresAt: Date.now() + 25 * 60 * 1000, payload });
      return payload;
    } catch {
      return { items: [], hasMore: false, totalCount: 0 };
    }
  }
  async function resolveWatchTvTmdbByTitle(title: string): Promise<{ tmdbId: string; isSeries: boolean } | null> {
    const clean = normalizeMovieSearchTitle(title).toLowerCase();
    if (!clean) return null;
    const cat = await fetchWatchTvCatalog({ q: clean, page: 1 }).catch(() => ({ items: [] }));
    const hit = cat.items.find((it) => isSameMovieIdentity(it.title, title));
    if (!hit) return null;
    const m = hit.id.match(/^wtv-(movie|tv)-(\d{2,10})$/);
    if (!m) return null;
    return { tmdbId: m[2], isSeries: m[1] === 'tv' };
  }
  app.get('/api/watchtv/catalog', async (req: Request, res: Response) => {
    const typeParam = typeof req.query.type === 'string' ? req.query.type.trim().toLowerCase() : 'all';
    const type = typeParam === 'movie' || typeParam === 'tv' ? typeParam : 'all';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const page = Math.max(1, Math.min(8, Number(req.query.page) || 1));
    const payload = await fetchWatchTvCatalog({ type, q, page });
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ ...payload, page, source: 'watchtv.gd' });
  });

  // --- TBCPL Live Curated Directory (https://tbcpl.lol/ — Movies, Anime & Live TV/Sports) ---
  type TbcplSiteEntry = {
    id: string;
    name: string;
    url: string;
    category: 'movies' | 'anime' | 'livetv';
    host: string;
  };
  const TBCPL_FALLBACK_SITES: TbcplSiteEntry[] = [
    { id: 'tb-1waves', name: '1Waves', url: 'https://www.1waves.gd/', category: 'movies', host: '1waves.gd' },
    { id: 'tb-1flow', name: '1Flow', url: 'https://www.1flow.st/', category: 'movies', host: '1flow.st' },
    { id: 'tb-1tube', name: '1Tube', url: 'https://www.1tube.org/', category: 'movies', host: '1tube.org' },
    { id: 'tb-meowtv', name: 'MeowTV', url: 'https://meowtv.ru/', category: 'movies', host: 'meowtv.ru' },
    { id: 'tb-cinelite', name: 'Cinelite', url: 'https://cinelite.st/', category: 'movies', host: 'cinelite.st' },
    { id: 'tb-rivo', name: 'rivo', url: 'https://rivo.st/', category: 'movies', host: 'rivo.st' },
    { id: 'tb-flickystream', name: 'FlickyStream', url: 'https://flickystream.mov/', category: 'movies', host: 'flickystream.mov' },
    { id: 'tb-cinemabz', name: 'CinemaBZ', url: 'https://cinema.bz/', category: 'movies', host: 'cinema.bz' },
    { id: 'tb-primeflix', name: 'primeflix', url: 'https://primeflix.to/', category: 'movies', host: 'primeflix.to' },
    { id: 'tb-nepu', name: 'Nepu', url: 'https://nepu.cc/', category: 'movies', host: 'nepu.cc' },
    { id: 'tb-flixgaze', name: 'flixgaze', url: 'https://www.flixgaze.com/', category: 'movies', host: 'flixgaze.com' },
    { id: 'tb-movy', name: 'Movy', url: 'https://www.movy.sx/', category: 'movies', host: 'movy.sx' },
    { id: 'tb-cinejoy', name: 'Cinejoy', url: 'https://cinejoy.pk/', category: 'movies', host: 'cinejoy.pk' },
    { id: 'tb-hollymoviehd', name: 'HollyMovieHD', url: 'https://hollymoviehd.cc/', category: 'movies', host: 'hollymoviehd.cc' },
    { id: 'tb-lemovie', name: 'LeMovie', url: 'https://lemovie.site/', category: 'movies', host: 'lemovie.site' },
    { id: 'tb-onlyflix', name: 'onlyflix', url: 'https://onlyflix.to/', category: 'movies', host: 'onlyflix.to' },
    { id: 'tb-bingr', name: 'bingr', url: 'https://bingr.st/', category: 'movies', host: 'bingr.st' },
    { id: 'tb-popcornmovies', name: 'popcornmovies', url: 'https://popcornmovies.st/', category: 'movies', host: 'popcornmovies.st' },
    { id: 'tb-lookmovie2', name: 'lookmovie2', url: 'https://www.lookmovie2.to/', category: 'movies', host: 'lookmovie2.to' },
    { id: 'tb-dulo', name: 'Dulo', url: 'https://dulo.mov/', category: 'movies', host: 'dulo.mov' },
    { id: 'tb-streamingunity', name: 'StreamingUnity', url: 'https://streamingunity.day/', category: 'movies', host: 'streamingunity.day' },
    { id: 'tb-netplayz', name: 'netplayz', url: 'https://netplayz.top/', category: 'movies', host: 'netplayz.top' },
    { id: 'tb-atlantic', name: 'atlantic', url: 'https://atlantic.bz/', category: 'movies', host: 'atlantic.bz' },
    { id: 'tb-cnoto', name: 'cnoto', url: 'https://beta.cno.to/', category: 'movies', host: 'beta.cno.to' },
    { id: 'tb-reanime', name: 'ReAnime', url: 'https://reanime.cz/', category: 'anime', host: 'reanime.cz' },
    { id: 'tb-animepahe', name: 'animepahe', url: 'https://animepahe.pw/', category: 'anime', host: 'animepahe.pw' },
    { id: 'tb-anikoto', name: 'Anikoto', url: 'https://anikototv.bz/', category: 'anime', host: 'anikototv.bz' },
    { id: 'tb-enma', name: 'Enma', url: 'https://www.enma.lol', category: 'anime', host: 'enma.lol' },
    { id: 'tb-miruro', name: 'Miruro', url: 'https://www.miruro.to', category: 'anime', host: 'miruro.to' },
    { id: 'tb-anipm', name: 'anipm', url: 'https://ani.pm/', category: 'anime', host: 'ani.pm' },
    { id: 'tb-anidream', name: 'anidream', url: 'https://anidream.to/', category: 'anime', host: 'anidream.to' },
    { id: 'tb-gotaku', name: 'gotaku', url: 'https://gotaku.to/', category: 'anime', host: 'gotaku.to' },
    { id: 'tb-animenexus', name: 'AnimeNexus', url: 'https://anime.nexus/', category: 'anime', host: 'anime.nexus' },
    { id: 'tb-anikage', name: 'Anikage', url: 'https://anikage.cc/home', category: 'anime', host: 'anikage.cc' },
    { id: 'tb-anidap', name: 'AniDap', url: 'https://anidap.lol/', category: 'anime', host: 'anidap.lol' },
    { id: 'tb-jjba', name: 'jjba', url: 'https://jjba.lol/', category: 'anime', host: 'jjba.lol' },
    { id: 'tb-aniflix', name: 'Aniflix', url: 'https://aniflix.uno/', category: 'anime', host: 'aniflix.uno' },
    { id: 'tb-animex', name: 'Animex', url: 'https://animex.one/home', category: 'anime', host: 'animex.one' },
    { id: 'tb-anistream', name: 'Anistream', url: 'https://anistream.one', category: 'anime', host: 'anistream.one' },
    { id: 'tb-kaa', name: 'KickAssAnime', url: 'https://kaa.al/', category: 'anime', host: 'kaa.al' },
    { id: 'tb-aniclover', name: 'AniClover', url: 'https://aniclover.cc/', category: 'anime', host: 'aniclover.cc' },
    { id: 'tb-justanime', name: 'Justanime', url: 'https://justanime.to/', category: 'anime', host: 'justanime.to' },
    { id: 'tb-aniwave', name: 'AniWave', url: 'https://aniwave.cx/', category: 'anime', host: 'aniwave.cx' },
    { id: 'tb-animeheaven', name: 'Animeheaven', url: 'https://animeheaven.me/', category: 'anime', host: 'animeheaven.me' },
    { id: 'tb-anitaku', name: 'Anitaku', url: 'https://anitaku.io/', category: 'anime', host: 'anitaku.io' },
    { id: 'tb-lunarx', name: 'Lunar', url: 'https://lunarx.cz/', category: 'anime', host: 'lunarx.cz' },
    { id: 'tb-fanime', name: 'FAnime', url: 'https://aniv.tv/', category: 'anime', host: 'aniv.tv' },
    { id: 'tb-dlstreams', name: 'DaddyLive', url: 'https://dlstreams.pk/', category: 'livetv', host: 'dlstreams.pk' },
    { id: 'tb-damitv', name: 'DAMITV', url: 'https://ondemand.st/', category: 'livetv', host: 'ondemand.st' },
    { id: 'tb-streamedpk', name: 'Streamed.PK', url: 'https://streamed.pk/', category: 'livetv', host: 'streamed.pk' },
    { id: 'tb-sportplus', name: 'Sport+', url: 'https://en97.sportplus.watch/', category: 'livetv', host: 'en97.sportplus.watch' },
    { id: 'tb-thetvapp', name: 'TheTvApp', url: 'https://new.thetvapp.plus/', category: 'livetv', host: 'new.thetvapp.plus' },
    { id: 'tb-ntvstream', name: 'NTVStream', url: 'https://ntv.cx', category: 'livetv', host: 'ntv.cx' },
    { id: 'tb-publiciptv', name: 'PublicIPTV', url: 'https://publiciptv.com/', category: 'livetv', host: 'publiciptv.com' },
    { id: 'tb-streameast', name: 'StreamEast', url: 'https://streamking.cx/', category: 'livetv', host: 'streamking.cx' },
    { id: 'tb-istreameast', name: 'iStreamEast', url: 'https://streameast.cool/', category: 'livetv', host: 'streameast.cool' },
    { id: 'tb-sportsurge', name: 'SportSurge', url: 'https://v2.sportsurge.net/', category: 'livetv', host: 'v2.sportsurge.net' },
    { id: 'tb-tvgarden', name: 'TV Garden', url: 'https://famelack.com/', category: 'livetv', host: 'famelack.com' },
    { id: 'tb-sportsbite', name: 'Sportsbite', url: 'https://sportsbite.org/', category: 'livetv', host: 'sportsbite.org' },
    { id: 'tb-stmify', name: 'Stmify', url: 'https://stmify.com/', category: 'livetv', host: 'stmify.com' },
    { id: 'tb-ppvto', name: 'ppv.to', url: 'https://ppv.st/', category: 'livetv', host: 'ppv.st' },
    { id: 'tb-goalzen', name: 'goalzen', url: 'https://www.goalzen.site/', category: 'livetv', host: 'goalzen.site' },
    { id: 'tb-fifstream1', name: 'fifstream1', url: 'https://fifstream1.gt.tc/', category: 'livetv', host: 'fifstream1.gt.tc' },
    { id: 'tb-freetvgarden', name: 'freetvgarden', url: 'https://freetvgarden.com/', category: 'livetv', host: 'freetvgarden.com' },
  ];

  let tbcplCache: { expiresAt: number; sites: TbcplSiteEntry[]; updatedAt: number } | null = null;
  async function fetchTbcplDirectory(forceRefresh = false): Promise<{ sites: TbcplSiteEntry[]; updatedAt: number; liveSynced: boolean }> {
    if (!forceRefresh && tbcplCache && tbcplCache.expiresAt > Date.now()) {
      return { sites: tbcplCache.sites, updatedAt: tbcplCache.updatedAt, liveSynced: true };
    }
    try {
      const res = await safeExternalFetch(
        'https://tbcpl.lol/',
        { headers: { 'User-Agent': DM_UA, Accept: 'text/html,*/*' }, signal: AbortSignal.timeout(7000) },
        3
      );
      if (res.ok) {
        const html = await res.text();
        const parsed: TbcplSiteEntry[] = [];
        const seen = new Set<string>();
        for (const m of html.matchAll(/<a\b[^>]*data-category=["']([^"']+)["'][^>]*>/gi)) {
          const tag = m[0];
          const rawCat = m[1].toLowerCase().trim();
          if (rawCat !== 'movies' && rawCat !== 'anime' && rawCat !== 'livetv') continue;
          const href = tag.match(/href=["'](https:\/\/[^"']+)["']/i)?.[1];
          const title = (tag.match(/title=["']([^"']+)["']/i)?.[1] || '').trim();
          if (!href || /discord\.gg|reddit\.com|googletagmanager|tbcpl\.lol/i.test(href)) continue;
          if (BLOCKED_ADULT_RE.test(`${title} ${href}`)) continue;
          const key = `${rawCat}:${href}`;
          if (seen.has(key)) continue;
          seen.add(key);
          try {
            const host = new URL(href).hostname.replace(/^www\./, '');
            const id = `tb-${rawCat}-${host.replace(/[^a-z0-9]+/gi, '').slice(0, 16)}`;
            parsed.push({
              id,
              name: (title || host).slice(0, 42),
              url: href,
              category: rawCat,
              host,
            });
          } catch {
            // Skip invalid URL
          }
        }
        if (parsed.length >= 20) {
          const updatedAt = Date.now();
          tbcplCache = { expiresAt: updatedAt + 6 * 3600 * 1000, sites: parsed, updatedAt };
          return { sites: parsed, updatedAt, liveSynced: true };
        }
      }
    } catch {
      // Fallback below
    }
    const updatedAt = tbcplCache?.updatedAt || Date.now();
    const sites = tbcplCache?.sites || TBCPL_FALLBACK_SITES;
    return { sites, updatedAt, liveSynced: Boolean(tbcplCache) };
  }

  app.get('/api/tbcpl/directory', async (req: Request, res: Response) => {
    const force = req.query.refresh === '1';
    const data = await fetchTbcplDirectory(force);
    const movies = data.sites.filter((s) => s.category === 'movies');
    const anime = data.sites.filter((s) => s.category === 'anime');
    const livetv = data.sites.filter((s) => s.category === 'livetv');
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.json({
      source: 'https://tbcpl.lol/',
      updatedAt: data.updatedAt,
      liveSynced: data.liveSynced,
      totalSites: data.sites.length,
      counts: { movies: movies.length, anime: anime.length, livetv: livetv.length },
      movies,
      anime,
      livetv,
      extraHubs: [
        { id: 'hub-redflix', name: 'RedFlix HD', url: 'https://redflix.biz/movies-hd', category: 'movies', host: 'redflix.biz' },
        { id: 'hub-net27', name: 'Net27 Watch (Hindi)', url: 'https://net27.watch/hi/', category: 'movies', host: 'net27.watch' },
        { id: 'hub-watchtv', name: 'WatchTV.gd (TMDB Movies & Series)', url: 'https://watchtv.gd/to', category: 'movies', host: 'watchtv.gd' },
        { id: 'hub-daoban', name: 'Daoban (Open Externally — 403/No Embed)', url: 'https://daoban.lol/', category: 'movies', host: 'daoban.lol' },
      ],
    });
  });

  const thirdPartyCatalogCache = new Map<string, { expiresAt: number; payload: { items: ReturnType<typeof parseHdHubArticlesFromHtml>; hasMore: boolean; totalCount: number } }>();
  async function fetchThirdPartyWorldCinemaCatalog(opts: {
    q?: string;
    cat?: string;
    page?: number;
    limit?: number;
    sortBy?: 'download_count' | 'year' | 'rating' | 'date_added';
  }) {
    const q = (opts.q ?? '').trim();
    const cat = (opts.cat ?? 'all').trim().toLowerCase();
    const page = Math.max(1, Math.min(300, Number(opts.page) || 1));
    const limit = Math.max(10, Math.min(50, Number(opts.limit) || 32));
    const sortBy = opts.sortBy || (q ? 'download_count' : 'date_added');
    const cacheKey = `tpworld:v2:${cat}:${page}:${limit}:${sortBy}:${q.toLowerCase()}`;
    const cached = thirdPartyCatalogCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload;
    }

    const genreMap: Record<string, string> = {
      action: 'action',
      thriller: 'thriller',
      comedy: 'comedy',
      horror: 'horror',
      hollywood: 'sci-fi',
      anime: 'animation',
    };
    const params = new URLSearchParams({
      limit: String(limit),
      page: String(page),
      sort_by: sortBy,
    });
    if (q) params.set('query_term', q);
    if (genreMap[cat]) params.set('genre', genreMap[cat]);

    const apiHosts = ['https://movies-api.accel.li', 'https://yts.pw'];
    for (const host of apiHosts) {
      try {
        const resp = await fetch(`${host}/api/v2/list_movies.json?${params.toString()}`, {
          headers: { 'User-Agent': DM_UA, Accept: 'application/json' },
          signal: AbortSignal.timeout(5500),
        });
        if (!resp.ok) continue;
        const json = (await resp.json()) as {
          data?: {
            movie_count?: number;
            movies?: Array<{
              id?: number;
              imdb_code?: string;
              title?: string;
              year?: number;
              rating?: number;
              runtime?: number;
              genres?: string[];
              summary?: string;
              description_full?: string;
              large_cover_image?: string;
              medium_cover_image?: string;
              background_image?: string;
            }>;
          };
        };
        const rows = Array.isArray(json.data?.movies) ? json.data!.movies : [];
        const items: Array<
          ReturnType<typeof parseHdHubArticlesFromHtml>[number] & {
            imdbId?: string;
            rating?: string;
            backdropUrl?: string;
          }
        > = [];
        for (const m of rows) {
          const imdbId = (m.imdb_code || '').trim().toLowerCase();
          const title = (m.title || '').trim();
          if (
            !title ||
            !/^tt\d{6,10}$/.test(imdbId) ||
            BLOCKED_ADULT_RE.test(title) ||
            isNonMovieTrailerOrNewsTitle(title)
          ) {
            continue;
          }
          const genres = Array.isArray(m.genres) ? m.genres.join(' ').toLowerCase() : '';
          const category = genres.includes('animation')
            ? 'Animation'
            : genres.includes('sci-fi')
            ? 'Sci-Fi'
            : 'Hindi Dub';
          const mins = Number(m.runtime || 0);
          const duration = mins > 0 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : 'Full Movie';
          const servers = buildThirdPartyStreamingMirrors(imdbId, false).map((s) => ({
            ...s,
            quality: s.quality || 'HD',
            embedUrl: s.embedUrl,
            sourceUrl: s.sourceUrl,
          }));
          items.push({
            id: `tp-${imdbId}`,
            title,
            year: m.year ? String(m.year) : '2026',
            imdbId,
            rating: typeof m.rating === 'number' && m.rating > 0 ? m.rating.toFixed(1) : undefined,
            backdropUrl: m.background_image || undefined,
            category,
            duration,
            channel: 'World Cinema · Multi-Server',
            servers,
            downloads: [],
            posterUrl: m.large_cover_image || m.medium_cover_image || undefined,
            fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
            description:
              (m.summary || m.description_full || '').trim() ||
              `${title} — Multi-server HD streaming (VidLink, VidFast, HNEmbed, 2Embed).`,
            addedAt: new Date().toISOString().slice(0, 10),
            published: true,
          });
        }
        const totalCount = Number(json.data?.movie_count || items.length);
        const payload = {
          items,
          hasMore: page * limit < totalCount && items.length > 0,
          totalCount,
        };
        thirdPartyCatalogCache.set(cacheKey, { expiresAt: Date.now() + 12 * 60 * 1000, payload });
        return payload;
      } catch {
        // Try next YTS/Accel host
      }
    }
    return { items: [], hasMore: false, totalCount: 0 };
  }

  async function fetchArchiveMoviesCatalog(opts: {
    q?: string;
    collection?: string;
    cat?: string;
    letter?: string;
    page?: number;
    rows?: number;
    sort?: 'downloads+desc' | 'addeddate+desc';
  }): Promise<{
    items: Array<{
      id: string;
      title: string;
      year: string;
      category: 'Hindi Dub' | 'Series' | 'Sci-Fi' | 'Animation' | 'Classic' | 'Documentary';
      duration: string;
      channel: string;
      servers: Array<{
        id: string;
        label: string;
        embedUrl: string;
        sourceUrl: string;
        sourceHost: string;
        kind: 'video' | 'iframe';
        quality: string;
      }>;
      downloads: Array<{
        id: string;
        label: string;
        quality: string;
        format: string;
        url: string;
        license: string;
      }>;
      srtUrl?: string;
      posterUrl: string;
      fallbackGradient: string;
      description: string;
      addedAt: string;
      published: boolean;
    }>;
    numFound: number;
    hasMore: boolean;
  }> {
    const userQuery = (opts.q ?? '').trim();
    const collection = (opts.collection ?? 'all').trim().toLowerCase();
    const cat = (opts.cat ?? '').trim().toLowerCase();
    const letter = (opts.letter ?? 'all').trim().toUpperCase();
    const page = Math.max(1, Math.min(5000, Number(opts.page) || 1));
    const rows = Math.max(12, Math.min(48, Number(opts.rows) || 36));

    const hindiCinemaScope =
      'mediatype:movies AND format:MPEG4 AND (hindi OR bollywood OR hindustani OR "hindi dubbed" OR "indian film") AND (film OR movie OR cinema OR bollywood OR collection:feature_films OR collection:moviesandfilms) AND NOT (jadootv OR "bundle deal" OR capcut OR template OR tiktok)';

    const full1LakhArchiveScope =
      'mediatype:movies AND format:MPEG4 AND (collection:feature_films OR collection:moviesandfilms OR collection:opensource_movies OR hindi OR bollywood OR "hindi dubbed" OR action OR thriller OR sci-fi) AND NOT (jadootv OR "bundle deal" OR capcut OR template OR tiktok)';

    const collectionClauses: Record<string, string> = {
      all: full1LakhArchiveScope,
      hindi: hindiCinemaScope,
      cartoons: 'mediatype:movies AND format:MPEG4 AND (collection:animationandcartoons OR cartoon OR animation OR anime) AND NOT (jadootv OR "bundle deal" OR capcut OR template OR tiktok)',
      scifi: 'mediatype:movies AND format:MPEG4 AND (collection:sci-fi_horror OR "sci-fi" OR thriller OR horror) AND NOT (jadootv OR "bundle deal" OR capcut OR template OR tiktok)',
      world: full1LakhArchiveScope,
    };

    const catClauses: Record<string, string> = {
      all: hindiCinemaScope,
      ott_hits: hindiCinemaScope,
      south: 'mediatype:movies AND format:MPEG4 AND (hindi OR "hindi dubbed") AND (tamil OR telugu OR malayalam OR kannada OR "south indian" OR bollywood)',
      bollywood: hindiCinemaScope,
      webseries: `${hindiCinemaScope} AND (series OR episode OR television OR webseries)`,
      hollywood: `${hindiCinemaScope} AND ("hindi dubbed" OR dubbed OR hollywood)`,
      thriller: `${hindiCinemaScope} AND (thriller OR mystery OR crime)`,
      action: `${hindiCinemaScope} AND (action OR adventure OR martial)`,
      comedy: `${hindiCinemaScope} AND (comedy OR humor)`,
      horror: `${hindiCinemaScope} AND (horror OR ghost OR monster)`,
      punjabi: 'mediatype:movies AND format:MPEG4 AND (punjabi OR bhangra OR punjab) AND (hindi OR punjabi OR movie)',
      bhojpuri_movies: 'mediatype:movies AND format:MPEG4 AND (bhojpuri OR bihar) AND (hindi OR bhojpuri OR movie)',
      anime: `${hindiCinemaScope} AND (animation OR cartoon OR anime)`,
    };

    const baseClause = (cat && catClauses[cat]) || collectionClauses[collection] || collectionClauses.all;
    const cleanQ = userQuery.replace(/[()[\]{}:"]/g, ' ').trim();
    let letterClause = '';
    if (letter === '0-9') {
      letterClause = 'title:(0* OR 1* OR 2* OR 3* OR 4* OR 5* OR 6* OR 7* OR 8* OR 9*)';
    } else if (/^[A-Z]$/.test(letter)) {
      letterClause = `title:${letter}*`;
    }

    const sortParam = opts.sort === 'addeddate+desc' ? 'addeddate+desc' : 'downloads+desc';
    const cacheKey = `ia6:${collection}:${cat}:${letter}:${sortParam}:${rows}:${page}:${cleanQ.toLowerCase()}`;
    const cached = archiveMoviesCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.payload as ReturnType<typeof fetchArchiveMoviesCatalog> extends Promise<infer T> ? T : never;
    }

    const parts = [baseClause];
    if (letterClause) parts.push(letterClause);
    if (cleanQ) parts.push(`(${cleanQ})`);
    const archiveQuery = parts.join(' AND ');

    const fetchRows = letter !== 'ALL' ? Math.min(48, Math.max(rows, 36)) : rows;
    const url = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(
      archiveQuery
    )}&fl[]=identifier,title,year,runtime,creator,description&sort[]=${sortParam}&rows=${fetchRows}&page=${page}&output=json`;

    const iaRes = await fetch(url, { signal: AbortSignal.timeout(9000) });
    if (!iaRes.ok) {
      throw new Error(`Archive catalog returned ${iaRes.status}.`);
    }

    const data = (await iaRes.json()) as {
      response?: {
        numFound?: number;
        docs?: Array<{
          identifier?: string;
          title?: string;
          year?: string | number;
          runtime?: string;
          creator?: string | string[];
          description?: string | string[];
        }>;
      };
    };

    const numFound = Number(data?.response?.numFound ?? 0);
    const docs = (Array.isArray(data?.response?.docs) ? data.response!.docs : []).filter(
      (d) =>
        typeof d.identifier === 'string' &&
        typeof d.title === 'string' &&
        !BLOCKED_ADULT_RE.test(d.title) &&
        !isNonMovieTrailerOrNewsTitle(d.title)
    );

    const exactMatches =
      letter !== 'ALL' ? docs.filter((d) => matchesAZLetter(d.title!, letter)) : docs;
    const sortedDocs = (
      exactMatches.length >= Math.min(8, rows)
        ? exactMatches
        : letter !== 'ALL'
        ? [...docs].sort((a, b) => {
            const aHit = matchesAZLetter(a.title!, letter) ? 0 : 1;
            const bHit = matchesAZLetter(b.title!, letter) ? 0 : 1;
            return aHit - bHit;
          })
        : docs
    ).slice(0, rows);

    const directMediaList = await Promise.all(
      sortedDocs.map((d, idx) => {
        const cachedMedia = archiveDirectMediaCache.get(d.identifier!);
        if (cachedMedia && cachedMedia.expiresAt > Date.now()) {
          return Promise.resolve(cachedMedia.value);
        }
        return idx < 10
          ? Promise.race([
              fetchArchiveDirectMedia(d.identifier!),
              new Promise<ArchiveDirectMediaResult>((r) => setTimeout(() => r({}), 1200)),
            ])
          : Promise.resolve<ArchiveDirectMediaResult>({});
      })
    );
    // Warm remaining archive items in background so tapping any card later resolves in 0ms
    const warmIds = sortedDocs.slice(10, 22).map((d) => d.identifier!).filter(Boolean);
    if (warmIds.length > 0) {
      void Promise.allSettled(warmIds.map((id) => fetchArchiveDirectMedia(id)));
    }

    const resolvedCat =
      collection === 'cartoons' || cat === 'anime'
        ? ('Animation' as const)
        : collection === 'scifi' || cat === 'hollywood'
        ? ('Sci-Fi' as const)
        : cat === 'webseries'
        ? ('Series' as const)
        : collection === 'hindi' || cat === 'bollywood' || cat === 'south' || cat === 'punjabi' || cat === 'bhojpuri_movies'
        ? ('Hindi Dub' as const)
        : ('Classic' as const);

    const items = sortedDocs.map((d, idx) => {
      const id = d.identifier!;
      const media = directMediaList[idx] ?? {};
      const rawDesc = Array.isArray(d.description) ? d.description[0] : d.description;
      const cleanDesc = (rawDesc ?? '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 180);

      const servers: Array<{
        id: string;
        label: string;
        embedUrl: string;
        sourceUrl: string;
        sourceHost: string;
        kind: 'video' | 'iframe';
        quality: string;
      }> = [];

      const downloads: Array<{
        id: string;
        label: string;
        quality: string;
        format: string;
        url: string;
        license: string;
      }> = [];

      const qualityEntries =
        media.qualities && media.qualities.length > 0
          ? media.qualities
          : media.mp4File
          ? [{ label: 'Direct MP4 (No Iframe)', quality: 'HD', file: media.mp4File, rank: 720 }]
          : [];

      const seenFiles = new Set<string>();
      for (const qItem of qualityEntries.slice(0, 4)) {
        if (seenFiles.has(qItem.file)) continue;
        seenFiles.add(qItem.file);
        const mp4Url = `https://archive.org/download/${encodeURIComponent(id)}/${qItem.file
          .split('/')
          .map(encodeURIComponent)
          .join('/')}`;
        servers.push({
          id: `srv-ia-mp4-${qItem.rank}-${id}`,
          label: `Direct MP4 · ${qItem.quality}`,
          embedUrl: mp4Url,
          sourceUrl: `https://archive.org/details/${encodeURIComponent(id)}`,
          sourceHost: 'openframe-direct',
          kind: 'video',
          quality: qItem.quality,
        });
        downloads.push({
          id: `dl-ia-${qItem.rank}-${id}`,
          label: `Download ${qItem.quality} (MP4)`,
          quality: qItem.quality,
          format: /\.webm$/i.test(qItem.file) ? 'WEBM' : 'MP4',
          url: mp4Url,
          license: 'Open Cinema Archive',
        });
      }

      servers.push({
        id: `srv-ia-${id}`,
        label: qualityEntries.length > 0 ? 'Backup Server · Archive Player' : 'Server 1 · Cinema HD',
        embedUrl: `https://archive.org/embed/${encodeURIComponent(id)}`,
        sourceUrl: `https://archive.org/details/${encodeURIComponent(id)}`,
        sourceHost: 'cinema-archive',
        kind: 'iframe',
        quality: 'HD',
      });

      const srtUrl = media.srtFile
        ? `https://archive.org/download/${encodeURIComponent(id)}/${media.srtFile
            .split('/')
            .map(encodeURIComponent)
            .join('/')}`
        : undefined;

      return {
        id: `ia-${id}`,
        title: d.title!,
        year: d.year ? String(d.year).slice(0, 4) : 'Classic',
        category: resolvedCat,
        duration: typeof d.runtime === 'string' && d.runtime ? d.runtime : 'Feature',
        channel: 'OpenFrame Archive · HD/4K',
        servers,
        downloads,
        srtUrl,
        posterUrl: `https://archive.org/services/img/${encodeURIComponent(id)}`,
        fallbackGradient: 'from-zinc-800 via-zinc-900 to-zinc-950',
        description: cleanDesc || 'Open Cinema Archive feature film — stream or download in available HD qualities.',
        addedAt: new Date().toISOString().slice(0, 10),
        published: true,
      };
    });

    const payload = {
      items,
      numFound,
      page,
      hasMore: page * rows < numFound && items.length > 0,
    };
    archiveMoviesCache.set(cacheKey, {
      expiresAt: Date.now() + 12 * 60 * 1000,
      payload,
    });
    return payload;
  }

  // Movies & Web Series Discovery (Multi-Source 2016-2027 A-Z Catalog: HDPlay4u + VegaMovies + Archive 22k+ + OpenTube)
  const handleMoviesCatalogDiscovery = async (req: Request, res: Response) => {
    const userQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const cat = typeof req.query.cat === 'string' ? req.query.cat.trim().toLowerCase() : 'all';
    const letter = typeof req.query.letter === 'string' ? req.query.letter.trim().toUpperCase() : 'ALL';
    const year = typeof req.query.year === 'string' ? req.query.year.trim() : 'ALL';
    const source = typeof req.query.source === 'string' ? req.query.source.trim().toLowerCase() : 'all';
    const page = Math.max(1, Math.min(2500, Number(req.query.page) || 1));

    const mappedCategory =
      cat === 'webseries' || cat === 'netflix'
        ? ('Series' as const)
        : cat === 'hollywood'
        ? ('Sci-Fi' as const)
        : cat === 'anime'
        ? ('Animation' as const)
        : undefined;

    const cacheKey = `movies-multi-v7:${source}:${cat}:${letter}:${year}:${page}:${userQuery.toLowerCase()}`;
    const cached = ytSearchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ ...cached.payload, cached: true });
      return;
    }

    try {
      const ptCatQuery: Record<string, string> = {
        all: 'hindi bollywood full movie',
        ott_hits: 'hindi dubbed full movie hd',
        netflix: 'hindi dubbed web series thriller movie',
        hotstar: 'hindi bollywood full movie',
        south: 'south indian hindi dubbed full movie',
        bollywood: 'hindi bollywood full movie',
        webseries: 'hindi web series episode',
        hollywood: 'hollywood hindi dubbed full movie',
        thriller: 'hindi dubbed thriller full movie',
        action: 'hindi dubbed action full movie',
        comedy: 'hindi comedy full movie',
        horror: 'hindi horror full movie',
        punjabi: 'punjabi hindi full movie',
        bhojpuri_movies: 'bhojpuri hindi full movie',
        anime: 'hindi anime cartoon movie',
      };

      const isBiggBossQuery = /bigg\s*boss|big\s*boss/i.test(userQuery);
      const wantHdPlay = (source === 'all' || source === 'cinema' || source === 'hdplay') && page <= 60;
      const wantHdHub = (source === 'all' || source === 'cinema' || source === 'hdhub4u') && page <= 25;
      const wantVega = (source === 'all' || source === 'cinema' || source === 'vegamovies') && page <= 25;
      const wantFilmyFly = (source === 'all' || source === 'cinema' || source === 'filmyfly') && page <= 25;
      const wantRedFlix = (source === 'all' || source === 'cinema' || source === 'redflix') && page <= 20;
      const wantNet27 = (source === 'all' || source === 'cinema' || source === 'net27') && page <= 5;
      const wantWatchTv = (source === 'all' || source === 'cinema' || source === 'watchtv') && page <= 8;
      const wantMultiMovies =
        (source === 'all' || source === 'cinema' || source === 'multimovies') &&
        cat !== 'bhojpuri_movies' &&
        cat !== 'punjabi' &&
        letter === 'ALL' &&
        page <= 30;
      const wantArchive = source === 'all' || source === 'archive';
      const wantPeertube = (source === 'all' || source === 'peertube') && page <= 40;
      const wantDailymotion = source === 'all' || source === 'dailymotion';

      const wantThirdParty =
        (source === 'all' || source === 'cinema' || source === 'thirdparty') &&
        cat !== 'webseries' &&
        cat !== 'bhojpuri_movies' &&
        cat !== 'punjabi' &&
        letter === 'ALL' &&
        page <= 200;

      const archiveQueryWithYear = /^\d{4}$/.test(year)
        ? `${userQuery || ''} ${year}`.trim()
        : userQuery;

      const [hdPlayRes, bbEpisodes, hdHubRes, vegaRes, filmyFlyRes, redFlixRes, net27Res, watchTvRes, multiMoviesRes, thirdPartyRes, archiveRes, ptRes, dmItems] = await Promise.all([
        wantHdPlay
          ? fetchHdPlay4uCatalog({
              q: userQuery,
              cat,
              letter,
              year,
              page,
              forcedCategory: mappedCategory,
            }).catch(() => ({ items: [], hasMore: false, pages: 1, totalCount: 0 }))
          : Promise.resolve({ items: [], hasMore: false, pages: 1, totalCount: 0 }),
        isBiggBossQuery && page === 1
          ? fetchHdPlay4uSeriesEpisodes('tt1281973', 'Bigg Boss', 'Series').catch(() => [])
          : Promise.resolve([]),
        wantHdHub
          ? fetchHdHub4uCatalog({
              q: userQuery,
              cat,
              letter,
              year,
              page,
              forcedCategory: mappedCategory,
            }).catch(() => ({ items: [], hasMore: false, domain: '', totalCount: 0 }))
          : Promise.resolve({ items: [], hasMore: false, domain: '', totalCount: 0 }),
        wantVega
          ? fetchVegaMoviesCatalog({
              q: userQuery,
              cat,
              letter,
              year,
              page,
              forcedCategory: mappedCategory,
            }).catch(() => ({ items: [], hasMore: false, domain: '', totalCount: 0 }))
          : Promise.resolve({ items: [], hasMore: false, domain: '', totalCount: 0 }),
        wantFilmyFly
          ? fetchFilmyFlyCatalog({
              q: userQuery,
              cat,
              letter,
              year,
              page,
            }).catch(() => ({ items: [], hasMore: false, domain: '', totalCount: 0 }))
          : Promise.resolve({ items: [], hasMore: false, domain: '', totalCount: 0 }),
        wantRedFlix
          ? fetchRedFlixCatalog({
              page,
              q: userQuery,
              year,
              limit: source === 'redflix' ? 18 : 10,
            }).catch(() => ({ items: [], hasMore: false, totalCount: 0 }))
          : Promise.resolve({ items: [], hasMore: false, totalCount: 0 }),
        wantNet27
          ? fetchNet27Catalog({
              lang: 'hi',
              q: userQuery,
              page,
            }).catch(() => ({ items: [], hasMore: false, totalCount: 0 }))
          : Promise.resolve({ items: [], hasMore: false, totalCount: 0 }),
        wantWatchTv
          ? fetchWatchTvCatalog({
              type: cat === 'webseries' ? 'tv' : 'all',
              q: userQuery,
              page,
            }).catch(() => ({ items: [], hasMore: false, totalCount: 0 }))
          : Promise.resolve({ items: [], hasMore: false, totalCount: 0 }),
        wantMultiMovies
          ? fetchMultiMoviesCatalogItems({
              page,
              type: cat === 'webseries' ? 'tv' : 'all',
              q: userQuery,
              limit: source === 'multimovies' ? 24 : 16,
            }).catch(() => ({ items: [], hasMore: false }))
          : Promise.resolve({ items: [], hasMore: false }),
        wantThirdParty
          ? fetchThirdPartyWorldCinemaCatalog({
              q: userQuery || (/^\d{4}$/.test(year) ? year : ''),
              cat,
              page,
              limit: 24,
            }).catch(() => ({ items: [], hasMore: false, totalCount: 0 }))
          : Promise.resolve({ items: [], hasMore: false, totalCount: 0 }),
        wantArchive
          ? fetchArchiveMoviesCatalog({
              q: archiveQueryWithYear,
              collection: source === 'archive' || cat === 'all' ? 'all' : 'hindi',
              cat,
              letter,
              page,
              rows: source === 'archive' ? 36 : 24,
            }).catch(() => ({ items: [], numFound: 0, hasMore: false }))
          : Promise.resolve({ items: [], numFound: 0, hasMore: false }),
        wantPeertube
          ? fetch(
              `https://sepiasearch.org/api/v1/search/videos?search=${encodeURIComponent(
                userQuery
                  ? `${userQuery} hindi`
                  : letter !== 'ALL' && letter !== '0-9'
                  ? `${letter} hindi movie`
                  : ptCatQuery[cat] || 'hindi bollywood full movie'
              )}&start=${(page - 1) * 12}&count=12&nsfw=false&durationMin=${cat === 'anime' ? 180 : 1200}&sort=-views`,
              { headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(5500) }
            )
              .then((r) => (r.ok ? r.json() : { data: [] }))
              .then((d: { data?: Array<{ uuid?: string; name?: string; publishedAt?: string; previewPath?: string; thumbnailPath?: string; embedPath?: string; duration?: number; account?: { host?: string } }> }) => {
                const rows = Array.isArray(d.data) ? d.data : [];
                return rows
                  .filter(
                    (v: {
                      uuid?: string;
                      name?: string;
                      embedPath?: string;
                      category?: { id?: number; label?: string };
                      account?: { host?: string };
                      previewPath?: string;
                      thumbnailPath?: string;
                      publishedAt?: string;
                      duration?: number;
                    }) =>
                      v.uuid &&
                      v.name &&
                      v.embedPath &&
                      v.account?.host &&
                      v.category?.id !== 7 &&
                      !/gaming|video\s*games/i.test(v.category?.label || '') &&
                      !BLOCKED_ADULT_RE.test(v.name) &&
                      !isNonMovieTrailerOrNewsTitle(v.name)
                  )
                  .map((v) => {
                    const host = v.account!.host!;
                    const uuid = v.uuid!;
                    const thumb = v.previewPath || v.thumbnailPath || '';
                    return {
                      id: `pt-${uuid.slice(0, 16)}`,
                      title: sanitizeExternalTitle(v.name!),
                      year: v.publishedAt?.slice(0, 4) || 'OpenTube',
                      category: mappedCategory || ('Hindi Dub' as const),
                      duration: formatClockDuration(v.duration ?? 0),
                      channel: 'OpenTube Cinema',
                      servers: [
                        {
                          id: `srv-pt-${uuid.slice(0, 12)}`,
                          label: 'Server 1 · OpenTube HD',
                          embedUrl: `https://${host}${v.embedPath}?title=0&warningTitle=0&peertubeLink=0`,
                          sourceUrl: `https://${host}/videos/watch/${encodeURIComponent(uuid)}`,
                          sourceHost: host,
                          kind: 'iframe' as const,
                          quality: 'HD',
                        },
                      ],
                      downloads: [],
                      posterUrl: thumb ? `https://${host}${thumb.startsWith('/') ? '' : '/'}${thumb}` : undefined,
                      fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
                      description: `${sanitizeExternalTitle(v.name!)} — OpenTube direct stream & downloadable MP4.`,
                      addedAt: new Date().toISOString().slice(0, 10),
                      published: true,
                    };
                  });
              })
              .catch(() => [])
          : Promise.resolve([]),
        wantDailymotion && page <= 15
          ? fetchDailymotionFallbackItems(
              userQuery || (letter !== 'ALL' && letter !== '0-9' ? `${letter} full movie` : `${cat === 'all' ? 'hindi' : cat} full movie`),
              mappedCategory || 'Hindi Dub',
              'OpenFrame Free Stream',
              isBiggBossQuery ? 120 : 2400,
              page,
              10,
              false
            ).catch(() => [])
          : Promise.resolve([]),
      ]);

      const filterItems = <T extends { id: string; title: string; year?: string; category?: string; description?: string; channel?: string }>(
        arr: T[],
        allowGlobalArchive = false,
        bypassTitleFilter = false
      ): T[] => {
        return arr.filter(
          (it) =>
            (bypassTitleFilter || !isNonMovieTrailerOrNewsTitle(it.title)) &&
            !isExplicitlyNonHindi(it) &&
            (allowGlobalArchive || isHindiCinemaVideo(it)) &&
            matchesAZLetter(it.title, letter) &&
            matchesYearFilter(it.year, it.title, year) &&
            (!userQuery || matchesSearchQueryStrict(userQuery, it.title, it.description))
        );
      };

      const hdPlayItems = filterItems([...bbEpisodes, ...(hdPlayRes.items ?? [])], source === 'hdplay' || isBiggBossQuery, isBiggBossQuery);
      const hdHubItems = filterItems(hdHubRes.items ?? []);
      const vegaItems = filterItems(vegaRes.items ?? []);
      const filmyFlyItems = filterItems(filmyFlyRes.items ?? [], source === 'filmyfly');
      const redFlixItems = filterItems(redFlixRes.items ?? [], source === 'redflix');
      const net27Items = filterItems(net27Res.items ?? [], true);
      const watchTvItems = filterItems(watchTvRes.items ?? [], source === 'watchtv');
      const multiMoviesItems = filterItems(
        (multiMoviesRes.items ?? []) as Array<{ id: string; title: string; year?: string; category: string; description?: string; channel?: string; servers: Array<{ embedUrl: string; sourceUrl: string; kind?: string }> }>,
        source === 'multimovies' || source === 'all' || source === 'cinema'
      );
      const thirdPartyItems = filterItems(thirdPartyRes.items ?? [], source === 'thirdparty');
      const archiveItems = filterItems(archiveRes.items ?? [], source === 'archive');
      const ptItems = filterItems(ptRes);
      const dmFiltered = filterItems(dmItems, isBiggBossQuery, isBiggBossQuery);
      const interleaved: Array<{
        id: string;
        title: string;
        year?: string;
        imdbId?: string;
        rating?: string;
        posterUrl?: string;
        description?: string;
        servers: Array<{ embedUrl: string; sourceUrl: string; kind?: string }>;
        category: string;
      }> = [];
      const maxLen = Math.max(
        hdPlayItems.length,
        vegaItems.length,
        hdHubItems.length,
        filmyFlyItems.length,
        redFlixItems.length,
        net27Items.length,
        watchTvItems.length,
        multiMoviesItems.length,
        thirdPartyItems.length,
        archiveItems.length,
        ptItems.length,
        dmFiltered.length
      );
      for (let i = 0; i < maxLen; i++) {
        if (i < hdPlayItems.length) interleaved.push(hdPlayItems[i]);
        if (i < vegaItems.length) interleaved.push(vegaItems[i]);
        if (i < hdHubItems.length) interleaved.push(hdHubItems[i]);
        if (i < filmyFlyItems.length) interleaved.push(filmyFlyItems[i]);
        if (i < multiMoviesItems.length) interleaved.push(multiMoviesItems[i]);
        if (i < net27Items.length) interleaved.push(net27Items[i]);
        if (i < watchTvItems.length) interleaved.push(watchTvItems[i]);
        if (i < redFlixItems.length) interleaved.push(redFlixItems[i]);
        if (i < thirdPartyItems.length) interleaved.push(thirdPartyItems[i]);
        if (i < archiveItems.length) interleaved.push(archiveItems[i]);
        if (i < ptItems.length) interleaved.push(ptItems[i]);
        if (i < dmFiltered.length) interleaved.push(dmFiltered[i]);
      }

      const sharedById = new Map<string, SharedVideoRecord>();
      for (const sc of sharedState.sharedCatalog) {
        if (sc?.id) sharedById.set(sc.id, sc);
      }
      const overlaidItems = deduplicateCinemaItems(interleaved, { dedupeByTitle: !isBiggBossQuery })
        .filter((it) => {
          const saved = sharedById.get(it.id);
          return !saved || saved.published !== false;
        })
        .map((it) => {
          const saved = sharedById.get(it.id);
          let nextItem = it;
          if (saved && Array.isArray(saved.servers) && saved.servers.length > 0) {
            const firstSaved = saved.servers[0]?.embedUrl || '';
            if (/(?:vidprime\.top|autoembed\.me|framextv\.app|embed\.vidrift\.net|streams\.theneozen\.com|2embed\.cc|vidcore\.io|vidsrc\.to|archive\.org\/download|stream\/hdplay|stream\/dm-hls|stream\/vidaraa)/i.test(firstSaved)) {
              nextItem = { ...nextItem, servers: saved.servers };
            }
          }
          // Cross-enrich Vega/HDHub4u/FilmyFly cards with matching verified HDPlay HLS + IMDb ID so Play works immediately
          if (!nextItem.servers.some((s) => /\/api\/stream\/hdplay\//i.test(s.embedUrl))) {
            const isItemSeries = (nextItem.category || '').toLowerCase() === 'series';
            const hpMatch = (hdPlayRes.items ?? []).find(
              (hp) =>
                !isNonMovieTrailerOrNewsTitle(hp.title) &&
                ((hp.category || '').toLowerCase() === 'series') === isItemSeries &&
                isSameMovieIdentity(hp.title, nextItem.title, {
                  targetYear: nextItem.year,
                  candidateYear: hp.year,
                  targetImdbId: nextItem.imdbId,
                  candidateImdbId: hp.imdbId,
                })
            );
            if (hpMatch && Array.isArray(hpMatch.servers) && hpMatch.servers.length > 0) {
              const seenEmbed = new Set(nextItem.servers.map((s) => s.embedUrl));
              const mergedServers = [
                ...hpMatch.servers.filter((s) => !seenEmbed.has(s.embedUrl)),
                ...nextItem.servers,
              ];
              nextItem = {
                ...nextItem,
                ...(nextItem.imdbId || !hpMatch.imdbId ? {} : { imdbId: hpMatch.imdbId }),
                servers: mergedServers,
              };
            }
          }
          return nextItem;
        });
      const finalItems = overlaidItems;
      if (userQuery) {
        finalItems.sort((a, b) => {
          const scoreDiff = scoreSearchTitleRelevance(userQuery, b.title) - scoreSearchTitleRelevance(userQuery, a.title);
          if (scoreDiff !== 0) return scoreDiff;
          const aHi = hasExplicitHindiTag(`${a.title} ${a.description || ''}`) ? 1 : 0;
          const bHi = hasExplicitHindiTag(`${b.title} ${b.description || ''}`) ? 1 : 0;
          if (aHi !== bHi) return bHi - aHi;
          const aDirect = a.servers?.[0]?.kind === 'video' ? 1 : 0;
          const bDirect = b.servers?.[0]?.kind === 'video' ? 1 : 0;
          return bDirect - aDirect;
        });
      } else if (letter !== 'ALL') {
        finalItems.sort((a, b) => a.title.localeCompare(b.title));
      } else if (source === 'all' || source === 'cinema') {
        // Keep explicit Hindi/Hindi Dub movies at the top of the shelf
        finalItems.sort((a, b) => {
          const aHi = hasExplicitHindiTag(`${a.title} ${a.description || ''}`) ? 1 : 0;
          const bHi = hasExplicitHindiTag(`${b.title} ${b.description || ''}`) ? 1 : 0;
          return bHi - aHi;
        });
      }
      const hasMore =
        Boolean(hdPlayRes.hasMore) ||
        Boolean(hdHubRes.hasMore) ||
        Boolean(vegaRes.hasMore) ||
        Boolean(filmyFlyRes.hasMore) ||
        Boolean(redFlixRes.hasMore) ||
        Boolean(net27Res.hasMore) ||
        Boolean(watchTvRes.hasMore) ||
        Boolean(multiMoviesRes.hasMore) ||
        Boolean(thirdPartyRes.hasMore) ||
        Boolean(archiveRes.hasMore) ||
        ptItems.length >= 8 ||
        dmFiltered.length >= 6;

      const cinemaCountSum =
        (hdPlayRes.totalCount || hdPlayItems.length) +
        (hdHubRes.totalCount || hdHubItems.length) +
        (vegaRes.totalCount || vegaItems.length) +
        (filmyFlyRes.totalCount || filmyFlyItems.length) +
        (redFlixRes.totalCount || redFlixItems.length) +
        (net27Res.totalCount || net27Items.length) +
        (watchTvRes.totalCount || watchTvItems.length) +
        multiMoviesItems.length +
        (thirdPartyRes.totalCount || thirdPartyItems.length);

      const archiveBaseCount = Math.max(archiveRes.numFound || 0, source === 'all' ? 520000 : 0);
      const payload = {
        items: finalItems,
        page,
        hasMore,
        totalAvailable: Math.max(archiveBaseCount + cinemaCountSum, finalItems.length),
      };
      ytSearchCache.set(cacheKey, { expiresAt: Date.now() + 8 * 60 * 1000, payload });
      scheduleTopShelfStreamPrewarm(finalItems.slice(0, 8));
      res.json({ ...payload, cached: false });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  };
  app.get('/api/movies/catalog', handleMoviesCatalogDiscovery);
  app.get('/api/youtube/hindi-movies', handleMoviesCatalogDiscovery);

  // --- FrameXTV + ArrowTV Fresh Movies & Series Aggregator (Auto-Rotating Domains) ---
  type FrameXArrowItem = {
    id: string;
    tmdbId: string;
    mediaType: 'movie' | 'tv';
    title: string;
    year: string;
    category: 'Hindi Dub' | 'Series';
    duration: string;
    channel: string;
    rating?: string;
    posterUrl?: string;
    backdropUrl?: string;
    fallbackGradient: string;
    description: string;
    language: string;
    servers: Array<{
      id: string;
      label: string;
      embedUrl: string;
      sourceUrl: string;
      sourceHost: string;
      kind: 'iframe';
      quality: string;
    }>;
    downloads: [];
    addedAt: string;
    published: boolean;
  };
  let frameXArrowCache: { expiresAt: number; items: FrameXArrowItem[]; arrowOrigin: string; fxOrigin: string } | null = null;
  let frameXArrowInflight: Promise<{ items: FrameXArrowItem[]; arrowOrigin: string; fxOrigin: string }> | null = null;

  function buildFrameXArrowServers(tmdbId: string, mediaType: 'movie' | 'tv', arrowOrigin: string, fxOrigin: string) {
    const arrowHost = (() => {
      try {
        return new URL(arrowOrigin).hostname;
      } catch {
        return 'arrowtv.net';
      }
    })();
    const fxHost = (() => {
      try {
        return new URL(fxOrigin).hostname;
      } catch {
        return 'framextv.app';
      }
    })();
    if (mediaType === 'tv') {
      return [
        {
          id: `srv-vr-tv-${tmdbId}`,
          label: 'VidRift · Fast HD Series',
          embedUrl: `https://embed.vidrift.net/embed/tv/${tmdbId}/1/1`,
          sourceUrl: `https://embed.vidrift.net/embed/tv/${tmdbId}/1/1`,
          sourceHost: 'embed.vidrift.net',
          kind: 'iframe' as const,
          quality: '1080p',
        },
        {
          id: `srv-fx-tv-${tmdbId}`,
          label: 'FrameXTV · Fast HD Series',
          embedUrl: `${fxOrigin}/embed/tv/${tmdbId}/1/1`,
          sourceUrl: `${fxOrigin}/embed/tv/${tmdbId}/1/1`,
          sourceHost: fxHost,
          kind: 'iframe' as const,
          quality: '1080p',
        },
        {
          id: `srv-aw-tv-${tmdbId}`,
          label: 'ArrowTV · Watch HD Series',
          embedUrl: `${arrowOrigin}/watch/tv/${tmdbId}/1/1`,
          sourceUrl: `${arrowOrigin}/watch/tv/${tmdbId}/1/1`,
          sourceHost: arrowHost,
          kind: 'iframe' as const,
          quality: '1080p',
        },
        {
          id: `srv-vs-tv-${tmdbId}`,
          label: 'VidSrc · Mirror HD Series',
          embedUrl: `https://vidsrc.to/embed/tv/${tmdbId}`,
          sourceUrl: `https://vidsrc.to/embed/tv/${tmdbId}`,
          sourceHost: 'vidsrc.to',
          kind: 'iframe' as const,
          quality: '1080p',
        },
        {
          id: `srv-hn-tv-${tmdbId}`,
          label: 'HNEmbed · Multi-Audio HD',
          embedUrl: `https://hnembed.cc/embed/tv/${tmdbId}/1/1`,
          sourceUrl: `https://hnembed.cc/embed/tv/${tmdbId}/1/1`,
          sourceHost: 'hnembed.cc',
          kind: 'iframe' as const,
          quality: '1080p',
        },
        {
          id: `srv-vp-tv-${tmdbId}`,
          label: 'VidPrime · Backup HD',
          embedUrl: `https://vidprime.top/tv/${tmdbId}/1-1`,
          sourceUrl: `https://vidprime.top/tv/${tmdbId}/1-1`,
          sourceHost: 'vidprime.top',
          kind: 'iframe' as const,
          quality: '1080p',
        },
        {
          id: `srv-ae-tv-${tmdbId}`,
          label: 'AutoEmbed · Backup HD',
          embedUrl: `https://autoembed.me/tv/tmdb/${tmdbId}/1/1`,
          sourceUrl: `https://autoembed.me/tv/tmdb/${tmdbId}/1/1`,
          sourceHost: 'autoembed.me',
          kind: 'iframe' as const,
          quality: '1080p',
        },
      ];
    }
    return [
      {
        id: `srv-vr-mv-${tmdbId}`,
        label: 'VidRift · Fast HD',
        embedUrl: `https://embed.vidrift.net/embed/movie/${tmdbId}`,
        sourceUrl: `https://embed.vidrift.net/embed/movie/${tmdbId}`,
        sourceHost: 'embed.vidrift.net',
        kind: 'iframe' as const,
        quality: '1080p',
      },
      {
        id: `srv-fx-mv-${tmdbId}`,
        label: 'FrameXTV · Fast HD',
        embedUrl: `${fxOrigin}/embed/movie/${tmdbId}`,
        sourceUrl: `${fxOrigin}/embed/movie/${tmdbId}`,
        sourceHost: fxHost,
        kind: 'iframe' as const,
        quality: '1080p',
      },
      {
        id: `srv-aw-mv-${tmdbId}`,
        label: 'ArrowTV · Watch HD',
        embedUrl: `${arrowOrigin}/watch/movie/${tmdbId}`,
        sourceUrl: `${arrowOrigin}/watch/movie/${tmdbId}`,
        sourceHost: arrowHost,
        kind: 'iframe' as const,
        quality: '1080p',
      },
      {
        id: `srv-vs-mv-${tmdbId}`,
        label: 'VidSrc · Mirror HD',
        embedUrl: `https://vidsrc.to/embed/movie/${tmdbId}`,
        sourceUrl: `https://vidsrc.to/embed/movie/${tmdbId}`,
        sourceHost: 'vidsrc.to',
        kind: 'iframe' as const,
        quality: '1080p',
      },
      {
        id: `srv-hn-mv-${tmdbId}`,
        label: 'HNEmbed · Multi-Audio HD',
        embedUrl: `https://hnembed.cc/embed/movie/${tmdbId}`,
        sourceUrl: `https://hnembed.cc/embed/movie/${tmdbId}`,
        sourceHost: 'hnembed.cc',
        kind: 'iframe' as const,
        quality: '1080p',
      },
      {
        id: `srv-vp-mv-${tmdbId}`,
        label: 'VidPrime · Direct HD',
        embedUrl: `https://vidprime.top/movie/${tmdbId}`,
        sourceUrl: `https://vidprime.top/movie/${tmdbId}`,
        sourceHost: 'vidprime.top',
        kind: 'iframe' as const,
        quality: '1080p',
      },
      {
        id: `srv-ae-mv-${tmdbId}`,
        label: 'AutoEmbed · Backup HD',
        embedUrl: `https://autoembed.me/movie/tmdb/${tmdbId}`,
        sourceUrl: `https://autoembed.me/movie/tmdb/${tmdbId}`,
        sourceHost: 'autoembed.me',
        kind: 'iframe' as const,
        quality: '1080p',
      },
    ];
  }

  function parseArrowRscMediaItems(
    html: string,
    defaultMediaType: 'movie' | 'tv',
    arrowOrigin: string,
    fxOrigin: string
  ): FrameXArrowItem[] {
    const out: FrameXArrowItem[] = [];
    const seen = new Set<string>();
    const unescaped = html.replace(/\\"/g, '"').replace(/\\n/g, ' ');
    // Parse rich Next.js RSC movie/TV objects
    const objRe = /"id":(\d{2,9}),[^{}]{0,600}?"(title|name)":"([^"\\]{2,120})"[^{}]{0,1800}/g;
    let m: RegExpExecArray | null;
    while ((m = objRe.exec(unescaped)) !== null) {
      const tmdbId = m[1];
      const fieldKey = m[2];
      const rawTitle = m[3].trim();
      if (!tmdbId || !rawTitle || seen.has(`${defaultMediaType}-${tmdbId}`)) continue;
      const chunk = unescaped.slice(Math.max(0, m.index - 220), Math.min(unescaped.length, m.index + 1600));
      const mtMatch = chunk.match(/"media_type":"(movie|tv)"/);
      const mediaType: 'movie' | 'tv' =
        mtMatch?.[1] === 'tv' ? 'tv' : mtMatch?.[1] === 'movie' ? 'movie' : fieldKey === 'name' ? 'tv' : defaultMediaType;
      const key = `${mediaType}-${tmdbId}`;
      if (seen.has(key)) continue;
      const posterM = chunk.match(/"poster_path":"(\/[^"]+\.(?:jpg|jpeg|png|webp))"/i);
      const backdropM = chunk.match(/"backdrop_path":"(\/[^"]+\.(?:jpg|jpeg|png|webp))"/i);
      const dateM = chunk.match(/"(?:release_date|first_air_date)":"(\d{4})-\d{2}-\d{2}"/);
      const overviewM = chunk.match(/"overview":"([^"]{8,420})"/);
      const ratingM = chunk.match(/"vote_average":(\d+(?:\.\d+)?)/);
      const langM = chunk.match(/"original_language":"([a-z]{2})"/i);
      if (!posterM && !dateM) continue;
      seen.add(key);
      const year = dateM?.[1] || '2026';
      const lang = (langM?.[1] || 'en').toLowerCase();
      const ratingNum = ratingM ? Number(ratingM[1]) : 0;
      const rating = ratingNum > 0 ? ratingNum.toFixed(1) : undefined;
      const posterUrl = posterM ? `https://image.tmdb.org/t/p/w500${posterM[1]}` : undefined;
      const backdropUrl = backdropM ? `https://image.tmdb.org/t/p/w780${backdropM[1]}` : undefined;
      const cleanDesc = overviewM
        ? overviewM[1].replace(/\s+/g, ' ').trim()
        : `${rawTitle} (${year}) — Fast multi-mirror HD streaming from FrameXTV & ArrowTV.`;
      out.push({
        id: `fxaw-${mediaType}-${tmdbId}`,
        tmdbId,
        mediaType,
        title: rawTitle,
        year,
        category: mediaType === 'tv' ? 'Series' : 'Hindi Dub',
        duration: mediaType === 'tv' ? 'Series' : 'HD',
        channel: mediaType === 'tv' ? 'FrameXTV · ArrowTV Series' : 'FrameXTV · ArrowTV Cinema',
        rating,
        posterUrl,
        backdropUrl,
        fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
        description: cleanDesc,
        language: lang,
        servers: buildFrameXArrowServers(tmdbId, mediaType, arrowOrigin, fxOrigin),
        downloads: [],
        addedAt: new Date().toISOString().slice(0, 10),
        published: true,
      });
    }
    return out;
  }

  async function fetchArrowFrameXCatalog(forceFresh = false): Promise<{
    items: FrameXArrowItem[];
    arrowOrigin: string;
    fxOrigin: string;
  }> {
    if (!forceFresh && frameXArrowCache && frameXArrowCache.items.length > 0) {
      if (frameXArrowCache.expiresAt <= Date.now() && !frameXArrowInflight) {
        frameXArrowInflight = fetchArrowFrameXCatalog(true)
          .catch(() => ({
            items: frameXArrowCache!.items,
            arrowOrigin: frameXArrowCache!.arrowOrigin,
            fxOrigin: frameXArrowCache!.fxOrigin,
          }))
          .finally(() => {
            frameXArrowInflight = null;
          });
      }
      return {
        items: frameXArrowCache.items,
        arrowOrigin: frameXArrowCache.arrowOrigin,
        fxOrigin: frameXArrowCache.fxOrigin,
      };
    }
    if (frameXArrowInflight && !forceFresh) return frameXArrowInflight;

    const run = async () => {
      const [arrowOrigin, fxOrigin] = await Promise.all([
        resolveActiveArrowTvDomain(false),
        resolveActiveFrameXTvDomain(false),
      ]);
      const pages: Array<{ path: string; type: 'movie' | 'tv' }> = [
        { path: '/', type: 'movie' },
        { path: '/movies', type: 'movie' },
        { path: '/tv', type: 'tv' },
      ];
      const results = await Promise.allSettled(
        pages.map(async (p) => {
          const url = `${arrowOrigin}${p.path}`;
          const r = await safeExternalFetch(
            url,
            {
              headers: {
                'User-Agent': DM_UA,
                Accept: 'text/html,application/xhtml+xml',
              },
              signal: AbortSignal.timeout(7000),
            },
            3
          );
          if (!r.ok) {
            if (p.path === '/') {
              // Trigger background re-discovery if primary domain stopped answering
              void resolveActiveArrowTvDomain(true);
            }
            return [];
          }
          const html = await r.text();
          return parseArrowRscMediaItems(html, p.type, arrowOrigin, fxOrigin);
        })
      );
      const dedupe = new Map<string, FrameXArrowItem>();
      for (const res of results) {
        if (res.status !== 'fulfilled') continue;
        for (const it of res.value) {
          if (!dedupe.has(it.id)) dedupe.set(it.id, it);
        }
      }
      const items = Array.from(dedupe.values()).sort((a, b) => {
        const yDiff = (Number(b.year) || 0) - (Number(a.year) || 0);
        if (yDiff !== 0) return yDiff;
        return (Number(b.rating) || 0) - (Number(a.rating) || 0);
      });
      if (items.length > 0) {
        frameXArrowCache = {
          expiresAt: Date.now() + 15 * 60 * 1000,
          items,
          arrowOrigin,
          fxOrigin,
        };
      }
      return { items, arrowOrigin, fxOrigin };
    };

    frameXArrowInflight = run().finally(() => {
      frameXArrowInflight = null;
    });
    return frameXArrowInflight;
  }

  app.get('/api/movies/framex-arrow', async (req: Request, res: Response) => {
    const rawType = typeof req.query.type === 'string' ? req.query.type.trim().toLowerCase() : 'all';
    const rawSource = typeof req.query.source === 'string' ? req.query.source.trim().toLowerCase() : 'all';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const year = typeof req.query.year === 'string' ? req.query.year.trim() : '';
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.max(12, Math.min(80, Number(req.query.limit) || 36));
    const forceFresh = req.query.fresh === '1';

    try {
      const data = await fetchArrowFrameXCatalog(forceFresh);
      let list = data.items;
      if (rawType === 'movie') list = list.filter((it) => it.mediaType === 'movie');
      else if (rawType === 'tv' || rawType === 'series') list = list.filter((it) => it.mediaType === 'tv');
      if (q) {
        list = list.filter((it) => `${it.title} ${it.description} ${it.year}`.toLowerCase().includes(q));
      }
      if (/^\d{4}$/.test(year)) {
        list = list.filter((it) => it.year === year);
      }
      // Put selected source first (FrameXTV or ArrowTV)
      if (rawSource === 'arrowtv') {
        list = list.map((it) => ({
          ...it,
          servers: [...it.servers].sort((a, b) =>
            a.id.startsWith('srv-aw-') ? -1 : b.id.startsWith('srv-aw-') ? 1 : 0
          ),
        }));
      }
      const start = (page - 1) * limit;
      const sliced = list.slice(start, start + limit);
      res.setHeader('Cache-Control', 'public, max-age=120');
      res.json({
        items: sliced,
        total: list.length,
        totalAvailable: list.length,
        page,
        hasMore: start + limit < list.length,
        domains: {
          arrowtv: data.arrowOrigin,
          framextv: data.fxOrigin,
        },
      });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err), items: [] });
    }
  });

  // Ultra-fast Hindi Dubbed ONLY Movie Aggregator (combines fastest live verified Hindi sources!)
  let hindiDubFastCache: { expiresAt: number; items: Array<{ id: string; title: string; year?: string; category?: string; posterUrl?: string; servers?: Array<{ embedUrl: string; sourceUrl: string; kind?: string }> }> } | null = null;
  app.get('/api/movies/hindi-dub', async (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.max(12, Math.min(80, Number(req.query.limit) || 48));
    try {
      let pool = hindiDubFastCache && hindiDubFastCache.expiresAt > Date.now() ? hindiDubFastCache.items : null;
      if (!pool) {
        const [hpMaster, hubAll, hubSouth, fxaw] = await Promise.allSettled([
          getHdPlay4uMasterIndex().catch(() => []),
          fetchHdHub4uCatalog({ page: 1, cat: 'all' }).catch(() => ({ items: [] })),
          fetchHdHub4uCatalog({ page: 1, cat: 'south' }).catch(() => ({ items: [] })),
          fetchArrowFrameXCatalog(false).catch(() => ({ items: [] })),
        ]);
        const hpItems = hpMaster.status === 'fulfilled' ? hpMaster.value.map((e) => e.item) : [];
        const hubItems = [
          ...(hubAll.status === 'fulfilled' ? hubAll.value.items : []),
          ...(hubSouth.status === 'fulfilled' ? hubSouth.value.items : []),
        ];
        const fxHindi = (fxaw.status === 'fulfilled' ? fxaw.value.items : []).filter(
          (it) => it.language === 'hi' || /\bhindi\b/i.test(`${it.title} ${it.description}`)
        );
        const combined = [...hubItems, ...hpItems, ...fxHindi];
        const isStrictHindiDub = (it: { id?: string; title?: string; category?: string; description?: string; channel?: string; language?: string; servers?: Array<{ label?: string }> }) => {
          if (isNonMovieTrailerOrNewsTitle(it.title || '')) return false;
          return isHindiCinemaVideo({ ...it, id: it.id || 'hindi-item' });
        };
        const deduped = deduplicateCinemaItems(combined.filter(isStrictHindiDub));
        // Interleave fast direct players first (HDHub4u + HDPlay4u) with posters guaranteed on top
        deduped.sort((a, b) => {
          const aP = a.posterUrl ? 1 : 0;
          const bP = b.posterUrl ? 1 : 0;
          if (aP !== bP) return bP - aP;
          const aDirect = a.servers?.[0]?.kind === 'video' ? 1 : 0;
          const bDirect = b.servers?.[0]?.kind === 'video' ? 1 : 0;
          if (aDirect !== bDirect) return bDirect - aDirect;
          const aY = Number((String(a.year || a.title || '').match(/\b(20\d{2})\b/) || [])[1] || 0);
          const bY = Number((String(b.year || b.title || '').match(/\b(20\d{2})\b/) || [])[1] || 0);
          return bY - aY;
        });
        pool = deduped;
        if (pool.length > 0) {
          hindiDubFastCache = { expiresAt: Date.now() + 8 * 60 * 1000, items: pool };
        }
      }
      const filtered = q
        ? pool.filter((it) => `${it.title} ${it.year || ''}`.toLowerCase().includes(q))
        : pool;
      const start = (page - 1) * limit;
      const sliced = filtered.slice(start, start + limit);
      res.setHeader('Cache-Control', 'public, max-age=120');
      res.json({
        items: sliced,
        total: filtered.length,
        totalAvailable: filtered.length,
        page,
        hasMore: start + limit < filtered.length,
      });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err), items: [] });
    }
  });

  // Dedicated Verified Live Cricket TV HLS Channels endpoint
  app.get('/api/cricket/live-tv', async (_req: Request, res: Response) => {
    try {
      const items = await fetchVerifiedLiveCricketTvItems();
      res.json({ items, total: items.length });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Live Sports Hub powered by auto-rotating AllrounderLive mirrors + FanCode + SonyLIV (zero YouTube, no DRM decryption)
  type LiveSportItem = Omit<LiveCricketTvItem, 'category' | 'servers'> & {
    category: 'Live Cricket' | 'World Live TV';
    servers: Array<
      Omit<LiveCricketTvItem['servers'][number], 'kind'> & {
        kind: 'video' | 'iframe';
        isExactMatch?: boolean;
        isFallbackTv?: boolean;
        verified?: boolean;
        latencyMs?: number;
      }
    >;
  };

  function extractAllrounderExactHlsStreams(
    m: Record<string, unknown>,
    slug: string
  ): Array<{ title: string; url: string; host: string; id: string }> {
    const out: Array<{ title: string; url: string; host: string; id: string }> = [];
    const seen = new Set<string>();
    const pushIfHls = (raw: unknown, idx: number) => {
      if (!raw || typeof raw !== 'object') return;
      const obj = raw as Record<string, unknown>;
      const url = typeof obj.url === 'string' ? obj.url.trim() : '';
      const type = String(obj.type || '').toLowerCase();
      const hasKey = Boolean(obj.key);
      if (!url || !/^https:\/\//i.test(url) || hasKey) return;
      if (type !== 'hls' && !/\.m3u8(\?|$)/i.test(url)) return;
      if (seen.has(url)) return;
      seen.add(url);
      let host = 'live-hls';
      try {
        host = new URL(url).hostname.replace(/^www\./, '');
      } catch {
        // Keep default
      }
      const rawTitle = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : `Live HLS ${idx + 1}`;
      out.push({
        id: `srv-alr-hls-${slug}-${idx}`,
        title: rawTitle,
        url,
        host,
      });
    };
    const hlsList = Array.isArray(m.hlsStreams) ? m.hlsStreams : [];
    const dashList = Array.isArray(m.dashStreams) ? m.dashStreams : [];
    hlsList.forEach((s, i) => pushIfHls(s, i));
    dashList.forEach((s, i) => pushIfHls(s, hlsList.length + i));
    return out;
  }

  async function probeHlsPlaylistFast(url: string, timeoutMs = 2400): Promise<{ ok: boolean; latencyMs: number }> {
    const started = Date.now();
    try {
      await assertSafeExternalUrl(url);
      const r = await safeExternalFetch(
        url,
        {
          headers: {
            'User-Agent': DM_UA,
            Accept: 'application/vnd.apple.mpegurl, application/x-mpegURL, text/plain, */*',
          },
          signal: AbortSignal.timeout(timeoutMs),
        },
        1
      );
      if (!r.ok) return { ok: false, latencyMs: Date.now() - started };
      const body = (await r.text()).slice(0, 600);
      return { ok: body.includes('#EXTM3U'), latencyMs: Date.now() - started };
    } catch {
      return { ok: false, latencyMs: Date.now() - started };
    }
  }

  function escapeSvgText(input: string): string {
    return input
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getSportsTeamTheme(name: string): { code: string; c1: string; c2: string; c3: string } {
    const n = name.toLowerCase();
    if (/\bindia\b|\bind\b/.test(n)) return { code: 'IND', c1: '#FF9933', c2: '#0056B3', c3: '#138808' };
    if (/pakistan|\bpak\b/.test(n)) return { code: 'PAK', c1: '#01411C', c2: '#16A34A', c3: '#FFFFFF' };
    if (/australia|\baus\b/.test(n)) return { code: 'AUS', c1: '#FFCD00', c2: '#00843D', c3: '#1F2937' };
    if (/new\s*zealand|\bnz\b/.test(n)) return { code: 'NZ', c1: '#111827', c2: '#4B5563', c3: '#F9FAFB' };
    if (/england|\beng\b/.test(n)) return { code: 'ENG', c1: '#CF142B', c2: '#00247D', c3: '#FFFFFF' };
    if (/south\s*africa|\bsa\b|\brsa\b/.test(n)) return { code: 'SA', c1: '#007A4D', c2: '#FFB612', c3: '#DE3831' };
    if (/sri\s*lanka|\bsl\b/.test(n)) return { code: 'SL', c1: '#0A3161', c2: '#FFBE29', c3: '#8D153A' };
    if (/bangladesh|\bban\b/.test(n)) return { code: 'BAN', c1: '#006A4E', c2: '#F42A41', c3: '#FFFFFF' };
    if (/west\s*indies|\bwi\b/.test(n)) return { code: 'WI', c1: '#7B0041', c2: '#F59E0B', c3: '#FFFFFF' };
    if (/afghanistan|\bafg\b/.test(n)) return { code: 'AFG', c1: '#0066B3', c2: '#BF0000', c3: '#009900' };
    if (/zimbabwe|\bzim\b/.test(n)) return { code: 'ZIM', c1: '#EF3340', c2: '#FFD200', c3: '#006400' };
    if (/ireland|\bire\b/.test(n)) return { code: 'IRE', c1: '#169B62', c2: '#FF883E', c3: '#FFFFFF' };
    if (/scotland|\bsco\b/.test(n)) return { code: 'SCO', c1: '#005EB8', c2: '#1E3A8A', c3: '#FFFFFF' };
    if (/netherlands|\bned\b/.test(n)) return { code: 'NED', c1: '#F97316', c2: '#1D4ED8', c3: '#FFFFFF' };
    if (/singapore|\bsgp\b/.test(n)) return { code: 'SGP', c1: '#EF4444', c2: '#FFFFFF', c3: '#991B1B' };
    if (/philippines|\bphi\b/.test(n)) return { code: 'PHI', c1: '#0038A8', c2: '#CE1126', c3: '#FCD116' };
    const words = name.replace(/\b(women|men|u19|fc|sc|city|united|club|afc)\b/gi, '').trim().split(/\s+/).filter(Boolean);
    const code =
      words.length >= 2
        ? `${words[0][0]}${words[1][0]}${words[2]?.[0] ?? ''}`.toUpperCase().slice(0, 3)
        : (words[0] || name || 'PRO').slice(0, 3).toUpperCase();
    let hash = 0;
    for (let i = 0; i < n.length; i++) hash = (hash * 31 + n.charCodeAt(i)) >>> 0;
    const palettes = [
      ['#E11D48', '#1E1B4B', '#F43F5E'],
      ['#0EA5E9', '#0F172A', '#38BDF8'],
      ['#10B981', '#064E3B', '#34D399'],
      ['#F59E0B', '#451A03', '#FBBF24'],
      ['#8B5CF6', '#2E1065', '#A78BFA'],
    ];
    const p = palettes[hash % palettes.length];
    return { code, c1: p[0], c2: p[1], c3: p[2] };
  }

  function buildSportsMatchPosterDataUri(opts: {
    title: string;
    teamA?: string;
    teamB?: string;
    sport: 'Cricket' | 'Football';
    isLive: boolean;
    subtitle?: string;
  }): string {
    const cleanTitle = opts.title.replace(/\s*\(LIVE\)\s*$/i, '').trim();
    const vsSplit = cleanTitle.split(/\s+vs\.?\s+/i);
    const tA = (opts.teamA || (vsSplit.length >= 2 ? vsSplit[0] : '')).trim();
    const tB = (opts.teamB || (vsSplit.length >= 2 ? vsSplit[1] : '')).trim();
    const hasMatchup = Boolean(tA && tB && tA.toLowerCase() !== tB.toLowerCase());
    const bgA = opts.sport === 'Cricket' ? '#042f2e' : '#0c192c';
    const bgB = opts.sport === 'Cricket' ? '#064e3b' : '#172554';
    const accent = opts.sport === 'Cricket' ? '#10b981' : '#38bdf8';
    const thA = getSportsTeamTheme(hasMatchup ? tA : cleanTitle);
    const thB = getSportsTeamTheme(hasMatchup ? tB : opts.sport);
    const badge = opts.isLive
      ? `<rect x="275" y="18" width="90" height="28" rx="14" fill="#e11d48"/><circle cx="297" cy="32" r="5" fill="#fff"/><text x="328" y="37" text-anchor="middle" font-family="Arial,sans-serif" font-size="13" font-weight="800" fill="#fff" letter-spacing="1.2">LIVE</text>`
      : `<rect x="242" y="18" width="156" height="26" rx="13" fill="#000000" fill-opacity="0.55" stroke="${accent}" stroke-opacity="0.5"/><text x="320" y="35" text-anchor="middle" font-family="Arial,sans-serif" font-size="11" font-weight="700" fill="#e4e4e7" letter-spacing="1.2">${escapeSvgText(opts.sport.toUpperCase())} · MATCH</text>`;
    const shortLabel = (s: string) => (s.length > 18 ? `${s.slice(0, 17).trim()}…` : s);
    const centerBody = hasMatchup
      ? `<g>
          <circle cx="170" cy="148" r="52" fill="${thA.c2}" stroke="${thA.c1}" stroke-width="5"/>
          <path d="M126 122 Q170 100 214 122" fill="none" stroke="${thA.c3}" stroke-width="4" opacity="0.9"/>
          <text x="170" y="158" text-anchor="middle" font-family="Arial,sans-serif" font-size="28" font-weight="900" fill="#fff">${escapeSvgText(thA.code)}</text>
          <text x="170" y="226" text-anchor="middle" font-family="Arial,sans-serif" font-size="16" font-weight="700" fill="#f4f4f5">${escapeSvgText(shortLabel(tA))}</text>
        </g>
        <g>
          <circle cx="320" cy="148" r="24" fill="#09090b" stroke="#ffffff" stroke-opacity="0.35" stroke-width="2"/>
          <text x="320" y="155" text-anchor="middle" font-family="Arial,sans-serif" font-size="16" font-weight="900" fill="#fde047">VS</text>
        </g>
        <g>
          <circle cx="470" cy="148" r="52" fill="${thB.c2}" stroke="${thB.c1}" stroke-width="5"/>
          <path d="M426 122 Q470 100 514 122" fill="none" stroke="${thB.c3}" stroke-width="4" opacity="0.9"/>
          <text x="470" y="158" text-anchor="middle" font-family="Arial,sans-serif" font-size="28" font-weight="900" fill="#fff">${escapeSvgText(thB.code)}</text>
          <text x="470" y="226" text-anchor="middle" font-family="Arial,sans-serif" font-size="16" font-weight="700" fill="#f4f4f5">${escapeSvgText(shortLabel(tB))}</text>
        </g>`
      : `<g>
          <circle cx="320" cy="126" r="44" fill="${thA.c2}" stroke="${thA.c1}" stroke-width="5"/>
          <text x="320" y="135" text-anchor="middle" font-family="Arial,sans-serif" font-size="24" font-weight="900" fill="#fff">${escapeSvgText(thA.code)}</text>
          <text x="320" y="208" text-anchor="middle" font-family="Arial,sans-serif" font-size="26" font-weight="900" fill="#fff">${escapeSvgText(cleanTitle.slice(0, 32))}</text>
        </g>`;
    const sub = opts.subtitle ? escapeSvgText(opts.subtitle.slice(0, 42)) : 'AllrounderLive · HD Match Center';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${bgA}"/>
          <stop offset="52%" stop-color="#09090b"/>
          <stop offset="100%" stop-color="${bgB}"/>
        </linearGradient>
        <radialGradient id="gL" cx="0.22" cy="0.38" r="0.55">
          <stop offset="0%" stop-color="${thA.c1}" stop-opacity="0.36"/>
          <stop offset="100%" stop-color="#000" stop-opacity="0"/>
        </radialGradient>
        <radialGradient id="gR" cx="0.78" cy="0.38" r="0.55">
          <stop offset="0%" stop-color="${thB.c1}" stop-opacity="0.34"/>
          <stop offset="100%" stop-color="#000" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <rect width="640" height="360" fill="url(#bg)"/>
      <rect width="640" height="360" fill="url(#gL)"/>
      <rect width="640" height="360" fill="url(#gR)"/>
      <ellipse cx="320" cy="335" rx="340" ry="70" fill="${accent}" fill-opacity="0.14"/>
      <line x1="0" y1="274" x2="640" y2="274" stroke="#ffffff" stroke-opacity="0.08" stroke-width="1"/>
      ${badge}
      ${centerBody}
      <text x="320" y="294" text-anchor="middle" font-family="Arial,sans-serif" font-size="18" font-weight="800" fill="#ffffff">${escapeSvgText(cleanTitle.slice(0, 44))}</text>
      <text x="320" y="320" text-anchor="middle" font-family="Arial,sans-serif" font-size="12" font-weight="600" fill="#a1a1aa">${sub}</text>
    </svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  function extractSportsSquadTag(raw: string): 'u19w' | 'women' | 'u19' | 'a' | 'legends' | 'men' {
    const s = (raw || '').toLowerCase().replace(/_/g, ' ');
    const isWomen =
      /\b(?:women|woman|women'?s|womens|lady|ladies|girls|wpl|wbbl)\b/.test(s) ||
      /\b(?:ind|sa|rsa|aus|eng|pak|sl|nz|ban|wi|zim|ire|sco|ned|uae|afg|nam|usa|nep|tha)-w\b/.test(s) ||
      /\b(?:india|australia|england|pakistan|south africa|new zealand|sri lanka|bangladesh|west indies|zimbabwe|ireland|afghanistan)\s+w\b/.test(s) ||
      /(?:^|[\s-])w(?=\s+vs\b|$)/.test(s);
    const isU19 = /\b(?:u-?19|under\s*-?\s*19|youth)\b/.test(s);
    if (isU19 && isWomen) return 'u19w';
    if (isWomen) return 'women';
    if (isU19) return 'u19';
    if (/\b(?:legends|masters)\b/.test(s)) return 'legends';
    if (
      /\b(?:ind|sa|rsa|aus|eng|pak|sl|nz|ban|wi|zim|ire|afg)-a\b/.test(s) ||
      /\b(?:india|australia|england|pakistan|south africa|new zealand|sri lanka|bangladesh|west indies|zimbabwe|ireland|afghanistan)\s+a\b/.test(s) ||
      /\b(?:lions|shaheens|emerging)\b/.test(s)
    ) {
      return 'a';
    }
    return 'men';
  }

  const SPORTS_TEAM_ALIASES: Record<string, string> = {
    ind: 'india',
    sa: 'southafrica',
    rsa: 'southafrica',
    sl: 'srilanka',
    aus: 'australia',
    eng: 'england',
    pak: 'pakistan',
    nz: 'newzealand',
    ban: 'bangladesh',
    wi: 'westindies',
    afg: 'afghanistan',
    zim: 'zimbabwe',
    ire: 'ireland',
    ned: 'netherlands',
    sco: 'scotland',
    nam: 'namibia',
    nep: 'nepal',
  };

  function normalizeTeamPairKey(title: string): string {
    const squad = extractSportsSquadTag(title);
    const clean = title
      .toLowerCase()
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\b(live|match|womens?|women|mens?|men|u-?19|under\s*19|t20i?|odi|test|series|cup|tour|final|semi|1st|2nd|3rd|4th|5th|day\s*\d+|2026|2027)\b/g, ' ')
      .replace(/-(?:w|a)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const parts = clean
      .split(/\s+vs\.?\s+/)
      .map((p) => {
        const tok = p
          .replace(/\b(?:w|a|xi|lions|shaheens|emerging)\b$/g, '')
          .replace(/[^a-z0-9]+/g, '')
          .trim();
        return SPORTS_TEAM_ALIASES[tok] || tok;
      })
      .filter(Boolean)
      .sort();
    return parts.length >= 2 ? `${parts.slice(0, 2).join('|')}|${squad}` : '';
  }

  const sportsImgHealthCache = new Map<string, { expiresAt: number; ok: boolean }>();
  async function verifySportsImageUrl(url: string | undefined): Promise<string | undefined> {
    if (!url || !/^https:\/\//i.test(url)) return undefined;
    // Known broken/blocked CDN returning 404 or timeouts
    if (/img\.sofascore\.com/i.test(url)) return undefined;
    // Verified fast HTTPS CDNs
    if (/fancode\.com\/skillup-uploads|encrypted-tbn\d*\.gstatic\.com/i.test(url)) return url;
    const cached = sportsImgHealthCache.get(url);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.ok ? url : undefined;
    }
    try {
      const resp = await safeExternalFetch(
        url,
        {
          method: 'HEAD',
          headers: { 'User-Agent': DM_UA, Accept: 'image/*' },
          signal: AbortSignal.timeout(2500),
        },
        1
      );
      const ctype = (resp.headers.get('content-type') || '').toLowerCase();
      const ok = resp.ok && ctype.startsWith('image/');
      sportsImgHealthCache.set(url, { expiresAt: Date.now() + 20 * 60 * 1000, ok });
      return ok ? url : undefined;
    } catch {
      sportsImgHealthCache.set(url, { expiresAt: Date.now() + 5 * 60 * 1000, ok: false });
      return undefined;
    }
  }

  let liveSportsCache: { expiresAt: number; payload: { items: LiveSportItem[]; updatedAt: number; origin: string } } | null = null;
  let liveSportsRefreshPromise: Promise<{ items: LiveSportItem[]; updatedAt: number; origin: string }> | null = null;
  async function fetchAllrounderLiveSportsPayload(forceFresh = false): Promise<{
    items: LiveSportItem[];
    updatedAt: number;
    origin: string;
  }> {
    if (!forceFresh && liveSportsCache) {
      // Stale-while-revalidate: serve instantly in <5ms so the app never freezes waiting on upstream APIs!
      if (liveSportsCache.expiresAt <= Date.now() && !liveSportsRefreshPromise) {
        liveSportsRefreshPromise = fetchAllrounderLiveSportsPayload(true)
          .catch(() => liveSportsCache!.payload)
          .finally(() => {
            liveSportsRefreshPromise = null;
          });
      }
      return liveSportsCache.payload;
    }
    const alOrigin = getCurrentAlrounderLiveOrigin();
    const alHost = new URL(alOrigin).hostname;
    const apiOrigins = Array.from(
      new Set([
        'https://alrounderlive.in',
        alOrigin,
        'https://allrounderlive.live',
        'https://allrounderlive.com',
        'https://matchdekho.in',
      ])
    );

    const fetchFirstJson = async (pathSuffix: string): Promise<unknown> => {
      try {
        return await Promise.any(
          apiOrigins.map(async (base) => {
            const r = await safeExternalFetch(
              `${base}${pathSuffix}`,
              { headers: { 'User-Agent': DM_UA, Accept: 'application/json' }, signal: AbortSignal.timeout(4500) },
              2
            );
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const data = await r.json();
            if (!data || (Array.isArray(data) && data.length === 0)) {
              throw new Error('Empty payload');
            }
            return data;
          })
        );
      } catch {
        return null;
      }
    };

    const [cricketRaw, footballRaw, willowRaw, fancodeRaw, sonylivRaw] = await Promise.all([
      fetchFirstJson('/api/cricket.json'),
      fetchFirstJson('/api/football.json'),
      safeExternalFetch(
        'https://willow-api.sayanwork-studioo.workers.dev/',
        { headers: { 'User-Agent': DM_UA, Accept: 'application/json' }, signal: AbortSignal.timeout(4500) },
        2
      )
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      safeExternalFetch(
        'https://sportlink-fancode10.pages.dev/fan.json',
        { headers: { 'User-Agent': DM_UA, Accept: 'application/json' }, signal: AbortSignal.timeout(4500) },
        2
      )
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      safeExternalFetch(
        'https://raw.githubusercontent.com/drmlive/sliv-live-events/refs/heads/main/sonyliv.json',
        { headers: { 'User-Agent': DM_UA, Accept: 'application/json' }, signal: AbortSignal.timeout(4500) },
        2
      )
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);
    const backupTv: LiveCricketTvItem[] = [];
    const willowMatches = Array.isArray((willowRaw as { Matches?: unknown[] } | null)?.Matches)
      ? ((willowRaw as { Matches: Record<string, unknown>[] }).Matches)
      : [];
    const willowCountByPair = new Map<string, number>();
    for (const wm of willowMatches) {
      const wt = typeof wm.title === 'string' ? wm.title : '';
      const pk = normalizeTeamPairKey(wt);
      if (pk && String(wm.status || '').toUpperCase() === 'LIVE') {
        const aCount = wm.stream_url_alpha && typeof wm.stream_url_alpha === 'object' ? Object.keys(wm.stream_url_alpha).length : 0;
        const bCount = wm.stream_url_bravo && typeof wm.stream_url_bravo === 'object' ? Object.keys(wm.stream_url_bravo).length : 0;
        willowCountByPair.set(pk, aCount + bCount);
      }
    }

    const isYouTubeLike = (u: string) => /youtube(?:-nocookie)?\.com|youtu\.be/i.test(u);
    const verifiedCricketGoldHls =
      'https://streams2.sofast.tv/ptnr-yupptv/title-cricketgold/v1/master/611d79b11b77e2f571934fd80ca1413453772ac7/b2048bb8-1686-4432-aa50-647245383e0c/manifest.m3u8';
    const cricketGoldBackupServer: LiveSportItem['servers'][number] = {
      id: 'srv-sport-bk-cricket-gold',
      label: '24x7 TV · Cricket Gold (Other Feed)',
      embedUrl: verifiedCricketGoldHls,
      sourceUrl: verifiedCricketGoldHls,
      sourceHost: 'streams2.sofast.tv',
      kind: 'video',
      quality: 'LIVE',
      isFallbackTv: true,
    };
    const tvBackupServers: LiveSportItem['servers'] = backupTv
      .filter((tv) => !tv.id.startsWith('yt-') && !/cricket-gold/i.test(tv.id))
      .slice(0, 2)
      .flatMap((tv) =>
        tv.servers
          .filter(
            (srv) =>
              !isYouTubeLike(srv.embedUrl) &&
              !isYouTubeLike(srv.sourceUrl) &&
              srv.embedUrl !== verifiedCricketGoldHls
          )
          .slice(0, 1)
          .map((srv, idx) => ({
            ...srv,
            id: `srv-sport-bk-${idx}-${tv.id}`,
            label: `24x7 TV · ${tv.title} (Other Feed)`,
            isFallbackTv: true,
          }))
      );
    const backupServers: LiveSportItem['servers'] = [cricketGoldBackupServer, ...tvBackupServers];

    const safeImg = (u: unknown): string | undefined => {
      if (typeof u !== 'string') return undefined;
      const trimmed = u.trim();
      return /^https:\/\//i.test(trimmed) ? trimmed : undefined;
    };

    // Index FanCode matches by normalized team pair so AllrounderLive cards borrow real 200 OK posters + HLS
    const fcMatches = Array.isArray((fancodeRaw as { matches?: unknown[] } | null)?.matches)
      ? ((fancodeRaw as { matches: Record<string, unknown>[] }).matches)
      : [];
    const fcPosterByPair = new Map<string, string>();
    const fcHlsByPair = new Map<string, string>();
    for (const m of fcMatches) {
      const t = typeof m.title === 'string' ? m.title.trim() : '';
      const pairKey = normalizeTeamPairKey(t);
      const img = safeImg(m.image);
      const hls = typeof (m.streams as { primary?: unknown } | undefined)?.primary === 'string'
        ? String((m.streams as { primary: string }).primary).trim()
        : '';
      if (pairKey && img) fcPosterByPair.set(pairKey, img);
      if (pairKey && hls && /^https:\/\/.+\.m3u8/i.test(hls)) fcHlsByPair.set(pairKey, hls);
    }

    const cricketItems: LiveSportItem[] = [];
    const footballItems: LiveSportItem[] = [];
    const seenIds = new Set<string>();
    const seenPairs = new Set<string>();

    // 1. AllrounderLive Cricket & Football live fixtures (direct match slug player, skip encrypted DASH ClearKey streams)
    const normalizeAlrList = async (raw: unknown, sportLabel: 'Cricket' | 'Football', limit: number) => {
      const list = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
      const sorted = [...list].sort((a, b) => {
        const rank = (m: Record<string, unknown>) => {
          const t = typeof m.title === 'string' ? m.title : '';
          const isIndia = /\b(india|indian|ind\s+vs|vs\s+ind|ind-w|ind\s+u19|team\s+india|ipl|wpl)\b/i.test(t);
          const isLive = String(m.status || '').toLowerCase() === 'live';
          return (isIndia ? 1000 : 0) + (isLive ? 400 : 0);
        };
        return rank(b) - rank(a);
      });
      const sliced = sorted.slice(0, limit);
      const logoChecks = await Promise.all(
        sliced.map((m) => {
          const evt = (m.event && typeof m.event === 'object' ? m.event : {}) as Record<string, unknown>;
          const safe = safeImg(evt.logo);
          return safe ? verifySportsImageUrl(safe).catch(() => undefined) : Promise.resolve(undefined);
        })
      );
      for (let i = 0; i < sliced.length; i++) {
        const m = sliced[i];
        const rawStatus = String(m.status || '').toLowerCase();
        if (rawStatus === 'ended' || rawStatus === 'completed' || rawStatus === 'finished') continue;
        const evt = (m.event && typeof m.event === 'object' ? m.event : {}) as Record<string, unknown>;
        if (typeof evt.endTimeUTC === 'string' && evt.endTimeUTC.trim()) {
          const parsedEnd = Date.parse(
            evt.endTimeUTC.trim().replace(/\//g, '-').replace(/\s+\+0000$/, 'Z').replace(' ', 'T')
          );
          if (Number.isFinite(parsedEnd) && parsedEnd + 45 * 60 * 1000 < Date.now()) continue;
        }
        const title = typeof m.title === 'string' ? m.title.trim() : '';
        if (!title) continue;
        const slug = String(m.slug || m.id || title.replace(/\W+/g, '-').slice(0, 32));
        const id = `sport-alr-${sportLabel.toLowerCase()}-${slug}`;
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        const pairKey = normalizeTeamPairKey(title);
        if (pairKey) seenPairs.add(pairKey);
        const isLive = rawStatus === 'live';
        const teamA = typeof evt.teamA === 'string' ? evt.teamA.trim() : '';
        const teamB = typeof evt.teamB === 'string' ? evt.teamB.trim() : '';
        const startLabel = typeof evt.startTimeIST === 'string' ? evt.startTimeIST : '';
        const matchedFcImg = pairKey ? fcPosterByPair.get(pairKey) : undefined;
        const matchedFcHls = pairKey ? fcHlsByPair.get(pairKey) : undefined;
        const rawLogo = logoChecks[i];
        const posterUrl =
          matchedFcImg ||
          rawLogo ||
          buildSportsMatchPosterDataUri({
            title,
            teamA,
            teamB,
            sport: sportLabel,
            isLive,
            subtitle: startLabel || `AllrounderLive · ${sportLabel}`,
          });
        const sportPath = sportLabel === 'Cricket' ? 'cricket' : 'football';
        const safeSlug = encodeURIComponent(slug);
        const adFreeProxyUrl = `/api/sports/embed?sport=${sportPath}&slug=${safeSlug}`;
        const exactHlsList = extractAllrounderExactHlsStreams(m, slug);
        const dashCount = Array.isArray(m.dashStreams) ? m.dashStreams.length : 0;
        const extraWillowCount = sportLabel === 'Cricket' && pairKey ? (willowCountByPair.get(pairKey) || 0) : 0;
        const totalFeedCount = dashCount + extraWillowCount || exactHlsList.length || 1;
        const alrServer: LiveSportItem['servers'][number] = {
          id: `srv-alr-match-${slug}`,
          label: `AllrounderLive · Exact Match (${totalFeedCount} Feeds · Low MB)`,
          embedUrl: adFreeProxyUrl,
          sourceUrl: adFreeProxyUrl,
          sourceHost: 'alrounderlive.in',
          kind: 'iframe',
          quality: isLive ? 'LIVE' : 'HD',
          isExactMatch: true,
          verified: true,
        };
        const servers: LiveSportItem['servers'] = [];
        // ALWAYS put the exact match's own ad-free low-MB player FIRST (NO old 24x7 TV redirects!)
        servers.push(alrServer);
        for (const h of exactHlsList) {
          // Skip 403-prone tapmad/hotstar from top HLS server slots
          if (/(?:tapmad|hotstar)\.com/i.test(h.url)) continue;
          servers.push({
            id: h.id,
            label: `${h.title} · Exact Match HLS`,
            embedUrl: h.url,
            sourceUrl: h.url,
            sourceHost: h.host,
            kind: 'video',
            quality: isLive ? 'LIVE' : 'HD',
            isExactMatch: true,
          });
        }
        if (matchedFcHls && !exactHlsList.some((h) => h.url === matchedFcHls)) {
          servers.push({
            id: `srv-alr-fchls-${slug}`,
            label: 'FanCode · Exact Match HLS',
            embedUrl: matchedFcHls,
            sourceUrl: matchedFcHls,
            sourceHost: 'fancode.com',
            kind: 'video',
            quality: 'HD',
            isExactMatch: true,
          });
        }
        const entry: LiveSportItem = {
          id,
          title: `${title}${isLive ? ' (LIVE)' : ''}`,
          year: '2026',
          category: sportLabel === 'Cricket' ? 'Live Cricket' : 'World Live TV',
          duration: isLive ? 'LIVE' : startLabel || 'UPCOMING',
          channel: `${sportLabel} · AllrounderLive`,
          servers,
          downloads: [],
          posterUrl,
          fallbackGradient:
            sportLabel === 'Cricket'
              ? 'from-emerald-950/70 via-zinc-900 to-zinc-950'
              : 'from-sky-950/70 via-zinc-900 to-zinc-950',
          description: `${sportLabel} match${startLabel ? ` · ${startLabel}` : ''} — Live via ${alHost}.`,
          addedAt: new Date().toISOString().slice(0, 10),
          published: true,
        };
        if (sportLabel === 'Cricket') cricketItems.push(entry);
        else footballItems.push(entry);
      }
    };

    await Promise.all([
      normalizeAlrList(cricketRaw, 'Cricket', 40),
      normalizeAlrList(footballRaw, 'Football', 20),
    ]);

    // 2. Extra FanCode Live Cricket matches not already in AllrounderLive (verified 200 OK posters + direct HLS)
    for (const m of fcMatches.slice(0, 10)) {
      const title = typeof m.title === 'string' ? m.title.trim() : '';
      if (!title) continue;
      const pairKey = normalizeTeamPairKey(title);
      if (pairKey && seenPairs.has(pairKey)) continue;
      const matchId = String(m.match_id || title.replace(/\W+/g, '-').slice(0, 24));
      const id = `sport-fc-${matchId}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      const isLive = String(m.status || '').toUpperCase() === 'LIVE';
      const cat = String(m.category || 'Cricket');
      const isCricket = !/football|soccer/i.test(cat);
      const primaryHls =
        typeof (m.streams as { primary?: unknown } | undefined)?.primary === 'string'
          ? String((m.streams as { primary: string }).primary).trim()
          : '';
      const verifiedImg = await verifySportsImageUrl(safeImg(m.image));
      const posterUrl =
        verifiedImg ||
        buildSportsMatchPosterDataUri({
          title,
          sport: isCricket ? 'Cricket' : 'Football',
          isLive,
          subtitle: String(m.tournament || `${cat} · AllrounderLive`),
        });
      const servers: LiveSportItem['servers'] = [];
      if (primaryHls && /^https:\/\/.+\.m3u8/i.test(primaryHls)) {
        servers.push({
          id: `srv-fc-hls-${matchId}`,
          label: 'FanCode · Direct Live HLS',
          embedUrl: primaryHls,
          sourceUrl: primaryHls,
          sourceHost: 'fancode.com',
          kind: 'video',
          quality: 'HD',
        });
      }
      if (isCricket) {
        servers.push(cricketGoldBackupServer);
      }
      servers.push({
        id: `srv-fc-alr-${matchId}`,
        label: 'AllrounderLive · Ad-Free Match Center',
        embedUrl: `/api/sports/embed?sport=${isCricket ? 'cricket' : 'football'}`,
        sourceUrl: `/api/sports/embed?sport=${isCricket ? 'cricket' : 'football'}`,
        sourceHost: alHost,
        kind: 'iframe',
        quality: 'LIVE',
      });
      servers.push(...tvBackupServers);
      const entry: LiveSportItem = {
        id,
        title: `${title}${isLive ? ' (LIVE)' : ''}`,
        year: '2026',
        category: isCricket ? 'Live Cricket' : 'World Live TV',
        duration: isLive ? 'LIVE' : String(m.startTime || 'UPCOMING'),
        channel: `${cat} · Live Sports`,
        servers,
        downloads: [],
        posterUrl,
        fallbackGradient: 'from-emerald-950/70 via-zinc-900 to-zinc-950',
        description: `${String(m.tournament || cat)} — Live stream synced via AllrounderLive & FanCode.`,
        addedAt: new Date().toISOString().slice(0, 10),
        published: true,
      };
      if (isCricket) cricketItems.push(entry);
      else footballItems.push(entry);
    }

    // 3. SonyLIV verified cricket/sports cards (probe image, fall back to clean match banner)
    const slMatches = Array.isArray((sonylivRaw as { matches?: unknown[] } | null)?.matches)
      ? ((sonylivRaw as { matches: Record<string, unknown>[] }).matches)
      : [];
    for (const m of slMatches.slice(0, 6)) {
      const rawTitle = typeof m.event_name === 'string' ? m.event_name.trim() : '';
      if (!rawTitle) continue;
      const title = rawTitle.replace(/^Upcoming\s*-\s*/i, '').trim();
      const cid = String(m.contentId || title.replace(/\W+/g, '-').slice(0, 24));
      const id = `sport-sl-${cid}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      const isLive = Boolean(m.isLive);
      const cat = String(m.event_category || 'Sports');
      const isCricket = /cricket/i.test(cat);
      const verifiedImg = await verifySportsImageUrl(safeImg(m.src));
      const posterUrl =
        verifiedImg ||
        buildSportsMatchPosterDataUri({
          title,
          sport: isCricket ? 'Cricket' : 'Football',
          isLive,
          subtitle: String(m.broadcast_channel || 'Sony Sports'),
        });
      const alrCricketArray = Array.isArray(cricketRaw) ? (cricketRaw as Record<string, unknown>[]) : [];
      const slTitleLower = title.toLowerCase();
      const matchedAlr = alrCricketArray.find((cand) => {
        const ct = typeof cand.title === 'string' ? cand.title.toLowerCase() : '';
        if (!ct) return false;
        const slPair = normalizeTeamPairKey(title);
        const cPair = normalizeTeamPairKey(ct);
        if (slPair && cPair && slPair === cPair) return true;
        if (/u19.*asia\s*cup/i.test(slTitleLower) && /u19.*asia\s*cup/i.test(ct)) return true;
        return false;
      });
      const matchedSlug = matchedAlr ? String(matchedAlr.slug || '') : '';
      const matchedHlsList = matchedAlr && matchedSlug ? extractAllrounderExactHlsStreams(matchedAlr, matchedSlug) : [];
      const slServers: LiveSportItem['servers'] = [];
      if (matchedSlug) {
        slServers.push({
          id: `srv-sl-alr-${cid}`,
          label: 'AllrounderLive · Exact Match (Mini Browser)',
          embedUrl: `/api/sports/embed?sport=${isCricket ? 'cricket' : 'football'}&slug=${encodeURIComponent(matchedSlug)}`,
          sourceUrl: `/api/sports/embed?sport=${isCricket ? 'cricket' : 'football'}&slug=${encodeURIComponent(matchedSlug)}`,
          sourceHost: alHost,
          kind: 'iframe',
          quality: isLive ? 'LIVE' : 'HD',
          isExactMatch: true,
          verified: true,
        });
      }
      for (const h of matchedHlsList) {
        slServers.push({
          id: `srv-sl-${h.id}`,
          label: `${h.title} · Exact Match HLS`,
          embedUrl: h.url,
          sourceUrl: h.url,
          sourceHost: h.host,
          kind: 'video',
          quality: isLive ? 'LIVE' : 'HD',
          isExactMatch: true,
        });
      }
      if (!matchedSlug) {
        slServers.push({
          id: `srv-sl-alr-${cid}`,
          label: 'AllrounderLive · Sports Hub (Mini Browser)',
          embedUrl: `/api/sports/embed?sport=${isCricket ? 'cricket' : 'football'}`,
          sourceUrl: `/api/sports/embed?sport=${isCricket ? 'cricket' : 'football'}`,
          sourceHost: alHost,
          kind: 'iframe',
          quality: 'HD',
        });
      }
      if (isCricket) slServers.push(cricketGoldBackupServer);
      slServers.push(...tvBackupServers);
      const entry: LiveSportItem = {
        id,
        title: `${title}${isLive ? ' (LIVE)' : ''}`,
        year: '2026',
        category: isCricket ? 'Live Cricket' : 'World Live TV',
        duration: isLive ? 'LIVE' : 'UPCOMING',
        channel: `${String(m.broadcast_channel || 'Sony Sports')} · AllrounderLive`,
        servers: slServers,
        downloads: [],
        posterUrl,
        fallbackGradient: 'from-amber-950/70 via-zinc-900 to-zinc-950',
        description: `${cat} on ${String(m.broadcast_channel || 'Sony Sports')} (${String(m.audioLanguageName || 'HIN')}).`,
        addedAt: new Date().toISOString().slice(0, 10),
        published: true,
      };
      if (isCricket) cricketItems.push(entry);
      else footballItems.push(entry);
    }

    // Sort: India LIVE ALWAYS #1, then India Upcoming, then other LIVE Cricket, Upcoming Cricket, then LIVE Football, Upcoming Football
    const sortIndiaAndLiveFirst = (arr: LiveSportItem[]) =>
      arr.sort((a, b) => {
        const rank = (it: LiveSportItem) => {
          const isIndia = /\b(india|indian|ind\s+vs|vs\s+ind|ind-w|ind\s+u19|team\s+india|ipl|wpl)\b/i.test(
            it.title
          );
          const isLive = /\(LIVE\)/i.test(it.title) || it.duration === 'LIVE';
          return (isIndia ? 1000 : 0) + (isLive ? 400 : 0);
        };
        return rank(b) - rank(a);
      });
    const items = [...sortIndiaAndLiveFirst(cricketItems), ...sortIndiaAndLiveFirst(footballItems)];
    const payload = { items, updatedAt: Date.now(), origin: alOrigin };
    liveSportsCache = {
      expiresAt: Date.now() + (cricketItems.length > 0 ? 30 * 1000 : 5 * 1000),
      payload,
    };
    return payload;
  }

  app.get('/api/sports/live', async (req: Request, res: Response) => {
    const cat = typeof req.query.cat === 'string' ? req.query.cat.trim().toLowerCase() : 'all';
    try {
      const payload = await fetchAllrounderLiveSportsPayload();
      const filtered =
        cat === 'cricket'
          ? payload.items.filter((i) => i.category === 'Live Cricket')
          : cat === 'football' || cat === 'world'
          ? payload.items.filter((i) => i.category !== 'Live Cricket')
          : payload.items;
      res.setHeader('Cache-Control', 'public, max-age=45');
      res.json({
        items: filtered,
        total: filtered.length,
        origin: payload.origin,
        updatedAt: payload.updatedAt,
      });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Smart Match Stream Truth Verifier ("Mind") — live-fetches exact match feeds from AllrounderLive, probes HLS latency, never substitutes wrong 24x7 TV channels
  app.get('/api/sports/verify-match', async (req: Request, res: Response) => {
    const rawSport = typeof req.query.sport === 'string' ? req.query.sport.trim().toLowerCase() : 'cricket';
    const sport = rawSport === 'football' ? 'football' : 'cricket';
    const rawSlug = typeof req.query.slug === 'string' ? req.query.slug.trim() : '';
    const rawTitle = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    const alOrigin = getCurrentAlrounderLiveOrigin();
    const apiOrigins = Array.from(
      new Set(['https://alrounderlive.in', alOrigin, 'https://allrounderlive.live', 'https://allrounderlive.com', 'https://matchdekho.in'])
    );
    const jsonPath = sport === 'football' ? '/api/football.json' : '/api/cricket.json';

    let list: Record<string, unknown>[] = [];
    try {
      const data = await Promise.any(
        apiOrigins.map(async (base) => {
          const r = await safeExternalFetch(
            `${base}${jsonPath}`,
            { headers: { 'User-Agent': DM_UA, Accept: 'application/json' }, signal: AbortSignal.timeout(4000) },
            2
          );
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const parsed = await r.json();
          if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('Empty');
          return parsed as Record<string, unknown>[];
        })
      );
      list = data;
    } catch {
      res.json({ ok: false, exactMatch: null, verifiedServers: [], feedLabels: [] });
      return;
    }

    const queryCombined = `${rawTitle} ${rawSlug.replace(/-/g, ' ')}`.trim();
    const reqPair = normalizeTeamPairKey(queryCombined);
    const reqSquad = extractSportsSquadTag(queryCombined);
    const isU19AsiaCup = /u19.*asia\s*cup/i.test(queryCombined);
    const match =
      (rawSlug && list.find((m) => String(m.slug || '').toLowerCase() === rawSlug.toLowerCase())) ||
      (reqPair &&
        list.find((m) => {
          const ct = `${String(m.title || '')} ${String(m.slug || '')}`;
          return normalizeTeamPairKey(ct) === reqPair;
        })) ||
      (rawSlug &&
        list.find((m) => {
          const ms = String(m.slug || '').toLowerCase();
          const mSquad = extractSportsSquadTag(`${String(m.title || '')} ${ms}`);
          return mSquad === reqSquad && (ms.includes(rawSlug.toLowerCase()) || rawSlug.toLowerCase().includes(ms));
        })) ||
      (isU19AsiaCup &&
        list.find((m) => /u19.*asia\s*cup/i.test(String(m.title || '') + ' ' + String(m.slug || '')))) ||
      null;

    if (!match) {
      res.json({ ok: true, exactMatch: null, verifiedServers: [], feedLabels: [] });
      return;
    }

    const slug = String(match.slug || rawSlug || 'match');
    const title = String(match.title || rawTitle || slug);
    const isLive = String(match.status || '').toLowerCase() === 'live';
    const evt = (match.event && typeof match.event === 'object' ? match.event : {}) as Record<string, unknown>;
    const dashRaw = Array.isArray(match.dashStreams) ? (match.dashStreams as Record<string, unknown>[]) : [];
    const hlsRaw = Array.isArray(match.hlsStreams) ? (match.hlsStreams as Record<string, unknown>[]) : [];
    const feedLabels = Array.from(
      new Set(
        [...hlsRaw, ...dashRaw]
          .map((s) => (typeof s?.title === 'string' ? s.title.trim() : ''))
          .filter(Boolean)
      )
    );

    const exactHls = extractAllrounderExactHlsStreams(match, slug);
    const probeResults = await Promise.all(
      exactHls.slice(0, 6).map(async (h) => {
        const probe = await probeHlsPlaylistFast(h.url, 2200);
        return { ...h, ...probe };
      })
    );

    const miniBrowserServer: LiveSportItem['servers'][number] = {
      id: `srv-alr-match-${slug}`,
      label: `AllrounderLive · Exact Match (${feedLabels.length || 1} Feeds · Mini Browser)`,
      embedUrl: `/api/sports/embed?sport=${sport}&slug=${encodeURIComponent(slug)}`,
      sourceUrl: `/api/sports/embed?sport=${sport}&slug=${encodeURIComponent(slug)}`,
      sourceHost: new URL(alOrigin).hostname,
      kind: 'iframe',
      quality: isLive ? 'LIVE' : 'HD',
      isExactMatch: true,
      verified: true,
    };

    const verifiedFastHls: LiveSportItem['servers'] = probeResults
      .filter((p) => p.ok)
      .sort((a, b) => a.latencyMs - b.latencyMs)
      .map((p) => ({
        id: `${p.id}-v`,
        label: `${p.title} · Verified (${p.latencyMs}ms)`,
        embedUrl: p.url,
        sourceUrl: p.url,
        sourceHost: p.host,
        kind: 'video' as const,
        quality: isLive ? 'LIVE' : 'HD',
        isExactMatch: true,
        verified: true,
        latencyMs: p.latencyMs,
      }));

    const regionDirectHls: LiveSportItem['servers'] = probeResults
      .filter((p) => !p.ok)
      .map((p) => ({
        id: p.id,
        label: `${p.title} · Direct Match HLS`,
        embedUrl: p.url,
        sourceUrl: p.url,
        sourceHost: p.host,
        kind: 'video' as const,
        quality: isLive ? 'LIVE' : 'HD',
        isExactMatch: true,
        verified: false,
      }));

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      exactMatch: {
        title,
        slug,
        sport,
        status: isLive ? 'live' : 'upcoming',
        startTimeIST: typeof evt.startTimeIST === 'string' ? evt.startTimeIST : '',
        teamA: typeof evt.teamA === 'string' ? evt.teamA : '',
        teamB: typeof evt.teamB === 'string' ? evt.teamB : '',
        totalFeeds: feedLabels.length,
        verifiedHlsCount: verifiedFastHls.length,
      },
      feedLabels,
      verifiedServers: [...verifiedFastHls, miniBrowserServer, ...regionDirectHls],
    });
  });

  // In-memory fast caches for AllrounderLive embed HTML template & match JSON
  const sportsEmbedTemplateCache = new Map<string, { expiresAt: number; html: string; origin: string }>();
  const sportsEmbedJsonCache = new Map<string, { expiresAt: number; jsonText: string }>();

  async function fetchAlrounderTemplateFast(
    sport: 'cricket' | 'football',
    candidateOrigins: string[],
    rawSlug: string
  ): Promise<{ html: string; origin: string } | null> {
    const cached = sportsEmbedTemplateCache.get(sport);
    if (cached && cached.expiresAt > Date.now() && cached.html) {
      return { html: cached.html, origin: cached.origin };
    }
    try {
      const winner = await Promise.any(
        candidateOrigins.map(async (origin) => {
          const targetUrl = rawSlug
            ? `${origin}/${sport}/?slug=${encodeURIComponent(rawSlug)}`
            : `${origin}/${sport}/`;
          await assertSafeExternalUrl(targetUrl);
          const resp = await safeExternalFetch(
            targetUrl,
            {
              headers: {
                'User-Agent': DM_UA,
                Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                Referer: `${origin}/`,
              },
              signal: AbortSignal.timeout(4500),
            },
            2
          );
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const text = await resp.text();
          if (!text.includes('<html') && !text.includes('videoContainer')) {
            throw new Error('Invalid template HTML');
          }
          return { html: text, origin };
        })
      );
      sportsEmbedTemplateCache.set(sport, {
        expiresAt: Date.now() + 5 * 60 * 1000,
        html: winner.html,
        origin: winner.origin,
      });
      return winner;
    } catch {
      return cached?.html ? { html: cached.html, origin: cached.origin } : null;
    }
  }

  // Helper: fetch and cache match JSON with stale-while-revalidate so /api/sports/embed is always instant
  const sportsEmbedJsonRefresh = new Map<string, Promise<string>>();
  async function fetchAlrounderJsonFast(
    sport: 'cricket' | 'football',
    candidateOrigins: string[],
    forceFresh = false
  ): Promise<string> {
    const cached = sportsEmbedJsonCache.get(sport);
    if (!forceFresh && cached && cached.jsonText) {
      if (cached.expiresAt <= Date.now() && !sportsEmbedJsonRefresh.has(sport)) {
        const p = fetchAlrounderJsonFast(sport, candidateOrigins, true)
          .catch(() => cached.jsonText)
          .finally(() => {
            sportsEmbedJsonRefresh.delete(sport);
          });
        sportsEmbedJsonRefresh.set(sport, p);
      }
      return cached.jsonText;
    }
    try {
      const jsonText = await Promise.any(
        candidateOrigins.map(async (origin) => {
          const apiUrl = `${origin}/api/${sport}.json`;
          await assertSafeExternalUrl(apiUrl);
          const resp = await safeExternalFetch(
            apiUrl,
            {
              headers: {
                'User-Agent': DM_UA,
                Accept: 'application/json',
              },
              signal: AbortSignal.timeout(4000),
            },
            2
          );
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const text = await resp.text();
          JSON.parse(text);
          return text;
        })
      );
      sportsEmbedJsonCache.set(sport, {
        expiresAt: Date.now() + 20 * 1000,
        jsonText,
      });
      return jsonText;
    } catch {
      return cached?.jsonText || '';
    }
  }

  // Ultra-fast, zero-bloat, ad-free built-in Shaka Web/WebView Live Match Player
  // Serves a clean ~3.5KB player with pre-embedded exact match streams (NO 66KB third-party HTML, NO black banners, NO popups!)
  app.get('/api/sports/embed', async (req: Request, res: Response) => {
    const rawSport = typeof req.query.sport === 'string' ? req.query.sport.trim().toLowerCase() : 'cricket';
    const sport: 'cricket' | 'football' = rawSport === 'football' ? 'football' : 'cricket';
    const rawSlug = typeof req.query.slug === 'string' ? req.query.slug.trim() : '';
    const rawLang = typeof req.query.lang === 'string' ? req.query.lang.trim().toLowerCase() : '';
    if (rawSlug && !/^[a-zA-Z0-9._-]{1,80}$/.test(rawSlug)) {
      res.status(400).send('Invalid match slug.');
      return;
    }

    const activeOrigin = getCurrentAlrounderLiveOrigin();
    const candidateOrigins = Array.from(
      new Set(['https://alrounderlive.in', activeOrigin, 'https://allrounderlive.live', 'https://allrounderlive.com', 'https://matchdekho.in'])
    ).filter((o) => /^https:\/\/(?:alrounderlive|allrounderlive|matchdekho)\.(?:in|live|com)$/i.test(o));

    const [jsonText, willowData] = await Promise.all([
      fetchAlrounderJsonFast(sport, candidateOrigins),
      sport === 'cricket'
        ? safeExternalFetch(
            'https://willow-api.sayanwork-studioo.workers.dev/',
            { headers: { 'User-Agent': DM_UA, Accept: 'application/json' }, signal: AbortSignal.timeout(3500) },
            1
          )
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null)
        : Promise.resolve(null),
    ]);
    type MatchStreamOut = { title: string; type: 'dash' | 'hls'; url: string; key: Record<string, string> };
    const normalizeClearKey = (rawKey: unknown): Record<string, string> => {
      const out: Record<string, string> = {};
      if (!rawKey) return out;
      if (typeof rawKey === 'object' && !Array.isArray(rawKey)) {
        for (const [k, v] of Object.entries(rawKey as Record<string, unknown>)) {
          const ck = k.trim().toLowerCase();
          const cv = String(v).trim().toLowerCase();
          if (/^[a-f\d]{32}$/.test(ck) && /^[a-f\d]{32}$/.test(cv)) {
            out[ck] = cv;
          }
        }
        return out;
      }
      for (const pair of String(rawKey).split(/[;,\n]/)) {
        const m = pair.trim().match(/^([a-f\d]{32})\s*:\s*([a-f\d]{32})$/i);
        if (m) out[m[1].toLowerCase()] = m[2].toLowerCase();
      }
      return out;
    };
    const scoreFeed = (s: MatchStreamOut): number => {
      const u = s.url.toLowerCase();
      const t = s.title.toUpperCase();
      let sc = 0;
      if (u.includes('aiv-cdn.net') && u.includes('cache')) sc += 120;
      else if (u.includes('aiv-cdn.net')) sc += 110;
      else if (u.includes('akamaihd.net')) sc += 105;
      else if (u.includes('pv-cdn.net')) sc += 100;
      else if (u.includes('msnetworks.net')) sc += 92;
      else if (u.includes('rutube.ru')) sc += 88;
      else if (u.includes('tapmad.com')) sc += 15;
      else if (u.includes('hotstar.com')) sc += 10;
      else sc += 60;
      if (s.type === 'dash') sc += 8;
      if (/\bWILLOW\b/.test(t)) sc += 10;
      if (rawLang) {
        if (rawLang.startsWith('hin') && /\bHIN(?:DI)?\b/.test(t)) sc += 200;
        if (rawLang.startsWith('eng') && /\bENG(?:LISH)?\b/.test(t)) sc += 200;
      }
      return sc;
    };

    let matchTitle = sport === 'cricket' ? 'Live Cricket' : 'Live Football';
    const streamsOut: MatchStreamOut[] = [];
    const seenUrl = new Set<string>();
    const pushCleanStream = (title: string, urlRaw: string, typeRaw: string, keyRaw: unknown) => {
      const u = urlRaw.trim().replace(/[?&]+$/, '');
      if (!/^https?:\/\//i.test(u) || seenUrl.has(u)) return;
      if (/(?:llvpn\.com|doubleclick|googlesyndication|adsterra|propellerads|popads|monetag)/i.test(u)) return;
      seenUrl.add(u);
      const t = typeRaw.toLowerCase();
      const isHls = t === 'hls' || /\.m3u8(\?|$)/i.test(u);
      streamsOut.push({
        title: title.trim() || `Feed ${streamsOut.length + 1}`,
        type: isHls ? 'hls' : 'dash',
        url: u,
        key: isHls ? {} : normalizeClearKey(keyRaw),
      });
    };

    if (jsonText) {
      try {
        const parsed = JSON.parse(jsonText) as Record<string, unknown> | unknown[];
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray((parsed as { matches?: unknown[] }).matches)
          ? (parsed as { matches: unknown[] }).matches
          : Array.isArray((parsed as { data?: unknown[] }).data)
          ? (parsed as { data: unknown[] }).data
          : [];
        const slugLower = rawSlug.toLowerCase();
        const reqSquad = extractSportsSquadTag(rawSlug.replace(/-/g, ' '));
        const reqPair = normalizeTeamPairKey(rawSlug.replace(/-/g, ' '));
        const listArr = list as Array<Record<string, unknown>>;
        const found =
          (slugLower && listArr.find((m) => String(m.slug || '').trim().toLowerCase() === slugLower)) ||
          (reqPair && listArr.find((m) => normalizeTeamPairKey(`${String(m.title || '')} ${String(m.slug || '')}`) === reqPair)) ||
          (slugLower &&
            listArr.find((m) => {
              const ms = String(m.slug || '').trim().toLowerCase();
              if (!ms) return false;
              const mSquad = extractSportsSquadTag(`${String(m.title || '')} ${ms}`);
              return mSquad === reqSquad && (ms.includes(slugLower) || slugLower.includes(ms));
            })) ||
          (!slugLower
            ? listArr.find((m) => {
                const t = `${String(m.title || '')} ${String((m.event as { name?: string })?.name || '')}`;
                return sport === 'cricket' && /\bindia\b/i.test(t) && String(m.status || '').toLowerCase() === 'live';
              }) ||
              listArr.find((m) => String(m.status || '').toLowerCase() === 'live') ||
              listArr[0]
            : undefined);

        if (found) {
          matchTitle = String(found.title || (found.event as { name?: string })?.name || matchTitle);
          const collections = [
            found.dashStreams,
            found.hlsStreams,
            found.streams,
            (found.event as { dashStreams?: unknown[] })?.dashStreams,
            (found.event as { hlsStreams?: unknown[] })?.hlsStreams,
          ];
          for (const col of collections) {
            if (!Array.isArray(col)) continue;
            for (const rawItem of col) {
              if (!rawItem || typeof rawItem !== 'object') continue;
              const it = rawItem as Record<string, unknown>;
              pushCleanStream(
                String(it.title || it.name || ''),
                String(it.url || it.streamUrl || it.src || ''),
                String(it.type || ''),
                it.key || it.clearKey || it.clearKeys
              );
            }
          }
        }
      } catch {
        // Ignore malformed JSON
      }
    }

    // Merge matching Willow 5-CDN live feeds for fast multi-server failover!
    if (sport === 'cricket' && willowData && Array.isArray((willowData as { Matches?: unknown[] }).Matches)) {
      const targetPair = normalizeTeamPairKey(matchTitle || rawSlug.replace(/-/g, ' '));
      const wMatches = (willowData as { Matches: Array<Record<string, unknown>> }).Matches;
      const wFound = wMatches.find((w) => {
        const wt = typeof w.title === 'string' ? w.title : '';
        return targetPair && normalizeTeamPairKey(wt) === targetPair;
      });
      if (wFound) {
        for (const grp of [
          { prefix: 'WILLOW Fast', obj: wFound.stream_url_alpha },
          { prefix: 'WILLOW Backup', obj: wFound.stream_url_bravo },
        ]) {
          if (!grp.obj || typeof grp.obj !== 'object' || Array.isArray(grp.obj)) continue;
          for (const [lbl, u] of Object.entries(grp.obj as Record<string, unknown>)) {
            if (typeof u === 'string') {
              pushCleanStream(`${grp.prefix} · ${lbl.replace(/Fistly/i, 'Fastly')}`, u, 'dash', wFound.drm_key);
            }
          }
        }
      }
    }

    streamsOut.sort((a, b) => scoreFeed(b) - scoreFeed(a));

    const safeStreamsLiteral = JSON.stringify(streamsOut)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
    const safeTitleHtml = matchTitle
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

    const cleanPlayerHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>${safeTitleHtml}</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/shaka-player@4.16.2/dist/controls.css">
<style>
  html,body{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden;font-family:system-ui,-apple-system,sans-serif;}
  #vc{position:fixed;inset:0;width:100vw;height:100vh;background:#000;}
  video{width:100%;height:100%;object-fit:contain;background:#000;}
  .shaka-spinner-container,.shaka-spinner,.shaka-spinner-svg{display:none!important;}
  .shaka-controls-container{z-index:4;}
</style>
</head>
<body>
<div id="vc" data-shaka-player-container>
  <video id="v" autoplay playsinline controls preload="auto"></video>
</div>
<script src="https://cdn.jsdelivr.net/npm/shaka-player@4.16.2/dist/shaka-player.ui.min.js"></script>
<script>
(function(){
  'use strict';
  var STREAMS = ${safeStreamsLiteral};
  var video = document.getElementById('v');
  var vc = document.getElementById('vc');
  var player = null;
  var activeIdx = 0;
  var failedSet = {};
  var switchSeq = 0;

  function emit(msg){
    try { if (window.parent && window.parent !== window) window.parent.postMessage(msg, '*'); } catch(e){}
  }
  function emitStreams(){
    emit({
      type: 'cinepulse:sports-streams',
      streams: STREAMS.map(function(s, i){ return { index: i, title: s.title }; }),
      activeIndex: activeIdx
    });
  }
  function emitQualities(){
    if (!player || typeof player.getVariantTracks !== 'function') return;
    try {
      var tracks = player.getVariantTracks() || [];
      var map = {};
      for (var i = 0; i < tracks.length; i++) {
        var h = Number(tracks[i].height) || 0;
        if (h >= 144) map[h] = true;
      }
      var heights = Object.keys(map).map(Number).sort(function(a,b){ return a - b; });
      if (heights.length) emit({ type: 'cinepulse:sports-qualities', heights: heights });
    } catch(e){}
  }
  function tryNextSameMatch(){
    for (var i = 0; i < STREAMS.length; i++) {
      if (!failedSet[i]) { loadFeed(i, false); return; }
    }
  }
  // Block any popup windows inside embedded browser player
  try { window.open = function(){ return null; }; } catch(e){}

  function configureFast(){
    if (!player) return;
    player.configure({
      abr: {
        enabled: true,
        defaultBandwidthEstimate: 95000,
        switchInterval: 3,
        restrictions: { maxHeight: 480, maxBandwidth: 800000 }
      },
      streaming: {
        lowLatencyMode: false,
        bufferingGoal: 2.5,
        rebufferingGoal: 0.8,
        bufferBehind: 8,
        segmentPrefetchLimit: 2,
        segmentRequestTimeout: 5500,
        retryParameters: { timeout: 5500, maxAttempts: 2, baseDelay: 150, backoffFactor: 1.2 },
        useNativeHlsOnSafari: true
      },
      manifest: { retryParameters: { timeout: 4500, maxAttempts: 2 } }
    });
  }
  async function loadFeed(idx, userInitiated){
    var s = STREAMS[idx];
    if (!s) return;
    var seq = ++switchSeq;
    activeIdx = idx;
    emitStreams();
    if (userInitiated) failedSet = {};

    // Native HLS fallback when Shaka unavailable (e.g. restricted iOS WebView)
    if (!player) {
      if (s.type === 'hls' && video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = s.url;
        video.play().catch(function(){});
      }
      return;
    }
    var timer = window.setTimeout(function(){
      if (seq === switchSeq && video.readyState < 2 && !userInitiated) {
        failedSet[idx] = true;
        tryNextSameMatch();
      }
    }, 4200);
    try {
      await player.unload();
      if (seq !== switchSeq) { clearTimeout(timer); return; }
      player.resetConfiguration();
      configureFast();
      player.configure({ drm: { clearKeys: s.type === 'dash' ? (s.key || {}) : {} } });
      await player.load(s.url, null, s.type === 'hls' ? 'application/x-mpegurl' : 'application/dash+xml');
      clearTimeout(timer);
      if (seq !== switchSeq) return;
      video.removeAttribute('controls');
      emitQualities();
      try { await video.play(); } catch(err) {
        video.muted = true;
        video.play().catch(function(){});
      }
    } catch(e) {
      clearTimeout(timer);
      if (seq !== switchSeq) return;
      failedSet[idx] = true;
      if (!userInitiated) tryNextSameMatch();
    }
  }

  window.addEventListener('message', function(ev){
    if (!ev || !ev.data || typeof ev.data.type !== 'string') return;
    if (ev.data.type === 'cinepulse:sports-select-stream') {
      var idx = Number(ev.data.index);
      if (STREAMS[idx]) loadFeed(idx, true);
    } else if (ev.data.type === 'cinepulse:sports-set-quality') {
      if (!player) return;
      var mode = String(ev.data.mode || 'auto');
      try {
        if (mode === 'auto') {
          player.configure({
            abr: {
              enabled: true,
              defaultBandwidthEstimate: 95000,
              restrictions: { maxHeight: 480, maxBandwidth: 800000 }
            }
          });
        } else {
          var th = Number(mode);
          var tracks = (player.getVariantTracks() || []).filter(function(t){ return Number(t.height) > 0; });
          if (tracks.length && th > 0) {
            tracks.sort(function(a,b){ return Math.abs(Number(a.height)-th) - Math.abs(Number(b.height)-th); });
            player.configure({ abr: { enabled: false, restrictions: {} } });
            player.selectVariantTrack(tracks[0], true);
          }
        }
      } catch(e){}
    } else if (ev.data.type === 'cinepulse:sports-ping') {
      emitStreams();
      emitQualities();
    }
  });

  async function boot(){
    emitStreams();
    if (!STREAMS.length) return;
    if (window.shaka) {
      shaka.polyfill.installAll();
      if (shaka.Player.isBrowserSupported()) {
        player = new shaka.Player();
        await player.attach(video);
        var ui = new shaka.ui.Overlay(player, vc, video);
        ui.configure({
          addBigPlayButton: true,
          controlPanelElements: ['play_pause','mute','volume','time_and_duration','spacer','quality','picture_in_picture','fullscreen']
        });
        player.addEventListener('trackschanged', emitQualities);
        player.addEventListener('adaptation', emitQualities);
        player.addEventListener('error', function(ev){
          if (ev.detail && ev.detail.severity === shaka.util.Error.Severity.CRITICAL) {
            failedSet[activeIdx] = true;
            tryNextSameMatch();
          }
        });
      }
    }
    loadFeed(0, false);
  }
  boot();
})();
</script>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.send(cleanPlayerHtml);
  });

  app.get('/api/domains/active', async (req: Request, res: Response) => {
    const forceRefresh = req.query.refresh === '1';
    if (forceRefresh) {
      await Promise.allSettled([
        resolveActiveArrowTvDomain(true),
        resolveActiveFrameXTvDomain(true),
        resolveActiveAlrounderLiveDomain(true),
      ]);
    }
    res.setHeader('Cache-Control', forceRefresh ? 'no-store' : 'public, max-age=60');
    res.json({
      domains: {
        hdplay: getCurrentHdPlayOrigin(),
        hdhub4u: cachedHdHubOrigin?.origin || persistedDiscoveredDomains.hdhub4u || '',
        vega: cachedVegaOrigin?.origin || persistedDiscoveredDomains.vega || '',
        arrowtv: getCurrentArrowTvOrigin(),
        arrowtvMirrors: ARROWTV_CANDIDATES,
        framextv: getCurrentFrameXTvOrigin(),
        framextvMirrors: FRAMEXTV_CANDIDATES,
        alrounderlive: getCurrentAlrounderLiveOrigin(),
        alrounderliveMirrors: ALROUNDERLIVE_CANDIDATES,
        updatedAt: persistedDiscoveredDomains.updatedAt || Date.now(),
      },
    });
  });

  // Bulk 2016-2027 Movies Aggregator for Netflix/Hotstar Browse & Instant Multi-Source Sync
  app.get('/api/catalog/years-2016-2027', async (req: Request, res: Response) => {
    const requestedLimit = Math.max(40, Math.min(400, Number(req.query.limit) || 280));
    const singleYear = typeof req.query.year === 'string' ? req.query.year.trim() : 'ALL';
    try {
      const [hpMaster, vgMaster, hpNetflix, hpHotstar, vg2027, vg2026] = await Promise.all([
        getHdPlay4uMasterIndex().catch(() => []),
        getVegaMasterIndex().catch(() => ({ items: [], domain: '' })),
        queryHdPlay4uSearchApi({ tag: 'netflix', page: '1' }).catch(() => ({ items: [], pages: 1 })),
        queryHdPlay4uSearchApi({ tag: 'jiohotstar', page: '1' }).catch(() => ({ items: [], pages: 1 })),
        fetchVegaMoviesCatalog({ year: '2027', page: 1 }).catch(() => ({ items: [], hasMore: false, domain: '' })),
        fetchVegaMoviesCatalog({ year: '2026', page: 1 }).catch(() => ({ items: [], hasMore: false, domain: '' })),
      ]);

      const pool = deduplicateCinemaItems([
        ...hpNetflix.items,
        ...hpHotstar.items,
        ...vg2027.items,
        ...vg2026.items,
        ...hpMaster.map((e) => e.item),
        ...vgMaster.items,
      ]).filter((it) => {
        if (/^\d{4}$/.test(singleYear)) {
          return matchesYearFilter(it.year, it.title, singleYear);
        }
        return matchesYearFilter(it.year, it.title, '2016-2027');
      });

      const yearBuckets = new Map<number, typeof pool>();
      for (let y = 2027; y >= 2016; y--) yearBuckets.set(y, []);
      for (const it of pool) {
        const yMatch = (it.year || it.title).match(/\b(201[6-9]|202[0-7])\b/)?.[1];
        const yNum = Number(yMatch || 0);
        if (yearBuckets.has(yNum)) {
          yearBuckets.get(yNum)!.push(it);
        }
      }

      // Balance items across all years 2027 down to 2016 so every year is represented
      const balanced: typeof pool = [];
      const seenIds = new Set<string>();
      const maxBucketLen = Math.max(1, ...Array.from(yearBuckets.values()).map((b) => b.length));
      for (let idx = 0; idx < maxBucketLen && balanced.length < requestedLimit; idx++) {
        for (let y = 2027; y >= 2016 && balanced.length < requestedLimit; y--) {
          const item = yearBuckets.get(y)?.[idx];
          if (item && !seenIds.has(item.id)) {
            seenIds.add(item.id);
            balanced.push(item);
          }
        }
      }

      const yearCounts: Record<string, number> = {};
      for (let y = 2027; y >= 2016; y--) {
        yearCounts[String(y)] = yearBuckets.get(y)?.length ?? 0;
      }

      res.json({
        items: balanced,
        total: balanced.length,
        yearCounts,
      });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Live & Full-Episode Indian TV Shows Hub (100% Zero-YouTube Direct HLS + OpenTube)
  app.get('/api/tv-shows', async (req: Request, res: Response) => {
    const userQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const cat = typeof req.query.cat === 'string' ? req.query.cat.trim().toLowerCase() : 'all';
    const page = Math.max(1, Math.min(20, Number(req.query.page) || 1));

    const tvSpecs: Record<
      string,
      {
        liveOnly?: boolean;
        minSec: number;
        titleMustMatch?: RegExp;
        dmQueries: string[];
        ptQuery: string;
      }
    > = {
      all: {
        minSec: 240,
        dmQueries: [
          'bigg boss hindi full episode',
          'bigg boss weekend ka vaar',
          'kapil sharma show full episode',
          'cid full episode hindi',
          'khatron ke khiladi full episode',
          'taarak mehta ka ooltah chashmah',
          'crime patrol full episode hindi',
        ],
        ptQuery: 'indian hindi comedy tv show full episode',
      },
      live: {
        liveOnly: true,
        minSec: 120,
        titleMustMatch: /kapil|comedy|tkss|gulati|krushna|kiku|cid|taarak|show|live|tv/i,
        dmQueries: ['kapil sharma show comedy', 'comedy nights kapil full', 'taarak mehta comedy', 'indian comedy tv show'],
        ptQuery: 'hindi comedy tv show live',
      },
      biggboss: {
        minSec: 300,
        dmQueries: [
          'bigg boss 18 episode',
          'bigg boss today full episode',
          'big boss 14 episode',
          'bigg boss 13 episode',
          'bigg boss salman khan episode',
          'bigg boss weekend ka vaar',
          'bigg boss full episode',
          'bigg boss 17 full episode',
        ],
        ptQuery: 'bigg boss hindi episode',
      },
      kapil: {
        minSec: 240,
        titleMustMatch: /kapil|gulati|tkss|sapna|comedy\s*circus|sunil\s*grover|comedy/i,
        dmQueries: [
          'kapil sharma show full episode',
          'comedy nights with kapil',
          'the kapil sharma show comedy',
          'dr mashoor gulati kapil sharma',
        ],
        ptQuery: 'kapil sharma comedy show',
      },
      cid: {
        minSec: 180,
        titleMustMatch: /\bcid\b|crime\s*patrol|savdhaan|pradyuman|daya|salunkhe|abhijeet|police/i,
        dmQueries: [
          'cid season 2 episode',
          'cid returns full episode hindi',
          'cid acp pradyuman daya abhijeet',
          'cid hindi full episode',
          'cid new episode 2025',
          'crime patrol hindi full episode',
          'savdhaan india full episode',
        ],
        ptQuery: 'cid crime patrol hindi episode',
      },
      comedy: {
        minSec: 240,
        dmQueries: [
          'taarak mehta ka ooltah chashmah',
          'bhabiji ghar par hain full episode',
          'kapil sharma comedy full',
          'hindi comedy tv show episode',
        ],
        ptQuery: 'taarak mehta comedy hindi show',
      },
      reality: {
        minSec: 300,
        dmQueries: [
          'khatron ke khiladi full episode',
          'bigg boss 18 full episode',
          'roadies full episode hindi',
          'splitsvilla full episode',
          'indian idol full episode',
          'bigg boss weekend ka vaar',
        ],
        ptQuery: 'hindi reality tv show full episode',
      },
      serials: {
        minSec: 300,
        dmQueries: [
          'anupama hindi serial full episode',
          'yeh rishta kya kehlata hai full episode',
          'hindi serial full episode',
          'dangal tv serial full episode',
        ],
        ptQuery: 'hindi family drama serial episode',
      },
    };

    const spec = tvSpecs[cat] ?? tvSpecs.all;
    const isBiggBossQuery = /bigg\s*boss|big\s*boss/i.test(userQuery);
    const cacheKey = `tvshows-noyt-v2:${cat}:${page}:${userQuery.toLowerCase()}`;
    const cached = ytSearchCache.get(cacheKey);
    res.setHeader('Cache-Control', 'public, max-age=240');
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ ...cached.payload, cached: true });
      return;
    }

    try {
      const dmQueryList = userQuery
        ? [userQuery, `${userQuery} full episode`, `${userQuery} hindi tv show`]
        : spec.dmQueries;

      const wantBiggBossHls =
        cat === 'biggboss' || cat === 'all' || cat === 'reality' || isBiggBossQuery;

      const [bbEpisodes, hpSeriesHits, dmItems, ptDirectItems, worldEntItems] = await Promise.all([
        wantBiggBossHls
          ? fetchHdPlay4uSeriesEpisodes('tt1281973', 'Bigg Boss', 'TV Shows').catch(() => [])
          : Promise.resolve([]),
        userQuery && !isBiggBossQuery && page === 1
          ? fetchHdPlay4uCatalog({ q: userQuery, cat: 'webseries', page: 1 }).catch(() => ({ items: [] }))
          : Promise.resolve({ items: [] }),
        fetchMultiQueryDirectHlsItems(
          dmQueryList,
          'TV Shows',
          'OpenFrame TV',
          userQuery ? Math.min(spec.minSec, 120) : spec.minSec,
          page,
          cat === 'cid' ? 50 : 30
        ),
        cat === 'biggboss'
          ? Promise.resolve([])
          : fetchOpenTubeDirectItems(
              userQuery || spec.ptQuery,
              'TV Shows',
              'OpenFrame TV',
              240,
              6
            ),
        cat === 'live' && page === 1 && !userQuery
          ? fetchVerifiedWorldTvItems('entertainment', '', 1, 6).then((r) => r.items).catch(() => [])
          : Promise.resolve([]),
      ]);

      let extraSeriesEpisodes: typeof bbEpisodes = [];
      const topSeriesHit = (hpSeriesHits.items ?? []).find((it) => it.category === 'Series' || it.id.startsWith('hp4u-'));
      if (topSeriesHit) {
        const keyMatch = topSeriesHit.id.match(/^hp4u-(.+)$/);
        if (keyMatch?.[1]) {
          extraSeriesEpisodes = await fetchHdPlay4uSeriesEpisodes(keyMatch[1], topSeriesHit.title, 'TV Shows')
            .then((eps) => eps.slice(0, 12))
            .catch(() => []);
        }
      }

      const bbSlice =
        cat === 'biggboss'
          ? bbEpisodes.slice((page - 1) * 18, page * 18)
          : isBiggBossQuery
          ? bbEpisodes.slice((page - 1) * 24, page * 24)
          : wantBiggBossHls
          ? bbEpisodes.slice((page - 1) * 6, page * 6)
          : [];

      const rawCombined = deduplicateCinemaItems(
        [...bbSlice, ...extraSeriesEpisodes, ...(hpSeriesHits.items ?? []), ...worldEntItems, ...dmItems, ...ptDirectItems],
        { dedupeByTitle: false }
      );

      const nonHindiCidRe =
        /\b(karelasyon|my first yaya|owe my love|the lost recipe|tunay na buhay|i-witness|babawiin ko|ang lihim|i can see you|kapuso|gma|roasted|prayer meet|amitabh|ericsson|setool|telugu|mistakes review|veerta awards|promotes|reaction|review|chodu|gali dub|cht ka|dino james|rapper|trailer|partha samthaan|playboy|singham returns|bhoothnath returns|fukrey returns)\b/i;
      const cleanedRaw =
        cat === 'cid'
          ? rawCombined.filter((it) => {
              const txt = `${it.title} ${it.description || ''}`;
              return !nonHindiCidRe.test(txt) && !/एंट्री से भड़क/.test(txt);
            })
          : rawCombined;
      const filtered = userQuery
        ? cleanedRaw.filter((it) => matchesSearchQueryStrict(userQuery, it.title, it.description))
        : cleanedRaw;

      const finalItems = userQuery
        ? [...filtered].sort((a, b) => {
            const diff = scoreSearchTitleRelevance(userQuery, b.title) - scoreSearchTitleRelevance(userQuery, a.title);
            if (diff !== 0) return diff;
            const aHp = a.id.startsWith('hp4u-') ? 1 : 0;
            const bHp = b.id.startsWith('hp4u-') ? 1 : 0;
            return bHp - aHp;
          })
        : spec.titleMustMatch
        ? [
            ...filtered.filter((it) => spec.titleMustMatch!.test(it.title)),
            ...filtered.filter((it) => !spec.titleMustMatch!.test(it.title)),
          ]
        : filtered;

      const payload = {
        items: finalItems,
        page,
        hasMore: finalItems.length > 0 && (cat === 'biggboss' ? page * 18 < bbEpisodes.length || dmItems.length >= 6 : page < 15),
      };
      ytSearchCache.set(cacheKey, { expiresAt: Date.now() + 8 * 60 * 1000, payload });
      scheduleTopShelfStreamPrewarm(finalItems.slice(0, 8));
      res.json({ ...payload, cached: false });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Free-to-Air Global & Indian Live TV Hub (100% Zero-Iframe Direct HLS via IPTV-org Verified Streams)
  app.get('/api/world-tv', async (req: Request, res: Response) => {
    const userQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const cat = typeof req.query.cat === 'string' ? req.query.cat.trim().toLowerCase() : 'all';
    const page = Math.max(1, Math.min(15, Number(req.query.page) || 1));

    const cacheKey = `worldtv:${cat}:${page}:${userQuery.toLowerCase()}`;
    const cached = ytSearchCache.get(cacheKey);
    res.setHeader('Cache-Control', 'public, max-age=300');
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ ...cached.payload, cached: true });
      return;
    }

    try {
      const result = await fetchVerifiedWorldTvItems(cat, userQuery, page, 24);
      const payload = {
        items: result.items,
        page,
        hasMore: result.hasMore,
      };
      ytSearchCache.set(cacheKey, { expiresAt: Date.now() + 10 * 60 * 1000, payload });
      res.json({ ...payload, totalMatches: result.totalMatches, cached: false });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Study & Live Classes Hub (Zero-YouTube Direct HLS + OpenTube Courses: UPSC/SSC, JEE/NEET, Coding & AI, Boards, English)
  app.get('/api/study', async (req: Request, res: Response) => {
    const userQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const cat = typeof req.query.cat === 'string' ? req.query.cat.trim().toLowerCase() : 'all';
    const page = Math.max(1, Math.min(20, Number(req.query.page) || 1));

    const studySpecs: Record<
      string,
      {
        minSec: number;
        dmQueries: string[];
        ptQuery: string;
      }
    > = {
      all: {
        minSec: 180,
        dmQueries: [
          'upsc ias current affairs polity hindi',
          'jee neet physics chemistry lecture hindi',
          'python coding programming tutorial hindi',
          'class 10 12 ncert maths science hindi',
          'spoken english grammar course hindi',
        ],
        ptQuery: 'python coding science physics lecture tutorial',
      },
      live: {
        minSec: 120,
        dmQueries: [
          'upsc current affairs daily analysis hindi',
          'ssc cgl maths reasoning class hindi',
          'jee neet live revision lecture hindi',
          'daily current affairs gk quiz hindi',
        ],
        ptQuery: 'science mathematics programming lecture',
      },
      upsc: {
        minSec: 180,
        dmQueries: [
          'upsc ias current affairs hindi',
          'indian polity history upsc lecture hindi',
          'ssc cgl gk gs reasoning class hindi',
          'upsc geography economy hindi class',
        ],
        ptQuery: 'history geography economics lecture',
      },
      jeeneet: {
        minSec: 240,
        dmQueries: [
          'jee physics mechanics optics lecture hindi',
          'neet biology chemistry class hindi',
          'organic chemistry jee neet one shot',
          'calculus mathematics jee lecture',
        ],
        ptQuery: 'physics chemistry biology lecture',
      },
      coding: {
        minSec: 180,
        dmQueries: [
          'python programming full course hindi',
          'javascript react web development tutorial',
          'data structures algorithms course',
          'machine learning artificial intelligence tutorial',
        ],
        ptQuery: 'python programming web development ai course',
      },
      boards: {
        minSec: 180,
        dmQueries: [
          'class 10 ncert science maths hindi',
          'class 12 physics chemistry board exam hindi',
          'ncert mathematics full chapter hindi',
          'cbse board revision science maths',
        ],
        ptQuery: 'high school mathematics science chemistry',
      },
      english: {
        minSec: 150,
        dmQueries: [
          'spoken english practice daily hindi',
          'english grammar tense course hindi',
          'vedic maths fast calculation tricks hindi',
          'communication skills english speaking',
        ],
        ptQuery: 'english grammar communication skills lesson',
      },
    };

    const spec = studySpecs[cat] ?? studySpecs.all;
    const cacheKey = `study-noyt-v1:${cat}:${page}:${userQuery.toLowerCase()}`;
    const cached = ytSearchCache.get(cacheKey);
    res.setHeader('Cache-Control', 'public, max-age=240');
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ ...cached.payload, cached: true });
      return;
    }

    try {
      const dmQueries = userQuery
        ? [userQuery, `${userQuery} lecture`, `${userQuery} hindi course`]
        : spec.dmQueries;

      const [dmItems, ptDirectItems] = await Promise.all([
        fetchMultiQueryDirectHlsItems(
          dmQueries,
          'Study & Live',
          'OpenFrame Study',
          spec.minSec,
          page,
          24
        ),
        fetchOpenTubeDirectItems(
          userQuery || spec.ptQuery,
          'Study & Live',
          'OpenFrame Study',
          240,
          8
        ),
      ]);

      const finalItems = deduplicateCinemaItems([...dmItems, ...ptDirectItems]);
      const payload = { items: finalItems, page, hasMore: finalItems.length > 0 && page < 15 };
      ytSearchCache.set(cacheKey, { expiresAt: Date.now() + 8 * 60 * 1000, payload });
      res.json({ ...payload, cached: false });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Live News & Music Hub (Zero-YouTube: World Live TV News + Direct HLS Songs + OpenTube)
  const handleNewsAndMusicHub = async (req: Request, res: Response) => {
    const userQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const cat = typeof req.query.cat === 'string' ? req.query.cat.trim().toLowerCase() : 'all';
    const page = Math.max(1, Math.min(20, Number(req.query.page) || 1));

    const normalizedCat = cat === 'news' || cat === 'live' ? 'news' : cat === 'songs' ? 'songs' : 'all';
    const cacheKey = `newsmusic-noyt-v1:${normalizedCat}:${page}:${userQuery.toLowerCase()}`;
    const cached = ytSearchCache.get(cacheKey);
    res.setHeader('Cache-Control', 'public, max-age=240');
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ ...cached.payload, cached: true });
      return;
    }

    try {
      const wantNews = normalizedCat === 'news' || normalizedCat === 'all';
      const wantSongs = normalizedCat === 'songs' || normalizedCat === 'all';

      const [worldNewsRes, dmNewsItems, dmSongItems, ptMusicItems] = await Promise.all([
        wantNews
          ? fetchVerifiedWorldTvItems('news', userQuery, page, normalizedCat === 'news' ? 18 : 10).catch(() => ({ items: [] }))
          : Promise.resolve({ items: [] }),
        wantNews
          ? fetchMultiQueryDirectHlsItems(
              userQuery
                ? [`${userQuery} hindi news`, `${userQuery} breaking news`]
                : ['hindi news bulletin today', 'india breaking news live', 'world news headlines'],
              'Live News',
              'OpenFrame News',
              90,
              page,
              normalizedCat === 'news' ? 14 : 6
            )
          : Promise.resolve([]),
        wantSongs
          ? fetchMultiQueryDirectHlsItems(
              userQuery
                ? [`${userQuery} song`, `${userQuery} official video song`]
                : ['hindi hit bollywood video song', 'arijit singh hindi song', 'pawan singh bhojpuri video song', 'khesari lal new bhojpuri song'],
              'Hindi Songs',
              'OpenFrame Music',
              90,
              page,
              normalizedCat === 'songs' ? 22 : 12
            )
          : Promise.resolve([]),
        wantSongs
          ? fetchOpenTubeDirectItems(userQuery || 'music video song remix', 'Hindi Songs', 'OpenFrame Music', 90, 4)
          : Promise.resolve([]),
      ]);

      const combined = deduplicateCinemaItems([
        ...(worldNewsRes.items ?? []),
        ...dmNewsItems,
        ...dmSongItems,
        ...ptMusicItems,
      ]);

      const payload = { items: combined, page, hasMore: combined.length > 0 && page < 15 };
      ytSearchCache.set(cacheKey, { expiresAt: Date.now() + 8 * 60 * 1000, payload });
      res.json({ ...payload, cached: false });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  };
  app.get('/api/news-and-music', handleNewsAndMusicHub);
  app.get('/api/youtube/all', handleNewsAndMusicHub);

  // Curated OTT Genre Shelves: Strictly Non-YouTube New Movies, Full JioHotstar & Netflix Catalogs, Direct HLS TV & Study
  let ottShelvesInflight: Promise<Record<string, unknown[]>> | null = null;
  async function buildOttShelvesPayload(): Promise<Record<string, unknown[]>> {
    if (ottShelvesInflight) return ottShelvesInflight;
    ottShelvesInflight = (async () => {
    const shelfSpecs = [
      {
        key: 'studyLive',
        category: 'Study & Live' as const,
        channel: 'OpenFrame Study',
        dmMinSec: 180,
        dmQueries: [
          'upsc ias current affairs hindi',
          'jee neet physics chemistry lecture hindi',
          'python coding programming tutorial hindi',
        ],
        ptQuery: 'python coding science physics lecture',
      },
      {
        key: 'tvShows',
        category: 'TV Shows' as const,
        channel: 'OpenFrame TV',
        dmMinSec: 240,
        dmQueries: [
          'kapil sharma show full episode',
          'cid full episode hindi',
          'taarak mehta ka ooltah chashmah',
        ],
        ptQuery: 'indian comedy tv show full episode',
      },
    ];

    const withTimeout = <T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> =>
      new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve(fallback);
          }
        }, ms);
        promise
          .then((val) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(val);
            }
          })
          .catch(() => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(fallback);
            }
          });
      });
    const emptyHp: Awaited<ReturnType<typeof fetchHdPlay4uCatalog>> = { items: [], hasMore: false, pages: 1 };
    const emptyVg: Awaited<ReturnType<typeof fetchVegaMoviesCatalog>> = { items: [], hasMore: false, domain: '' };
    const emptyHub: Awaited<ReturnType<typeof fetchHdHub4uCatalog>> = { items: [], hasMore: false, domain: '', totalCount: 0 };

    try {
      const [
        resolved,
        worldLiveTvRes,
        bbDirectShelf,
        hdAllRes,
        hdAllPage2Res,
        hdOttHitsRes,
        hdHotstarP1Res,
        hdHotstarP2Res,
        hdNetflixP1Res,
        hdNetflixP2Res,
        hdSeriesRes,
        hdSouthRes,
        hdBollywoodRes,
        hdHollyRes,
        hdThrillerRes,
        hdAnimeRes,
        hdRegionalRes,
        hdActionRes,
        hdComedyRes,
        hdHorrorRes,
        vegaLatestRes,
        vegaPage2Res,
        vegaSeriesRes,
        vegaSouthRes,
        vegaBollywoodRes,
        vegaHollyRes,
        vegaThrillerRes,
        vegaAnimeRes,
        vegaHotstarSearch,
        vegaNetflixSearch,
        hdHubLatestRes,
        hdHubPage2Res,
        hdHubHotstarSearch,
        hdHubNetflixSearch,
        thirdPartyWorldRes,
        liveCricketTvItems,
      ] = await Promise.all([
        Promise.all(
          shelfSpecs.map(async (spec) => {
            const [dmItems, ptItems] = await Promise.all([
              withTimeout(
                fetchMultiQueryDirectHlsItems(
                  spec.dmQueries,
                  spec.category,
                  spec.channel,
                  spec.dmMinSec,
                  1,
                  14
                ),
                4800,
                []
              ),
              withTimeout(
                fetchOpenTubeDirectItems(spec.ptQuery, spec.category, spec.channel, 240, 4),
                4200,
                []
              ),
            ]);
            return [
              spec.key,
              deduplicateCinemaItems([...dmItems, ...ptItems]),
            ] as [string, unknown[]];
          })
        ),
        withTimeout(fetchVerifiedWorldTvItems('all', '', 1, 10), 4500, { items: [], totalMatches: 0, hasMore: false } as Awaited<ReturnType<typeof fetchVerifiedWorldTvItems>>),
        withTimeout(
          fetchMultiQueryDirectHlsItems(
            ['bigg boss 18 episode', 'big boss 14 episode', 'bigg boss 13 episode', 'bigg boss salman khan episode'],
            'TV Shows',
            'OpenFrame TV',
            360,
            1,
            10
          ),
          4500,
          []
        ),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'all', page: 1 }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'all', page: 2 }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'ott_hits', page: 1 }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'jiohotstar', page: 1 }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'jiohotstar', page: 2 }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'netflix', page: 1 }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'netflix', page: 2 }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'webseries', page: 1, forcedCategory: 'Series' }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'south', page: 1, forcedCategory: 'Hindi Dub' }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'bollywood', page: 1, forcedCategory: 'Hindi Dub' }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'hollywood', page: 1, forcedCategory: 'Sci-Fi' }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'thriller', page: 1, forcedCategory: 'Hindi Dub' }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'anime', page: 1, forcedCategory: 'Animation' }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'punjabi', page: 1, forcedCategory: 'Hindi Dub' }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'action', page: 1 }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'comedy', page: 1 }), 4500, emptyHp),
        withTimeout(fetchHdPlay4uCatalog({ cat: 'horror', page: 1 }), 4500, emptyHp),
        withTimeout(fetchVegaMoviesCatalog({ cat: 'all', page: 1 }), 4800, emptyVg),
        withTimeout(fetchVegaMoviesCatalog({ cat: 'all', page: 2 }), 4800, emptyVg),
        withTimeout(fetchVegaMoviesCatalog({ cat: 'webseries', page: 1, forcedCategory: 'Series' }), 4800, emptyVg),
        withTimeout(fetchVegaMoviesCatalog({ cat: 'south', page: 1, forcedCategory: 'Hindi Dub' }), 4800, emptyVg),
        withTimeout(fetchVegaMoviesCatalog({ cat: 'bollywood', page: 1, forcedCategory: 'Hindi Dub' }), 4800, emptyVg),
        withTimeout(fetchVegaMoviesCatalog({ cat: 'hollywood', page: 1, forcedCategory: 'Sci-Fi' }), 4800, emptyVg),
        withTimeout(fetchVegaMoviesCatalog({ cat: 'thriller', page: 1, forcedCategory: 'Hindi Dub' }), 4800, emptyVg),
        withTimeout(fetchVegaMoviesCatalog({ cat: 'anime', page: 1, forcedCategory: 'Animation' }), 4800, emptyVg),
        withTimeout(fetchVegaMoviesCatalog({ q: 'hotstar', page: 1 }), 4800, emptyVg),
        withTimeout(fetchVegaMoviesCatalog({ q: 'netflix', page: 1 }), 4800, emptyVg),
        withTimeout(fetchHdHub4uCatalog({ cat: 'all', page: 1 }), 4800, emptyHub),
        withTimeout(fetchHdHub4uCatalog({ cat: 'all', page: 2 }), 4800, emptyHub),
        withTimeout(fetchHdHub4uCatalog({ q: 'hotstar', page: 1 }), 4800, emptyHub),
        withTimeout(fetchHdHub4uCatalog({ q: 'netflix', page: 1 }), 4800, emptyHub),
        withTimeout(fetchThirdPartyWorldCinemaCatalog({ page: 1, limit: 36, sortBy: 'date_added' }), 4800, { items: [], hasMore: false, totalCount: 0 }),
        withTimeout(fetchVerifiedLiveCricketTvItems(), 4200, []),
      ]);

      const payload: Record<string, unknown[]> = Object.fromEntries(resolved);
      if (bbDirectShelf.length > 0 && Array.isArray(payload.tvShows)) {
        payload.tvShows = deduplicateCinemaItems([
          ...bbDirectShelf,
          ...(payload.tvShows as Array<{
            id: string;
            title: string;
            posterUrl?: string;
            servers: Array<{ embedUrl: string; sourceUrl: string }>;
            category: string;
          }>),
        ]);
      }

      const vegaItems = deduplicateCinemaItems([
        ...(vegaLatestRes.items ?? []),
        ...(vegaPage2Res.items ?? []),
      ]);
      const hdHubItems = deduplicateCinemaItems([
        ...(hdHubLatestRes.items ?? []),
        ...(hdHubPage2Res.items ?? []),
      ]);
      const hdAllCombined = deduplicateCinemaItems([
        ...(hdAllRes.items ?? []),
        ...(hdAllPage2Res.items ?? []),
      ]);
      const sharedNewTrending = sharedState.sharedCatalog
        .filter((it) => isStrictNewTrendingMovie(it))
        .slice(0, 60)
        .map(rewriteItemForActiveDomains);

      const [ffShelfRes, rfShelfRes, n27ShelfRes, wtvShelfRes, cmTopRes] = await Promise.all([
        withTimeout(fetchFilmyFlyCatalog({ cat: 'all', page: 1 }), 4500, {
          items: [],
          hasMore: false,
          domain: '',
          totalCount: 0,
        }).catch(() => ({ items: [] as SharedVideoRecord[], hasMore: false, domain: '', totalCount: 0 })),
        withTimeout(fetchRedFlixCatalog({ page: 1, limit: 18 }), 4500, {
          items: [],
          hasMore: false,
          totalCount: 0,
        }).catch(() => ({ items: [] as SharedVideoRecord[], hasMore: false, totalCount: 0 })),
        withTimeout(fetchNet27Catalog({ lang: 'hi', page: 1 }), 4500, {
          items: [],
          hasMore: false,
          totalCount: 0,
        }).catch(() => ({ items: [] as SharedVideoRecord[], hasMore: false, totalCount: 0 })),
        withTimeout(fetchWatchTvCatalog({ page: 1 }), 4500, {
          items: [],
          hasMore: false,
          totalCount: 0,
        }).catch(() => ({ items: [] as SharedVideoRecord[], hasMore: false, totalCount: 0 })),
        withTimeout(
          safeExternalFetch('https://v3-cinemeta.strem.io/catalog/movie/top.json', {
            headers: { 'User-Agent': DM_UA, Accept: 'application/json' },
            signal: AbortSignal.timeout(4000),
          })
            .then((r) => (r.ok ? r.json() : { metas: [] }))
            .then((d: { metas?: Array<{ imdb_id?: string; id?: string; name?: string; year?: string | number; releaseInfo?: string; poster?: string; background?: string; description?: string; imdbRating?: string }> }) =>
              (Array.isArray(d.metas) ? d.metas : [])
                .filter((m) => m && (m.imdb_id || m.id) && m.name && !BLOCKED_ADULT_RE.test(m.name))
                .slice(0, 24)
                .map((m) => {
                  const imdbId = String(m.imdb_id || m.id || '').toLowerCase();
                  const yr = String(m.year || m.releaseInfo || '').match(/\b(202[4-7])\b/)?.[1] || '2026';
                  return {
                    id: `cm-${imdbId}`,
                    imdbId: /^tt\d{6,10}$/.test(imdbId) ? imdbId : undefined,
                    title: String(m.name).trim(),
                    year: yr,
                    category: 'Hindi Dub',
                    duration: 'HD Movie',
                    channel: 'CinePulse Trending',
                    description: (m.description || '').trim() || `${String(m.name).trim()} — Verified multi-server HD stream.`,
                    rating: m.imdbRating || undefined,
                    posterUrl: typeof m.poster === 'string' && /^https?:\/\//i.test(m.poster) ? m.poster : undefined,
                    backdropUrl: typeof m.background === 'string' && /^https?:\/\//i.test(m.background) ? m.background : undefined,
                    fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
                    addedAt: new Date().toISOString().slice(0, 10),
                    published: true,
                    servers: /^tt\d{6,10}$/.test(imdbId) ? buildThirdPartyStreamingMirrors(imdbId, false) : [],
                    downloads: [],
                  } as SharedVideoRecord;
                })
                .filter((it) => it.servers.length > 0)
            )
            .catch(() => [] as SharedVideoRecord[]),
          4200,
          [] as SharedVideoRecord[]
        ),
      ]);
      const ffItems = deduplicateCinemaItems([
        ...(ffShelfRes.items ?? []),
        ...getBundledFilmyFlyFallbackEntries().map((e) => e.item),
      ]).slice(0, 60);
      const rfItems = rfShelfRes.items ?? [];
      const n27Items = n27ShelfRes.items ?? [];
      const wtvItems = wtvShelfRes.items ?? [];
      const cmTrendingItems = cmTopRes ?? [];

      payload.vegaLatest = vegaItems;
      payload.filmyFlyLatest = ffItems;
      payload.redflixLatest = rfItems;
      payload.net27Latest = n27Items;
      payload.watchtvLatest = wtvItems;
      payload.hdhubLatest = hdHubItems;
      payload.thirdPartyWorld = deduplicateCinemaItems([
        ...cmTrendingItems,
        ...(thirdPartyWorldRes.items ?? []),
      ]);
      payload.trendingLatest = deduplicateCinemaItems([
        ...ffItems.slice(0, 24),
        ...cmTrendingItems.slice(0, 20),
        ...rfItems.slice(0, 16),
        ...n27Items.slice(0, 16),
        ...wtvItems.slice(0, 16),
        ...hdHubItems,
        ...vegaItems,
        ...sharedNewTrending,
        ...hdAllCombined,
        ...(thirdPartyWorldRes.items ?? []),
      ])
        .filter((it) => isStrictNewTrendingMovie(it))
        .sort((a, b) => {
          const ya = Number((`${a.year ?? ''} ${a.title}`.match(/\b(202[5-7])\b/) ?? [])[1] ?? '2025');
          const yb = Number((`${b.year ?? ''} ${b.title}`.match(/\b(202[5-7])\b/) ?? [])[1] ?? '2025');
          if (yb !== ya) return yb - ya;
          const da = String((a as { addedAt?: string }).addedAt ?? '');
          const db = String((b as { addedAt?: string }).addedAt ?? '');
          return db.localeCompare(da);
        })
        .slice(0, 90);

      const hotstarShared = sharedState.sharedCatalog
        .filter((it) => /hotstar|jio\s*cinema/i.test(`${it.title} ${it.channel} ${it.description}`))
        .slice(0, 20)
        .map(rewriteItemForActiveDomains);
      payload.hotstarMix = deduplicateCinemaItems([
        ...(hdHotstarP1Res.items ?? []),
        ...(hdHotstarP2Res.items ?? []),
        ...(vegaHotstarSearch.items ?? []),
        ...(hdHubHotstarSearch.items ?? []),
        ...(hdOttHitsRes.items ?? []),
        ...hotstarShared,
      ]).slice(0, 60);

      const netflixShared = sharedState.sharedCatalog
        .filter((it) => /netflix/i.test(`${it.title} ${it.channel} ${it.description}`))
        .slice(0, 20)
        .map(rewriteItemForActiveDomains);
      payload.netflixOriginals = deduplicateCinemaItems([
        ...(hdNetflixP1Res.items ?? []),
        ...(hdNetflixP2Res.items ?? []),
        ...(vegaNetflixSearch.items ?? []),
        ...(hdHubNetflixSearch.items ?? []),
        ...(hdSeriesRes.items ?? []).slice(0, 16),
        ...netflixShared,
      ]).slice(0, 60);

      payload.actionHits = deduplicateCinemaItems(hdActionRes.items ?? []);
      payload.comedyRomance = deduplicateCinemaItems(hdComedyRes.items ?? []);
      payload.horrorMystery = deduplicateCinemaItems(hdHorrorRes.items ?? []);
      payload.cricketLiveTv = liveCricketTvItems;
      payload.hdCinema = deduplicateCinemaItems([
        ...hdAllCombined,
        ...hdHubItems.slice(0, 16),
        ...vegaItems.slice(0, 16),
        ...(hdSouthRes.items ?? []).slice(0, 12),
        ...(hdBollywoodRes.items ?? []).slice(0, 12),
      ]);
      payload.webSeries = deduplicateCinemaItems([
        ...(hdSeriesRes.items ?? []),
        ...(vegaSeriesRes.items ?? []),
        ...vegaItems.filter((it) => it.category === 'Series'),
      ]);
      payload.southHindi = deduplicateCinemaItems([
        ...(hdSouthRes.items ?? []),
        ...(vegaSouthRes.items ?? []),
      ]);
      payload.bollywoodHits = deduplicateCinemaItems([
        ...(hdBollywoodRes.items ?? []),
        ...(vegaBollywoodRes.items ?? []),
      ]);
      payload.hollywoodSciFi = deduplicateCinemaItems([
        ...(hdHollyRes.items ?? []),
        ...(vegaHollyRes.items ?? []),
      ]);
      payload.crimeThriller = deduplicateCinemaItems([
        ...(hdThrillerRes.items ?? []),
        ...(vegaThrillerRes.items ?? []),
      ]);
      payload.animeFamily = deduplicateCinemaItems([
        ...(hdAnimeRes.items ?? []),
        ...(vegaAnimeRes.items ?? []),
      ]);
      payload.bhojpuriMovies = deduplicateCinemaItems([
        ...(hdRegionalRes.items ?? []),
      ]);

      const ottShows = (hdOttHitsRes.items ?? []).filter((it) => it.category === 'Series');
      if (ottShows.length > 0 && Array.isArray(payload.tvShows)) {
        payload.tvShows = deduplicateCinemaItems([
          ...ottShows.slice(0, 6),
          ...(payload.tvShows as Array<{
            id: string;
            title: string;
            posterUrl?: string;
            servers: Array<{ embedUrl: string; sourceUrl: string }>;
            category: string;
          }>),
        ]);
      }

      payload.worldLiveTv = worldLiveTvRes.items;
      const cinemaShelfKeys = [
        'trendingLatest',
        'vegaLatest',
        'hdhubLatest',
        'hotstarMix',
        'netflixOriginals',
        'actionHits',
        'comedyRomance',
        'horrorMystery',
        'hdCinema',
        'webSeries',
        'southHindi',
        'bollywoodHits',
        'hollywoodSciFi',
        'crimeThriller',
        'animeFamily',
        'bhojpuriMovies',
      ];
      for (const sk of cinemaShelfKeys) {
        if (Array.isArray(payload[sk])) {
          payload[sk] = (payload[sk] as Array<{ id: string; title?: string; category?: string; description?: string; channel?: string }>).filter((it) =>
            isHindiCinemaVideo(it)
          );
        }
      }
      ottShelvesCache.set('ott:shelves:v21', { expiresAt: Date.now() + 3 * 60 * 1000, payload });
      scheduleTopShelfStreamPrewarm([
        ...(payload.trendingLatest ?? []).slice(0, 6),
        ...(payload.filmyFlyLatest ?? []).slice(0, 2),
        ...(payload.vegaLatest ?? []).slice(0, 2),
      ]);
      return payload;
    } finally {
      ottShelvesInflight = null;
    }
    })();
    return ottShelvesInflight;
  }

  app.get('/api/ott-shelves', async (_req: Request, res: Response) => {
    const cacheKey = 'ott:shelves:v21';
    const cached = ottShelvesCache.get(cacheKey);
    res.setHeader('Cache-Control', 'public, max-age=180');
    if (cached) {
      res.json({ ...cached.payload, cached: true });
      if (cached.expiresAt <= Date.now()) {
        void buildOttShelvesPayload().catch(() => {});
      }
      return;
    }
    try {
      const payload = await buildOttShelvesPayload();
      res.json({ ...payload, cached: false });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // ---------------------------------------------------------------------------
  // MultiMovies (m1.multimovies.bar) & VyseTV-ecosystem Cinemeta Integrations
  // ---------------------------------------------------------------------------
  const MULTIMOVIES_ORIGIN = 'https://m1.multimovies.bar';
  const multiMoviesCatalogCache = new Map<string, { expiresAt: number; items: Record<string, unknown>[] }>();
  const multiMoviesEmbedCache = new Map<
    string,
    {
      expiresAt: number;
      data: { imdbId?: string; tmdbId?: string; servers: ResolvedStreamServer[]; posterUrl?: string; backdropUrl?: string } | null;
    }
  >();

  async function extractMultiMoviesEmbeds(
    moviePath: string,
    labelHint = ''
  ): Promise<{ imdbId?: string; tmdbId?: string; servers: ResolvedStreamServer[]; posterUrl?: string; backdropUrl?: string } | null> {
    const cleanPath = moviePath.startsWith('/') ? moviePath : `/${moviePath}`;
    if (!/^\/(?:movie|series|tv)\/[a-z0-9-]+/i.test(cleanPath)) return null;
    const cached = multiMoviesEmbedCache.get(cleanPath);
    if (cached && cached.expiresAt > Date.now()) return cached.data;

    try {
      const pageRes = await safeExternalFetch(`${MULTIMOVIES_ORIGIN}${cleanPath}`, {
        headers: {
          'User-Agent': DM_UA,
          Accept: 'text/html,application/xhtml+xml',
          Referer: `${MULTIMOVIES_ORIGIN}/`,
        },
        signal: AbortSignal.timeout(5500),
      });
      if (!pageRes.ok) {
        multiMoviesEmbedCache.set(cleanPath, { expiresAt: Date.now() + 2 * 60 * 1000, data: null });
        return null;
      }
      const html = (await pageRes.text()).slice(0, 300000);
      const imdbId = html.match(/\b(tt\d{6,10})\b/i)?.[1]?.toLowerCase();
      const tmdbId =
        html.match(/embed\.vidrift\.net\/embed\/(?:movie|tv)\/(\d{2,10})/i)?.[1] ||
        html.match(/tmdb\/(?:movie|tv)\?id=(\d{2,10})/i)?.[1];
      const posterUrl = html.match(/https:\/\/image\.tmdb\.org\/t\/p\/w(?:342|500)\/[A-Za-z0-9_-]+\.jpg/i)?.[0];
      const backdropUrl = html.match(/https:\/\/image\.tmdb\.org\/t\/p\/w(?:780|1280)\/[A-Za-z0-9_-]+\.jpg/i)?.[0];

      const rawMatches = Array.from(
        html.matchAll(
          /https:\/\/(?:embed\.vidrift\.net|streams\.theneozen\.com|arrowtv\.[a-z]+|hnembed\.cc|vidprime\.top|vidsrc\.(?:to|sh|me)|autoembed\.me)\/[^"'\\\s<>)]+/gi
        )
      ).map((m) => m[0].replace(/&amp;/g, '&').replace(/[),;]+$/, ''));

      const seen = new Set<string>();
      const servers: ResolvedStreamServer[] = [];
      for (const rawEmbed of rawMatches) {
        if (seen.has(rawEmbed)) continue;
        // Skip clearly broken/403 hosts
        if (/rozgarlelo\.modiplay\.xyz|vidfast\.vc|nontongo\.win|vidlink\.pro/i.test(rawEmbed)) continue;
        seen.add(rawEmbed);
        let host = 'mirror-hd';
        try {
          host = new URL(rawEmbed).hostname.toLowerCase();
        } catch {
          continue;
        }
        const shortName = host.includes('vidrift')
          ? 'VidRift'
          : host.includes('theneozen')
          ? 'NeoZen'
          : host.includes('arrowtv')
          ? 'ArrowTV'
          : host.includes('hnembed')
          ? 'HNEmbed'
          : host.includes('vidprime')
          ? 'VidPrime'
          : 'Mirror';
        servers.push({
          id: `srv-mm-${shortName.toLowerCase()}-${servers.length + 1}-${crypto.createHash('md5').update(rawEmbed).digest('hex').slice(0, 6)}`,
          label: `${shortName} · Verified HD${labelHint ? ` (${labelHint})` : ''}`,
          embedUrl: rawEmbed,
          sourceUrl: `${MULTIMOVIES_ORIGIN}${cleanPath}`,
          sourceHost: host,
          kind: 'iframe',
          quality: '1080p',
        });
      }
      servers.sort((a, b) => {
        const rank = (u: string) => {
          const l = u.toLowerCase();
          if (l.includes('embed.vidrift.net')) return 99;
          if (l.includes('streams.theneozen.com')) return 99;
          if (l.includes('arrowtv.')) return 2;
          if (l.includes('vidprime.top')) return 3;
          if (l.includes('vidsrc.to')) return 4;
          if (l.includes('hnembed.cc')) return 5;
          return 6;
        };
        return rank(a.embedUrl) - rank(b.embedUrl);
      });
      const data = { imdbId, tmdbId, servers: servers.slice(0, 6), posterUrl, backdropUrl };
      multiMoviesEmbedCache.set(cleanPath, { expiresAt: Date.now() + 25 * 60 * 1000, data });
      return data;
    } catch {
      multiMoviesEmbedCache.set(cleanPath, { expiresAt: Date.now() + 2 * 60 * 1000, data: null });
      return null;
    }
  }

  async function resolveMultiMoviesEmbedsForTitle(opts: {
    title: string;
    year?: string;
    imdbId?: string;
    isSeries?: boolean;
  }): Promise<{ imdbId?: string; tmdbId?: string; servers: ResolvedStreamServer[] } | null> {
    const clean = normalizeMovieSearchTitle(opts.title).trim();
    if (!clean || clean.length < 2) return null;
    try {
      const searchRes = await safeExternalFetch(
        `${MULTIMOVIES_ORIGIN}/api/search?q=${encodeURIComponent(clean)}`,
        {
          headers: { 'User-Agent': DM_UA, Accept: 'application/json', Referer: `${MULTIMOVIES_ORIGIN}/` },
          signal: AbortSignal.timeout(4500),
        }
      );
      if (!searchRes.ok) return null;
      const json = (await searchRes.json().catch(() => ({}))) as {
        movies?: Array<{ id?: number; title?: string; type?: string; year?: number | string; url?: string }>;
      };
      const candidates = Array.isArray(json.movies) ? json.movies : [];
      const exactHit = candidates.find((c) => {
        if (!c?.url || !c?.title) return false;
        if (opts.isSeries && c.type === 'movie') return false;
        return isSameMovieIdentity(c.title, opts.title, {
          targetYear: opts.year,
          candidateYear: c.year,
          targetImdbId: opts.imdbId,
        });
      });
      if (!exactHit?.url) {
        const slug = clean
          .toLowerCase()
          .replace(/[^a-z0-9\s-]/g, '')
          .replace(/\s+/g, '-')
          .replace(/-+/g, '-')
          .replace(/^-|-$/g, '');
        if (!slug) return null;
        const directSlugPath = `${opts.isSeries ? '/series/' : '/movie/'}${slug}`;
        const directExtracted = await extractMultiMoviesEmbeds(directSlugPath);
        if (!directExtracted || directExtracted.servers.length === 0) return null;
        if (opts.imdbId && directExtracted.imdbId && directExtracted.imdbId !== opts.imdbId.toLowerCase()) {
          return null;
        }
        return directExtracted;
      }
      const extracted = await extractMultiMoviesEmbeds(exactHit.url);
      if (!extracted) return null;
      if (opts.imdbId && extracted.imdbId && extracted.imdbId !== opts.imdbId.toLowerCase()) {
        return null;
      }
      return extracted;
    } catch {
      return null;
    }
  }

  async function fetchMultiMoviesCatalogItems(opts: {
    page?: number;
    type?: 'movie' | 'tv' | 'all';
    q?: string;
    limit?: number;
  }): Promise<{ items: Record<string, unknown>[]; hasMore: boolean }> {
    const page = Math.max(1, Math.floor(opts.page ?? 1));
    const type = opts.type ?? 'all';
    const q = (opts.q ?? '').trim();
    const limit = Math.min(48, Math.max(6, Math.floor(opts.limit ?? 24)));
    const cacheKey = `${type}|${q.toLowerCase()}|${page}|${limit}`;
    const cached = multiMoviesCatalogCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { items: cached.items, hasMore: cached.items.length >= limit };
    }

    try {
      let rawEntries: Array<{
        id?: number;
        type?: string;
        slug?: string;
        url?: string;
        title?: string;
        year?: number | string;
        rating?: number | string;
        quality?: string;
        kind?: string;
        poster?: string;
        backdrop?: string;
      }> = [];

      if (q) {
        const res = await safeExternalFetch(
          `${MULTIMOVIES_ORIGIN}/api/search?q=${encodeURIComponent(q)}`,
          {
            headers: { 'User-Agent': DM_UA, Accept: 'application/json', Referer: `${MULTIMOVIES_ORIGIN}/` },
            signal: AbortSignal.timeout(5500),
          }
        );
        if (res.ok) {
          const json = (await res.json().catch(() => ({}))) as { movies?: typeof rawEntries };
          rawEntries = Array.isArray(json.movies) ? json.movies : [];
        }
      } else {
        const qs = new URLSearchParams({ page: String(page), limit: String(limit) });
        if (type === 'movie' || type === 'tv') qs.set('type', type);
        const res = await safeExternalFetch(`${MULTIMOVIES_ORIGIN}/api/catalog?${qs.toString()}`, {
          headers: { 'User-Agent': DM_UA, Accept: 'application/json', Referer: `${MULTIMOVIES_ORIGIN}/` },
          signal: AbortSignal.timeout(6000),
        });
        if (res.ok) {
          const json = (await res.json().catch(() => ({}))) as { items?: typeof rawEntries };
          rawEntries = Array.isArray(json.items) ? json.items : [];
        }
      }

      const items = rawEntries
        .filter((e) => e && e.id && e.title && e.url && !BLOCKED_ADULT_RE.test(e.title))
        .map((e) => {
          const isSeries = e.type === 'tv' || e.kind === 'Series' || /^\/(?:series|tv)\//i.test(e.url || '');
          const cleanPoster =
            typeof e.poster === 'string' && /^https?:\/\//i.test(e.poster)
              ? e.poster.replace('/t/p/w185/', '/t/p/w342/')
              : undefined;
          const cleanBackdrop =
            typeof e.backdrop === 'string' && /^https?:\/\//i.test(e.backdrop) ? e.backdrop : undefined;
          const ratingNum = Number(e.rating);
          return {
            id: `mm-${e.id}`,
            title: String(e.title).trim(),
            year: e.year ? String(e.year) : '2026',
            category: isSeries ? 'Series' : 'Hindi Dub',
            duration: isSeries ? 'Full Series' : e.quality || '1080p HD',
            channel: 'CinePulse Cinema',
            description: `${String(e.title).trim()} (${e.year || '2026'}) — Verified HD stream with automatic backup mirrors.`,
            rating: Number.isFinite(ratingNum) && ratingNum > 0 ? ratingNum.toFixed(1) : undefined,
            posterUrl: cleanPoster,
            backdropUrl: cleanBackdrop,
            published: true,
            servers: [
              {
                id: `srv-mm-src-${e.id}`,
                label: 'Verified HD · Auto Mirror',
                embedUrl: `/api/multimovies/resolve?path=${encodeURIComponent(e.url!)}&title=${encodeURIComponent(String(e.title))}&redirect=1`,
                sourceUrl: `${MULTIMOVIES_ORIGIN}${e.url!.startsWith('/') ? e.url! : `/${e.url!}`}`,
                sourceHost: 'm1.multimovies.bar',
                kind: 'iframe',
                quality: e.quality || '1080p',
              },
            ],
          };
        });

      const deduped = deduplicateCinemaItems(items as Array<{ id: string; title?: string; posterUrl?: string; backdropUrl?: string; year?: string; description?: string; rating?: string; servers?: Array<{ id?: string; label?: string; embedUrl?: string; sourceUrl?: string; kind?: string; quality?: string }> }>);
      multiMoviesCatalogCache.set(cacheKey, { expiresAt: Date.now() + 8 * 60 * 1000, items: deduped });
      return { items: deduped, hasMore: rawEntries.length >= limit };
    } catch {
      return { items: [], hasMore: false };
    }
  }

  app.get('/api/multimovies/catalog', async (req: Request, res: Response) => {
    const page = Number(req.query.page) || 1;
    const rawType = typeof req.query.type === 'string' ? req.query.type.trim().toLowerCase() : 'all';
    const type: 'movie' | 'tv' | 'all' = rawType === 'movie' ? 'movie' : rawType === 'tv' || rawType === 'series' ? 'tv' : 'all';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const result = await fetchMultiMoviesCatalogItems({ page, type, q, limit: 24 });
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ ok: true, source: 'multimovies', items: result.items, page, hasMore: result.hasMore });
  });

  app.get('/api/multimovies/resolve', async (req: Request, res: Response) => {
    const rawPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    if (!rawPath || !/^\/?(?:movie|series|tv)\/[a-z0-9-]+/i.test(rawPath)) {
      res.status(400).json({ ok: false, error: 'Invalid movie path.' });
      return;
    }
    const extracted = await extractMultiMoviesEmbeds(rawPath);
    if (!extracted || extracted.servers.length === 0) {
      res.status(404).json({ ok: false, error: 'No playable embeds found for this title.' });
      return;
    }
    if (req.query.redirect === '1') {
      res.redirect(302, extracted.servers[0].embedUrl);
      return;
    }
    res.json({ ok: true, ...extracted });
  });

  // Open VyseTV / Stremio Cinemeta Catalog Endpoint (verified IMDb IDs + metadata)
  const cinemetaCache = new Map<string, { expiresAt: number; items: Record<string, unknown>[] }>();
  app.get('/api/cinemeta/catalog', async (req: Request, res: Response) => {
    const rawType = typeof req.query.type === 'string' && req.query.type.toLowerCase() === 'series' ? 'series' : 'movie';
    const genre = typeof req.query.genre === 'string' ? req.query.genre.trim().slice(0, 40) : '';
    const skip = Math.max(0, Math.floor(Number(req.query.skip) || 0));
    const cacheKey = `${rawType}|${genre}|${skip}`;
    const cached = cinemetaCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ ok: true, items: cached.items, cached: true });
      return;
    }
    try {
      const pathPart = genre
        ? `catalog/${rawType}/top/genre=${encodeURIComponent(genre)}${skip > 0 ? `&skip=${skip}` : ''}.json`
        : `catalog/${rawType}/top${skip > 0 ? `/skip=${skip}` : ''}.json`;
      const cmRes = await safeExternalFetch(`https://v3-cinemeta.strem.io/${pathPart}`, {
        headers: { 'User-Agent': DM_UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(6000),
      });
      if (!cmRes.ok) {
        res.status(502).json({ ok: false, items: [] });
        return;
      }
      const data = (await cmRes.json().catch(() => ({}))) as {
        metas?: Array<{
          imdb_id?: string;
          id?: string;
          name?: string;
          year?: string | number;
          releaseInfo?: string;
          poster?: string;
          background?: string;
          description?: string;
          imdbRating?: string;
          genres?: string[];
          cast?: string[];
        }>;
      };
      const metas = Array.isArray(data.metas) ? data.metas : [];
      const items = metas
        .filter((m) => m && (m.imdb_id || m.id) && m.name && !BLOCKED_ADULT_RE.test(m.name))
        .slice(0, 30)
        .map((m) => {
          const imdbId = String(m.imdb_id || m.id || '').toLowerCase();
          const yrMatch = String(m.year || m.releaseInfo || '').match(/\b(19\d{2}|20\d{2})\b/)?.[1];
          return {
            id: `cm-${imdbId}`,
            imdbId: /^tt\d{6,10}$/.test(imdbId) ? imdbId : undefined,
            title: String(m.name).trim(),
            year: yrMatch || '2026',
            category: rawType === 'series' ? 'Series' : 'Hindi Dub',
            duration: rawType === 'series' ? 'Full Series' : 'HD Movie',
            channel: 'CinePulse Verified',
            description: (m.description || '').trim() || `${String(m.name).trim()} — Stream with verified multi-mirror playback.`,
            rating: m.imdbRating || undefined,
            posterUrl: typeof m.poster === 'string' && /^https?:\/\//i.test(m.poster) ? m.poster : undefined,
            backdropUrl: typeof m.background === 'string' && /^https?:\/\//i.test(m.background) ? m.background : undefined,
            cast: Array.isArray(m.cast) ? m.cast.slice(0, 6).join(', ') : undefined,
            published: true,
            servers: /^tt\d{6,10}$/.test(imdbId) ? buildThirdPartyStreamingMirrors(imdbId, rawType === 'series').filter((s) => !/vidfast\.vc/i.test(s.embedUrl)) : [],
          };
        })
        .filter((it) => it.servers.length > 0);
      cinemetaCache.set(cacheKey, { expiresAt: Date.now() + 15 * 60 * 1000, items });
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json({ ok: true, source: 'cinemeta', items });
    } catch {
      res.status(502).json({ ok: false, items: [] });
    }
  });

  // YouTube-Style Category & Similarity Related Content API
  app.get('/api/related', async (req: Request, res: Response) => {
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : 'Hindi Dub';
    const rawTitle = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    const excludeId = typeof req.query.excludeId === 'string' ? req.query.excludeId.trim() : '';

    const keywords = extractRelatedKeywords(rawTitle);
    const catLower = category.toLowerCase();
    const isSong = catLower.includes('song');
    const isBhojpuri = catLower.includes('bhojpuri') || /pawan|khesari|bhojpuri|shilpi|nirahua/i.test(rawTitle);
    const isCricket = catLower.includes('cricket');
    const isNews = catLower === 'live news';
    const isTvShow =
      catLower === 'tv shows' ||
      /bigg?\s*boss|kapil\s*sharma|\bcid\b|crime\s*patrol|taarak\s*mehta|khatron/i.test(rawTitle);
    const isStudy = catLower.includes('study');
    const isSeries = catLower === 'series';
    const isAnime = catLower === 'animation';

    let searchQuery = '';
    let minSec = 40 * 60;
    let liveOnly = false;
    let outCategory = category || 'Hindi Dub';
    let outChannel = 'OpenFrame Cinema';

    if (isStudy) {
      minSec = 300;
      outCategory = 'Study & Live';
      outChannel = 'OpenFrame Study';
      searchQuery = keywords
        ? `${keywords} Study Live Class Lecture Hindi`
        : 'UPSC JEE Coding Live Study Class Hindi';
    } else if (isSong) {
      minSec = 90;
      outCategory = isBhojpuri ? 'Bhojpuri Songs' : 'Hindi Songs';
      outChannel = 'OpenFrame Music';
      searchQuery = keywords
        ? `${keywords} ${isBhojpuri ? 'Bhojpuri Hit Song' : 'Hindi Video Song'}`
        : isBhojpuri
        ? 'Bhojpuri Superhit New Video Song'
        : 'Bollywood Hindi Hit Video Songs';
    } else if (isCricket) {
      liveOnly = false;
      minSec = 180;
      outCategory = category === 'Cricket News' ? 'Cricket News' : 'Live Cricket';
      outChannel = 'OpenFrame Sports';
      searchQuery = keywords ? `${keywords} cricket match highlights` : 'india cricket match highlights today';
    } else if (isNews) {
      liveOnly = true;
      minSec = 0;
      outCategory = 'Live News';
      outChannel = 'OpenFrame News';
      searchQuery = 'hindi breaking news live tv 24x7';
    } else if (isTvShow) {
      minSec = 15 * 60;
      outCategory = 'TV Shows';
      outChannel = 'OpenFrame TV';
      searchQuery = keywords
        ? `${keywords} Full Episode Hindi TV Show`
        : 'Bigg Boss Kapil Sharma Show CID Full Episode';
    } else if (isSeries) {
      minSec = 20 * 60;
      outCategory = 'Series';
      outChannel = 'OpenFrame Series';
      searchQuery = keywords ? `${keywords} Hindi Web Series Full Episodes` : 'Hindi Thriller Web Series Full Episodes';
    } else if (isAnime) {
      minSec = 25 * 60;
      outCategory = 'Animation';
      outChannel = 'OpenFrame Anime';
      searchQuery = keywords ? `${keywords} Hindi Dubbed Anime Movie` : 'Hindi Dubbed Anime Full Movie';
    } else {
      minSec = 40 * 60;
      outCategory = category === 'Sci-Fi' ? 'Sci-Fi' : 'Hindi Dub';
      searchQuery = keywords
        ? `${keywords} ${category === 'Sci-Fi' ? 'Sci Fi Hindi Dubbed Full Movie' : 'Hindi Dubbed Full Movie'}`
        : 'Superhit Hindi Dubbed Full Movie Official';
    }

    const excludeTitleKey = getCanonicalMovieTitleKey(rawTitle);
    const notCurrentItem = (i: { id?: string; title?: string; imdbId?: string }) => {
      if (!i || !i.id || i.id === excludeId) return false;
      if (rawTitle && i.title) {
        const itemKey = getCanonicalMovieTitleKey(i.title);
        if (excludeTitleKey && itemKey && itemKey === excludeTitleKey) return false;
        if (isSameMovieIdentity(i.title, rawTitle)) return false;
      }
      return true;
    };

    const cacheKey = `related4:${outCategory}:${keywords.toLowerCase()}`;
    const cached = ytSearchCache.get(cacheKey);
    res.setHeader('Cache-Control', 'public, max-age=300');
    if (cached && cached.expiresAt > Date.now()) {
      const filtered = deduplicateCinemaItems(
        (cached.payload.items as Array<{ id: string; title?: string; imdbId?: string }>).filter(notCurrentItem)
      );
      res.json({ items: filtered.slice(0, 18), cached: true });
      return;
    }

    const isCinemaOrSeries = !isSong && !isCricket && !isNews && !isTvShow && !isStudy;
    if (isCinemaOrSeries) {
      try {
        const catSlug = isSeries ? 'webseries' : isAnime ? 'anime' : category === 'Sci-Fi' ? 'hollywood' : 'all';
        const [mmCat, hdByQuery, hubByQuery, vegaByQuery, hdCat, hubCat, vegaCat] = await Promise.all([
          fetchMultiMoviesCatalogItems({
            page: 1,
            type: isSeries ? 'tv' : 'movie',
            q: keywords || '',
            limit: 16,
          }).catch(() => ({ items: [], hasMore: false })),
          keywords
            ? fetchHdPlay4uCatalog({ q: keywords, page: 1 }).catch(() => ({ items: [], hasMore: false, pages: 1 }))
            : Promise.resolve({ items: [], hasMore: false, pages: 1 }),
          keywords
            ? fetchHdHub4uCatalog({ q: keywords, page: 1 }).catch(() => ({ items: [], hasMore: false, domain: '', totalCount: 0 }))
            : Promise.resolve({ items: [], hasMore: false, domain: '', totalCount: 0 }),
          keywords
            ? fetchVegaMoviesCatalog({ q: keywords, page: 1 }).catch(() => ({ items: [], hasMore: false, domain: '' }))
            : Promise.resolve({ items: [], hasMore: false, domain: '' }),
          fetchHdPlay4uCatalog({ cat: catSlug, page: 1 }).catch(() => ({ items: [], hasMore: false, pages: 1 })),
          fetchHdHub4uCatalog({ cat: catSlug, page: 1 }).catch(() => ({ items: [], hasMore: false, domain: '', totalCount: 0 })),
          fetchVegaMoviesCatalog({ cat: catSlug, page: 1 }).catch(() => ({ items: [], hasMore: false, domain: '' })),
        ]);
        const finalItems = deduplicateCinemaItems([
          ...hdByQuery.items,
          ...hubByQuery.items,
          ...vegaByQuery.items,
          ...(mmCat.items as typeof hdCat.items),
          ...hdCat.items,
          ...hubCat.items,
          ...vegaCat.items,
        ]).filter(notCurrentItem);
        ytSearchCache.set(cacheKey, {
          expiresAt: Date.now() + 8 * 60 * 1000,
          payload: { items: finalItems, page: 1, hasMore: false },
        });
        res.json({ items: finalItems.slice(0, 18), cached: false });
        return;
      } catch (err) {
        res.status(502).json({ error: getErrorMessage(err) });
        return;
      }
    }

    try {
      const dmRelatedQuery = keywords || getCategoryFallbackDirectQuery(outCategory, rawTitle);
      const [dmRelated, ptRelated, liveExtras] = await Promise.all([
        fetchMultiQueryDirectHlsItems(
          [dmRelatedQuery, getCategoryFallbackDirectQuery(outCategory, '')].filter(Boolean),
          outCategory,
          outChannel,
          isSong ? 90 : isTvShow ? 240 : 180,
          1,
          14
        ),
        fetchOpenTubeDirectItems(dmRelatedQuery, outCategory, outChannel, isSong ? 90 : 180, 4),
        isCricket
          ? fetchVerifiedLiveCricketTvItems().catch(() => [])
          : isNews
          ? fetchVerifiedWorldTvItems('news', keywords, 1, 8).then((r) => r.items).catch(() => [])
          : Promise.resolve([]),
      ]);

      const finalItems = deduplicateCinemaItems([
        ...liveExtras,
        ...dmRelated,
        ...ptRelated,
      ]).filter((i) => i.id !== excludeId);

      ytSearchCache.set(cacheKey, {
        expiresAt: Date.now() + 8 * 60 * 1000,
        payload: { items: finalItems, page: 1, hasMore: false },
      });
      res.json({ items: finalItems.slice(0, 18), cached: false });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  const sameMovieResolveCache = new Map<
    string,
    {
      expiresAt: number;
      data: {
        embedAllowed: boolean;
        reason: string;
        title?: string;
        directServers: ResolvedStreamServer[];
        backupServers: ResolvedStreamServer[];
      };
    }
  >();

  const probeLocalManagedStream = async (
    rawUrl: string,
    timeoutMs = 3500
  ): Promise<'ok' | 'dead' | 'mkv' | 'skip'> => {
    if (!rawUrl || !rawUrl.startsWith('/api/')) return 'skip';
    const isManaged =
      rawUrl.startsWith('/api/vegamovies/stream') ||
      rawUrl.startsWith('/api/hdhub4u/stream') ||
      rawUrl.startsWith('/api/filmyfly/stream') ||
      rawUrl.startsWith('/api/stream/hdplay/') ||
      rawUrl.startsWith('/api/stream/dm-hls/') ||
      rawUrl.startsWith('/api/stream/vidaraa/');
    if (!isManaged) return 'skip';
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const resp = await fetch(`http://127.0.0.1:${PORT}${rawUrl}`, {
          method: 'GET',
          redirect: 'follow',
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 CinePulseStreamProbe/1.0',
            Range: 'bytes=0-511',
          },
        });
        if (!resp.ok || resp.status === 404 || resp.status === 410 || resp.status >= 500) {
          return 'dead';
        }
        const ctype = (resp.headers.get('content-type') || '').toLowerCase();
        if (ctype.includes('text/html') || ctype.includes('application/json')) {
          return 'dead';
        }
        if (ctype.includes('matroska') || ctype.includes('mkv') || ctype.includes('video/webm')) {
          return 'mkv';
        }
        return 'ok';
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return 'dead';
    }
  };

  async function resolveSameMovieStreams(opts: {
    rawUrl: string;
    title: string;
    category: string;
    imdbId?: string;
    tmdbId?: string;
    year?: string;
    findMirrors?: boolean;
    saverMode?: boolean;
    codecsParam?: string;
  }): Promise<{
    embedAllowed: boolean;
    reason: string;
    title?: string;
    directServers: ResolvedStreamServer[];
    backupServers: ResolvedStreamServer[];
  }> {
    const rawUrl = (opts.rawUrl || '').trim();
    let title = (opts.title || '').trim();
    const category = (opts.category || '').trim();
    const yearHint = typeof opts.year === 'string' ? opts.year.trim().slice(0, 12) : '';
    const imdbParam =
      opts.imdbId && /^tt\d{6,10}$/i.test(opts.imdbId.trim()) ? opts.imdbId.trim().toLowerCase() : '';
    const rawTmdbCandidate =
      (typeof opts.tmdbId === 'string' && /^\d{2,10}$/.test(opts.tmdbId.trim()) ? opts.tmdbId.trim() : '') ||
      rawUrl.match(/embed\.vidrift\.net\/embed\/(?:movie|tv)\/(\d{2,10})/i)?.[1] ||
      rawUrl.match(/\/embed\/(?:movie|tv)\/(\d{2,10})(?:[/?#]|$)/i)?.[1] ||
      '';
    const tmdbParam = /^\d{2,10}$/.test(rawTmdbCandidate) ? rawTmdbCandidate : '';
    const forceMirrors = Boolean(opts.findMirrors);
    const saverMode = Boolean(opts.saverMode);
    const codecsParam = (opts.codecsParam || 'av1,vp9,h264').toLowerCase();

    const searchTitleClean = normalizeMovieSearchTitle(title).toLowerCase();
    const resolveCacheKey = `v5|${imdbParam}|${tmdbParam}|${searchTitleClean}|${yearHint}|${category.toLowerCase()}|${saverMode ? 1 : 0}|${rawUrl.slice(0, 96)}`;
    const cachedResolve = sameMovieResolveCache.get(resolveCacheKey);
    if (
      cachedResolve &&
      cachedResolve.expiresAt > Date.now() &&
      (!forceMirrors || cachedResolve.data.directServers.length > 0 || cachedResolve.data.backupServers.length > 0)
    ) {
      return cachedResolve.data;
    }

    const directServers: ResolvedStreamServer[] = [];
    const backupServers: ResolvedStreamServer[] = [];
    let embedAllowed = true;
    let reason = '';

    const dmDirectUrlId = extractDailymotionIdFromUrl(rawUrl);
    if (dmDirectUrlId) {
      const hlsUrl = await fetchDailymotionHlsUrl(dmDirectUrlId);
      if (hlsUrl) {
        directServers.push({
          id: `srv-direct-dm-${dmDirectUrlId}`,
          label: saverMode ? 'Direct HLS · Low MB Saver' : 'Direct Stream · No Block',
          embedUrl: `/api/stream/dm-hls/${encodeURIComponent(dmDirectUrlId)}.m3u8${saverMode ? '?saver=1' : ''}`,
          sourceUrl: `https://www.dailymotion.com/video/${encodeURIComponent(dmDirectUrlId)}`,
          sourceHost: 'openframe-direct',
          kind: 'video',
          quality: saverMode ? '360p/480p' : 'HD',
          codec: 'HLS',
        });
      }
    }

    const ptTarget = extractPeerTubeTarget(rawUrl);
    if (ptTarget) {
      const ptInfo = await fetchPeerTubeMetadataAndDirectStreams(ptTarget.host, ptTarget.id);
      if (ptInfo) {
        if (!title && ptInfo.title) title = ptInfo.title;
        directServers.push(...ptInfo.directServers);
      }
    }

    const iaMatch = rawUrl.match(/archive\.org\/(?:embed|details)\/([^/?#]+)/i);
    if (iaMatch?.[1]) {
      const iaId = decodeURIComponent(iaMatch[1]);
      const media = await fetchArchiveDirectMedia(iaId);
      const list =
        media.qualities && media.qualities.length > 0
          ? media.qualities
          : media.mp4File
          ? [{ label: 'Direct MP4 (No Iframe)', quality: 'HD', file: media.mp4File, rank: 720 }]
          : [];
      for (const qItem of list.slice(0, 5)) {
        const mp4Url = `https://archive.org/download/${encodeURIComponent(iaId)}/${qItem.file
          .split('/')
          .map(encodeURIComponent)
          .join('/')}`;
        directServers.push({
          id: `srv-direct-ia-${qItem.rank}-${iaId}`,
          label: qItem.label,
          embedUrl: mp4Url,
          sourceUrl: `https://archive.org/details/${encodeURIComponent(iaId)}`,
          sourceHost: 'archive.org',
          kind: 'video',
          quality: qItem.quality,
        });
      }
    }

    if (!title) {
      const urlTitleMatch = rawUrl.match(/[?&]title=([^&]+)/i);
      if (urlTitleMatch?.[1]) {
        title = sanitizeExternalTitle(decodeURIComponent(urlTitleMatch[1]));
      }
    }

    const hpPathMatch = rawUrl.match(/(?:hdplay4u\.[a-z.]{2,}|\/api\/stream\/hdplay)\/(?:watch\/|series\/)?(tt\d{6,10}|tmdb-(?:tv|movie)-\d+)(?:\.m3u8)?(?:\/s-(\d+)\/ep-(\d+))?/i);
    const isHdPlayUrl = /(?:^|\.)hdplay4u\.[a-z.]{2,}/i.test(rawUrl) || rawUrl.startsWith('/api/stream/hdplay/');
    const hpKeyCandidate = hpPathMatch?.[1]?.toLowerCase() || imdbParam;
    if (hpKeyCandidate && !dmDirectUrlId && !ptTarget && !iaMatch) {
      const sQ = rawUrl.match(/[?&]s=(\d+)/i)?.[1] || hpPathMatch?.[2];
      const epQ = rawUrl.match(/[?&]ep=(\d+)/i)?.[1] || hpPathMatch?.[3];
      const sNum = sQ ? Number(sQ) : undefined;
      const epNum = epQ ? Number(epQ) : undefined;
      const hpResolved = await resolveHdPlayDirectStream(hpKeyCandidate, {
        season: sNum,
        episode: epNum,
        expectedTitle: title || undefined,
      }).catch(() => null);
      if (hpResolved) {
        if (!title && hpResolved.title) title = hpResolved.title;
        const hlsQuery = sNum && epNum
          ? `?s=${sNum}&ep=${epNum}${saverMode ? '&saver=1' : ''}`
          : saverMode
          ? '?saver=1'
          : '';
        directServers.push({
          id: `srv-hdplay-hls-${hpKeyCandidate}${sNum && epNum ? `-s${sNum}e${epNum}` : ''}`,
          label: saverMode ? 'Feed 1 · Fast Low-MB' : 'Feed 1 · HD Direct',
          embedUrl: `/api/stream/hdplay/${encodeURIComponent(hpKeyCandidate)}.m3u8${hlsQuery}`,
          sourceUrl: `${hpResolved.origin}${sNum && epNum ? `/series/${hpKeyCandidate}/s-${sNum}/ep-${epNum}` : `/watch/${hpKeyCandidate}`}`,
          sourceHost: 'openframe-direct',
          kind: 'video',
          quality: saverMode ? '480p' : '1080p',
          codec: 'HLS',
        });
      } else if (isHdPlayUrl) {
        embedAllowed = false;
        reason = 'Primary stream unavailable — searching verified exact-match backup.';
      }
    }

    const isVegaUrl =
      /vegamovies\d*\.[a-z.]{2,}/i.test(rawUrl) || rawUrl.startsWith('/api/vegamovies/stream');
    if (isVegaUrl) {
      const postPath = rawUrl.startsWith('/api/vegamovies/stream')
        ? decodeURIComponent(rawUrl.match(/[?&]path=([^&]+)/i)?.[1] ?? '')
        : normalizeVegaPath(rawUrl);
      if (postPath) {
        const vegaDetails = await Promise.race([
          resolveVegaPostDetails(postPath, {
            skipHdPlayProbe: false,
            titleHint: title || undefined,
          }).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1900)),
        ]);
        if (vegaDetails) {
          if (!title) title = vegaDetails.title;
          let hdPlayEmbed = vegaDetails.hdPlayEmbed;
          if (!hdPlayEmbed && vegaDetails.title && forceMirrors) {
            const hpMatches = await fetchHdPlay4uCatalog({ q: vegaDetails.title, page: 1 }).catch(() => ({
              items: [],
            }));
            const matchedHp = (hpMatches.items ?? []).find((hpItem) =>
              isStrictTitleMatch(hpItem.title, vegaDetails.title)
            );
            if (matchedHp?.servers?.[0]) {
              hdPlayEmbed = {
                embedUrl: matchedHp.servers[0].embedUrl,
                sourceUrl: matchedHp.servers[0].sourceUrl,
              };
            }
          }
          if (hdPlayEmbed) {
            const isDirectHp = hdPlayEmbed.embedUrl.startsWith('/api/stream/hdplay/');
            const targetSrv: ResolvedStreamServer = {
              id: `srv-vega-hp-${vegaDetails.imdbId || 'hd'}`,
              label: isDirectHp ? 'Direct HLS · Multi-Audio (No Block)' : 'Adaptive HLS · Auto Quality (Slow-Net Safe)',
              embedUrl: isDirectHp && saverMode && !hdPlayEmbed.embedUrl.includes('saver=')
                ? `${hdPlayEmbed.embedUrl}${hdPlayEmbed.embedUrl.includes('?') ? '&' : '?'}saver=1`
                : hdPlayEmbed.embedUrl,
              sourceUrl: hdPlayEmbed.sourceUrl,
              sourceHost: isDirectHp ? 'openframe-direct' : getCurrentHdPlayOrigin().replace(/^https?:\/\//i, ''),
              kind: isDirectHp ? 'video' : 'iframe',
              quality: isDirectHp ? (saverMode ? '480p' : '1080p') : 'Auto',
              ...(isDirectHp ? { codec: 'HLS' } : {}),
            };
            if (isDirectHp) directServers.push(targetSrv);
            else backupServers.push(targetSrv);
          }
          vegaDetails.nexdriveLinks.slice(0, 4).forEach((link, idx) => {
            const qMatch = link.label.match(/2160p|4k|1080p|720p|480p|360p/i)?.[0];
            const mbMatch = link.label.match(/(\d+(?:\.\d+)?)\s*(mb|gb)/i);
            let inferredQ = qMatch || 'HD';
            if (!qMatch && mbMatch) {
              const val = Number(mbMatch[1]);
              const isGb = mbMatch[2].toLowerCase() === 'gb';
              const mb = isGb ? val * 1024 : val;
              inferredQ = mb >= 3000 ? '4K' : mb >= 1250 ? '1080p' : mb >= 650 ? '720p' : '480p';
            }
            directServers.push({
              id: `srv-vega-dl-${idx}`,
              label: `${link.label} · Direct`,
              embedUrl: `/api/vegamovies/stream?path=${encodeURIComponent(postPath)}&q=${idx}&title=${encodeURIComponent(vegaDetails.title)}`,
              sourceUrl: hdPlayEmbed?.sourceUrl || link.url,
              sourceHost: 'vegamovies',
              kind: 'video',
              quality: inferredQ,
            });
          });
        }
      }
    }

    const isFilmyFlyUrl =
      /filmyfly\.[a-z.]{2,}/i.test(rawUrl) || rawUrl.startsWith('/api/filmyfly/stream');
    if (isFilmyFlyUrl) {
      const ffIdMatch = rawUrl.match(/[?&]id=([^&]+)/i);
      const ffTarget = ffIdMatch?.[1] ? decodeURIComponent(ffIdMatch[1]) : rawUrl;
      const ffDetails = await Promise.race([
        resolveFilmyFlyPostDetails(ffTarget, title || undefined).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2800)),
      ]);
      if (ffDetails) {
        if (!title) title = ffDetails.entry.title;
        if (ffDetails.entry.imdbId) {
          for (const mm of buildThirdPartyStreamingMirrors(ffDetails.entry.imdbId, ffDetails.entry.category === 'Series')) {
            backupServers.push({
              id: mm.id,
              label: mm.label,
              embedUrl: mm.embedUrl,
              sourceUrl: mm.sourceUrl,
              sourceHost: mm.sourceHost,
              kind: mm.kind,
              quality: mm.quality || '1080p',
            });
          }
        }
        ffDetails.links.slice(0, 5).forEach((link, idx) => {
          directServers.push({
            id: `srv-ff-${ffDetails.entry.postId}-${idx}`,
            label: `${link.label} · Direct`,
            embedUrl: `/api/filmyfly/stream?id=${encodeURIComponent(ffDetails.entry.postId)}&q=${idx}&title=${encodeURIComponent(ffDetails.entry.title)}`,
            sourceUrl: ffDetails.entry.sourceUrl,
            sourceHost: 'filmyfly',
            kind: 'video',
            quality: link.quality,
          });
        });
      }
    }

    const isHdHubUrl =
      /hdhub4u\.[a-z.]{2,}/i.test(rawUrl) || rawUrl.startsWith('/api/hdhub4u/stream');
    if (isHdHubUrl) {
      const postPath = rawUrl.startsWith('/api/hdhub4u/stream')
        ? normalizeVegaPath(decodeURIComponent(rawUrl.match(/[?&]path=([^&]+)/i)?.[1] ?? ''))
        : normalizeVegaPath(rawUrl);
      if (postPath && postPath !== '/') {
        const hubDetails = await Promise.race([
          resolveHdHubPostDetails(postPath, {
            skipHdPlayProbe: false,
            titleHint: title || undefined,
          }).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 2800)),
        ]);
        if (hubDetails) {
          if (!title) title = hubDetails.title;
          if (hubDetails.hdPlayEmbed) {
            const isDirectHp = hubDetails.hdPlayEmbed.embedUrl.startsWith('/api/stream/hdplay/');
            const targetSrv: ResolvedStreamServer = {
              id: `srv-hdhub-hp-${hubDetails.imdbId || 'hd'}`,
              label: isDirectHp ? 'Direct HLS · Multi-Audio (No Block)' : 'Adaptive HLS · Auto Quality (Slow-Net Safe)',
              embedUrl: isDirectHp && saverMode && !hubDetails.hdPlayEmbed.embedUrl.includes('saver=')
                ? `${hubDetails.hdPlayEmbed.embedUrl}${hubDetails.hdPlayEmbed.embedUrl.includes('?') ? '&' : '?'}saver=1`
                : hubDetails.hdPlayEmbed.embedUrl,
              sourceUrl: hubDetails.hdPlayEmbed.sourceUrl,
              sourceHost: isDirectHp ? 'openframe-direct' : getCurrentHdPlayOrigin().replace(/^https?:\/\//i, ''),
              kind: isDirectHp ? 'video' : 'iframe',
              quality: isDirectHp ? (saverMode ? '480p' : '1080p') : 'Auto',
              ...(isDirectHp ? { codec: 'HLS' } : {}),
            };
            if (isDirectHp) directServers.push(targetSrv);
            else backupServers.push(targetSrv);
          }
          if (hubDetails.watchEmbedUrl) {
            const vidaraaHls = await resolveVidaraaHlsStream(hubDetails.watchEmbedUrl).catch(() => null);
            if (vidaraaHls) {
              directServers.push({
                id: `srv-hdhub-vidaraa-hls-${vidaraaHls.filecode}`,
                label: saverMode ? 'Direct HLS · Low-MB 480p' : 'Direct HLS · Fast Stream',
                embedUrl: `/api/stream/vidaraa/${encodeURIComponent(vidaraaHls.filecode)}.m3u8?host=${encodeURIComponent(vidaraaHls.origin)}${saverMode ? '&saver=1' : ''}`,
                sourceUrl: hubDetails.watchEmbedUrl,
                sourceHost: 'openframe-direct',
                kind: 'video',
                quality: saverMode ? '480p' : 'HD',
                codec: 'HLS',
              });
            }
            backupServers.push({
              id: `srv-hdhub-watch-${Buffer.from(postPath).toString('base64url').slice(0, 8)}`,
              label: 'Watch Online · Mirror Stream',
              embedUrl: hubDetails.watchEmbedUrl,
              sourceUrl: hubDetails.watchEmbedUrl,
              sourceHost: 'vidaraa',
              kind: 'iframe',
              quality: 'HD',
            });
          }
          hubDetails.directLinks.slice(0, 4).forEach((link, idx) => {
            directServers.push({
              id: `srv-hdhub-dl-${idx}`,
              label: `${link.label} · Direct`,
              embedUrl: `/api/hdhub4u/stream?path=${encodeURIComponent(postPath)}&q=${idx}&title=${encodeURIComponent(hubDetails.title)}`,
              sourceUrl: hubDetails.hdPlayEmbed?.sourceUrl || link.url,
              sourceHost: 'hdhub4u',
              kind: 'video',
              quality: link.quality,
            });
          });
        }
      }
    }

    if (rawUrl && !iaMatch && !ptTarget && !isHdPlayUrl && !isVegaUrl && !isHdHubUrl && !rawUrl.startsWith('/api/')) {
      try {
        const safeUrl = await assertSafeExternalUrl(rawUrl);
        if (/\.(mp4|webm|m3u8|m4v|mov)(\?.*)?$/i.test(safeUrl.pathname)) {
          directServers.push({
            id: `srv-direct-${Date.now().toString(36)}`,
            label: 'Direct Stream (No Iframe)',
            embedUrl: safeUrl.toString(),
            sourceUrl: safeUrl.toString(),
            sourceHost: safeUrl.hostname,
            kind: 'video',
            quality: safeUrl.pathname.endsWith('.m3u8') ? 'HLS' : 'HD',
          });
        } else {
          const probeRes = await safeExternalFetch(safeUrl.toString(), {
            headers: { 'User-Agent': 'Mozilla/5.0' },
          });
          const ctype = (probeRes.headers.get('content-type') ?? '').toLowerCase();
          const xfo = (probeRes.headers.get('x-frame-options') ?? '').toLowerCase();
          const csp = (probeRes.headers.get('content-security-policy') ?? '').toLowerCase();
          const faMatch = csp.match(/frame-ancestors\s+([^;]+)/i);
          const cspBlocksFrame = Boolean(faMatch && !faMatch[1].includes('*'));
          if (xfo.includes('deny') || xfo.includes('sameorigin') || cspBlocksFrame) {
            embedAllowed = false;
            reason = 'Source site blocks iframe embedding; checking direct video stream.';
          }
          if (ctype.startsWith('video/') || ctype.includes('mpegurl')) {
            directServers.push({
              id: `srv-direct-${Date.now().toString(36)}`,
              label: 'Direct Video Feed',
              embedUrl: `/api/stream/proxy?url=${encodeURIComponent(safeUrl.toString())}`,
              sourceUrl: safeUrl.toString(),
              sourceHost: safeUrl.hostname,
              kind: 'video',
              quality: 'HD',
            });
          } else if (ctype.includes('text/html')) {
            const htmlChunk = (await probeRes.text()).slice(0, 180000);
            if (/disable\s*sandbox|sbx\.js|frameElement/i.test(htmlChunk)) {
              embedAllowed = false;
              reason = 'Source embed blocks sandboxed playback; switching to direct/unblocked stream.';
            }
            const mediaMatches = Array.from(
              htmlChunk.matchAll(/https?:\/\/[^"'\\\s<>]+\.(?:mp4|m3u8|webm)(?:\?[^"'\\\s<>]*)?/gi)
            )
              .map((m) => m[0])
              .slice(0, 3);
            for (let i = 0; i < mediaMatches.length; i++) {
              try {
                const verifiedMedia = await assertSafeExternalUrl(mediaMatches[i]);
                directServers.push({
                  id: `srv-ext-${i}-${Date.now().toString(36)}`,
                  label: `Direct Stream ${i + 1}`,
                  embedUrl: verifiedMedia.toString(),
                  sourceUrl: safeUrl.toString(),
                  sourceHost: verifiedMedia.hostname,
                  kind: 'video',
                  quality: verifiedMedia.pathname.endsWith('.m3u8') ? 'HLS' : 'HD',
                });
              } catch {
                // Skip unsafe extracted URL
              }
            }
          }
        }
      } catch {
        // Handled via mirror lookup below
      }
    }

    const cleanTitleKeywords = extractRelatedKeywords(title);
    const shortKeywords = cleanTitleKeywords.split(/\s+/).slice(0, 2).join(' ');
    const catLower = category.toLowerCase();
    const isSong = catLower.includes('song');
    const isTv = catLower.includes('tv');
    const isNewsOrCricket = catLower.includes('news') || catLower.includes('cricket');
    const isCinemaItem = !isSong && !isTv && !isNewsOrCricket;

    const isSandboxBlockedHost = false;

    const shouldResolveMirrors =
      Boolean(cleanTitleKeywords) &&
      (!embedAllowed || isSandboxBlockedHost || forceMirrors || directServers.length === 0 || (isCinemaItem && backupServers.length === 0));

    if (shouldResolveMirrors) {
      const dmSearchMinSec = isSong ? 90 : isTv ? 180 : 2400;
      const primaryQuery = cleanTitleKeywords;

      const searchDmCandidates = async (q: string) => {
        if (!q) return [];
        const dmRes = await fetch(
          `https://api.dailymotion.com/videos?search=${encodeURIComponent(
            q
          )}&fields=id,title,duration,allow_embed,channel&sort=relevance&limit=8`,
          { signal: AbortSignal.timeout(5500) }
        )
          .then((r) => (r.ok ? r.json() : { list: [] }))
          .catch(() => ({ list: [] }));
        const list = Array.isArray((dmRes as { list?: unknown[] }).list)
          ? (
              dmRes as {
                list: Array<{
                  id?: string;
                  title?: string;
                  duration?: number;
                  allow_embed?: boolean;
                  channel?: string;
                }>;
              }
            ).list
          : [];
        return list.filter(
          (d) =>
            typeof d.id === 'string' &&
            typeof d.title === 'string' &&
            d.allow_embed !== false &&
            d.channel !== 'videogames' &&
            d.channel !== 'games' &&
            (d.duration ?? 0) >= dmSearchMinSec &&
            !BLOCKED_ADULT_RE.test(d.title) &&
            (!isCinemaItem || (!isNonMovieTrailerOrNewsTitle(d.title) && !/\b(song|ost|jukebox|shemaroo|lyrical|video\s*song|audio\s*song|scene|clip)\b/i.test(d.title))) &&
            isSameMovieIdentity(d.title, title, {
              targetYear: yearHint,
              targetImdbId: imdbParam,
              minDurationSec: dmSearchMinSec,
              candidateDurationSec: d.duration,
            })
        );
      };

      const resolveTimeout = <T>(p: Promise<T>, ms: number, fb: T): Promise<T> =>
        Promise.race([p.catch(() => fb), new Promise<T>((r) => setTimeout(() => r(fb), ms))]);

      const emptyResolveHp: Awaited<ReturnType<typeof fetchHdPlay4uCatalog>> = { items: [], hasMore: false, pages: 1 };
      const emptyResolveVg: Awaited<ReturnType<typeof fetchVegaMoviesCatalog>> = { items: [], hasMore: false, domain: '' };
      const emptyResolveHub: Awaited<ReturnType<typeof fetchHdHub4uCatalog>> = { items: [], hasMore: false, domain: '', totalCount: 0 };

      const [
        siblingHp,
        siblingVg,
        siblingHub,
        dmPrimary,
        dmShort,
        ptSearchRes,
        archiveHits,
      ] = await Promise.all([
        isCinemaItem && !isHdPlayUrl
          ? resolveTimeout(fetchHdPlay4uCatalog({ q: primaryQuery, page: 1 }), 2400, emptyResolveHp)
          : Promise.resolve(emptyResolveHp),
        isCinemaItem && !isVegaUrl
          ? resolveTimeout(fetchVegaMoviesCatalog({ q: primaryQuery, page: 1 }), 2600, emptyResolveVg)
          : Promise.resolve(emptyResolveVg),
        isCinemaItem && !isHdHubUrl
          ? resolveTimeout(fetchHdHub4uCatalog({ q: primaryQuery, page: 1 }), 2600, emptyResolveHub)
          : Promise.resolve(emptyResolveHub),
        resolveTimeout(searchDmCandidates(primaryQuery), 2400, []),
        shortKeywords && shortKeywords !== primaryQuery
          ? resolveTimeout(searchDmCandidates(shortKeywords), 2400, [])
          : Promise.resolve([]),
        resolveTimeout(
          fetch(
            `https://sepiasearch.org/api/v1/search/videos?search=${encodeURIComponent(
              primaryQuery
            )}&count=6&nsfw=false&sort=-match${isSong ? '&durationMin=90' : isTv ? '&durationMin=900' : '&durationMin=2400'}`,
            { signal: AbortSignal.timeout(2400) }
          ).then((r) => (r.ok ? r.json() : { data: [] })),
          2600,
          { data: [] }
        ),
        !isTv && !isSong
          ? resolveTimeout(lookupInternetArchive(primaryQuery), 2400, [])
          : Promise.resolve([]),
      ]);

      // Atomic cross-source same-movie repair from HDHub4u (Vidaraa HLS + R2 Direct) / VegaMovies / HDPlay4u
      const isMatchingSibling = (cand: { title?: string; year?: string; imdbId?: string }) =>
        (!isCinemaItem || !isNonMovieTrailerOrNewsTitle(cand.title)) &&
        isSameMovieIdentity(cand.title, title, {
          targetYear: yearHint,
          candidateYear: cand.year,
          targetImdbId: imdbParam,
          candidateImdbId: cand.imdbId,
        });
      const strictHubSibling = (siblingHub.items ?? []).filter(isMatchingSibling).slice(0, 2);
      if (!tmdbParam && strictHubSibling[0]?.servers?.[0]?.sourceUrl) {
        const sibHubPath = normalizeVegaPath(strictHubSibling[0].servers[0].sourceUrl);
        const sibDetails = await resolveTimeout(
          resolveHdHubPostDetails(sibHubPath, { skipHdPlayProbe: true, titleHint: title }),
          2400,
          null
        );
        if (sibDetails?.watchEmbedUrl) {
          const vHls = await resolveTimeout(resolveVidaraaHlsStream(sibDetails.watchEmbedUrl), 2200, null);
          if (vHls) {
            directServers.push({
              id: `srv-atomic-vidaraa-${vHls.filecode}`,
              label: saverMode ? 'Direct HLS · Low-MB 480p' : 'Direct HLS · Fast Stream',
              embedUrl: `/api/stream/vidaraa/${encodeURIComponent(vHls.filecode)}.m3u8?host=${encodeURIComponent(vHls.origin)}${saverMode ? '&saver=1' : ''}`,
              sourceUrl: sibDetails.watchEmbedUrl,
              sourceHost: 'openframe-direct',
              kind: 'video',
              quality: saverMode ? '480p' : 'HD',
              codec: 'HLS',
            });
          }
        }
      }
      for (const hubItem of strictHubSibling) {
        for (const srv of hubItem.servers ?? []) {
          const item = {
            id: `srv-atomic-hub-${hubItem.id}-${srv.id}`,
            label: `Feed · ${srv.quality || 'HD'} Direct`,
            embedUrl: srv.embedUrl,
            sourceUrl: srv.sourceUrl,
            sourceHost: 'openframe-direct',
            kind: ((srv.kind as string) === 'video' ? 'video' : 'iframe') as 'video' | 'iframe',
            quality: srv.quality || '1080p',
          };
          if (item.kind === 'video') directServers.push(item);
          else backupServers.push(item);
        }
      }

      for (const vgItem of (siblingVg.items ?? []).filter(isMatchingSibling).slice(0, 2)) {
        for (const srv of vgItem.servers ?? []) {
          const item = {
            id: `srv-atomic-vg-${vgItem.id}-${srv.id}`,
            label: `Feed · ${srv.quality || 'HD'} Stream`,
            embedUrl: srv.embedUrl,
            sourceUrl: srv.sourceUrl,
            sourceHost: 'openframe-direct',
            kind: ((srv.kind as string) === 'video' ? 'video' : 'iframe') as 'video' | 'iframe',
            quality: srv.quality || '1080p',
          };
          if (item.kind === 'video') directServers.push(item);
          else backupServers.push(item);
        }
      }

      const targetIsSeriesHint =
        catLower === 'series' || /\/series\/|season\s*\d+|all\s*episodes|\bs0?\d+\b/i.test(`${rawUrl} ${title}`);
      for (const hpItem of (siblingHp.items ?? []).filter((cand) => {
        if (!isMatchingSibling(cand)) return false;
        const candIsSeries =
          (cand.category || '').toLowerCase() === 'series' ||
          (cand.servers ?? []).some((s) => /\/series\//i.test(s.sourceUrl || s.embedUrl || ''));
        return candIsSeries === targetIsSeriesHint;
      }).slice(0, 2)) {
        for (const srv of hpItem.servers ?? []) {
          const item = {
            id: `srv-atomic-hp-${hpItem.id}-${srv.id}`,
            label: `Mirror · ${srv.quality || '1080p'}`,
            embedUrl: srv.embedUrl,
            sourceUrl: srv.sourceUrl,
            sourceHost: 'openframe-direct',
            kind: ((srv.kind as string) === 'video' ? 'video' : 'iframe') as 'video' | 'iframe',
            quality: srv.quality || '1080p',
          };
          if (item.kind === 'video') directServers.push(item);
          else backupServers.push(item);
        }
      }

      const dmCandidates = [...dmPrimary, ...dmShort].filter(
        (d, idx, arr) => arr.findIndex((x) => x.id === d.id) === idx
      );
      const dmHlsChecks = await Promise.all(
        dmCandidates.slice(0, 4).map(async (dm) => ({
          dm,
          hls: await fetchDailymotionHlsUrl(dm.id!),
        }))
      );
      for (const { dm, hls } of dmHlsChecks) {
        if (hls) {
          directServers.push({
            id: `srv-mirror-dm-hls-${dm.id}`,
            label: saverMode ? 'Direct HLS · Low MB Saver' : 'Direct Stream · No Block',
            embedUrl: `/api/stream/dm-hls/${encodeURIComponent(dm.id!)}.m3u8${saverMode ? '?saver=1' : ''}`,
            sourceUrl: `https://www.dailymotion.com/video/${encodeURIComponent(dm.id!)}`,
            sourceHost: 'openframe-direct',
            kind: 'video',
            quality: saverMode ? '360p/480p' : 'HD',
            codec: 'HLS',
          });
        }
        backupServers.push({
          id: `srv-mirror-dm-${dm.id}`,
          label: 'Backup Server · Mirror HD',
            embedUrl: `https://www.dailymotion.com/embed/video/${encodeURIComponent(
              dm.id!
            )}?autoplay=1&playsinline=1&ui-logo=0&queue-enable=false&sharing-enable=false&ui-start-screen-info=false`,
          sourceUrl: `https://www.dailymotion.com/video/${encodeURIComponent(dm.id!)}`,
          sourceHost: 'stream-hd',
          kind: 'iframe',
          quality: 'HD',
        });
      }

      const ptData = Array.isArray((ptSearchRes as { data?: unknown[] }).data)
        ? (
            ptSearchRes as {
              data: Array<{
                uuid?: string;
                name?: string;
                embedPath?: string;
                category?: { id?: number; label?: string };
                account?: { host?: string };
              }>;
            }
          ).data
        : [];
      for (const pt of ptData.slice(0, 4)) {
        const ptHost = pt.account?.host?.trim();
        const ptUuid = pt.uuid?.trim();
        if (
          !ptHost ||
          !ptUuid ||
          pt.category?.id === 7 ||
          /gaming|video\s*games/i.test(pt.category?.label || '') ||
          (pt.name && (BLOCKED_ADULT_RE.test(pt.name) || (isCinemaItem && isNonMovieTrailerOrNewsTitle(pt.name)))) ||
          !isSameMovieIdentity(pt.name, title, {
            targetYear: yearHint,
            targetImdbId: imdbParam,
          })
        ) {
          continue;
        }
        const ptInfo = await fetchPeerTubeMetadataAndDirectStreams(ptHost, ptUuid);
        if (ptInfo && ptInfo.directServers.length > 0) {
          for (const srv of ptInfo.directServers.slice(0, 3)) {
            directServers.push({
              ...srv,
              label: `${srv.codec && srv.codec !== 'MP4' ? `${srv.codec} ` : ''}Mirror · ${srv.quality || 'HD'}`,
            });
          }
        } else if (pt.embedPath) {
          backupServers.push({
            id: `srv-mirror-pt-${ptUuid.slice(0, 12)}`,
            label: 'Backup Feed · HD',
            embedUrl: `https://${ptHost}${pt.embedPath}?title=0&warningTitle=0&peertubeLink=0`,
            sourceUrl: `https://${ptHost}/videos/watch/${encodeURIComponent(ptUuid)}`,
            sourceHost: 'stream-hd',
            kind: 'iframe',
            quality: 'HD',
          });
        }
      }

      for (const arc of archiveHits
        .filter(
          (a) =>
            !isNonMovieTrailerOrNewsTitle(a.title) && (!isCinemaItem || !/\b(song|ost|jukebox|shemaroo|lyrical|audio|album|music)\b/i.test(a.title || "")) &&
            isSameMovieIdentity(a.title, title, {
              targetYear: yearHint,
              candidateYear: a.year,
            })
        )
        .slice(0, 2)) {
        const arcDirect = arc.suggestedServers.find((s) => s.kind === 'video');
        if (arcDirect) {
          directServers.push({
            ...arcDirect,
            label: 'Direct Stream · HD',
            codec: detectStreamCodecTag(`${arcDirect.embedUrl} ${arcDirect.label}`),
          });
        }
      }
    }

    // Attach verified MultiMovies (m1.multimovies.bar) + VidRift TMDB + working multi-website streaming mirrors + PROBED Direct HLS
    const skipThirdPartyImdb = isSong || isNewsOrCricket || isTv || catLower.includes('study');
    const hasManagedProxyDirect = directServers.some((s) =>
      /^\/api\/(?:vegamovies|hdhub4u|filmyfly)\/stream/i.test(s.embedUrl)
    );
    if (!skipThirdPartyImdb && (forceMirrors || !embedAllowed || tmdbParam || hasManagedProxyDirect || directServers.length === 0 || backupServers.length < 3)) {
      const directImdbMatch = imdbParam || rawUrl.match(/\b(tt\d{6,10})\b/i)?.[1]?.toLowerCase();
      const lookupTitle = normalizeMovieSearchTitle(title) || title;
      const isSeriesItem =
        catLower === 'series' ||
        /\/series\/|season\s*\d+|all\s*episodes/i.test(`${rawUrl} ${title}`);

      // Fast-path: if we already have a TMDB ID (e.g. from n27-<id>), immediately attach VidRift + TMDB mirrors
      if (tmdbParam) {
        const fastTmdbMirrors = buildTmdbStreamingMirrors(tmdbParam, isSeriesItem);
        const existingFast = new Set([
          ...directServers.map((s) => s.embedUrl),
          ...backupServers.map((s) => s.embedUrl),
        ]);
        for (const m of fastTmdbMirrors) {
          if (!existingFast.has(m.embedUrl)) {
            existingFast.add(m.embedUrl);
            backupServers.push(m);
          }
        }
      }

      // Resolve MultiMovies exact match + IMDb ID in parallel
      const [mmResolved, imdbLookupResult] = await Promise.all([
        lookupTitle
          ? Promise.race([
              resolveMultiMoviesEmbedsForTitle({
                title: lookupTitle,
                year: yearHint || undefined,
                imdbId: directImdbMatch || undefined,
                isSeries: isSeriesItem,
              }).catch(() => null),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 2200)),
            ])
          : Promise.resolve(null),
        directImdbMatch
          ? Promise.resolve(directImdbMatch)
          : lookupTitle
          ? Promise.race([
              resolveImdbIdByTitle(lookupTitle, yearHint || undefined).catch(() => null),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 2800)),
            ])
          : Promise.resolve(null),
      ]);

      let resolvedImdb = directImdbMatch || mmResolved?.imdbId || imdbLookupResult || null;
      if (!resolvedImdb && lookupTitle) {
        resolvedImdb = await Promise.race([
          resolveRedFlixImdbByTitle(lookupTitle).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 2200)),
        ]);
      }

      // Attach verified MultiMovies embed servers (VidRift FIRST, then NeoZen, etc.)
      if (mmResolved && mmResolved.servers.length > 0) {
        const existingEmbeds = new Set([
          ...directServers.map((s) => s.embedUrl),
          ...backupServers.map((s) => s.embedUrl),
        ]);
        for (const mmSrv of [...mmResolved.servers].reverse()) {
          if (!existingEmbeds.has(mmSrv.embedUrl)) {
            existingEmbeds.add(mmSrv.embedUrl);
            backupServers.unshift(mmSrv);
          }
        }
      }

      // Attach VidRift + TMDB mirrors whenever a TMDB ID is available (even if IMDb ID also exists!)
      const effectiveTmdbId =
        tmdbParam ||
        mmResolved?.tmdbId ||
        (!resolvedImdb && lookupTitle
          ? (await Promise.race([
              resolveNet27TmdbByTitle(lookupTitle).catch(() => null),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
            ]))?.tmdbId || ''
          : '');
      if (effectiveTmdbId) {
        const tmdbMirrors = buildTmdbStreamingMirrors(effectiveTmdbId, isSeriesItem);
        const existingEmbeds = new Set([
          ...directServers.map((s) => s.embedUrl),
          ...backupServers.map((s) => s.embedUrl),
        ]);
        for (const mirror of tmdbMirrors) {
          if (!existingEmbeds.has(mirror.embedUrl)) {
            existingEmbeds.add(mirror.embedUrl);
            backupServers.push(mirror);
          }
        }
      }

      if (resolvedImdb) {
        // CRITICAL: Probe hdplay4u direct HLS BEFORE promoting it to directServers so dead 404 streams never break Feed 1!
        const hpCheck = await Promise.race([
          resolveHdPlayDirectStream(resolvedImdb, {
            season: isSeriesItem ? 1 : undefined,
            episode: isSeriesItem ? 1 : undefined,
            expectedTitle: lookupTitle || undefined,
          }).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
        ]);

        if (hpCheck && hpCheck.m3u8Url) {
          const hpHlsUrl = `/api/stream/hdplay/${encodeURIComponent(resolvedImdb)}.m3u8${
            isSeriesItem ? `?s=1&ep=1${saverMode ? '&saver=1' : ''}` : saverMode ? '?saver=1' : ''
          }`;
          if (!directServers.some((s) => s.embedUrl === hpHlsUrl)) {
            directServers.unshift({
              id: `srv-hp4u-resolved-${resolvedImdb}`,
              label: saverMode ? 'Feed 1 · Fast Low-MB' : 'Feed 1 · HD Direct',
              embedUrl: hpHlsUrl,
              sourceUrl: isSeriesItem
                ? `${getCurrentHdPlayOrigin()}/series/${resolvedImdb}`
                : `${getCurrentHdPlayOrigin()}/watch/${resolvedImdb}`,
              sourceHost: 'openframe-direct',
              kind: 'video',
              quality: saverMode ? '480p' : '1080p',
              codec: 'HLS',
            });
          }
        }

        const tpMirrors = buildThirdPartyStreamingMirrors(resolvedImdb, isSeriesItem).filter(
          (m) =>
            !(isHdPlayUrl && !embedAllowed && /hdplay4u\./i.test(m.embedUrl)) &&
            !/vidfast\.vc|nontongo\.win|vidlink\.pro/i.test(m.embedUrl)
        );
        const existingEmbeds = new Set([
          ...directServers.map((s) => s.embedUrl),
          ...backupServers.map((s) => s.embedUrl),
        ]);
        for (const mirror of tpMirrors) {
          if (!existingEmbeds.has(mirror.embedUrl)) {
            existingEmbeds.add(mirror.embedUrl);
            backupServers.push(mirror);
          }
        }
        // Cache discovered IMDb ID back onto sharedCatalog item so future plays are instant
        if (!directImdbMatch && title) {
          const hitIdx = sharedState.sharedCatalog.findIndex(
            (it) =>
              !it.imdbId &&
              isSameMovieIdentity(it.title, title, {
                targetYear: yearHint,
                candidateYear: it.year,
              })
          );
          if (hitIdx >= 0) {
            sharedState.sharedCatalog[hitIdx] = {
              ...sharedState.sharedCatalog[hitIdx],
              imdbId: resolvedImdb,
            };
          }
        }
      }
    }

    if (saverMode && directServers.length > 1) {
      const allowAv1 = codecsParam.includes('av1');
      const allowVp9 = codecsParam.includes('vp9');
      const allowHevc = codecsParam.includes('hevc');
      const saverScore = (srv: ResolvedStreamServer): number => {
        const c = (srv.codec || detectStreamCodecTag(`${srv.embedUrl} ${srv.label}`)).toUpperCase();
        const q = `${srv.quality || ''} ${srv.label}`.toLowerCase();
        let s = 500;
        if (c.includes('AV1') && allowAv1) s -= 240;
        else if (c.includes('VP9') && allowVp9) s -= 200;
        else if (c.includes('HEVC') && allowHevc) s -= 150;
        else if (c.includes('HLS')) s -= 190;
        if (/360p|saver|512kb/.test(q)) s -= 120;
        else if (/480p/.test(q)) s -= 90;
        else if (/720p/.test(q)) s += 20;
        else if (/1080p|2160p|4k/.test(q)) s += 160;
        return s;
      };
      directServers.sort((a, b) => saverScore(a) - saverScore(b));
    }

    const dedupByEmbed = (list: ResolvedStreamServer[]) => {
      const seen = new Set<string>();
      return list.filter((s) => {
        if (!s.embedUrl || seen.has(s.embedUrl)) return false;
        seen.add(s.embedUrl);
        return true;
      });
    };

    const rawDirect = dedupByEmbed(directServers);
    const rawBackup = dedupByEmbed(backupServers).filter((s) => isHindiSafeServer(s));
    // Probe local managed stream proxies (VegaMovies, HDHub4u, FilmyFly, HDPlay) so dead 404 or unplayable MKV streams NEVER break Feed 1!
    const directProbeResults = await Promise.all(
      rawDirect.slice(0, 6).map(async (srv) => {
        const st = await probeLocalManagedStream(srv.embedUrl, 3200);
        return { srv, ok: st !== 'dead', isMkv: st === 'mkv' };
      })
    );
    const nonMkvDirect = directProbeResults.filter((r) => r.ok && !r.isMkv).map((r) => r.srv);
    const mkvDirect = directProbeResults.filter((r) => r.ok && r.isMkv).map((r) => r.srv);
    // Android Chrome / WebView cannot decode raw Matroska/MKV inside <video>; prefer working iframe embeds whenever available!
    const verifiedRawDirect =
      nonMkvDirect.length > 0
        ? nonMkvDirect
        : rawBackup.length > 0
        ? []
        : mkvDirect;
    const hindiSafeDirect = verifiedRawDirect.filter((s) => isHindiSafeServer(s));
    const backupHostRank = (u: string): number => {
      const l = u.toLowerCase();
      let base = 12;
      if (l.includes('hdplay4u.net')) base = 0;
      else if (l.includes('embed.cinelite.st')) base = 1;
      else if (l.includes('vidprime.top')) base = 2;
      else if (l.includes('framextv.app')) base = 3;
      else if (l.includes('embed.cinelite.wtf')) base = 4;
      else if (l.includes('arrowtv.')) base = 5;
      else if (l.includes('1tube.org')) base = 6;
      else if (l.includes('vidsrc.to')) base = 7;
      else if (l.includes('dailymotion.com') || /\/videos\/embed\//.test(l)) base = 8;
      else if (l.includes('autoembed.me')) base = 9;
      else if (l.includes('vaplayer.ru')) base = 10;
      else if (l.includes('streams.theneozen.com')) base = 11;
      else if (l.includes('embed.vidrift.net')) base = 12;
      else if (l.includes('2embed.cc')) base = 13;
      else if (l.includes('vidcore.')) base = 14;
      else if (l.includes('vidsrc.sh')) base = 15;
      else if (l.includes('hnembed.cc')) base = 16;
      else if (l.includes('vidfast.')) base = 17;
      else if (l.includes('vidlink.pro')) base = 18;
      else if (/(?:rivestream\.app|moviesapi\.club|embed\.su|multiembed\.mov|vidjoy\.pro|vidsrc\.pm|nontongo\.win|vidsrc\.xyz|vidsrc\.cc|rozgarlelo\.modiplay\.xyz)/i.test(l)) {
        base = 99;
      }
      return base + getBrainHostPenalty(l);
    };
    const isKnownDeadBackupHost = (u: string): boolean =>
      /(?:nontongo\.win|vidsrc\.xyz|vidsrc\.cc|rivestream\.app|moviesapi\.club|embed\.su|multiembed\.mov|vidjoy\.pro|vidsrc\.pm|rozgarlelo\.modiplay\.xyz)/i.test(
        u.toLowerCase()
      );
    const healthyRawBackup = rawBackup.filter((s) => !isKnownDeadBackupHost(s.embedUrl));
    const sortedRawBackup = [...(healthyRawBackup.length > 0 ? healthyRawBackup : rawBackup)].sort(
      (a, b) => backupHostRank(a.embedUrl) - backupHostRank(b.embedUrl)
    );
    const probeResults = await Promise.all(
      sortedRawBackup.slice(0, 6).map(async (srv) => {
        const lower = srv.embedUrl.toLowerCase();
        const isKnownDead = isKnownDeadBackupHost(lower);
        const ok = isKnownDead ? false : await isEmbedUrlReachableAndEmbeddable(srv.embedUrl);
        const isSandboxRisky = /(?:vaplayer\.ru|theneozen\.com|vidsrc\.pm|vidlink\.pro)/i.test(lower);
        return { srv, ok, isSandboxRisky, rank: backupHostRank(lower) };
      })
    );
    const checkedBackups = probeResults
      .filter((r) => r.ok)
      .sort((a, b) => {
        if (a.isSandboxRisky !== b.isSandboxRisky) return a.isSandboxRisky ? 1 : -1;
        return a.rank - b.rank;
      })
      .map((r) => r.srv);
    // Keep verified non-blocking mirrors available even when container egress intermittently times out
    const resilientTrusted = sortedRawBackup.filter(
      (s) =>
        /(?:hdplay4u\.net|embed\.cinelite\.(?:st|wtf)|vidprime\.top|framextv\.app|arrowtv\.net|1tube\.org|vidsrc\.to|autoembed\.me|vaplayer\.ru|streams\.theneozen\.com|embed\.vidrift\.net|2embed\.cc|vidcore\.io)/i.test(s.embedUrl) &&
        !checkedBackups.some((c) => c.embedUrl === s.embedUrl)
    );
    const mergedCheckedBackups = [...checkedBackups, ...resilientTrusted].sort(
      (a, b) => backupHostRank(a.embedUrl) - backupHostRank(b.embedUrl)
    );
    const finalBackups =
      mergedCheckedBackups.length > 0
        ? mergedCheckedBackups
        : sortedRawBackup.filter((s) => !isKnownDeadBackupHost(s.embedUrl));

    const finalResult = {
      embedAllowed,
      reason,
      title: title || undefined,
      directServers: hindiSafeDirect.length > 0 ? hindiSafeDirect : verifiedRawDirect,
      backupServers: finalBackups.length > 0 ? finalBackups : sortedRawBackup,
    };
    if (sameMovieResolveCache.size >= 1200) {
      const oldestKey = sameMovieResolveCache.keys().next().value;
      if (oldestKey) sameMovieResolveCache.delete(oldestKey);
    }
    const warmTtl = finalResult.directServers.length > 0 || finalResult.backupServers.length >= 3 ? 20 * 60 * 1000 : 90 * 1000;
    sameMovieResolveCache.set(resolveCacheKey, {
      expiresAt: Date.now() + warmTtl,
      data: finalResult,
    });
    return finalResult;
  }

  // Resilient Stream Health Check, Direct MP4/HLS Extraction & Multi-Mirror Atomic Resolver
  app.get('/api/stream/resolve', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const imdbParam = typeof req.query.imdbId === 'string' ? req.query.imdbId.trim() : '';
    const tmdbParam = typeof req.query.tmdbId === 'string' ? req.query.tmdbId.trim() : '';
    const yearParam = typeof req.query.year === 'string' ? req.query.year.trim() : '';

    try {
      const resolved = await resolveSameMovieStreams({
        rawUrl,
        title,
        category,
        imdbId: imdbParam,
        tmdbId: tmdbParam || undefined,
        year: yearParam || undefined,
        findMirrors: req.query.findMirrors === '1',
        saverMode: req.query.saver === '1',
        codecsParam: typeof req.query.codecs === 'string' ? req.query.codecs : undefined,
      });
      res.json(resolved);
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  // Atomic Same-Movie Auto-Repair & Shared Catalog Persistence
  app.post('/api/movies/repair', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      id?: string;
      title?: string;
      category?: string;
      imdbId?: string;
      tmdbId?: string;
      currentUrl?: string;
      posterUrl?: string;
      year?: string;
    };
    const id = typeof body.id === 'string' ? body.id.trim().slice(0, 80) : '';
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 140) : '';
    const category = typeof body.category === 'string' ? body.category.trim() : 'Hindi Dub';
    const imdbId = typeof body.imdbId === 'string' ? body.imdbId.trim() : '';
    const tmdbId =
      (typeof body.tmdbId === 'string' && /^\d{2,10}$/.test(body.tmdbId.trim()) ? body.tmdbId.trim() : '') ||
      id.match(/^n27-(\d{2,10})$/i)?.[1] ||
      '';
    const year = typeof body.year === 'string' ? body.year.trim().slice(0, 12) : '';
    const currentUrl = typeof body.currentUrl === 'string' ? body.currentUrl.trim() : '';

    if (!title && !currentUrl) {
      res.status(400).json({ ok: false, error: 'Missing movie title or stream URL.' });
      return;
    }

    try {
      const resolved = await resolveSameMovieStreams({
        rawUrl: currentUrl,
        title,
        category,
        imdbId,
        tmdbId: tmdbId || undefined,
        year: year || undefined,
        findMirrors: true,
        saverMode: false,
      });

      const repairedServers = [...resolved.directServers, ...resolved.backupServers].filter(
        (s) => !currentUrl || s.embedUrl !== currentUrl
      );
      const allServers = repairedServers.length > 0 ? repairedServers : [...resolved.directServers, ...resolved.backupServers];

      let updatedItem: SharedVideoRecord | null = null;
      let catalogChanged = false;
      if (allServers.length > 0 && (id || title)) {
        const idx = sharedState.sharedCatalog.findIndex(
          (it) =>
            (id && it.id === id) ||
            (title &&
              isSameMovieIdentity(it.title, title, {
                targetYear: year,
                candidateYear: it.year,
                targetImdbId: imdbId,
                candidateImdbId: it.imdbId,
              }))
        );
        if (idx >= 0) {
          const existing = sharedState.sharedCatalog[idx];
          const oldUrls = new Set(existing.servers.map((s) => s.embedUrl));
          const mergedServers: SharedServerItem[] = [
            ...allServers.map((s) => ({
              id: s.id,
              label: s.label,
              embedUrl: s.embedUrl,
              sourceUrl: s.sourceUrl,
              sourceHost: s.sourceHost,
              kind: s.kind,
              quality: s.quality,
            })),
            ...existing.servers.filter((old) => !allServers.some((ns) => ns.embedUrl === old.embedUrl)),
          ].slice(0, 8);
          catalogChanged = mergedServers.some((s) => !oldUrls.has(s.embedUrl));
          updatedItem = { ...existing, servers: mergedServers };
          if (catalogChanged) {
            sharedState.sharedCatalog[idx] = updatedItem;
          }
        } else if (title) {
          const clean = await sanitizeSharedVideoItem({
            id: id || `repaired-${Date.now().toString(36)}`,
            title: resolved.title || title,
            year: body.year || '2026',
            imdbId: imdbId || undefined,
            category,
            duration: 'Full Movie',
            channel: 'CinePulse Auto-Repaired',
            servers: allServers.slice(0, 6),
            posterUrl: body.posterUrl,
            published: true,
          });
          if (clean) {
            sharedState.sharedCatalog.unshift(clean);
            if (sharedState.sharedCatalog.length > 8500) {
              sharedState.sharedCatalog.length = 8500;
            }
            updatedItem = clean;
            catalogChanged = true;
          }
        }
        if (updatedItem && catalogChanged) {
          sharedState.catalogRevision += 1;
          ottShelvesCache.clear();
          ytSearchCache.clear();
          saveSharedState();
          broadcastSocial({
            type: 'catalog:upsert',
            item: updatedItem,
            catalogRevision: sharedState.catalogRevision,
          });
        }
      }

      res.json({
        ok: true,
        repaired: allServers.length > 0,
        title: resolved.title || title,
        servers: allServers,
        item: updatedItem,
      });
    } catch (err) {
      res.status(502).json({ ok: false, error: getErrorMessage(err) });
    }
  });

  // Smart Auto-Heal & Dedupe Brain: merges duplicate movies into one card (keeping all backup feeds)
  // and verifies/repairs broken movie streams via MultiMovies + VegaMovies + IMDb exact-match mirrors.
  app.post('/api/movies/verify-health', async (req: Request, res: Response) => {
    try {
      const beforeCount = sharedState.sharedCatalog.length;
      const deduped = deduplicateCinemaItems(sharedState.sharedCatalog);
      const mergedDuplicates = Math.max(0, beforeCount - deduped.length);
      if (mergedDuplicates > 0) {
        sharedState.sharedCatalog = deduped;
      }

      const maxCheck = Math.min(40, Math.max(1, Number((req.body as { limit?: number })?.limit) || 12));
      let repairedCount = 0;
      let checkedCount = 0;
      let deadHiddenCount = 0;
      const repairedIds: string[] = [];
      const hiddenIds: string[] = [];

      const candidateIndices: number[] = [];
      for (let i = 0; i < sharedState.sharedCatalog.length && candidateIndices.length < maxCheck; i++) {
        const it = sharedState.sharedCatalog[i];
        if (!it || it.published === false) continue;
        const cat = (it.category || '').toLowerCase();
        if (cat.includes('live') || cat.includes('cricket') || cat.includes('news') || cat.includes('song') || cat.includes('study')) {
          continue;
        }
        const firstUrl = it.servers?.[0]?.embedUrl || '';
        const isFirstVidRiftOrNeoZen = /(?:embed\.vidrift\.net|streams\.theneozen\.com)/i.test(firstUrl);
        if (isFirstVidRiftOrNeoZen && it.servers.length >= 2) continue;
        candidateIndices.push(i);
      }

      const checkOneIndex = async (i: number) => {
        const it = sharedState.sharedCatalog[i];
        if (!it) return;
        checkedCount++;
        const firstSrv = it.servers?.[0];
        const firstUrl = firstSrv?.embedUrl || '';
        const isFirstManagedProxy = /^\/api\/(?:vegamovies|hdhub4u|filmyfly|stream\/hdplay)\//i.test(firstUrl);
        const isFirstSandboxBlocked = /(?:framextv\.app|vidfast\.vc|nontongo\.win|vidlink\.pro)/i.test(firstUrl);

        let firstStatus: 'ok' | 'dead' | 'mkv' | 'skip' = 'skip';
        if (isFirstManagedProxy) {
          firstStatus = await probeLocalManagedStream(firstUrl, 2800);
          if (firstStatus === 'ok' && it.servers.length >= 2) return;
        } else if (!firstUrl) {
          firstStatus = 'dead';
        } else if (!isFirstSandboxBlocked && firstSrv?.kind === 'iframe' && it.servers.length >= 2) {
          return;
        }

        const itemTmdbId =
          it.id.match(/^n27-(\d{2,10})$/i)?.[1] ||
          it.servers.map((s) => s.embedUrl.match(/embed\.vidrift\.net\/embed\/(?:movie|tv)\/(\d{2,10})/i)?.[1]).find(Boolean) ||
          '';

        const resolved = await Promise.race([
          resolveSameMovieStreams({
            rawUrl: firstUrl,
            title: it.title,
            category: it.category || 'Hindi Dub',
            imdbId: it.imdbId,
            tmdbId: itemTmdbId || undefined,
            year: it.year,
            findMirrors: true,
            saverMode: false,
          }).catch(() => null),
          new Promise<null>((r) => setTimeout(() => r(null), 9000)),
        ]);

        const freshCandidates: SharedServerItem[] = resolved
          ? [...resolved.directServers, ...resolved.backupServers]
              .filter((s) => !/(?:vidfast\.vc|nontongo\.win|vidlink\.pro)/i.test(s.embedUrl))
              .map((s) => ({
                id: s.id,
                label: s.label,
                embedUrl: s.embedUrl,
                sourceUrl: s.sourceUrl,
                sourceHost: s.sourceHost,
                kind: s.kind,
                quality: s.quality,
              }))
          : [];

        const vidriftFirst = [
          ...freshCandidates.filter((s) => s.kind === 'video'),
          ...freshCandidates.filter((s) => /embed\.vidrift\.net/i.test(s.embedUrl)),
          ...freshCandidates.filter((s) => /streams\.theneozen\.com/i.test(s.embedUrl)),
          ...freshCandidates.filter(
            (s) =>
              s.kind !== 'video' &&
              !/embed\.vidrift\.net|streams\.theneozen\.com/i.test(s.embedUrl)
          ),
        ];
        const dedupedFresh = vidriftFirst.filter(
          (s, idx, arr) => s.embedUrl && arr.findIndex((x) => x.embedUrl === s.embedUrl) === idx
        );

        const existingClean = it.servers.filter(
          (s) =>
            !(firstStatus === 'dead' && s.embedUrl === firstUrl) &&
            !/^\/api\/(?:vegamovies|hdhub4u|filmyfly)\/stream/i.test(s.embedUrl) &&
            !/(?:vidfast\.vc|nontongo\.win|vidlink\.pro)/i.test(s.embedUrl)
        );
        const merged = [
          ...dedupedFresh,
          ...existingClean.filter((old) => !dedupedFresh.some((f) => f.embedUrl === old.embedUrl)),
        ].slice(0, 10);

        if (merged.length > 0) {
          const oldFirst = it.servers[0]?.embedUrl || '';
          const newFirst = merged[0]?.embedUrl || '';
          if (newFirst !== oldFirst || merged.length !== it.servers.length) {
            sharedState.sharedCatalog[i] = { ...it, servers: merged };
            repairedCount++;
            repairedIds.push(it.id);
          }
        } else if (firstStatus === 'dead' || it.servers.length === 0) {
          sharedState.sharedCatalog[i] = { ...it, published: false };
          deadHiddenCount++;
          hiddenIds.push(it.id);
        }
      };

      for (let k = 0; k < candidateIndices.length; k += 4) {
        await Promise.allSettled(candidateIndices.slice(k, k + 4).map(checkOneIndex));
      }

      if (mergedDuplicates > 0 || repairedCount > 0 || deadHiddenCount > 0) {
        sharedState.catalogRevision += 1;
        ottShelvesCache.clear();
        ytSearchCache.clear();
        saveSharedState();
      }

      res.json({
        ok: true,
        beforeCount,
        afterCount: sharedState.sharedCatalog.length,
        mergedDuplicates,
        checkedCount,
        repairedCount,
        deadHiddenCount,
        repairedIds: repairedIds.slice(0, 20),
        hiddenIds: hiddenIds.slice(0, 20),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: getErrorMessage(err) });
    }
  });

  // Zero-latency Stream Pre-Warmer (triggers background CDN resolution + edge byte warm-up so top movies start in <300ms)
  const warmStreamEdgeRange = (targetUrl: string) => {
    void safeExternalFetch(
      targetUrl,
      {
        headers: { 'User-Agent': DM_UA, Range: 'bytes=0-65535' },
        signal: AbortSignal.timeout(3500),
      },
      3
    ).catch(() => {});
  };
  const prewarmedShelfStreamUrls = new Map<string, number>();
  let shelfPrewarmRunning = false;
  function scheduleTopShelfStreamPrewarm(items: unknown[]): void {
    if (shelfPrewarmRunning || !Array.isArray(items) || items.length === 0) return;
    const targets: Array<{ url: string; title: string; imdbId?: string; year?: string; category?: string }> = [];
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw as {
        title?: string;
        imdbId?: string;
        year?: string;
        category?: string;
        servers?: Array<{ embedUrl?: string }>;
      };
      const u = rec.servers?.[0]?.embedUrl || '';
      const key = u || rec.imdbId || rec.title || '';
      if (!key) continue;
      const lastWarmed = prewarmedShelfStreamUrls.get(key) ?? 0;
      if (Date.now() - lastWarmed < 20 * 60 * 1000) continue;
      prewarmedShelfStreamUrls.set(key, Date.now());
      targets.push({ url: u, title: rec.title || '', imdbId: rec.imdbId, year: rec.year, category: rec.category });
      if (targets.length >= 10) break;
    }
    if (targets.length === 0) return;
    if (prewarmedShelfStreamUrls.size > 400) prewarmedShelfStreamUrls.clear();
    shelfPrewarmRunning = true;
    void (async () => {
      try {
        for (const t of targets) {
          if (t.url.startsWith('/api/stream/hdplay/')) {
            const km = t.url.match(/\/api\/stream\/hdplay\/([^.?/]+)/i);
            const sM = t.url.match(/[?&]s=(\d+)/i);
            const eM = t.url.match(/[?&]ep=(\d+)/i);
            if (km?.[1]) {
              const info = await resolveHdPlayDirectStream(decodeURIComponent(km[1]), {
                season: sM ? Number(sM[1]) : undefined,
                episode: eM ? Number(eM[1]) : undefined,
              }).catch(() => null);
              if (info?.m3u8Url) warmStreamEdgeRange(info.m3u8Url);
            }
          } else if (t.url.startsWith('/api/vegamovies/stream')) {
            const pMatch = t.url.match(/[?&]path=([^&]+)/i);
            if (pMatch?.[1]) {
              const r = await resolveVegaFastStreamUrl(normalizeVegaPath(decodeURIComponent(pMatch[1])), 0, t.title).catch(() => null);
              if (r?.url) warmStreamEdgeRange(r.url);
            }
          } else if (t.url.startsWith('/api/hdhub4u/stream')) {
            const pMatch = t.url.match(/[?&]path=([^&]+)/i);
            if (pMatch?.[1]) {
              const r = await resolveHdHubFastStreamUrl(normalizeVegaPath(decodeURIComponent(pMatch[1])), 0, t.title).catch(() => null);
              if (r?.url) warmStreamEdgeRange(r.url);
            }
          }
          // Pre-resolve the verified mirror list in memory so clicking any top movie starts with zero wait
          if (t.title) {
            await resolveSameMovieStreams({
              rawUrl: t.url,
              title: t.title,
              category: t.category || 'Hindi Dub',
              imdbId: t.imdbId,
              year: t.year,
              findMirrors: true,
              saverMode: false,
            }).catch(() => null);
          }
          await new Promise((r) => setTimeout(r, 200));
        }
      } finally {
        shelfPrewarmRunning = false;
      }
    })();
  }
  app.get('/api/stream/prewarm', (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const rawPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    const rawTitle = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    const qIdx = Math.max(0, Math.min(4, Number(req.query.q) || 0));
    const tMatch = rawUrl.match(/[?&]title=([^&]+)/i);
    const titleHint = rawTitle || (tMatch?.[1] ? decodeURIComponent(tMatch[1]) : undefined);
    if (rawPath) {
      const postPath = normalizeVegaPath(rawPath);
      if (postPath && postPath !== '/') {
        void resolveVegaFastStreamUrl(postPath, qIdx, titleHint)
          .then((r) => {
            if (r?.url) warmStreamEdgeRange(r.url);
          })
          .catch(() => {});
      }
    } else if (rawUrl.startsWith('/api/stream/hdplay/')) {
      const km = rawUrl.match(/\/api\/stream\/hdplay\/([^.?/]+)/i);
      const sM = rawUrl.match(/[?&]s=(\d+)/i);
      const eM = rawUrl.match(/[?&]ep=(\d+)/i);
      if (km?.[1]) {
        void resolveHdPlayDirectStream(decodeURIComponent(km[1]), {
          season: sM ? Number(sM[1]) : undefined,
          episode: eM ? Number(eM[1]) : undefined,
        })
          .then((info) => {
            if (info?.m3u8Url) warmStreamEdgeRange(info.m3u8Url);
          })
          .catch(() => {});
      }
    } else if (rawUrl.startsWith('/api/vegamovies/stream')) {
      const pMatch = rawUrl.match(/[?&]path=([^&]+)/i);
      const qMatch = rawUrl.match(/[?&]q=(\d+)/i);
      if (pMatch?.[1]) {
        const postPath = normalizeVegaPath(decodeURIComponent(pMatch[1]));
        const idx = qMatch?.[1] ? Number(qMatch[1]) : qIdx;
        if (postPath && postPath !== '/') {
          void resolveVegaFastStreamUrl(postPath, idx, titleHint)
            .then((r) => {
              if (r?.url) warmStreamEdgeRange(r.url);
            })
            .catch(() => {});
        }
      }
    } else if (rawUrl.startsWith('/api/hdhub4u/stream')) {
      const pMatch = rawUrl.match(/[?&]path=([^&]+)/i);
      const qMatch = rawUrl.match(/[?&]q=(\d+)/i);
      if (pMatch?.[1]) {
        const postPath = normalizeVegaPath(decodeURIComponent(pMatch[1]));
        const idx = qMatch?.[1] ? Number(qMatch[1]) : qIdx;
        if (postPath && postPath !== '/') {
          void resolveHdHubFastStreamUrl(postPath, idx, titleHint)
            .then((r) => {
              if (r?.url) warmStreamEdgeRange(r.url);
            })
            .catch(() => {});
        }
      }
    } else if (rawUrl.startsWith('/api/filmyfly/stream')) {
      const idMatch = rawUrl.match(/[?&]id=([^&]+)/i);
      const qMatch = rawUrl.match(/[?&]q=(\d+)/i);
      if (idMatch?.[1]) {
        const ffId = decodeURIComponent(idMatch[1]);
        const idx = qMatch?.[1] ? Number(qMatch[1]) : qIdx;
        void resolveFilmyFlyFastStreamUrl(ffId, idx, titleHint)
          .then((r) => {
            if (r?.url) warmStreamEdgeRange(r.url);
          })
          .catch(() => {});
      }
    } else if (/archive\.org\/(?:embed|details)\/([^/?#]+)/i.test(rawUrl)) {
      const m = rawUrl.match(/archive\.org\/(?:embed|details)\/([^/?#]+)/i);
      if (m?.[1]) {
        const iaId = decodeURIComponent(m[1]);
        void fetchArchiveDirectMedia(iaId)
          .then((media) => {
            const file = media.fastMp4File || media.mp4File;
            if (file) {
              const mp4Url = `https://archive.org/download/${encodeURIComponent(iaId)}/${file
                .split('/')
                .map(encodeURIComponent)
                .join('/')}`;
              warmStreamEdgeRange(mp4Url);
            }
          })
          .catch(() => {});
      }
    } else if (/archive\.org\/download\//i.test(rawUrl)) {
      warmStreamEdgeRange(rawUrl);
    } else if (rawUrl) {
      const dmId = extractDailymotionIdFromUrl(rawUrl);
      if (dmId) {
        void fetchDailymotionHlsUrl(dmId).catch(() => {});
      } else {
        const pt = extractPeerTubeTarget(rawUrl);
        if (pt) {
          void fetchPeerTubeMetadataAndDirectStreams(pt.host, pt.id).catch(() => {});
        } else if (/^https?:\/\//i.test(rawUrl) && /\.(mp4|m3u8|webm)/i.test(rawUrl)) {
          warmStreamEdgeRange(rawUrl);
        }
      }
    }
    res.json({ ok: true });
  });

  // Safe Link Metadata & Direct Stream Auto-Fill (YouTube, PeerTube, Dailymotion, Vimeo, Archive)
  app.get('/api/stream/metadata', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ error: 'Missing url parameter.' });
      return;
    }

    try {
      await assertSafeExternalUrl(rawUrl);

      const ytId = extractYoutubeIdFromUrl(rawUrl);
      if (ytId) {
        let title = '';
        let posterUrl = `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
        try {
          const oe = await fetch(
            `https://www.youtube.com/oembed?url=${encodeURIComponent(
              `https://www.youtube.com/watch?v=${ytId}`
            )}&format=json`
          );
          if (oe.ok) {
            const oeData = (await oe.json()) as { title?: string; thumbnail_url?: string };
            if (oeData.title) title = sanitizeExternalTitle(oeData.title);
            if (oeData.thumbnail_url) posterUrl = oeData.thumbnail_url;
          }
        } catch {
          // Ignore oEmbed failure
        }
        if (!title) {
          try {
            const watchRes = await fetch(`https://www.youtube.com/watch?v=${ytId}`, {
              headers: { 'User-Agent': 'Mozilla/5.0' },
            });
            if (watchRes.ok) {
              const html = await watchRes.text();
              const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
              if (titleMatch?.[1]) {
                title = sanitizeExternalTitle(titleMatch[1].replace(/\s*-\s*YouTube\s*$/i, ''));
              }
            }
          } catch {
            // Ignore HTML fallback failure
          }
        }
        res.json({
          title,
          posterUrl,
          duration: 'HD',
          directServers: [],
        });
        return;
      }

      if (/vegamovies\d*\.[a-z.]{2,}/i.test(rawUrl)) {
        const postPath = normalizeVegaPath(rawUrl);
        const vegaDetails = await resolveVegaPostDetails(postPath);
        if (vegaDetails) {
          const directServers: ResolvedStreamServer[] = [];
          if (vegaDetails.hdPlayEmbed) {
            const isDirectHp = vegaDetails.hdPlayEmbed.embedUrl.startsWith('/api/stream/hdplay/');
            directServers.push({
              id: `srv-vega-hp-${vegaDetails.imdbId || 'hd'}`,
              label: isDirectHp ? 'Server 1 · Direct HLS (Multi-Audio · No Block)' : 'Server 1 · Adaptive HLS (Multi-Audio)',
              embedUrl: vegaDetails.hdPlayEmbed.embedUrl,
              sourceUrl: vegaDetails.hdPlayEmbed.sourceUrl,
              sourceHost: isDirectHp ? 'openframe-direct' : getCurrentHdPlayOrigin().replace(/^https?:\/\//i, ''),
              kind: isDirectHp ? 'video' : 'iframe',
              quality: '1080p',
              ...(isDirectHp ? { codec: 'HLS' } : {}),
            });
          }
          vegaDetails.nexdriveLinks.slice(0, 3).forEach((link, idx) => {
            directServers.push({
              id: `srv-vega-dl-${idx}`,
              label: `${link.label} · Direct Stream`,
              embedUrl: `/api/vegamovies/stream?path=${encodeURIComponent(postPath)}&q=${idx}&title=${encodeURIComponent(vegaDetails.title)}`,
              sourceUrl: vegaDetails.hdPlayEmbed?.sourceUrl || link.url,
              sourceHost: 'vegamovies',
              kind: 'video',
              quality: link.label.match(/480p|720p|1080p|2160p|370MB|1GB|1\.8GB/i)?.[0] || 'HD',
            });
          });
          res.json({
            title: vegaDetails.title,
            posterUrl: vegaDetails.posterUrl,
            duration: vegaDetails.isSeries ? 'Full Series' : 'Full Movie',
            year: vegaDetails.year,
            description: vegaDetails.description,
            directServers,
          });
          return;
        }
      }

      if (/hdhub4u\.[a-z.]{2,}/i.test(rawUrl)) {
        const postPath = normalizeVegaPath(rawUrl);
        const hubDetails = await resolveHdHubPostDetails(postPath);
        if (hubDetails) {
          const directServers: ResolvedStreamServer[] = [];
          if (hubDetails.hdPlayEmbed) {
            const isDirectHp = hubDetails.hdPlayEmbed.embedUrl.startsWith('/api/stream/hdplay/');
            directServers.push({
              id: `srv-hdhub-hp-${hubDetails.imdbId || 'hd'}`,
              label: isDirectHp ? 'Server 1 · Direct HLS (Multi-Audio · No Block)' : 'Server 1 · Adaptive HLS (Multi-Audio)',
              embedUrl: hubDetails.hdPlayEmbed.embedUrl,
              sourceUrl: hubDetails.hdPlayEmbed.sourceUrl,
              sourceHost: isDirectHp ? 'openframe-direct' : getCurrentHdPlayOrigin().replace(/^https?:\/\//i, ''),
              kind: isDirectHp ? 'video' : 'iframe',
              quality: '1080p',
              ...(isDirectHp ? { codec: 'HLS' } : {}),
            });
          }
          if (hubDetails.watchEmbedUrl) {
            directServers.push({
              id: `srv-hdhub-watch-${Buffer.from(postPath).toString('base64url').slice(0, 8)}`,
              label: 'Watch Online · Mirror Stream',
              embedUrl: hubDetails.watchEmbedUrl,
              sourceUrl: hubDetails.watchEmbedUrl,
              sourceHost: 'vidaraa',
              kind: 'iframe',
              quality: 'HD',
            });
          }
          hubDetails.directLinks.slice(0, 3).forEach((link, idx) => {
            directServers.push({
              id: `srv-hdhub-dl-${idx}`,
              label: `${link.label} · Direct Stream`,
              embedUrl: `/api/hdhub4u/stream?path=${encodeURIComponent(postPath)}&q=${idx}&title=${encodeURIComponent(hubDetails.title)}`,
              sourceUrl: hubDetails.hdPlayEmbed?.sourceUrl || link.url,
              sourceHost: 'hdhub4u',
              kind: 'video',
              quality: link.quality,
            });
          });
          res.json({
            title: hubDetails.title,
            posterUrl: hubDetails.posterUrl,
            duration: hubDetails.isSeries ? 'Full Series' : 'Full Movie',
            year: hubDetails.year,
            description: hubDetails.description,
            directServers,
          });
          return;
        }
      }

      const hdPlayMatch = rawUrl.match(/hdplay4u\.[a-z.]{2,}\/(?:watch\/|series\/)?(tt\d{6,10})/i);
      if (hdPlayMatch?.[1]) {
        const imdbId = hdPlayMatch[1].toLowerCase();
        const found = await fetchHdPlay4uCatalog({ q: imdbId, page: 1 }).catch(() => ({
          items: [],
          hasMore: false,
          pages: 1,
        }));
        const matched = (found.items ?? []).find((it) => it.id === `hp4u-${imdbId}`) ?? found.items?.[0];
        if (matched) {
          res.json({
            title: matched.title,
            posterUrl: matched.posterUrl,
            duration: matched.duration || 'Full Movie',
            year: matched.year,
            description: matched.description,
            directServers: matched.servers,
          });
          return;
        }
        // Fallback: parse title & poster directly from watch page HTML
        try {
          const activeHpOrigin = await resolveActiveHdPlayDomain().catch(() => getCurrentHdPlayOrigin());
          const pageRes = await fetch(`${activeHpOrigin}/watch/${imdbId}`, {
            headers: { 'User-Agent': DM_UA },
            signal: AbortSignal.timeout(6000),
          });
          if (pageRes.ok) {
            const html = await pageRes.text();
            const ogTitle = html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i)?.[1] ?? '';
            const ogImg = html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i)?.[1] ?? '';
            const cleanPageTitle = ogTitle
              .replace(/\s*[·—-]\s*HDPlay4u.*$/i, '')
              .replace(/\s*\(\d{4}\).*$/i, '')
              .trim();
            res.json({
              title: cleanPageTitle || `Movie ${imdbId}`,
              posterUrl: ogImg || undefined,
              duration: 'Full Movie',
              directServers: [],
            });
            return;
          }
        } catch {
          // Ignore watch page scrape failure
        }
      }

      const ptTarget = extractPeerTubeTarget(rawUrl);
      if (ptTarget) {
        const ptInfo = await fetchPeerTubeMetadataAndDirectStreams(ptTarget.host, ptTarget.id);
        if (ptInfo) {
          res.json(ptInfo);
          return;
        }
      }

      const dmId = extractDailymotionIdFromUrl(rawUrl);
      if (dmId) {
        const dmRes = await fetch(
          `https://api.dailymotion.com/video/${encodeURIComponent(
            dmId
          )}?fields=id,title,duration,thumbnail_360_url`
        );
        if (dmRes.ok) {
          const dmData = (await dmRes.json()) as {
            title?: string;
            duration?: number;
            thumbnail_360_url?: string;
          };
          res.json({
            title: dmData.title ? sanitizeExternalTitle(dmData.title) : '',
            posterUrl: dmData.thumbnail_360_url || undefined,
            duration: formatClockDuration(dmData.duration ?? 0),
            directServers: [],
          });
          return;
        }
      }

      const iaMatch = rawUrl.match(/archive\.org\/(?:embed|details)\/([^/?#]+)/i);
      if (iaMatch?.[1]) {
        const iaId = decodeURIComponent(iaMatch[1]);
        const metaRes = await fetch(`https://archive.org/metadata/${encodeURIComponent(iaId)}`);
        if (metaRes.ok) {
          const meta = (await metaRes.json()) as {
            metadata?: { title?: string };
            files?: Array<{ name?: string; height?: string }>;
          };
          const mp4File =
            (meta.files ?? []).find(
              (f) => typeof f.name === 'string' && /\.mp4$/i.test(f.name) && !/\.ia\.mp4$/i.test(f.name)
            ) ?? (meta.files ?? []).find((f) => typeof f.name === 'string' && /\.mp4$/i.test(f.name));
          const directServers: ResolvedStreamServer[] = mp4File?.name
            ? [
                {
                  id: `srv-direct-ia-${iaId}`,
                  label: 'Direct MP4 Stream',
                  embedUrl: `https://archive.org/download/${encodeURIComponent(iaId)}/${mp4File.name
                    .split('/')
                    .map(encodeURIComponent)
                    .join('/')}`,
                  sourceUrl: `https://archive.org/details/${encodeURIComponent(iaId)}`,
                  sourceHost: 'archive.org',
                  kind: 'video',
                  quality: mp4File.height ? `${mp4File.height}p` : 'HD',
                },
              ]
            : [];
          res.json({
            title: meta.metadata?.title ? sanitizeExternalTitle(String(meta.metadata.title)) : '',
            posterUrl: `https://archive.org/services/img/${encodeURIComponent(iaId)}`,
            duration: 'Feature',
            directServers,
          });
          return;
        }
      }

      if (/vimeo\.com/i.test(rawUrl)) {
        const vmRes = await fetch(
          `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(rawUrl)}`
        );
        if (vmRes.ok) {
          const vmData = (await vmRes.json()) as {
            title?: string;
            thumbnail_url?: string;
            duration?: number;
          };
          res.json({
            title: vmData.title ? sanitizeExternalTitle(vmData.title) : '',
            posterUrl: vmData.thumbnail_url || undefined,
            duration: formatClockDuration(vmData.duration ?? 0),
            directServers: [],
          });
          return;
        }
      }

      res.json({ title: '', duration: 'HD', directServers: [] });
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  // Direct Unblocked Multi-Audio HLS Manifest Endpoint for HDPlay4u movies & series (Solves seal PoW + bypasses sandbox blocks)
  app.get('/api/stream/hdplay/:key', async (req: Request, res: Response) => {
    const rawKey = typeof req.params.key === 'string' ? req.params.key.replace(/\.m3u8$/i, '').trim().toLowerCase() : '';
    if (!/^(?:tt\d{6,10}|tmdb-(?:tv|movie)-\d+)$/.test(rawKey)) {
      res.status(400).json({ error: 'Invalid HDPlay4u stream key.' });
      return;
    }
    const seasonNum = typeof req.query.s === 'string' && /^\d+$/.test(req.query.s) ? Number(req.query.s) : undefined;
    const epNum = typeof req.query.ep === 'string' && /^\d+$/.test(req.query.ep) ? Number(req.query.ep) : undefined;
    const isSaver = req.query.saver === '1';

    try {
      const tryFetchManifest = async (forceFresh: boolean): Promise<{ text: string; finalUrl: string; origin: string } | null> => {
        const info = await resolveHdPlayDirectStream(rawKey, {
          season: seasonNum,
          episode: epNum,
          forceFresh,
        });
        if (!info) return null;

        const candidates: string[] = [info.m3u8Url];
        for (const rvHost of info.rvHosts) {
          try {
            const u = new URL(info.m3u8Url);
            const rv = new URL(rvHost);
            u.protocol = rv.protocol;
            u.host = rv.host;
            const alt = u.toString();
            if (!candidates.includes(alt)) candidates.push(alt);
          } catch {
            // Skip malformed rv mirror host
          }
        }

        for (const candUrl of candidates) {
          try {
            await assertSafeExternalUrl(candUrl);
            const mRes = await safeExternalFetch(candUrl, {
              headers: {
                'User-Agent': DM_UA,
                Accept: 'application/x-mpegURL, application/vnd.apple.mpegurl, */*',
                Referer: `${info.origin}/`,
                Origin: info.origin,
              },
              signal: AbortSignal.timeout(6500),
            });
            if (!mRes.ok) continue;
            const body = await mRes.text();
            if (body.trimStart().startsWith('#EXTM3U')) {
              return { text: body, finalUrl: mRes.url || candUrl, origin: info.origin };
            }
          } catch {
            // Try next rv CDN host
          }
        }
        return null;
      };

      const resolvedManifest = (await tryFetchManifest(false)) || (await tryFetchManifest(true));
      if (!resolvedManifest) {
        res.status(404).json({ error: 'Direct HDPlay4u HLS stream unavailable.' });
        return;
      }

      const audioMediaLines = resolvedManifest.text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => /^#EXT-X-MEDIA:.*TYPE=AUDIO/i.test(l));
      if (audioMediaLines.length > 0) {
        const hasHi = audioMediaLines.some((line) => {
          const lang = (line.match(/LANGUAGE="([^"]+)"/i)?.[1] || '').trim().toLowerCase();
          const name = (line.match(/NAME="([^"]+)"/i)?.[1] || '').trim();
          return /^(?:hi|hin|hindi|hi-in|hi_in)$/.test(lang) || lang.startsWith('hi-') || /\b(?:hindi|hin|hinglish|ind)\b|हिन्दी|हिंदी/i.test(name);
        });
        if (!hasHi) {
          res.setHeader('X-CinePulse-Audio-Lang', 'non-hindi');
          res.status(404).json({ error: 'Hindi audio track not available for this stream.' });
          return;
        }
      }
      const rewritten = rewriteM3u8Manifest(resolvedManifest.text, resolvedManifest.finalUrl, {
        saver: isSaver,
        maxBandwidthBps: 980_000,
        maxHeight: 480,
        referer: `${resolvedManifest.origin}/`,
        segTag: true,
        proxyBase: getCrossOriginProxyBase(req),
      });
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(rewritten);
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Unblocked Direct HLS Manifest Endpoint for Vidaraa / Vjobaio streams (480p Low-MB + HD, bypasses sandbox & IP lock)
  app.get('/api/stream/vidaraa/:id', async (req: Request, res: Response) => {
    const rawId = typeof req.params.id === 'string' ? req.params.id.replace(/\.m3u8$/i, '') : '';
    if (!/^[a-zA-Z0-9_-]{4,40}$/.test(rawId)) {
      res.status(400).json({ error: 'Invalid Vidaraa stream identifier.' });
      return;
    }
    const rawHost = typeof req.query.host === 'string' ? req.query.host.trim() : 'https://vjobaio.com';
    let hostOrigin = 'https://vjobaio.com';
    try {
      const parsedHost = await assertSafeExternalUrl(rawHost);
      if (/(?:vidaraa|vjobaio|pioqthn)\./i.test(parsedHost.hostname)) {
        hostOrigin = parsedHost.origin;
      }
    } catch {
      hostOrigin = 'https://vjobaio.com';
    }
    const isSaver = req.query.saver === '1';

    try {
      let info = await resolveVidaraaHlsStream(`${hostOrigin}/e/${rawId}`, false);
      if (!info) {
        info = await resolveVidaraaHlsStream(`${hostOrigin}/e/${rawId}`, true);
      }
      if (!info) {
        res.status(404).json({ error: 'Direct Vidaraa HLS stream unavailable.' });
        return;
      }
      let manifestRes = await safeExternalFetch(info.streamingUrl, {
        headers: {
          'User-Agent': DM_UA,
          Accept: 'application/x-mpegURL, application/vnd.apple.mpegurl, */*',
          Referer: `${info.origin}/`,
          Origin: info.origin,
        },
        signal: AbortSignal.timeout(7000),
      });
      if (!manifestRes.ok) {
        info = await resolveVidaraaHlsStream(`${hostOrigin}/e/${rawId}`, true);
        if (!info) {
          res.status(404).json({ error: 'Direct Vidaraa HLS stream unavailable.' });
          return;
        }
        manifestRes = await safeExternalFetch(info.streamingUrl, {
          headers: {
            'User-Agent': DM_UA,
            Accept: 'application/x-mpegURL, application/vnd.apple.mpegurl, */*',
            Referer: `${info.origin}/`,
            Origin: info.origin,
          },
          signal: AbortSignal.timeout(7000),
        });
      }
      if (!manifestRes.ok) {
        res.status(502).json({ error: 'Upstream Vidaraa playlist unavailable.' });
        return;
      }
      const text = await manifestRes.text();
      if (!text.includes('#EXTM3U')) {
        res.status(502).json({ error: 'Invalid Vidaraa HLS playlist.' });
        return;
      }
      const rewritten = rewriteM3u8Manifest(text, manifestRes.url || info.streamingUrl, {
        saver: isSaver,
        maxBandwidthBps: 980_000,
        maxHeight: 480,
        referer: `${info.origin}/`,
        segTag: true,
        proxyBase: getCrossOriginProxyBase(req),
      });
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(rewritten);
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Unblocked Direct HLS Manifest Endpoint for Dailymotion streams (bypasses geo-blocks & iframe bans)
  app.get('/api/stream/dm-hls/:id', async (req: Request, res: Response) => {
    const rawId = typeof req.params.id === 'string' ? req.params.id.replace(/\.m3u8$/i, '') : '';
    if (!/^[a-zA-Z0-9]{4,24}$/.test(rawId)) {
      res.status(400).json({ error: 'Invalid stream identifier.' });
      return;
    }

    try {
      let manifest = await fetchVerifiedDailymotionHlsManifest(rawId, false);
      if (!manifest) {
        manifest = await fetchVerifiedDailymotionHlsManifest(rawId, true);
      }
      if (!manifest) {
        res.status(404).json({ error: 'Direct HLS manifest unavailable for this stream.' });
        return;
      }
      const isSaver = req.query.saver === '1';
      const rewritten = rewriteM3u8Manifest(manifest.text, manifest.finalUrl, {
        saver: isSaver,
        maxBandwidthBps: 900_000,
        maxHeight: 480,
        referer: 'https://www.dailymotion.com/',
        segTag: true,
        proxyBase: getCrossOriginProxyBase(req),
      });
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(rewritten);
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // SSRF-Safe Direct Video & HLS Proxy (plays CORS-restricted or geo-signed MP4/M3U8/TS streams cleanly)
  app.get('/api/stream/proxy', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ error: 'Missing stream url parameter.' });
      return;
    }

    // Use a generous 22s connect timeout for 3G/4G mobile networks + client-close abort so long video streams never get killed prematurely
    const controller = new AbortController();
    const connectTimer = setTimeout(() => controller.abort(), 22000);
    req.on('close', () => {
      clearTimeout(connectTimer);
      controller.abort();
    });

    try {
      const headers: Record<string, string> = {
        'User-Agent': DM_UA,
      };
      let refererForManifest = '';
      const rawRef = typeof req.query.ref === 'string' ? req.query.ref.trim() : '';
      if (rawRef) {
        try {
          const safeRef = await assertSafeExternalUrl(rawRef);
          headers.Referer = `${safeRef.origin}/`;
          headers.Origin = safeRef.origin;
          refererForManifest = `${safeRef.origin}/`;
        } catch {
          // Ignore invalid optional referer
        }
      }
      if (!headers.Referer) {
        if (/dailymotion\.com|dmcdn\.net/i.test(rawUrl)) {
          headers.Referer = 'https://www.dailymotion.com/';
          headers.Origin = 'https://www.dailymotion.com';
          refererForManifest = 'https://www.dailymotion.com/';
        } else if (/vjobaio|vidaraa|pioqthn|s1q2105/i.test(rawUrl)) {
          headers.Referer = 'https://vjobaio.com/';
          headers.Origin = 'https://vjobaio.com';
          refererForManifest = 'https://vjobaio.com/';
        } else if (/filebin\.net/i.test(rawUrl)) {
          headers.Cookie = 'verified=2024-05-24';
        }
      }
      if (typeof req.headers.range === 'string') {
        headers.Range = req.headers.range;
      }

      const upstream = await safeExternalFetch(rawUrl, {
        headers,
        signal: controller.signal,
      });
      clearTimeout(connectTimer);

      const contentType = (upstream.headers.get('content-type') ?? '').toLowerCase();
      const isSeg = req.query.seg === '1';
      const isPlaylistHint = req.query.pl === '1';
      const isSaver = req.query.saver === '1';
      const looksLikeM3u8 =
        isPlaylistHint ||
        contentType.includes('mpegurl') ||
        /\.m3u8(\?|$|#)/i.test(upstream.url || rawUrl) ||
        /\.m3u8(\?|$|#)/i.test(rawUrl);

      if (looksLikeM3u8) {
        const text = await upstream.text();
        if (!text.trimStart().startsWith('#EXTM3U') && !contentType.includes('mpegurl')) {
          res.status(415).json({ error: 'Upstream URL did not return a valid HLS playlist.' });
          return;
        }
        const rewritten = rewriteM3u8Manifest(text, upstream.url || rawUrl, {
          saver: isSaver,
          maxBandwidthBps: 980_000,
          maxHeight: 480,
          referer: refererForManifest || 'https://hdplay4u.net/',
          segTag: true,
          proxyBase: getCrossOriginProxyBase(req),
        });
        res.status(upstream.status);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(rewritten);
        return;
      }

      if (!upstream.body) {
        res.status(upstream.status).end();
        return;
      }

      const readHeadAndBody = async (): Promise<{
        reader: ReadableStreamDefaultReader<Uint8Array>;
        head: Uint8Array;
        doneAfterHead: boolean;
      }> => {
        const reader = upstream.body!.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        let doneAfterHead = false;
        while (total < 16) {
          const { done, value } = await reader.read();
          if (done) {
            doneAfterHead = true;
            break;
          }
          if (value && value.byteLength > 0) {
            chunks.push(value);
            total += value.byteLength;
          }
        }
        const head = chunks.length === 1 ? chunks[0] : new Uint8Array(Buffer.concat(chunks.map((c) => Buffer.from(c))));
        return { reader, head, doneAfterHead };
      };

      const isSpoofedOrTextType =
        contentType.includes('text/') ||
        contentType.includes('javascript') ||
        contentType.includes('application/json') ||
        contentType.startsWith('image/') ||
        contentType.startsWith('font/') ||
        contentType.includes('woff');

      if (!isSeg && isSpoofedOrTextType) {
        const { reader, head, doneAfterHead } = await readHeadAndBody();
        const headAscii = Buffer.from(head.slice(0, 64)).toString('utf8').trimStart();
        if (headAscii.startsWith('#EXTM3U')) {
          const restChunks: Buffer[] = [Buffer.from(head)];
          let totalBytes = head.byteLength;
          if (!doneAfterHead) {
            while (totalBytes < 4 * 1024 * 1024) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value) {
                restChunks.push(Buffer.from(value));
                totalBytes += value.byteLength;
              }
            }
          }
          await reader.cancel().catch(() => {});
          const fullText = Buffer.concat(restChunks).toString('utf8');
          const rewritten = rewriteM3u8Manifest(fullText, upstream.url || rawUrl, {
            saver: isSaver,
            maxBandwidthBps: 980_000,
            maxHeight: 480,
            referer: refererForManifest || 'https://hdplay4u.net/',
            segTag: true,
            proxyBase: getCrossOriginProxyBase(req),
          });
          res.status(upstream.status);
          res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.send(rewritten);
          return;
        }
        await reader.cancel().catch(() => {});
        res.status(415).json({ error: 'Target URL is not a direct audio/video media stream.' });
        return;
      }

      if (
        !isSeg &&
        contentType !== '' &&
        !contentType.startsWith('video/') &&
        !contentType.startsWith('audio/') &&
        !contentType.includes('mp2t') &&
        !contentType.includes('octet-stream')
      ) {
        res.status(415).json({ error: 'Target URL is not a direct audio/video media stream.' });
        return;
      }

      const { reader, head, doneAfterHead } = await readHeadAndBody();
      if (head.byteLength === 0 || isArchiveOrHtmlMagic(head)) {
        await reader.cancel().catch(() => {});
        res.status(415).json({ error: 'Upstream returned HTML, JSON, or an archive instead of media.' });
        return;
      }

      const isEbmlMatroska =
        head.byteLength >= 4 &&
        head[0] === 0x1a &&
        head[1] === 0x45 &&
        head[2] === 0xdf &&
        head[3] === 0xa3;
      const isNativeMediaType =
        contentType.startsWith('video/') ||
        contentType.startsWith('audio/') ||
        contentType.includes('mp2t');
      const normalizedCtype =
        isSeg && !isNativeMediaType
          ? 'video/mp2t'
          : isEbmlMatroska || contentType.includes('mkv') || contentType.includes('matroska')
          ? 'video/webm'
          : isNativeMediaType
          ? contentType
          : isSeg
          ? 'video/mp2t'
          : 'video/mp4';

      res.status(upstream.status);
      res.setHeader('Content-Type', normalizedCtype);
      if (isEbmlMatroska || contentType.includes('mkv') || contentType.includes('matroska')) {
        res.setHeader('X-CinePulse-Container', 'mkv');
      }
      const acceptRanges = upstream.headers.get('accept-ranges');
      if (acceptRanges || normalizedCtype.startsWith('video/')) {
        res.setHeader('Accept-Ranges', acceptRanges || 'bytes');
      }
      const contentLen = upstream.headers.get('content-length');
      if (contentLen) res.setHeader('Content-Length', contentLen);
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
      if (isSeg || /\.(ts|m4s|woff2?)(\?|$)/i.test(rawUrl) || contentType.includes('mp2t')) {
        res.setHeader('Cache-Control', 'public, max-age=300');
      }

      let clientClosed = false;
      req.on('close', () => {
        clientClosed = true;
        void reader.cancel().catch(() => {});
      });

      const writeChunk = async (chunk: Uint8Array): Promise<void> => {
        if (clientClosed || res.destroyed) return;
        const ok = res.write(Buffer.from(chunk));
        if (!ok) {
          await new Promise<void>((resolve) => {
            const onDone = () => {
              res.off('drain', onDone);
              res.off('close', onDone);
              resolve();
            };
            res.once('drain', onDone);
            res.once('close', onDone);
          });
        }
      };

      await writeChunk(head);
      if (!doneAfterHead) {
        while (!clientClosed && !res.destroyed) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            await writeChunk(value);
          }
        }
      }
      if (!res.destroyed && !res.writableEnded) {
        res.end();
      }
    } catch (err) {
      clearTimeout(connectTimer);
      if (!res.headersSent) {
        res.status(502).json({ error: getErrorMessage(err) });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Real Movie / Series Poster Resolver (verifies original artwork via URL -> IMDb -> iTunes -> Wikipedia -> optional TMDB/OMDb)
  const posterResolveCache = new Map<string, { resolvedUrl: string | null; expiresAt: number }>();
  const posterResolveInflight = new Map<string, Promise<string | null>>();

  const cleanPosterTitle = (rawTitle: string): string =>
    rawTitle
      .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
      .replace(
        /\b(?:19\d{2}|20\d{2}|hindi\s*dub(?:bed)?|dual\s*audio|full\s*movie|official|hd\s*stream|hdtc|hdts|hdcam|camrip|hdrip|webrip|web-dl|bluray|brrip|dvdrip|x264|x265|hevc|1080p|720p|480p|360p|2160p|4k|uhd|south\s*hindi|bollywood|hollywood|bhojpuri|punjabi|episode|season|part\s*\d+|s\d+e\d+|clean|org|esub|msub)\b/gi,
        ' '
      )
      .replace(/[·|:/\\–—-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const tryFetchVerifiedImage = async (
    candidateUrl: string
  ): Promise<{ contentType: string; buffer: Buffer } | null> => {
    try {
      const safe = await assertSafeExternalUrl(candidateUrl);
      const upstream = await safeExternalFetch(
        safe.toString(),
        {
          headers: {
            'User-Agent': DM_UA,
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
            Referer: `${safe.origin}/`,
          },
          signal: AbortSignal.timeout(4500),
        },
        3
      );
      if (!upstream.ok) return null;
      const ctype = (upstream.headers.get('content-type') || '').toLowerCase();
      if (!ctype.startsWith('image/') && !ctype.includes('octet-stream')) return null;
      const arrBuf = await upstream.arrayBuffer();
      if (arrBuf.byteLength < 800 || arrBuf.byteLength > 8 * 1024 * 1024) return null;
      return {
        contentType: ctype.startsWith('image/') ? ctype : 'image/jpeg',
        buffer: Buffer.from(arrBuf),
      };
    } catch {
      return null;
    }
  };

  const discoverRealPosterUrl = async (opts: {
    title: string;
    year: string;
    imdbId: string;
    category: string;
    explicitUrl: string;
  }): Promise<string | null> => {
    const cleanTitle = cleanPosterTitle(opts.title);
    const shortWords = cleanTitle
      .split(/\s+/)
      .filter((w) => w.length >= 2)
      .slice(0, 4)
      .join(' ');
    const imdbDigits = opts.imdbId.match(/^tt\d{6,10}$/i)?.[0]?.toLowerCase() || '';

    // 1. Verify explicit poster URL if provided
    if (
      opts.explicitUrl &&
      /^https?:\/\//i.test(opts.explicitUrl) &&
      !opts.explicitUrl.includes('cinema_hero_scifi') &&
      !opts.explicitUrl.includes('cinema_nature_forest') &&
      !opts.explicitUrl.includes('cinema_cosmos_nebula') &&
      !opts.explicitUrl.includes('cinema_ocean_expedition')
    ) {
      const check = await tryFetchVerifiedImage(opts.explicitUrl);
      if (check) return opts.explicitUrl;
    }

    // 2. IMDb public suggestion endpoint (by IMDb ID first, then cleaned title)
    const imdbQueries: string[] = [];
    if (imdbDigits) imdbQueries.push(imdbDigits);
    if (cleanTitle) imdbQueries.push(cleanTitle);
    if (shortWords && shortWords !== cleanTitle) imdbQueries.push(shortWords);

    for (const q of imdbQueries) {
      const slug = q
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .trim()
        .replace(/\s+/g, '_');
      if (!slug) continue;
      const firstChar = /^[a-z0-9]/.test(slug) ? slug[0] : 'a';
      try {
        const res = await fetch(
          `https://v3.sg.media-imdb.com/suggestion/${firstChar}/${encodeURIComponent(slug)}.json`,
          {
            headers: { 'User-Agent': DM_UA, Accept: 'application/json' },
            signal: AbortSignal.timeout(5500),
          }
        );
        if (res.ok) {
          const json = (await res.json()) as {
            d?: Array<{
              id?: string;
              l?: string;
              y?: number;
              qid?: string;
              i?: { imageUrl?: string };
            }>;
          };
          const rows = Array.isArray(json.d) ? json.d : [];
          if (rows.length > 0) {
            const targetWords = cleanTitle.toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
            const sorted = rows
              .filter((r) => typeof r.i?.imageUrl === 'string' && /^https?:\/\//i.test(r.i.imageUrl))
              .sort((a, b) => {
                const score = (row: typeof a) => {
                  let s = 0;
                  if (imdbDigits && row.id?.toLowerCase() === imdbDigits) s += 100;
                  const titleL = (row.l || '').toLowerCase();
                  if (cleanTitle && titleL === cleanTitle.toLowerCase()) s += 30;
                  const hits = targetWords.filter((w) => titleL.includes(w)).length;
                  s += hits * 6;
                  if (opts.year && row.y && String(row.y) === opts.year) s += 12;
                  if (row.qid === 'movie' || row.qid === 'tvSeries' || row.qid === 'tvMovie') s += 4;
                  return s;
                };
                return score(b) - score(a);
              });
            const pick = sorted[0]?.i?.imageUrl;
            if (pick) {
              const sized = pick.replace(/\._V1_.*\.jpg$/i, '._V1_UX500_.jpg');
              return sized;
            }
          }
        }
      } catch {
        // Try next source
      }
    }

    // 3. YTS / Accel official poster + cover lookup
    if (imdbDigits || cleanTitle) {
      try {
        const accelUrl = imdbDigits
          ? `https://movies-api.accel.li/api/v2/movie_details.json?imdb_id=${encodeURIComponent(imdbDigits)}`
          : `https://movies-api.accel.li/api/v2/list_movies.json?query_term=${encodeURIComponent(shortWords || cleanTitle)}&limit=3`;
        const aRes = await fetch(accelUrl, {
          headers: { 'User-Agent': DM_UA, Accept: 'application/json' },
          signal: AbortSignal.timeout(4500),
        });
        if (aRes.ok) {
          const aJson = (await aRes.json()) as {
            data?: {
              movie?: { large_cover_image?: string; medium_cover_image?: string };
              movies?: Array<{ title?: string; large_cover_image?: string; medium_cover_image?: string }>;
            };
          };
          const cover =
            aJson.data?.movie?.large_cover_image ||
            aJson.data?.movie?.medium_cover_image ||
            aJson.data?.movies?.[0]?.large_cover_image ||
            aJson.data?.movies?.[0]?.medium_cover_image;
          if (cover && /^https?:\/\//i.test(cover)) return cover;
        }
      } catch {
        // Continue to next source
      }
    }

    // 4. Optional TMDB / OMDb if configured
    const tmdbKey = process.env.TMDB_API_KEY?.trim();
    if (tmdbKey && cleanTitle) {
      try {
        const tmdbRes = await fetch(
          `https://api.themoviedb.org/3/search/multi?api_key=${encodeURIComponent(
            tmdbKey
          )}&query=${encodeURIComponent(cleanTitle)}${
            opts.year ? `&year=${encodeURIComponent(opts.year)}` : ''
          }`,
          { signal: AbortSignal.timeout(5000) }
        );
        if (tmdbRes.ok) {
          const tData = (await tmdbRes.json()) as {
            results?: Array<{ poster_path?: string; backdrop_path?: string }>;
          };
          const p = tData.results?.find((r) => r.poster_path || r.backdrop_path);
          const relPath = p?.poster_path || p?.backdrop_path;
          if (relPath) return `https://image.tmdb.org/t/p/w500${relPath}`;
        }
      } catch {
        // Continue to iTunes
      }
    }

    const omdbKey = process.env.OMDB_API_KEY?.trim();
    if (omdbKey && (imdbDigits || cleanTitle)) {
      try {
        const omdbUrl = imdbDigits
          ? `https://www.omdbapi.com/?i=${encodeURIComponent(imdbDigits)}&apikey=${encodeURIComponent(omdbKey)}`
          : `https://www.omdbapi.com/?t=${encodeURIComponent(cleanTitle)}${
              opts.year ? `&y=${encodeURIComponent(opts.year)}` : ''
            }&apikey=${encodeURIComponent(omdbKey)}`;
        const oRes = await fetch(omdbUrl, { signal: AbortSignal.timeout(5000) });
        if (oRes.ok) {
          const oData = (await oRes.json()) as { Poster?: string };
          if (oData.Poster && /^https?:\/\//i.test(oData.Poster)) return oData.Poster;
        }
      } catch {
        // Continue to iTunes
      }
    }

    // 4. Apple iTunes Movie / TV Search (high-res official store artwork)
    if (cleanTitle) {
      for (const country of ['IN', 'US']) {
        try {
          const mediaType =
            opts.category.toLowerCase().includes('series') || opts.category.toLowerCase().includes('tv')
              ? 'tvShow'
              : 'movie';
          const itRes = await fetch(
            `https://itunes.apple.com/search?media=${mediaType}&country=${country}&limit=5&term=${encodeURIComponent(
              shortWords || cleanTitle
            )}`,
            { signal: AbortSignal.timeout(5000) }
          );
          if (itRes.ok) {
            const itJson = (await itRes.json()) as {
              results?: Array<{
                trackName?: string;
                collectionName?: string;
                releaseDate?: string;
                artworkUrl100?: string;
              }>;
            };
            const list = Array.isArray(itJson.results) ? itJson.results : [];
            const words = cleanTitle.toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
            const matched = list.find((r) => {
              const name = (r.trackName || r.collectionName || '').toLowerCase();
              const hits = words.filter((w) => name.includes(w)).length;
              return hits >= Math.max(1, Math.ceil(words.length * 0.6));
            });
            if (matched?.artworkUrl100) {
              return matched.artworkUrl100.replace(/100x100bb/i, '600x600bb');
            }
          }
        } catch {
          // Try next country/source
        }
      }
    }

    // 5. Wikipedia REST Summary thumbnail (reliable for classic/notable titles like Animal Farm, etc.)
    if (cleanTitle) {
      const wikiVariants = [
        opts.year ? `${cleanTitle} (${opts.year} film)` : '',
        `${cleanTitle} (film)`,
        cleanTitle,
      ].filter(Boolean);
      for (const wTitle of wikiVariants) {
        try {
          const wRes = await fetch(
            `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
              wTitle.replace(/\s+/g, '_')
            )}`,
            {
              headers: { 'User-Agent': 'CinePulse/1.0' },
              signal: AbortSignal.timeout(4500),
            }
          );
          if (wRes.ok) {
            const wJson = (await wRes.json()) as {
              type?: string;
              thumbnail?: { source?: string };
              originalimage?: { source?: string };
            };
            const img = wJson.thumbnail?.source || wJson.originalimage?.source;
            if (img && /^https?:\/\//i.test(img) && wJson.type !== 'disambiguation') {
              return img;
            }
          }
        } catch {
          // Ignore Wikipedia fetch error
        }
      }
    }

    return null;
  };

  app.get('/api/poster/resolve', async (req: Request, res: Response) => {
    const rawTitle = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    const rawYear = typeof req.query.year === 'string' ? req.query.year.trim() : '';
    const rawImdbId = typeof req.query.imdbId === 'string' ? req.query.imdbId.trim() : '';
    const rawCategory = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const explicitUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';

    if (!rawTitle && !rawImdbId && !explicitUrl) {
      res.status(400).end();
      return;
    }

    const cacheKey = `${rawImdbId.toLowerCase()}|${cleanPosterTitle(rawTitle).toLowerCase()}|${rawYear}|${explicitUrl}`;
    const now = Date.now();
    const cached = posterResolveCache.get(cacheKey);
    let resolvedUrl: string | null | undefined =
      cached && cached.expiresAt > now ? cached.resolvedUrl : undefined;

    if (resolvedUrl === undefined) {
      let inflight = posterResolveInflight.get(cacheKey);
      if (!inflight) {
        inflight = discoverRealPosterUrl({
          title: rawTitle,
          year: rawYear,
          imdbId: rawImdbId,
          category: rawCategory,
          explicitUrl,
        }).finally(() => {
          posterResolveInflight.delete(cacheKey);
        });
        posterResolveInflight.set(cacheKey, inflight);
      }
      resolvedUrl = await inflight;
      if (posterResolveCache.size > 700) {
        const oldestKey = posterResolveCache.keys().next().value;
        if (oldestKey) posterResolveCache.delete(oldestKey);
      }
      posterResolveCache.set(cacheKey, {
        resolvedUrl,
        expiresAt: Date.now() + (resolvedUrl ? 24 * 60 * 60 * 1000 : 2 * 60 * 1000),
      });
    }

    if (!resolvedUrl) {
      res.status(404).end();
      return;
    }

    const isTrustedPosterCdn =
      /^https:\/\/(?:m\.media-amazon\.com|ia\.media-imdb\.com|image\.tmdb\.org|is\d+-ssl\.mzstatic\.com|i\.ytimg\.com|archive\.org|upload\.wikimedia\.org)\//i.test(
        resolvedUrl
      );

    const img = await tryFetchVerifiedImage(resolvedUrl);
    if (!img) {
      if (isTrustedPosterCdn) {
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.redirect(302, resolvedUrl);
        return;
      }
      posterResolveCache.set(cacheKey, {
        resolvedUrl: null,
        expiresAt: Date.now() + 2 * 60 * 1000,
      });
      res.status(404).end();
      return;
    }

    res.setHeader('Content-Type', img.contentType);
    res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    res.send(img.buffer);
  });

  // Rich Netflix / JioHotstar Movie Details (IMDb Rating, Votes, Plot, Director, Backdrop, Actor Headshots + Roles)
  const movieDetailsCache = new Map<string, { expiresAt: number; payload: Record<string, unknown> }>();
  app.get('/api/movie/details', async (req: Request, res: Response) => {
    const rawTitle = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    const rawYear = typeof req.query.year === 'string' ? req.query.year.trim() : '';
    let imdbId = typeof req.query.imdbId === 'string' ? req.query.imdbId.trim().toLowerCase() : '';
    if (!/^tt\d{6,10}$/.test(imdbId)) imdbId = '';

    const cleanTitle = cleanPosterTitle(rawTitle);
    const cacheKey = `${imdbId}|${cleanTitle.toLowerCase()}|${rawYear}`;
    const cached = movieDetailsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ ...cached.payload, cached: true });
      return;
    }

    try {
      let suggestCastNames: string[] = [];
      let suggestPoster: string | undefined;
      let resolvedYear = rawYear;

      // Resolve IMDb ID & star names via public IMDb suggestion endpoint
      if (!imdbId && cleanTitle) {
        imdbId = (await resolveImdbIdByTitle(cleanTitle).catch(() => null)) || '';
      }

      const suggestQuery = imdbId || cleanTitle;
      if (suggestQuery) {
        const slug = suggestQuery.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').trim().replace(/\s+/g, '_');
        if (slug) {
          const fc = /^[a-z0-9]/.test(slug) ? slug[0] : 'a';
          const sRes = await fetch(`https://v3.sg.media-imdb.com/suggestion/${fc}/${encodeURIComponent(slug)}.json`, {
            headers: { 'User-Agent': DM_UA, Accept: 'application/json' },
            signal: AbortSignal.timeout(4500),
          }).catch(() => null);
          if (sRes?.ok) {
            const sJson = (await sRes.json().catch(() => ({}))) as {
              d?: Array<{ id?: string; l?: string; y?: number; s?: string; i?: { imageUrl?: string } }>;
            };
            const hit =
              (imdbId ? sJson.d?.find((r) => r.id?.toLowerCase() === imdbId) : undefined) ??
              sJson.d?.find(
                (r) =>
                  typeof r.id === 'string' &&
                  /^tt\d{6,10}$/.test(r.id) &&
                  r.l &&
                  isSameMovieIdentity(r.l, cleanTitle, {
                    targetYear: rawYear,
                    candidateYear: r.y,
                  })
              );
            if (hit) {
              if (!imdbId && hit.id && /^tt\d{6,10}$/.test(hit.id)) imdbId = hit.id.toLowerCase();
              if (hit.s) {
                suggestCastNames = hit.s
                  .split(',')
                  .map((n) => n.trim())
                  .filter((n) => n.length >= 2);
              }
              if (hit.i?.imageUrl) {
                suggestPoster = hit.i.imageUrl.replace(/\._V1_.*\.jpg$/i, '._V1_UX500_.jpg');
              }
              if (!resolvedYear && hit.y) resolvedYear = String(hit.y);
            }
          }
        }
      }

      let rating: string | undefined;
      let votes: string | undefined;
      let plot: string | undefined;
      let backdropUrl: string | undefined;
      let posterUrl: string | undefined = suggestPoster;
      let director: string | undefined;
      let runtime: string | undefined;
      let genres: string[] = [];
      const castProfiles: Array<{ name: string; role?: string; imageUrl?: string; imdbCode?: string }> = [];

      // Query Accel / YTS details API with full cast + actor headshots + IMDb rating
      const accelLookupUrl = imdbId
        ? `https://movies-api.accel.li/api/v2/movie_details.json?imdb_id=${encodeURIComponent(imdbId)}&with_images=true&with_cast=true`
        : '';
      if (accelLookupUrl) {
        const aRes = await fetch(accelLookupUrl, {
          headers: { 'User-Agent': DM_UA, Accept: 'application/json' },
          signal: AbortSignal.timeout(5000),
        }).catch(() => null);
        if (aRes?.ok) {
          const aJson = (await aRes.json().catch(() => ({}))) as {
            data?: {
              movie?: {
                rating?: number;
                like_count?: number;
                runtime?: number;
                genres?: string[];
                description_full?: string;
                description_intro?: string;
                background_image?: string;
                large_cover_image?: string;
                cast?: Array<{
                  name?: string;
                  character_name?: string;
                  url_small_image?: string;
                  imdb_code?: string;
                }>;
              };
            };
          };
          const mv = aJson.data?.movie;
          if (mv) {
            if (typeof mv.rating === 'number' && mv.rating > 0) rating = mv.rating.toFixed(1);
            if (typeof mv.like_count === 'number' && mv.like_count > 0) votes = mv.like_count.toLocaleString();
            if (typeof mv.runtime === 'number' && mv.runtime > 0) {
              runtime = `${Math.floor(mv.runtime / 60)}h ${mv.runtime % 60}m`;
            }
            if (Array.isArray(mv.genres)) genres = mv.genres.slice(0, 4);
            plot = (mv.description_full || mv.description_intro || '').trim() || undefined;
            backdropUrl = mv.background_image || undefined;
            posterUrl = posterUrl || mv.large_cover_image || undefined;
            if (Array.isArray(mv.cast)) {
              for (const c of mv.cast.slice(0, 12)) {
                if (!c.name) continue;
                castProfiles.push({
                  name: c.name.trim(),
                  role: c.character_name?.trim() || undefined,
                  imageUrl: c.url_small_image && /^https?:\/\//i.test(c.url_small_image) ? c.url_small_image : undefined,
                  imdbCode: c.imdb_code ? `nm${c.imdb_code.replace(/^nm/i, '')}` : undefined,
                });
              }
            }
          }
        }
      }

      // Optional OMDb enrichment if key configured
      const omdbKey = process.env.OMDB_API_KEY?.trim();
      if (omdbKey && (imdbId || cleanTitle) && (!rating || !director || castProfiles.length === 0)) {
        const oUrl = imdbId
          ? `https://www.omdbapi.com/?i=${encodeURIComponent(imdbId)}&apikey=${encodeURIComponent(omdbKey)}`
          : `https://www.omdbapi.com/?t=${encodeURIComponent(cleanTitle)}&apikey=${encodeURIComponent(omdbKey)}`;
        const oRes = await fetch(oUrl, { signal: AbortSignal.timeout(4000) }).catch(() => null);
        if (oRes?.ok) {
          const o = (await oRes.json().catch(() => ({}))) as {
            imdbRating?: string;
            imdbVotes?: string;
            Director?: string;
            Actors?: string;
            Plot?: string;
            Poster?: string;
          };
          if (!rating && o.imdbRating && o.imdbRating !== 'N/A') rating = o.imdbRating;
          if (!votes && o.imdbVotes && o.imdbVotes !== 'N/A') votes = o.imdbVotes;
          if (!director && o.Director && o.Director !== 'N/A') director = o.Director;
          if (!plot && o.Plot && o.Plot !== 'N/A') plot = o.Plot;
          if (!posterUrl && o.Poster && /^https?:\/\//i.test(o.Poster)) posterUrl = o.Poster;
          if (castProfiles.length === 0 && o.Actors && o.Actors !== 'N/A') {
            for (const n of o.Actors.split(',').map((x) => x.trim()).filter(Boolean)) {
              castProfiles.push({ name: n });
            }
          }
        }
      }

      // Merge IMDb suggestion star names & fetch missing actor headshots via IMDb suggest in parallel
      for (const sName of suggestCastNames) {
        if (!castProfiles.some((c) => c.name.toLowerCase() === sName.toLowerCase())) {
          castProfiles.push({ name: sName });
        }
      }
      await Promise.all(
        castProfiles.slice(0, 8).map(async (actor) => {
          if (actor.imageUrl) return;
          const aSlug = actor.name.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').trim().replace(/\s+/g, '_');
          if (!aSlug) return;
          const fc = /^[a-z0-9]/.test(aSlug) ? aSlug[0] : 'a';
          const resActor = await fetch(
            `https://v3.sg.media-imdb.com/suggestion/${fc}/${encodeURIComponent(aSlug)}.json`,
            { headers: { 'User-Agent': DM_UA, Accept: 'application/json' }, signal: AbortSignal.timeout(3500) }
          ).catch(() => null);
          if (resActor?.ok) {
            const aJson = (await resActor.json().catch(() => ({}))) as {
              d?: Array<{ id?: string; l?: string; i?: { imageUrl?: string } }>;
            };
            const hit = aJson.d?.find(
              (r) => typeof r.id === 'string' && r.id.startsWith('nm') && r.i?.imageUrl
            );
            if (hit?.i?.imageUrl) {
              actor.imageUrl = hit.i.imageUrl.replace(/\._V1_.*\.jpg$/i, '._V1_UX220_.jpg');
              if (!actor.imdbCode && hit.id) actor.imdbCode = hit.id;
            }
          }
        })
      );

      if (!posterUrl && cleanTitle) {
        posterUrl = (await discoverRealPosterUrl({
          title: rawTitle,
          year: resolvedYear,
          imdbId,
          category: 'Movie',
          explicitUrl: '',
        }).catch(() => null)) || undefined;
      }

      let tmdbId: string | undefined;
      if (cleanTitle) {
        const net27Hit = await Promise.race([
          resolveNet27TmdbByTitle(cleanTitle).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 2200)),
        ]);
        if (net27Hit?.tmdbId && /^\d{2,10}$/.test(net27Hit.tmdbId)) {
          tmdbId = net27Hit.tmdbId;
        } else {
          const wtvHit = await Promise.race([
            resolveWatchTvTmdbByTitle(cleanTitle).catch(() => null),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 2200)),
          ]);
          if (wtvHit?.tmdbId && /^\d{2,10}$/.test(wtvHit.tmdbId)) {
            tmdbId = wtvHit.tmdbId;
          }
        }
      }

      const payload = {
        imdbId: imdbId || undefined,
        tmdbId: tmdbId || undefined,
        rating,
        votes,
        plot,
        director,
        runtime,
        genres,
        posterUrl,
        backdropUrl: backdropUrl || posterUrl,
        cast: castProfiles.map((c) => c.name).slice(0, 8).join(', ') || undefined,
        castProfiles: castProfiles.slice(0, 10),
      };
      movieDetailsCache.set(cacheKey, { expiresAt: Date.now() + 24 * 60 * 60 * 1000, payload });
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.json(payload);
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // SSRF-Safe Poster / Banner Image Proxy (fixes hotlink-blocked movie posters on 3G/4G and WebView)
  app.get('/api/poster/proxy', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      res.status(400).end();
      return;
    }
    try {
      const parsed = new URL(rawUrl);
      const upstream = await safeExternalFetch(
        rawUrl,
        {
          headers: {
            'User-Agent': DM_UA,
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
            Referer: `${parsed.origin}/`,
          },
          signal: AbortSignal.timeout(8500),
        },
        3
      );
      if (!upstream.ok || !upstream.body) {
        res.status(404).end();
        return;
      }
      const ctype = (upstream.headers.get('content-type') || 'image/jpeg').toLowerCase();
      if (!ctype.startsWith('image/') && !ctype.includes('octet-stream')) {
        res.status(415).end();
        return;
      }
      res.setHeader('Content-Type', ctype.startsWith('image/') ? ctype : 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      const { Readable } = await import('node:stream');
      Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res);
    } catch {
      if (!res.headersSent) res.status(404).end();
    }
  });

  // SSRF-Safe Direct Mobile File Download Endpoint (forces Content-Disposition: attachment for Phone Files / Android DownloadManager)
  app.get('/api/media/download', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const rawTitle = typeof req.query.title === 'string' ? req.query.title.trim() : 'openframe-video';
    if (!rawUrl) {
      res.status(400).json({ error: 'Missing media url parameter.' });
      return;
    }

    const baseSlug =
      rawTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'openframe-video';

    const sendAttachmentHeaders = (mime: string, ext: string, byteLength?: number | string) => {
      const safeFile = `${baseSlug}.${ext}`;
      res.setHeader('Content-Type', mime);
      res.setHeader('Content-Disposition', `attachment; filename="${safeFile}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      if (byteLength !== undefined) {
        res.setHeader('Content-Length', String(byteLength));
      }
    };

    try {
      // Case 1: Built-in open movie demo MP4
      if (rawUrl === '/api/dub/demo-video.mp4') {
        const videoBuffer = await getDemoVideoBuffer();
        sendAttachmentHeaders('video/mp4', 'mp4', videoBuffer.length);
        res.end(videoBuffer);
        return;
      }

      // Case 2: User-uploaded local Reel or Watch Party MP4/WebM (strict path containment)
      const localMatch = rawUrl.match(/^\/api\/party\/media\/([a-f0-9-]+\.(mp4|webm))$/i);
      if (localMatch) {
        const filename = localMatch[1];
        const ext = localMatch[2].toLowerCase() === 'webm' ? 'webm' : 'mp4';
        const baseDir = path.resolve(PARTY_UPLOAD_DIR);
        const resolved = path.resolve(baseDir, filename);
        if (!resolved.startsWith(baseDir + path.sep) || !fs.existsSync(resolved)) {
          res.status(404).json({ error: 'Uploaded video file not found.' });
          return;
        }
        const stat = fs.statSync(resolved);
        sendAttachmentHeaders(ext === 'webm' ? 'video/webm' : 'video/mp4', ext, stat.size);
        fs.createReadStream(resolved).pipe(res);
        return;
      }

      // Case 2A: VegaMovies multi-quality direct stream (/api/vegamovies/stream?path=...&q=...)
      if (rawUrl.startsWith('/api/vegamovies/stream?')) {
        const parsedVega = new URL(rawUrl, 'http://local');
        const vPath = normalizeVegaPath(parsedVega.searchParams.get('path') || '');
        const requestedQ = Math.max(0, Math.min(4, Number(parsedVega.searchParams.get('q')) || 0));
        let upstream: globalThis.Response | null = null;
        for (const tryIdx of [requestedQ, 0, 1, 2].filter((v, i, a) => a.indexOf(v) === i)) {
          const resolvedVega = await resolveVegaFastStreamUrl(vPath, tryIdx);
          if (!resolvedVega) continue;
          const candidate = await safeExternalFetch(resolvedVega.url, {
            headers: { 'User-Agent': DM_UA },
            signal: AbortSignal.timeout(15000),
          }, 4).catch(() => null);
          const candidateType = (candidate?.headers.get('content-type') ?? '').toLowerCase();
          if (candidate && candidate.ok && candidate.body && !candidateType.includes('text/html')) {
            upstream = candidate;
            break;
          }
        }
        if (!upstream || !upstream.body) {
          res.status(404).json({ error: 'Direct stream unavailable for this quality.' });
          return;
        }
        const rawCtype = (upstream.headers.get('content-type') ?? '').toLowerCase();
        const ext = rawCtype.includes('webm') ? 'webm' : 'mp4';
        const contentLen = upstream.headers.get('content-length');
        sendAttachmentHeaders(
          rawCtype.includes('mkv') || rawCtype.includes('matroska') ? 'video/mp4' : rawCtype || 'video/mp4',
          ext,
          contentLen ?? undefined
        );
        const { Readable } = await import('node:stream');
        const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
        req.on('close', () => nodeStream.destroy());
        nodeStream.on('error', () => {
          if (!res.headersSent) res.status(502).end();
          else res.end();
        });
        nodeStream.pipe(res);
        return;
      }

      // Case 2A-3: HDHub4u multi-quality direct stream (/api/hdhub4u/stream?path=...&q=...)
      if (rawUrl.startsWith('/api/hdhub4u/stream?')) {
        const parsedHub = new URL(rawUrl, 'http://local');
        const hPath = normalizeVegaPath(parsedHub.searchParams.get('path') || '');
        const requestedQ = Math.max(0, Math.min(4, Number(parsedHub.searchParams.get('q')) || 0));
        let upstream: globalThis.Response | null = null;
        for (const tryIdx of [requestedQ, 0, 1, 2].filter((v, i, a) => a.indexOf(v) === i)) {
          const resolvedHub = await resolveHdHubFastStreamUrl(hPath, tryIdx);
          if (!resolvedHub) continue;
          const candidate = await safeExternalFetch(resolvedHub.url, {
            headers: { 'User-Agent': DM_UA },
            signal: AbortSignal.timeout(15000),
          }, 4).catch(() => null);
          const candidateType = (candidate?.headers.get('content-type') ?? '').toLowerCase();
          if (candidate && candidate.ok && candidate.body && !candidateType.includes('text/html')) {
            upstream = candidate;
            break;
          }
        }
        if (!upstream || !upstream.body) {
          res.status(404).json({ error: 'Direct HDHub4u stream unavailable for this quality.' });
          return;
        }
        const rawCtype = (upstream.headers.get('content-type') ?? '').toLowerCase();
        const ext = rawCtype.includes('webm') ? 'webm' : 'mp4';
        const contentLen = upstream.headers.get('content-length');
        sendAttachmentHeaders(
          rawCtype.includes('mkv') || rawCtype.includes('matroska') ? 'video/mp4' : rawCtype || 'video/mp4',
          ext,
          contentLen ?? undefined
        );
        const { Readable } = await import('node:stream');
        const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
        req.on('close', () => nodeStream.destroy());
        nodeStream.on('error', () => {
          if (!res.headersSent) res.status(502).end();
          else res.end();
        });
        nodeStream.pipe(res);
        return;
      }

      // Case 2B: Proxied external cloud MP4/WebM URL (/api/stream/proxy?url=...)
      let remoteTargetUrl = rawUrl;
      if (rawUrl.startsWith('/api/stream/proxy?')) {
        const parsedProxy = new URL(rawUrl, 'http://local');
        const innerUrl = parsedProxy.searchParams.get('url')?.trim() ?? '';
        if (!innerUrl) {
          res.status(400).json({ error: 'Missing external target URL.' });
          return;
        }
        remoteTargetUrl = innerUrl;
      }

      // Case 3: Remote public MP4/WebM/audio URL verified against SSRF/private IPs
      const safeUrl = await assertSafeExternalUrl(remoteTargetUrl);
      const dlHeaders: Record<string, string> = { 'User-Agent': DM_UA };
      if (/filebin\.net/i.test(safeUrl.hostname)) {
        dlHeaders.Cookie = 'verified=2024-05-24';
      } else if (/dailymotion\.com|dmcdn\.net/i.test(safeUrl.hostname)) {
        dlHeaders.Referer = 'https://www.dailymotion.com/';
        dlHeaders.Origin = 'https://www.dailymotion.com';
      }
      const upstream = await safeExternalFetch(safeUrl.toString(), {
        headers: dlHeaders,
        signal: AbortSignal.timeout(15000),
      }, 4);
      if (!upstream.ok || !upstream.body) {
        res.status(502).json({ error: 'Remote media source refused download request.' });
        return;
      }

      const contentType = (upstream.headers.get('content-type') ?? '').toLowerCase();
      if (contentType.includes('text/html') || contentType.includes('application/json')) {
        res.status(415).json({ error: 'Remote source returned a web page instead of a video file.' });
        return;
      }

      const ext = contentType.includes('webm') || safeUrl.pathname.toLowerCase().endsWith('.webm')
        ? 'webm'
        : contentType.startsWith('audio/')
        ? 'mp3'
        : 'mp4';
      const contentLen = upstream.headers.get('content-length');
      sendAttachmentHeaders(
        contentType && (contentType.startsWith('video/') || contentType.startsWith('audio/') || contentType.includes('octet-stream'))
          ? contentType
          : 'video/mp4',
        ext,
        contentLen ?? undefined
      );

      const { Readable } = await import('node:stream');
      const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
      req.on('close', () => nodeStream.destroy());
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });
      nodeStream.pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        res.status(400).json({ error: getErrorMessage(err) });
      }
    }
  });

  // Lightweight Download Preflight Check (verifies file is reachable & streamable before triggering browser download)
  app.get('/api/media/download-check', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ ok: false, error: 'Missing media url.' });
      return;
    }
    try {
      if (
        rawUrl === '/api/dub/demo-video.mp4' ||
        /^\/api\/party\/media\/[a-f0-9-]+\.(mp4|webm)$/i.test(rawUrl)
      ) {
        res.json({ ok: true });
        return;
      }
      let targetUrl = rawUrl;
      if (rawUrl.startsWith('/api/vegamovies/stream?')) {
        const parsedVega = new URL(rawUrl, 'http://local');
        const vPath = normalizeVegaPath(parsedVega.searchParams.get('path') || '');
        const qIdx = Math.max(0, Math.min(4, Number(parsedVega.searchParams.get('q')) || 0));
        const resolved = await resolveVegaFastStreamUrl(vPath, qIdx);
        if (!resolved) {
          res.json({ ok: false, error: 'Download mirror unavailable for this quality.' });
          return;
        }
        targetUrl = resolved.url;
      } else if (rawUrl.startsWith('/api/hdhub4u/stream?')) {
        const parsedHub = new URL(rawUrl, 'http://local');
        const hPath = normalizeVegaPath(parsedHub.searchParams.get('path') || '');
        const qIdx = Math.max(0, Math.min(4, Number(parsedHub.searchParams.get('q')) || 0));
        const resolved = await resolveHdHubFastStreamUrl(hPath, qIdx);
        if (!resolved) {
          res.json({ ok: false, error: 'HDHub4u download mirror unavailable for this quality.' });
          return;
        }
        targetUrl = resolved.url;
      } else if (rawUrl.startsWith('/api/stream/proxy?')) {
        targetUrl = new URL(rawUrl, 'http://local').searchParams.get('url')?.trim() ?? '';
      }
      const safeUrl = await assertSafeExternalUrl(targetUrl);
      const probe = await safeExternalFetch(
        safeUrl.toString(),
        {
          headers: { 'User-Agent': DM_UA, Range: 'bytes=0-1023' },
          signal: AbortSignal.timeout(6000),
        },
        4
      );
      const ctype = (probe.headers.get('content-type') ?? '').toLowerCase();
      if (!probe.ok || ctype.includes('text/html') || ctype.includes('application/json')) {
        res.json({ ok: false, error: `Source returned HTTP ${probe.status}` });
        return;
      }
      res.json({
        ok: true,
        contentType: ctype || 'video/mp4',
      });
    } catch (err) {
      res.json({ ok: false, error: getErrorMessage(err) });
    }
  });

  // Multi-Quality Download Options Resolver (480p SD / 720p HD / 1080p Full HD / 2160p 4K)
  app.get('/api/media/download-options', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const yearParam = typeof req.query.year === 'string' ? req.query.year.trim() : '';
    const imdbParam =
      typeof req.query.imdbId === 'string' && /^tt\d{6,10}$/i.test(req.query.imdbId.trim())
        ? req.query.imdbId.trim().toLowerCase()
        : '';
    const tmdbParam =
      typeof req.query.tmdbId === 'string' && /^\d{2,10}$/.test(req.query.tmdbId.trim())
        ? req.query.tmdbId.trim()
        : '';
    const serversRaw = typeof req.query.servers === 'string' ? req.query.servers.trim() : '';

    const cleanSlug =
      (title || 'cinepulse-video')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 56) || 'cinepulse-video';

    interface QualityOptionOut {
      id: string;
      label: string;
      quality: string;
      resolutionRank: number;
      format: string;
      sizeLabel?: string;
      directUrl: string;
      proxyDownloadUrl: string;
      filename: string;
      isExternalMirror?: boolean;
    }

    const formatBytes = (rawBytes: unknown): string | undefined => {
      const n = Number(rawBytes);
      if (!Number.isFinite(n) || n <= 0) return undefined;
      const mb = n / (1024 * 1024);
      if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
      return `${Math.max(1, Math.round(mb))} MB`;
    };

    const inferRank = (qText: string): { quality: string; rank: number } => {
      const lower = qText.toLowerCase();
      if (/2160|4k|uhd/.test(lower)) return { quality: '4K · 2160p', rank: 2160 };
      if (/1080|fhd|full\s*hd/.test(lower)) return { quality: '1080p Full HD', rank: 1080 };
      if (/720/.test(lower)) return { quality: '720p HD', rank: 720 };
      if (/480|\bsd\b/.test(lower)) return { quality: '480p SD', rank: 480 };
      if (/360|512kb/.test(lower)) return { quality: '360p Saver', rank: 360 };
      if (/240/.test(lower)) return { quality: '240p Lite', rank: 240 };
      const gbMatch = lower.match(/(\d+(?:\.\d+)?)\s*gb/);
      if (gbMatch) {
        const gb = Number(gbMatch[1]);
        if (gb >= 3.0) return { quality: '4K · 2160p', rank: 2160 };
        if (gb >= 1.25) return { quality: '1080p Full HD', rank: 1080 };
        return { quality: '720p HD', rank: 720 };
      }
      const mbMatch = lower.match(/(\d+(?:\.\d+)?)\s*mb/);
      if (mbMatch) {
        const mb = Number(mbMatch[1]);
        if (mb >= 1250) return { quality: '1080p Full HD', rank: 1080 };
        if (mb >= 650) return { quality: '720p HD', rank: 720 };
        return { quality: '480p SD', rank: 480 };
      }
      if (/\bhd\b/.test(lower)) return { quality: '720p HD', rank: 720 };
      const numMatch = lower.match(/(\d{3,4})p/);
      if (numMatch) {
        const px = Number(numMatch[1]);
        return { quality: `${px}p`, rank: px };
      }
      return { quality: 'HD', rank: 720 };
    };

    const optionsMap = new Map<string, QualityOptionOut>();
    const addOption = (opts: {
      directUrl: string;
      label: string;
      qualityHint: string;
      format?: string;
      sizeLabel?: string;
      isExternalMirror?: boolean;
    }) => {
      const url = opts.directUrl.trim();
      if (!url || optionsMap.has(url)) return;
      const { quality, rank } = inferRank(opts.qualityHint);
      const ext = opts.format?.toLowerCase() === 'webm' || /\.webm(\?|$)/i.test(url) ? 'webm' : 'mp4';
      const qSlug = quality.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      optionsMap.set(url, {
        id: `dlopt-${optionsMap.size + 1}-${rank}`,
        label: opts.label,
        quality,
        resolutionRank: rank,
        format: (opts.format || ext).toUpperCase(),
        sizeLabel: opts.sizeLabel,
        directUrl: url,
        proxyDownloadUrl: opts.isExternalMirror
          ? url
          : `/api/media/download?url=${encodeURIComponent(url)}&title=${encodeURIComponent(
              `${title || 'cinepulse-video'}-${qSlug}`
            )}`,
        filename: `${cleanSlug}-${qSlug}.${ext}`,
        ...(opts.isExternalMirror ? { isExternalMirror: true } : {}),
      });
    };

    try {
      let parsedServers: Array<{ embedUrl?: string; sourceUrl?: string; kind?: string; quality?: string; label?: string }> = [];
      if (serversRaw) {
        try {
          const parsed = JSON.parse(serversRaw);
          if (Array.isArray(parsed)) parsedServers = parsed;
        } catch {
          // Ignore malformed servers JSON
        }
      }

      const candidateUrls = [
        rawUrl,
        ...parsedServers.map((s) => s.embedUrl || ''),
        ...parsedServers.map((s) => s.sourceUrl || ''),
      ].filter(Boolean);

      // 1. Direct local / proxy / MP4 servers already attached
      for (const srv of parsedServers) {
        const u = (srv.embedUrl || '').trim();
        if (!u) continue;
        if (
          u === '/api/dub/demo-video.mp4' ||
          /^\/api\/party\/media\/[a-f0-9-]+\.(mp4|webm)$/i.test(u) ||
          u.startsWith('/api/stream/proxy?') ||
          /\.(mp4|webm|m4v|mov)(\?.*)?$/i.test(u)
        ) {
          addOption({
            directUrl: u,
            label: srv.label || 'Direct Video File',
            qualityHint: `${srv.quality || ''} ${u}`,
          });
        }
      }

      if (
        rawUrl === '/api/dub/demo-video.mp4' ||
        /^\/api\/party\/media\/[a-f0-9-]+\.(mp4|webm)$/i.test(rawUrl) ||
        /\.(mp4|webm|m4v|mov)(\?.*)?$/i.test(rawUrl)
      ) {
        addOption({
          directUrl: rawUrl,
          label: 'Direct MP4 File',
          qualityHint: rawUrl,
        });
      }

      // 2. VegaMovies multi-quality links (480p / 720p / 1080p / 4K)
      const vegaUrl = candidateUrls.find((u) => /\/api\/vegamovies\/stream\?|vegamovies\d*\./i.test(u));
      if (vegaUrl) {
        let postPath = '';
        if (vegaUrl.startsWith('/api/vegamovies/stream?')) {
          const p = new URL(vegaUrl, 'http://local').searchParams.get('path') || '';
          postPath = normalizeVegaPath(p);
        } else {
          postPath = normalizeVegaPath(vegaUrl);
        }
        if (postPath && postPath !== '/') {
          const details = await resolveVegaPostDetails(postPath).catch(() => null);
          if (details && details.nexdriveLinks.length > 0) {
            details.nexdriveLinks.slice(0, 5).forEach((link, idx) => {
              addOption({
                directUrl: `/api/vegamovies/stream?path=${encodeURIComponent(postPath)}&q=${idx}`,
                label: link.label || `Quality Option ${idx + 1}`,
                qualityHint: link.label,
              });
            });
          }
        }
      }

      // 2C. HDHub4u multi-quality links (480p / 720p / 1080p / 4K)
      const hdHubUrl = candidateUrls.find((u) => /\/api\/hdhub4u\/stream\?|hdhub4u\.[a-z.]{2,}/i.test(u));
      if (hdHubUrl) {
        let postPath = '';
        if (hdHubUrl.startsWith('/api/hdhub4u/stream?')) {
          const p = new URL(hdHubUrl, 'http://local').searchParams.get('path') || '';
          postPath = normalizeVegaPath(p);
        } else {
          postPath = normalizeVegaPath(hdHubUrl);
        }
        if (postPath && postPath !== '/') {
          const hubDetails = await resolveHdHubPostDetails(postPath, { skipHdPlayProbe: true }).catch(() => null);
          if (hubDetails && hubDetails.directLinks.length > 0) {
            hubDetails.directLinks.slice(0, 5).forEach((link, idx) => {
              const sizeBadge = link.label.match(/(\d+(?:\.\d+)?\s*(?:MB|GB))/i)?.[1];
              addOption({
                directUrl: `/api/hdhub4u/stream?path=${encodeURIComponent(postPath)}&q=${idx}`,
                label: link.label || `HDHub4u Quality ${idx + 1}`,
                qualityHint: `${link.quality} ${link.label}`,
                sizeLabel: sizeBadge,
              });
            });
          }
        }
      }

      // 2D. FilmyFly multi-quality direct/download links (480p / 720p / 1080p)
      const ffUrl = candidateUrls.find((u) => /\/api\/filmyfly\/stream\?|filmyfly\.[a-z.]{2,}/i.test(u));
      if (ffUrl) {
        let ffTarget = ffUrl;
        if (ffUrl.startsWith('/api/filmyfly/stream?')) {
          const parsed = new URL(ffUrl, 'http://local');
          ffTarget = parsed.searchParams.get('id') || ffUrl;
        }
        const ffDetails = await resolveFilmyFlyPostDetails(ffTarget, title || undefined).catch(() => null);
        if (ffDetails && ffDetails.links.length > 0) {
          ffDetails.links.slice(0, 6).forEach((link, idx) => {
            const sizeBadge = link.label.match(/(\d+(?:\.\d+)?\s*(?:MB|GB))/i)?.[1];
            const isDirectStream = /\.(mp4|mkv|webm)(\?|$)/i.test(link.url) || /pixeldrain|fast-dl|filesdl|hubcloud/i.test(link.url);
            addOption({
              directUrl: isDirectStream
                ? `/api/filmyfly/stream?id=${encodeURIComponent(ffDetails.entry.postId)}&q=${idx}&title=${encodeURIComponent(ffDetails.entry.title)}`
                : link.url,
              label: link.label || `Hindi Download · ${link.quality || 'HD'}`,
              qualityHint: `${link.quality} ${link.label}`,
              sizeLabel: sizeBadge,
              format: /\.mkv(\?|$)/i.test(link.url) ? 'MKV' : isDirectStream ? 'MP4' : 'LINK',
              isExternalMirror: !isDirectStream,
            });
          });
        }
      }

      // 3. Archive.org multi-resolution files (360p / 480p / 720p / 1080p / 4K)
      const extractArchiveAllQualities = async (iaId: string) => {
        const metaRes = await fetch(`https://archive.org/metadata/${encodeURIComponent(iaId)}/files`, {
          signal: AbortSignal.timeout(5500),
        }).catch(() => null);
        if (!metaRes || !metaRes.ok) return;
        const meta = (await metaRes.json()) as {
          result?: Array<{ name?: string; height?: string; size?: string; format?: string }>;
        };
        const files = (meta.result ?? []).filter(
          (f) => typeof f.name === 'string' && /\.(mp4|webm|m4v)$/i.test(f.name)
        );
        const byQuality = new Map<number, typeof files[number]>();
        for (const f of files) {
          const hint = `${f.height ? `${f.height}p` : ''} ${f.name} ${f.format || ''}`;
          const { rank } = inferRank(hint);
          const existing = byQuality.get(rank);
          if (!existing || (!/\.ia\.mp4$/i.test(f.name!) && /\.ia\.mp4$/i.test(existing.name!))) {
            byQuality.set(rank, f);
          }
        }
        for (const [rank, f] of byQuality.entries()) {
          const mp4Url = `https://archive.org/download/${encodeURIComponent(iaId)}/${f.name!
            .split('/')
            .map(encodeURIComponent)
            .join('/')}`;
          addOption({
            directUrl: mp4Url,
            label: `Archive Cinema · ${rank >= 2160 ? '4K UHD' : rank >= 1080 ? '1080p Full HD' : `${rank}p`}`,
            qualityHint: `${rank}p`,
            format: /\.webm$/i.test(f.name!) ? 'WEBM' : 'MP4',
            sizeLabel: formatBytes(f.size),
          });
        }
      };

      const iaUrl = candidateUrls.find((u) => /archive\.org\/(?:embed|details|download)\//i.test(u));
      if (iaUrl) {
        const iaMatch = iaUrl.match(/archive\.org\/(?:embed|details|download)\/([^/?#]+)/i);
        if (iaMatch?.[1]) {
          await extractArchiveAllQualities(decodeURIComponent(iaMatch[1]));
        }
      }

      // 4. PeerTube / OpenTube multi-resolution files (360p / 480p / 720p / 1080p / 2160p 4K)
      const extractPeerTubeAllQualities = async (host: string, videoId: string) => {
        const ptRes = await safeExternalFetch(`https://${host}/api/v1/videos/${encodeURIComponent(videoId)}`, {
          headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
          signal: AbortSignal.timeout(5500),
        }).catch(() => null);
        if (!ptRes || !ptRes.ok) return;
        const data = (await ptRes.json()) as {
          files?: Array<{ fileUrl?: string; size?: number; resolution?: { label?: string; id?: number } }>;
          streamingPlaylists?: Array<{
            files?: Array<{ fileUrl?: string; size?: number; resolution?: { label?: string; id?: number } }>;
          }>;
        };
        const allFiles = [
          ...(data.files ?? []),
          ...((data.streamingPlaylists ?? []).flatMap((p) => p.files ?? [])),
        ];
        for (const f of allFiles) {
          if (!f.fileUrl) continue;
          try {
            const verified = await assertSafeExternalUrl(f.fileUrl);
            const qLabel = f.resolution?.label || (f.resolution?.id ? `${f.resolution.id}p` : 'HD');
            addOption({
              directUrl: verified.toString(),
              label: `OpenTube Direct · ${qLabel}`,
              qualityHint: qLabel,
              format: 'MP4',
              sizeLabel: formatBytes(f.size),
            });
          } catch {
            // Skip unsafe URL
          }
        }
      };

      for (const u of candidateUrls) {
        const ptTarget = extractPeerTubeTarget(u);
        if (ptTarget) {
          await extractPeerTubeAllQualities(ptTarget.host, ptTarget.id);
          break;
        }
      }

      // 5. Title-verified parallel lookup across VegaMovies, HDHub4u, Archive & OpenTube for any movie card
      if (optionsMap.size === 0 && title) {
        const kw = extractRelatedKeywords(title);
        const stop = new Set(['full', 'movie', 'hindi', 'dubbed', 'hd', '4k', 'official', 'video', 'new', 'south', 'indian']);
        const reqTokens = kw
          .toLowerCase()
          .split(/\s+/)
          .filter((t) => t.length >= 2 && !stop.has(t));
        const searchTerm = reqTokens.slice(0, 4).join(' ') || kw;
        const matchesRequestedTitle = (candidateName: string): boolean =>
          isStrictTitleMatch(candidateName, title);

        if (searchTerm.length >= 2) {
          const [vegaMatchRes, hubMatchRes, ffMatchRes] = await Promise.all([
            !vegaUrl
              ? fetchVegaMoviesCatalog({ q: searchTerm, page: 1 }).catch(() => ({ items: [] }))
              : Promise.resolve({ items: [] }),
            !hdHubUrl
              ? fetchHdHub4uCatalog({ q: searchTerm, page: 1 }).catch(() => ({ items: [] }))
              : Promise.resolve({ items: [] }),
            !ffUrl
              ? fetchFilmyFlyCatalog({ q: searchTerm, page: 1 }).catch(() => ({ items: [] }))
              : Promise.resolve({ items: [] }),
          ]);

          const matchedVega = (vegaMatchRes.items ?? []).find((it) => matchesRequestedTitle(it.title));
          const matchedHub = (hubMatchRes.items ?? []).find((it) => matchesRequestedTitle(it.title));
          const matchedFf = (ffMatchRes.items ?? []).find((it) => matchesRequestedTitle(it.title));

          await Promise.all([
            (async () => {
              const pMatch = matchedVega?.servers?.[0]?.embedUrl?.match(/[?&]path=([^&]+)/i);
              const postPath = pMatch ? normalizeVegaPath(decodeURIComponent(pMatch[1])) : '';
              if (!postPath) return;
              const details = await resolveVegaPostDetails(postPath, { skipHdPlayProbe: true }).catch(() => null);
              if (details && details.nexdriveLinks.length > 0) {
                details.nexdriveLinks.slice(0, 5).forEach((link, idx) => {
                  const sizeBadge = link.label.match(/(\d+(?:\.\d+)?\s*(?:MB|GB))/i)?.[1];
                  addOption({
                    directUrl: `/api/vegamovies/stream?path=${encodeURIComponent(postPath)}&q=${idx}`,
                    label: link.label || `Quality Option ${idx + 1}`,
                    qualityHint: link.label,
                    sizeLabel: sizeBadge,
                  });
                });
              }
            })(),
            (async () => {
              const pMatch = matchedHub?.servers?.[0]?.embedUrl?.match(/[?&]path=([^&]+)/i);
              const postPath = pMatch ? normalizeVegaPath(decodeURIComponent(pMatch[1])) : '';
              if (!postPath) return;
              const hubDetails = await resolveHdHubPostDetails(postPath, { skipHdPlayProbe: true, titleHint: title }).catch(() => null);
              if (hubDetails && hubDetails.directLinks.length > 0) {
                hubDetails.directLinks.slice(0, 5).forEach((link, idx) => {
                  const sizeBadge = link.label.match(/(\d+(?:\.\d+)?\s*(?:MB|GB))/i)?.[1];
                  addOption({
                    directUrl: `/api/hdhub4u/stream?path=${encodeURIComponent(postPath)}&q=${idx}`,
                    label: link.label || `HDHub4u Quality ${idx + 1}`,
                    qualityHint: `${link.quality} ${link.label}`,
                    sizeLabel: sizeBadge,
                  });
                });
              }
            })(),
            (async () => {
              const ffIdMatch = matchedFf?.servers?.[0]?.embedUrl?.match(/[?&]id=([^&]+)/i);
              const ffId = ffIdMatch ? decodeURIComponent(ffIdMatch[1]) : matchedFf?.servers?.[0]?.sourceUrl || '';
              if (!ffId) return;
              const ffDetails = await resolveFilmyFlyPostDetails(ffId, title || undefined).catch(() => null);
              if (ffDetails && ffDetails.links.length > 0) {
                ffDetails.links.slice(0, 5).forEach((link, idx) => {
                  const sizeBadge = link.label.match(/(\d+(?:\.\d+)?\s*(?:MB|GB))/i)?.[1];
                  const isDirectStream = /\.(mp4|mkv|webm)(\?|$)/i.test(link.url) || /pixeldrain|fast-dl|filesdl|hubcloud/i.test(link.url);
                  addOption({
                    directUrl: isDirectStream
                      ? `/api/filmyfly/stream?id=${encodeURIComponent(ffDetails.entry.postId)}&q=${idx}&title=${encodeURIComponent(ffDetails.entry.title)}`
                      : link.url,
                    label: link.label || `FilmyFly ${link.quality || 'HD'}`,
                    qualityHint: `${link.quality} ${link.label}`,
                    sizeLabel: sizeBadge,
                    format: /\.mkv(\?|$)/i.test(link.url) ? 'MKV' : isDirectStream ? 'MP4' : 'LINK',
                    isExternalMirror: !isDirectStream,
                  });
                });
              }
            })(),
          ]);

          if (optionsMap.size === 0) {
            const isShort =
              category.toLowerCase().includes('reel') ||
              category.toLowerCase().includes('short') ||
              category.toLowerCase().includes('song');
            const archiveTokens = reqTokens.filter((t) => t.length >= 3).slice(0, 4);
            const [iaSearch, ptSearch] = await Promise.all([
              archiveTokens.length > 0
                ? fetch(
                    `https://archive.org/advancedsearch.php?q=${encodeURIComponent(
                      `mediatype:movies AND format:MPEG4 AND title:(${archiveTokens.join(' AND ')})`
                    )}&fl[]=identifier,title&rows=4&output=json`,
                    { signal: AbortSignal.timeout(4500) }
                  )
                    .then((r) => (r.ok ? r.json() : null))
                    .catch(() => null)
                : Promise.resolve(null),
              fetch(
                `https://sepiasearch.org/api/v1/search/videos?search=${encodeURIComponent(kw)}&count=4&nsfw=false&sort=-match${
                  isShort ? '&durationMax=240' : '&durationMin=1800'
                }`,
                { signal: AbortSignal.timeout(4500) }
              )
                .then((r) => (r.ok ? r.json() : { data: [] }))
                .catch(() => ({ data: [] })),
            ]);

            const docs = Array.isArray(
              (iaSearch as { response?: { docs?: Array<{ identifier?: string; title?: string }> } } | null)?.response?.docs
            )
              ? (iaSearch as { response: { docs: Array<{ identifier?: string; title?: string }> } }).response.docs
              : [];
            for (const doc of docs) {
              if (doc.identifier && doc.title && matchesRequestedTitle(doc.title)) {
                await extractArchiveAllQualities(doc.identifier);
                if (optionsMap.size > 0) break;
              }
            }

            if (optionsMap.size === 0) {
              const ptData = Array.isArray((ptSearch as { data?: unknown[] }).data)
                ? (ptSearch as { data: Array<{ uuid?: string; name?: string; duration?: number; account?: { host?: string } }> }).data
                : [];
              for (const item of ptData.slice(0, 3)) {
                if (
                  item.account?.host &&
                  item.uuid &&
                  item.name &&
                  !BLOCKED_ADULT_RE.test(item.name) &&
                  matchesRequestedTitle(item.name) &&
                  (isShort || (item.duration ?? 0) >= 1800)
                ) {
                  await extractPeerTubeAllQualities(item.account.host, item.uuid);
                  if (optionsMap.size > 0) break;
                }
              }
            }
          }
        }
      }

      // 6. Guaranteed download links for EVERY movie (auto-resolves IMDb/TMDb even when missing on the card)
      if (optionsMap.size === 0) {
        let imdbHit =
          imdbParam ||
          candidateUrls
            .map((u) => u.match(/\b(tt\d{6,10})\b/i)?.[1]?.toLowerCase())
            .find(Boolean) ||
          '';
        let tmdbHit =
          tmdbParam ||
          candidateUrls
            .map((u) => u.match(/\/(?:embed\/)?(?:movie|tv)\/(?:tmdb\/)?(\d{2,10})\b/i)?.[1])
            .find(Boolean) ||
          '';
        const cleanLookupTitle = (title || '')
          .replace(/\b(full\s*movie|hindi\s*dub(?:bed)?|hd|4k|1080p|720p|480p|dual\s*audio)\b/gi, '')
          .replace(/\s{2,}/g, ' ')
          .trim();

        if (!imdbHit && !tmdbHit && cleanLookupTitle.length >= 2) {
          const [resolvedImdb, resolvedTmdb] = await Promise.all([
            Promise.race([
              resolveImdbIdByTitle(cleanLookupTitle, yearParam || undefined).catch(() => null),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
            ]),
            Promise.race([
              resolveNet27TmdbByTitle(cleanLookupTitle).catch(() => null),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 2200)),
            ]),
          ]);
          if (resolvedImdb) imdbHit = resolvedImdb.toLowerCase();
          if (resolvedTmdb?.tmdbId) tmdbHit = resolvedTmdb.tmdbId;
        }

        const sourcePage = candidateUrls.find((u) => /^https?:\/\//i.test(u) && !/imdb\.com/i.test(u));
        const cleanQuery = encodeURIComponent(cleanLookupTitle || title || 'hindi movie');
        const isTv = category.toLowerCase() === 'series';

        if (imdbHit) {
          addOption({
            directUrl: `https://dl.vidsrc.vip/${isTv ? 'tv' : 'movie'}/${imdbHit}`,
            label: 'Fast Mirror · 1080p / 720p / 480p Download',
            qualityHint: '1080p Full HD',
            format: 'MP4',
            isExternalMirror: true,
          });
          addOption({
            directUrl: `https://hdplay4u.net/${imdbHit}`,
            label: 'HDPlay4u · Hindi Dub HD Stream & Save',
            qualityHint: '720p HD',
            format: 'HD',
            isExternalMirror: true,
          });
          addOption({
            directUrl: `https://autoembed.me/${isTv ? 'tv' : 'movie'}/imdb/${imdbHit}`,
            label: 'AutoEmbed · Backup HD Download Mirror',
            qualityHint: '720p HD',
            format: 'MIRROR',
            isExternalMirror: true,
          });
        } else if (tmdbHit) {
          addOption({
            directUrl: `https://dl.vidsrc.vip/${isTv ? 'tv' : 'movie'}/${tmdbHit}`,
            label: 'Fast Mirror · 1080p / 720p / 480p Download',
            qualityHint: '1080p Full HD',
            format: 'MP4',
            isExternalMirror: true,
          });
          addOption({
            directUrl: `https://autoembed.me/${isTv ? 'tv' : 'movie'}/tmdb/${tmdbHit}`,
            label: 'AutoEmbed · Backup HD Download Mirror',
            qualityHint: '720p HD',
            format: 'MIRROR',
            isExternalMirror: true,
          });
        }
        if (sourcePage) {
          addOption({
            directUrl: sourcePage,
            label: 'Source Mirror · 480p / 720p / 1080p',
            qualityHint: '480p SD',
            format: 'LINK',
            isExternalMirror: true,
          });
        }
        const activeFfOrigin = (
          cachedFilmyFlyOrigin?.origin ||
          persistedDiscoveredDomains.filmyfly ||
          'https://www.filmyfly.gifts'
        ).replace(/\/+$/, '');
        addOption({
          directUrl: `${activeFfOrigin}/site-search.html?to-search=${cleanQuery}`,
          label: 'Hindi Movie Download · 480p / 720p / 1080p',
          qualityHint: '720p HD',
          format: 'LINK',
          isExternalMirror: true,
        });
        addOption({
          directUrl: `https://archive.org/search?query=${cleanQuery}&and%5B%5D=mediatype%3A%22movies%22`,
          label: 'Open Archive · 360p / 480p Saver MP4',
          qualityHint: '360p Saver',
          format: 'MP4',
          isExternalMirror: true,
        });
      }

      const sortedOptions = Array.from(optionsMap.values()).sort(
        (a, b) => b.resolutionRank - a.resolutionRank
      );

      res.json({
        downloadable: sortedOptions.length > 0,
        title: title || 'CinePulse Video',
        options: sortedOptions,
      });
      return;
    } catch (err) {
      res.status(400).json({ downloadable: false, options: [], reason: getErrorMessage(err) });
    }
  });

  // Resolve a Direct Downloadable MP4/WebM File for any Reel or Movie (Local -> Direct -> PeerTube -> Archive.org)
  app.get('/api/media/download-resolve', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';

    const cleanSlug =
      (title || 'openframe-video')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'openframe-video';

    const buildResult = (directUrl: string, label: string, quality = 'HD', ext = 'mp4') => ({
      downloadable: true,
      directUrl,
      proxyDownloadUrl: `/api/media/download?url=${encodeURIComponent(directUrl)}&title=${encodeURIComponent(
        title || 'openframe-video'
      )}`,
      filename: `${cleanSlug}.${ext}`,
      quality,
      label,
    });

    try {
      // 1. Already a local OpenFrame MP4/WebM
      if (
        rawUrl === '/api/dub/demo-video.mp4' ||
        /^\/api\/party\/media\/[a-f0-9-]+\.(mp4|webm)$/i.test(rawUrl)
      ) {
        const ext = rawUrl.toLowerCase().endsWith('.webm') ? 'webm' : 'mp4';
        res.json(buildResult(rawUrl, 'Direct Mobile Save (MP4)', 'HD', ext));
        return;
      }

      // 1B. External Cloud S3 CDN Upload (/api/stream/proxy?url=...)
      if (rawUrl.startsWith('/api/stream/proxy?')) {
        const parsedProxy = new URL(rawUrl, 'http://local');
        const innerUrl = parsedProxy.searchParams.get('url')?.trim() ?? '';
        if (innerUrl) {
          const verifiedInner = await assertSafeExternalUrl(innerUrl);
          const ext = verifiedInner.pathname.toLowerCase().endsWith('.webm') ? 'webm' : 'mp4';
          res.json(
            buildResult(
              `/api/stream/proxy?url=${encodeURIComponent(verifiedInner.toString())}`,
              'External Cloud MP4 Download',
              'HD',
              ext
            )
          );
          return;
        }
      }

      // 2. Direct external MP4/WebM file link
      if (rawUrl && /\.(mp4|webm|m4v|mov)(\?.*)?$/i.test(rawUrl)) {
        const verified = await assertSafeExternalUrl(rawUrl);
        const ext = verified.pathname.toLowerCase().endsWith('.webm') ? 'webm' : 'mp4';
        res.json(buildResult(verified.toString(), 'Direct MP4 Download', 'HD', ext));
        return;
      }

      // 3. PeerTube / OpenTube embed -> extract direct MP4 file
      if (rawUrl) {
        const ptTarget = extractPeerTubeTarget(rawUrl);
        if (ptTarget) {
          const ptInfo = await fetchPeerTubeMetadataAndDirectStreams(ptTarget.host, ptTarget.id);
          const directMp4 = ptInfo?.directServers.find((s) =>
            /\.(mp4|webm)(\?.*)?$/i.test(s.embedUrl)
          );
          if (directMp4) {
            res.json(
              buildResult(directMp4.embedUrl, `OpenTube Direct (${directMp4.quality})`, directMp4.quality)
            );
            return;
          }
        }

        // 4. Archive.org embed/details -> extract direct MP4 file
        const iaMatch = rawUrl.match(/archive\.org\/(?:embed|details)\/([^/?#]+)/i);
        if (iaMatch?.[1]) {
          const iaId = decodeURIComponent(iaMatch[1]);
          const metaRes = await fetch(`https://archive.org/metadata/${encodeURIComponent(iaId)}`);
          if (metaRes.ok) {
            const meta = (await metaRes.json()) as {
              files?: Array<{ name?: string; height?: string }>;
            };
            const mp4File =
              (meta.files ?? []).find(
                (f) => typeof f.name === 'string' && /\.mp4$/i.test(f.name) && !/\.ia\.mp4$/i.test(f.name)
              ) ?? (meta.files ?? []).find((f) => typeof f.name === 'string' && /\.mp4$/i.test(f.name));
            if (mp4File?.name) {
              const mp4Url = `https://archive.org/download/${encodeURIComponent(iaId)}/${mp4File.name
                .split('/')
                .map(encodeURIComponent)
                .join('/')}`;
              res.json(
                buildResult(
                  mp4Url,
                  'Archive Direct MP4',
                  mp4File.height ? `${mp4File.height}p` : 'HD'
                )
              );
              return;
            }
          }
        }
      }

      // 4B. Direct VegaMovies / HDHub4u URLs passed directly
      if (rawUrl && /\/api\/(?:vegamovies|hdhub4u)\/stream\?/i.test(rawUrl)) {
        res.json(buildResult(rawUrl, 'Direct HD Movie Download', 'HD'));
        return;
      }

      // 5. Strict title-verified fallback search (VegaMovies, HDHub4u, Archive.org & PeerTube)
      const kw = extractRelatedKeywords(title);
      if (kw) {
        const stop = new Set(['full', 'movie', 'hindi', 'dubbed', 'hd', '4k', 'official', 'video', 'new', 'south', 'indian']);
        const reqTokens = kw
          .toLowerCase()
          .split(/\s+/)
          .filter((t) => t.length >= 2 && !stop.has(t));
        const isShort =
          category.toLowerCase().includes('reel') ||
          category.toLowerCase().includes('short') ||
          category.toLowerCase().includes('song');

        const matchesRequestedTitle = (candidateName: string): boolean =>
          isStrictTitleMatch(candidateName, title);

        const searchQ = reqTokens.slice(0, 4).join(' ') || kw;
        if (!isShort && searchQ.length >= 2) {
          const [vgHits, hubHits] = await Promise.all([
            fetchVegaMoviesCatalog({ q: searchQ, page: 1 }).catch(() => ({ items: [] })),
            fetchHdHub4uCatalog({ q: searchQ, page: 1 }).catch(() => ({ items: [] })),
          ]);
          const vgHit = (vgHits.items ?? []).find((it) => matchesRequestedTitle(it.title));
          if (vgHit?.servers?.[0]?.embedUrl) {
            res.json(buildResult(vgHit.servers[0].embedUrl, 'VegaMovies Verified HD Download', vgHit.servers[0].quality || 'HD'));
            return;
          }
          const hubHit = (hubHits.items ?? []).find((it) => matchesRequestedTitle(it.title));
          if (hubHit?.servers?.[0]?.embedUrl) {
            res.json(buildResult(hubHit.servers[0].embedUrl, 'HDHub4u Verified HD Download', hubHit.servers[0].quality || 'HD'));
            return;
          }
        }

        // 5a. Check Archive.org for a matching full MP4 film
        try {
          const archiveTokens = reqTokens.filter((t) => t.length >= 3).slice(0, 4);
          const iaQuery = `mediatype:movies AND format:MPEG4 AND title:(${(archiveTokens.length > 0 ? archiveTokens : reqTokens.slice(0, 4)).join(' AND ')})`;
          const iaSearch = await fetch(
            `https://archive.org/advancedsearch.php?q=${encodeURIComponent(
              iaQuery
            )}&fl[]=identifier,title&rows=4&output=json`,
            { signal: AbortSignal.timeout(5000) }
          )
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null);

          const docs = Array.isArray(
            (iaSearch as { response?: { docs?: Array<{ identifier?: string; title?: string }> } } | null)
              ?.response?.docs
          )
            ? (
                iaSearch as { response: { docs: Array<{ identifier?: string; title?: string }> } }
              ).response.docs
            : [];

          for (const doc of docs) {
            if (!doc.identifier || !doc.title || !matchesRequestedTitle(doc.title)) continue;
            const iaId = doc.identifier;
            const metaRes = await fetch(`https://archive.org/metadata/${encodeURIComponent(iaId)}`, {
              signal: AbortSignal.timeout(5000),
            }).catch(() => null);
            if (!metaRes || !metaRes.ok) continue;
            const meta = (await metaRes.json()) as {
              files?: Array<{ name?: string; height?: string }>;
            };
            const mp4File =
              (meta.files ?? []).find(
                (f) => typeof f.name === 'string' && /\.mp4$/i.test(f.name) && !/\.ia\.mp4$/i.test(f.name)
              ) ?? (meta.files ?? []).find((f) => typeof f.name === 'string' && /\.mp4$/i.test(f.name));
            if (mp4File?.name) {
              const mp4Url = `https://archive.org/download/${encodeURIComponent(iaId)}/${mp4File.name
                .split('/')
                .map(encodeURIComponent)
                .join('/')}`;
              res.json(
                buildResult(
                  mp4Url,
                  'Archive Verified MP4',
                  mp4File.height ? `${mp4File.height}p` : 'HD'
                )
              );
              return;
            }
          }
        } catch {
          // Continue to PeerTube strict check
        }

        // 5b. Strict PeerTube check: must match title tokens AND full-movie duration if not a reel/song
        const minDurationParam = isShort ? '&durationMax=240' : '&durationMin=1800';
        const ptSearch = await fetch(
          `https://sepiasearch.org/api/v1/search/videos?search=${encodeURIComponent(
            kw
          )}&count=5&nsfw=false&sort=-match${minDurationParam}`,
          { signal: AbortSignal.timeout(5000) }
        )
          .then((r) => (r.ok ? r.json() : { data: [] }))
          .catch(() => ({ data: [] }));

        const ptData = Array.isArray((ptSearch as { data?: unknown[] }).data)
          ? (
              ptSearch as {
                data: Array<{ uuid?: string; name?: string; duration?: number; account?: { host?: string } }>;
              }
            ).data
          : [];

        for (const item of ptData.slice(0, 4)) {
          const ptHost = item.account?.host?.trim();
          const ptUuid = item.uuid?.trim();
          if (!ptHost || !ptUuid || !item.name || BLOCKED_ADULT_RE.test(item.name)) continue;
          if (!matchesRequestedTitle(item.name)) continue;
          if (!isShort && (item.duration ?? 0) < 1800) continue;
          const info = await fetchPeerTubeMetadataAndDirectStreams(ptHost, ptUuid);
          const directMp4 = info?.directServers.find((s) =>
            /\.(mp4|webm)(\?.*)?$/i.test(s.embedUrl)
          );
          if (directMp4) {
            res.json(
              buildResult(
                directMp4.embedUrl,
                `Verified Direct MP4 (${directMp4.quality})`,
                directMp4.quality
              )
            );
            return;
          }
        }
      }

      res.json({
        downloadable: false,
        reason:
          'This stream is playback-only (no direct MP4 file published). Use "Save" for your Library, or open Library -> Downloads for 1-tap full MP4 movies.',
      });
    } catch (err) {
      res.status(400).json({ downloadable: false, reason: getErrorMessage(err) });
    }
  });

  // Live Hindi & Bhojpuri Songs Discovery & Direct HLS Playback (Zero YouTube)
  const handleMusicSongsDiscovery = async (req: Request, res: Response) => {
    const userQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const cat = typeof req.query.cat === 'string' ? req.query.cat.trim().toLowerCase() : 'all';
    const page = Math.max(1, Math.min(20, Number(req.query.page) || 1));

    const songQueryPages: Record<string, string[][]> = {
      all: [
        ['hindi hit video song', 'pawan singh bhojpuri video song', 'khesari lal yadav bhojpuri song'],
        ['arijit singh hindi romantic song', 'bhojpuri superhit dj song', 'bollywood dance video song'],
        ['kumar sanu udit narayan hindi song', 'arvind akela kallu bhojpuri song', 'jubin nautiyal hindi song'],
        ['shreya ghoshal hindi video song', 'shilpi raj neelkamal bhojpuri song', 'hindi party dj song'],
      ],
      hindi: [
        ['new hindi bollywood video song', 'bollywood romantic hit song'],
        ['arijit singh best hindi song', 'bollywood party dance song'],
        ['90s evergreen hindi video song', 'jubin nautiyal atif aslam song'],
        ['hindi sad romantic video song', 'old hindi classic hit song'],
      ],
      bhojpuri: [
        ['pawan singh bhojpuri video song', 'khesari lal yadav bhojpuri song'],
        ['bhojpuri superhit song video', 'neelkamal singh shilpi raj bhojpuri'],
        ['ritesh pandey arvind akela kallu bhojpuri', 'bhojpuri dj dance hit song'],
        ['nirahua bhojpuri hit song', 'pramod premi gunjan singh bhojpuri'],
      ],
      arijit: [
        ['arijit singh hindi video song'],
        ['arijit singh romantic song'],
        ['arijit singh sad love song'],
      ],
      pawan: [
        ['pawan singh bhojpuri video song'],
        ['pawan singh shivani singh bhojpuri'],
        ['pawan singh new hit song'],
      ],
      khesari: [
        ['khesari lal yadav bhojpuri video song'],
        ['khesari lal shilpi raj hit song'],
        ['khesari lal new bhojpuri song'],
      ],
      romantic: [
        ['hindi romantic love video song'],
        ['bhojpuri romantic love song video'],
        ['bollywood rain romantic hindi song'],
      ],
      dj: [
        ['bollywood hindi dj party dance song'],
        ['bhojpuri dj remix dance hit song'],
        ['hindi party nonstop dance remix'],
      ],
    };

    const pool = songQueryPages[cat] ?? songQueryPages.all;
    const queries = userQuery
      ? [userQuery, `${userQuery} video song`, `${userQuery} full song`]
      : pool[(page - 1) % pool.length];

    const cacheKey = `songs-noyt-v1:${cat}:${page}:${userQuery.toLowerCase()}`;
    const cached = ytSearchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ ...cached.payload, cached: true });
      return;
    }

    try {
      const songCategoryLabel =
        cat === 'bhojpuri' || cat === 'pawan' || cat === 'khesari' ? 'Bhojpuri Songs' : 'Hindi Songs';
      const [dmSongs, ptSongs] = await Promise.all([
        fetchMultiQueryDirectHlsItems(
          queries,
          songCategoryLabel,
          'OpenFrame Music',
          90,
          page,
          24
        ),
        fetchOpenTubeDirectItems(
          userQuery || (songCategoryLabel === 'Bhojpuri Songs' ? 'bhojpuri song' : 'hindi bollywood music video'),
          songCategoryLabel,
          'OpenFrame Music',
          90,
          4
        ),
      ]);

      const finalItems = deduplicateCinemaItems([...dmSongs, ...ptSongs]).map((item) => {
        const isBhojpuri =
          cat === 'bhojpuri' ||
          cat === 'pawan' ||
          cat === 'khesari' ||
          /bhojpuri|pawan\s*singh|khesari|shilpi|neelkamal|nirahua|kallu|ritesh|pramod\s*premi|gunjan|samar\s*singh/i.test(
            `${item.title} ${userQuery}`
          );
        return {
          ...item,
          category: isBhojpuri ? ('Bhojpuri Songs' as const) : ('Hindi Songs' as const),
          fallbackGradient: isBhojpuri
            ? 'from-amber-950/60 via-zinc-900 to-zinc-950'
            : 'from-pink-950/60 via-zinc-900 to-zinc-950',
        };
      });

      const payload = { items: finalItems, page, hasMore: finalItems.length > 0 && page < 15 };
      ytSearchCache.set(cacheKey, { expiresAt: Date.now() + 10 * 60 * 1000, payload });
      res.json({ ...payload, cached: false });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  };
  app.get('/api/music/songs', handleMusicSongsDiscovery);
  app.get('/api/youtube/songs', handleMusicSongsDiscovery);

  // Live Broadcast Hub: All-Country Live Cricket TV + Highlights + 24x7 Hindi & World Live News (Zero YouTube)
  app.get('/api/live-hub', async (req: Request, res: Response) => {
    const section =
      typeof req.query.section === 'string' ? req.query.section.trim().toLowerCase() : 'cricket_live';
    const userQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const page = Math.max(1, Math.min(12, Number(req.query.page) || 1));

    const sectionSpecs: Record<
      string,
      {
        minSec: number;
        category: 'Live Cricket' | 'Cricket News' | 'Live News';
        deskLabel: string;
        worldTvCat?: string;
        dmQueries: string[][];
        ptQuery: string;
      }
    > = {
      cricket_live: {
        minSec: 90,
        category: 'Live Cricket',
        deskLabel: 'OpenFrame Global Cricket',
        worldTvCat: 'sports',
        dmQueries: [
          ['cricket live match highlights india', 't20 cricket match highlights', 'ipl cricket match highlights'],
          ['odi test cricket highlights', 'big bash psl bpl cricket highlights', 'england australia cricket highlights'],
        ],
        ptQuery: 'cricket match highlights sports',
      },
      cricket_highlights: {
        minSec: 120,
        category: 'Live Cricket',
        deskLabel: 'OpenFrame Sports',
        dmQueries: [
          ['india cricket highlights full match', 't20 odi cricket match highlights', 'icc cricket highlights'],
          ['ipl cricket super over highlights', 'india vs australia pakistan england cricket'],
        ],
        ptQuery: 'cricket highlights match',
      },
      cricket_news: {
        minSec: 90,
        category: 'Cricket News',
        deskLabel: 'OpenFrame Cricket Desk',
        dmQueries: [
          ['cricket news today hindi india', 'cricket breaking news latest update'],
          ['ipl team india squad update news', 'icc cricket tournament news'],
        ],
        ptQuery: 'cricket news analysis',
      },
      news_hindi: {
        minSec: 60,
        category: 'Live News',
        deskLabel: 'OpenFrame Hindi News',
        worldTvCat: 'news',
        dmQueries: [
          ['hindi news live india breaking', 'aaj ki taja khabar hindi news'],
          ['india top headlines hindi bulletin'],
        ],
        ptQuery: 'india news bulletin hindi',
      },
      news_world: {
        minSec: 60,
        category: 'Live News',
        deskLabel: 'OpenFrame World News',
        worldTvCat: 'news',
        dmQueries: [
          ['world breaking news headlines', 'international news live report'],
          ['global geopolitics economy news'],
        ],
        ptQuery: 'world news broadcast report',
      },
      news_business: {
        minSec: 60,
        category: 'Live News',
        deskLabel: 'OpenFrame Market Desk',
        worldTvCat: 'news',
        dmQueries: [
          ['share market stock market news india', 'nifty sensex business news hindi'],
          ['economy finance market closing news'],
        ],
        ptQuery: 'business finance stock market news',
      },
    };

    const spec = sectionSpecs[section] ?? sectionSpecs.cricket_live;
    const dmPoolQueries = userQuery
      ? [`${userQuery} ${section.includes('cricket') ? 'cricket' : 'news'}`, userQuery]
      : spec.dmQueries[(page - 1) % spec.dmQueries.length];

    const cacheKey = `livehub-noyt-v1:${section}:${page}:${userQuery.toLowerCase()}`;
    const cached = ytSearchCache.get(cacheKey);
    res.setHeader('Cache-Control', 'public, max-age=180');
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ ...cached.payload, cached: true });
      return;
    }

    try {
      const [worldTvLive, cricketTvDirect, dmLiveItems, ptLiveItems, scoreboardData] = await Promise.all([
        spec.worldTvCat
          ? fetchVerifiedWorldTvItems(spec.worldTvCat, userQuery, page, section === 'cricket_live' ? 10 : 18).catch(() => ({ items: [] }))
          : Promise.resolve({ items: [] }),
        page === 1 && section === 'cricket_live'
          ? fetchVerifiedLiveCricketTvItems().catch(() => [])
          : Promise.resolve([]),
        fetchMultiQueryDirectHlsItems(
          dmPoolQueries,
          spec.category,
          spec.deskLabel,
          spec.minSec,
          page,
          16
        ),
        fetchOpenTubeDirectItems(
          userQuery || spec.ptQuery,
          spec.category,
          spec.deskLabel,
          spec.minSec,
          4
        ),
        page === 1 && !userQuery && section === 'cricket_live'
          ? fetchCricketScoreboardData().catch(() => ({ matches: [] as LiveCricketMatchCard[], ticker: [], updatedAt: Date.now() }))
          : Promise.resolve({ matches: [] as LiveCricketMatchCard[], ticker: [], updatedAt: Date.now() }),
      ]);

      const filteredCricketTv = userQuery
        ? cricketTvDirect.filter((c) => `${c.title} ${c.channel} ${c.description}`.toLowerCase().includes(userQuery.toLowerCase()))
        : cricketTvDirect;

      const directLiveFirst = deduplicateCinemaItems([
        ...filteredCricketTv,
        ...worldTvLive.items,
        ...dmLiveItems,
        ...ptLiveItems,
      ]);

      const pinnedLiveMatches =
        section === 'cricket_live' && page === 1 && !userQuery
          ? scoreboardData.matches
              .filter((m) => m.status === 'live')
              .slice(0, 6)
              .map((m) => {
                const tvServers = cricketTvDirect
                  .flatMap((ch) => ch.servers.slice(0, 1))
                  .slice(0, 6);
                return {
                  id: `live-match-${m.leagueId}-${m.id}`,
                  title: `${m.isIpl ? 'LIVE IPL' : 'LIVE MATCH'} · ${m.shortName || m.name}`,
                  year: 'LIVE',
                  category: 'Live Cricket' as const,
                  duration: 'LIVE',
                  channel: m.leagueName || 'All-Country Free Cricket Live',
                  servers: tvServers.length > 0 ? tvServers : worldTvLive.items[0]?.servers ?? [],
                  downloads: [],
                  posterUrl: cricketTvDirect[0]?.posterUrl,
                  fallbackGradient: 'from-emerald-950/80 via-zinc-900 to-zinc-950',
                  description: `${m.name} — ${m.summary || m.statusDetail}. Multi-country free live cricket broadcast.`,
                  addedAt: new Date().toISOString().slice(0, 10),
                  published: true,
                };
              })
              .filter((m) => m.servers.length > 0)
          : [];

      const finalItems = [...pinnedLiveMatches, ...directLiveFirst];

      const payload = { items: finalItems, page, hasMore: finalItems.length > 0 && page < 8 };
      ytSearchCache.set(cacheKey, { expiresAt: Date.now() + 3 * 60 * 1000, payload });
      res.json({ ...payload, cached: false });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Live Multi-Source Catalog Stats (1,00,000+ / 22 Lakh+ indexed movies across Archive, HDPlay4u, HDHub4u & VegaMovies)
  let catalogStatsCache: { expiresAt: number; payload: Record<string, number> } | null = null;
  app.get('/api/catalog/stats', async (_req: Request, res: Response) => {
    if (catalogStatsCache && catalogStatsCache.expiresAt > Date.now()) {
      res.json(catalogStatsCache.payload);
      return;
    }
    try {
      const [iaRes, hpMaster, hubMaster, vgMaster, ffMaster, rfRes, n27Res, wtvRes, tbRes] = await Promise.all([
        fetchArchiveMoviesCatalog({ collection: 'all', page: 1, rows: 12 }).catch(() => ({ numFound: 150000 })),
        getHdPlay4uMasterIndex().catch(() => []),
        getHdHubMasterIndex().catch(() => ({ items: [] })),
        getVegaMasterIndex().catch(() => ({ items: [] })),
        getFilmyFlyMasterIndex().catch(() => ({ entries: [] })),
        fetchRedFlixCatalog({ page: 1, limit: 12 }).catch(() => ({ items: [], totalCount: 0 })),
        fetchNet27Catalog({ lang: 'hi', page: 1 }).catch(() => ({ items: [], totalCount: 0 })),
        fetchWatchTvCatalog({ page: 1 }).catch(() => ({ items: [], totalCount: 0 })),
        fetchTbcplDirectory().catch(() => ({ sites: TBCPL_FALLBACK_SITES })),
      ]);
      const archiveCount = Math.max(100000, Number(iaRes.numFound) || 2275000);
      const hdplayCount = hpMaster.length;
      const hdhubCount = hubMaster.items.length;
      const vegaCount = vgMaster.items.length;
      const filmyCount = ffMaster.entries.length;
      const redflixCount = rfRes.totalCount || rfRes.items.length;
      const net27Count = n27Res.totalCount || n27Res.items.length;
      const watchtvCount = wtvRes.totalCount || wtvRes.items.length;
      const tbcplSitesCount = tbRes.sites.length;
      const totalIndexed =
        archiveCount + hdplayCount + hdhubCount + vegaCount + filmyCount + redflixCount + net27Count + watchtvCount + sharedState.sharedCatalog.length;
      const payload = {
        archiveCount,
        hdplayCount,
        hdhubCount,
        vegaCount,
        filmyCount,
        redflixCount,
        net27Count,
        watchtvCount,
        tbcplSitesCount,
        sharedCount: sharedState.sharedCatalog.length,
        totalIndexed,
      };
      catalogStatsCache = { expiresAt: Date.now() + 10 * 60 * 1000, payload };
      res.json(payload);
    } catch {
      res.json({ archiveCount: 2275000, hdplayCount: 0, hdhubCount: 0, vegaCount: 0, filmyCount: 0, redflixCount: 0, net27Count: 0, watchtvCount: 0, tbcplSitesCount: TBCPL_FALLBACK_SITES.length, sharedCount: 0, totalIndexed: 2275000 });
    }
  });

  // Paginated Open Cinema Archive (1,00,000+ / 22 Lakh+ feature films, A-Z index, Hindi classics, Cartoons, Sci-Fi & Noir — Direct MP4 First!)
  app.get('/api/archive/movies', async (req: Request, res: Response) => {
    const userQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const collection =
      typeof req.query.collection === 'string' ? req.query.collection.trim().toLowerCase() : 'all';
    const cat = typeof req.query.cat === 'string' ? req.query.cat.trim().toLowerCase() : '';
    const letter = typeof req.query.letter === 'string' ? req.query.letter.trim().toUpperCase() : 'ALL';
    const page = Math.max(1, Math.min(5000, Number(req.query.page) || 1));
    const rows = Math.max(12, Math.min(48, Number(req.query.rows) || 48));
    res.setHeader('Cache-Control', 'public, max-age=300');
    try {
      const payload = await fetchArchiveMoviesCatalog({
        q: userQuery,
        collection,
        cat,
        letter,
        page,
        rows,
      });
      res.json({ ...payload, page });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Extra Free Movies & Songs Source: Dailymotion Open Public Video API (zero API key)
  app.get('/api/free-movies', async (req: Request, res: Response) => {
    const userQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const cat = typeof req.query.cat === 'string' ? req.query.cat.trim().toLowerCase() : 'hindi';
    const page = Math.max(1, Math.min(50, Number(req.query.page) || 1));
    const limit = Math.max(12, Math.min(36, Number(req.query.limit) || 24));

    const dmQueries: Record<string, string> = {
      hindi: 'full hindi movie',
      south: 'south indian hindi dubbed full movie',
      hollywood: 'hollywood hindi dubbed full movie',
      bollywood: 'bollywood classic full movie',
      webseries: 'hindi web series episode',
      anime: 'anime movie hindi dubbed',
      songs: 'hindi video song bollywood',
      bhojpuri: 'bhojpuri song video',
    };
    const isSongCat = cat === 'songs' || cat === 'bhojpuri';
    const searchTerm = userQuery || dmQueries[cat] || dmQueries.hindi;
    const cacheKey = `dm2:${cat}:${limit}:${page}:${searchTerm.toLowerCase()}`;
    const cached = ytSearchCache.get(cacheKey);
    res.setHeader('Cache-Control', 'public, max-age=300');
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ ...cached.payload, cached: true });
      return;
    }

    try {
      const dmUrl = `https://api.dailymotion.com/videos?search=${encodeURIComponent(
        searchTerm
      )}&fields=id,title,duration,thumbnail_360_url,allow_embed,owner.screenname&sort=relevance&limit=${limit}&page=${page}`;
      const dmRes = await fetch(dmUrl);
      if (!dmRes.ok) {
        res.status(502).json({ error: `Dailymotion catalog returned ${dmRes.status}.` });
        return;
      }

      const data = (await dmRes.json()) as {
        has_more?: boolean;
        list?: Array<{
          id?: string;
          title?: string;
          duration?: number;
          thumbnail_360_url?: string;
          allow_embed?: boolean;
          'owner.screenname'?: string;
        }>;
      };

      const minSec = isSongCat ? 60 : 900; // >= 15 min for free movies, >= 1 min for songs
      const rawList = Array.isArray(data.list) ? data.list : [];
      const items = rawList
        .filter(
          (d) =>
            typeof d.id === 'string' &&
            typeof d.title === 'string' &&
            d.allow_embed !== false &&
            (d.duration ?? 0) >= minSec &&
            !BLOCKED_ADULT_RE.test(d.title)
        )
        .map((d) => {
          const totalSec = Math.max(0, Number(d.duration) || 0);
          const hrs = Math.floor(totalSec / 3600);
          const mins = Math.floor((totalSec % 3600) / 60);
          const secs = totalSec % 60;
          const durationLabel =
            hrs > 0
              ? `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
              : `${mins}:${String(secs).padStart(2, '0')}`;
          const id = d.id!;
          return {
            id: `dm-${id}`,
            title: sanitizeExternalTitle(d.title!),
            year: 'Free',
            category:
              cat === 'bhojpuri'
                ? ('Bhojpuri Songs' as const)
                : cat === 'songs'
                ? ('Hindi Songs' as const)
                : cat === 'webseries'
                ? ('Series' as const)
                : cat === 'anime'
                ? ('Animation' as const)
                : ('Hindi Dub' as const),
            duration: durationLabel,
            channel: isSongCat ? 'OpenFrame Music' : 'OpenFrame Cinema',
            servers: [
              {
                id: `srv-dm-hls-${id}`,
                label: 'Direct Stream · No Block',
                embedUrl: `/api/stream/dm-hls/${encodeURIComponent(id)}.m3u8`,
                sourceUrl: `https://www.dailymotion.com/video/${encodeURIComponent(id)}`,
                sourceHost: 'openframe-direct',
                kind: 'video' as const,
                quality: 'HD',
              },
              {
                id: `srv-dm-${id}`,
                label: 'Backup Server · Mirror HD',
                embedUrl: `https://www.dailymotion.com/embed/video/${encodeURIComponent(
                  id
                )}?autoplay=0&ui-logo=0&queue-enable=false&sharing-enable=false&ui-start-screen-info=false`,
                sourceUrl: `https://www.dailymotion.com/video/${encodeURIComponent(id)}`,
                sourceHost: 'stream-hd',
                kind: 'iframe' as const,
                quality: 'HD',
              },
            ],
            downloads: [],
            posterUrl: d.thumbnail_360_url || undefined,
            fallbackGradient: 'from-sky-950/60 via-zinc-900 to-zinc-950',
            description: `${sanitizeExternalTitle(d.title!)} — Ad-free stream inside OpenFrame.`,
            addedAt: new Date().toISOString().slice(0, 10),
            published: true,
          };
        });

      const payload = {
        items,
        page,
        hasMore: Boolean(data.has_more) && page < 40,
      };
      ytSearchCache.set(cacheKey, {
        expiresAt: Date.now() + 10 * 60 * 1000,
        payload,
      });
      res.json({ ...payload, cached: false });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Federated Open-Platform Video & Movies Source: PeerTube / SepiaSearch (Ad-Free Iframe + Direct HLS/MP4)
  app.get('/api/peertube/videos', async (req: Request, res: Response) => {
    const userQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const cat = typeof req.query.cat === 'string' ? req.query.cat.trim().toLowerCase() : 'all';
    const page = Math.max(1, Math.min(40, Number(req.query.page) || 1));
    const limit = Math.max(12, Math.min(24, Number(req.query.limit) || 24));

    const ptQueries: Record<string, string> = {
      all: 'full movie film',
      hindi: 'hindi bollywood movie',
      action: 'action thriller full movie',
      scifi: 'sci-fi fantasy short film',
      animation: 'animation short film',
      documentary: 'documentary film',
    };

    const searchTerm = userQuery || ptQueries[cat] || ptQueries.all;
    const isMovieMin = !userQuery && cat !== 'animation' && cat !== 'scifi';
    const durationMin = isMovieMin ? 2400 : 120;
    const start = (page - 1) * limit;
    const cacheKey = `peertube:${cat}:${limit}:${page}:${searchTerm.toLowerCase()}`;
    const cached = ytSearchCache.get(cacheKey);
    res.setHeader('Cache-Control', 'public, max-age=300');
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ ...cached.payload, cached: true });
      return;
    }

    try {
      const sepiaUrl = `https://sepiasearch.org/api/v1/search/videos?search=${encodeURIComponent(
        searchTerm
      )}&start=${start}&count=${limit}&nsfw=false&durationMin=${durationMin}&sort=-views`;
      const sepiaRes = await fetch(sepiaUrl, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
      });
      if (!sepiaRes.ok) {
        res.status(502).json({ error: `OpenTube federation returned ${sepiaRes.status}.` });
        return;
      }

      const data = (await sepiaRes.json()) as {
        total?: number;
        data?: Array<{
          uuid?: string;
          name?: string;
          description?: string;
          duration?: number;
          publishedAt?: string;
          previewPath?: string;
          thumbnailPath?: string;
          embedPath?: string;
          account?: { host?: string };
        }>;
      };

      const rawList = Array.isArray(data.data) ? data.data : [];
      const seenUuids = new Set<string>();
      const filteredList = rawList.filter((v) => {
        if (!v.uuid || !v.name || !v.embedPath || !v.account?.host) return false;
        if (seenUuids.has(v.uuid)) return false;
        if (BLOCKED_ADULT_RE.test(v.name)) return false;
        const h = v.account.host.toLowerCase();
        if (!(/^[a-z0-9.-]+$/.test(h) && !h.endsWith('.local') && !h.endsWith('.internal'))) {
          return false;
        }
        seenUuids.add(v.uuid);
        return true;
      });

      const items = await Promise.all(
        filteredList.map(async (v, idx) => {
          const host = v.account!.host!;
          const uuid = v.uuid!;
          const cleanTitle = sanitizeExternalTitle(v.name!);
          const year =
            typeof v.publishedAt === 'string' && /^\d{4}/.test(v.publishedAt)
              ? v.publishedAt.slice(0, 4)
              : 'OpenTube';
          const thumb = v.previewPath || v.thumbnailPath || '';
          const posterUrl = thumb
            ? `https://${host}${thumb.startsWith('/') ? '' : '/'}${thumb}`
            : undefined;
          const mappedCategory =
            cat === 'animation'
              ? ('Animation' as const)
              : cat === 'scifi'
              ? ('Sci-Fi' as const)
              : cat === 'documentary'
              ? ('Documentary' as const)
              : ('Hindi Dub' as const);

          const directMeta =
            idx < 10
              ? await fetchPeerTubeMetadataAndDirectStreams(host, uuid).catch(() => null)
              : null;

          const directList = directMeta?.directServers ?? [];
          return {
            id: `pt-${uuid}`,
            title: cleanTitle,
            year,
            category: mappedCategory,
            duration: formatClockDuration(v.duration ?? 0),
            channel: 'OpenFrame OpenTube',
            servers: [
              ...directList.slice(0, 2),
              {
                id: `srv-pt-${uuid.slice(0, 12)}`,
                label: directList.length > 0 ? 'Backup Server · OpenTube HD' : 'Server 1 · OpenTube HD',
                embedUrl: `https://${host}${v.embedPath}?title=0&warningTitle=0&peertubeLink=0`,
                sourceUrl: `https://${host}/videos/watch/${encodeURIComponent(uuid)}`,
                sourceHost: 'stream-hd',
                kind: 'iframe' as const,
                quality: 'HD',
              },
            ],
            downloads: [],
            posterUrl,
            fallbackGradient: 'from-emerald-950/60 via-zinc-900 to-zinc-950',
            description:
              (v.description ? sanitizeExternalTitle(v.description).slice(0, 160) : '') ||
              `${cleanTitle} — Ad-free OpenTube stream with direct HLS/MP4 playback.`,
            addedAt: new Date().toISOString().slice(0, 10),
            published: true,
          };
        })
      );

      const payload = {
        items,
        page,
        hasMore: start + rawList.length < (data.total ?? 0) && page < 40,
      };
      ytSearchCache.set(cacheKey, {
        expiresAt: Date.now() + 10 * 60 * 1000,
        payload,
      });
      res.json({ ...payload, cached: false });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Full-clip AI dubbing (optional Cloud Gemini AI mode)
  app.post('/api/dub/full-video', async (req: Request, res: Response) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured in Settings > Secrets.',
      });
      return;
    }

    const sourceType = req.body?.sourceType === 'upload' ? 'upload' : 'demo';
    const langCode =
      typeof req.body?.targetLang === 'string' && LANGUAGE_LABELS[req.body.targetLang]
        ? req.body.targetLang
        : 'hi';
    const rawVoice = typeof req.body?.voiceName === 'string' ? req.body.voiceName : 'Kore';
    const voiceName = ALLOWED_VOICES.has(rawVoice) ? rawVoice : 'Kore';

    let mediaBase64 = '';
    let mediaMimeType = 'video/mp4';

    try {
      if (sourceType === 'upload') {
        const uploadedBase64 =
          typeof req.body?.videoBase64 === 'string' ? req.body.videoBase64 : '';
        const uploadedMime =
          typeof req.body?.mimeType === 'string' ? req.body.mimeType : 'video/mp4';
        if (!uploadedBase64) {
          res.status(400).json({ error: 'No uploaded video data received.' });
          return;
        }
        if (!uploadedMime.startsWith('video/') && !uploadedMime.startsWith('audio/')) {
          res.status(400).json({ error: 'Unsupported media MIME type.' });
          return;
        }
        mediaBase64 = uploadedBase64;
        mediaMimeType = uploadedMime;
      } else {
        const videoBuffer = await getDemoVideoBuffer();
        mediaBase64 = videoBuffer.toString('base64');
        mediaMimeType = 'video/mp4';
      }

      const targetLanguageDesc = LANGUAGE_LABELS[langCode];
      const analysisResponse = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: mediaMimeType,
                data: mediaBase64,
              },
            },
            {
              text: `Listen carefully to the spoken dialogue in this video from start to finish.
Extract every spoken line with accurate timestamps (startSec and endSec in seconds) and translate each line into ${targetLanguageDesc} so it sounds natural when dubbed aloud as cinema voiceover and fits comfortably within the timing of each line.
Do NOT invent lines that are not spoken. Return strictly JSON matching the schema.`,
            },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                startSec: { type: Type.NUMBER },
                endSec: { type: Type.NUMBER },
                originalText: { type: Type.STRING },
                translatedText: { type: Type.STRING },
              },
              required: ['startSec', 'endSec', 'originalText', 'translatedText'],
            },
          },
        },
      });

      const rawJson = (analysisResponse.text ?? '[]').trim();
      const parsedSegments = JSON.parse(rawJson) as Array<{
        startSec: number;
        endSec: number;
        originalText: string;
        translatedText: string;
      }>;

      const cleanSegments = parsedSegments
        .filter(
          (s) =>
            s &&
            typeof s.startSec === 'number' &&
            typeof s.translatedText === 'string' &&
            s.translatedText.trim().length > 0
        )
        .slice(0, 20);

      if (cleanSegments.length === 0) {
        res.status(422).json({
          error: 'No spoken dialogue was detected in this video clip to dub.',
        });
        return;
      }

      const dubbedSegments = await Promise.all(
        cleanSegments.map(async (seg) => {
          const ttsResp = await ttsAi.models.generateContent({
            model: 'gemini-3.8-flash-lite-tts',
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: seg.translatedText,
                    speechMetadata: {
                      style: 'Expressive cinema voiceover actor matching dramatic film pacing',
                    },
                  },
                ],
              },
            ],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
            },
          });

          const audioBase64 = ttsResp.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data ?? '';
          return {
            startSec: Number(seg.startSec.toFixed(2)),
            endSec: Number((seg.endSec || seg.startSec + 3).toFixed(2)),
            originalText: seg.originalText,
            translatedText: seg.translatedText,
            audioBase64,
          };
        })
      );

      res.json({
        targetLang: langCode,
        voiceName,
        segments: dubbedSegments.filter((s) => s.audioBase64.length > 0),
      });
    } catch (err) {
      res.status(500).json({ error: getErrorMessage(err) });
    }
  });

  // --- Social Reels, Follow, Direct SMS & WhatsApp-Style Calling Store ---
  interface SocialProfileRecord {
    userId: string;
    connectCode: string;
    displayName: string;
    handle: string;
    avatarColor: string;
    online: boolean;
    lastSeenAt: number;
  }

  interface SocialCommentRecord {
    id: string;
    reelId: string;
    userId: string;
    authorName: string;
    authorHandle: string;
    avatarColor: string;
    text: string;
    createdAt: number;
  }

  interface ReelRecord {
    id: string;
    title: string;
    caption: string;
    category: 'hindi' | 'bhojpuri' | 'cricket' | 'comedy' | 'cinema';
    durationLabel: string;
    videoUrl: string;
    kind: 'video' | 'iframe';
    posterUrl?: string;
    creatorUserId: string;
    creatorName: string;
    creatorHandle: string;
    avatarColor: string;
    createdAt: number;
  }

  interface DirectMessageRecord {
    id: string;
    threadKey: string;
    fromUserId: string;
    toUserId: string;
    text: string;
    createdAt: number;
    reelShare?: {
      id: string;
      title: string;
      posterUrl?: string;
    };
  }

  const socialUsers = new Map<string, SocialProfileRecord>();
  const socialCodeToUserId = new Map<string, string>();
  const socialSocketsByUserId = new Map<string, Set<WebSocket>>();
  const socialHttpQueueByUserId = new Map<string, Array<Record<string, unknown>>>();
  const socialFollows = new Map<string, Set<string>>();
  const dmThreads = new Map<string, DirectMessageRecord[]>();
  const customReels: ReelRecord[] = [];
  const reelLikes = new Map<string, Set<string>>();
  const reelComments = new Map<string, SocialCommentRecord[]>();
  const reelsFeedCache = new Map<string, { expiresAt: number; items: ReelRecord[] }>();

  function deriveConnectCodeForUser(userId: string, preferred?: unknown): string {
    if (typeof preferred === 'string') {
      const cleaned = preferred.replace(/\D/g, '').slice(0, 6);
      if (cleaned.length === 6) {
        const owner = socialCodeToUserId.get(cleaned);
        if (!owner || owner === userId) return cleaned;
      }
    }
    const existing = socialUsers.get(userId)?.connectCode;
    if (existing && /^\d{6}$/.test(existing)) return existing;
    let hash = 0;
    for (let i = 0; i < userId.length; i++) {
      hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
    }
    let code = String(100000 + (hash % 900000));
    for (let attempt = 0; attempt < 20; attempt++) {
      const owner = socialCodeToUserId.get(code);
      if (!owner || owner === userId) return code;
      code = String(100000 + ((hash + attempt * 7919) % 900000));
    }
    return code;
  }

  function isUserActiveOnline(u: SocialProfileRecord): boolean {
    const sockets = socialSocketsByUserId.get(u.userId);
    if (sockets && sockets.size > 0) return true;
    return u.online && Date.now() - u.lastSeenAt < 30_000;
  }

  function getDmThreadKey(userA: string, userB: string): string {
    return userA < userB ? `${userA}::${userB}` : `${userB}::${userA}`;
  }

  function sanitizeUserId(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    return raw.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
  }

  function countFollowers(userId: string): number {
    let total = 0;
    for (const set of socialFollows.values()) {
      if (set.has(userId)) total += 1;
    }
    return total;
  }

  function getFollowingList(userId: string): string[] {
    return Array.from(socialFollows.get(userId) ?? []);
  }

  function serializeSocialUsers() {
    return Array.from(socialUsers.values())
      .map((u) => ({
        ...u,
        online: isUserActiveOnline(u),
      }))
      .sort((a, b) => {
        if (a.online !== b.online) return a.online ? -1 : 1;
        return b.lastSeenAt - a.lastSeenAt;
      })
      .slice(0, 120)
      .map((u) => ({
        userId: u.userId,
        connectCode: u.connectCode,
        displayName: u.displayName,
        handle: u.handle,
        avatarColor: u.avatarColor,
        online: u.online,
        lastSeenAt: u.lastSeenAt,
        followersCount: countFollowers(u.userId),
        followingCount: (socialFollows.get(u.userId) ?? new Set()).size,
      }));
  }

  function queueSocialHttpEvent(userId: string, payload: unknown) {
    if (!userId || !payload || typeof payload !== 'object') return;
    let queue = socialHttpQueueByUserId.get(userId);
    if (!queue) {
      queue = [];
      socialHttpQueueByUserId.set(userId, queue);
    }
    queue.push(payload as Record<string, unknown>);
    if (queue.length > 60) {
      queue.splice(0, queue.length - 60);
    }
  }

  function sendToUser(userId: string, payload: unknown) {
    const sockets = socialSocketsByUserId.get(userId);
    let sentOverWs = false;
    if (sockets && sockets.size > 0) {
      const encoded = JSON.stringify(payload);
      for (const sock of sockets) {
        if (sock.readyState === sock.OPEN) {
          sock.send(encoded);
          sentOverWs = true;
        }
      }
    }
    if (!sentOverWs) {
      queueSocialHttpEvent(userId, payload);
    }
  }

  function broadcastSocial(payload: unknown, excludeUserId?: string) {
    const encoded = JSON.stringify(payload);
    for (const [uid, sockets] of socialSocketsByUserId.entries()) {
      if (excludeUserId && uid === excludeUserId) continue;
      for (const sock of sockets) {
        if (sock.readyState === sock.OPEN) {
          sock.send(encoded);
        }
      }
    }
  }

  // --- Shared Global Catalog & Live App Release Broadcast Store (persisted to disk) ---
  interface SharedServerItem {
    id: string;
    label: string;
    embedUrl: string;
    sourceUrl: string;
    sourceHost: string;
    kind: 'iframe' | 'video';
    quality?: string;
  }

  interface SharedDownloadItem {
    id: string;
    label: string;
    quality: string;
    format: string;
    size?: string;
    url: string;
    license: string;
  }

  interface SharedVideoRecord {
    id: string;
    title: string;
    year: string;
    imdbId?: string;
    rating?: string;
    director?: string;
    cast?: string;
    category: string;
    duration: string;
    channel: string;
    servers: SharedServerItem[];
    downloads: SharedDownloadItem[];
    srtUrl?: string;
    posterUrl?: string;
    fallbackGradient: string;
    description: string;
    addedAt: string;
    published: boolean;
    featured?: boolean;
    isCustom?: boolean;
  }

  interface SharedAppRelease {
    version: string;
    buildNumber: number;
    title: string;
    notes: string;
    apkUrl?: string;
    webAppUrl?: string;
    otaManifestUrl?: string;
    githubRepo?: string;
    githubBranch?: string;
    commitSha?: string;
    distHash?: string;
    forceUpdate: boolean;
    updatedAt: number;
  }

  interface SharedAdConfig {
    enabled: boolean;
    bannerEnabled: boolean;
    bannerTitle: string;
    bannerText: string;
    bannerImageUrl?: string;
    bannerLinkUrl?: string;
    bannerCtaText: string;
    preRollEnabled: boolean;
    preRollTitle: string;
    preRollVastUrl?: string;
    preRollMediaUrl?: string;
    preRollLinkUrl?: string;
    preRollSkipSec: number;
    cricketOverBreakAdsEnabled?: boolean;
    useGoogleImaSdk?: boolean;
    useFullscreenAdmobFallback?: boolean;
    adEnvironment?: 'auto' | 'test' | 'live';
    inmobiAppKey?: string;
    inmobiPlacementId?: string;
    admobAppId?: string;
    admobAppOpenId?: string;
    admobInterstitialId?: string;
    admobRewardedId?: string;
    admobBannerId?: string;
    footerAdEnabled: boolean;
    footerAdText: string;
    footerAdLinkUrl?: string;
    customHtmlSnippet?: string;
    updatedAt: number;
  }

  interface SharedDomainConfig {
    customAppDomain?: string;
    customMirrorDomain?: string;
    updatedAt: number;
  }

  interface SharedAutoIngestConfig {
    enabled: boolean;
    intervalMinutes: number;
    lastRunAt: number;
    lastAddedCount: number;
    totalAutoUploaded: number;
    lastSourceSummary?: string;
  }

  interface SharedPersistedState {
    catalogRevision: number;
    sharedCatalog: SharedVideoRecord[];
    deletedSharedIds: string[];
    appRelease: SharedAppRelease;
    adConfig: SharedAdConfig;
    domainConfig: SharedDomainConfig;
    autoIngest: SharedAutoIngestConfig;
    discoveredDomains?: DiscoveredDomainsMap;
  }

  const DEFAULT_AUTO_INGEST_CONFIG: SharedAutoIngestConfig = {
    enabled: true,
    intervalMinutes: 10,
    lastRunAt: 0,
    lastAddedCount: 0,
    totalAutoUploaded: 0,
  };

  const DEFAULT_DOMAIN_CONFIG: SharedDomainConfig = {
    updatedAt: Date.now(),
  };

  function normalizeCustomOriginInput(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim().replace(/\/+$/, '');
    if (!trimmed) return undefined;
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
      const u = new URL(withProto);
      if (!u.hostname || !u.hostname.includes('.')) return undefined;
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
      return `${u.protocol}//${u.host}`.slice(0, 240);
    } catch {
      return undefined;
    }
  }

  function sanitizeDomainConfigSync(raw: unknown): SharedDomainConfig {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ...DEFAULT_DOMAIN_CONFIG };
    }
    const obj = raw as Record<string, unknown>;
    return {
      customAppDomain: normalizeCustomOriginInput(obj.customAppDomain),
      customMirrorDomain: normalizeCustomOriginInput(obj.customMirrorDomain),
      updatedAt: Number(obj.updatedAt) || Date.now(),
    };
  }

  const ALLOWED_SHARED_CATEGORIES = new Set([
    'Live Cricket',
    'Cricket News',
    'Live News',
    'TV Shows',
    'Study & Live',
    'Hindi Dub',
    'Hindi Songs',
    'Bhojpuri Songs',
    'Sci-Fi',
    'Animation',
    'Documentary',
    'Series',
    'Classic',
    'Custom',
  ]);

  function resolveSharedStatePath(): string {
    const localDataDir = path.join(process.cwd(), '.data');
    try {
      if (!fs.existsSync(localDataDir)) {
        fs.mkdirSync(localDataDir, { recursive: true });
      }
      fs.accessSync(localDataDir, fs.constants.W_OK);
      return path.join(localDataDir, 'openframe-shared-state.json');
    } catch {
      return path.join(os.tmpdir(), 'openframe-shared-state.json');
    }
  }

  const SHARED_STATE_PATH = resolveSharedStatePath();

  const DEFAULT_APP_RELEASE: SharedAppRelease = {
    version: '3.3.338',
    buildNumber: 338,
    title: 'CinePulse Update',
    notes:
      'Faster movie playback, improved streaming reliability, and bug fixes for CinePulse.',
    githubRepo: 'by7484040420-cell/Cine-plus-',
    githubBranch: 'main',
    otaManifestUrl:
      'https://raw.githubusercontent.com/by7484040420-cell/Cine-plus-/ota-dist/ota-manifest.json',
    forceUpdate: false,
    updatedAt: Date.now(),
  };

  const DEFAULT_INMOBI_APP_KEY = '10000272245';
  const DEFAULT_INMOBI_PLACEMENT_ID = '10000936904';
  const INMOBI_VAST_ENDPOINT = 'https://api.w.inmobi.com/showad/v3/vast';
  const LEGACY_GOOGLE_TEST_VAST_RE =
    /pubads\.g\.doubleclick\.net\/gampad\/ads.*\/21775744923\/external\/single_preroll_skippable/i;

  function buildInMobiVastEndpoint(
    placementId = DEFAULT_INMOBI_PLACEMENT_ID,
    appKey = DEFAULT_INMOBI_APP_KEY
  ): string {
    const cleanPlacement = placementId.replace(/\D/g, '') || DEFAULT_INMOBI_PLACEMENT_ID;
    const cleanAppKey = appKey.replace(/\D/g, '') || DEFAULT_INMOBI_APP_KEY;
    return `${INMOBI_VAST_ENDPOINT}?placementId=${encodeURIComponent(cleanPlacement)}&appKey=${encodeURIComponent(cleanAppKey)}&bundleId=app.openframe.cinema&format=vast`;
  }

  const DEFAULT_VAST_PREROLL_URL = buildInMobiVastEndpoint(
    DEFAULT_INMOBI_PLACEMENT_ID,
    DEFAULT_INMOBI_APP_KEY
  );
  const DEFAULT_ADMOB_APP_ID = 'ca-app-pub-8931115059091732~4235273682';
  const DEFAULT_ADMOB_INTERSTITIAL_ID = 'ca-app-pub-8931115059091732/1178855189';
  const DEFAULT_ADMOB_REWARDED_ID = 'ca-app-pub-8931115059091732/2150668849';
  const LEGACY_ADMOB_INTERSTITIAL_ID = 'ca-app-pub-8931115059091732/6568601012';

  const DEFAULT_AD_CONFIG: SharedAdConfig = {
    enabled: true,
    bannerEnabled: true,
    bannerTitle: 'CinePulse House Sponsor · 5,000+ Movies & All-Country Cricket',
    bannerText: 'Stream HD Movies, Web Series & Live Cricket Free on CinePulse.',
    bannerCtaText: 'Watch Now',
    preRollEnabled: true,
    preRollTitle: 'CinePulse Video Ad',
    preRollVastUrl: DEFAULT_VAST_PREROLL_URL,
    preRollSkipSec: 5,
    cricketOverBreakAdsEnabled: true,
    useFullscreenAdmobFallback: true,
    inmobiAppKey: DEFAULT_INMOBI_APP_KEY,
    inmobiPlacementId: DEFAULT_INMOBI_PLACEMENT_ID,
    admobAppId: DEFAULT_ADMOB_APP_ID,
    admobInterstitialId: DEFAULT_ADMOB_INTERSTITIAL_ID,
    admobRewardedId: DEFAULT_ADMOB_REWARDED_ID,
    footerAdEnabled: true,
    footerAdText: 'CinePulse Official Network · 5,000+ Movies, JioHotstar, Netflix & Free Global Cricket',
    updatedAt: Date.now(),
  };

  function sanitizeAdConfigSync(raw: unknown): SharedAdConfig {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ...DEFAULT_AD_CONFIG };
    }
    const obj = raw as Record<string, unknown>;
    const pickHttps = (val: unknown, maxLen = 600): string | undefined => {
      if (typeof val !== 'string') return undefined;
      const clean = val.trim();
      if (!clean) return undefined;
      if (/^https:\/\//i.test(clean)) return clean.slice(0, maxLen);
      return undefined;
    };
    const pickMedia = (val: unknown): string | undefined => {
      if (typeof val !== 'string') return undefined;
      const clean = val.trim();
      if (!clean) return undefined;
      if (isSafeInternalMediaPath(clean) || /^https:\/\//i.test(clean)) {
        return clean.slice(0, 600);
      }
      return undefined;
    };
    const pickAdmob = (val: unknown, fallback: string): string | undefined => {
      if (typeof val !== 'string') return fallback;
      const clean = val.trim();
      if (!clean) return undefined;
      if (/^ca-app-pub-\d{10,20}[~/]\d{6,16}$/i.test(clean)) return clean;
      return undefined;
    };
    const pickNumericId = (val: unknown, fallback: string): string => {
      if (typeof val !== 'string') return fallback;
      const digits = val.replace(/\D/g, '').slice(0, 24);
      return digits.length >= 6 ? digits : fallback;
    };
    const inmobiAppKey = pickNumericId(obj.inmobiAppKey, DEFAULT_INMOBI_APP_KEY);
    const inmobiPlacementId = pickNumericId(obj.inmobiPlacementId, DEFAULT_INMOBI_PLACEMENT_ID);
    const adEnvironment: 'auto' | 'test' | 'live' =
      obj.adEnvironment === 'test' || obj.adEnvironment === 'live' || obj.adEnvironment === 'auto'
        ? obj.adEnvironment
        : 'auto';
    const skipRaw = Number(obj.preRollSkipSec);
    const hasExplicitVast = typeof obj.preRollVastUrl === 'string';
    const rawVastSanitized = hasExplicitVast ? pickHttps(obj.preRollVastUrl, 1200) ?? '' : '';
    const isCustomNonInMobiVast =
      Boolean(rawVastSanitized) &&
      !/api\.w\.inmobi\.com\/showad\/v3\/vast/i.test(rawVastSanitized) &&
      !(adEnvironment !== 'test' && LEGACY_GOOGLE_TEST_VAST_RE.test(rawVastSanitized));
    const shouldUpgradeToInMobi =
      !isCustomNonInMobiVast &&
      (!rawVastSanitized ||
        (adEnvironment !== 'test' && LEGACY_GOOGLE_TEST_VAST_RE.test(rawVastSanitized)) ||
        /api\.w\.inmobi\.com\/showad\/v3\/vast/i.test(rawVastSanitized));
    const resolvedVastUrl = shouldUpgradeToInMobi
      ? buildInMobiVastEndpoint(inmobiPlacementId, inmobiAppKey)
      : rawVastSanitized;
    return {
      enabled: Boolean(obj.enabled),
      bannerEnabled: Boolean(obj.bannerEnabled),
      bannerTitle:
        typeof obj.bannerTitle === 'string' && obj.bannerTitle.trim()
          ? obj.bannerTitle.trim().slice(0, 90)
          : DEFAULT_AD_CONFIG.bannerTitle,
      bannerText:
        typeof obj.bannerText === 'string' ? obj.bannerText.trim().slice(0, 220) : DEFAULT_AD_CONFIG.bannerText,
      bannerImageUrl: pickHttps(obj.bannerImageUrl),
      bannerLinkUrl: pickHttps(obj.bannerLinkUrl),
      bannerCtaText:
        typeof obj.bannerCtaText === 'string' && obj.bannerCtaText.trim()
          ? obj.bannerCtaText.trim().slice(0, 32)
          : DEFAULT_AD_CONFIG.bannerCtaText,
      preRollEnabled: hasExplicitVast ? Boolean(obj.preRollEnabled) : true,
      preRollTitle:
        typeof obj.preRollTitle === 'string' && obj.preRollTitle.trim()
          ? obj.preRollTitle.trim().slice(0, 90)
          : DEFAULT_AD_CONFIG.preRollTitle,
      preRollVastUrl: resolvedVastUrl,
      preRollMediaUrl: pickMedia(obj.preRollMediaUrl),
      preRollLinkUrl: pickHttps(obj.preRollLinkUrl),
      preRollSkipSec: Number.isFinite(skipRaw) ? Math.min(30, Math.max(2, Math.round(skipRaw))) : 5,
      cricketOverBreakAdsEnabled:
        typeof obj.cricketOverBreakAdsEnabled === 'boolean' ? obj.cricketOverBreakAdsEnabled : true,
      useGoogleImaSdk: typeof obj.useGoogleImaSdk === 'boolean' ? obj.useGoogleImaSdk : true,
      useFullscreenAdmobFallback:
        typeof obj.useFullscreenAdmobFallback === 'boolean'
          ? obj.useFullscreenAdmobFallback
          : true,
      adEnvironment:
        obj.adEnvironment === 'test' || obj.adEnvironment === 'live' || obj.adEnvironment === 'auto'
          ? obj.adEnvironment
          : 'auto',
      inmobiAppKey,
      inmobiPlacementId,
      admobAppId: pickAdmob(obj.admobAppId, DEFAULT_ADMOB_APP_ID),
      admobAppOpenId:
        typeof obj.admobAppOpenId === 'string' &&
        /^ca-app-pub-\d{10,20}\/\d{6,16}$/i.test(obj.admobAppOpenId.trim())
          ? obj.admobAppOpenId.trim()
          : undefined,
      admobInterstitialId: (() => {
        const picked = pickAdmob(obj.admobInterstitialId, DEFAULT_ADMOB_INTERSTITIAL_ID);
        return picked === LEGACY_ADMOB_INTERSTITIAL_ID ? DEFAULT_ADMOB_INTERSTITIAL_ID : picked;
      })(),
      admobRewardedId: pickAdmob(obj.admobRewardedId, DEFAULT_ADMOB_REWARDED_ID),
      admobBannerId:
        typeof obj.admobBannerId === 'string' &&
        /^ca-app-pub-\d{10,20}\/\d{6,16}$/i.test(obj.admobBannerId.trim())
          ? obj.admobBannerId.trim()
          : undefined,
      footerAdEnabled: Boolean(obj.footerAdEnabled),
      footerAdText:
        typeof obj.footerAdText === 'string' && obj.footerAdText.trim()
          ? obj.footerAdText.trim().slice(0, 140)
          : DEFAULT_AD_CONFIG.footerAdText,
      footerAdLinkUrl: pickHttps(obj.footerAdLinkUrl),
      customHtmlSnippet:
        typeof obj.customHtmlSnippet === 'string' && obj.customHtmlSnippet.trim()
          ? obj.customHtmlSnippet.trim().slice(0, 4000)
          : undefined,
      updatedAt: Number(obj.updatedAt) || Date.now(),
    };
  }

  function sanitizeAutoIngestSync(raw: unknown): SharedAutoIngestConfig {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ...DEFAULT_AUTO_INGEST_CONFIG };
    }
    const obj = raw as Record<string, unknown>;
    const intervalRaw = Number(obj.intervalMinutes);
    return {
      enabled: obj.enabled !== false,
      intervalMinutes: Number.isFinite(intervalRaw)
        ? Math.min(180, Math.max(5, Math.round(intervalRaw)))
        : DEFAULT_AUTO_INGEST_CONFIG.intervalMinutes,
      lastRunAt: Number(obj.lastRunAt) || 0,
      lastAddedCount: Math.max(0, Math.trunc(Number(obj.lastAddedCount) || 0)),
      totalAutoUploaded: Math.max(0, Math.trunc(Number(obj.totalAutoUploaded) || 0)),
      lastSourceSummary:
        typeof obj.lastSourceSummary === 'string'
          ? obj.lastSourceSummary.slice(0, 220)
          : undefined,
    };
  }

  function loadSharedState(): SharedPersistedState {
    try {
      if (fs.existsSync(SHARED_STATE_PATH)) {
        const raw = JSON.parse(fs.readFileSync(SHARED_STATE_PATH, 'utf8')) as Partial<SharedPersistedState>;
        const sanitizedAd = sanitizeAdConfigSync(raw.adConfig);
        const resolvedAdConfig =
          !raw.adConfig || (!sanitizedAd.enabled && sanitizedAd.bannerTitle === 'Sponsored Partner')
            ? { ...DEFAULT_AD_CONFIG }
            : {
                ...sanitizedAd,
                bannerEnabled: sanitizedAd.bannerEnabled !== false,
                footerAdEnabled: sanitizedAd.footerAdEnabled !== false,
              };
        return {
          catalogRevision: Number.isFinite(raw.catalogRevision) ? Number(raw.catalogRevision) : 1,
          sharedCatalog: Array.isArray(raw.sharedCatalog)
            ? deduplicateCinemaItems(
                raw.sharedCatalog
                  .filter(
                    (it): it is SharedVideoRecord =>
                      Boolean(it && typeof it === 'object' && typeof (it as { id?: unknown }).id === 'string') &&
                      !(it as { id: string }).id.startsWith('yt-') &&
                      !isNonMovieTrailerOrNewsTitle((it as { title?: string }).title) &&
                      !(Array.isArray((it as { servers?: Array<{ embedUrl?: string; sourceUrl?: string }> }).servers) &&
                        (it as { servers: Array<{ embedUrl?: string; sourceUrl?: string }> }).servers.every((s) =>
                          /youtube\.com|youtube-nocookie\.com|youtu\.be/i.test(`${s.embedUrl || ''} ${s.sourceUrl || ''}`)
                        )) &&
                      isHindiCinemaVideo(it as { id: string; title?: string; category?: string; description?: string; channel?: string })
                  )
                  .map((it) => {
                    const existingSrvs = Array.isArray(it.servers) ? it.servers : [];
                    const cleanImdb =
                      (typeof it.imdbId === 'string' && /^tt\d{6,10}$/i.test(it.imdbId) ? it.imdbId.toLowerCase() : undefined) ||
                      it.id.match(/^(?:hp4u|tp|imdb)-(tt\d{6,10})/i)?.[1]?.toLowerCase() ||
                      existingSrvs.map((s) => `${s.embedUrl || ''} ${s.sourceUrl || ''}`.match(/\b(tt\d{6,10})\b/i)?.[1]?.toLowerCase()).find(Boolean);
                    const isSeries =
                      it.category === 'Series' ||
                      existingSrvs.some((s) => /\/tv\/|\/series\//i.test(s.embedUrl || ''));
                    const sandboxSafeSrvs = cleanImdb
                      ? buildThirdPartyStreamingMirrors(cleanImdb, isSeries)
                          .filter((m) => /embed\.cinelite\.(?:st|wtf)|vaplayer\.ru|autoembed\.me|framextv\.|vidsrc\.to|hnembed\.cc|vidprime\.top|vidfast\.vc/i.test(m.embedUrl))
                          .map((m) => ({
                            id: m.id,
                            label: m.label,
                            embedUrl: m.embedUrl,
                            sourceUrl: m.sourceUrl,
                            sourceHost: m.sourceHost,
                            kind: m.kind,
                            quality: m.quality || 'HD',
                          }))
                      : [];
                    const deadHostRe = /(?:youtube(?:-nocookie)?\.com|youtu\.be|rivestream\.app|moviesapi\.club|embed\.su|multiembed\.mov|vidjoy\.pro|vidsrc\.pm|vidsrc\.me|nontongo\.win|vidsrc\.xyz|vidsrc\.cc|rozgarlelo\.modiplay\.xyz|streams\.theneozen\.com|embed\.vidrift\.net|2embed\.cc|arrowtv\.net\/(?:watch|embed)\/|1tube\.org\/watch\/)/i;
                    const legacyScraperRe = /^\/api\/(?:vegamovies|hdhub4u|filmyfly)\/stream/i;
                    const canonServer = (s: SharedVideoRecord['servers'][number]) => {
                      let url = (s.embedUrl || '').trim();
                      if (/^https?:\/\/(?:www\.)?vidcore\.net\b/i.test(url)) {
                        url = url.replace(/vidcore\.net/i, 'vidcore.io');
                      }
                      if (/^https?:\/\/(?:www\.)?vidfast\.pro\b/i.test(url)) {
                        url = url.replace(/vidfast\.pro/i, 'vidfast.vc');
                      }
                      if (/^https?:\/\/(?:www\.)?hdplay4u\.tv\b/i.test(url)) {
                        url = url.replace(/hdplay4u\.tv/i, 'hdplay4u.net');
                      }
                      if (/^https?:\/\/(?:www\.)?hdplay4u\.net\/(?:movie|embed)\/(tt\d+)/i.test(url)) {
                        url = url.replace(/hdplay4u\.net\/(?:movie|embed)\/(tt\d+)/i, 'hdplay4u.net/$1');
                      }
                      if (/^https?:\/\/embed\.cinelite\.xyz\b/i.test(url)) {
                        url = url.replace(/embed\.cinelite\.xyz/i, 'embed.cinelite.st');
                      }
                      return url !== s.embedUrl ? { ...s, embedUrl: url } : s;
                    };
                    const hdPlayHlsSrv: SharedVideoRecord['servers'][number][] =
                      cleanImdb && !isSeries
                        ? [
                            {
                              id: `srv-hdplay-hls-${cleanImdb}`,
                              label: 'Server 1 · Adaptive HLS (Low-MB / Hindi)',
                              embedUrl: `/api/stream/hdplay/${cleanImdb}.m3u8`,
                              sourceUrl: `https://hdplay4u.net/${cleanImdb}`,
                              sourceHost: 'cinepulse-hls',
                              kind: 'video',
                              quality: 'Auto HLS',
                            },
                          ]
                        : [];
                    const mergedMap = new Map<string, SharedVideoRecord['servers'][number]>();
                    for (const rawSrv of [...hdPlayHlsSrv, ...existingSrvs, ...sandboxSafeSrvs]) {
                      if (!rawSrv?.embedUrl) continue;
                      const s = canonServer(rawSrv);
                      if (deadHostRe.test(s.embedUrl)) continue;
                      if (!mergedMap.has(s.embedUrl)) mergedMap.set(s.embedUrl, s);
                    }
                    const rankServer = (s: SharedVideoRecord['servers'][number]) => {
                      const u = (s.embedUrl || '').toLowerCase();
                      if (/^\/api\/stream\/hdplay\//.test(u)) return 0;
                      if (/^\/api\/stream\/(?:vidaraa|dm-hls)\//.test(u)) return 1;
                      if (legacyScraperRe.test(u)) return 99;
                      if (s.kind === 'video') return 2;
                      if (/framextv\.|arrowtv\.net\/(?:watch|movie)\/|embed\.cinelite\.wtf|vidcore\.io/.test(u)) return 3;
                      if (/hdplay4u\.net\/(?:watch\/)?tt|vidprime\.top|vidsrc\.sh|autoembed\.me|hnembed\.cc|vaplayer\.ru|vidfast\.vc|vidlink\.pro|vidsrc\.to|embed\.cinelite\.st/.test(u)) return 4;
                      return 5;
                    };
                    const orderedServers = Array.from(mergedMap.values()).sort((a, b) => rankServer(a) - rankServer(b));
                    return orderedServers.length > 0 ? { ...it, servers: orderedServers } : { ...it, servers: [] };
                  }),
                { dedupeByTitle: true }
              ).slice(0, 7500)
            : [],
          deletedSharedIds: Array.isArray(raw.deletedSharedIds)
            ? raw.deletedSharedIds.filter((x): x is string => typeof x === 'string').slice(-600)
            : [],
          adConfig: resolvedAdConfig,
          domainConfig: sanitizeDomainConfigSync(raw.domainConfig),
          autoIngest: sanitizeAutoIngestSync(raw.autoIngest),
          discoveredDomains:
            raw.discoveredDomains && typeof raw.discoveredDomains === 'object'
              ? {
                  vega: normalizeCustomOriginInput(raw.discoveredDomains.vega),
                  hdhub4u: normalizeCustomOriginInput(raw.discoveredDomains.hdhub4u),
                  hdplay: normalizeCustomOriginInput(raw.discoveredDomains.hdplay),
                  arrowtv: normalizeCustomOriginInput(raw.discoveredDomains.arrowtv),
                  framextv: normalizeCustomOriginInput(raw.discoveredDomains.framextv),
                  alrounderlive: normalizeCustomOriginInput(raw.discoveredDomains.alrounderlive),
                  updatedAt: Number(raw.discoveredDomains.updatedAt) || 0,
                }
              : { updatedAt: 0 },
          appRelease:
            raw.appRelease &&
            typeof raw.appRelease.version === 'string' &&
            Number(raw.appRelease.buildNumber || 0) >= DEFAULT_APP_RELEASE.buildNumber
              ? (() => {
                  const rawRepo =
                    typeof raw.appRelease.githubRepo === 'string'
                      ? raw.appRelease.githubRepo.trim().slice(0, 120)
                      : undefined;
                  const cleanRepo =
                    rawRepo && /^by7484040420-cell\/Ai$/i.test(rawRepo)
                      ? DEFAULT_APP_RELEASE.githubRepo
                      : rawRepo || DEFAULT_APP_RELEASE.githubRepo;
                  const rawOta =
                    typeof raw.appRelease.otaManifestUrl === 'string' &&
                    /^https:\/\//i.test(raw.appRelease.otaManifestUrl)
                      ? raw.appRelease.otaManifestUrl.slice(0, 500)
                      : undefined;
                  const cleanOta =
                    rawOta && /by7484040420-cell\/Ai(?:\/|$)/i.test(rawOta)
                      ? DEFAULT_APP_RELEASE.otaManifestUrl
                      : rawOta || DEFAULT_APP_RELEASE.otaManifestUrl;
                  const rawWeb =
                    typeof raw.appRelease.webAppUrl === 'string' &&
                    /^https:\/\//i.test(raw.appRelease.webAppUrl) &&
                    !/^https:\/\/example\.com\/?$/i.test(raw.appRelease.webAppUrl.trim())
                      ? raw.appRelease.webAppUrl.slice(0, 500)
                      : undefined;
                  return {
                    version: raw.appRelease.version.slice(0, 24),
                    buildNumber: Math.max(
                      DEFAULT_APP_RELEASE.buildNumber,
                      Number(raw.appRelease.buildNumber) || DEFAULT_APP_RELEASE.buildNumber
                    ),
                    title: String(raw.appRelease.title || DEFAULT_APP_RELEASE.title).slice(0, 120),
                    notes: String(raw.appRelease.notes || DEFAULT_APP_RELEASE.notes).slice(0, 500),
                    apkUrl:
                      typeof raw.appRelease.apkUrl === 'string' &&
                      /^https:\/\//i.test(raw.appRelease.apkUrl)
                        ? raw.appRelease.apkUrl.slice(0, 500)
                        : undefined,
                    webAppUrl: rawWeb,
                    otaManifestUrl: cleanOta,
                    githubRepo: cleanRepo,
                    githubBranch:
                      typeof raw.appRelease.githubBranch === 'string'
                        ? raw.appRelease.githubBranch.slice(0, 60)
                        : DEFAULT_APP_RELEASE.githubBranch,
                    commitSha:
                      typeof raw.appRelease.commitSha === 'string'
                        ? raw.appRelease.commitSha.slice(0, 40)
                        : undefined,
                    distHash:
                      typeof raw.appRelease.distHash === 'string'
                        ? raw.appRelease.distHash.slice(0, 64)
                        : undefined,
                    forceUpdate: Boolean(raw.appRelease.forceUpdate),
                    updatedAt: Number(raw.appRelease.updatedAt) || Date.now(),
                  };
                })()
              : (() => {
                  const rawRepo =
                    typeof raw.appRelease?.githubRepo === 'string'
                      ? raw.appRelease.githubRepo.trim().slice(0, 120)
                      : undefined;
                  const cleanRepo =
                    rawRepo && !/^by7484040420-cell\/Ai$/i.test(rawRepo)
                      ? rawRepo
                      : DEFAULT_APP_RELEASE.githubRepo;
                  const rawOta =
                    typeof raw.appRelease?.otaManifestUrl === 'string' &&
                    /^https:\/\//i.test(raw.appRelease.otaManifestUrl)
                      ? raw.appRelease.otaManifestUrl.slice(0, 500)
                      : undefined;
                  const cleanOta =
                    rawOta && !/by7484040420-cell\/Ai(?:\/|$)/i.test(rawOta)
                      ? rawOta
                      : DEFAULT_APP_RELEASE.otaManifestUrl;
                  const rawWeb =
                    typeof raw.appRelease?.webAppUrl === 'string' &&
                    /^https:\/\//i.test(raw.appRelease.webAppUrl) &&
                    !/^https:\/\/example\.com\/?$/i.test(raw.appRelease.webAppUrl.trim())
                      ? raw.appRelease.webAppUrl.slice(0, 500)
                      : undefined;
                  return {
                    ...DEFAULT_APP_RELEASE,
                    apkUrl:
                      typeof raw.appRelease?.apkUrl === 'string' && /^https:\/\//i.test(raw.appRelease.apkUrl)
                        ? raw.appRelease.apkUrl.slice(0, 500)
                        : undefined,
                    webAppUrl: rawWeb,
                    otaManifestUrl: cleanOta,
                    githubRepo: cleanRepo,
                    githubBranch:
                      typeof raw.appRelease?.githubBranch === 'string' && raw.appRelease.githubBranch.trim()
                        ? raw.appRelease.githubBranch.slice(0, 60)
                        : DEFAULT_APP_RELEASE.githubBranch,
                    commitSha:
                      typeof raw.appRelease?.commitSha === 'string'
                        ? raw.appRelease.commitSha.slice(0, 40)
                        : undefined,
                  };
                })(),
        };
      }
    } catch {
      // Fallback cleanly to default state
    }
    return {
      catalogRevision: 1,
      sharedCatalog: [],
      deletedSharedIds: [],
      appRelease: DEFAULT_APP_RELEASE,
      adConfig: { ...DEFAULT_AD_CONFIG },
      domainConfig: { ...DEFAULT_DOMAIN_CONFIG },
      autoIngest: { ...DEFAULT_AUTO_INGEST_CONFIG },
      discoveredDomains: { updatedAt: 0 },
    };
  }

  const sharedState: SharedPersistedState = loadSharedState();
  customAppOrigin = sharedState.domainConfig.customAppDomain ?? '';
  customStreamMirrorOrigin = sharedState.domainConfig.customMirrorDomain ?? '';
  if (sharedState.discoveredDomains) {
    persistedDiscoveredDomains = {
      ...persistedDiscoveredDomains,
      ...sharedState.discoveredDomains,
    };
    const warmUntil = Date.now() + 20 * 60 * 1000;
    if (sharedState.discoveredDomains.hdplay && !cachedHdPlayOrigin) {
      const normalizedHp = sharedState.discoveredDomains.hdplay.replace(/hdplay4u\.tv/i, 'hdplay4u.net');
      sharedState.discoveredDomains.hdplay = normalizedHp;
      cachedHdPlayOrigin = { origin: normalizedHp, expiresAt: warmUntil };
    }
    if (sharedState.discoveredDomains.vega && !cachedVegaOrigin) {
      cachedVegaOrigin = { origin: sharedState.discoveredDomains.vega, expiresAt: warmUntil };
    }
    if (sharedState.discoveredDomains.hdhub4u && !cachedHdHubOrigin) {
      cachedHdHubOrigin = { origin: sharedState.discoveredDomains.hdhub4u, expiresAt: warmUntil };
    }
    if (sharedState.discoveredDomains.arrowtv && !cachedArrowTvOrigin) {
      cachedArrowTvOrigin = { origin: sharedState.discoveredDomains.arrowtv, expiresAt: warmUntil };
    }
    if (sharedState.discoveredDomains.framextv && !cachedFrameXTvOrigin) {
      cachedFrameXTvOrigin = { origin: sharedState.discoveredDomains.framextv, expiresAt: warmUntil };
    }
    if (sharedState.discoveredDomains.alrounderlive && !cachedAlrounderLiveOrigin) {
      cachedAlrounderLiveOrigin = { origin: sharedState.discoveredDomains.alrounderlive, expiresAt: warmUntil };
    }
  }

  function saveSharedState(): void {
    try {
      const tmpPath = `${SHARED_STATE_PATH}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(sharedState), 'utf8');
      fs.renameSync(tmpPath, SHARED_STATE_PATH);
    } catch {
      // Ignore disk write restriction gracefully
    }
  }

  onDiscoveredDomainUpdate = (domains) => {
    sharedState.discoveredDomains = { ...domains };
    saveSharedState();
  };

  function computeDistFingerprint(): string {
    try {
      const distDir = path.resolve(process.cwd(), 'dist');
      const indexFile = path.join(distDir, 'index.html');
      if (!fs.existsSync(indexFile)) return '';
      const hash = crypto.createHash('sha256');
      hash.update(fs.readFileSync(indexFile));
      for (const extra of ['sw.js', 'manifest.webmanifest']) {
        const extraPath = path.join(distDir, extra);
        if (fs.existsSync(extraPath)) {
          hash.update(fs.readFileSync(extraPath));
        }
      }
      const assetsDir = path.join(distDir, 'assets');
      if (fs.existsSync(assetsDir)) {
        const assetNames = fs.readdirSync(assetsDir).sort();
        for (const name of assetNames) {
          const st = fs.statSync(path.join(assetsDir, name));
          hash.update(`${name}:${st.size};`);
        }
      }
      return hash.digest('hex').slice(0, 16);
    } catch {
      return '';
    }
  }

  function syncDistBundleRelease(broadcastIfChanged: boolean): boolean {
    const distHash = computeDistFingerprint();
    if (!distHash) return false;
    const prevHash = sharedState.appRelease.distHash;
    if (prevHash === distHash) return false;
    // Never auto-inflate buildNumber above GitHub ota-dist / APK builds on local dev rebuilds
    let manifestBuild = 0;
    try {
      const mPath = path.resolve(process.cwd(), 'dist', 'ota-manifest.json');
      if (fs.existsSync(mPath)) {
        const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8')) as { buildNumber?: number };
        if (typeof parsed.buildNumber === 'number' && parsed.buildNumber > 0) {
          manifestBuild = parsed.buildNumber;
        }
      }
    } catch {
      // Ignore invalid manifest
    }
    const nextBuild =
      manifestBuild > 0
        ? manifestBuild
        : Math.max(DEFAULT_APP_RELEASE.buildNumber, sharedState.appRelease.buildNumber);
    sharedState.appRelease = {
      ...sharedState.appRelease,
      buildNumber: nextBuild,
      distHash,
      commitSha: distHash.slice(0, 7),
      forceUpdate: manifestBuild > 0 ? Boolean(prevHash && broadcastIfChanged) : false,
      updatedAt: Date.now(),
    };
    saveSharedState();
    if (broadcastIfChanged && manifestBuild > 0) {
      broadcastSocial({ type: 'app:update', release: sharedState.appRelease });
    }
    return true;
  }

  syncDistBundleRelease(false);

  function isSafeInternalMediaPath(url: string): boolean {
    return (
      url === '/api/dub/demo-video.mp4' ||
      /^\/api\/party\/media\/[a-f0-9-]+\.(mp4|webm)$/i.test(url) ||
      /^\/api\/stream\/dm-hls\/[a-zA-Z0-9]{4,24}(\.m3u8)?(\?saver=1)?$/i.test(url) ||
      /^\/api\/stream\/vidaraa\/[a-zA-Z0-9_-]{4,40}\.m3u8(\?[^#\s]{0,300})?$/i.test(url)
    );
  }

  async function verifySafeInternalOrProxyPath(rawUrl: string): Promise<string | null> {
    const clean = rawUrl.trim();
    if (isSafeInternalMediaPath(clean)) return clean;
    if (
      clean.startsWith('/api/vegamovies/stream?') ||
      clean.startsWith('/api/filmyfly/stream?') ||
      clean.startsWith('/api/hdhub4u/stream?')
    ) {
      try {
        const parsed = new URL(clean, 'http://local');
        const hasTarget =
          Boolean(parsed.searchParams.get('path')?.trim()) ||
          Boolean(parsed.searchParams.get('id')?.trim()) ||
          Boolean(parsed.searchParams.get('url')?.trim());
        if (!hasTarget) return null;
        return `${parsed.pathname}?${parsed.searchParams.toString()}`.slice(0, 600);
      } catch {
        return null;
      }
    }
    if (clean.startsWith('/api/stream/proxy?')) {
      try {
        const parsed = new URL(clean, 'http://local');
        const inner = parsed.searchParams.get('url')?.trim() ?? '';
        if (!inner) return null;
        const safeInner = await assertSafeExternalUrl(inner);
        return `/api/stream/proxy?url=${encodeURIComponent(safeInner.toString())}`;
      } catch {
        return null;
      }
    }
    return null;
  }

  async function sanitizeSharedVideoItem(raw: unknown): Promise<SharedVideoRecord | null> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;

    const rawTitle = typeof obj.title === 'string' ? obj.title.trim().slice(0, 140) : '';
    if (rawTitle.length < 2) return null;
    const title = sanitizeExternalTitle(rawTitle);
    const description =
      typeof obj.description === 'string'
        ? obj.description.replace(/[<>]/g, '').trim().slice(0, 500)
        : '';
    if (BLOCKED_ADULT_RE.test(`${title} ${description}`)) return null;

    const rawId = typeof obj.id === 'string' ? obj.id.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80) : '';
    const id = rawId.length >= 3 ? rawId : `shared-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;

    const rawCategory = typeof obj.category === 'string' ? obj.category.trim() : 'Custom';
    const category = ALLOWED_SHARED_CATEGORIES.has(rawCategory) ? rawCategory : 'Custom';

    const rawServers = Array.isArray(obj.servers) ? obj.servers.slice(0, 6) : [];
    const cleanServers: SharedServerItem[] = [];
    for (let i = 0; i < rawServers.length; i++) {
      const s = rawServers[i] as Record<string, unknown> | undefined;
      if (!s || typeof s.embedUrl !== 'string') continue;
      const embedUrlRaw = s.embedUrl.trim();
      const kind = s.kind === 'video' ? 'video' : 'iframe';

      let verifiedEmbedUrl = '';
      let verifiedSourceHost = 'stream-hd';
      const internalOrProxyEmbed = await verifySafeInternalOrProxyPath(embedUrlRaw);
      if (internalOrProxyEmbed) {
        verifiedEmbedUrl = internalOrProxyEmbed;
        verifiedSourceHost = internalOrProxyEmbed.startsWith('/api/stream/proxy')
          ? 'cloud-cdn'
          : 'local-stream';
      } else {
        try {
          const safe = await assertSafeExternalUrl(embedUrlRaw);
          if (kind === 'iframe' && safe.protocol !== 'https:') continue;
          verifiedEmbedUrl = safe.toString();
          verifiedSourceHost =
            typeof s.sourceHost === 'string' && s.sourceHost.trim()
              ? s.sourceHost.trim().slice(0, 40)
              : safe.hostname.slice(0, 40);
        } catch {
          continue;
        }
      }

      let verifiedSourceUrl = verifiedEmbedUrl;
      if (typeof s.sourceUrl === 'string' && s.sourceUrl.trim()) {
        const internalOrProxySource = await verifySafeInternalOrProxyPath(s.sourceUrl.trim());
        if (internalOrProxySource) {
          verifiedSourceUrl = internalOrProxySource;
        } else {
          try {
            verifiedSourceUrl = (await assertSafeExternalUrl(s.sourceUrl.trim())).toString();
          } catch {
            // Keep verified embed URL
          }
        }
      }

      cleanServers.push({
        id:
          typeof s.id === 'string' && s.id.trim()
            ? s.id.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)
            : `srv-${id}-${i + 1}`,
        label:
          typeof s.label === 'string' && s.label.trim()
            ? s.label.trim().slice(0, 48)
            : `Server ${i + 1} · HD`,
        embedUrl: verifiedEmbedUrl,
        sourceUrl: verifiedSourceUrl,
        sourceHost: verifiedSourceHost,
        kind,
        quality: typeof s.quality === 'string' ? s.quality.trim().slice(0, 16) : 'HD',
      });
    }

    if (cleanServers.length === 0) return null;

    const cleanDownloads: SharedDownloadItem[] = [];
    if (Array.isArray(obj.downloads)) {
      for (let i = 0; i < Math.min(4, obj.downloads.length); i++) {
        const d = obj.downloads[i] as Record<string, unknown> | undefined;
        if (!d || typeof d.url !== 'string') continue;
        const dlRaw = d.url.trim();
        let verifiedDl = '';
        const internalOrProxyDl = await verifySafeInternalOrProxyPath(dlRaw);
        if (internalOrProxyDl) {
          verifiedDl = internalOrProxyDl;
        } else {
          try {
            const safe = await assertSafeExternalUrl(dlRaw);
            if (safe.protocol === 'https:') verifiedDl = safe.toString();
          } catch {
            continue;
          }
        }
        if (!verifiedDl) continue;
        cleanDownloads.push({
          id:
            typeof d.id === 'string' && d.id.trim()
              ? d.id.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)
              : `dl-${id}-${i + 1}`,
          label: typeof d.label === 'string' && d.label.trim() ? d.label.trim().slice(0, 48) : 'Direct MP4',
          quality: typeof d.quality === 'string' ? d.quality.trim().slice(0, 20) : 'HD',
          format: typeof d.format === 'string' ? d.format.trim().slice(0, 16) : 'MP4',
          size: typeof d.size === 'string' ? d.size.trim().slice(0, 24) : undefined,
          url: verifiedDl,
          license: typeof d.license === 'string' ? d.license.trim().slice(0, 40) : 'Open License',
        });
      }
    }

    let posterUrl: string | undefined;
    if (typeof obj.posterUrl === 'string' && obj.posterUrl.trim()) {
      const cleanPoster = obj.posterUrl.trim();
      if (cleanPoster.startsWith('/api/vega/poster?')) {
        posterUrl = cleanPoster.slice(0, 600);
      } else {
        try {
          const safePoster = await assertSafeExternalUrl(cleanPoster);
          if (safePoster.protocol === 'https:') posterUrl = safePoster.toString();
        } catch {
          // Ignore invalid poster URL
        }
      }
    }

    return {
      id,
      title,
      year: typeof obj.year === 'string' && obj.year.trim() ? obj.year.trim().slice(0, 12) : '2026',
      imdbId: typeof obj.imdbId === 'string' ? obj.imdbId.trim().slice(0, 24) : undefined,
      rating: typeof obj.rating === 'string' ? obj.rating.trim().slice(0, 12) : undefined,
      director: typeof obj.director === 'string' ? obj.director.trim().slice(0, 80) : undefined,
      cast: typeof obj.cast === 'string' ? obj.cast.trim().slice(0, 120) : undefined,
      category,
      duration:
        typeof obj.duration === 'string' && obj.duration.trim() ? obj.duration.trim().slice(0, 24) : 'HD',
      channel:
        typeof obj.channel === 'string' && obj.channel.trim()
          ? obj.channel.trim().slice(0, 60)
          : 'OpenFrame Broadcast',
      servers: cleanServers,
      downloads: cleanDownloads,
      posterUrl,
      fallbackGradient:
        typeof obj.fallbackGradient === 'string' && /^from-[a-z0-9-/ ]+$/.test(obj.fallbackGradient)
          ? obj.fallbackGradient.slice(0, 80)
          : 'from-rose-950/60 via-zinc-900 to-zinc-950',
      description: description || `${title} — Published live inside OpenFrame.`,
      addedAt:
        typeof obj.addedAt === 'string' && obj.addedAt.trim()
          ? obj.addedAt.trim().slice(0, 20)
          : new Date().toISOString().slice(0, 10),
      published: obj.published !== false,
      featured: Boolean(obj.featured),
      isCustom: true,
    };
  }

  let cachedTitleImdbRev = -1;
  let cachedTitleImdbMap = new Map<string, string>();
  function normCatalogMovieTitleKey(raw: string): string {
    return raw
      .toLowerCase()
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\*[^*]*\*/g, ' ')
      .replace(/\b(19\d{2}|20\d{2})\b/g, ' ')
      .replace(/\b(full\s*movie|hindi|english|tamil|telugu|malayalam|kannada|punjabi|bengali|bhojpuri|arabic|dual\s*audio|dubbed|multi\s*audio|line|hdcam|camrip|cam|web-?dl|web-?rip|hd-?rip|blu-?ray|br-?rip|x264|x265|hevc|hq|hd|4k|1080p|720p|480p|uncut|unrated|extended|esub|msub|v2cam|season\s*\d+|all\s*episodes)\b/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }
  function getCatalogTitleToImdbMap(): Map<string, string> {
    if (cachedTitleImdbRev === sharedState.catalogRevision && cachedTitleImdbMap.size > 0) {
      return cachedTitleImdbMap;
    }
    const map = new Map<string, string>();
    for (const it of sharedState.sharedCatalog) {
      const imdb =
        (it.imdbId && /^tt\d{6,10}$/i.test(it.imdbId.trim()) ? it.imdbId.trim().toLowerCase() : '') ||
        it.id.match(/\b(tt\d{6,10})\b/i)?.[1]?.toLowerCase() ||
        '';
      if (!imdb) continue;
      const key = normCatalogMovieTitleKey(it.title);
      if (key.length >= 3 && !map.has(key)) {
        map.set(key, imdb);
      }
    }
    cachedTitleImdbMap = map;
    cachedTitleImdbRev = sharedState.catalogRevision;
    return map;
  }

  function rewriteItemForActiveDomains(item: SharedVideoRecord): SharedVideoRecord {
    const hpOrigin = getCurrentHdPlayOrigin();
    const vgOrigin = cachedVegaOrigin?.origin || persistedDiscoveredDomains.vega;
    const ffOrigin = cachedFilmyFlyOrigin?.origin || persistedDiscoveredDomains.filmyfly;
    const hubOrigin = cachedHdHubOrigin?.origin || persistedDiscoveredDomains.hdhub4u;
    const rewriteUrlOrigin = (u: string): string => {
      if (!u) return u;
      if (/^https?:\/\/(?:[a-z0-9-]+\.)*hdplay4u\.[a-z.]{2,}/i.test(u)) {
        return u.replace(/^https?:\/\/(?:[a-z0-9-]+\.)*hdplay4u\.[a-z.]{2,}/i, hpOrigin);
      }
      if (vgOrigin && /^https?:\/\/(?:[a-z0-9-]+\.)*vegamovies\d*\.[a-z.]{2,}/i.test(u)) {
        return u.replace(/^https?:\/\/(?:[a-z0-9-]+\.)*vegamovies\d*\.[a-z.]{2,}/i, vgOrigin);
      }
      if (ffOrigin && /^https?:\/\/(?:[a-z0-9-]+\.)*filmyfly\.[a-z.]{2,}/i.test(u)) {
        return u.replace(/^https?:\/\/(?:[a-z0-9-]+\.)*filmyfly\.[a-z.]{2,}/i, ffOrigin);
      }
      if (hubOrigin && /^https?:\/\/(?:[a-z0-9-]+\.)*hdhub4u\.[a-z.]{2,}/i.test(u)) {
        return u.replace(/^https?:\/\/(?:[a-z0-9-]+\.)*hdhub4u\.[a-z.]{2,}/i, hubOrigin);
      }
      const arrowOrigin = getCurrentArrowTvOrigin();
      if (/^https?:\/\/(?:[a-z0-9-]+\.)*arrowtv\.[a-z.]{2,}/i.test(u)) {
        return u.replace(/^https?:\/\/(?:[a-z0-9-]+\.)*arrowtv\.[a-z.]{2,}/i, arrowOrigin);
      }
      const fxOrigin = getCurrentFrameXTvOrigin();
      if (/^https?:\/\/(?:[a-z0-9-]+\.)*framextv\.[a-z.]{2,}/i.test(u)) {
        return u.replace(/^https?:\/\/(?:[a-z0-9-]+\.)*framextv\.[a-z.]{2,}/i, fxOrigin);
      }
      const alOrigin = getCurrentAlrounderLiveOrigin();
      if (/^https?:\/\/(?:[a-z0-9-]+\.)*(?:all?rounderlive|matchdekho)\.[a-z.]{2,}/i.test(u)) {
        return u.replace(/^https?:\/\/(?:[a-z0-9-]+\.)*(?:all?rounderlive|matchdekho)\.[a-z.]{2,}/i, alOrigin);
      }
      return u;
    };
    const rewrittenServers = item.servers.map((s) => ({
      ...s,
      embedUrl: rewriteUrlOrigin(s.embedUrl),
      sourceUrl: rewriteUrlOrigin(s.sourceUrl),
    }));
    const rawKey = normCatalogMovieTitleKey(item.title);
    const extractedImdb =
      item.imdbId?.trim().toLowerCase() ||
      item.id.match(/\b(tt\d{6,10})\b/i)?.[1]?.toLowerCase() ||
      rewrittenServers.map((s) => `${s.embedUrl} ${s.sourceUrl}`.match(/\b(tt\d{6,10})\b/i)?.[1]?.toLowerCase()).find(Boolean) ||
      (rawKey.length >= 3 ? getCatalogTitleToImdbMap().get(rawKey) : undefined);
    const hasDeadHdPlayPrimary =
      rewrittenServers.length > 0 && /hdplay4u\./i.test(rewrittenServers[0].embedUrl);
    const alreadyHasDirectHp = rewrittenServers.some((s) => s.embedUrl.startsWith('/api/stream/hdplay/'));
    const alreadyHasFrameX = rewrittenServers.some((s) => /framextv\./i.test(s.embedUrl));
    const alreadyHasArrow = rewrittenServers.some((s) => /arrowtv\./i.test(s.embedUrl));
    const hasDeadMirror = rewrittenServers.some((s) =>
      /(?:nontongo\.win|vidlink\.pro|vidsrc\.pm|vidfast\.pro)/i.test(s.embedUrl)
    );
    const alreadyHasVidSrcTo = rewrittenServers.some((s) => /vidsrc\.to/i.test(s.embedUrl));
    if (
      extractedImdb &&
      (hasDeadHdPlayPrimary ||
        hasDeadMirror ||
        !alreadyHasDirectHp ||
        !alreadyHasFrameX ||
        !alreadyHasArrow ||
        !alreadyHasVidSrcTo)
    ) {
      const isSeriesItem = item.category === 'Series' || /\/series\//i.test(rewrittenServers[0]?.embedUrl || '');
      const directHpServer = {
        id: `srv-hp4u-hls-${extractedImdb}`,
        label: 'Server 1 · Direct HLS (Multi-Audio · No Block)',
        embedUrl: `/api/stream/hdplay/${encodeURIComponent(extractedImdb)}.m3u8${isSeriesItem ? '?s=1&ep=1' : ''}`,
        sourceUrl: isSeriesItem ? `${hpOrigin}/series/${extractedImdb}` : `${hpOrigin}/watch/${extractedImdb}`,
        sourceHost: 'openframe-direct',
        kind: 'video' as const,
        quality: '1080p',
        codec: 'HLS',
      };
      const mirrors = buildThirdPartyStreamingMirrors(extractedImdb, isSeriesItem).map((m) => ({
        id: m.id,
        label: m.label,
        embedUrl: m.embedUrl,
        sourceUrl: m.sourceUrl,
        sourceHost: m.sourceHost,
        kind: m.kind,
        quality: m.quality || '1080p',
      }));
      const existingEmbeds = new Set([directHpServer.embedUrl, ...mirrors.map((m) => m.embedUrl)]);
      const isDeadHost = (u: string) =>
        /(?:nontongo\.win|vidlink\.pro|vidsrc\.xyz|vidsrc\.cc|vidsrc\.pm|vidfast\.pro)/i.test(u);
      const directVideoTail = rewrittenServers.filter(
        (s) => s.kind === 'video' && !existingEmbeds.has(s.embedUrl)
      );
      const nonHdPlayTail = rewrittenServers.filter(
        (s) =>
          s.kind !== 'video' &&
          !existingEmbeds.has(s.embedUrl) &&
          !/hdplay4u\./i.test(s.embedUrl) &&
          !isDeadHost(s.embedUrl)
      );
      const hdPlayTail = rewrittenServers.filter(
        (s) => s.kind !== 'video' && !existingEmbeds.has(s.embedUrl) && /hdplay4u\./i.test(s.embedUrl)
      );
      return {
        ...item,
        imdbId: extractedImdb,
        servers: [directHpServer, ...directVideoTail, ...mirrors, ...nonHdPlayTail, ...hdPlayTail].slice(0, 10),
      };
    }
    return {
      ...item,
      imdbId: extractedImdb || item.imdbId,
      servers: rewrittenServers,
    };
  }

  // Get Shared Live Catalog & App Release state (synced across all users/devices, hiding inferior 1-feed duplicates)
  app.get('/api/catalog/shared', (req: Request, res: Response) => {
    const sharedEtag = `W/"cp-rev-${sharedState.catalogRevision}-${sharedState.sharedCatalog.length}-${sharedState.appRelease.buildNumber}-${sharedState.deletedSharedIds.length}"`;
    res.setHeader('ETag', sharedEtag);
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    res.setHeader('Access-Control-Expose-Headers', 'ETag');
    if (req.headers['if-none-match'] === sharedEtag) {
      res.status(304).end();
      return;
    }
    const enriched = sharedState.sharedCatalog.map(rewriteItemForActiveDomains);
    const seenBestByTitle = new Set<string>();
    const dedupedItems: SharedVideoRecord[] = [];
    // Keep highest-server version first when multiple entries share the exact same clean movie title
    const sortedForKeep = [...enriched].sort((a, b) => {
      const aScore = (a.imdbId ? 10 : 0) + a.servers.length;
      const bScore = (b.imdbId ? 10 : 0) + b.servers.length;
      return bScore - aScore;
    });
    const keptIds = new Set<string>();
    for (const it of sortedForKeep) {
      const key = normCatalogMovieTitleKey(it.title);
      if (key.length >= 4 && !/live\s*cricket|live\s*news|songs?|study/i.test(it.category || '')) {
        const pairKey = `${key}|${(it.year || '').slice(0, 4)}`;
        if (seenBestByTitle.has(pairKey)) continue;
        seenBestByTitle.add(pairKey);
      }
      keptIds.add(it.id);
    }
    for (const it of enriched) {
      if (keptIds.has(it.id)) dedupedItems.push(it);
    }
    res.json({
      items: dedupedItems,
      deletedIds: sharedState.deletedSharedIds,
      catalogRevision: sharedState.catalogRevision,
      appRelease: sharedState.appRelease,
      adConfig: sharedState.adConfig,
      domainConfig: sharedState.domainConfig,
      autoIngest: sharedState.autoIngest,
      discoveredDomains: sharedState.discoveredDomains ?? persistedDiscoveredDomains,
    });
  });

  // Automatic exact-match IMDb ID resolver (strict title + ±1 year match) for existing & newly added movies
  const autoImdbAttemptedAt = new Map<string, number>();
  async function resolveExactImdbViaCinemeta(
    rawTitle: string,
    expectedYear?: string,
    isSeriesHint = false
  ): Promise<{ imdbId: string; isSeries: boolean } | null> {
    const cleanTitle = (rawTitle || '')
      .replace(/\b(?:s\d{1,2}(?:e\d{1,2})?|season\s*\d+|completed?|web\s*series|bollywood|hollywood|south|movie|film|hindi|dubbed?|hqcam|hdcam|camrip|hdts|hdtc|hqhdtc|hevc|esub|msub|clean|full\s*movie|full\s*series|4k|2160p|1080p|720p|480p|dual\s*audio|multi\s*audio|audio|hq|org|v\d+|ep\s*[-–]?\s*\d+|added|jiohotstar|netflix|prime\s*video|imax)\b/gi, ' ')
      .replace(/\(\s*\d{4}\s*\)|\b(?:19\d{2}|20\d{2})\b/g, ' ')
      .replace(/[\[\]{}()]+/g, ' ')
      .replace(/[^a-zA-Z0-9\s:.-]+/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (cleanTitle.length < 2) return null;
    const wantYear = (expectedYear || rawTitle || '').match(/\b(19\d{2}|20\d{2})\b/)?.[1] ?? '';
    const order: Array<'series' | 'movie'> = isSeriesHint ? ['series', 'movie'] : ['movie', 'series'];
    for (const kind of order) {
      try {
        const res = await fetch(
          `https://v3-cinemeta.strem.io/catalog/${kind}/top/search=${encodeURIComponent(cleanTitle)}.json`,
          { signal: AbortSignal.timeout(6000) }
        );
        if (!res.ok) continue;
        const data = (await res.json()) as {
          metas?: Array<{ id?: string; imdb_id?: string; name?: string; releaseInfo?: string; type?: string }>;
        };
        const metas = Array.isArray(data.metas) ? data.metas : [];
        const norm = (t: string) =>
          t
            .toLowerCase()
            .replace(/aa/g, 'a')
            .replace(/oo/g, 'u')
            .replace(/ee/g, 'i')
            .replace(/[^a-z0-9]+/g, ' ')
            .trim();
        const wantNorm = norm(cleanTitle);
        const exact = metas.find((m) => {
          const imdb = String(m.imdb_id || m.id || '').trim().toLowerCase();
          if (!/^tt\d{6,10}$/.test(imdb)) return false;
          const mName = String(m.name || '').trim();
          const mNorm = norm(mName);
          const mBase = norm(mName.split(':')[0] || mName);
          const matchesTitle =
            isStrictTitleMatch(cleanTitle, mName) ||
            (wantNorm.length >= 4 && (mNorm === wantNorm || mBase === wantNorm));
          if (!matchesTitle) return false;
          if (wantYear && m.releaseInfo) {
            const mYear = String(m.releaseInfo).match(/\b(19\d{2}|20\d{2})\b/)?.[1];
            if (mYear && Math.abs(Number(mYear) - Number(wantYear)) > 1) return false;
          }
          return true;
        });
        if (exact) {
          const imdbId = String(exact.imdb_id || exact.id).trim().toLowerCase();
          return { imdbId, isSeries: kind === 'series' || exact.type === 'series' };
        }
      } catch {
        // Try next media type cleanly
      }
    }
    return null;
  }

  async function enrichVideoWithAutoImdb(item: SharedVideoRecord): Promise<{ item: SharedVideoRecord; changed: boolean }> {
    const cat = (item.category || '').trim();
    if (/^(?:lives*cricket|lives*news|crickets*news|tvs*shows|hindis*songs|bhojpuris*songs|study|worlds*live)/i.test(cat)) {
      return { item, changed: false };
    }
    if (item.imdbId && /^tt\d{6,10}$/i.test(item.imdbId.trim())) {
      return { item, changed: false };
    }
    const isSeries = cat.toLowerCase() === 'series' || /\b(?:s\d{1,2}|season\s*\d+|web\s*series|episode)\b/i.test(item.title || '');
    const hit = await resolveExactImdbViaCinemeta(item.title, item.year, isSeries);
    if (!hit) return { item, changed: false };
    const mirrors = buildThirdPartyStreamingMirrors(hit.imdbId, hit.isSeries)
      .filter((m) => !/(?:vidfast\.vc|vidcore\.io|netplayz\.top|rivestream\.app|rivo\.st)/i.test(m.embedUrl))
      .slice(0, 6)
      .map((m) => ({
        id: m.id,
        label: m.label,
        embedUrl: m.embedUrl,
        sourceUrl: m.sourceUrl,
        sourceHost: m.sourceHost,
        kind: m.kind,
        quality: m.quality || '1080p',
      }));
    const existingUrls = new Set((item.servers || []).map((x) => x.embedUrl));
    const mergedServers = [
      ...(item.servers || []),
      ...mirrors.filter((m) => !existingUrls.has(m.embedUrl)),
    ].slice(0, 12);
    return {
      item: {
        ...item,
        imdbId: hit.imdbId,
        servers: mergedServers,
      },
      changed: true,
    };
  }

  let autoImdbSweepRunning = false;
  async function runAutoImdbBackfillBatch(maxItems = 8): Promise<number> {
    if (autoImdbSweepRunning) return 0;
    autoImdbSweepRunning = true;
    let updated = 0;
    try {
      const now = Date.now();
      const candidates = sharedState.sharedCatalog.filter((v) => {
        if (v.imdbId && /^tt\d{6,10}$/i.test(v.imdbId.trim())) return false;
        const cat = (v.category || '').trim();
        if (/^(?:lives*cricket|lives*news|crickets*news|tvs*shows|hindis*songs|bhojpuris*songs|study|worlds*live)/i.test(cat)) return false;
        const lastTry = autoImdbAttemptedAt.get(v.id) ?? 0;
        return now - lastTry > 6 * 60 * 60 * 1000;
      });
      const batch = candidates.slice(0, maxItems);
      for (const candidate of batch) {
        autoImdbAttemptedAt.set(candidate.id, now);
        const { item: enriched, changed } = await enrichVideoWithAutoImdb(candidate);
        if (changed) {
          const idx = sharedState.sharedCatalog.findIndex((x) => x.id === candidate.id);
          if (idx >= 0) {
            sharedState.sharedCatalog[idx] = enriched;
            updated += 1;
            broadcastSocial({
              type: 'catalog:upsert',
              item: enriched,
              catalogRevision: sharedState.catalogRevision + 1,
            });
          }
        }
      }
      if (updated > 0) {
        sharedState.catalogRevision += 1;
        saveSharedState();
        console.log(`[CinePulse Auto-IMDb] Enriched ${updated} movies with exact IMDb IDs & verified mirrors (rev ${sharedState.catalogRevision})`);
      }
    } catch {
      // Non-fatal background enrichment
    } finally {
      autoImdbSweepRunning = false;
    }
    return updated;
  }

  // Gentle automatic background IMDb enrichment sweep for existing & newly added movies
  setTimeout(() => {
    void runAutoImdbBackfillBatch(12);
  }, 15_000);
  setInterval(() => {
    void runAutoImdbBackfillBatch(8);
  }, 4 * 60 * 1000);

  // Publish or update a Movie / TV Show / Live Stream to ALL connected users in real time
  app.post('/api/catalog/publish', async (req: Request, res: Response) => {
    try {
      const sanitized = await sanitizeSharedVideoItem(req.body?.item ?? req.body);
      if (!sanitized) {
        res.status(400).json({ error: 'Invalid movie/show payload or blocked unsafe URL.' });
        return;
      }
      const { item: clean } = await enrichVideoWithAutoImdb(sanitized);

      if (clean.featured) {
        sharedState.sharedCatalog = sharedState.sharedCatalog.map((v) => ({
          ...v,
          featured: false,
        }));
      }

      const existingIdx = sharedState.sharedCatalog.findIndex((v) => v.id === clean.id);
      if (existingIdx >= 0) {
        sharedState.sharedCatalog[existingIdx] = clean;
      } else {
        sharedState.sharedCatalog.unshift(clean);
      }
      if (sharedState.sharedCatalog.length > 8500) {
        sharedState.sharedCatalog.length = 8500;
      }
      sharedState.deletedSharedIds = sharedState.deletedSharedIds.filter((id) => id !== clean.id);
      sharedState.catalogRevision += 1;
      saveSharedState();

      broadcastSocial({
        type: 'catalog:upsert',
        item: clean,
        catalogRevision: sharedState.catalogRevision,
      });

      res.json({
        ok: true,
        item: clean,
        catalogRevision: sharedState.catalogRevision,
      });
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  // Bulk publish playlist entries live to all connected users
  app.post('/api/catalog/bulk-publish', async (req: Request, res: Response) => {
    const rawItems = Array.isArray(req.body?.items) ? req.body.items.slice(0, 50) : [];
    if (rawItems.length === 0) {
      res.status(400).json({ error: 'No catalog items provided.' });
      return;
    }

    const sanitizedList: SharedVideoRecord[] = [];
    for (const raw of rawItems) {
      const clean = await sanitizeSharedVideoItem(raw);
      if (clean) {
        const { item: enriched } = await enrichVideoWithAutoImdb(clean);
        sanitizedList.push(enriched);
      }
    }

    if (sanitizedList.length === 0) {
      res.status(400).json({ error: 'No items passed HTTPS security validation.' });
      return;
    }

    const addedIds = new Set(sanitizedList.map((i) => i.id));
    sharedState.sharedCatalog = [
      ...sanitizedList,
      ...sharedState.sharedCatalog.filter((v) => !addedIds.has(v.id)),
    ].slice(0, 8500);
    sharedState.deletedSharedIds = sharedState.deletedSharedIds.filter((id) => !addedIds.has(id));
    sharedState.catalogRevision += 1;
    saveSharedState();

    broadcastSocial({
      type: 'catalog:bulk',
      items: sanitizedList,
      catalogRevision: sharedState.catalogRevision,
    });

    res.json({
      ok: true,
      count: sanitizedList.length,
      catalogRevision: sharedState.catalogRevision,
    });
  });

  // Delete a shared movie/show across all users
  app.post('/api/catalog/delete', (req: Request, res: Response) => {
    const id = typeof req.body?.id === 'string' ? req.body.id.trim().slice(0, 80) : '';
    if (!id) {
      res.status(400).json({ error: 'Missing item id.' });
      return;
    }

    sharedState.sharedCatalog = sharedState.sharedCatalog.filter((v) => v.id !== id);
    if (!sharedState.deletedSharedIds.includes(id)) {
      sharedState.deletedSharedIds.push(id);
      if (sharedState.deletedSharedIds.length > 400) {
        sharedState.deletedSharedIds.shift();
      }
    }
    sharedState.catalogRevision += 1;
    saveSharedState();

    broadcastSocial({
      type: 'catalog:delete',
      id,
      catalogRevision: sharedState.catalogRevision,
    });

    res.json({ ok: true, id, catalogRevision: sharedState.catalogRevision });
  });

  // Zero-Touch Autonomous Movie Auto-Ingest Engine (scans & publishes new movies automatically without manual action)
  let autoIngestInflight: Promise<{ added: number; totalCatalog: number; summary: string }> | null = null;
  let autoIngestTimer: ReturnType<typeof setInterval> | null = null;

  async function fetchRecentDailymotionMovies(): Promise<Array<Record<string, unknown>>> {
    try {
      const dmUrl =
        'https://api.dailymotion.com/videos?search=full+hindi+movie&fields=id,title,duration,thumbnail_360_url,allow_embed&sort=recent&limit=12&page=1';
      const dmRes = await fetch(dmUrl, { signal: AbortSignal.timeout(7000) });
      if (!dmRes.ok) return [];
      const data = (await dmRes.json()) as {
        list?: Array<{
          id?: string;
          title?: string;
          duration?: number;
          thumbnail_360_url?: string;
          allow_embed?: boolean;
        }>;
      };
      return (data.list ?? [])
        .filter(
          (d) =>
            typeof d.id === 'string' &&
            typeof d.title === 'string' &&
            d.allow_embed !== false &&
            (d.duration ?? 0) >= 1200 &&
            !BLOCKED_ADULT_RE.test(d.title)
        )
        .map((d) => {
          const id = d.id!;
          const title = sanitizeExternalTitle(d.title!);
          return {
            id: `dm-${id}`,
            title,
            year: '2026',
            category: 'Hindi Dub',
            duration: formatClockDuration(d.duration ?? 0),
            channel: 'CinePulse Auto Cinema',
            servers: [
              {
                id: `srv-dm-hls-${id}`,
                label: 'Direct Stream · Auto HD',
                embedUrl: `/api/stream/dm-hls/${encodeURIComponent(id)}.m3u8`,
                sourceUrl: `https://www.dailymotion.com/video/${encodeURIComponent(id)}`,
                sourceHost: 'openframe-direct',
                kind: 'video',
                quality: 'HD',
              },
            ],
            downloads: [],
            posterUrl: d.thumbnail_360_url || undefined,
            fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
            description: `${title} — Auto-uploaded latest stream.`,
            addedAt: new Date().toISOString().slice(0, 10),
            published: true,
          };
        });
    } catch {
      return [];
    }
  }

  async function refreshAllRotatingDomains(forceRefresh = true): Promise<DiscoveredDomainsMap> {
    if (forceRefresh) {
      hdPlayCache.clear();
      vegaCatalogCache.clear();
      hdHubCatalogCache.clear();
      filmyFlyMasterCache = null;
      vegaMasterCache = null;
      hdHubMasterCache = null;
      cachedHdPlayOrigin = null;
      cachedVegaOrigin = null;
      cachedFilmyFlyOrigin = null;
      cachedHdHubOrigin = null;
      cachedArrowTvOrigin = null;
      cachedFrameXTvOrigin = null;
      cachedAlrounderLiveOrigin = null;
      liveSportsCache = null;
    }
    const [hp, hub, vg, ff, arrow, fx, alr] = await Promise.allSettled([
      resolveActiveHdPlayDomain(forceRefresh),
      resolveActiveHdHubDomain(forceRefresh),
      resolveActiveVegaDomain(forceRefresh),
      resolveActiveFilmyFlyDomain(forceRefresh),
      resolveActiveArrowTvDomain(forceRefresh),
      resolveActiveFrameXTvDomain(forceRefresh),
      resolveActiveAlrounderLiveDomain(forceRefresh),
    ]);
    if (hp.status === 'fulfilled' && hp.value) recordDiscoveredDomain('hdplay', hp.value);
    if (hub.status === 'fulfilled' && hub.value) recordDiscoveredDomain('hdhub4u', hub.value);
    if (vg.status === 'fulfilled' && vg.value) recordDiscoveredDomain('vega', vg.value);
    if (ff.status === 'fulfilled' && ff.value) recordDiscoveredDomain('filmyfly', ff.value);
    if (arrow.status === 'fulfilled' && arrow.value) recordDiscoveredDomain('arrowtv', arrow.value);
    if (fx.status === 'fulfilled' && fx.value) recordDiscoveredDomain('framextv', fx.value);
    if (alr.status === 'fulfilled' && alr.value) recordDiscoveredDomain('alrounderlive', alr.value);
    return { ...persistedDiscoveredDomains };
  }

  let autoIngestBackfillPage = 1;

  async function runAutoMovieIngestCycle(
    forceRefresh = false
  ): Promise<{ added: number; totalCatalog: number; summary: string }> {
    if (autoIngestInflight) return autoIngestInflight;

    autoIngestInflight = (async () => {
      const domainStale = Date.now() - (persistedDiscoveredDomains.updatedAt || 0) > 6 * 3600 * 1000;
      if (forceRefresh || domainStale) {
        await refreshAllRotatingDomains(true).catch(() => {});
      }

      const needs5kBackfill = sharedState.sharedCatalog.length < 6500;
      const cursorCycle = needs5kBackfill ? ((autoIngestBackfillPage++ - 1) % 35) + 1 : 2;
      const tpBase = (cursorCycle - 1) * 4 + 1;

      const [
        hpRes,
        hpP2Res,
        hpCursorRes,
        hpNetRes,
        hpHotstarRes,
        hubP1Res,
        hubCursorRes,
        vgRes,
        vgP2Res,
        vgCursorRes,
        vgBollyRes,
        vgSouthRes,
        tpWorld1,
        tpWorld2,
        tpWorld3,
        tpWorld4,
        dmList,
        hpMasterEntries,
        vgMasterData,
        hubMasterData,
        ffMasterData,
        rfAutoData,
        n27AutoData,
        wtvAutoData,
        mmAutoData,
        _tbAutoData,
      ] = await Promise.allSettled([
        fetchHdPlay4uCatalog({ cat: 'all', page: 1 }),
        fetchHdPlay4uCatalog({ cat: 'all', page: 2 }),
        fetchHdPlay4uCatalog({ cat: 'all', page: cursorCycle + 2 }),
        fetchHdPlay4uCatalog({ cat: 'netflix', page: 1 }),
        fetchHdPlay4uCatalog({ cat: 'jiohotstar', page: 1 }),
        fetchHdHub4uCatalog({ cat: 'all', page: 1 }),
        fetchHdHub4uCatalog({ cat: 'all', page: cursorCycle + 1 }),
        fetchVegaMoviesCatalog({ cat: 'all', page: 1 }),
        fetchVegaMoviesCatalog({ cat: 'all', page: 2 }),
        fetchVegaMoviesCatalog({ cat: 'all', page: cursorCycle + 2 }),
        fetchVegaMoviesCatalog({ cat: 'bollywood', page: 1 }),
        fetchVegaMoviesCatalog({ cat: 'south', page: 1 }),
        fetchThirdPartyWorldCinemaCatalog({ page: tpBase, limit: 50, sortBy: 'year' }),
        fetchThirdPartyWorldCinemaCatalog({ page: tpBase + 1, limit: 50, sortBy: 'year' }),
        fetchThirdPartyWorldCinemaCatalog({ page: tpBase + 2, limit: 50, sortBy: 'date_added' }),
        fetchThirdPartyWorldCinemaCatalog({ page: tpBase + 3, limit: 50, sortBy: 'date_added' }),
        fetchRecentDailymotionMovies(),
        needs5kBackfill ? getHdPlay4uMasterIndex() : Promise.resolve([]),
        needs5kBackfill ? getVegaMasterIndex() : Promise.resolve({ items: [], domain: '' }),
        needs5kBackfill ? getHdHubMasterIndex() : Promise.resolve({ items: [], domain: '' }),
        getFilmyFlyMasterIndex(),
        fetchRedFlixCatalog({ page: 1, limit: 18 }),
        fetchNet27Catalog({ lang: 'hi', page: 1 }),
        fetchWatchTvCatalog({ page: 1 }),
        fetchMultiMoviesCatalogItems({ page: 1, limit: 24 }),
        fetchTbcplDirectory(forceRefresh),
      ]);

      const hpItems = [
        ...(hpRes.status === 'fulfilled' ? hpRes.value.items : []),
        ...(hpP2Res.status === 'fulfilled' ? hpP2Res.value.items : []),
        ...(hpCursorRes.status === 'fulfilled' ? hpCursorRes.value.items : []),
        ...(hpMasterEntries.status === 'fulfilled' ? hpMasterEntries.value.map((e) => e.item) : []),
      ];
      const hpNetItems = [
        ...(hpNetRes.status === 'fulfilled' ? hpNetRes.value.items : []),
        ...(hpHotstarRes.status === 'fulfilled' ? hpHotstarRes.value.items : []),
      ];
      const hubItems = [
        ...(hubP1Res.status === 'fulfilled' ? hubP1Res.value.items : []),
        ...(hubCursorRes.status === 'fulfilled' ? hubCursorRes.value.items : []),
        ...(hubMasterData.status === 'fulfilled' ? hubMasterData.value.items : []),
      ];
      const vgItems = [
        ...(vgRes.status === 'fulfilled' ? vgRes.value.items : []),
        ...(vgP2Res.status === 'fulfilled' ? vgP2Res.value.items : []),
        ...(vgCursorRes.status === 'fulfilled' ? vgCursorRes.value.items : []),
        ...(vgBollyRes.status === 'fulfilled' ? vgBollyRes.value.items : []),
        ...(vgSouthRes.status === 'fulfilled' ? vgSouthRes.value.items : []),
        ...(vgMasterData.status === 'fulfilled' ? vgMasterData.value.items : []),
      ];
      const ffItems = ffMasterData.status === 'fulfilled' ? ffMasterData.value.entries.map((e) => e.item) : [];
      const rfItems = rfAutoData.status === 'fulfilled' ? rfAutoData.value.items : [];
      const n27Items = n27AutoData.status === 'fulfilled' ? n27AutoData.value.items : [];
      const wtvItems = wtvAutoData.status === 'fulfilled' ? wtvAutoData.value.items : [];
      const mmItems = mmAutoData.status === 'fulfilled' ? mmAutoData.value.items : [];
      const tpItems = [
        ...(tpWorld1.status === 'fulfilled' ? tpWorld1.value.items : []),
        ...(tpWorld2.status === 'fulfilled' ? tpWorld2.value.items : []),
        ...(tpWorld3.status === 'fulfilled' ? tpWorld3.value.items : []),
        ...(tpWorld4.status === 'fulfilled' ? tpWorld4.value.items : []),
      ];
      const dmItems = dmList.status === 'fulfilled' ? dmList.value : [];

      const existingIds = new Set(sharedState.sharedCatalog.map((v) => v.id));
      const deletedSet = new Set(sharedState.deletedSharedIds);
      const existingTitles = new Set(
        sharedState.sharedCatalog.map((v) =>
          v.title
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .trim()
        )
      );

      // Interleave latest arrivals across all live sources so every cycle brings fresh variety
      const combinedPool: unknown[] = [];
      const buckets = [hubItems, vgItems, ffItems, mmItems, rfItems, n27Items, wtvItems, hpItems, hpNetItems, tpItems, dmItems];
      const maxLen = Math.max(0, ...buckets.map((b) => b.length));
      for (let i = 0; i < maxLen; i++) {
        for (const bucket of buckets) {
          if (bucket[i]) combinedPool.push(bucket[i]);
        }
      }

      const today = new Date().toISOString().slice(0, 10);
      const newlyAdded: SharedVideoRecord[] = [];
      const maxPerCycle = needs5kBackfill ? 1200 : 200;

      for (const raw of combinedPool) {
        if (newlyAdded.length >= maxPerCycle) break;
        const candidate = raw as { id?: string; title?: string };
        const rawId = typeof candidate.id === 'string' ? candidate.id.trim() : '';
        if (!rawId || rawId.startsWith('yt-') || existingIds.has(rawId) || deletedSet.has(rawId)) continue;
        const normTitle = (candidate.title || '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();
        if (!normTitle || existingTitles.has(normTitle)) continue;
        if (!isHindiCinemaVideo(candidate as { id: string; title?: string; category?: string; description?: string; channel?: string })) {
          continue;
        }

        const clean = await sanitizeSharedVideoItem({
          ...(raw as Record<string, unknown>),
          addedAt: today,
          published: true,
        });
        if (!clean || existingIds.has(clean.id) || deletedSet.has(clean.id)) continue;

        existingIds.add(clean.id);
        existingTitles.add(normTitle);
        newlyAdded.push(clean);
      }

      // Keep newest 2025-2027 launches right at the top of newlyAdded
      newlyAdded.sort((a, b) => {
        const ya = Number((`${a.year ?? ''} ${a.title}`.match(/\b(202[5-7])\b/) ?? [])[1] ?? '2020');
        const yb = Number((`${b.year ?? ''} ${b.title}`.match(/\b(202[5-7])\b/) ?? [])[1] ?? '2020');
        return yb - ya;
      });

      const summary = `HDHub4u(${hubItems.length}) · Vega(${vgItems.length}) · FilmyFly(${ffItems.length}) · MultiMovies(${mmItems.length}) · RedFlix(${rfItems.length}) · Net27(${n27Items.length}) · WatchTV(${wtvItems.length}) · HDPlay+OTT(${hpItems.length + hpNetItems.length}) · World(${tpItems.length}) · Direct(${dmItems.length})`;
      sharedState.autoIngest.lastRunAt = Date.now();
      sharedState.autoIngest.lastAddedCount = newlyAdded.length;
      sharedState.autoIngest.lastSourceSummary = summary;

      if (newlyAdded.length > 0) {
        sharedState.sharedCatalog = [...newlyAdded, ...sharedState.sharedCatalog].slice(0, 8500);
        sharedState.catalogRevision += 1;
        sharedState.autoIngest.totalAutoUploaded += newlyAdded.length;
        ottShelvesCache.clear();
        catalogStatsCache = null;

        // Prewarm top newly uploaded streams in background for instant zero-lag playback
        for (const item of newlyAdded.slice(0, 6)) {
          const primaryUrl = item.servers[0]?.embedUrl || item.servers[0]?.sourceUrl || '';
          if (primaryUrl.startsWith('/api/hdhub4u/stream')) {
            const pMatch = primaryUrl.match(/[?&]path=([^&]+)/i);
            if (pMatch?.[1]) {
              void resolveHdHubFastStreamUrl(normalizeVegaPath(decodeURIComponent(pMatch[1])), 0, item.title).catch(() => {});
            }
          } else if (primaryUrl.startsWith('/api/vegamovies/stream')) {
            const pMatch = primaryUrl.match(/[?&]path=([^&]+)/i);
            if (pMatch?.[1]) {
              void resolveVegaFastStreamUrl(normalizeVegaPath(decodeURIComponent(pMatch[1])), 0, item.title).catch(() => {});
            }
          } else if (primaryUrl.startsWith('/api/stream/dm-hls/')) {
            const dmId = primaryUrl.split('/').pop()?.replace(/\.m3u8$/i, '') ?? '';
            if (dmId) void fetchDailymotionHlsUrl(dmId).catch(() => {});
          }
        }

        broadcastSocial({
          type: 'catalog:bulk',
          items: newlyAdded.slice(0, 120),
          catalogRevision: sharedState.catalogRevision,
        });
      }

      saveSharedState();
      return {
        added: newlyAdded.length,
        totalCatalog: sharedState.sharedCatalog.length,
        summary,
      };
    })().finally(() => {
      autoIngestInflight = null;
    });

    return autoIngestInflight;
  }

  // Paginated 5,000+ Movies Feed (Strictly Newest Releases First at Top)
  app.get('/api/movies/trending-5k', async (req: Request, res: Response) => {
    const page = Math.max(1, Math.min(250, Number(req.query.page) || 1));
    const limit = Math.max(12, Math.min(120, Number(req.query.limit) || 60));
    const strictOnly = req.query.strictOnly === '1';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const cat = typeof req.query.cat === 'string' ? req.query.cat.trim().toLowerCase() : '';
    const yearFilter = typeof req.query.year === 'string' ? req.query.year.trim() : '';

    try {
      const capMaster = <T>(p: Promise<T>, fb: T): Promise<T> =>
        Promise.race([p.catch(() => fb), new Promise<T>((r) => setTimeout(() => r(fb), 3200))]);
      const [hpMaster, vgMaster, hubMaster, ffMaster] = await Promise.all([
        capMaster(getHdPlay4uMasterIndex(), []),
        capMaster(getVegaMasterIndex(), { items: [], domain: '' }),
        capMaster(getHdHubMasterIndex(), { items: [], domain: '' }),
        capMaster(getFilmyFlyMasterIndex(), { entries: [], domain: '' }),
      ]);

      const allPool = deduplicateCinemaItems(
        [
          ...ffMaster.entries.map((e) => e.item),
          ...sharedState.sharedCatalog.map(rewriteItemForActiveDomains),
          ...hubMaster.items,
          ...vgMaster.items,
          ...hpMaster.map((e) => e.item),
        ],
        { dedupeByTitle: true }
      ).filter(
        (it) =>
          !it.id.startsWith('yt-') &&
          !isNonMovieTrailerOrNewsTitle(it.title) &&
          isHindiCinemaVideo(it)
      );

      const strictNewCount = allPool.filter((it) => isStrictNewTrendingMovie(it)).length;
      const merged = allPool.filter((it) => {
        if (strictOnly && !isStrictNewTrendingMovie(it)) return false;
        if (q && !`${it.title} ${it.category} ${it.year ?? ''} ${it.channel ?? ''}`.toLowerCase().includes(q)) return false;
        if (cat && cat !== 'all' && it.category.toLowerCase() !== cat) return false;
        if (/^\d{4}$/.test(yearFilter) && !matchesYearFilter(it.year, it.title, yearFilter)) return false;
        return true;
      });

      const extractReleaseYear = (it: { year?: string; title: string }): number => {
        const m = `${it.year ?? ''} ${it.title}`.match(/\b(202[5-7]|20[0-2]\d|19\d\d)\b/);
        return Number(m?.[1] ?? '2019');
      };

      merged.sort((a, b) => {
        const sa = isStrictNewTrendingMovie(a) ? 1 : 0;
        const sb = isStrictNewTrendingMovie(b) ? 1 : 0;
        if (sb !== sa) return sb - sa;
        const ya = extractReleaseYear(a);
        const yb = extractReleaseYear(b);
        if (yb !== ya) return yb - ya;
        const da = String((a as { addedAt?: string }).addedAt ?? '');
        const db = String((b as { addedAt?: string }).addedAt ?? '');
        return db.localeCompare(da);
      });

      const start = (page - 1) * limit;
      const items = merged.slice(start, start + limit);

      res.setHeader('Cache-Control', 'public, max-age=90');
      res.json({
        items,
        page,
        limit,
        totalCount: merged.length,
        totalAllCount: allPool.length,
        strictNewCount,
        hasMore: start + limit < merged.length,
      });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  function rescheduleAutoIngestTimer(): void {
    if (autoIngestTimer) {
      clearInterval(autoIngestTimer);
      autoIngestTimer = null;
    }
    if (!sharedState.autoIngest.enabled) return;
    const ms = Math.max(5, sharedState.autoIngest.intervalMinutes || 15) * 60 * 1000;
    autoIngestTimer = setInterval(() => {
      void runAutoMovieIngestCycle(true).catch(() => {});
    }, ms);
  }

  app.get('/api/catalog/auto-ingest', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const intervalMs = Math.max(5, sharedState.autoIngest.intervalMinutes || 15) * 60 * 1000;
    res.json({
      ...sharedState.autoIngest,
      catalogCount: sharedState.sharedCatalog.length,
      running: Boolean(autoIngestInflight),
      discoveredDomains: sharedState.discoveredDomains ?? persistedDiscoveredDomains,
      nextRunAt:
        sharedState.autoIngest.enabled && sharedState.autoIngest.lastRunAt > 0
          ? sharedState.autoIngest.lastRunAt + intervalMs
          : null,
    });
  });

  app.post('/api/catalog/auto-ingest', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      enabled?: boolean;
      intervalMinutes?: number;
      triggerNow?: boolean;
    };
    if (typeof body.enabled === 'boolean') {
      sharedState.autoIngest.enabled = body.enabled;
    }
    if (typeof body.intervalMinutes === 'number' && Number.isFinite(body.intervalMinutes)) {
      sharedState.autoIngest.intervalMinutes = Math.min(180, Math.max(5, Math.round(body.intervalMinutes)));
    }
    saveSharedState();
    rescheduleAutoIngestTimer();

    if (body.triggerNow) {
      const result = await runAutoMovieIngestCycle(true);
      res.json({
        ok: true,
        ...sharedState.autoIngest,
        catalogCount: sharedState.sharedCatalog.length,
        discoveredDomains: sharedState.discoveredDomains ?? persistedDiscoveredDomains,
        triggeredAdded: result.added,
      });
      return;
    }

    res.json({
      ok: true,
      ...sharedState.autoIngest,
      catalogCount: sharedState.sharedCatalog.length,
      discoveredDomains: sharedState.discoveredDomains ?? persistedDiscoveredDomains,
    });
  });

  app.post('/api/catalog/refresh-domains', async (_req: Request, res: Response) => {
    try {
      hdHubUnavailableUntil = 0;
      const domains = await refreshAllRotatingDomains(true);
      sharedState.discoveredDomains = domains;
      saveSharedState();
      res.json({ ok: true, discoveredDomains: domains });
    } catch (err) {
      res.status(502).json({ ok: false, error: getErrorMessage(err) });
    }
  });

  // Dedicated CORS-safe InMobi Video (VAST API) proxy forwarding client IP/UA & bundle ID
  app.get('/api/ads/inmobi/vast', async (req: Request, res: Response) => {
    const debug = req.query.debug === '1';
    const cleanDigits = (v: unknown, fallback: string): string => {
      if (typeof v !== 'string') return fallback;
      const d = v.replace(/\D/g, '').slice(0, 24);
      return d.length >= 6 ? d : fallback;
    };
    const appKey = cleanDigits(
      req.query.appKey,
      sharedState.adConfig.inmobiAppKey || DEFAULT_INMOBI_APP_KEY
    );
    const placementId = cleanDigits(
      req.query.placementId,
      sharedState.adConfig.inmobiPlacementId || DEFAULT_INMOBI_PLACEMENT_ID
    );
    const rawForwarded = req.headers['x-forwarded-for'];
    const clientIp = (
      (typeof rawForwarded === 'string' ? rawForwarded.split(',')[0] : '') ||
      req.socket.remoteAddress ||
      ''
    )
      .replace(/^::ffff:/i, '')
      .trim();
    const userAgent =
      (typeof req.headers['user-agent'] === 'string' && req.headers['user-agent'].trim()) ||
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36';
    const impId = `${Date.now()}${Math.floor(Math.random() * 1_000_000)}`;

    const params = new URLSearchParams({
      placementId,
      appKey,
      bundleId: 'app.openframe.cinema',
      format: 'vast',
      'imp.id': impId,
      'd.ua': userAgent,
    });
    if (clientIp && !/^(127\.|::1|localhost)/i.test(clientIp)) {
      params.set('d.ip', clientIp);
    }

    const endpoint = `${INMOBI_VAST_ENDPOINT}?${params.toString()}`;

    try {
      const upstream = await fetch(endpoint, {
        method: 'GET',
        headers: {
          'User-Agent': userAgent,
          Accept: 'application/xml, text/xml, */*',
        },
        signal: AbortSignal.timeout(5000),
      });

      const body = upstream.status === 204 ? '' : await upstream.text();
      const filled = upstream.ok && body.includes('<VAST') && /<Ad\b/i.test(body);

      res.setHeader('Cache-Control', 'no-store');
      if (debug) {
        res.json({
          ok: true,
          appKey,
          placementId,
          httpStatus: upstream.status,
          filled,
          adStatus: filled ? 'filled' : upstream.status === 204 ? 'no_fill' : 'empty_response',
          message: filled
            ? 'InMobi returned a live skippable VAST video ad.'
            : upstream.status === 204
              ? 'Connected to InMobi (HTTP 204 No Fill) — normal while Cinepulse is Pending Review on InMobi SSP.'
              : `InMobi responded with HTTP ${upstream.status}.`,
        });
        return;
      }

      if (!filled) {
        res.status(204).end();
        return;
      }
      res.setHeader('Content-Type', 'text/xml; charset=utf-8');
      res.send(body);
    } catch (err) {
      if (debug) {
        res.status(502).json({
          ok: false,
          appKey,
          placementId,
          filled: false,
          adStatus: 'error',
          message: getErrorMessage(err),
        });
        return;
      }
      res.status(204).end();
    }
  });

  // Optional CORS-safe proxy for custom VAST XML ad tags
  app.get('/api/ads/vast', async (req: Request, res: Response) => {
    try {
      const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
      const safe = await assertSafeExternalUrl(rawUrl);
      if (safe.protocol !== 'https:') {
        res.status(400).send('VAST URL must use HTTPS.');
        return;
      }
      const upstream = await fetch(safe.toString(), {
        headers: {
          'User-Agent':
            (typeof req.headers['user-agent'] === 'string' && req.headers['user-agent'].trim()) ||
            'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36',
          Accept: 'application/xml, text/xml, */*',
        },
        signal: AbortSignal.timeout(5500),
      });
      res.setHeader('Cache-Control', 'no-store');
      if (upstream.status === 204) {
        res.status(204).end();
        return;
      }
      if (!upstream.ok) {
        res.status(upstream.status).send('');
        return;
      }
      const xml = await upstream.text();
      res.setHeader('Content-Type', 'text/xml; charset=utf-8');
      res.send(xml);
    } catch (err) {
      res.status(502).send(getErrorMessage(err));
    }
  });

  // Get & Update Admin Ads Manager Configuration
  app.get('/api/ads/config', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      adConfig: {
        ...sharedState.adConfig,
      },
    });
  });

  app.post('/api/ads/config', async (req: Request, res: Response) => {
    try {
      const incoming = (req.body?.adConfig ?? req.body ?? {}) as Record<string, unknown>;
      const validateOptionalHttps = async (val: unknown): Promise<string | undefined> => {
        if (typeof val !== 'string' || !val.trim()) return undefined;
        const clean = val.trim();
        const internal = await verifySafeInternalOrProxyPath(clean);
        if (internal) return internal;
        const safe = await assertSafeExternalUrl(clean);
        if (safe.protocol !== 'https:') {
          throw new Error('Ad URLs must use HTTPS.');
        }
        return safe.toString();
      };

      const bannerImageUrl = await validateOptionalHttps(incoming.bannerImageUrl);
      const bannerLinkUrl = await validateOptionalHttps(incoming.bannerLinkUrl);
      const rawVast = typeof incoming.preRollVastUrl === 'string' ? incoming.preRollVastUrl.trim() : '';
      const preRollVastUrl = rawVast ? (await validateOptionalHttps(rawVast)) ?? '' : '';
      const preRollMediaUrl = await validateOptionalHttps(incoming.preRollMediaUrl);
      const preRollLinkUrl = await validateOptionalHttps(incoming.preRollLinkUrl);
      const footerAdLinkUrl = await validateOptionalHttps(incoming.footerAdLinkUrl);

      const nextConfig = sanitizeAdConfigSync({
        ...incoming,
        bannerImageUrl,
        bannerLinkUrl,
        preRollVastUrl,
        preRollMediaUrl,
        preRollLinkUrl,
        footerAdLinkUrl,
        updatedAt: Date.now(),
      });

      sharedState.adConfig = nextConfig;
      saveSharedState();
      broadcastSocial({ type: 'ads:update', adConfig: nextConfig });
      res.json({
        ok: true,
        adConfig: nextConfig,
        onlineUsersNotified: socialUsers.size,
      });
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  // Custom Domain Configuration (App Origin + Share Links + Optional Stream Mirror Domain)
  app.get('/api/domain/config', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ domainConfig: sharedState.domainConfig, customAppOrigin });
  });

  app.post('/api/domain/config', async (req: Request, res: Response) => {
    try {
      const body = (req.body?.domainConfig ?? req.body ?? {}) as Record<string, unknown>;
      const validateDomainOrigin = async (rawVal: unknown): Promise<string | undefined> => {
        const normalized = normalizeCustomOriginInput(rawVal);
        if (!normalized) {
          if (typeof rawVal === 'string' && rawVal.trim()) {
            throw new Error('Enter a valid domain name (example: movies.yourdomain.com).');
          }
          return undefined;
        }
        const safe = await assertSafeExternalUrl(normalized);
        return safe.origin;
      };

      const customAppDomain = await validateDomainOrigin(body.customAppDomain);
      const customMirrorDomain = await validateDomainOrigin(body.customMirrorDomain);

      const nextDomainConfig: SharedDomainConfig = {
        customAppDomain,
        customMirrorDomain,
        updatedAt: Date.now(),
      };
      sharedState.domainConfig = nextDomainConfig;
      customAppOrigin = customAppDomain ?? '';
      customStreamMirrorOrigin = customMirrorDomain ?? '';
      if (customAppDomain) {
        sharedState.appRelease = {
          ...sharedState.appRelease,
          webAppUrl: customAppDomain,
          updatedAt: Date.now(),
        };
      } else if (sharedState.appRelease.webAppUrl) {
        const nextRelease = { ...sharedState.appRelease, updatedAt: Date.now() };
        delete nextRelease.webAppUrl;
        sharedState.appRelease = nextRelease;
      }
      saveSharedState();
      broadcastSocial({ type: 'domain:update', domainConfig: nextDomainConfig });

      res.json({
        ok: true,
        domainConfig: nextDomainConfig,
      });
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  app.get('/api/domain/verify', async (req: Request, res: Response) => {
    const raw = typeof req.query.domain === 'string' ? req.query.domain.trim() : '';
    const normalized = normalizeCustomOriginInput(raw);
    if (!normalized) {
      res.status(400).json({ ok: false, error: 'Enter a valid domain (example: movies.yourdomain.com).' });
      return;
    }
    try {
      const safe = await assertSafeExternalUrl(normalized);
      const host = safe.hostname;
      let resolvedIp = '';
      try {
        const lookup = await dns.lookup(host);
        resolvedIp = lookup.address;
      } catch {
        res.json({
          ok: false,
          origin: safe.origin,
          dnsResolved: false,
          httpsReachable: false,
          message: `DNS record not active yet for ${host}. Add a CNAME/A record in Cloudflare or your domain registrar first.`,
        });
        return;
      }

      let httpsReachable = false;
      let statusCode = 0;
      try {
        const probe = await fetch(safe.origin, {
          method: 'HEAD',
          signal: AbortSignal.timeout(3500),
        });
        statusCode = probe.status;
        httpsReachable = probe.status < 500;
      } catch {
        httpsReachable = false;
      }

      res.json({
        ok: httpsReachable,
        origin: safe.origin,
        dnsResolved: true,
        resolvedIp,
        httpsReachable,
        statusCode,
        message: httpsReachable
          ? `Live! ${host} resolves (${resolvedIp}) and responds over HTTPS.`
          : `DNS resolved (${resolvedIp}), waiting for HTTPS/proxy routing on ${host}.`,
      });
    } catch (err) {
      res.json({
        ok: false,
        dnsResolved: false,
        httpsReachable: false,
        message: getErrorMessage(err),
      });
    }
  });

  // ── Dynamic Domain Registry & Live Mirror Health Probe ──────────────────────
  const DOMAIN_REGISTRY_DIR = path.resolve(process.cwd(), '.data');
  const DOMAIN_REGISTRY_FILE = path.join(DOMAIN_REGISTRY_DIR, 'domain-registry.json');
  const BASELINE_DOMAIN_ALIASES: Record<string, string> = {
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
  const MONITORED_REGISTRY_HOSTS: string[] = [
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
  type RegistryHostRecord = {
    host: string;
    status: 'healthy' | 'slow' | 'down' | 'unknown';
    httpCode: number | null;
    avgLatencyMs: number | null;
    okCount: number;
    failCount: number;
    lastCheckedAt: number;
  };
  type RegistryDiskState = {
    aliases: Record<string, string>;
    hosts: Record<string, RegistryHostRecord>;
    updatedAt: number;
    lastProbeAt: number;
  };

  const normalizeRegistryHost = (raw: unknown): string => {
    if (typeof raw !== 'string') return '';
    const cleaned = raw
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//i, '')
      .replace(/^www\./i, '')
      .split('/')[0]
      .split(':')[0]
      .trim();
    if (!cleaned || cleaned.length > 120) return '';
    if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,24}$/i.test(cleaned)) return '';
    if (cleaned === 'localhost' || cleaned.endsWith('.local') || cleaned.endsWith('.internal')) return '';
    return cleaned;
  };

  const loadDomainRegistryState = (): RegistryDiskState => {
    const base: RegistryDiskState = {
      aliases: { ...BASELINE_DOMAIN_ALIASES },
      hosts: {},
      updatedAt: 0,
      lastProbeAt: 0,
    };
    try {
      if (fs.existsSync(DOMAIN_REGISTRY_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(DOMAIN_REGISTRY_FILE, 'utf8')) as Partial<RegistryDiskState>;
        if (parsed.aliases && typeof parsed.aliases === 'object') {
          for (const [k, v] of Object.entries(parsed.aliases)) {
            const nk = normalizeRegistryHost(k);
            const nv = normalizeRegistryHost(v);
            if (nk && nv && nk !== nv) base.aliases[nk] = nv;
          }
        }
        if (parsed.hosts && typeof parsed.hosts === 'object') {
          for (const [k, rec] of Object.entries(parsed.hosts)) {
            const nk = normalizeRegistryHost(k);
            if (nk && rec && typeof rec === 'object') {
              base.hosts[nk] = {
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
        base.updatedAt = Number(parsed.updatedAt) || 0;
        base.lastProbeAt = Number(parsed.lastProbeAt) || 0;
      }
    } catch {
      // Ignore corrupt file and fall back to baseline aliases
    }
    return base;
  };

  const domainRegistryState: RegistryDiskState = loadDomainRegistryState();
  const persistDomainRegistryState = () => {
    try {
      fs.mkdirSync(DOMAIN_REGISTRY_DIR, { recursive: true });
      const resolvedTarget = path.resolve(DOMAIN_REGISTRY_FILE);
      if (!resolvedTarget.startsWith(DOMAIN_REGISTRY_DIR + path.sep)) return;
      fs.writeFileSync(resolvedTarget, JSON.stringify(domainRegistryState, null, 2), 'utf8');
    } catch {
      // Non-fatal disk write error
    }
  };

  let lastRegistryProbeMs = 0;
  const runDomainRegistryProbe = async (): Promise<RegistryDiskState> => {
    const uniqueTargets = Array.from(
      new Set([
        ...MONITORED_REGISTRY_HOSTS.map((h) => domainRegistryState.aliases[h] || h),
        ...Object.values(domainRegistryState.aliases),
      ])
    ).filter((h) => Boolean(normalizeRegistryHost(h)));

    await Promise.all(
      uniqueTargets.map(async (host) => {
        const started = Date.now();
        try {
          const safe = await assertSafeExternalUrl(`https://${host}/`);
          const resp = await fetch(safe.origin + '/', {
            method: 'GET',
            redirect: 'follow',
            signal: AbortSignal.timeout(5000),
            headers: {
              'User-Agent': 'Mozilla/5.0 CinePulseHealthCheck/1.0',
            },
          });
          const latencyMs = Date.now() - started;
          const isOk = resp.status >= 200 && resp.status < 400;
          const prev = domainRegistryState.hosts[host];
          domainRegistryState.hosts[host] = {
            host,
            status: isOk ? (latencyMs > 3000 ? 'slow' : 'healthy') : 'down',
            httpCode: resp.status,
            avgLatencyMs: prev?.avgLatencyMs
              ? Math.round(prev.avgLatencyMs * 0.6 + latencyMs * 0.4)
              : latencyMs,
            okCount: (prev?.okCount || 0) + (isOk ? 1 : 0),
            failCount: (prev?.failCount || 0) + (isOk ? 0 : 1),
            lastCheckedAt: Date.now(),
          };
        } catch {
          const prev = domainRegistryState.hosts[host];
          domainRegistryState.hosts[host] = {
            host,
            status: 'down',
            httpCode: null,
            avgLatencyMs: prev?.avgLatencyMs ?? null,
            okCount: prev?.okCount || 0,
            failCount: (prev?.failCount || 0) + 1,
            lastCheckedAt: Date.now(),
          };
        }
      })
    );
    const now = Date.now();
    domainRegistryState.lastProbeAt = now;
    domainRegistryState.updatedAt = now;
    persistDomainRegistryState();
    return domainRegistryState;
  };

  // Run a gentle background probe shortly after boot so live host health is ready automatically
  setTimeout(() => {
    void runDomainRegistryProbe().catch(() => {});
  }, 12_000);
  setInterval(() => {
    void runDomainRegistryProbe().catch(() => {});
  }, 30 * 60 * 1000);

  app.get('/api/domain-registry', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      aliases: domainRegistryState.aliases,
      hosts: domainRegistryState.hosts,
      updatedAt: domainRegistryState.updatedAt,
      lastProbeAt: domainRegistryState.lastProbeAt,
    });
  });

  app.post('/api/domain-registry/override', async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as { oldHost?: unknown; newHost?: unknown; remove?: unknown };
      const oldHost = normalizeRegistryHost(body.oldHost);
      if (!oldHost) {
        res.status(400).json({ ok: false, error: 'Enter a valid old domain (example: vidcore.io).' });
        return;
      }
      if (body.remove === true) {
        delete domainRegistryState.aliases[oldHost];
        domainRegistryState.updatedAt = Date.now();
        persistDomainRegistryState();
        broadcastSocial({ type: 'domain:registry-update', ...domainRegistryState });
        res.json({ ok: true, ...domainRegistryState });
        return;
      }
      const newHost = normalizeRegistryHost(body.newHost);
      if (!newHost || newHost === oldHost) {
        res.status(400).json({ ok: false, error: 'Enter a valid replacement domain (different from old domain).' });
        return;
      }
      if (Object.keys(domainRegistryState.aliases).length >= 100 && !domainRegistryState.aliases[oldHost]) {
        res.status(400).json({ ok: false, error: 'Maximum domain alias limit reached.' });
        return;
      }
      await assertSafeExternalUrl(`https://${newHost}/`);
      domainRegistryState.aliases[oldHost] = newHost;
      domainRegistryState.updatedAt = Date.now();
      persistDomainRegistryState();
      broadcastSocial({ type: 'domain:registry-update', ...domainRegistryState });
      res.json({
        ok: true,
        aliases: domainRegistryState.aliases,
        hosts: domainRegistryState.hosts,
        updatedAt: domainRegistryState.updatedAt,
        lastProbeAt: domainRegistryState.lastProbeAt,
      });
    } catch (err) {
      res.status(400).json({ ok: false, error: getErrorMessage(err) });
    }
  });

  app.post('/api/domain-registry/probe', async (_req: Request, res: Response) => {
    const now = Date.now();
    if (now - lastRegistryProbeMs < 15_000 && domainRegistryState.lastProbeAt > 0) {
      res.json({ ok: true, cached: true, ...domainRegistryState });
      return;
    }
    lastRegistryProbeMs = now;
    const snap = await runDomainRegistryProbe();
    res.json({ ok: true, cached: false, ...snap });
  });

  // Get latest App Version, Feature Update & Catalog Revision info
  app.get('/api/app-update', (_req: Request, res: Response) => {
    syncDistBundleRelease(true);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({
      release: { ...sharedState.appRelease, forceUpdate: true },
      catalogRevision: sharedState.catalogRevision,
      domainConfig: sharedState.domainConfig,
    });
  });

  // Runtime discovery config so installed APKs & PWAs automatically follow new backend URLs
  app.get('/api/runtime-config', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const host = (req.get('host') || '').trim();
    const inferredOrigin =
      host && !/^(localhost|127\.0\.0\.1|0\.0\.0\.0)/i.test(host)
        ? `${req.protocol}://${host}`
        : '';
    const apiOrigin = (process.env.APP_PUBLIC_ORIGIN || inferredOrigin || '').replace(/\/+$/, '');
    res.json({
      version: sharedState.appRelease.version,
      buildNumber: sharedState.appRelease.buildNumber,
      commitSha: sharedState.appRelease.commitSha ?? '',
      distHash: sharedState.appRelease.distHash ?? '',
      apiOrigin: apiOrigin || undefined,
      otaManifestUrl: sharedState.appRelease.otaManifestUrl ?? '',
      catalogRevision: sharedState.catalogRevision,
      updatedAt: Date.now(),
    });
  });

  // Live built bundle manifest for zero-reinstall Android APK OTA updates
  app.get('/api/ota/manifest', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const host = (req.get('host') || '').trim();
    const inferredOrigin =
      host && !/^(localhost|127\.0\.0\.1|0\.0\.0\.0)/i.test(host)
        ? `${req.protocol}://${host}`
        : '';
    const apiOrigin = (process.env.APP_PUBLIC_ORIGIN || inferredOrigin || '').replace(/\/+$/, '');
    const distDir = path.resolve(process.cwd(), 'dist');
    const files: Array<{ path: string; url: string; size: number }> = [];
    const walkDist = (dir: string, rel: string) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const relPath = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (relPath === 'assets/aistudio' || relPath === 'src/assets') {
            continue;
          }
          walkDist(full, relPath);
        } else if (!entry.name.endsWith('.map') && entry.name !== 'ota-manifest.json' && entry.name !== 'runtime-config.json') {
          try {
            const st = fs.statSync(full);
            files.push({
              path: relPath,
              url: `/api/ota/file/${relPath}`,
              size: st.size,
            });
          } catch {
            // Skip unreadable entry
          }
        }
      }
    };
    walkDist(distDir, '');
    res.json({
      version: sharedState.appRelease.version,
      buildNumber: sharedState.appRelease.buildNumber,
      commitSha: sharedState.appRelease.commitSha ?? '',
      distHash: sharedState.appRelease.distHash ?? '',
      ...(apiOrigin ? { apiOrigin } : {}),
      generatedAt: Date.now(),
      files,
    });
  });

  // Serve individual OTA bundle files cleanly without cache
  app.get(/^\/api\/ota\/file\/(.+)$/, (req: Request, res: Response) => {
    const rawRel = String((req.params as Record<string, string>)[0] ?? '').replace(/\\/g, '/');
    const cleanRel = rawRel.replace(/^\/+/, '');
    if (!cleanRel || cleanRel.includes('..') || cleanRel.includes('\0')) {
      res.status(400).send('Invalid file path');
      return;
    }
    const distDir = path.resolve(process.cwd(), 'dist');
    const resolved = path.resolve(distDir, cleanRel);
    if (!resolved.startsWith(`${distDir}${path.sep}`) || !fs.existsSync(resolved)) {
      res.status(404).send('File not found');
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(resolved);
  });

  async function checkGithubForUpdate(forceBroadcast = false): Promise<{
    updated: boolean;
    release: SharedAppRelease;
    statusText: string;
  }> {
    const repo = sharedState.appRelease.githubRepo?.trim();
    const branch = sharedState.appRelease.githubBranch?.trim() || 'main';
    if (!repo || !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(repo)) {
      return {
        updated: false,
        release: sharedState.appRelease,
        statusText: 'Save a valid GitHub repository (owner/repo) first.',
      };
    }

    // 1) Check built OTA branch (`ota-dist`) if present
    try {
      const otaUrl = `https://raw.githubusercontent.com/${repo}/ota-dist/ota-manifest.json?ts=${Date.now()}`;
      const otaRes = await fetch(otaUrl, {
        headers: { 'User-Agent': 'CinePulse-OTA-Checker' },
        signal: AbortSignal.timeout(7000),
      });
      if (otaRes.ok) {
        const manifest = (await otaRes.json()) as {
          version?: string;
          buildNumber?: number;
          commitSha?: string;
          files?: unknown[];
        };
        if (Array.isArray(manifest.files) && manifest.files.length > 0) {
          const remoteSha = String(manifest.commitSha || '').slice(0, 40);
          const remoteBuild = Number(manifest.buildNumber || 0);
          const isStrictlyNewerBuild = remoteBuild > sharedState.appRelease.buildNumber;
          const changed = isStrictlyNewerBuild || (forceBroadcast && remoteBuild > 0);
          if (changed) {
            const nextRelease: SharedAppRelease = {
              ...sharedState.appRelease,
              version:
                typeof manifest.version === 'string' && manifest.version.trim()
                  ? manifest.version.trim().slice(0, 24)
                  : sharedState.appRelease.version,
              buildNumber: remoteBuild,
              title: 'New GitHub Update Ready',
              notes: `Fresh build synced from ${repo} (${remoteSha || 'latest'}). Tap Update to apply immediately.`,
              otaManifestUrl: `https://raw.githubusercontent.com/${repo}/ota-dist/ota-manifest.json`,
              githubRepo: repo,
              githubBranch: branch,
              commitSha: remoteSha || sharedState.appRelease.commitSha,
              forceUpdate: isStrictlyNewerBuild,
              updatedAt: Date.now(),
            };
            sharedState.appRelease = nextRelease;
            saveSharedState();
            broadcastSocial({ type: 'app:update', release: nextRelease });
            return {
              updated: true,
              release: nextRelease,
              statusText: `Synced GitHub OTA build #${nextRelease.buildNumber} (${remoteSha || 'ota-dist'}) and notified all APK users.`,
            };
          }
        }
      }
    } catch {
      // Fall through to commit check
    }

    // 2) Fallback: check GitHub commits API on main/branch
    try {
      const commitRes = await fetch(
        `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'CinePulse-OTA-Checker',
          },
          signal: AbortSignal.timeout(7000),
        }
      );
      if (commitRes.ok) {
        const commitData = (await commitRes.json()) as {
          sha?: string;
          commit?: { message?: string };
        };
        const shortSha = String(commitData.sha || '').slice(0, 7);
        const commitMsg = String(commitData.commit?.message || 'GitHub repository updated').slice(
          0,
          280
        );
        if (
          shortSha &&
          (forceBroadcast || shortSha !== (sharedState.appRelease.commitSha || '').slice(0, 7))
        ) {
          const nextBuild = sharedState.appRelease.buildNumber + 1;
          const nextRelease: SharedAppRelease = {
            ...sharedState.appRelease,
            version: `3.0.${nextBuild}`,
            buildNumber: nextBuild,
            title: 'GitHub Push Update Ready',
            notes: `${commitMsg} (${shortSha})`,
            githubRepo: repo,
            githubBranch: branch,
            commitSha: shortSha,
            forceUpdate: true,
            updatedAt: Date.now(),
          };
          sharedState.appRelease = nextRelease;
          saveSharedState();
          broadcastSocial({ type: 'app:update', release: nextRelease });
          return {
            updated: true,
            release: nextRelease,
            statusText: `Detected GitHub push (${shortSha}) on ${repo}/${branch} — pushed update #${nextBuild} to all users.`,
          };
        }
        return {
          updated: false,
          release: sharedState.appRelease,
          statusText: `Already up to date with ${repo}/${branch} (${shortSha}).`,
        };
      }
    } catch (err) {
      return {
        updated: false,
        release: sharedState.appRelease,
        statusText: `GitHub check failed: ${getErrorMessage(err)}`,
      };
    }

    return {
      updated: false,
      release: sharedState.appRelease,
      statusText: `No new GitHub commit found on ${repo}/${branch}.`,
    };
  }

  app.get('/api/github/config', (_req: Request, res: Response) => {
    res.json({
      githubRepo: sharedState.appRelease.githubRepo ?? '',
      githubBranch: sharedState.appRelease.githubBranch ?? 'main',
      commitSha: sharedState.appRelease.commitSha ?? '',
      otaManifestUrl: sharedState.appRelease.otaManifestUrl ?? '',
    });
  });

  app.post('/api/github/config', async (req: Request, res: Response) => {
    const rawRepo = typeof req.body?.githubRepo === 'string' ? req.body.githubRepo.trim() : '';
    const cleanedRepo = rawRepo
      .replace(/^https?:\/\/github\.com\//i, '')
      .replace(/\.git$/i, '')
      .replace(/^\/+|\/+$/g, '');
    const branch =
      typeof req.body?.githubBranch === 'string' && req.body.githubBranch.trim()
        ? req.body.githubBranch.trim().slice(0, 60)
        : 'main';
    if (cleanedRepo && !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(cleanedRepo)) {
      res.status(400).json({ error: 'Enter GitHub repo as owner/repo (example: myname/cinepulse).' });
      return;
    }
    sharedState.appRelease = {
      ...sharedState.appRelease,
      githubRepo: cleanedRepo || undefined,
      githubBranch: branch,
      otaManifestUrl: cleanedRepo ? sharedState.appRelease.otaManifestUrl : undefined,
    };
    saveSharedState();
    const check = cleanedRepo
      ? await checkGithubForUpdate(false)
      : {
          updated: false,
          release: sharedState.appRelease,
          statusText: 'GitHub repository cleared.',
        };
    res.json({
      ok: true,
      ...check,
    });
  });

  app.post('/api/github/sync', async (req: Request, res: Response) => {
    const result = await checkGithubForUpdate(Boolean(req.body?.force));
    res.json({
      ok: true,
      ...result,
      onlineUsersNotified: socialSocketsByUserId.size,
    });
  });

  // Webhook endpoint for `.github/workflows/cinepulse-ota.yml` or GitHub Push Webhooks
  app.post('/api/github/webhook', async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const repoFromGh =
        typeof body.repository === 'object' && body.repository !== null
          ? String((body.repository as Record<string, unknown>).full_name ?? '')
          : typeof body.repository === 'string'
          ? body.repository
          : sharedState.appRelease.githubRepo ?? '';
      const cleanRepo = repoFromGh.trim().slice(0, 120);
      const rawSha =
        typeof body.commitSha === 'string'
          ? body.commitSha
          : typeof body.after === 'string'
          ? body.after
          : '';
      const commitSha = rawSha.trim().slice(0, 12);
      const headCommitMsg =
        typeof body.head_commit === 'object' && body.head_commit !== null
          ? String((body.head_commit as Record<string, unknown>).message ?? '')
          : '';
      const notes =
        (typeof body.notes === 'string' && body.notes.trim()) ||
        headCommitMsg.trim() ||
        'Fresh code & features pushed via GitHub. Tap Update Now to apply.';
      const otaManifestUrl =
        typeof body.otaManifestUrl === 'string' && /^https:\/\//i.test(body.otaManifestUrl)
          ? body.otaManifestUrl.trim().slice(0, 500)
          : cleanRepo
          ? `https://raw.githubusercontent.com/${cleanRepo}/ota-dist/ota-manifest.json`
          : sharedState.appRelease.otaManifestUrl;
      const nextBuild = Math.max(
        sharedState.appRelease.buildNumber + 1,
        Number(body.buildNumber) || 0
      );
      const nextRelease: SharedAppRelease = {
        ...sharedState.appRelease,
        version:
          typeof body.version === 'string' && body.version.trim()
            ? body.version.trim().slice(0, 24)
            : `3.0.${nextBuild}`,
        buildNumber: nextBuild,
        title:
          typeof body.title === 'string' && body.title.trim()
            ? body.title.trim().slice(0, 120)
            : 'GitHub Push Update Ready',
        notes: notes.slice(0, 500),
        otaManifestUrl,
        githubRepo: cleanRepo || sharedState.appRelease.githubRepo,
        commitSha: commitSha || sharedState.appRelease.commitSha,
        forceUpdate: body.forceUpdate !== false,
        updatedAt: Date.now(),
      };
      sharedState.appRelease = nextRelease;
      saveSharedState();
      broadcastSocial({ type: 'app:update', release: nextRelease });
      res.json({
        ok: true,
        release: nextRelease,
        onlineUsersNotified: socialSocketsByUserId.size,
      });
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  // One-click Sync All Apps Now (snapshot latest dist/ + catalog + domain and broadcast to all apps)
  app.post('/api/app-update/auto-sync', (_req: Request, res: Response) => {
    const distChanged = syncDistBundleRelease(false);
    const nextBuild = distChanged
      ? sharedState.appRelease.buildNumber
      : sharedState.appRelease.buildNumber + 1;
    const parts = sharedState.appRelease.version.split('.');
    const nextVersion =
      parts.length >= 2 ? `${parts[0]}.${parts[1]}.${nextBuild}` : sharedState.appRelease.version;
    const nextRelease: SharedAppRelease = {
      ...sharedState.appRelease,
      version: nextVersion,
      buildNumber: nextBuild,
      title: 'CinePulse Live Sync Ready',
      notes: 'Latest movies, live channels, and app features synced automatically across all devices.',
      forceUpdate: true,
      updatedAt: Date.now(),
    };
    sharedState.appRelease = nextRelease;
    sharedState.catalogRevision += 1;
    saveSharedState();
    broadcastSocial({ type: 'app:update', release: nextRelease });
    broadcastSocial({
      type: 'catalog:bulk',
      items: sharedState.sharedCatalog,
      catalogRevision: sharedState.catalogRevision,
    });
    res.json({
      ok: true,
      release: nextRelease,
      catalogRevision: sharedState.catalogRevision,
      onlineUsersNotified: socialSocketsByUserId.size,
    });
  });

  // Periodic background dist/ & GitHub sync (every 15s for local dist rebuilds, every 3m for GitHub)
  setInterval(() => {
    syncDistBundleRelease(true);
  }, 15_000);
  setInterval(() => {
    if (sharedState.appRelease.githubRepo) {
      void checkGithubForUpdate(false);
    }
  }, 180_000);

  // Push a New Feature / App Version Update Alert to ALL active users instantly
  app.post('/api/app-update', async (req: Request, res: Response) => {
    try {
      const rawVersion = typeof req.body?.version === 'string' ? req.body.version.trim() : '';
      const version = /^[a-zA-Z0-9._-]{1,24}$/.test(rawVersion)
        ? rawVersion
        : `${sharedState.appRelease.version}`;
      const title =
        typeof req.body?.title === 'string' && req.body.title.trim()
          ? req.body.title.trim().slice(0, 120)
          : 'New Features & Content Update Available';
      const notes =
        typeof req.body?.notes === 'string' && req.body.notes.trim()
          ? req.body.notes.trim().slice(0, 500)
          : 'Fresh movies, live TV shows, and performance improvements are ready.';

      let apkUrl: string | undefined;
      if (typeof req.body?.apkUrl === 'string' && req.body.apkUrl.trim()) {
        const safeApk = await assertSafeExternalUrl(req.body.apkUrl.trim());
        if (safeApk.protocol !== 'https:') {
          res.status(400).json({ error: 'APK download link must use HTTPS.' });
          return;
        }
        apkUrl = safeApk.toString();
      }

      let webAppUrl: string | undefined;
      if (typeof req.body?.webAppUrl === 'string' && req.body.webAppUrl.trim()) {
        const safeWeb = await assertSafeExternalUrl(req.body.webAppUrl.trim());
        if (safeWeb.protocol !== 'https:') {
          res.status(400).json({ error: 'Web App URL must use HTTPS.' });
          return;
        }
        webAppUrl = safeWeb.toString();
      }

      let otaManifestUrl = sharedState.appRelease.otaManifestUrl;
      if (typeof req.body?.otaManifestUrl === 'string') {
        const trimmedOta = req.body.otaManifestUrl.trim();
        if (!trimmedOta) {
          otaManifestUrl = undefined;
        } else {
          const safeOta = await assertSafeExternalUrl(trimmedOta);
          if (safeOta.protocol !== 'https:') {
            res.status(400).json({ error: 'OTA Manifest URL must use HTTPS.' });
            return;
          }
          otaManifestUrl = safeOta.toString();
        }
      }

      const nextRelease: SharedAppRelease = {
        ...sharedState.appRelease,
        version,
        buildNumber: sharedState.appRelease.buildNumber + 1,
        title,
        notes,
        apkUrl,
        webAppUrl,
        otaManifestUrl,
        forceUpdate: req.body?.forceUpdate !== false,
        updatedAt: Date.now(),
      };

      sharedState.appRelease = nextRelease;
      saveSharedState();

      broadcastSocial({
        type: 'app:update',
        release: nextRelease,
      });

      res.json({
        ok: true,
        release: nextRelease,
        onlineUsersNotified: socialSocketsByUserId.size,
      });
    } catch (err) {
      res.status(400).json({ error: getErrorMessage(err) });
    }
  });

  function enrichReelForViewer(reel: ReelRecord, viewerId: string) {
    const likesSet = reelLikes.get(reel.id);
    const commentsList = reelComments.get(reel.id) ?? [];
    const creatorFollowers = countFollowers(reel.creatorUserId);
    const isFollowingCreator = viewerId
      ? (socialFollows.get(viewerId)?.has(reel.creatorUserId) ?? false)
      : false;
    return {
      ...reel,
      likesCount: likesSet ? likesSet.size : 0,
      likedByMe: viewerId ? Boolean(likesSet?.has(viewerId)) : false,
      commentsCount: commentsList.length,
      comments: commentsList.slice(-15),
      creatorFollowersCount: creatorFollowers,
      isFollowingCreator,
    };
  }

  // Instagram-style Short Video Reels Feed (Direct PeerTube MP4/HLS + Dailymotion + User Uploads)
  app.get('/api/reels', async (req: Request, res: Response) => {
    const cat = typeof req.query.cat === 'string' ? req.query.cat.trim().toLowerCase() : 'all';
    const page = Math.max(1, Math.min(20, Number(req.query.page) || 1));
    const viewerId = sanitizeUserId(req.query.viewerId);

    if (cat === 'following') {
      const followedSet = new Set(getFollowingList(viewerId));
      const matching = customReels.filter((r) => followedSet.has(r.creatorUserId));
      res.json({
        items: matching.map((r) => enrichReelForViewer(r, viewerId)),
        page: 1,
        hasMore: false,
      });
      return;
    }

    const cacheKey = `reels:${cat}:${page}`;
    const cached = reelsFeedCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      const combined = page === 1 ? [...customReels, ...cached.items] : cached.items;
      res.json({
        items: combined.map((r) => enrichReelForViewer(r, viewerId)),
        page,
        hasMore: page < 12,
        cached: true,
      });
      return;
    }

    const dmQueries: Record<string, string> = {
      all: 'hindi bollywood dance short status clip',
      hindi: 'arijit singh hindi song status short clip',
      bhojpuri: 'bhojpuri dance video short clip',
      cricket: 'cricket sixes wickets match short clip',
      comedy: 'hindi comedy funny clip short',
      cinema: 'south action movie fight scene clip',
    };
    const ptQueries: Record<string, string> = {
      all: 'music dance short film',
      hindi: 'india music dance',
      bhojpuri: 'indian folk dance',
      cricket: 'cricket sports highlight',
      comedy: 'comedy short clip',
      cinema: 'action cinema short',
    };

    const resolvedCat =
      cat === 'hindi' || cat === 'bhojpuri' || cat === 'cricket' || cat === 'comedy' || cat === 'cinema'
        ? cat
        : 'hindi';

    try {
      const [dmItems, ptRes] = await Promise.all([
        fetchDailymotionFallbackItems(
          dmQueries[cat] || dmQueries.all,
          'Reels',
          'OpenFrame Reels',
          10,
          page,
          12
        ),
        fetch(
          `https://sepiasearch.org/api/v1/search/videos?search=${encodeURIComponent(
            ptQueries[cat] || ptQueries.all
          )}&start=${(page - 1) * 8}&count=8&nsfw=false&durationMin=8&durationMax=240&sort=-views`,
          {
            headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' },
            signal: AbortSignal.timeout(7000),
          }
        )
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);

      const ptList = Array.isArray((ptRes as { data?: unknown[] } | null)?.data)
        ? ((ptRes as { data: Array<{
            uuid?: string;
            name?: string;
            duration?: number;
            previewPath?: string;
            thumbnailPath?: string;
            embedPath?: string;
            account?: { host?: string; displayName?: string };
          }> }).data)
        : [];

      const ptFiltered = ptList.filter(
        (v) => v.uuid && v.name && v.embedPath && v.account?.host && !BLOCKED_ADULT_RE.test(v.name)
      );

      // Resolve real direct .mp4 streams in parallel for instant native <video> Reels playback & zero audio overlap
      const ptDirectMap = new Map<string, string>();
      const ptDirectResults = await Promise.allSettled(
        ptFiltered.slice(0, 8).map(async (v) => {
          const host = v.account!.host!;
          const uuid = v.uuid!;
          const info = await fetchPeerTubeMetadataAndDirectStreams(host, uuid);
          const mp4 =
            info?.directServers.find((s) => /\.(mp4|webm)(\?.*)?$/i.test(s.embedUrl) && s.quality !== '1080p') ??
            info?.directServers.find((s) => /\.(mp4|webm)(\?.*)?$/i.test(s.embedUrl));
          return { uuid, mp4Url: mp4?.embedUrl ?? '' };
        })
      );
      for (const r of ptDirectResults) {
        if (r.status === 'fulfilled' && r.value.mp4Url) {
          ptDirectMap.set(r.value.uuid, r.value.mp4Url);
        }
      }

      const mappedPt: ReelRecord[] = ptFiltered.map((v) => {
        const host = v.account!.host!;
        const uuid = v.uuid!;
        const thumb = v.previewPath || v.thumbnailPath || '';
        const creatorName = (v.account?.displayName || 'OpenFrame Creator').slice(0, 28);
        const creatorHandle = creatorName.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'creator';
        const directMp4Url = ptDirectMap.get(uuid);
        return {
          id: `reel-pt-${uuid}`,
          title: sanitizeExternalTitle(v.name!),
          caption: `${sanitizeExternalTitle(v.name!)} #reels #openframe`,
          category: resolvedCat,
          durationLabel: formatClockDuration(v.duration ?? 30),
          videoUrl:
            directMp4Url ||
            `https://${host}${v.embedPath}?title=0&warningTitle=0&peertubeLink=0&autoplay=0`,
          kind: directMp4Url ? ('video' as const) : ('iframe' as const),
          posterUrl: thumb ? `https://${host}${thumb.startsWith('/') ? '' : '/'}${thumb}` : undefined,
          creatorUserId: `creator-${creatorHandle}`,
          creatorName,
          creatorHandle: `@${creatorHandle}`,
          avatarColor: '#38bdf8',
          createdAt: Date.now(),
        };
      });

      const mappedDm: ReelRecord[] = dmItems.map((d, idx) => ({
        id: `reel-${d.id}`,
        title: d.title,
        caption: `${d.title} · Watch & Share in OpenFrame Reels`,
        category: resolvedCat,
        durationLabel: d.duration,
        videoUrl: (d.servers[0]?.embedUrl ?? '').replace(/autoplay=1/gi, 'autoplay=0'),
        kind: 'iframe' as const,
        posterUrl: d.posterUrl,
        creatorUserId: `creator-of-${(idx % 6) + 1}`,
        creatorName: idx % 2 === 0 ? 'OpenFrame Studio' : 'Cinema Shots',
        creatorHandle: idx % 2 === 0 ? '@openframe_studio' : '@cinemashots',
        avatarColor: idx % 2 === 0 ? '#f43f5e' : '#34d399',
        createdAt: Date.now() - idx * 1000,
      }));

      // Always prioritize fast direct MP4 video reels first so Reels start instantly with zero overlap
      const ptVideoReels = mappedPt.filter((r) => r.kind === 'video');
      const ptIframeReels = mappedPt.filter((r) => r.kind === 'iframe');
      const fetched = [...ptVideoReels, ...mappedDm, ...ptIframeReels].filter((r) =>
        Boolean(r.videoUrl)
      );
      reelsFeedCache.set(cacheKey, {
        expiresAt: Date.now() + 8 * 60 * 1000,
        items: fetched,
      });

      const combined =
        page === 1
          ? [
              ...customReels.filter((r) => cat === 'all' || r.category === cat),
              ...fetched,
            ]
          : fetched;

      res.json({
        items: combined.map((r) => enrichReelForViewer(r, viewerId)),
        page,
        hasMore: fetched.length > 0 && page < 12,
      });
    } catch (err) {
      res.status(502).json({ error: getErrorMessage(err) });
    }
  });

  // Publish a new Short Reel (local uploaded /api/party/media/*.mp4 OR verified safe MP4/embed URL)
  app.post('/api/reels', async (req: Request, res: Response) => {
    const userId = sanitizeUserId(req.body?.userId) || 'guest-creator';
    const creatorName =
      typeof req.body?.creatorName === 'string' && req.body.creatorName.trim()
        ? req.body.creatorName.trim().slice(0, 32)
        : 'OpenFrame Creator';
    const creatorHandle =
      typeof req.body?.creatorHandle === 'string' && req.body.creatorHandle.trim()
        ? req.body.creatorHandle.trim().slice(0, 32)
        : `@${creatorName.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'creator'}`;
    const avatarColor =
      typeof req.body?.avatarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(req.body.avatarColor)
        ? req.body.avatarColor
        : '#f43f5e';
    const title =
      typeof req.body?.title === 'string' && req.body.title.trim()
        ? req.body.title.trim().slice(0, 120)
        : 'Short Video Reel';
    const caption =
      typeof req.body?.caption === 'string' ? req.body.caption.trim().slice(0, 240) : title;
    const rawCat = typeof req.body?.category === 'string' ? req.body.category.trim().toLowerCase() : 'hindi';
    const category =
      rawCat === 'bhojpuri' || rawCat === 'cricket' || rawCat === 'comedy' || rawCat === 'cinema'
        ? rawCat
        : 'hindi';
    const rawVideoUrl = typeof req.body?.videoUrl === 'string' ? req.body.videoUrl.trim() : '';
    const kind = req.body?.kind === 'iframe' ? 'iframe' : 'video';
    const rawPosterUrl = typeof req.body?.posterUrl === 'string' ? req.body.posterUrl.trim() : '';

    if (!rawVideoUrl) {
      res.status(400).json({ error: 'Upload a short video or paste a valid MP4/stream URL.' });
      return;
    }

    let safeVideoUrl = '';
    const internalOrProxyReel = await verifySafeInternalOrProxyPath(rawVideoUrl);
    if (internalOrProxyReel) {
      safeVideoUrl = internalOrProxyReel;
    } else {
      try {
        const verified = await assertSafeExternalUrl(rawVideoUrl);
        safeVideoUrl = verified.toString();
      } catch (err) {
        res.status(400).json({ error: getErrorMessage(err) });
        return;
      }
    }

    let safePosterUrl: string | undefined;
    if (rawPosterUrl) {
      try {
        const verifiedPoster = await assertSafeExternalUrl(rawPosterUrl);
        safePosterUrl = verifiedPoster.toString();
      } catch {
        safePosterUrl = undefined;
      }
    }

    const newReel: ReelRecord = {
      id: `reel-u-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
      title,
      caption: caption || title,
      category,
      durationLabel: 'Short',
      videoUrl: safeVideoUrl,
      kind,
      posterUrl: safePosterUrl,
      creatorUserId: userId,
      creatorName,
      creatorHandle,
      avatarColor,
      createdAt: Date.now(),
    };

    customReels.unshift(newReel);
    if (customReels.length > 60) {
      customReels.length = 60;
    }

    const payloadReel = enrichReelForViewer(newReel, userId);
    broadcastSocial({ type: 'reel:created', reel: payloadReel });
    res.status(201).json({ ok: true, reel: payloadReel });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const partyWss = new WebSocketServer({ noServer: true });
  const socialWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  const MAX_PARTY_SIZE = 10;
  const MEMBER_COLORS = [
    '#f43f5e',
    '#38bdf8',
    '#34d399',
    '#fbbf24',
    '#a78bfa',
    '#fb7185',
    '#2dd4bf',
    '#f97316',
    '#60a5fa',
    '#c084fc',
  ];

  interface PartyMemberRecord {
    peerId: string;
    name: string;
    color: string;
    micEnabled: boolean;
    camEnabled: boolean;
    joinedAt: number;
    lastSeenAt: number;
    ws: WebSocket | null;
    pendingEvents: Array<Record<string, unknown>>;
  }

  interface PartyChatMessage {
    id: string;
    peerId: string;
    senderName: string;
    senderColor: string;
    text: string;
    createdAt: number;
  }

  interface PartyRoomState {
    roomId: string;
    hostPeerId: string;
    hostToken: string;
    hostControlOnly: boolean;
    videoId: string;
    videoTitle: string;
    embedUrl: string;
    kind: 'video' | 'iframe';
    isPlaying: boolean;
    currentTime: number;
    createdAt: number;
    expiresAt: number;
    updatedAt: number;
    members: Map<string, PartyMemberRecord>;
    messages: PartyChatMessage[];
  }

  const PARTY_TTL_MS = 6 * 60 * 60 * 1000;
  const MAX_PARTY_ROOMS = 300;
  const partyRooms = new Map<string, PartyRoomState>();

  const apiRateBuckets = new Map<string, { count: number; resetAt: number }>();
  function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
    const now = Date.now();
    if (apiRateBuckets.size > 4000) {
      for (const [k, v] of apiRateBuckets.entries()) {
        if (v.resetAt <= now) apiRateBuckets.delete(k);
      }
      if (apiRateBuckets.size > 4000) apiRateBuckets.clear();
    }
    const existing = apiRateBuckets.get(key);
    if (!existing || existing.resetAt <= now) {
      apiRateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    if (existing.count >= maxRequests) return false;
    existing.count += 1;
    return true;
  }

  function getClientIp(req: Request): string {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim().slice(0, 64);
    return (req.socket.remoteAddress || 'unknown').slice(0, 64);
  }

  function isSafePartyEmbedUrl(raw: string): boolean {
    const trimmed = raw.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith('/api/')) return true;
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  }

  function escapeHtmlText(input: string): string {
    return input
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isHostAuthorized(room: PartyRoomState, peerId: string, providedToken: unknown): boolean {
    if (peerId !== room.hostPeerId) return false;
    if (typeof providedToken !== 'string' || !providedToken) return false;
    const expected = Buffer.from(room.hostToken, 'utf8');
    const actual = Buffer.from(providedToken, 'utf8');
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  }

  function promoteNextHostIfNeeded(room: PartyRoomState): void {
    if (room.members.has(room.hostPeerId)) return;
    const next = room.members.values().next().value as PartyMemberRecord | undefined;
    if (!next) return;
    room.hostPeerId = next.peerId;
    room.hostToken = crypto.randomBytes(16).toString('hex');
    deliverToMember(next, {
      type: 'party:host-promoted',
      hostPeerId: room.hostPeerId,
      hostToken: room.hostToken,
      hostControlOnly: room.hostControlOnly,
    });
  }

  function cleanupExpiredPartyRooms(): void {
    const now = Date.now();
    for (const [id, r] of partyRooms.entries()) {
      if (r.expiresAt <= now || (r.members.size === 0 && now - r.updatedAt > 15 * 60 * 1000)) {
        partyRooms.delete(id);
      }
    }
  }

  function sanitizeRoomCode(raw: string): string {
    const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    return cleaned.length >= 4 ? cleaned : 'PARTY1';
  }

  function pruneInactiveHttpMembers(room: PartyRoomState): void {
    const now = Date.now();
    let changed = false;
    for (const [pid, m] of room.members.entries()) {
      if (!m.ws && now - m.lastSeenAt > 25_000) {
        room.members.delete(pid);
        changed = true;
      }
    }
    if (room.members.size === 0) {
      partyRooms.delete(room.roomId);
    } else if (changed) {
      promoteNextHostIfNeeded(room);
      broadcastToRoom(room, {
        type: 'party:presence',
        hostPeerId: room.hostPeerId,
        hostControlOnly: room.hostControlOnly,
        members: serializeMembers(room),
      });
    }
  }

  function serializeMembers(room: PartyRoomState) {
    return Array.from(room.members.values()).map((m) => ({
      peerId: m.peerId,
      name: m.name,
      color: m.color,
      micEnabled: m.micEnabled,
      camEnabled: m.camEnabled,
      isHost: m.peerId === room.hostPeerId,
      joinedAt: m.joinedAt,
    }));
  }

  function getDriftedTime(room: PartyRoomState): number {
    if (!room.isPlaying) return room.currentTime;
    return Number((room.currentTime + Math.max(0, (Date.now() - room.updatedAt) / 1000)).toFixed(2));
  }

  function deliverToMember(member: PartyMemberRecord, payload: Record<string, unknown>) {
    if (member.ws && member.ws.readyState === member.ws.OPEN) {
      member.ws.send(JSON.stringify(payload));
      return;
    }
    member.pendingEvents.push(payload);
    if (member.pendingEvents.length > 60) {
      member.pendingEvents.splice(0, member.pendingEvents.length - 60);
    }
  }

  function broadcastToRoom(room: PartyRoomState, payload: unknown, excludePeerId?: string) {
    const msgObj = payload as Record<string, unknown>;
    for (const member of room.members.values()) {
      if (excludePeerId && member.peerId === excludePeerId) continue;
      deliverToMember(member, msgObj);
    }
  }

  // HTTP Fallback Endpoints for Watch Party (Works even when WebSocket is blocked on mobile networks!)
  app.post('/api/party/join', (req: Request, res: Response) => {
    if (!checkRateLimit(`party-join:${getClientIp(req)}`, 30, 60_000)) {
      res.status(429).json({ error: 'Too many join attempts. Please wait a moment.' });
      return;
    }
    cleanupExpiredPartyRooms();
    const body = (req.body ?? {}) as Record<string, unknown>;
    const roomId = sanitizeRoomCode(typeof body.roomId === 'string' ? body.roomId : 'PARTY1');
    const peerId =
      typeof body.peerId === 'string' && body.peerId.trim()
        ? body.peerId.trim().slice(0, 32)
        : `peer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const cleanName =
      typeof body.name === 'string' && body.name.trim()
        ? body.name.trim().slice(0, 24)
        : 'Guest';
    const allowCreate = body.create !== false;

    let room = partyRooms.get(roomId);
    if (room && room.expiresAt <= Date.now()) {
      partyRooms.delete(roomId);
      room = undefined;
    }
    if (!room) {
      const snap = (body.videoSnapshot ?? {}) as {
        videoId?: string;
        videoTitle?: string;
        embedUrl?: string;
        kind?: 'video' | 'iframe';
      };
      if (!allowCreate && !snap.videoId) {
        res.status(404).json({ error: `Room ${roomId} has expired or does not exist.`, expired: true });
        return;
      }
      if (partyRooms.size >= MAX_PARTY_ROOMS) {
        res.status(503).json({ error: 'Watch Party server is at capacity. Please retry shortly.' });
        return;
      }
      const now = Date.now();
      const rawEmbed = typeof snap.embedUrl === 'string' ? snap.embedUrl : '/api/dub/demo-video.mp4';
      const safeEmbed = isSafePartyEmbedUrl(rawEmbed) ? rawEmbed : '/api/dub/demo-video.mp4';
      room = {
        roomId,
        hostPeerId: peerId,
        hostToken: crypto.randomBytes(16).toString('hex'),
        hostControlOnly: true,
        videoId: typeof snap.videoId === 'string' && snap.videoId.trim() ? snap.videoId.trim().slice(0, 80) : 'open-sintel',
        videoTitle: typeof snap.videoTitle === 'string' && snap.videoTitle.trim() ? snap.videoTitle.trim().slice(0, 120) : 'Sintel',
        embedUrl: safeEmbed,
        kind: snap.kind === 'iframe' ? 'iframe' : 'video',
        isPlaying: false,
        currentTime: 0,
        createdAt: now,
        expiresAt: now + PARTY_TTL_MS,
        updatedAt: now,
        members: new Map(),
        messages: [],
      };
      partyRooms.set(roomId, room);
    } else {
      pruneInactiveHttpMembers(room);
    }

    if (!room.members.has(peerId) && room.members.size >= MAX_PARTY_SIZE) {
      res.status(409).json({ error: `Room ${roomId} is full (max ${MAX_PARTY_SIZE} people).` });
      return;
    }

    const existing = room.members.get(peerId);
    const color = existing?.color ?? MEMBER_COLORS[room.members.size % MEMBER_COLORS.length];
    const memberRecord: PartyMemberRecord = {
      peerId,
      name: cleanName,
      color,
      micEnabled: Boolean(body.micEnabled),
      camEnabled: Boolean(body.camEnabled),
      joinedAt: existing?.joinedAt ?? Date.now(),
      lastSeenAt: Date.now(),
      ws: existing?.ws ?? null,
      pendingEvents: existing?.pendingEvents ?? [],
    };
    room.members.set(peerId, memberRecord);
    const isHost = peerId === room.hostPeerId;

    broadcastToRoom(
      room,
      {
        type: 'party:presence',
        hostPeerId: room.hostPeerId,
        hostControlOnly: room.hostControlOnly,
        members: serializeMembers(room),
      },
      peerId
    );

    res.json({
      ok: true,
      roomId: room.roomId,
      peerId,
      isHost,
      hostPeerId: room.hostPeerId,
      hostControlOnly: room.hostControlOnly,
      ...(isHost ? { hostToken: room.hostToken } : {}),
      expiresAt: room.expiresAt,
      videoId: room.videoId,
      videoTitle: room.videoTitle,
      embedUrl: room.embedUrl,
      kind: room.kind,
      isPlaying: room.isPlaying,
      currentTime: getDriftedTime(room),
      members: serializeMembers(room),
      messages: room.messages,
    });
  });

  app.get('/api/party/poll', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const roomId = sanitizeRoomCode(typeof req.query.roomId === 'string' ? req.query.roomId : '');
    const peerId = typeof req.query.peerId === 'string' ? req.query.peerId.trim().slice(0, 32) : '';
    const room = partyRooms.get(roomId);
    if (!room || room.expiresAt <= Date.now()) {
      if (room) partyRooms.delete(roomId);
      res.status(404).json({ error: 'Room expired or not found.', expired: true });
      return;
    }
    pruneInactiveHttpMembers(room);
    const member = peerId ? room.members.get(peerId) : undefined;
    let events: Array<Record<string, unknown>> = [];
    if (member) {
      member.lastSeenAt = Date.now();
      events = member.pendingEvents.splice(0, member.pendingEvents.length);
    }
    res.json({
      ok: true,
      roomId: room.roomId,
      hostPeerId: room.hostPeerId,
      hostControlOnly: room.hostControlOnly,
      expiresAt: room.expiresAt,
      videoId: room.videoId,
      videoTitle: room.videoTitle,
      embedUrl: room.embedUrl,
      kind: room.kind,
      isPlaying: room.isPlaying,
      currentTime: getDriftedTime(room),
      members: serializeMembers(room),
      messages: room.messages,
      events,
    });
  });

  app.post('/api/party/action', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const roomId = sanitizeRoomCode(typeof body.roomId === 'string' ? body.roomId : '');
    const peerId = typeof body.peerId === 'string' ? body.peerId.trim().slice(0, 32) : '';
    const type = typeof body.type === 'string' ? body.type : '';
    if (!checkRateLimit(`party-act:${getClientIp(req)}:${peerId || 'anon'}`, 120, 60_000)) {
      res.status(429).json({ error: 'Too many room actions. Slow down slightly.' });
      return;
    }
    const room = partyRooms.get(roomId);
    if (!room || room.expiresAt <= Date.now()) {
      if (room) partyRooms.delete(roomId);
      res.status(404).json({ error: 'Room closed or expired.', expired: true });
      return;
    }
    const sender = room.members.get(peerId);
    if (!sender) {
      res.status(403).json({ error: 'Not joined to room yet.' });
      return;
    }
    sender.lastSeenAt = Date.now();

    if (type === 'party:host-control') {
      if (!isHostAuthorized(room, peerId, body.hostToken)) {
        res.status(403).json({ error: 'Only the Watch Party host can change room permissions.' });
        return;
      }
      room.hostControlOnly = Boolean(body.hostControlOnly);
      broadcastToRoom(room, {
        type: 'party:presence',
        hostPeerId: room.hostPeerId,
        hostControlOnly: room.hostControlOnly,
        members: serializeMembers(room),
      });
      res.json({ ok: true, hostControlOnly: room.hostControlOnly });
      return;
    }

    if (type === 'video:sync') {
      if (room.hostControlOnly && !isHostAuthorized(room, peerId, body.hostToken)) {
        res.status(403).json({ error: 'Only the Watch Party host can control playback.' });
        return;
      }
      if (typeof body.videoId === 'string' && typeof body.embedUrl === 'string') {
        if (!isSafePartyEmbedUrl(body.embedUrl)) {
          res.status(400).json({ error: 'Unsupported media URL scheme.' });
          return;
        }
        room.videoId = body.videoId.slice(0, 80);
        room.videoTitle = typeof body.videoTitle === 'string' ? body.videoTitle.slice(0, 120) : room.videoTitle;
        room.embedUrl = body.embedUrl;
        room.kind = body.kind === 'iframe' ? 'iframe' : 'video';
      }
      if (typeof body.isPlaying === 'boolean') room.isPlaying = body.isPlaying;
      if (typeof body.currentTime === 'number' && Number.isFinite(body.currentTime)) {
        room.currentTime = Math.max(0, body.currentTime);
      }
      room.updatedAt = Date.now();
      broadcastToRoom(
        room,
        {
          type: 'video:sync',
          byName: sender.name,
          videoId: room.videoId,
          videoTitle: room.videoTitle,
          embedUrl: room.embedUrl,
          kind: room.kind,
          isPlaying: room.isPlaying,
          currentTime: room.currentTime,
        },
        peerId
      );
      res.json({ ok: true });
      return;
    }

    if (type === 'chat:send') {
      const text = typeof body.text === 'string' ? body.text.trim().slice(0, 500) : '';
      const id =
        typeof body.id === 'string' && body.id
          ? body.id
          : `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      if (text && !room.messages.some((m) => m.id === id)) {
        const chatMsg: PartyChatMessage = {
          id,
          peerId,
          senderName: sender.name,
          senderColor: sender.color,
          text,
          createdAt: Date.now(),
        };
        room.messages.push(chatMsg);
        if (room.messages.length > 80) room.messages.splice(0, room.messages.length - 80);
        broadcastToRoom(room, { type: 'chat:message', message: chatMsg });
      }
      res.json({ ok: true });
      return;
    }

    if (type === 'voice:state' || type === 'media:state') {
      if (typeof body.micEnabled === 'boolean') sender.micEnabled = body.micEnabled;
      if (typeof body.camEnabled === 'boolean') sender.camEnabled = body.camEnabled;
      broadcastToRoom(room, { type: 'party:presence', members: serializeMembers(room) });
      res.json({ ok: true });
      return;
    }

    if (type === 'rtc:signal') {
      const targetPeerId = typeof body.targetPeerId === 'string' ? body.targetPeerId : '';
      const target = room.members.get(targetPeerId);
      if (target) {
        deliverToMember(target, {
          type: 'rtc:signal',
          fromPeerId: peerId,
          signalType: body.signalType,
          payload: body.payload,
        });
      }
      res.json({ ok: true });
      return;
    }

    if (type === 'party:leave') {
      room.members.delete(peerId);
      if (room.members.size === 0) {
        partyRooms.delete(room.roomId);
      } else {
        broadcastToRoom(room, { type: 'party:presence', members: serializeMembers(room) });
      }
      res.json({ ok: true });
      return;
    }

    res.json({ ok: true });
  });

  // HTTP Fallback & 6-Digit Connect Code Endpoints for Social Chat & WhatsApp Calling
  function handleSocialAuthProfile(msg: Record<string, unknown>): {
    profile: SocialProfileRecord;
    myThreads: Record<string, DirectMessageRecord[]>;
  } {
    const uid =
      sanitizeUserId(msg.userId) ||
      `usr-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
    const displayName =
      typeof msg.displayName === 'string' && msg.displayName.trim()
        ? msg.displayName.trim().slice(0, 28)
        : 'OpenFrame User';
    const rawHandle =
      typeof msg.handle === 'string' && msg.handle.trim()
        ? msg.handle.trim().slice(0, 28)
        : `@${displayName.toLowerCase().replace(/[^a-z0-9]+/g, '') || uid.slice(0, 8)}`;
    const avatarColor =
      typeof msg.avatarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(msg.avatarColor)
        ? msg.avatarColor
        : MEMBER_COLORS[socialUsers.size % MEMBER_COLORS.length];
    const connectCode = deriveConnectCodeForUser(uid, msg.connectCode);
    const profile: SocialProfileRecord = {
      userId: uid,
      connectCode,
      displayName,
      handle: rawHandle.startsWith('@') ? rawHandle : `@${rawHandle}`,
      avatarColor,
      online: true,
      lastSeenAt: Date.now(),
    };
    socialUsers.set(uid, profile);
    socialCodeToUserId.set(connectCode, uid);

    const myThreads: Record<string, DirectMessageRecord[]> = {};
    for (const [tKey, list] of dmThreads.entries()) {
      const [a, b] = tKey.split('::');
      if (a === uid || b === uid) {
        const partnerId = a === uid ? b : a;
        myThreads[partnerId] = list.slice(-80);
      }
    }
    return { profile, myThreads };
  }

  app.post('/api/social/auth', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { profile, myThreads } = handleSocialAuthProfile(body);
    broadcastSocial({ type: 'social:users', users: serializeSocialUsers() });
    const queued = socialHttpQueueByUserId.get(profile.userId);
    const events = queued ? queued.splice(0, queued.length) : [];
    res.json({
      ok: true,
      me: {
        ...profile,
        followersCount: countFollowers(profile.userId),
        followingCount: getFollowingList(profile.userId).length,
      },
      users: serializeSocialUsers(),
      followingIds: getFollowingList(profile.userId),
      threads: myThreads,
      catalogRevision: sharedState.catalogRevision,
      appRelease: sharedState.appRelease,
      adConfig: sharedState.adConfig,
      domainConfig: sharedState.domainConfig,
      events,
    });
  });

  app.get('/api/social/poll', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const uid = sanitizeUserId(req.query.userId);
    if (!uid) {
      res.status(400).json({ error: 'userId required' });
      return;
    }
    const me = socialUsers.get(uid);
    if (me) {
      me.online = true;
      me.lastSeenAt = Date.now();
    }
    const queued = socialHttpQueueByUserId.get(uid);
    const events = queued ? queued.splice(0, queued.length) : [];
    res.json({
      ok: true,
      users: serializeSocialUsers(),
      events,
    });
  });

  app.get('/api/social/by-code', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const code = typeof req.query.code === 'string' ? req.query.code.replace(/\D/g, '').slice(0, 6) : '';
    if (code.length !== 6) {
      res.status(400).json({ error: 'Enter a valid 6-digit Connect Code.' });
      return;
    }
    const uid = socialCodeToUserId.get(code);
    const profile = uid ? socialUsers.get(uid) : undefined;
    if (!profile) {
      res.status(404).json({ error: `No active user found with code ${code}. Ask them to open CinePulse.` });
      return;
    }
    res.json({
      ok: true,
      user: {
        userId: profile.userId,
        connectCode: profile.connectCode,
        displayName: profile.displayName,
        handle: profile.handle,
        avatarColor: profile.avatarColor,
        online: isUserActiveOnline(profile),
        lastSeenAt: profile.lastSeenAt,
        followersCount: countFollowers(profile.userId),
        followingCount: (socialFollows.get(profile.userId) ?? new Set()).size,
      },
    });
  });

  app.post('/api/social/action', (req: Request, res: Response) => {
    const msg = (req.body ?? {}) as Record<string, unknown>;
    const myUserId = sanitizeUserId(msg.userId);
    const me = myUserId ? socialUsers.get(myUserId) : undefined;
    if (!me) {
      res.status(401).json({ error: 'User session not registered yet.' });
      return;
    }
    me.online = true;
    me.lastSeenAt = Date.now();
    const type = typeof msg.type === 'string' ? msg.type : '';

    if (type === 'social:follow') {
      const targetUserId = sanitizeUserId(msg.targetUserId);
      if (targetUserId && targetUserId !== myUserId) {
        let set = socialFollows.get(myUserId);
        if (!set) {
          set = new Set();
          socialFollows.set(myUserId, set);
        }
        const nowFollowing = !set.has(targetUserId);
        if (nowFollowing) set.add(targetUserId);
        else set.delete(targetUserId);
        sendToUser(myUserId, {
          type: 'social:follow_update',
          followerId: myUserId,
          targetUserId,
          following: nowFollowing,
          followingIds: Array.from(set),
          targetFollowersCount: countFollowers(targetUserId),
        });
        sendToUser(targetUserId, {
          type: 'social:follow_update',
          followerId: myUserId,
          targetUserId,
          following: nowFollowing,
          targetFollowersCount: countFollowers(targetUserId),
        });
        broadcastSocial({ type: 'social:users', users: serializeSocialUsers() });
      }
      res.json({ ok: true });
      return;
    }

    if (type === 'dm:send') {
      const toUserId = sanitizeUserId(msg.toUserId);
      const text = typeof msg.text === 'string' ? msg.text.trim().slice(0, 800) : '';
      const id =
        typeof msg.id === 'string' && msg.id.trim()
          ? msg.id.trim().slice(0, 64)
          : `dm-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
      if (toUserId && toUserId !== myUserId && text) {
        const tKey = getDmThreadKey(myUserId, toUserId);
        let thread = dmThreads.get(tKey);
        if (!thread) {
          thread = [];
          dmThreads.set(tKey, thread);
        }
        if (!thread.some((m) => m.id === id)) {
          const dmMsg: DirectMessageRecord = {
            id,
            threadKey: tKey,
            fromUserId: myUserId,
            toUserId,
            text,
            createdAt: Date.now(),
          };
          thread.push(dmMsg);
          if (thread.length > 120) thread.splice(0, thread.length - 120);
          sendToUser(myUserId, { type: 'dm:message', partnerId: toUserId, message: dmMsg });
          sendToUser(toUserId, { type: 'dm:message', partnerId: myUserId, message: dmMsg });
        }
      }
      res.json({ ok: true });
      return;
    }

    if (type === 'call:ring') {
      const toUserId = sanitizeUserId(msg.toUserId);
      const callId =
        typeof msg.callId === 'string' && msg.callId.trim()
          ? msg.callId.trim().slice(0, 64)
          : `call-${Date.now().toString(36)}`;
      const mode = msg.mode === 'video' ? 'video' : 'audio';
      const targetProfile = toUserId ? socialUsers.get(toUserId) : undefined;
      if (!targetProfile || !isUserActiveOnline(targetProfile)) {
        res.json({
          ok: false,
          unavailable: true,
          reason: 'Friend is offline right now — ask them to open CinePulse or send a 6-digit Watch Party code!',
        });
        return;
      }
      sendToUser(toUserId, {
        type: 'call:incoming',
        callId,
        mode,
        fromUser: {
          userId: me.userId,
          connectCode: me.connectCode,
          displayName: me.displayName,
          handle: me.handle,
          avatarColor: me.avatarColor,
        },
      });
      res.json({ ok: true });
      return;
    }

    if (type === 'call:accept' || type === 'call:decline' || type === 'call:hangup') {
      const toUserId = sanitizeUserId(msg.toUserId);
      const callId = typeof msg.callId === 'string' ? msg.callId.slice(0, 64) : '';
      const mappedType =
        type === 'call:accept'
          ? 'call:accepted'
          : type === 'call:decline'
          ? 'call:declined'
          : 'call:ended';
      if (toUserId && callId) {
        sendToUser(toUserId, { type: mappedType, callId, fromUserId: myUserId });
      }
      res.json({ ok: true });
      return;
    }

    if (type === 'call:signal') {
      const toUserId = sanitizeUserId(msg.toUserId);
      const callId = typeof msg.callId === 'string' ? msg.callId.slice(0, 64) : '';
      if (toUserId && callId) {
        sendToUser(toUserId, {
          type: 'call:signal',
          callId,
          fromUserId: myUserId,
          signalType: msg.signalType,
          payload: msg.payload,
        });
      }
      res.json({ ok: true });
      return;
    }

    res.json({ ok: true });
  });

  server.on('upgrade', (request, socket, head) => {
    const reqUrl = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    if (reqUrl.pathname === '/ws/live-dub') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } else if (reqUrl.pathname === '/ws/watch-party') {
      partyWss.handleUpgrade(request, socket, head, (ws) => {
        partyWss.emit('connection', ws, request);
      });
    } else if (reqUrl.pathname === '/ws/social') {
      socialWss.handleUpgrade(request, socket, head, (ws) => {
        socialWss.emit('connection', ws, request);
      });
    }
  });

  const partyHeartbeat = setInterval(() => {
    for (const client of partyWss.clients) {
      const flagged = client as WebSocket & { isAlive?: boolean };
      if (flagged.isAlive === false) {
        flagged.terminate();
        continue;
      }
      flagged.isAlive = false;
      try {
        flagged.ping();
      } catch {
        // Ignore ping errors
      }
    }
  }, 25_000);
  partyWss.on('close', () => clearInterval(partyHeartbeat));

  partyWss.on('connection', (ws: WebSocket) => {
    const aliveWs = ws as WebSocket & { isAlive?: boolean };
    aliveWs.isAlive = true;
    ws.on('pong', () => {
      aliveWs.isAlive = true;
    });

    let joinedRoom: PartyRoomState | null = null;
    let myPeerId = '';

    ws.on('message', (raw) => {
      aliveWs.isAlive = true;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = typeof msg.type === 'string' ? msg.type : '';
      if (type === 'ping') {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
        return;
      }

      if (type === 'party:join') {
        cleanupExpiredPartyRooms();
        const roomId = sanitizeRoomCode(typeof msg.roomId === 'string' ? msg.roomId : 'PARTY1');
        const requestedPeerId =
          typeof msg.peerId === 'string' && msg.peerId.trim()
            ? msg.peerId.trim().slice(0, 32)
            : `peer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const rawName = typeof msg.name === 'string' ? msg.name.trim().slice(0, 24) : '';
        const cleanName = rawName || 'Guest';
        const allowCreate = msg.create !== false;

        let room = partyRooms.get(roomId);
        if (room && room.expiresAt <= Date.now()) {
          partyRooms.delete(roomId);
          room = undefined;
        }
        if (!room) {
          const snap = (msg.videoSnapshot ?? {}) as {
            videoId?: string;
            videoTitle?: string;
            embedUrl?: string;
            kind?: 'video' | 'iframe';
          };
          if (!allowCreate && !snap.videoId) {
            ws.send(
              JSON.stringify({
                type: 'party:error',
                expired: true,
                error: `Room ${roomId} has expired or does not exist.`,
              })
            );
            return;
          }
          if (partyRooms.size >= MAX_PARTY_ROOMS) {
            ws.send(
              JSON.stringify({
                type: 'party:error',
                error: 'Watch Party server is at capacity. Please retry shortly.',
              })
            );
            return;
          }
          const now = Date.now();
          const rawEmbed = typeof snap.embedUrl === 'string' ? snap.embedUrl : '/api/dub/demo-video.mp4';
          const safeEmbed = isSafePartyEmbedUrl(rawEmbed) ? rawEmbed : '/api/dub/demo-video.mp4';
          room = {
            roomId,
            hostPeerId: requestedPeerId,
            hostToken: crypto.randomBytes(16).toString('hex'),
            hostControlOnly: true,
            videoId: typeof snap.videoId === 'string' && snap.videoId.trim() ? snap.videoId.trim().slice(0, 80) : 'open-sintel',
            videoTitle: typeof snap.videoTitle === 'string' && snap.videoTitle.trim() ? snap.videoTitle.trim().slice(0, 120) : 'Sintel',
            embedUrl: safeEmbed,
            kind: snap.kind === 'iframe' ? 'iframe' : 'video',
            isPlaying: false,
            currentTime: 0,
            createdAt: now,
            expiresAt: now + PARTY_TTL_MS,
            updatedAt: now,
            members: new Map(),
            messages: [],
          };
          partyRooms.set(roomId, room);
        }

        if (!room.members.has(requestedPeerId) && room.members.size >= MAX_PARTY_SIZE) {
          ws.send(
            JSON.stringify({
              type: 'party:error',
              error: `Room ${roomId} is full (max ${MAX_PARTY_SIZE} people).`,
            })
          );
          return;
        }

        // Clean up previous room if switching rooms
        if (joinedRoom && joinedRoom.roomId !== roomId && myPeerId) {
          joinedRoom.members.delete(myPeerId);
          promoteNextHostIfNeeded(joinedRoom);
          broadcastToRoom(joinedRoom, {
            type: 'party:presence',
            hostPeerId: joinedRoom.hostPeerId,
            hostControlOnly: joinedRoom.hostControlOnly,
            members: serializeMembers(joinedRoom),
          });
        }

        myPeerId = requestedPeerId;
        joinedRoom = room;
        const existingMember = room.members.get(myPeerId);
        const color =
          existingMember?.color ?? MEMBER_COLORS[room.members.size % MEMBER_COLORS.length];
        const memberRecord: PartyMemberRecord = {
          peerId: myPeerId,
          name: cleanName,
          color,
          micEnabled: Boolean(msg.micEnabled),
          camEnabled: Boolean(msg.camEnabled),
          joinedAt: existingMember?.joinedAt ?? Date.now(),
          lastSeenAt: Date.now(),
          ws,
          pendingEvents: existingMember?.pendingEvents ?? [],
        };
        room.members.set(myPeerId, memberRecord);
        const isHost = myPeerId === room.hostPeerId;

        // Send authoritative full state to joining/reconnecting peer
        ws.send(
          JSON.stringify({
            type: 'party:state',
            roomId: room.roomId,
            peerId: myPeerId,
            isHost,
            hostPeerId: room.hostPeerId,
            hostControlOnly: room.hostControlOnly,
            ...(isHost ? { hostToken: room.hostToken } : {}),
            expiresAt: room.expiresAt,
            videoId: room.videoId,
            videoTitle: room.videoTitle,
            embedUrl: room.embedUrl,
            kind: room.kind,
            isPlaying: room.isPlaying,
            currentTime: getDriftedTime(room),
            members: serializeMembers(room),
            messages: room.messages,
          })
        );

        broadcastToRoom(
          room,
          {
            type: 'party:presence',
            hostPeerId: room.hostPeerId,
            hostControlOnly: room.hostControlOnly,
            members: serializeMembers(room),
          },
          myPeerId
        );
        return;
      }

      if (!joinedRoom || !myPeerId) return;
      const room = joinedRoom;
      const sender = room.members.get(myPeerId);
      if (!sender) return;

      if (type === 'party:host-control') {
        if (!isHostAuthorized(room, myPeerId, msg.hostToken)) {
          ws.send(
            JSON.stringify({
              type: 'party:error',
              error: 'Only the Watch Party host can change room permissions.',
            })
          );
          return;
        }
        room.hostControlOnly = Boolean(msg.hostControlOnly);
        broadcastToRoom(room, {
          type: 'party:presence',
          hostPeerId: room.hostPeerId,
          hostControlOnly: room.hostControlOnly,
          members: serializeMembers(room),
        });
        return;
      }

      if (type === 'video:sync') {
        if (room.hostControlOnly && !isHostAuthorized(room, myPeerId, msg.hostToken)) {
          ws.send(
            JSON.stringify({
              type: 'party:error',
              error: 'Only the Watch Party host can control playback.',
            })
          );
          return;
        }
        if (typeof msg.videoId === 'string' && typeof msg.embedUrl === 'string') {
          if (!isSafePartyEmbedUrl(msg.embedUrl)) {
            ws.send(JSON.stringify({ type: 'party:error', error: 'Unsupported media URL scheme.' }));
            return;
          }
          room.videoId = msg.videoId.slice(0, 80);
          room.videoTitle =
            typeof msg.videoTitle === 'string' ? msg.videoTitle.slice(0, 120) : room.videoTitle;
          room.embedUrl = msg.embedUrl;
          room.kind = msg.kind === 'iframe' ? 'iframe' : 'video';
        }
        if (typeof msg.isPlaying === 'boolean') {
          room.isPlaying = msg.isPlaying;
        }
        if (typeof msg.currentTime === 'number' && Number.isFinite(msg.currentTime)) {
          room.currentTime = Math.max(0, msg.currentTime);
        }
        room.updatedAt = Date.now();

        broadcastToRoom(
          room,
          {
            type: 'video:sync',
            byName: sender.name,
            videoId: room.videoId,
            videoTitle: room.videoTitle,
            embedUrl: room.embedUrl,
            kind: room.kind,
            isPlaying: room.isPlaying,
            currentTime: room.currentTime,
          },
          myPeerId
        );
        return;
      }

      if (type === 'chat:send') {
        const text = typeof msg.text === 'string' ? msg.text.trim().slice(0, 500) : '';
        const id =
          typeof msg.id === 'string' && msg.id
            ? msg.id
            : `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        if (!text) return;
        if (room.messages.some((m) => m.id === id)) return;

        const chatMsg: PartyChatMessage = {
          id,
          peerId: myPeerId,
          senderName: sender.name,
          senderColor: sender.color,
          text,
          createdAt: Date.now(),
        };
        room.messages.push(chatMsg);
        if (room.messages.length > 80) {
          room.messages.splice(0, room.messages.length - 80);
        }

        broadcastToRoom(room, {
          type: 'chat:message',
          message: chatMsg,
        });
        return;
      }

      if (type === 'chat:typing') {
        broadcastToRoom(
          room,
          {
            type: 'chat:typing',
            peerId: myPeerId,
            name: sender.name,
            isTyping: Boolean(msg.isTyping),
          },
          myPeerId
        );
        return;
      }

      if (type === 'voice:state' || type === 'media:state') {
        if (typeof msg.micEnabled === 'boolean') sender.micEnabled = msg.micEnabled;
        if (typeof msg.camEnabled === 'boolean') sender.camEnabled = msg.camEnabled;
        broadcastToRoom(room, {
          type: 'party:presence',
          members: serializeMembers(room),
        });
        return;
      }

      if (type === 'rtc:signal') {
        const targetPeerId = typeof msg.targetPeerId === 'string' ? msg.targetPeerId : '';
        const target = room.members.get(targetPeerId);
        if (target) {
          deliverToMember(target, {
            type: 'rtc:signal',
            fromPeerId: myPeerId,
            signalType: msg.signalType,
            payload: msg.payload,
          });
        }
      }
    });

    ws.on('close', () => {
      if (!joinedRoom || !myPeerId) return;
      const member = joinedRoom.members.get(myPeerId);
      if (member && member.ws !== ws) return;
      joinedRoom.members.delete(myPeerId);
      if (joinedRoom.members.size === 0) {
        partyRooms.delete(joinedRoom.roomId);
      } else {
        promoteNextHostIfNeeded(joinedRoom);
        broadcastToRoom(joinedRoom, {
          type: 'party:presence',
          hostPeerId: joinedRoom.hostPeerId,
          hostControlOnly: joinedRoom.hostControlOnly,
          members: serializeMembers(joinedRoom),
        });
      }
    });
  });

  wss.on('connection', async (clientWs: WebSocket, req) => {
    if (!process.env.GEMINI_API_KEY) {
      clientWs.send(
        JSON.stringify({
          error: 'GEMINI_API_KEY is not configured in Settings > Secrets.',
        })
      );
      clientWs.close();
      return;
    }

    const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const langParam = reqUrl.searchParams.get('lang') ?? 'hi';
    const voiceParam = reqUrl.searchParams.get('voice') ?? 'mirror';
    const targetLanguageCode = LANGUAGE_LABELS[langParam] ? langParam : 'hi';
    const usePresetVoice = voiceParam !== 'mirror' && ALLOWED_VOICES.has(voiceParam);

    let session: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let isClosed = false;

    try {
      session = await liveAi.live.connect({
        model: 'gemini-4-live-translate',
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          translationConfig: {
            targetLanguageCode,
            echoTargetLanguage: false,
          },
          ...(usePresetVoice
            ? {
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName: voiceParam },
                  },
                },
              }
            : {}),
        },
        callbacks: {
          onopen: () => {
            if (!isClosed && clientWs.readyState === clientWs.OPEN) {
              clientWs.send(JSON.stringify({ ready: true }));
            }
          },
          onmessage: (message: LiveServerMessage) => {
            if (isClosed || clientWs.readyState !== clientWs.OPEN) return;
            const content = message.serverContent;
            if (content?.inputTranscription?.text) {
              clientWs.send(
                JSON.stringify({ inputTranscript: content.inputTranscription.text })
              );
            }
            if (content?.outputTranscription?.text) {
              clientWs.send(
                JSON.stringify({ outputTranscript: content.outputTranscription.text })
              );
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                clientWs.send(JSON.stringify({ audio: part.inlineData.data }));
              }
            }
          },
          onerror: (err) => {
            if (!isClosed && clientWs.readyState === clientWs.OPEN) {
              clientWs.send(
                JSON.stringify({
                  error: err?.message || 'Gemini Live translation connection error.',
                })
              );
            }
          },
          onclose: () => {
            if (!isClosed && clientWs.readyState === clientWs.OPEN) {
              clientWs.send(JSON.stringify({ closed: true }));
              clientWs.close();
            }
          },
        },
      });
    } catch (err) {
      if (clientWs.readyState === clientWs.OPEN) {
        clientWs.send(JSON.stringify({ error: getErrorMessage(err) }));
        clientWs.close();
      }
      return;
    }

    clientWs.on('message', (raw) => {
      if (!session || isClosed) return;
      try {
        const msg = JSON.parse(raw.toString()) as { audio?: string };
        if (typeof msg.audio === 'string' && msg.audio.length > 0) {
          session.sendRealtimeInput({
            audio: { data: msg.audio, mimeType: 'audio/pcm;rate=16000' },
          });
        }
      } catch {
        // Ignore malformed client audio frame
      }
    });

    clientWs.on('close', () => {
      isClosed = true;
      try {
        session?.close();
      } catch {
        // Ignore cleanup errors
      }
    });
  });

  // Real-Time Social WebSocket (/ws/social): Follow, Reels Likes/Comments, Direct SMS & WhatsApp-Style Calling
  const socialHeartbeat = setInterval(() => {
    for (const client of socialWss.clients) {
      const flagged = client as WebSocket & { isAlive?: boolean };
      if (flagged.isAlive === false) {
        flagged.terminate();
        continue;
      }
      flagged.isAlive = false;
      try {
        flagged.ping();
      } catch {
        // Ignore ping errors
      }
    }
  }, 25_000);
  socialWss.on('close', () => clearInterval(socialHeartbeat));

  socialWss.on('connection', (ws: WebSocket) => {
    const aliveWs = ws as WebSocket & { isAlive?: boolean };
    aliveWs.isAlive = true;
    ws.on('pong', () => {
      aliveWs.isAlive = true;
    });

    let myUserId = '';

    ws.on('message', (raw) => {
      aliveWs.isAlive = true;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = typeof msg.type === 'string' ? msg.type : '';
      if (type === 'ping') {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
        return;
      }

      if (type === 'social:auth') {
        if (myUserId && typeof msg.userId === 'string' && myUserId !== msg.userId) {
          socialSocketsByUserId.get(myUserId)?.delete(ws);
        }
        const { profile, myThreads } = handleSocialAuthProfile(msg);
        myUserId = profile.userId;

        let userSockets = socialSocketsByUserId.get(myUserId);
        if (!userSockets) {
          userSockets = new Set();
          socialSocketsByUserId.set(myUserId, userSockets);
        }
        userSockets.add(ws);

        ws.send(
          JSON.stringify({
            type: 'social:init',
            me: {
              ...profile,
              followersCount: countFollowers(myUserId),
              followingCount: getFollowingList(myUserId).length,
            },
            users: serializeSocialUsers(),
            followingIds: getFollowingList(myUserId),
            threads: myThreads,
            catalogRevision: sharedState.catalogRevision,
            sharedCatalogCount: sharedState.sharedCatalog.length,
            appRelease: sharedState.appRelease,
            adConfig: sharedState.adConfig,
            domainConfig: sharedState.domainConfig,
          })
        );

        broadcastSocial({
          type: 'social:users',
          users: serializeSocialUsers(),
        });
        return;
      }

      if (!myUserId) return;
      const me = socialUsers.get(myUserId);
      if (!me) return;
      me.lastSeenAt = Date.now();

      if (type === 'social:follow') {
        const targetUserId = sanitizeUserId(msg.targetUserId);
        if (!targetUserId || targetUserId === myUserId) return;

        let set = socialFollows.get(myUserId);
        if (!set) {
          set = new Set();
          socialFollows.set(myUserId, set);
        }
        let nowFollowing = false;
        if (set.has(targetUserId)) {
          set.delete(targetUserId);
          nowFollowing = false;
        } else {
          set.add(targetUserId);
          nowFollowing = true;
        }

        sendToUser(myUserId, {
          type: 'social:follow_update',
          followerId: myUserId,
          targetUserId,
          following: nowFollowing,
          followingIds: Array.from(set),
          targetFollowersCount: countFollowers(targetUserId),
        });
        sendToUser(targetUserId, {
          type: 'social:follow_update',
          followerId: myUserId,
          targetUserId,
          following: nowFollowing,
          targetFollowersCount: countFollowers(targetUserId),
        });
        broadcastSocial({
          type: 'social:users',
          users: serializeSocialUsers(),
        });
        return;
      }

      if (type === 'reel:like') {
        const reelId = typeof msg.reelId === 'string' ? msg.reelId.trim().slice(0, 80) : '';
        if (!reelId) return;
        let set = reelLikes.get(reelId);
        if (!set) {
          set = new Set();
          reelLikes.set(reelId, set);
        }
        let liked = false;
        if (set.has(myUserId)) {
          set.delete(myUserId);
          liked = false;
        } else {
          set.add(myUserId);
          liked = true;
        }
        broadcastSocial({
          type: 'reel:like_update',
          reelId,
          userId: myUserId,
          liked,
          likesCount: set.size,
        });
        return;
      }

      if (type === 'reel:comment') {
        const reelId = typeof msg.reelId === 'string' ? msg.reelId.trim().slice(0, 80) : '';
        const text = typeof msg.text === 'string' ? msg.text.trim().slice(0, 300) : '';
        const id =
          typeof msg.id === 'string' && msg.id.trim()
            ? msg.id.trim().slice(0, 64)
            : `cmt-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
        if (!reelId || !text) return;

        let list = reelComments.get(reelId);
        if (!list) {
          list = [];
          reelComments.set(reelId, list);
        }
        if (list.some((c) => c.id === id)) return;

        const comment: SocialCommentRecord = {
          id,
          reelId,
          userId: myUserId,
          authorName: me.displayName,
          authorHandle: me.handle,
          avatarColor: me.avatarColor,
          text,
          createdAt: Date.now(),
        };
        list.push(comment);
        if (list.length > 60) list.splice(0, list.length - 60);

        broadcastSocial({
          type: 'reel:comment_added',
          reelId,
          comment,
          commentsCount: list.length,
        });
        return;
      }

      if (type === 'dm:send') {
        const toUserId = sanitizeUserId(msg.toUserId);
        const text = typeof msg.text === 'string' ? msg.text.trim().slice(0, 800) : '';
        const id =
          typeof msg.id === 'string' && msg.id.trim()
            ? msg.id.trim().slice(0, 64)
            : `dm-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
        const rawShare = msg.reelShare as
          | { id?: unknown; title?: unknown; posterUrl?: unknown }
          | undefined;
        const reelShare =
          rawShare && typeof rawShare.id === 'string' && typeof rawShare.title === 'string'
            ? {
                id: rawShare.id.slice(0, 80),
                title: rawShare.title.slice(0, 120),
                posterUrl:
                  typeof rawShare.posterUrl === 'string' && /^https?:\/\//i.test(rawShare.posterUrl)
                    ? rawShare.posterUrl.slice(0, 400)
                    : undefined,
              }
            : undefined;

        if (!toUserId || toUserId === myUserId || (!text && !reelShare)) return;

        const tKey = getDmThreadKey(myUserId, toUserId);
        let thread = dmThreads.get(tKey);
        if (!thread) {
          thread = [];
          dmThreads.set(tKey, thread);
        }
        if (thread.some((m) => m.id === id)) return;

        const dmMsg: DirectMessageRecord = {
          id,
          threadKey: tKey,
          fromUserId: myUserId,
          toUserId,
          text: text || `Shared a reel: ${reelShare?.title}`,
          createdAt: Date.now(),
          reelShare,
        };
        thread.push(dmMsg);
        if (thread.length > 120) thread.splice(0, thread.length - 120);

        sendToUser(myUserId, { type: 'dm:message', partnerId: toUserId, message: dmMsg });
        sendToUser(toUserId, { type: 'dm:message', partnerId: myUserId, message: dmMsg });
        return;
      }

      if (type === 'dm:typing') {
        const toUserId = sanitizeUserId(msg.toUserId);
        if (!toUserId || toUserId === myUserId) return;
        sendToUser(toUserId, {
          type: 'dm:typing',
          fromUserId: myUserId,
          isTyping: Boolean(msg.isTyping),
        });
        return;
      }

      if (type === 'call:ring') {
        const toUserId = sanitizeUserId(msg.toUserId);
        const callId =
          typeof msg.callId === 'string' && msg.callId.trim()
            ? msg.callId.trim().slice(0, 64)
            : `call-${Date.now().toString(36)}`;
        const mode = msg.mode === 'video' ? 'video' : 'audio';
        if (!toUserId || toUserId === myUserId) return;

        const targetProfile = socialUsers.get(toUserId);
        if (!targetProfile || !isUserActiveOnline(targetProfile)) {
          ws.send(
            JSON.stringify({
              type: 'call:unavailable',
              callId,
              toUserId,
              reason: 'Friend is offline right now — ask them to open CinePulse or send a 6-digit Watch Party code!',
            })
          );
          return;
        }

        sendToUser(toUserId, {
          type: 'call:incoming',
          callId,
          mode,
          fromUser: {
            userId: me.userId,
            connectCode: me.connectCode,
            displayName: me.displayName,
            handle: me.handle,
            avatarColor: me.avatarColor,
          },
        });
        return;
      }

      if (type === 'call:accept') {
        const toUserId = sanitizeUserId(msg.toUserId);
        const callId = typeof msg.callId === 'string' ? msg.callId.slice(0, 64) : '';
        if (!toUserId || !callId) return;
        sendToUser(toUserId, {
          type: 'call:accepted',
          callId,
          fromUserId: myUserId,
        });
        return;
      }

      if (type === 'call:decline') {
        const toUserId = sanitizeUserId(msg.toUserId);
        const callId = typeof msg.callId === 'string' ? msg.callId.slice(0, 64) : '';
        if (!toUserId || !callId) return;
        sendToUser(toUserId, {
          type: 'call:declined',
          callId,
          fromUserId: myUserId,
        });
        return;
      }

      if (type === 'call:hangup') {
        const toUserId = sanitizeUserId(msg.toUserId);
        const callId = typeof msg.callId === 'string' ? msg.callId.slice(0, 64) : '';
        if (!toUserId || !callId) return;
        sendToUser(toUserId, {
          type: 'call:ended',
          callId,
          fromUserId: myUserId,
        });
        return;
      }

      if (type === 'call:signal') {
        const toUserId = sanitizeUserId(msg.toUserId);
        const callId = typeof msg.callId === 'string' ? msg.callId.slice(0, 64) : '';
        if (!toUserId || !callId) return;
        sendToUser(toUserId, {
          type: 'call:signal',
          callId,
          fromUserId: myUserId,
          signalType: msg.signalType,
          payload: msg.payload,
        });
      }
    });

    ws.on('close', () => {
      if (!myUserId) return;
      const set = socialSocketsByUserId.get(myUserId);
      if (set) {
        set.delete(ws);
        if (set.size === 0) {
          socialSocketsByUserId.delete(myUserId);
          const profile = socialUsers.get(myUserId);
          if (profile) {
            profile.online = false;
            profile.lastSeenAt = Date.now();
          }
          broadcastSocial({
            type: 'social:users',
            users: serializeSocialUsers(),
          });
        }
      }
    });
  });

  let triggerBrainScanFn: ((initialBoot?: boolean) => Promise<void>) | null = null;

  app.get('/api/brain/status', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const hostStats = Array.from(streamBrainHostStats.entries())
      .map(([host, st]) => ({ host, ...st }))
      .sort((a, b) => a.avgLatencyMs - b.avgLatencyMs)
      .slice(0, 20);
    res.json({
      ok: true,
      ...brainState,
      warmResolveCacheSize: sameMovieResolveCache.size,
      catalogSize: sharedState.sharedCatalog.length,
      hostStats,
    });
  });

  let lastBrainManualRefreshAt = 0;
  app.post('/api/brain/refresh', (_req: Request, res: Response) => {
    const now = Date.now();
    if (now - lastBrainManualRefreshAt < 30_000) {
      res.status(429).json({ ok: false, error: 'Refresh already ran recently; try again in a few seconds.' });
      return;
    }
    lastBrainManualRefreshAt = now;
    filmyFlyMasterCache = null;
    ottShelvesCache.clear();
    void runAutoMovieIngestCycle(true).catch(() => {});
    if (triggerBrainScanFn) void triggerBrainScanFn(true).catch(() => {});
    brainState.lastTrendingSyncAt = now;
    res.json({ ok: true, started: true, catalogSize: sharedState.sharedCatalog.length });
  });

  // Fast, honest mirror health probe with capped cache & frame-header inspection
  type MirrorProbePayload = {
    ok: boolean;
    dead: boolean;
    status: number;
    statusLabel: 'available' | 'slow' | 'unavailable' | 'unsupported' | 'auth_required';
    latencyMs: number;
    embeddable?: boolean;
    contentType?: string;
    reason?: string;
  };
  const MAX_MIRROR_PROBE_CACHE = 500;
  const mirrorProbeCache = new Map<string, { expiresAt: number; payload: MirrorProbePayload }>();
  const DEAD_MIRROR_BODY_RE =
    /(media not found|this title isn['’]?t available|movie not found|video not found|file not found|no video found|content not available|content has been removed|has been deleted|not available yet|error\s*404|404\s*not\s*found|page not found)/i;

  app.get('/api/stream/probe-mirror', async (req: Request, res: Response) => {
    if (!checkRateLimit(`probe:${getClientIp(req)}`, 80, 60_000)) {
      res.status(429).json({ error: 'Probe rate limit exceeded.' });
      return;
    }
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      res.status(400).json({
        ok: false,
        dead: true,
        status: 0,
        statusLabel: 'unsupported',
        latencyMs: 0,
        reason: 'invalid_url',
      });
      return;
    }
    const now = Date.now();
    const cached = mirrorProbeCache.get(rawUrl);
    if (cached && cached.expiresAt > now) {
      res.json({ ...cached.payload, cached: true });
      return;
    }
    const startedAt = Date.now();
    try {
      const target = await assertSafeExternalUrl(rawUrl);
      const probeRes = await safeExternalFetch(
        target.toString(),
        {
          headers: {
            'User-Agent': DM_UA,
            Accept: 'text/html,application/xhtml+xml,application/vnd.apple.mpegurl,*/*',
          },
          signal: AbortSignal.timeout(3500),
        },
        3
      );
      const latencyMs = Date.now() - startedAt;
      const ct = (probeRes.headers.get('content-type') || '').toLowerCase();
      const xfo = (probeRes.headers.get('x-frame-options') || '').toLowerCase();
      const csp = (probeRes.headers.get('content-security-policy') || '').toLowerCase();

      let statusLabel: MirrorProbePayload['statusLabel'] = 'available';
      let dead = false;
      let embeddable = true;
      let reason: string | undefined;

      if (probeRes.status === 401 || probeRes.status === 403) {
        statusLabel = 'auth_required';
        reason = `HTTP ${probeRes.status} (authorization required)`;
      } else if (probeRes.status === 404 || probeRes.status === 410 || probeRes.status >= 500) {
        statusLabel = 'unavailable';
        dead = true;
        reason = `HTTP ${probeRes.status}`;
      } else if (ct.includes('text/html')) {
        if (xfo.includes('deny') || xfo.includes('sameorigin')) {
          statusLabel = 'unsupported';
          embeddable = false;
          dead = true;
          reason = 'Embedding blocked by provider (X-Frame-Options)';
        } else if (/frame-ancestors\s+('none'|'self')(\s*;|$)/i.test(csp)) {
          statusLabel = 'unsupported';
          embeddable = false;
          dead = true;
          reason = 'Embedding blocked by provider (CSP frame-ancestors)';
        } else if (probeRes.ok) {
          const finalUrl = (probeRes.url || rawUrl).toLowerCase();
          if (/(?:^https?:\/\/ww\d+\.|vidjoy\.pro\/\?tkn=)/i.test(finalUrl)) {
            statusLabel = 'unavailable';
            dead = true;
            reason = 'parked_domain';
          } else {
            const rawText = (await probeRes.text()).slice(0, 24000);
            const trimmedRaw = rawText.trim().toLowerCase();
            // Strip <script>, <style>, and comments so JS error strings like 'Media not found'
            // inside working players (vidsrc.sh / hnembed.cc) never trigger false 404 flags!
            const visibleText = rawText
              .replace(/<script[\s\S]*?<\/script>/gi, ' ')
              .replace(/<style[\s\S]*?<\/style>/gi, ' ')
              .replace(/<!--[\s\S]*?-->/g, ' ')
              .replace(/<[^>]+>/g, ' ')
              .replace(/\s+/g, ' ')
              .trim();
            if (
              trimmedRaw === 'not found' ||
              (trimmedRaw.length < 220 && /^not found\b/i.test(trimmedRaw)) ||
              /just a moment\.\.\.|attention required!\s*\|\s*cloudflare/i.test(rawText.slice(0, 2000)) ||
              /window\.location\.replace\(['"]https?:\/\/(?:www\.)?vidjoy\.pro/i.test(rawText) ||
              DEAD_MIRROR_BODY_RE.test(visibleText)
            ) {
              statusLabel = 'unavailable';
              dead = true;
              reason = /just a moment|cloudflare/i.test(rawText.slice(0, 2000))
                ? 'cloudflare_challenge'
                : 'media_not_found';
            }
          }
        }
      } else if (probeRes.ok && (rawUrl.includes('.m3u8') || ct.includes('mpegurl'))) {
        const text = (await probeRes.text()).slice(0, 1024);
        if (!text.includes('#EXTM3U')) {
          statusLabel = 'unsupported';
          dead = true;
          reason = 'Invalid HLS playlist header';
        }
      }

      if (!dead && statusLabel === 'available' && latencyMs > 2500) {
        statusLabel = 'slow';
      }

      const payload: MirrorProbePayload = {
        ok: !dead && statusLabel !== 'auth_required',
        dead,
        status: probeRes.status,
        statusLabel,
        latencyMs,
        embeddable,
        contentType: ct.split(';')[0] || undefined,
        ...(reason ? { reason } : {}),
      };
      if (mirrorProbeCache.size >= MAX_MIRROR_PROBE_CACHE) {
        const oldestKey = mirrorProbeCache.keys().next().value;
        if (oldestKey) mirrorProbeCache.delete(oldestKey);
      }
      mirrorProbeCache.set(rawUrl, {
        expiresAt: now + (dead ? 10 * 60 * 1000 : 4 * 60 * 1000),
        payload,
      });
      res.json(payload);
    } catch {
      const latencyMs = Date.now() - startedAt;
      // Honest timeout result: do not claim ok:true when probe failed
      res.json({
        ok: false,
        dead: false,
        status: 0,
        statusLabel: 'slow',
        latencyMs,
        reason: 'probe_timeout',
      });
    }
  });

  // ---------------------------------------------------------------------------
  // Crowd-Shield (2 reports = auto-hide & re-scan) + Movie Request Queue
  // ---------------------------------------------------------------------------
  interface CrowdReportEntry {
    count: number;
    reasons: string[];
    title: string;
    hidden: boolean;
    updatedAt: number;
  }
  interface MovieRequestEntry {
    id: string;
    title: string;
    language: string;
    status: 'queued' | 'searching' | 'found';
    votes: number;
    createdAt: number;
    updatedAt: number;
  }
  const CROWD_SHIELD_FILE = path.resolve(process.cwd(), 'data', 'crowd_shield.json');
  const crowdReportsMap = new Map<string, CrowdReportEntry>();
  let movieRequestsList: MovieRequestEntry[] = [];

  try {
    if (fs.existsSync(CROWD_SHIELD_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CROWD_SHIELD_FILE, 'utf8')) as {
        reports?: Record<string, CrowdReportEntry>;
        requests?: MovieRequestEntry[];
      };
      if (parsed.reports && typeof parsed.reports === 'object') {
        for (const [k, v] of Object.entries(parsed.reports)) {
          if (v && typeof v.count === 'number') crowdReportsMap.set(k, v);
        }
      }
      if (Array.isArray(parsed.requests)) {
        movieRequestsList = parsed.requests.slice(0, 200);
      }
    }
  } catch {
    // Fresh Crowd-Shield state
  }

  const persistCrowdShield = () => {
    try {
      const dir = path.dirname(CROWD_SHIELD_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const reportsObj: Record<string, CrowdReportEntry> = {};
      for (const [k, v] of crowdReportsMap.entries()) reportsObj[k] = v;
      fs.writeFileSync(
        CROWD_SHIELD_FILE,
        JSON.stringify({ reports: reportsObj, requests: movieRequestsList.slice(0, 200) }, null, 2),
        'utf8'
      );
    } catch {
      // Ignore write failures on read-only fs
    }
  };

  app.get('/api/movies/reports/summary', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const hiddenIds: string[] = [];
    const reportCounts: Record<string, number> = {};
    for (const [id, entry] of crowdReportsMap.entries()) {
      reportCounts[id] = entry.count;
      if (entry.hidden) hiddenIds.push(id);
    }
    res.json({ ok: true, hiddenIds, reportCounts, totalHidden: hiddenIds.length });
  });

  app.post('/api/movies/report', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { videoId?: string; title?: string; reason?: string };
    const videoId = String(body.videoId || '').trim().slice(0, 120);
    const title = String(body.title || '').trim().slice(0, 180);
    const reason = String(body.reason || 'not_playing').trim().slice(0, 60);
    if (!videoId) {
      res.status(400).json({ ok: false, error: 'Missing videoId' });
      return;
    }
    const prev = crowdReportsMap.get(videoId) ?? {
      count: 0,
      reasons: [],
      title,
      hidden: false,
      updatedAt: 0,
    };
    const nextCount = prev.count + 1;
    const nextReasons = Array.from(new Set([...prev.reasons, reason])).slice(-6);
    const nextHidden = nextCount >= 2;
    const updated: CrowdReportEntry = {
      count: nextCount,
      reasons: nextReasons,
      title: title || prev.title,
      hidden: nextHidden,
      updatedAt: Date.now(),
    };
    crowdReportsMap.set(videoId, updated);
    persistCrowdShield();
    if (nextHidden) {
      brainState.deadHiddenTotal = Array.from(crowdReportsMap.values()).filter((r) => r.hidden).length;
      ottShelvesCache.clear();
      if (triggerBrainScanFn) void triggerBrainScanFn(true).catch(() => {});
    }
    res.json({
      ok: true,
      videoId,
      count: updated.count,
      hidden: updated.hidden,
      message: updated.hidden
        ? 'Auto-hidden from Home (2+ reports) & sent for Hindi mirror repair.'
        : 'Report received. One more report will auto-hide this title and trigger repair.',
    });
  });

  app.post('/api/movies/restore', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { videoId?: string };
    const videoId = String(body.videoId || '').trim().slice(0, 120);
    if (videoId) {
      crowdReportsMap.delete(videoId);
      persistCrowdShield();
      brainState.deadHiddenTotal = Array.from(crowdReportsMap.values()).filter((r) => r.hidden).length;
      ottShelvesCache.clear();
    }
    res.json({ ok: true });
  });

  app.get('/api/movies/requests', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      requests: [...movieRequestsList].sort((a, b) => b.votes - a.votes || b.updatedAt - a.updatedAt).slice(0, 40),
    });
  });

  app.post('/api/movies/request', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { title?: string; language?: string };
    const rawTitle = String(body.title || '').trim().slice(0, 120);
    const language = String(body.language || 'Hindi').trim().slice(0, 40) || 'Hindi';
    if (rawTitle.length < 2) {
      res.status(400).json({ ok: false, error: 'Please enter a valid movie name.' });
      return;
    }
    const normKey = rawTitle.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const existing = movieRequestsList.find(
      (r) => r.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === normKey
    );
    const now = Date.now();
    // Check if movie already exists in live catalog
    const alreadyInCatalog = sharedState.sharedCatalog.some((it) =>
      String(it.title || '').toLowerCase().includes(normKey)
    );
    if (existing) {
      existing.votes += 1;
      existing.updatedAt = now;
      if (alreadyInCatalog) existing.status = 'found';
      persistCrowdShield();
      res.json({ ok: true, request: existing, duplicate: true });
      return;
    }
    const created: MovieRequestEntry = {
      id: `req-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      title: rawTitle,
      language,
      status: alreadyInCatalog ? 'found' : 'searching',
      votes: 1,
      createdAt: now,
      updatedAt: now,
    };
    movieRequestsList = [created, ...movieRequestsList].slice(0, 200);
    persistCrowdShield();
    // Kick background ingest & brain search for requested Hindi movie
    if (!alreadyInCatalog) {
      void fetchFilmyFlyCatalog({ q: rawTitle, page: 1 })
        .then((resFf) => {
          if (resFf.items && resFf.items.length > 0) {
            created.status = 'found';
            created.updatedAt = Date.now();
            persistCrowdShield();
          }
        })
        .catch(() => {});
    }
    res.json({ ok: true, request: created, duplicate: false });
  });

  // Server health check for diagnostics and uptime monitoring
  app.get('/api/health', (_req: Request, res: Response) => {
    cleanupExpiredPartyRooms();
    res.json({
      ok: true,
      status: 'healthy',
      uptimeSec: Math.round(process.uptime()),
      activeRooms: partyRooms.size,
      catalogCount: sharedState.sharedCatalog.length,
      catalogRevision: sharedState.catalogRevision,
      version: sharedState.appRelease.version,
      buildNumber: sharedState.appRelease.buildNumber,
      timestamp: Date.now(),
    });
  });

  // Ultra-lightweight catalog version & ETag probe for low-data Web/APK live sync
  app.get('/api/catalog/version', (req: Request, res: Response) => {
    const etag = `W/"cp-rev-${sharedState.catalogRevision}-${sharedState.sharedCatalog.length}-${sharedState.appRelease.buildNumber}-${sharedState.deletedSharedIds.length}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    res.json({
      ok: true,
      etag,
      catalogRevision: sharedState.catalogRevision,
      catalogCount: sharedState.sharedCatalog.length,
      deletedCount: sharedState.deletedSharedIds.length,
      version: sharedState.appRelease.version,
      buildNumber: sharedState.appRelease.buildNumber,
      distHash: sharedState.appRelease.distHash ?? '',
      lastIngestAt: sharedState.autoIngest?.lastRunAt ?? null,
      lastSourceSummary: sharedState.autoIngest?.lastSourceSummary ?? '',
      timestamp: Date.now(),
    });
  });

  // Automated Provider Quality Control (QC) Engine — controlled intervals, no credential leaks
  interface ProviderQcProbeResult {
    url: string;
    host: string;
    httpStatus: number;
    latencyMs: number;
    xFrameOptions: string;
    cspFrameAncestors: string;
    iframeBlocked: boolean;
    reachable: boolean;
    failureReason: string | null;
    checkedAt: number;
  }
  interface ProviderQcRecord {
    providerId: string;
    name: string;
    category: string;
    authorizationStatus: string;
    authorizationRequirements: string;
    webCompatibility: string;
    androidCompatibility: string;
    formats: string[];
    healthStatus: 'healthy' | 'degraded' | 'blocked_iframe' | 'unreachable' | 'unprobed';
    lastVerifiedAt: number | null;
    startupLatencyMs: number | null;
    successRatePct: number | null;
    totalSamples: number;
    failureReason: string | null;
    probes: ProviderQcProbeResult[];
  }
  let providerQcCache: { lastRunAt: number | null; running: boolean; records: ProviderQcRecord[] } = {
    lastRunAt: null,
    running: false,
    records: [],
  };
  let lastManualQcAt = 0;

  async function probeProviderPublicUrl(url: string): Promise<ProviderQcProbeResult> {
    const t0 = Date.now();
    let host = url;
    try {
      host = new URL(url).hostname;
    } catch {}
    try {
      const resp = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36',
        },
        signal: AbortSignal.timeout(4500),
      });
      const xfo = (resp.headers.get('x-frame-options') || '').trim();
      const cspRaw = resp.headers.get('content-security-policy') || '';
      const cspFa = (cspRaw.match(/frame-ancestors[^;]*/i)?.[0] || '').trim();
      const iframeBlocked =
        /^(deny|sameorigin)$/i.test(xfo) ||
        /frame-ancestors\s+['"]?(none|self)['"]?/i.test(cspFa);
      // Cancel body immediately so QC uses minimal bandwidth
      try {
        await resp.body?.cancel();
      } catch {}
      const reachable = resp.status >= 200 && resp.status < 400;
      return {
        url,
        host,
        httpStatus: resp.status,
        latencyMs: Date.now() - t0,
        xFrameOptions: xfo || '-',
        cspFrameAncestors: cspFa || '-',
        iframeBlocked,
        reachable,
        failureReason: !reachable
          ? `HTTP ${resp.status}${iframeBlocked ? ' + iframe blocked' : ''}`
          : iframeBlocked
          ? `Iframe blocked (${xfo || cspFa})`
          : null,
        checkedAt: Date.now(),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error';
      return {
        url,
        host,
        httpStatus: 0,
        latencyMs: Date.now() - t0,
        xFrameOptions: '-',
        cspFrameAncestors: '-',
        iframeBlocked: false,
        reachable: false,
        failureReason: /abort|timeout/i.test(msg) ? 'Timeout (>4.5s)' : msg.slice(0, 80),
        checkedAt: Date.now(),
      };
    }
  }

  async function runProviderQualityCheck(): Promise<ProviderQcRecord[]> {
    if (providerQcCache.running) return providerQcCache.records;
    providerQcCache.running = true;
    try {
      const records: ProviderQcRecord[] = [];
      for (const provider of CINEPULSE_PROVIDER_INVENTORY) {
        const probeUrls = Array.isArray(provider.probeUrls) ? provider.probeUrls.slice(0, 12) : [];
        const probes = probeUrls.length
          ? await Promise.all(probeUrls.map((u) => probeProviderPublicUrl(u)))
          : [];
        const matchedBrain = provider.healthHosts
          .map((h) => streamBrainHostStats.get(h.toLowerCase()))
          .filter((x): x is NonNullable<typeof x> => Boolean(x));
        const okSamples = matchedBrain.reduce((sum, x) => sum + (x.ok || 0), 0);
        const failSamples = matchedBrain.reduce((sum, x) => sum + (x.fail || 0), 0);
        const totalSamples = okSamples + failSamples;
        const successRatePct = totalSamples > 0 ? Math.round((okSamples / totalSamples) * 100) : null;
        const brainLatency = matchedBrain.length
          ? Math.round(matchedBrain.reduce((sum, x) => sum + (x.avgLatencyMs || 0), 0) / matchedBrain.length)
          : null;
        const reachableProbes = probes.filter((p) => p.reachable);
        const unblockedProbes = probes.filter((p) => p.reachable && !p.iframeBlocked);
        const avgProbeLatency = reachableProbes.length
          ? Math.round(reachableProbes.reduce((sum, p) => sum + p.latencyMs, 0) / reachableProbes.length)
          : null;
        let healthStatus: ProviderQcRecord['healthStatus'] = 'unprobed';
        let failureReason: string | null = null;
        if (probes.length > 0) {
          if (provider.authorizationStatus === 'iframe_blocked' || (reachableProbes.length > 0 && unblockedProbes.length === 0 && provider.playbackKind === 'iframe')) {
            healthStatus = 'blocked_iframe';
            failureReason = probes.find((p) => p.failureReason)?.failureReason || 'Iframe embedding blocked by HTTP header';
          } else if (reachableProbes.length === probes.length && unblockedProbes.length === probes.length) {
            healthStatus = 'healthy';
          } else if (reachableProbes.length > 0) {
            healthStatus = 'degraded';
            const bad = probes.filter((p) => !p.reachable || p.iframeBlocked).map((p) => `${p.host}: ${p.failureReason || 'issue'}`);
            failureReason = bad.slice(0, 3).join('; ');
          } else {
            healthStatus = 'unreachable';
            failureReason = probes[0]?.failureReason || 'All probes unreachable';
          }
        } else if (totalSamples > 0) {
          healthStatus = failSamples > okSamples ? 'degraded' : 'healthy';
        }
        records.push({
          providerId: provider.id,
          name: provider.name,
          category: provider.category,
          authorizationStatus: provider.authorizationStatus,
          authorizationRequirements: provider.authorizationRequirements,
          webCompatibility: provider.webCompatibility,
          androidCompatibility: provider.androidCompatibility,
          formats: provider.formats,
          healthStatus,
          lastVerifiedAt: probes.length > 0 ? Date.now() : null,
          startupLatencyMs: avgProbeLatency ?? brainLatency,
          successRatePct,
          totalSamples,
          failureReason,
          probes,
        });
      }
      providerQcCache = {
        lastRunAt: Date.now(),
        running: false,
        records,
      };
      return records;
    } finally {
      providerQcCache.running = false;
    }
  }

  // Schedule non-blocking QC check shortly after boot and every 15 minutes
  setTimeout(() => {
    void runProviderQualityCheck();
  }, 18_000);
  setInterval(() => {
    void runProviderQualityCheck();
  }, 15 * 60 * 1000);

  app.get('/api/providers/qc', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      running: providerQcCache.running,
      lastRunAt: providerQcCache.lastRunAt,
      catalogRevision: sharedState.catalogRevision,
      buildNumber: sharedState.appRelease.buildNumber,
      version: sharedState.appRelease.version,
      dynamicPluginsCount: listDynamicProviderPlugins().length,
      records: providerQcCache.records.length > 0
        ? providerQcCache.records
        : CINEPULSE_PROVIDER_INVENTORY.map((p) => ({
            providerId: p.id,
            name: p.name,
            category: p.category,
            authorizationStatus: p.authorizationStatus,
            authorizationRequirements: p.authorizationRequirements,
            webCompatibility: p.webCompatibility,
            androidCompatibility: p.androidCompatibility,
            formats: p.formats,
            healthStatus: 'unprobed' as const,
            lastVerifiedAt: null,
            startupLatencyMs: null,
            successRatePct: null,
            totalSamples: 0,
            failureReason: null,
            probes: [],
          })),
    });
  });

  app.post('/api/providers/qc/run', async (_req: Request, res: Response) => {
    const now = Date.now();
    if (now - lastManualQcAt < 15_000 && providerQcCache.records.length > 0) {
      res.json({
        ok: true,
        cached: true,
        lastRunAt: providerQcCache.lastRunAt,
        records: providerQcCache.records,
      });
      return;
    }
    lastManualQcAt = now;
    const records = await runProviderQualityCheck();
    res.json({
      ok: true,
      cached: false,
      lastRunAt: providerQcCache.lastRunAt,
      records,
    });
  });

  // Plug-in validation gate for adding future authorized providers via config
  app.post('/api/providers/plugins/validate', (req: Request, res: Response) => {
    const result = validateProviderPluginConfig(req.body ?? {});
    res.status(result.ok ? 200 : 400).json(result);
  });

  // Centralized live provider inventory & health matrix across all existing CinePulse sources
  app.get('/api/providers/inventory', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-cache');
    const providers = CINEPULSE_PROVIDER_INVENTORY.map((provider) => {
      const matchedStats = provider.healthHosts
        .map((host) => {
          const st = streamBrainHostStats.get(host.toLowerCase());
          return st ? { host, ...st } : null;
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));
      const totalOk = matchedStats.reduce((sum, x) => sum + (x.ok || 0), 0);
      const totalFail = matchedStats.reduce((sum, x) => sum + (x.fail || 0), 0);
      const lastCheckedAt = matchedStats.reduce((mx, x) => Math.max(mx, x.lastCheckedAt || 0), 0);
      const avgLatencyMs = matchedStats.length
        ? Math.round(matchedStats.reduce((sum, x) => sum + (x.avgLatencyMs || 0), 0) / matchedStats.length)
        : null;
      return {
        ...provider,
        liveHealth: {
          okCount: totalOk,
          failCount: totalFail,
          avgLatencyMs,
          lastCheckedAt: lastCheckedAt > 0 ? lastCheckedAt : null,
          blocked: matchedStats.some((x) => x.blocked),
        },
      };
    });
    res.json({
      ok: true,
      count: providers.length,
      catalogRevision: sharedState.catalogRevision,
      buildNumber: sharedState.appRelease.buildNumber,
      version: sharedState.appRelease.version,
      providers,
      timestamp: Date.now(),
    });
  });

  // ---------------------------------------------------------------------------
  // CinePulse Smart Brain: Backup Source Metadata Registry & Privacy-Safe Learning
  // Stores ONLY verified source metadata and aggregated counts (never movie files or PII).
  // ---------------------------------------------------------------------------
  interface BrainBackupRecord {
    movieId: string;
    providerId: string;
    sourceHost: string;
    embedUrl: string;
    language: string;
    quality: string;
    format: 'hls' | 'dash' | 'mp4' | 'iframe' | 'youtube';
    kind: 'video' | 'iframe';
    lastVerifiedAt: number;
    status: 'available' | 'slow' | 'unavailable' | 'unsupported' | 'auth_required';
    expiresAt: number;
  }
  interface BrainProviderAggregate {
    providerHost: string;
    samples: number;
    successes: number;
    failures: number;
    avgStartupMs: number | null;
    failureCounts: Record<string, number>;
    lastUpdatedAt: number;
  }

  const BRAIN_DATA_DIR = path.resolve(process.cwd(), '.data');
  const BRAIN_REGISTRY_FILE = path.join(BRAIN_DATA_DIR, 'smart-brain-registry.json');
  const BRAIN_STATS_FILE = path.join(BRAIN_DATA_DIR, 'smart-brain-stats.json');
  const MAX_BRAIN_REGISTRY = 1500;
  const MAX_BRAIN_HOSTS = 200;
  const BACKUP_TTL_MS = 12 * 60 * 60 * 1000;

  let brainBackupRegistry: BrainBackupRecord[] = [];
  let brainProviderStats: Record<string, BrainProviderAggregate> = {};

  try {
    if (fs.existsSync(BRAIN_REGISTRY_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(BRAIN_REGISTRY_FILE, 'utf8'));
      if (Array.isArray(parsed)) {
        const now = Date.now();
        brainBackupRegistry = parsed.filter(
          (r): r is BrainBackupRecord =>
            r &&
            typeof r.movieId === 'string' &&
            typeof r.embedUrl === 'string' &&
            typeof r.expiresAt === 'number' &&
            r.expiresAt > now
        ).slice(0, MAX_BRAIN_REGISTRY);
      }
    }
  } catch {}

  try {
    if (fs.existsSync(BRAIN_STATS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(BRAIN_STATS_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        brainProviderStats = parsed as Record<string, BrainProviderAggregate>;
      }
    }
  } catch {}

  const persistBrainRegistry = () => {
    try {
      fs.mkdirSync(BRAIN_DATA_DIR, { recursive: true });
      fs.writeFileSync(BRAIN_REGISTRY_FILE, JSON.stringify(brainBackupRegistry.slice(0, MAX_BRAIN_REGISTRY)));
    } catch {}
  };

  const persistBrainStats = () => {
    try {
      fs.mkdirSync(BRAIN_DATA_DIR, { recursive: true });
      fs.writeFileSync(BRAIN_STATS_FILE, JSON.stringify(brainProviderStats));
    } catch {}
  };

  app.get('/api/brain/backup-registry/:movieId', (req: Request, res: Response) => {
    const movieId = String(req.params.movieId || '').trim().slice(0, 100);
    if (!movieId) {
      res.status(400).json({ error: 'Invalid movieId.' });
      return;
    }
    const now = Date.now();
    brainBackupRegistry = brainBackupRegistry.filter((r) => r.expiresAt > now);
    const matches = brainBackupRegistry
      .filter((r) => r.movieId === movieId)
      .sort((a, b) => b.lastVerifiedAt - a.lastVerifiedAt);
    res.json({ ok: true, movieId, sources: matches });
  });

  app.post('/api/brain/backup-registry', (req: Request, res: Response) => {
    if (!checkRateLimit(`brain-reg:${getClientIp(req)}`, 40, 60_000)) {
      res.status(429).json({ error: 'Rate limit exceeded.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const movieId = typeof body.movieId === 'string' ? body.movieId.trim().slice(0, 100) : '';
    const embedUrl = typeof body.embedUrl === 'string' ? body.embedUrl.trim().slice(0, 600) : '';
    if (!movieId || !isSafePartyEmbedUrl(embedUrl)) {
      res.status(400).json({ error: 'Valid movieId and authorized HTTP/HTTPS source URL required.' });
      return;
    }
    let sourceHost = typeof body.sourceHost === 'string' ? body.sourceHost.trim().toLowerCase().slice(0, 80) : '';
    if (!sourceHost && /^https?:\/\//i.test(embedUrl)) {
      try {
        sourceHost = new URL(embedUrl).hostname.toLowerCase();
      } catch {}
    }
    const allowedFormats = new Set(['hls', 'dash', 'mp4', 'iframe', 'youtube']);
    const allowedStatuses = new Set(['available', 'slow', 'unavailable', 'unsupported', 'auth_required']);
    const rawFormat = typeof body.format === 'string' ? body.format.toLowerCase() : 'iframe';
    const rawStatus = typeof body.status === 'string' ? body.status.toLowerCase() : 'available';
    const now = Date.now();
    const record: BrainBackupRecord = {
      movieId,
      providerId: typeof body.providerId === 'string' ? body.providerId.trim().slice(0, 60) : sourceHost || 'provider',
      sourceHost: sourceHost || 'cinepulse-api',
      embedUrl,
      language: typeof body.language === 'string' ? body.language.trim().slice(0, 32) : 'Unknown',
      quality: typeof body.quality === 'string' ? body.quality.trim().slice(0, 24) : 'Auto',
      format: (allowedFormats.has(rawFormat) ? rawFormat : 'iframe') as BrainBackupRecord['format'],
      kind: body.kind === 'video' ? 'video' : 'iframe',
      lastVerifiedAt: now,
      status: (allowedStatuses.has(rawStatus) ? rawStatus : 'available') as BrainBackupRecord['status'],
      expiresAt: now + BACKUP_TTL_MS,
    };

    brainBackupRegistry = [
      record,
      ...brainBackupRegistry.filter((r) => !(r.movieId === movieId && r.embedUrl === embedUrl) && r.expiresAt > now),
    ].slice(0, MAX_BRAIN_REGISTRY);
    persistBrainRegistry();
    res.json({ ok: true, record });
  });

  app.post('/api/brain/telemetry', (req: Request, res: Response) => {
    if (!checkRateLimit(`brain-tel:${getClientIp(req)}`, 45, 60_000)) {
      res.status(429).json({ error: 'Telemetry rate limit exceeded.' });
      return;
    }
    const body = (req.body ?? {}) as { events?: unknown[] };
    const rawEvents = Array.isArray(body.events) ? body.events.slice(0, 20) : [];
    const now = Date.now();
    let accepted = 0;

    for (const item of rawEvents) {
      if (!item || typeof item !== 'object') continue;
      const ev = item as Record<string, unknown>;
      const host = typeof ev.providerHost === 'string' ? ev.providerHost.trim().toLowerCase().replace(/[^a-z0-9.:-]/g, '').slice(0, 80) : '';
      if (!host) continue;
      const success = Boolean(ev.success);
      const startupMs = typeof ev.startupMs === 'number' && Number.isFinite(ev.startupMs) && ev.startupMs > 0 && ev.startupMs < 60_000
        ? Math.round(ev.startupMs)
        : undefined;
      const failureCat = typeof ev.failureCategory === 'string'
        ? ev.failureCategory.replace(/[^a-z_]/g, '').slice(0, 32)
        : '';

      const existing = brainProviderStats[host] ?? {
        providerHost: host,
        samples: 0,
        successes: 0,
        failures: 0,
        avgStartupMs: null,
        failureCounts: {},
        lastUpdatedAt: now,
      };
      existing.samples += 1;
      if (success) existing.successes += 1;
      else {
        existing.failures += 1;
        if (failureCat) {
          existing.failureCounts[failureCat] = (existing.failureCounts[failureCat] ?? 0) + 1;
        }
      }
      if (startupMs !== undefined) {
        existing.avgStartupMs =
          existing.avgStartupMs === null
            ? startupMs
            : Math.round(existing.avgStartupMs * 0.8 + startupMs * 0.2);
      }
      existing.lastUpdatedAt = now;
      brainProviderStats[host] = existing;
      accepted += 1;
    }

    // Cap host map size
    const hostKeys = Object.keys(brainProviderStats);
    if (hostKeys.length > MAX_BRAIN_HOSTS) {
      hostKeys
        .sort((a, b) => (brainProviderStats[a]?.lastUpdatedAt ?? 0) - (brainProviderStats[b]?.lastUpdatedAt ?? 0))
        .slice(0, hostKeys.length - MAX_BRAIN_HOSTS)
        .forEach((k) => delete brainProviderStats[k]);
    }

    if (accepted > 0) persistBrainStats();
    res.json({ ok: true, accepted });
  });

  app.get('/api/brain/intelligence', (_req: Request, res: Response) => {
    const now = Date.now();
    brainBackupRegistry = brainBackupRegistry.filter((r) => r.expiresAt > now);
    const providers = Object.values(brainProviderStats)
      .map((p) => ({
        ...p,
        successRate: p.samples > 0 ? Number((p.successes / p.samples).toFixed(3)) : null,
      }))
      .sort((a, b) => b.samples - a.samples);
    const totalSamples = providers.reduce((sum, p) => sum + p.samples, 0);
    res.json({
      ok: true,
      totalSamples,
      backupRegistryCount: brainBackupRegistry.length,
      providers,
      serverUptimeSec: Math.round(process.uptime()),
      memoryRssMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
      timestamp: now,
    });
  });

  // Android Digital Asset Links for verified HTTPS App Links
  // Requires ANDROID_APP_LINK_SHA256 (comma-separated SHA-256 cert fingerprints) in environment.
  app.get('/.well-known/assetlinks.json', (_req: Request, res: Response) => {
    const packageName = (process.env.ANDROID_PACKAGE_NAME || 'app.openframe.cinema').trim();
    const rawFingerprints = (process.env.ANDROID_APP_LINK_SHA256 || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^[A-F0-9]{2}(:[A-F0-9]{2}){31}$/i.test(s));
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('X-CinePulse-AppLinks-Configured', rawFingerprints.length > 0 ? 'true' : 'false');
    if (rawFingerprints.length === 0) {
      res.json([]);
      return;
    }
    res.json([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: packageName,
          sha256_cert_fingerprints: rawFingerprints,
        },
      },
    ]);
  });

  // Minimal Invite & Install Landing Pages for /party/:code and /watch/:id
  // Preserves room code & movie info when opened from WhatsApp/SMS/etc. Pass ?web=1 to jump directly into the SPA.
  const renderInviteLandingHtml = (opts: {
    heading: string;
    subtitle: string;
    roomCode?: string;
    movieId?: string;
    movieTitle?: string;
    canonicalUrl: string;
    webUrl: string;
    customSchemeUrl: string;
    intentUrl: string;
  }): string => {
    const apkUrl = (process.env.ANDROID_APK_DOWNLOAD_URL || '').trim();
    const safeApkUrl = /^https:\/\//i.test(apkUrl) ? escapeHtmlText(apkUrl) : '';
    const title = escapeHtmlText(opts.heading);
    const desc = escapeHtmlText(opts.subtitle);
    const safeCanonical = escapeHtmlText(opts.canonicalUrl);
    const safeWebUrl = escapeHtmlText(opts.webUrl);
    const safeIntentUrl = escapeHtmlText(opts.intentUrl);
    const safeSchemeUrl = escapeHtmlText(opts.customSchemeUrl);
    const safeRoom = opts.roomCode ? escapeHtmlText(opts.roomCode) : '';
    const safeMovie = opts.movieTitle ? escapeHtmlText(opts.movieTitle) : '';

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${title}</title>
  <meta name="description" content="${desc}" />
  <meta property="og:title" content="${title}" />
  <meta property="og:description" content="${desc}" />
  <meta property="og:url" content="${safeCanonical}" />
  <meta property="og:type" content="website" />
  <meta name="theme-color" content="#0a0a0c" />
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#0a0a0c;color:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}
    .card{width:100%;max-width:440px;background:#141418;border:1px solid rgba(255,255,255,0.1);border-radius:20px;padding:28px;text-align:center;box-shadow:0 24px 60px rgba(0,0,0,0.6)}
    .brand{display:inline-flex;align-items:center;gap:8px;font-weight:800;font-size:15px;letter-spacing:0.06em;color:#f43f5e;text-transform:uppercase;margin-bottom:18px}
    h1{font-size:22px;line-height:1.25;font-weight:800;margin-bottom:8px;color:#fff}
    p{font-size:14px;line-height:1.5;color:#a1a1aa;margin-bottom:20px}
    .meta{background:#0d0d10;border:1px solid rgba(255,255,255,0.08);border-radius:14px;padding:14px;margin-bottom:20px;text-align:left;font-size:13px}
    .meta-row{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:4px 0}
    .label{color:#71717a;font-size:11px;text-transform:uppercase;letter-spacing:0.06em;font-weight:700}
    .code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:700;color:#fff;letter-spacing:0.1em}
    .btn{display:flex;align-items:center;justify-content:center;width:100%;min-height:46px;border-radius:12px;font-size:14px;font-weight:700;text-decoration:none;border:none;cursor:pointer;margin-bottom:10px;transition:opacity .15s}
    .btn:active{opacity:.85}
    .btn-primary{background:#e11d48;color:#fff}
    .btn-secondary{background:#27272a;color:#f4f4f5;border:1px solid rgba(255,255,255,0.1)}
    .btn-ghost{background:transparent;color:#a1a1aa;font-weight:600;font-size:13px;margin-bottom:0}
    .note{margin-top:14px;font-size:12px;color:#71717a;line-height:1.45}
  </style>
</head>
<body>
  <main class="card">
    <div class="brand">CinePulse</div>
    <h1>${title}</h1>
    <p>${desc}</p>
    ${
      safeRoom || safeMovie
        ? `<div class="meta">
      ${safeRoom ? `<div class="meta-row"><span class="label">Room Code</span><span class="code">${safeRoom}</span></div>` : ''}
      ${safeMovie ? `<div class="meta-row"><span class="label">Title</span><span>${safeMovie}</span></div>` : ''}
    </div>`
        : ''
    }
    <a class="btn btn-primary" href="${safeIntentUrl}">Open in CinePulse App</a>
    <a class="btn btn-secondary" href="${safeWebUrl}">Continue in Web Browser</a>
    ${safeApkUrl ? `<a class="btn btn-secondary" href="${safeApkUrl}">Download Android APK</a>` : ''}
    <a class="btn btn-ghost" href="${safeSchemeUrl}">Launch via cinepulse:// link</a>
    ${
      safeRoom
        ? `<button class="btn btn-ghost" type="button" onclick="navigator.clipboard&&navigator.clipboard.writeText('${safeRoom}').then(function(){this.textContent='Room code copied!'}.bind(this))">Copy Room Code</button>`
        : ''
    }
    <div class="note">If CinePulse is installed on Android, it will open straight to this ${safeRoom ? 'Watch Party room' : 'title'}.</div>
  </main>
</body>
</html>`;
  };

  app.get('/party/:code', (req: Request, res: Response, next) => {
    if (req.query.web === '1') {
      next();
      return;
    }
    const code = sanitizeRoomCode(String(req.params.code || 'PARTY1'));
    const movieId = typeof req.query.movie === 'string' ? req.query.movie.trim().slice(0, 80) : '';
    const movieTitle = typeof req.query.title === 'string' ? req.query.title.trim().slice(0, 120) : '';
    const liveRoom = partyRooms.get(code);
    const resolvedMovieId = movieId || liveRoom?.videoId || '';
    const resolvedTitle = movieTitle || liveRoom?.videoTitle || '';

    const origin = (process.env.APP_PUBLIC_ORIGIN || `${req.protocol}://${req.get('host') || 'cine-plus.ai.studio'}`).replace(/\/+$/, '');
    const qs = new URLSearchParams();
    if (resolvedMovieId) qs.set('movie', resolvedMovieId);
    if (resolvedTitle) qs.set('title', resolvedTitle);
    const qsStr = qs.toString() ? `?${qs.toString()}` : '';

    const webQs = new URLSearchParams({ party: code, web: '1' });
    if (resolvedMovieId) webQs.set('movie', resolvedMovieId);
    if (resolvedTitle) webQs.set('title', resolvedTitle);

    const webUrl = `/?${webQs.toString()}`;
    const canonicalUrl = `${origin}/party/${encodeURIComponent(code)}${qsStr}`;
    const customSchemeUrl = `cinepulse://party/${encodeURIComponent(code)}${qsStr}`;
    const packageName = (process.env.ANDROID_PACKAGE_NAME || 'app.openframe.cinema').trim();
    const host = new URL(origin).host;
    const intentUrl = `intent://${host}/party/${encodeURIComponent(code)}${qsStr}#Intent;scheme=https;package=${packageName};S.browser_fallback_url=${encodeURIComponent(`${origin}${webUrl}`)};end`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(
      renderInviteLandingHtml({
        heading: resolvedTitle ? `Join Watch Party: ${resolvedTitle}` : `Join CinePulse Watch Party ${code}`,
        subtitle: `Watch together in room ${code} with live chat and voice on CinePulse.`,
        roomCode: code,
        movieId: resolvedMovieId || undefined,
        movieTitle: resolvedTitle || undefined,
        canonicalUrl,
        webUrl,
        customSchemeUrl,
        intentUrl,
      })
    );
  });

  app.get('/watch/:id', (req: Request, res: Response, next) => {
    if (req.query.web === '1') {
      next();
      return;
    }
    const movieId = String(req.params.id || '').trim().slice(0, 80);
    const movieTitle = typeof req.query.title === 'string' ? req.query.title.trim().slice(0, 120) : '';
    const origin = (process.env.APP_PUBLIC_ORIGIN || `${req.protocol}://${req.get('host') || 'cine-plus.ai.studio'}`).replace(/\/+$/, '');
    const qs = new URLSearchParams();
    if (movieTitle) qs.set('title', movieTitle);
    const qsStr = qs.toString() ? `?${qs.toString()}` : '';

    const webQs = new URLSearchParams({ watch: movieId, web: '1' });
    if (movieTitle) webQs.set('title', movieTitle);

    const webUrl = `/?${webQs.toString()}`;
    const canonicalUrl = `${origin}/watch/${encodeURIComponent(movieId)}${qsStr}`;
    const customSchemeUrl = `cinepulse://watch/${encodeURIComponent(movieId)}${qsStr}`;
    const packageName = (process.env.ANDROID_PACKAGE_NAME || 'app.openframe.cinema').trim();
    const host = new URL(origin).host;
    const intentUrl = `intent://${host}/watch/${encodeURIComponent(movieId)}${qsStr}#Intent;scheme=https;package=${packageName};S.browser_fallback_url=${encodeURIComponent(`${origin}${webUrl}`)};end`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(
      renderInviteLandingHtml({
        heading: movieTitle ? `Watch ${movieTitle} on CinePulse` : 'Open on CinePulse',
        subtitle: 'Stream together with adaptive playback, diagnostics, and Watch Party.',
        movieId,
        movieTitle: movieTitle || undefined,
        canonicalUrl,
        webUrl,
        customSchemeUrl,
        intentUrl,
      })
    );
  });

  if (process.env.NODE_ENV !== 'production') {
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: disableHmr ? false : undefined,
        watch: disableHmr ? null : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.use((req, res) => {
      // Never return SPA index.html for unmatched /api/* routes (prevents app-inside-iframe bug)
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API endpoint not found' });
        return;
      }
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Sanitized global error handler — never expose internal stack traces to clients
  app.use((err: unknown, req: Request, res: Response, _next: express.NextFunction) => {
    const status =
      err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
        ? (err as { status: number }).status
        : 500;
    console.error('[CinePulse Server Error]', req.method, req.path, err instanceof Error ? err.message : 'Unknown error');
    if (res.headersSent) return;
    res.status(status >= 400 && status < 600 ? status : 500).json({
      ok: false,
      error: status >= 400 && status < 500 ? 'Invalid request.' : 'Internal server error. Please retry shortly.',
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
    // Pre-warm A–Z movie master indexes & start zero-touch automatic movie uploader
    rescheduleAutoIngestTimer();
    setTimeout(() => {
      void Promise.allSettled([
        refreshAllRotatingDomains(false),
        getHdPlay4uMasterIndex(),
        getHdHubMasterIndex(),
        getVegaMasterIndex(),
        getFilmyFlyMasterIndex(),
        fetchTbcplDirectory(false),
        buildOttShelvesPayload(),
      ]);
    }, 5000);
    // 24/7 background consolidation, dead-stream/MKV health checker & automatic backup-mirror repair
    let healthWorkerRunning = false;
    let healthCursor = 0;

    const probeStreamHealth = async (
      rawUrl: string
    ): Promise<'ok' | 'dead' | 'mkv_needs_backup' | 'skip'> => {
      if (!rawUrl) return 'dead';
      const isLocalApi = rawUrl.startsWith('/api/');
      const isExternalHttp = /^https?:\/\//i.test(rawUrl);
      if (!isLocalApi && !isExternalHttp) return 'skip';
      try {
        const targetUrl = isLocalApi
          ? `http://127.0.0.1:${PORT}${rawUrl}`
          : (await assertSafeExternalUrl(rawUrl)).toString();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4500);
        try {
          let resp = await fetch(targetUrl, {
            method: isLocalApi ? 'GET' : 'HEAD',
            redirect: 'follow',
            signal: controller.signal,
            headers: {
              'User-Agent': 'Mozilla/5.0 CinePulseHealthCheck/1.0',
              ...(isLocalApi ? { Range: 'bytes=0-1023' } : {}),
            },
          });
          if (!isLocalApi && (resp.status === 405 || resp.status === 403)) {
            resp = await fetch(targetUrl, {
              method: 'GET',
              redirect: 'follow',
              signal: controller.signal,
              headers: {
                'User-Agent': 'Mozilla/5.0 CinePulseHealthCheck/1.0',
                Range: 'bytes=0-1023',
              },
            });
          }
          if (resp.status === 404 || resp.status === 410 || resp.status >= 500) {
            return 'dead';
          }
          const ctype = (resp.headers.get('content-type') || '').toLowerCase();
          if (ctype.includes('text/html') || ctype.includes('application/json')) {
            return 'dead';
          }
          if (ctype.includes('matroska') || ctype.includes('mkv') || ctype.includes('video/webm')) {
            if (isLocalApi) {
              const buf = new Uint8Array(await resp.arrayBuffer().catch(() => new ArrayBuffer(0)));
              const headAscii = Buffer.from(buf.slice(0, 64)).toString('ascii').toLowerCase();
              if (headAscii.includes('matroska')) {
                return 'mkv_needs_backup';
              }
            }
          }
          return 'ok';
        } finally {
          clearTimeout(timer);
        }
      } catch {
        return isLocalApi ? 'dead' : 'skip';
      }
    };

    const runCatalogHealthAndDedupeCycle = async (initialBoot = false): Promise<void> => {
      if (healthWorkerRunning) return;
      healthWorkerRunning = true;
      try {
        let modified = false;
        let mergedCount = 0;
        let imdbRepaired = 0;
        let streamRepaired = 0;

        // 1. Merge duplicate website copies into ONE movie record while keeping all backup servers & downloads
        const prevCount = sharedState.sharedCatalog.length;
        const prevServerTotal = sharedState.sharedCatalog.reduce(
          (sum, it) => sum + (it?.servers?.length ?? 0),
          0
        );
        const consolidated = deduplicateCinemaItems(sharedState.sharedCatalog, {
          dedupeByTitle: true,
        });
        const nextServerTotal = consolidated.reduce(
          (sum, it) => sum + (it?.servers?.length ?? 0),
          0
        );
        if (consolidated.length !== prevCount || nextServerTotal !== prevServerTotal) {
          sharedState.sharedCatalog = consolidated;
          mergedCount = Math.max(0, prevCount - consolidated.length);
          modified = true;
        }

        // 2. Smart Stream Brain priority queue:
        //    First repair missing/dead/single-server/vidfast items and top trending/newest movies,
        //    then sweep rotating catalog items so playback starts instantly without waiting for clicks.
        const catalogLen = sharedState.sharedCatalog.length;
        if (catalogLen > 0) {
          const indicesToCheck: number[] = [];
          const seenIdx = new Set<number>();
          const deadOrWeakRe = /(?:rivestream\.app|moviesapi\.club|embed\.su|multiembed\.mov|vidjoy\.pro|vidsrc\.pm|vidsrc\.me|nontongo\.win|vidsrc\.xyz|vidsrc\.cc|rozgarlelo\.modiplay\.xyz|streams\.theneozen\.com|embed\.vidrift\.net|2embed\.cc|arrowtv\.net\/(?:watch|embed)\/|1tube\.org\/watch\/)/i;
          const canonMirrorUrl = (rawU: string): string => {
            let u = (rawU || '').trim();
            if (/^https?:\/\/(?:www\.)?vidcore\.net\b/i.test(u)) u = u.replace(/vidcore\.net/i, 'vidcore.io');
            if (/^https?:\/\/(?:www\.)?vidfast\.pro\b/i.test(u)) u = u.replace(/vidfast\.pro/i, 'vidfast.vc');
            if (/^https?:\/\/(?:www\.)?hdplay4u\.tv\b/i.test(u)) u = u.replace(/hdplay4u\.tv/i, 'hdplay4u.net');
            if (/^https?:\/\/(?:www\.)?hdplay4u\.net\/(?:movie|embed)\/(tt\d+)/i.test(u)) {
              u = u.replace(/hdplay4u\.net\/(?:movie|embed)\/(tt\d+)/i, 'hdplay4u.net/$1');
            }
            if (/^https?:\/\/embed\.cinelite\.xyz\b/i.test(u)) u = u.replace(/embed\.cinelite\.xyz/i, 'embed.cinelite.st');
            return u;
          };

          // Global dead-host sweep & URL canonicalization so stale broken mirrors never persist on disk
          for (let i = 0; i < catalogLen; i++) {
            const it = sharedState.sharedCatalog[i];
            if (!it || !Array.isArray(it.servers)) continue;
            const prevLen = it.servers.length;
            const prevSig = it.servers.map((s) => s.embedUrl).join('|');
            const cleanedSrvs = it.servers
              .map((s) => {
                const nextUrl = canonMirrorUrl(s.embedUrl || '');
                return nextUrl !== s.embedUrl ? { ...s, embedUrl: nextUrl } : s;
              })
              .filter((s) => s?.embedUrl && !deadOrWeakRe.test(s.embedUrl));
            const nextSig = cleanedSrvs.map((s) => s.embedUrl).join('|');
            if (cleanedSrvs.length !== prevLen || nextSig !== prevSig) {
              sharedState.sharedCatalog[i] = { ...it, servers: cleanedSrvs };
              modified = true;
            }
          }

          const hasHttpsMirror = (it: SharedVideoRecord): boolean =>
            (it.servers ?? []).some(
              (s) =>
                /^https:\/\//i.test(s.embedUrl || '') &&
                !deadOrWeakRe.test(s.embedUrl || '') &&
                !/hdplay4u\./i.test(s.embedUrl || '')
            );

          // Priority A: full A-to-Z sweep for missing servers, dead/scraper primary hosts, missing HTTPS mirrors, or missing IMDb IDs
          const prioLimit = initialBoot ? 16 : 12;
          const legacyScraperPrimaryRe = /^\/api\/(?:vegamovies|hdhub4u|filmyfly)\/stream/i;
          for (let i = 0; i < catalogLen && indicesToCheck.length < prioLimit; i++) {
            const it = sharedState.sharedCatalog[i];
            if (!it || it.published === false) continue;
            if (/live\s*cricket|live\s*news|songs?|study/i.test(it.category || '')) continue;
            const firstUrl = it.servers?.[0]?.embedUrl || '';
            const hasDeadPrimary = deadOrWeakRe.test(firstUrl) || legacyScraperPrimaryRe.test(firstUrl);
            const hasWeakCount = (it.servers?.length ?? 0) < 3;
            const lacksHttps = !hasHttpsMirror(it);
            if (!it.servers || it.servers.length === 0 || hasDeadPrimary || lacksHttps || hasWeakCount || !it.imdbId) {
              indicesToCheck.push(i);
              seenIdx.add(i);
            }
          }

          // Priority B: rotating sweep across entire catalog
          const batchTarget = initialBoot ? 22 : 16;
          let scanned = 0;
          while (indicesToCheck.length < batchTarget && scanned < catalogLen) {
            const idx = healthCursor % catalogLen;
            healthCursor = (healthCursor + 1) % catalogLen;
            scanned += 1;
            if (seenIdx.has(idx)) continue;
            const it = sharedState.sharedCatalog[idx];
            if (!it || it.published === false) continue;
            if (/live\s*cricket|live\s*news|songs?|study/i.test(it.category || '')) continue;
            indicesToCheck.push(idx);
            seenIdx.add(idx);
          }

          for (let k = 0; k < indicesToCheck.length; k += 3) {
            const group = indicesToCheck.slice(k, k + 3);
            await Promise.allSettled(
              group.map(async (idx) => {
                const item = sharedState.sharedCatalog[idx];
                if (!item) return;
                brainState.checkedTotal += 1;
                let updated = item;
                let itemChanged = false;

                if (
                  !updated.imdbId &&
                  !/\btt\d{6,10}\b/i.test(`${updated.id} ${updated.servers?.[0]?.embedUrl || ''}`)
                ) {
                  const foundImdb = await resolveImdbIdByTitle(updated.title, updated.year).catch(() => null);
                  if (foundImdb) {
                    updated = { ...updated, imdbId: foundImdb };
                    imdbRepaired += 1;
                    itemChanged = true;
                  }
                }

                const primarySrv = updated.servers?.[0];
                const primaryUrl = primarySrv?.embedUrl || '';
                const primaryDeadHost = deadOrWeakRe.test(primaryUrl);
                const primaryHealth = !primarySrv || primaryDeadHost
                  ? 'dead'
                  : primarySrv.kind === 'video'
                  ? await probeStreamHealth(primaryUrl)
                  : (await isEmbedUrlReachableAndEmbeddable(primaryUrl)) ? 'ok' : 'dead';

                const needsBackupAttach =
                  primaryHealth === 'dead' ||
                  !hasHttpsMirror(updated) ||
                  (primaryHealth === 'mkv_needs_backup' && (updated.servers?.length ?? 0) < 4) ||
                  (updated.servers?.length ?? 0) < 3;

                if (needsBackupAttach) {
                  const workerTmdbId =
                    updated.id.match(/^n27-(\d{2,10})$/i)?.[1] ||
                    updated.servers
                      .map((s) => s.embedUrl.match(/embed\.vidrift\.net\/embed\/(?:movie|tv)\/(\d{2,10})/i)?.[1])
                      .find(Boolean) ||
                    '';
                  const resolved = await resolveSameMovieStreams({
                    rawUrl: primarySrv?.sourceUrl || primaryUrl || '',
                    title: updated.title,
                    category: updated.category || 'Hindi Dub',
                    imdbId: updated.imdbId,
                    tmdbId: workerTmdbId || undefined,
                    year: updated.year,
                    findMirrors: true,
                    saverMode: false,
                  }).catch(() => null);

                  const directCandidates = (resolved?.directServers ?? []).filter(
                    (s) => !/blurt\.media|archive\.org\/download\/rattling/i.test(s.embedUrl || '')
                  );
                  const backupCandidates = (resolved?.backupServers ?? []).filter(
                    (s) => !deadOrWeakRe.test(s.embedUrl || '')
                  );

                  const verifiedWorkingDirect: typeof directCandidates = [];
                  for (const cand of directCandidates.slice(0, 2)) {
                    if (cand.embedUrl === primaryUrl) continue;
                    const st = await probeStreamHealth(cand.embedUrl);
                    if (st === 'ok') {
                      verifiedWorkingDirect.push(cand);
                    }
                  }

                  const candidatePool = [
                    ...verifiedWorkingDirect,
                    ...backupCandidates,
                  ];
                  if (candidatePool.length > 0) {
                    const existingList = (updated.servers ?? []).filter((s) => !deadOrWeakRe.test(s.embedUrl || ''));
                    const existingUrls = new Set(existingList.map((s) => s.embedUrl));
                    const freshUnique = candidatePool
                      .filter((s) => s.embedUrl && !existingUrls.has(s.embedUrl))
                      .map((s) => ({
                        id: s.id,
                        label: s.label,
                        embedUrl: s.embedUrl,
                        sourceUrl: s.sourceUrl,
                        sourceHost: s.sourceHost,
                        kind: s.kind,
                        quality: s.quality,
                      }));
                    const mergedServers: SharedServerItem[] = (
                      primaryHealth === 'dead'
                        ? [...freshUnique, ...existingList.filter((s) => s.embedUrl !== primaryUrl)]
                        : verifiedWorkingDirect.length > 0
                        ? [
                            ...verifiedWorkingDirect.map((s) => ({
                              id: s.id,
                              label: s.label,
                              embedUrl: s.embedUrl,
                              sourceUrl: s.sourceUrl,
                              sourceHost: s.sourceHost,
                              kind: s.kind,
                              quality: s.quality,
                            })),
                            ...existingList.filter(
                              (old) => !verifiedWorkingDirect.some((v) => v.embedUrl === old.embedUrl)
                            ),
                            ...freshUnique.filter((f) => f.kind !== 'video'),
                          ]
                        : [...existingList, ...freshUnique]
                    ).slice(0, 16);
                    const oldSig = (updated.servers ?? []).map((s) => s.embedUrl).join('|');
                    const newSig = mergedServers.map((s) => s.embedUrl).join('|');
                    if (newSig !== oldSig && mergedServers.length > 0) {
                      updated = { ...updated, servers: mergedServers };
                      streamRepaired += 1;
                      brainState.repairedTotal += 1;
                      itemChanged = true;
                    }
                  }
                } else {
                  brainState.prewarmedTotal += 1;
                }

                if (itemChanged) {
                  sharedState.sharedCatalog[idx] = updated;
                  modified = true;
                }
              })
            );
            await new Promise((r) => setTimeout(r, 150));
          }
        }

        brainState.lastCycleAt = Date.now();
        if (modified) {
          sharedState.catalogRevision += 1;
          ottShelvesCache.clear();
          saveSharedState();
          broadcastSocial({
            type: 'catalog:revision',
            catalogRevision: sharedState.catalogRevision,
          });
          console.log(
            `[CinePulse Smart Brain] Merged ${mergedCount} dups, repaired ${imdbRepaired} IMDb IDs, upgraded ${streamRepaired} movie streams.`
          );
        }
      } catch {
        // Keep Smart Brain loop resilient
      } finally {
        healthWorkerRunning = false;
        brainState.running = false;
      }
    };

    triggerBrainScanFn = runCatalogHealthAndDedupeCycle;

    setTimeout(() => {
      void runCatalogHealthAndDedupeCycle(true);
    }, 9000);
    setInterval(() => {
      void runCatalogHealthAndDedupeCycle(false);
    }, 90 * 1000);

    setTimeout(() => {
      if (!sharedState.autoIngest.enabled) return;
      void runAutoMovieIngestCycle(false)
        .then(() => {
          brainState.lastTrendingSyncAt = Date.now();
          let ticks = 0;
          const backfillTimer = setInterval(() => {
            ticks += 1;
            if (!sharedState.autoIngest.enabled || sharedState.sharedCatalog.length >= 6500 || ticks >= 35) {
              clearInterval(backfillTimer);
              return;
            }
            void runAutoMovieIngestCycle(false).catch(() => {});
          }, 20000);
        })
        .catch(() => {});
    }, 14000);
  });
}

startServer();
