import { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertTriangle,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  ShieldCheck,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  isEnglishFeedTitle,
  isHindiFeedTitle,
  resolveExactDirectMatch,
  type DirectMatchPayload,
  type DirectMatchStream,
} from '../utils/alrCricketDirect.ts';

interface ShakaVariantTrack {
  height?: number;
  bandwidth?: number;
  active?: boolean;
}

interface ShakaPlayerInstance {
  attach(el: HTMLVideoElement): Promise<void>;
  load(url: string, startTime?: number | null, mimeType?: string): Promise<void>;
  unload(): Promise<void>;
  destroy(): Promise<void>;
  configure(cfg: Record<string, unknown>): void;
  resetConfiguration(): void;
  getVariantTracks(): ShakaVariantTrack[];
  selectVariantTrack(track: ShakaVariantTrack, clearBuffer?: boolean): void;
  getAudioLanguages?(): string[];
  getAudioLanguagesAndRoles?(): Array<{ language: string; role?: string }>;
  selectAudioLanguage?(language: string, role?: string): void;
  addEventListener(name: string, fn: (ev: { detail?: { severity?: number; code?: number } }) => void): void;
}

interface ShakaGlobal {
  polyfill: { installAll(): void };
  Player: {
    new (): ShakaPlayerInstance;
    isBrowserSupported(): boolean;
  };
  util: { Error: { Severity: { CRITICAL: number } } };
}

declare global {
  interface Window {
    shaka?: ShakaGlobal;
    __cpShakaPromise?: Promise<ShakaGlobal | null>;
  }
}

function loadShakaLibrary(): Promise<ShakaGlobal | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.shaka?.Player) return Promise.resolve(window.shaka);
  if (window.__cpShakaPromise) return window.__cpShakaPromise;

  const cdns = [
    'https://cdn.jsdelivr.net/npm/shaka-player@4.16.2/dist/shaka-player.compiled.js',
    'https://unpkg.com/shaka-player@4.16.2/dist/shaka-player.compiled.js',
  ];

  window.__cpShakaPromise = new Promise<ShakaGlobal | null>((resolve) => {
    let idx = 0;
    const tryNext = () => {
      if (window.shaka?.Player) {
        try {
          window.shaka.polyfill.installAll();
        } catch {}
        resolve(window.shaka);
        return;
      }
      if (idx >= cdns.length) {
        window.__cpShakaPromise = undefined;
        resolve(null);
        return;
      }
      const script = document.createElement('script');
      script.src = cdns[idx++];
      script.async = true;
      script.crossOrigin = 'anonymous';
      const timer = window.setTimeout(() => {
        script.remove();
        tryNext();
      }, 6500);
      script.onload = () => {
        window.clearTimeout(timer);
        if (window.shaka?.Player) {
          try {
            window.shaka.polyfill.installAll();
          } catch {}
          resolve(window.shaka);
        } else {
          tryNext();
        }
      };
      script.onerror = () => {
        window.clearTimeout(timer);
        script.remove();
        tryNext();
      };
      document.head.appendChild(script);
    };
    tryNext();
  });

  return window.__cpShakaPromise;
}

interface AlrLiveMatchPlayerProps {
  embedUrl: string;
  title: string;
  dataSaver?: boolean;
  isFullDisplay?: boolean;
  onToggleFullDisplay?: () => void;
  onStreamsUpdate?: (streams: Array<{ index: number; title: string }>, activeIndex: number) => void;
  onQualitiesUpdate?: (heights: number[]) => void;
  selectedStreamIndex?: number | null;
  qualityMode?: string;
  audioLang?: 'auto' | 'hi' | 'en';
}

