import type { AppReleaseInfo } from '../types/video.ts';
import { isNonMovieTrailerOrNewsTitle } from './brandSanitizer.ts';
import { isStrictTitleMatch } from './titleMatch.ts';
import { detectStreamCodecTag } from './codecCapabilities.ts';
import { applyDynamicDomainMapping } from './domainRegistry.ts';

export const DEFAULT_CLOUD_API_ORIGIN =
  'https://ais-pre-rj73jgp5qdd466ip4bjldd-110169053172.asia-east1.run.app';
export const PUBLISHED_CLOUD_API_ORIGIN =
  'https://ais-pre-rj73jgp5qdd466ip4bjldd-110169053172.asia-east1.run.app';
let resolvedHealthyCloudOrigin = '';
let cloudBackendHealthy: boolean | null = null;
let resolveCloudOriginPromise: Promise<string> | null = null;
const LEGACY_CLOUD_API_ORIGINS = new Set([
  'https://ais-pre-zpiiqhxe6a2tl3vf2qlbrp-384253300801.asia-northeast1.run.app',
  'https://ais-pre-vbnmjak2ccbjdzsayddxcu-110169053172.asia-east1.run.app',
  'https://ais-dev-vbnmjak2ccbjdzsayddxcu-110169053172.asia-east1.run.app',
  'https://ais-pre-gqw7zokvqlw6s36hes64aj-110169053172.asia-east1.run.app',
  'https://ais-dev-gqw7zokvqlw6s36hes64aj-110169053172.asia-east1.run.app',
  'https://ais-pre-bkjehg2axax74gf2r2tjcr-110169053172.asia-east1.run.app',
  'https://ais-pre-ql7nu5bo7ym5hfb43o6bm5-384253300801.asia-northeast1.run.app',
  'https://ais-pre-co45drzicwaydzauwhhx74-110169053172.asia-east1.run.app',
  'https://ais-pre-qondjbeh25tgvpmuciwztj-384253300801.asia-northeast1.run.app',
  'https://cine-plus.ai.studio',
  'https://ais-pre-iaowmeupjrlqcvgvsafvbi-110169053172.asia-east1.run.app',
  'https://ais-pre-nhwhnnzuobhch67dacyofy-1036840441572.asia-southeast1.run.app',
  'https://ais-pre-ctykm6wo5m63f2k25sjtmv-110169053172.asia-east1.run.app',
  'https://ais-pre-zs4u56eregkqxdv2kfd7rm-110169053172.asia-east1.run.app',
  'https://ais-pre-jdj7y2gsh3rumyeasmujlr-110169053172.asia-east1.run.app',
  'https://ais-pre-3tlkitq3fsgabhcxgewgdc-384253300801.asia-northeast1.run.app',
  'https://ais-pre-akvfntt22dcv4qnzzkekvd-384253300801.asia-northeast1.run.app',
  'https://ais-pre-vox5umckjh66eg3glywgwh-384253300801.asia-northeast1.run.app',
]);
export const GITHUB_OTA_FALLBACK_MANIFEST =
  'https://raw.githubusercontent.com/by7484040420-cell/Cine-plus-/ota-dist/ota-manifest.json';
export const GITHUB_RUNTIME_CONFIG_URL =
  'https://raw.githubusercontent.com/by7484040420-cell/Cine-plus-/ota-dist/runtime-config.json';
export const GITHUB_LIVE_CATALOG_URL =
  'https://raw.githubusercontent.com/by7484040420-cell/Cine-plus-/ota-dist/live-catalog.json';

export function sanitizeOtaManifestUrl(rawUrl?: string): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  if (/by7484040420-cell\/Ai(?:\/|$)/i.test(trimmed)) {
    return GITHUB_OTA_FALLBACK_MANIFEST;
  }
  return trimmed;
}

export function sanitizePublicUpdateText(raw: string | undefined, fallback: string): string {
  const text = (raw || '').trim();
  if (!text) return fallback;
  if (/(?:github|githubusercontent|by\d{6,}|7484040420|ota-dist|\.ai\.studio|workflow|commit|branch|repo)/i.test(text)) {
    return fallback;
  }
  const cleaned = text
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\bgithub\b/gi, 'CinePulse')
    .replace(/by7484040420[-a-z0-9_/]*/gi, '')
    .replace(/7484040420/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned.length >= 8 ? cleaned : fallback;
}

export function sanitizePublicUpdateTitle(raw: string | undefined): string {
  const text = (raw || '').trim();
  if (!text || /(?:github|by\d{6,}|7484040420|ota|manifest|workflow|repo|url|server|ai\.studio)/i.test(text)) {
    return 'CinePulse Update';
  }
  const cleaned = text
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || 'CinePulse Update';
}

export function sanitizeAppReleaseInfo<T extends { otaManifestUrl?: string; githubRepo?: string; notes?: string; title?: string }>(
  release: T
): T {
  const next = { ...release };
  if (typeof next.githubRepo === 'string' && /^by7484040420-cell\/Ai$/i.test(next.githubRepo.trim())) {
    next.githubRepo = 'by7484040420-cell/Cine-plus-';
  }
  if (next.otaManifestUrl) {
    next.otaManifestUrl = sanitizeOtaManifestUrl(next.otaManifestUrl);
  }
  if (typeof next.notes === 'string' && next.notes.includes('by7484040420-cell/Ai')) {
    next.notes = next.notes.replace(/by7484040420-cell\/Ai/g, 'by7484040420-cell/Cine-plus-');
  }
  // Keep display title & notes strictly CinePulse white-labeled (zero GitHub / phone number / URL leaks)
  next.title = sanitizePublicUpdateTitle(next.title);
  next.notes = sanitizePublicUpdateText(
    next.notes,
    'A new CinePulse update is ready with faster streaming, bug fixes, and improved stability.'
  );
  return next;
}

const BACKEND_ORIGIN_STORAGE_KEY = 'openframe_backend_url_v1';
const SHARED_DOMAIN_STORAGE_KEY = 'openframe_shared_domain_v1';
const CLOUDINARY_CFG_STORAGE_KEY = 'openframe_cloudinary_v1';
const DATA_SAVER_STORAGE_KEY = 'openframe_data_saver_v2';
const API_CACHE_PREFIX = 'openframe_api_cache_v1:';
const APPLIED_DIST_HASH_KEY = 'openframe_applied_dist_hash_v1';

export type DataSaverMode = 'auto' | 'on' | 'off';

export interface CloudinaryUnsignedConfig {
  cloudName: string;
  uploadPreset: string;
}

export function getSavedCloudinaryConfig(): CloudinaryUnsignedConfig {
  try {
    const raw = localStorage.getItem(CLOUDINARY_CFG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CloudinaryUnsignedConfig>;
      return {
        cloudName: typeof parsed.cloudName === 'string' ? parsed.cloudName.trim() : '',
        uploadPreset: typeof parsed.uploadPreset === 'string' ? parsed.uploadPreset.trim() : '',
      };
    }
  } catch {
    // Ignore storage read failure
  }
  return { cloudName: '', uploadPreset: '' };
}

export function setSavedCloudinaryConfig(cfg: CloudinaryUnsignedConfig): void {
  try {
    localStorage.setItem(
      CLOUDINARY_CFG_STORAGE_KEY,
      JSON.stringify({
        cloudName: cfg.cloudName.trim(),
        uploadPreset: cfg.uploadPreset.trim(),
      })
    );
  } catch {
    // Ignore storage write failure
  }
}

export function normalizeDomainToOrigin(rawInput: string): string {
  const trimmed = rawInput.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    if (!parsed.hostname || !parsed.hostname.includes('.')) return '';
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '';
  }
}

export function getSharedCustomDomain(): string {
  try {
    const saved = localStorage.getItem(SHARED_DOMAIN_STORAGE_KEY)?.trim() ?? '';
    if (saved && LEGACY_CLOUD_API_ORIGINS.has(saved.replace(/\/+$/, ''))) {
      localStorage.removeItem(SHARED_DOMAIN_STORAGE_KEY);
      return '';
    }
    return saved;
  } catch {
    return '';
  }
}

