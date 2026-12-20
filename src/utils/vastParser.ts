export const DEFAULT_INMOBI_APP_KEY = '10000272245';
export const DEFAULT_INMOBI_PLACEMENT_ID = '10000936904';
export const INMOBI_VAST_ENDPOINT = 'https://api.w.inmobi.com/showad/v3/vast';

export function buildInMobiVastUrl(
  placementId = DEFAULT_INMOBI_PLACEMENT_ID,
  appKey = DEFAULT_INMOBI_APP_KEY
): string {
  const cleanPlacement = placementId.replace(/\D/g, '') || DEFAULT_INMOBI_PLACEMENT_ID;
  const cleanAppKey = appKey.replace(/\D/g, '') || DEFAULT_INMOBI_APP_KEY;
  return `${INMOBI_VAST_ENDPOINT}?placementId=${encodeURIComponent(cleanPlacement)}&appKey=${encodeURIComponent(cleanAppKey)}&bundleId=app.openframe.cinema&format=vast`;
}

export function isInMobiVastUrl(url: string | undefined): boolean {
  if (!url) return false;
  return /api\.w\.inmobi\.com\/showad\/v3\/vast|\/api\/ads\/inmobi\/vast/i.test(url);
}

export const DEFAULT_VAST_PREROLL_URL = buildInMobiVastUrl(
  DEFAULT_INMOBI_PLACEMENT_ID,
  DEFAULT_INMOBI_APP_KEY
);

// Official Google Ad Manager skippable sample tag — ONLY used when Admin explicitly selects adEnvironment: 'test'
export const GOOGLE_IMA_SAMPLE_VAST_URL =
  'https://pubads.g.doubleclick.net/gampad/ads?iu=/21775744923/external/single_preroll_skippable&sz=640x480&ciu_szs=300x250%2C728x90&gdfp_req=1&output=vast&unviewed_position_start=1&env=vp&impl=s&correlator=';

export function isGoogleTestVastUrl(url: string | undefined): boolean {
  if (!url) return false;
  return /pubads\.g\.doubleclick\.net\/gampad\/ads.*\/21775744923\/external\//i.test(url);
}

export function isGoogleAdManagerVastUrl(url: string | undefined): boolean {
  if (!url) return false;
  return /pubads\.g\.doubleclick\.net|imasdk\.googleapis\.com|securepubads\.g\.doubleclick\.net/i.test(url);
}

export const DEFAULT_ADMOB_APP_ID = 'ca-app-pub-8931115059091732~4235273682';
export const DEFAULT_ADMOB_INTERSTITIAL_ID = 'ca-app-pub-8931115059091732/1178855189';
export const DEFAULT_ADMOB_REWARDED_ID = 'ca-app-pub-8931115059091732/2150668849';

export type VastTrackingEventName =
  | 'start'
  | 'firstQuartile'
  | 'midpoint'
  | 'thirdQuartile'
  | 'complete'
  | 'skip'
  | 'mute'
  | 'unmute'
  | 'pause'
  | 'resume';

export interface ParsedVastAd {
  title: string;
  mediaUrl: string;
  mediaType: string;
  durationSec: number;
  skipOffsetSec: number;
  clickThroughUrl?: string;
  clickTrackingUrls: string[];
  impressionUrls: string[];
  errorUrls: string[];
  tracking: Partial<Record<VastTrackingEventName, string[]>>;
}

function parseClockSeconds(raw: string | null | undefined): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.max(0, Math.round(Number(trimmed)));
  }
  const parts = trimmed.split(':').map((n) => Number(n));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return Math.max(0, Math.round(parts[0] * 3600 + parts[1] * 60 + parts[2]));
  if (parts.length === 2) return Math.max(0, Math.round(parts[0] * 60 + parts[1]));
  return 0;
}

function safeHttpUrl(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // Ignore malformed tracking URLs
  }
  return undefined;
}

function getText(el: Element | null | undefined): string {
  return (el?.textContent ?? '').trim();
}

