import type { EmbedServer, VideoItem } from '../types/video.ts';

export type ProviderPlaybackKind = 'direct_video' | 'hls' | 'dash' | 'iframe' | 'mixed';

export type ProviderAuthorizationStatus =
  | 'public_open'
  | 'platform_terms'
  | 'unverified_external'
  | 'iframe_blocked';

export type ProviderFormat = 'HLS' | 'DASH' | 'MP4' | 'WebM' | 'MKV' | 'Iframe';

export interface ProviderInventoryEntry {
  id: string;
  name: string;
  category: 'catalog' | 'embed' | 'public_media' | 'directory_only';
  endpoints: string[];
  searchMechanism: string;
  movieIdentityMechanism: string;
  playbackUrlMechanism: string;
  playbackKind: ProviderPlaybackKind;
  formats: ProviderFormat[];
  androidCompatibility: 'native_supported' | 'webview_supported' | 'remux_fallback' | 'provider_dependent' | 'blocked_iframe';
  webCompatibility: 'supported' | 'remux_fallback' | 'provider_dependent' | 'blocked_iframe';
  authorizationStatus: ProviderAuthorizationStatus;
  authorizationRequirements: string;
  errorHandling: string;
  healthHosts: string[];
  probeUrls?: string[];
}

export interface ProviderPlaybackMetadata {
  providerId: string;
  movieKey: string;
  playbackUrl: string;
  kind: 'video' | 'iframe';
  formatLabel: string;
  language: string;
  quality: string;
  supportsDirectSeek: boolean;
  supportsRemuxFallback: boolean;
  authorizationStatus: ProviderAuthorizationStatus;
  webCompatibility: ProviderInventoryEntry['webCompatibility'];
  androidCompatibility: ProviderInventoryEntry['androidCompatibility'];
}

export interface UniversalProviderAdapter {
  providerId: string;
  entry: ProviderInventoryEntry;
  matchesServer: (server: EmbedServer) => boolean;
  resolveExactIdentity: (item: Pick<VideoItem, 'id' | 'imdbId' | 'title' | 'year'>) => string;
  getPlaybackMetadata: (
    item: Pick<VideoItem, 'id' | 'imdbId' | 'title' | 'year' | 'category'>,
    server: EmbedServer,
    resolveUrl: (u: string) => string
  ) => ProviderPlaybackMetadata;
  detectFormats: (server: EmbedServer) => ProviderFormat[];
  detectLanguage: (item: Pick<VideoItem, 'title' | 'category'>, server: EmbedServer) => string;
  detectQuality: (server: EmbedServer) => string;
  normalizePlaybackUrl: (server: EmbedServer, resolveUrl: (u: string) => string) => string;
  supportsDirectSeek: (server: EmbedServer) => boolean;
  supportsRemuxFallback: (server: EmbedServer) => boolean;
  formatLabel: (server: EmbedServer) => string;
  getCompatibility: () => {
    web: ProviderInventoryEntry['webCompatibility'];
    android: ProviderInventoryEntry['androidCompatibility'];
  };
}

export interface ProviderPluginConfig {
  id: string;
  name: string;
  baseUrl: string;
  healthUrl?: string;
  playbackKind: ProviderPlaybackKind;
  formats: ProviderFormat[];
  authorizationStatus: ProviderAuthorizationStatus;
  authorizationNotes: string;
  searchEndpoint?: string;
  identityScheme: 'imdb' | 'tmdb' | 'slug' | 'uuid';
}

export interface PluginValidationResult {
  ok: boolean;
  checks: {
    authorizationDeclared: boolean;
    httpsOnly: boolean;
    ssrfSafe: boolean;
    validFormats: boolean;
    uniqueId: boolean;
    apiContractValid: boolean;
  };
  errors: string[];
  warnings: string[];
}

/**
 * Single centralized registry of ALL existing CinePulse providers + audited services.
 * No invented providers, no fabricated stream URLs, honest authorization classification.
 */
