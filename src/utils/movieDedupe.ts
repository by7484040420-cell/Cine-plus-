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
  imdbId?: string;
  posterUrl?: string;
  category?: string;
  servers?: ReadonlyArray<{ embedUrl?: string; sourceUrl?: string }>;
}

function extractImdbIdFromCandidate(item: DedupeCandidate): string | null {
  const direct = item.imdbId?.trim().toLowerCase();
  if (direct && /^tt\d{6,10}$/.test(direct)) return direct;
  const fromId = item.id?.match(/\b(tt\d{6,10})\b/i)?.[1]?.toLowerCase();
  if (fromId) return fromId;
  for (const s of item.servers ?? []) {
    const m = `${s.embedUrl || ''} ${s.sourceUrl || ''}`.match(/\b(tt\d{6,10})\b/i)?.[1]?.toLowerCase();
    if (m) return m;
  }
  return null;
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
  if (trimmed.startsWith('data:') || trimmed.startsWith('/') || !/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  const ytId = extractYoutubeVideoIdFromStr(trimmed);
  if (ytId) return `ytimg:${ytId}`;
  try {
    const parsed = new URL(trimmed);
    const cleanPath = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    if (!cleanPath || cleanPath.length < 6) return null;
    return `${parsed.hostname.toLowerCase()}${cleanPath}`;
  } catch {
    return null;
  }
}

export function getCanonicalMovieTitleKey(title: string | undefined): string {
  if (!title) return '';
  let s = title.toLowerCase();
  s = s.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ');
  const pipeParts = s.split(/\s*[|•·]\s*/);
  if (pipeParts[0] && pipeParts[0].trim().length >= 3) {
    s = pipeParts[0];
  }
  s = s
    .replace(/\bii\b/g, '2')
    .replace(/\biii\b/g, '3')
    .replace(/\biv\b/g, '4')
    .replace(
      /\b(full\s+movie|hindi\s+dubbed|dubbed\s+in\s+hindi|in\s+hindi|hindi\s+movie|hindi|dual\s*audio|multi\s*audio|english|telugu|tamil|malayalam|kannada|south\s+indian|south\s+movie|bollywood\s+movie|bhojpuri\s+movie|superhit|blockbuster|latest|new\s+movie|official|uncut|extended|remastered|hdrip|web-?dl|webrip|bluray|brrip|hdts|hdtc|hdcam|camrip|esubs?|x264|x265|hevc|hd|4k|uhd|1080p|720p|480p|360p|watch\s+online|free\s+movie|action\s+movie|thriller\s+movie|comedy\s+movie|romance\s+movie|family\s+movie|19\d\d|20[0-2]\d)\b/gi,
      ' '
    );
  s = s.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const words = s.split(' ').filter((w) => w.length > 0);
  if (words.length === 0) return '';
  const core = words.slice(0, 5).join(' ');
  return core.length >= 2 ? core : '';
}

export function deduplicateCinemaItems<T extends DedupeCandidate>(
  items: T[],
  options?: { dedupeByTitle?: boolean }
): T[] {
  const dedupeByTitle = options?.dedupeByTitle !== false;
  const seenIds = new Set<string>();
  const seenImdb = new Set<string>();
  const seenMediaKeys = new Set<string>();
  const seenPosters = new Set<string>();
  const seenTitles = new Set<string>();
  const seenMatchPairs = new Set<string>();
  const out: T[] = [];

  for (const item of items) {
    if (!item || !item.id) continue;
    if (seenIds.has(item.id)) continue;

    const isLiveSportMatch =
      item.id.startsWith('sport-') ||
      item.category === 'Live Cricket' ||
      /\bvs\.?\b/i.test(item.title || '');
    if (isLiveSportMatch) {
      const cleanMatchTitle = (item.title || '')
        .toLowerCase()
        .replace(/\(live\)|\[live\]|\blive\b|\bupcoming\b/gi, ' ')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const vsMatch = cleanMatchTitle.match(/^(.+?)\s+vs\s+(.+)$/);
      const pairKey = vsMatch
        ? `match:${[vsMatch[1].trim(), vsMatch[2].trim()].sort().join('__')}`
        : `sport:${item.id}`;
      if (vsMatch && seenMatchPairs.has(pairKey)) continue;
      seenIds.add(item.id);
      if (vsMatch) seenMatchPairs.add(pairKey);
      out.push(item);
      continue;
    }

    const isSeriesOrEpisode = /\b(ep(?:isode)?|season|s\d+e\d+|part\s*\d+|chapter\s*\d+|highlights|day\s*\d+|live)\b/i.test(
      item.title || ''
    );
    const imdbKey = !isSeriesOrEpisode ? extractImdbIdFromCandidate(item) : null;
    if (imdbKey && seenImdb.has(imdbKey)) continue;

    const mediaKey = getCanonicalMediaKey(item);
    if (seenMediaKeys.has(mediaKey)) continue;

    const posterKey = getCanonicalPosterKey(item.posterUrl);
    if (posterKey && seenPosters.has(posterKey)) continue;

    const titleKey =
      dedupeByTitle && !isSeriesOrEpisode ? getCanonicalMovieTitleKey(item.title) : '';
    if (titleKey && seenTitles.has(titleKey)) continue;

    seenIds.add(item.id);
    if (imdbKey) seenImdb.add(imdbKey);
    seenMediaKeys.add(mediaKey);
    if (posterKey) seenPosters.add(posterKey);
    if (titleKey) seenTitles.add(titleKey);
    out.push(item);
  }

  return out;
}
