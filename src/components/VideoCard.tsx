import { memo, useEffect, useState } from 'react';
import { Bookmark, Download, Play, Slash, Star, Trash2, Users } from 'lucide-react';
import type { VideoItem } from '../types/video.ts';
import { prewarmStreamForVideo } from '../utils/appRuntime.ts';
import { isLiveStreamItem, sanitizeDisplayTitle } from '../utils/brandSanitizer.ts';
import { isVideoDirectDownloadable } from '../utils/domainRegistry.ts';
import {
  derivePrimaryPosterUrl,
  getImdbMetahubPosterUrl,
  getPosterProxyUrl,
  getRealPosterResolveUrl,
  lookupImdbPosterViaCinemeta,
} from '../utils/posterFallback.ts';
import { OpenFrameEmblem } from './OpenFrameLogo.tsx';

const CAN_HOVER =
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(hover: hover)').matches;

interface VideoCardProps {
  video: VideoItem;
  isActive: boolean;
  isSaved: boolean;
  dataSaver?: boolean;
  variant?: 'default' | 'poster' | 'continue';
  progressPercent?: number;
  onPlay: (video: VideoItem) => void;
  onToggleSave: (id: string, item?: VideoItem) => void;
  onWatchParty?: (video: VideoItem) => void;
  onDownload?: (video: VideoItem) => void;
  onRemove?: (id: string) => void;
}

