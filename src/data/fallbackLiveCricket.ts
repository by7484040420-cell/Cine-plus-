import type { EmbedServer, VideoItem } from '../types/video.ts';

export const VERIFIED_CRICKET_GOLD_HLS =
  'https://streams2.sofast.tv/ptnr-yupptv/title-cricketgold/v1/master/611d79b11b77e2f571934fd80ca1413453772ac7/b2048bb8-1686-4432-aa50-647245383e0c/manifest.m3u8';
const WILLOW_TV_HLS = 'https://d36r8jifhgsk5j.cloudfront.net/Willow_TV.m3u8';
const DD_SPORTS_HLS =
  'https://d3qs3d2rkhfqrt.cloudfront.net/out/v1/b17adfe543354fdd8d189b110617cddd/index.m3u8';

const TEAM_META: Record<string, { code: string; c1: string; c2: string }> = {
  india: { code: 'IND', c1: '#1d4ed8', c2: '#f97316' },
  'sri lanka': { code: 'SL', c1: '#1e3a8a', c2: '#eab308' },
  australia: { code: 'AUS', c1: '#15803d', c2: '#facc15' },
  'new zealand': { code: 'NZ', c1: '#111827', c2: '#6b7280' },
  'south africa': { code: 'SA', c1: '#047857', c2: '#fbbf24' },
  england: { code: 'ENG', c1: '#1e40af', c2: '#ef4444' },
  pakistan: { code: 'PAK', c1: '#166534', c2: '#22c55e' },
  bangladesh: { code: 'BAN', c1: '#0f766e', c2: '#e11d48' },
  'west indies': { code: 'WI', c1: '#7f1d1d', c2: '#f59e0b' },
  afghanistan: { code: 'AFG', c1: '#1d4ed8', c2: '#dc2626' },
  ireland: { code: 'IRE', c1: '#15803d', c2: '#86efac' },
  zimbabwe: { code: 'ZIM', c1: '#991b1b', c2: '#facc15' },
  nepal: { code: 'NEP', c1: '#9f1239', c2: '#1d4ed8' },
};

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getTeamMeta(name: string): { code: string; c1: string; c2: string } {
  const lower = name.toLowerCase();
  for (const [k, meta] of Object.entries(TEAM_META)) {
    if (lower.includes(k)) return meta;
  }
  const letters = name
    .replace(/[^a-zA-Z\s]/g, '')
    .trim()
    .split(/\s+/)
    .map((w) => w[0] || '')
    .join('')
    .toUpperCase()
    .slice(0, 3);
  return { code: letters || 'ICC', c1: '#0f766e', c2: '#f43f5e' };
}