export function setSharedCustomDomain(url: string): void {
  try {
    const clean = normalizeDomainToOrigin(url);
    if (clean && !LEGACY_CLOUD_API_ORIGINS.has(clean)) {
      localStorage.setItem(SHARED_DOMAIN_STORAGE_KEY, clean);
    } else {
      localStorage.removeItem(SHARED_DOMAIN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage write failure
  }
}

export function getSavedBackendOrigin(): string {
  try {
    const saved = localStorage.getItem(BACKEND_ORIGIN_STORAGE_KEY)?.trim() ?? '';
    if (saved && LEGACY_CLOUD_API_ORIGINS.has(saved.replace(/\/+$/, ''))) {
      localStorage.removeItem(BACKEND_ORIGIN_STORAGE_KEY);
      return '';
    }
    return saved;
  } catch {
    return '';
  }
}

export function setSavedBackendOrigin(url: string): void {
  try {
    const clean = normalizeDomainToOrigin(url);
    if (clean && !LEGACY_CLOUD_API_ORIGINS.has(clean)) {
      localStorage.setItem(BACKEND_ORIGIN_STORAGE_KEY, clean);
    } else {
      localStorage.removeItem(BACKEND_ORIGIN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage write failure
  }
}

export function isNativeCapacitorApp(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean };
    OpenFrameNative?: unknown;
  };
  if (w.Capacitor?.isNativePlatform?.() || Boolean(w.OpenFrameNative)) return true;
  return window.location.protocol === 'capacitor:';
}

export function isRunningInSandboxedIframe(): boolean {
  if (typeof window === 'undefined' || isNativeCapacitorApp()) return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function isKnownSandboxBlockingEmbed(rawUrl: string): boolean {
  // Hosts known to reject sandboxed iframes (e.g. "Please use iframe without sandbox attribute").
  // hdplay4u.net sends CSP frame-ancestors * and no X-Frame-Options, so it embeds cleanly.
  return /(?:^|\/\/|\.)(?:vidfast\.(?:pro|in|me|vc)|hnembed\.cc|vidsrc\.(?:to|sh|me|xyz|in|cc|pm)|vidlink\.pro|2embed\.|vaplayer\.ru|theneozen\.com)/i.test(
    rawUrl || ''
  );
}

const DEAD_EMBED_HOST_RE =
  /(?:nontongo\.win|vidsrc\.xyz|vidsrc\.cc|vidsrc\.pm|vidsrc\.me|vidjoy\.pro|rozgarlelo\.modiplay\.xyz|multiembed\.mov|rivestream\.app|moviesapi\.club|embed\.su|embed\.vidrift\.net|2embed\.cc|arrowtv\.net\/(?:watch|embed)\/|1tube\.org\/watch\/)/i;

function extractImdbAndSeriesInfo(rawUrl: string, fallbackImdbId?: string): {
  imdbId: string;
  isSeries: boolean;
  season: string;
  episode: string;
} {
  const urlMatch = rawUrl.match(/(tt\d{6,10})/i);
  const imdbId = (urlMatch?.[1] || fallbackImdbId || '').toLowerCase();
  const isSeries = /\/(?:tv|series|show)\//i.test(rawUrl);
  const seMatch = rawUrl.match(/\/(?:tv|series)\/tt\d{6,10}\/(\d+)[/-](\d+)/i);
  return {
    imdbId: /^tt\d{6,10}$/.test(imdbId) ? imdbId : '',
    isSeries,
    season: seMatch?.[1] || '1',
    episode: seMatch?.[2] || '1',
  };
}

export function buildVerifiedMovieMirrors(
  imdbId: string,
  isSeries = false,
  season = '1',
  episode = '1',
  includeHdPlay = true
): import('../types/video.ts').EmbedServer[] {
  const cleanImdb = imdbId.trim().toLowerCase();
  if (!/^tt\d{6,10}$/.test(cleanImdb)) return [];
  const srcUrl = `https://www.imdb.com/title/${cleanImdb}/`;
  const list: import('../types/video.ts').EmbedServer[] = [];
  if (includeHdPlay) {
    list.push(
      {
        id: `srv-hdplay-hls-${cleanImdb}`,
        label: 'HDPlay4u · Hindi Only HLS (360p Saver)',
        embedUrl: `/api/stream/hdplay/${cleanImdb}.m3u8${isSeries ? `?s=${season}&ep=${episode}` : ''}`,
        sourceUrl: `https://hdplay4u.net/${cleanImdb}`,
        sourceHost: 'hdplay4u.net',
        kind: 'video',
        quality: 'Auto',
      },
      {
        id: `srv-hp4u-hi-${cleanImdb}`,
        label: 'HDPlay4u · Hindi Dub Backup',
        embedUrl: `https://hdplay4u.net/${cleanImdb}`,
        sourceUrl: `https://hdplay4u.net/${cleanImdb}`,
        sourceHost: 'hdplay4u.net',
        kind: 'iframe',
        quality: 'HD',
      }
    );
  }
  list.push(
    {
      id: `srv-vpr-${cleanImdb}`,
      label: 'Mirror · VidPrime HD',
      embedUrl: isSeries
        ? `https://vidprime.top/embed/tv/${cleanImdb}/${season}/${episode}`
        : `https://vidprime.top/embed/movie/${cleanImdb}`,
      sourceUrl: srcUrl,
      sourceHost: 'vidprime.top',
      kind: 'iframe',
      quality: 'Auto',
    },
    {
      id: `srv-ftv-${cleanImdb}`,
      label: 'Mirror · FrameXTV HD',
      embedUrl: isSeries
        ? `https://framextv.app/embed/tv/${cleanImdb}/${season}/${episode}`
        : `https://framextv.app/embed/movie/${cleanImdb}`,
      sourceUrl: srcUrl,
      sourceHost: 'framextv.app',
      kind: 'iframe',
      quality: 'Auto',
    },
    {
      id: `srv-ae-${cleanImdb}`,
      label: 'Mirror · AutoEmbed HD',
      embedUrl: isSeries
        ? `https://autoembed.me/tv/imdb/${cleanImdb}-${season}-${episode}`
        : `https://autoembed.me/movie/imdb/${cleanImdb}`,
      sourceUrl: srcUrl,
      sourceHost: 'autoembed.me',
      kind: 'iframe',
      quality: 'Auto',
    },
    {
      id: `srv-vsto-${cleanImdb}`,
      label: 'Mirror · VidSrc.to HD',
      embedUrl: isSeries
        ? `https://vidsrc.to/embed/tv/${cleanImdb}/${season}/${episode}`
        : `https://vidsrc.to/embed/movie/${cleanImdb}`,
      sourceUrl: srcUrl,
      sourceHost: 'vidsrc.to',
      kind: 'iframe',
      quality: 'Auto',
    },
    {
      id: `srv-cl-${cleanImdb}`,
      label: 'Mirror · CineLite HD',
      embedUrl: isSeries
        ? `https://embed.cinelite.st/tv/${cleanImdb}/${season}/${episode}`
        : `https://embed.cinelite.st/movie/${cleanImdb}`,
      sourceUrl: 'https://embed.cinelite.st/',
      sourceHost: 'embed.cinelite.st',
      kind: 'iframe',
      quality: 'Auto',
    },
    {
      id: `srv-clw-${cleanImdb}`,
      label: 'Mirror · CineLite Backup',
      embedUrl: isSeries
        ? `https://embed.cinelite.wtf/tv/${cleanImdb}/${season}/${episode}`
        : `https://embed.cinelite.wtf/movie/${cleanImdb}`,
      sourceUrl: 'https://embed.cinelite.wtf/',
      sourceHost: 'embed.cinelite.wtf',
      kind: 'iframe',
      quality: 'Auto',
    },
    {
      id: `srv-hn-${cleanImdb}`,
      label: 'Mirror · HnEmbed HD',
      embedUrl: isSeries
        ? `https://hnembed.cc/embed/tv/${cleanImdb}/${season}/${episode}`
        : `https://hnembed.cc/embed/movie/${cleanImdb}`,
      sourceUrl: srcUrl,
      sourceHost: 'hnembed.cc',
      kind: 'iframe',
      quality: 'Auto',
    },
    {
      id: `srv-va-${cleanImdb}`,
      label: 'Mirror · MeowTV HD',
      embedUrl: isSeries
        ? `https://vaplayer.ru/embed/tv/${cleanImdb}/${season}/${episode}`
        : `https://vaplayer.ru/embed/movie/${cleanImdb}`,
      sourceUrl: 'https://vaplayer.ru/',
      sourceHost: 'vaplayer.ru',
      kind: 'iframe',
      quality: 'Auto',
    },
    {
      id: `srv-vc-${cleanImdb}`,
      label: 'Mirror · VidCore HD',
      embedUrl: isSeries
        ? `https://vidcore.to/tv/${cleanImdb}/${season}/${episode}`
        : `https://vidcore.to/movie/${cleanImdb}`,
      sourceUrl: 'https://vidcore.to/',
      sourceHost: 'vidcore.to',
      kind: 'iframe',
      quality: 'Auto',
    },
    {
      id: `srv-vf-${cleanImdb}`,
      label: 'Mirror · VidFast Backup',
      embedUrl: isSeries
        ? `https://vidfast.vc/tv/${cleanImdb}/${season}/${episode}`
        : `https://vidfast.vc/movie/${cleanImdb}`,
      sourceUrl: 'https://vidfast.vc/',
      sourceHost: 'vidfast.vc',
      kind: 'iframe',
      quality: 'Auto',
    },
    {
      id: `srv-vssh-${cleanImdb}`,
      label: 'Mirror · VidSrc.sh HD',
      embedUrl: isSeries
        ? `https://vidsrc.sh/embed/tv/${cleanImdb}/${season}/${episode}`
        : `https://vidsrc.sh/embed/movie/${cleanImdb}`,
      sourceUrl: 'https://vidsrc.sh/',
      sourceHost: 'vidsrc.sh',
      kind: 'iframe',
      quality: 'Auto',
    }
  );
  return list;
}

export function buildVerifiedTmdbMirrors(
  tmdbId: string,
  isSeries = false,
  season = '1',
  episode = '1'
): import('../types/video.ts').EmbedServer[] {
  const id = String(tmdbId || '').trim();
  if (!/^\d{2,10}$/.test(id)) return [];
  const p = isSeries ? 'tv' : 'movie';
  const epPath = isSeries ? `/${season}/${episode}` : '';
  const epDash = isSeries ? `-${season}-${episode}` : '';
  return [
    { id: `srv-tm-vp-${id}`, label: 'Mirror · VidPrime HD', embedUrl: `https://vidprime.top/embed/${p}/${id}${epPath}`, sourceUrl: 'https://vidprime.top/', sourceHost: 'vidprime.top', kind: 'iframe', quality: 'Auto' },
    { id: `srv-tm-fx-${id}`, label: 'Mirror · FrameXTV HD', embedUrl: `https://framextv.app/embed/${p}/${id}${epPath}`, sourceUrl: 'https://framextv.app/', sourceHost: 'framextv.app', kind: 'iframe', quality: 'Auto' },
    { id: `srv-tm-ae-${id}`, label: 'Mirror · AutoEmbed HD', embedUrl: isSeries ? `https://autoembed.me/tv/tmdb/${id}${epDash}` : `https://autoembed.me/movie/tmdb/${id}`, sourceUrl: 'https://autoembed.me/', sourceHost: 'autoembed.me', kind: 'iframe', quality: 'Auto' },
    { id: `srv-tm-vsto-${id}`, label: 'Mirror · VidSrc.to HD', embedUrl: `https://vidsrc.to/embed/${p}/${id}${epPath}`, sourceUrl: 'https://vidsrc.to/', sourceHost: 'vidsrc.to', kind: 'iframe', quality: 'Auto' },
    { id: `srv-tm-cl-${id}`, label: 'Mirror · CineLite Backup', embedUrl: `https://embed.cinelite.st/${p}/${id}${epPath}`, sourceUrl: 'https://embed.cinelite.st/', sourceHost: 'embed.cinelite.st', kind: 'iframe', quality: 'Auto' },
    { id: `srv-tm-clw-${id}`, label: 'Mirror · CineLite Alt', embedUrl: `https://embed.cinelite.wtf/${p}/${id}${epPath}`, sourceUrl: 'https://embed.cinelite.wtf/', sourceHost: 'embed.cinelite.wtf', kind: 'iframe', quality: 'Auto' },
    { id: `srv-tm-va-${id}`, label: 'Mirror · MeowTV HD', embedUrl: `https://vaplayer.ru/embed/${p}/${id}${epPath}`, sourceUrl: 'https://vaplayer.ru/', sourceHost: 'vaplayer.ru', kind: 'iframe', quality: 'Auto' },
    { id: `srv-tm-vc-${id}`, label: 'Mirror · VidCore HD', embedUrl: `https://vidcore.to/${p}/${id}${epPath}`, sourceUrl: 'https://vidcore.to/', sourceHost: 'vidcore.to', kind: 'iframe', quality: 'Auto' },
    { id: `srv-tm-vssh-${id}`, label: 'Mirror · VidSrc.sh HD', embedUrl: isSeries ? `https://vidsrc.sh/embed/tv?tmdb=${id}&season=${season}&episode=${episode}` : `https://vidsrc.sh/embed/movie?tmdb=${id}`, sourceUrl: 'https://vidsrc.sh/', sourceHost: 'vidsrc.sh', kind: 'iframe', quality: 'Auto' },
    { id: `srv-tm-vf-${id}`, label: 'Mirror · VidFast HD', embedUrl: `https://vidfast.vc/${p}/${id}${epPath}`, sourceUrl: 'https://vidfast.vc/', sourceHost: 'vidfast.vc', kind: 'iframe', quality: 'Auto' },
    { id: `srv-tm-vl-${id}`, label: 'Mirror · VidLink HD', embedUrl: `https://vidlink.pro/${p}/${id}${epPath}`, sourceUrl: 'https://vidlink.pro/', sourceHost: 'vidlink.pro', kind: 'iframe', quality: 'Auto' },
    { id: `srv-tm-hn-${id}`, label: 'Mirror · HnEmbed HD', embedUrl: `https://hnembed.cc/embed/${p}/${id}${epPath}`, sourceUrl: 'https://hnembed.cc/', sourceHost: 'hnembed.cc', kind: 'iframe', quality: 'Auto' },
  ];
}

export function rewriteDeadEmbedUrl(rawUrl: string, fallbackImdbId?: string): string {
  if (!rawUrl) return rawUrl;
  // First apply any live dynamic domain alias override (zero-rebuild domain-change resilience)
  const mappedUrl = applyDynamicDomainMapping(rawUrl);
  // Rewrite raw popup-laden AllrounderLive match URLs (including rotated TLDs) through our clean ad-free proxy
  const alrMatch = mappedUrl.match(
    /https?:\/\/(?:www\.)?(?:alrounderlive|allrounderlive|matchdekho)\.[a-z0-9-]+\/(cricket|football)(?:\/?\?slug=([a-zA-Z0-9._-]+))?/i
  );
  if (alrMatch) {
    const sport = alrMatch[1].toLowerCase();
    const slug = alrMatch[2];
    return slug
      ? `/api/sports/embed?sport=${sport}&slug=${encodeURIComponent(slug)}`
      : `/api/sports/embed?sport=${sport}`;
  }
  // Fix broken ArrowTV /embed/movie/{id} (404) -> working /watch/movie/{id} (200 OK)
  const arrowEmbedMatch = mappedUrl.match(
    /^(https?:\/\/(?:www\.)?arrowtv\.[a-z0-9-]+)\/embed\/(movie|tv)\/([a-zA-Z0-9_-]+(?:\/\d+\/\d+)?)/i
  );
  if (arrowEmbedMatch) {
    return applyDynamicDomainMapping(`${arrowEmbedMatch[1]}/watch/${arrowEmbedMatch[2]}/${arrowEmbedMatch[3]}`);
  }
  // Fix broken AutoEmbed /embed/movie/{id} (404) -> /movie/imdb/{id} (200 OK)
  const autoEmbedMovieMatch = mappedUrl.match(
    /^https?:\/\/(?:www\.)?autoembed\.me\/embed\/movie\/(tt\d{6,10})/i
  );
  if (autoEmbedMovieMatch) {
    return applyDynamicDomainMapping(`https://autoembed.me/movie/imdb/${autoEmbedMovieMatch[1].toLowerCase()}`);
  }
  // Fix broken AutoEmbed /tv/imdb/{id}/{s}/{e} (404) -> /tv/imdb/{id}-{s}-{e} (200 OK)
  const autoEmbedTvMatch = mappedUrl.match(
    /^https?:\/\/(?:www\.)?autoembed\.me\/(?:embed\/)?tv(?:\/imdb)?\/(tt\d{6,10})\/(\d+)\/(\d+)/i
  );
  if (autoEmbedTvMatch) {
    return applyDynamicDomainMapping(`https://autoembed.me/tv/imdb/${autoEmbedTvMatch[1].toLowerCase()}-${autoEmbedTvMatch[2]}-${autoEmbedTvMatch[3]}`);
  }
  // Fix broken HDPlay4u /embed/movie/{id} or /movie/{id} (404) -> /{id} (200 OK)
  const hp4uBadMatch = mappedUrl.match(
    /^https?:\/\/(?:www\.)?hdplay4u\.(?:net|tv)\/(?:embed\/movie|embed\/tv|movie|tv)\/(tt\d{6,10})/i
  );
  if (hp4uBadMatch) {
    return applyDynamicDomainMapping(`https://hdplay4u.net/${hp4uBadMatch[1].toLowerCase()}`);
  }
  // Fix broken VidCore /embed/movie/{id} (404 on vidcore.to!) -> https://vidcore.to/movie/{id} (200 OK)
  const vidCoreBadMatch = mappedUrl.match(
    /^https?:\/\/(?:www\.)?vidcore\.(?:io|net|to)\/(?:embed\/)?(movie|tv)\/([a-zA-Z0-9_-]+(?:\/\d+\/\d+)?)/i
  );
  if (vidCoreBadMatch) {
    return applyDynamicDomainMapping(`https://vidcore.to/${vidCoreBadMatch[1]}/${vidCoreBadMatch[2]}`);
  }
  // Canonicalize redirected embed hosts directly to their active domains
  if (/^https?:\/\/(?:www\.)?vidcore\.(?:io|net)\//i.test(mappedUrl)) {
    return applyDynamicDomainMapping(mappedUrl.replace(/^(https?:\/\/)(?:www\.)?vidcore\.(?:io|net)\//i, '$1vidcore.to/'));
  }
  if (/^https?:\/\/(?:www\.)?vidfast\.pro\//i.test(mappedUrl)) {
    return applyDynamicDomainMapping(mappedUrl.replace(/^(https?:\/\/)(?:www\.)?vidfast\.pro\//i, '$1vidfast.vc/'));
  }
  if (/^https?:\/\/embed\.cinelite\.xyz\//i.test(mappedUrl)) {
    return applyDynamicDomainMapping(mappedUrl.replace(/^(https?:\/\/)embed\.cinelite\.xyz\//i, '$1embed.cinelite.st/'));
  }
  if (/^https?:\/\/(?:www\.)?hdplay4u\.tv\//i.test(mappedUrl)) {
    return applyDynamicDomainMapping(mappedUrl.replace(/^(https?:\/\/)(?:www\.)?hdplay4u\.tv\//i, '$1hdplay4u.net/'));
  }
  if (!DEAD_EMBED_HOST_RE.test(mappedUrl)) return mappedUrl;
  const info = extractImdbAndSeriesInfo(mappedUrl, fallbackImdbId);
  if (!info.imdbId) return mappedUrl;
  return applyDynamicDomainMapping(
    info.isSeries
      ? `https://vidprime.top/embed/tv/${info.imdbId}/${info.season}/${info.episode}`
      : `https://vidprime.top/embed/movie/${info.imdbId}`
  );
}

export function sanitizeEmbedServers(
  servers: import('../types/video.ts').EmbedServer[],
  fallbackImdbId?: string
): import('../types/video.ts').EmbedServer[] {
  const out: import('../types/video.ts').EmbedServer[] = [];
  const seen = new Set<string>();
  let detectedImdb = fallbackImdbId && /^tt\d{6,10}$/i.test(fallbackImdbId) ? fallbackImdbId.toLowerCase() : '';
  let detectedSeries = false;
  let hadDeadMirror = false;

  for (const s of servers) {
    const raw = (s?.embedUrl || '').trim();
    if (!raw || /youtube(?:-nocookie)?\.com|youtu\.be/i.test(`${raw} ${s.sourceUrl || ''}`)) {
      continue;
    }
    const info = extractImdbAndSeriesInfo(raw, detectedImdb);
    if (info.imdbId && !detectedImdb) detectedImdb = info.imdbId;
    if (info.isSeries) detectedSeries = true;

    // Route any raw AllrounderLive URLs to our ad-free/popup-free proxy
    if (/https?:\/\/(?:www\.)?(?:alrounderlive|allrounderlive)\.(?:in|live|com)\b/i.test(raw)) {
      const cleanUrl = rewriteDeadEmbedUrl(raw);
      if (!seen.has(cleanUrl)) {
        seen.add(cleanUrl);
        out.push({
          ...s,
          embedUrl: cleanUrl,
          sourceUrl: cleanUrl,
          sourceHost: 'cinepulse-proxy',
        });
      }
      continue;
    }

    // Drop dead/blocked hosts (nontongo.win, vidjoy.pro, multiembed.mov, etc.) and canonicalize redirected hosts
    if (DEAD_EMBED_HOST_RE.test(raw)) {
      hadDeadMirror = true;
      continue;
    }

    const normalizedUrl = rewriteDeadEmbedUrl(raw, detectedImdb);
    if (!seen.has(normalizedUrl)) {
      seen.add(normalizedUrl);
      out.push(normalizedUrl !== raw ? { ...s, embedUrl: normalizedUrl } : s);
    }
  }

  // If dead mirrors were dropped (or server list became empty) and we know the IMDb ID, inject verified 200 OK mirrors
  if ((hadDeadMirror || out.length === 0) && detectedImdb) {
    for (const m of buildVerifiedMovieMirrors(detectedImdb, detectedSeries)) {
      if (!seen.has(m.embedUrl)) {
        seen.add(m.embedUrl);
        out.push(m);
      }
    }
  }

  return out;
}

async function probeHealthyCinePulseOrigin(origin: string): Promise<boolean> {
  if (!origin || !/^https?:\/\//i.test(origin)) return false;
  try {
    const res = await fetch(`${origin.replace(/\/+$/, '')}/api/health?_t=${Date.now()}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(7500),
    });
    if (!res.ok) return false;
    const ctype = (res.headers.get('content-type') || '').toLowerCase();
    if (!ctype.includes('application/json')) return false;
    const data = (await res.json()) as { ok?: boolean; status?: string };
    return Boolean(data && data.ok === true && data.status === 'healthy');
  } catch {
    return false;
  }
}

export function isCloudBackendHealthy(): boolean {
  if (!isNativeCapacitorApp()) return true;
  return cloudBackendHealthy === true;
}

async function fetchRemoteDiscoveredOrigins(): Promise<string[]> {
  const discovered: string[] = [];
  const pushValid = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const norm = normalizeDomainToOrigin(raw);
    if (norm && /^https:\/\//i.test(norm) && !LEGACY_CLOUD_API_ORIGINS.has(norm) && !discovered.includes(norm)) {
      discovered.push(norm);
    }
  };
  const urls = [GITHUB_RUNTIME_CONFIG_URL, GITHUB_OTA_FALLBACK_MANIFEST];
  const results = await Promise.allSettled(
    urls.map((u) =>
      fetch(`${u}?_t=${Date.now()}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(4500),
      }).then((r) => (r.ok ? r.json() : null))
    )
  );
  for (const res of results) {
    if (res.status !== 'fulfilled' || !res.value || typeof res.value !== 'object') continue;
    const cfg = res.value as {
      apiOrigin?: unknown;
      serverUrl?: unknown;
      fallbackApiOrigins?: unknown;
    };
    pushValid(cfg.apiOrigin);
    pushValid(cfg.serverUrl);
    if (Array.isArray(cfg.fallbackApiOrigins)) {
      for (const item of cfg.fallbackApiOrigins) pushValid(item);
    }
  }
  return discovered;
}

export function resolveActiveCloudOrigin(): Promise<string> {
  if (!isNativeCapacitorApp()) {
    cloudBackendHealthy = true;
    return Promise.resolve(getBackendOrigin());
  }
  if (resolveCloudOriginPromise) return resolveCloudOriginPromise;

  const currentFallback = getBackendOrigin();
  const envOrigin = (import.meta as unknown as { env?: { VITE_API_BASE_URL?: string } })?.env
    ?.VITE_API_BASE_URL;

  resolveCloudOriginPromise = (async () => {
    const remoteOrigins = await fetchRemoteDiscoveredOrigins().catch(() => [] as string[]);
    const candidates = Array.from(
      new Set(
        [
          ...remoteOrigins,
          envOrigin || '',
          currentFallback,
          PUBLISHED_CLOUD_API_ORIGIN,
          DEFAULT_CLOUD_API_ORIGIN,
        ]
          .map((u) => u.trim().replace(/\/+$/, ''))
          .filter((u) => Boolean(u) && !LEGACY_CLOUD_API_ORIGINS.has(u))
      )
    );

    for (const candidate of candidates) {
      if (await probeHealthyCinePulseOrigin(candidate)) {
        const prev = resolvedHealthyCloudOrigin || currentFallback;
        resolvedHealthyCloudOrigin = candidate;
        cloudBackendHealthy = true;
        if (prev !== candidate) {
          if (prev) clearCatalogApiCaches();
          try {
            localStorage.setItem(BACKEND_ORIGIN_STORAGE_KEY, candidate);
          } catch {
            // Ignore storage write errors
          }
        }
        return candidate;
      }
    }
    cloudBackendHealthy = false;
    return currentFallback;
  })().finally(() => {
    const retryMs = cloudBackendHealthy ? 30_000 : 8_000;
    window.setTimeout(() => {
      resolveCloudOriginPromise = null;
    }, retryMs);
  });

  return resolveCloudOriginPromise;
}

export function getBackendOrigin(): string {
  if (resolvedHealthyCloudOrigin) {
    return resolvedHealthyCloudOrigin;
  }
  try {
    const saved = localStorage.getItem(BACKEND_ORIGIN_STORAGE_KEY)?.trim();
    if (saved && /^https?:\/\//i.test(saved)) {
      const clean = saved.replace(/\/+$/, '');
      if (!LEGACY_CLOUD_API_ORIGINS.has(clean)) {
        return clean;
      }
      localStorage.removeItem(BACKEND_ORIGIN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage read errors
  }
  const envOrigin = (import.meta as unknown as { env?: { VITE_API_BASE_URL?: string } })?.env
    ?.VITE_API_BASE_URL;
  if (envOrigin && /^https?:\/\//i.test(envOrigin)) {
    const cleanEnv = envOrigin.replace(/\/+$/, '');
    if (!LEGACY_CLOUD_API_ORIGINS.has(cleanEnv)) {
      return cleanEnv;
    }
  }
  if (typeof window !== 'undefined' && /^https?:$/i.test(window.location.protocol)) {
    const host = window.location.hostname.toLowerCase();
    // Never treat Capacitor's local https://localhost asset origin as the API server
    if (!isNativeCapacitorApp() || (host !== 'localhost' && host !== '127.0.0.1')) {
      return window.location.origin;
    }
  }
  return DEFAULT_CLOUD_API_ORIGIN;
}

export function apiUrl(path: string): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (isNativeCapacitorApp()) {
    return `${getBackendOrigin()}${cleanPath}`;
  }
  return cleanPath;
}

export function resolveMediaUrl(url: string): string {
  if (!url) return url;
  if (isNativeCapacitorApp()) {
    const localBase = getNativeLocalStreamBaseUrl();
    if (localBase) {
      if (url.startsWith('/api/stream/dm-hls/')) {
        return `${localBase}/dm-hls/${url.slice('/api/stream/dm-hls/'.length)}`;
      }
      if (url.startsWith('/api/stream/proxy?')) {
        return `${localBase}/proxy?${url.slice('/api/stream/proxy?'.length)}`;
      }
    }
    if (url.startsWith('/api/')) {
      const isHlsManifest =
        url.startsWith('/api/stream/hdplay/') ||
        url.startsWith('/api/stream/vidaraa/') ||
        url.startsWith('/api/stream/dm-hls/');
      const fullUrl = `${getBackendOrigin()}${url}`;
      if (isHlsManifest && !/[?&]abs=1(?:&|$)/.test(fullUrl)) {
        return `${fullUrl}${fullUrl.includes('?') ? '&' : '?'}abs=1`;
      }
      return fullUrl;
    }
  }
  return url;
}


export async function searchCinemetaExactImdbFallback(
  rawTitle: string,
  expectedYear?: string,
  isSeriesHint = false
): Promise<{ imdbId: string; isSeries: boolean; title: string; servers: import('../types/video.ts').EmbedServer[] } | null> {
  const cleanTitle = (rawTitle || '')
    .replace(/\b(?:s\d{1,2}(?:e\d{1,2})?|season\s*\d+|completed?|web\s*series|hindi|dubbed?|bollywood|hollywood|south|movie|film|audio|hq|hqcam|hdcam|camrip|hdts|hevc|esub|msub|clean|hdtc|hqhdtc|full\s*movie|full\s*series|4k|2160p|1080p|720p|480p|dual\s*audio|multi\s*audio|jiohotstar|netflix|prime\s*video|imax|v\d+)\b/gi, ' ')
    .replace(/\(\s*\d{4}\s*\)|\b(?:19\d{2}|20\d{2})\b/g, ' ')
    .replace(/[^a-zA-Z0-9\s:.-]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (cleanTitle.length < 2) return null;
  const order: Array<'series' | 'movie'> = isSeriesHint ? ['series', 'movie'] : ['movie', 'series'];
  const wantYear = (expectedYear || '').match(/\b(19\d{2}|20\d{2})\b/)?.[1] ?? '';

  for (const kind of order) {
    try {
      const url = `https://v3-cinemeta.strem.io/catalog/${kind}/top/search=${encodeURIComponent(cleanTitle)}.json`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5500) });
      if (!res.ok) continue;
      const data = (await res.json()) as { metas?: Array<{ id?: string; imdb_id?: string; name?: string; releaseInfo?: string; type?: string }> };
      const metas = Array.isArray(data.metas) ? data.metas : [];
      const normPhonetic = (t: string) =>
        t
          .toLowerCase()
          .replace(/aa/g, 'a')
          .replace(/oo/g, 'u')
          .replace(/ee/g, 'i')
          .replace(/[^a-z0-9]+/g, ' ')
          .trim();
      const wantNorm = normPhonetic(cleanTitle);
      const exact = metas.find((m) => {
        const imdb = String(m.imdb_id || m.id || '').trim().toLowerCase();
        if (!/^tt\d{6,10}$/.test(imdb)) return false;
        const mName = String(m.name || '').trim();
        const mNorm = normPhonetic(mName);
        const mBase = normPhonetic(mName.split(':')[0] || mName);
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
        const isSeries = kind === 'series' || exact.type === 'series';
        const mirrors = buildVerifiedMovieMirrors(imdbId, isSeries, '1', '1', false).filter(
          (srv) => !/(?:vidfast\.vc|vidcore\.io|netplayz\.top|rivestream\.app|rivo\.st)/i.test(srv.embedUrl)
        );
        return {
          imdbId,
          isSeries,
          title: String(exact.name || cleanTitle),
          servers: mirrors,
        };
      }
    } catch {
      // Try next media type cleanly
    }
  }
  return null;
}

export async function fetchDirectHdPlayFallback(options: {
  q?: string;
  cat?: string;
  letter?: string;
  year?: string;
  page?: number;
  preferDirectEmbeds?: boolean;
}): Promise<{ items: import('../types/video.ts').VideoItem[]; hasMore: boolean }> {
  const localBase = getNativeLocalStreamBaseUrl();
  if (!localBase) return { items: [], hasMore: false };
  try {
    const params = new URLSearchParams();
    const page = Math.max(1, options.page ?? 1);
    params.set('page', String(page));
    const qClean = (options.q || '').trim();
    const yearClean = (options.year || '').trim();
    if (/^\d{4}$/.test(yearClean)) {
      params.set('year', yearClean);
    }
    if (qClean) {
      params.set('q', qClean);
    } else {
      const cat = (options.cat || 'all').toLowerCase();
      if (cat === 'bollywood') params.set('industry', 'bollywood');
      else if (cat === 'hollywood') params.set('industry', 'hollywood');
      else if (cat === 'webseries') params.set('type', 'series');
      else if (cat === 'action') params.set('genre', 'action');
      else if (cat === 'thriller') params.set('genre', 'thriller');
      else if (cat === 'comedy') params.set('genre', 'comedy');
      else if (cat === 'horror') params.set('genre', 'horror');
      else if (cat === 'anime') params.set('genre', 'animation');
      else if (cat === 'punjabi') params.set('lang', 'pa');
      else if (cat === 'bhojpuri_movies') params.set('lang', 'bho');
      else params.set('lang', 'hi');
    }
    const res = await fetch(`${localBase}/hdplay-api?${params.toString()}`, {
      signal: AbortSignal.timeout(6500),
    });
    if (!res.ok) return { items: [], hasMore: false };
    const data = (await res.json()) as {
      pages?: number;
      items?: Array<{
        title?: string;
        imdb_id?: string;
        imdb?: string;
        key?: string;
        year?: string;
        runtime_minutes?: number | null;
        overview?: string;
        poster?: string;
        poster_url?: string;
        watch?: string;
        media_type?: string;
        genre_names?: string[];
      }>;
    };
    const rawItems = Array.isArray(data.items) ? data.items : [];
    const mapped: import('../types/video.ts').VideoItem[] = [];
    for (const raw of rawItems) {
      const title = (raw.title || '').trim();
      const imdb = (raw.imdb_id || raw.imdb || raw.key || '').trim();
      const watchPath = (raw.watch || '').trim();
      if (!title || isNonMovieTrailerOrNewsTitle(title) || (!imdb && !watchPath)) continue;
      const isSeries = raw.media_type === 'series' || watchPath.startsWith('/series/');
      const pathPart = watchPath || (isSeries ? `/series/${imdb}` : `/movie/${imdb}`);
      const cleanPath = pathPart.startsWith('/') ? pathPart : `/${pathPart}`;
      const genres = Array.isArray(raw.genre_names) ? raw.genre_names.join(' ').toLowerCase() : '';
      const category = isSeries
        ? 'Series'
        : genres.includes('animation')
        ? 'Animation'
        : genres.includes('sci-fi')
        ? 'Sci-Fi'
        : 'Hindi Dub';
      const mins = Number(raw.runtime_minutes || 0);
      const duration =
        mins > 0
          ? `${Math.floor(mins / 60)}h ${mins % 60}m`
          : isSeries
          ? 'Full Series'
          : 'Full Movie';
      const cleanImdb = /^tt\d{6,10}$/i.test(imdb) ? imdb.toLowerCase() : '';
      const idSlug = (cleanImdb || imdb || cleanPath.replace(/[^a-zA-Z0-9]+/g, '-')).toLowerCase();
      const hlsServer: import('../types/video.ts').EmbedServer | null = cleanImdb
        ? {
            id: `srv-hp4u-hls-${idSlug}`,
            label: 'Server 1 · Direct HLS (Multi-Audio · No Block)',
            embedUrl: `/api/stream/hdplay/${encodeURIComponent(cleanImdb)}.m3u8${isSeries ? '?s=1&ep=1' : ''}`,
            sourceUrl: `https://hdplay4u.net${cleanPath}`,
            sourceHost: 'openframe-direct',
            kind: 'video',
            quality: '1080p',
            codec: 'HLS',
          }
        : null;
      const directEmbedMirrors: import('../types/video.ts').EmbedServer[] = cleanImdb
        ? buildVerifiedMovieMirrors(cleanImdb, isSeries, '1', '1')
        : [];
      const servers: import('../types/video.ts').EmbedServer[] = cleanImdb
        ? options.preferDirectEmbeds
          ? [...directEmbedMirrors, ...(hlsServer ? [hlsServer] : [])]
          : [...(hlsServer ? [hlsServer] : []), ...directEmbedMirrors]
        : [
            {
              id: `srv-hp4u-${idSlug}`,
              label: 'Server 1 · HD Stream',
              embedUrl: `https://hdplay4u.net${cleanPath}?embed=1`,
              sourceUrl: `https://hdplay4u.net${cleanPath}`,
              sourceHost: 'hdplay4u.net',
              kind: 'iframe',
              quality: '1080p',
            },
          ];
      mapped.push({
        id: `hp4u-${idSlug}`,
        title,
        year: raw.year || '2026',
        category,
        duration,
        channel: 'HD Cinema · 1080p',
        imdbId: cleanImdb || undefined,
        servers,
        downloads: [],
        posterUrl: raw.poster || raw.poster_url || undefined,
        fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
        description: raw.overview || `${title} — Watch full HD stream directly inside CinePulse.`,
        addedAt: '2026-12-15',
        published: true,
      });
    }
    const pages = Number(data.pages || 1);
    return { items: mapped, hasMore: page < pages && mapped.length > 0 };
  } catch {
    return { items: [], hasMore: false };
  }
}

export async function searchArchiveHindiDirectFallback(
  query: string,
  limit = 4
): Promise<Array<{ id: string; label: string; embedUrl: string; sourceUrl: string; sourceHost: string; kind: 'video' | 'iframe'; quality: string; codec?: string }>> {
  const cleanQ = query.replace(/[()[\]{}:"]/g, ' ').replace(/\b(19\d{2}|20\d{2}|hindi|dubbed|full\s*movie|1080p|720p|480p|hd)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  if (cleanQ.length < 2) return [];
  try {
    const q = `mediatype:movies AND (${cleanQ}) AND (hindi OR bollywood OR "hindi dubbed" OR hindustani OR "dual audio")`;
    const res = await fetch(
      `https://archive.org/advancedsearch.php?q=${encodeURIComponent(q)}&fl[]=identifier,title,language,description&sort[]=downloads+desc&rows=${Math.max(6, limit * 3)}&output=json`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      response?: { docs?: Array<{ identifier?: string; title?: string; language?: string | string[]; description?: string | string[] }> };
    };
    const docs = (Array.isArray(data?.response?.docs) ? data.response!.docs : []).filter(
      (d) => {
        if (!d.identifier || !d.title) return false;
        if (isNonMovieTrailerOrNewsTitle(d.title)) return false;
        if (/youtube-|mirrortube|trailer|gameplay|jukebox|ost|song|music|soundtrack|shemaroo/i.test(d.identifier)) return false;
        if (!isStrictTitleMatch(d.title, query)) return false;
        const langText = Array.isArray(d.language) ? d.language.join(' ') : String(d.language || '');
        const descText = Array.isArray(d.description) ? d.description.join(' ') : String(d.description || '');
        const combined = `${d.title} ${d.identifier} ${langText} ${descText}`;
        if (/\b(english\s*only|only\s*english|chinese\s*only|mandarin|cantonese|korean\s*only|japanese\s*only|no\s*hindi)\b/i.test(combined) && !/\bhindi|hin|bollywood|hindustani\b/i.test(combined)) {
          return false;
        }
        return /\bhindi|hin|bollywood|hindustani|bhojpuri\b/i.test(combined);
      }
    );
    const servers: Array<{ id: string; label: string; embedUrl: string; sourceUrl: string; sourceHost: string; kind: 'video' | 'iframe'; quality: string; codec?: string }> = [];
    for (const d of docs.slice(0, limit)) {
      const id = (d.identifier || '').trim();
      if (!id) continue;
      try {
        const filesRes = await fetch(`https://archive.org/metadata/${encodeURIComponent(id)}/files`, {
          signal: AbortSignal.timeout(3500),
        });
        if (!filesRes.ok) continue;
        const filesJson = (await filesRes.json()) as {
          result?: Array<{ name?: string; size?: string; height?: string; format?: string; length?: string | number }>;
        };
        const mediaFiles = (filesJson.result ?? []).filter(
          (f) => typeof f.name === 'string' && /\.(mp4|webm|m4v)$/i.test(f.name) && !/trailer|teaser|sample|promo/i.test(f.name)
        );
        if (mediaFiles.length === 0) continue;
        const featureFiles = mediaFiles.filter((f) => {
          const fname = String(f.name || '').toLowerCase();
          if (/\b(song|ost|jukebox|audio|music|trailer|teaser|clip|scene|promo|shemaroo)\b/i.test(fname)) return false;
          const lenSec = Number((f as { length?: string | number }).length);
          if (Number.isFinite(lenSec) && lenSec > 0 && lenSec < 1800) return false;
          const sz = Number(f.size);
          return !sz || sz >= 120 * 1024 * 1024;
        });
        if (featureFiles.length === 0) continue;
        const ranked = featureFiles
          .map((f) => {
            const name = f.name!;
            const codec = detectStreamCodecTag(`${name} ${f.format || ''}`);
            const h = Number(f.height) || (/360|512kb/i.test(name) ? 360 : /480/i.test(name) ? 480 : 720);
            const mb = Number(f.size) > 0 ? Math.round(Number(f.size) / (1024 * 1024)) : 500;
            const codecBonus = codec === 'AV1' ? -150 : codec === 'VP9' ? -120 : codec === 'HEVC' ? -80 : 0;
            return { name, codec, h, mb, score: (h <= 480 ? h : h + 900) + mb + codecBonus };
          })
          .sort((a, b) => a.score - b.score);
        const best = ranked[0];
        if (!best) continue;
        const qLabel = best.h <= 360 ? '360p' : best.h <= 480 ? '480p' : `${best.h}p`;
        servers.push({
          id: `srv-ia-mp4-${id}`,
          label: `Fast ${best.codec} · ${qLabel}${best.mb < 2000 ? ` (${best.mb} MB)` : ''}`,
          embedUrl: `https://archive.org/download/${encodeURIComponent(id)}/${best.name.split('/').map(encodeURIComponent).join('/')}`,
          sourceUrl: `https://archive.org/details/${encodeURIComponent(id)}`,
          sourceHost: 'archive.org',
          kind: 'video',
          quality: qLabel,
          codec: best.codec,
        });
      } catch {
        // Ignore unverified archive item
      }
    }
    return servers;
  } catch {
    return [];
  }
}

export function wsUrl(path: string): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (isNativeCapacitorApp()) {
    const origin = getBackendOrigin();
    if (origin) {
      return `${origin.replace(/^http/i, 'ws')}${cleanPath}`;
    }
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${cleanPath}`;
}

export function getInviteBaseOrigin(): string {
  const customDomain = getSharedCustomDomain();
  if (customDomain && /^https?:\/\//i.test(customDomain)) {
    return customDomain;
  }
  if (typeof window !== 'undefined' && /^https?:$/i.test(window.location.protocol)) {
    const host = window.location.hostname.toLowerCase();
    if (!isNativeCapacitorApp() && host !== 'localhost' && host !== '127.0.0.1') {
      return window.location.origin;
    }
  }
  const saved = getSavedBackendOrigin();
  if (saved && /^https?:\/\//i.test(saved)) {
    return saved;
  }
  return getBackendOrigin() || DEFAULT_CLOUD_API_ORIGIN;
}

const prewarmedKeys = new Set<string>();
export function prewarmStreamForVideo(
  servers?: Array<{ embedUrl?: string; sourceUrl?: string; kind?: string }>
): void {
  if (!servers || servers.length === 0 || typeof window === 'undefined') return;
  if (getSavedDataSaverMode() === 'on') return;
  const isPrewarmable = (target: string) =>
    Boolean(target) &&
    (target.startsWith('/api/vegamovies/stream') ||
      target.startsWith('/api/filmyfly/stream') ||
      target.startsWith('/api/hdhub4u/stream') ||
      target.startsWith('/api/stream/dm-hls/') ||
      target.startsWith('/api/stream/hdplay/') ||
      target.startsWith('/api/stream/vidaraa/') ||
      /archive\.org|dailymotion\.com|dai\.ly|\.(mp4|m3u8|webm)(\?|$)/i.test(target));

  const targets: string[] = [];
  const seen = new Set<string>();
  const ordered = [
    ...servers.filter((s) => s.kind === 'video'),
    ...servers.filter((s) => s.kind !== 'video'),
  ];
  for (const srv of ordered) {
    const target = (srv?.embedUrl || srv?.sourceUrl || '').trim();
    if (!target || seen.has(target) || !isPrewarmable(target)) continue;
    seen.add(target);
    targets.push(target);
    if (targets.length >= 2) break;
  }

  if (targets.length === 0) return;
  if (prewarmedKeys.size > 240) prewarmedKeys.clear();
  for (const target of targets) {
    if (prewarmedKeys.has(target)) continue;
    prewarmedKeys.add(target);
    try {
      void fetch(apiUrl(`/api/stream/prewarm?url=${encodeURIComponent(target)}`), {
        keepalive: true,
      }).catch(() => {});
    } catch {
      // Ignore prewarm network failure
    }
  }
}

export function buildInviteUrl(params: Record<string, string | undefined>): string {
  const base = getInviteBaseOrigin();
  const partyCode = params.party?.trim();
  const watchId = params.watch?.trim();
  let pathname = '/';
  if (partyCode) {
    pathname = `/party/${encodeURIComponent(partyCode)}`;
  } else if (watchId) {
    pathname = `/watch/${encodeURIComponent(watchId)}`;
  }
  const url = new URL(pathname, base);
  for (const [k, v] of Object.entries(params)) {
    if (partyCode && k === 'party') continue;
    if (watchId && !partyCode && k === 'watch') continue;
    if (typeof v === 'string' && v.trim()) {
      url.searchParams.set(k, v.trim());
    }
  }
  return url.toString();
}

export interface ParsedAppInviteLink {
  partyCode?: string;
  movieId?: string;
  movieTitle?: string;
  connectUserId?: string;
  connectName?: string;
}

export function isWatchPartySyncSupported(kind: 'video' | 'iframe', embedUrl?: string): {
  supported: boolean;
  mode: 'direct' | 'youtube-api' | 'unsupported-iframe';
  reason: string;
} {
  if (kind === 'video') {
    return {
      supported: true,
      mode: 'direct',
      reason: 'Real-time play, pause, and seek sync is active.',
    };
  }
  const raw = (embedUrl || '').trim().toLowerCase();
  if (raw.includes('youtube.com/embed/') || raw.includes('youtube-nocookie.com/embed/')) {
    return {
      supported: true,
      mode: 'youtube-api',
      reason: 'Official YouTube IFrame API sync enabled when JS API is allowed.',
    };
  }
  return {
    supported: false,
    mode: 'unsupported-iframe',
    reason: 'This cross-origin embed player does not expose playback controls for automatic sync. Chat, voice, and video call remain synced.',
  };
}

export function parseAppInviteLink(rawInput: string): ParsedAppInviteLink | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const normalizeParty = (raw: string | null | undefined): string | undefined => {
    if (!raw) return undefined;
    const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    return clean.length >= 4 ? clean : undefined;
  };
  const normalizeMovieId = (raw: string | null | undefined): string | undefined => {
    if (!raw) return undefined;
    const clean = raw.trim().slice(0, 180);
    return clean.length >= 2 && /^[a-zA-Z0-9._:-]+$/.test(clean) ? clean : undefined;
  };
  const normalizeTitle = (raw: string | null | undefined): string | undefined => {
    if (!raw) return undefined;
    const clean = raw.trim().slice(0, 120);
    return clean.length >= 1 ? clean : undefined;
  };

  // Support custom scheme links: cinepulse://party/CODE?movie=ID or cinepulse://watch/ID
  const customSchemeMatch = trimmed.match(/^cinepulse:\/\/(party|watch)\/([A-Za-z0-9._:-]+)(?:\?(.*))?$/i);
  if (customSchemeMatch) {
    const action = customSchemeMatch[1].toLowerCase();
    const target = customSchemeMatch[2];
    const sp = new URLSearchParams(customSchemeMatch[3] || '');
    if (action === 'party') {
      const partyCode = normalizeParty(target);
      if (partyCode) {
        return {
          partyCode,
          movieId: normalizeMovieId(sp.get('movie') || sp.get('watch') || sp.get('m')),
          movieTitle: normalizeTitle(sp.get('title')),
        };
      }
    } else if (action === 'watch') {
      const movieId = normalizeMovieId(target);
      if (movieId) return { movieId, movieTitle: normalizeTitle(sp.get('title')) };
    }
  }

  // Try structured URL parsing first (handles HTTPS App Links, /party/CODE, ?party=...&movie=...&title=...)
  try {
    const candidateUrl = trimmed.startsWith('?')
      ? `${getInviteBaseOrigin()}/${trimmed}`
      : /^https?:\/\//i.test(trimmed)
      ? trimmed
      : trimmed.includes('?') || trimmed.includes('localhost/') || trimmed.startsWith('/')
      ? `https://${trimmed.replace(/^\/+/, '')}`
      : trimmed;
    const parsed = new URL(candidateUrl, getInviteBaseOrigin());

    const pathPartyMatch = parsed.pathname.match(/^\/party\/([A-Za-z0-9_-]{4,16})\/?$/i);
    const pathWatchMatch = parsed.pathname.match(/^\/watch\/([A-Za-z0-9._:-]{2,180})\/?$/i);
    const partyCode = normalizeParty(parsed.searchParams.get('party') || pathPartyMatch?.[1]);
    const movieId = normalizeMovieId(
      parsed.searchParams.get('movie') ||
        parsed.searchParams.get('watch') ||
        parsed.searchParams.get('m') ||
        pathWatchMatch?.[1]
    );
    const movieTitle = normalizeTitle(parsed.searchParams.get('title'));
    const connect = parsed.searchParams.get('connect')?.trim();
    const connectName = parsed.searchParams.get('name')?.trim();

    if (partyCode) {
      return {
        partyCode,
        ...(movieId ? { movieId } : {}),
        ...(movieTitle ? { movieTitle } : {}),
      };
    }
    if (movieId && (parsed.searchParams.has('watch') || parsed.searchParams.has('movie') || pathWatchMatch)) {
      return {
        movieId,
        ...(movieTitle ? { movieTitle } : {}),
      };
    }
    if (connect && connect.length >= 3 && connect.length <= 64) {
      return {
        connectUserId: connect,
        connectName: connectName ? connectName.slice(0, 28) : undefined,
      };
    }
  } catch {
    // Allow fallback regex / direct code entry
  }

  const partyQueryMatch = trimmed.match(/[?&]party=([A-Za-z0-9_-]{4,16})/i);
  if (partyQueryMatch?.[1]) {
    const cleanParty = normalizeParty(partyQueryMatch[1]);
    const movieMatch = trimmed.match(/[?&](?:movie|watch|m)=([A-Za-z0-9._:-]{2,180})/i);
    const titleMatch = trimmed.match(/[?&]title=([^&\s]+)/i);
    let decodedTitle: string | undefined;
    if (titleMatch?.[1]) {
      try {
        decodedTitle = decodeURIComponent(titleMatch[1].replace(/\+/g, ' ')).slice(0, 120);
      } catch {}
    }
    if (cleanParty) {
      return {
        partyCode: cleanParty,
        movieId: normalizeMovieId(movieMatch?.[1]),
        movieTitle: decodedTitle,
      };
    }
  }

  const connectQueryMatch = trimmed.match(/[?&]connect=([A-Za-z0-9_-]{3,64})/i);
  if (connectQueryMatch?.[1]) {
    const nameMatch = trimmed.match(/[?&]name=([^&\s]+)/i);
    let decodedName: string | undefined;
    if (nameMatch?.[1]) {
      try {
        decodedName = decodeURIComponent(nameMatch[1].replace(/\+/g, ' ')).slice(0, 28);
      } catch {
        decodedName = nameMatch[1].slice(0, 28);
      }
    }
    return {
      connectUserId: connectQueryMatch[1],
      connectName: decodedName,
    };
  }

  const digitsOnly = trimmed.replace(/\D/g, '');
  if (digitsOnly.length === 6 && digitsOnly === trimmed.replace(/[\s-]+/g, '')) {
    return { partyCode: digitsOnly };
  }
  if (/^[A-Z0-9]{4,12}$/i.test(trimmed) && !trimmed.startsWith('of-')) {
    return { partyCode: trimmed.toUpperCase() };
  }
  if (/^of-[a-z0-9-]+$/i.test(trimmed)) {
    return { connectUserId: trimmed };
  }
  return null;
}

export async function applyWebRtcBitrateCap(
  pc: RTCPeerConnection,
  lowData: boolean
): Promise<void> {
  try {
    const audioMaxBps = lowData ? 24_000 : 40_000;
    const videoMaxBps = lowData ? 160_000 : 420_000;
    for (const sender of pc.getSenders()) {
      const kind = sender.track?.kind;
      if (!kind || typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
        continue;
      }
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      if (kind === 'audio') {
        params.encodings[0].maxBitrate = audioMaxBps;
      } else if (kind === 'video') {
        params.encodings[0].maxBitrate = videoMaxBps;
        if (lowData) {
          params.encodings[0].scaleResolutionDownBy = 1.5;
        }
      }
      await sender.setParameters(params).catch(() => {});
    }
  } catch {
    // Ignore unsupported browser RTCRtpSender parameter adjustments
  }
}

export async function copyTextSafe(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback for restricted iframes / WebViews
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function getSavedDataSaverMode(): DataSaverMode {
  try {
    const v = localStorage.getItem(DATA_SAVER_STORAGE_KEY);
    if (v === 'on' || v === 'off' || v === 'auto') return v;
  } catch {
    // Ignore storage failure
  }
  return 'on';
}

export function setSavedDataSaverMode(mode: DataSaverMode): void {
  try {
    localStorage.setItem(DATA_SAVER_STORAGE_KEY, mode);
  } catch {
    // Ignore storage failure
  }
}

export function detectSlowNetwork(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (
    navigator as unknown as {
      connection?: { saveData?: boolean; effectiveType?: string; type?: string; downlink?: number; rtt?: number };
    }
  ).connection;
  const isTouchMobile =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  if (!conn) return isTouchMobile;
  if (conn.saveData) return true;
  if (conn.type === 'cellular') return true;
  if (
    conn.effectiveType === 'slow-2g' ||
    conn.effectiveType === '2g' ||
    conn.effectiveType === '3g'
  ) {
    return true;
  }
  if (typeof conn.downlink === 'number' && conn.downlink > 0 && conn.downlink < 6.0) {
    return true;
  }
  if (typeof conn.rtt === 'number' && conn.rtt > 220) {
    return true;
  }
  if (isTouchMobile && conn.type !== 'wifi' && conn.type !== 'ethernet') {
    return true;
  }
  return false;
}

export function isEffectiveDataSaver(mode: DataSaverMode): boolean {
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  return detectSlowNetwork();
}

export function optimizePosterUrl(url: string | undefined, dataSaver: boolean): string | undefined {
  if (!url) return url;
  const resolved = url.startsWith('/api/') ? resolveMediaUrl(url) : url;
  if (resolved.includes('image.tmdb.org/t/p/')) {
    const targetSize = dataSaver ? '/t/p/w342/' : '/t/p/w500/';
    return resolved.replace(/\/t\/p\/(?:original|w780|w500|w342|w185)\//i, targetSize);
  }
  if (/(?:m\.media-amazon\.com|ia\.media-imdb\.com)\/images\//i.test(resolved)) {
    const targetW = dataSaver ? 320 : 500;
    return resolved.replace(/\._V1_.*?\.(jpg|jpeg|webp|png)$/i, `._V1_UX${targetW}_.$1`);
  }
  if (!dataSaver) return resolved;
  // Use YouTube lightweight mqdefault (320x180, ~65% less data than hqdefault/maxresdefault)
  if (resolved.includes('i.ytimg.com/vi/')) {
    return resolved.replace(/\/(maxresdefault|sddefault|hqdefault)\.jpg/i, '/mqdefault.jpg');
  }
  return resolved;
}

export function optimizeEmbedUrl(url: string, dataSaver: boolean): string {
  if (!url) return url;
  const slow = dataSaver || detectSlowNetwork();
  try {
    const parsed = new URL(url, window.location.origin);
    if (
      parsed.hostname.includes('youtube-nocookie.com') ||
      parsed.hostname.includes('youtube.com')
    ) {
      parsed.searchParams.set('playsinline', '1');
      if (slow && !parsed.searchParams.has('vq')) {
        parsed.searchParams.set('vq', 'medium');
      }
      return parsed.toString();
    }
    if (parsed.hostname.includes('dailymotion.com')) {
      if (!parsed.searchParams.has('quality')) {
        parsed.searchParams.set('quality', slow ? '360' : '480');
      }
      return parsed.toString();
    }
  } catch {
    return url;
  }
  return url;
}

export function readApiCache<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(`${API_CACHE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; schema?: string; origin?: string; data?: T };
    if (!parsed || typeof parsed.savedAt !== 'number' || !parsed.data) return null;
    // Auto-reject caches from older schema versions or different backend origins
    if (parsed.schema && parsed.schema !== CACHE_SCHEMA_VERSION) return null;
    const activeOrigin = getBackendOrigin();
    if (parsed.origin && activeOrigin && parsed.origin !== activeOrigin) return null;
    // Retain up to 48 hours for offline / slow-net instant startup
    if (Date.now() - parsed.savedAt > 48 * 60 * 60 * 1000) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

export function writeApiCache<T>(key: string, data: T): void {
  try {
    localStorage.setItem(
      `${API_CACHE_PREFIX}${key}`,
      JSON.stringify({ savedAt: Date.now(), schema: CACHE_SCHEMA_VERSION, origin: getBackendOrigin(), data })
    );
  } catch {
    // Ignore quota limits
  }
}

export function syncCatalogRevisionCache(serverRevision: number): boolean {
  try {
    if (!Number.isFinite(serverRevision) || serverRevision <= 0) return false;
    const prev = Number(localStorage.getItem(LAST_CATALOG_REV_STORAGE_KEY) || '0');
    if (prev > 0 && serverRevision > prev) {
      clearCatalogApiCaches();
      localStorage.setItem(LAST_CATALOG_REV_STORAGE_KEY, String(serverRevision));
      return true;
    }
    if (serverRevision > prev) {
      localStorage.setItem(LAST_CATALOG_REV_STORAGE_KEY, String(serverRevision));
    }
  } catch {
    // Ignore storage error
  }
  return false;
}

const DESKTOP_MODE_STORAGE_KEY = 'openframe_desktop_mode_v3';

interface OpenFrameNativeBridge {
  setImmersiveMode?: (enabled: boolean) => void;
  setDesktopMode?: (enabled: boolean) => void;
  isSystemPipSupported?: () => boolean;
  setPlaybackActiveForPip?: (active: boolean) => void;
  enterSystemPipMode?: () => boolean;
  hasYoutubeEngine?: () => boolean;
  hasAdmobEngine?: () => boolean;
  isDebugAdMode?: () => boolean;
  setAdmobAppOpenId?: (unitId: string) => void;
  setAdmobInterstitialId?: (unitId: string) => void;
  setAdmobRewardedId?: (unitId: string) => void;
  setAdmobBannerId?: (unitId: string) => void;
  getAdmobStatus?: () => string;
  isAdmobInterstitialReady?: () => boolean;
  isAdmobRewardedReady?: () => boolean;
  showAdmobInterstitial?: () => boolean;
  showAdmobInterstitialPod?: (ignoreCooldown: boolean) => boolean;
  showAdmobRewarded?: () => boolean;
  showInlineBannerAd?: (
    left: number,
    top: number,
    width: number,
    height: number,
    viewportWidth: number,
    viewportHeight: number,
    adIndex: number,
    adTotal: number,
    durationSec: number,
    skipAfterSec: number,
    badgeLabel: string
  ) => boolean;
  updateInlineBannerBounds?: (
    left: number,
    top: number,
    width: number,
    height: number,
    viewportWidth: number,
    viewportHeight: number,
    visible: boolean
  ) => void;
  hideInlineBannerAd?: () => void;
  supportsOtaBundle?: () => boolean;
  getOtaBuildNumber?: () => number;
  getOtaVersion?: () => string;
  downloadAndApplyOta?: (manifestUrl: string, targetBuild: number, targetVersion: string) => void;
  getLocalStreamBaseUrl?: () => string;
  openYoutubePlayer?: (
    videoId: string,
    left: number,
    top: number,
    width: number,
    height: number,
    viewportWidth: number,
    viewportHeight: number,
    isFullDisplay: boolean,
    fillCover: boolean
  ) => void;
  updateYoutubeBounds?: (
    left: number,
    top: number,
    width: number,
    height: number,
    viewportWidth: number,
    viewportHeight: number,
    visible: boolean,
    isFullDisplay: boolean,
    fillCover: boolean
  ) => void;
  closeYoutubePlayer?: () => void;
  openYoutubeLogin?: () => void;
  openFullYoutubeBackup?: (queryOrVideoId: string) => void;
  launchExternalYoutubeApp?: (videoId: string) => void;
  consumePendingDeepLink?: () => string;
}

function getNativeBridge(): OpenFrameNativeBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { OpenFrameNative?: OpenFrameNativeBridge }).OpenFrameNative;
}

export function consumePendingNativeDeepLink(): string | null {
  try {
    const val = getNativeBridge()?.consumePendingDeepLink?.()?.trim();
    return val ? val : null;
  } catch {
    return null;
  }
}

export function getNativeLocalStreamBaseUrl(): string {
  try {
    return getNativeBridge()?.getLocalStreamBaseUrl?.()?.trim() || '';
  } catch {
    return '';
  }
}

export function hasNativeYoutubeEngine(): boolean {
  try {
    return Boolean(getNativeBridge()?.hasYoutubeEngine?.());
  } catch {
    return false;
  }
}

export function hasNativeAdmobEngine(): boolean {
  try {
    return Boolean(getNativeBridge()?.hasAdmobEngine?.());
  } catch {
    return false;
  }
}

export function isNativeDebugAdMode(): boolean {
  try {
    return Boolean(getNativeBridge()?.isDebugAdMode?.());
  } catch {
    return false;
  }
}

export function getNativeAdmobStatus(): string {
  try {
    const bridge = getNativeBridge();
    if (!bridge?.hasAdmobEngine?.()) return 'Update CinePulse to the latest version for live ads';
    return bridge.getAdmobStatus?.() || 'AdMob SDK installed';
  } catch {
    return 'Status unavailable';
  }
}

export function syncNativeAdmobInterstitialId(unitId?: string): void {
  if (!unitId) return;
  try {
    getNativeBridge()?.setAdmobInterstitialId?.(unitId.trim());
  } catch {
    // Ignore outside native APK
  }
}

export function syncNativeAdmobAppOpenId(unitId?: string): void {
  try {
    getNativeBridge()?.setAdmobAppOpenId?.((unitId ?? '').trim());
  } catch {
    // Ignore outside native APK
  }
}

export function syncNativeAdmobRewardedId(unitId?: string): void {
  if (!unitId) return;
  try {
    getNativeBridge()?.setAdmobRewardedId?.(unitId.trim());
  } catch {
    // Ignore outside native APK
  }
}

export function syncNativeAdmobBannerId(unitId?: string): void {
  try {
    getNativeBridge()?.setAdmobBannerId?.((unitId ?? '').trim());
  } catch {
    // Ignore outside native APK
  }
}

export function hasNativeInlineBannerEngine(): boolean {
  try {
    const bridge = getNativeBridge();
    return Boolean(bridge?.hasAdmobEngine?.() && typeof bridge.showInlineBannerAd === 'function');
  } catch {
    return false;
  }
}

export function updateNativeInlineBannerBounds(
  rect: { left: number; top: number; width: number; height: number },
  visible: boolean
): void {
  try {
    getNativeBridge()?.updateInlineBannerBounds?.(
      rect.left,
      rect.top,
      rect.width,
      rect.height,
      window.innerWidth || 1,
      window.innerHeight || 1,
      visible
    );
  } catch {
    // Ignore outside native APK
  }
}

export function hideNativeInlineBannerAd(): void {
  try {
    getNativeBridge()?.hideInlineBannerAd?.();
  } catch {
    // Ignore outside native APK
  }
}

export function showNativeInlineBannerAd(params: {
  rect: { left: number; top: number; width: number; height: number };
  adIndex: number;
  adTotal: number;
  durationSec: number;
  skipAfterSec: number;
  badgeLabel?: string;
}): Promise<boolean> {
  const bridge = getNativeBridge();
  if (!bridge?.hasAdmobEngine?.() || !bridge.showInlineBannerAd) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const win = window as unknown as {
      __openframeOnInlineBannerClosed?: (shown: boolean) => void;
    };
    let settled = false;
    const finish = (shown: boolean) => {
      if (settled) return;
      settled = true;
      delete win.__openframeOnInlineBannerClosed;
      resolve(shown);
    };
    const timeoutMs = Math.max(20_000, (params.durationSec + 12) * 1000);
    const timer = window.setTimeout(() => {
      hideNativeInlineBannerAd();
      finish(false);
    }, timeoutMs);
    win.__openframeOnInlineBannerClosed = (shown: boolean) => {
      window.clearTimeout(timer);
      finish(Boolean(shown));
    };
    try {
      const triggered = Boolean(
        bridge.showInlineBannerAd?.(
          params.rect.left,
          params.rect.top,
          params.rect.width,
          params.rect.height,
          window.innerWidth || 1,
          window.innerHeight || 1,
          params.adIndex,
          params.adTotal,
          params.durationSec,
          params.skipAfterSec,
          params.badgeLabel ?? ''
        )
      );
      if (!triggered) {
        window.clearTimeout(timer);
        finish(false);
      }
    } catch {
      window.clearTimeout(timer);
      finish(false);
    }
  });
}

export function showNativeAdmobRewardedWithResult(): Promise<{ shown: boolean; earned: boolean }> {
  const bridge = getNativeBridge();
  if (!bridge?.hasAdmobEngine?.() || !bridge.showAdmobRewarded) {
    return Promise.resolve({ shown: false, earned: false });
  }
  return new Promise((resolve) => {
    const win = window as unknown as {
      __openframeOnAdmobRewardedClosed?: (shown: boolean, earned?: boolean) => void;
    };
    let settled = false;
    const finish = (shown: boolean, earned: boolean) => {
      if (settled) return;
      settled = true;
      delete win.__openframeOnAdmobRewardedClosed;
      resolve({ shown, earned });
    };
    const timer = window.setTimeout(() => finish(false, false), 90_000);
    win.__openframeOnAdmobRewardedClosed = (shown: boolean, earned?: boolean) => {
      window.clearTimeout(timer);
      finish(Boolean(shown), Boolean(earned));
    };
    try {
      const triggered = Boolean(bridge.showAdmobRewarded?.());
      if (!triggered) {
        window.clearTimeout(timer);
        finish(false, false);
      }
    } catch {
      window.clearTimeout(timer);
      finish(false, false);
    }
  });
}

export async function showNativeAdmobRewarded(): Promise<boolean> {
  const res = await showNativeAdmobRewardedWithResult();
  return res.shown;
}

export function showNativeAdmobInterstitial(ignoreCooldown = false): Promise<boolean> {
  const bridge = getNativeBridge();
  if (!bridge?.hasAdmobEngine?.() || (!bridge.showAdmobInterstitialPod && !bridge.showAdmobInterstitial)) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const win = window as unknown as {
      __openframeOnAdmobClosed?: (shown: boolean) => void;
    };
    let settled = false;
    const finish = (shown: boolean) => {
      if (settled) return;
      settled = true;
      delete win.__openframeOnAdmobClosed;
      resolve(shown);
    };
    const timer = window.setTimeout(() => finish(false), 65000);
    win.__openframeOnAdmobClosed = (shown: boolean) => {
      window.clearTimeout(timer);
      finish(Boolean(shown));
    };
    try {
      const triggered = bridge.showAdmobInterstitialPod
        ? Boolean(bridge.showAdmobInterstitialPod(ignoreCooldown))
        : Boolean(bridge.showAdmobInterstitial?.());
      if (!triggered) {
        window.clearTimeout(timer);
        finish(false);
      }
    } catch {
      window.clearTimeout(timer);
      finish(false);
    }
  });
}

export function hasNativeOtaEngine(): boolean {
  try {
    return Boolean(getNativeBridge()?.supportsOtaBundle?.());
  } catch {
    return false;
  }
}

export function getNativeOtaBuildNumber(): number {
  try {
    const raw = Number(getNativeBridge()?.getOtaBuildNumber?.() ?? 0);
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  } catch {
    return 0;
  }
}

export function getInstalledBuildNumber(): number {
  return Math.max(OPENFRAME_BUILD_NUMBER, getNativeOtaBuildNumber());
}

export function triggerNativeOtaUpdate(
  release: AppReleaseInfo,
  onProgress?: (percent: number, status: string) => void
): Promise<{ ok: boolean; message: string }> {
  const bridge = getNativeBridge();
  if (!bridge?.supportsOtaBundle?.() || !bridge.downloadAndApplyOta) {
    return Promise.resolve({ ok: false, message: 'Native OTA engine unavailable' });
  }

  const installedBuild = getInstalledBuildNumber();
  const hasNewHash = Boolean(release.distHash && release.distHash !== getAppliedDistHash());
  if (release.buildNumber <= installedBuild && !hasNewHash) {
    return Promise.resolve({ ok: true, message: 'Already running latest build.' });
  }

  const safeManifestUrl = sanitizeOtaManifestUrl(release.otaManifestUrl);
  const activeOrigin = resolvedHealthyCloudOrigin || DEFAULT_CLOUD_API_ORIGIN;
  const rawCandidates = [
    safeManifestUrl || '',
    GITHUB_OTA_FALLBACK_MANIFEST,
    apiUrl('/api/ota/manifest'),
    `${activeOrigin.replace(/\/+$/, '')}/api/ota/manifest`,
  ].filter((u) => Boolean(u) && !/by7484040420-cell\/Ai(?:\/|$)/i.test(u));
  const manifestCandidates = Array.from(new Set(rawCandidates));

  const runOnce = (manifestUrl: string): Promise<{ ok: boolean; message: string }> =>
    new Promise((resolve) => {
      const win = window as unknown as {
        __openframeOtaProgress?: (pct: number, status: string) => void;
        __openframeOtaResult?: (ok: boolean, msg: string) => void;
      };
      const cleanup = () => {
        delete win.__openframeOtaProgress;
        delete win.__openframeOtaResult;
      };
      const timer = window.setTimeout(() => {
        cleanup();
        resolve({ ok: false, message: 'Update timed out. Check connection and try again.' });
      }, 180000);

      win.__openframeOtaProgress = (pct: number, status: string) => {
        onProgress?.(pct, status);
      };
      win.__openframeOtaResult = (ok: boolean, msg: string) => {
        window.clearTimeout(timer);
        cleanup();
        resolve({ ok, message: msg });
      };
      try {
        bridge.downloadAndApplyOta?.(manifestUrl, release.buildNumber, release.version);
      } catch (err) {
        window.clearTimeout(timer);
        cleanup();
        resolve({ ok: false, message: err instanceof Error ? err.message : 'OTA failed' });
      }
    });

  return (async () => {
    let lastRes: { ok: boolean; message: string } = {
      ok: false,
      message: 'Update failed',
    };
    for (let i = 0; i < manifestCandidates.length; i++) {
      if (i > 0) {
        onProgress?.(10, 'Trying backup CinePulse update mirror...');
      }
      lastRes = await runOnce(manifestCandidates[i]);
      if (lastRes.ok) return lastRes;
    }
    return lastRes;
  })();
}

export function openNativeYoutubePlayer(params: {
  videoId: string;
  rect: DOMRect;
  isFullDisplay: boolean;
  fillCover: boolean;
}): void {
  try {
    getNativeBridge()?.openYoutubePlayer?.(
      params.videoId,
      params.rect.left,
      params.rect.top,
      params.rect.width,
      params.rect.height,
      window.innerWidth || document.documentElement.clientWidth || 1080,
      window.innerHeight || document.documentElement.clientHeight || 720,
      params.isFullDisplay,
      params.fillCover
    );
  } catch {
    // Ignore when running outside native APK
  }
}

export function updateNativeYoutubeBounds(params: {
  rect: DOMRect;
  visible: boolean;
  isFullDisplay: boolean;
  fillCover: boolean;
}): void {
  try {
    getNativeBridge()?.updateYoutubeBounds?.(
      params.rect.left,
      params.rect.top,
      params.rect.width,
      params.rect.height,
      window.innerWidth || document.documentElement.clientWidth || 1080,
      window.innerHeight || document.documentElement.clientHeight || 720,
      params.visible,
      params.isFullDisplay,
      params.fillCover
    );
  } catch {
    // Ignore when running outside native APK
  }
}

export function closeNativeYoutubePlayer(): void {
  try {
    getNativeBridge()?.closeYoutubePlayer?.();
  } catch {
    // Ignore when running outside native APK
  }
}

export function openNativeYoutubeLogin(): void {
  try {
    getNativeBridge()?.openYoutubeLogin?.();
  } catch {
    // Ignore when running outside native APK
  }
}

export function openNativeYoutubeBackup(queryOrVideoId = ''): void {
  try {
    const bridge = getNativeBridge();
    if (bridge?.openFullYoutubeBackup) {
      bridge.openFullYoutubeBackup(queryOrVideoId);
      return;
    }
  } catch {
    // Fall through
  }
  const clean = queryOrVideoId.trim();
  const url = /^[a-zA-Z0-9_-]{11}$/.test(clean)
    ? `https://m.youtube.com/watch?v=${encodeURIComponent(clean)}`
    : clean
    ? `https://m.youtube.com/results?search_query=${encodeURIComponent(clean)}`
    : 'https://m.youtube.com/';
  window.location.href = url;
}

export function launchNativeYoutubeApp(videoId: string): void {
  try {
    getNativeBridge()?.launchExternalYoutubeApp?.(videoId);
  } catch {
    // Ignore when running outside native APK
  }
}

export function setNativeImmersiveMode(enabled: boolean): void {
  try {
    getNativeBridge()?.setImmersiveMode?.(enabled);
  } catch {
    // Ignore bridge unavailability on web
  }
}

export function isNativeSystemPipSupported(): boolean {
  try {
    return Boolean(getNativeBridge()?.isSystemPipSupported?.());
  } catch {
    return false;
  }
}

export function setNativePlaybackActiveForPip(active: boolean): void {
  try {
    getNativeBridge()?.setPlaybackActiveForPip?.(active);
  } catch {
    // Ignore bridge unavailability on web
  }
}

export function enterNativeSystemPip(): boolean {
  try {
    return Boolean(getNativeBridge()?.enterSystemPipMode?.());
  } catch {
    return false;
  }
}

export function getSavedDesktopMode(): boolean {
  return true;
}

export function setSavedDesktopMode(_enabled: boolean): void {
  try {
    localStorage.setItem(DESKTOP_MODE_STORAGE_KEY, '1');
  } catch {
    // Ignore storage failure
  }
}

export function applyViewportMode(_options: { desktopMode: boolean; isFullDisplay?: boolean }): void {
  if (typeof document === 'undefined') return;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  const lockedContent = 'width=680, user-scalable=no, viewport-fit=cover';
  if (meta && meta.content !== lockedContent) {
    meta.content = lockedContent;
  }
  try {
    getNativeBridge()?.setDesktopMode?.(true);
  } catch {
    // Ignore bridge unavailability on web
  }
}

export const OPENFRAME_APP_VERSION = '3.3.346';
export const OPENFRAME_BUILD_NUMBER = 346;
export const CACHE_SCHEMA_VERSION = 'v4-sync-1';
const CACHE_SCHEMA_STORAGE_KEY = 'openframe_cache_schema_v1';
const LAST_CATALOG_REV_STORAGE_KEY = 'openframe_catalog_rev_v1';
const LAST_API_ORIGIN_STORAGE_KEY = 'openframe_last_api_origin_v1';
const SEEN_BUILD_STORAGE_KEY = 'openframe_seen_build_v1';
const BOOT_BUILD_STORAGE_KEY = 'openframe_boot_build_v1';

export function ensureBootCacheCoherence(): void {
  try {
    const savedBackend = localStorage.getItem(BACKEND_ORIGIN_STORAGE_KEY)?.trim() ?? '';
    if (savedBackend && LEGACY_CLOUD_API_ORIGINS.has(savedBackend.replace(/\/+$/, ''))) {
      localStorage.removeItem(BACKEND_ORIGIN_STORAGE_KEY);
    }
    const savedDomain = localStorage.getItem(SHARED_DOMAIN_STORAGE_KEY)?.trim() ?? '';
    if (savedDomain && LEGACY_CLOUD_API_ORIGINS.has(savedDomain.replace(/\/+$/, ''))) {
      localStorage.removeItem(SHARED_DOMAIN_STORAGE_KEY);
    }
    const prev = localStorage.getItem(BOOT_BUILD_STORAGE_KEY);
    const prevSchema = localStorage.getItem(CACHE_SCHEMA_STORAGE_KEY);
    const prevOrigin = localStorage.getItem(LAST_API_ORIGIN_STORAGE_KEY);
    const curOrigin = getBackendOrigin();
    if (prev !== String(OPENFRAME_BUILD_NUMBER) || prevSchema !== CACHE_SCHEMA_VERSION || (prevOrigin && curOrigin && prevOrigin !== curOrigin)) {
      clearCatalogApiCaches();
      localStorage.removeItem(APPLIED_DIST_HASH_KEY);
      localStorage.setItem(SEEN_BUILD_STORAGE_KEY, String(OPENFRAME_BUILD_NUMBER));
      localStorage.setItem(BOOT_BUILD_STORAGE_KEY, String(OPENFRAME_BUILD_NUMBER));
      localStorage.setItem(CACHE_SCHEMA_STORAGE_KEY, CACHE_SCHEMA_VERSION);
      if (curOrigin) localStorage.setItem(LAST_API_ORIGIN_STORAGE_KEY, curOrigin);
      if (typeof window !== 'undefined' && 'caches' in window) {
        void caches
          .keys()
          .then((names) =>
            Promise.all(
              names
                .filter((n) => n.includes('openframe') || n.includes('workbox'))
                .map((n) => caches.delete(n).catch(() => false))
            )
          )
          .catch(() => {});
      }
    }
  } catch {
    // Ignore storage error
  }
}

export function getSeenAppBuild(): number {
  try {
    const raw = Number(localStorage.getItem(SEEN_BUILD_STORAGE_KEY) || '0');
    return Math.max(OPENFRAME_BUILD_NUMBER, Number.isFinite(raw) ? raw : 0);
  } catch {
    return OPENFRAME_BUILD_NUMBER;
  }
}

export function setSeenAppBuild(buildNumber: number): void {
  try {
    localStorage.setItem(SEEN_BUILD_STORAGE_KEY, String(Math.max(OPENFRAME_BUILD_NUMBER, buildNumber)));
  } catch {
    // Ignore storage error
  }
}

export function getAppliedDistHash(): string {
  try {
    return localStorage.getItem(APPLIED_DIST_HASH_KEY)?.trim() ?? '';
  } catch {
    return '';
  }
}

export function setAppliedDistHash(hash: string): void {
  try {
    const clean = hash.trim();
    if (clean) {
      localStorage.setItem(APPLIED_DIST_HASH_KEY, clean);
    }
  } catch {
    // Ignore storage error
  }
}

export function clearCatalogApiCaches(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(API_CACHE_PREFIX)) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch {
    // Ignore storage clear errors
  }
}

export async function applyAppUpdateReload(): Promise<void> {
  clearCatalogApiCaches();
  try {
    const win = window as unknown as { __openframeApplySwUpdate?: () => Promise<void> | void };
    if (win.__openframeApplySwUpdate) {
      await win.__openframeApplySwUpdate();
      return;
    }
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.update().catch(() => {})));
    }
    if ('caches' in window) {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((n) => n.includes('openframe') || n.includes('workbox'))
          .map((n) => caches.delete(n).catch(() => false))
      );
    }
  } catch {
    // Proceed cleanly to reload
  }
  window.location.reload();
}


