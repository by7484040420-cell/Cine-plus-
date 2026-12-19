import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, Loader2, Plus } from 'lucide-react';
import type { VideoItem } from '../types/video.ts';
import { deduplicateCinemaItems } from '../utils/movieDedupe.ts';
import { VideoCard } from './VideoCard.tsx';

interface CinemaCarouselShelfProps {
  title: string;
  items: VideoItem[];
  activeVideoId: string | null;
  watchlistIds: string[];
  watchlistSet?: Set<string>;
  dataSaver?: boolean;
  autoSlideDefault?: boolean;
  forceAutoSlide?: boolean;
  variant?: 'default' | 'poster' | 'continue';
  progressMap?: Record<string, number>;
  onPlay: (video: VideoItem) => void;
  onToggleSave: (id: string, item?: VideoItem) => void;
  onWatchParty: (video: VideoItem) => void;
  onDownload?: (video: VideoItem) => void;
  onRemove?: (id: string) => void;
  onViewAll?: () => void;
  onLoadMore?: () => void;
  loadingMore?: boolean;
  rankedTop10?: boolean;
  rankedCount?: number;
  maxItems?: number;
}

export const CinemaCarouselShelf = memo(function CinemaCarouselShelf({
  title,
  items,
  activeVideoId,
  watchlistIds,
  watchlistSet,
  dataSaver = false,
  autoSlideDefault = false,
  forceAutoSlide = false,
  variant = 'default',
  progressMap,
  onPlay,
  onToggleSave,
  onWatchParty,
  onDownload,
  onRemove,
  onViewAll,
  onLoadMore,
  loadingMore = false,
  rankedTop10 = false,
  rankedCount = 10,
  maxItems = 48,
}: CinemaCarouselShelfProps) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const resumeTimerRef = useRef<number | null>(null);
  const [expandedCount, setExpandedCount] = useState(() => (forceAutoSlide ? Math.max(24, maxItems) : 12));

  const [autoSlide] = useState<boolean>(() => {
    if (forceAutoSlide) {
      if (typeof window !== 'undefined' && window.matchMedia) {
        return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      }
      return true;
    }
    if (!autoSlideDefault) return false;
    if (typeof window !== 'undefined' && window.matchMedia) {
      return (
        window.matchMedia('(hover: hover)').matches &&
        !window.matchMedia('(prefers-reduced-motion: reduce)').matches
      );
    }
    return false;
  });
  const [isPaused, setIsPaused] = useState(false);

  const clearResumeTimer = useCallback(() => {
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
  }, []);

  const pauseTemporarily = useCallback(() => {
    clearResumeTimer();
    setIsPaused(true);
  }, [clearResumeTimer]);

  const scheduleResume = useCallback(
    (delayMs = 2800) => {
      clearResumeTimer();
      resumeTimerRef.current = window.setTimeout(() => {
        setIsPaused(false);
      }, delayMs);
    },
    [clearResumeTimer]
  );

  useEffect(() => {
    return () => {
      clearResumeTimer();
    };
  }, [clearResumeTimer]);

  useEffect(() => {
    if (!autoSlide || isPaused || items.length <= 1) return;

    const timer = window.setInterval(() => {
      const rail = railRef.current;
      if (!rail) return;
      const maxScroll = rail.scrollWidth - rail.clientWidth;
      if (maxScroll <= 12) return;

      if (rail.scrollLeft >= maxScroll - 24) {
        rail.scrollTo({ left: 0, behavior: 'smooth' });
      } else {
        rail.scrollBy({ left: forceAutoSlide ? 290 : 210, behavior: 'smooth' });
      }
    }, forceAutoSlide ? 3600 : 8500);

    return () => window.clearInterval(timer);
  }, [autoSlide, forceAutoSlide, isPaused, items.length]);

  const uniqueItems = useMemo(
    () =>
      deduplicateCinemaItems(items, { dedupeByTitle: variant !== 'continue' }).slice(
        0,
        Math.max(1, maxItems)
      ),
    [items, variant, maxItems]
  );

  const visibleItems = useMemo(
    () =>
      uniqueItems.length > expandedCount ? uniqueItems.slice(0, expandedCount) : uniqueItems,
    [uniqueItems, expandedCount]
  );

  const slideByDirection = (direction: -1 | 1) => {
    pauseTemporarily();
    scheduleResume(5500);
    if (direction === 1 && expandedCount < uniqueItems.length) {
      setExpandedCount(uniqueItems.length);
    }
    const rail = railRef.current;
    if (!rail) return;
    const step = Math.max(220, Math.round(rail.clientWidth * 0.62));
    if (direction === 1 && rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 20) {
      rail.scrollTo({ left: 0, behavior: 'smooth' });
      return;
    }
    if (direction === -1 && rail.scrollLeft <= 12) {
      rail.scrollTo({ left: rail.scrollWidth, behavior: 'smooth' });
      return;
    }
    rail.scrollBy({ left: direction * step, behavior: 'smooth' });
  };

  if (uniqueItems.length === 0) return null;

  const cardWidthClass =
    variant === 'poster'
      ? 'w-[228px] sm:w-[254px] md:w-[calc(33%-10px)] lg:w-[calc(25%-12px)]'
      : variant === 'continue'
      ? 'w-[292px] sm:w-[calc(52%-10px)] md:w-[calc(46%-10px)] lg:w-[calc(38%-12px)]'
      : 'w-[286px] sm:w-[calc(52%-10px)] md:w-[calc(46%-10px)] lg:w-[calc(34%-12px)]';

  return (
    <section
      className="cp-shelf-section space-y-3"
      onMouseEnter={autoSlide ? pauseTemporarily : undefined}
      onMouseLeave={autoSlide ? () => scheduleResume(1200) : undefined}
      onTouchStart={autoSlide ? pauseTemporarily : undefined}
      onTouchEnd={autoSlide ? () => scheduleResume(3200) : undefined}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="h-4.5 w-1 rounded-full bg-gradient-to-b from-rose-500 to-amber-500 shrink-0"
            aria-hidden="true"
          />
          <h2 className="font-display text-base sm:text-lg font-bold tracking-tight text-white truncate">
            {title}
          </h2>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => slideByDirection(-1)}
            aria-label={`Slide ${title} left`}
            className="hidden sm:inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-xl border border-white/[0.08] bg-zinc-900/80 text-zinc-300 hover:bg-zinc-800 hover:text-white"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => slideByDirection(1)}
            aria-label={`Slide ${title} right`}
            className="hidden sm:inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-xl border border-white/[0.08] bg-zinc-900/80 text-zinc-300 hover:bg-zinc-800 hover:text-white"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>

          {onViewAll && (
            <button
              type="button"
              onClick={onViewAll}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-xl px-2 text-xs font-semibold text-zinc-300 hover:text-white whitespace-nowrap"
            >
              <span>See All</span>
              <ArrowRight className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div
        ref={railRef}
        onScroll={(e) => {
          if (expandedCount >= uniqueItems.length) return;
          const el = e.currentTarget;
          if (el.scrollLeft + el.clientWidth >= el.scrollWidth * 0.55) {
            setExpandedCount((prev) => Math.min(uniqueItems.length, prev + 10));
          }
        }}
        className="flex gap-3 sm:gap-4 overflow-x-auto pb-1.5 no-scrollbar [touch-action:pan-x_pan-y]"
      >
        {visibleItems.map((video, idx) => (
          <div key={`${title}-${video.id}`} className={`${cardWidthClass} shrink-0 relative`}>
            {rankedTop10 && idx < rankedCount && (
              <span
                aria-label={`Rank ${idx + 1}`}
                className="pointer-events-none absolute -top-1.5 -left-1.5 z-20 inline-flex h-7 min-w-[28px] items-center justify-center rounded-lg border border-rose-400/70 bg-gradient-to-br from-rose-600 to-rose-800 px-1.5 font-mono-tabular text-xs font-black text-white shadow-lg"
              >
                #{idx + 1}
              </span>
            )}
            <VideoCard
              video={video}
              isActive={activeVideoId === video.id}
              isSaved={watchlistSet ? watchlistSet.has(video.id) : watchlistIds.includes(video.id)}
              dataSaver={dataSaver}
              variant={variant}
              progressPercent={progressMap?.[video.id]}
              onPlay={onPlay}
              onToggleSave={onToggleSave}
              onWatchParty={onWatchParty}
              onDownload={onDownload}
              onRemove={video.isCustom ? onRemove : undefined}
            />
          </div>
        ))}

        {visibleItems.length < uniqueItems.length && (
          <button
            type="button"
            onClick={() => setExpandedCount(uniqueItems.length)}
            className={`flex ${cardWidthClass} shrink-0 flex-col items-center justify-center gap-2 rounded-2xl border border-zinc-800 cp-card-surface p-4 text-center text-zinc-200 hover:border-rose-500/60`}
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-zinc-800 text-rose-400">
              <Plus className="h-5 w-5" aria-hidden="true" />
            </div>
            <span className="text-xs font-bold">+{uniqueItems.length - visibleItems.length} More</span>
          </button>
        )}

        {visibleItems.length >= uniqueItems.length && onLoadMore && (
          <button
            type="button"
            disabled={loadingMore}
            onClick={onLoadMore}
            className={`flex ${cardWidthClass} shrink-0 snap-start flex-col items-center justify-center gap-2.5 rounded-2xl border border-dashed border-zinc-700/80 cp-card-surface p-4 text-center text-zinc-300 hover:border-rose-500/60 hover:text-white transition-all disabled:opacity-50`}
          >
            {loadingMore ? (
              <>
                <Loader2 className="h-6 w-6 animate-spin text-rose-500" aria-hidden="true" />
                <span className="text-xs font-semibold">Loading...</span>
              </>
            ) : (
              <>
                <div className="flex h-10 w-10 items-center justify-center rounded-full cp-btn-primary">
                  <Plus className="h-5 w-5" aria-hidden="true" />
                </div>
                <span className="text-xs font-bold">Load More</span>
              </>
            )}
          </button>
        )}
      </div>
    </section>
  );
});