export const VideoCard = memo(function VideoCard({
  video,
  isActive,
  isSaved,
  dataSaver = false,
  variant = 'default',
  progressPercent,
  onPlay,
  onToggleSave,
  onWatchParty,
  onDownload,
  onRemove,
}: VideoCardProps) {
  const primaryPoster = derivePrimaryPosterUrl(video, dataSaver);
  const imdbPoster = getImdbMetahubPosterUrl(video);
  const proxyPoster = primaryPoster ? getPosterProxyUrl(primaryPoster) : null;
  const [cinemetaPoster, setCinemetaPoster] = useState<string | null>(null);

  const initialStage = primaryPoster && !primaryPoster.startsWith('/api/')
    ? 'primary'
    : imdbPoster
    ? 'imdb'
    : primaryPoster
    ? 'primary'
    : 'cinemeta';

  const [posterStage, setPosterStage] = useState<'primary' | 'imdb' | 'proxy' | 'resolve' | 'cinemeta' | 'titlecard'>(
    initialStage
  );
  useEffect(() => {
    setCinemetaPoster(null);
    setPosterStage(
      primaryPoster && !primaryPoster.startsWith('/api/')
        ? 'primary'
        : imdbPoster
        ? 'imdb'
        : primaryPoster
        ? 'primary'
        : 'cinemeta'
    );
  }, [primaryPoster, imdbPoster, video.id]);

  useEffect(() => {
    if (posterStage !== 'cinemeta' || cinemetaPoster) return;
    if (/live|cricket|news|study/i.test(String(video.category || ''))) {
      setPosterStage('titlecard');
      return;
    }
    let cancelled = false;
    const isSeries = /series|tv\s*show/i.test(String(video.category || ''));
    void lookupImdbPosterViaCinemeta(video.title, video.year, isSeries).then((hit) => {
      if (cancelled) return;
      if (hit?.posterUrl) {
        setCinemetaPoster(hit.posterUrl);
      } else {
        setPosterStage('titlecard');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [posterStage, cinemetaPoster, video.title, video.year, video.category]);

  const resolvedImgSrc =
    posterStage === 'primary' && primaryPoster
      ? primaryPoster
      : posterStage === 'imdb' && imdbPoster
      ? imdbPoster
      : posterStage === 'proxy' && proxyPoster
      ? proxyPoster
      : posterStage === 'resolve'
      ? getRealPosterResolveUrl(video)
      : posterStage === 'cinemeta' && cinemetaPoster
      ? cinemetaPoster
      : undefined;
  const showTitleCardFallback = posterStage === 'titlecard' || (!resolvedImgSrc && posterStage !== 'cinemeta');

  const handleImgError = () => {
    if (posterStage === 'primary' && imdbPoster && primaryPoster !== imdbPoster) {
      setPosterStage('imdb');
    } else if (posterStage === 'primary' && proxyPoster) {
      setPosterStage('proxy');
    } else if (posterStage === 'imdb' && proxyPoster) {
      setPosterStage('proxy');
    } else if (posterStage === 'primary' || posterStage === 'imdb' || posterStage === 'proxy') {
      setPosterStage('resolve');
    } else if (posterStage === 'resolve') {
      setPosterStage('cinemeta');
    } else {
      setPosterStage('titlecard');
    }
  };

  const serverCount = video.servers.length;
  const displayTitle = sanitizeDisplayTitle(video.title);
  const isLive = isLiveStreamItem(video.duration, video.category);
  const isDownloadable = !isLive && isVideoDirectDownloadable(video);
  const isSeriesCard = /series/i.test(String(video.category || ''));

  if (variant === 'continue') {
    const pct = Math.max(8, Math.min(98, Math.round(progressPercent ?? 45)));
    return (
      <article
        className={`group relative flex flex-col rounded-2xl cp-card-surface border transition-colors overflow-hidden ${
          isActive
            ? 'border-rose-500 shadow-[0_12px_28px_-12px_rgba(225,29,72,0.5)]'
            : 'border-white/[0.1] hover:border-rose-500/50'
        }`}
      >
        <button
          type="button"
          onMouseEnter={CAN_HOVER ? () => prewarmStreamForVideo(video.servers) : undefined}
          onPointerDown={() => prewarmStreamForVideo(video.servers)}
          onClick={() => onPlay(video)}
          className="relative aspect-video w-full overflow-hidden text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
          aria-label={`Continue watching ${displayTitle}`}
        >
          {resolvedImgSrc && !showTitleCardFallback ? (
            <img
              src={resolvedImgSrc}
              alt={displayTitle}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={handleImgError}
              className={`h-full w-full object-cover ${CAN_HOVER ? 'transition-transform duration-300 group-hover:scale-105' : ''}`}
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-zinc-900 via-[#120b12] to-black px-4 text-center">
              <span className="font-display text-sm font-bold text-zinc-200 line-clamp-2">
                {displayTitle}
              </span>
            </div>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/35 to-black/15" />

          <div className="absolute left-3 top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-full border border-white/60 bg-black/55 text-white shadow-lg group-hover:bg-rose-600 group-hover:border-rose-400 transition-colors">
            <Play className="h-4 w-4 fill-current translate-x-[1px]" aria-hidden="true" />
          </div>

          <div className="absolute bottom-2.5 left-3 right-3 flex items-center justify-between gap-2">
            <p className="truncate text-xs sm:text-[13px] font-semibold text-white">
              {displayTitle}
            </p>
            <span className="font-mono-tabular text-[11px] font-semibold text-zinc-200 shrink-0">
              {pct}%
            </span>
          </div>

          <div className="absolute inset-x-0 bottom-0 h-1 bg-zinc-800/90">
            <div
              className="h-full bg-gradient-to-r from-rose-500 to-rose-600"
              style={{ width: `${pct}%` }}
            />
          </div>
        </button>
      </article>
    );
  }

  if (variant === 'poster') {
    return (
      <article
        className={`group relative flex flex-col rounded-2xl cp-card-surface border transition-colors overflow-hidden ${
          isActive
            ? 'border-rose-500 shadow-[0_14px_34px_-12px_rgba(225,29,72,0.55)]'
            : 'border-white/[0.09] hover:border-rose-500/50'
        }`}
      >
        <button
          type="button"
          onMouseEnter={CAN_HOVER ? () => prewarmStreamForVideo(video.servers) : undefined}
          onPointerDown={() => prewarmStreamForVideo(video.servers)}
          onClick={() => onPlay(video)}
          className="relative aspect-[4/5] w-full overflow-hidden text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
          aria-label={`Watch ${displayTitle}`}
        >
          {resolvedImgSrc && !showTitleCardFallback ? (
            <img
              src={resolvedImgSrc}
              alt={displayTitle}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={handleImgError}
              className={`h-full w-full object-cover ${CAN_HOVER ? 'transition-transform duration-300 group-hover:scale-105' : ''}`}
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-zinc-900 via-[#150c12] to-black p-4 text-center">
              <OpenFrameEmblem className="h-8 w-8 opacity-85" />
              <span className="font-display text-sm font-bold text-zinc-100 line-clamp-3">
                {displayTitle}
              </span>
            </div>
          )}

          <div className="absolute inset-0 bg-gradient-to-t from-[#060609] via-[#060609]/30 to-black/10" />

          <div className="absolute left-2 top-2 flex items-center gap-1">
            {isLive ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-rose-600/90 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white shadow">
                <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" aria-hidden="true" />
                LIVE
              </span>
            ) : video.rating ? (
              <span className="inline-flex items-center gap-0.5 rounded-md bg-black/70 px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-amber-400">
                <Star className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                {video.rating}
              </span>
            ) : (
              <span className="inline-flex items-center rounded-md bg-black/70 px-1.5 py-0.5 font-mono-tabular text-[10px] font-bold text-rose-300">
                {video.year && video.year !== 'HD' ? video.year : 'HD'}
              </span>
            )}
            {isDownloadable && (
              <span
                title="Direct file download available"
                className="inline-flex items-center rounded-md bg-emerald-600/90 px-1.5 py-0.5 font-mono-tabular text-[9px] font-bold uppercase tracking-wide text-white shadow"
              >
                DL
              </span>
            )}
            {!isLive && isSeriesCard && (
              <span className="inline-flex items-center rounded-md bg-sky-600/85 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white shadow">
                Series
              </span>
            )}
          </div>

          <div
            className={`pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-200 ${
              isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}
          >
            <div className="flex h-11 w-11 items-center justify-center rounded-full border border-rose-400/60 bg-black/75 text-white shadow-lg">
              <Play className="h-4.5 w-4.5 fill-rose-500 text-rose-500 translate-x-[1px]" aria-hidden="true" />
            </div>
          </div>

          <div className="absolute inset-x-3 bottom-3 space-y-1">
            <h3 className="font-display text-sm sm:text-[15px] font-bold leading-snug text-white line-clamp-2 drop-shadow">
              {displayTitle}
            </h3>
            <p className="truncate text-[11px] text-zinc-300/90">
              {video.category} · {isLive ? '24x7' : video.duration}
            </p>
          </div>
        </button>

        <div className="flex items-center justify-between gap-1 border-t border-white/[0.06] bg-zinc-950/90 px-2 py-1.5">
          <button
            type="button"
            onClick={() => onToggleSave(video.id, video)}
            aria-label={isSaved ? `Remove ${displayTitle} from My List` : `Add ${displayTitle} to My List`}
            className={`inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-lg text-[11px] font-semibold transition-colors ${
              isSaved ? 'bg-rose-600/25 text-rose-300' : 'text-zinc-300 hover:bg-zinc-800'
            }`}
          >
            <Bookmark className={`h-3 w-3 ${isSaved ? 'fill-current' : ''}`} aria-hidden="true" />
            <span>{isSaved ? 'Saved' : 'List'}</span>
          </button>

          {onWatchParty && (
            <button
              type="button"
              onClick={() => onWatchParty(video)}
              aria-label={`Watch ${displayTitle} in Watch Party`}
              className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-lg text-[11px] font-semibold text-emerald-300 hover:bg-emerald-950/60 transition-colors"
            >
              <Users className="h-3 w-3" aria-hidden="true" />
              <span>Party</span>
            </button>
          )}

          {onDownload && !isLive && (
            <button
              type="button"
              onClick={() => onDownload(video)}
              aria-label={`Download ${displayTitle} in HD or 4K`}
              title="Download HD / 4K"
              className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg text-zinc-300 hover:bg-rose-600/20 hover:text-rose-300 transition-colors"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </article>
    );
  }

  return (
    <article
      className={`group flex flex-col rounded-2xl cp-card-surface border transition-all duration-200 overflow-hidden ${
        isActive
          ? 'border-rose-500 shadow-[0_14px_34px_-12px_rgba(225,29,72,0.5)]'
          : 'border-white/[0.08] hover:border-rose-500/45 hover:-translate-y-0.5 hover:shadow-[0_14px_30px_-14px_rgba(0,0,0,0.85)]'
      }`}
    >
      <button
        type="button"
        onMouseEnter={CAN_HOVER ? () => prewarmStreamForVideo(video.servers) : undefined}
        onPointerDown={() => prewarmStreamForVideo(video.servers)}
        onClick={() => onPlay(video)}
        className="relative aspect-video w-full overflow-hidden text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
        aria-label={`Watch ${displayTitle}`}
      >
        {resolvedImgSrc && !showTitleCardFallback ? (
          <img
            src={resolvedImgSrc}
            alt={displayTitle}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={handleImgError}
            className={`h-full w-full object-cover ${CAN_HOVER ? 'transition-transform duration-300 group-hover:scale-[1.05]' : ''}`}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-gradient-to-br from-zinc-900 via-[#150c12] to-black px-4 text-center">
            <OpenFrameEmblem className="h-7 w-7 opacity-85" />
            <span className="font-display text-xs sm:text-sm font-bold text-zinc-100 line-clamp-2">
              {displayTitle}
            </span>
          </div>
        )}

        <div className="absolute inset-0 bg-gradient-to-t from-[#08080c] via-black/25 to-transparent opacity-90 transition-opacity group-hover:opacity-95" />

        {/* Centered Signature Play Prism on Hover / Active */}
        <div
          className={`pointer-events-none absolute inset-0 flex items-center justify-center transition-all duration-200 ${
            isActive
              ? 'opacity-100 scale-100'
              : 'opacity-0 scale-90 group-hover:opacity-100 group-hover:scale-100'
          }`}
        >
          <div className="flex h-13 w-13 items-center justify-center rounded-2xl border border-rose-400/50 bg-zinc-950/90 shadow-[0_10px_28px_rgba(225,29,72,0.5)]">
            <OpenFrameEmblem className="h-9 w-9" />
          </div>
        </div>

        <div className="absolute bottom-2.5 left-3 right-3 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white drop-shadow">
            {video.isUnavailable ? (
              <>
                <Slash className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                <span className="text-amber-300">Paused</span>
              </>
            ) : isLive ? (
              <>
                <span className="h-2 w-2 rounded-full bg-rose-500 animate-pulse" aria-hidden="true" />
                <span className="text-rose-300">
                  {isActive ? 'Playing Live' : 'Live'}
                </span>
              </>
            ) : (
              <>
                <Play className="h-3 w-3 fill-rose-500 text-rose-500" aria-hidden="true" />
                <span>{isActive ? 'Playing' : 'Play'}</span>
              </>
            )}
          </span>
          <span className="font-mono-tabular text-[11px] font-medium text-zinc-200 drop-shadow">
            {isLive ? '24x7' : video.duration}
          </span>
        </div>
      </button>

      <div className="flex flex-1 flex-col justify-between gap-2.5 p-3">
        <div>
          <button
            type="button"
            onClick={() => onPlay(video)}
            className="text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 rounded"
          >
            <h3 className="text-sm sm:text-[15px] font-semibold leading-snug text-zinc-100 line-clamp-2 group-hover:text-white">
              {displayTitle}
            </h3>
          </button>

          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
            <span className="font-mono-tabular">{video.year}</span>
            {video.rating && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 text-amber-400 font-mono-tabular">
                  <Star className="h-3 w-3 fill-current" aria-hidden="true" />
                  <span>{video.rating}</span>
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="truncate max-w-[100px]">{video.category}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular text-zinc-500">
              {serverCount} {serverCount === 1 ? 'feed' : 'feeds'}
            </span>
          </div>
        </div>

        <div className="flex items-center justify-between gap-1 border-t border-white/[0.06] pt-2">
          <div className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              onClick={() => onToggleSave(video.id, video)}
              className={`inline-flex min-h-[34px] items-center gap-1 px-2.5 text-[11px] font-semibold rounded-xl transition-all whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 ${
                isSaved
                  ? 'cp-btn-primary'
                  : 'cp-btn-glass text-zinc-300'
              }`}
            >
              <Bookmark
                className={`h-3 w-3 ${isSaved ? 'fill-current' : ''}`}
                aria-hidden="true"
              />
              <span>{isSaved ? 'Saved' : 'Save'}</span>
            </button>

            {onWatchParty && (
              <button
                type="button"
                onClick={() => onWatchParty(video)}
                className="cp-btn-emerald inline-flex min-h-[34px] items-center gap-1 px-2.5 text-[11px] font-semibold rounded-xl whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                title="Watch together with friends or family"
              >
                <Users className="h-3 w-3" aria-hidden="true" />
                <span>Party</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {onDownload && !isLive && (
              <button
                type="button"
                onClick={() => onDownload(video)}
                className="cp-btn-glass inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-xl text-zinc-300 hover:text-rose-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                aria-label={`Download ${displayTitle} to mobile`}
                title="Download MP4 to mobile files"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}

            {video.isCustom && onRemove && (
              <button
                type="button"
                onClick={() => onRemove(video.id)}
                className="cp-btn-glass inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-xl text-zinc-400 hover:text-rose-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                aria-label={`Remove ${displayTitle}`}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
});
