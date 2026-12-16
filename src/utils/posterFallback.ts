import type { VideoItem } from '../types/video.ts';
import { apiUrl, optimizePosterUrl } from './appRuntime.ts';

const GENRE_BACKDROPS = [
  '/src/assets/images/cinema_hero_scifi_1796580939279.jpg',
  '/src/assets/images/cinema_cosmos_nebula_1796580939645.jpg',
  '/src/assets/images/cinema_nature_forest_1796580940005.jpg',
  '/src/assets/images/cinema_ocean_expedition_1796580941330.jpg',
  '/src/assets/images/cinema_animation_workshop_1796580941785.jpg',
] as const;

function hashString(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i++) {
    h = (h * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

export function getGenreFallbackBackdrop(video: Pick<VideoItem, 'id' | 'title' | 'category'>): string {
  const cat = (video.category || '').toLowerCase();
  if (cat.includes('cricket')) return '/src/assets/images/cricket_stadium_hero_1796662536401.jpg';
  if (cat.includes('news')) return '/src/assets/images/live_news_desk_1796662538667.jpg';
  if (cat.includes('animation')) return '/src/assets/images/cinema_animation_workshop_1796580941785.jpg';
  if (cat.includes('sci-fi')) return '/src/assets/images/cinema_cosmos_nebula_1796580939645.jpg';
  if (cat.includes('documentary')) return '/src/assets/images/cinema_ocean_expedition_1796580941330.jpg';
  const idx = hashString(`${video.id}:${video.title}`) % GENRE_BACKDROPS.length;
  return GENRE_BACKDROPS[idx] ?? GENRE_BACKDROPS[0];
}

export function derivePrimaryPosterUrl(video: VideoItem, dataSaver: boolean): string | undefined {
  if (video.posterUrl && video.posterUrl.trim()) {
    return optimizePosterUrl(video.posterUrl.trim(), dataSaver);
  }
  for (const srv of video.servers) {
    const u = srv.embedUrl || srv.sourceUrl || '';
    const yt = u.match(
      /(?:youtube\.com|youtube-nocookie\.com|youtu\.be)\/(?:embed\/|watch\?v=|shorts\/|live\/)?([a-zA-Z0-9_-]{11})/i
    )?.[1];
    if (yt) {
      return optimizePosterUrl(`https://i.ytimg.com/vi/${yt}/hqdefault.jpg`, dataSaver);
    }
    const ia = u.match(/archive\.org\/(?:embed|details|download)\/([^/?#]+)/i)?.[1];
    if (ia) {
      return `https://archive.org/services/img/${encodeURIComponent(ia)}`;
    }
  }
  return undefined;
}

export function getPosterProxyUrl(rawPosterUrl: string): string | null {
  if (!rawPosterUrl || !/^https?:\/\//i.test(rawPosterUrl)) return null;
  if (rawPosterUrl.includes('/api/poster/proxy') || rawPosterUrl.includes('/api/vega/poster')) {
    return null;
  }
  return apiUrl(`/api/poster/proxy?url=${encodeURIComponent(rawPosterUrl)}`);
}
