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
  isNativeCapacitorApp,
  isRunningInSandboxedIframe,
  optimizeEmbedUrl,
  optimizePosterUrl,
  resolveMediaUrl,
  rewriteDeadEmbedUrl,
} from '../utils/appRuntime.ts';
import { isLiveStreamItem, sanitizeDisplayTitle } from '../utils/brandSanitizer.ts';
import { OpenFrameEmblem, OpenFramePlayButton } from './OpenFrameLogo.tsx';
import { AlrLiveMatchPlayer } from './AlrLiveMatchPlayer.tsx';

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
  onFrameMount?: (el: HTMLIFrameElement | null) => void;
  volumePercent?: number;
  muted?: boolean;
  sportsSelectedStreamIndex?: number | null;
  sportsQualityMode?: string;
  sportsAudioLang?: 'auto' | 'hi' | 'en';
  onSportsStreamsUpdate?: (streams: Array<{ index: number; title: string }>, activeIndex: number) => void;
  onSportsQualitiesUpdate?: (heights: number[]) => void;
}

function isYoutubeUrl(rawUrl: string): boolean {
  return /(?:youtube\.com|youtube-nocookie\.com|youtu\.be)/i.test(rawUrl);
}

function isTrustedOpenVideoEmbed(rawUrl: string): boolean {
  const clean = (rawUrl || '').trim();
  if (/^\/api\/sports\/embed\b/i.test(clean) || /\/api\/sports\/embed\b/i.test(clean)) {
    return true;
  }
  try {
    const parsed = new URL(clean, typeof window !== 'undefined' ? window.location.origin : 'https://localhost');
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    if (
      host === 'dailymotion.com' ||
      host === 'geo.dailymotion.com' ||
      host === 'player.vimeo.com' ||
      host === 'archive.org' ||
      host === 'odysee.com'
    ) {
      return true;
    }
    if (/\/videos\/embed\//i.test(parsed.pathname)) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function isInvalidOrSelfEmbedUrl(rawUrl: string): boolean {
  const clean = (rawUrl || '').trim();
  if (!clean || clean === '/' || clean.startsWith('?') || clean.startsWith('#')) return true;
  if (clean.startsWith('/api/sports/embed')) return false;
  if (typeof window !== 'undefined') {
    try {
      const parsed = new URL(clean, window.location.origin);
      const isSameOrigin = parsed.origin === window.location.origin;
      if (isSameOrigin && !parsed.pathname.startsWith('/api/sports/embed')) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

function prepareEmbedUrl(rawUrl: string, autoplay: boolean, muted: boolean): string {
  const lower = (rawUrl || '').toLowerCase();
  const isDailymotion = lower.includes('dailymotion.com');
  const isVimeo = lower.includes('vimeo.com');
  const isArchive = lower.includes('archive.org');
  const isVidLink = lower.includes('vidlink.pro');
  const isVidSrc = /vidsrc\.|hnembed\.cc|autoembed\.me|2embed\./i.test(lower);
  const isPeerTube = /\/videos\/embed\//i.test(lower);
  try {
    const parsed = new URL(rawUrl);
    if (autoplay) {
      if (isVidLink) {
        parsed.searchParams.set('autoplay', 'true');
      } else {
        parsed.searchParams.set('autoplay', '1');
      }
      if (isDailymotion || isVimeo || isArchive || isPeerTube || isVidSrc) {
        parsed.searchParams.set('playsinline', '1');
      }
      if (isPeerTube) {
        parsed.searchParams.set('autoplay', '1');
        parsed.searchParams.set('peertubeLink', '0');
      }
      if (isDailymotion) {
        parsed.searchParams.set('queue-enable', 'false');
        parsed.searchParams.set('ui-start-screen-info', 'false');
        parsed.searchParams.set('mute', muted ? '1' : '0');
      } else if (isVimeo || isPeerTube) {
        parsed.searchParams.set('muted', muted ? '1' : '0');
      }
    } else if (isDailymotion) {
      parsed.searchParams.set('mute', muted ? '1' : '0');
    }
    return parsed.toString();
  } catch {
    if (!autoplay) return rawUrl;
    const sep = rawUrl.includes('?') ? '&' : '?';
    if (isDailymotion) {
      return `${rawUrl}${sep}autoplay=1&playsinline=1&mute=${muted ? '1' : '0'}`;
    }
    return `${rawUrl}${sep}autoplay=${isVidLink ? 'true' : '1'}`;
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
  onFrameMount,
  volumePercent = 100,
  muted = false,
  sportsSelectedStreamIndex = null,
  sportsQualityMode = 'auto',
  sportsAudioLang = 'auto',
  onSportsStreamsUpdate,
  onSportsQualitiesUpdate,
}: CleanCinemaFrameProps) {
  const [shieldActive, setShieldActive] = useState(true);
  const [tvCornerCrop, setTvCornerCrop] = useState(false);
  const [frameErrored, setFrameErrored] = useState(false);
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [hasStarted, setHasStarted] = useState(autoStart);
  const [posterFailed, setPosterFailed] = useState(false);
  const [sportsSrcDoc, setSportsSrcDoc] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const blockedNotifiedRef = useRef(false);
  const loadWatchdogRef = useRef<number | null>(null);
  const onAutoBlockedRef = useRef(onAutoBlocked);
  useEffect(() => {
    onAutoBlockedRef.current = onAutoBlocked;
  }, [onAutoBlocked]);

  // Listen for cross-origin player "MEDIA_NOT_FOUND" / 404 messages (e.g. vidsrc.sh / hnembed.cc)
  // so unavailable titles auto-skip to the next working mirror instead of showing "Not found".
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (iframeRef.current?.contentWindow && ev.source !== iframeRef.current.contentWindow) return;
      const d = ev.data as { type?: unknown; error?: unknown; code?: unknown } | string | null;
      const msgType = typeof d === 'object' && d && typeof d.type === 'string' ? d.type.toUpperCase() : '';
      const msgErr = typeof d === 'object' && d && typeof d.error === 'string' ? d.error.toLowerCase() : '';
      const isNotFound =
        msgType === 'MEDIA_NOT_FOUND' ||
        msgType === 'VIDEO_NOT_FOUND' ||
        (msgType === 'ERROR' && Number((d as { code?: unknown }).code) === 404) ||
        msgErr === 'not found' ||
        msgErr === 'media not found' ||
        (typeof d === 'string' && /^(?:media_not_found|not found)$/i.test(d.trim()));
      if (!isNotFound) return;
      setFrameErrored(true);
      if (loadWatchdogRef.current !== null) {
        window.clearTimeout(loadWatchdogRef.current);
        loadWatchdogRef.current = null;
      }
      if (!blockedNotifiedRef.current) {
        blockedNotifiedRef.current = true;
        onAutoBlockedRef.current?.(404);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [embedUrl, reloadNonce]);

  const isLegacyYoutube = isYoutubeUrl(embedUrl);
  const isSandboxBlockedFrame = !isLegacyYoutube && isRunningInSandboxedIframe() && isKnownSandboxBlockingEmbed(embedUrl);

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
      // Fast 1.5s reveal guard so embeds show immediately without a stuck spinner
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
  }, [embedUrl, isLegacyYoutube, isSandboxBlockedFrame, reloadNonce]);

  const cleanTitle = sanitizeDisplayTitle(title);
  const isLive = isLiveStreamItem(duration, category);
  const sanitizedEmbedUrl = rewriteDeadEmbedUrl(embedUrl);
  const resolvedEmbedUrl = resolveMediaUrl(sanitizedEmbedUrl);
  const isSelfOrInvalid = !isLegacyYoutube && isInvalidOrSelfEmbedUrl(resolvedEmbedUrl);
  const isCleanSportsEmbed = /^\/api\/sports\/embed\b/i.test(sanitizedEmbedUrl) ||
    /\/api\/sports\/embed\b/i.test(resolvedEmbedUrl);
  const isStrictSandboxedSportsFrame =
    isCleanSportsEmbed ||
    /(?:alrounderlive|allrounderlive|matchdekho)\./i.test(resolvedEmbedUrl);

  // Live sports embeds now render directly via <AlrLiveMatchPlayer /> (no srcDoc ClearKey/fetch errors!).
  useEffect(() => {
    if (!isCleanSportsEmbed) {
      setSportsSrcDoc(null);
    }
  }, [isCleanSportsEmbed]);

  const baseSrc = isSelfOrInvalid ? '' : optimizeEmbedUrl(resolvedEmbedUrl, dataSaver);
  const activeSrc = isSelfOrInvalid ? '' : prepareEmbedUrl(baseSrc, hasStarted, muted);

  const resolvedPoster = optimizePosterUrl(posterUrl, dataSaver);

  const showBlockedRecovery = embedBlocked || frameErrored || isLegacyYoutube || isSandboxBlockedFrame || isSelfOrInvalid;
  const showOpenFramePrePlay = false;
  const showTopChrome = false;

  const frameScaleClass = fillCover
    ? isFullDisplay
      ? 'scale-[1.24] sm:scale-[1.32]'
      : 'scale-[1.22] sm:scale-[1.28]'
    : tvCornerCrop
    ? 'scale-[1.10]'
    : 'scale-100';

  // Render live cricket/football directly with Shaka + hls.js in the main window (zero srcDoc DRM issues, zero popups, low MB!)
  if (isCleanSportsEmbed) {
    return (
      <AlrLiveMatchPlayer
        embedUrl={sanitizedEmbedUrl}
        title={cleanTitle}
        dataSaver={dataSaver}
        isFullDisplay={isFullDisplay}
        onToggleFullDisplay={onToggleFullDisplay}
        selectedStreamIndex={sportsSelectedStreamIndex}
        qualityMode={sportsQualityMode}
        audioLang={sportsAudioLang}
        onStreamsUpdate={onSportsStreamsUpdate}
        onQualitiesUpdate={onSportsQualitiesUpdate}
      />
    );
  }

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
                Finding verified mirror for the same movie — switching automatically...
              </p>
            </>
          ) : (
            <>
              {isSandboxBlockedFrame ? <Loader2 className="h-9 w-9 animate-spin text-rose-500" aria-hidden="true" /> : <AlertTriangle className="h-9 w-9 text-amber-400" aria-hidden="true" />}
              <p className="text-sm font-semibold text-white max-w-md">
                {isSandboxBlockedFrame || resolvingMirror
                  ? 'Connecting to CinePulse HD stream...'
                  : 'Connection is slow or this server is busy right now. Tap Retry or Find Verified Backup.'}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {!isLegacyYoutube && !isSandboxBlockedFrame && !isSelfOrInvalid && (
                  <button
                    type="button"
                    onClick={() => {
                      setFrameErrored(false);
                      setFrameLoaded(false);
                      blockedNotifiedRef.current = false;
                      setReloadNonce((n) => n + 1);
                    }}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-white/20 bg-zinc-900 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-800 transition-colors"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Retry</span>
                  </button>
                )}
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
                    <span>Find Verified Backup</span>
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
      ) : isCleanSportsEmbed && !sportsSrcDoc ? (
        <div className="h-full w-full bg-black" />
      ) : (
        <div className="relative h-full w-full">
          {!frameLoaded && (
            <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 bg-zinc-950">
              {resolvedPoster && !posterFailed && (
                <img
                  src={resolvedPoster}
                  alt=""
                  aria-hidden="true"
                  referrerPolicy="no-referrer"
                  onError={() => setPosterFailed(true)}
                  className="absolute inset-0 h-full w-full object-cover opacity-25 blur-[2px]"
                />
              )}
              <div className="relative z-10 flex flex-col items-center gap-2 rounded-2xl bg-black/70 px-4 py-3 backdrop-blur-sm border border-white/10">
                <Loader2 className="h-7 w-7 animate-spin text-rose-500" aria-hidden="true" />
                <span className="text-xs font-medium text-zinc-200">Loading stream...</span>
              </div>
            </div>
          )}
          <iframe
            ref={(el) => {
              iframeRef.current = el;
              onFrameMount?.(el);
            }}
            key={`${embedUrl}-${isCleanSportsEmbed ? 'srcdoc' : 'src'}-${dataSaver ? 'low' : 'hd'}-${muted ? 'm' : 'u'}-${reloadNonce}`}
            src={isCleanSportsEmbed ? undefined : activeSrc}
            srcDoc={isCleanSportsEmbed ? sportsSrcDoc ?? undefined : undefined}
            title={cleanTitle}
            loading="eager"
            // @ts-expect-error fetchpriority is supported in Chromium/WebView
            fetchpriority="high"
            onLoad={() => {
              // Anti-self-embed & 404 "Not found" guard: auto-switch to the next backup server immediately
              try {
                const doc = iframeRef.current?.contentDocument;
                if (doc) {
                  const bodyText = (doc.body?.innerText || '').trim();
                  const isSelfEmbed = Boolean(doc.getElementById('root') || /\b(cinepulse|openframe)\b/i.test(doc.title || ''));
                  const isNotFoundPage =
                    bodyText.length > 0 &&
                    bodyText.length < 180 &&
                    /^(?:not found|404\b|error\s*404|video\s*(?:not\s*found|unavailable)|page\s*not\s*found|no\s*sources?\s*found)/i.test(
                      bodyText
                    );
                  if (isSelfEmbed || isNotFoundPage) {
                    setFrameErrored(true);
                    if (!blockedNotifiedRef.current) {
                      blockedNotifiedRef.current = true;
                      onAutoBlockedRef.current?.(isNotFoundPage ? 404 : undefined);
                    }
                    return;
                  }
                }
              } catch {
                // Cross-origin frame — safe (not self-embedded)
              }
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
            className={`h-full w-full border-0 transform-gpu transition-opacity duration-200 ${
              frameLoaded ? 'opacity-100' : 'opacity-0'
            } ${fillCover || tvCornerCrop ? 'transition-transform duration-200 ' : ''}${frameScaleClass}`}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen; web-share"
            sandbox={
              isNativeCapacitorApp() || isKnownSandboxBlockingEmbed(resolvedEmbedUrl)
                ? undefined
                : 'allow-scripts allow-same-origin allow-forms allow-presentation'
            }
            referrerPolicy={isStrictSandboxedSportsFrame ? 'no-referrer' : 'strict-origin-when-cross-origin'}
            allowFullScreen
          />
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

      {/* Full Display compact Exit/Controls only when user taps in full screen */}
      {!systemPipActive && isFullDisplay && (
        <>
          {onRevealControls && !controlsVisible && (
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
    </div>
  );
}
