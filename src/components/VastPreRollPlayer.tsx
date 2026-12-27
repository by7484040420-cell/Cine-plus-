import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Loader2, SkipForward, Volume2, VolumeX } from 'lucide-react';
import type { AdConfig } from '../types/video.ts';
import { apiUrl } from '../utils/appRuntime.ts';
import {
  DEFAULT_INMOBI_APP_KEY,
  DEFAULT_INMOBI_PLACEMENT_ID,
  DEFAULT_VAST_PREROLL_URL,
  GOOGLE_IMA_SAMPLE_VAST_URL,
  buildInMobiVastUrl,
  buildVastRequestUrl,
  fetchAndParseVastAd,
  fireVastBeacon,
  isGoogleAdManagerVastUrl,
  isGoogleTestVastUrl,
  isInMobiVastUrl,
  type ParsedVastAd,
} from '../utils/vastParser.ts';

interface VastPreRollPlayerProps {
  adConfig: AdConfig;
  videoKey: string;
  adIndex?: number;
  adTotal?: number;
  badgeLabel?: string;
  targetDurationSec?: number;
  adBlockedHint?: boolean;
  allowHouseFallback?: boolean;
  onComplete: (adDisplayed: boolean) => void;
}

interface ImaAdsManagerLike {
  init: (width: number, height: number, viewMode: string) => void;
  start: () => void;
  resize: (width: number, height: number, viewMode: string) => void;
  setVolume: (volume: number) => void;
  getVolume: () => number;
  destroy: () => void;
  addEventListener: (eventType: string, handler: (event?: unknown) => void) => void;
}

interface ImaAdsLoaderLike {
  addEventListener: (eventType: string, handler: (event?: { getAdsManager?: (el: unknown) => ImaAdsManagerLike }) => void) => void;
  requestAds: (request: {
    adTagUrl: string;
    linearAdSlotWidth: number;
    linearAdSlotHeight: number;
    nonLinearAdSlotWidth: number;
    nonLinearAdSlotHeight: number;
  }) => void;
  contentComplete: () => void;
  destroy: () => void;
}

interface ImaAdDisplayContainerLike {
  initialize: () => void;
  destroy: () => void;
}

interface ImaNamespaceLike {
  AdDisplayContainer: new (container: HTMLElement, videoEl?: HTMLVideoElement) => ImaAdDisplayContainerLike;
  AdsLoader: new (displayContainer: ImaAdDisplayContainerLike) => ImaAdsLoaderLike;
  AdsRequest: new () => {
    adTagUrl: string;
    linearAdSlotWidth: number;
    linearAdSlotHeight: number;
    nonLinearAdSlotWidth: number;
    nonLinearAdSlotHeight: number;
  };
  AdsManagerLoadedEvent: { Type: { ADS_MANAGER_LOADED: string } };
  AdErrorEvent: { Type: { AD_ERROR: string } };
  AdEvent: {
    Type: {
      STARTED: string;
      COMPLETE: string;
      SKIPPED: string;
      ALL_ADS_COMPLETED: string;
      CONTENT_PAUSE_REQUESTED: string;
      CONTENT_RESUME_REQUESTED: string;
      VOLUME_CHANGED: string;
    };
  };
  ViewMode: { NORMAL: string };
}

let imaSdkLoadPromise: Promise<ImaNamespaceLike | null> | null = null;

