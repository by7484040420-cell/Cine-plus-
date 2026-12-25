import type { EmbedServer, VideoItem } from '../types/video.ts';

export type ProviderPlaybackKind = 'direct_video' | 'hls' | 'iframe' | 'mixed';

export interface ProviderInventoryEntry {
  id: string;
  name: string;
  endpoints: string[];
  searchMechanism: string;
  movieIdentityMechanism: string;
  playbackUrlMechanism: string;
  playbackKind: ProviderPlaybackKind;
  formats: Array<'HLS' | 'DASH' | 'MP4' | 'WebM' | 'MKV' | 'Iframe'>;
  androidCompatibility: 'native_supported' | 'webview_supported' | 'remux_fallback' | 'provider_dependent';
  authorizationRequirements: string;
  errorHandling: string;
  healthHosts: string[];
}

export interface ProviderPlaybackAdapter {
  providerId: string;
  matchesServer: (server: EmbedServer) => boolean;
  normalizePlaybackUrl: (server: EmbedServer, resolveUrl: (u: string) => string) => string;
  supportsDirectSeek: (server: EmbedServer) => boolean;
  supportsRemuxFallback: (server: EmbedServer) => boolean;
  formatLabel: (server: EmbedServer) => string;
}

/**
 * Single centralized registry of ALL existing CinePulse movie & video providers
 * extracted directly from server.ts and src/utils/embedParser.ts.
 * No invented providers, no fabricated URLs.
 */