export function buildCountryMatchBannerDataUri(opts: {
  title: string;
  teamA?: string;
  teamB?: string;
  subtitle?: string;
  isLive?: boolean;
}): string {
  const parts = opts.title.split(/\s+vs\.?\s+/i);
  const tA = (opts.teamA || parts[0] || 'CRICKET').trim();
  const tB = (opts.teamB || parts[1] || 'LIVE').trim();
  const mA = getTeamMeta(tA);
  const mB = getTeamMeta(tB);
  const badgeText = opts.isLive ? 'LIVE NOW' : 'MATCH DAY';
  const badgeColor = opts.isLive ? '#ef4444' : '#0ea5e9';
  const cleanTitle = escapeXml(opts.title.slice(0, 40));
  const cleanSub = escapeXml((opts.subtitle || 'All-Country Live Cricket · Ad-Free').slice(0, 46));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${mA.c1}"/>
      <stop offset="50%" stop-color="#09090b"/>
      <stop offset="100%" stop-color="${mB.c1}"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="42%" r="55%">
      <stop offset="0%" stop-color="${mA.c2}" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="#000" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="640" height="360" fill="url(#bg)"/>
  <rect width="640" height="360" fill="url(#glow)"/>
  <rect x="26" y="24" width="126" height="30" rx="15" fill="${badgeColor}"/>
  <circle cx="44" cy="39" r="5" fill="#fff"/>
  <text x="58" y="44" font-family="system-ui,Segoe UI,sans-serif" font-size="13" font-weight="800" fill="#fff" letter-spacing="1">${badgeText}</text>
  <circle cx="195" cy="162" r="56" fill="${mA.c1}" stroke="${mA.c2}" stroke-width="5"/>
  <text x="195" y="172" text-anchor="middle" font-family="system-ui,Segoe UI,sans-serif" font-size="30" font-weight="900" fill="#fff">${escapeXml(mA.code)}</text>
  <text x="320" y="172" text-anchor="middle" font-family="system-ui,Segoe UI,sans-serif" font-size="28" font-weight="900" fill="#facc15">VS</text>
  <circle cx="445" cy="162" r="56" fill="${mB.c1}" stroke="${mB.c2}" stroke-width="5"/>
  <text x="445" y="172" text-anchor="middle" font-family="system-ui,Segoe UI,sans-serif" font-size="30" font-weight="900" fill="#fff">${escapeXml(mB.code)}</text>
  <rect x="0" y="254" width="640" height="106" fill="rgba(9,9,11,0.82)"/>
  <text x="320" y="294" text-anchor="middle" font-family="system-ui,Segoe UI,sans-serif" font-size="26" font-weight="800" fill="#ffffff">${cleanTitle}</text>
  <text x="320" y="324" text-anchor="middle" font-family="system-ui,Segoe UI,sans-serif" font-size="14" font-weight="600" fill="#d4d4d8">${cleanSub}</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function buildBackupCricketServers(slug?: string): EmbedServer[] {
  const servers: EmbedServer[] = [];
  if (slug) {
    servers.push({
      id: `srv-alr-clean-${slug}`,
      label: 'AllrounderLive · Exact Match (Mini Browser)',
      embedUrl: `/api/sports/embed?sport=cricket&slug=${encodeURIComponent(slug)}`,
      sourceUrl: `/api/sports/embed?sport=cricket&slug=${encodeURIComponent(slug)}`,
      sourceHost: 'cinepulse-proxy',
      kind: 'iframe',
      quality: 'LIVE',
      isExactMatch: true,
      verified: true,
    });
  } else {
    servers.push({
      id: 'srv-alr-clean-main',
      label: 'AllrounderLive · Live Match Center (Mini Browser)',
      embedUrl: '/api/sports/embed?sport=cricket',
      sourceUrl: '/api/sports/embed?sport=cricket',
      sourceHost: 'cinepulse-proxy',
      kind: 'iframe',
      quality: 'LIVE',
      isExactMatch: false,
    });
  }
  servers.push(
    {
      id: `srv-cg-${slug || 'main'}`,
      label: '24x7 TV · Cricket Gold (Other Feed)',
      embedUrl: VERIFIED_CRICKET_GOLD_HLS,
      sourceUrl: VERIFIED_CRICKET_GOLD_HLS,
      sourceHost: 'streams2.sofast.tv',
      kind: 'video',
      quality: 'LIVE',
      codec: 'HLS',
      isFallbackTv: true,
    },
    {
      id: `srv-willow-${slug || 'main'}`,
      label: '24x7 TV · Willow Sports (Other Feed)',
      embedUrl: WILLOW_TV_HLS,
      sourceUrl: WILLOW_TV_HLS,
      sourceHost: 'cloudfront.net',
      kind: 'video',
      quality: 'LIVE',
      codec: 'HLS',
      isFallbackTv: true,
    },
    {
      id: `srv-dd-${slug || 'main'}`,
      label: '24x7 TV · DD Sports India (Other Feed)',
      embedUrl: DD_SPORTS_HLS,
      sourceUrl: DD_SPORTS_HLS,
      sourceHost: 'cloudfront.net',
      kind: 'video',
      quality: 'LIVE',
      codec: 'HLS',
      isFallbackTv: true,
    }
  );
  return servers;
}

export const FALLBACK_LIVE_CRICKET_MATCHES: VideoItem[] = [
  {
    id: 'sport-fb-ind-sl',
    title: 'India vs Sri Lanka (LIVE)',
    year: '2026',
    category: 'Live Cricket',
    duration: 'LIVE',
    channel: 'India · Live Cricket (Ad-Free)',
    servers: buildBackupCricketServers('India-vs-Sri-Lanka'),
    downloads: [],
    posterUrl: buildCountryMatchBannerDataUri({
      title: 'India vs Sri Lanka',
      teamA: 'India',
      teamB: 'Sri Lanka',
      subtitle: 'International Series · Ad-Free Fast Stream',
      isLive: true,
    }),
    fallbackGradient: 'from-blue-950 via-zinc-900 to-amber-950',
    description: 'India vs Sri Lanka live cricket coverage — popup-free & fast HLS playback.',
    addedAt: '2026-12-19',
    published: true,
  },
  {
    id: 'sport-fb-aus-nz',
    title: 'Australia vs New Zealand (LIVE)',
    year: '2026',
    category: 'Live Cricket',
    duration: 'LIVE',
    channel: 'Australia · Live Cricket (Ad-Free)',
    servers: [
      {
        id: 'srv-alr-aus-nz',
        label: 'AllrounderLive · Ad-Free LIVE',
        embedUrl: '/api/sports/embed?sport=cricket&slug=Australia-vs-New-Zealand',
        sourceUrl: '/api/sports/embed?sport=cricket&slug=Australia-vs-New-Zealand',
        sourceHost: 'cinepulse-proxy',
        kind: 'iframe',
        quality: 'LIVE',
      },
      ...buildBackupCricketServers('Australia-vs-New-Zealand').filter((s) => s.id !== 'srv-alr-clean-Australia-vs-New-Zealand'),
    ],
    downloads: [],
    posterUrl: buildCountryMatchBannerDataUri({
      title: 'Australia vs New Zealand',
      teamA: 'Australia',
      teamB: 'New Zealand',
      subtitle: 'Trans-Tasman Live · Ad-Free Fast Stream',
      isLive: true,
    }),
    fallbackGradient: 'from-emerald-950 via-zinc-900 to-zinc-950',
    description: 'Australia vs New Zealand live cricket coverage — popup-free & fast HLS playback.',
    addedAt: '2026-12-19',
    published: true,
  },
  {
    id: 'sport-fb-sa-eng',
    title: 'South Africa vs England (LIVE)',
    year: '2026',
    category: 'Live Cricket',
    duration: 'LIVE',
    channel: 'England & SA · Live Cricket',
    servers: buildBackupCricketServers('South-Africa-vs-England'),
    downloads: [],
    posterUrl: buildCountryMatchBannerDataUri({
      title: 'South Africa vs England',
      teamA: 'South Africa',
      teamB: 'England',
      subtitle: 'International Tour · Ad-Free Fast Stream',
      isLive: true,
    }),
    fallbackGradient: 'from-emerald-950 via-zinc-900 to-blue-950',
    description: 'South Africa vs England live cricket coverage — popup-free & fast HLS playback.',
    addedAt: '2026-12-19',
    published: true,
  },
  {
    id: 'sport-fb-pak-ban',
    title: 'Pakistan vs Bangladesh (LIVE)',
    year: '2026',
    category: 'Live Cricket',
    duration: 'LIVE',
    channel: 'Pakistan & Bangladesh · Live Cricket',
    servers: buildBackupCricketServers(),
    downloads: [],
    posterUrl: buildCountryMatchBannerDataUri({
      title: 'Pakistan vs Bangladesh',
      teamA: 'Pakistan',
      teamB: 'Bangladesh',
      subtitle: 'Asia Series · Ad-Free Fast Stream',
      isLive: true,
    }),
    fallbackGradient: 'from-green-950 via-zinc-900 to-rose-950',
    description: 'Pakistan vs Bangladesh live cricket coverage — popup-free & fast HLS playback.',
    addedAt: '2026-12-19',
    published: true,
  },
  {
    id: 'sport-fb-wi-afg',
    title: 'West Indies vs Afghanistan (LIVE)',
    year: '2026',
    category: 'Live Cricket',
    duration: 'LIVE',
    channel: 'Global Cricket · Live TV',
    servers: buildBackupCricketServers(),
    downloads: [],
    posterUrl: buildCountryMatchBannerDataUri({
      title: 'West Indies vs Afghanistan',
      teamA: 'West Indies',
      teamB: 'Afghanistan',
      subtitle: 'Global Cricket · Ad-Free Fast Stream',
      isLive: true,
    }),
    fallbackGradient: 'from-red-950 via-zinc-900 to-blue-950',
    description: 'West Indies vs Afghanistan live cricket coverage — popup-free & fast HLS playback.',
    addedAt: '2026-12-19',
    published: true,
  },
  {
    id: 'sport-fb-cricket-gold',
    title: 'Cricket Gold 24x7 Global Live',
    year: '2026',
    category: 'Live Cricket',
    duration: 'LIVE',
    channel: 'Cricket Gold · 24x7 Fast HLS',
    servers: [
      {
        id: 'srv-cg-24x7',
        label: 'Cricket Gold · Fast Direct HLS',
        embedUrl: VERIFIED_CRICKET_GOLD_HLS,
        sourceUrl: VERIFIED_CRICKET_GOLD_HLS,
        sourceHost: 'streams2.sofast.tv',
        kind: 'video',
        quality: 'LIVE',
        codec: 'HLS',
      },
      {
        id: 'srv-willow-24x7',
        label: 'Willow Sports · Live TV',
        embedUrl: WILLOW_TV_HLS,
        sourceUrl: WILLOW_TV_HLS,
        sourceHost: 'cloudfront.net',
        kind: 'video',
        quality: 'LIVE',
        codec: 'HLS',
      },
      {
        id: 'srv-dd-24x7',
        label: 'DD Sports India · Live TV',
        embedUrl: DD_SPORTS_HLS,
        sourceUrl: DD_SPORTS_HLS,
        sourceHost: 'cloudfront.net',
        kind: 'video',
        quality: 'LIVE',
        codec: 'HLS',
      },
    ],
    downloads: [],
    posterUrl: buildCountryMatchBannerDataUri({
      title: 'Cricket Gold vs World XI',
      teamA: 'Australia',
      teamB: 'India',
      subtitle: '24x7 Non-Stop Live Cricket Stream',
      isLive: true,
    }),
    fallbackGradient: 'from-amber-950 via-zinc-900 to-emerald-950',
    description: '24x7 live international cricket broadcast — instant low-data HLS startup.',
    addedAt: '2026-12-19',
    published: true,
  },
];

export function isIndiaCricketItem(item: {
  title?: string;
  channel?: string;
  description?: string;
}): boolean {
  const txt = `${item.title || ''} ${item.channel || ''}`;
  // Strong match for India national / India Women / India A / IND vs / IPL
  if (/\b(india|indian|bharat|ind\s+vs|vs\s+ind|ind-w|ind\s+u19|team\s+india|dd\s+sports|star\s+sports|jiocinema|ipl|wpl)\b/i.test(txt)) {
    return true;
  }
  return false;
}

export function isLiveCricketItem(item: { title?: string; duration?: string }): boolean {
  return /\(live\)|\[live\]/i.test(item.title || '') || String(item.duration || '').toUpperCase() === 'LIVE';
}

export function sortCricketIndiaFirst<
  T extends { title?: string; channel?: string; description?: string; duration?: string; category?: string }
>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const score = (it: T) => {
      const isCricket =
        it.category === 'Live Cricket' || /cricket|vs/i.test(`${it.title || ''} ${it.channel || ''}`);
      const isIndia = /\b(india|indian|ind\s+vs|vs\s+ind|ind-w|team\s+india|dd\s+sports|ipl|wpl)\b/i.test(
        `${it.title || ''}`
      );
      const isIndiaChannel = /\bindia\b/i.test(`${it.channel || ''}`);
      const isLive = isLiveCricketItem(it);
      // India LIVE vs another country ALWAYS #1, then India Upcoming, then other Cricket LIVE, then Cricket Upcoming, then Football/Other
      let s = 0;
      if (isCricket) s += 1000;
      if (isIndia) s += 500;
      else if (isIndiaChannel) s += 120;
      if (isLive) s += 200;
      return s;
    };
    return score(b) - score(a);
  });
}

