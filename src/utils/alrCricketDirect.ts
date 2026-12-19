import type { VideoItem } from '../types/video.ts';

export interface DirectMatchStream {
  title: string;
  type: 'dash' | 'hls';
  url: string;
  key: Record<string, string>;
  host: string;
  priority: number;
}

export interface DirectMatchPayload {
  title: string;
  slug: string;
  sport: 'cricket' | 'football';
  status: 'live' | 'upcoming' | 'ended';
  startTimeIST: string;
  teamA: string;
  teamB: string;
  streams: DirectMatchStream[];
}

export const ALR_ORIGINS = [
  'https://alrounderlive.in',
  'https://allrounderlive.live',
  'https://allrounderlive.com',
  'https://matchdekho.in',
];

let dynamicAlrOrigins: string[] | null = null;
let dynamicAlrOriginsExpiresAt = 0;

async function getActiveAlrOrigins(): Promise<string[]> {
  if (dynamicAlrOrigins && dynamicAlrOriginsExpiresAt > Date.now()) {
    return dynamicAlrOrigins;
  }
  const merged = new Set<string>(ALR_ORIGINS);
  if (typeof window !== 'undefined') {
    try {
      const res = await fetch('/api/domains/active', {
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const data = (await res.json()) as { domains?: { alrounderlive?: string; alrounderliveMirrors?: string[] } };
        const primary = data?.domains?.alrounderlive?.trim();
        const ordered: string[] = [];
        if (primary && /^https:\/\//i.test(primary)) ordered.push(primary.replace(/\/+$/, ''));
        if (Array.isArray(data?.domains?.alrounderliveMirrors)) {
          for (const m of data.domains.alrounderliveMirrors) {
            if (typeof m === 'string' && /^https:\/\//i.test(m)) ordered.push(m.replace(/\/+$/, ''));
          }
        }
        for (const o of ALR_ORIGINS) ordered.push(o);
        dynamicAlrOrigins = Array.from(new Set(ordered));
        dynamicAlrOriginsExpiresAt = Date.now() + 5 * 60 * 1000;
        return dynamicAlrOrigins;
      }
    } catch {
      // Fallback to static candidate list
    }
  }
  return Array.from(merged);
}

export const WILLOW_API_URL = 'https://willow-api.sayanwork-studioo.workers.dev/';

function normalizeClearKey(rawKey: unknown): Record<string, string> {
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
}

function cleanStreamUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const u = raw.trim().replace(/[?&]+$/, '');
  if (!/^https?:\/\//i.test(u)) return '';
  // Block known popup / ad redirect domains
  if (/(?:llvpn\.com|doubleclick\.net|googlesyndication|adsterra|propellerads|popads|monetag)/i.test(u)) {
    return '';
  }
  return u;
}

function extractHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

export function extractSquadTag(raw: string): 'u19w' | 'women' | 'u19' | 'a' | 'legends' | 'men' {
  const s = (raw || '').toLowerCase().replace(/_/g, ' ');
  const isWomen =
    /\b(?:women|woman|women'?s|womens|lady|ladies|girls)\b/.test(s) ||
    /\b(?:ind|sa|rsa|aus|eng|pak|sl|nz|ban|wi|zim|ire|sco|ned|uae|afg|nam|usa|nep|tha)-w\b/.test(s) ||
    /\b(?:india|australia|england|pakistan|south africa|new zealand|sri lanka|bangladesh|west indies|zimbabwe|ireland|afghanistan)\s+w\b/.test(s) ||
    /\bwpl\b/.test(s) ||
    /\bwbbl\b/.test(s) ||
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

const TEAM_ALIAS_MAP: Record<string, string> = {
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
  uae: 'uae',
};

function normalizeTeamToken(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/\b(?:women'?s?|womens|woman|lady|ladies|men'?s?|mens|u-?19|under\s*19|xi|lions|shaheens|emerging)\b/g, ' ')
    .replace(/-[wa]\b/g, ' ')
    .replace(/\b[wa]\b$/g, ' ')
    .replace(/[^a-z]+/g, '')
    .trim();
  return TEAM_ALIAS_MAP[cleaned] || cleaned;
}

export function isHindiFeedTitle(title: string): boolean {
  const u = title.toUpperCase();
  return /\b(?:HIN|HINDI|STAR SPORTS 1 HIN|STAR SPORTS HINDI|HOTSTAR HIN|ZEE5 HIN|DD SPORTS|SONY TEN 3)\b/.test(u);
}

export function isEnglishFeedTitle(title: string): boolean {
  const u = title.toUpperCase();
  return /\b(?:ENG|ENGLISH|WILLOW|TNT|SKY SPORTS|FOX CRICKET|SUPERSPORT|STAR SPORTS 1\b(?!.*HIN)|SONY TEN 1|PRIME)\b/.test(u);
}

/**
 * Higher score = tried first. Fast global CORS-enabled CDNs go first;
 * geo-restricted / 403-prone hosts (hotstar/tapmad) go last so startup never stalls.
 */
export function scoreStreamPriority(title: string, url: string, type: 'dash' | 'hls', langHint = ''): number {
  const host = extractHost(url);
  const t = title.toUpperCase();
  let score = 0;

  if (host.includes('aiv-cdn.net') && host.includes('cache')) score += 120;
  else if (host.includes('aiv-cdn.net')) score += 110;
  else if (host.includes('akamaihd.net')) score += 105;
  else if (host.includes('pv-cdn.net')) score += 100;
  else if (host.includes('msnetworks.net')) score += 92;
  else if (host.includes('rutube.ru')) score += 88;
  else if (host.includes('fancode.com')) score += 75;
  else if (host.includes('cloudfront.net')) score += 90;
  else if (host.includes('tapmad.com')) score += 15; // Often 403 outside PK
  else if (host.includes('hotstar.com')) score += 10; // Often 403 without Hotstar cookie/geo
  else score += 60;

  if (type === 'dash') score += 8;
  if (/\bAQ\b/.test(t)) score += 6;
  if (/\bALT\b/.test(t)) score += 4;
  if (/\bWILLOW\b/.test(t)) score += 10;
  if (/\bTNT\b|\bSKY\b/.test(t)) score += 5;

  if (langHint) {
    const lh = langHint.toLowerCase();
    if ((lh === 'hi' || lh.startsWith('hin')) && isHindiFeedTitle(title)) score += 300;
    else if ((lh === 'en' || lh.startsWith('eng')) && isEnglishFeedTitle(title)) score += 300;
  }

  return score;
}

export function normalizePairKey(title: string): string {
  const squad = extractSquadTag(title);
  const clean = title
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(live|hd|4k|1080p|720p|match|test|odi|t20|t20i|tour|series|final|semi|1st|2nd|3rd|4th|5th|day\s*\d+|big\s*bash\s*league|womens?|women|mens?|men|u-?19|under\s*19|\d{4}(?:-\d{2,4})?)\b/gi, ' ')
    .replace(/-(?:w|a)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const m = clean.match(/([a-zA-Z][a-zA-Z\s]{1,28}?)\s+vs\.?\s+([a-zA-Z][a-zA-Z\s]{1,28})/i);
  if (!m) return '';
  const a = normalizeTeamToken(m[1]);
  const b = normalizeTeamToken(m[2]);
  if (!a || !b) return '';
  return `${[a, b].sort().join('::')}::${squad}`;
}

function parseUtcMs(val: unknown): number {
  if (typeof val !== 'string' || !val.trim()) return NaN;
  let txt = val.trim().replace(/\//g, '-').replace(/\s+\+0000$/, 'Z').replace(' ', 'T');
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(txt)) txt += 'Z';
  return Date.parse(txt);
}

export function isMatchEndedOrStale(m: Record<string, unknown>): boolean {
  const status = String(m.status || '').trim().toLowerCase();
  if (status === 'ended' || status === 'completed' || status === 'finished') return true;
  const evt = (m.event && typeof m.event === 'object' ? m.event : {}) as Record<string, unknown>;
  const endMs = parseUtcMs(evt.endTimeUTC);
  if (Number.isFinite(endMs) && endMs + 45 * 60 * 1000 < Date.now()) {
    return true;
  }
  return false;
}

async function fetchJsonAnyOrigin(pathSuffix: string, timeoutMs = 4500): Promise<Record<string, unknown>[]> {
  const origins = await getActiveAlrOrigins();
  try {
    return await Promise.any(
      origins.map(async (origin) => {
        const res = await fetch(`${origin}${pathSuffix}`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
          cache: 'no-store',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as unknown;
        const arr = Array.isArray(json)
          ? json
          : Array.isArray((json as { matches?: unknown[] })?.matches)
          ? (json as { matches: unknown[] }).matches
          : [];
        if (arr.length === 0) throw new Error('Empty');
        return arr as Record<string, unknown>[];
      })
    );
  } catch {
    return [];
  }
}

export async function fetchWillowLiveMatches(): Promise<Record<string, unknown>[]> {
  try {
    const res = await fetch(WILLOW_API_URL, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(4500),
      cache: 'no-store',
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { Matches?: unknown[] };
    return Array.isArray(data?.Matches) ? (data.Matches as Record<string, unknown>[]) : [];
  } catch {
    return [];
  }
}

function extractStreamsFromAlrMatch(m: Record<string, unknown>): DirectMatchStream[] {
  const out: DirectMatchStream[] = [];
  const seen = new Set<string>();
  const evt = (m.event && typeof m.event === 'object' ? m.event : {}) as Record<string, unknown>;
  const collections = [m.dashStreams, m.hlsStreams, m.streams, evt.dashStreams, evt.hlsStreams];
  for (const col of collections) {
    if (!Array.isArray(col)) continue;
    for (const rawItem of col) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const it = rawItem as Record<string, unknown>;
      const url = cleanStreamUrl(it.url || it.streamUrl || it.src);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const t = String(it.type || '').toLowerCase();
      const isHls = t === 'hls' || /\.m3u8(\?|$)/i.test(url);
      const title = String(it.title || it.name || `Feed ${out.length + 1}`).trim();
      out.push({
        title,
        type: isHls ? 'hls' : 'dash',
        url,
        key: isHls ? {} : normalizeClearKey(it.key || it.clearKey || it.clearKeys),
        host: extractHost(url),
        priority: scoreStreamPriority(title, url, isHls ? 'hls' : 'dash'),
      });
    }
  }
  return out;
}

function extractStreamsFromWillowMatch(w: Record<string, unknown>): DirectMatchStream[] {
  const out: DirectMatchStream[] = [];
  const seen = new Set<string>();
  const key = normalizeClearKey(w.drm_key);
  const groups: Array<{ prefix: string; obj: unknown }> = [
    { prefix: 'WILLOW Fast', obj: w.stream_url_alpha },
    { prefix: 'WILLOW Backup', obj: w.stream_url_bravo },
  ];
  for (const g of groups) {
    if (!g.obj || typeof g.obj !== 'object' || Array.isArray(g.obj)) continue;
    for (const [label, rawUrl] of Object.entries(g.obj as Record<string, unknown>)) {
      const url = cleanStreamUrl(rawUrl);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const isHls = /\.m3u8(\?|$)/i.test(url);
      const title = `${g.prefix} · ${label.replace(/Fistly/i, 'Fastly').trim()}`;
      out.push({
        title,
        type: isHls ? 'hls' : 'dash',
        url,
        key: isHls ? {} : key,
        host: extractHost(url),
        priority: scoreStreamPriority(title, url, isHls ? 'hls' : 'dash'),
      });
    }
  }
  return out;
}

let directCache: { expiresAt: number; sport: string; matches: DirectMatchPayload[] } | null = null;

export async function fetchAllDirectMatches(
  sport: 'cricket' | 'football' = 'cricket',
  forceFresh = false
): Promise<DirectMatchPayload[]> {
  if (!forceFresh && directCache && directCache.sport === sport && directCache.expiresAt > Date.now()) {
    return directCache.matches;
  }

  const [alrList, willowList] = await Promise.all([
    fetchJsonAnyOrigin(sport === 'football' ? '/api/football.json' : '/api/cricket.json'),
    sport === 'cricket' ? fetchWillowLiveMatches() : Promise.resolve([]),
  ]);

  const willowByPair = new Map<string, Record<string, unknown>>();
  for (const w of willowList) {
    const wt = typeof w.title === 'string' ? w.title : '';
    const pk = normalizePairKey(wt);
    if (pk) willowByPair.set(pk, w);
  }

  const matches: DirectMatchPayload[] = [];
  const seenPairs = new Set<string>();

  for (const m of alrList) {
    if (isMatchEndedOrStale(m)) continue;
    const title = typeof m.title === 'string' ? m.title.trim() : '';
    if (!title) continue;
    const slug = String(m.slug || m.id || title.replace(/\W+/g, '-').slice(0, 48));
    const evt = (m.event && typeof m.event === 'object' ? m.event : {}) as Record<string, unknown>;
    const rawStatus = String(m.status || '').trim().toLowerCase();
    const status: 'live' | 'upcoming' | 'ended' =
      rawStatus === 'live' ? 'live' : rawStatus === 'ended' ? 'ended' : 'upcoming';
    const pairKey = normalizePairKey(title);
    if (pairKey) seenPairs.add(pairKey);

    const streamMap = new Map<string, DirectMatchStream>();
    for (const s of extractStreamsFromAlrMatch(m)) streamMap.set(s.url, s);
    if (pairKey && willowByPair.has(pairKey)) {
      for (const s of extractStreamsFromWillowMatch(willowByPair.get(pairKey)!)) {
        if (!streamMap.has(s.url)) streamMap.set(s.url, s);
      }
    }
    const streams = Array.from(streamMap.values()).sort((a, b) => b.priority - a.priority);

    matches.push({
      title,
      slug,
      sport,
      status,
      startTimeIST: typeof evt.startTimeIST === 'string' ? evt.startTimeIST : '',
      teamA: typeof evt.teamA === 'string' ? evt.teamA.trim() : '',
      teamB: typeof evt.teamB === 'string' ? evt.teamB.trim() : '',
      streams,
    });
  }

  // Add any LIVE Willow matches missing from alrounderlive.in
  if (sport === 'cricket') {
    for (const w of willowList) {
      const wt = typeof w.title === 'string' ? w.title.trim() : '';
      if (!wt || String(w.status || '').toUpperCase() !== 'LIVE') continue;
      const pk = normalizePairKey(wt);
      if (pk && seenPairs.has(pk)) continue;
      const wStreams = extractStreamsFromWillowMatch(w).sort((a, b) => b.priority - a.priority);
      if (wStreams.length === 0) continue;
      const slug = wt.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
      matches.push({
        title: wt.replace(/\./g, ''),
        slug,
        sport: 'cricket',
        status: 'live',
        startTimeIST: typeof w.time === 'string' ? w.time : '',
        teamA: '',
        teamB: '',
        streams: wStreams,
      });
    }
  }

  // Sort: India LIVE #1 -> India Upcoming -> Other LIVE -> Other Upcoming
  matches.sort((a, b) => {
    const rank = (m: DirectMatchPayload) => {
      const isIndia = /\b(india|indian|ind\s+vs|vs\s+ind|ind-w|team\s+india|ipl|wpl)\b/i.test(m.title);
      const isLive = m.status === 'live';
      return (isIndia ? 1000 : 0) + (isLive ? 400 : 0) + (m.streams.length > 0 ? 50 : 0);
    };
    return rank(b) - rank(a);
  });

  if (matches.length > 0) {
    directCache = { expiresAt: Date.now() + 25_000, sport, matches };
  }
  return matches;
}

export async function resolveExactDirectMatch(opts: {
  sport?: 'cricket' | 'football';
  slug?: string;
  title?: string;
  langHint?: string;
  forceFresh?: boolean;
}): Promise<DirectMatchPayload | null> {
  const sport = opts.sport === 'football' ? 'football' : 'cricket';
  const matches = await fetchAllDirectMatches(sport, opts.forceFresh);
  if (matches.length === 0) return null;

  const slugLower = (opts.slug || '').trim().toLowerCase();
  const queryText = `${opts.title || ''} ${opts.slug?.replace(/-/g, ' ') || ''}`.trim();
  const pairKey = normalizePairKey(queryText);
  const reqSquad = extractSquadTag(queryText);

  let found =
    (slugLower && matches.find((m) => m.slug.toLowerCase() === slugLower)) ||
    (pairKey && matches.find((m) => normalizePairKey(m.title) === pairKey)) ||
    (slugLower &&
      matches.find((m) => {
        const ms = m.slug.toLowerCase();
        const mSquad = extractSquadTag(`${m.title} ${m.slug}`);
        return mSquad === reqSquad && (ms.includes(slugLower) || slugLower.includes(ms));
      })) ||
    null;

  // Only fall back to a generic live match when no specific match was requested
  if (!found && !slugLower && !pairKey) {
    found =
      (sport === 'cricket' && matches.find((m) => /\bindia\b/i.test(m.title) && m.status === 'live')) ||
      matches.find((m) => m.status === 'live' && m.streams.length > 0) ||
      matches[0] ||
      null;
  }

  if (!found) return null;

  if (opts.langHint && found.streams.length > 1) {
    const resorted = [...found.streams].sort(
      (a, b) =>
        scoreStreamPriority(b.title, b.url, b.type, opts.langHint) -
        scoreStreamPriority(a.title, a.url, a.type, opts.langHint)
    );
    found = { ...found, streams: resorted };
  }

  return found;
}

export function buildVideoItemFromDirectMatch(
  m: DirectMatchPayload,
  buildPoster: (opts: { title: string; teamA?: string; teamB?: string; subtitle?: string; isLive?: boolean }) => string
): VideoItem {
  const isLive = m.status === 'live';
  const safeSlug = encodeURIComponent(m.slug);
  const servers: VideoItem['servers'] = [
    {
      id: `srv-alr-match-${m.slug}`,
      label: `AllrounderLive · Exact Match (${m.streams.length || 1} Feeds · Low MB)`,
      embedUrl: `/api/sports/embed?sport=${m.sport}&slug=${safeSlug}`,
      sourceUrl: `/api/sports/embed?sport=${m.sport}&slug=${safeSlug}`,
      sourceHost: 'alrounderlive.in',
      kind: 'iframe',
      quality: isLive ? 'LIVE' : 'HD',
      isExactMatch: true,
      verified: m.streams.length > 0,
    },
  ];

  // Attach verified direct HLS feeds from the exact match itself (skip 403-prone tapmad/hotstar as top server)
  for (let i = 0; i < m.streams.length; i++) {
    const s = m.streams[i];
    if (s.type === 'hls' && Object.keys(s.key).length === 0 && s.priority >= 60) {
      servers.push({
        id: `srv-alr-hls-${m.slug}-${i}`,
        label: `${s.title} · Exact Match HLS`,
        embedUrl: s.url,
        sourceUrl: s.url,
        sourceHost: s.host,
        kind: 'video',
        quality: isLive ? 'LIVE' : 'HD',
        isExactMatch: true,
      });
    }
  }

  return {
    id: `sport-alr-${m.sport}-${m.slug}`,
    title: `${m.title}${isLive ? ' (LIVE)' : ''}`,
    year: '2026',
    category: m.sport === 'cricket' ? 'Live Cricket' : 'TV Shows',
    duration: isLive ? 'LIVE' : m.startTimeIST || 'UPCOMING',
    channel: `${m.sport === 'cricket' ? 'Cricket' : 'Football'} · AllrounderLive (Ad-Free)`,
    servers,
    downloads: [],
    posterUrl: buildPoster({
      title: m.title,
      teamA: m.teamA,
      teamB: m.teamB,
      subtitle: m.startTimeIST || 'AllrounderLive · Fast Low-MB Stream',
      isLive,
    }),
    fallbackGradient:
      m.sport === 'cricket'
        ? 'from-emerald-950/75 via-zinc-900 to-zinc-950'
        : 'from-sky-950/75 via-zinc-900 to-zinc-950',
    description: `${m.title}${m.startTimeIST ? ` · ${m.startTimeIST}` : ''} — Ad-free live ${m.sport} from AllrounderLive.`,
    addedAt: new Date().toISOString().slice(0, 10),
    published: true,
  };
}
