function extractYoutubeVideoIdFromStr(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  const match = trimmed.match(
    /(?:youtube\.com\/(?:watch\?v=|embed\/|live\/|shorts\/)|youtube-nocookie\.com\/embed\/|youtu\.be\/|i\.ytimg\.com\/vi\/)([a-zA-Z0-9_-]{11})/i
  );
  return match?.[1] ?? null;
}

function extractDailymotionIdFromStr(raw: string | undefined): string | null {
  if (!raw) return null;
  const match = raw.match(
    /(?:dailymotion\.com\/(?:embed\/)?video\/|dm-hls\/)([a-zA-Z0-9]{4,24})/i
  );
  return match?.[1]?.toLowerCase() ?? null;
}

function extractPeerTubeUuidFromStr(raw: string | undefined): string | null {
  if (!raw) return null;
  const match = raw.match(
    /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
  );
  return match?.[1]?.toLowerCase() ?? null;
}

export interface DedupeCandidate {
  id: string;
  title?: string;
  posterUrl?: string;
  category?: string;
  servers?: ReadonlyArray<{ embedUrl?: string; sourceUrl?: string }>;
}

export function getCanonicalMediaKey(item: Pick<DedupeCandidate, 'id' | 'posterUrl' | 'servers'>): string {
  const rawId = (item.id || '').trim();
  const ytFromId = rawId.match(/^yt-(?:all-|mov-|song-|cric-|news-|tv-|study-)?([a-zA-Z0-9_-]{11})$/i);
  if (ytFromId?.[1]) return `yt:${ytFromId[1]}`;

  const dmFromId = rawId.match(/^dm-(?:hls-)?([a-zA-Z0-9]{4,24})$/i);
  if (dmFromId?.[1]) return `dm:${dmFromId[1].toLowerCase()}`;

  const ptFromId = extractPeerTubeUuidFromStr(rawId);
  if (ptFromId) return `pt:${ptFromId}`;

  for (const srv of item.servers ?? []) {
    const yt =
      extractYoutubeVideoIdFromStr(srv.sourceUrl) ?? extractYoutubeVideoIdFromStr(srv.embedUrl);
    if (yt) return `yt:${yt}`;

    const dm =
      extractDailymotionIdFromStr(srv.embedUrl) ?? extractDailymotionIdFromStr(srv.sourceUrl);
    if (dm) return `dm:${dm}`;

    const pt =
      extractPeerTubeUuidFromStr(srv.sourceUrl) ?? extractPeerTubeUuidFromStr(srv.embedUrl);
    if (pt) return `pt:${pt}`;
  }

  const ytFromPoster = extractYoutubeVideoIdFromStr(item.posterUrl);
  if (ytFromPoster) return `yt:${ytFromPoster}`;

  const firstEmbed = item.servers?.[0]?.embedUrl?.trim();
  if (firstEmbed) return `url:${firstEmbed.toLowerCase()}`;

  return `id:${rawId}`;
}

export function getCanonicalPosterKey(posterUrl: string | undefined): string | null {
  if (!posterUrl) return null;
  const trimmed = posterUrl.trim();
  if (!trimmed) return null;
  // Local bundled fallback hero images are shared intentionally across starter items
  if (trimmed.startsWith('data:') || trimmed.startsWith('/') || !/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  const ytId = extractYoutubeVideoIdFromStr(trimmed);
  if (ytId) return `ytimg:${ytId}`;
  try {
    const parsed = new URL(trimmed);
    const cleanPath = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    // Skip generic fallback icons
    if (!cleanPath || cleanPath.length < 6) return null;
    return `${parsed.hostname.toLowerCase()}${cleanPath}`;
  } catch {
    return null;
  }
}

export function getCanonicalMovieTitleKey(title: string | undefined): string {
  if (!title) return '';
  let s = title.toLowerCase();
  // Strip bracketed upload metadata like [Hindi Dubbed], (2024), etc.
  s = s.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ');
  // Keep only primary title before pipe/dash SEO tag walls if long
  const pipeParts = s.split(/\s*[|•·]\s*/);
  if (pipeParts[0] && pipeParts[0].trim().length >= 4) {
    s = pipeParts[0];
  }
  // Remove common movie SEO suffix words while preserving numbers/sequel markers (2, 3, chapter 2, part 2, etc.)
  s = s.replace(
    /\b(full\s+movie|hindi\s+dubbed|dubbed\s+in\s+hindi|in\s+hindi|hindi\s+movie|south\s+indian|south\s+movie|bollywood\s+movie|bhojpuri\s+movie|superhit|blockbuster|latest|new\s+movie|official|hd|4k|uhd|1080p|720p|480p|watch\s+online|free\s+movie|action\s+movie|thriller\s+movie|comedy\s+movie|romance\s+movie|family\s+movie|19\d\d|20[0-2]\d)\b/gi,
    ' '
  );
  s = s.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  // Keep up to first 5 significant words as canonical movie identity
  const words = s.split(' ').filter((w) => w.length > 0);
  if (words.length === 0) return '';
  const core = words.slice(0, 5).join(' ');
  return core.length >= 4 ? core : '';
}

export function deduplicateCinemaItems<T extends DedupeCandidate>(
  items: T[],
  options?: { dedupeByTitle?: boolean }
): T[] {
  const dedupeByTitle = options?.dedupeByTitle !== false;
  const seenIds = new Set<string>();
  const seenMediaKeys = new Set<string>();
  const seenPosters = new Set<string>();
  const seenTitles = new Set<string>();
  const out: T[] = [];

  for (const item of items) {
    if (!item || !item.id) continue;
    if (seenIds.has(item.id)) continue;

    const mediaKey = getCanonicalMediaKey(item);
    if (seenMediaKeys.has(mediaKey)) continue;

    const posterKey = getCanonicalPosterKey(item.posterUrl);
    if (posterKey && seenPosters.has(posterKey)) continue;

    // Deduplicate movies/series/shows by normalized core title so the same film never appears twice under different upload titles
    const isSeriesOrEpisode = /\b(ep(?:isode)?|season|s\d+e\d+|part\s*\d+|chapter\s*\d+|highlights|day\s*\d+|live)\b/i.test(
      item.title || ''
    );
    const titleKey =
      dedupeByTitle && !isSeriesOrEpisode ? getCanonicalMovieTitleKey(item.title) : '';
    if (titleKey && seenTitles.has(titleKey)) continue;

    seenIds.add(item.id);
    seenMediaKeys.add(mediaKey);
    if (posterKey) seenPosters.add(posterKey);
    if (titleKey) seenTitles.add(titleKey);
    out.push(item);
  }

  return out;
}
