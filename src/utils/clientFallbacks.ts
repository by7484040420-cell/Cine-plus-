import { STARTER_CATALOG } from '../data/starterCatalog.ts';
import type { VideoCategory, VideoItem } from '../types/video.ts';
import { isNonMovieTrailerOrNewsTitle, sanitizeDisplayTitle } from './brandSanitizer.ts';

function formatSec(totalInput: number): string {
  const s = Math.max(0, Math.floor(Number(totalInput) || 0));
  if (!s) return 'HD';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`
    : `${m}:${String(rem).padStart(2, '0')}`;
}

export async function fetchClientDailymotionVideos(
  query: string,
  category: VideoCategory,
  minSeconds: number,
  page = 1,
  limit = 20
): Promise<VideoItem[]> {
  try {
    const res = await fetch(
      `https://api.dailymotion.com/videos?search=${encodeURIComponent(
        query
      )}&fields=id,title,duration,thumbnail_360_url,allow_embed,channel&sort=relevance&limit=${limit}&page=${page}`,
      { signal: AbortSignal.timeout(7000) }
    );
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
    const isMovieOrSeries = !/news|song|cricket|reel|study/i.test(category);
    return (data.list ?? [])
      .filter(
        (d) =>
          typeof d.id === 'string' &&
          typeof d.title === 'string' &&
          d.allow_embed !== false &&
          (d.duration ?? 0) >= minSeconds &&
          d.channel !== 'videogames' &&
          d.channel !== 'games' &&
          (!isMovieOrSeries || (!isNonMovieTrailerOrNewsTitle(d.title) && !/\b(song|ost|jukebox|shemaroo|lyrical|video\s*song|audio\s*song|scene|clip)\b/i.test(d.title))) &&
          !(
            category === 'TV Shows' &&
            /\b(samsung|galaxy|carryminati|ai\s*video|short\s*film|promo|teaser|reaction|gossip)\b/i.test(
              d.title
            )
          )
      )
      .map((d) => {
        const id = d.id!;
        const cleanTitle = sanitizeDisplayTitle(d.title!);
        return {
          id: `dm-${id}`,
          title: cleanTitle,
          year: category === 'Live Cricket' || category === 'Live News' ? '2026' : 'HD',
          category,
          duration: formatSec(d.duration ?? 0),
          channel: category.includes('Song') ? 'OpenFrame Music' : 'OpenFrame Cinema',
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

export async function fetchClientPeerTubeVideos(
  query: string,
  category: VideoCategory,
  minSeconds: number,
  page = 1,
  limit = 16
): Promise<VideoItem[]> {
  try {
    const start = (page - 1) * limit;
    const res = await fetch(
      `https://sepiasearch.org/api/v1/search/videos?search=${encodeURIComponent(
        query
      )}&start=${start}&count=${limit}&nsfw=false&durationMin=${Math.max(0, minSeconds)}&sort=-views`,
      { signal: AbortSignal.timeout(7000) }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      data?: Array<{
        uuid?: string;
        name?: string;
        duration?: number;
        previewPath?: string;
        thumbnailPath?: string;
        embedPath?: string;
        category?: { id?: number; label?: string };
        account?: { host?: string };
      }>;
    };
    const isMovieOrSeries = !/news|song|cricket|reel|study/i.test(category);
    const seenUuids = new Set<string>();
    return (data.data ?? [])
      .filter((v) => {
        if (!v.uuid || !v.name || !v.embedPath || !v.account?.host) return false;
        if (v.category?.id === 7 || /gaming|video\s*games/i.test(v.category?.label || '')) return false;
        if (isMovieOrSeries && isNonMovieTrailerOrNewsTitle(v.name)) return false;
        if (seenUuids.has(v.uuid)) return false;
        seenUuids.add(v.uuid);
        return true;
      })
      .map((v) => {
        const host = v.account!.host!;
        const uuid = v.uuid!;
        const cleanTitle = sanitizeDisplayTitle(v.name!);
        const thumb = v.previewPath || v.thumbnailPath || '';
        return {
          id: `pt-${uuid}`,
          title: cleanTitle,
          year: 'OpenTube',
          category,
          duration: formatSec(v.duration ?? 0),
          channel: 'OpenFrame OpenTube',
          servers: [
            {
              id: `srv-pt-${uuid.slice(0, 12)}`,
              label: 'Server 1 · OpenTube HD',
              embedUrl: `https://${host}${v.embedPath}?title=0&warningTitle=0&peertubeLink=0`,
              sourceUrl: `https://${host}/videos/watch/${encodeURIComponent(uuid)}`,
              sourceHost: 'stream-hd',
              kind: 'iframe' as const,
              quality: 'HD',
            },
          ],
          downloads: [],
          posterUrl: thumb ? `https://${host}${thumb.startsWith('/') ? '' : '/'}${thumb}` : undefined,
          fallbackGradient: 'from-emerald-950/60 via-zinc-900 to-zinc-950',
          description: `${cleanTitle} — Ad-free OpenTube stream.`,
          addedAt: new Date().toISOString().slice(0, 10),
          published: true,
        };
      });
  } catch {
    return [];
  }
}