export function buildVastRequestUrl(rawTagUrl: string): string {
  const clean = rawTagUrl.trim();
  const correlator = `${Date.now()}${Math.floor(Math.random() * 1_000_000)}`;
  if (!clean) return '';
  if (/([?&]imp\.id=)([^&]*)/i.test(clean)) {
    return clean.replace(/([?&]imp\.id=)([^&]*)/i, `$1${correlator}`);
  }
  if (/([?&]correlator=)([^&]*)/i.test(clean)) {
    return clean.replace(/([?&]correlator=)([^&]*)/i, `$1${correlator}`);
  }
  if (/\[(?:timestamp|correlator|CACHEBUSTING)\]/i.test(clean)) {
    return clean.replace(/\[(?:timestamp|correlator|CACHEBUSTING)\]/gi, correlator);
  }
  if (isInMobiVastUrl(clean)) {
    return `${clean}${clean.includes('?') ? '&' : '?'}imp.id=${correlator}`;
  }
  return `${clean}${clean.includes('?') ? '&' : '?'}correlator=${correlator}`;
}

export function fireVastBeacon(urls: string[] | undefined): void {
  if (!urls || urls.length === 0) return;
  for (const raw of urls) {
    const url = safeHttpUrl(raw);
    if (!url) continue;
    try {
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.src = url;
    } catch {
      // Ignore beacon errors
    }
  }
}

interface MediaCandidate {
  url: string;
  type: string;
  width: number;
  height: number;
  bitrate: number;
}

function pickBestMediaFile(linear: Element): { url: string; type: string } | null {
  const files = Array.from(linear.getElementsByTagName('MediaFile'));
  const candidates: MediaCandidate[] = [];

  for (const file of files) {
    const type = (file.getAttribute('type') || '').toLowerCase();
    const delivery = (file.getAttribute('delivery') || '').toLowerCase();
    const url = safeHttpUrl(getText(file));
    if (!url) continue;
    // Prefer progressive MP4/WebM so <video> plays everywhere (Web, PWA, Android APK)
    if (delivery === 'streaming' && type.includes('dash')) continue;
    if (!type.includes('mp4') && !type.includes('webm') && !/\.mp4(\?|$)/i.test(url)) {
      continue;
    }
    candidates.push({
      url,
      type: type || 'video/mp4',
      width: Number(file.getAttribute('width')) || 0,
      height: Number(file.getAttribute('height')) || 0,
      bitrate: Number(file.getAttribute('bitrate')) || 0,
    });
  }

  if (candidates.length === 0) return null;

  // Prefer MP4 ~480p-720p for fast startup on mobile & desktop
  candidates.sort((a, b) => {
    const score = (c: MediaCandidate) => {
      let s = 0;
      if (c.type.includes('mp4')) s += 100;
      if (c.height >= 480 && c.height <= 720) s += 50;
      else if (c.height >= 360) s += 30;
      if (c.bitrate > 0 && c.bitrate <= 1200) s += 20;
      return s;
    };
    return score(b) - score(a);
  });

  return { url: candidates[0].url, type: candidates[0].type };
}

function mergeTracking(
  target: Partial<Record<VastTrackingEventName, string[]>>,
  source: Element
): void {
  const events = Array.from(source.getElementsByTagName('Tracking'));
  for (const ev of events) {
    const name = (ev.getAttribute('event') || '').trim() as VastTrackingEventName;
    const url = safeHttpUrl(getText(ev));
    if (!name || !url) continue;
    if (!target[name]) target[name] = [];
    target[name]!.push(url);
  }
}

