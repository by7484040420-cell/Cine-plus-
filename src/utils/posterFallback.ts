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

export function getImdbMetahubPosterUrl(
  video: Pick<VideoItem, 'id' | 'imdbId' | 'servers'>
): string | null {
  const imdbId = extractImdbIdFromVideo(video);
  if (!imdbId) return null;
  return `https://images.metahub.space/poster/medium/${imdbId}/img`;
}

export async function lookupImdbPosterViaCinemeta(
  title: string,
  year?: string,
  isSeries = false
): Promise<{ imdbId: string; posterUrl: string } | null> {
  const cleaned = String(title || '')
    .replace(/\((?:19|20)\d{2}\)|\[[^\]]*\]|\([^)]*(?:hindi|english|dual|hq|hd|cam|tsrip|web-?dl|bluray)[^)]*\)/gi, ' ')
    .replace(/\b(?:s0?\d+|season\s*\d+|ep\s*\d+|full\s+movie|hindi|english|dubbed|dub|movie|hdcam|1080p|720p|480p|4k|hevc|esub|hq)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 2) return null;
  const types = isSeries ? ['series', 'movie'] : ['movie', 'series'];
  for (const t of types) {
    try {
      const r = await fetch(
        `https://v3-cinemeta.strem.io/catalog/${t}/top/search=${encodeURIComponent(cleaned)}.json`
      );
      if (!r.ok) continue;
      const d = (await r.json()) as {
        metas?: Array<{ id?: string; name?: string; releaseInfo?: string; poster?: string }>;
      };
      const metas = d.metas || [];
      if (!metas.length) continue;
      const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
      const targetNorm = norm(cleaned);
      const exact =
        metas.find(
          (m) =>
            /^tt\d{5,10}$/i.test(m.id || '') &&
            norm(m.name || '') === targetNorm &&
            (!year || !m.releaseInfo || m.releaseInfo.includes(year))
        ) || metas.find((m) => /^tt\d{5,10}$/i.test(m.id || ''));
      if (exact?.id) {
        return {
          imdbId: exact.id.toLowerCase(),
          posterUrl: exact.poster && /^https:\/\//i.test(exact.poster)
            ? exact.poster
            : `https://images.metahub.space/poster/medium/${exact.id.toLowerCase()}/img`,
        };
      }
    } catch {
      // Ignore offline/network failures
    }
  }
  return null;
}

// Keep deprecated symbol name returning undefined so no component ever renders fake unrelated stock backdrops
export function getGenreFallbackBackdrop(): string | undefined {
  return undefined;
}
