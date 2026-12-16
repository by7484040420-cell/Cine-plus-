import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Crop,
  Expand,
  ExternalLink,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import {
  closeNativeYoutubePlayer,
  hasNativeYoutubeEngine,
  launchNativeYoutubeApp,
  openNativeYoutubeBackup,
  openNativeYoutubePlayer,
  optimizeEmbedUrl,
  optimizePosterUrl,
  updateNativeYoutubeBounds,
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

function extractYoutubeId(rawUrl: string): string {
  const m = rawUrl.match(
    /(?:(?:www\.|m\.)?youtube\.com|youtube-nocookie\.com|youtu\.be)\/(?:embed\/|watch\?v=|shorts\/|live\/)?([a-zA-Z0-9_-]{11})/i
  );
  return m?.[1] ?? '';
}

function prepareEmbedUrl(rawUrl: string, autoplay: boolean, isYouTube: boolean): string {
  try {
    const parsed = new URL(rawUrl);
    if (isYouTube) {
      parsed.searchParams.set('enablejsapi', '1');
      parsed.searchParams.set('widgetid', '1');
      if (typeof window !== 'undefined' && window.location?.origin?.startsWith('http')) {
        parsed.searchParams.set('origin', window.location.origin);
      }
    }
    if (autoplay) {
      parsed.searchParams.set('autoplay', '1');
      parsed.searchParams.set('playsinline', '1');
    }
    return parsed.toString();
  } catch {
    const sep = rawUrl.includes('?') ? '&' : '?';
    return `${rawUrl}${sep}${autoplay ? 'autoplay=1&playsinline=1&' : ''}${
      isYouTube ? 'enablejsapi=1&widgetid=1' : ''
    }`;
  }
}

interface YTGlobal {
  Player?: new (
    el: HTMLIFrameElement,
    opts: { events?: { onError?: (ev: { data?: number }) => void } }
  ) => { destroy?: () => void };
}

let ytApiPromise: Promise<YTGlobal | null> | null = null;
function loadYoutubeIframeApi(): Promise<YTGlobal | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  const win = window as unknown as { YT?: YTGlobal; onYouTubeIframeAPIReady?: () => void };
  if (win.YT?.Player) return Promise.resolve(win.YT);
  if (!ytApiPromise) {
    ytApiPromise = new Promise((resolve) => {
      const prevReady = win.onYouTubeIframeAPIReady;
      const timer = window.setTimeout(() => resolve(win.YT ?? null), 4500);
      win.onYouTubeIframeAPIReady = () => {
        window.clearTimeout(timer);
        prevReady?.();
        resolve(win.YT ?? null);
      };
      if (!document.querySelector('script[src*="youtube.com/iframe_api"]')) {
        const s = document.createElement('script');
        s.src = 'https://www.youtube.com/iframe_api';
        s.async = true;
        s.onerror = () => {
          window.clearTimeout(timer);
          resolve(null);
        };
        document.head.appendChild(s);
      }
    });
  }
  return ytApiPromise;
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
  const [hasStarted, setHasStarted] = useState(autoStart);
  const [posterFailed, setPosterFailed] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const nativeHostRef = useRef<HTMLDivElement | null>(null);
  const blockedNotifiedRef = useRef(false);
  const onAutoBlockedRef = useRef(onAutoBlocked);
  useEffect(() => {
    onAutoBlockedRef.current = onAutoBlocked;
  }, [onAutoBlocked]);

  const ytId = extractYoutubeId(embedUrl);
  const isYouTubeEmbed =
    Boolean(ytId) || embedUrl.includes('youtube-nocookie.com') || embedUrl.includes('youtube.com');
  const useNativeYoutube =
    !disableNativeOverlay && isYouTubeEmbed && Boolean(ytId) && hasNativeYoutubeEngine();

  useEffect(() => {
    setFrameErrored(false);
    setPosterFailed(false);
    blockedNotifiedRef.current = false;
    setHasStarted(autoStart || !isYouTubeEmbed);
  }, [embedUrl, autoStart, isYouTubeEmbed]);

  // Inside Android APK: run real top-level m.youtube.com native WebView (ZERO iframe) inside stage bounds
  useEffect(() => {
    if (!useNativeYoutube || !hasStarted || embedBlocked || frameErrored) {
      closeNativeYoutubePlayer();
      return;
    }

    const host = nativeHostRef.current;
    if (!host || !ytId) return;

    const syncBounds = (initialOpen: boolean) => {
      const rect = host.getBoundingClientRect();
      const visible =
        !hideNativeOverlay &&
        rect.width > 20 &&
        rect.height > 20 &&
        rect.bottom > 0 &&
        rect.top < (window.innerHeight || 9999);
      if (initialOpen && visible) {
        openNativeYoutubePlayer({
          videoId: ytId,
          rect,
          isFullDisplay,
          fillCover,
        });
      } else {
        updateNativeYoutubeBounds({
          rect,
          visible,
          isFullDisplay,
          fillCover,
        });
      }
    };

    syncBounds(true);
    const rafId = window.requestAnimationFrame(() => syncBounds(false));
    const timerId = window.setTimeout(() => syncBounds(false), 180);

    const onViewportChange = () => syncBounds(false);
    window.addEventListener('scroll', onViewportChange, { passive: true, capture: true });
    window.addEventListener('resize', onViewportChange);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => syncBounds(false));
      ro.observe(host);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
      window.removeEventListener('scroll', onViewportChange, { capture: true });
      window.removeEventListener('resize', onViewportChange);
      ro?.disconnect();
    };
  }, [useNativeYoutube, hasStarted, ytId, embedBlocked, frameErrored, hideNativeOverlay, isFullDisplay, fillCover]);

  useEffect(() => {
    if (!useNativeYoutube || !hasStarted || embedBlocked || frameErrored) return;
    const win = window as unknown as {
      __openframeNativeYtError?: (failedId: string, reason: string) => void;
    };
    win.__openframeNativeYtError = (failedId: string) => {
      if (failedId && ytId && failedId !== ytId) return;
      setFrameErrored(true);
      if (!blockedNotifiedRef.current) {
        blockedNotifiedRef.current = true;
        onAutoBlockedRef.current?.(150);
      }
    };
    return () => {
      delete win.__openframeNativeYtError;
    };
  }, [useNativeYoutube, hasStarted, ytId, embedBlocked, frameErrored]);

  useEffect(() => {
    return () => {
      if (useNativeYoutube) {
        closeNativeYoutubePlayer();
      }
    };
  }, [useNativeYoutube, ytId]);

  useEffect(() => {
    if (!isYouTubeEmbed || !hasStarted || useNativeYoutube) return;
    let cancelled = false;
    let ytPlayerInstance: { destroy?: () => void } | null = null;

    const triggerBlock = (code?: number) => {
      if (cancelled) return;
      setFrameErrored(true);
      if (!blockedNotifiedRef.current) {
        blockedNotifiedRef.current = true;
        onAutoBlockedRef.current?.(code);
      }
    };

    const onMessage = (event: MessageEvent) => {
      if (
        typeof event.origin === 'string' &&
        !event.origin.includes('youtube') &&
        event.source !== iframeRef.current?.contentWindow
      ) {
        return;
      }
      if (typeof event.data !== 'string' || !event.data.startsWith('{')) return;
      try {
        const payload = JSON.parse(event.data) as {
          event?: string;
          info?: {
            errorCode?: number;
            videoData?: { errorCode?: string | number };
          } | number;
        };
        if (payload.event === 'onError') {
          const code = typeof payload.info === 'number' ? payload.info : undefined;
          triggerBlock(code);
        } else if (
          payload.event === 'infoDelivery' &&
          payload.info &&
          typeof payload.info === 'object' &&
          (payload.info.errorCode || payload.info.videoData?.errorCode)
        ) {
          const rawCode = Number(payload.info.errorCode ?? payload.info.videoData?.errorCode);
          triggerBlock(Number.isFinite(rawCode) ? rawCode : 150);
        }
      } catch {
        // Ignore non-JSON iframe messages
      }
    };
    window.addEventListener('message', onMessage);

    void loadYoutubeIframeApi().then((YT) => {
      if (cancelled || !YT?.Player || !iframeRef.current) return;
      try {
        ytPlayerInstance = new YT.Player(iframeRef.current, {
          events: {
            onError: (ev) => {
              const code = typeof ev?.data === 'number' ? ev.data : 150;
              triggerBlock(code);
            },
          },
        });
      } catch {
        // PostMessage listener remains active as fallback
      }
    });

    return () => {
      cancelled = true;
      window.removeEventListener('message', onMessage);
      try {
        ytPlayerInstance?.destroy?.();
      } catch {
        // Ignore player cleanup error
      }
    };
  }, [isYouTubeEmbed, hasStarted, useNativeYoutube]);

  useEffect(() => {
    if (!isYouTubeEmbed || !hasStarted) return;
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const vol = Math.max(0, Math.min(100, Math.round(muted ? 0 : volumePercent)));
    try {
      win.postMessage(
        JSON.stringify({ event: 'command', func: muted || vol === 0 ? 'mute' : 'unMute', args: [] }),
        '*'
      );
      win.postMessage(
        JSON.stringify({ event: 'command', func: 'setVolume', args: [vol] }),
        '*'
      );
    } catch {
      // Ignore cross-origin postMessage failures
    }
  }, [isYouTubeEmbed, hasStarted, volumePercent, muted, embedUrl]);

  const cleanTitle = sanitizeDisplayTitle(title);
  const isLive = isLiveStreamItem(duration, category);
  const baseSrc = optimizeEmbedUrl(embedUrl, dataSaver);
  const activeSrc = prepareEmbedUrl(baseSrc, hasStarted, isYouTubeEmbed);

  const resolvedPoster = optimizePosterUrl(
    posterUrl || (ytId ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg` : undefined),
    dataSaver
  );

  const showBlockedRecovery = embedBlocked || frameErrored;
  const showOpenFramePrePlay = isYouTubeEmbed && !hasStarted && !showBlockedRecovery;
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
                Primary iframe blocked — switching to Direct / Backup stream...
              </p>
            </>
          ) : (
            <>
              <AlertTriangle className="h-9 w-9 text-amber-400" aria-hidden="true" />
              <p className="text-sm font-semibold text-white max-w-md">
                This embed is restricted by the host. Switch to a backup mirror or direct stream.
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
                    <span>Auto-Load Working Mirror</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openNativeYoutubeBackup(ytId || cleanTitle)}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-950/50 px-4 py-2 text-xs font-semibold text-rose-100 hover:bg-rose-600 transition-colors"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Full YouTube (In-App)</span>
                </button>
                {hasNativeYoutubeEngine() && (
                  <button
                    type="button"
                    onClick={() => launchNativeYoutubeApp(ytId || cleanTitle)}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-semibold text-zinc-100 hover:bg-zinc-800 transition-colors"
                  >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>YouTube App</span>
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
      ) : useNativeYoutube ? (
        <div
          ref={nativeHostRef}
          className="flex h-full w-full items-center justify-center bg-black text-xs text-zinc-400"
        >
          <div className="flex flex-col items-center gap-2">
            <Loader2 className="h-7 w-7 animate-spin text-rose-500" aria-hidden="true" />
            <span>Starting Full YouTube Engine (No Iframe)...</span>
          </div>
        </div>
      ) : (
        <iframe
          ref={iframeRef}
          key={`${embedUrl}-${dataSaver ? 'low' : 'hd'}-${hasStarted ? 'play' : 'idle'}`}
          src={activeSrc}
          title={cleanTitle}
          onLoad={() => {
            if (!isYouTubeEmbed || !iframeRef.current?.contentWindow) return;
            const ping = () => {
              try {
                iframeRef.current?.contentWindow?.postMessage(
                  JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }),
                  '*'
                );
                iframeRef.current?.contentWindow?.postMessage(
                  JSON.stringify({ event: 'listening', id: 'openframe' }),
                  '*'
                );
              } catch {
                // Ignore cross-origin post error
              }
            };
            ping();
            window.setTimeout(ping, 400);
            window.setTimeout(ping, 1200);
          }}
          onError={() => {
            setFrameErrored(true);
            if (!blockedNotifiedRef.current) {
              blockedNotifiedRef.current = true;
              onAutoBlocked?.();
            }
          }}
          className={`h-full w-full border-0 transform-gpu ${
            fillCover || tvCornerCrop ? 'transition-transform duration-200 ' : ''
          }${frameScaleClass}`}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen; web-share"
          referrerPolicy="strict-origin-when-cross-origin"
          allowFullScreen
        />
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

      {/* Bottom-right player watermark & external-click shield */}
      {!systemPipActive && shieldActive && isYouTubeEmbed && hasStarted && !showBlockedRecovery && (
        <div
          aria-hidden="true"
          className={`pointer-events-auto absolute z-10 flex items-center justify-center gap-1.5 rounded-md bg-zinc-950/95 border border-white/15 shadow-lg ${
            compact || isFullDisplay
              ? 'bottom-[2px] right-[38px] h-[32px] w-[100px]'
              : 'bottom-[2px] right-[44px] h-[38px] w-[118px]'
          }`}
        >
          <OpenFrameEmblem className="h-3.5 w-3.5 shrink-0" />
          <span className="font-display text-[9px] font-bold tracking-[0.14em] text-zinc-200">
            OPENFRAME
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
