import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Crop,
  Expand,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import {
  closeNativeYoutubePlayer,
  isKnownSandboxBlockingEmbed,
  isRunningInSandboxedIframe,
  optimizeEmbedUrl,
  optimizePosterUrl,
  resolveMediaUrl,
  rewriteDeadEmbedUrl,
} from '../utils/appRuntime.ts';
import { isLiveStreamItem, sanitizeDisplayTitle } from '../utils/brandSanitizer.ts';
import { OpenFrameEmblem, OpenFramePlayButton } from './OpenFrameLogo.tsx';

interface CleanCinemaFrameProps {
  embedUrl: string;
  title: string;
  category?: string;
  duration?: string;
  posterUrl?: string;
  dataSaver?: boolean;
  compact?: boolean;
  autoStart?: boolean;
  embedBlocked?: boolean;
  resolvingMirror?: boolean;
  isFullDisplay?: boolean;
  controlsVisible?: boolean;
  fillCover?: boolean;
  hideNativeOverlay?: boolean;
  disableNativeOverlay?: boolean;
  systemPipActive?: boolean;
  onRevealControls?: () => void;
  onToggleFullDisplay?: () => void;
  onToggleFillCover?: () => void;
  onSwitchMirror?: () => void;
  onAutoBlocked?: (errorCode?: number) => void;
  volumePercent?: number;
  muted?: boolean;
}

function isYoutubeUrl(rawUrl: string): boolean {
  return /(?:youtube\.com|youtube-nocookie\.com|youtu\.be)/i.test(rawUrl);
}

function prepareEmbedUrl(rawUrl: string, autoplay: boolean, muted: boolean): string {
  try {
    const parsed = new URL(rawUrl);
    if (autoplay) {
      parsed.searchParams.set('autoplay', '1');
      parsed.searchParams.set('playsinline', '1');
    }
    parsed.searchParams.set('mute', muted ? '1' : '0');
    parsed.searchParams.set('muted', muted ? '1' : '0');
    return parsed.toString();
  } catch {
    const sep = rawUrl.includes('?') ? '&' : '?';
    const soundQs = `mute=${muted ? '1' : '0'}&muted=${muted ? '1' : '0'}`;
    return `${rawUrl}${sep}${autoplay ? `autoplay=1&playsinline=1&${soundQs}` : soundQs}`;
  }
}

