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

export interface DedupeServerEntry {
  id?: string;
  label?: string;
  embedUrl?: string;
  sourceUrl?: string;
  kind?: string;
  quality?: string;
}

export interface DedupeDownloadEntry {
  url?: string;
  label?: string;
}

export interface DedupeCandidate {
  id: string;
  title?: string;
  imdbId?: string;
  posterUrl?: string;
  backdropUrl?: string;
  category?: string;
  year?: string | number;
  description?: string;
  duration?: string;
  rating?: string | number;
  servers?: ReadonlyArray<DedupeServerEntry>;
  downloads?: ReadonlyArray<DedupeDownloadEntry>;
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
  // Normalize "&", "and", "-" separators between languages/tags so "Hindi - Malayalam" and "Hindi & Malayalam" collapse identically
  s = s.replace(/\b(?:studio[\s-]*dub(?:bed)?|ost|soundtrack|jukebox|title\s*track|theme\s*song|full\s*album|bgm)\b/gi, ' ');
  const pipeParts = s.split(/\s*[|•·]\s*/);
  if (pipeParts[0] && pipeParts[0].trim().length >= 3) {
    s = pipeParts[0];
  }
  s = s
    .replace(/\b(part|chapter|vol(?:ume)?)\s+one\b/g, '$1 1')
    .replace(/\b(part|chapter|vol(?:ume)?)\s+two\b/g, '$1 2')
    .replace(/\b(part|chapter|vol(?:ume)?)\s+three\b/g, '$1 3')
    .replace(/\b(part|chapter|vol(?:ume)?)\s+four\b/g, '$1 4')
    .replace(/\b(part|chapter|vol(?:ume)?)\s+five\b/g, '$1 5')
    .replace(/\bii\b/g, '2')
    .replace(/\biii\b/g, '3')
    .replace(/\biv\b/g, '4')
    // Strip codec/channel numbers like dd2.0, dd5.1, ddp5.1, 2.0, 5.1, 7.1, 10bit BEFORE punctuation cleanup
    .replace(/\b(?:ddp?|eac3|ac3|aac|dts|atmos)\s*\d(?:\.\d)?(?:\s*ch)?\b/gi, ' ')
    .replace(/\b(?:2\.0|5\.1|7\.1|10bit|8bit|h\.?264|h\.?265|x\.?264|x\.?265)\b/gi, ' ')
    .replace(
      /\b(full\s+movie|full\s+series|web\s*series|tv\s*show|all\s+episodes?|complete\s+season|complete|episodes?|ep\s*\d+|netflix\s+series|amazon\s+prime|prime\s+video|jio\s*hotstar|hotstar|disney\+?|zee5|sony\s*liv|sonyliv|mx\s*player|netflix|amzn|hindi\s+dub(?:bed)?|dubbed\s+in\s+hindi|in\s+hindi|hindi\s+movie|hindi|dual\s*audio|multi\s*audio|dual|multi|audio|line|voice|hin|eng|tam|tel|mal|kan|ben|mar|pun|english|telugu|tamil|malayalam|kannada|bengali|marathi|punjabi|bhojpuri|urdu|south\s+indian|south\s+movie|bollywood\s+movie|bhojpuri\s+movie|bollywood|hollywood|superhit|blockbuster|latest|new\s+movie|official|uncut|unrated|theatrical|extended|remastered|imax|ds4k|hdrip|web\s*-?\s*dl|webrip|web|dl|rip|bluray|blu-ray|brrip|hdts|hdtc|hqhdtc|hdcam|camrip|cam|tsrip|dvdrip|pre-?dvd|esubs?|msubs?|hc-?esub|hevc|av1|vp9|hdr10\+?|hdr|sdr|hq|org|original|raw|clean|v\d+|hd|fhd|uhd|4k|2160p|1080p|720p|480p|360p|240p|watch\s+online|free\s+movie|action\s+movie|thriller\s+movie|comedy\s+movie|romance\s+movie|family\s+movie|movie|series|19\d\d|20[0-3]\d)\b/gi,
      ' '
    );
  s = s.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const words = s.split(' ').filter((w) => w.length > 0);
  if (words.length === 0) return '';
  // Preserve trailing part/chapter/season number so "Part 1" and "Part 2" stay distinct as exact movies
  const partSuffixMatch = title.toLowerCase().match(/\b(?:part|chapter|vol(?:ume)?)\s*([0-9]{1,2}|one|two|three|four|five|ii|iii|iv|v)\b/i);
  const partWordMap: Record<string, string> = { one: '1', two: '2', three: '3', four: '4', five: '5', ii: '2', iii: '3', iv: '4', v: '5' };
  const partNum = partSuffixMatch?.[1] ? (partWordMap[partSuffixMatch[1]] || partSuffixMatch[1]) : '';
  const core = words.slice(0, 6).join(' ');
  const full = partNum && !core.endsWith(` ${partNum}`) ? `${core} p${partNum}` : core;
  return full.length >= 2 ? full : '';
}