export async function fetchResilientCatalogFallback(options: {
  query: string;
  category: VideoCategory;
  minSeconds: number;
  page?: number;
  starterFilter?: (v: VideoItem) => boolean;
}): Promise<VideoItem[]> {
  const { query, category, minSeconds, page = 1, starterFilter } = options;
  const skipPeerTube =
    category === 'TV Shows' &&
    /bigg?\s*boss|khatron|splitsvilla|roadies|kapil|cid/i.test(query);
  const [dmItems, ptItems] = await Promise.all([
    fetchClientDailymotionVideos(query, category, minSeconds, page, 18),
    skipPeerTube
      ? Promise.resolve([])
      : fetchClientPeerTubeVideos(query, category, minSeconds, page, 14),
  ]);

  const queryTokens = query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  const starterMatches = starterFilter
    ? STARTER_CATALOG.filter(starterFilter)
    : STARTER_CATALOG.filter((v) => {
        if (v.category === category) return true;
        const hay = `${v.title} ${v.description}`.toLowerCase();
        return queryTokens.some((tok) => hay.includes(tok));
      });

  const dedup = new Map<string, VideoItem>();
  for (const item of [...(page === 1 ? starterMatches : []), ...dmItems, ...ptItems]) {
    if (!dedup.has(item.id)) dedup.set(item.id, item);
  }
  return Array.from(dedup.values());
}