export function CleanCinemaFrame({
  embedUrl,
  title,
  category = '',
  duration = '',
  posterUrl,
  dataSaver = false,
  compact = false,
  autoStart = false,
  embedBlocked = false,
  resolvingMirror = false,
  isFullDisplay = false,
  controlsVisible = true,
  fillCover = false,
  hideNativeOverlay = false,
  disableNativeOverlay = false,
  systemPipActive = false,
  onRevealControls,
  onToggleFullDisplay,
  onToggleFillCover,
  onSwitchMirror,
  onAutoBlocked,
  volumePercent = 100,
  muted = false,
}: CleanCinemaFrameProps) {
  const [shieldActive, setShieldActive] = useState(true);
  const [tvCornerCrop, setTvCornerCrop] = useState(false);
  const [frameErrored, setFrameErrored] = useState(false);
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [hasStarted, setHasStarted] = useState(autoStart);
  const [posterFailed, setPosterFailed] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const blockedNotifiedRef = useRef(false);
  const loadWatchdogRef = useRef<number | null>(null);
  const onAutoBlockedRef = useRef(onAutoBlocked);
  useEffect(() => {
    onAutoBlockedRef.current = onAutoBlocked;
  }, [onAutoBlocked]);

  const isLegacyYoutube = isYoutubeUrl(embedUrl);
  const isSandboxBlockedFrame =
    !isLegacyYoutube &&
    isRunningInSandboxedIframe() &&
    isKnownSandboxBlockingEmbed(embedUrl);

  useEffect(() => {
    closeNativeYoutubePlayer();
    setPosterFailed(false);
    setFrameLoaded(false);
    blockedNotifiedRef.current = false;
    if (loadWatchdogRef.current !== null) {
      window.clearTimeout(loadWatchdogRef.current);
      loadWatchdogRef.current = null;
    }
    if (isLegacyYoutube || isSandboxBlockedFrame) {
      setFrameErrored(true);
      setHasStarted(false);
      if (!blockedNotifiedRef.current) {
        blockedNotifiedRef.current = true;
        onAutoBlockedRef.current?.();
      }
    } else {
      setFrameErrored(false);
      setHasStarted(true);
      // Never block or falsely reload working embeds whose subresources/ads delay iframe onLoad.
      // Auto-dismiss the loading indicator promptly so the player is immediately visible and interactive.
      loadWatchdogRef.current = window.setTimeout(() => {
        setFrameLoaded(true);
        loadWatchdogRef.current = null;
      }, 1500);
    }
    return () => {
      if (loadWatchdogRef.current !== null) {
        window.clearTimeout(loadWatchdogRef.current);
        loadWatchdogRef.current = null;
      }
    };
  }, [embedUrl, isLegacyYoutube, isSandboxBlockedFrame]);

  const cleanTitle = sanitizeDisplayTitle(title);
  const isLive = isLiveStreamItem(duration, category);
  const sanitizedEmbedUrl = rewriteDeadEmbedUrl(embedUrl);
  const resolvedEmbedUrl = resolveMediaUrl(sanitizedEmbedUrl);
  const isStrictSandboxedSportsFrame =
    /\/api\/sports\/embed\b/i.test(resolvedEmbedUrl) ||
    /(?:alrounderlive|allrounderlive|matchdekho)\./i.test(resolvedEmbedUrl);
  const baseSrc = optimizeEmbedUrl(resolvedEmbedUrl, dataSaver);
  const activeSrc = prepareEmbedUrl(baseSrc, hasStarted, muted);

  const resolvedPoster = optimizePosterUrl(posterUrl, dataSaver);

  const showBlockedRecovery = embedBlocked || frameErrored || isLegacyYoutube || isSandboxBlockedFrame;
  const showOpenFramePrePlay = false;
  const showTopChrome = !systemPipActive && shieldActive && (!isFullDisplay || controlsVisible);

  const frameScaleClass = fillCover
    ? isFullDisplay
      ? 'scale-[1.24] sm:scale-[1.32]'
      : 'scale-[1.22] sm:scale-[1.28]'
    : tvCornerCrop
    ? 'scale-[1.10]'
    : 'scale-100';

  return (
    <div
      className="relative h-full w-full overflow-hidden bg-black select-none"
      onPointerDown={() => {
        if (isFullDisplay && onRevealControls) onRevealControls();
      }}
    >
      {showBlockedRecovery ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-zinc-950 p-6 text-center">
          {resolvingMirror ? (
            <>
              <Loader2 className="h-9 w-9 animate-spin text-rose-500" aria-hidden="true" />
              <p className="text-sm font-semibold text-white">
                Finding working mirror for same movie — switching automatically...
              </p>
            </>
          ) : (
            <>
              <AlertTriangle className="h-9 w-9 text-amber-400" aria-hidden="true" />
              <p className="text-sm font-semibold text-white max-w-md">
                This stream is unavailable on this host. Tap below to auto-fetch a working mirror for the same title.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {onSwitchMirror && (
                  <button
                    type="button"
                    onClick={() => {
                      setFrameErrored(false);
                      onSwitchMirror();
                    }}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 transition-colors"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Auto-Fix Same Movie</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      ) : showOpenFramePrePlay ? (
        <button
          type="button"
          onClick={() => setHasStarted(true)}
          aria-label={`Play ${cleanTitle} in OpenFrame`}
          className="group/play relative flex h-full w-full items-center justify-center overflow-hidden bg-zinc-950 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
        >
          {resolvedPoster && !posterFailed ? (
            <img
              src={resolvedPoster}
              alt={cleanTitle}
              referrerPolicy="no-referrer"
              onError={() => setPosterFailed(true)}
              className="absolute inset-0 h-full w-full object-cover transition-transform duration-500 group-hover/play:scale-105"
            />
          ) : (
            <div className="absolute inset-0 bg-gradient-to-br from-rose-950/60 via-zinc-900 to-black" />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/45 to-black/70" />
          <div className="relative z-10">
            <OpenFramePlayButton title={cleanTitle} compact={compact} isLive={isLive} />
          </div>
        </button>
      ) : (
        <div className="relative h-full w-full">
          <iframe
            ref={iframeRef}
            key={`${embedUrl}-${dataSaver ? 'low' : 'hd'}-${muted ? 'm' : 'u'}`}
            src={activeSrc}
            title={cleanTitle}
            loading="eager"
            // @ts-expect-error fetchpriority is supported in Chromium/WebView
            fetchpriority="high"
            onLoad={() => {
              setFrameLoaded(true);
              if (loadWatchdogRef.current !== null) {
                window.clearTimeout(loadWatchdogRef.current);
                loadWatchdogRef.current = null;
              }
            }}
            onError={() => {
              setFrameErrored(true);
              if (loadWatchdogRef.current !== null) {
                window.clearTimeout(loadWatchdogRef.current);
                loadWatchdogRef.current = null;
              }
              if (!blockedNotifiedRef.current) {
                blockedNotifiedRef.current = true;
                onAutoBlocked?.();
              }
            }}
            className={`h-full w-full border-0 transform-gpu ${
              fillCover || tvCornerCrop ? 'transition-transform duration-200 ' : ''
            }${frameScaleClass}`}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen; web-share"
            sandbox={
              isStrictSandboxedSportsFrame
                ? 'allow-scripts allow-same-origin allow-forms allow-presentation'
                : undefined
            }
            referrerPolicy={isStrictSandboxedSportsFrame ? 'no-referrer' : 'strict-origin-when-cross-origin'}
            allowFullScreen
          />
          {!frameLoaded && !showBlockedRecovery && (
            <div className="pointer-events-none absolute inset-x-0 top-14 z-10 flex justify-center">
              <div className="flex items-center gap-2 rounded-full border border-white/15 bg-black/75 px-3 py-1.5 text-[11px] font-medium text-zinc-100">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-rose-500" aria-hidden="true" />
                <span>Starting stream ({Math.round(volumePercent)}% Audio)...</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Top Channel & Uploader Title Shield (Auto-hides cleanly in Full Display after 3.4s) */}
      {showTopChrome && (
        <div
          className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 bg-gradient-to-b from-black/95 via-black/75 to-transparent px-3.5 transition-opacity duration-200 ${
            compact ? 'h-11 pt-0.5' : 'h-13 sm:h-14 pt-1'
          }`}
        >
          <div className="pointer-events-auto flex min-w-0 items-center gap-2">
            {isFullDisplay && onToggleFullDisplay ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleFullDisplay();
                }}
                aria-label="Back from full display"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/25 bg-black/75 text-white hover:bg-rose-600 transition-colors shrink-0"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : (
              <OpenFrameEmblem className="h-4 w-4 shrink-0" />
            )}
            {isLive && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-rose-400 whitespace-nowrap shrink-0">
                <span className="h-2 w-2 rounded-full bg-rose-500" aria-hidden="true" />
                <span>LIVE</span>
              </span>
            )}
            <p className="truncate text-xs sm:text-sm font-semibold text-zinc-100 drop-shadow">
              {cleanTitle}
            </p>
          </div>

          {!compact && (
            <div className="pointer-events-auto flex items-center gap-1.5 shrink-0">
              {onSwitchMirror && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRevealControls?.();
                    onSwitchMirror();
                  }}
                  disabled={resolvingMirror}
                  title="Switch to Direct Link or Backup Mirror if video stalls"
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/15 bg-black/75 px-2.5 py-1 text-[11px] font-medium text-amber-300 hover:text-white transition-colors whitespace-nowrap disabled:opacity-50"
                >
                  {resolvingMirror ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span className="hidden sm:inline">Backup</span>
                </button>
              )}

              {onToggleFillCover && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRevealControls?.();
                    onToggleFillCover();
                  }}
                  title="Stretch video edge-to-edge to remove black bars"
                  className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                    fillCover
                      ? 'border-rose-500/60 bg-rose-600/85 text-white'
                      : 'border-white/15 bg-black/75 text-zinc-200 hover:text-white'
                  }`}
                >
                  <Expand className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">{fillCover ? 'Fill ON' : 'Fill'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRevealControls?.();
                  setTvCornerCrop((v) => !v);
                }}
                title="Crop corner TV watermarks"
                className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  tvCornerCrop
                    ? 'border-rose-500/60 bg-rose-600/85 text-white'
                    : 'border-white/15 bg-black/75 text-zinc-300 hover:text-white'
                }`}
              >
                <Crop className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden md:inline">{tvCornerCrop ? 'Crop ON' : 'Crop'}</span>
              </button>

              {onToggleFullDisplay && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleFullDisplay();
                  }}
                  title={isFullDisplay ? 'Exit Full Display' : 'Open Edge-to-Edge Full Display'}
                  className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    isFullDisplay
                      ? 'border-rose-500 bg-rose-600 text-white'
                      : 'border-rose-500/50 bg-rose-950/85 text-rose-100 hover:bg-rose-600 hover:text-white'
                  }`}
                >
                  {isFullDisplay ? (
                    <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{isFullDisplay ? 'Exit Full' : 'Full Display'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShieldActive(false);
                }}
                title="Hide top overlay shield"
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/15 bg-black/75 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:text-white transition-colors whitespace-nowrap"
              >
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Top tap strip + Corner Controls & Exit pill when HUD auto-hides in Full Display (works over iframes!) */}
      {!systemPipActive && isFullDisplay && !controlsVisible && (
        <>
          {onRevealControls && (
            <div
              onClick={(e) => {
                e.stopPropagation();
                onRevealControls();
              }}
              aria-hidden="true"
              className="absolute inset-x-0 top-0 h-11 z-20"
            />
          )}
          <div className="absolute right-2.5 top-2.5 z-30 flex items-center gap-1.5">
            {onRevealControls && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onRevealControls();
                }}
                aria-label="Show player controls"
                title="Tap to show Full Display controls"
                className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-white/20 bg-black/80 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-black/95 transition-opacity"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Controls</span>
              </button>
            )}
            {onToggleFullDisplay && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleFullDisplay();
                }}
                aria-label="Exit Full Display"
                className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-rose-500/60 bg-rose-600/95 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500"
              >
                <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Exit</span>
              </button>
            )}
          </div>
        </>
      )}

      {/* Bottom-right subtle corner badge */}
      {!systemPipActive && shieldActive && hasStarted && !showBlockedRecovery && (
        <div
          aria-hidden="true"
          className={`pointer-events-auto absolute z-10 flex items-center justify-center gap-1.5 rounded-md bg-zinc-950/90 border border-white/10 shadow-lg ${
            compact || isFullDisplay
              ? 'bottom-[2px] right-[38px] h-[28px] w-[94px]'
              : 'bottom-[2px] right-[44px] h-[32px] w-[108px]'
          }`}
        >
          <OpenFrameEmblem className="h-3.5 w-3.5 shrink-0" />
          <span className="font-display text-[9px] font-bold tracking-[0.14em] text-zinc-200">
            CINEPULSE
          </span>
        </div>
      )}

      {!systemPipActive && !shieldActive && !compact && (!isFullDisplay || controlsVisible) && (
        <div className="absolute right-3 top-3 z-20 flex items-center gap-1.5">
          {onToggleFullDisplay && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleFullDisplay();
              }}
              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-rose-500/50 bg-rose-600/90 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500"
            >
              {isFullDisplay ? (
                <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{isFullDisplay ? 'Exit Full' : 'Full Display'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShieldActive(true)}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/15 bg-black/75 px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:text-white"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
            <span>Overlay</span>
          </button>
        </div>
      )}
    </div>
  );
}
