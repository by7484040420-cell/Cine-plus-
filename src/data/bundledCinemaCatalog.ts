import type { VideoItem } from '../types/video.ts';
import { isHindiCinemaVideo } from '../utils/brandSanitizer.ts';
import snapshot from './bundledCinemaSnapshot.json';

interface BundledSnapshotShape {
  shelves: Record<string, string[]>;
  items: VideoItem[];
}

const typedSnapshot = snapshot as unknown as BundledSnapshotShape;

export const BUNDLED_CINEMA_MOVIES: VideoItem[] = Array.isArray(typedSnapshot.items)
  ? typedSnapshot.items.filter(
      (it) => it && typeof it.id === 'string' && !it.id.startsWith('yt-') && isHindiCinemaVideo(it)
    )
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