export function getSeriesBaseKey(title: string | undefined): string {
  if (!title) return '';
  const s = title
    .toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\b(?:season\s*\d+|s\d{1,2}\s*e\d{1,2}|s\d{1,2}e\d{1,2}|s\d{1,2}|episode\s*\d+|ep\s*[-–]?\s*\d+|part\s*(?:\d+|one|two|three|four|five|i{1,3}|iv|v)|chapter\s*(?:\d+|one|two|three|four|five|i{1,3}|iv|v)|vol(?:ume)?\s*(?:\d+|one|two|three)|full\s+movie|full\s+series|web\s*series|tv\s*show|all\s+episodes?|complete\s+season|netflix\s+series|amazon\s+prime|prime\s+video|jio\s*hotstar|hotstar|hindi\s+dub(?:bed)?|dubbed\s+in\s+hindi|in\s+hindi|hindi\s+audio|hindi|dual\s*audio|multi\s*audio|english|telugu|tamil|malayalam|kannada|bengali|marathi|punjabi|bhojpuri|hdrip|web-?dl|webrip|bluray|hdcam|camrip|hdtc|tsrip|esubs?|4k|2160p|1080p|720p|480p|360p|hd|19\d\d|20[0-3]\d)\b/gi, ' ')
    .replace(/[:|•·\-–—]+.*$/, (match) => (/\b(part|chapter|season|episode|ep|vol|rise|rule|conclusion|returns|reloaded|again)\b/i.test(match) ? ' ' : match))
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = s.split(' ').slice(0, 5).join(' ');
  return base.length >= 3 ? base : '';
}

export function getPartSortNumber(title: string | undefined): { season: number; episode: number; part: number } {
  const t = (title || '').toLowerCase();
  const se = t.match(/\bs(\d{1,2})\s*e(\d{1,3})\b/);
  if (se) return { season: Number(se[1]), episode: Number(se[2]), part: 0 };
  const sOnly = t.match(/\bseason\s*(\d{1,2})\b|\bs(\d{1,2})\b/);
  const epOnly = t.match(/\b(?:episode|ep)\s*[-–]?\s*(\d{1,4})\b/);
  const partMap: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, i: 1, ii: 2, iii: 3, iv: 4, v: 5 };
  const partM = t.match(/\b(?:part|chapter|vol(?:ume)?)\s*([0-9]{1,2}|one|two|three|four|five|ii|iii|iv|v)\b/);
  const season = sOnly ? Number(sOnly[1] || sOnly[2]) : 0;
  const episode = epOnly ? Number(epOnly[1]) : 0;
  const part = partM ? (partMap[partM[1]] ?? Number(partM[1])) || 0 : 0;
  return { season, episode, part };
}

function mergeServersPreservingBackups<S extends DedupeServerEntry>(
  existing: ReadonlyArray<S> | undefined,
  incoming: ReadonlyArray<S> | undefined
): { servers: S[]; changed: boolean } {
  const base = existing ? [...existing] : [];
  if (!incoming || incoming.length === 0) {
    return { servers: base, changed: false };
  }
  const seenUrls = new Set<string>();
  const seenIds = new Set<string>();
  for (const s of base) {
    const key = (s.embedUrl || s.sourceUrl || '').trim().toLowerCase();
    if (key) seenUrls.add(key);
    if (s.id) seenIds.add(s.id);
  }
  const addedVideos: S[] = [];
  const addedOthers: S[] = [];
  let changed = false;

  for (const s of incoming) {
    if (!s) continue;
    const urlKey = (s.embedUrl || s.sourceUrl || '').trim().toLowerCase();
    if (!urlKey || seenUrls.has(urlKey)) continue;
    seenUrls.add(urlKey);
    let entry = s;
    if (s.id && seenIds.has(s.id)) {
      const uniqueSuffix = seenUrls.size.toString(36);
      entry = { ...s, id: `${s.id}-bkp-${uniqueSuffix}` };
    }
    if (entry.id) seenIds.add(entry.id);
    if (entry.kind === 'video') {
      addedVideos.push(entry);
    } else {
      addedOthers.push(entry);
    }
    changed = true;
  }

  if (!changed) {
    return { servers: base, changed: false };
  }

  const baseHasDirectVideo = base.some((s) => s.kind === 'video');
  // Promote direct playable <video> mirrors to the front if the primary record only had iframe embeds
  const merged =
    !baseHasDirectVideo && addedVideos.length > 0
      ? [...addedVideos, ...base, ...addedOthers]
      : [...base, ...addedVideos, ...addedOthers];
  return { servers: merged, changed: true };
}