export const CINEPULSE_PROVIDER_INVENTORY: ProviderInventoryEntry[] = [
  {
    id: 'hdplay4u',
    name: 'HDPlay4u',
    endpoints: ['/api/hdplay/catalog', '/api/stream/hdplay/:key', '/hdplay-api (APK loopback)'],
    searchMechanism: 'GET /api/hdplay/catalog?q=&cat=&year=&page= (A-Z master index + live /api/search.php)',
    movieIdentityMechanism: 'IMDb ID (tt...) + normalized title/year slug',
    playbackUrlMechanism: 'Direct HLS manifest proxy (/api/stream/hdplay/:imdb.m3u8) with iframe fallback',
    playbackKind: 'mixed',
    formats: ['HLS', 'MP4', 'Iframe'],
    androidCompatibility: 'native_supported',
    authorizationRequirements: 'None for public catalog; rotating domain discovery via server.ts',
    errorHandling: 'Domain rotation + local 127.0.0.1 loopback proxy in APK + backup IMDb mirror switch',
    healthHosts: ['hdplay4u.net', 'hdplay4u.cc', 'hdplay4u.org'],
  },
  {
    id: 'vegamovies',
    name: 'VegaMovies',
    endpoints: ['/api/vegamovies/catalog', '/api/vegamovies/resolve', '/api/vegamovies/stream', '/api/vega/poster'],
    searchMechanism: 'Master index + paginated catalog scraper with fuzzy title matching',
    movieIdentityMechanism: 'Post slug + normalized title + release year',
    playbackUrlMechanism: 'Proxied HTTP Range stream (/api/vegamovies/stream) with /api/stream/remux MP4 fallback',
    playbackKind: 'direct_video',
    formats: ['MP4', 'MKV', 'WebM'],
    androidCompatibility: 'remux_fallback',
    authorizationRequirements: 'Rotating domain auto-discovery; third-party links subject to provider uptime',
    errorHandling: 'EBML/MKV MIME normalization + live ffmpeg fragmented-MP4 remux + Range 206 support',
    healthHosts: ['vegamovies29.co.in'],
  },
  {
    id: 'filmyfly',
    name: 'FilmyFly',
    endpoints: ['/api/filmyfly/catalog', '/api/filmyfly/resolve', '/api/filmyfly/stream'],
    searchMechanism: 'Redirector API domain discovery + A-Z catalog index & search',
    movieIdentityMechanism: 'Post path/slug + title + year',
    playbackUrlMechanism: 'Proxied HTTP Range stream (/api/filmyfly/stream) with /api/stream/remux MP4 fallback',
    playbackKind: 'direct_video',
    formats: ['MP4', 'MKV', 'WebM'],
    androidCompatibility: 'remux_fallback',
    authorizationRequirements: 'Redirector API domain lookup; no user login required',
    errorHandling: 'Proper Matroska MIME header + X-CinePulse-Container header + ffmpeg remux fallback',
    healthHosts: ['www.filmyfly.gifts'],
  },
  {
    id: 'hdhub4u',
    name: 'HDHub4u',
    endpoints: ['/api/hdhub4u/catalog', '/api/hdhub4u/resolve', '/api/hdhub4u/stream'],
    searchMechanism: 'Live-beacon rotating domain index + paginated movie/series search',
    movieIdentityMechanism: 'Post slug + normalized title + year',
    playbackUrlMechanism: 'Proxied HTTP Range stream (/api/hdhub4u/stream) with /api/stream/remux MP4 fallback',
    playbackKind: 'direct_video',
    formats: ['MP4', 'MKV', 'WebM'],
    androidCompatibility: 'remux_fallback',
    authorizationRequirements: 'Rotating domain beacon discovery; external CDN availability varies',
    errorHandling: 'Accept-Ranges/206 pass-through + remux fallback + alternate mirror advance',
    healthHosts: ['hdhub4u.tv', 'hdhub4u.cl'],
  },
  {
    id: 'redflix',
    name: 'RedFlix',
    endpoints: ['/api/redflix/catalog'],
    searchMechanism: 'Catalog endpoint with title lookup and IMDb ID resolution',
    movieIdentityMechanism: 'IMDb ID resolved by URL or title lookup',
    playbackUrlMechanism: 'Maps resolved IMDb ID to authorized embed mirrors',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    androidCompatibility: 'provider_dependent',
    authorizationRequirements: 'External embed provider terms apply',
    errorHandling: 'Skips dead/sandbox-blocking hosts and rotates across IMDb mirrors',
    healthHosts: ['redflix'],
  },
  {
    id: 'net27',
    name: 'Net27',
    endpoints: ['/api/net27/catalog'],
    searchMechanism: 'Catalog endpoint with TMDB ID resolution by title',
    movieIdentityMechanism: 'TMDB ID + movie/series flag',
    playbackUrlMechanism: 'Maps resolved TMDB/IMDb ID to compatible embed mirrors',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    androidCompatibility: 'provider_dependent',
    authorizationRequirements: 'TMDB_API_KEY improves metadata resolution when configured on server',
    errorHandling: 'Graceful fallback when metadata key or upstream page is unavailable',
    healthHosts: ['net27'],
  },
  {
    id: 'multimovies',
    name: 'MultiMovies',
    endpoints: ['/api/multimovies/catalog', '/api/multimovies/resolve'],
    searchMechanism: 'Title/category catalog search + resolve endpoint',
    movieIdentityMechanism: 'Post URL + normalized title + year',
    playbackUrlMechanism: 'Resolved iframe embed URLs',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    androidCompatibility: 'provider_dependent',
    authorizationRequirements: 'External provider uptime & embedding policy',
    errorHandling: 'Multi-mirror fallback and SmartBrain failure classification',
    healthHosts: ['multimovies'],
  },
  {
    id: 'cinemeta',
    name: 'Cinemeta / IMDb Catalog',
    endpoints: ['/api/cinemeta/catalog', '/api/movie/details', '/api/poster/resolve'],
    searchMechanism: 'Genre/year/type catalog query & IMDb metadata enrichment',
    movieIdentityMechanism: 'Canonical IMDb ID (tt...)',
    playbackUrlMechanism: 'Metadata provider only; links playback to verified movie mirrors',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    androidCompatibility: 'webview_supported',
    authorizationRequirements: 'Public metadata catalog; optional OMDB_API_KEY / TMDB_API_KEY enrichment',
    errorHandling: 'Cached metadata with fallback poster resolution',
    healthHosts: ['image.tmdb.org', 'www.omdbapi.com'],
  },
  {
    id: 'framextv_arrowtv',
    name: 'FrameXTV & ArrowTV',
    endpoints: ['/api/movies/framex-arrow'],
    searchMechanism: 'Rotating domain catalog sync & IMDb embed construction',
    movieIdentityMechanism: 'IMDb ID (tt...) + movie/tv season/episode',
    playbackUrlMechanism: 'https://framextv.app/embed/... and https://arrowtv.net/embed/...',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    androidCompatibility: 'provider_dependent',
    authorizationRequirements: 'External embed provider uptime & WebView policy',
    errorHandling: 'Domain auto-rotation + SmartBrain host health ranking',
    healthHosts: ['framextv.app', 'arrowtv.net'],
  },
  {
    id: 'embed_mirrors',
    name: 'IMDb Embed Mirrors (CineLite, VidPrime, VidSrc, AutoEmbed, 2Embed, VidLink, VidCore, VAPlayer, 1Tube, HNEmbed, Vidaraa)',
    endpoints: ['/api/stream/resolve', '/api/stream/probe-mirror', '/api/stream/vidaraa/:id'],
    searchMechanism: 'Direct IMDb/TMDb ID mapping (no free-text scrape required)',
    movieIdentityMechanism: 'Canonical IMDb ID (tt...) or TMDB ID + season/episode',
    playbackUrlMechanism: 'Parameterized iframe embed URLs + Vidaraa HLS proxy',
    playbackKind: 'mixed',
    formats: ['HLS', 'Iframe'],
    androidCompatibility: 'provider_dependent',
    authorizationRequirements: 'Third-party embedding policies apply; never bypasses DRM/auth',
    errorHandling: 'Dead-host blocklist + SmartBrain host latency/success ranking + automatic mirror switch',
    healthHosts: [
      'embed.cinelite.st',
      'embed.cinelite.wtf',
      'vidprime.top',
      'vidsrc.to',
      'vidsrc.sh',
      'autoembed.me',
      'www.2embed.cc',
      'vidlink.pro',
      'vidcore.io',
      'vaplayer.ru',
      'www.1tube.org',
      'hnembed.cc',
    ],
  },
  {
    id: 'archive_org',
    name: 'Internet Archive',
    endpoints: ['/api/archive/movies', '/api/dub/archive-srt'],
    searchMechanism: 'Public Archive.org JSON search API',
    movieIdentityMechanism: 'Archive.org item identifier',
    playbackUrlMechanism: 'Direct MP4/WebM HTTPS streams + SRT subtitles',
    playbackKind: 'direct_video',
    formats: ['MP4', 'WebM'],
    androidCompatibility: 'native_supported',
    authorizationRequirements: 'Public domain / Creative Commons open media',
    errorHandling: 'Direct proxy fallback if CORS blocks browser playback',
    healthHosts: ['archive.org'],
  },
  {
    id: 'dailymotion',
    name: 'Dailymotion',
    endpoints: ['/api/free-movies', '/api/stream/dm-hls/:id'],
    searchMechanism: 'Dailymotion API query + server/APK HLS manifest resolver',
    movieIdentityMechanism: 'Dailymotion video ID',
    playbackUrlMechanism: 'Direct adaptive HLS (.m3u8) via /api/stream/dm-hls/:id or iframe fallback',
    playbackKind: 'hls',
    formats: ['HLS', 'Iframe'],
    androidCompatibility: 'native_supported',
    authorizationRequirements: 'Public Dailymotion videos; respects geo/auth restrictions',
    errorHandling: 'Local 127.0.0.1 APK HLS proxy + cloud proxy fallback + Data Saver cap',
    healthHosts: ['api.dailymotion.com', 'www.dailymotion.com'],
  },
  {
    id: 'peertube',
    name: 'PeerTube',
    endpoints: ['/api/peertube/videos'],
    searchMechanism: 'Federated PeerTube REST API search',
    movieIdentityMechanism: 'Instance host + video UUID',
    playbackUrlMechanism: 'Direct HLS/MP4 stream URLs from PeerTube metadata',
    playbackKind: 'mixed',
    formats: ['HLS', 'MP4', 'WebM'],
    androidCompatibility: 'native_supported',
    authorizationRequirements: 'Open federated video instances',
    errorHandling: 'Client fallback query + direct proxy retry',
    healthHosts: ['peertube'],
  },
  {
    id: 'youtube',
    name: 'YouTube (No-Cookie / Native WebView)',
    endpoints: ['/api/movies/catalog', '/api/tv-shows', '/api/study', '/api/music/songs'],
    searchMechanism: 'YouTube discovery via server endpoints',
    movieIdentityMechanism: '11-character YouTube video ID',
    playbackUrlMechanism: 'youtube-nocookie.com embed on web; docked native WebView engine in APK',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    androidCompatibility: 'webview_supported',
    authorizationRequirements: 'Respects YouTube embeddable flag & terms of service',
    errorHandling: 'Native WebView theater fallback on Android APK',
    healthHosts: ['www.youtube.com', 'www.youtube-nocookie.com'],
  },
];