function parseEmbedQuery(embedUrl: string): { sport: 'cricket' | 'football'; slug: string; lang: string } {
  try {
    const parsed = new URL(embedUrl, typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
    const sport = parsed.searchParams.get('sport')?.toLowerCase() === 'football' ? 'football' : 'cricket';
    const slug = parsed.searchParams.get('slug') || '';
    const lang = parsed.searchParams.get('lang') || '';
    return { sport, slug, lang };
  } catch {
    return { sport: 'cricket', slug: '', lang: '' };
  }
}

export function AlrLiveMatchPlayer({
  embedUrl,
  title,
  dataSaver = true,
  isFullDisplay = false,
  onToggleFullDisplay,
  onStreamsUpdate,
  onQualitiesUpdate,
  selectedStreamIndex = null,
  qualityMode = 'auto',
  audioLang = 'auto',
}: AlrLiveMatchPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const shakaRef = useRef<ShakaPlayerInstance | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const failedRef = useRef<Set<number>>(new Set());
  const seqRef = useRef(0);
  const timeoutRef = useRef<number | null>(null);
  const onStreamsUpdateRef = useRef(onStreamsUpdate);
  const onQualitiesUpdateRef = useRef(onQualitiesUpdate);

  useEffect(() => {
    onStreamsUpdateRef.current = onStreamsUpdate;
    onQualitiesUpdateRef.current = onQualitiesUpdate;
  }, [onStreamsUpdate, onQualitiesUpdate]);

  const [match, setMatch] = useState<DirectMatchPayload | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const [status, setStatus] = useState<'loading' | 'playing' | 'error'>('loading');
  const [statusText, setStatusText] = useState('Connecting fast ad-free live stream...');
  const [muted, setMuted] = useState(false);
  const [needsTapAudio, setNeedsTapAudio] = useState(false);
  const [activeHeight, setActiveHeight] = useState<number>(0);
  const [langNotice, setLangNotice] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);

  const destroyPlayback = useCallback(async () => {
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (hlsRef.current) {
      try {
        hlsRef.current.destroy();
      } catch {}
      hlsRef.current = null;
    }
    if (shakaRef.current) {
      try {
        await shakaRef.current.unload();
      } catch {}
    }
  }, []);

  const applyQualityConfig = useCallback(
    (mode: string, saver: boolean) => {
      const shaka = shakaRef.current;
      const hls = hlsRef.current;
      if (shaka) {
        try {
          if (mode === 'auto') {
            // Low-MB & slow-network cap by default: picks ~396p (350kbps = ~3.5 MB/min) cleanly!
            shaka.configure({
              abr: {
                enabled: true,
                defaultBandwidthEstimate: 95_000,
                switchInterval: 3,
                restrictions: saver
                  ? { maxHeight: 480, maxBandwidth: 800_000 }
                  : { maxHeight: 720, maxBandwidth: 2_600_000 },
              },
            });
          } else {
            const targetH = Number(mode);
            const tracks = (shaka.getVariantTracks() || []).filter((t) => Number(t.height) > 0);
            if (targetH > 0 && tracks.length > 0) {
              tracks.sort((a, b) => Math.abs(Number(a.height) - targetH) - Math.abs(Number(b.height) - targetH));
              shaka.configure({ abr: { enabled: false, restrictions: {} } });
              shaka.selectVariantTrack(tracks[0], true);
              setActiveHeight(Number(tracks[0].height) || targetH);
            }
          }
        } catch {}
      } else if (hls) {
        try {
          const lvls = hls.levels || [];
          if (mode === 'auto') {
            let capIdx = lvls.length > 0 ? 0 : -1;
            let bestH = -1;
            lvls.forEach((l, i) => {
              const h = l.height || 0;
              if (h > 0 && h <= (saver ? 360 : 480) && h >= bestH) {
                bestH = h;
                capIdx = i;
              }
            });
            hls.autoLevelCapping = capIdx;
            hls.currentLevel = -1;
            hls.nextLevel = -1;
          } else {
            const targetH = Number(mode);
            if (lvls.length > 0 && targetH > 0) {
              let bestIdx = 0;
              let bestDiff = Infinity;
              lvls.forEach((l, i) => {
                const diff = Math.abs((l.height || 0) - targetH);
                if (diff < bestDiff) {
                  bestDiff = diff;
                  bestIdx = i;
                }
              });
              hls.autoLevelCapping = bestIdx;
              hls.currentLevel = bestIdx;
              hls.nextLevel = bestIdx;
              hls.loadLevel = bestIdx;
              setActiveHeight(lvls[bestIdx]?.height || targetH);
            }
          }
        } catch {}
      }
    },
    []
  );

  const emitShakaQualities = useCallback(() => {
    const shaka = shakaRef.current;
    if (!shaka) return;
    try {
      const tracks = shaka.getVariantTracks() || [];
      const set = new Set<number>();
      let curH = 0;
      for (const t of tracks) {
        const h = Number(t.height) || 0;
        if (h >= 144) set.add(h);
        if (t.active && h > 0) curH = h;
      }
      if (curH > 0) setActiveHeight(curH);
      const heights = Array.from(set).sort((a, b) => a - b);
      if (heights.length > 0) onQualitiesUpdateRef.current?.(heights);
    } catch {}
  }, []);

  const loadStreamIndex = useCallback(
    async (payload: DirectMatchPayload, idx: number, userInitiated: boolean) => {
      const video = videoRef.current;
      const stream: DirectMatchStream | undefined = payload.streams[idx];
      if (!video || !stream) {
        setStatus('error');
        setStatusText('No active live feed available for this match yet.');
        return;
      }

      const seq = ++seqRef.current;
      setActiveIdx(idx);
      setStatus('loading');
      setStatusText(`Connecting ${stream.title} (${idx + 1}/${payload.streams.length})...`);
      onStreamsUpdateRef.current?.(
        payload.streams.map((s, i) => ({ index: i, title: s.title })),
        idx
      );
      if (userInitiated) failedRef.current.clear();

      await destroyPlayback();
      if (seq !== seqRef.current) return;

      const tryNext = () => {
        if (seq !== seqRef.current) return;
        failedRef.current.add(idx);
        const nextIdx = payload.streams.findIndex((_s, i) => !failedRef.current.has(i));
        if (nextIdx >= 0) {
          void loadStreamIndex(payload, nextIdx, false);
        } else {
          setStatus('error');
          setStatusText('All feeds for this match failed on this network. Tap Retry to refresh.');
        }
      };

      // Fast 4.2s watchdog per server so dead/403/slow CDNs switch instantly!
      timeoutRef.current = window.setTimeout(() => {
        if (seq === seqRef.current && video.readyState < 2) {
          tryNext();
        }
      }, 4200);

      const attemptPlay = async () => {
        try {
          video.muted = false;
          setMuted(false);
          setNeedsTapAudio(false);
          await video.play();
        } catch {
          video.muted = true;
          setMuted(true);
          setNeedsTapAudio(true);
          try {
            await video.play();
          } catch {}
        }
      };

      // HLS unencrypted fast path using bundled hls.js (zero CDN wait!)
      if (stream.type === 'hls' && Object.keys(stream.key).length === 0) {
        if (Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            startLevel: 0, // Start lowest MB immediately!
            abrEwmaDefaultEstimate: 120_000,
            maxBufferLength: 6,
            maxMaxBufferLength: 14,
            manifestLoadingTimeOut: 4000,
            fragLoadingTimeOut: 5000,
            manifestLoadingMaxRetry: 1,
            fragLoadingMaxRetry: 2,
          });
          hlsRef.current = hls;
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (seq !== seqRef.current) return;
            if (timeoutRef.current !== null) {
              window.clearTimeout(timeoutRef.current);
              timeoutRef.current = null;
            }
            const heights = Array.from(
              new Set(hls.levels.map((l) => l.height || 0).filter((h) => h >= 144))
            ).sort((a, b) => a - b);
            if (heights.length > 0) onQualitiesUpdateRef.current?.(heights);
            applyQualityConfig(qualityMode, dataSaver);
            setStatus('playing');
            void attemptPlay();
          });
          hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
            if (seq !== seqRef.current) return;
            if (audioLang !== 'auto') applyAudioLanguageTrack(audioLang);
          });
          hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => {
            const h = hls.levels[data.level]?.height || 0;
            if (h > 0) setActiveHeight(h);
          });
          hls.on(Hls.Events.ERROR, (_e, data) => {
            if (data?.fatal) tryNext();
          });
          hls.loadSource(stream.url);
          hls.attachMedia(video);
          return;
        }
        if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = stream.url;
          video.oncanplay = () => {
            if (seq !== seqRef.current) return;
            if (timeoutRef.current !== null) {
              window.clearTimeout(timeoutRef.current);
              timeoutRef.current = null;
            }
            setStatus('playing');
            void attemptPlay();
          };
          video.onerror = () => tryNext();
          return;
        }
      }

      // DASH ClearKey (Willow / TNT / Akamai / CloudFront / Amazon) via Shaka Player in main window (NO srcDoc DRM bugs!)
      const shakaLib = await loadShakaLibrary();
      if (seq !== seqRef.current) return;
      if (!shakaLib || !shakaLib.Player.isBrowserSupported()) {
        tryNext();
        return;
      }

      try {
        if (!shakaRef.current) {
          const player = new shakaLib.Player();
          await player.attach(video);
          player.addEventListener('trackschanged', () => {
            emitShakaQualities();
            if (audioLangRef.current !== 'auto') {
              applyAudioLanguageTrack(audioLangRef.current, matchRef.current?.streams[activeIdxRef.current]?.title);
            }
          });
          player.addEventListener('adaptation', () => emitShakaQualities());
          player.addEventListener('error', (ev) => {
            if (ev?.detail?.severity === shakaLib.util.Error.Severity.CRITICAL) {
              tryNext();
            }
          });
          shakaRef.current = player;
        }
        const player = shakaRef.current;
        player.resetConfiguration();
        player.configure({
          drm: { clearKeys: stream.type === 'dash' ? stream.key : {} },
          abr: {
            enabled: qualityMode === 'auto',
            defaultBandwidthEstimate: 95_000,
            switchInterval: 3,
            restrictions:
              qualityMode === 'auto'
                ? dataSaver
                  ? { maxHeight: 480, maxBandwidth: 800_000 }
                  : { maxHeight: 720, maxBandwidth: 2_600_000 }
                : {},
          },
          streaming: {
            lowLatencyMode: false,
            bufferingGoal: 2.5,
            rebufferingGoal: 0.8,
            bufferBehind: 8,
            segmentPrefetchLimit: 2,
            segmentRequestTimeout: 5500,
            retryParameters: { timeout: 5500, maxAttempts: 2, baseDelay: 150, backoffFactor: 1.2 },
            useNativeHlsOnSafari: true,
          },
          manifest: {
            retryParameters: { timeout: 4500, maxAttempts: 2 },
          },
        });
        await player.load(
          stream.url,
          null,
          stream.type === 'hls' ? 'application/x-mpegurl' : 'application/dash+xml'
        );
        if (seq !== seqRef.current) return;
        if (timeoutRef.current !== null) {
          window.clearTimeout(timeoutRef.current);
          timeoutRef.current = null;
        }
        emitShakaQualities();
        if (qualityMode !== 'auto') applyQualityConfig(qualityMode, dataSaver);
        setStatus('playing');
        await attemptPlay();
      } catch {
        tryNext();
      }
    },
    [applyQualityConfig, dataSaver, destroyPlayback, emitShakaQualities, qualityMode]
  );

  const bootMatch = useCallback(
    async (forceFresh = false) => {
      const { sport, slug, lang } = parseEmbedQuery(embedUrl);
      const effectiveLang = audioLang !== 'auto' ? audioLang : lang;
      setStatus('loading');
      setStatusText('Connecting live stream...');
      failedRef.current.clear();
      const resolved = await resolveExactDirectMatch({ sport, slug, title, langHint: effectiveLang, forceFresh });
      if (!resolved || resolved.streams.length === 0) {
        setMatch(null);
        setStatus('error');
        setStatusText('No live stream found yet for this match. Match may not have started — tap Retry.');
        return;
      }
      setMatch(resolved);
      onStreamsUpdateRef.current?.(
        resolved.streams.map((s, i) => ({ index: i, title: s.title })),
        0
      );
      await loadStreamIndex(resolved, 0, false);
    },
    [embedUrl, loadStreamIndex, title]
  );

  useEffect(() => {
    void bootMatch(false);
    return () => {
      seqRef.current += 1;
      void destroyPlayback();
      if (shakaRef.current) {
        try {
          void shakaRef.current.destroy();
        } catch {}
        shakaRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedUrl]);

  const audioLangRef = useRef(audioLang);
  const matchRef = useRef(match);
  const activeIdxRef = useRef(activeIdx);
  useEffect(() => {
    audioLangRef.current = audioLang;
    matchRef.current = match;
    activeIdxRef.current = activeIdx;
  }, [audioLang, match, activeIdx]);

  const applyAudioLanguageTrack = useCallback((lang: 'auto' | 'hi' | 'en', currentStreamTitle = ''): boolean => {
    if (lang === 'auto') {
      setLangNotice(null);
      return true;
    }
    const matchLang = (code: string) => {
      const c = code.toLowerCase();
      return lang === 'hi' ? c.startsWith('hi') || c.includes('hin') : c.startsWith('en') || c.includes('eng');
    };
    let switchedTrack = false;
    const shaka = shakaRef.current;
    if (shaka?.getAudioLanguagesAndRoles && shaka?.selectAudioLanguage) {
      try {
        const list = shaka.getAudioLanguagesAndRoles() || [];
        const hit = list.find((item) => matchLang(item.language || ''));
        if (hit) {
          shaka.selectAudioLanguage(hit.language, hit.role);
          switchedTrack = true;
        }
      } catch {}
    } else if (shaka?.getAudioLanguages && shaka?.selectAudioLanguage) {
      try {
        const langs = shaka.getAudioLanguages() || [];
        const target = langs.find((l) => matchLang(l));
        if (target) {
          shaka.selectAudioLanguage(target);
          switchedTrack = true;
        }
      } catch {}
    }
    const hls = hlsRef.current;
    if (hls && Array.isArray(hls.audioTracks) && hls.audioTracks.length > 0) {
      try {
        const idx = hls.audioTracks.findIndex(
          (t) => matchLang(t.lang || '') || matchLang(t.name || '')
        );
        if (idx >= 0) {
          hls.audioTrack = idx;
          switchedTrack = true;
        }
      } catch {}
    }
    const titleMatched = lang === 'hi' ? isHindiFeedTitle(currentStreamTitle) : isEnglishFeedTitle(currentStreamTitle);
    if (switchedTrack || titleMatched) {
      setLangNotice({
        tone: 'ok',
        text: lang === 'hi' ? 'Hindi commentary active' : 'English commentary active',
      });
      return true;
    }
    if (currentStreamTitle) {
      setLangNotice({
        tone: 'warn',
        text:
          lang === 'hi'
            ? 'Hindi commentary unavailable right now — playing English'
            : 'English commentary unavailable right now',
      });
    }
    return false;
  }, []);

  // React to parent Hindi / English language toggle (switches audio track AND commentary feed!)
  useEffect(() => {
    if (!match) return;
    if (audioLang === 'auto') {
      setLangNotice(null);
      return;
    }
    const matcher = audioLang === 'hi' ? isHindiFeedTitle : isEnglishFeedTitle;
    const current = match.streams[activeIdx];
    const hasTrack = applyAudioLanguageTrack(audioLang, current?.title || '');
    if (hasTrack) return;
    const bestIdx = match.streams.findIndex((s, i) => matcher(s.title) && !failedRef.current.has(i));
    if (bestIdx >= 0 && bestIdx !== activeIdx) {
      void loadStreamIndex(match, bestIdx, false);
    } else if (audioLang === 'hi') {
      setLangNotice({
        tone: 'warn',
        text: 'Hindi commentary unavailable right now — playing English',
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioLang, match?.slug, activeIdx]);

  // React to parent Language/Feed selection
  useEffect(() => {
    if (
      match &&
      selectedStreamIndex !== null &&
      selectedStreamIndex >= 0 &&
      selectedStreamIndex < match.streams.length &&
      selectedStreamIndex !== activeIdx
    ) {
      void loadStreamIndex(match, selectedStreamIndex, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedStreamIndex]);

  // React to parent Quality selection
  useEffect(() => {
    if (status === 'playing' || status === 'loading') {
      applyQualityConfig(qualityMode, dataSaver);
      applyAudioLanguageTrack(audioLang);
    }
  }, [qualityMode, dataSaver, applyQualityConfig, applyAudioLanguageTrack, audioLang, status]);

  const currentStream = match?.streams[activeIdx];

  return (
    <div className="relative h-full w-full overflow-hidden bg-black select-none">
      <video
        ref={videoRef}
        playsInline
        controls
        preload="auto"
        className="h-full w-full bg-black object-contain"
        onPlaying={() => {
          setStatus('playing');
          if (timeoutRef.current !== null) {
            window.clearTimeout(timeoutRef.current);
            timeoutRef.current = null;
          }
        }}
        onVolumeChange={(e) => {
          const el = e.currentTarget;
          setMuted(el.muted || el.volume === 0);
          if (!el.muted && el.volume > 0) setNeedsTapAudio(false);
        }}
      />

      {/* Top minimal live badge + honest audio language status */}
      <div className="pointer-events-none absolute left-2.5 top-2.5 z-20 flex flex-wrap items-center gap-1.5 max-w-[82%]">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-black/75 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-emerald-300 border border-emerald-500/35">
          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
          <span>Ad-Free Live</span>
          {activeHeight > 0 && <span className="text-zinc-300">· {activeHeight}p</span>}
        </span>
        {langNotice && status === 'playing' && (
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-semibold border ${
              langNotice.tone === 'ok'
                ? 'bg-emerald-950/90 text-emerald-200 border-emerald-500/40'
                : 'bg-amber-950/95 text-amber-200 border-amber-500/50'
            }`}
          >
            {langNotice.text}
          </span>
        )}
      </div>

      {/* Tap-to-unmute pill when browser auto-muted playback */}
      {status === 'playing' && needsTapAudio && (
        <button
          type="button"
          onClick={() => {
            const el = videoRef.current;
            if (!el) return;
            el.muted = false;
            el.volume = 1;
            setMuted(false);
            setNeedsTapAudio(false);
            void el.play().catch(() => {});
          }}
          className="absolute right-2.5 top-2.5 z-30 inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-rose-600/95 px-3 py-1 text-[11px] font-semibold text-white shadow hover:bg-rose-500"
        >
          {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          <span>Tap for Sound</span>
        </button>
      )}

      {/* Full display toggle */}
      {isFullDisplay && onToggleFullDisplay && (
        <button
          type="button"
          onClick={onToggleFullDisplay}
          aria-label="Exit Full Display"
          className="absolute right-2.5 top-2.5 z-30 inline-flex min-h-[34px] items-center gap-1 rounded-full bg-rose-600/95 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500"
        >
          <Minimize2 className="h-3.5 w-3.5" />
          <span>Exit</span>
        </button>
      )}
      {!isFullDisplay && !needsTapAudio && onToggleFullDisplay && (
        <button
          type="button"
          onClick={onToggleFullDisplay}
          aria-label="Full Display"
          className="absolute right-2.5 top-2.5 z-20 inline-flex h-8 w-8 items-center justify-center rounded-full bg-black/65 text-zinc-200 border border-white/15 hover:bg-rose-600 hover:text-white"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      )}

      {/* Loading overlay */}
      {status === 'loading' && (
        <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2.5 bg-black/80 p-4 text-center">
          <Loader2 className="h-8 w-8 animate-spin text-emerald-400" aria-hidden="true" />
          <p className="text-xs font-semibold text-white">{statusText}</p>
          {currentStream && (
            <p className="text-[11px] text-zinc-400">
              {dataSaver ? 'Low-MB mode ON (~3.5 MB/min)' : 'Fast adaptive HD'}
            </p>
          )}
        </div>
      )}

      {/* Error / Retry overlay */}
      {status === 'error' && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-zinc-950/95 p-5 text-center">
          <AlertTriangle className="h-9 w-9 text-amber-400" aria-hidden="true" />
          <p className="max-w-sm text-sm font-semibold text-white">{statusText}</p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => void bootMatch(true)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Retry Live Stream</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
