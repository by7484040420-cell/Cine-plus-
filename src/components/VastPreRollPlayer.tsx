import { useEffect, useRef, useState } from 'react';
import { ExternalLink, SkipForward, Volume2, VolumeX } from 'lucide-react';
import type { AdConfig } from '../types/video.ts';
import { apiUrl } from '../utils/appRuntime.ts';
import {
  DEFAULT_INMOBI_APP_KEY,
  DEFAULT_INMOBI_PLACEMENT_ID,
  DEFAULT_VAST_PREROLL_URL,
  buildInMobiVastUrl,
  fetchAndParseVastAd,
  fireVastBeacon,
  isInMobiVastUrl,
  type ParsedVastAd,
} from '../utils/vastParser.ts';

interface VastPreRollPlayerProps {
  adConfig: AdConfig;
  videoKey: string;
  onComplete: (adDisplayed: boolean) => void;
}

function formatAdTimer(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function VastPreRollPlayer({ adConfig, videoKey, onComplete }: VastPreRollPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const completedRef = useRef(false);
  const startedRef = useRef(false);
  const firedQuartilesRef = useRef<Set<string>>(new Set());

  const inmobiAppKey = (adConfig.inmobiAppKey ?? '').replace(/\D/g, '') || DEFAULT_INMOBI_APP_KEY;
  const inmobiPlacementId =
    (adConfig.inmobiPlacementId ?? '').replace(/\D/g, '') || DEFAULT_INMOBI_PLACEMENT_ID;
  const configuredVast = (adConfig.preRollVastUrl ?? '').trim();
  const vastUrl =
    configuredVast || buildInMobiVastUrl(inmobiPlacementId, inmobiAppKey) || DEFAULT_VAST_PREROLL_URL;
  const useInMobiProxy = isInMobiVastUrl(vastUrl);
  const fallbackDirectMedia = (adConfig.preRollMediaUrl ?? '').trim();
  const useVast = Boolean(vastUrl && (/^https:\/\//i.test(vastUrl) || vastUrl.startsWith('/api/ads/')));

  const [status, setStatus] = useState<'loading' | 'playing' | 'fallback'>(() =>
    useVast ? 'loading' : 'fallback'
  );
  const [vastAd, setVastAd] = useState<ParsedVastAd | null>(null);
  const [muted, setMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [fallbackSkipLeft, setFallbackSkipLeft] = useState(() =>
    Math.max(2, adConfig.preRollSkipSec ?? 5)
  );

  const finishAd = (adDisplayed = false) => {
    if (completedRef.current) return;
    completedRef.current = true;
    onComplete(adDisplayed);
  };

  useEffect(() => {
    completedRef.current = false;
    startedRef.current = false;
    firedQuartilesRef.current.clear();
    setCurrentTime(0);
    setDuration(0);
    setMuted(false);
    setFallbackSkipLeft(Math.max(2, adConfig.preRollSkipSec ?? 5));

    if (!useVast) {
      if (!fallbackDirectMedia) {
        finishAd(false);
        return;
      }
      setVastAd(null);
      setStatus('fallback');
      return;
    }

    let cancelled = false;
    setStatus('loading');
    setVastAd(null);

    const safetyTimer = window.setTimeout(() => {
      if (!cancelled && !startedRef.current) {
        if (fallbackDirectMedia) {
          setStatus('fallback');
        } else {
          finishAd(false);
        }
      }
    }, 6500);

    const proxyEndpoint = useInMobiProxy
      ? apiUrl(
          `/api/ads/inmobi/vast?appKey=${encodeURIComponent(inmobiAppKey)}&placementId=${encodeURIComponent(inmobiPlacementId)}`
        )
      : '';

    void fetchAndParseVastAd(vastUrl, {
      defaultSkipSec: adConfig.preRollSkipSec ?? 5,
      preferProxy: useInMobiProxy,
      proxyResolver: (target) =>
        useInMobiProxy && proxyEndpoint
          ? proxyEndpoint
          : apiUrl(`/api/ads/vast?url=${encodeURIComponent(target)}`),
      timeoutMs: 4500,
    }).then((parsed) => {
      if (cancelled) return;
      if (parsed && parsed.mediaUrl) {
        setVastAd(parsed);
        setDuration(parsed.durationSec || 0);
        setStatus('playing');
      } else if (fallbackDirectMedia) {
        setStatus('fallback');
      } else {
        window.clearTimeout(safetyTimer);
        finishAd(false);
      }
    });

    return () => {
      cancelled = true;
      window.clearTimeout(safetyTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    videoKey,
    vastUrl,
    useVast,
    useInMobiProxy,
    inmobiAppKey,
    inmobiPlacementId,
    fallbackDirectMedia,
    adConfig.preRollSkipSec,
  ]);

  // Attempt autoplay when VAST media is ready (fall back to muted autoplay cleanly like YouTube)
  useEffect(() => {
    if (status !== 'playing' || !vastAd || !videoRef.current) return;
    const vid = videoRef.current;
    vid.muted = false;
    const p = vid.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        if (!videoRef.current) return;
        videoRef.current.muted = true;
        setMuted(true);
        videoRef.current.play().catch(() => {
          fireVastBeacon(vastAd.errorUrls);
          finishAd();
        });
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, vastAd]);

  // Fallback countdown when using non-VAST direct image/video sponsor
  useEffect(() => {
    if (status !== 'fallback' || fallbackSkipLeft <= 0) return;
    const t = window.setTimeout(() => {
      setFallbackSkipLeft((s) => Math.max(0, s - 1));
    }, 1000);
    return () => window.clearTimeout(t);
  }, [status, fallbackSkipLeft]);

  const handleToggleMute = () => {
    const vid = videoRef.current;
    if (!vid) return;
    const nextMuted = !muted;
    vid.muted = nextMuted;
    setMuted(nextMuted);
    if (vastAd) {
      fireVastBeacon(nextMuted ? vastAd.tracking.mute : vastAd.tracking.unmute);
    }
  };

  const handleSkip = () => {
    if (vastAd) {
      fireVastBeacon(vastAd.tracking.skip);
    }
    finishAd(true);
  };

  const handleClickAdvertiser = () => {
    if (vastAd?.clickTrackingUrls?.length) {
      fireVastBeacon(vastAd.clickTrackingUrls);
    }
  };

  if (status === 'loading') {
    return (
      <div
        role="dialog"
        aria-label="Loading advertisement"
        className="absolute inset-0 z-40 flex items-center justify-center bg-black"
      >
        <div className="flex items-center gap-2.5 rounded-full border border-white/15 bg-zinc-900/90 px-4 py-2 text-xs font-medium text-zinc-200">
          <span className="h-2 w-2 rounded-full bg-amber-400 animate-pulse" />
          <span>Starting ad...</span>
        </div>
      </div>
    );
  }

  if (status === 'playing' && vastAd) {
    const effectiveDuration = duration > 0 ? duration : vastAd.durationSec || 10;
    const skipAfterSec = Math.max(2, Math.min(vastAd.skipOffsetSec || 5, Math.ceil(effectiveDuration)));
    const skipRemaining = Math.max(0, Math.ceil(skipAfterSec - currentTime));
    const canSkip = skipRemaining <= 0;
    const progressPct = Math.min(100, Math.max(0, (currentTime / effectiveDuration) * 100));
    const remainingSec = Math.max(0, effectiveDuration - currentTime);

    return (
      <div
        role="dialog"
        aria-label="Skippable Video Advertisement"
        className="absolute inset-0 z-40 overflow-hidden bg-black select-none"
      >
        <video
          ref={videoRef}
          src={vastAd.mediaUrl}
          playsInline
          autoPlay
          preload="auto"
          className="h-full w-full object-contain bg-black"
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setDuration(d);
          }}
          onPlay={() => {
            if (!startedRef.current) {
              startedRef.current = true;
              fireVastBeacon(vastAd.impressionUrls);
              fireVastBeacon(vastAd.tracking.start);
            }
          }}
          onTimeUpdate={(e) => {
            const t = e.currentTarget.currentTime || 0;
            const d = e.currentTarget.duration || vastAd.durationSec || 0;
            setCurrentTime(t);
            if (d > 0) {
              setDuration(d);
              const pct = t / d;
              if (pct >= 0.25 && !firedQuartilesRef.current.has('firstQuartile')) {
                firedQuartilesRef.current.add('firstQuartile');
                fireVastBeacon(vastAd.tracking.firstQuartile);
              }
              if (pct >= 0.5 && !firedQuartilesRef.current.has('midpoint')) {
                firedQuartilesRef.current.add('midpoint');
                fireVastBeacon(vastAd.tracking.midpoint);
              }
              if (pct >= 0.75 && !firedQuartilesRef.current.has('thirdQuartile')) {
                firedQuartilesRef.current.add('thirdQuartile');
                fireVastBeacon(vastAd.tracking.thirdQuartile);
              }
            }
          }}
          onEnded={() => {
            fireVastBeacon(vastAd.tracking.complete);
            finishAd(true);
          }}
          onError={() => {
            fireVastBeacon(vastAd.errorUrls);
            if (fallbackDirectMedia) {
              setStatus('fallback');
            } else {
              finishAd(false);
            }
          }}
        />

        {/* Subtle edge gradients so controls stay legible like YouTube */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-black/75 to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/85 to-transparent" />

        {/* Top Bar: Ad Badge + Remaining Timer + Mute Toggle */}
        <div className="absolute inset-x-3 top-3 flex items-center justify-between gap-2 sm:inset-x-4 sm:top-4">
          <div className="inline-flex items-center gap-2 rounded-md bg-black/70 px-2.5 py-1 text-[11px] font-semibold text-white backdrop-blur-sm">
            <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-zinc-950">
              Ad
            </span>
            <span className="font-mono-tabular text-zinc-200">{formatAdTimer(remainingSec)}</span>
          </div>

          <button
            type="button"
            onClick={handleToggleMute}
            aria-label={muted ? 'Unmute ad' : 'Mute ad'}
            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-full border border-white/20 bg-black/70 px-3 text-xs font-medium text-white backdrop-blur-sm transition hover:bg-black/90"
          >
            {muted ? (
              <>
                <VolumeX className="h-4 w-4 mr-1.5 text-amber-400" aria-hidden="true" />
                <span>Unmute</span>
              </>
            ) : (
              <Volume2 className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>

        {/* Bottom Bar: Advertiser CTA (left) + YouTube-style Skip Button (right) */}
        <div className="absolute inset-x-3 bottom-4 flex items-end justify-between gap-3 sm:inset-x-4 sm:bottom-5">
          <div className="flex min-w-0 flex-col items-start gap-1.5">
            <p className="truncate text-xs font-semibold text-white/95 drop-shadow sm:text-sm">
              {vastAd.title}
            </p>
            {vastAd.clickThroughUrl && (
              <a
                href={vastAd.clickThroughUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={handleClickAdvertiser}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-white/25 bg-white/15 px-3.5 text-xs font-semibold text-white backdrop-blur-md transition hover:bg-white/25"
              >
                <span>Learn More</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            )}
          </div>

          {canSkip ? (
            <button
              type="button"
              onClick={handleSkip}
              className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full border border-white/35 bg-black/85 px-4 text-xs font-bold text-white shadow-lg backdrop-blur-md transition hover:bg-zinc-900 active:scale-95 sm:text-sm"
            >
              <span>Skip Ad</span>
              <SkipForward className="h-4 w-4 fill-white" aria-hidden="true" />
            </button>
          ) : (
            <div className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full border border-white/20 bg-black/80 px-4 text-xs font-semibold text-zinc-200 backdrop-blur-md sm:text-sm">
              <span className="font-mono-tabular">Skip in {skipRemaining}s</span>
            </div>
          )}
        </div>

        {/* YouTube-style thin amber progress bar */}
        <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
          <div
            className="h-full bg-amber-400 transition-[width] duration-150 ease-linear"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>
    );
  }

  // Fallback direct MP4 / image sponsor pre-roll
  return (
    <div
      role="dialog"
      aria-label="Sponsored Advertisement"
      className="absolute inset-0 z-40 flex flex-col justify-between bg-zinc-950/95 p-4 sm:p-6"
    >
      {fallbackDirectMedia &&
        (/\.(mp4|webm|mov)(\?.*)?$/i.test(fallbackDirectMedia) ? (
          <video
            src={fallbackDirectMedia}
            autoPlay
            muted
            playsInline
            loop
            className="absolute inset-0 h-full w-full object-cover opacity-80"
          />
        ) : (
          <img
            src={fallbackDirectMedia}
            alt={adConfig.preRollTitle}
            referrerPolicy="no-referrer"
            className="absolute inset-0 h-full w-full object-cover opacity-80"
          />
        ))}
      <div className="absolute inset-0 bg-gradient-to-t from-black via-black/45 to-black/35" />

      <div className="relative z-10 flex items-center justify-between gap-2">
        <span className="rounded bg-amber-400 px-2 py-0.5 text-[11px] font-bold uppercase text-zinc-950">
          Ad
        </span>
      </div>

      <div className="relative z-10 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm font-bold text-white drop-shadow sm:text-base">
            {adConfig.preRollTitle}
          </p>
          {adConfig.preRollLinkUrl && (
            <a
              href={adConfig.preRollLinkUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-white/25 bg-white/15 px-4 text-xs font-semibold text-white backdrop-blur-md hover:bg-white/25"
            >
              <span>Visit Sponsor</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
        </div>

        {fallbackSkipLeft > 0 ? (
          <div className="inline-flex min-h-[40px] items-center rounded-full border border-white/20 bg-black/80 px-4 text-xs font-semibold text-zinc-200 backdrop-blur-md">
            <span className="font-mono-tabular">Skip in {fallbackSkipLeft}s</span>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => finishAd(true)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-white/35 bg-black/85 px-4 text-xs font-bold text-white hover:bg-zinc-900"
          >
            <span>Skip Ad</span>
            <SkipForward className="h-4 w-4 fill-white" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