async function fetchVastXmlText(
  url: string,
  proxyResolver?: (target: string) => string,
  timeoutMs = 4500,
  preferProxy = false
): Promise<string> {
  const tryFetch = async (fetchUrl: string): Promise<string> => {
    const res = await fetch(fetchUrl, {
      method: 'GET',
      credentials: 'omit',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 204) throw new Error('VAST_NO_FILL');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (!text.includes('<VAST')) throw new Error('Invalid VAST XML');
    return text;
  };

  if (preferProxy && proxyResolver) {
    return await tryFetch(proxyResolver(url));
  }

  try {
    return await tryFetch(url);
  } catch (directErr) {
    if (directErr instanceof Error && directErr.message === 'VAST_NO_FILL') {
      throw directErr;
    }
    if (!proxyResolver) throw directErr;
    return await tryFetch(proxyResolver(url));
  }
}

export async function fetchAndParseVastAd(
  rawTagUrl: string,
  options?: {
    defaultSkipSec?: number;
    proxyResolver?: (target: string) => string;
    preferProxy?: boolean;
    timeoutMs?: number;
  }
): Promise<ParsedVastAd | null> {
  const initialUrl = buildVastRequestUrl(rawTagUrl);
  if (!initialUrl) return null;

  const impressionUrls: string[] = [];
  const errorUrls: string[] = [];
  const clickTrackingUrls: string[] = [];
  const tracking: Partial<Record<VastTrackingEventName, string[]>> = {};

  let currentUrl: string | undefined = initialUrl;
  const maxHops = 3;

  for (let hop = 0; hop < maxHops && currentUrl; hop++) {
    let xmlText = '';
    try {
      xmlText = await fetchVastXmlText(
        currentUrl,
        options?.proxyResolver,
        options?.timeoutMs ?? 4500,
        Boolean(options?.preferProxy && hop === 0)
      );
    } catch {
      return null;
    }

    const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
    if (doc.querySelector('parsererror')) return null;

    const adEl = doc.getElementsByTagName('Ad')[0];
    if (!adEl) return null;

    // Collect wrapper/inline impressions & errors
    for (const imp of Array.from(adEl.getElementsByTagName('Impression'))) {
      const u = safeHttpUrl(getText(imp));
      if (u) impressionUrls.push(u);
    }
    for (const errEl of Array.from(adEl.getElementsByTagName('Error'))) {
      const u = safeHttpUrl(getText(errEl));
      if (u) errorUrls.push(u);
    }
    for (const ct of Array.from(adEl.getElementsByTagName('ClickTracking'))) {
      const u = safeHttpUrl(getText(ct));
      if (u) clickTrackingUrls.push(u);
    }

    const wrapper = adEl.getElementsByTagName('Wrapper')[0];
    if (wrapper) {
      mergeTracking(tracking, wrapper);
      const nextTag = safeHttpUrl(getText(wrapper.getElementsByTagName('VASTAdTagURI')[0]));
      currentUrl = nextTag;
      continue;
    }

    const inline = adEl.getElementsByTagName('InLine')[0];
    if (!inline) return null;

    const linear = inline.getElementsByTagName('Linear')[0];
    if (!linear) return null;

    mergeTracking(tracking, linear);

    const media = pickBestMediaFile(linear);
    if (!media) return null;

    const durationSec = parseClockSeconds(getText(linear.getElementsByTagName('Duration')[0]));
    const rawSkipOffset = linear.getAttribute('skipoffset');
    let skipOffsetSec = Math.max(2, Math.min(30, options?.defaultSkipSec ?? 5));

    if (rawSkipOffset) {
      const trimmed = rawSkipOffset.trim();
      if (trimmed.endsWith('%') && durationSec > 0) {
        const pct = Number(trimmed.slice(0, -1));
        if (Number.isFinite(pct) && pct >= 0) {
          skipOffsetSec = Math.max(2, Math.round((durationSec * pct) / 100));
        }
      } else {
        const parsed = parseClockSeconds(trimmed);
        if (parsed > 0) {
          skipOffsetSec = parsed;
        }
      }
    }

    if (durationSec > 0 && skipOffsetSec > durationSec) {
      skipOffsetSec = Math.max(2, durationSec);
    }

    const titleRaw = getText(inline.getElementsByTagName('AdTitle')[0]);
    const cleanTitle =
      titleRaw && !/^external\s*-\s*single\s+inline/i.test(titleRaw)
        ? titleRaw
        : 'Sponsored Video';

    const clickThroughUrl = safeHttpUrl(
      getText(linear.getElementsByTagName('ClickThrough')[0])
    );

    return {
      title: cleanTitle,
      mediaUrl: media.url,
      mediaType: media.type,
      durationSec,
      skipOffsetSec,
      clickThroughUrl,
      clickTrackingUrls,
      impressionUrls,
      errorUrls,
      tracking,
    };
  }

  return null;
}