function mergeDownloadsPreservingBackups<D extends DedupeDownloadEntry>(
  existing: ReadonlyArray<D> | undefined,
  incoming: ReadonlyArray<D> | undefined
): { downloads: D[]; changed: boolean } {
  const base = existing ? [...existing] : [];
  if (!incoming || incoming.length === 0) {
    return { downloads: base, changed: false };
  }
  const seen = new Set<string>();
  for (const d of base) {
    const key = (d.url || '').trim().toLowerCase();
    if (key) seen.add(key);
  }
  let changed = false;
  for (const d of incoming) {
    if (!d) continue;
    const key = (d.url || '').trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    base.push(d);
    changed = true;
  }
  return { downloads: base, changed };
}

function mergeDuplicateIntoCanonical<T extends DedupeCandidate>(target: T, duplicate: T): T {
  const srvMerged = mergeServersPreservingBackups(target.servers, duplicate.servers);
  const dlMerged = mergeDownloadsPreservingBackups(target.downloads, duplicate.downloads);

  const needsImdb = !target.imdbId && Boolean(duplicate.imdbId);
  const needsPoster =
    (!target.posterUrl || target.posterUrl.startsWith('data:')) &&
    Boolean(duplicate.posterUrl && !duplicate.posterUrl.startsWith('data:'));
  const needsBackdrop = !target.backdropUrl && Boolean(duplicate.backdropUrl);
  const needsYear = !target.year && Boolean(duplicate.year);
  const targetHasRealDur = /\b\d+h|\d+:\d{2}/i.test(target.duration || '');
  const dupHasRealDur = /\b\d+h|\d+:\d{2}/i.test(duplicate.duration || '');
  const needsDuration = !targetHasRealDur && dupHasRealDur;
  const needsDesc =
    (!target.description || target.description.trim().length < 16) &&
    Boolean(duplicate.description && duplicate.description.trim().length >= 16);
  const needsRating = !target.rating && Boolean(duplicate.rating);

  if (
    !srvMerged.changed &&
    !dlMerged.changed &&
    !needsImdb &&
    !needsPoster &&
    !needsBackdrop &&
    !needsYear &&
    !needsDuration &&
    !needsDesc &&
    !needsRating
  ) {
    return target;
  }

  const next = { ...target } as T;
  if (srvMerged.changed) {
    (next as DedupeCandidate).servers = srvMerged.servers;
  }
  if (dlMerged.changed) {
    (next as DedupeCandidate).downloads = dlMerged.downloads;
  }
  if (needsImdb) (next as DedupeCandidate).imdbId = duplicate.imdbId;
  if (needsPoster) (next as DedupeCandidate).posterUrl = duplicate.posterUrl;
  if (needsBackdrop) (next as DedupeCandidate).backdropUrl = duplicate.backdropUrl;
  if (needsYear) (next as DedupeCandidate).year = duplicate.year;
  if (needsDuration) (next as DedupeCandidate).duration = duplicate.duration;
  if (needsDesc) (next as DedupeCandidate).description = duplicate.description;
  if (needsRating) (next as DedupeCandidate).rating = duplicate.rating;
  if (duplicate.title && target.title) {
    const tNoisy = /\[|\(|\b(hindi\s*[-&]|malayalam|telugu|tamil|kannada|dual\s*audio|studio[\s-]*dub|ost)\b/i.test(target.title);
    const dNoisy = /\[|\(|\b(hindi\s*[-&]|malayalam|telugu|tamil|kannada|dual\s*audio|studio[\s-]*dub|ost)\b/i.test(duplicate.title);
    if (tNoisy && !dNoisy && duplicate.title.trim().length >= 3 && (duplicate.servers?.length ?? 0) >= 1) {
      (next as DedupeCandidate).title = duplicate.title;
    }
  }
  return next;
}

export function deduplicateCinemaItems<T extends DedupeCandidate>(
  items: T[],
  options?: { dedupeByTitle?: boolean; collapseSeries?: boolean }
): T[] {
  const dedupeByTitle = options?.dedupeByTitle !== false;
  const collapseSeries = Boolean(options?.collapseSeries);
  const byId = new Map<string, number>();
  const byImdb = new Map<string, number>();
  const byMediaKey = new Map<string, number>();
  const byPoster = new Map<string, number>();
  const byTitle = new Map<string, number>();
  const bySeriesBase = new Map<string, number>();
  const byMatchPair = new Map<string, number>();
  const out: T[] = [];

  const registerKeys = (
    idx: number,
    keys: {
      id: string;
      imdbKey?: string | null;
      mediaKey?: string;
      posterKey?: string | null;
      titleKey?: string;
      seriesBaseKey?: string;
      pairKey?: string | null;
    }
  ) => {
    if (!byId.has(keys.id)) byId.set(keys.id, idx);
    if (keys.imdbKey && !byImdb.has(keys.imdbKey)) byImdb.set(keys.imdbKey, idx);
    if (keys.mediaKey && !byMediaKey.has(keys.mediaKey)) byMediaKey.set(keys.mediaKey, idx);
    if (keys.posterKey && !byPoster.has(keys.posterKey)) byPoster.set(keys.posterKey, idx);
    if (keys.titleKey && !byTitle.has(keys.titleKey)) byTitle.set(keys.titleKey, idx);
    if (keys.seriesBaseKey && !bySeriesBase.has(keys.seriesBaseKey)) bySeriesBase.set(keys.seriesBaseKey, idx);
    if (keys.pairKey && !byMatchPair.has(keys.pairKey)) byMatchPair.set(keys.pairKey, idx);
  };

  for (const item of items) {
    if (!item || !item.id) continue;

    const existingById = byId.get(item.id);
    if (existingById !== undefined) {
      out[existingById] = mergeDuplicateIntoCanonical(out[existingById], item);
      continue;
    }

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
        : null;
      const existingPairIdx = pairKey ? byMatchPair.get(pairKey) : undefined;
      if (existingPairIdx !== undefined) {
        out[existingPairIdx] = mergeDuplicateIntoCanonical(out[existingPairIdx], item);
        byId.set(item.id, existingPairIdx);
        continue;
      }
      const newIdx = out.length;
      out.push(item);
      registerKeys(newIdx, { id: item.id, pairKey });
      continue;
    }

    const rawTitle = item.title || '';
    const isLiveOrHighlight = /\b(highlights|live)\b/i.test(rawTitle);
    const isSingleEpisode = /\b(ep(?:isode)?\s*\d+|s\d+\s*e\d+)\b/i.test(rawTitle);
    const seasonMatch = rawTitle.match(/\b(?:season\s*(\d{1,2})|s(\d{1,2})(?!\s*e\d))\b/i);
    const seasonTag = !collapseSeries && seasonMatch ? `:s${Number(seasonMatch[1] || seasonMatch[2])}` : '';
    const isSeriesOrPart =
      item.category === 'Series' ||
      item.category === 'TV Shows' ||
      /\b(season\s*\d+|s\d{1,2}\s*e\d{1,2}|s\d{1,2}|ep(?:isode)?\s*\d+|part\s*(?:\d+|one|two|three|four|five|ii|iii|iv)|chapter\s*(?:\d+|one|two|three))\b/i.test(
        rawTitle
      );

    const imdbKey = (!isSingleEpisode && !isLiveOrHighlight && !seasonTag) || (collapseSeries && !isLiveOrHighlight)
      ? extractImdbIdFromCandidate(item)
      : null;
    const mediaKey = getCanonicalMediaKey(item);
    const posterKey = (!isSingleEpisode && !isLiveOrHighlight) ? getCanonicalPosterKey(item.posterUrl) : null;
    const baseTitleKey =
      dedupeByTitle && (!isSingleEpisode || collapseSeries) && !isLiveOrHighlight
        ? getCanonicalMovieTitleKey(rawTitle)
        : '';
    const titleKey = baseTitleKey ? `${baseTitleKey}${seasonTag}` : '';
    const seriesBaseKey =
      collapseSeries && isSeriesOrPart && !isLiveOrHighlight
        ? getSeriesBaseKey(rawTitle)
        : '';

    const matchIdx =
      (imdbKey ? byImdb.get(imdbKey) : undefined) ??
      byMediaKey.get(mediaKey) ??
      (posterKey && !seasonTag ? byPoster.get(posterKey) : undefined) ??
      (titleKey ? byTitle.get(titleKey) : undefined) ??
      (seriesBaseKey ? bySeriesBase.get(seriesBaseKey) : undefined);

    if (matchIdx !== undefined) {
      const merged = mergeDuplicateIntoCanonical(out[matchIdx], item);
      out[matchIdx] = merged;
      registerKeys(matchIdx, {
        id: item.id,
        imdbKey,
        mediaKey,
        posterKey,
        titleKey,
        seriesBaseKey,
      });
      continue;
    }

    const newIdx = out.length;
    out.push(item);
    registerKeys(newIdx, {
      id: item.id,
      imdbKey,
      mediaKey,
      posterKey,
      titleKey,
      seriesBaseKey,
    });
  }

  return out;
}