export async function fetchClientArchiveMovies(
  collection: string,
  query: string,
  page = 1,
  rows = 24
): Promise<{ items: VideoItem[]; numFound: number; hasMore: boolean }> {
  try {
    const clauses: Record<string, string> = {
      all: '(collection:feature_films OR collection:moviesandfilms OR collection:classic_tv OR collection:sci-fi_horror OR collection:film_noir OR collection:animationandcartoons OR collection:opensource_movies) AND mediatype:movies AND format:MPEG4',
      hindi: 'mediatype:movies AND format:MPEG4 AND (hindi OR bollywood OR hindustani OR "indian film")',
      cartoons: 'collection:animationandcartoons AND mediatype:movies AND format:MPEG4',
      scifi: '(collection:sci-fi_horror OR collection:film_noir) AND mediatype:movies AND format:MPEG4',
      world: 'collection:moviesandfilms AND mediatype:movies AND format:MPEG4',
    };
    const base = clauses[collection] ?? clauses.all;
    const cleanQ = query.replace(/[()[\]{}:"]/g, ' ').trim();
    const archiveQuery = cleanQ ? `${base} AND (${cleanQ})` : base;
    const res = await fetch(
      `https://archive.org/advancedsearch.php?q=${encodeURIComponent(
        archiveQuery
      )}&fl[]=identifier,title,year,runtime,description&sort[]=downloads+desc&rows=${rows}&page=${page}&output=json`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return { items: [], numFound: 0, hasMore: false };
    const data = (await res.json()) as {
      response?: {
        numFound?: number;
        docs?: Array<{
          identifier?: string;
          title?: string;
          year?: string | number;
          runtime?: string;
          description?: string | string[];
        }>;
      };
    };
    const numFound = Number(data?.response?.numFound ?? 0);
    const docs = Array.isArray(data?.response?.docs) ? data.response!.docs : [];
    const items: VideoItem[] = docs
      .filter((d) => typeof d.identifier === 'string' && typeof d.title === 'string')
      .map((d) => {
        const id = d.identifier!;
        const rawDesc = Array.isArray(d.description) ? d.description[0] : d.description;
        return {
          id: `ia-${id}`,
          title: sanitizeDisplayTitle(d.title!),
          year: d.year ? String(d.year).slice(0, 4) : 'Classic',
          category:
            collection === 'cartoons'
              ? 'Animation'
              : collection === 'scifi'
              ? 'Sci-Fi'
              : collection === 'hindi'
              ? 'Hindi Dub'
              : 'Classic',
          duration: typeof d.runtime === 'string' && d.runtime ? d.runtime : 'Feature',
          channel: 'OpenFrame Archive',
          servers: [
            {
              id: `srv-ia-${id}`,
              label: 'Server 1 · Cinema HD',
              embedUrl: `https://archive.org/embed/${encodeURIComponent(id)}`,
              sourceUrl: `https://archive.org/details/${encodeURIComponent(id)}`,
              sourceHost: 'cinema-archive',
              kind: 'iframe',
              quality: 'HD',
            },
          ],
          downloads: [],
          posterUrl: `https://archive.org/services/img/${encodeURIComponent(id)}`,
          fallbackGradient: 'from-zinc-800 via-zinc-900 to-zinc-950',
          description:
            (rawDesc ?? '')
              .replace(/<[^>]*>/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 180) || 'Public-domain feature film in OpenFrame Cinema.',
          addedAt: new Date().toISOString().slice(0, 10),
          published: true,
        };
      });
    return { items, numFound, hasMore: page * rows < numFound && items.length > 0 };
  } catch {
    return { items: [], numFound: 0, hasMore: false };
  }
}

export interface ClientResolvedReel {
  id: string;
  title: string;
  durationLabel: string;
  videoUrl: string;
  kind: 'video' | 'iframe';
  posterUrl?: string;
  creatorUserId: string;
  creatorName: string;
  creatorHandle: string;
  avatarColor: string;
}

export async function fetchClientPeerTubeReels(
  query: string,
  page = 1,
  limit = 8
): Promise<ClientResolvedReel[]> {
  try {
    const start = (page - 1) * limit;
    const res = await fetch(
      `https://sepiasearch.org/api/v1/search/videos?search=${encodeURIComponent(
        query
      )}&start=${start}&count=${limit}&nsfw=false&durationMin=8&durationMax=180&sort=-views`,
      { signal: AbortSignal.timeout(7000) }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      data?: Array<{
        uuid?: string;
        name?: string;
        duration?: number;
        previewPath?: string;
        thumbnailPath?: string;
        embedPath?: string;
        account?: { host?: string; displayName?: string };
      }>;
    };
    const rawList = (data.data ?? []).filter(
      (v) => v.uuid && v.name && v.embedPath && v.account?.host
    );

    const resolved = await Promise.allSettled(
      rawList.map(async (v, idx) => {
        const host = v.account!.host!;
        const uuid = v.uuid!;
        let directMp4 = '';
        try {
          const metaRes = await fetch(
            `https://${host}/api/v1/videos/${encodeURIComponent(uuid)}`,
            { signal: AbortSignal.timeout(4500) }
          );
          if (metaRes.ok) {
            const meta = (await metaRes.json()) as {
              files?: Array<{ fileUrl?: string; resolution?: { id?: number } }>;
              streamingPlaylists?: Array<{
                files?: Array<{ fileUrl?: string; resolution?: { id?: number } }>;
              }>;
            };
            const allFiles = [
              ...(Array.isArray(meta.files) ? meta.files : []),
              ...(Array.isArray(meta.streamingPlaylists?.[0]?.files)
                ? meta.streamingPlaylists[0].files
                : []),
            ];
            const best =
              allFiles.find(
                (f) => f.fileUrl && /\.(mp4|webm)/i.test(f.fileUrl) && (f.resolution?.id ?? 0) <= 720
              ) ?? allFiles.find((f) => f.fileUrl && /\.(mp4|webm)/i.test(f.fileUrl));
            if (best?.fileUrl) directMp4 = best.fileUrl;
          }
        } catch {
          // Fall back to embed iframe below
        }

        const thumb = v.previewPath || v.thumbnailPath || '';
        const creatorName = (v.account?.displayName || 'OpenFrame Creator').slice(0, 28);
        const creatorHandle = `@${creatorName.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'creator'}`;
        return {
          id: `reel-pt-${uuid}`,
          title: sanitizeDisplayTitle(v.name!),
          durationLabel: formatSec(v.duration ?? 30),
          videoUrl:
            directMp4 ||
            `https://${host}${v.embedPath}?title=0&warningTitle=0&peertubeLink=0&autoplay=0`,
          kind: directMp4 ? ('video' as const) : ('iframe' as const),
          posterUrl: thumb ? `https://${host}${thumb.startsWith('/') ? '' : '/'}${thumb}` : undefined,
          creatorUserId: `creator-${creatorHandle.slice(1)}`,
          creatorName,
          creatorHandle,
          avatarColor: idx % 2 === 0 ? '#38bdf8' : '#f43f5e',
        };
      })
    );

    const out: ClientResolvedReel[] = [];
    for (const r of resolved) {
      if (r.status === 'fulfilled') out.push(r.value);
    }
    return out.sort((a, b) => (a.kind === 'video' ? -1 : b.kind === 'video' ? 1 : 0));
  } catch {
    return [];
  }
}