export const REMUX_SUPPORTED_PATH_RE = /\/api\/(?:vegamovies|filmyfly|hdhub4u)\/stream\?/i;

export function extractApiStreamPath(rawUrl: string): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('/api/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname.startsWith('/api/')) {
      return `${parsed.pathname}${parsed.search}`;
    }
  } catch {
    return null;
  }
  return null;
}

export function isRemuxEligibleStreamUrl(rawUrl: string): boolean {
  const apiPath = extractApiStreamPath(rawUrl);
  if (!apiPath) return false;
  return REMUX_SUPPORTED_PATH_RE.test(apiPath);
}

export function identifyProviderId(server: EmbedServer): string {
  const url = (server.embedUrl || '').toLowerCase();
  const host = (server.sourceHost || '').toLowerCase();
  const combined = `${host} ${url}`;
  if (/\/api\/stream\/hdplay\/|hdplay4u\./.test(combined)) return 'hdplay4u';
  if (/\/api\/vegamovies\/|vegamovies/.test(combined)) return 'vegamovies';
  if (/\/api\/filmyfly\/|filmyfly/.test(combined)) return 'filmyfly';
  if (/\/api\/hdhub4u\/|hdhub4u/.test(combined)) return 'hdhub4u';
  if (/redflix/.test(combined)) return 'redflix';
  if (/net27/.test(combined)) return 'net27';
  if (/multimovies/.test(combined)) return 'multimovies';
  if (/framextv\.|arrowtv\./.test(combined)) return 'framextv_arrowtv';
  if (/archive\.org/.test(combined)) return 'archive_org';
  if (/\/api\/stream\/dm-hls\/|dailymotion/.test(combined)) return 'dailymotion';
  if (/peertube/.test(combined)) return 'peertube';
  if (/youtube\.|youtube-nocookie\.|youtu\.be/.test(combined)) return 'youtube';
  if (/cinelite|vidprime|vidsrc|autoembed|2embed|vidlink|vidcore|vaplayer|1tube|hnembed|vidaraa/.test(combined)) {
    return 'embed_mirrors';
  }
  return 'unknown';
}

