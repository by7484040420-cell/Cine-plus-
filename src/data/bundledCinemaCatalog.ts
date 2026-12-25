import type { VideoItem } from '../types/video.ts';
import { isHindiCinemaVideo } from '../utils/brandSanitizer.ts';
import { rewriteDeadEmbedUrl } from '../utils/appRuntime.ts';
import snapshot from './bundledCinemaSnapshot.json';

import freshSnapshot from './bundledFreshSnapshot.json';

interface BundledSnapshotShape {
  shelves: Record<string, string[]>;
  items: VideoItem[];
}

interface BundledFreshSnapshotShape {
  generatedAt?: string;
  frameXArrow?: VideoItem[];
  hindiDub?: VideoItem[];
  trending5k?: VideoItem[];
  ottTrending?: VideoItem[];
  liveSports?: VideoItem[];
}

const DEAD_MIRROR_HOST_RE =
  /(?:rivestream\.app|moviesapi\.club|embed\.su|multiembed\.mov|embed\.vidrift\.net|nontongo\.win|vidsrc\.xyz|vidsrc\.cc|vidsrc\.pm|vidjoy\.pro|2embed\.cc|rozgarlelo\.modiplay\.xyz)/i;

const cleanItemMirrors = (it: VideoItem): VideoItem => ({
  ...it,
  servers: Array.isArray(it.servers)
    ? it.servers
        .filter((s) => s && s.embedUrl && !DEAD_MIRROR_HOST_RE.test(s.embedUrl))
        .map((s) => {
          const fixed = rewriteDeadEmbedUrl(s.embedUrl, it.imdbId);
          return fixed && fixed !== s.embedUrl ? { ...s, embedUrl: fixed } : s;
        })
    : [],
});

const typedSnapshot = snapshot as unknown as BundledSnapshotShape;
const typedFresh = freshSnapshot as unknown as BundledFreshSnapshotShape;

export const BUNDLED_FRAMEX_ITEMS: VideoItem[] = Array.isArray(typedFresh.frameXArrow)
  ? typedFresh.frameXArrow
      .filter((it) => it && typeof it.id === 'string' && !it.id.startsWith('yt-') && isHindiCinemaVideo(it))
      .map(cleanItemMirrors)
  : [];

export const BUNDLED_HINDI_DUB_ITEMS: VideoItem[] = Array.isArray(typedFresh.hindiDub)
  ? typedFresh.hindiDub
      .filter((it) => it && typeof it.id === 'string' && !it.id.startsWith('yt-') && isHindiCinemaVideo(it))
      .map(cleanItemMirrors)
  : [];

export const BUNDLED_TRENDING_5K_ITEMS: VideoItem[] = Array.isArray(typedFresh.trending5k)
  ? typedFresh.trending5k
      .filter((it) => it && typeof it.id === 'string' && !it.id.startsWith('yt-') && isHindiCinemaVideo(it))
      .map(cleanItemMirrors)
  : [];

export const BUNDLED_OTT_TRENDING_ITEMS: VideoItem[] = Array.isArray(typedFresh.ottTrending)
  ? typedFresh.ottTrending
      .filter((it) => it && typeof it.id === 'string' && !it.id.startsWith('yt-') && isHindiCinemaVideo(it))
      .map(cleanItemMirrors)
  : [];

export const BUNDLED_LIVE_SPORTS_ITEMS: VideoItem[] = Array.isArray(typedFresh.liveSports)
  ? typedFresh.liveSports
      .filter((it) => it && typeof it.id === 'string' && !it.id.startsWith('yt-'))
      .map(cleanItemMirrors)
  : [];

export const BUNDLED_CINEMA_MOVIES: VideoItem[] = Array.isArray(typedSnapshot.items)
  ? typedSnapshot.items
      .filter(
        (it) => it && typeof it.id === 'string' && !it.id.startsWith('yt-') && isHindiCinemaVideo(it)
      )
      .map(cleanItemMirrors)
  : [];

const movieById = new Map<string, VideoItem>();
for (const item of BUNDLED_CINEMA_MOVIES) {
  if (!movieById.has(item.id)) {
    movieById.set(item.id, item);
  }
}

function resolveShelf(key: string): VideoItem[] {
  const ids = typedSnapshot.shelves?.[key];
  if (!Array.isArray(ids)) return [];
  const out: VideoItem[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    const found = movieById.get(id);
    if (found) {
      seen.add(id);
      out.push(found);
    }
  }
  return out;
}

export const BUNDLED_OTT_SHELVES = {
  hdhubLatest: resolveShelf('hdhubLatest'),
  vegaLatest: resolveShelf('vegaLatest'),
  filmyFlyLatest: resolveShelf('filmyFlyLatest'),
  hdCinema: resolveShelf('hdCinema'),
  hotstarMix: resolveShelf('hotstarMix'),
  netflixOriginals: resolveShelf('netflixOriginals'),
  actionHits: resolveShelf('actionHits'),
  comedyRomance: resolveShelf('comedyRomance'),
  horrorMystery: resolveShelf('horrorMystery'),
  cricketLiveTv: resolveShelf('cricketLiveTv'),
  southHindi: resolveShelf('southHindi'),
  bollywoodHits: resolveShelf('bollywoodHits'),
  worldLiveTv: resolveShelf('worldLiveTv'),
  studyLive: resolveShelf('studyLive'),
  webSeries: resolveShelf('webSeries'),
  tvShows: resolveShelf('tvShows'),
  crimeThriller: resolveShelf('crimeThriller'),
  hollywoodSciFi: resolveShelf('hollywoodSciFi'),
  animeFamily: resolveShelf('animeFamily'),
  bhojpuriMovies: resolveShelf('bhojpuriMovies'),
};