export const CINEPULSE_PROVIDER_INVENTORY: ProviderInventoryEntry[] = [
  {
    id: 'hdplay4u',
    name: 'HDPlay4u',
    category: 'catalog',
    endpoints: ['/api/hdplay/catalog', '/api/stream/hdplay/:key', '/hdplay-api (APK loopback)'],
    searchMechanism: 'GET /api/hdplay/catalog?q=&cat=&year=&page= (A-Z master index + live /api/search.php)',
    movieIdentityMechanism: 'IMDb ID (tt...) + normalized title/year slug',
    playbackUrlMechanism: 'Direct HLS manifest proxy (/api/stream/hdplay/:imdb.m3u8) with iframe fallback',
    playbackKind: 'mixed',
    formats: ['HLS', 'MP4', 'Iframe'],
    webCompatibility: 'supported',
    androidCompatibility: 'native_supported',
    authorizationStatus: 'unverified_external',
    authorizationRequirements: 'Third-party aggregator; verify content rights & terms before production distribution',
    errorHandling: 'Domain rotation + local 127.0.0.1 loopback proxy in APK + backup IMDb mirror switch',
    healthHosts: ['hdplay4u.net', 'hdplay4u.cc', 'hdplay4u.org'],
    probeUrls: ['https://hdplay4u.net/'],
  },
  {
    id: 'vegamovies',
    name: 'VegaMovies',
    category: 'catalog',
    endpoints: ['/api/vegamovies/catalog', '/api/vegamovies/resolve', '/api/vegamovies/stream', '/api/vega/poster'],
    searchMechanism: 'Master index + paginated catalog scraper with fuzzy title matching',
    movieIdentityMechanism: 'Post slug + normalized title + release year',
    playbackUrlMechanism: 'Proxied HTTP Range stream (/api/vegamovies/stream) with /api/stream/remux MP4 fallback',
    playbackKind: 'direct_video',
    formats: ['MP4', 'MKV', 'WebM'],
    webCompatibility: 'remux_fallback',
    androidCompatibility: 'remux_fallback',
    authorizationStatus: 'unverified_external',
    authorizationRequirements: 'Third-party catalog scraper; requires rights verification before public commercial use',
    errorHandling: 'EBML/MKV MIME normalization + live ffmpeg fragmented-MP4 remux + Range 206 support',
    healthHosts: ['vegamovies29.co.in'],
    probeUrls: ['https://vegamovies29.co.in/'],
  },
  {
    id: 'filmyfly',
    name: 'FilmyFly (Retired)',
    category: 'catalog',
    endpoints: ['/api/filmyfly/catalog', '/api/filmyfly/resolve', '/api/filmyfly/stream'],
    searchMechanism: 'Disabled — removed from active catalog & playback per reliability audit',
    movieIdentityMechanism: 'Post path/slug + title + year',
    playbackUrlMechanism: 'Retired; titles migrated to HDPlay4u / HDHub4u / VegaMovies / CineLite / VidPrime / FrameXTV',
    playbackKind: 'direct_video',
    formats: ['MP4', 'MKV', 'WebM'],
    webCompatibility: 'blocked_iframe',
    androidCompatibility: 'blocked_iframe',
    authorizationStatus: 'iframe_blocked',
    authorizationRequirements: 'Retired from active playback due to unreliable streams',
    errorHandling: 'Auto-migrated to exact-IMDb verified mirrors',
    healthHosts: ['www.filmyfly.gifts'],
    probeUrls: ['https://www.filmyfly.gifts/'],
  },
  {
    id: 'hdhub4u',
    name: 'HDHub4u',
    category: 'catalog',
    endpoints: ['/api/hdhub4u/catalog', '/api/hdhub4u/resolve', '/api/hdhub4u/stream'],
    searchMechanism: 'Live-beacon rotating domain index + paginated movie/series search',
    movieIdentityMechanism: 'Post slug + normalized title + year',
    playbackUrlMechanism: 'Proxied HTTP Range stream (/api/hdhub4u/stream) with /api/stream/remux MP4 fallback',
    playbackKind: 'direct_video',
    formats: ['MP4', 'MKV', 'WebM'],
    webCompatibility: 'remux_fallback',
    androidCompatibility: 'remux_fallback',
    authorizationStatus: 'unverified_external',
    authorizationRequirements: 'Third-party catalog scraper; requires rights verification before public commercial use',
    errorHandling: 'Accept-Ranges/206 pass-through + remux fallback + alternate mirror advance',
    healthHosts: ['hdhub4u.tv', 'hdhub4u.cl'],
    probeUrls: ['https://hdhub4u.tv/'],
  },
  {
    id: 'redflix',
    name: 'RedFlix',
    category: 'catalog',
    endpoints: ['/api/redflix/catalog'],
    searchMechanism: 'Catalog endpoint with title lookup and IMDb ID resolution',
    movieIdentityMechanism: 'IMDb ID resolved by URL or title lookup',
    playbackUrlMechanism: 'Maps resolved IMDb ID to embed mirrors',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    webCompatibility: 'provider_dependent',
    androidCompatibility: 'provider_dependent',
    authorizationStatus: 'unverified_external',
    authorizationRequirements: 'External catalog source; third-party terms apply',
    errorHandling: 'Skips dead/sandbox-blocking hosts and rotates across IMDb mirrors',
    healthHosts: ['redflix'],
  },
  {
    id: 'net27',
    name: 'Net27',
    category: 'catalog',
    endpoints: ['/api/net27/catalog'],
    searchMechanism: 'Catalog endpoint with TMDB ID resolution by title',
    movieIdentityMechanism: 'TMDB ID + movie/series flag',
    playbackUrlMechanism: 'Maps resolved TMDB/IMDb ID to compatible embed mirrors',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    webCompatibility: 'provider_dependent',
    androidCompatibility: 'provider_dependent',
    authorizationStatus: 'unverified_external',
    authorizationRequirements: 'TMDB_API_KEY improves metadata resolution when configured on server',
    errorHandling: 'Graceful fallback when metadata key or upstream page is unavailable',
    healthHosts: ['net27'],
  },
  {
    id: 'watchtv_gd',
    name: 'WatchTV.gd (TMDB Catalog)',
    category: 'catalog',
    endpoints: ['/api/watchtv/catalog'],
    searchMechanism: 'Reads open public catalog pages (/to, /movies, /tv, /trending, /most-watched) without bypassing bot checks',
    movieIdentityMechanism: 'TMDB ID + movie/series flag',
    playbackUrlMechanism: 'Site itself sends X-Frame-Options: SAMEORIGIN; maps discovered TMDB IDs to playable multi-mirror embeds',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    webCompatibility: 'provider_dependent',
    androidCompatibility: 'provider_dependent',
    authorizationStatus: 'unverified_external',
    authorizationRequirements: 'Open catalog pages only; /search & /country/in challenge requests and are not bypassed',
    errorHandling: 'Graceful fallback if upstream page is unavailable or returns a challenge',
    healthHosts: ['watchtv.gd'],
    probeUrls: ['https://watchtv.gd/to'],
  },
  {
    id: 'multimovies',
    name: 'MultiMovies',
    category: 'catalog',
    endpoints: ['/api/multimovies/catalog', '/api/multimovies/resolve'],
    searchMechanism: 'Title/category catalog search + resolve endpoint',
    movieIdentityMechanism: 'Post URL + normalized title + year',
    playbackUrlMechanism: 'Resolved iframe embed URLs',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    webCompatibility: 'provider_dependent',
    androidCompatibility: 'provider_dependent',
    authorizationStatus: 'unverified_external',
    authorizationRequirements: 'External provider uptime & embedding policy apply',
    errorHandling: 'Multi-mirror fallback and SmartBrain failure classification',
    healthHosts: ['multimovies'],
  },
  {
    id: 'cinemeta',
    name: 'Cinemeta / IMDb Catalog',
    category: 'catalog',
    endpoints: ['/api/cinemeta/catalog', '/api/movie/details', '/api/poster/resolve'],
    searchMechanism: 'Genre/year/type catalog query & IMDb metadata enrichment',
    movieIdentityMechanism: 'Canonical IMDb ID (tt...)',
    playbackUrlMechanism: 'Metadata provider only; links playback to configured movie mirrors',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    webCompatibility: 'supported',
    androidCompatibility: 'webview_supported',
    authorizationStatus: 'public_open',
    authorizationRequirements: 'Public metadata catalog; optional OMDB_API_KEY / TMDB_API_KEY enrichment',
    errorHandling: 'Cached metadata with fallback poster resolution',
    healthHosts: ['image.tmdb.org', 'www.omdbapi.com'],
    probeUrls: ['https://www.omdbapi.com/'],
  },
  {
    id: 'framextv_arrowtv',
    name: 'FrameXTV & ArrowTV',
    category: 'embed',
    endpoints: ['/api/movies/framex-arrow'],
    searchMechanism: 'Rotating domain catalog sync & IMDb embed construction',
    movieIdentityMechanism: 'IMDb ID (tt...) + movie/tv season/episode',
    playbackUrlMechanism: 'https://framextv.app/embed/... and https://arrowtv.net/embed/...',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    webCompatibility: 'provider_dependent',
    androidCompatibility: 'provider_dependent',
    authorizationStatus: 'unverified_external',
    authorizationRequirements: 'External embed provider; verify embedding permissions & terms',
    errorHandling: 'Domain auto-rotation + SmartBrain host health ranking',
    healthHosts: ['framextv.app', 'arrowtv.net'],
    probeUrls: ['https://framextv.app/', 'https://arrowtv.net/'],
  },
  {
    id: 'cinelite',
    name: 'CineLite (cinelite.st / embed.cinelite.st / embed.cinelite.wtf)',
    category: 'embed',
    endpoints: ['/api/stream/probe-mirror'],
    searchMechanism: 'IMDb/TMDB ID parameterized embed mapping',
    movieIdentityMechanism: 'Canonical IMDb ID (tt...) or TMDB ID + season/episode',
    playbackUrlMechanism: 'https://embed.cinelite.st/{movie|tv}/{id} and https://embed.cinelite.wtf/...',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    webCompatibility: 'provider_dependent',
    androidCompatibility: 'provider_dependent',
    authorizationStatus: 'unverified_external',
    authorizationRequirements: 'embed.cinelite.st sends CSP frame-ancestors *; third-party content rights not verified',
    errorHandling: 'Automatic mirror switch via SmartBrain if embed fails or stalls',
    healthHosts: ['cinelite.st', 'embed.cinelite.st', 'embed.cinelite.wtf'],
    probeUrls: ['https://embed.cinelite.st/', 'https://embed.cinelite.wtf/', 'https://cinelite.st/'],
  },
  {
    id: 'embed_mirrors',
    name: 'IMDb Embed Mirrors (VidPrime, VidSrc, AutoEmbed, 2Embed, VidLink, VidCore, VAPlayer, 1Tube, HNEmbed, VidRift, VidFast)',
    category: 'embed',
    endpoints: ['/api/stream/resolve', '/api/stream/probe-mirror', '/api/stream/vidaraa/:id'],
    searchMechanism: 'Direct IMDb/TMDB ID mapping',
    movieIdentityMechanism: 'Canonical IMDb ID (tt...) or TMDB ID + season/episode',
    playbackUrlMechanism: 'Parameterized iframe embed URLs + Vidaraa HLS proxy',
    playbackKind: 'mixed',
    formats: ['HLS', 'Iframe'],
    webCompatibility: 'provider_dependent',
    androidCompatibility: 'provider_dependent',
    authorizationStatus: 'unverified_external',
    authorizationRequirements: 'Audit note: vidfast.vc returns X-Frame-Options: DENY; vidcore.io & autoembed.me root return SAMEORIGIN; verify rights before use',
    errorHandling: 'Header-aware blocklist + SmartBrain host latency/success ranking + automatic mirror switch',
    healthHosts: [
      'vidprime.top',
      'vidsrc.to',
      'vidsrc.sh',
      'hnembed.cc',
      'autoembed.me',
      'www.2embed.cc',
      'vidlink.pro',
      'vidfast.vc',
      'vidcore.io',
      'vaplayer.ru',
      'vidrift.net',
      'www.1tube.org',
    ],
    probeUrls: [
      'https://vidprime.top/',
      'https://vidsrc.to/',
      'https://vidsrc.sh/',
      'https://hnembed.cc/',
      'https://autoembed.me/',
      'https://www.2embed.cc/',
      'https://vidlink.pro/',
      'https://vidfast.vc/',
      'https://vidcore.io/',
      'https://vaplayer.ru/',
      'https://vidrift.net/',
      'https://www.1tube.org/',
    ],
  },
  {
    id: 'netplayz_dir',
    name: 'NetPlayz (netplayz.top)',
    category: 'directory_only',
    endpoints: ['/api/tbcpl/directory'],
    searchMechanism: 'Directory listing only (not integrated as direct stream scraper)',
    movieIdentityMechanism: 'External link reference only',
    playbackUrlMechanism: 'Not embedded — returns HTTP 403 and X-Frame-Options: SAMEORIGIN',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    webCompatibility: 'blocked_iframe',
    androidCompatibility: 'blocked_iframe',
    authorizationStatus: 'iframe_blocked',
    authorizationRequirements: 'Blocks iframe embedding (SAMEORIGIN / 403); not an approved playback API',
    errorHandling: 'Excluded from automatic iframe player selection',
    healthHosts: ['netplayz.top'],
    probeUrls: ['https://netplayz.top/'],
  },
  {
    id: 'rivestream_dir',
    name: 'RiveStream (rivestream.app)',
    category: 'directory_only',
    endpoints: ['/api/stream/probe-mirror'],
    searchMechanism: 'Blocklisted in DEAD_MIRROR_HOST_RE',
    movieIdentityMechanism: 'External reference only',
    playbackUrlMechanism: 'Not embedded — returns HTTP 403 and X-Frame-Options: SAMEORIGIN',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    webCompatibility: 'blocked_iframe',
    androidCompatibility: 'blocked_iframe',
    authorizationStatus: 'iframe_blocked',
    authorizationRequirements: 'Blocks iframe embedding (SAMEORIGIN / 403); already excluded from active mirrors',
    errorHandling: 'Filtered out automatically by sanitizeEmbedServers()',
    healthHosts: ['www.rivestream.app', 'rivestream.app'],
    probeUrls: ['https://www.rivestream.app/'],
  },
  {
    id: 'rivo_dir',
    name: 'Rivo (rivo.st)',
    category: 'directory_only',
    endpoints: ['/api/tbcpl/directory'],
    searchMechanism: 'Directory listing only (tb-rivo)',
    movieIdentityMechanism: 'External link reference only',
    playbackUrlMechanism: 'Not embedded — root sends X-Frame-Options: SAMEORIGIN',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    webCompatibility: 'blocked_iframe',
    androidCompatibility: 'blocked_iframe',
    authorizationStatus: 'iframe_blocked',
    authorizationRequirements: 'Blocks iframe embedding (SAMEORIGIN); verify API/terms before integrating',
    errorHandling: 'Excluded from automatic iframe player selection',
    healthHosts: ['rivo.st'],
    probeUrls: ['https://rivo.st/'],
  },
  {
    id: 'daoban_dir',
    name: 'Daoban (daoban.lol)',
    category: 'directory_only',
    endpoints: ['/api/tbcpl/directory'],
    searchMechanism: 'External directory link only (not scraped — returns HTTP 403 Forbidden via Cloudflare)',
    movieIdentityMechanism: 'External link reference only',
    playbackUrlMechanism: 'Not embedded — returns HTTP 403, X-Frame-Options: DENY, and CSP frame-ancestors none',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    webCompatibility: 'blocked_iframe',
    androidCompatibility: 'blocked_iframe',
    authorizationStatus: 'iframe_blocked',
    authorizationRequirements: 'Blocks both automated HTTP requests (403) and iframe embedding (DENY / frame-ancestors none)',
    errorHandling: 'Excluded from automatic scraping and iframe player selection; open externally in browser',
    healthHosts: ['daoban.lol'],
    probeUrls: ['https://daoban.lol/'],
  },
  {
    id: 'archive_org',
    name: 'Internet Archive',
    category: 'public_media',
    endpoints: ['/api/archive/movies', '/api/dub/archive-srt'],
    searchMechanism: 'Public Archive.org JSON search API',
    movieIdentityMechanism: 'Archive.org item identifier',
    playbackUrlMechanism: 'Direct MP4/WebM HTTPS streams + SRT subtitles',
    playbackKind: 'direct_video',
    formats: ['MP4', 'WebM'],
    webCompatibility: 'supported',
    androidCompatibility: 'native_supported',
    authorizationStatus: 'public_open',
    authorizationRequirements: 'Public domain / Creative Commons open media',
    errorHandling: 'Direct proxy fallback if CORS blocks browser playback',
    healthHosts: ['archive.org'],
    probeUrls: ['https://archive.org/'],
  },
  {
    id: 'dailymotion',
    name: 'Dailymotion',
    category: 'public_media',
    endpoints: ['/api/free-movies', '/api/stream/dm-hls/:id'],
    searchMechanism: 'Dailymotion API query + server/APK HLS manifest resolver',
    movieIdentityMechanism: 'Dailymotion video ID',
    playbackUrlMechanism: 'Direct adaptive HLS (.m3u8) via /api/stream/dm-hls/:id or iframe fallback',
    playbackKind: 'hls',
    formats: ['HLS', 'Iframe'],
    webCompatibility: 'supported',
    androidCompatibility: 'native_supported',
    authorizationStatus: 'platform_terms',
    authorizationRequirements: 'Public Dailymotion videos; respects geo/auth restrictions & platform terms',
    errorHandling: 'Local 127.0.0.1 APK HLS proxy + cloud proxy fallback + Data Saver cap',
    healthHosts: ['api.dailymotion.com', 'www.dailymotion.com'],
    probeUrls: ['https://www.dailymotion.com/'],
  },
  {
    id: 'peertube',
    name: 'PeerTube',
    category: 'public_media',
    endpoints: ['/api/peertube/videos'],
    searchMechanism: 'Federated PeerTube REST API search',
    movieIdentityMechanism: 'Instance host + video UUID',
    playbackUrlMechanism: 'Direct HLS/MP4 stream URLs from PeerTube metadata',
    playbackKind: 'mixed',
    formats: ['HLS', 'MP4', 'WebM'],
    webCompatibility: 'supported',
    androidCompatibility: 'native_supported',
    authorizationStatus: 'public_open',
    authorizationRequirements: 'Open federated video instances (availability varies by instance)',
    errorHandling: 'Client fallback query + direct proxy retry',
    healthHosts: ['peertube'],
  },
  {
    id: 'youtube',
    name: 'YouTube (No-Cookie / Native WebView)',
    category: 'public_media',
    endpoints: ['/api/movies/catalog', '/api/tv-shows', '/api/study', '/api/music/songs'],
    searchMechanism: 'YouTube discovery via server endpoints',
    movieIdentityMechanism: '11-character YouTube video ID',
    playbackUrlMechanism: 'youtube-nocookie.com embed on web; docked native WebView engine in APK',
    playbackKind: 'iframe',
    formats: ['Iframe'],
    webCompatibility: 'supported',
    androidCompatibility: 'webview_supported',
    authorizationStatus: 'platform_terms',
    authorizationRequirements: 'Respects YouTube embeddable flag & terms of service',
    errorHandling: 'Native WebView theater fallback on Android APK',
    healthHosts: ['www.youtube.com', 'www.youtube-nocookie.com'],
    probeUrls: ['https://www.youtube.com/'],
  },
];