export const UNIFIED_PROVIDER_ADAPTERS: ProviderPlaybackAdapter[] = CINEPULSE_PROVIDER_INVENTORY.map((entry) => ({
  providerId: entry.id,
  matchesServer: (server: EmbedServer) => identifyProviderId(server) === entry.id,
  normalizePlaybackUrl: (server: EmbedServer, resolveUrl: (u: string) => string) =>
    resolveUrl(server.embedUrl),
  supportsDirectSeek: (server: EmbedServer) => server.kind === 'video',
  supportsRemuxFallback: (server: EmbedServer) =>
    server.kind === 'video' && isRemuxEligibleStreamUrl(server.embedUrl),
  formatLabel: (server: EmbedServer) => {
    if (server.kind === 'iframe') return 'Embedded Player';
    if (/\.m3u8(\?|$)|\/api\/stream\/(hdplay|dm-hls|vidaraa)\//i.test(server.embedUrl)) return 'HLS Adaptive';
    if (/\.webm(\?|$)/i.test(server.embedUrl)) return 'WebM Direct';
    if (/\.mkv(\?|$)/i.test(server.embedUrl)) return 'MKV (Remux Capable)';
    return 'MP4 Direct';
  },
}));

export function getProviderAdapterForServer(server: EmbedServer): ProviderPlaybackAdapter | null {
  return UNIFIED_PROVIDER_ADAPTERS.find((a) => a.matchesServer(server)) ?? null;
}

export function getCanonicalMovieKey(item: Pick<VideoItem, 'id' | 'imdbId' | 'title' | 'year'>): string {
  const imdb = item.imdbId?.trim().toLowerCase();
  if (imdb && /^tt\d{6,10}$/.test(imdb)) return `imdb:${imdb}`;
  const cleanTitle = (item.title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const yr = (item.year || '').match(/\b(19\d{2}|20\d{2})\b/)?.[1] ?? '';
  return cleanTitle ? `title:${cleanTitle}:${yr}` : `id:${item.id}`;
}
