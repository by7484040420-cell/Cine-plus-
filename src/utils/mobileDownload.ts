import type { DownloadOption, EmbedServer, VideoItem } from '../types/video.ts';
import { apiUrl, isNativeCapacitorApp } from './appRuntime.ts';
import { sanitizeDisplayTitle } from './brandSanitizer.ts';

export interface ResolvedDownloadTarget {
  downloadable: boolean;
  directUrl?: string;
  proxyDownloadUrl?: string;
  filename?: string;
  quality?: string;
  label?: string;
  reason?: string;
}

export interface DownloadProgressInfo {
  status: 'resolving' | 'downloading' | 'started' | 'completed' | 'error';
  percent: number;
  loadedBytes?: number;
  totalBytes?: number;
  label: string;
}

export interface OfflineSavedFile {
  id: string;
  videoId: string;
  title: string;
  category: string;
  posterUrl?: string;
  duration: string;
  year: string;
  filename: string;
  cacheKey: string;
  bytes: number;
  savedAt: number;
  video: VideoItem;
}

const OFFLINE_CACHE_NAME = 'openframe-offline-media-v1';
const OFFLINE_META_KEY = 'openframe_offline_vault_v1';

export function isSafeDownloadSource(rawUrl: string): boolean {
  const clean = rawUrl.trim();
  if (!clean) return false;
  if (clean.startsWith('/api/')) return true;
  try {
    const parsed = new URL(clean);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function sanitizeDownloadSlug(title: string): string {
  const clean = sanitizeDisplayTitle(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  return clean || 'openframe-video';
}

export function buildMobileAttachmentUrl(directUrl: string, title: string): string {
  return apiUrl(
    `/api/media/download?url=${encodeURIComponent(directUrl)}&title=${encodeURIComponent(
      sanitizeDisplayTitle(title) || 'openframe-video'
    )}`
  );
}

export interface DownloadQualityOption {
  id: string;
  label: string;
  quality: string;
  resolutionRank: number;
  format: string;
  sizeLabel?: string;
  directUrl: string;
  proxyDownloadUrl: string;
  filename: string;
  isExternalMirror?: boolean;
}

export interface DownloadQualityOptionsResponse {
  downloadable: boolean;
  title: string;
  options: DownloadQualityOption[];
  reason?: string;
}

function isDirectDownloadFileUrl(url: string): boolean {
  if (!url) return false;
  if (url === '/api/dub/demo-video.mp4') return true;
  if (/^\/api\/party\/media\/[a-f0-9-]+\.(mp4|webm)$/i.test(url)) return true;
  if (url.startsWith('/api/vegamovies/stream?')) return true;
  if (url.startsWith('/api/filmyfly/stream?')) return true;
  if (url.startsWith('/api/hdhub4u/stream?')) return true;
  if (url.startsWith('/api/stream/proxy?')) {
    try {
      const parsed = new URL(url, 'http://local');
      const inner = parsed.searchParams.get('url') ?? '';
      return /\.(mp4|webm|m4v|mov)(\?.*)?$/i.test(inner);
    } catch {
      return false;
    }
  }
  return /\.(mp4|webm|m4v|mov)(\?.*)?$/i.test(url);
}

function inferLocalRank(qText: string): { quality: string; rank: number } {
  const lower = qText.toLowerCase();
  if (/2160|4k|uhd/.test(lower)) return { quality: '4K · 2160p', rank: 2160 };
  if (/1080|fhd|full\s*hd/.test(lower)) return { quality: '1080p Full HD', rank: 1080 };
  if (/720/.test(lower)) return { quality: '720p HD', rank: 720 };
  if (/480|\bsd\b/.test(lower)) return { quality: '480p SD', rank: 480 };
  if (/360|512kb/.test(lower)) return { quality: '360p Saver', rank: 360 };
  const gbMatch = lower.match(/(\d+(?:\.\d+)?)\s*gb/);
  if (gbMatch) {
    const gb = Number(gbMatch[1]);
    if (gb >= 3.2) return { quality: '4K · 2160p', rank: 2160 };
    if (gb >= 1.4) return { quality: '1080p Full HD', rank: 1080 };
    return { quality: '720p HD', rank: 720 };
  }
  const mbMatch = lower.match(/(\d+(?:\.\d+)?)\s*mb/);
  if (mbMatch) {
    const mb = Number(mbMatch[1]);
    if (mb >= 800) return { quality: '720p HD', rank: 720 };
    if (mb >= 350) return { quality: '480p SD', rank: 480 };
    return { quality: '360p Saver', rank: 360 };
  }
  if (/\bhd\b/.test(lower)) return { quality: '720p HD', rank: 720 };
  return { quality: qText.trim() || '720p HD', rank: 720 };
}

export async function fetchDownloadQualityOptions(video: VideoItem): Promise<DownloadQualityOptionsResponse> {
  const cleanTitle = sanitizeDisplayTitle(video.title || 'cinepulse-video');
  const slug = sanitizeDownloadSlug(cleanTitle);

  const localMap = new Map<string, DownloadQualityOption>();
  const pushLocal = (directUrl: string, label: string, qualityHint: string, format = 'MP4', sizeLabel?: string) => {
    if (!directUrl || !isSafeDownloadSource(directUrl) || localMap.has(directUrl)) return;
    const { quality, rank } = inferLocalRank(qualityHint);
    const ext = format.toLowerCase() === 'webm' || /\.webm(\?|$)/i.test(directUrl) ? 'webm' : 'mp4';
    localMap.set(directUrl, {
      id: `local-opt-${localMap.size + 1}-${rank}`,
      label,
      quality,
      resolutionRank: rank,
      format: format.toUpperCase(),
      sizeLabel,
      directUrl,
      proxyDownloadUrl: buildMobileAttachmentUrl(directUrl, `${cleanTitle}-${quality}`),
      filename: `${slug}-${quality.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${ext}`,
    });
  };

  for (const dl of video.downloads ?? []) {
    if (isDirectDownloadFileUrl(dl.url)) {
      pushLocal(dl.url, dl.label, dl.quality || dl.label, dl.format || 'MP4', dl.size);
    }
  }
  for (const srv of video.servers ?? []) {
    if (srv.kind === 'video' && isDirectDownloadFileUrl(srv.embedUrl)) {
      pushLocal(srv.embedUrl, srv.label, `${srv.quality || ''} ${srv.label}`);
    }
  }

  try {
    const qs = new URLSearchParams();
    const primaryUrl = video.servers[0]?.sourceUrl || video.servers[0]?.embedUrl || '';
    if (primaryUrl) qs.set('url', primaryUrl);
    qs.set('title', cleanTitle);
    if (video.category) qs.set('category', video.category);
    if (video.year) qs.set('year', String(video.year));
    const imdbHint =
      video.imdbId ||
      video.id.match(/^(?:hp4u|tp|imdb)-(tt\d{6,10})/i)?.[1] ||
      video.servers
        .map((s) => `${s.embedUrl || ''} ${s.sourceUrl || ''}`.match(/\b(tt\d{6,10})\b/i)?.[1])
        .find(Boolean);
    const tmdbHint =
      video.tmdbId ||
      video.id.match(/^n27-(\d{2,10})$/i)?.[1] ||
      video.servers
        .map((s) => s.embedUrl?.match(/\/(?:embed\/)?(?:movie|tv)\/(?:tmdb\/)?(\d{2,10})\b/i)?.[1])
        .find(Boolean);
    if (imdbHint) qs.set('imdbId', imdbHint.toLowerCase());
    if (tmdbHint) qs.set('tmdbId', tmdbHint);
    if (video.servers.length > 0) {
      qs.set(
        'servers',
        JSON.stringify(
          video.servers.slice(0, 6).map((s) => ({
            embedUrl: s.embedUrl,
            sourceUrl: s.sourceUrl,
            kind: s.kind,
            quality: s.quality,
            label: s.label,
          }))
        )
      );
    }

    const res = await fetch(apiUrl(`/api/media/download-options?${qs.toString()}`), {
      signal: AbortSignal.timeout(14000),
    });
    if (res.ok) {
      const data = (await res.json()) as DownloadQualityOptionsResponse;
      const merged = new Map<string, DownloadQualityOption>();
      for (const opt of [...(data.options ?? []), ...Array.from(localMap.values())]) {
        if (!merged.has(opt.directUrl)) merged.set(opt.directUrl, opt);
      }
      const list = Array.from(merged.values()).sort((a, b) => b.resolutionRank - a.resolutionRank);
      if (list.length > 0) {
        return {
          downloadable: true,
          title: cleanTitle,
          options: list,
        };
      }
      return {
        downloadable: false,
        title: cleanTitle,
        options: [],
        reason: data.reason,
      };
    }
  } catch {
    // Fall back to locally known direct MP4s
  }

  const fallbackList = Array.from(localMap.values()).sort((a, b) => b.resolutionRank - a.resolutionRank);
  if (fallbackList.length > 0) {
    return {
      downloadable: true,
      title: cleanTitle,
      options: fallbackList,
    };
  }

  return {
    downloadable: false,
    title: cleanTitle,
    options: [],
    reason: 'Direct download is unavailable for this stream. Try another movie for HD / 4K downloads.',
  };
}

export async function resolveVideoDownload(params: {
  url?: string;
  title: string;
  category?: string;
  knownServers?: EmbedServer[];
  knownDownloads?: DownloadOption[];
  imdbId?: string;
  tmdbId?: string;
  year?: string;
}): Promise<ResolvedDownloadTarget> {
  const cleanTitle = sanitizeDisplayTitle(params.title || 'openframe-video');
  const slug = sanitizeDownloadSlug(cleanTitle);

  // 1. Check direct video servers on the item (prefer MP4/WebM over HLS)
  const serverDirect = (params.knownServers ?? []).find(
    (s) => s.kind === 'video' && isSafeDownloadSource(s.embedUrl) && isDirectDownloadFileUrl(s.embedUrl)
  );
  if (serverDirect) {
    const ext = serverDirect.embedUrl.toLowerCase().includes('.webm') ? 'webm' : 'mp4';
    return {
      downloadable: true,
      directUrl: serverDirect.embedUrl,
      proxyDownloadUrl: buildMobileAttachmentUrl(serverDirect.embedUrl, cleanTitle),
      filename: `${slug}.${ext}`,
      quality: serverDirect.quality || 'HD',
      label: 'Direct Mobile Download (MP4)',
    };
  }

  // 2. Check attached open-license downloads
  const dlDirect = (params.knownDownloads ?? []).find(
    (d) => isSafeDownloadSource(d.url) && isDirectDownloadFileUrl(d.url)
  );
  if (dlDirect) {
    const ext = dlDirect.url.toLowerCase().includes('.webm') ? 'webm' : 'mp4';
    return {
      downloadable: true,
      directUrl: dlDirect.url,
      proxyDownloadUrl: buildMobileAttachmentUrl(dlDirect.url, cleanTitle),
      filename: `${slug}.${ext}`,
      quality: dlDirect.quality || 'HD',
      label: dlDirect.label || 'Direct MP4 Download',
    };
  }

  // 3. Check primary url directly if local or direct MP4
  const primaryUrl = params.url?.trim() ?? '';
  if (primaryUrl && isSafeDownloadSource(primaryUrl) && isDirectDownloadFileUrl(primaryUrl)) {
    const ext = primaryUrl.toLowerCase().includes('.webm') ? 'webm' : 'mp4';
    return {
      downloadable: true,
      directUrl: primaryUrl,
      proxyDownloadUrl: buildMobileAttachmentUrl(primaryUrl, cleanTitle),
      filename: `${slug}.${ext}`,
      quality: 'HD',
      label: 'Direct Mobile Save (MP4)',
    };
  }

  // 4. Ask backend resolver (PeerTube / Archive.org / open MP4 discovery)
  try {
    const qs = new URLSearchParams();
    if (primaryUrl) qs.set('url', primaryUrl);
    qs.set('title', cleanTitle);
    if (params.category) qs.set('category', params.category);
    if (params.year) qs.set('year', String(params.year));
    if (params.imdbId) qs.set('imdbId', params.imdbId.toLowerCase());
    if (params.tmdbId) qs.set('tmdbId', params.tmdbId);
    const res = await fetch(apiUrl(`/api/media/download-resolve?${qs.toString()}`), {
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      return {
        downloadable: false,
        reason: 'Could not reach download resolver right now.',
      };
    }
    const data = (await res.json()) as ResolvedDownloadTarget;
    if (data.downloadable && data.directUrl && isSafeDownloadSource(data.directUrl)) {
      return {
        ...data,
        proxyDownloadUrl: buildMobileAttachmentUrl(data.directUrl, cleanTitle),
      };
    }
    return {
      downloadable: false,
      reason:
        data.reason ||
        'Direct download file unavailable for this stream. Try another HD movie or uploaded reel.',
    };
  } catch {
    return {
      downloadable: false,
      reason: 'Network timeout checking direct MP4 download link.',
    };
  }
}

function triggerAnchorDownload(href: string, filename: string): void {
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  a.rel = 'noopener noreferrer';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    a.remove();
  }, 400);
}

async function fetchStreamAsBlob(
  attachmentUrl: string,
  onProgress?: (info: DownloadProgressInfo) => void
): Promise<{ blob: Blob; mime: string }> {
  const res = await fetch(attachmentUrl);
  if (!res.ok) {
    throw new Error(`Download failed (${res.status})`);
  }

  const mime = res.headers.get('content-type') || 'video/mp4';
  const totalHeader = res.headers.get('content-length');
  const totalBytes = totalHeader ? Number(totalHeader) : 0;

  if (!res.body) {
    const blob = await res.blob();
    return { blob, mime };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loadedBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loadedBytes += value.byteLength;
      const pct = totalBytes > 0 ? Math.min(99, Math.round((loadedBytes / totalBytes) * 100)) : 50;
      const mb = (loadedBytes / (1024 * 1024)).toFixed(1);
      onProgress?.({
        status: 'downloading',
        percent: pct,
        loadedBytes,
        totalBytes: totalBytes || undefined,
        label: totalBytes > 0 ? `Saving ${pct}% (${mb} MB)...` : `Saving ${mb} MB...`,
      });
    }
  }

  const normalizedChunks = chunks.map((c) => new Uint8Array(c));
  return {
    blob: new Blob(normalizedChunks, { type: mime }),
    mime,
  };
}

export async function downloadToPhoneFiles(params: {
  directUrl: string;
  title: string;
  filename?: string;
  onProgress?: (info: DownloadProgressInfo) => void;
}): Promise<{ ok: boolean; filename: string; message: string }> {
  const { directUrl, title, onProgress } = params;
  if (!isSafeDownloadSource(directUrl)) {
    return { ok: false, filename: '', message: 'Invalid media source URL.' };
  }

  const slug = sanitizeDownloadSlug(title);
  const ext = directUrl.toLowerCase().includes('.webm') ? 'webm' : 'mp4';
  const filename = params.filename || `${slug}.${ext}`;
  const attachmentUrl = buildMobileAttachmentUrl(directUrl, title);

  // Inside Android APK WebView, MainActivity's DownloadListener delegates directly to Android DownloadManager -> Downloads/OpenFrame/
  if (isNativeCapacitorApp()) {
    onProgress?.({
      status: 'started',
      percent: 100,
      label: 'Started in Phone Downloads/OpenFrame',
    });
    triggerAnchorDownload(attachmentUrl, filename);
    return {
      ok: true,
      filename,
      message: `Saving "${filename}" to Phone Downloads/OpenFrame/`,
    };
  }

  // Web & Mobile Browser / PWA: verify source via quick preflight check, then stream straight to browser Downloads (zero RAM limit)
  onProgress?.({
    status: 'downloading',
    percent: 35,
    label: 'Verifying download stream...',
  });

  try {
    const checkRes = await fetch(
      apiUrl(`/api/media/download-check?url=${encodeURIComponent(directUrl)}`),
      { signal: AbortSignal.timeout(7000) }
    );
    if (checkRes.ok) {
      const checkData = (await checkRes.json()) as { ok?: boolean; error?: string };
      if (checkData.ok === false) {
        onProgress?.({
          status: 'error',
          percent: 0,
          label: checkData.error || 'Download link unavailable for this quality.',
        });
        return {
          ok: false,
          filename,
          message:
            checkData.error ||
            'This quality mirror is temporarily unavailable. Try another resolution option.',
        };
      }
    }
  } catch {
    // Proceed with direct streaming anchor if preflight timed out on slow network
  }

  onProgress?.({
    status: 'downloading',
    percent: 85,
    label: 'Starting browser download...',
  });
  triggerAnchorDownload(attachmentUrl, filename);

  onProgress?.({
    status: 'completed',
    percent: 100,
    label: `Downloading "${filename}" in your browser`,
  });
  return {
    ok: true,
    filename,
    message: `Download started for "${filename}" — check your device Downloads.`,
  };
}

export function listOfflineCopies(): OfflineSavedFile[] {
  try {
    const raw = localStorage.getItem(OFFLINE_META_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as OfflineSavedFile[];
    if (!Array.isArray(parsed)) return [];
    return parsed.sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    return [];
  }
}

export function isSavedOffline(videoId: string): boolean {
  return listOfflineCopies().some((entry) => entry.videoId === videoId);
}

export async function saveOfflineCopy(
  video: VideoItem,
  directUrl: string,
  onProgress?: (info: DownloadProgressInfo) => void
): Promise<{ ok: boolean; entry?: OfflineSavedFile; message: string }> {
  if (typeof caches === 'undefined') {
    return { ok: false, message: 'Offline Cache Storage is unavailable in this browser.' };
  }
  if (!isSafeDownloadSource(directUrl)) {
    return { ok: false, message: 'Invalid direct video stream for offline save.' };
  }

  const cleanTitle = sanitizeDisplayTitle(video.title);
  const slug = sanitizeDownloadSlug(cleanTitle);
  const ext = directUrl.toLowerCase().includes('.webm') ? 'webm' : 'mp4';
  const filename = `${slug}.${ext}`;
  const attachmentUrl = buildMobileAttachmentUrl(directUrl, cleanTitle);

  try {
    onProgress?.({
      status: 'downloading',
      percent: 8,
      label: 'Caching video for offline playback...',
    });
    const { blob, mime } = await fetchStreamAsBlob(attachmentUrl, onProgress);
    const cacheKey = `/__offline_media__/${encodeURIComponent(video.id)}.${ext}`;
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    await cache.put(
      cacheKey,
      new Response(blob, {
        status: 200,
        headers: {
          'Content-Type': mime || (ext === 'webm' ? 'video/webm' : 'video/mp4'),
          'Content-Length': String(blob.size),
        },
      })
    );

    const entry: OfflineSavedFile = {
      id: `off-${video.id}`,
      videoId: video.id,
      title: cleanTitle,
      category: video.category,
      posterUrl: video.posterUrl,
      duration: video.duration,
      year: video.year,
      filename,
      cacheKey,
      bytes: blob.size,
      savedAt: Date.now(),
      video: {
        ...video,
        servers: [
          {
            id: `srv-offline-${video.id}`,
            label: 'Offline Cached MP4',
            embedUrl: directUrl,
            sourceUrl: directUrl,
            sourceHost: 'offline-vault',
            kind: 'video',
            quality: 'HD',
          },
          ...video.servers.filter((s) => s.embedUrl !== directUrl),
        ],
      },
    };

    const existing = listOfflineCopies().filter((e) => e.videoId !== video.id);
    localStorage.setItem(OFFLINE_META_KEY, JSON.stringify([entry, ...existing].slice(0, 30)));

    onProgress?.({
      status: 'completed',
      percent: 100,
      label: 'Saved offline inside OpenFrame',
    });
    return { ok: true, entry, message: `"${cleanTitle}" saved for offline viewing.` };
  } catch {
    onProgress?.({
      status: 'error',
      percent: 0,
      label: 'Offline save failed',
    });
    return { ok: false, message: 'Unable to cache this stream offline.' };
  }
}

export async function getOfflinePlaybackBlobUrl(videoId: string): Promise<string | null> {
  if (typeof caches === 'undefined') return null;
  const entry = listOfflineCopies().find((e) => e.videoId === videoId);
  if (!entry) return null;
  try {
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    const match = await cache.match(entry.cacheKey);
    if (!match) return null;
    const blob = await match.blob();
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

export async function removeOfflineCopy(videoId: string): Promise<OfflineSavedFile[]> {
  const current = listOfflineCopies();
  const target = current.find((e) => e.videoId === videoId);
  const next = current.filter((e) => e.videoId !== videoId);
  try {
    localStorage.setItem(OFFLINE_META_KEY, JSON.stringify(next));
  } catch {
    // Ignore
  }
  if (target && typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(OFFLINE_CACHE_NAME);
      await cache.delete(target.cacheKey);
    } catch {
      // Ignore
    }
  }
  return next;
}

export function formatBytesCompact(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
