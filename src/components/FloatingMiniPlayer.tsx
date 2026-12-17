import { useEffect, useMemo, useRef, useState } from 'react';
import {
  GripHorizontal,
  Loader2,
  Maximize2,
  Pause,
  PictureInPicture2,
  Play,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { VideoItem } from '../types/video.ts';
import { sanitizeDisplayTitle } from '../utils/brandSanitizer.ts';
import {
  enterNativeSystemPip,
  isNativeSystemPipSupported,
  resolveMediaUrl,
} from '../utils/appRuntime.ts';
import { derivePrimaryPosterUrl, getRealPosterResolveUrl } from '../utils/posterFallback.ts';
import { isHlsStreamUrl, useHlsVideo } from '../utils/useHlsVideo.ts';
import { CleanCinemaFrame } from './CleanCinemaFrame.tsx';

export interface MiniPlayerSession {
  video: VideoItem;
  serverId?: string;
  seekSec?: number;
}

interface FloatingMiniPlayerProps {
  session: MiniPlayerSession;
  dataSaver: boolean;
  systemPipActive?: boolean;
  onExpand: (resumeSec?: number, serverId?: string) => void;
  onClose: () => void;
}

type SizePreset = 'S' | 'M' | 'L';

const PRESET_WIDTHS: Record<SizePreset, number> = {
  S: 215,
  M: 310,
  L: 420,
};

export function FloatingMiniPlayer({
  session,
  dataSaver,
  systemPipActive = false,
  onExpand,
  onClose,
}: FloatingMiniPlayerProps) {
  const { video, serverId, seekSec } = session;

  const activeServer = useMemo(() => {
    if (serverId) {
      const found = video.servers.find((s) => s.id === serverId);
      if (found) return found;
    }
    return video.servers.find((s) => s.kind === 'video') ?? video.servers[0];
  }, [video.servers, serverId]);

  const [widthPx, setWidthPx] = useState<number>(() => {
    if (typeof window === 'undefined') return 300;
    return window.innerWidth < 520 ? 236 : 310;
  });

  // Docked at top-right side ("side me uper pop me")
  const [pos, setPos] = useState<{ x: number; y: number }>(() => {
    if (typeof window === 'undefined') return { x: 16, y: 68 };
    const startW = window.innerWidth < 520 ? 236 : 310;
    return {
      x: Math.max(10, window.innerWidth - startW - 14),
      y: 66,
    };
  });

  const [muted, setMuted] = useState(false);
  const [paused, setPaused] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [currentSec, setCurrentSec] = useState<number>(seekSec ?? 0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const appliedSeekRef = useRef(false);
  const dragStateRef = useRef<{
    mode: 'move' | 'resize';
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
  } | null>(null);

  useEffect(() => {
    appliedSeekRef.current = false;
    setCurrentSec(seekSec ?? 0);
    setPaused(false);
    setMuted(false);
  }, [video.id, seekSec]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = muted;
    el.volume = muted ? 0 : 1;
  }, [muted, activeServer?.id]);

  // Clamp mini player within viewport on resize
  useEffect(() => {
    const clampToViewport = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      setWidthPx((w) => Math.max(185, Math.min(w, vw - 20)));
      setPos((p) => ({
        x: Math.max(8, Math.min(p.x, vw - Math.min(widthPx, vw - 20) - 8)),
        y: Math.max(8, Math.min(p.y, vh - 160)),
      }));
    };
    window.addEventListener('resize', clampToViewport);
    return () => window.removeEventListener('resize', clampToViewport);
  }, [widthPx]);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const st = dragStateRef.current;
      if (!st) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      if (st.mode === 'move') {
        const nextX = Math.max(8, Math.min(vw - st.origW - 8, st.origX + (e.clientX - st.startX)));
        const nextY = Math.max(8, Math.min(vh - 150, st.origY + (e.clientY - st.startY)));
        setPos({ x: nextX, y: nextY });
      } else {
        // Bottom-left resize handle grows leftwards while anchored at right edge
        const deltaX = st.startX - e.clientX;
        const maxAllowedW = Math.min(560, vw - 16);
        const nextW = Math.max(185, Math.min(maxAllowedW, st.origW + deltaX));
        const rightEdge = st.origX + st.origW;
        const nextX = Math.max(8, rightEdge - nextW);
        setWidthPx(nextW);
        setPos((p) => ({ ...p, x: nextX }));
      }
    };

    const onPointerUp = () => {
      dragStateRef.current = null;
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  const applySizePreset = (preset: SizePreset) => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 768;
    const targetW = Math.min(PRESET_WIDTHS[preset], vw - 16);
    setPos((prev) => {
      const rightEdge = prev.x + widthPx;
      const nextX = Math.max(8, Math.min(vw - targetW - 8, rightEdge - targetW));
      return { ...prev, x: nextX };
    });
    setWidthPx(targetW);
  };

  const triggerOutsideScreenPip = async () => {
    if (enterNativeSystemPip()) return;
    const el = videoRef.current as
      | (HTMLVideoElement & { requestPictureInPicture?: () => Promise<unknown> })
      | null;
    if (el?.requestPictureInPicture) {
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        } else {
          await el.requestPictureInPicture();
        }
      } catch {
        // Browser blocked PiP request
      }
    }
  };

  const isDirectVideo = activeServer?.kind === 'video';
  const directSrc = isDirectVideo && activeServer ? resolveMediaUrl(activeServer.embedUrl) : '';
  const isHls = Boolean(directSrc && isHlsStreamUrl(directSrc));

  useHlsVideo(
    videoRef,
    isDirectVideo ? directSrc : '',
    Boolean(isDirectVideo && isHls),
    undefined,
    { dataSaver }
  );

  const posterSrc = derivePrimaryPosterUrl(video, dataSaver) ?? getRealPosterResolveUrl(video);
  const cleanTitle = sanitizeDisplayTitle(video.title);
  const currentPreset: SizePreset = widthPx < 255 ? 'S' : widthPx < 365 ? 'M' : 'L';
  const canOutsidePip = isNativeSystemPipSupported() || isDirectVideo;

  return (
    <aside
      aria-label={`Floating mini player: ${cleanTitle}`}
      style={
        systemPipActive
          ? undefined
          : {
              left: `${Math.round(pos.x)}px`,
              top: `${Math.round(pos.y)}px`,
              width: `${Math.round(widthPx)}px`,
            }
      }
      className={
        systemPipActive
          ? 'fixed inset-0 z-[999] bg-black flex items-center justify-center overflow-hidden'
          : 'fixed z-[90] overflow-hidden rounded-2xl border border-rose-500/50 bg-zinc-950/95 shadow-[0_22px_60px_rgba(0,0,0,0.9)] backdrop-blur-md'
      }
    >
      {/* Top Drag Handle & Resize Presets (hidden inside OS PiP window so pure video shows) */}
      {!systemPipActive && (
        <div
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest('button')) return;
            dragStateRef.current = {
              mode: 'move',
              startX: e.clientX,
              startY: e.clientY,
              origX: pos.x,
              origY: pos.y,
              origW: widthPx,
            };
          }}
          className="flex items-center justify-between gap-1 border-b border-white/10 bg-zinc-900/95 px-2 py-1.5 cursor-grab active:cursor-grabbing select-none touch-none"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <GripHorizontal className="h-3.5 w-3.5 shrink-0 text-rose-400" aria-hidden="true" />
            <p className="truncate text-[11px] font-semibold text-white">{cleanTitle}</p>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <div className="flex items-center rounded-md border border-zinc-700 bg-zinc-950 p-0.5">
              {(['S', 'M', 'L'] as const).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => applySizePreset(sz)}
                  title={`Resize popup ${sz === 'S' ? 'Small' : sz === 'M' ? 'Medium' : 'Large'}`}
                  className={`px-1.5 py-0.5 text-[10px] font-bold rounded transition-colors ${
                    currentPreset === sz
                      ? 'bg-rose-600 text-white'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  {sz}
                </button>
              ))}
            </div>

            {canOutsidePip && (
              <button
                type="button"
                onClick={() => void triggerOutsideScreenPip()}
                aria-label="Float outside app over phone home screen"
                title="Float over phone home screen (OS PiP)"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-sky-600/80 text-white hover:bg-sky-500 transition-colors"
              >
                <PictureInPicture2 className="h-3 w-3" aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              onClick={() =>
                onExpand(
                  isDirectVideo ? videoRef.current?.currentTime ?? currentSec : undefined,
                  activeServer?.id
                )
              }
              aria-label="Expand back to full player"
              title="Expand full player"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-zinc-800 text-zinc-200 hover:bg-rose-600 hover:text-white transition-colors"
            >
              <Maximize2 className="h-3 w-3" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close mini player"
              title="Close popup player"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-zinc-800 text-zinc-300 hover:bg-rose-600 hover:text-white transition-colors"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Video Stage */}
      <div className={systemPipActive ? 'relative h-full w-full bg-black' : 'relative aspect-video w-full bg-black'}>
        {isDirectVideo && directSrc ? (
          <>
            <video
              ref={videoRef}
              src={isHls ? undefined : directSrc}
              poster={posterSrc}
              preload="auto"
              autoPlay
              playsInline
              muted={muted}
              onLoadedMetadata={() => {
                const el = videoRef.current;
                if (!el) return;
                el.muted = muted;
                el.volume = muted ? 0 : 1;
                if (
                  !appliedSeekRef.current &&
                  typeof seekSec === 'number' &&
                  seekSec > 1 &&
                  Number.isFinite(el.duration) &&
                  seekSec < el.duration - 2
                ) {
                  appliedSeekRef.current = true;
                  el.currentTime = seekSec;
                }
                void el.play().catch(() => {});
              }}
              onTimeUpdate={() => {
                if (videoRef.current) setCurrentSec(videoRef.current.currentTime);
              }}
              onWaiting={() => setBuffering(true)}
              onPlaying={() => {
                setBuffering(false);
                setPaused(false);
                const el = videoRef.current;
                if (el) {
                  el.muted = muted;
                  el.volume = muted ? 0 : 1;
                }
              }}
              onPause={() => setPaused(true)}
              className="h-full w-full object-contain"
            />
            {buffering && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/40">
                <Loader2 className="h-6 w-6 animate-spin text-rose-500" aria-hidden="true" />
              </div>
            )}
          </>
        ) : activeServer ? (
          <CleanCinemaFrame
            embedUrl={activeServer.embedUrl}
            title={cleanTitle}
            category={video.category}
            duration={video.duration}
            posterUrl={posterSrc}
            dataSaver={dataSaver}
            compact
            autoStart
            disableNativeOverlay
            muted={muted}
          />
        ) : null}

        {!systemPipActive && (
          <>
            {/* Bottom-left interactive drag-resize handle ("chhota bada kr le") */}
            <button
              type="button"
              onPointerDown={(e) => {
                e.preventDefault();
                dragStateRef.current = {
                  mode: 'resize',
                  startX: e.clientX,
                  startY: e.clientY,
                  origX: pos.x,
                  origY: pos.y,
                  origW: widthPx,
                };
              }}
              aria-label="Drag to resize mini player"
              title="Drag corner to make popup smaller or larger"
              className="absolute bottom-1 left-1 z-30 inline-flex h-6 w-6 items-center justify-center rounded-md border border-white/25 bg-black/80 text-rose-300 hover:bg-rose-600 hover:text-white cursor-nesw-resize touch-none"
            >
              <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
            </button>

            {/* Quick Play/Pause + Mute pill at bottom-right */}
            <div className="absolute bottom-1 right-1 z-30 flex items-center gap-1">
              {isDirectVideo && (
                <button
                  type="button"
                  onClick={() => {
                    const el = videoRef.current;
                    if (!el) return;
                    if (el.paused) {
                      void el.play().catch(() => {});
                      setPaused(false);
                    } else {
                      el.pause();
                      setPaused(true);
                    }
                  }}
                  aria-label={paused ? 'Play video' : 'Pause video'}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-white/20 bg-black/80 text-white hover:bg-rose-600"
                >
                  {paused ? (
                    <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                  ) : (
                    <Pause className="h-3 w-3" aria-hidden="true" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                aria-label={muted ? 'Unmute' : 'Mute'}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-white/20 bg-black/80 text-white hover:bg-rose-600"
              >
                {muted ? (
                  <VolumeX className="h-3 w-3 text-rose-300" aria-hidden="true" />
                ) : (
                  <Volume2 className="h-3 w-3" aria-hidden="true" />
                )}
              </button>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
