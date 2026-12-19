import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bookmark,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  Expand,
  ExternalLink,
  Eye,
  FileText,
  Globe,
  HardDriveDownload,
  Languages,
  Link2,
  Loader2,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { AdConfig, CastMember, EmbedServer, VideoItem } from '../types/video.ts';
import { CleanCinemaFrame } from './CleanCinemaFrame.tsx';
import { VideoCard } from './VideoCard.tsx';
import {
  computeLipSyncRate,
  DEMO_SINTEL_CUES,
  getBcp47ForLang,
  getVoicePitchForSpeaker,
  parseSrtOrVtt,
  pickDeviceVoice,
  STARTER_BASE_ENGLISH_CUES,
  translateSubtitleCues,
  WATCH_LANGUAGES,
  type SubtitleCue,
} from '../utils/onDeviceDub.ts';
import {
  apiUrl,
  closeNativeYoutubePlayer,
  enterNativeSystemPip,
  fetchDirectHdPlayFallback,
  isKnownSandboxBlockingEmbed,
  isNativeCapacitorApp,
  isNativeSystemPipSupported,
  isRunningInSandboxedIframe,
  prewarmStreamForVideo,
  resolveMediaUrl,
  sanitizeEmbedServers,
  searchArchiveHindiDirectFallback,
  setNativeImmersiveMode,
} from '../utils/appRuntime.ts';
import {
  getCleanServerLabel,
  isHindiCinemaVideo,
  isNonMovieTrailerOrNewsTitle,
  sanitizeDisplayTitle,
} from '../utils/brandSanitizer.ts';
import { derivePrimaryPosterUrl, getRealPosterResolveUrl } from '../utils/posterFallback.ts';
import { parseEmbedInput } from '../utils/embedParser.ts';
import {
  downloadToPhoneFiles,
  getOfflinePlaybackBlobUrl,
  isSavedOffline,
  resolveVideoDownload,
  saveOfflineCopy,
  type DownloadProgressInfo,
} from '../utils/mobileDownload.ts';
import { recordWatchHistory } from '../utils/watchHistory.ts';
import {
  isHlsStreamUrl,
  isSlowNetworkConnection,
  useHlsVideo,
  type HlsQualityLevel,
} from '../utils/useHlsVideo.ts';
import { isStrictTitleMatch } from '../utils/titleMatch.ts';
import {
  detectStreamCodecTag,
  estimateHourlyMbLabel,
  getBrowserCodecCapabilities,
} from '../utils/codecCapabilities.ts';

interface TheaterPlayerProps {
  video: VideoItem;
  isSaved: boolean;
  dataSaver?: boolean;
  adConfig?: AdConfig | null;
  relatedCatalog?: VideoItem[];
  watchlistIds?: string[];
  initialSeekSec?: number;
  initialServerId?: string;
  onToggleSave: (id: string, item?: VideoItem) => void;
  onToggleUnavailable: (id: string) => void;
  onOpenAiDub: (video: VideoItem) => void;
  onStartWatchParty: (video: VideoItem) => void;
  onPlayVideo?: (video: VideoItem) => void;
  onRepairMovieItem?: (repaired: VideoItem) => void;
  onRequestQualityDownload?: (video: VideoItem) => void;
  onOfflineVaultChanged?: () => void;
  onFullDisplayChange?: (active: boolean) => void;
  onMinimizeToPop?: (payload: { video: VideoItem; serverId?: string; seekSec?: number }) => void;
  onPlaybackTick?: (timeSec: number, serverId?: string) => void;
  hideNativeOverlay?: boolean;
  systemPipActive?: boolean;
  onClose: () => void;
}

const RELATED_STOP_WORDS = new Set([
  'full',
  'movie',
  'official',
  'video',
  'song',
  'songs',
  'hindi',
  'dubbed',
  'hd',
  '4k',
  'new',
  'latest',
  'jukebox',
  'live',
  'series',
  'web',
  'season',
]);

function getRelatedHeading(category: string): string {
  const lower = category.toLowerCase();
  if (lower.includes('study')) return 'Up Next · Related Study & Live Classes';
  if (lower.includes('song')) return 'Up Next · Related Songs';
  if (lower.includes('tv')) return 'Up Next · More TV Shows & Live Comedy';
  if (lower === 'series') return 'Up Next · Similar Web Series & Episodes';
  if (lower.includes('cricket')) return 'Related Live Cricket & Match Highlights';
  if (lower === 'live news') return 'Related 24x7 Live News Bulletins';
  if (lower === 'animation') return 'Up Next · Related Hindi Anime & Cartoons';
  return 'More Like This · Similar Movies';
}