export async function fetchClientAllrounderLiveCricketFallback(): Promise<VideoItem[]> {
  try {
    const { fetchAllDirectMatches, buildVideoItemFromDirectMatch } = await import(
      '../utils/alrCricketDirect.ts'
    );
    const matches = await fetchAllDirectMatches('cricket', true);
    if (matches.length > 0) {
      return sortCricketIndiaFirst(
        matches.map((m) => buildVideoItemFromDirectMatch(m, buildCountryMatchBannerDataUri))
      );
    }
  } catch {
    // Fall through to legacy single-endpoint fetch
  }
  try {
    const resp = await fetch('https://alrounderlive.in/api/cricket.json', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
      cache: 'no-store',
    });
    if (!resp.ok) return [];
    const raw = (await resp.json()) as unknown;
    const list = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
    const mapped: VideoItem[] = [];
    for (const m of list) {
      const status = String(m.status || '').toLowerCase();
      if (status === 'ended' || status === 'completed') continue;
      const title = typeof m.title === 'string' ? m.title.trim() : '';
      if (!title) continue;
      const slug = String(m.slug || m.id || title.replace(/\W+/g, '-').slice(0, 32));
      const isLive = status === 'live';
      const evt = (m.event && typeof m.event === 'object' ? m.event : {}) as Record<string, unknown>;
      const teamA = typeof evt.teamA === 'string' ? evt.teamA.trim() : '';
      const teamB = typeof evt.teamB === 'string' ? evt.teamB.trim() : '';
      const startLabel = typeof evt.startTimeIST === 'string' ? evt.startTimeIST : '';
      // ALWAYS put the exact live match stream FIRST (never old Cricket Gold 24x7 TV!)
      const servers = buildBackupCricketServers(slug);
      mapped.push({
        id: `sport-alr-cricket-${slug}`,
        title: `${title}${isLive ? ' (LIVE)' : ''}`,
        year: '2026',
        category: 'Live Cricket',
        duration: isLive ? 'LIVE' : startLabel || 'UPCOMING',
        channel: 'Cricket · AllrounderLive (Ad-Free)',
        servers,
        downloads: [],
        posterUrl: buildCountryMatchBannerDataUri({
          title,
          teamA,
          teamB,
          subtitle: startLabel || 'AllrounderLive · Ad-Free Stream',
          isLive,
        }),
        fallbackGradient: 'from-emerald-950/70 via-zinc-900 to-zinc-950',
        description: `${title}${startLabel ? ` · ${startLabel}` : ''} — Ad-free live cricket.`,
        addedAt: new Date().toISOString().slice(0, 10),
        published: true,
      });
    }
    return sortCricketIndiaFirst(mapped);
  } catch {
    return [];
  }
}
