import type { VideoItem } from '../types/video.ts';
import { apiUrl, optimizePosterUrl } from './appRuntime.ts';

function extractImdbIdFromVideo(video: Pick<VideoItem, 'id' | 'imdbId' | 'servers'>): string {
  if (video.imdbId && /^tt\d{6,10}$/i.test(video.imdbId.trim())) {
    return video.imdbId.trim().toLowerCase();
  }
  const idHit = video.id.match(/(tt\d{6,10})/i)?.[1];
  if (idHit) return idHit.toLowerCase();
  for (const srv of video.servers ?? []) {
    const srvHit = (srv.embedUrl || srv.sourceUrl || '').match(/(tt\d{6,10})/i)?.[1];
    if (srvHit) return srvHit.toLowerCase();
  }
  return '';
}

export function derivePrimaryPosterUrl(video: VideoItem, dataSaver: boolean): string | undefined {
  if (video.posterUrl && video.posterUrl.trim()) {
    const raw = video.posterUrl.trim();
    // Skip broken or unrelated bundled stock backdrop references if ever stored
    if (
      !raw.includes('cinema_hero_scifi') &&
      !raw.includes('cinema_nature_forest') &&
      !raw.includes('cinema_cosmos_nebula') &&
      !raw.includes('cinema_ocean_expedition') &&
      !raw.includes('cinema_animation_workshop')
    ) {
      return optimizePosterUrl(raw, dataSaver);
    }
  }
  for (const srv of video.servers ?? []) {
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
  if (/^http:\/\/127\.0\.0\.1:\d+\/vega-poster\?/i.test(rawPosterUrl)) {
    const qIdx = rawPosterUrl.indexOf('?');
    return qIdx >= 0 ? apiUrl(`/api/vega/poster${rawPosterUrl.slice(qIdx)}`) : null;
  }
  if (/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(rawPosterUrl)) {
    return null;
  }
  if (
    rawPosterUrl.includes('/api/poster/proxy') ||
    rawPosterUrl.includes('/api/poster/resolve') ||
    rawPosterUrl.includes('/api/vega/poster')
  ) {
    return null;
  }
  return apiUrl(`/api/poster/proxy?url=${encodeURIComponent(rawPosterUrl)}`);
}

export function getRealPosterResolveUrl(
  video: Pick<VideoItem, 'id' | 'imdbId' | 'title' | 'year' | 'category' | 'servers' | 'posterUrl'>
): string {
  const params = new URLSearchParams();
  params.set('title', video.title);
  if (video.year && /^\d{4}$/.test(String(video.year).trim())) {
    params.set('year', String(video.year).trim());
  }
  if (video.category) {
    params.set('category', video.category);
  }
  const imdbId = extractImdbIdFromVideo(video);
  if (imdbId) {
    params.set('imdbId', imdbId);
  }
  if (video.posterUrl && /^https?:\/\//i.test(video.posterUrl.trim())) {
    params.set('url', video.posterUrl.trim());
  }
  return apiUrl(`/api/poster/resolve?${params.toString()}`);
}

// Keep deprecated symbol name returning undefined so no component ever renders fake unrelated stock backdrops
export function getGenreFallbackBackdrop(): string | undefined {
  return undefined;
}