export function TheaterPlayer({
  video,
  isSaved,
  dataSaver = false,
  adConfig = null,
  relatedCatalog = [],
  watchlistIds = [],
  initialSeekSec,
  initialServerId,
  onToggleSave,
  onToggleUnavailable,
  onOpenAiDub,
  onStartWatchParty,
  onPlayVideo,
  onRepairMovieItem,
  onRequestQualityDownload,
  onOfflineVaultChanged,
  onFullDisplayChange,
  onMinimizeToPop,
  onPlaybackTick,
  hideNativeOverlay = false,
  systemPipActive = false,
  onClose,
}: TheaterPlayerProps) {
  const [selectedServerId, setSelectedServerId] = useState<string>(video.servers[0]?.id ?? '');
  const [resolvedServers, setResolvedServers] = useState<EmbedServer[]>([]);
  const [embedBlocked, setEmbedBlocked] = useState(false);
  const [resolvingMirror, setResolvingMirror] = useState(false);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [proxyFallbackUrl, setProxyFallbackUrl] = useState<string | null>(null);
  const [showAllServers, setShowAllServers] = useState(false);
  const [showServerDrawer, setShowServerDrawer] = useState(false);
  const [showDirectInput, setShowDirectInput] = useState(false);
  const [customDirectUrl, setCustomDirectUrl] = useState('');
  const [customDirectError, setCustomDirectError] = useState<string | null>(null);
  const [needsSoundTap, setNeedsSoundTap] = useState(false);
  const [movieDetails, setMovieDetails] = useState<{
    imdbId?: string;
    rating?: string;
    votes?: string;
    plot?: string;
    director?: string;
    runtime?: string;
    genres?: string[];
    posterUrl?: string;
    backdropUrl?: string;
    cast?: string;
    castProfiles?: CastMember[];
  } | null>(null);
  const [detailsPosterFailed, setDetailsPosterFailed] = useState(false);

  // Mobile Downloads, Offline Cache Vault & Pro Playback Controls
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgressInfo | null>(null);
  const [offlineCached, setOfflineCached] = useState<boolean>(() => isSavedOffline(video.id));
  const [offlineBlobUrl, setOfflineBlobUrl] = useState<string | null>(null);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);

  // YouTube-style live related items + Autoplay Next
  const [remoteRelated, setRemoteRelated] = useState<VideoItem[]>([]);
  const [relatedLoading, setRelatedLoading] = useState(false);
  const [autoPlayNext, setAutoPlayNext] = useState(true);

  // Smart Match Stream Truth Verifier ("Mind") state for live sports matches
  const [matchVerify, setMatchVerify] = useState<{
    checking: boolean;
    exactMatch: {
      title: string;
      slug: string;
      sport: string;
      status: string;
      startTimeIST: string;
      totalFeeds: number;
      verifiedHlsCount: number;
    } | null;
    feedLabels: string[];
  }>({ checking: false, exactMatch: null, feedLabels: [] });

  const [selectedLang, setSelectedLang] = useState('en');
  const [lipMatchEnabled, setLipMatchEnabled] = useState(true);
  const [duckOriginal, setDuckOriginal] = useState(true);
  const [translatingLang, setTranslatingLang] = useState<string | null>(null);
  const [dubError, setDubError] = useState<string | null>(null);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);

  // Per-video base English cues + translated cache
  const [uploadedSrtName, setUploadedSrtName] = useState<string | null>(null);
  const [uploadedCues, setUploadedCues] = useState<SubtitleCue[] | null>(null);
  const [archiveBaseCues, setArchiveBaseCues] = useState<SubtitleCue[] | null>(null);
  const [translatedCache, setTranslatedCache] = useState<Record<string, SubtitleCue[]>>({});

  // Full Display & Edge-to-Edge Fill Screen state
  const [isFullDisplay, setIsFullDisplay] = useState(false);
  const [fillCover, setFillCover] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);

  // Admin Pre-Roll Ad state (active only when adConfig.enabled && adConfig.preRollEnabled)
  const shouldShowPreRoll = Boolean(
    adConfig?.enabled &&
      adConfig?.preRollEnabled &&
      (adConfig.preRollMediaUrl || adConfig.preRollTitle)
  );
  const [preRollDismissed, setPreRollDismissed] = useState(() => !shouldShowPreRoll);
  const [preRollLeftSec, setPreRollLeftSec] = useState(() =>
    Math.max(2, adConfig?.preRollSkipSec ?? 5)
  );

  // Adaptive & Manual Quality State (HLS + Multi-Quality MP4)
  const [hlsLevels, setHlsLevels] = useState<HlsQualityLevel[]>([]);
  const [selectedHlsLevel, setSelectedHlsLevel] = useState<number>(-1);
  const [activeHlsLevel, setActiveHlsLevel] = useState<number>(-1);
  const [qualityAutoMode, setQualityAutoMode] = useState<boolean>(true);
  const [isBuffering, setIsBuffering] = useState<boolean>(false);
  const [qualityMenuOpen, setQualityMenuOpen] = useState<boolean>(false);

  // Live Cricket Language / Feed & Quality controls bridged with /api/sports/embed
  const [sportsStreams, setSportsStreams] = useState<Array<{ index: number; title: string }>>([]);
  const [activeSportsStreamIdx, setActiveSportsStreamIdx] = useState<number>(0);
  const [sportsQualities, setSportsQualities] = useState<number[]>([]);
  const [sportsQualityMode, setSportsQualityMode] = useState<string>('auto');
  const [cricketLang, setCricketLang] = useState<'auto' | 'hi' | 'en'>(() => {
    try {
      const saved = localStorage.getItem('cp_cricket_lang');
      if (saved === 'hi' || saved === 'en' || saved === 'auto') return saved;
    } catch {}
    return 'auto';
  });
  const sportsIframeElRef = useRef<HTMLIFrameElement | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const controlsTimerRef = useRef<number | null>(null);
  const usedNativeFullscreenRef = useRef(false);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const lastTriggeredIdxRef = useRef<number>(-1);
  const checkedServerIdsRef = useRef<Set<string>>(new Set());
  const autoBlockedIdsRef = useRef<Set<string>>(new Set());
  const autoHopCountRef = useRef<number>(0);
  const lastHistoryWriteSecRef = useRef<number>(-10);
  const appliedInitialSeekRef = useRef<boolean>(false);
  const pendingResumeSecRef = useRef<number | null>(null);
  const stallTimerRef = useRef<number | null>(null);
  const loadWatchdogRef = useRef<number | null>(null);

  const stopSpeech = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    lastTriggeredIdxRef.current = -1;
  }, []);

  const isLiveSportsMatch =
    (video.id.startsWith('sport-') || video.category === 'Live Cricket') &&
    !/cricket-gold|livecric-/i.test(video.id);

  const isFallbackTvServer = useCallback((srv: EmbedServer): boolean => {
    if (srv.isFallbackTv) return true;
    return /24x7\s*tv|other\s*feed|streams2\.sofast\.tv\/ptnr-yupptv\/title-cricketgold|Willow_TV\.m3u8|b17adfe543354fdd8d189b110617cddd/i.test(
      `${srv.label || ''} ${srv.embedUrl || ''}`
    );
  }, []);

  const allServers = useMemo(() => {
    const cleaned = sanitizeEmbedServers([...video.servers, ...resolvedServers], video.imdbId);
    // Deduplicate by embedUrl keeping richer metadata (verified / isExactMatch / latencyMs)
    const byUrl = new Map<string, EmbedServer>();
    for (const s of cleaned) {
      const prev = byUrl.get(s.embedUrl);
      if (!prev || (s.verified && !prev.verified) || (s.isExactMatch && !prev.isExactMatch)) {
        byUrl.set(s.embedUrl, prev ? { ...prev, ...s } : s);
      }
    }
    const unique = Array.from(byUrl.values());
    if (isLiveSportsMatch) {
      // STRICT TRUTH ORDER for live sports matches:
      // 1) Verified exact-match direct HLS (fastest latency first)
      // 2) Exact-match AllrounderLive Mini-Browser (all Hotstar/FanCode/Tapmad/Willow feeds)
      // 3) Unprobed exact-match direct HLS (may work directly on Indian mobile networks)
      // 4) Other non-fallback servers
      // 5) 24x7 TV fallback channels LAST (never auto-selected over the real match!)
      const rank = (s: EmbedServer) => {
        const fb = isFallbackTvServer(s);
        if (fb) return 4000;
        const exact = Boolean(s.isExactMatch || /\/api\/sports\/embed\?.*slug=/i.test(s.embedUrl));
        if (exact && s.verified && s.kind === 'video') return 0 + Math.min(s.latencyMs ?? 500, 900);
        if (exact && s.kind === 'iframe') return 1000;
        if (exact && s.kind === 'video') return 2000;
        return 3000;
      };
      return unique.sort((a, b) => rank(a) - rank(b));
    }
    // Prioritize direct HLS/MP4 servers first for movies/VOD so instant playback starts without slow iframe redirects
    return unique.sort((a, b) => {
      const aDirect = a.kind === 'video' ? 0 : 1;
      const bDirect = b.kind === 'video' ? 0 : 1;
      if (aDirect !== bDirect) return aDirect - bDirect;
      const aHls = isHlsStreamUrl(a.embedUrl) ? 0 : 1;
      const bHls = isHlsStreamUrl(b.embedUrl) ? 0 : 1;
      return aHls - bHls;
    });
  }, [video.servers, video.imdbId, resolvedServers, isLiveSportsMatch, isFallbackTvServer]);

  const activeVideoIdRef = useRef(video.id);
  const videoServersRef = useRef(video.servers);
  videoServersRef.current = video.servers;
  useEffect(() => {
    activeVideoIdRef.current = video.id;
  }, [video.id]);

  const inferServerQualityRank = useCallback((srv: EmbedServer): number => {
    const txt = `${srv.quality || ''} ${srv.label || ''}`.toLowerCase();
    if (/2160|4k|uhd/.test(txt)) return 2160;
    if (/1080|fhd|full\s*hd/.test(txt)) return 1080;
    if (/720/.test(txt)) return 720;
    if (/480|\bsd\b/.test(txt)) return 480;
    if (/360|512kb|saver/.test(txt)) return 360;
    if (/240/.test(txt)) return 240;
    return 720;
  }, []);

  const scoreDirectServerForSaver = useCallback(
    (srv: EmbedServer, slowMode: boolean): number => {
      const caps = getBrowserCodecCapabilities();
      const codec = (srv.codec || detectStreamCodecTag(`${srv.embedUrl} ${srv.label}`)).toUpperCase();
      const qRank = inferServerQualityRank(srv);
      const isHls = isHlsStreamUrl(srv.embedUrl);
      if (!slowMode) {
        if (isHls) return -500;
        if (qRank >= 480 && qRank <= 720) return qRank - (codec.includes('AV1') && caps.av1 ? 150 : codec.includes('VP9') && caps.vp9 ? 110 : 0);
        return qRank + 200;
      }
      let score = qRank;
      if (isHls) score -= 350;
      if (codec.includes('AV1') && caps.av1) score -= 260;
      else if (codec.includes('VP9') && caps.vp9) score -= 210;
      else if (codec.includes('HEVC') && caps.hevc) score -= 140;
      if (qRank >= 1080) score += 900;
      else if (qRank >= 720) score += 250;
      return score;
    },
    [inferServerQualityRank]
  );

  useEffect(() => {
    const initialServers = videoServersRef.current;
    const slowNet = isSlowNetworkConnection(dataSaver);
    const inSandbox = isRunningInSandboxedIframe();
    const directCandidates = initialServers.filter((s) => s.kind === 'video');
    const requestedServer = initialServerId
      ? initialServers.find((s) => s.id === initialServerId)
      : undefined;
    let initialPick = requestedServer ?? initialServers[0];
    if (!requestedServer && isLiveSportsMatch) {
      // Strictly pick the exact match stream (AllrounderLive Mini-Browser or verified exact-match HLS) — NEVER a random 24x7 TV channel!
      const exactPick =
        initialServers.find(
          (s) => !isFallbackTvServer(s) && s.verified && s.isExactMatch && s.kind === 'video'
        ) ??
        initialServers.find(
          (s) =>
            !isFallbackTvServer(s) &&
            (s.isExactMatch || /\/api\/sports\/embed\?.*slug=/i.test(s.embedUrl))
        ) ??
        initialServers.find((s) => !isFallbackTvServer(s)) ??
        initialServers[0];
      if (exactPick) initialPick = exactPick;
    } else if (!requestedServer && directCandidates.length > 0) {
      initialPick =
        [...directCandidates].sort(
          (a, b) => scoreDirectServerForSaver(a, slowNet) - scoreDirectServerForSaver(b, slowNet)
        )[0] ?? directCandidates[0];
    } else if (!requestedServer && inSandbox && initialPick && isKnownSandboxBlockingEmbed(initialPick.embedUrl)) {
      const nonSandboxPick = initialServers.find(
        (s) => s.kind === 'video' || !isKnownSandboxBlockingEmbed(s.embedUrl)
      );
      if (nonSandboxPick) initialPick = nonSandboxPick;
    }

    setSelectedServerId(initialPick?.id ?? '');
    setResolvedServers([]);
    setEmbedBlocked(false);
    setFallbackNotice(null);
    setProxyFallbackUrl(null);
    setShowDirectInput(false);
    setCustomDirectUrl('');
    setCustomDirectError(null);
    setNeedsSoundTap(false);
    setMovieDetails(null);
    setDetailsPosterFailed(false);
    setRemoteRelated([]);
    checkedServerIdsRef.current = new Set();
    autoBlockedIdsRef.current = new Set();
    autoHopCountRef.current = 0;
    setShowAllServers(false);
    setShowServerDrawer(false);

    setHlsLevels([]);
    setSelectedHlsLevel(-1);
    setActiveHlsLevel(-1);
    setQualityAutoMode(true);
    setIsBuffering(false);
    setQualityMenuOpen(false);
    pendingResumeSecRef.current = null;
    if (stallTimerRef.current !== null) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
    if (loadWatchdogRef.current !== null) {
      window.clearTimeout(loadWatchdogRef.current);
      loadWatchdogRef.current = null;
    }

    setDownloadBusy(false);
    setDownloadProgress(null);
    setOfflineCached(isSavedOffline(video.id));
    setPlaybackSpeed(1);
    lastHistoryWriteSecRef.current = -10;
    appliedInitialSeekRef.current = false;

    setSelectedLang('en');
    setUploadedCues(null);
    setUploadedSrtName(null);
    setArchiveBaseCues(null);
    setTranslatedCache({});
    setDubError(null);
    setCurrentTimeSec(0);
    setPreRollDismissed(!shouldShowPreRoll);
    setPreRollLeftSec(Math.max(2, adConfig?.preRollSkipSec ?? 5));
    stopSpeech();

    let revokedUrl: string | null = null;
    setOfflineBlobUrl(null);
    void getOfflinePlaybackBlobUrl(video.id).then((blobUrl) => {
      if (blobUrl) {
        revokedUrl = blobUrl;
        setOfflineBlobUrl(blobUrl);
      }
    });
    return () => {
      if (revokedUrl) URL.revokeObjectURL(revokedUrl);
    };
  }, [
    video.id,
    initialServerId,
    dataSaver,
    isLiveSportsMatch,
    isFallbackTvServer,
    scoreDirectServerForSaver,
    stopSpeech,
    shouldShowPreRoll,
    adConfig?.preRollSkipSec,
  ]);

  // Smart Match Stream Truth Verifier ("Mind") — automatically checks AllrounderLive live feeds for exact match streams
  const runLiveMatchVerifier = useCallback(
    async (autoSwitchToVerifiedFast = false) => {
      if (!isLiveSportsMatch) return;
      const targetVideoId = video.id;
      const slugFromUrl =
        videoServersRef.current
          .map((s) => {
            const m = `${s.embedUrl || ''} ${s.sourceUrl || ''}`.match(/[?&]slug=([a-zA-Z0-9._-]+)/);
            return m?.[1] || '';
          })
          .find(Boolean) ||
        video.id.match(/^sport-alr-(?:cricket|football)-([a-zA-Z0-9._-]+)$/)?.[1] ||
        '';
      const sport = video.category === 'Live Cricket' ? 'cricket' : 'football';
      setMatchVerify((prev) => ({ ...prev, checking: true }));
      try {
        const params = new URLSearchParams();
        params.set('sport', sport);
        if (slugFromUrl) params.set('slug', slugFromUrl);
        params.set('title', video.title);
        const res = await fetch(apiUrl(`/api/sports/verify-match?${params.toString()}`), {
          signal: AbortSignal.timeout(7000),
        });
        if (!res.ok || activeVideoIdRef.current !== targetVideoId) {
          setMatchVerify((prev) => ({ ...prev, checking: false }));
          return;
        }
        const data = (await res.json()) as {
          ok?: boolean;
          exactMatch?: {
            title: string;
            slug: string;
            sport: string;
            status: string;
            startTimeIST: string;
            totalFeeds: number;
            verifiedHlsCount: number;
          } | null;
          feedLabels?: string[];
          verifiedServers?: EmbedServer[];
        };
        if (activeVideoIdRef.current !== targetVideoId) return;
        const incoming = Array.isArray(data.verifiedServers) ? data.verifiedServers : [];
        if (incoming.length > 0) {
          setResolvedServers((prev) => {
            const map = new Map<string, EmbedServer>();
            for (const s of prev) map.set(s.embedUrl, s);
            for (const s of incoming) map.set(s.embedUrl, s);
            return Array.from(map.values());
          });
          if (autoSwitchToVerifiedFast) {
            const bestVerifiedVideo = incoming.find(
              (s) => s.isExactMatch && s.verified && s.kind === 'video'
            );
            const exactMiniBrowser = incoming.find(
              (s) => s.isExactMatch && s.kind === 'iframe'
            );
            if (bestVerifiedVideo) {
              setSelectedServerId(bestVerifiedVideo.id);
              setEmbedBlocked(false);
              setFallbackNotice(
                `Verified exact match stream (${bestVerifiedVideo.latencyMs ?? ''}ms) for ${data.exactMatch?.title || video.title}.`
              );
            } else if (exactMiniBrowser) {
              setSelectedServerId(exactMiniBrowser.id);
              setEmbedBlocked(false);
            }
          }
        }
        setMatchVerify({
          checking: false,
          exactMatch: data.exactMatch ?? null,
          feedLabels: Array.isArray(data.feedLabels) ? data.feedLabels : [],
        });
      } catch {
        if (activeVideoIdRef.current === targetVideoId) {
          setMatchVerify((prev) => ({ ...prev, checking: false }));
        }
      }
    },
    [isLiveSportsMatch, video.id, video.title, video.category]
  );

  useEffect(() => {
    if (!isLiveSportsMatch) {
      setMatchVerify({ checking: false, exactMatch: null, feedLabels: [] });
      return;
    }
    void runLiveMatchVerifier(true);
  }, [isLiveSportsMatch, video.id, runLiveMatchVerifier]);

  useEffect(() => {
    if (!shouldShowPreRoll || preRollDismissed || preRollLeftSec <= 0) return;
    const t = window.setTimeout(() => {
      setPreRollLeftSec((s) => Math.max(0, s - 1));
    }, 1000);
    return () => window.clearTimeout(t);
  }, [shouldShowPreRoll, preRollDismissed, preRollLeftSec]);

  const scheduleHideControls = useCallback(() => {
    if (controlsTimerRef.current !== null) {
      window.clearTimeout(controlsTimerRef.current);
      controlsTimerRef.current = null;
    }
    setControlsVisible(true);
    controlsTimerRef.current = window.setTimeout(() => {
      setControlsVisible(false);
      controlsTimerRef.current = null;
    }, 3400);
  }, []);

  const enterFullDisplay = useCallback(() => {
    // Switch React layout immediately on tap
    setIsFullDisplay(true);
    onFullDisplayChange?.(true);
    setNativeImmersiveMode(true);
    scheduleHideControls();

    // Call requestFullscreen() + orientation.lock('landscape') synchronously inside the user tap gesture
    // so mobile Chrome/Android browsers actually rotate & expand full display!
    if (!isNativeCapacitorApp()) {
      const stageEl = stageRef.current as
        | (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void })
        | null;
      if (stageEl) {
        try {
          if (stageEl.requestFullscreen) {
            void stageEl
              .requestFullscreen()
              .then(() => {
                usedNativeFullscreenRef.current = true;
                try {
                  const orientation = screen.orientation as { lock?: (mode: string) => Promise<void> };
                  void orientation?.lock?.('landscape')?.catch(() => {});
                } catch {}
              })
              .catch(() => {
                usedNativeFullscreenRef.current = false;
              });
          } else if (stageEl.webkitRequestFullscreen) {
            stageEl.webkitRequestFullscreen();
            usedNativeFullscreenRef.current = true;
          }
        } catch {
          usedNativeFullscreenRef.current = false;
        }
      }
      try {
        const orientation = screen.orientation as { lock?: (mode: string) => Promise<void> };
        void orientation?.lock?.('landscape')?.catch(() => {});
      } catch {
        // Orientation lock optional in desktop browsers / iOS
      }
    }
  }, [onFullDisplayChange, scheduleHideControls]);

  const exitFullDisplay = useCallback(() => {
    if (controlsTimerRef.current !== null) {
      window.clearTimeout(controlsTimerRef.current);
      controlsTimerRef.current = null;
    }
    setIsFullDisplay(false);
    setFillCover(false);
    setControlsVisible(true);
    onFullDisplayChange?.(false);
    setNativeImmersiveMode(false);
    try {
      (screen.orientation as { unlock?: () => void })?.unlock?.();
    } catch {
      // Ignore
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
    usedNativeFullscreenRef.current = false;
  }, [onFullDisplayChange]);

  const toggleFullDisplay = useCallback(() => {
    if (isFullDisplay) exitFullDisplay();
    else void enterFullDisplay();
  }, [isFullDisplay, enterFullDisplay, exitFullDisplay]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const win = window as unknown as { __openframeExitFullDisplay?: () => void };
    if (isFullDisplay) {
      win.__openframeExitFullDisplay = exitFullDisplay;
      document.body.style.overflow = 'hidden';
    } else {
      delete win.__openframeExitFullDisplay;
      document.body.style.overflow = '';
    }
    return () => {
      delete win.__openframeExitFullDisplay;
      document.body.style.overflow = '';
    };
  }, [isFullDisplay, exitFullDisplay]);

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement && usedNativeFullscreenRef.current) {
        usedNativeFullscreenRef.current = false;
        exitFullDisplay();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullDisplay) {
        exitFullDisplay();
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      window.removeEventListener('keydown', onKeyDown);
      if (controlsTimerRef.current !== null) {
        window.clearTimeout(controlsTimerRef.current);
      }
      setNativeImmersiveMode(false);
      onFullDisplayChange?.(false);
      stopSpeech();
    };
  }, [isFullDisplay, exitFullDisplay, onFullDisplayChange, stopSpeech]);

  const activeServer =
    allServers.find((s) => s.id === selectedServerId) ?? allServers[0] ?? null;

  const dubReadyServer = useMemo(
    () => allServers.find((s) => s.kind === 'video') ?? null,
    [allServers]
  );

  // Automatic iframe health check + strict title-matched mirror discovery
  const runStreamResolver = useCallback(
    async (server: EmbedServer, forceFindMirrors = false) => {
      const targetVideoId = video.id;
      const targetVideoTitle = video.title;
      const saverFlag = isSlowNetworkConnection(dataSaver);
      const caps = getBrowserCodecCapabilities();
      const extractedImdb =
        video.imdbId ||
        video.id.match(/^(?:hp4u|tp|imdb)-(tt\d{6,10})/i)?.[1] ||
        (server.embedUrl || server.sourceUrl || '').match(/\b(tt\d{6,10})\b/i)?.[1];
      setResolvingMirror(true);
      const tryHdPlayClientFallback = async (forceSwitch: boolean): Promise<boolean> => {
        const cleanTitle = sanitizeDisplayTitle(targetVideoTitle).replace(/\([^)]*\)/g, ' ').trim();
        if (cleanTitle.length < 2) return false;
        const [directHp, iaMirrors] = await Promise.all([
          fetchDirectHdPlayFallback({ q: cleanTitle, page: 1, preferDirectEmbeds: true }),
          searchArchiveHindiDirectFallback(cleanTitle, 3),
        ]);
        if (activeVideoIdRef.current !== targetVideoId) return false;
        const matchedHpItems = (directHp.items ?? []).filter(
          (hp) =>
            (extractedImdb && hp.imdbId?.toLowerCase() === extractedImdb.toLowerCase()) ||
            isStrictTitleMatch(hp.title, targetVideoTitle)
        );
        const hpPool = matchedHpItems.length > 0 ? matchedHpItems : (directHp.items ?? []).slice(0, 1);
        const altServers = [
          ...hpPool.flatMap((hp) => hp.servers ?? []),
          ...iaMirrors,
        ];
        if (altServers.length === 0) return false;
        setResolvedServers((prev) => {
          const map = new Map<string, EmbedServer>();
          for (const s of prev) map.set(s.embedUrl, s);
          for (const s of altServers) {
            if (!map.has(s.embedUrl)) map.set(s.embedUrl, s);
          }
          return Array.from(map.values());
        });
        if (forceSwitch) {
          const nonBlocked =
            altServers.find(
              (s) =>
                !autoBlockedIdsRef.current.has(s.id) &&
                !autoBlockedIdsRef.current.has(s.embedUrl)
            ) ?? altServers[0];
          setSelectedServerId(nonBlocked.id);
          setEmbedBlocked(false);
          setFallbackNotice('Loaded working mirror from HDPlay4u.');
        }
        return true;
      };

      try {
        const params = new URLSearchParams();
        params.set('url', server.sourceUrl || server.embedUrl);
        params.set('title', targetVideoTitle);
        params.set('category', video.category);
        params.set('saver', saverFlag ? '1' : '0');
        params.set('codecs', caps.preferredCodecsParam);
        if (extractedImdb) params.set('imdbId', extractedImdb.toLowerCase());
        if (forceFindMirrors) params.set('findMirrors', '1');

        const res = await fetch(apiUrl(`/api/stream/resolve?${params.toString()}`), {
          signal: AbortSignal.timeout(7000),
        });
        if (activeVideoIdRef.current !== targetVideoId) return;
        if (!res.ok) {
          await tryHdPlayClientFallback(forceFindMirrors);
          return;
        }
        const data = (await res.json()) as {
          embedAllowed?: boolean;
          reason?: string;
          directServers?: EmbedServer[];
          backupServers?: EmbedServer[];
        };
        if (activeVideoIdRef.current !== targetVideoId) return;

        const incoming = [
          ...(Array.isArray(data.directServers) ? data.directServers : []),
          ...(Array.isArray(data.backupServers) ? data.backupServers : []),
        ].filter((s) => !/youtube(?:-nocookie)?\.com|youtu\.be/i.test(s.embedUrl));

        if (incoming.length > 0) {
          setResolvedServers((prev) => {
            const map = new Map<string, EmbedServer>();
            for (const s of prev) map.set(s.embedUrl, s);
            for (const s of incoming) {
              if (!map.has(s.embedUrl)) map.set(s.embedUrl, s);
            }
            return Array.from(map.values());
          });
        }

        // Persist atomic same-movie repair into shared catalog only when user explicitly taps Auto-Fix
        if (forceFindMirrors) {
          void fetch(apiUrl('/api/movies/repair'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: video.id,
              title: targetVideoTitle,
              category: video.category,
              imdbId: extractedImdb,
              currentUrl: server.embedUrl || server.sourceUrl,
              posterUrl: video.posterUrl,
              year: video.year,
            }),
          })
            .then((r) => (r.ok ? r.json() : null))
            .then((repData: { ok?: boolean; item?: VideoItem; servers?: EmbedServer[] } | null) => {
              if (!repData?.ok || activeVideoIdRef.current !== targetVideoId) return;
              if (Array.isArray(repData.servers) && repData.servers.length > 0) {
                setResolvedServers((prev) => {
                  const map = new Map<string, EmbedServer>();
                  for (const s of prev) map.set(s.embedUrl, s);
                  for (const s of repData.servers!) {
                    if (!map.has(s.embedUrl)) map.set(s.embedUrl, s);
                  }
                  return Array.from(map.values());
                });
              }
              if (repData.item && onRepairMovieItem) {
                onRepairMovieItem(repData.item);
              }
            })
            .catch(() => {});
        }

        const inSandbox = isRunningInSandboxedIframe();
        const freshDirect = data.directServers?.find(
          (d) => !autoBlockedIdsRef.current.has(d.id) && !autoBlockedIdsRef.current.has(d.embedUrl)
        );

        const shouldAutoSwitch =
          forceFindMirrors ||
          data.embedAllowed === false ||
          (inSandbox && isKnownSandboxBlockingEmbed(server.embedUrl)) ||
          (server.kind === 'iframe' && Boolean(freshDirect) && !autoBlockedIdsRef.current.has(freshDirect!.id));

        if (shouldAutoSwitch) {
          const directPool = (data.directServers ?? []).filter(
            (d) =>
              d.embedUrl !== server.embedUrl &&
              !autoBlockedIdsRef.current.has(d.id) &&
              !autoBlockedIdsRef.current.has(d.embedUrl)
          );
          const bestDirect =
            [...directPool].sort(
              (a, b) => scoreDirectServerForSaver(a, saverFlag) - scoreDirectServerForSaver(b, saverFlag)
            )[0] ?? (freshDirect && freshDirect.embedUrl !== server.embedUrl ? freshDirect : undefined);
          const blockedHost = (() => {
            try {
              return new URL(server.embedUrl, window.location.origin).hostname.replace(/^www\./, '').toLowerCase();
            } catch {
              return (server.sourceHost || '').toLowerCase();
            }
          })();
          const bestNonYtBackup = data.backupServers?.find((b) => {
            if (/youtube(?:-nocookie)?\.com|youtu\.be/i.test(b.embedUrl)) return false;
            if (autoBlockedIdsRef.current.has(b.id) || autoBlockedIdsRef.current.has(b.embedUrl)) return false;
            if (inSandbox && isKnownSandboxBlockingEmbed(b.embedUrl)) return false;
            if (data.embedAllowed === false && blockedHost) {
              try {
                const candHost = new URL(b.embedUrl, window.location.origin).hostname.replace(/^www\./, '').toLowerCase();
                if (candHost === blockedHost) return false;
              } catch {
                // Keep candidate if URL is relative
              }
            }
            return true;
          });
          const bestBackup =
            bestNonYtBackup ??
            (inSandbox
              ? data.backupServers?.find((b) => !isKnownSandboxBlockingEmbed(b.embedUrl))
              : data.backupServers?.[0]);
          const nextPick = bestDirect ?? bestBackup;

          if (nextPick) {
            setSelectedServerId(nextPick.id);
            setEmbedBlocked(false);
            if (forceFindMirrors || bestDirect) {
              setFallbackNotice(
                bestDirect
                  ? 'Switched to Fast Direct Low-MB Stream.'
                  : data.reason || 'Auto-Fixed Same Movie · Switched to working Mirror Server.'
              );
            }
          } else {
            const recovered = await tryHdPlayClientFallback(true);
            if (!recovered && (data.embedAllowed === false || (inSandbox && isKnownSandboxBlockingEmbed(server.embedUrl)))) {
              setEmbedBlocked(true);
              setFallbackNotice('Primary stream unavailable; paste a Direct MP4 / M3U8 link or retry Auto-Fix.');
            }
          }
        }
      } catch {
        // When backend URL is unreachable (e.g. standalone APK offline from cloud server), fetch directly from HDPlay4u
        await tryHdPlayClientFallback(forceFindMirrors);
      } finally {
        if (activeVideoIdRef.current === targetVideoId) {
          setResolvingMirror(false);
        }
      }
    },
    [video.id, video.title, video.category, video.imdbId, video.posterUrl, video.year, dataSaver, scoreDirectServerForSaver, onRepairMovieItem]
  );

  useEffect(() => {
    if (!activeServer) {
      closeNativeYoutubePlayer();
      return;
    }
    if (activeServer.kind !== 'iframe') {
      closeNativeYoutubePlayer();
      return;
    }
    if (isLiveSportsMatch || /\/api\/sports\/embed\b/i.test(activeServer.embedUrl)) {
      closeNativeYoutubePlayer();
      return;
    }
    if (checkedServerIdsRef.current.has(activeServer.id)) return;
    checkedServerIdsRef.current.add(activeServer.id);
    // For HDPlay4u embeds, also fetch strictly title-matched working mirrors in background
    const isHp = /(?:^|\.)hdplay4u\.[a-z.]{2,}/i.test(activeServer.embedUrl);
    void runStreamResolver(activeServer, false);
    if (isHp) {
      const targetVideoId = video.id;
      const cleanTitle = sanitizeDisplayTitle(video.title).replace(/\([^)]*\)/g, ' ').trim();
      if (cleanTitle.length >= 2) {
        void searchArchiveHindiDirectFallback(cleanTitle, 2).then((iaMirrors) => {
          if (iaMirrors.length === 0 || activeVideoIdRef.current !== targetVideoId) return;
          setResolvedServers((prev) => {
            const map = new Map<string, EmbedServer>();
            for (const s of prev) map.set(s.embedUrl, s);
            for (const s of iaMirrors) {
              if (!map.has(s.embedUrl)) map.set(s.embedUrl, s);
            }
            return Array.from(map.values());
          });
        });
      }
    }
  }, [activeServer, runStreamResolver, video.id, video.title, isLiveSportsMatch]);

  // Resolve managed Vega/FilmyFly/HDHub4u proxy streams quietly in background without resetting the active iframe
  useEffect(() => {
    if (!activeServer) return;
    const isManaged =
      activeServer.embedUrl.startsWith('/api/vegamovies/stream') ||
      activeServer.embedUrl.startsWith('/api/filmyfly/stream') ||
      activeServer.embedUrl.startsWith('/api/hdhub4u/stream');
    if (!isManaged) return;
    if (checkedServerIdsRef.current.has(`fast:${activeServer.id}`)) return;
    checkedServerIdsRef.current.add(`fast:${activeServer.id}`);
    void runStreamResolver(activeServer, false);
    const targetVideoId = video.id;
    const targetVideoTitle = video.title;
    const cleanTitle = sanitizeDisplayTitle(targetVideoTitle).replace(/\([^)]*\)/g, ' ').trim();
    if (cleanTitle.length < 2) return;
    let cancelled = false;
    void Promise.all([
      fetchDirectHdPlayFallback({ q: cleanTitle, page: 1 }),
      searchArchiveHindiDirectFallback(cleanTitle, 2),
    ]).then(([hp, ia]) => {
      if (cancelled || activeVideoIdRef.current !== targetVideoId) return;
      const matchedHpServers = (hp.items ?? [])
        .filter((it) => isStrictTitleMatch(it.title, targetVideoTitle))
        .flatMap((it) => it.servers ?? []);
      const incoming = [...matchedHpServers, ...ia];
      if (incoming.length === 0) return;
      setResolvedServers((prev) => {
        const map = new Map<string, EmbedServer>();
        for (const s of prev) map.set(s.embedUrl, s);
        for (const s of incoming) {
          if (!map.has(s.embedUrl)) map.set(s.embedUrl, s);
        }
        return Array.from(map.values());
      });
    });
    return () => {
      cancelled = true;
    };
  }, [activeServer, allServers.length, runStreamResolver, video.id, video.title]);

  // Fetch Netflix/JioHotstar movie metadata: IMDb rating, backdrop, plot, director & actor photos
  useEffect(() => {
    // Never run movie IMDb/OMDb lookup on live sports matches (avoids wrong posters like unrelated films!)
    if (isLiveSportsMatch) {
      setMovieDetails(null);
      return;
    }
    let cancelled = false;
    const cleanTitle = sanitizeDisplayTitle(video.title).trim();
    if (!cleanTitle || cleanTitle.length < 2) return;
    const params = new URLSearchParams();
    params.set('title', cleanTitle);
    if (video.year) params.set('year', video.year);
    const extractedImdb =
      video.imdbId ||
      video.id.match(/^(?:hp4u|tp|imdb)-(tt\d{6,10})/i)?.[1] ||
      video.servers.map((s) => (s.embedUrl || s.sourceUrl || '').match(/\b(tt\d{6,10})\b/i)?.[1]).find(Boolean);
    if (extractedImdb) params.set('imdbId', extractedImdb.toLowerCase());

    void fetch(apiUrl(`/api/movie/details?${params.toString()}`), {
      signal: AbortSignal.timeout(9000),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: {
        imdbId?: string;
        rating?: string;
        votes?: string;
        plot?: string;
        director?: string;
        runtime?: string;
        genres?: string[];
        posterUrl?: string;
        backdropUrl?: string;
        cast?: string;
        castProfiles?: CastMember[];
      } | null) => {
        if (cancelled || !data) return;
        setMovieDetails(data);
        if (
          onRepairMovieItem &&
          ((data.rating && !video.rating) ||
            (data.imdbId && !video.imdbId) ||
            (data.posterUrl && !video.posterUrl) ||
            (data.castProfiles && data.castProfiles.length > 0 && !(video.castProfiles?.length)))
        ) {
          onRepairMovieItem({
            ...video,
            imdbId: video.imdbId || data.imdbId,
            rating: video.rating || data.rating,
            votes: video.votes || data.votes,
            director: video.director || data.director,
            cast: video.cast || data.cast,
            castProfiles: video.castProfiles?.length ? video.castProfiles : data.castProfiles,
            posterUrl: video.posterUrl || data.posterUrl,
            backdropUrl: video.backdropUrl || data.backdropUrl,
            description: video.description || data.plot || video.description,
          });
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [video.id, video.title, video.year, video.imdbId, isLiveSportsMatch]);

  // Listen for live sports Language/Feed & Quality metadata from /api/sports/embed iframe
  useEffect(() => {
    if (!isLiveSportsMatch) {
      setSportsStreams([]);
      setSportsQualities([]);
      return;
    }
    const handleSportsMsg = (ev: MessageEvent) => {
      const data = ev.data;
      if (!data || typeof data.type !== 'string') return;
      if (data.type === 'cinepulse:sports-streams' && Array.isArray(data.streams)) {
        setSportsStreams(
          data.streams
            .filter((s: unknown): s is { index: number; title: string } =>
              Boolean(s && typeof (s as { index?: unknown }).index === 'number')
            )
            .map((s: { index: number; title: string }) => ({
              index: s.index,
              title: String(s.title || `Feed ${s.index + 1}`),
            }))
        );
        if (typeof data.activeIndex === 'number' && data.activeIndex >= 0) {
          setActiveSportsStreamIdx(data.activeIndex);
        }
      } else if (data.type === 'cinepulse:sports-qualities' && Array.isArray(data.heights)) {
        setSportsQualities(
          data.heights.map((h: unknown) => Number(h)).filter((h: number) => h >= 144)
        );
      }
    };
    window.addEventListener('message', handleSportsMsg);
    return () => window.removeEventListener('message', handleSportsMsg);
  }, [isLiveSportsMatch, video.id]);

  // Fetch YouTube-style category & keyword related items in background
  useEffect(() => {
    let cancelled = false;
    const loadRelated = async () => {
      setRelatedLoading(true);
      try {
        const params = new URLSearchParams();
        params.set('category', video.category);
        params.set('title', video.title);
        params.set('excludeId', video.id);
        const res = await fetch(apiUrl(`/api/related?${params.toString()}`));
        if (!res.ok) return;
        const data = (await res.json()) as { items?: VideoItem[] };
        if (!cancelled && Array.isArray(data.items)) {
          setRemoteRelated(
            data.items.filter((it) => isHindiCinemaVideo(it) && !isNonMovieTrailerOrNewsTitle(it.title))
          );
        }
      } catch {
        // Local catalog similarity still renders instantly
      } finally {
        if (!cancelled) setRelatedLoading(false);
      }
    };
    void loadRelated();
    return () => {
      cancelled = true;
    };
  }, [video.id, video.category, video.title]);

  // Combine local category/keyword similarity + live fetched related items
  const relatedItems = useMemo(() => {
    const titleTokens = new Set(
      sanitizeDisplayTitle(video.title)
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !RELATED_STOP_WORDS.has(w))
    );
    const isSong = video.category.toLowerCase().includes('song');

    const scoredLocal = relatedCatalog
      .filter(
        (item) =>
          item.id !== video.id &&
          item.published !== false &&
          isHindiCinemaVideo(item) &&
          !isNonMovieTrailerOrNewsTitle(item.title)
      )
      .map((item) => {
        let score = 0;
        if (item.category === video.category) score += 12;
        else if (isSong && item.category.toLowerCase().includes('song')) score += 5;
        else if (
          (video.category === 'Series' || video.category === 'Sci-Fi') &&
          (item.category === 'Hindi Dub' || item.category === 'Series' || item.category === 'Sci-Fi')
        ) {
          score += 3;
        }
        const hay = `${item.title} ${item.description}`.toLowerCase();
        for (const tok of titleTokens) {
          if (hay.includes(tok)) score += 4;
        }
        return { item, score };
      })
      .filter((entry) => entry.score >= 5)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.item);

    const map = new Map<string, VideoItem>();
    for (const item of scoredLocal) map.set(item.id, item);
    for (const item of remoteRelated) {
      if (item.id !== video.id && !map.has(item.id)) map.set(item.id, item);
    }
    return Array.from(map.values()).slice(0, 16);
  }, [relatedCatalog, remoteRelated, video.id, video.category, video.title]);

  const handleAttachCustomDirectUrl = (e: FormEvent) => {
    e.preventDefault();
    setCustomDirectError(null);
    const parsed = parseEmbedInput(customDirectUrl);
    if (!parsed.ok) {
      setCustomDirectError(parsed.error);
      return;
    }

    const srvId = `srv-custom-direct-${Date.now().toString(36)}`;
    const newSrv: EmbedServer = {
      id: srvId,
      label: parsed.kind === 'video' ? 'Direct Link · HD' : 'Backup Embed · HD',
      embedUrl: parsed.embedUrl,
      sourceUrl: parsed.sourceUrl,
      sourceHost: parsed.sourceHost,
      kind: parsed.kind,
      quality: 'HD',
    };
    setResolvedServers((prev) => [newSrv, ...prev]);
    setSelectedServerId(srvId);
    setProxyFallbackUrl(null);
    setEmbedBlocked(false);
    setFallbackNotice(`Playing attached ${parsed.kind === 'video' ? 'Direct Stream' : 'Backup Link'}.`);
    setShowDirectInput(false);
    setCustomDirectUrl('');

    if (parsed.kind === 'iframe') {
      void runStreamResolver(newSrv, false);
    }
  };

  const handleVideoElementError = useCallback(() => {
    if (!activeServer || activeServer.kind !== 'video') return;
    if (stallTimerRef.current !== null) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
    if (loadWatchdogRef.current !== null) {
      window.clearTimeout(loadWatchdogRef.current);
      loadWatchdogRef.current = null;
    }
    setIsBuffering(false);
    const raw = resolveMediaUrl(activeServer.embedUrl);
    // Step 1a: In native APK, if the phone's 127.0.0.1 local proxy failed (e.g. ISP/geo block or HTTP error), retry through the cloud backend
    if (
      !proxyFallbackUrl &&
      raw.startsWith('http://127.0.0.1:') &&
      activeServer.embedUrl.startsWith('/api/')
    ) {
      if (videoElRef.current && videoElRef.current.currentTime > 2) {
        pendingResumeSecRef.current = videoElRef.current.currentTime;
      }
      setProxyFallbackUrl(apiUrl(activeServer.embedUrl));
      setFallbackNotice('Switching stream from local device proxy to CinePulse Cloud Server...');
      return;
    }
    // Step 1b: If direct external HTTPS video failed CORS/playback, auto-retry through our SSRF-safe range proxy (never double-proxy /api/stream/*)
    if (
      !proxyFallbackUrl &&
      /^https?:\/\//i.test(raw) &&
      !raw.includes('/api/stream/proxy') &&
      !raw.includes('/api/stream/dm-hls/') &&
      !raw.includes('/api/stream/vidaraa/') &&
      !raw.includes('/api/stream/hdplay/') &&
      !raw.includes('/api/vegamovies/stream') &&
      !raw.includes('/api/filmyfly/stream') &&
      !raw.includes('/api/hdhub4u/stream') &&
      !raw.startsWith('http://127.0.0.1:')
    ) {
      if (videoElRef.current && videoElRef.current.currentTime > 2) {
        pendingResumeSecRef.current = videoElRef.current.currentTime;
      }
      setProxyFallbackUrl(apiUrl(`/api/stream/proxy?url=${encodeURIComponent(raw)}`));
      setFallbackNotice('Direct CDN blocked cross-origin access — streaming through CinePulse Proxy.');
      return;
    }
    autoBlockedIdsRef.current.add(activeServer.id);
    autoBlockedIdsRef.current.add(activeServer.embedUrl);
    if (autoHopCountRef.current >= 3) {
      setEmbedBlocked(true);
      setFallbackNotice('Slow or unavailable stream — tap Auto-Fix Same Movie or choose another server.');
      return;
    }
    autoHopCountRef.current += 1;
    // Step 2: Try next available server in allServers (for live matches, NEVER auto-jump onto a wrong 24x7 TV channel!)
    const currentIdx = allServers.findIndex((s) => s.id === activeServer.id);
    const nextServer = isLiveSportsMatch
      ? allServers.find(
          (s, idx) =>
            idx !== currentIdx &&
            !isFallbackTvServer(s) &&
            !autoBlockedIdsRef.current.has(s.id) &&
            !autoBlockedIdsRef.current.has(s.embedUrl)
        )
      : allServers.find(
          (s, idx) =>
            idx !== currentIdx &&
            s.kind === 'video' &&
            !autoBlockedIdsRef.current.has(s.id) &&
            !autoBlockedIdsRef.current.has(s.embedUrl)
        ) ??
        allServers.find(
          (s, idx) =>
            idx !== currentIdx &&
            !autoBlockedIdsRef.current.has(s.id) &&
            !autoBlockedIdsRef.current.has(s.embedUrl) &&
            !/youtube(?:-nocookie)?\.com|youtu\.be/i.test(s.embedUrl)
        );
    if (nextServer) {
      if (videoElRef.current && videoElRef.current.currentTime > 2) {
        pendingResumeSecRef.current = videoElRef.current.currentTime;
      }
      setProxyFallbackUrl(null);
      setSelectedServerId(nextServer.id);
      setFallbackNotice(
        isLiveSportsMatch
          ? `Switched to exact match feed (${nextServer.kind === 'iframe' ? 'Mini Browser' : 'HLS'}).`
          : `Switched automatically to faster mirror (${nextServer.quality || 'HD'}).`
      );
    } else if (isLiveSportsMatch) {
      setEmbedBlocked(true);
      setFallbackNotice('Exact match stream blocked on this network — tap Open Mini Browser or Verify Stream below.');
    } else {
      void runStreamResolver(activeServer, true);
    }
  }, [activeServer, proxyFallbackUrl, allServers, runStreamResolver, isLiveSportsMatch, isFallbackTvServer]);

  // Active cues for chosen dubbing language
  const activeCues: SubtitleCue[] | null = useMemo(() => {
    if (selectedLang === 'en') return null;
    if (uploadedCues && uploadedSrtName) {
      return translatedCache[`upload:${selectedLang}`] ?? uploadedCues;
    }
    if (video.id === 'open-sintel' && DEMO_SINTEL_CUES[selectedLang]) {
      return DEMO_SINTEL_CUES[selectedLang];
    }
    return translatedCache[`auto:${selectedLang}`] ?? null;
  }, [selectedLang, uploadedCues, uploadedSrtName, video.id, translatedCache]);

  const activeSubtitle = useMemo(() => {
    if (!activeCues) return null;
    return (
      activeCues.find(
        (c) => currentTimeSec >= c.startSec - 0.08 && currentTimeSec <= c.endSec + 0.4
      ) ?? null
    );
  }, [activeCues, currentTimeSec]);

  useEffect(() => {
    const el = videoElRef.current;
    if (!el) return;
    el.muted = false;
    el.volume = selectedLang !== 'en' && activeCues ? (duckOriginal ? 0.1 : 1.0) : 1.0;
  }, [selectedLang, activeCues, duckOriginal]);

  const tryPlayUnmuted = useCallback((el: HTMLVideoElement | null) => {
    if (!el) return;
    el.muted = false;
    el.volume = selectedLang !== 'en' && activeCues ? (duckOriginal ? 0.1 : 1.0) : 1.0;
    const promise = el.play();
    if (promise && typeof promise.then === 'function') {
      promise
        .then(() => {
          setNeedsSoundTap(false);
        })
        .catch(() => {
          // If unmuted autoplay is blocked by WebView/Chrome policy, start playback muted and show unmute tap pill
          el.muted = true;
          const mutedAttempt = el.play();
          if (mutedAttempt && typeof mutedAttempt.catch === 'function') {
            mutedAttempt.catch(() => {});
          }
          setNeedsSoundTap(true);
        });
    }
  }, [selectedLang, activeCues, duckOriginal]);

  const speakCueWithLipSync = useCallback(
    (cue: SubtitleCue, langCode: string) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(cue.spokenText);
      utterance.lang = getBcp47ForLang(langCode);
      utterance.pitch = getVoicePitchForSpeaker(cue.speaker);
      utterance.rate = lipMatchEnabled
        ? computeLipSyncRate(cue.spokenText, cue.startSec, cue.endSec, 1.0)
        : 1.0;
      const voice = pickDeviceVoice(langCode, cue.speaker);
      if (voice) utterance.voice = voice;
      window.speechSynthesis.speak(utterance);
    },
    [lipMatchEnabled]
  );

  const handleVideoTimeUpdate = () => {
    const el = videoElRef.current;
    if (!el) return;
    const t = el.currentTime;
    setCurrentTimeSec(t);
    onPlaybackTick?.(t, activeServer?.id);

    if (Math.abs(t - lastHistoryWriteSecRef.current) >= 5) {
      lastHistoryWriteSecRef.current = t;
      recordWatchHistory(video, t, Number.isFinite(el.duration) ? el.duration : undefined);
    }

    if (el.paused || !activeCues || selectedLang === 'en') return;

    const idx = activeCues.findIndex(
      (cue) => t >= cue.startSec - 0.08 && t <= Math.max(cue.endSec + 0.15, cue.startSec + 1.2)
    );

    if (idx !== -1 && idx !== lastTriggeredIdxRef.current) {
      lastTriggeredIdxRef.current = idx;
      speakCueWithLipSync(activeCues[idx], selectedLang);
      return;
    }

    if (
      lastTriggeredIdxRef.current !== -1 &&
      activeCues[lastTriggeredIdxRef.current] &&
      t > activeCues[lastTriggeredIdxRef.current].endSec + 0.45 &&
      idx === -1
    ) {
      window.speechSynthesis?.cancel();
    }
  };

  const handleSelectLanguage = async (langCode: string) => {
    setDubError(null);
    stopSpeech();

    if (langCode === 'en') {
      setSelectedLang('en');
      return;
    }

    if (!activeServer || activeServer.kind !== 'video') {
      if (dubReadyServer) {
        setSelectedServerId(dubReadyServer.id);
      } else {
        setDubError(
          'External iframes restrict audio dubbing. Switch to a Direct Video server or open Dub Studio.'
        );
        return;
      }
    }

    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setDubError('Browser speech synthesis is unavailable in this environment.');
      return;
    }

    const prime = new SpeechSynthesisUtterance(' ');
    prime.volume = 0;
    window.speechSynthesis.speak(prime);

    if (!uploadedCues && video.id === 'open-sintel' && DEMO_SINTEL_CUES[langCode]) {
      setSelectedLang(langCode);
      void videoElRef.current?.play().catch(() => {});
      return;
    }

    if (uploadedCues) {
      const cacheKey = `upload:${langCode}`;
      if (!translatedCache[cacheKey]) {
        setTranslatingLang(langCode);
        try {
          const translated = await translateSubtitleCues(uploadedCues, langCode);
          setTranslatedCache((prev) => ({ ...prev, [cacheKey]: translated }));
        } finally {
          setTranslatingLang(null);
        }
      }
      setSelectedLang(langCode);
      void videoElRef.current?.play().catch(() => {});
      return;
    }

    const autoKey = `auto:${langCode}`;
    if (translatedCache[autoKey]) {
      setSelectedLang(langCode);
      void videoElRef.current?.play().catch(() => {});
      return;
    }

    setTranslatingLang(langCode);
    try {
      let baseCues = archiveBaseCues;
      if (!baseCues && video.srtUrl) {
        const srtRes = await fetch(
          apiUrl(`/api/dub/archive-srt?url=${encodeURIComponent(video.srtUrl)}`)
        );
        if (srtRes.ok) {
          const rawSrt = await srtRes.text();
          const parsed = parseSrtOrVtt(rawSrt);
          if (parsed.length > 0) {
            baseCues = parsed;
            setArchiveBaseCues(parsed);
          }
        }
      }

      if (!baseCues) {
        baseCues = STARTER_BASE_ENGLISH_CUES[video.id] ?? null;
      }

      if (!baseCues || baseCues.length === 0) {
        setDubError(
          'No built-in subtitle track for this title yet. Click "Load .SRT / .VTT" below to translate & dub any subtitle file.'
        );
        return;
      }

      const translated = await translateSubtitleCues(baseCues, langCode);
      setTranslatedCache((prev) => ({ ...prev, [autoKey]: translated }));
      setSelectedLang(langCode);
      void videoElRef.current?.play().catch(() => {});
    } catch {
      setDubError('Unable to prepare translated voice track. Try loading a local .srt file.');
    } finally {
      setTranslatingLang(null);
    }
  };

  const handleSubtitleUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      const parsed = parseSrtOrVtt(reader.result);
      if (parsed.length === 0) {
        setDubError('Could not read valid timestamps from that .srt or .vtt file.');
        return;
      }
      setUploadedCues(parsed);
      setUploadedSrtName(file.name);
      setTranslatedCache({});
      setSelectedLang('en');
      setDubError(null);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleMobileDownload = async (mode: 'phone' | 'offline') => {
    if (downloadBusy) return;
    setDownloadBusy(true);
    setDownloadProgress({
      status: 'resolving',
      percent: 0,
      label: 'Checking direct MP4 file...',
    });

    try {
      const resolved = await resolveVideoDownload({
        url: activeServer?.sourceUrl || activeServer?.embedUrl || video.servers[0]?.embedUrl,
        title: video.title,
        category: video.category,
        knownServers: allServers,
        knownDownloads: video.downloads,
      });

      if (!resolved.downloadable || !resolved.directUrl) {
        setDownloadProgress({
          status: 'error',
          percent: 0,
          label:
            resolved.reason ||
            'No direct MP4 file found for this external embed. OpenTube, Archive, and direct MP4 titles save straight to phone.',
        });
        return;
      }

      if (mode === 'offline') {
        const res = await saveOfflineCopy(video, resolved.directUrl, (info) =>
          setDownloadProgress(info)
        );
        if (res.ok) {
          setOfflineCached(true);
          onOfflineVaultChanged?.();
          const url = await getOfflinePlaybackBlobUrl(video.id);
          if (url) setOfflineBlobUrl(url);
        }
        setDownloadProgress({
          status: res.ok ? 'completed' : 'error',
          percent: res.ok ? 100 : 0,
          label: res.message,
        });
      } else {
        const res = await downloadToPhoneFiles({
          directUrl: resolved.directUrl,
          title: video.title,
          filename: resolved.filename,
          onProgress: (info) => setDownloadProgress(info),
        });
        setDownloadProgress({
          status: res.ok ? 'completed' : 'error',
          percent: res.ok ? 100 : 0,
          label: res.message,
        });
      }
    } catch {
      setDownloadProgress({
        status: 'error',
        percent: 0,
        label: 'Download failed. Check connection and retry.',
      });
    } finally {
      setDownloadBusy(false);
    }
  };

  const handleSeekBy = (deltaSec: number) => {
    const el = videoElRef.current;
    if (!el) return;
    const dur = Number.isFinite(el.duration) ? el.duration : el.currentTime + 60;
    el.currentTime = Math.max(0, Math.min(dur, el.currentTime + deltaSec));
  };

  const handleCycleSpeed = () => {
    const speeds = [0.75, 1, 1.25, 1.5, 2];
    const next = speeds[(speeds.indexOf(playbackSpeed) + 1) % speeds.length] ?? 1;
    setPlaybackSpeed(next);
    if (videoElRef.current) {
      videoElRef.current.playbackRate = next;
    }
  };

  const handleTogglePiP = async () => {
    if (enterNativeSystemPip()) {
      return;
    }
    const el = videoElRef.current as
      | (HTMLVideoElement & {
          requestPictureInPicture?: () => Promise<unknown>;
        })
      | null;
    if (el) {
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
          return;
        } else if (el.requestPictureInPicture) {
          await el.requestPictureInPicture();
          return;
        }
      } catch {
        // Fall through to mini pop fallback
      }
    }
    if (onMinimizeToPop) {
      const resumeTime = videoElRef.current?.currentTime ?? currentTimeSec;
      stopSpeech();
      closeNativeYoutubePlayer();
      exitFullDisplay();
      onMinimizeToPop({
        video,
        serverId: activeServer?.id,
        seekSec: resumeTime > 1 ? resumeTime : undefined,
      });
    }
  };

  const [localSlowNet, setLocalSlowNet] = useState(false);
  const effectivePlayerSaver = Boolean(dataSaver || localSlowNet);

  const rawResolvedDirectUrl = proxyFallbackUrl ?? (activeServer ? resolveMediaUrl(activeServer.embedUrl) : '');
  const resolvedDirectUrl =
    effectivePlayerSaver &&
    (rawResolvedDirectUrl.includes('/api/stream/dm-hls/') ||
      rawResolvedDirectUrl.includes('/api/stream/vidaraa/') ||
      rawResolvedDirectUrl.includes('/api/stream/hdplay/')) &&
    !rawResolvedDirectUrl.includes('saver=')
      ? `${rawResolvedDirectUrl}${rawResolvedDirectUrl.includes('?') ? '&' : '?'}saver=1`
      : rawResolvedDirectUrl;
  // Play locally downloaded copy instantaneously whenever available (0ms startup, zero data)
  const activeDirectSrc = offlineBlobUrl || resolvedDirectUrl;
  const isActiveDirectHls = activeServer?.kind === 'video' && isHlsStreamUrl(activeDirectSrc);

  useHlsVideo(
    videoElRef,
    activeDirectSrc,
    activeServer?.kind === 'video',
    handleVideoElementError,
    {
      dataSaver: effectivePlayerSaver,
      selectedLevel: selectedHlsLevel,
      onLevelsLoaded: (levels) => setHlsLevels(levels),
      onActiveLevelChanged: (lvl) => setActiveHlsLevel(lvl),
    }
  );

  // Switchable MP4 / Video server quality choices (when non-HLS or multiple servers exist)
  const directVideoServers = useMemo(() => {
    const vids = allServers.filter(
      (s) => s.kind === 'video' && !autoBlockedIdsRef.current.has(s.id)
    );
    return vids.sort((a, b) => inferServerQualityRank(b) - inferServerQualityRank(a));
  }, [allServers, inferServerQualityRank]);

  const handleSelectServerWithResume = useCallback((srv: EmbedServer, autoSelected = false) => {
    stopSpeech();
    closeNativeYoutubePlayer();
    if (videoElRef.current && videoElRef.current.currentTime > 2) {
      pendingResumeSecRef.current = videoElRef.current.currentTime;
    }
    setProxyFallbackUrl(null);
    setEmbedBlocked(false);
    setQualityAutoMode(autoSelected);
    setSelectedServerId(srv.id);
    setQualityMenuOpen(false);
    if (srv.kind !== 'video') setSelectedLang('en');
  }, [stopSpeech]);

  // Watchdog only if direct <video> genuinely fails after generous 3G/4G connect window
  useEffect(() => {
    if (loadWatchdogRef.current !== null) {
      window.clearTimeout(loadWatchdogRef.current);
      loadWatchdogRef.current = null;
    }
    if (!activeServer || activeServer.kind !== 'video') return;
    const isManagedDirect =
      activeServer.embedUrl.startsWith('/api/stream/hdplay/') ||
      activeServer.embedUrl.startsWith('/api/stream/vidaraa/') ||
      activeServer.embedUrl.startsWith('/api/stream/dm-hls/') ||
      activeServer.embedUrl.startsWith('/api/vegamovies/stream') ||
      activeServer.embedUrl.startsWith('/api/filmyfly/stream') ||
      activeServer.embedUrl.startsWith('/api/hdhub4u/stream');
    const slow = isSlowNetworkConnection(dataSaver);
    const watchdogMs = slow ? 9500 : isManagedDirect ? 6500 : 5500;
    loadWatchdogRef.current = window.setTimeout(() => {
      const el = videoElRef.current;
      if (
        el &&
        (el.error !== null || (el.readyState < 2 && el.currentTime === 0))
      ) {
        handleVideoElementError();
      }
    }, watchdogMs);
    return () => {
      if (loadWatchdogRef.current !== null) {
        window.clearTimeout(loadWatchdogRef.current);
        loadWatchdogRef.current = null;
      }
    };
  }, [activeServer, activeDirectSrc, dataSaver, handleVideoElementError]);

  const currentQualityButtonLabel = useMemo(() => {
    if (isActiveDirectHls && hlsLevels.length > 0) {
      if (selectedHlsLevel === -1) {
        const lowestLvl = hlsLevels[hlsLevels.length - 1];
        return lowestLvl ? `Fast (${lowestLvl.height ? `${lowestLvl.height}p` : 'Low'})` : 'Fast (Low)';
      }
      if (selectedHlsLevel === -3) {
        const activeLvl = hlsLevels.find((l) => l.index === activeHlsLevel);
        return activeLvl ? `Auto (${activeLvl.height ? `${activeLvl.height}p` : activeLvl.label})` : 'Auto (HD)';
      }
      const picked = hlsLevels.find((l) => l.index === selectedHlsLevel);
      return picked?.label ?? 'Manual';
    }
    if (activeServer?.kind === 'video') {
      return qualityAutoMode
        ? `Auto (${activeServer.quality || 'HD'})`
        : activeServer.quality || 'HD';
    }
    return 'Auto';
  }, [isActiveDirectHls, hlsLevels, selectedHlsLevel, activeHlsLevel, activeServer, qualityAutoMode]);

  return (
    <section
      aria-label="Video player and details"
      className="rounded-none sm:rounded-2xl border-y sm:border border-zinc-800 bg-zinc-900/90 overflow-hidden w-full"
    >
      {/* Clean Minimal Top Bar: Only Back, Watch Party & Close */}
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-950/75 px-2.5 sm:px-4 py-2">
        <button
          type="button"
          onClick={() => {
            const resumeTime = videoElRef.current?.currentTime ?? currentTimeSec;
            stopSpeech();
            closeNativeYoutubePlayer();
            exitFullDisplay();
            if (onMinimizeToPop) {
              onMinimizeToPop({
                video,
                serverId: activeServer?.id,
                seekSec: resumeTime > 1 ? resumeTime : undefined,
              });
            } else {
              onClose();
            }
          }}
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-600 hover:border-rose-500 transition-colors whitespace-nowrap shrink-0"
          aria-label="Back to browse with mini player"
          title="Back (keeps video playing in top-right popup)"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back</span>
        </button>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              stopSpeech();
              closeNativeYoutubePlayer();
              onStartWatchParty(video);
            }}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-950/45 px-3.5 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-900/60 transition-colors whitespace-nowrap shrink-0"
          >
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Watch Party</span>
          </button>

          <button
            type="button"
            onClick={() => {
              stopSpeech();
              closeNativeYoutubePlayer();
              exitFullDisplay();
              onClose();
            }}
            className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800 hover:text-white transition-colors"
            aria-label="Close video player"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* 16:9 Cinema Stage OR True Edge-to-Edge Full Display / Outside OS PiP */}
      <div
        ref={stageRef}
        onPointerDown={() => {
          if (isFullDisplay) scheduleHideControls();
        }}
        className={
          systemPipActive || isFullDisplay
            ? 'fixed inset-0 z-[999] h-[100dvh] w-screen bg-black flex items-center justify-center overflow-hidden'
            : 'relative aspect-video w-full bg-black overflow-hidden'
        }
      >
        {!activeServer || video.isUnavailable ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-6 text-center">
            <AlertTriangle className="h-10 w-10 text-amber-400" aria-hidden="true" />
            <div className="max-w-md space-y-1.5">
              <h2 className="text-lg font-semibold text-zinc-100">
                {activeServer ? 'Embed Disabled or Marked Unavailable' : 'No Embed Server Configured'}
              </h2>
              <p className="text-sm text-zinc-400 leading-relaxed">
                Tap Auto-Fix above to search backup mirrors or paste a Direct MP4/M3U8 link.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3">
              {activeServer && (
                <button
                  type="button"
                  onClick={() => void runStreamResolver(activeServer, true)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 transition-colors"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Find Backup / Direct Stream</span>
                </button>
              )}
              {video.isUnavailable && (
                <button
                  type="button"
                  onClick={() => onToggleUnavailable(video.id)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-zinc-800 px-4 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-700 transition-colors whitespace-nowrap shrink-0"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Restore Stream</span>
                </button>
              )}
            </div>
          </div>
        ) : activeServer.kind === 'video' ? (
          <>
            <video
              ref={videoElRef}
              key={`${activeServer.id}-${activeDirectSrc}`}
              src={isActiveDirectHls ? undefined : activeDirectSrc}
              poster={derivePrimaryPosterUrl(video, dataSaver) ?? getRealPosterResolveUrl(video)}
              preload="auto"
              autoPlay
              controls={!systemPipActive}
              controlsList="nodownload nofullscreen"
              playsInline
              onLoadedMetadata={() => {
                if (loadWatchdogRef.current !== null) {
                  window.clearTimeout(loadWatchdogRef.current);
                  loadWatchdogRef.current = null;
                }
                const el = videoElRef.current;
                if (!el) return;
                el.playbackRate = playbackSpeed;
                el.muted = false;
                const resumeTarget = pendingResumeSecRef.current;
                if (
                  typeof resumeTarget === 'number' &&
                  resumeTarget > 2 &&
                  Number.isFinite(el.duration) &&
                  resumeTarget < el.duration - 2
                ) {
                  pendingResumeSecRef.current = null;
                  el.currentTime = resumeTarget;
                } else if (
                  !appliedInitialSeekRef.current &&
                  typeof initialSeekSec === 'number' &&
                  initialSeekSec > 5 &&
                  Number.isFinite(el.duration) &&
                  initialSeekSec < el.duration - 8
                ) {
                  appliedInitialSeekRef.current = true;
                  el.currentTime = initialSeekSec;
                }
                tryPlayUnmuted(el);
              }}
              onLoadedData={() => {
                const el = videoElRef.current;
                if (el && el.paused) {
                  tryPlayUnmuted(el);
                }
              }}
              onCanPlay={() => {
                setIsBuffering(false);
                const el = videoElRef.current;
                if (el && el.paused) {
                  tryPlayUnmuted(el);
                }
                if (stallTimerRef.current !== null) {
                  window.clearTimeout(stallTimerRef.current);
                  stallTimerRef.current = null;
                }
                if (loadWatchdogRef.current !== null) {
                  window.clearTimeout(loadWatchdogRef.current);
                  loadWatchdogRef.current = null;
                }
              }}
              onPlaying={() => {
                setIsBuffering(false);
                setNeedsSoundTap(false);
                const el = videoElRef.current;
                if (el && el.muted) {
                  el.muted = false;
                  el.volume = selectedLang !== 'en' && activeCues ? (duckOriginal ? 0.1 : 1.0) : 1.0;
                }
                if (stallTimerRef.current !== null) {
                  window.clearTimeout(stallTimerRef.current);
                  stallTimerRef.current = null;
                }
              }}
              onWaiting={() => {
                setIsBuffering(true);
                if (!qualityAutoMode) return;
                if (stallTimerRef.current !== null) {
                  window.clearTimeout(stallTimerRef.current);
                }
                stallTimerRef.current = window.setTimeout(() => {
                  const el = videoElRef.current;
                  if (el && !el.paused && el.readyState >= 3) {
                    setIsBuffering(false);
                    return;
                  }
                  if (isLiveSportsMatch) {
                    // Never jump from an exact match stream to a different 24x7 TV channel or sport on slow net
                    const exactAlt = allServers.find(
                      (s) =>
                        s.id !== activeServer.id &&
                        !isFallbackTvServer(s) &&
                        !autoBlockedIdsRef.current.has(s.id) &&
                        !autoBlockedIdsRef.current.has(s.embedUrl)
                    );
                    if (exactAlt) {
                      autoBlockedIdsRef.current.add(activeServer.id);
                      autoBlockedIdsRef.current.add(activeServer.embedUrl);
                      handleSelectServerWithResume(exactAlt, true);
                    }
                    return;
                  }
                  const fasterAlternative =
                    directVideoServers.find(
                      (s) =>
                        s.id !== activeServer.id &&
                        !autoBlockedIdsRef.current.has(s.id) &&
                        !autoBlockedIdsRef.current.has(s.embedUrl)
                    ) ??
                    allServers.find(
                      (s) =>
                        s.id !== activeServer.id &&
                        !autoBlockedIdsRef.current.has(s.id) &&
                        !autoBlockedIdsRef.current.has(s.embedUrl) &&
                        !/youtube(?:-nocookie)?\.com|youtu\.be/i.test(s.embedUrl)
                    );
                  if (fasterAlternative) {
                    autoBlockedIdsRef.current.add(activeServer.id);
                    autoBlockedIdsRef.current.add(activeServer.embedUrl);
                    setFallbackNotice('Switched to faster server for smooth playback.');
                    handleSelectServerWithResume(fasterAlternative, true);
                  } else if (activeServer) {
                    void runStreamResolver(activeServer, true);
                  }
                }, isActiveDirectHls ? 5500 : 3200);
              }}
              onTimeUpdate={handleVideoTimeUpdate}
              onError={handleVideoElementError}
              onPause={() => window.speechSynthesis?.cancel()}
              onEnded={() => {
                window.speechSynthesis?.cancel();
                if (autoPlayNext && relatedItems.length > 0 && onPlayVideo) {
                  onPlayVideo(relatedItems[0]);
                }
              }}
              onSeeked={stopSpeech}
              className={`h-full w-full ${fillCover ? 'object-cover' : 'object-contain'}`}
            />

            {needsSoundTap && (
              <div className="absolute inset-0 z-25 flex items-center justify-center bg-black/60 backdrop-blur-[2px]">
                <button
                  type="button"
                  onClick={() => {
                    const el = videoElRef.current;
                    if (!el) return;
                    el.muted = false;
                    el.volume = 1.0;
                    setNeedsSoundTap(false);
                    void el.play().catch(() => {});
                  }}
                  className="inline-flex min-h-[48px] items-center gap-2.5 rounded-full bg-rose-600 px-6 py-3 text-sm font-bold text-white shadow-[0_12px_32px_rgba(225,29,72,0.55)] hover:bg-rose-500 transition-transform active:scale-95"
                >
                  <Volume2 className="h-5 w-5" aria-hidden="true" />
                  <span>Tap to Play with Volume ON</span>
                </button>
              </div>
            )}

            {/* Floating Pro Video Controls (auto-hides cleanly in Full Display after 3.4s or in OS PiP) */}
            {!systemPipActive && (!isFullDisplay || controlsVisible) && (
              <div className="absolute inset-x-3 top-3 z-20 flex flex-wrap items-center justify-between gap-2 pointer-events-none">
                <div className="pointer-events-auto flex items-center gap-2">
                  {isFullDisplay && (
                    <button
                      type="button"
                      onClick={exitFullDisplay}
                      aria-label="Back from full display"
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/20 bg-black/80 px-3 text-[11px] font-semibold text-white hover:bg-rose-600"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Back</span>
                    </button>
                  )}
                </div>

                <div className="pointer-events-auto relative flex flex-wrap items-center justify-end gap-1.5">
                  {/* Auto / Manual Quality Switcher */}
                  {(hlsLevels.length > 1 || directVideoServers.length > 1) && (
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setQualityMenuOpen((o) => !o)}
                        aria-label="Select video quality"
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-amber-500/45 bg-black/85 px-2.5 text-[11px] font-semibold text-amber-200 hover:bg-zinc-800 whitespace-nowrap"
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                        <span>{currentQualityButtonLabel}</span>
                      </button>

                      {qualityMenuOpen && (
                        <div className="absolute right-0 mt-1.5 w-60 rounded-xl border border-white/15 bg-zinc-950/95 p-1.5 shadow-2xl backdrop-blur-md z-40 space-y-1">
                          <div className="flex items-center justify-between px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                            <span>Video Quality</span>
                            <span className="text-emerald-400">
                              {effectivePlayerSaver ? 'AV1/VP9 Saver' : 'Adaptive'}
                            </span>
                          </div>
                          {isActiveDirectHls && hlsLevels.length > 0 ? (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedHlsLevel(-1);
                                  setQualityAutoMode(true);
                                  setQualityMenuOpen(false);
                                }}
                                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                                  selectedHlsLevel === -1
                                    ? 'bg-rose-600 text-white'
                                    : 'text-zinc-200 hover:bg-zinc-800'
                                }`}
                              >
                                <span>Fast Start (Lowest · Instant)</span>
                                {selectedHlsLevel === -1 && <Check className="h-3.5 w-3.5" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedHlsLevel(-3);
                                  setQualityAutoMode(true);
                                  setQualityMenuOpen(false);
                                }}
                                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                                  selectedHlsLevel === -3
                                    ? 'bg-rose-600 text-white'
                                    : 'text-zinc-200 hover:bg-zinc-800'
                                }`}
                              >
                                <span>Auto (HD Adaptive)</span>
                                {selectedHlsLevel === -3 && <Check className="h-3.5 w-3.5" />}
                              </button>
                              {hlsLevels.map((lvl) => (
                                <button
                                  key={`hls-q-${lvl.index}`}
                                  type="button"
                                  onClick={() => {
                                    setSelectedHlsLevel(lvl.index);
                                    setQualityAutoMode(false);
                                    setQualityMenuOpen(false);
                                  }}
                                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                                    selectedHlsLevel === lvl.index
                                      ? 'bg-rose-600 text-white'
                                      : 'text-zinc-200 hover:bg-zinc-800'
                                  }`}
                                >
                                  <span className="truncate">{lvl.label}</span>
                                  <span className="flex items-center gap-1 shrink-0 text-[10px] opacity-80">
                                    {lvl.mbLabel && <span>{lvl.mbLabel.replace(/^(?:AV1|VP9|HEVC)\s*·\s*/i, '')}</span>}
                                    {selectedHlsLevel === lvl.index && <Check className="h-3.5 w-3.5" />}
                                  </span>
                                </button>
                              ))}
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  const slow = isSlowNetworkConnection(dataSaver);
                                  const autoPick = [...directVideoServers].sort(
                                    (a, b) => scoreDirectServerForSaver(a, slow) - scoreDirectServerForSaver(b, slow)
                                  )[0];
                                  if (autoPick) handleSelectServerWithResume(autoPick, true);
                                }}
                                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                                  qualityAutoMode
                                    ? 'bg-rose-600 text-white'
                                    : 'text-zinc-200 hover:bg-zinc-800'
                                }`}
                              >
                                <span>Auto (Low MB · AV1/VP9)</span>
                                {qualityAutoMode && <Check className="h-3.5 w-3.5" />}
                              </button>
                              {directVideoServers.map((srv) => {
                                const active = !qualityAutoMode && activeServer.id === srv.id;
                                const codecTag = srv.codec || detectStreamCodecTag(`${srv.embedUrl} ${srv.label}`);
                                const rank = inferServerQualityRank(srv);
                                const mbHint = estimateHourlyMbLabel(rank, 0, codecTag);
                                return (
                                  <button
                                    key={`mp4-q-${srv.id}`}
                                    type="button"
                                    onClick={() => handleSelectServerWithResume(srv, false)}
                                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                                      active
                                        ? 'bg-rose-600 text-white'
                                        : 'text-zinc-200 hover:bg-zinc-800'
                                    }`}
                                  >
                                    <span className="truncate">
                                      {srv.quality || srv.label}
                                      {codecTag !== 'MP4' ? ` · ${codecTag}` : ''}
                                    </span>
                                    <span className="flex items-center gap-1 shrink-0 text-[10px] opacity-80">
                                      <span>{mbHint.replace(/^(?:AV1|VP9|HEVC)\s*·\s*/i, '')}</span>
                                      {active && <Check className="h-3.5 w-3.5" />}
                                    </span>
                                  </button>
                                );
                              })}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      const nextSlow = !localSlowNet;
                      setLocalSlowNet(nextSlow);
                      if (nextSlow && directVideoServers.length > 1) {
                        const lowest = [...directVideoServers].sort(
                          (a, b) => inferServerQualityRank(a) - inferServerQualityRank(b)
                        )[0];
                        if (lowest && lowest.id !== activeServer?.id) {
                          handleSelectServerWithResume(lowest, true);
                        }
                      }
                    }}
                    title="Force 360p/480p Fast Buffering for slow mobile networks"
                    className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      localSlowNet
                        ? 'border-emerald-400 bg-emerald-600 text-white'
                        : 'border-white/20 bg-black/80 text-zinc-200 hover:bg-zinc-800'
                    }`}
                  >
                    <span>{localSlowNet ? '⚡ Slow-Net ON' : '⚡ Slow-Net'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSeekBy(-10)}
                    aria-label="Rewind 10 seconds"
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/20 bg-black/80 px-2 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>10s</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSeekBy(10)}
                    aria-label="Forward 10 seconds"
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/20 bg-black/80 px-2 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800"
                  >
                    <span>10s</span>
                    <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>

                  <button
                    type="button"
                    onClick={handleCycleSpeed}
                    aria-label="Change playback speed"
                    className="inline-flex min-h-[34px] items-center rounded-lg border border-white/20 bg-black/80 px-2 font-mono-tabular text-[11px] font-semibold text-zinc-100 hover:bg-zinc-800"
                  >
                    {playbackSpeed}x
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleTogglePiP()}
                    aria-label="Picture in Picture"
                    title="Mini Floating Player (PiP)"
                    className="hidden sm:inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/20 bg-black/80 px-2 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800"
                  >
                    <PictureInPicture2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setFillCover((f) => !f)}
                    className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium transition-colors ${
                      fillCover
                        ? 'border-rose-500 bg-rose-600 text-white'
                        : 'border-white/20 bg-black/80 text-zinc-200 hover:bg-zinc-800'
                    }`}
                  >
                    <Expand className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{fillCover ? 'Fill ON' : 'Fill Screen'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={toggleFullDisplay}
                    className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors ${
                      isFullDisplay
                        ? 'border-rose-500 bg-rose-600 text-white'
                        : 'border-white/20 bg-black/80 text-white hover:bg-rose-600'
                    }`}
                  >
                    {isFullDisplay ? (
                      <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>{isFullDisplay ? 'Exit Full' : 'Full Display'}</span>
                  </button>
                </div>
              </div>
            )}

            {isFullDisplay && !controlsVisible && (
              <>
                <div
                  onClick={(e) => {
                    e.stopPropagation();
                    scheduleHideControls();
                  }}
                  aria-hidden="true"
                  className="absolute inset-x-0 top-0 h-11 z-20"
                />
                <div className="absolute right-2.5 top-2.5 z-30 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      scheduleHideControls();
                    }}
                    aria-label="Show player controls"
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-white/20 bg-black/70 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-black/90 backdrop-blur-sm"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Controls</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      exitFullDisplay();
                    }}
                    aria-label="Exit Full Display"
                    className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-rose-500/60 bg-rose-600/90 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500 backdrop-blur-sm"
                  >
                    <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Exit</span>
                  </button>
                </div>
              </>
            )}

            {activeSubtitle && selectedLang !== 'en' && (
              <div className="pointer-events-none absolute inset-x-4 bottom-14 flex justify-center">
                <div className="rounded-xl bg-black/85 px-4 py-2 text-center backdrop-blur-sm border border-zinc-700/60 max-w-xl">
                  <p className="text-sm font-medium text-white">{activeSubtitle.spokenText}</p>
                  <p className="text-[11px] text-zinc-400 mt-0.5">{activeSubtitle.originalText}</p>
                </div>
              </div>
            )}
          </>
        ) : (
          <CleanCinemaFrame
            embedUrl={activeServer.embedUrl}
            title={video.title}
            category={video.category}
            duration={video.duration}
            posterUrl={movieDetails?.backdropUrl || movieDetails?.posterUrl || video.backdropUrl || video.posterUrl}
            dataSaver={dataSaver}
            autoStart={true}
            muted={false}
            volumePercent={100}
            embedBlocked={embedBlocked}
            resolvingMirror={resolvingMirror}
            isFullDisplay={isFullDisplay || systemPipActive}
            controlsVisible={controlsVisible}
            fillCover={fillCover}
            hideNativeOverlay={hideNativeOverlay}
            systemPipActive={systemPipActive}
            onRevealControls={scheduleHideControls}
            onToggleFullDisplay={toggleFullDisplay}
            onToggleFillCover={() => setFillCover((f) => !f)}
            sportsSelectedStreamIndex={isLiveSportsMatch ? activeSportsStreamIdx : null}
            sportsQualityMode={sportsQualityMode}
            sportsAudioLang={cricketLang}
            onSportsStreamsUpdate={(streams, activeIndex) => {
              setSportsStreams(streams);
              setActiveSportsStreamIdx(activeIndex);
            }}
            onSportsQualitiesUpdate={(heights) => {
              setSportsQualities(heights);
            }}
            onFrameMount={(el) => {
              sportsIframeElRef.current = el;
              if (el && isLiveSportsMatch) {
                window.setTimeout(() => {
                  try {
                    el.contentWindow?.postMessage({ type: 'cinepulse:sports-ping' }, '*');
                  } catch {}
                }, 900);
              }
            }}
            onSwitchMirror={() =>
              isLiveSportsMatch
                ? void runLiveMatchVerifier(true)
                : void runStreamResolver(activeServer, true)
            }
            onAutoBlocked={() => {
              if (!activeServer || autoBlockedIdsRef.current.has(activeServer.id)) return;
              autoBlockedIdsRef.current.add(activeServer.id);
              autoBlockedIdsRef.current.add(activeServer.embedUrl);
              if (autoHopCountRef.current >= 2) {
                setEmbedBlocked(true);
                setFallbackNotice('Stream blocked — tap Auto-Fix Same Movie or pick another server.');
                return;
              }
              autoHopCountRef.current += 1;
              const readyDirect = allServers.find(
                (s) =>
                  s.id !== activeServer.id &&
                  s.kind === 'video' &&
                  !autoBlockedIdsRef.current.has(s.id) &&
                  !autoBlockedIdsRef.current.has(s.embedUrl)
              );
              const inSandbox = isRunningInSandboxedIframe();
              const readyNonYt = allServers.find(
                (s) =>
                  s.id !== activeServer.id &&
                  !autoBlockedIdsRef.current.has(s.id) &&
                  !autoBlockedIdsRef.current.has(s.embedUrl) &&
                  !/youtube(?:-nocookie)?\.com|youtu\.be/i.test(s.embedUrl) &&
                  (!inSandbox || !isKnownSandboxBlockingEmbed(s.embedUrl))
              );
              const readyPick = isLiveSportsMatch
                ? allServers.find(
                    (s) =>
                      s.id !== activeServer.id &&
                      !isFallbackTvServer(s) &&
                      !autoBlockedIdsRef.current.has(s.id) &&
                      !autoBlockedIdsRef.current.has(s.embedUrl)
                  )
                : readyDirect ?? readyNonYt;
              if (readyPick) {
                setSelectedServerId(readyPick.id);
                setEmbedBlocked(false);
                setFallbackNotice(
                  isLiveSportsMatch
                    ? 'Switched to verified exact-match stream.'
                    : readyDirect
                    ? 'Primary player blocked in this region — switched to CinePulse Direct Player.'
                    : 'Primary feed blocked — switched automatically to unblocked mirror.'
                );
                return;
              }
              setEmbedBlocked(true);
              setFallbackNotice('Stream unavailable on this host — tap Auto-Fix Same Movie to search backup mirrors.');
            }}
          />
        )}

        {shouldShowPreRoll && !preRollDismissed && adConfig && (
          <div
            role="dialog"
            aria-label="Sponsored Advertisement"
            className="absolute inset-0 z-40 flex flex-col justify-between bg-zinc-950/95 p-4 sm:p-6"
          >
            {adConfig.preRollMediaUrl &&
              (/\.(mp4|webm|mov)(\?.*)?$/i.test(adConfig.preRollMediaUrl) ? (
                <video
                  src={adConfig.preRollMediaUrl}
                  autoPlay
                  muted
                  playsInline
                  loop
                  className="absolute inset-0 h-full w-full object-cover opacity-80"
                />
              ) : (
                <img
                  src={adConfig.preRollMediaUrl}
                  alt={adConfig.preRollTitle}
                  referrerPolicy="no-referrer"
                  className="absolute inset-0 h-full w-full object-cover opacity-80"
                />
              ))}
            <div className="absolute inset-0 bg-gradient-to-t from-black via-black/45 to-black/35" />

            <div className="relative z-10 flex items-center justify-between gap-2">
              <span className="rounded-md bg-amber-500/90 px-2 py-0.5 text-[11px] font-bold text-zinc-950">
                Sponsored Ad
              </span>
              {preRollLeftSec > 0 ? (
                <span className="font-mono-tabular rounded-lg border border-white/20 bg-black/75 px-3 py-1.5 text-xs font-semibold text-zinc-200">
                  Skip Ad in {preRollLeftSec}s
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setPreRollDismissed(true)}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
                >
                  <span>Skip Ad &amp; Play</span>
                </button>
              )}
            </div>

            <div className="relative z-10 flex flex-wrap items-end justify-between gap-3">
              <p className="text-sm sm:text-base font-bold text-white drop-shadow">
                {adConfig.preRollTitle}
              </p>
              {adConfig.preRollLinkUrl && (
                <a
                  href={adConfig.preRollLinkUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[38px] items-center rounded-lg border border-white/25 bg-white/15 px-4 text-xs font-semibold text-white backdrop-blur-md hover:bg-white/25"
                >
                  Visit Sponsor
                </a>
              )}
            </div>
          </div>
        )}
      </div>

      {fallbackNotice && (
        <div className="flex items-center justify-between gap-2 border-b border-emerald-500/30 bg-emerald-950/30 px-4 py-2 text-xs text-emerald-200">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" aria-hidden="true" />
            <span>{fallbackNotice}</span>
          </span>
          <button
            type="button"
            onClick={() => setFallbackNotice(null)}
            className="text-zinc-400 hover:text-white text-[11px] shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Smart Match Truth Verifier & Mini-Browser Bar (Live Sports Matches Only) */}
      {isLiveSportsMatch && activeServer && (
        <div
          className={`border-b px-3 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 ${
            isFallbackTvServer(activeServer)
              ? 'border-amber-500/40 bg-amber-950/35'
              : 'border-emerald-500/30 bg-emerald-950/25'
          }`}
        >
          <div className="min-w-0 flex items-center gap-2 text-xs">
            {isFallbackTvServer(activeServer) ? (
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
            )}
            <div className="min-w-0">
              <p
                className={`font-semibold truncate ${
                  isFallbackTvServer(activeServer) ? 'text-amber-200' : 'text-emerald-200'
                }`}
              >
                {isFallbackTvServer(activeServer)
                  ? '24x7 TV Channel — May Not Show This Match'
                  : `Verified Exact Match Feed${activeServer.latencyMs ? ` · ${activeServer.latencyMs}ms` : ''}`}
              </p>
              <p className="text-[11px] text-zinc-400 truncate">
                {matchVerify.checking
                  ? 'Smart Mind verifying live exact match streams...'
                  : matchVerify.feedLabels.length > 0
                  ? `Live feeds: ${matchVerify.feedLabels.slice(0, 5).join(' · ')}`
                  : 'AllrounderLive exact match stream locked — no wrong 24x7 channel redirect.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {(() => {
              const miniSrv = allServers.find(
                (s) => s.kind === 'iframe' && /\/api\/sports\/embed\?.*slug=/i.test(s.embedUrl)
              );
              if (!miniSrv) return null;
              const onMini = activeServer.id === miniSrv.id;
              return (
                <button
                  type="button"
                  onClick={() => {
                    autoHopCountRef.current = 0;
                    handleSelectServerWithResume(miniSrv, false);
                  }}
                  className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    onMini
                      ? 'border-emerald-400 bg-emerald-600 text-white'
                      : 'border-emerald-500/45 bg-emerald-950/60 text-emerald-200 hover:bg-emerald-600 hover:text-white'
                  }`}
                >
                  <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{onMini ? 'Mini Browser ON' : 'Open Mini Browser'}</span>
                </button>
              );
            })()}
            <button
              type="button"
              disabled={matchVerify.checking}
              onClick={() => void runLiveMatchVerifier(true)}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-semibold text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap"
            >
              {matchVerify.checking ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              )}
              <span>Verify Stream</span>
            </button>
            {(() => {
              const miniSrv = allServers.find(
                (s) => s.kind === 'iframe' && /\/api\/sports\/embed\b/i.test(s.embedUrl)
              );
              if (!miniSrv) return null;
              return (
                <a
                  href={resolveMediaUrl(miniSrv.embedUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-sky-500/45 bg-sky-950/50 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-600 hover:text-white transition-colors whitespace-nowrap"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Browser Play</span>
                </a>
              );
            })()}
          </div>
        </div>
      )}

      {/* Live Cricket Language / Feed Choice & Quality Choice Bar (Below Video — Zero Overlay!) */}
      {isLiveSportsMatch && activeServer && (
        <div className="border-b border-zinc-800 bg-zinc-950/95 px-3 sm:px-4 py-2.5 space-y-2">
          {/* Language / Commentary Feed Choice */}
          {(() => {
            const feedItems: Array<{ index: number; label: string; raw: string }> =
              sportsStreams.length > 0
                ? sportsStreams.map((s) => {
                    const u = s.title.toUpperCase();
                    let label = s.title;
                    if (/\bHIN(?:DI)?\b/.test(u)) label = `Hindi · ${s.title.replace(/\s*-?\s*(?:IN|AQ)\b/gi, '').trim()}`;
                    else if (/\bENG(?:LISH)?\b/.test(u)) label = `English · ${s.title.replace(/\s*-?\s*(?:IN|AQ)\b/gi, '').trim()}`;
                    else if (/\bTAM(?:IL)?\b/.test(u)) label = `Tamil · ${s.title}`;
                    else if (/\bTEL(?:UGU)?\b/.test(u)) label = `Telugu · ${s.title}`;
                    else if (/\bBAN(?:GLA)?\b/.test(u)) label = `Bangla · ${s.title}`;
                    return { index: s.index, label, raw: s.title };
                  })
                : matchVerify.feedLabels.map((lbl, idx) => {
                    const u = lbl.toUpperCase();
                    let label = lbl;
                    if (/\bHIN(?:DI)?\b/.test(u)) label = `Hindi · ${lbl.replace(/\s*-?\s*(?:IN|AQ)\b/gi, '').trim()}`;
                    else if (/\bENG(?:LISH)?\b/.test(u)) label = `English · ${lbl.replace(/\s*-?\s*(?:IN|AQ)\b/gi, '').trim()}`;
                    return { index: idx, label, raw: lbl };
                  });

            if (feedItems.length === 0) return null;
            return (
              <div className="space-y-2">
                {/* Primary Cricket Audio Language Selector (Hindi / English) */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-400 mr-1">
                    <Languages className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                    <span>Commentary:</span>
                  </span>
                  {(
                    [
                      ['auto', 'Auto (Fastest)'],
                      ['hi', 'Hindi (हिंदी)'],
                      ['en', 'English'],
                    ] as const
                  ).map(([langKey, langLabel]) => {
                    const active = cricketLang === langKey;
                    return (
                      <button
                        key={`cricket-lang-${langKey}`}
                        type="button"
                        onClick={() => {
                          setCricketLang(langKey);
                          try {
                            localStorage.setItem('cp_cricket_lang', langKey);
                          } catch {}
                        }}
                        className={`min-h-[32px] rounded-lg border px-3 py-1 text-[11px] font-bold transition-colors whitespace-nowrap ${
                          active
                            ? 'border-emerald-400 bg-emerald-600 text-white'
                            : 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-emerald-500/60 hover:text-white'
                        }`}
                      >
                        {langLabel}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 mr-1">
                    Feeds:
                  </span>
                {feedItems.map((feed) => {
                  const isActive = activeSportsStreamIdx === feed.index;
                  return (
                    <button
                      key={`lang-feed-${feed.index}-${feed.raw}`}
                      type="button"
                      onClick={() => {
                        setActiveSportsStreamIdx(feed.index);
                        try {
                          sportsIframeElRef.current?.contentWindow?.postMessage(
                            { type: 'cinepulse:sports-select-stream', index: feed.index },
                            '*'
                          );
                        } catch {}
                      }}
                      className={`min-h-[32px] rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                        isActive
                          ? 'border-emerald-400 bg-emerald-600 text-white'
                          : 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-emerald-500/60 hover:text-white'
                      }`}
                    >
                      {feed.label}
                    </button>
                  );
                })}
                </div>
              </div>
            );
          })()}

          {/* Quality Choice (Works for BOTH Mini-Browser Shaka & Direct HLS!) */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-400 mr-1">
              <SlidersHorizontal className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
              <span>Quality:</span>
            </span>
            {(isActiveDirectHls && hlsLevels.length > 0
              ? [
                  { mode: '-1', label: 'Auto Fast (Low)', active: selectedHlsLevel === -1 },
                  ...hlsLevels.map((lvl) => ({
                    mode: String(lvl.index),
                    label: lvl.label,
                    active: selectedHlsLevel === lvl.index,
                  })),
                ]
              : [
                  { mode: 'auto', label: 'Auto Fast (Low)', active: sportsQualityMode === 'auto' },
                  ...(sportsQualities.length > 0
                    ? sportsQualities.map((h) => ({
                        mode: String(h),
                        label: `${h}p`,
                        active: sportsQualityMode === String(h),
                      }))
                    : [
                        { mode: '360', label: '360p Low', active: sportsQualityMode === '360' },
                        { mode: '480', label: '480p SD', active: sportsQualityMode === '480' },
                        { mode: '720', label: '720p HD', active: sportsQualityMode === '720' },
                        { mode: '1080', label: '1080p FHD', active: sportsQualityMode === '1080' },
                      ]),
                ]
            ).map((q) => (
              <button
                key={`sport-q-${q.mode}`}
                type="button"
                onClick={() => {
                  if (isActiveDirectHls && hlsLevels.length > 0) {
                    setSelectedHlsLevel(Number(q.mode));
                    setQualityAutoMode(q.mode === '-1');
                  } else {
                    setSportsQualityMode(q.mode);
                    try {
                      sportsIframeElRef.current?.contentWindow?.postMessage(
                        { type: 'cinepulse:sports-set-quality', mode: q.mode },
                        '*'
                      );
                    } catch {}
                  }
                }}
                className={`min-h-[30px] rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  q.active
                    ? 'border-rose-500 bg-rose-600 text-white'
                    : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:border-rose-500/50 hover:text-white'
                }`}
              >
                {q.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Below-Video Controls & Collapsible Server Switcher (Moved from top header) */}
      <div className="border-b border-zinc-800 bg-zinc-950/85 px-3 sm:px-4 py-2.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowServerDrawer((v) => !v)}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:bg-zinc-800 transition-colors whitespace-nowrap"
          >
            <Server className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
            <span>Servers &amp; Fix ({allServers.length})</span>
            <ChevronDown
              className={`h-3.5 w-3.5 text-zinc-400 transition-transform ${showServerDrawer ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </button>

          <div className="flex flex-wrap items-center gap-1.5">
            {(isNativeSystemPipSupported() || activeServer?.kind === 'video') && (
              <button
                type="button"
                onClick={() => void handleTogglePiP()}
                title="Float video outside app over your phone home screen"
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-500/15 px-2.5 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500 hover:text-zinc-950 transition-colors whitespace-nowrap shrink-0"
              >
                <PictureInPicture2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Outside Pop</span>
              </button>
            )}

            {onMinimizeToPop && (
              <button
                type="button"
                onClick={() => {
                  const resumeTime = videoElRef.current?.currentTime ?? currentTimeSec;
                  stopSpeech();
                  closeNativeYoutubePlayer();
                  exitFullDisplay();
                  onMinimizeToPop({
                    video,
                    serverId: activeServer?.id,
                    seekSec: resumeTime > 1 ? resumeTime : undefined,
                  });
                }}
                title="Minimize to floating resizable popup inside app"
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-950/40 px-2.5 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-600 hover:text-white transition-colors whitespace-nowrap shrink-0"
              >
                <PictureInPicture2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Mini Pop</span>
              </button>
            )}

            <button
              type="button"
              onClick={toggleFullDisplay}
              title="Rotate screen & open Full Display"
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-600 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              {isFullDisplay ? (
                <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{isFullDisplay ? 'Exit Full Display' : 'Rotate & Full'}</span>
            </button>
          </div>
        </div>

        {showServerDrawer && (
          <div className="space-y-2.5 border-t border-zinc-800/80 pt-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(() => {
                const visibleList = showAllServers ? allServers : allServers.slice(0, 4);
                const hiddenCount = Math.max(0, allServers.length - 4);
                return (
                  <>
                    {visibleList.map((srv, idx) => {
                      const isSelected = activeServer?.id === srv.id;
                      return (
                        <button
                          key={srv.id}
                          type="button"
                          onClick={() => {
                            autoHopCountRef.current = 0;
                            handleSelectServerWithResume(srv, false);
                          }}
                          className={`min-h-[36px] rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                            isSelected
                              ? 'border-rose-500 bg-rose-600 text-white'
                              : srv.kind === 'video'
                              ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200 hover:bg-emerald-950/60'
                              : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                          }`}
                        >
                          {getCleanServerLabel(srv.label, idx, srv.kind)}
                          {srv.quality ? ` (${srv.quality})` : ''}
                        </button>
                      );
                    })}
                    {hiddenCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowAllServers((v) => !v)}
                        className="min-h-[36px] rounded-lg border border-zinc-700 bg-zinc-900/90 px-2.5 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 whitespace-nowrap shrink-0"
                      >
                        {showAllServers ? 'Less' : `+${hiddenCount} More`}
                      </button>
                    )}
                  </>
                );
              })()}

              {activeServer && (
                <button
                  type="button"
                  disabled={resolvingMirror}
                  onClick={() => void runStreamResolver(activeServer, true)}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-950/30 px-2.5 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-950/60 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                  title="Automatically search and switch to a working stream for this same movie"
                >
                  {resolvingMirror ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>Auto-Fix Same Movie</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowDirectInput((v) => !v)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
              >
                <Link2 className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                <span>Direct Link</span>
              </button>
            </div>

            {showDirectInput && (
              <form
                onSubmit={handleAttachCustomDirectUrl}
                className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3 space-y-2"
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input
                    type="text"
                    value={customDirectUrl}
                    onChange={(e) => setCustomDirectUrl(e.target.value)}
                    placeholder="Paste direct .mp4, .m3u8, .webm link or backup <iframe> URL..."
                    aria-label="Direct or backup stream URL"
                    className="flex-1 min-h-[40px] rounded-lg border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="min-h-[40px] rounded-lg bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-500 whitespace-nowrap"
                  >
                    Play Direct Link
                  </button>
                </div>
                {customDirectError && (
                  <p className="text-xs text-amber-400" role="alert">
                    {customDirectError}
                  </p>
                )}
              </form>
            )}
          </div>
        )}
      </div>

      {/* Universal In-Player Language Switcher & Lip-Match Voice Bar */}
      <div className="border-b border-zinc-800 bg-zinc-950/80 px-4 py-4 sm:px-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200 flex items-center gap-2">
              <Languages className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
              <span>Watch in Your Language (Lip-Timed Sync)</span>
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              {activeServer?.kind === 'video'
                ? uploadedSrtName
                  ? `Using uploaded subtitle track: ${uploadedSrtName}`
                  : 'Auto-adapts speaking speed & character pitch to fit actor dialogue windows.'
                : dubReadyServer
                ? 'Switch to the Direct MP4 (Dub-Ready) server or click any language below to dub.'
                : 'External iframe embeds lock audio; use Dubbing Studio with a local MP4 or direct link.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeServer?.kind === 'video' && (
              <>
                <button
                  type="button"
                  onClick={() => setLipMatchEnabled((v) => !v)}
                  className={`min-h-[36px] rounded-lg border px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                    lipMatchEnabled
                      ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
                      : 'border-zinc-800 bg-zinc-900 text-zinc-400'
                  }`}
                >
                  {lipMatchEnabled ? 'Lip-Timing Sync: ON' : 'Lip-Timing Sync: OFF'}
                </button>

                <button
                  type="button"
                  onClick={() => setDuckOriginal((d) => !d)}
                  aria-label="Toggle original audio ducking"
                  title={duckOriginal ? 'Original audio at 10%' : 'Original audio at 100%'}
                  className={`inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border transition-colors ${
                    duckOriginal
                      ? 'border-zinc-700 bg-zinc-800 text-zinc-100'
                      : 'border-zinc-800 bg-zinc-900 text-zinc-400'
                  }`}
                >
                  {duckOriginal ? (
                    <VolumeX className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Volume2 className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>

                <label className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800 whitespace-nowrap">
                  <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{uploadedSrtName ? 'Change .SRT' : 'Load .SRT / .VTT'}</span>
                  <input
                    type="file"
                    accept=".srt,.vtt,text/vtt"
                    onChange={handleSubtitleUpload}
                    className="sr-only"
                  />
                </label>
              </>
            )}
          </div>
        </div>

        {activeServer?.kind === 'video' || dubReadyServer ? (
          <div className="flex flex-wrap items-center gap-2">
            {WATCH_LANGUAGES.map((lang) => {
              const isCurrent = selectedLang === lang.code;
              const isBusy = translatingLang === lang.code;
              return (
                <button
                  key={lang.code}
                  type="button"
                  disabled={Boolean(translatingLang)}
                  onClick={() => handleSelectLanguage(lang.code)}
                  className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    isCurrent
                      ? 'border-rose-500 bg-rose-600 text-white'
                      : 'border-zinc-800 bg-zinc-900 text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800'
                  } disabled:opacity-50`}
                >
                  {isBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : isCurrent ? (
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Languages className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                  )}
                  <span>{lang.label}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onOpenAiDub(video)}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 transition-colors whitespace-nowrap"
            >
              <Languages className="h-4 w-4" aria-hidden="true" />
              <span>Open in Dubbing Studio (Use Local MP4 / Direct URL)</span>
            </button>
          </div>
        )}

        {dubError && (
          <p
            role="alert"
            className="rounded-lg border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200"
          >
            {dubError}
          </p>
        )}
      </div>

      {/* Netflix / JioHotstar Movie Wallpaper, IMDb Rating & Actor Cast Strip */}
      <div className="p-5 sm:p-6 space-y-6">
        {(() => {
          const displayRating = movieDetails?.rating || video.rating;
          const displayVotes = movieDetails?.votes || video.votes;
          const displayImdbId = movieDetails?.imdbId || video.imdbId;
          const displayPlot = movieDetails?.plot || video.description;
          const displayDirector = movieDetails?.director || video.director;
          const displayRuntime = movieDetails?.runtime || video.duration;
          const displayCastStr = movieDetails?.cast || video.cast;
          const displayCastProfiles: CastMember[] =
            movieDetails?.castProfiles && movieDetails.castProfiles.length > 0
              ? movieDetails.castProfiles
              : video.castProfiles && video.castProfiles.length > 0
              ? video.castProfiles
              : displayCastStr
              ? displayCastStr
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)
                  .slice(0, 8)
                  .map((name): CastMember => ({ name }))
              : [];
          const detailsPoster =
            !detailsPosterFailed
              ? movieDetails?.posterUrl ||
                derivePrimaryPosterUrl(video, dataSaver) ||
                getRealPosterResolveUrl(video)
              : undefined;
          const backdropThumb = movieDetails?.backdropUrl || video.backdropUrl;

          return (
            <div className="relative overflow-hidden rounded-2xl border border-zinc-800/90 bg-zinc-950/90 p-4 sm:p-5 space-y-5">
              {backdropThumb && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 opacity-20"
                >
                  <img
                    src={backdropThumb}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover object-top"
                  />
                  <div className="absolute inset-0 bg-gradient-to-r from-zinc-950 via-zinc-950/85 to-zinc-950/75" />
                </div>
              )}

              <div className="relative z-10 flex flex-col sm:flex-row gap-4 sm:gap-5 items-start">
                {detailsPoster && (
                  <div className="shrink-0 w-24 sm:w-32 aspect-[2/3] overflow-hidden rounded-xl border border-white/15 bg-zinc-900 shadow-lg">
                    <img
                      src={detailsPoster}
                      alt={sanitizeDisplayTitle(video.title)}
                      referrerPolicy="no-referrer"
                      onError={() => setDetailsPosterFailed(true)}
                      className="h-full w-full object-cover object-top"
                    />
                  </div>
                )}

                <div className="flex-1 min-w-0 space-y-2.5">
                  <h2 className="text-lg sm:text-2xl font-bold text-white leading-snug break-words">
                    {sanitizeDisplayTitle(video.title)}
                  </h2>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-300">
                    <span className="font-mono-tabular font-semibold text-white">{video.year}</span>
                    {displayRating && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-amber-300 font-mono-tabular font-bold">
                          <Star className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                          <span>IMDb {displayRating}/10</span>
                          {displayVotes && (
                            <span className="text-[10px] font-normal text-amber-200/80">
                              ({displayVotes})
                            </span>
                          )}
                        </span>
                      </>
                    )}
                    {displayImdbId && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular text-zinc-400">{displayImdbId}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>{video.category}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">{displayRuntime}</span>
                  </div>

                  {movieDetails?.genres && movieDetails.genres.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {movieDetails.genres.slice(0, 5).map((g) => (
                        <span
                          key={g}
                          className="rounded-md border border-white/10 bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-zinc-200"
                        >
                          {g}
                        </span>
                      ))}
                    </div>
                  )}

                  {displayPlot && (
                    <p className="text-sm text-zinc-300 leading-relaxed max-w-4xl">
                      {displayPlot}
                    </p>
                  )}

                  {displayDirector && (
                    <p className="text-xs text-zinc-400">
                      <strong className="text-zinc-200 font-medium">Director:</strong> {displayDirector}
                    </p>
                  )}
                </div>
              </div>

              {displayCastProfiles.length > 0 && (
                <div className="relative z-10 border-t border-white/10 pt-4 space-y-2.5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-300">
                    Top Cast &amp; Starred Actors
                  </h3>
                  <div className="flex gap-3 overflow-x-auto no-scrollbar pb-1">
                    {displayCastProfiles.map((actor, idx) => {
                      const initials = actor.name
                        .split(/\s+/)
                        .filter(Boolean)
                        .slice(0, 2)
                        .map((w) => w[0]?.toUpperCase() || '')
                        .join('');
                      return (
                        <div
                          key={`${actor.name}-${idx}`}
                          className="flex w-24 sm:w-28 shrink-0 flex-col items-center gap-1.5 rounded-xl border border-white/10 bg-zinc-900/80 p-2 text-center"
                        >
                          <div className="relative h-14 w-14 sm:h-16 sm:w-16 overflow-hidden rounded-full border border-white/20 bg-zinc-800 flex items-center justify-center">
                            {actor.imageUrl ? (
                              <img
                                src={actor.imageUrl}
                                alt={actor.name}
                                loading="lazy"
                                referrerPolicy="no-referrer"
                                onError={(e) => {
                                  e.currentTarget.style.display = 'none';
                                }}
                                className="h-full w-full object-cover object-top"
                              />
                            ) : (
                              <span className="text-xs font-bold text-zinc-300">{initials || '★'}</span>
                            )}
                          </div>
                          <p className="w-full truncate text-[11px] font-semibold text-white">
                            {actor.name}
                          </p>
                          {actor.role && (
                            <p className="w-full truncate text-[10px] text-zinc-400">
                              {actor.role}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        <div className="flex flex-col gap-4">

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={downloadBusy}
              onClick={() => {
                if (onRequestQualityDownload) {
                  onRequestQualityDownload(video);
                } else {
                  void handleMobileDownload('phone');
                }
              }}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-500 transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              {downloadBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Download (HD / 4K)</span>
            </button>

            <button
              type="button"
              disabled={downloadBusy}
              onClick={() => void handleMobileDownload('offline')}
              className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 ${
                offlineCached
                  ? 'border-emerald-500/40 bg-emerald-950/35 text-emerald-300'
                  : 'border-zinc-700 bg-zinc-800/80 text-zinc-200 hover:bg-zinc-800'
              }`}
            >
              {offlineCached ? (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <HardDriveDownload className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
              )}
              <span>{offlineCached ? 'Saved Offline' : 'Save Offline'}</span>
            </button>

            <button
              type="button"
              onClick={() => onToggleSave(video.id, video)}
              className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                isSaved
                  ? 'border-rose-500/40 bg-rose-950/40 text-rose-300 hover:bg-rose-950/60'
                  : 'border-zinc-700 bg-zinc-800/80 text-zinc-200 hover:bg-zinc-800'
              }`}
            >
              <Bookmark
                className={`h-3.5 w-3.5 ${isSaved ? 'fill-current' : ''}`}
                aria-hidden="true"
              />
              <span>{isSaved ? 'Saved' : 'Watchlist'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                stopSpeech();
                onStartWatchParty(video);
              }}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-3.5 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-950/50 transition-colors whitespace-nowrap shrink-0"
            >
              <Users className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Watch Party</span>
            </button>

            <button
              type="button"
              onClick={() => {
                stopSpeech();
                onOpenAiDub(video);
              }}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800/80 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              <Languages className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
              <span>Full Dub Studio</span>
            </button>

            <button
              type="button"
              onClick={() => onToggleUnavailable(video.id)}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800/80 px-3.5 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800 hover:text-amber-300 transition-colors whitespace-nowrap shrink-0"
            >
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{video.isUnavailable ? 'Restore Stream' : 'Report Issue'}</span>
            </button>
          </div>
        </div>

        {downloadProgress && (
          <div
            role="status"
            className={`rounded-xl border px-4 py-3 text-xs space-y-2 ${
              downloadProgress.status === 'error'
                ? 'border-amber-700/60 bg-amber-950/30 text-amber-200'
                : 'border-emerald-600/40 bg-emerald-950/25 text-emerald-200'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">{downloadProgress.label}</span>
              <button
                type="button"
                onClick={() => setDownloadProgress(null)}
                className="text-[11px] text-zinc-400 hover:text-white"
              >
                Dismiss
              </button>
            </div>
            {downloadProgress.status === 'downloading' && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                <div
                  className="h-full bg-rose-500 transition-all duration-200"
                  style={{ width: `${Math.max(8, downloadProgress.percent)}%` }}
                />
              </div>
            )}
          </div>
        )}

        {/* YouTube-Style Category-Matched "Up Next / Related" Section */}
        {onPlayVideo && (relatedItems.length > 0 || relatedLoading) && (
          <div className="border-t border-zinc-800 pt-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <h3 className="font-display text-base sm:text-lg font-semibold text-white">
                  {getRelatedHeading(video.category)}
                </h3>
                {relatedLoading && (
                  <Loader2 className="h-4 w-4 animate-spin text-rose-500" aria-hidden="true" />
                )}
              </div>

              <button
                type="button"
                onClick={() => setAutoPlayNext((v) => !v)}
                className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                  autoPlayNext
                    ? 'border-rose-500/50 bg-rose-950/35 text-rose-200'
                    : 'border-zinc-800 bg-zinc-950 text-zinc-400'
                }`}
              >
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Autoplay Next: {autoPlayNext ? 'ON' : 'OFF'}</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 sm:gap-4">
              {relatedItems.slice(0, 12).map((rel) => (
                <VideoCard
                  key={`rel-${rel.id}`}
                  video={rel}
                  isActive={false}
                  isSaved={watchlistIds.includes(rel.id)}
                  dataSaver={dataSaver}
                  onPlay={(v) => {
                    stopSpeech();
                    onPlayVideo(v);
                  }}
                  onToggleSave={(id) => onToggleSave(id, rel)}
                  onWatchParty={onStartWatchParty}
                  onDownload={onRequestQualityDownload}
                />
              ))}
            </div>
          </div>
        )}

        {/* Downloads Section */}
        {video.downloads.length > 0 && (
          <div className="border-t border-zinc-800 pt-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white">Open-License Downloads</h3>
              <span className="font-mono-tabular text-xs text-zinc-500">
                {video.downloads.length} {video.downloads.length === 1 ? 'link' : 'links'}
              </span>
            </div>

            <div className="divide-y divide-zinc-800/80 rounded-xl border border-zinc-800 bg-zinc-950/60">
              {video.downloads.map((dl) => (
                <div
                  key={dl.id}
                  className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-xs font-medium text-zinc-100">{dl.label}</p>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                      <span className="font-mono-tabular">{dl.quality}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">{dl.format}</span>
                      {dl.size && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-tabular">{dl.size}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>{dl.license}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setDownloadBusy(true);
                      void downloadToPhoneFiles({
                        directUrl: dl.url,
                        title: `${video.title}-${dl.quality}`,
                        onProgress: (info) => setDownloadProgress(info),
                      }).finally(() => setDownloadBusy(false));
                    }}
                    className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg bg-zinc-800 px-4 py-2 text-xs font-medium text-white hover:bg-rose-600 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Save to Mobile</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
