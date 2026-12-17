import { memo, useEffect, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Download, Play, Plus, Star, Users } from 'lucide-react';
import type { VideoItem } from '../types/video.ts';
import { isLiveStreamItem, sanitizeDisplayTitle } from '../utils/brandSanitizer.ts';
import {
  derivePrimaryPosterUrl,
  getPosterProxyUrl,
  getRealPosterResolveUrl,
} from '../utils/posterFallback.ts';
import { OpenFrameEmblem } from './OpenFrameLogo.tsx';

interface HeroSpotlightProps {
  spotlights: VideoItem[];
  watchlistIds: string[];
  dataSaver: boolean;
  onPlay: (video: VideoItem) => void;
  onToggleSave: (id: string, item?: VideoItem) => void;
  onWatchParty: (video: VideoItem) => void;
  onDownload?: (video: VideoItem) => void;
}

export const HeroSpotlight = memo(function HeroSpotlight({
  spotlights,
  watchlistIds,
  dataSaver,
  onPlay,
  onToggleSave,
  onWatchParty,
  onDownload,
}: HeroSpotlightProps) {
  const [heroIndex, setHeroIndex] = useState(0);
  const [heroPaused, setHeroPaused] = useState(false);
  const [posterStage, setPosterStage] = useState<'primary' | 'proxy' | 'resolve' | 'titlecard'>(
    'primary'
  );
  const [heroPosterOrientation, setHeroPosterOrientation] = useState<'portrait' | 'landscape'>(
    'portrait'
  );

  const heroVideo =
    spotlights.length > 0 ? spotlights[heroIndex % spotlights.length] : null;

  const primaryPoster = heroVideo ? derivePrimaryPosterUrl(heroVideo, dataSaver) : undefined;
  const proxyPoster = primaryPoster ? getPosterProxyUrl(primaryPoster) : null;
  const resolvePoster = heroVideo ? getRealPosterResolveUrl(heroVideo) : undefined;

  useEffect(() => {
    setPosterStage(primaryPoster ? 'primary' : 'resolve');
    setHeroPosterOrientation('portrait');
  }, [heroVideo?.id, primaryPoster]);

  useEffect(() => {
    if (heroPaused || spotlights.length <= 1) return;
    const id = window.setInterval(() => {
      setHeroIndex((prev) => prev + 1);
    }, 12000);
    return () => window.clearInterval(id);
  }, [heroPaused, spotlights.length]);

  if (!heroVideo) return null;

  const isSaved = watchlistIds.includes(heroVideo.id);
  const posterSrc =
    posterStage === 'primary' && primaryPoster
      ? primaryPoster
      : posterStage === 'proxy' && proxyPoster
      ? proxyPoster
      : posterStage === 'resolve'
      ? resolvePoster
      : undefined;
  const isUsingFallback = posterStage === 'titlecard' || !posterSrc;
  const handleHeroImgError = () => {
    if (posterStage === 'primary' && proxyPoster) {
      setPosterStage('proxy');
    } else if (posterStage === 'primary' || posterStage === 'proxy') {
      setPosterStage('resolve');
    } else {
      setPosterStage('titlecard');
      setHeroPosterOrientation('landscape');
    }
  };
  const cleanTitle = sanitizeDisplayTitle(heroVideo.title);
  const isLive = isLiveStreamItem(heroVideo.duration, heroVideo.category);

  return (
    <section
      aria-label="Featured spotlight"
      onMouseEnter={() => setHeroPaused(true)}
      onMouseLeave={() => setHeroPaused(false)}
      className="relative overflow-hidden rounded-2xl sm:rounded-3xl border border-white/[0.12] bg-zinc-950 shadow-[0_26px_70px_-24px_rgba(225,29,72,0.35)] min-h-[290px] sm:min-h-[380px] lg:min-h-[420px]"
    >
      {posterSrc && !isUsingFallback ? (
        <>
          <img
            src={posterSrc}
            alt=""
            aria-hidden="true"
            loading="eager"
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                setHeroPosterOrientation(
                  img.naturalWidth > img.naturalHeight * 1.18 ? 'landscape' : 'portrait'
                );
              }
            }}
            onError={handleHeroImgError}
            className={
              heroPosterOrientation === 'landscape'
                ? 'absolute inset-0 h-full w-full object-cover object-top'
                : dataSaver
                ? 'hidden sm:block absolute inset-0 h-full w-full object-cover opacity-30'
                : 'hidden sm:block absolute inset-0 h-full w-full object-cover sm:scale-105 sm:blur-sm opacity-40'
            }
          />
        </>
      ) : (
        <div className="absolute inset-0 bg-gradient-to-br from-rose-950/35 via-zinc-950 to-black" />
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-[#060609] via-[#060609]/60 to-black/15" />
      <div className="absolute inset-0 bg-gradient-to-r from-[#060609]/95 via-[#060609]/65 to-transparent" />

      <div className="relative z-10 flex h-full min-h-[280px] sm:min-h-[370px] lg:min-h-[410px] items-end justify-between gap-4 sm:gap-8 p-5 sm:p-8 md:p-10">
        <div className="min-w-0 flex-1 max-w-xl space-y-2.5 sm:space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold tracking-wider uppercase text-zinc-200">
            <span className="inline-flex items-center gap-1.5 text-rose-400">
              <OpenFrameEmblem className="h-3.5 w-3.5" />
              <span>{isLive ? 'LIVE STREAM' : 'CINEPULSE FEATURED'}</span>
            </span>
          </div>

          <h1 className="text-xl sm:text-4xl lg:text-[42px] font-extrabold tracking-tight text-white leading-[1.08] [text-wrap:balance] drop-shadow line-clamp-2">
            {cleanTitle}
          </h1>

          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-300">
            <span className="font-semibold text-white">{heroVideo.category}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular">{heroVideo.year}</span>
            {heroVideo.rating && (
              <>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 text-amber-400 font-mono-tabular font-semibold">
                  <Star className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                  <span>{heroVideo.rating}</span>
                </span>
              </>
            )}
            <span className="rounded border border-amber-400/50 bg-amber-500/15 px-1.5 py-0.5 font-mono-tabular text-[10px] font-bold text-amber-300">
              {isLive ? 'LIVE HD' : 'HD'}
            </span>
          </div>

          <p className="text-xs sm:text-sm text-zinc-300/95 line-clamp-2 leading-relaxed max-w-lg">
            {heroVideo.description}
          </p>

          <div className="flex flex-wrap items-center gap-2.5 pt-1.5">
            <button
              type="button"
              onClick={() => onPlay(heroVideo)}
              className="cp-btn-primary inline-flex min-h-[44px] items-center gap-2 rounded-full px-5 sm:px-6 py-2 text-xs sm:text-sm font-bold whitespace-nowrap shrink-0"
            >
              <Play className="h-4 w-4 fill-current" aria-hidden="true" />
              <span>Watch Now</span>
            </button>

            <button
              type="button"
              onClick={() => onToggleSave(heroVideo.id, heroVideo)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-white/25 bg-black/70 px-4 sm:px-5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-white/15 whitespace-nowrap shrink-0 transition-colors"
            >
              {isSaved ? (
                <Check className="h-4 w-4 text-rose-400" aria-hidden="true" />
              ) : (
                <Plus className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{isSaved ? 'In My List' : 'My List'}</span>
            </button>

            <button
              type="button"
              onClick={() => onWatchParty(heroVideo)}
              aria-label="Start Watch Party"
              title="Watch together in Watch Party"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-emerald-400/40 bg-emerald-950/75 px-3.5 sm:px-4 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-600 hover:text-white whitespace-nowrap shrink-0 transition-colors"
            >
              <Users className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Party</span>
            </button>

            {onDownload && !isLive && (
              <button
                type="button"
                onClick={() => onDownload(heroVideo)}
                aria-label={`Download ${cleanTitle}`}
                title="Download HD / MP4"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-white/25 bg-black/70 px-3.5 sm:px-4 py-2 text-xs font-semibold text-zinc-200 hover:bg-rose-600/80 hover:text-white whitespace-nowrap shrink-0 transition-colors"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">Download</span>
              </button>
            )}

            {spotlights.length > 1 && (
              <div className="inline-flex items-center gap-1 ml-auto sm:ml-1">
                <button
                  type="button"
                  onClick={() =>
                    setHeroIndex((prev) => (prev - 1 + spotlights.length) % spotlights.length)
                  }
                  aria-label="Previous featured movie"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/65 text-zinc-200 hover:bg-white/15 hover:text-white transition-colors"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setHeroIndex((prev) => (prev + 1) % spotlights.length)}
                  aria-label="Next featured movie"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/20 bg-black/65 text-zinc-200 hover:bg-white/15 hover:text-white transition-colors"
                >
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>

          {spotlights.length > 1 && (
            <div
              className="pt-1 flex items-center gap-1.5 sm:hidden"
              role="tablist"
              aria-label="Hero spotlight slides"
            >
              {spotlights.map((spot, idx) => {
                const active = heroIndex % spotlights.length === idx;
                return (
                  <button
                    key={`dot-m-${spot.id}`}
                    type="button"
                    onClick={() => setHeroIndex(idx)}
                    aria-label={`Spotlight ${idx + 1}: ${sanitizeDisplayTitle(spot.title)}`}
                    className={`h-2 rounded-full transition-all ${
                      active ? 'w-5 bg-rose-500' : 'w-2 bg-white/35 hover:bg-white/60'
                    }`}
                  />
                );
              })}
            </div>
          )}
        </div>

        {!isUsingFallback && heroPosterOrientation === 'portrait' && (
          <div className="shrink-0 self-center sm:mb-4">
            <div className="relative aspect-[2/3] w-24 sm:w-40 md:w-48 lg:w-52 overflow-hidden rounded-2xl border border-white/20 bg-zinc-900 shadow-[0_20px_50px_rgba(0,0,0,0.85)]">
              <img
                src={posterSrc}
                alt={cleanTitle}
                loading="eager"
                decoding="async"
                referrerPolicy="no-referrer"
                onError={handleHeroImgError}
                className="h-full w-full object-cover object-top"
              />
            </div>
          </div>
        )}

        {spotlights.length > 1 && (
          <div
            className="hidden sm:flex sm:absolute sm:bottom-5 sm:right-7 items-center gap-1.5"
            role="tablist"
            aria-label="Hero spotlight slides"
          >
            {spotlights.map((spot, idx) => {
              const active = heroIndex % spotlights.length === idx;
              return (
                <button
                  key={`dot-${spot.id}`}
                  type="button"
                  onClick={() => setHeroIndex(idx)}
                  aria-label={`Spotlight ${idx + 1}: ${sanitizeDisplayTitle(spot.title)}`}
                  className={`h-2 rounded-full transition-all ${
                    active ? 'w-5 bg-rose-500' : 'w-2 bg-white/35 hover:bg-white/60'
                  }`}
                />
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
});