// Hosts confirmed by live HTTP header inspection to forbid iframe embedding
export const CONFIRMED_IFRAME_BLOCKED_HOSTS = new Set([
  'vidfast.vc',
  'netplayz.top',
  'rivestream.app',
  'www.rivestream.app',
  'rivo.st',
  'vidcore.io',
]);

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

export function isIframeBlockedHost(rawUrlOrHost: string): boolean {
  const clean = (rawUrlOrHost || '').trim().toLowerCase();
  if (!clean) return false;
  try {
    const host = clean.includes('://') ? new URL(clean).hostname.toLowerCase() : clean.split('/')[0];
    return CONFIRMED_IFRAME_BLOCKED_HOSTS.has(host) || CONFIRMED_IFRAME_BLOCKED_HOSTS.has(host.replace(/^www\./, ''));
  } catch {
    return false;
  }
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
  if (/watchtv\.gd/.test(combined)) return 'watchtv_gd';
  if (/daoban\.lol/.test(combined)) return 'daoban_dir';
  if (/multimovies/.test(combined)) return 'multimovies';
  if (/framextv\.|arrowtv\./.test(combined)) return 'framextv_arrowtv';
  if (/cinelite\./.test(combined)) return 'cinelite';
  if (/netplayz\./.test(combined)) return 'netplayz_dir';
  if (/rivestream\./.test(combined)) return 'rivestream_dir';
  if (/\brivo\.st\b/.test(combined)) return 'rivo_dir';
  if (/archive\.org/.test(combined)) return 'archive_org';
  if (/\/api\/stream\/dm-hls\/|dailymotion/.test(combined)) return 'dailymotion';
  if (/peertube/.test(combined)) return 'peertube';
  if (/youtube\.|youtube-nocookie\.|youtu\.be/.test(combined)) return 'youtube';
  if (/vidprime|vidsrc|autoembed|2embed|vidlink|vidcore|vaplayer|1tube|hnembed|vidaraa|vidrift|vidfast/.test(combined)) {
    return 'embed_mirrors';
  }
  return 'unknown';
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

function buildAdapter(entry: ProviderInventoryEntry): UniversalProviderAdapter {
  const formatLabel = (server: EmbedServer): string => {
    if (server.kind === 'iframe') return 'Embedded Player';
    if (/\.mpd(\?|$)/i.test(server.embedUrl)) return 'DASH Adaptive';
    if (/\.m3u8(\?|$)|\/api\/stream\/(hdplay|dm-hls|vidaraa)\//i.test(server.embedUrl)) return 'HLS Adaptive';
    if (/\.webm(\?|$)/i.test(server.embedUrl)) return 'WebM Direct';
    if (/\.mkv(\?|$)/i.test(server.embedUrl)) return 'MKV (Remux Capable)';
    return 'MP4 Direct';
  };
  const detectFormats = (server: EmbedServer): ProviderFormat[] => {
    if (server.kind === 'iframe') return ['Iframe'];
    const u = server.embedUrl.toLowerCase();
    const out: ProviderFormat[] = [];
    if (/\.m3u8|\/api\/stream\/(hdplay|dm-hls|vidaraa)\//.test(u)) out.push('HLS');
    if (/\.mpd/.test(u)) out.push('DASH');
    if (/\.webm/.test(u)) out.push('WebM');
    if (/\.mkv/.test(u)) out.push('MKV');
    if (out.length === 0) out.push('MP4');
    return out;
  };
  return {
    providerId: entry.id,
    entry,
    matchesServer: (server) => identifyProviderId(server) === entry.id,
    resolveExactIdentity: (item) => getCanonicalMovieKey(item),
    normalizePlaybackUrl: (server, resolveUrl) => resolveUrl(server.embedUrl),
    supportsDirectSeek: (server) => server.kind === 'video',
    supportsRemuxFallback: (server) =>
      server.kind === 'video' && isRemuxEligibleStreamUrl(server.embedUrl),
    formatLabel,
    detectFormats,
    detectLanguage: (item, server) => {
      const text = `${item.title || ''} ${item.category || ''} ${server.label || ''}`.toLowerCase();
      if (/\bhindi\b|\bhin\b|dual\s*audio/.test(text)) return 'hi';
      if (/\btamil\b/.test(text)) return 'ta';
      if (/\btelugu\b/.test(text)) return 'te';
      if (/\bbhojpuri\b/.test(text)) return 'bho';
      if (/\bpunjabi\b/.test(text)) return 'pa';
      return 'auto';
    },
    detectQuality: (server) => server.quality || 'Auto',
    getCompatibility: () => ({
      web: entry.webCompatibility,
      android: entry.androidCompatibility,
    }),
    getPlaybackMetadata: (item, server, resolveUrl) => ({
      providerId: entry.id,
      movieKey: getCanonicalMovieKey(item),
      playbackUrl: resolveUrl(server.embedUrl),
      kind: server.kind,
      formatLabel: formatLabel(server),
      language: /hindi|dual\s*audio/i.test(`${item.title} ${server.label}`) ? 'hi' : 'auto',
      quality: server.quality || 'Auto',
      supportsDirectSeek: server.kind === 'video',
      supportsRemuxFallback: server.kind === 'video' && isRemuxEligibleStreamUrl(server.embedUrl),
      authorizationStatus: entry.authorizationStatus,
      webCompatibility: entry.webCompatibility,
      androidCompatibility: entry.androidCompatibility,
    }),
  };
}

export const UNIFIED_PROVIDER_ADAPTERS: UniversalProviderAdapter[] =
  CINEPULSE_PROVIDER_INVENTORY.map(buildAdapter);

const dynamicPluginRegistry = new Map<string, ProviderPluginConfig>();

const ALLOWED_FORMATS = new Set<ProviderFormat>(['HLS', 'DASH', 'MP4', 'WebM', 'MKV', 'Iframe']);
const PRIVATE_HOST_RE =
  /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.|0\.0\.0\.0|\[::1\]|metadata\.google\.internal)/i;

/**
 * Future-proof plug-in validation gate: enforces authorization declaration,
 * HTTPS-only endpoints, SSRF safety, valid format declarations, and unique IDs.
 */
export function validateProviderPluginConfig(
  raw: Partial<ProviderPluginConfig>,
  existingIds: Set<string> = new Set(CINEPULSE_PROVIDER_INVENTORY.map((p) => p.id))
): PluginValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const id = String(raw.id || '').trim().toLowerCase();
  const name = String(raw.name || '').trim();
  const baseUrl = String(raw.baseUrl || '').trim();
  const healthUrl = String(raw.healthUrl || baseUrl).trim();
  const formats = Array.isArray(raw.formats) ? raw.formats : [];
  const authStatus = raw.authorizationStatus;
  const authNotes = String(raw.authorizationNotes || '').trim();

  const apiContractValid = Boolean(/^[a-z][a-z0-9_-]{2,31}$/.test(id) && name.length >= 2 && raw.identityScheme && raw.playbackKind);
  if (!apiContractValid) {
    errors.push('id (lowercase alphanumeric, 3-32 chars), name, playbackKind, and identityScheme are required.');
  }

  const uniqueId = Boolean(id && !existingIds.has(id));
  if (id && !uniqueId) {
    errors.push(`Provider id "${id}" already exists in the registry.`);
  }

  let httpsOnly = false;
  let ssrfSafe = false;
  try {
    const parsedBase = new URL(baseUrl);
    httpsOnly = parsedBase.protocol === 'https:';
    ssrfSafe = !PRIVATE_HOST_RE.test(parsedBase.hostname);
    if (!httpsOnly) errors.push('baseUrl must use HTTPS.');
    if (!ssrfSafe) errors.push('baseUrl must not target private/loopback/internal hosts.');
    if (healthUrl && healthUrl !== baseUrl) {
      const parsedHealth = new URL(healthUrl);
      if (parsedHealth.protocol !== 'https:') {
        httpsOnly = false;
        errors.push('healthUrl must use HTTPS.');
      }
      if (PRIVATE_HOST_RE.test(parsedHealth.hostname)) {
        ssrfSafe = false;
        errors.push('healthUrl must not target private/loopback/internal hosts.');
      }
    }
  } catch {
    errors.push('baseUrl (and healthUrl if provided) must be valid absolute URLs.');
  }

  const validFormats = formats.length > 0 && formats.every((f) => ALLOWED_FORMATS.has(f));
  if (!validFormats) {
    errors.push('formats must include one or more of: HLS, DASH, MP4, WebM, MKV, Iframe.');
  }

  const authorizationDeclared = Boolean(
    authStatus &&
      ['public_open', 'platform_terms', 'unverified_external', 'iframe_blocked'].includes(authStatus) &&
      authNotes.length >= 8
  );
  if (!authorizationDeclared) {
    errors.push('authorizationStatus and authorizationNotes (8+ chars) are required.');
  } else if (authStatus === 'unverified_external') {
    warnings.push('Marked unverified_external — verify rights and embedding terms before enabling for end users.');
  } else if (authStatus === 'iframe_blocked') {
    warnings.push('Marked iframe_blocked — adapter will not auto-select this provider inside WebView/iframes.');
  }

  if (formats.includes('MKV')) {
    warnings.push('MKV container requires codec inspection or server-side remux fallback for Android WebView.');
  }

  return {
    ok: errors.length === 0,
    checks: {
      authorizationDeclared,
      httpsOnly,
      ssrfSafe,
      validFormats,
      uniqueId,
      apiContractValid,
    },
    errors,
    warnings,
  };
}

export function registerDynamicProviderPlugin(config: ProviderPluginConfig): PluginValidationResult {
  const existingIds = new Set([
    ...CINEPULSE_PROVIDER_INVENTORY.map((p) => p.id),
    ...dynamicPluginRegistry.keys(),
  ]);
  const validation = validateProviderPluginConfig(config, existingIds);
  if (validation.ok) {
    dynamicPluginRegistry.set(config.id.toLowerCase(), config);
  }
  return validation;
}

export function listDynamicProviderPlugins(): ProviderPluginConfig[] {
  return Array.from(dynamicPluginRegistry.values());
}

export function getProviderAdapterForServer(server: EmbedServer): UniversalProviderAdapter | null {
  return UNIFIED_PROVIDER_ADAPTERS.find((a) => a.matchesServer(server)) ?? null;
}