function loadGoogleImaSdk(timeoutMs = 3800): Promise<ImaNamespaceLike | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  const win = window as unknown as { google?: { ima?: ImaNamespaceLike } };
  if (win.google?.ima) return Promise.resolve(win.google.ima);
  if (imaSdkLoadPromise) return imaSdkLoadPromise;

  imaSdkLoadPromise = new Promise<ImaNamespaceLike | null>((resolve) => {
    let settled = false;
    const finish = (sdk: ImaNamespaceLike | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (!sdk) imaSdkLoadPromise = null;
      resolve(sdk);
    };

    const timer = window.setTimeout(() => finish(null), timeoutMs);
    const existing = document.querySelector<HTMLScriptElement>('script[data-cinepulse-ima="1"]');
    if (existing) {
      existing.addEventListener('load', () => finish(win.google?.ima ?? null), { once: true });
      existing.addEventListener('error', () => finish(null), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://imasdk.googleapis.com/js/sdkloader/ima3.js';
    script.async = true;
    script.dataset.cinepulseIma = '1';
    script.onload = () => finish(win.google?.ima ?? null);
    script.onerror = () => finish(null);
    document.head.appendChild(script);
  });

  return imaSdkLoadPromise;
}

function formatAdTimer(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function VastPreRollPlayer({
  adConfig,
  videoKey,
  adIndex = 1,
  adTotal = 1,
  badgeLabel,
  targetDurationSec,
  adBlockedHint = false,
  allowHouseFallback = false,
  onComplete,
}: VastPreRollPlayerProps) {
  const podLabel = badgeLabel || (adTotal > 1 ? `Ad ${Math.min(adIndex, adTotal)} of ${adTotal}` : 'Ad');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imaHostRef = useRef<HTMLDivElement | null>(null);
  const imaContainerRef = useRef<HTMLDivElement | null>(null);
  const imaDummyVideoRef = useRef<HTMLVideoElement | null>(null);
  const imaManagerRef = useRef<ImaAdsManagerLike | null>(null);
  const imaLoaderRef = useRef<ImaAdsLoaderLike | null>(null);
  const imaDisplayRef = useRef<ImaAdDisplayContainerLike | null>(null);
  const completedRef = useRef(false);
  const startedRef = useRef(false);
  const firedQuartilesRef = useRef<Set<string>>(new Set());

  const inmobiAppKey = (adConfig.inmobiAppKey ?? '').replace(/\D/g, '') || DEFAULT_INMOBI_APP_KEY;
  const inmobiPlacementId =
    (adConfig.inmobiPlacementId ?? '').replace(/\D/g, '') || DEFAULT_INMOBI_PLACEMENT_ID;
  const adEnvironment = adConfig.adEnvironment ?? 'auto';
  const configuredVast = (adConfig.preRollVastUrl ?? '').trim();

  // Only serve Google's official sample test tag when Admin explicitly selects adEnvironment: 'test'.
  // Never hijack 'auto' or 'live' mode into TEST AD — real configured tags / AdMob always take priority.
  const useGoogleTestInBox = adEnvironment === 'test';
  const vastUrl = useGoogleTestInBox
    ? GOOGLE_IMA_SAMPLE_VAST_URL
    : configuredVast || buildInMobiVastUrl(inmobiPlacementId, inmobiAppKey) || DEFAULT_VAST_PREROLL_URL;

  const isTestAd = useGoogleTestInBox || isGoogleTestVastUrl(vastUrl);
  const useInMobiProxy = isInMobiVastUrl(vastUrl);
  const isGoogleImaEligible =
    adConfig.useGoogleImaSdk !== false &&
    !useInMobiProxy &&
    /^https:\/\//i.test(vastUrl) &&
    (isGoogleAdManagerVastUrl(vastUrl) || useGoogleTestInBox);
  const fallbackDirectMedia =
    (adConfig.preRollMediaUrl ?? '').trim() || (adConfig.bannerImageUrl ?? '').trim();
  const hasOwnerCustomFallback = Boolean(
    allowHouseFallback ||
      fallbackDirectMedia ||
      (adConfig.preRollLinkUrl && /^https?:\/\//i.test(adConfig.preRollLinkUrl.trim()))
  );
  const useVast = Boolean(vastUrl && (/^https:\/\//i.test(vastUrl) || vastUrl.startsWith('/api/ads/')));

  const [status, setStatus] = useState<'loading' | 'ima' | 'playing' | 'fallback'>(() =>
    adBlockedHint && hasOwnerCustomFallback
      ? 'fallback'
      : useVast
      ? 'loading'
      : hasOwnerCustomFallback
      ? 'fallback'
      : 'loading'
  );
  const [vastAd, setVastAd] = useState<ParsedVastAd | null>(null);
  const [muted, setMuted] = useState(false);
  const [imaReady, setImaReady] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const fallbackTotalSec =
    targetDurationSec && targetDurationSec > 0
      ? Math.round(targetDurationSec)
      : Math.max(2, adConfig.preRollSkipSec ?? 5) + 6;
  const [fallbackSkipLeft, setFallbackSkipLeft] = useState(() =>
    Math.min(Math.max(2, adConfig.preRollSkipSec ?? 5), fallbackTotalSec)
  );
  const [fallbackRemainingSec, setFallbackRemainingSec] = useState(() => fallbackTotalSec);

  const finishAd = (adDisplayed = false) => {
    if (completedRef.current) return;
    completedRef.current = true;
    try {
      imaManagerRef.current?.destroy();
    } catch {}
    imaManagerRef.current = null;
    try {
      imaLoaderRef.current?.destroy();
    } catch {}
    imaLoaderRef.current = null;
    try {
      imaDisplayRef.current?.destroy();
    } catch {}
    imaDisplayRef.current = null;
    onComplete(adDisplayed);
  };

  useEffect(() => {
    completedRef.current = false;
    startedRef.current = false;
    firedQuartilesRef.current.clear();
    setCurrentTime(0);
    setDuration(0);
    setMuted(false);
    setImaReady(false);
    setFallbackSkipLeft(Math.min(Math.max(2, adConfig.preRollSkipSec ?? 5), fallbackTotalSec));
    setFallbackRemainingSec(fallbackTotalSec);

    if (adBlockedHint && !useInMobiProxy) {
      if (adConfig.enabled && adConfig.preRollEnabled && hasOwnerCustomFallback) {
        setVastAd(null);
        setStatus('fallback');
        return;
      }
      finishAd(false);
      return;
    }

    if (!useVast) {
      if (!adConfig.enabled || !adConfig.preRollEnabled || !hasOwnerCustomFallback) {
        finishAd(false);
        return;
      }
      setVastAd(null);
      setStatus('fallback');
      return;
    }

    let cancelled = false;
    let resizeObserver: ResizeObserver | null = null;
    setStatus('loading');
    setVastAd(null);

    const runDirectVastFallback = () => {
      if (cancelled || completedRef.current) return;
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
        if (cancelled || completedRef.current) return;
        if (parsed && parsed.mediaUrl) {
          setVastAd(parsed);
          setDuration(parsed.durationSec || 0);
          setStatus('playing');
        } else if (adConfig.enabled && adConfig.preRollEnabled && hasOwnerCustomFallback) {
          window.clearTimeout(safetyTimer);
          setStatus('fallback');
        } else {
          window.clearTimeout(safetyTimer);
          finishAd(false);
        }
      });
    };

    const safetyTimer = window.setTimeout(() => {
      if (!cancelled && !startedRef.current && !completedRef.current) {
        if (adConfig.enabled && adConfig.preRollEnabled && hasOwnerCustomFallback) {
          setStatus('fallback');
        } else {
          finishAd(false);
        }
      }
    }, 4500);

    if (isGoogleImaEligible) {
      setStatus('ima');
      void loadGoogleImaSdk(3800).then((ima) => {
        if (cancelled || completedRef.current) return;
        const container = imaContainerRef.current;
        const host = imaHostRef.current;
        if (!ima || !container || !host) {
          setStatus('loading');
          runDirectVastFallback();
          return;
        }
        try {
          const rect = host.getBoundingClientRect();
          const width = Math.max(300, Math.round(rect.width || 640));
          const height = Math.max(168, Math.round(rect.height || 360));
          const displayContainer = new ima.AdDisplayContainer(
            container,
            imaDummyVideoRef.current ?? undefined
          );
          imaDisplayRef.current = displayContainer;
          displayContainer.initialize();

          const loader = new ima.AdsLoader(displayContainer);
          imaLoaderRef.current = loader;

          loader.addEventListener(ima.AdsManagerLoadedEvent.Type.ADS_MANAGER_LOADED, (event) => {
            if (cancelled || completedRef.current) return;
            const mgr = event?.getAdsManager?.(imaDummyVideoRef.current ?? undefined);
            if (!mgr) {
              setStatus('loading');
              runDirectVastFallback();
              return;
            }
            imaManagerRef.current = mgr;

            mgr.addEventListener(ima.AdEvent.Type.STARTED, () => {
              if (cancelled || completedRef.current) return;
              startedRef.current = true;
              setImaReady(true);
            });
            mgr.addEventListener(ima.AdEvent.Type.VOLUME_CHANGED, () => {
              try {
                setMuted(mgr.getVolume() === 0);
              } catch {}
            });
            mgr.addEventListener(ima.AdEvent.Type.SKIPPED, () => finishAd(true));
            mgr.addEventListener(ima.AdEvent.Type.COMPLETE, () => finishAd(true));
            mgr.addEventListener(ima.AdEvent.Type.ALL_ADS_COMPLETED, () => finishAd(startedRef.current));
            mgr.addEventListener(ima.AdEvent.Type.CONTENT_RESUME_REQUESTED, () => finishAd(startedRef.current));
            mgr.addEventListener(ima.AdErrorEvent.Type.AD_ERROR, () => {
              if (!startedRef.current) {
                setStatus('loading');
                runDirectVastFallback();
              } else {
                finishAd(true);
              }
            });

            try {
              mgr.init(width, height, ima.ViewMode.NORMAL);
              mgr.setVolume(1);
              mgr.start();
            } catch {
              try {
                mgr.setVolume(0);
                setMuted(true);
                mgr.start();
              } catch {
                setStatus('loading');
                runDirectVastFallback();
              }
            }

            if (typeof ResizeObserver !== 'undefined' && host) {
              resizeObserver = new ResizeObserver((entries) => {
                const box = entries[0]?.contentRect;
                if (!box || !imaManagerRef.current) return;
                const w = Math.max(160, Math.round(box.width));
                const h = Math.max(90, Math.round(box.height));
                try {
                  imaManagerRef.current.resize(w, h, ima.ViewMode.NORMAL);
                } catch {}
              });
              resizeObserver.observe(host);
            }
          });

          loader.addEventListener(ima.AdErrorEvent.Type.AD_ERROR, () => {
            if (cancelled || completedRef.current) return;
            setStatus('loading');
            runDirectVastFallback();
          });

          const req = new ima.AdsRequest();
          req.adTagUrl = buildVastRequestUrl(vastUrl);
          req.linearAdSlotWidth = width;
          req.linearAdSlotHeight = height;
          req.nonLinearAdSlotWidth = width;
          req.nonLinearAdSlotHeight = Math.round(height / 3);
          loader.requestAds(req);
        } catch {
          setStatus('loading');
          runDirectVastFallback();
        }
      });
    } else {
      runDirectVastFallback();
    }

    return () => {
      cancelled = true;
      window.clearTimeout(safetyTimer);
      resizeObserver?.disconnect();
      try {
        imaManagerRef.current?.destroy();
      } catch {}
      imaManagerRef.current = null;
      try {
        imaLoaderRef.current?.destroy();
      } catch {}
      imaLoaderRef.current = null;
      try {
        imaDisplayRef.current?.destroy();
      } catch {}
      imaDisplayRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    videoKey,
    vastUrl,
    useVast,
    useInMobiProxy,
    isGoogleImaEligible,
    inmobiAppKey,
    inmobiPlacementId,
    fallbackDirectMedia,
    adBlockedHint,
    allowHouseFallback,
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
          finishAd(false);
        });
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, vastAd]);

  // Fallback countdown when using direct media or house sponsor card (e.g. InMobi 204 No Fill)
  useEffect(() => {
    if (status !== 'fallback') return;
    if (fallbackRemainingSec <= 0) {
      finishAd(true);
      return;
    }
    const t = window.setTimeout(() => {
      setFallbackSkipLeft((s) => Math.max(0, s - 1));
      setFallbackRemainingSec((r) => Math.max(0, r - 1));
    }, 1000);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, fallbackRemainingSec]);

  const handleToggleMute = () => {
    if (status === 'ima' && imaManagerRef.current) {
      const nextMuted = !muted;
      try {
        imaManagerRef.current.setVolume(nextMuted ? 0 : 1);
      } catch {}
      setMuted(nextMuted);
      return;
    }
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

  if (status === 'ima') {
    return (
      <div
        ref={imaHostRef}
        role="dialog"
        aria-label={isTestAd ? 'Test Video Advertisement' : 'Video Advertisement'}
        className="absolute inset-0 z-[50] overflow-hidden bg-[#050507] select-none"
      >
        <video
          ref={imaDummyVideoRef}
          playsInline
          className="hidden h-full w-full object-contain"
          muted
        />
        <div ref={imaContainerRef} className="absolute inset-0 h-full w-full" />

        {!imaReady && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/85">
            <div className="flex items-center gap-2 rounded-full border border-white/15 bg-zinc-900/90 px-4 py-2 text-xs font-medium text-zinc-200">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" aria-hidden="true" />
              <span>{isTestAd ? 'Loading test ad...' : 'Loading ad...'}</span>
            </div>
          </div>
        )}

        {imaReady && (
          <div className="pointer-events-none absolute left-3 top-3 z-50 rounded bg-amber-400 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-zinc-950 shadow">
            {adTotal > 1 ? podLabel : isTestAd ? 'Test Ad' : 'Ad'}
          </div>
        )}

        <button
          type="button"
          onClick={handleToggleMute}
          aria-label={muted ? 'Unmute ad' : 'Mute ad'}
          className="absolute right-3 top-3 z-50 inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-full border border-white/20 bg-black/70 px-2.5 text-xs font-medium text-white backdrop-blur-sm hover:bg-black/90"
        >
          {muted ? (
            <VolumeX className="h-4 w-4 text-amber-400" aria-hidden="true" />
          ) : (
            <Volume2 className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </div>
    );
  }

  if (status === 'loading') {
    return (
      <div
        role="dialog"
        aria-label="Loading advertisement"
        className="absolute inset-0 z-[50] flex items-center justify-center bg-[#050507]"
      >
        <div className="flex items-center gap-2 rounded-full border border-white/15 bg-zinc-900/90 px-4 py-2 text-xs font-medium text-zinc-200">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" aria-hidden="true" />
          <span>{adTotal > 1 ? `Loading ${podLabel}...` : isTestAd ? 'Loading test ad...' : 'Starting ad...'}</span>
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
        aria-label={isTestAd ? 'Skippable Test Video Advertisement' : 'Skippable Video Advertisement'}
        className="absolute inset-0 z-[50] overflow-hidden bg-[#050507] select-none"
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
              {badgeLabel ? podLabel : adTotal > 1 ? (isTestAd ? `Test ${podLabel}` : podLabel) : isTestAd ? 'Test Ad' : 'Ad'}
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
              <span>{adIndex < adTotal ? `Skip (${adTotal - adIndex} left)` : "Skip Ad"}</span>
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

  // Fallback direct MP4 / animated banner image / branded house sponsor card (strictly inside 16:9 player like YouTube)
  const rawSponsorTitle = (adConfig.preRollTitle || adConfig.bannerTitle || 'CinePulse Sponsored').trim();
  const sponsorTitle = /admin panel|edit title/i.test(rawSponsorTitle)
    ? 'CinePulse Sponsored'
    : rawSponsorTitle;
  const rawSponsorText = (adConfig.bannerText || '').trim();
  const sponsorText =
    !rawSponsorText || /admin panel|edit title|manage home ad/i.test(rawSponsorText)
      ? 'Free Hindi movies, web series & live cricket streaming on CinePulse.'
      : rawSponsorText;
  const sponsorLink = adConfig.preRollLinkUrl || adConfig.bannerLinkUrl;
  const rawSponsorCta = (adConfig.bannerCtaText || 'Learn More').trim();
  const sponsorCta = /manage home ad/i.test(rawSponsorCta) ? 'Watch Now' : rawSponsorCta;
  const isFallbackVideo = Boolean(
    fallbackDirectMedia && /\.(mp4|webm|mov)(\?.*)?$/i.test(fallbackDirectMedia)
  );
  // Smooth sub-second timeline progress for banner/house fallback so it glides like a real video ad
  const [fallbackTickMs, setFallbackTickMs] = useState(0);
  useEffect(() => {
    if (status !== 'fallback') {
      setFallbackTickMs(0);
      return;
    }
    const startMs = Date.now();
    const id = window.setInterval(() => {
      setFallbackTickMs(Date.now() - startMs);
    }, 80);
    return () => window.clearInterval(id);
  }, [status, videoKey]);

  const progressPctFallback = Math.min(
    100,
    Math.max(0, (fallbackTickMs / Math.max(1000, fallbackTotalSec * 1000)) * 100)
  );

  return (
    <div
      role="dialog"
      aria-label="In-player video advertisement"
      className="absolute inset-0 z-[50] flex flex-col justify-between overflow-hidden bg-gradient-to-b from-[#0d0d14] via-[#050507] to-[#0a0a10] p-3 sm:p-4 select-none"
    >
      {fallbackDirectMedia ? (
        isFallbackVideo ? (
          <video
            src={fallbackDirectMedia}
            autoPlay
            muted={muted}
            playsInline
            loop
            className="absolute inset-0 h-full w-full object-contain bg-black"
          />
        ) : (
          <img
            src={fallbackDirectMedia}
            alt={sponsorTitle}
            referrerPolicy="no-referrer"
            className="absolute inset-0 h-full w-full object-cover bg-black transition-transform duration-100 ease-linear"
            style={{
              transform: `scale(${(1 + progressPctFallback * 0.0009).toFixed(4)})`,
            }}
          />
        )
      ) : (
        <div
          className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center transition-transform duration-100 ease-linear"
          style={{
            transform: `scale(${(1 + progressPctFallback * 0.00045).toFixed(4)})`,
          }}
        >
          <div className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-400/40 bg-amber-400/15 text-amber-300 shadow-lg">
            <span className="font-display text-lg font-bold">AD</span>
          </div>
          <p className="max-w-md font-display text-lg font-bold text-white sm:text-2xl">
            {sponsorTitle}
          </p>
          <p className="mt-1.5 max-w-md text-xs text-zinc-300 sm:text-sm">
            {sponsorText}
          </p>
        </div>
      )}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-16 bg-gradient-to-b from-black/80 to-transparent" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/90 to-transparent" />

      <div className="relative z-10 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 rounded-lg border border-white/20 bg-black/70 px-1.5 py-1 text-[11px] font-bold uppercase text-white backdrop-blur-sm">
          <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[10px] text-zinc-950">
            {badgeLabel ? podLabel : adTotal > 1 ? (isTestAd ? `Test ${podLabel}` : podLabel) : isTestAd ? 'Test Ad' : 'Ad'}
          </span>
          <span className="font-mono-tabular pr-1 text-zinc-100">{formatAdTimer(fallbackRemainingSec)}</span>
        </span>
        {isFallbackVideo ? (
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            aria-label={muted ? 'Unmute ad' : 'Mute ad'}
            className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-full border border-white/20 bg-black/70 px-2.5 text-xs font-medium text-white backdrop-blur-sm hover:bg-black/90"
          >
            {muted ? (
              <VolumeX className="h-4 w-4 text-amber-400" aria-hidden="true" />
            ) : (
              <Volume2 className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        ) : (
          <span className="rounded-full border border-white/20 bg-black/60 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-200 backdrop-blur-sm">
            Sponsored
          </span>
        )}
      </div>

      <div className="relative z-10 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col items-start gap-1.5">
          <p className="text-xs font-semibold text-white/95 drop-shadow sm:text-sm">
            Sponsored Video
          </p>
          {sponsorLink && /^https?:\/\//i.test(sponsorLink) && (
            <a
              href={sponsorLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-white/25 bg-white/15 px-3.5 text-xs font-semibold text-white backdrop-blur-md transition hover:bg-white/25"
            >
              <span>{sponsorCta}</span>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
        </div>

        {fallbackSkipLeft > 0 ? (
          <div className="inline-flex min-h-[38px] items-center rounded-full border border-white/20 bg-black/80 px-4 text-xs font-semibold text-zinc-200 backdrop-blur-md">
            <span className="font-mono-tabular">Skip in {fallbackSkipLeft}s</span>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => finishAd(true)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-white/35 bg-black/85 px-4 text-xs font-bold text-white shadow-lg backdrop-blur-md transition hover:bg-zinc-900 active:scale-95"
          >
            <span>{adIndex < adTotal ? `Next Ad (${adTotal - adIndex} left)` : 'Skip Ad'}</span>
            <SkipForward className="h-4 w-4 fill-white" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
        <div
          className="h-full bg-amber-400 transition-[width] duration-75 ease-linear"
          style={{ width: `${progressPctFallback}%` }}
        />
      </div>
    </div>
  );
}
