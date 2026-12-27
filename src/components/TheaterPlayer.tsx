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
  Gift,
  Globe,
  HardDriveDownload,
  Languages,
  Link2,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Server,
  Share2,
  ShieldCheck,
  SkipForward,
  SlidersHorizontal,
  Star,
  Subtitles,
  Sun,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  AdConfig,
  CastMember,
  EmbedServer,
  SourceDiagnosticRecord,
  SourceHealthStatus,
  VideoItem,
} from '../types/video.ts';
import { CleanCinemaFrame } from './CleanCinemaFrame.tsx';
import { PlaybackDiagnosticsPanel } from './PlaybackDiagnosticsPanel.tsx';
import { VastPreRollPlayer } from './VastPreRollPlayer.tsx';
import { VideoCard } from './VideoCard.tsx';
import { checkAdNetworkStatus } from '../utils/adBlockerDetect.ts';
import { getHostHealthScore, recordMirrorResult } from '../utils/domainRegistry.ts';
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
  buildInviteUrl,
  buildVerifiedMovieMirrors,
  buildVerifiedTmdbMirrors,
  closeNativeYoutubePlayer,
  enterNativeSystemPip,
  fetchDirectHdPlayFallback,
  getNativeLocalStreamBaseUrl,
  hasNativeAdmobEngine,
  hasNativeInlineBannerEngine,
  hideNativeInlineBannerAd,
  isCloudBackendHealthy,
  isKnownSandboxBlockingEmbed,
  isNativeCapacitorApp,
  isNativeSystemPipSupported,
  isRunningInSandboxedIframe,
  prewarmStreamForVideo,
  showNativeAdmobInterstitial,
  showNativeAdmobRewardedWithResult,
  showNativeInlineBannerAd,
  updateNativeInlineBannerBounds,
  resolveActiveCloudOrigin,
  resolveMediaUrl,
  sanitizeEmbedServers,
  searchArchiveHindiDirectFallback,
  searchCinemetaExactImdbFallback,
  setNativeImmersiveMode,
} from '../utils/appRuntime.ts';
import {
  getCleanServerLabel,
  isHindiCinemaVideo,
  isHindiSafeServer,
  isNonMovieTrailerOrNewsTitle,
  sanitizeDisplayTitle,
} from '../utils/brandSanitizer.ts';
import { derivePrimaryPosterUrl, getRealPosterResolveUrl } from '../utils/posterFallback.ts';
import { parseEmbedInput } from '../utils/embedParser.ts';
import { extractApiStreamPath, isRemuxEligibleStreamUrl } from '../utils/providerRegistry.ts';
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
  type HlsAudioTrackInfo,
  type HlsDiagnosticError,
  type HlsQualityLevel,
  type HlsSubtitleTrackInfo,
} from '../utils/useHlsVideo.ts';
import { isSameMovieIdentity, normalizeMovieSearchTitle } from '../utils/titleMatch.ts';
import {
  deduplicateCinemaItems,
  getCanonicalMovieTitleKey,
  getPartSortNumber,
  getSeriesBaseKey,
} from '../utils/movieDedupe.ts';
import {
  detectStreamCodecTag,
  estimateHourlyMbLabel,
  getBrowserCodecCapabilities,
} from '../utils/codecCapabilities.ts';
import {
  classifyPlaybackFailure,
  detectNetworkBucket,
  extractHost,
  getEmpiricalProviderScore,
  getMaxHeightForBudget,
  getSavedDataBudget,
  performanceEngine,
  preconnectAuthorizedOrigin,
  recordPlaybackOutcome,
  setSavedDataBudget,
  type DataBudgetPreset,
} from '../utils/smartBrain/index.ts';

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

function getRelatedHeading(category: string, hasFranchiseParts = false): string {
  if (hasFranchiseParts) {
    return category.toLowerCase() === 'series'
      ? 'All Seasons, Episodes & Related Parts'
      : 'All Parts, Sequels & Related Movies';
  }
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

function getFranchiseBaseKey(rawTitle: string): string {
  return String(rawTitle || '')
    .toLowerCase()
    .replace(/\((?:19|20)\d{2}\)|\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\b(?:season\s*\d+|s\d{1,2}(?:\s*e\d{1,2})?|ep(?:isode)?\s*\d+|part\s*(?:\d+|one|two|three|four|five|i{1,3}|iv|v)|chapter\s*\d+|vol(?:ume)?\s*\d+|full\s+movie|hindi|dubbed|dub|dual\s+audio|english|hdcam|cam|hdtc|tsrip|web-?dl|webrip|bluray|hdrip|4k|1080p|720p|480p|hevc|esub|hq|clean|the\s+conclusion|the\s+exclusive\s+cut)\b/g, ' ')
    .replace(/[:\-–—|].*$/, ' ')
    .replace(/\b\d+\s*$/, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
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
  const [allowEnglishFallback, setAllowEnglishFallback] = useState(false);
  const [proxyFallbackUrl, setProxyFallbackUrl] = useState<string | null>(null);
  const [showAllServers, setShowAllServers] = useState(false);
  const [showServerDrawer, setShowServerDrawer] = useState(false);
  const [showDirectInput, setShowDirectInput] = useState(false);
  const [copiedShareLink, setCopiedShareLink] = useState(false);
  const [customDirectUrl, setCustomDirectUrl] = useState('');
  const [customDirectError, setCustomDirectError] = useState<string | null>(null);
  const [needsSoundTap, setNeedsSoundTap] = useState(false);
  const autoplayMutedFallbackRef = useRef(false);
  const [movieDetails, setMovieDetails] = useState<{
    imdbId?: string;
    tmdbId?: string;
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

  // Admin Pre-Roll Ad state:
  // - Prioritize InMobi / custom VAST skippable video pre-roll ("YouTube-style") on both Web and Android APK.
  // - If VAST returns No-Fill (e.g. InMobi Pending Review) inside Native APK with Google AdMob SDK,
  //   fall back cleanly to AdMob Interstitial once per cooldown (zero double ads).
  // - Optional Rewarded Video grants a 15-minute ad-free viewing window ONLY after full completion.
  const AD_FREE_STORAGE_KEY = 'cp_ad_free_until';
  const AD_HISTORY_STORAGE_KEY = 'cp_ad_history_ts';
  const AD_WINDOW_MS = 30 * 60 * 1000;
  const AD_MIN_GAP_MS = 12 * 60 * 1000;
  const MAX_ADS_PER_WINDOW = 2;

  const readRecentAdTimestamps = useCallback((): number[] => {
    try {
      const raw = localStorage.getItem(AD_HISTORY_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      const cutoff = Date.now() - AD_WINDOW_MS;
      return parsed.filter((ts): ts is number => typeof ts === 'number' && Number.isFinite(ts) && ts > cutoff);
    } catch {
      return [];
    }
  }, []);

  const recordAdShown = useCallback(() => {
    try {
      const next = [...readRecentAdTimestamps(), Date.now()].slice(-MAX_ADS_PER_WINDOW);
      localStorage.setItem(AD_HISTORY_STORAGE_KEY, JSON.stringify(next));
    } catch {}
  }, [readRecentAdTimestamps]);

  const [adFreeUntil, setAdFreeUntil] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(AD_FREE_STORAGE_KEY) || '0');
      return Number.isFinite(saved) && saved > Date.now() ? saved : 0;
    } catch {
      return 0;
    }
  });
  const canShowScheduledAd = useCallback((): boolean => {
    if (adFreeUntil > Date.now()) return false;
    const recent = readRecentAdTimestamps();
    if (recent.length >= MAX_ADS_PER_WINDOW) return false;
    const lastTs = recent[recent.length - 1] ?? 0;
    return lastTs === 0 || Date.now() - lastTs >= AD_MIN_GAP_MS;
  }, [adFreeUntil, readRecentAdTimestamps]);
  const [adFreeRemainingSec, setAdFreeRemainingSec] = useState(0);
  const [rewardedBusy, setRewardedBusy] = useState(false);
  const [nativeAdShowing, setNativeAdShowing] = useState(false);
  const AD_POD_TOTAL = 2;
  const MID_ROLL_INTERVAL_SEC = 45 * 60; // Trigger 2-ad pod (~30s total) every 45 minutes of continuous watching
  const [midRollRound, setMidRollRound] = useState(0);
  const [adPodIndex, setAdPodIndex] = useState(1);
  const [isMidRollBreak, setIsMidRollBreak] = useState(false);
  const [adBlockedByDns, setAdBlockedByDns] = useState(false);
  const [dnsBannerDismissed, setDnsBannerDismissed] = useState(false);
  const [dnsChecking, setDnsChecking] = useState(false);
  const [overBreakBadge, setOverBreakBadge] = useState<string | null>(null);
  const [nativeAdFailedKey, setNativeAdFailedKey] = useState<string>('');
  const lastObservedOverRef = useRef<{ matchId: string; over: number } | null>(null);
  const lastOverBreakAdAtRef = useRef<number>(0);
  const watchSecondsSinceLastAdRef = useRef(0);
  const [bufferedEndSec, setBufferedEndSec] = useState(0);
  const [videoDurationSec, setVideoDurationSec] = useState(0);
  const [remuxDurationSec, setRemuxDurationSec] = useState(0);
  const [remuxSeekBaseSec, setRemuxSeekBaseSec] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [ytControlsVisible, setYtControlsVisible] = useState(true);
  const [reportMenuOpen, setReportMenuOpen] = useState(false);
  const [reportBusy, setReportBusy] = useState(false);
  // MX Player style gestures: Brightness (left swipe), Volume (right swipe), ±10s double-tap/click
  const [playerBrightness, setPlayerBrightness] = useState<number>(1);
  const [gestureHud, setGestureHud] = useState<{ kind: 'brightness' | 'volume'; percent: number } | null>(null);
  const [doubleTapBadge, setDoubleTapBadge] = useState<{ side: 'left' | 'right'; sec: number; nonce: number } | null>(null);
  const touchGestureRef = useRef<{
    startX: number;
    startY: number;
    side: 'left' | 'right';
    startValue: number;
    width: number;
    height: number;
    moved: boolean;
  } | null>(null);
  const lastTapRef = useRef<{ time: number; side: 'left' | 'right' } | null>(null);
  const singleTapTimerRef = useRef<number | null>(null);
  const gestureHudTimerRef = useRef<number | null>(null);
  const doubleTapTimerRef = useRef<number | null>(null);
  const probedMirrorUrlsRef = useRef<Set<string>>(new Set());
  const probedMirrorResultsRef = useRef<
    Map<
      string,
      {
        statusLabel: SourceHealthStatus;
        httpStatus?: number;
        latencyMs?: number;
        reason?: string;
        dead: boolean;
      }
    >
  >(new Map());
  const ytHideTimerRef = useRef<number | null>(null);

  const revealYtControls = useCallback(() => {
    setYtControlsVisible(true);
    if (ytHideTimerRef.current !== null) {
      window.clearTimeout(ytHideTimerRef.current);
      ytHideTimerRef.current = null;
    }
    const el = videoElRef.current;
    if (el && !el.paused) {
      ytHideTimerRef.current = window.setTimeout(() => {
        setYtControlsVisible(false);
        ytHideTimerRef.current = null;
      }, 3200);
    }
  }, []);

  const syncBufferMetrics = useCallback((el: HTMLVideoElement | null) => {
    if (!el) return;
    const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
    if (dur > 0) setVideoDurationSec(dur);
    const cur = Number.isFinite(el.currentTime) ? el.currentTime : 0;
    let end = 0;
    try {
      const b = el.buffered;
      for (let i = 0; i < b.length; i += 1) {
        if (b.start(i) <= cur + 2 && b.end(i) > end) {
          end = b.end(i);
        }
      }
      if (end === 0 && b.length > 0) {
        end = b.end(b.length - 1);
      }
    } catch {}
    setBufferedEndSec(end);
    setIsMuted(Boolean(el.muted));
  }, []);
  const [adCountdownSec, setAdCountdownSec] = useState<number | null>(null);
  const adPausedResumeSecRef = useRef<number | null>(null);
  const lastAdAttemptAtRef = useRef<number>(0);
  const adCountdownValRef = useRef<number | null>(null);
  const isAdFreeActive = adFreeUntil > Date.now();

  const nativeAdmobActive = hasNativeAdmobEngine() && Boolean(adConfig?.enabled) && !isAdFreeActive;
  const canShowVastOverlay = Boolean(
    !isAdFreeActive &&
      adConfig?.enabled &&
      adConfig?.preRollEnabled &&
      (adConfig.inmobiPlacementId ||
        adConfig.preRollVastUrl ||
        adConfig.preRollMediaUrl ||
        adConfig.preRollTitle)
  );
  const [preRollDismissed, setPreRollDismissed] = useState(() => true);
  const lastAdmobTriggerKeyRef = useRef<string>('');
  const lastInlineBannerTriggerKeyRef = useRef<string>('');
  const [inlineBannerFailedKey, setInlineBannerFailedKey] = useState<string>('');
  const shouldShowPreRoll = canShowVastOverlay;
  const isAnyAdVisible = nativeAdShowing || (shouldShowPreRoll && !preRollDismissed && Boolean(adConfig));

  // Explicit Playback State Machine: IDLE -> LOADING -> READY -> PLAYING -> SOURCE_FAILED -> NEXT_AUTHORIZED_SOURCE -> LOADING | ERROR
  type PlaybackPhase = 'IDLE' | 'LOADING' | 'READY' | 'PLAYING' | 'SOURCE_FAILED' | 'NEXT_AUTHORIZED_SOURCE' | 'ERROR';
  const [playbackPhase, setPlaybackPhase] = useState<PlaybackPhase>('IDLE');
  const [isVideoPaused, setIsVideoPaused] = useState<boolean>(false);
  const [networkState, setNetworkState] = useState<'online' | 'slow' | 'offline'>(() => {
    if (typeof navigator === 'undefined') return 'online';
    if (!navigator.onLine) return 'offline';
    return isSlowNetworkConnection(false) ? 'slow' : 'online';
  });
  const [currentDiagnostic, setCurrentDiagnostic] = useState<SourceDiagnosticRecord | null>(null);
  const [diagnosticHistory, setDiagnosticHistory] = useState<SourceDiagnosticRecord[]>([]);
  const [liveBufferAheadSec, setLiveBufferAheadSec] = useState<number | null>(null);
  const [dataBudget, setDataBudget] = useState<DataBudgetPreset>(getSavedDataBudget);
  const handleDataBudgetChange = useCallback((next: DataBudgetPreset) => {
    setDataBudget(next);
    setSavedDataBudget(next);
    const maxH = getMaxHeightForBudget(Boolean(dataSaver), next);
    if (next !== 'unlimited' && maxH <= 480) {
      setPreferredQualityHeight(String(maxH));
    }
  }, [dataSaver]);
  const codecSummaryLabel = useMemo(() => {
    const caps = getBrowserCodecCapabilities();
    const parts: string[] = ['H.264'];
    if (caps.hevc) parts.push('HEVC');
    if (caps.av1) parts.push('AV1');
    if (caps.vp9) parts.push('VP9');
    return parts.join(' / ');
  }, []);
  const recordDiagnostic = useCallback(
    (
      entry: Omit<SourceDiagnosticRecord, 'checkedAt' | 'codecSupport' | 'networkState' | 'sourceHost'> &
        Partial<Pick<SourceDiagnosticRecord, 'codecSupport' | 'networkState' | 'sourceHost'>>
    ) => {
      const full: SourceDiagnosticRecord = {
        ...entry,
        sourceHost: entry.sourceHost ?? '',
        codecSupport: entry.codecSupport ?? codecSummaryLabel,
        networkState: entry.networkState ?? networkState,
        checkedAt: Date.now(),
      };
      setCurrentDiagnostic(full);
      if (entry.status !== 'checking') {
        setDiagnosticHistory((prev) => {
          const filtered = prev.filter((item) => item.sourceId !== full.sourceId);
          return [full, ...filtered].slice(0, 12);
        });
      }
    },
    [codecSummaryLabel, networkState]
  );

  // Adaptive & Manual Quality State (HLS + Multi-Quality MP4) + Hindi Audio Track Lock + Subtitle Tracks
  const [hlsLevels, setHlsLevels] = useState<HlsQualityLevel[]>([]);
  const [selectedHlsLevel, setSelectedHlsLevel] = useState<number>(-1);
  const [activeHlsLevel, setActiveHlsLevel] = useState<number>(-1);
  const [preferredQualityHeight, setPreferredQualityHeight] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('cp_locked_quality');
      if (saved && /^(auto|144|240|360|480|720|1080)$/.test(saved)) return saved;
    } catch {}
    return '480';
  });
  const preferredQualityRef = useRef<string>(preferredQualityHeight);
  preferredQualityRef.current = preferredQualityHeight;
  const [hlsAudioTracks, setHlsAudioTracks] = useState<HlsAudioTrackInfo[]>([]);
  const [selectedHlsAudioTrack, setSelectedHlsAudioTrack] = useState<number>(-1);
  const [activeHlsAudioTrack, setActiveHlsAudioTrack] = useState<number>(-1);
  const [hlsSubtitleTracks, setHlsSubtitleTracks] = useState<HlsSubtitleTrackInfo[]>([]);
  const [selectedHlsSubtitleTrack, setSelectedHlsSubtitleTrack] = useState<number>(-1);
  const [subtitleMenuOpen, setSubtitleMenuOpen] = useState<boolean>(false);
  const [audioMenuOpen, setAudioMenuOpen] = useState<boolean>(false);
  const [qualityAutoMode, setQualityAutoMode] = useState<boolean>(false);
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
  const firstPlayRetriedIdsRef = useRef<Set<string>>(new Set());
  const autoResolveAttemptedRef = useRef<Set<string>>(new Set());
  const lastHistoryWriteSecRef = useRef<number>(-10);
  const appliedInitialSeekRef = useRef<boolean>(false);
  const pendingResumeSecRef = useRef<number | null>(null);
  const lastKnownPlaybackSecRef = useRef<number>(0);
  const waitStartTimeRef = useRef<number>(0);
  const lastDurationRef = useRef<number>(0);
  const stallTimerRef = useRef<number | null>(null);
  const loadWatchdogRef = useRef<number | null>(null);

  const stopSpeech = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    lastTriggeredIdxRef.current = -1;
  }, []);

  const handleCopyAppShareLink = useCallback(async () => {
    const shareUrl = buildInviteUrl({ watch: video.id, title: sanitizeDisplayTitle(video.title) });
    try {
      if (navigator.share) {
        await navigator.share({
          title: sanitizeDisplayTitle(video.title),
          text: `Watch "${sanitizeDisplayTitle(video.title)}" on CinePulse`,
          url: shareUrl,
        });
        return;
      }
    } catch {
      // User dismissed native share or unsupported — fall back to clipboard copy
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedShareLink(true);
      window.setTimeout(() => setCopiedShareLink(false), 2200);
    } catch {
      // Last-resort copy via temporary input
      try {
        const ta = document.createElement('textarea');
        ta.value = shareUrl;
        ta.setAttribute('readonly', 'true');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        setCopiedShareLink(true);
        window.setTimeout(() => setCopiedShareLink(false), 2200);
      } catch {}
    }
  }, [video.id, video.title]);

  const isLiveSportsMatch =
    (video.id.startsWith('sport-') || video.category === 'Live Cricket') &&
    !/cricket-gold|livecric-/i.test(video.id);

  const isFallbackTvServer = useCallback((srv: EmbedServer): boolean => {
    if (srv.isFallbackTv) return true;
    return /24x7\s*tv|other\s*feed|streams2\.sofast\.tv\/ptnr-yupptv\/title-cricketgold|Willow_TV\.m3u8|b17adfe543354fdd8d189b110617cddd/i.test(
      `${srv.label || ''} ${srv.embedUrl || ''}`
    );
  }, []);

  const isHindiLockedHlsUrl = (url?: string): boolean => /\/api\/stream\/hdplay\//i.test(url || '');
  const isHindiGuaranteedServer = (srv: EmbedServer): boolean => {
    const hay = `${srv.label || ''} ${srv.sourceHost || ''} ${srv.embedUrl || ''}`;
    return (
      isHindiLockedHlsUrl(srv.embedUrl) ||
      /hdplay4u\.(?:net|tv)/i.test(hay) ||
      /\b(hindi|hin|hinglish|dual\s*audio|multi\s*audio|hdhub4u|hdhub|vegamovies|vega|filmyfly)\b/i.test(hay)
    );
  };
  const isGlobalEnglishIframe = (srv: EmbedServer): boolean =>
    srv.kind === 'iframe' &&
    /(?:vidprime\.top|framextv\.app|autoembed\.me|vidsrc\.(?:to|sh|pm|me)|embed\.cinelite\.|hnembed\.cc|vaplayer\.ru|vidcore\.|vidfast\.|vidlink\.pro)/i.test(
      srv.embedUrl || ''
    );

  const serverBuildResult = useMemo(() => {
    const baseList = sanitizeEmbedServers([...video.servers, ...resolvedServers], video.imdbId);
    const isSeriesItem = (video.category || '').toLowerCase() === 'series';
    if (!isLiveSportsMatch) {
      const imdbCandidate =
        (video.imdbId && /^tt\d{6,10}$/i.test(video.imdbId.trim()) ? video.imdbId.trim().toLowerCase() : '') ||
        (movieDetails?.imdbId && /^tt\d{6,10}$/i.test(movieDetails.imdbId.trim()) ? movieDetails.imdbId.trim().toLowerCase() : '') ||
        (video.id.match(/\b(tt\d{6,10})\b/i)?.[1]?.toLowerCase() || '') ||
        [...video.servers, ...resolvedServers]
          .map((s) => `${s.embedUrl || ''} ${s.sourceUrl || ''}`.match(/\b(tt\d{6,10})\b/i)?.[1])
          .find(Boolean)
          ?.toLowerCase() ||
        '';
      // Unconditionally prepend Hindi-locked adaptive HLS stream whenever an IMDb ID exists
      // (even if baseList has 6+ English/broken mirrors like Avengers: Doomsday!)
      if (imdbCandidate) {
        const hasHdPlayHls = baseList.some((s) => /\/api\/stream\/hdplay\//i.test(s.embedUrl || ''));
        if (!hasHdPlayHls) {
          baseList.unshift({
            id: `srv-hdplay-hls-${imdbCandidate}`,
            label: 'HDPlay4u · Hindi Only HLS (360p Saver)',
            embedUrl: `/api/stream/hdplay/${imdbCandidate}.m3u8${isSeriesItem ? '?s=1&ep=1' : ''}`,
            sourceUrl: `https://hdplay4u.net/${imdbCandidate}`,
            sourceHost: 'hdplay4u.net',
            kind: 'video',
            quality: 'Auto',
          });
        }
        const hasHdPlayIframe = baseList.some((s) => /hdplay4u\.(?:net|tv)\//i.test(s.embedUrl || ''));
        if (!hasHdPlayIframe) {
          baseList.push({
            id: `srv-hp4u-hi-${imdbCandidate}`,
            label: 'HDPlay4u · Hindi Dub Backup',
            embedUrl: `https://hdplay4u.net/${imdbCandidate}`,
            sourceUrl: `https://hdplay4u.net/${imdbCandidate}`,
            sourceHost: 'hdplay4u.net',
            kind: 'iframe',
            quality: 'HD',
          });
        }
      }
      // Also synthesize additional backup mirrors when fewer than 6 healthy mirrors remain
      if (baseList.length < 6) {
        if (imdbCandidate) {
          baseList.push(...buildVerifiedMovieMirrors(imdbCandidate, isSeriesItem, '1', '1', false));
        }
        const tmdbId =
          video.tmdbId ||
          movieDetails?.tmdbId ||
          video.id.match(/^n27-(\d{2,10})$/i)?.[1] ||
          video.description?.match(/TMDB\s*#(\d{2,10})\b/i)?.[1] ||
          baseList
            .map((s) =>
              s.embedUrl?.match(/\/(?:embed\/)?(?:movie|tv)\/(?:tmdb\/)?(\d{2,10})\b/i)?.[1]
            )
            .find(Boolean) ||
          '';
        if (tmdbId) {
          baseList.push(...buildVerifiedTmdbMirrors(tmdbId, isSeriesItem));
        }
      }
    }
    const cleaned = sanitizeEmbedServers(baseList, video.imdbId || movieDetails?.imdbId);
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
      const rank = (s: EmbedServer) => {
        const fb = isFallbackTvServer(s);
        if (fb) return 4000;
        const exact = Boolean(s.isExactMatch || /\/api\/sports\/embed\?.*slug=/i.test(s.embedUrl));
        if (exact && s.verified && s.kind === 'video') return 0 + Math.min(s.latencyMs ?? 500, 900);
        if (exact && s.kind === 'iframe') return 1000;
        if (exact && s.kind === 'video') return 2000;
        return 3000;
      };
      return {
        servers: unique.sort((a, b) => rank(a) - rank(b)),
        hiddenEnglishCount: 0,
        hasHindiGuaranteed: false,
      };
    }
    const cleanEmbedPool = unique.filter(
      (s) =>
        !/\/api\/filmyfly\/|filmyfly\.|arrowtv\.net\/(?:watch|embed)\/|1tube\.org\/watch\//i.test(
          `${s.embedUrl || ''} ${s.sourceHost || ''}`
        ) && !/\[SAMPLE\]/i.test(String(s.label || ''))
    );
    const pool = cleanEmbedPool.length > 0 ? cleanEmbedPool : unique;
    const hindiSafe = pool.filter((s) => isHindiSafeServer(s));
    const hindiPool = hindiSafe.length > 0 ? hindiSafe : pool;
    const hindiGuaranteedOnly = hindiPool.filter((s) => isHindiGuaranteedServer(s));
    const hasHindiGuaranteed = hindiGuaranteedOnly.length > 0;
    const blockedEnglishCount = hindiPool.filter((s) => isGlobalEnglishIframe(s)).length;
    const strictHindiList =
      hasHindiGuaranteed && !allowEnglishFallback
        ? hindiPool.filter((s) => !isGlobalEnglishIframe(s))
        : hindiPool;
    const safeUnique = strictHindiList.length > 0 ? strictHindiList : hindiPool;
    const hiddenEnglishCount =
      hasHindiGuaranteed && !allowEnglishFallback ? blockedEnglishCount : 0;

    // STRICT HINDI-AUDIO-FIRST + 500 MB SAVER-COMPATIBLE ORDER:
    // 0) Direct Hindi-locked HLS (/api/stream/hdplay/ — strips non-Hindi tracks + adaptive 360p!)
    // 1) HDPlay4u Hindi Dub Backup iframe (hdplay4u.net)
    // 2) Other Hindi-tagged direct video (hdhub4u, vegamovies, Hindi archive.org)
    //    NOTE: placed after hdplay HLS because raw hdhub4u MKVs are 1+ GB & can default to English Track 1
    // 3) Other Hindi-tagged iframes
    // 4) Global English/untagged iframes (excluded when Hindi servers exist unless user opts in)
    const isPrimaryStableIframe = (srv: EmbedServer): boolean =>
      /(?:vidprime\.top|framextv\.app|vidsrc\.to)/i.test(srv.embedUrl || '');
    const isCineLiteIframe = (srv: EmbedServer): boolean =>
      /embed\.cinelite\.(?:st|wtf)/i.test(srv.embedUrl || '');
    const netBucket = detectNetworkBucket(Boolean(dataSaver));
    const scoreServer = (srv: EmbedServer): number => {
      const host = (srv.sourceHost || extractHost(srv.embedUrl) || '').toLowerCase();
      const emp = host ? getEmpiricalProviderScore(host, netBucket) : null;
      const isHdPlayLocked = isHindiLockedHlsUrl(srv.embedUrl);
      const isHdPlayNet = /hdplay4u\.(?:net|tv)/i.test(srv.embedUrl || '');
      const isHindiSrv = isHindiGuaranteedServer(srv) || /\barchive\b/i.test(`${srv.sourceHost || ''} ${srv.embedUrl || ''}`);
      let base = 800;
      if (isHdPlayLocked) base = 0;
      else if (isHdPlayNet && srv.kind === 'iframe') base = 60;
      else if (srv.kind === 'video' && isHindiSrv) base = isHlsStreamUrl(srv.embedUrl) ? 140 : 200;
      else if (isHindiSrv) base = 280;
      else if (srv.kind === 'video') base = isHlsStreamUrl(srv.embedUrl) ? 480 : 540;
      else if (isPrimaryStableIframe(srv)) base = 680;
      else if (isCineLiteIframe(srv)) base = 750;

      const printText = `${srv.label || ''} ${srv.quality || ''} ${srv.embedUrl || ''}`;
      if (/\b(?:web-?dl|webrip|bluray|blu-ray|bdrip|hdrip|clean(?:\s*audio)?|ott)\b/i.test(printText)) {
        base -= 40;
      } else if (/\b(?:hdcam|camrip|cam|hdtc|tsrip|predvd|hall\s*print|projector)\b/i.test(printText)) {
        base += isHindiSrv ? 50 : 250;
      }
      if (emp && emp.samples >= 1) {
        if (emp.samples >= 2 && emp.successRate < 0.25) {
          base += isHdPlayLocked ? 120 : 450;
        } else {
          base -= Math.round(emp.successRate * 40);
          if (emp.avgStartupMs !== null) {
            base += Math.min(35, Math.round(emp.avgStartupMs / 300));
          }
        }
      }
      const hScore = getHostHealthScore(srv.embedUrl || '');
      if (hScore <= 25) base += isHdPlayLocked ? 20 : 65;
      else if (hScore >= 85) base -= 8;
      return base;
    };
    return {
      servers: safeUnique.sort((a, b) => scoreServer(a) - scoreServer(b)),
      hiddenEnglishCount,
      hasHindiGuaranteed,
    };
  }, [video.servers, video.imdbId, video.tmdbId, video.category, video.id, video.description, movieDetails, resolvedServers, isLiveSportsMatch, isFallbackTvServer, dataSaver, allowEnglishFallback]);

  const allServers = serverBuildResult.servers;
  const hiddenEnglishCount = serverBuildResult.hiddenEnglishCount;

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

  // Stable refs so movie initialization effect NEVER resets mid-playback when dataSaver / ad callbacks change
  const initDataSaverRef = useRef(dataSaver);
  initDataSaverRef.current = dataSaver;
  const initIsLiveSportsRef = useRef(isLiveSportsMatch);
  initIsLiveSportsRef.current = isLiveSportsMatch;
  const initIsFallbackTvRef = useRef(isFallbackTvServer);
  initIsFallbackTvRef.current = isFallbackTvServer;
  const initScoreDirectRef = useRef(scoreDirectServerForSaver);
  initScoreDirectRef.current = scoreDirectServerForSaver;
  const initStopSpeechRef = useRef(stopSpeech);
  initStopSpeechRef.current = stopSpeech;
  const initCanShowAdRef = useRef(canShowScheduledAd);
  initCanShowAdRef.current = canShowScheduledAd;
  const initCanShowVastRef = useRef(canShowVastOverlay);
  initCanShowVastRef.current = canShowVastOverlay;

  // Live network status listener for status indicator badge
  useEffect(() => {
    const updateNet = () => {
      if (typeof navigator === 'undefined') return;
      if (!navigator.onLine) {
        setNetworkState('offline');
        return;
      }
      setNetworkState(isSlowNetworkConnection(false) ? 'slow' : 'online');
    };
    updateNet();
    window.addEventListener('online', updateNet);
    window.addEventListener('offline', updateNet);
    const conn = (navigator as Navigator & { connection?: EventTarget }).connection;
    conn?.addEventListener?.('change', updateNet);
    return () => {
      window.removeEventListener('online', updateNet);
      window.removeEventListener('offline', updateNet);
      conn?.removeEventListener?.('change', updateNet);
    };
  }, []);

  useEffect(() => {
    const initialServers = videoServersRef.current;
    const slowNet = isSlowNetworkConnection(initDataSaverRef.current);
    const inSandbox = isRunningInSandboxedIframe();
    const directCandidates = initialServers.filter((s) => s.kind === 'video');
    const requestedServer = initialServerId
      ? initialServers.find((s) => s.id === initialServerId)
      : undefined;
    let initialPick: EmbedServer | undefined = requestedServer ?? initialServers[0];
    if (!requestedServer && initIsLiveSportsRef.current) {
      const exactPick =
        initialServers.find(
          (s) => !initIsFallbackTvRef.current(s) && s.verified && s.isExactMatch && s.kind === 'video'
        ) ??
        initialServers.find(
          (s) =>
            !initIsFallbackTvRef.current(s) &&
            (s.isExactMatch || /\/api\/sports\/embed\?.*slug=/i.test(s.embedUrl))
        ) ??
        initialServers.find((s) => !initIsFallbackTvRef.current(s)) ??
        initialServers[0];
      if (exactPick) initialPick = exactPick;
    } else if (!requestedServer) {
      const backendReady = isCloudBackendHealthy();
      const isBackendOnlyStream = (u: string) => /^\/api\//i.test(u || '');
      const usableDirect = directCandidates.filter(
        (s) => backendReady || !isBackendOnlyStream(s.embedUrl)
      );
      const hdPlayDirect = backendReady
        ? usableDirect.filter((s) => /^\/api\/stream\/hdplay\//i.test(s.embedUrl))
        : [];
      if (hdPlayDirect.length > 0) {
        initialPick = hdPlayDirect[0];
      } else {
        // Defer to allServers[0] so unconditionally injected Hindi-locked HDPlay HLS plays first!
        initialPick = undefined;
      }
    }

    setAllowEnglishFallback(false);
    setSelectedServerId(initialPick?.id ?? '');
    setResolvedServers([]);
    setEmbedBlocked(false);
    setFallbackNotice(null);
    setProxyFallbackUrl(null);
    setShowDirectInput(false);
    setCustomDirectUrl('');
    setCustomDirectError(null);
    setNeedsSoundTap(false);
    autoplayMutedFallbackRef.current = false;
    setMovieDetails(null);
    setDetailsPosterFailed(false);
    setRemoteRelated([]);
    checkedServerIdsRef.current = new Set();
    autoBlockedIdsRef.current = new Set();
    probedMirrorUrlsRef.current = new Set();
    probedMirrorResultsRef.current = new Map();
    autoHopCountRef.current = 0;
    firstPlayRetriedIdsRef.current.clear();
    autoResolveAttemptedRef.current = new Set();
    setShowAllServers(false);
    setShowServerDrawer(false);

    // Preserve user's locked quality preference across movies (never force auto-upscale!)
    const prefQ = preferredQualityRef.current;
    setHlsLevels([]);
    setSelectedHlsLevel(prefQ === 'auto' ? -3 : prefQ === '144' || prefQ === '240' ? -2 : -1);
    setActiveHlsLevel(-1);
    setHlsAudioTracks([]);
    setSelectedHlsAudioTrack(-1);
    setActiveHlsAudioTrack(-1);
    setHlsSubtitleTracks([]);
    setSelectedHlsSubtitleTrack(-1);
    setSubtitleMenuOpen(false);
    setAudioMenuOpen(false);
    setQualityAutoMode(prefQ === 'auto');
    setPlaybackPhase(initialPick ? 'LOADING' : 'ERROR');
    setIsVideoPaused(false);
    setIsBuffering(initialPick?.kind === 'video');
    setQualityMenuOpen(false);
    pendingResumeSecRef.current = null;
    lastKnownPlaybackSecRef.current = 0;
    waitStartTimeRef.current = 0;
    lastDurationRef.current = 0;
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
    initStopSpeechRef.current();

    setMidRollRound(0);
    setAdPodIndex(1);
    setIsMidRollBreak(false);
    setOverBreakBadge(null);
    setNativeAdFailedKey('');
    setInlineBannerFailedKey('');
    lastInlineBannerTriggerKeyRef.current = '';
    lastObservedOverRef.current = null;
    watchSecondsSinceLastAdRef.current = 0;
    setBufferedEndSec(0);
    setVideoDurationSec(0);
    setRemuxDurationSec(0);
    setRemuxSeekBaseSec(0);
    adCountdownValRef.current = null;
    setAdCountdownSec(null);
    // Show 2-ad pre-roll pod on EVERY movie, web series, OR live cricket click (3s guard against accidental double-taps)
    const PREROLL_COOLDOWN_MS = 3 * 1000;
    const nowTs = Date.now();
    let lastSessionPreRoll = 0;
    try {
      lastSessionPreRoll = Number(sessionStorage.getItem('cp_last_preroll_at') || 0);
    } catch {}
    const cooldownReady = !lastSessionPreRoll || nowTs - lastSessionPreRoll >= PREROLL_COOLDOWN_MS;
    if (initCanShowVastRef.current && cooldownReady) {
      lastAdAttemptAtRef.current = nowTs;
      lastAdmobTriggerKeyRef.current = '';
      try {
        sessionStorage.setItem('cp_last_preroll_at', String(nowTs));
      } catch {}
      setPreRollDismissed(false);
    } else {
      setPreRollDismissed(true);
    }

    // Immediately prewarm & pre-probe top candidate servers in parallel while the ad plays
    // so the working stream is already verified & buffered the exact millisecond the ad ends!
    prewarmStreamForVideo(videoServersRef.current);
    const probeCandidates = (videoServersRef.current ?? [])
      .filter((s) => s.kind === 'iframe' && /^https?:\/\//i.test((s.embedUrl || '').trim()))
      .slice(1, 5);
    const localProxyBaseMount = getNativeLocalStreamBaseUrl();
    for (const candidate of probeCandidates) {
      const candidateUrl = (candidate.embedUrl || '').trim();
      if (!candidateUrl || probedMirrorUrlsRef.current.has(candidateUrl) || probedMirrorResultsRef.current.has(candidateUrl)) {
        continue;
      }
      probedMirrorUrlsRef.current.add(candidateUrl);
      const probeEndpoint =
        !isCloudBackendHealthy() && localProxyBaseMount
          ? `${localProxyBaseMount}/mirror-probe?url=${encodeURIComponent(candidateUrl)}`
          : apiUrl(`/api/stream/probe-mirror?url=${encodeURIComponent(candidateUrl)}`);
      void fetch(probeEndpoint, { signal: AbortSignal.timeout(4500) })
        .then((r) => (r.ok ? r.json() : null))
        .then(
          (
            data: {
              dead?: boolean;
              status?: number;
              statusLabel?: SourceHealthStatus;
              latencyMs?: number;
              reason?: string;
              embeddable?: boolean;
            } | null
          ) => {
            if (!data) {
              probedMirrorResultsRef.current.set(candidateUrl, {
                statusLabel: 'slow',
                reason: 'Probe unavailable — player still attempting playback',
                dead: false,
              });
              return;
            }
            const statusLabel: SourceHealthStatus =
              data.statusLabel ??
              (data.status === 401 || data.status === 403
                ? 'auth_required'
                : data.embeddable === false
                  ? 'unsupported'
                  : data.dead
                    ? 'unavailable'
                    : typeof data.latencyMs === 'number' && data.latencyMs > 2500
                      ? 'slow'
                      : 'available');
            const reasonLower = (data.reason || '').toLowerCase();
            const isSoftProbeBlock =
              statusLabel === 'auth_required' ||
              statusLabel === 'slow' ||
              reasonLower.includes('cloudflare') ||
              reasonLower.includes('probe_timeout');
            const isDead =
              !isSoftProbeBlock &&
              Boolean(data.dead || statusLabel === 'unavailable' || statusLabel === 'unsupported');
            probedMirrorResultsRef.current.set(candidateUrl, {
              statusLabel,
              httpStatus: data.status || undefined,
              latencyMs: data.latencyMs,
              reason: data.reason,
              dead: isDead,
            });
          }
        )
        .catch(() => {
          probedMirrorResultsRef.current.set(candidateUrl, {
            statusLabel: 'available',
            reason: 'Probe timed out — browser embed still attempting playback',
            dead: false,
          });
        });
    }

    let revokedUrl: string | null = null;
    let cancelledBlob = false;
    setOfflineBlobUrl(null);
    void getOfflinePlaybackBlobUrl(video.id).then((blobUrl) => {
      if (!blobUrl) return;
      const playingEl = videoElRef.current;
      if (cancelledBlob || (playingEl && (playingEl.currentTime > 1.5 || playingEl.readyState >= 2))) {
        URL.revokeObjectURL(blobUrl);
        return;
      }
      revokedUrl = blobUrl;
      setOfflineBlobUrl(blobUrl);
    });
    return () => {
      if (ytHideTimerRef.current !== null) { window.clearTimeout(ytHideTimerRef.current); ytHideTimerRef.current = null; }
      cancelledBlob = true;
      if (revokedUrl) URL.revokeObjectURL(revokedUrl);
    };
  }, [video.id, initialServerId]);

  // Countdown for earned Rewarded Video Ad-Free pass
  useEffect(() => {
    if (adFreeUntil <= Date.now()) {
      setAdFreeRemainingSec(0);
      return;
    }
    const tick = () => {
      const left = Math.max(0, Math.ceil((adFreeUntil - Date.now()) / 1000));
      setAdFreeRemainingSec(left);
      if (left <= 0) setAdFreeUntil(0);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [adFreeUntil]);

  // Listen to native Android AdMob fullscreen visibility (App Open / Interstitial / Rewarded)
  useEffect(() => {
    const win = window as unknown as {
      __openframeOnNativeAdVisibilityChange?: (showing: boolean) => void;
    };
    const handler = (showing: boolean) => setNativeAdShowing(Boolean(showing));
    win.__openframeOnNativeAdVisibilityChange = handler;
    return () => {
      if (win.__openframeOnNativeAdVisibilityChange === handler) {
        delete win.__openframeOnNativeAdVisibilityChange;
      }
    };
  }, []);

  // Auto-pause movie while ANY ad is visible (keeping silent buffering alive behind the ad)
  // and auto-resume / auto-play from the EXACT saved timestamp as soon as the ad closes!
  useEffect(() => {
    const el = videoElRef.current;
    if (isAnyAdVisible) {
      if (el) {
        if (Number.isFinite(el.currentTime) && el.currentTime > 0.5) {
          adPausedResumeSecRef.current = el.currentTime;
        }
        if (!el.paused) {
          try {
            el.pause();
          } catch {}
        }
      }
      return;
    }

    if (el) {
      const saved = adPausedResumeSecRef.current;
      adPausedResumeSecRef.current = null;
      if (typeof saved === 'number' && saved > 1) {
        const dur = Number.isFinite(el.duration) ? el.duration : 0;
        if (dur <= 0 || saved < dur - 1.5) {
          try {
            el.currentTime = saved;
          } catch {}
        }
      }
      if (el.paused) {
        tryPlayUnmuted(el);
      }
    }
  }, [isAnyAdVisible]);

  // YouTube-style mid-roll scheduler: in-player VAST/IMA video ads only (never full-screen AdMob popups)
  useEffect(() => {
    if (isLiveSportsMatch || isAdFreeActive || isAnyAdVisible || !canShowVastOverlay) {
      setAdCountdownSec(null);
      return;
    }

    const intervalId = window.setInterval(() => {
      const el = videoElRef.current;
      // Only count active playback seconds (never while paused or buffering)
      const isActivelyWatching = el
        ? Boolean(!el.paused && el.readyState >= 2)
        : !embedBlocked;
      if (!isActivelyWatching) {
        adCountdownValRef.current = null;
        setAdCountdownSec(null);
        return;
      }

      // Accumulate active watch time — play a 2-ad (~30s) pod every 45 minutes
      watchSecondsSinceLastAdRef.current += 1;
      const remainingToBreak = MID_ROLL_INTERVAL_SEC - watchSecondsSinceLastAdRef.current;
      if (remainingToBreak > 5) {
        if (adCountdownValRef.current !== null) {
          adCountdownValRef.current = null;
          setAdCountdownSec(null);
        }
        return;
      }

      if (remainingToBreak > 0) {
        adCountdownValRef.current = remainingToBreak;
        setAdCountdownSec(remainingToBreak);
        return;
      }

      // 45 minutes reached -> trigger 2-ad (~30s total) pod break!
      adCountdownValRef.current = null;
      setAdCountdownSec(null);
      watchSecondsSinceLastAdRef.current = 0;
      lastAdAttemptAtRef.current = Date.now();
      lastAdmobTriggerKeyRef.current = '';
      lastInlineBannerTriggerKeyRef.current = '';
      setNativeAdFailedKey('');
      setInlineBannerFailedKey('');
      setIsMidRollBreak(true);
      setOverBreakBadge(null);
      setAdPodIndex(1);
      setMidRollRound((r) => r + 1);
      setPreRollDismissed(false);
    }, 1000);

    return () => window.clearInterval(intervalId);
  }, [
    isLiveSportsMatch,
    isAdFreeActive,
    isAnyAdVisible,
    canShowVastOverlay,
    embedBlocked,
    canShowScheduledAd,
    video.id,
  ]);

  // Detect OS-level Private DNS (e.g. dns.adguard.com) blocking Google Ads without bypassing it
  const recheckAdDns = useCallback(async (force = false) => {
    if (!adConfig?.enabled) return;
    setDnsChecking(true);
    try {
      const status = await checkAdNetworkStatus(apiUrl('/api/health'), force);
      setAdBlockedByDns(status === 'blocked');
      if (status === 'reachable') {
        setDnsBannerDismissed(false);
      }
    } finally {
      setDnsChecking(false);
    }
  }, [adConfig?.enabled]);

  useEffect(() => {
    if (!adConfig?.enabled) {
      setAdBlockedByDns(false);
      return;
    }
    void recheckAdDns(false);
  }, [adConfig?.enabled, recheckAdDns]);

  // Live Cricket Over-Break Ad Trigger: plays 1 short ad whenever a tracked live match finishes an over
  useEffect(() => {
    const overBreakEnabled =
      Boolean(adConfig?.enabled) &&
      adConfig?.cricketOverBreakAdsEnabled !== false &&
      (canShowVastOverlay || nativeAdmobActive);
    if (!isLiveSportsMatch || isAdFreeActive || !overBreakEnabled) {
      return;
    }

    let cancelled = false;
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const titleNorm = ` ${norm(video.title)} `;

    const parseOverFromScore = (score?: string): { over: number; balls: number; isTarget: boolean } | null => {
      if (!score) return null;
      const m = score.match(/\((\d+)(?:\.(\d+))?(?:\/\d+)?\s*ov\b/i);
      if (!m) return null;
      const over = Number(m[1]);
      const balls = m[2] ? Number(m[2]) : 0;
      if (!Number.isFinite(over)) return null;
      return { over, balls, isTarget: /target/i.test(score) };
    };

    const pollLiveOver = async () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      try {
        const res = await fetch(apiUrl('/api/cricket/live-center'), {
          signal: AbortSignal.timeout(7000),
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          matches?: Array<{
            id: string;
            name: string;
            status?: string;
            competitors?: Array<{ name?: string; abbreviation?: string; score?: string }>;
          }>;
        };
        const matches = Array.isArray(data.matches) ? data.matches : [];
        if (matches.length === 0) return;

        // Score match similarity strictly against the currently playing match title
        let bestMatch: (typeof matches)[number] | null = null;
        let bestScore = 0;
        for (const m of matches) {
          if (m.status === 'result') continue;
          const comps = Array.isArray(m.competitors) ? m.competitors : [];
          let hit = 0;
          for (const c of comps) {
            const cName = norm(c.name || '').split(' ')[0] || '';
            const cAbbr = norm(c.abbreviation || '');
            if (cName.length >= 3 && titleNorm.includes(` ${cName} `)) hit += 2;
            else if (cAbbr.length >= 2 && titleNorm.includes(` ${cAbbr} `)) hit += 1;
          }
          if (m.status === 'live' && hit >= 2) hit += 1;
          if (hit >= 2 && hit > bestScore) {
            bestScore = hit;
            bestMatch = m;
          }
        }
        if (!bestMatch) return;

        const parsed = (bestMatch.competitors ?? [])
          .map((c) => parseOverFromScore(c.score))
          .filter((p): p is NonNullable<typeof p> => p !== null);
        if (parsed.length === 0) return;

        // Prefer active chasing innings (contains "target") or in-progress over (.1-.5 balls), else last entry
        const activeInnings =
          parsed.find((p) => p.isTarget) ??
          parsed.find((p) => p.balls > 0) ??
          parsed[parsed.length - 1];
        const currOver = activeInnings.over;

        const prev = lastObservedOverRef.current;
        if (!prev || prev.matchId !== bestMatch.id || currOver < prev.over) {
          lastObservedOverRef.current = { matchId: bestMatch.id, over: currOver };
          return;
        }
        if (currOver > prev.over) {
          lastObservedOverRef.current = { matchId: bestMatch.id, over: currOver };
          const now = Date.now();
          if (now - lastOverBreakAdAtRef.current >= 55_000) {
            lastOverBreakAdAtRef.current = now;
            lastAdAttemptAtRef.current = now;
            lastAdmobTriggerKeyRef.current = '';
            lastInlineBannerTriggerKeyRef.current = '';
            setNativeAdFailedKey('');
            setInlineBannerFailedKey('');
            setIsMidRollBreak(false);
            setOverBreakBadge(`Over ${currOver} Break · Ad`);
            setAdPodIndex(1);
            setMidRollRound((r) => r + 1);
            setPreRollDismissed(false);
          }
        }
      } catch {
        // Ignore transient network errors while watching live cricket
      }
    };

    const startTimer = window.setTimeout(() => {
      void pollLiveOver();
    }, 1500);
    const pollTimer = window.setInterval(() => {
      void pollLiveOver();
    }, 20_000);

    return () => {
      cancelled = true;
      window.clearTimeout(startTimer);
      window.clearInterval(pollTimer);
    };
  }, [
    isLiveSportsMatch,
    isAdFreeActive,
    adConfig?.enabled,
    adConfig?.cricketOverBreakAdsEnabled,
    canShowVastOverlay,
    nativeAdmobActive,
    video.title,
    video.id,
  ]);

  const activeAdTriggerKey = `${video.id}:m${midRollRound}:ad${adPodIndex}`;
  const allowFullscreenAdmobPopup = adConfig?.useFullscreenAdmobFallback !== false;
  // Priority 1: Google AdMob inline banner strictly inside the 16:9 video room (YouTube style)
  const preferInlineBannerFirst = Boolean(
    hasNativeInlineBannerEngine() &&
      !adBlockedByDns &&
      !preRollDismissed &&
      adConfig?.enabled &&
      adConfig?.preRollEnabled &&
      inlineBannerFailedKey !== activeAdTriggerKey
  );
  // Priority 2: Full-display Google AdMob Interstitial fallback when inline banner ID is missing / no-fill
  const preferNativeAdmobFirst = Boolean(
    allowFullscreenAdmobPopup &&
      nativeAdmobActive &&
      !adBlockedByDns &&
      !preRollDismissed &&
      adConfig?.enabled &&
      adConfig?.preRollEnabled &&
      !preferInlineBannerFirst &&
      nativeAdFailedKey !== activeAdTriggerKey
  );

  // Sync native inline banner bounds on resize/scroll without re-invoking loadAd
  useEffect(() => {
    if (!preferInlineBannerFirst) return;
    const syncBounds = () => {
      const node = stageRef.current;
      if (!node) return;
      const r = node.getBoundingClientRect();
      updateNativeInlineBannerBounds(
        { left: r.left, top: r.top, width: r.width, height: r.height },
        r.width >= 20 && r.height >= 20
      );
    };
    window.addEventListener('resize', syncBounds, { passive: true });
    window.addEventListener('scroll', syncBounds, { passive: true, capture: true });
    return () => {
      window.removeEventListener('resize', syncBounds);
      window.removeEventListener('scroll', syncBounds, true);
    };
  }, [preferInlineBannerFirst]);

  // Android APK-first inline 16:9 AdMob Banner overlay (strictly inside stageRef — NEVER full-screen)
  const overBreakBadgeRef = useRef(overBreakBadge);
  overBreakBadgeRef.current = overBreakBadge;
  const isMidRollBreakRef = useRef(isMidRollBreak);
  isMidRollBreakRef.current = isMidRollBreak;
  const adPodIndexRef = useRef(adPodIndex);
  adPodIndexRef.current = adPodIndex;
  const recordAdShownRef = useRef(recordAdShown);
  recordAdShownRef.current = recordAdShown;

  useEffect(() => {
    if (!preferInlineBannerFirst) {
      lastInlineBannerTriggerKeyRef.current = '';
      hideNativeInlineBannerAd();
      return;
    }
    if (lastInlineBannerTriggerKeyRef.current === activeAdTriggerKey) return;
    const el = stageRef.current;
    if (!el) {
      setInlineBannerFailedKey(activeAdTriggerKey);
      return;
    }

    lastInlineBannerTriggerKeyRef.current = activeAdTriggerKey;
    const isOverBreak = Boolean(overBreakBadgeRef.current);
    const podTotal = isOverBreak ? 1 : AD_POD_TOTAL;
    const durationSec = isMidRollBreakRef.current && !isOverBreak ? 15 : 10;
    const skipAfterSec = Math.min(5, durationSec);
    const rect = el.getBoundingClientRect();
    let cancelled = false;

    void showNativeInlineBannerAd({
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      adIndex: adPodIndexRef.current,
      adTotal: podTotal,
      durationSec,
      skipAfterSec,
      badgeLabel: overBreakBadgeRef.current ?? undefined,
    }).then((shown) => {
      if (cancelled) return;
      if (shown) {
        recordAdShownRef.current();
        if (adPodIndexRef.current < podTotal) {
          setAdPodIndex((idx) => idx + 1);
          return;
        }
        setOverBreakBadge(null);
        setIsMidRollBreak(false);
        setPreRollDismissed(true);
        setAdPodIndex(1);
        watchSecondsSinceLastAdRef.current = 0;
        return;
      }
      // Inline banner unavailable (no-fill / missing Release Banner ID / DNS block): show solid opaque VastPreRollPlayer
      setInlineBannerFailedKey(activeAdTriggerKey);
    });

    return () => {
      cancelled = true;
      hideNativeInlineBannerAd();
    };
  }, [preferInlineBannerFirst, activeAdTriggerKey]);

  // Ensure native inline banner overlay is always cleaned up on player unmount
  useEffect(() => {
    return () => {
      hideNativeInlineBannerAd();
    };
  }, []);

  // Priority 2: Full-display Google AdMob fallback (runs when inline banner is unavailable / fails / empty ID)
  useEffect(() => {
    if (!preferNativeAdmobFirst) {
      lastAdmobTriggerKeyRef.current = '';
      return;
    }
    if (lastAdmobTriggerKeyRef.current === activeAdTriggerKey) return;
    lastAdmobTriggerKeyRef.current = activeAdTriggerKey;

    const isOverBreak = Boolean(overBreakBadgeRef.current);
    const podTotal = isOverBreak ? 1 : AD_POD_TOTAL;
    const currentAdIdx = adPodIndexRef.current;
    let cancelled = false;

    void showNativeAdmobInterstitial(currentAdIdx > 1).then((shown) => {
      if (cancelled) return;
      if (shown) {
        recordAdShownRef.current();
        if (currentAdIdx < podTotal) {
          setAdPodIndex((idx) => idx + 1);
          return;
        }
        setOverBreakBadge(null);
        setIsMidRollBreak(false);
        setPreRollDismissed(true);
        setAdPodIndex(1);
        watchSecondsSinceLastAdRef.current = 0;
        return;
      }
      // Native AdMob unavailable (no-fill or DNS block): hand off smoothly to VastPreRollPlayer / Direct Sponsor
      setNativeAdFailedKey(activeAdTriggerKey);
    });

    return () => {
      cancelled = true;
    };
  }, [preferNativeAdmobFirst, activeAdTriggerKey]);

  const handleWatchRewardedForAdFree = useCallback(async () => {
    if (rewardedBusy || !hasNativeAdmobEngine()) return;
    setRewardedBusy(true);
    try {
      const res = await showNativeAdmobRewardedWithResult();
      if (res.earned) {
        const until = Date.now() + 2 * 60 * 60 * 1000;
        setAdFreeUntil(until);
        try {
          localStorage.setItem(AD_FREE_STORAGE_KEY, String(until));
        } catch {}
        setPreRollDismissed(true);
        setFallbackNotice('Reward unlocked: 2 hours ad-free viewing active!');
      } else if (res.shown) {
        setFallbackNotice('Watch the full video ad to unlock 2 hours ad-free viewing.');
      } else {
        setFallbackNotice('Rewarded video is loading — please try again in a few seconds.');
      }
    } finally {
      setRewardedBusy(false);
    }
  }, [rewardedBusy]);

  const handleSubmitCrowdReport = useCallback(
    async (reason: 'not_playing' | 'wrong_language' | 'wrong_movie') => {
      if (reportBusy) return;
      setReportBusy(true);
      setReportMenuOpen(false);
      try {
        const res = await fetch(apiUrl('/api/movies/report'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoId: video.id, title: video.title, reason }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          hidden?: boolean;
          message?: string;
        } | null;
        window.dispatchEvent(new CustomEvent('cp:crowd-report-updated'));
        if (data?.hidden && !video.isUnavailable) {
          onToggleUnavailable(video.id);
        }
        setFallbackNotice(
          data?.message || 'Report received — Crowd-Shield is checking for a working Hindi mirror.'
        );
      } catch {
        setFallbackNotice('Could not send report right now — please try again.');
      } finally {
        setReportBusy(false);
      }
    },
    [reportBusy, video.id, video.title, video.isUnavailable, onToggleUnavailable]
  );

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
      const saverFlag = isSlowNetworkConnection(initDataSaverRef.current);
      const caps = getBrowserCodecCapabilities();
      const extractedImdb =
        video.imdbId ||
        movieDetails?.imdbId ||
        video.id.match(/^(?:hp4u|tp|imdb)-(tt\d{6,10})/i)?.[1] ||
        (server.embedUrl || server.sourceUrl || '').match(/\b(tt\d{6,10})\b/i)?.[1];
      setResolvingMirror(true);
      const tryHdPlayClientFallback = async (forceSwitch: boolean): Promise<boolean> => {
        const cleanTitle = normalizeMovieSearchTitle(sanitizeDisplayTitle(targetVideoTitle));
        if (cleanTitle.length < 2) return false;
        const isSeriesGuess = /\b(?:series|season|s\d{1,2}|ep(?:isode)?)\b/i.test(`${video.category || ''} ${targetVideoTitle}`);
        const [directHp, iaMirrors, cinemetaHit] = await Promise.all([
          fetchDirectHdPlayFallback({ q: cleanTitle, page: 1, preferDirectEmbeds: true }),
          searchArchiveHindiDirectFallback(cleanTitle, 3),
          searchCinemetaExactImdbFallback(targetVideoTitle, video.year, isSeriesGuess),
        ]);
        if (activeVideoIdRef.current !== targetVideoId) return false;
        if (cinemetaHit && cinemetaHit.servers.length > 0) {
          const cmServers = cinemetaHit.servers
            .map((srv) => ({
              ...srv,
              id: `srv-cm-${srv.id}`,
            }))
            .filter((srv) => isHindiSafeServer(srv));
          if (cmServers.length > 0) {
            setResolvedServers((prev) => {
              const map = new Map<string, EmbedServer>();
              for (const s of prev) map.set(s.embedUrl, s);
              for (const s of cmServers) {
                if (!map.has(s.embedUrl)) map.set(s.embedUrl, s);
              }
              return Array.from(map.values());
            });
            if (forceSwitch) {
              const firstCm =
                cmServers.find(
                  (x) =>
                    !autoBlockedIdsRef.current.has(x.id) &&
                    !autoBlockedIdsRef.current.has(x.embedUrl)
                ) ?? cmServers[0];
              if (firstCm) {
                setSelectedServerId(firstCm.id);
                setEmbedBlocked(false);
                setFallbackNotice(`Loaded verified IMDb mirrors for ${cinemetaHit.title}.`);
                return true;
              }
            }
          }
        }
        const matchedHpItems = (directHp.items ?? []).filter(
          (hp) =>
            !isNonMovieTrailerOrNewsTitle(hp.title) && !/\b(song|ost|jukebox|shemaroo|lyrical|audio\s*song|video\s*song)\b/i.test(hp.title || "") &&
            isSameMovieIdentity(hp.title, targetVideoTitle, {
              targetYear: video.year,
              candidateYear: hp.year,
              targetImdbId: extractedImdb,
              candidateImdbId: hp.imdbId,
            })
        );
        // Never attach an unrelated movie when no exact match exists
        const hpPool = matchedHpItems;
        const altServers = [
          ...hpPool.flatMap((hp) => hp.servers ?? []),
          ...iaMirrors,
        ].filter((s) => isHindiSafeServer(s));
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
          setFallbackNotice('Switched to exact match HD stream.');
        }
        return true;
      };

      const extractedTmdb =
        video.tmdbId ||
        movieDetails?.tmdbId ||
        video.id.match(/^n27-(\d{2,10})$/i)?.[1] ||
        server.embedUrl.match(/embed\.vidrift\.net\/embed\/(?:movie|tv)\/(\d{2,10})/i)?.[1] ||
        '';

      try {
        const params = new URLSearchParams();
        params.set('url', server.sourceUrl || server.embedUrl);
        params.set('title', targetVideoTitle);
        params.set('category', video.category);
        params.set('saver', saverFlag ? '1' : '0');
        params.set('codecs', caps.preferredCodecsParam);
        if (video.year) params.set('year', String(video.year));
        if (extractedImdb) params.set('imdbId', extractedImdb.toLowerCase());
        if (extractedTmdb) params.set('tmdbId', extractedTmdb);
        if (forceFindMirrors) params.set('findMirrors', '1');

        const res = await fetch(apiUrl(`/api/stream/resolve?${params.toString()}`), {
          signal: AbortSignal.timeout(14000),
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
        ].filter(
          (s) =>
            !/youtube(?:-nocookie)?\.com|youtu\.be/i.test(s.embedUrl) &&
            isHindiSafeServer(s)
        );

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
              tmdbId: extractedTmdb || undefined,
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
                    if (!map.has(s.embedUrl) && isHindiSafeServer(s)) map.set(s.embedUrl, s);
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
          (d) =>
            isHindiSafeServer(d) &&
            !autoBlockedIdsRef.current.has(d.id) &&
            !autoBlockedIdsRef.current.has(d.embedUrl)
        );

        // NEVER interrupt an already-playing direct <video> stream with a background auto-switch
        const isAlreadyPlayingVideo =
          server.kind === 'video' &&
          Boolean(videoElRef.current && (videoElRef.current.currentTime > 1 || videoElRef.current.readyState >= 2));

        // NEVER kill a working VegaMovies/FilmyFly stream just because /api/stream/resolve returned empty directServers!
        // Instead, immediately upgrade to a verified live /api/stream/hdplay/ HLS stream whenever available!
        const hasLiveHdPlayUpgrade =
          !/^\/api\/stream\/hdplay\//i.test(server.embedUrl) &&
          (data.directServers ?? []).some(
            (d) =>
              /^\/api\/stream\/hdplay\//i.test(d.embedUrl) &&
              isHindiSafeServer(d) &&
              !autoBlockedIdsRef.current.has(d.id) &&
              !autoBlockedIdsRef.current.has(d.embedUrl)
          );
        const isDeadHdHubFileStream =
          server.kind === 'video' &&
          /^\/api\/hdhub4u\/stream/i.test(server.embedUrl) &&
          Array.isArray(data.directServers) &&
          data.directServers.length > 0 &&
          !data.directServers.some((d) => d.embedUrl === server.embedUrl);

        const isUnresolvedManagedProxy =
          server.kind === 'video' &&
          /^\/api\/(?:filmyfly|vegamovies|hdhub4u)\/stream/i.test(server.embedUrl) &&
          (data.directServers ?? []).filter(
            (d) =>
              d.embedUrl !== server.embedUrl &&
              !/^\/api\/filmyfly\/stream/i.test(d.embedUrl) &&
              !autoBlockedIdsRef.current.has(d.id) &&
              !autoBlockedIdsRef.current.has(d.embedUrl)
          ).length === 0 &&
          (data.backupServers ?? []).length > 0;

        // NEVER interrupt a working iframe or already-playing <video> just because a background mirror exists.
        // Auto-switch when user taps Auto-Fix, verified Multi-Audio HLS upgrade exists, HDHub4u file link is replaced,
        // managed proxy has no working direct stream while verified backup mirrors exist, embedding is blocked, or host rejects sandboxing.
        const shouldAutoSwitch =
          !isAlreadyPlayingVideo &&
          (forceFindMirrors ||
            hasLiveHdPlayUpgrade ||
            isDeadHdHubFileStream ||
            isUnresolvedManagedProxy ||
            (server.kind === 'iframe' &&
              (data.embedAllowed === false ||
                (inSandbox && isKnownSandboxBlockingEmbed(server.embedUrl)))));

        if (shouldAutoSwitch) {
          const directPool = (data.directServers ?? []).filter(
            (d) =>
              isHindiSafeServer(d) &&
              d.embedUrl !== server.embedUrl &&
              !autoBlockedIdsRef.current.has(d.id) &&
              !autoBlockedIdsRef.current.has(d.embedUrl)
          );
          const hdPlayUpgrade = directPool.find((d) => /^\/api\/stream\/hdplay\//i.test(d.embedUrl));
          const bestDirect =
            hdPlayUpgrade ??
            [...directPool].sort(
              (a, b) => scoreDirectServerForSaver(a, saverFlag) - scoreDirectServerForSaver(b, saverFlag)
            )[0] ??
            (freshDirect && freshDirect.embedUrl !== server.embedUrl ? freshDirect : undefined);
          const blockedHost = (() => {
            try {
              return new URL(server.embedUrl, window.location.origin).hostname.replace(/^www\./, '').toLowerCase();
            } catch {
              return (server.sourceHost || '').toLowerCase();
            }
          })();
          const nonSandboxBackups = (data.backupServers ?? []).filter((b) => {
            if (!isHindiSafeServer(b)) return false;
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
          const isBackupAlive = (u: string) =>
            !/(?:rivestream\.app|moviesapi\.club|embed\.su|multiembed\.mov|vidjoy\.pro|vidsrc\.pm|nontongo\.win|vidsrc\.xyz|vidsrc\.cc|streams\.theneozen\.com|embed\.vidrift\.net|2embed\.cc|hdplay4u\.net\/(?:movie|embed)\/|arrowtv\.net\/embed\/)/i.test(u);
          const aliveBackups = nonSandboxBackups.filter((b) => isBackupAlive(b.embedUrl));
          const hasHindiInAlive = aliveBackups.some((b) => isHindiGuaranteedServer(b));
          const hindiFirstBackups =
            hasHindiInAlive && !allowEnglishFallback
              ? aliveBackups.filter((b) => !isGlobalEnglishIframe(b))
              : aliveBackups;
          const bestNonYtBackup =
            hindiFirstBackups.find((b) => /hdplay4u\.(?:net|tv)/i.test(b.embedUrl)) ??
            hindiFirstBackups.find((b) => isHindiGuaranteedServer(b)) ??
            (allowEnglishFallback || !hasHindiInAlive
              ? (hindiFirstBackups.find((b) => /framextv\.app/i.test(b.embedUrl)) ??
                 hindiFirstBackups.find((b) => /vidprime\.top/i.test(b.embedUrl)) ??
                 hindiFirstBackups.find((b) => /embed\.cinelite\.(?:wtf|st)/i.test(b.embedUrl)) ??
                 hindiFirstBackups.find((b) => /autoembed\.me/i.test(b.embedUrl)) ??
                 hindiFirstBackups.find((b) => /vidsrc\.(?:sh|to)/i.test(b.embedUrl)) ??
                 hindiFirstBackups[0])
              : hindiFirstBackups[0]);
          const bestBackup =
            bestNonYtBackup ??
            (inSandbox
              ? data.backupServers?.find(
                  (b) =>
                    isHindiSafeServer(b) &&
                    !autoBlockedIdsRef.current.has(b.id) &&
                    !autoBlockedIdsRef.current.has(b.embedUrl) &&
                    !isKnownSandboxBlockingEmbed(b.embedUrl)
                )
              : data.backupServers?.find(
                  (b) =>
                    isHindiSafeServer(b) &&
                    !autoBlockedIdsRef.current.has(b.id) &&
                    !autoBlockedIdsRef.current.has(b.embedUrl)
                ));
          const nextPick = bestDirect ?? bestBackup;

          if (nextPick) {
            const savedSec = Math.max(
              videoElRef.current && Number.isFinite(videoElRef.current.currentTime) ? videoElRef.current.currentTime : 0,
              lastKnownPlaybackSecRef.current || 0
            );
            if (savedSec > 2) pendingResumeSecRef.current = savedSec;
            setPlaybackPhase('NEXT_AUTHORIZED_SOURCE');
            setSelectedServerId(nextPick.id);
            setEmbedBlocked(false);
            window.setTimeout(() => setPlaybackPhase('LOADING'), 0);
            if (forceFindMirrors || bestDirect) {
              setFallbackNotice(
                bestDirect
                  ? 'Switched to fast Hindi HD stream.'
                  : data.reason || 'Switched to working Hindi exact-match feed.'
              );
            }
          } else {
            const recovered = await tryHdPlayClientFallback(true);
            if (
              !recovered &&
              (forceFindMirrors ||
                data.embedAllowed === false ||
                autoBlockedIdsRef.current.has(server.id) ||
                autoBlockedIdsRef.current.has(server.embedUrl) ||
                (inSandbox && isKnownSandboxBlockingEmbed(server.embedUrl)))
            ) {
              setPlaybackPhase('ERROR');
              setEmbedBlocked(true);
              recordDiagnostic({
                sourceId: server.id,
                sourceName: server.label || server.sourceHost || 'Player Source',
                status: data.embedAllowed === false ? 'unsupported' : 'unavailable',
                format: server.kind === 'iframe' ? 'Embedded Player' : 'Direct Video',
                lastError: data.reason || 'No verified playable stream responded for this title.',
              });
              setFallbackNotice('Slow connection or stream busy. Tap Retry or try Data Saver Lite mode.');
            }
          }
        }
      } catch {
        // When backend URL is unreachable (e.g. standalone APK offline from cloud server), run exact-match fallback lookup
        const recovered = await tryHdPlayClientFallback(forceFindMirrors);
        if (!recovered && forceFindMirrors) {
          setPlaybackPhase('ERROR');
        }
      } finally {
        if (activeVideoIdRef.current === targetVideoId) {
          setResolvingMirror(false);
        }
      }
    },
    [video.id, video.title, video.category, video.imdbId, video.tmdbId, video.posterUrl, video.year, movieDetails?.imdbId, movieDetails?.tmdbId, scoreDirectServerForSaver, onRepairMovieItem]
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
      const cleanTitle = normalizeMovieSearchTitle(sanitizeDisplayTitle(video.title));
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

  // Automatic client-side exact-IMDb & no-IMDb title fallback on mount for any movie missing an imdbId
  useEffect(() => {
    if (isLiveSportsMatch) return;
    const cat = (video.category || '').toLowerCase();
    if (/live\s*cricket|live\s*news|songs?|study|world\s*live/.test(cat)) return;
    const hasValidImdb = Boolean(
      (video.imdbId && /^tt\d{6,10}$/i.test(video.imdbId.trim())) ||
        video.servers.some((s) => /\btt\d{6,10}\b/i.test(`${s.embedUrl || ''} ${s.sourceUrl || ''}`))
    );
    if (hasValidImdb) return;
    const targetVideoId = video.id;
    const cleanTitle = normalizeMovieSearchTitle(sanitizeDisplayTitle(video.title));
    if (cleanTitle.length < 2) return;
    const isSeriesGuess = /\b(?:series|season|s\d{1,2}|ep(?:isode)?)\b/i.test(`${video.category || ''} ${video.title}`);
    let cancelled = false;
    void Promise.all([
      searchCinemetaExactImdbFallback(video.title, video.year, isSeriesGuess),
      searchArchiveHindiDirectFallback(cleanTitle, 2),
    ]).then(([cmHit, iaMirrors]) => {
      if (cancelled || activeVideoIdRef.current !== targetVideoId) return;
      const discovered: EmbedServer[] = [
        ...(cmHit?.servers ?? []).map((srv) => ({ ...srv, id: `srv-cm-auto-${srv.id}` })),
        ...iaMirrors,
      ].filter((srv) => isHindiSafeServer(srv));
      if (discovered.length === 0) return;
      setResolvedServers((prev) => {
        const map = new Map<string, EmbedServer>();
        for (const s of prev) map.set(s.embedUrl, s);
        for (const s of discovered) {
          if (!map.has(s.embedUrl)) map.set(s.embedUrl, s);
        }
        return Array.from(map.values());
      });
    });
    return () => {
      cancelled = true;
    };
  }, [video.id, video.title, video.year, video.category, video.imdbId, video.servers, isLiveSportsMatch]);

  // Resolve managed proxy streams quietly in background without resetting the active player
  useEffect(() => {
    if (!activeServer) return;
    const isManaged =
      activeServer.embedUrl.startsWith('/api/stream/hdplay/') ||
      activeServer.embedUrl.startsWith('/api/stream/vidaraa/') ||
      activeServer.embedUrl.startsWith('/api/vegamovies/stream') ||
      activeServer.embedUrl.startsWith('/api/filmyfly/stream') ||
      activeServer.embedUrl.startsWith('/api/hdhub4u/stream');
    if (!isManaged) return;
    if (checkedServerIdsRef.current.has(`fast:${activeServer.id}`)) return;
    checkedServerIdsRef.current.add(`fast:${activeServer.id}`);
    void runStreamResolver(activeServer, false);
    const targetVideoId = video.id;
    const targetVideoTitle = video.title;
    const cleanTitle = normalizeMovieSearchTitle(sanitizeDisplayTitle(targetVideoTitle));
    if (cleanTitle.length < 2) return;
    let cancelled = false;
    void Promise.all([
      fetchDirectHdPlayFallback({ q: cleanTitle, page: 1 }),
      searchArchiveHindiDirectFallback(cleanTitle, 2),
    ]).then(([hp, ia]) => {
      if (cancelled || activeVideoIdRef.current !== targetVideoId) return;
      const matchedHpServers = (hp.items ?? [])
        .filter(
          (it) =>
            !isNonMovieTrailerOrNewsTitle(it.title) &&
            isSameMovieIdentity(it.title, targetVideoTitle, {
              targetYear: video.year,
              candidateYear: it.year,
              targetImdbId: video.imdbId,
              candidateImdbId: it.imdbId,
            })
        )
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
        tmdbId?: string;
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
            (data.tmdbId && !video.tmdbId) ||
            (data.posterUrl && !video.posterUrl) ||
            (data.castProfiles && data.castProfiles.length > 0 && !(video.castProfiles?.length)))
        ) {
          onRepairMovieItem({
            ...video,
            imdbId: video.imdbId || data.imdbId,
            tmdbId: video.tmdbId || data.tmdbId,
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

  // Combine local category/keyword similarity + live fetched related items (strictly deduplicated, never showing current movie)
  const relatedItems = useMemo(() => {
    const currentTitleKey = getCanonicalMovieTitleKey(video.title);
    const currentImdb = (video.imdbId || '').trim().toLowerCase();
    const isCurrentMovie = (item: VideoItem): boolean => {
      if (item.id === video.id) return true;
      if (currentImdb && item.imdbId && item.imdbId.trim().toLowerCase() === currentImdb) return true;
      const itemTitleKey = getCanonicalMovieTitleKey(item.title);
      if (currentTitleKey && itemTitleKey && itemTitleKey === currentTitleKey) return true;
      if (
        isSameMovieIdentity(item.title, video.title, {
          targetYear: video.year,
          candidateYear: item.year,
          targetImdbId: currentImdb || undefined,
          candidateImdbId: item.imdbId,
        })
      ) {
        return true;
      }
      return false;
    };

    const titleTokens = new Set(
      sanitizeDisplayTitle(video.title)
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !RELATED_STOP_WORDS.has(w))
    );
    const isSong = video.category.toLowerCase().includes('song');

    const currentFranchiseKey = getFranchiseBaseKey(video.title);
    const hasValidFranchise = currentFranchiseKey.length >= 3;

    const scoredLocal = relatedCatalog
      .filter(
        (item) =>
          !isCurrentMovie(item) &&
          item.published !== false &&
          isHindiCinemaVideo(item) &&
          !isNonMovieTrailerOrNewsTitle(item.title)
      )
      .map((item) => {
        let score = 0;
        const itemFranchiseKey = getFranchiseBaseKey(item.title);
        const isSameFranchiseOrSeries =
          hasValidFranchise &&
          itemFranchiseKey.length >= 3 &&
          (itemFranchiseKey === currentFranchiseKey ||
            (currentFranchiseKey.length >= 5 && itemFranchiseKey.startsWith(currentFranchiseKey)) ||
            (itemFranchiseKey.length >= 5 && currentFranchiseKey.startsWith(itemFranchiseKey)));
        if (isSameFranchiseOrSeries) {
          score += 120;
        }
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
        return { item, score, isSameFranchiseOrSeries };
      })
      .filter((entry) => entry.score >= 5)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.item);

    // Keep same-series / all-parts items even if their canonical base matches closely
    const franchiseMatches = hasValidFranchise
      ? scoredLocal.filter((item) => {
          const k = getFranchiseBaseKey(item.title);
          return (
            k.length >= 3 &&
            (k === currentFranchiseKey ||
              (currentFranchiseKey.length >= 5 && k.startsWith(currentFranchiseKey)) ||
              (k.length >= 5 && currentFranchiseKey.startsWith(k)))
          );
        })
      : [];
    const restCombined = [...scoredLocal, ...remoteRelated.filter((item) => !isCurrentMovie(item))];
    const dedupedRest = deduplicateCinemaItems(restCombined).filter(
      (r) => !franchiseMatches.some((f) => f.id === r.id)
    );
    return [...franchiseMatches.slice(0, 8), ...dedupedRest].slice(0, 16);
  }, [relatedCatalog, remoteRelated, video.id, video.imdbId, video.category, video.title, video.year]);

  // All Parts / Seasons / Episodes for the currently playing web series or multi-part movie (including current item)
  const seriesParts = useMemo(() => {
    const baseKey = getSeriesBaseKey(video.title) || getFranchiseBaseKey(video.title);
    if (!baseKey || baseKey.length < 3) return [];
    const seenIds = new Set<string>();
    const matches: VideoItem[] = [];
    const pushIfMatch = (item: VideoItem) => {
      if (!item || !item.id || seenIds.has(item.id)) return;
      if (item.published === false || !isHindiCinemaVideo(item) || isNonMovieTrailerOrNewsTitle(item.title)) return;
      const k = getSeriesBaseKey(item.title) || getFranchiseBaseKey(item.title);
      if (
        item.id === video.id ||
        (k.length >= 3 &&
          (k === baseKey ||
            (baseKey.length >= 4 && k.startsWith(baseKey + ' ')) ||
            (k.length >= 4 && baseKey.startsWith(k + ' '))))
      ) {
        seenIds.add(item.id);
        matches.push(item);
      }
    };
    pushIfMatch(video);
    for (const item of relatedCatalog) pushIfMatch(item);
    for (const item of remoteRelated) pushIfMatch(item);
    if (matches.length <= 1) return [];
    return matches.sort((a, b) => {
      const pa = getPartSortNumber(a.title);
      const pb = getPartSortNumber(b.title);
      if (pa.season !== pb.season) return pa.season - pb.season;
      if (pa.episode !== pb.episode) return pa.episode - pb.episode;
      if (pa.part !== pb.part) return pa.part - pb.part;
      return a.title.localeCompare(b.title);
    });
  }, [relatedCatalog, remoteRelated, video]);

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

  // Unified failover for BOTH direct video AND iframe sources (never leave dead 404/XFO embeds stuck on screen!)
  const handleAdvanceFromDeadServer = useCallback(
    (failedServer: EmbedServer, reason?: string) => {
      if (stallTimerRef.current !== null) {
        window.clearTimeout(stallTimerRef.current);
        stallTimerRef.current = null;
      }
      if (loadWatchdogRef.current !== null) {
        window.clearTimeout(loadWatchdogRef.current);
        loadWatchdogRef.current = null;
      }
      setIsBuffering(false);
      // Auto-retry once on first-play direct Hindi stream warmup instead of forcing manual Retry!
      const isDirectHindiCandidate =
        failedServer.kind === 'video' &&
        /^\/api\/(?:stream\/hdplay|hdhub4u\/stream|vegamovies\/stream)/i.test(failedServer.embedUrl || '');
      if (
        !isLiveSportsMatch &&
        isDirectHindiCandidate &&
        isCloudBackendHealthy() &&
        !firstPlayRetriedIdsRef.current.has(failedServer.id)
      ) {
        firstPlayRetriedIdsRef.current.add(failedServer.id);
        setPlaybackPhase('LOADING');
        setFallbackNotice('Starting Hindi HD stream (auto-retry)...');
        window.setTimeout(() => {
          setEmbedBlocked(false);
          setProxyFallbackUrl(null);
          const el = videoElRef.current;
          if (el) {
            try {
              el.load();
              void el.play().catch(() => {});
            } catch {}
          }
        }, 850);
        return;
      }
      autoBlockedIdsRef.current.add(failedServer.id);
      autoBlockedIdsRef.current.add(failedServer.embedUrl);

      const maxSilentHops = Math.max(allServers.length, 10);
      if (autoHopCountRef.current >= maxSilentHops) {
        if (!isLiveSportsMatch && !autoResolveAttemptedRef.current.has(video.id)) {
          autoResolveAttemptedRef.current.add(video.id);
          setPlaybackPhase('NEXT_AUTHORIZED_SOURCE');
          setFallbackNotice('Searching backup Hindi mirrors automatically...');
          void runStreamResolver(failedServer, true);
          return;
        }
        setPlaybackPhase('ERROR');
        setEmbedBlocked(true);
        recordDiagnostic({
          sourceId: failedServer.id,
          sourceName: failedServer.label || failedServer.sourceHost || 'Player Source',
          status: 'unavailable',
          format: failedServer.kind === 'iframe' ? 'Embedded Player' : 'Direct Video',
          lastError: reason || 'No verified playable stream responded for this title.',
        });
        setFallbackNotice('Slow connection or stream busy. Tap Retry or switch to Lite quality.');
        return;
      }

      autoHopCountRef.current += 1;
      const inSandbox = isRunningInSandboxedIframe();
      const isPlayableCandidate = (s: EmbedServer) =>
        s.id !== failedServer.id &&
        isHindiSafeServer(s) &&
        !autoBlockedIdsRef.current.has(s.id) &&
        !autoBlockedIdsRef.current.has(s.embedUrl) &&
        !/youtube(?:-nocookie)?\.com|youtu\.be/i.test(s.embedUrl) &&
        !(inSandbox && s.kind === 'iframe' && isKnownSandboxBlockingEmbed(s.embedUrl));

      const backendReady = isCloudBackendHealthy();
      const nextServer = isLiveSportsMatch
        ? allServers.find(
            (s) =>
              s.id !== failedServer.id &&
              !isFallbackTvServer(s) &&
              !autoBlockedIdsRef.current.has(s.id) &&
              !autoBlockedIdsRef.current.has(s.embedUrl)
          )
        : (backendReady
            ? allServers.find(
                (s) => isPlayableCandidate(s) && /^\/api\/stream\/hdplay\//i.test(s.embedUrl)
              )
            : undefined) ??
          allServers.find((s) => isPlayableCandidate(s) && /hdplay4u\.(?:net|tv)\/(?:watch\/)?tt/i.test(s.embedUrl)) ??
          allServers.find(
            (s) =>
              isPlayableCandidate(s) &&
              s.kind === 'video' &&
              isHindiGuaranteedServer(s) &&
              (backendReady || !/^\/api\//i.test(s.embedUrl))
          ) ??
          allServers.find(
            (s) =>
              isPlayableCandidate(s) &&
              isHindiGuaranteedServer(s) &&
              (backendReady || !/^\/api\//i.test(s.embedUrl))
          ) ??
          allServers.find(
            (s) =>
              isPlayableCandidate(s) &&
              s.kind === 'video' &&
              (backendReady || !/^\/api\//i.test(s.embedUrl))
          ) ??
          (allowEnglishFallback
            ? (allServers.find((s) => isPlayableCandidate(s) && /framextv\.app/i.test(s.embedUrl)) ??
               allServers.find((s) => isPlayableCandidate(s) && /vidprime\.top/i.test(s.embedUrl)) ??
               allServers.find((s) => isPlayableCandidate(s) && /embed\.cinelite\.(?:wtf|st)/i.test(s.embedUrl)) ??
               allServers.find((s) => isPlayableCandidate(s) && /autoembed\.me/i.test(s.embedUrl)) ??
               allServers.find((s) => isPlayableCandidate(s) && /vidsrc\.(?:sh|to)/i.test(s.embedUrl)) ??
               allServers.find(
                 (s) =>
                   isPlayableCandidate(s) &&
                   s.kind === 'iframe' &&
                   (backendReady || !/^\/api\//i.test(s.embedUrl))
               ))
            : undefined);

      if (nextServer) {
        const isGlobalBackup = !isLiveSportsMatch && isGlobalEnglishIframe(nextServer);
        setPlaybackPhase('NEXT_AUTHORIZED_SOURCE');
        setProxyFallbackUrl(null);
        setEmbedBlocked(false);
        setSelectedServerId(nextServer.id);
        setFallbackNotice(
          isLiveSportsMatch
            ? 'Switched to exact match feed.'
            : isGlobalBackup
              ? 'Hindi dubbed server unavailable — playing English backup stream.'
              : reason
                ? `Skipped unavailable source (${reason}) — trying backup Hindi feed (${nextServer.quality || 'HD'})...`
                : `Trying backup Hindi feed (${nextServer.quality || 'HD'})...`
        );
        window.setTimeout(() => setPlaybackPhase('LOADING'), 0);
        return;
      }

      if (isLiveSportsMatch) {
        setPlaybackPhase('ERROR');
        setEmbedBlocked(true);
        setFallbackNotice('Exact match stream blocked on this network — switch Language or tap Retry.');
        return;
      }

      if (!autoResolveAttemptedRef.current.has(video.id)) {
        setPlaybackPhase('NEXT_AUTHORIZED_SOURCE');
        autoResolveAttemptedRef.current.add(video.id);
        setFallbackNotice('Searching verified Hindi mirrors for this title...');
        void runStreamResolver(failedServer, true);
        return;
      }

      setPlaybackPhase('ERROR');
      setEmbedBlocked(true);
      recordDiagnostic({
        sourceId: failedServer.id,
        sourceName: failedServer.label || failedServer.sourceHost || 'Player Source',
        status: 'unavailable',
        format: failedServer.kind === 'iframe' ? 'Embedded Player' : 'Direct Video',
        lastError: reason || 'No verified Hindi dubbed stream responded for this title.',
      });
      setFallbackNotice(
        hiddenEnglishCount > 0
          ? 'Is title ka Hindi dub server abhi offline hai. English backup chalane ke liye neeche button dabayein.'
          : 'Hindi dub server available nahi hai ya connection slow hai. Retry karein.'
      );
    },
    [allServers, runStreamResolver, isLiveSportsMatch, isFallbackTvServer, video.id, recordDiagnostic, allowEnglishFallback, hiddenEnglishCount]
  );

  const handleVideoElementError = useCallback(
    (fatalTimeSec?: number) => {
      if (!activeServer) return;
      recordMirrorResult(activeServer.embedUrl, false);
      if (activeServer.kind !== 'video') {
        handleAdvanceFromDeadServer(activeServer);
        return;
      }
      if (stallTimerRef.current !== null) {
        window.clearTimeout(stallTimerRef.current);
        stallTimerRef.current = null;
      }
      if (loadWatchdogRef.current !== null) {
        window.clearTimeout(loadWatchdogRef.current);
        loadWatchdogRef.current = null;
      }
      const savedSec = Math.max(
        videoElRef.current && Number.isFinite(videoElRef.current.currentTime) ? videoElRef.current.currentTime : 0,
        lastKnownPlaybackSecRef.current || 0,
        typeof fatalTimeSec === 'number' && Number.isFinite(fatalTimeSec) ? fatalTimeSec : 0
      );
      if (savedSec > 2) {
        pendingResumeSecRef.current = savedSec;
      }
      setIsBuffering(false);
      const raw = resolveMediaUrl(activeServer.embedUrl);
      // Step 1a: In native APK, only retry through cloud backend if it is actually healthy
      if (
        isCloudBackendHealthy() &&
        !proxyFallbackUrl &&
        raw.startsWith('http://127.0.0.1:') &&
        activeServer.embedUrl.startsWith('/api/')
      ) {
        setProxyFallbackUrl(apiUrl(activeServer.embedUrl));
        setFallbackNotice('Switching stream from local device proxy to CinePulse Cloud Server...');
        return;
      }
      // Step 1b: If direct external HTTPS video failed CORS/playback and cloud backend is healthy, retry through proxy
      if (
        isCloudBackendHealthy() &&
        !proxyFallbackUrl &&
        /^https?:\/\//i.test(raw) &&
        !raw.includes('/api/stream/proxy') &&
        !raw.includes('/api/stream/remux') &&
        !raw.includes('/api/stream/dm-hls/') &&
        !raw.includes('/api/stream/vidaraa/') &&
        !raw.includes('/api/stream/hdplay/') &&
        !raw.includes('/api/vegamovies/stream') &&
        !raw.includes('/api/filmyfly/stream') &&
        !raw.includes('/api/hdhub4u/stream') &&
        !raw.startsWith('http://127.0.0.1:')
      ) {
        setProxyFallbackUrl(apiUrl(`/api/stream/proxy?url=${encodeURIComponent(raw)}`));
        setFallbackNotice('Direct CDN blocked cross-origin access — streaming through CinePulse Proxy.');
        return;
      }
      // Step 1c: Many VegaMovies/FilmyFly/HDHub4u streams are H.264/HEVC inside MKV labeled video/webm, which Chrome/Android WebView rejects.
      // Automatically retry once through our live fragmented MP4 + AAC remuxer when cloud backend is reachable!
      const remuxApiPath = extractApiStreamPath(activeServer.embedUrl);
      if (
        isCloudBackendHealthy() &&
        (!proxyFallbackUrl || !proxyFallbackUrl.includes('/api/stream/remux')) &&
        remuxApiPath &&
        isRemuxEligibleStreamUrl(remuxApiPath)
      ) {
        setProxyFallbackUrl(apiUrl(`/api/stream/remux?src=${encodeURIComponent(remuxApiPath)}`));
        setFallbackNotice('Converting MKV stream to browser-ready MP4 automatically...');
        return;
      }
      handleAdvanceFromDeadServer(activeServer);
    },
    [activeServer, proxyFallbackUrl, handleAdvanceFromDeadServer]
  );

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
    if (autoplayMutedFallbackRef.current) {
      el.muted = true;
      if (el.paused) {
        const mutedAttempt = el.play();
        if (mutedAttempt && typeof mutedAttempt.catch === 'function') {
          mutedAttempt.catch(() => {});
        }
      }
      return;
    }
    el.muted = false;
    el.volume = selectedLang !== 'en' && activeCues ? (duckOriginal ? 0.1 : 1.0) : 1.0;
    const promise = el.play();
    if (promise && typeof promise.then === 'function') {
      promise
        .then(() => {
          autoplayMutedFallbackRef.current = false;
          setNeedsSoundTap(false);
        })
        .catch(() => {
          // If unmuted autoplay is blocked by WebView/Chrome policy, keep playing automatically muted with a non-blocking unmute pill
          autoplayMutedFallbackRef.current = true;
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
    if (Number.isFinite(t) && t > 1 && !el.seeking) {
      lastKnownPlaybackSecRef.current = t;
    }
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
            'No direct downloadable file found for this title yet. Try another Feed to save offline.',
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
    const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];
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
    (fatalTimeSec, diag?: HlsDiagnosticError) => {
      const decision = classifyPlaybackFailure({
        httpStatus: diag?.httpStatus,
        errorType: diag?.type,
        message: diag?.message,
        attemptsSoFar: autoHopCountRef.current,
      });
      performanceEngine.recordPlaybackFailure();
      if (decision.category === 'network_timeout' || decision.category === 'network_offline') {
        performanceEngine.recordNetworkFailure();
      }
      if (activeServer) {
        const host = activeServer.sourceHost || extractHost(activeServer.embedUrl);
        recordPlaybackOutcome({
          providerHost: host,
          format: isActiveDirectHls ? 'hls' : 'mp4',
          networkBucket: detectNetworkBucket(effectivePlayerSaver),
          success: false,
          failureCategory: decision.category,
        });
        recordDiagnostic({
          sourceId: activeServer.id,
          sourceName: activeServer.label || host || 'Direct Stream',
          status: decision.status,
          httpStatus: diag?.httpStatus,
          format: isActiveDirectHls ? 'HLS (.m3u8)' : 'Direct Video',
          bufferSeconds: diag?.bufferSeconds ?? liveBufferAheadSec ?? undefined,
          lastError: decision.userMessage,
        });
      }
      setPlaybackPhase('SOURCE_FAILED');
      handleVideoElementError(fatalTimeSec);
    },
    {
      dataSaver: effectivePlayerSaver,
      selectedLevel: selectedHlsLevel,
      selectedAudioTrack: selectedHlsAudioTrack,
      selectedSubtitleTrack: selectedHlsSubtitleTrack,
      startPosition: pendingResumeSecRef.current ?? lastKnownPlaybackSecRef.current,
      onLevelsLoaded: (levels) => {
        setHlsLevels(levels);
        if (activeServer) {
          recordDiagnostic({
            sourceId: activeServer.id,
            sourceName: activeServer.label || activeServer.sourceHost || 'HLS Stream',
            status: 'available',
            format: 'HLS (.m3u8)',
            bufferSeconds: liveBufferAheadSec ?? undefined,
          });
        }
        const prefQ = preferredQualityRef.current;
        if (prefQ === 'auto') {
          setSelectedHlsLevel(-3);
          return;
        }
        const targetH = Number(prefQ);
        if (targetH > 0 && levels.length > 0) {
          const exact = levels.find((l) => l.height === targetH);
          if (exact) {
            setSelectedHlsLevel(exact.index);
          } else {
            const leq = levels.filter((l) => l.height > 0 && l.height <= targetH);
            setSelectedHlsLevel(leq.length > 0 ? leq[0].index : levels[levels.length - 1].index);
          }
        }
      },
      onActiveLevelChanged: (lvl) => setActiveHlsLevel(lvl),
      onAudioTracksLoaded: (tracks) => setHlsAudioTracks(tracks),
      onActiveAudioTrackChanged: (idx) => setActiveHlsAudioTrack(idx),
      onSubtitleTracksLoaded: (tracks) => setHlsSubtitleTracks(tracks),
      onBufferStatusChanged: (ahead) => setLiveBufferAheadSec(ahead),
    }
  );

  // Switchable MP4 / Video server quality choices (when non-HLS or multiple servers exist)
  const directVideoServers = useMemo(() => {
    const vids = allServers.filter(
      (s) => s.kind === 'video' && isHindiSafeServer(s) && !autoBlockedIdsRef.current.has(s.id)
    );
    return vids.sort((a, b) => inferServerQualityRank(b) - inferServerQualityRank(a));
  }, [allServers, inferServerQualityRank]);

  const handleSelectServerWithResume = useCallback((srv: EmbedServer, autoSelected = false) => {
    stopSpeech();
    closeNativeYoutubePlayer();
    const savedSec = Math.max(
      videoElRef.current && Number.isFinite(videoElRef.current.currentTime) ? videoElRef.current.currentTime : 0,
      lastKnownPlaybackSecRef.current || 0
    );
    if (savedSec > 2) {
      pendingResumeSecRef.current = savedSec;
    }
    setProxyFallbackUrl(null);
    setEmbedBlocked(false);
    setQualityAutoMode(autoSelected);
    setSelectedServerId(srv.id);
    setQualityMenuOpen(false);
    setAudioMenuOpen(false);
    if (srv.kind !== 'video') setSelectedLang('en');
  }, [stopSpeech]);

  // Resilient failover watchdog if direct <video> genuinely fails to start (never kills an already-playing video!)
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
    // Run watchdog even while the ad plays so dead servers silently switch in background before Skip Ad!
    const watchdogMs = slow ? 9000 : isManagedDirect ? 5500 : 3800;
    loadWatchdogRef.current = window.setTimeout(() => {
      const el = videoElRef.current;
      if (!el || el.seeking || lastKnownPlaybackSecRef.current > 1) {
        return;
      }
      // Never kill a slow-network video that is actively loading or already has buffered data!
      if (el.error === null && (el.readyState >= 1 || (el.networkState === 2 && el.buffered.length > 0))) {
        return;
      }
      if (el.error !== null || (el.readyState === 0 && el.buffered.length === 0 && el.currentTime === 0)) {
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

  // Fetch real total movie length (via ffprobe) when playing live-remuxed fMP4 streams so scrub bar shows full 2h+ runtime instead of buffer length!
  const isActiveRemux = Boolean(proxyFallbackUrl && proxyFallbackUrl.includes('/api/stream/remux'));
  useEffect(() => {
    if (!isActiveRemux || !activeServer) {
      setRemuxDurationSec(0);
      setRemuxSeekBaseSec(0);
      return;
    }
    if (!/^\/api\/(?:vegamovies|filmyfly|hdhub4u)\/stream\?/i.test(activeServer.embedUrl)) return;
    let cancelled = false;
    fetch(apiUrl(`/api/stream/duration?src=${encodeURIComponent(activeServer.embedUrl)}`), {
      signal: AbortSignal.timeout(9000),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { durationSec?: number } | null) => {
        if (cancelled || !d || typeof d.durationSec !== 'number' || !Number.isFinite(d.durationSec) || d.durationSec <= 0) {
          return;
        }
        setRemuxDurationSec(d.durationSec);
        lastDurationRef.current = d.durationSec;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isActiveRemux, activeServer?.id, activeServer?.embedUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  const currentQualityButtonLabel = useMemo(() => {
    if (isActiveDirectHls && hlsLevels.length > 0) {
      if (selectedHlsLevel === -2) return '240p Lite';
      if (selectedHlsLevel === -1) {
        const capped = hlsLevels.find((l) => l.height > 0 && l.height <= 480) ?? hlsLevels[hlsLevels.length - 1];
        return capped ? `${capped.height ? `${capped.height}p` : 'SD'}` : '480p';
      }
      if (selectedHlsLevel === -3) {
        const activeLvl = hlsLevels.find((l) => l.index === activeHlsLevel);
        return activeLvl ? `Auto (${activeLvl.height ? `${activeLvl.height}p` : '≤480p'})` : 'Auto';
      }
      const picked = hlsLevels.find((l) => l.index === selectedHlsLevel);
      return picked ? `${picked.height ? `${picked.height}p` : picked.label}` : 'HD';
    }
    if (activeServer?.kind === 'video') {
      if (preferredQualityHeight && preferredQualityHeight !== 'auto') {
        return `${preferredQualityHeight}p`;
      }
      return qualityAutoMode
        ? `Auto (${activeServer.quality || '≤480p'})`
        : activeServer.quality || 'SD';
    }
    return preferredQualityHeight && preferredQualityHeight !== 'auto'
      ? `${preferredQualityHeight}p`
      : 'Auto';
  }, [isActiveDirectHls, hlsLevels, selectedHlsLevel, activeHlsLevel, activeServer, qualityAutoMode, preferredQualityHeight]);

  // Persist user's chosen quality across movies
  useEffect(() => {
    try {
      localStorage.setItem('cp_locked_quality', preferredQualityHeight);
    } catch {}
  }, [preferredQualityHeight]);

  // Clean up MX Player gesture timers on unmount
  useEffect(() => {
    return () => {
      if (singleTapTimerRef.current !== null) window.clearTimeout(singleTapTimerRef.current);
      if (gestureHudTimerRef.current !== null) window.clearTimeout(gestureHudTimerRef.current);
      if (doubleTapTimerRef.current !== null) window.clearTimeout(doubleTapTimerRef.current);
    };
  }, []);

  // Track initial diagnostic state whenever the active source or movie changes
  useEffect(() => {
    setDiagnosticHistory([]);
    setCurrentDiagnostic(null);
    setLiveBufferAheadSec(null);
  }, [video.id]);

  useEffect(() => {
    if (!activeServer) return;
    preconnectAuthorizedOrigin(activeServer.embedUrl);
    recordDiagnostic({
      sourceId: activeServer.id,
      sourceName: activeServer.label || activeServer.sourceHost || 'Player Source',
      status: 'checking',
      format:
        activeServer.kind === 'iframe'
          ? 'Embedded Player'
          : isActiveDirectHls
            ? 'HLS (.m3u8)'
            : 'Direct Video',
      bufferSeconds: activeServer.kind === 'video' ? liveBufferAheadSec ?? undefined : undefined,
    });
  }, [activeServer?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Automatically probe active movie iframe mirrors so unavailable / blocked embeds are classified honestly and auto-skipped!
  useEffect(() => {
    if (isLiveSportsMatch || !activeServer || activeServer.kind !== 'iframe') return;
    const rawUrl = (activeServer.embedUrl || '').trim();
    if (!/^https?:\/\//i.test(rawUrl)) return;

    const cachedProbe = probedMirrorResultsRef.current.get(rawUrl);
    if (cachedProbe) {
      recordDiagnostic({
        sourceId: activeServer.id,
        sourceName: activeServer.label || activeServer.sourceHost || 'Embed Mirror',
        status: cachedProbe.statusLabel,
        httpStatus: cachedProbe.httpStatus,
        latencyMs: cachedProbe.latencyMs,
        format: 'Embedded Player',
        lastError:
          cachedProbe.statusLabel === 'available' || cachedProbe.statusLabel === 'slow'
            ? undefined
            : cachedProbe.reason || `Source returned ${cachedProbe.statusLabel.replace('_', ' ')}`,
      });
      if (cachedProbe.dead && !embedBlocked) {
        handleAdvanceFromDeadServer(activeServer, cachedProbe.reason);
      }
      return;
    }

    if (probedMirrorUrlsRef.current.has(rawUrl)) return;
    probedMirrorUrlsRef.current.add(rawUrl);

    let cancelled = false;
    recordDiagnostic({
      sourceId: activeServer.id,
      sourceName: activeServer.label || activeServer.sourceHost || 'Embed Mirror',
      status: 'checking',
      format: 'Embedded Player',
    });
    if (!isCloudBackendHealthy()) {
      void resolveActiveCloudOrigin();
    }
    const localProxyBase = getNativeLocalStreamBaseUrl();
    const probeEndpoint =
      !isCloudBackendHealthy() && localProxyBase
        ? `${localProxyBase}/mirror-probe?url=${encodeURIComponent(rawUrl)}`
        : apiUrl(`/api/stream/probe-mirror?url=${encodeURIComponent(rawUrl)}`);
    fetch(probeEndpoint, {
      signal: AbortSignal.timeout(5500),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            ok?: boolean;
            dead?: boolean;
            status?: number;
            statusLabel?: SourceHealthStatus;
            latencyMs?: number;
            reason?: string;
            embeddable?: boolean;
          } | null
        ) => {
          if (cancelled) return;
          if (!data) {
            probedMirrorResultsRef.current.set(rawUrl, {
              statusLabel: 'slow',
              reason: 'Probe unavailable — player still attempting playback',
              dead: false,
            });
            recordDiagnostic({
              sourceId: activeServer.id,
              sourceName: activeServer.label || activeServer.sourceHost || 'Embed Mirror',
              status: 'slow',
              format: 'Embedded Player',
              lastError: 'Probe unavailable — player still attempting playback',
            });
            return;
          }
          const statusLabel: SourceHealthStatus =
            data.statusLabel ??
            (data.status === 401 || data.status === 403
              ? 'auth_required'
              : data.embeddable === false
                ? 'unsupported'
                : data.dead
                  ? 'unavailable'
                  : typeof data.latencyMs === 'number' && data.latencyMs > 2500
                    ? 'slow'
                    : 'available');
          const reasonLower = (data.reason || '').toLowerCase();
          const isSoftProbeBlock =
            statusLabel === 'auth_required' ||
            statusLabel === 'slow' ||
            reasonLower.includes('cloudflare') ||
            reasonLower.includes('probe_timeout');
          const isDead =
            !isSoftProbeBlock &&
            Boolean(data.dead || statusLabel === 'unavailable' || statusLabel === 'unsupported');
          probedMirrorResultsRef.current.set(rawUrl, {
            statusLabel,
            httpStatus: data.status || undefined,
            latencyMs: data.latencyMs,
            reason: data.reason,
            dead: isDead,
          });
          recordDiagnostic({
            sourceId: activeServer.id,
            sourceName: activeServer.label || activeServer.sourceHost || 'Embed Mirror',
            status: statusLabel,
            httpStatus: data.status || undefined,
            latencyMs: data.latencyMs,
            format: 'Embedded Player',
            lastError:
              statusLabel === 'available' || statusLabel === 'slow'
                ? undefined
                : data.reason || `Source returned ${statusLabel.replace('_', ' ')}`,
          });
          if (!isDead) return;
          if (activeServer.embedUrl === rawUrl) {
            handleAdvanceFromDeadServer(activeServer, data.reason || `HTTP ${data.status || 'error'}`);
          }
        }
      )
      .catch(() => {
        if (cancelled) return;
        probedMirrorResultsRef.current.set(rawUrl, {
          statusLabel: 'available',
          reason: 'Probe timed out — browser embed still attempting playback',
          dead: false,
        });
        recordDiagnostic({
          sourceId: activeServer.id,
          sourceName: activeServer.label || activeServer.sourceHost || 'Embed Mirror',
          status: 'available',
          format: 'Embedded Player',
          lastError: 'Probe timed out — browser embed still attempting playback',
        });
      });

    return () => {
      cancelled = true;
    };
  }, [activeServer, isLiveSportsMatch, embedBlocked, handleAdvanceFromDeadServer, recordDiagnostic]);

  const showGestureHud = useCallback((kind: 'brightness' | 'volume', percent: number) => {
    setGestureHud({ kind, percent: Math.round(percent) });
    if (gestureHudTimerRef.current !== null) window.clearTimeout(gestureHudTimerRef.current);
    gestureHudTimerRef.current = window.setTimeout(() => {
      setGestureHud(null);
      gestureHudTimerRef.current = null;
    }, 950);
  }, []);

  const triggerDoubleTapSeek = useCallback((side: 'left' | 'right') => {
    const el = videoElRef.current;
    if (!el) return;
    const delta = side === 'left' ? -10 : 10;
    const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : el.currentTime + 10;
    el.currentTime = Math.max(0, Math.min(dur, el.currentTime + delta));
    setCurrentTimeSec(el.currentTime);
    setDoubleTapBadge({ side, sec: 10, nonce: Date.now() });
    if (doubleTapTimerRef.current !== null) window.clearTimeout(doubleTapTimerRef.current);
    doubleTapTimerRef.current = window.setTimeout(() => {
      setDoubleTapBadge(null);
      doubleTapTimerRef.current = null;
    }, 650);
    revealYtControls();
  }, [revealYtControls]);

  return (
    <section
      aria-label="Video player and details"
      className="rounded-none sm:rounded-2xl border-y sm:border border-zinc-800 bg-zinc-900/90 overflow-hidden w-full"
    >
      {/* Clean Minimal Top Bar: Back, Share App Link, Watch Party & Close */}
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] bg-zinc-950/90 px-2.5 sm:px-4 py-2">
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
          className="cp-btn-glass inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0"
          aria-label="Back to browse with mini player"
          title="Back (keeps video playing in mini popup)"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back</span>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleCopyAppShareLink()}
            title="Share in-app CinePulse link (hides source URL)"
            className="cp-btn-glass inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0"
          >
            {copiedShareLink ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            ) : (
              <Share2 className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
            )}
            <span>{copiedShareLink ? 'Copied' : 'Share'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              stopSpeech();
              closeNativeYoutubePlayer();
              onStartWatchParty(video);
            }}
            className="cp-btn-emerald inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0"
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
            className="cp-btn-subtle inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-xl"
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
        ) : activeServer.kind === 'video' && embedBlocked ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-zinc-950 p-4 sm:p-6 text-center overflow-y-auto">
            {resolvingMirror ? (
              <>
                <Loader2 className="h-9 w-9 animate-spin text-rose-500" aria-hidden="true" />
                <p className="text-sm font-semibold text-white">
                  Finding working Hindi mirror for the same movie...
                </p>
              </>
            ) : (
              <>
                <AlertTriangle className="h-8 w-8 text-amber-400 shrink-0" aria-hidden="true" />
                <div className="max-w-md space-y-1">
                  <p className="text-sm font-semibold text-white">
                    Abhi is movie ka working Hindi print available nahi hai
                  </p>
                  <p className="text-[11px] text-zinc-400">
                    Hamara server naya link dhoondh raha hai — tab tak neeche di gayi working Hindi movies dekhein.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      autoBlockedIdsRef.current.clear();
                      autoHopCountRef.current = 0;
                      setEmbedBlocked(false);
                      void runStreamResolver(activeServer, true);
                    }}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 transition-colors"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Auto-Fix</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSubmitCrowdReport('not_playing')}
                    disabled={reportBusy}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-950/40 px-3.5 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-900/50 transition-colors"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Report Dead Link</span>
                  </button>
                  {allServers.some((s) => s.id !== activeServer.id && !autoBlockedIdsRef.current.has(s.embedUrl)) && (
                    <button
                      type="button"
                      onClick={() => {
                        const alt =
                          allServers.find((s) => s.id !== activeServer.id && isHindiGuaranteedServer(s) && !autoBlockedIdsRef.current.has(s.embedUrl)) ??
                          allServers.find((s) => s.id !== activeServer.id && !autoBlockedIdsRef.current.has(s.embedUrl));
                        if (alt) {
                          setEmbedBlocked(false);
                          setSelectedServerId(alt.id);
                          setFallbackNotice(`Trying ${alt.label}...`);
                        }
                      }}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/20 bg-zinc-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 transition-colors"
                    >
                      <span>Try Next Hindi Mirror</span>
                    </button>
                  )}
                  {!isLiveSportsMatch && hiddenEnglishCount > 0 && !allowEnglishFallback && (
                    <button
                      type="button"
                      onClick={() => {
                        setAllowEnglishFallback(true);
                        setEmbedBlocked(false);
                        setFallbackNotice('English backup servers unlocked — Hindi dub unavailable for this mirror.');
                      }}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-950/40 px-3.5 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-900/50 transition-colors"
                    >
                      <span>Try English Backup ({hiddenEnglishCount})</span>
                    </button>
                  )}
                </div>
                {!isLiveSportsMatch && (
                  <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5 text-[11px]">
                    <span className="text-zinc-400">More sites (external):</span>
                    {[
                      { label: 'CineLite', url: 'https://cinelite.st/' },
                      { label: 'NetPlayz', url: 'https://netplayz.top/' },
                      { label: 'RiveStream', url: 'https://www.rivestream.app/' },
                      { label: 'Rivo', url: 'https://rivo.st/' },
                    ].map((ext) => (
                      <a
                        key={ext.label}
                        href={ext.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="rounded-lg border border-white/15 bg-zinc-900/90 px-2.5 py-1 font-medium text-zinc-200 hover:border-rose-500/60 hover:text-white transition-colors"
                      >
                        {ext.label} ↗
                      </a>
                    ))}
                  </div>
                )}
                {relatedItems.length > 0 && onPlayVideo && (
                  <div className="mt-1 grid w-full max-w-xl grid-cols-2 sm:grid-cols-4 gap-2 text-left">
                    {relatedItems.slice(0, 4).map((alt) => (
                      <button
                        key={alt.id}
                        type="button"
                        onClick={() => onPlayVideo(alt)}
                        className="group relative flex flex-col overflow-hidden rounded-xl border border-white/10 bg-zinc-900 hover:border-rose-500/60 transition"
                      >
                        <div className="aspect-[16/10] w-full overflow-hidden bg-zinc-800">
                          {(() => {
                            const imdbFallback =
                              alt.imdbId && /^tt\d{5,10}$/i.test(alt.imdbId)
                                ? `https://images.metahub.space/poster/medium/${alt.imdbId.toLowerCase()}/img`
                                : '';
                            const bestPoster =
                              alt.posterUrl && !alt.posterUrl.startsWith('/api/')
                                ? alt.posterUrl
                                : imdbFallback || alt.posterUrl || '';
                            if (!bestPoster) {
                              return (
                                <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-zinc-900 to-zinc-800 px-2 text-center text-[10px] font-semibold text-zinc-300">
                                  {sanitizeDisplayTitle(alt.title)}
                                </div>
                              );
                            }
                            return (
                              <img
                                src={bestPoster}
                                alt={sanitizeDisplayTitle(alt.title)}
                                referrerPolicy="no-referrer"
                                onError={(e) => {
                                  const img = e.currentTarget;
                                  if (imdbFallback && img.src !== imdbFallback) {
                                    img.src = imdbFallback;
                                  } else {
                                    img.style.display = 'none';
                                  }
                                }}
                                className="h-full w-full object-cover group-hover:scale-105 transition-transform"
                              />
                            );
                          })()}
                        </div>
                        <span className="truncate px-2 py-1.5 text-[10px] font-semibold text-zinc-100">
                          {sanitizeDisplayTitle(alt.title)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        ) : activeServer.kind === 'video' ? (
          <>
            <video
              ref={videoElRef}
              key={`${activeServer.id}-${proxyFallbackUrl ? 'proxy' : 'direct'}`}
              src={isActiveDirectHls ? undefined : activeDirectSrc}
              poster={video.backdropUrl || movieDetails?.backdropUrl || video.posterUrl || undefined}
              preload="auto"
              autoPlay
              controls={false}
              onClick={() => {
                if (isAnyAdVisible) return;
                revealYtControls();
              }}
              onProgress={(e) => syncBufferMetrics(e.currentTarget)}
              onVolumeChange={(e) => setIsMuted(Boolean(e.currentTarget.muted))}
              controlsList="nodownload"
              playsInline
              onLoadedMetadata={() => {
                if (loadWatchdogRef.current !== null) {
                  window.clearTimeout(loadWatchdogRef.current);
                  loadWatchdogRef.current = null;
                }
                const el = videoElRef.current;
                if (!el) return;
                el.playbackRate = playbackSpeed;
                if (!autoplayMutedFallbackRef.current) {
                  el.muted = false;
                }
                syncBufferMetrics(el);
                const curDur = Number.isFinite(el.duration) ? el.duration : 0;
                const isFullMovieCat =
                  !isLiveSportsMatch &&
                  !/song|reel|news|cricket|tv show|study|trailer|short/i.test(video.category || '');
                const declaredDurMin = (() => {
                  const d = String(video.duration || '');
                  const hm = d.match(/(\d+)\s*h/i);
                  const mm = d.match(/(\d+)\s*m/i);
                  if (hm || mm) return Number(hm?.[1] || 0) * 60 + Number(mm?.[1] || 0);
                  const clk = d.match(/^(\d{1,3}):(\d{2})$/);
                  return clk ? Number(clk[1]) : 0;
                })();
                // Live fMP4 remux streams report only the currently buffered seconds (e.g. 19s) as el.duration —
                // NEVER treat a live remuxed full movie as a short clip/song!
                if (
                  !isActiveRemux &&
                  isFullMovieCat &&
                  curDur > 0 &&
                  curDur < 480 &&
                  (declaredDurMin >= 45 ||
                    /^(Hindi Dub|Sci-Fi|Action|Drama|Horror|Comedy|Thriller)$/i.test(video.category || ''))
                ) {
                  setFallbackNotice('Skipped short clip/song — switching to full movie feed...');
                  handleVideoElementError(0);
                  return;
                }
                const prevDur = lastDurationRef.current;
                const durationMatches =
                  prevDur <= 0 || curDur <= 0 || Math.abs(curDur - prevDur) / Math.max(curDur, prevDur) < 0.55;
                if (curDur > 0) lastDurationRef.current = curDur;

                const resumeTarget = pendingResumeSecRef.current;
                if (
                  typeof resumeTarget === 'number' &&
                  resumeTarget > 2 &&
                  (durationMatches || curDur > resumeTarget + 10) &&
                  (curDur <= 0 || resumeTarget < curDur - 2)
                ) {
                  try {
                    el.currentTime = resumeTarget;
                    if (Math.abs(el.currentTime - resumeTarget) < 5) {
                      pendingResumeSecRef.current = null;
                    }
                  } catch {
                    // Keep pendingResumeSecRef to retry on canplay
                  }
                } else if (
                  !appliedInitialSeekRef.current &&
                  autoHopCountRef.current === 0 &&
                  typeof initialSeekSec === 'number' &&
                  initialSeekSec > 5 &&
                  curDur > 0 &&
                  initialSeekSec < curDur - 8
                ) {
                  appliedInitialSeekRef.current = true;
                  el.currentTime = initialSeekSec;
                  pendingResumeSecRef.current = null;
                } else {
                  pendingResumeSecRef.current = null;
                }
                if (activeServer && activeServer.kind === 'video') {
                  recordDiagnostic({
                    sourceId: activeServer.id,
                    sourceName: activeServer.label || activeServer.sourceHost || 'Direct Stream',
                    status: 'available',
                    format: isActiveDirectHls ? 'HLS (.m3u8)' : 'Direct Video',
                    bufferSeconds: liveBufferAheadSec ?? undefined,
                  });
                }
                if (isAnyAdVisible) {
                  if (Number.isFinite(el.currentTime) && el.currentTime > 0.5) {
                    adPausedResumeSecRef.current = el.currentTime;
                  }
                  return;
                }
                tryPlayUnmuted(el);
              }}
              onLoadedData={() => {
                if (activeServer && activeServer.kind === 'video') {
                  recordDiagnostic({
                    sourceId: activeServer.id,
                    sourceName: activeServer.label || activeServer.sourceHost || 'Direct Stream',
                    status: 'available',
                    format: isActiveDirectHls ? 'HLS (.m3u8)' : 'Direct Video',
                    bufferSeconds: liveBufferAheadSec ?? undefined,
                  });
                }
                const el = videoElRef.current;
                if (el && el.paused && !isAnyAdVisible) {
                  tryPlayUnmuted(el);
                }
              }}
              onLoadStart={() => setPlaybackPhase('LOADING')}
              onCanPlay={() => {
                setIsBuffering(false);
                setPlaybackPhase('READY');
                if (activeServer && activeServer.kind === 'video') {
                  recordDiagnostic({
                    sourceId: activeServer.id,
                    sourceName: activeServer.label || activeServer.sourceHost || 'Direct Stream',
                    status: 'available',
                    format: isActiveDirectHls ? 'HLS (.m3u8)' : 'Direct Video',
                    bufferSeconds: liveBufferAheadSec ?? undefined,
                  });
                }
                const el = videoElRef.current;
                if (el) {
                  const resumeTarget = pendingResumeSecRef.current;
                  if (typeof resumeTarget === 'number' && resumeTarget > 2 && el.currentTime < 2) {
                    const curDur = Number.isFinite(el.duration) ? el.duration : 0;
                    if (curDur <= 0 || resumeTarget < curDur - 2) {
                      try {
                        el.currentTime = resumeTarget;
                      } catch {}
                    }
                    pendingResumeSecRef.current = null;
                  }
                  if (el.paused && !isAnyAdVisible) {
                    tryPlayUnmuted(el);
                  }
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
              onPlay={() => { setIsVideoPaused(false); revealYtControls(); }}
              onPlaying={() => {
                setIsBuffering(false);
                setIsVideoPaused(false);
                setPlaybackPhase('PLAYING');
                if (activeServer && activeServer.kind === 'video') {
                  recordDiagnostic({
                    sourceId: activeServer.id,
                    sourceName: activeServer.label || activeServer.sourceHost || 'Direct Stream',
                    status: 'available',
                    format: isActiveDirectHls ? 'HLS (.m3u8)' : 'Direct Video',
                    bufferSeconds: liveBufferAheadSec ?? undefined,
                  });
                }
                const bufDur = performanceEngine.markBufferEnd();
                const firstFrameMs = performanceEngine.markFirstVideoFrame();
                if (activeServer && firstFrameMs !== null) {
                  recordPlaybackOutcome({
                    providerHost: activeServer.sourceHost || extractHost(activeServer.embedUrl),
                    format: isActiveDirectHls ? 'hls' : 'mp4',
                    networkBucket: detectNetworkBucket(effectivePlayerSaver),
                    startupMs: firstFrameMs,
                    bufferDurationMs: bufDur || undefined,
                    success: true,
                    height: videoElRef.current?.videoHeight || undefined,
                  });
                }
                const el = videoElRef.current;
                if (el && !el.muted) {
                  setNeedsSoundTap(false);
                }
                if (stallTimerRef.current !== null) {
                  window.clearTimeout(stallTimerRef.current);
                  stallTimerRef.current = null;
                }
              }}
              onWaiting={() => {
                setIsBuffering(true);
                performanceEngine.markBufferStart();
                const startEl = videoElRef.current;
                waitStartTimeRef.current = startEl && Number.isFinite(startEl.currentTime) ? startEl.currentTime : 0;
                if (!qualityAutoMode) return;
                if (stallTimerRef.current !== null) {
                  window.clearTimeout(stallTimerRef.current);
                }
                stallTimerRef.current = window.setTimeout(() => {
                  const el = videoElRef.current;
                  if (!el || el.paused) {
                    setIsBuffering(false);
                    return;
                  }
                  // If video progressed even slightly during wait, do NOT switch server or restart!
                  if (el.readyState >= 3 || el.currentTime > waitStartTimeRef.current + 0.5) {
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
                  if (isAnyAdVisible) return;
                  if (autoHopCountRef.current >= Math.max(allServers.length, 10)) return;
                  const fasterAlternative =
                    directVideoServers.find(
                      (s) =>
                        s.id !== activeServer.id &&
                        isHindiSafeServer(s) &&
                        !autoBlockedIdsRef.current.has(s.id) &&
                        !autoBlockedIdsRef.current.has(s.embedUrl)
                    ) ??
                    allServers.find(
                      (s) =>
                        s.id !== activeServer.id &&
                        isHindiSafeServer(s) &&
                        !autoBlockedIdsRef.current.has(s.id) &&
                        !autoBlockedIdsRef.current.has(s.embedUrl) &&
                        !/youtube(?:-nocookie)?\.com|youtu\.be/i.test(s.embedUrl)
                    );
                  if (isActiveDirectHls && selectedHlsLevel !== -2) {
                    // On slow internet, drop HLS quality to Lite (lowest) first instead of jumping away from a working Hindi movie!
                    setSelectedHlsLevel(-2);
                    setFallbackNotice('Slow net detected — lowered quality to Lite for smooth playback.');
                    setIsBuffering(true);
                    return;
                  }
                  if (fasterAlternative) {
                    autoHopCountRef.current += 1;
                    autoBlockedIdsRef.current.add(activeServer.id);
                    autoBlockedIdsRef.current.add(activeServer.embedUrl);
                    setFallbackNotice('Switched to faster Hindi mirror automatically.');
                    handleSelectServerWithResume(fasterAlternative, true);
                  } else if (activeServer && !autoResolveAttemptedRef.current.has(video.id)) {
                    autoResolveAttemptedRef.current.add(video.id);
                    void runStreamResolver(activeServer, true);
                  }
                }, isActiveDirectHls ? 15000 : 14000);
              }}
              onTimeUpdate={(e) => { handleVideoTimeUpdate(); syncBufferMetrics(e.currentTarget); }}
              onError={() => handleVideoElementError()}
              onPause={() => {
                setIsVideoPaused(true);
                window.speechSynthesis?.cancel();
              }}
              onEnded={() => {
                window.speechSynthesis?.cancel();
                const el = videoElRef.current;
                const dur = el && Number.isFinite(el.duration) ? el.duration : 0;
                const cur = el && Number.isFinite(el.currentTime) ? el.currentTime : 0;
                // Only advance to Next Video if the movie actually finished (prevents broken/truncated or live-remux streams from jumping away!)
                if (!isActiveRemux && dur > 30 && cur >= dur - 2.5 && autoPlayNext && relatedItems.length > 0 && onPlayVideo) {
                  onPlayVideo(relatedItems[0]);
                } else if (isActiveRemux && remuxDurationSec > 30 && remuxSeekBaseSec + cur >= remuxDurationSec - 5 && autoPlayNext && relatedItems.length > 0 && onPlayVideo) {
                  onPlayVideo(relatedItems[0]);
                } else if (!isActiveRemux && dur > 0 && dur <= 30 && activeServer?.kind === 'video') {
                  handleVideoElementError(lastKnownPlaybackSecRef.current);
                }
              }}
              onSeeked={stopSpeech}
              style={{
                filter: playerBrightness !== 1 ? `brightness(${playerBrightness.toFixed(2)})` : undefined,
              }}
              className={`h-full w-full ${fillCover ? 'object-cover' : 'object-contain'}`}
            />

            {(isBuffering || playbackPhase === 'LOADING' || playbackPhase === 'NEXT_AUTHORIZED_SOURCE') &&
              currentTimeSec < 0.5 &&
              !needsSoundTap &&
              !embedBlocked && (
                <div className="pointer-events-none absolute inset-0 z-15 flex flex-col items-center justify-center gap-2.5 bg-black/75 backdrop-blur-[2px]">
                  <Loader2 className="h-9 w-9 animate-spin text-rose-500" aria-hidden="true" />
                <span className="text-xs font-semibold tracking-wide text-zinc-100">
                  Starting {sanitizeDisplayTitle(video.title).slice(0, 38)}...
                </span>
              </div>
            )}

            {needsSoundTap && !isAnyAdVisible && (
              <div className="pointer-events-none absolute top-4 right-4 z-25 flex items-center">
                <button
                  type="button"
                  onClick={() => {
                    const el = videoElRef.current;
                    if (!el) return;
                    autoplayMutedFallbackRef.current = false;
                    el.muted = false;
                    el.volume = 1.0;
                    setNeedsSoundTap(false);
                    void el.play().catch(() => {});
                  }}
                  className="pointer-events-auto inline-flex min-h-[38px] items-center gap-2 rounded-full bg-rose-600/95 px-4 py-2 text-xs font-bold text-white shadow-[0_8px_24px_rgba(225,29,72,0.5)] hover:bg-rose-500 transition-transform active:scale-95"
                >
                  <Volume2 className="h-4 w-4" aria-hidden="true" />
                  <span>Unmute</span>
                </button>
              </div>
            )}

            {/* Clean YouTube-Style Player UI — ZERO top clutter! */}
            {!systemPipActive && isFullDisplay && (
              <button
                type="button"
                onClick={exitFullDisplay}
                aria-label="Back from full display"
                className="absolute left-3 top-3 z-30 inline-flex h-9 w-9 items-center justify-center rounded-full bg-black/65 text-white hover:bg-rose-600 transition-colors"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            )}

            {/* MX Player Gesture Surface: Left swipe = Brightness, Right swipe = Volume, Double-tap/click = ±10s */}
            {!systemPipActive && !isAnyAdVisible && (
              <div
                onTouchStart={(e) => {
                  const t = e.touches[0];
                  if (!t) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const relX = t.clientX - rect.left;
                  const side: 'left' | 'right' = relX < rect.width / 2 ? 'left' : 'right';
                  const el = videoElRef.current;
                  touchGestureRef.current = {
                    startX: t.clientX,
                    startY: t.clientY,
                    side,
                    startValue: side === 'left' ? playerBrightness : (el && !el.muted ? el.volume : 0),
                    width: rect.width || 1,
                    height: rect.height || 1,
                    moved: false,
                  };
                }}
                onTouchMove={(e) => {
                  const g = touchGestureRef.current;
                  const t = e.touches[0];
                  if (!g || !t) return;
                  const dy = g.startY - t.clientY;
                  const dx = Math.abs(t.clientX - g.startX);
                  if (!g.moved && (Math.abs(dy) < 12 || dx > Math.abs(dy) * 1.15)) return;
                  g.moved = true;
                  const deltaRatio = dy / Math.max(120, g.height * 0.72);
                  if (g.side === 'left') {
                    const nextB = Math.max(0.25, Math.min(1.5, g.startValue + deltaRatio * 1.25));
                    setPlayerBrightness(nextB);
                    showGestureHud('brightness', ((nextB - 0.25) / 1.25) * 100);
                  } else {
                    const el = videoElRef.current;
                    const nextV = Math.max(0, Math.min(1, g.startValue + deltaRatio));
                    if (el) {
                      el.volume = nextV;
                      el.muted = nextV <= 0.01;
                      setIsMuted(el.muted);
                    }
                    showGestureHud('volume', nextV * 100);
                  }
                }}
                onTouchEnd={(e) => {
                  const g = touchGestureRef.current;
                  touchGestureRef.current = null;
                  if (!g || g.moved) return;
                  const now = Date.now();
                  const prev = lastTapRef.current;
                  if (prev && prev.side === g.side && now - prev.time < 290) {
                    e.preventDefault();
                    lastTapRef.current = null;
                    if (singleTapTimerRef.current !== null) {
                      window.clearTimeout(singleTapTimerRef.current);
                      singleTapTimerRef.current = null;
                    }
                    triggerDoubleTapSeek(g.side);
                    return;
                  }
                  lastTapRef.current = { time: now, side: g.side };
                  if (singleTapTimerRef.current !== null) window.clearTimeout(singleTapTimerRef.current);
                  singleTapTimerRef.current = window.setTimeout(() => {
                    singleTapTimerRef.current = null;
                    const el = videoElRef.current;
                    if (!ytControlsVisible) {
                      revealYtControls();
                      return;
                    }
                    if (el) {
                      if (el.paused) void el.play().catch(() => {});
                      else el.pause();
                    }
                    revealYtControls();
                  }, 240);
                }}
                onClick={(e) => {
                  // Ignore synthetic click immediately after touch gesture
                  if ((e.nativeEvent as PointerEvent)?.pointerType === 'touch') return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const side: 'left' | 'right' = e.clientX - rect.left < rect.width / 2 ? 'left' : 'right';
                  if (e.detail >= 2) {
                    if (singleTapTimerRef.current !== null) {
                      window.clearTimeout(singleTapTimerRef.current);
                      singleTapTimerRef.current = null;
                    }
                    triggerDoubleTapSeek(side);
                    return;
                  }
                  if (singleTapTimerRef.current !== null) window.clearTimeout(singleTapTimerRef.current);
                  singleTapTimerRef.current = window.setTimeout(() => {
                    singleTapTimerRef.current = null;
                    const el = videoElRef.current;
                    if (!ytControlsVisible) {
                      revealYtControls();
                      return;
                    }
                    if (el) {
                      if (el.paused) void el.play().catch(() => {});
                      else el.pause();
                    }
                    revealYtControls();
                  }, 210);
                }}
                onMouseMove={revealYtControls}
                className="absolute inset-0 z-10 cursor-pointer touch-none"
                aria-hidden="true"
              />
            )}

            {/* MX Player Swipe HUD (Brightness / Volume) */}
            {gestureHud && (
              <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
                <div className="flex flex-col items-center gap-2 rounded-2xl border border-white/15 bg-black/80 px-5 py-3.5 text-white backdrop-blur-md shadow-2xl">
                  {gestureHud.kind === 'brightness' ? (
                    <Sun className="h-6 w-6 text-amber-400" aria-hidden="true" />
                  ) : gestureHud.percent <= 0 ? (
                    <VolumeX className="h-6 w-6 text-rose-400" aria-hidden="true" />
                  ) : (
                    <Volume2 className="h-6 w-6 text-emerald-400" aria-hidden="true" />
                  )}
                  <div className="h-1.5 w-28 overflow-hidden rounded-full bg-white/20">
                    <div
                      className={`h-full transition-[width] duration-75 ${
                        gestureHud.kind === 'brightness' ? 'bg-amber-400' : 'bg-emerald-400'
                      }`}
                      style={{ width: `${Math.max(0, Math.min(100, gestureHud.percent))}%` }}
                    />
                  </div>
                  <span className="font-mono-tabular text-xs font-bold">
                    {gestureHud.kind === 'brightness' ? 'Brightness' : 'Volume'} {gestureHud.percent}%
                  </span>
                </div>
              </div>
            )}

            {/* MX Player Double-Tap Seek Ripple Badge (-10s / +10s) */}
            {doubleTapBadge && (
              <div
                key={doubleTapBadge.nonce}
                className={`pointer-events-none absolute inset-y-0 z-30 flex w-1/3 items-center justify-center ${
                  doubleTapBadge.side === 'left' ? 'left-0' : 'right-0'
                }`}
              >
                <div className="flex flex-col items-center gap-1 rounded-full bg-black/70 px-5 py-3 text-white backdrop-blur-sm border border-white/15 shadow-xl animate-pulse">
                  {doubleTapBadge.side === 'left' ? (
                    <RotateCcw className="h-6 w-6 text-rose-400" aria-hidden="true" />
                  ) : (
                    <RotateCw className="h-6 w-6 text-rose-400" aria-hidden="true" />
                  )}
                  <span className="font-mono-tabular text-xs font-bold">
                    {doubleTapBadge.side === 'left' ? `-${doubleTapBadge.sec}s` : `+${doubleTapBadge.sec}s`}
                  </span>
                </div>
              </div>
            )}

            {/* YouTube-Style Bottom Control Bar with White Buffer Bar & Quality Picker */}
            {!systemPipActive && !isAnyAdVisible && (ytControlsVisible || isVideoPaused || qualityMenuOpen || audioMenuOpen) && (
              <div
                onClick={(e) => e.stopPropagation()}
                onPointerDown={revealYtControls}
                className="absolute inset-x-0 bottom-0 z-25 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-3 pb-2 pt-8 sm:px-4"
              >
                {/* Interactive Seekbar with translucent WHITE buffered progress (like YouTube!) */}
                {(() => {
                  const effDur = isActiveRemux && remuxDurationSec > 0 ? remuxDurationSec : videoDurationSec > 0 ? videoDurationSec : 0;
                  const displayCur = currentTimeSec + (isActiveRemux ? remuxSeekBaseSec : 0);
                  const displayBuf = bufferedEndSec + (isActiveRemux ? remuxSeekBaseSec : 0);
                  const playedPct = effDur > 0 ? Math.min(100, Math.max(0, (displayCur / effDur) * 100)) : 0;
                  const bufferedPct = effDur > 0 ? Math.min(100, Math.max(playedPct, (displayBuf / effDur) * 100)) : 0;
                  const fmtClock = (sec: number) => {
                    const s = Math.max(0, Math.floor(sec || 0));
                    const h = Math.floor(s / 3600);
                    const m = Math.floor((s % 3600) / 60);
                    const r = s % 60;
                    return h > 0
                      ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
                      : `${m}:${String(r).padStart(2, '0')}`;
                  };
                  return (
                    <div className="space-y-1.5">
                      <div
                        role="slider"
                        aria-label="Seek timeline"
                        aria-valuemin={0}
                        aria-valuemax={Math.round(effDur)}
                        aria-valuenow={Math.round(displayCur)}
                        tabIndex={0}
                        onClick={(e) => {
                          const el = videoElRef.current;
                          if (!el || effDur <= 0) return;
                          const rect = e.currentTarget.getBoundingClientRect();
                          const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                          const targetSec = ratio * effDur;
                          if (isActiveRemux && activeServer) {
                            const localTarget = targetSec - remuxSeekBaseSec;
                            if (localTarget >= 0 && localTarget <= bufferedEndSec + 2) {
                              el.currentTime = localTarget;
                              setCurrentTimeSec(localTarget);
                            } else {
                              setRemuxSeekBaseSec(targetSec);
                              setCurrentTimeSec(0);
                              setProxyFallbackUrl(
                                apiUrl(`/api/stream/remux?src=${encodeURIComponent(activeServer.embedUrl)}&ss=${Math.floor(targetSec)}`)
                              );
                            }
                          } else {
                            el.currentTime = targetSec;
                            setCurrentTimeSec(targetSec);
                          }
                          revealYtControls();
                        }}
                        className="group relative flex h-4 w-full cursor-pointer items-center"
                      >
                        <div className="relative h-1 w-full rounded-full bg-white/25 transition-all group-hover:h-1.5">
                          {/* Light white buffered bar — shows how much ahead plays even offline! */}
                          <div
                            className="absolute inset-y-0 left-0 rounded-full bg-white/55 transition-[width] duration-200"
                            style={{ width: `${bufferedPct}%` }}
                          />
                          {/* Crimson played progress bar */}
                          <div
                            className="absolute inset-y-0 left-0 rounded-full bg-rose-500"
                            style={{ width: `${playedPct}%` }}
                          />
                          <span
                            className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-rose-500 shadow-md ring-2 ring-white/80 transition-transform group-hover:scale-125"
                            style={{ left: `${playedPct}%` }}
                          />
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 text-white">
                        {/* Left Controls: Play/Pause, -10s, +10s, Mute, Time */}
                        <div className="flex items-center gap-1 sm:gap-2 min-w-0">
                          <button
                            type="button"
                            onClick={() => {
                              const el = videoElRef.current;
                              if (!el) return;
                              if (el.paused) void el.play().catch(() => {});
                              else el.pause();
                              revealYtControls();
                            }}
                            aria-label={isVideoPaused ? 'Play' : 'Pause'}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15 active:scale-95 transition"
                          >
                            {isVideoPaused ? (
                              <Play className="h-4 w-4 fill-white" aria-hidden="true" />
                            ) : (
                              <Pause className="h-4 w-4 fill-white" aria-hidden="true" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              const el = videoElRef.current;
                              if (el) el.currentTime = Math.max(0, el.currentTime - 10);
                              revealYtControls();
                            }}
                            aria-label="Rewind 10 seconds"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15 active:scale-95 transition"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              const el = videoElRef.current;
                              if (el) {
                                const d = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : el.currentTime + 10;
                                el.currentTime = Math.min(d, el.currentTime + 10);
                              }
                              revealYtControls();
                            }}
                            aria-label="Forward 10 seconds"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15 active:scale-95 transition"
                          >
                            <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              const el = videoElRef.current;
                              if (!el) return;
                              el.muted = !el.muted;
                              setIsMuted(el.muted);
                              revealYtControls();
                            }}
                            aria-label={isMuted ? 'Unmute' : 'Mute'}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15 active:scale-95 transition"
                          >
                            {isMuted ? (
                              <VolumeX className="h-4 w-4 text-amber-400" aria-hidden="true" />
                            ) : (
                              <Volume2 className="h-4 w-4" aria-hidden="true" />
                            )}
                          </button>

                          <span className="font-mono-tabular text-[11px] sm:text-xs text-zinc-200 whitespace-nowrap select-none">
                            {fmtClock(displayCur)}{effDur > 0 ? ` / ${fmtClock(effDur)}` : ''}
                          </span>
                        </div>

                        {/* Right Controls: Audio Lang, Quality (opens UP like YouTube!), Speed, Zoom, Fullscreen */}
                        <div className="relative flex items-center gap-1 sm:gap-1.5 shrink-0">
                          {isActiveDirectHls && hlsAudioTracks.length > 0 && (
                            <div className="relative">
                              <button
                                type="button"
                                onClick={() => {
                                  setAudioMenuOpen((o) => !o);
                                  setQualityMenuOpen(false);
                                  revealYtControls();
                                }}
                                aria-label="Select audio language"
                                className="inline-flex h-7 items-center gap-1 rounded-md bg-white/10 px-2 text-[11px] font-semibold text-emerald-200 hover:bg-white/20 whitespace-nowrap"
                              >
                                <Languages className="h-3.5 w-3.5" aria-hidden="true" />
                                <span className="hidden sm:inline">Audio</span>
                              </button>
                              {audioMenuOpen && (
                                <div className="absolute bottom-9 right-0 w-48 rounded-xl border border-white/15 bg-zinc-950/95 p-1.5 shadow-2xl backdrop-blur-md z-40 space-y-0.5">
                                  <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                                    Audio Language
                                  </div>
                                  {hlsAudioTracks.map((tr) => (
                                    <button
                                      key={tr.index}
                                      type="button"
                                      onClick={() => {
                                        setSelectedHlsAudioTrack(tr.index);
                                        setAudioMenuOpen(false);
                                      }}
                                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                                        selectedHlsAudioTrack === tr.index
                                          ? 'bg-emerald-600/30 text-emerald-200'
                                          : 'text-zinc-200 hover:bg-white/10'
                                      }`}
                                    >
                                      <span className="truncate">{tr.label}</span>
                                      {selectedHlsAudioTrack === tr.index && <Check className="h-3.5 w-3.5 shrink-0" />}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}

                          <div className="relative">
                            <button
                              type="button"
                              onClick={() => {
                                setQualityMenuOpen((o) => !o);
                                setAudioMenuOpen(false);
                                revealYtControls();
                              }}
                              aria-label="Select video quality"
                              title="Change Video Quality (144p to 1080p Full HD)"
                              className="inline-flex h-7 items-center gap-1 rounded-md bg-white/15 px-2 text-[11px] font-semibold text-white hover:bg-white/25 whitespace-nowrap"
                            >
                              <SlidersHorizontal className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                              <span>{currentQualityButtonLabel.replace(/\s*Locked/i, '')}</span>
                            </button>

                            {qualityMenuOpen && (
                              <div className="absolute bottom-9 right-0 w-52 rounded-xl border border-white/15 bg-zinc-950/95 p-1.5 shadow-2xl backdrop-blur-md z-40 space-y-0.5 max-h-64 overflow-y-auto">
                                <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                                  Quality (Low → Full HD)
                                </div>
                                {isActiveDirectHls && hlsLevels.length > 0 ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setPreferredQualityHeight('auto');
                                        setQualityAutoMode(true);
                                        setSelectedHlsLevel(-3);
                                        setQualityMenuOpen(false);
                                        revealYtControls();
                                      }}
                                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                                        selectedHlsLevel === -3
                                          ? 'bg-rose-600/30 text-rose-200'
                                          : 'text-zinc-200 hover:bg-white/10'
                                      }`}
                                    >
                                      <span>Auto (Data Saver)</span>
                                      {selectedHlsLevel === -3 && <Check className="h-3.5 w-3.5" />}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setPreferredQualityHeight('240');
                                        setQualityAutoMode(false);
                                        setSelectedHlsLevel(-2);
                                        setQualityMenuOpen(false);
                                        revealYtControls();
                                      }}
                                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                                        selectedHlsLevel === -2
                                          ? 'bg-rose-600/30 text-rose-200'
                                          : 'text-zinc-200 hover:bg-white/10'
                                      }`}
                                    >
                                      <span>Lowest (144p / 240p Lite)</span>
                                      {selectedHlsLevel === -2 && <Check className="h-3.5 w-3.5" />}
                                    </button>
                                    {hlsLevels.map((lvl) => (
                                      <button
                                        key={lvl.index}
                                        type="button"
                                        onClick={() => {
                                          setPreferredQualityHeight(lvl.height ? String(lvl.height) : 'auto');
                                          setQualityAutoMode(false);
                                          setSelectedHlsLevel(lvl.index);
                                          setQualityMenuOpen(false);
                                          revealYtControls();
                                        }}
                                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                                          selectedHlsLevel === lvl.index
                                            ? 'bg-rose-600/30 text-rose-200'
                                            : 'text-zinc-200 hover:bg-white/10'
                                        }`}
                                      >
                                        <span className="truncate">{lvl.label}</span>
                                        {selectedHlsLevel === lvl.index && <Check className="h-3.5 w-3.5 shrink-0" />}
                                      </button>
                                    ))}
                                  </>
                                ) : directVideoServers.length > 1 ? (
                                  directVideoServers.map((srv) => (
                                    <button
                                      key={srv.id}
                                      type="button"
                                      onClick={() => {
                                        handleSelectServerWithResume(srv, false);
                                        setQualityMenuOpen(false);
                                      }}
                                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                                        activeServer?.id === srv.id
                                          ? 'bg-rose-600/30 text-rose-200'
                                          : 'text-zinc-200 hover:bg-white/10'
                                      }`}
                                    >
                                      <span className="truncate">{srv.quality || srv.label}</span>
                                      {activeServer?.id === srv.id && <Check className="h-3.5 w-3.5 shrink-0" />}
                                    </button>
                                  ))
                                ) : (
                                  (['auto', '240', '360', '480', '720', '1080'] as const).map((tier) => {
                                    const label =
                                      tier === 'auto'
                                        ? 'Auto (Data Saver)'
                                        : tier === '240'
                                        ? '240p Lite'
                                        : tier === '360'
                                        ? '360p Saver'
                                        : tier === '480'
                                        ? '480p SD'
                                        : tier === '720'
                                        ? '720p HD'
                                        : '1080p Full HD';
                                    return (
                                      <button
                                        key={tier}
                                        type="button"
                                        onClick={() => {
                                          setPreferredQualityHeight(tier);
                                          setQualityAutoMode(tier === 'auto');
                                          setSelectedHlsLevel(tier === 'auto' ? -3 : tier === '240' ? -2 : -1);
                                          setQualityMenuOpen(false);
                                          revealYtControls();
                                        }}
                                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                                          preferredQualityHeight === tier
                                            ? 'bg-rose-600/30 text-rose-200'
                                            : 'text-zinc-200 hover:bg-white/10'
                                        }`}
                                      >
                                        <span>{label}</span>
                                        {preferredQualityHeight === tier && <Check className="h-3.5 w-3.5" />}
                                      </button>
                                    );
                                  })
                                )}
                              </div>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={handleCycleSpeed}
                            aria-label="Change playback speed"
                            className="inline-flex h-7 items-center rounded-md bg-white/10 px-1.5 text-[11px] font-semibold text-zinc-100 hover:bg-white/20 font-mono-tabular"
                          >
                            {playbackSpeed}x
                          </button>

                          <button
                            type="button"
                            onClick={() => setFillCover((f) => !f)}
                            aria-label={fillCover ? 'Fit screen' : 'Zoom fill screen'}
                            title={fillCover ? 'Fit' : 'Zoom'}
                            className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition ${
                              fillCover ? 'bg-rose-600 text-white' : 'hover:bg-white/15'
                            }`}
                          >
                            <Expand className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>

                          <button
                            type="button"
                            onClick={toggleFullDisplay}
                            aria-label={isFullDisplay ? 'Exit fullscreen' : 'Fullscreen'}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15 active:scale-95 transition"
                          >
                            {isFullDisplay ? (
                              <Minimize2 className="h-4 w-4" aria-hidden="true" />
                            ) : (
                              <Maximize2 className="h-4 w-4" aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>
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
            embedUrl={(() => {
              const u = (activeServer.embedUrl || '').trim();
              if (
                !isLiveSportsMatch &&
                /(?:vidsrc\.to|embed\.cinelite\.(?:st|wtf)|vidprime\.top|framextv\.app|autoembed\.me|vaplayer\.ru|vidcore\.io)/i.test(u)
              ) {
                try {
                  const parsed = new URL(u);
                  if (!parsed.searchParams.has('ds_lang')) parsed.searchParams.set('ds_lang', 'hi');
                  if (!parsed.searchParams.has('lang')) parsed.searchParams.set('lang', 'hi');
                  if (!parsed.searchParams.has('audio')) parsed.searchParams.set('audio', 'hi');
                  return parsed.toString();
                } catch {
                  return u;
                }
              }
              return u;
            })()}
            title={video.title}
            category={video.category}
            duration={video.duration}
            posterUrl={
              movieDetails?.backdropUrl ||
              movieDetails?.posterUrl ||
              video.backdropUrl ||
              video.posterUrl ||
              ((video.imdbId || movieDetails?.imdbId)
                ? `https://images.metahub.space/poster/medium/${(video.imdbId || movieDetails?.imdbId || '').toLowerCase()}/img`
                : undefined)
            }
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
              handleAdvanceFromDeadServer(activeServer, 'embed blocked');
            }}
          />
        )}

        {adCountdownSec !== null && !isAnyAdVisible && (
          <div className="pointer-events-none absolute right-3 bottom-14 z-30 inline-flex items-center gap-2 rounded-full border border-amber-400/50 bg-black/85 px-3.5 py-1.5 text-xs font-semibold text-amber-200 shadow-lg backdrop-blur-md">
            <span className="h-2 w-2 rounded-full bg-amber-400 animate-pulse" aria-hidden="true" />
            <span className="font-mono-tabular">Ad in {adCountdownSec}s</span>
          </div>
        )}

        {shouldShowPreRoll && !preRollDismissed && adConfig && preferNativeAdmobFirst && (
          <div
            role="dialog"
            aria-label="Loading advertisement"
            className="absolute inset-0 z-40 flex items-center justify-center bg-black/85 backdrop-blur-[2px]"
          >
            <div className="flex items-center gap-2 rounded-full border border-white/15 bg-zinc-900/95 px-4 py-2 text-xs font-medium text-zinc-100 shadow-lg">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" aria-hidden="true" />
              <span>
                {overBreakBadge
                  ? overBreakBadge
                  : `Loading Ad ${Math.min(adPodIndex, AD_POD_TOTAL)} of ${AD_POD_TOTAL}...`}
              </span>
            </div>
          </div>
        )}

        {shouldShowPreRoll && !preRollDismissed && adConfig && preferInlineBannerFirst && (
          <div
            role="dialog"
            aria-label="Advertisement"
            className="absolute inset-0 z-[50] flex flex-col justify-between overflow-hidden bg-gradient-to-b from-[#0d0d14] via-[#050507] to-[#0a0a10] p-3 sm:p-4 select-none"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 rounded-lg border border-white/20 bg-black/70 px-1.5 py-1 text-[10px] font-bold uppercase text-white">
                <span className="rounded bg-amber-400 px-1.5 py-0.5 text-zinc-950">
                  {overBreakBadge ? overBreakBadge : `Ad ${Math.min(adPodIndex, AD_POD_TOTAL)} of ${AD_POD_TOTAL}`}
                </span>
              </span>
              <span className="rounded-full border border-white/15 bg-black/60 px-2.5 py-0.5 text-[10px] font-semibold uppercase text-zinc-300">
                Sponsored
              </span>
            </div>
            <div className="flex items-center justify-center">
              <div className="flex items-center gap-2 rounded-full border border-white/15 bg-zinc-900/95 px-4 py-2 text-xs font-medium text-zinc-100">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" aria-hidden="true" />
                <span>Starting Sponsored Video...</span>
              </div>
            </div>
            <div className="flex items-center justify-between">
              <span className="rounded-full border border-white/20 bg-white/10 px-3 py-1 text-[10px] font-semibold text-zinc-200">
                Sponsored · Google Ads
              </span>
              <span className="rounded-full border border-white/20 bg-black/70 px-3 py-1 text-[10px] font-semibold text-zinc-400">
                Preparing...
              </span>
            </div>
            <div className="absolute inset-x-0 bottom-0 h-1 bg-white/15" />
          </div>
        )}

        {shouldShowPreRoll && !preRollDismissed && adConfig && !preferNativeAdmobFirst && !preferInlineBannerFirst && (
          <VastPreRollPlayer
            adConfig={adConfig}
            adIndex={adPodIndex}
            adTotal={overBreakBadge ? 1 : AD_POD_TOTAL}
            badgeLabel={overBreakBadge ?? undefined}
            targetDurationSec={isMidRollBreak && !overBreakBadge ? 15 : 10}
            adBlockedHint={adBlockedByDns}
            allowHouseFallback={Boolean(
              !nativeAdmobActive ||
                !allowFullscreenAdmobPopup ||
                nativeAdFailedKey === activeAdTriggerKey ||
                adBlockedByDns ||
                adConfig.preRollMediaUrl ||
                adConfig.bannerImageUrl ||
                adConfig.preRollLinkUrl ||
                overBreakBadge ||
                isMidRollBreak
            )}
            videoKey={activeAdTriggerKey}
            onComplete={(adDisplayed) => {
              const isOverBreak = Boolean(overBreakBadge);
              const podTotal = isOverBreak ? 1 : AD_POD_TOTAL;
              if (adDisplayed) {
                recordAdShown();
                if (adPodIndex < podTotal) {
                  setAdPodIndex((idx) => idx + 1);
                  return;
                }
                setOverBreakBadge(null);
                setIsMidRollBreak(false);
                setPreRollDismissed(true);
                setAdPodIndex(1);
                watchSecondsSinceLastAdRef.current = 0;
                return;
              }
              // Optional fullscreen AdMob popup fallback ONLY if Admin explicitly enables useFullscreenAdmobFallback
              if (
                allowFullscreenAdmobPopup &&
                nativeAdmobActive &&
                !adBlockedByDns &&
                nativeAdFailedKey !== activeAdTriggerKey &&
                lastAdmobTriggerKeyRef.current !== activeAdTriggerKey
              ) {
                lastAdmobTriggerKeyRef.current = activeAdTriggerKey;
                void showNativeAdmobInterstitial(adPodIndex > 1).then((shown) => {
                  if (shown) recordAdShown();
                  if (shown && adPodIndex < podTotal) {
                    setAdPodIndex((idx) => idx + 1);
                  } else {
                    setOverBreakBadge(null);
                    setIsMidRollBreak(false);
                    setPreRollDismissed(true);
                    setAdPodIndex(1);
                    watchSecondsSinceLastAdRef.current = 0;
                  }
                });
                return;
              }
              // Web no-fill: if pod has second ad slot, advance gracefully once; else dismiss immediately into playback
              if (adPodIndex < podTotal) {
                setAdPodIndex((idx) => idx + 1);
                return;
              }
              setOverBreakBadge(null);
              setIsMidRollBreak(false);
              setPreRollDismissed(true);
              setAdPodIndex(1);
              watchSecondsSinceLastAdRef.current = 0;
            }}
          />
        )}
      </div>

      {adConfig?.enabled && adBlockedByDns && !dnsBannerDismissed && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/35 bg-amber-950/35 px-3.5 py-2 text-[11px] sm:text-xs text-amber-100">
          <div className="min-w-0 flex-1">
            <span className="font-semibold text-amber-300">Private DNS detected:</span>{' '}
            <span>
              AdGuard/Private DNS blocks Google Ads on this phone. Turn Private DNS to{' '}
              <strong>Off</strong> or <strong>Auto</strong> in Settings to support free CinePulse streaming.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={dnsChecking}
              onClick={() => void recheckAdDns(true)}
              className="rounded-lg border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/30 disabled:opacity-50"
            >
              {dnsChecking ? 'Checking...' : 'Check Again'}
            </button>
            <button
              type="button"
              onClick={() => setDnsBannerDismissed(true)}
              aria-label="Dismiss Private DNS notice"
              className="rounded-lg border border-white/10 bg-zinc-900/70 px-2 py-1 text-[11px] text-zinc-300 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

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

      <PlaybackDiagnosticsPanel
        current={
          currentDiagnostic
            ? {
                ...currentDiagnostic,
                bufferSeconds:
                  activeServer?.kind === 'video'
                    ? liveBufferAheadSec ?? currentDiagnostic.bufferSeconds
                    : undefined,
                networkState,
              }
            : null
        }
        history={diagnosticHistory}
        performanceSnapshot={performanceEngine.getSnapshot()}
        dataBudget={dataBudget}
        onDataBudgetChange={handleDataBudgetChange}
        retryBusy={resolvingMirror}
        reportBusy={reportBusy}
        onRetry={() => {
          if (activeServer) {
            const retryUrl = (activeServer.embedUrl || '').trim();
            probedMirrorUrlsRef.current.delete(retryUrl);
            probedMirrorResultsRef.current.delete(retryUrl);
            autoBlockedIdsRef.current.delete(activeServer.id);
            autoBlockedIdsRef.current.delete(activeServer.embedUrl);
            autoHopCountRef.current = 0;
            setEmbedBlocked(false);
            setProxyFallbackUrl(null);
            recordDiagnostic({
              sourceId: activeServer.id,
              sourceName: activeServer.label || activeServer.sourceHost || 'Player Source',
              status: 'checking',
              format:
                activeServer.kind === 'iframe'
                  ? 'Embedded Player'
                  : isActiveDirectHls
                    ? 'HLS (.m3u8)'
                    : 'Direct Video',
            });
            void runStreamResolver(activeServer, true);
          }
        }}
        onReportProblem={(reason) => void handleSubmitCrowdReport(reason)}
      />

      {/* Live Cricket Commentary Language & Quality Bar (Clean & Source-Free) */}
      {isLiveSportsMatch && activeServer && (
        <div className="border-b border-white/[0.06] bg-zinc-950/95 px-3 sm:px-4 py-2.5 space-y-2.5">
          {(() => {
            const rawFeeds =
              sportsStreams.length > 0
                ? sportsStreams.map((s) => ({ index: s.index, raw: s.title }))
                : matchVerify.feedLabels.map((lbl, idx) => ({ index: idx, raw: lbl }));

            const feedItems = rawFeeds.map((f, pos) => {
              const u = f.raw.toUpperCase();
              let label = `Feed ${pos + 1}`;
              if (/\bHIN(?:DI)?\b/.test(u)) label = `Hindi ${pos + 1}`;
              else if (/\bTAM(?:IL)?\b/.test(u)) label = `Tamil ${pos + 1}`;
              else if (/\bTEL(?:UGU)?\b/.test(u)) label = `Telugu ${pos + 1}`;
              else if (/\bBAN(?:GLA)?\b/.test(u)) label = `Bangla ${pos + 1}`;
              else if (/\bENG(?:LISH)?\b|WILLOW|TNT|SKY|FOX|STAR/.test(u)) label = `English ${pos + 1}`;
              return { index: f.index, label, key: `${f.index}-${pos}` };
            });

            if (feedItems.length === 0) return null;
            return (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-400 mr-1">
                    <Languages className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                    <span>Audio:</span>
                  </span>
                  {(
                    [
                      ['auto', 'Auto'],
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
                        className={`min-h-[32px] rounded-xl px-3 py-1 text-[11px] font-semibold whitespace-nowrap ${
                          active ? 'cp-chip-active' : 'cp-chip'
                        }`}
                      >
                        {langLabel}
                      </button>
                    );
                  })}
                </div>

                {feedItems.length > 1 && (
                  <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 mr-1 shrink-0">
                      Feed:
                    </span>
                    {feedItems.slice(0, 6).map((feed) => {
                      const isActive = activeSportsStreamIdx === feed.index;
                      return (
                        <button
                          key={`lang-feed-${feed.key}`}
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
                          className={`min-h-[30px] rounded-xl px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                            isActive ? 'cp-btn-emerald' : 'cp-chip'
                          }`}
                        >
                          {feed.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Quality Choice */}
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-400 mr-1 shrink-0">
              <SlidersHorizontal className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
              <span>Quality:</span>
            </span>
            {(isActiveDirectHls && hlsLevels.length > 0
              ? [
                  { mode: '-1', label: 'Auto Fast', active: selectedHlsLevel === -1 },
                  ...hlsLevels.map((lvl) => ({
                    mode: String(lvl.index),
                    label: lvl.label,
                    active: selectedHlsLevel === lvl.index,
                  })),
                ]
              : [
                  { mode: 'auto', label: 'Auto Fast', active: sportsQualityMode === 'auto' },
                  ...(sportsQualities.length > 0
                    ? sportsQualities.map((h) => ({
                        mode: String(h),
                        label: `${h}p`,
                        active: sportsQualityMode === String(h),
                      }))
                    : [
                        { mode: '360', label: '360p', active: sportsQualityMode === '360' },
                        { mode: '480', label: '480p', active: sportsQualityMode === '480' },
                        { mode: '720', label: '720p HD', active: sportsQualityMode === '720' },
                        { mode: '1080', label: '1080p', active: sportsQualityMode === '1080' },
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
                className={`min-h-[30px] rounded-xl px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                  q.active ? 'cp-chip-active' : 'cp-chip'
                }`}
              >
                {q.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Sleek Minimal Below-Video Controls (Servers & Links Hidden by Default) */}
      <div className="border-b border-white/[0.06] bg-zinc-950/90 px-3 sm:px-4 py-2.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {activeServer && (
              <button
                type="button"
                disabled={resolvingMirror}
                onClick={() => void runStreamResolver(activeServer, true)}
                className="cp-btn-glass inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 disabled:opacity-50"
                title="Auto-switch to a faster working stream"
              >
                {resolvingMirror ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-rose-400" aria-hidden="true" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                )}
                <span>Auto-Fix</span>
              </button>
            )}

            {allServers.length > 1 && (
              <button
                type="button"
                onClick={() => setShowServerDrawer((v) => !v)}
                className="cp-btn-subtle inline-flex min-h-[36px] items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0"
                title="Switch stream feed"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                <span>Feed</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 text-zinc-400 transition-transform ${showServerDrawer ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>
            )}

            {activeServer && (
              <span
                className={`hidden sm:inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                  playbackPhase === 'ERROR'
                    ? 'border-rose-500/40 bg-rose-950/50 text-rose-200'
                    : playbackPhase === 'SOURCE_FAILED' || playbackPhase === 'NEXT_AUTHORIZED_SOURCE'
                    ? 'border-amber-500/40 bg-amber-950/50 text-amber-200'
                    : 'border-white/10 bg-zinc-900/90 text-zinc-300'
                }`}
                title="Currently active playback source"
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    playbackPhase === 'ERROR'
                      ? 'bg-rose-400'
                      : playbackPhase === 'SOURCE_FAILED' || playbackPhase === 'NEXT_AUTHORIZED_SOURCE'
                      ? 'bg-amber-400 animate-pulse'
                      : 'bg-emerald-400'
                  }`}
                  aria-hidden="true"
                />
                <span>
                  {playbackPhase === 'ERROR'
                    ? 'Source unavailable · Tap Auto-Fix'
                    : playbackPhase === 'SOURCE_FAILED' || playbackPhase === 'NEXT_AUTHORIZED_SOURCE'
                    ? 'Switching to backup…'
                    : (() => {
                        const activeIdx = Math.max(
                          0,
                          allServers.findIndex((s) => s.id === activeServer.id)
                        );
                        const isHindiDirect =
                          /\/api\/stream\/hdplay\//i.test(activeServer.embedUrl || '') ||
                          (activeServer.kind === 'video' &&
                            /\b(hindi|hin|hdhub|vega|hdplay)\b/i.test(
                              `${activeServer.label || ''} ${activeServer.sourceHost || ''} ${activeServer.embedUrl || ''}`
                            ));
                        if (isHindiDirect) return `Server ${activeIdx + 1} · Hindi HD`;
                        if (activeServer.kind === 'video') return `Server ${activeIdx + 1} · Direct HD`;
                        return `Server ${activeIdx + 1} · ${activeIdx === 0 ? 'Fast HD' : 'Backup'}`;
                      })()}
                </span>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {hasNativeAdmobEngine() && adConfig?.enabled && (
              <button
                type="button"
                disabled={rewardedBusy || isAdFreeActive}
                onClick={() => void handleWatchRewardedForAdFree()}
                title="Watch 1 video ad to unlock 2 hours ad-free across CinePulse"
                className="cp-btn-subtle inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 disabled:opacity-80"
              >
                <Gift
                  className={`h-3.5 w-3.5 ${isAdFreeActive ? 'text-emerald-400' : 'text-amber-400'}`}
                  aria-hidden="true"
                />
                <span>
                  {isAdFreeActive
                    ? `Ad-Free ${Math.floor(adFreeRemainingSec / 60)}m`
                    : rewardedBusy
                    ? 'Loading Ad…'
                    : '1 Ad = 2 Hr Free'}
                </span>
              </button>
            )}

            {(isNativeSystemPipSupported() || activeServer?.kind === 'video') && (
              <button
                type="button"
                onClick={() => void handleTogglePiP()}
                title="Float video outside app"
                className="cp-btn-glass inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0"
              >
                <PictureInPicture2 className="h-3.5 w-3.5 text-zinc-300" aria-hidden="true" />
                <span>Pop Out</span>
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
                title="Minimize to floating popup inside app"
                className="cp-btn-glass inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0"
              >
                <PictureInPicture2 className="h-3.5 w-3.5 text-zinc-300" aria-hidden="true" />
                <span>Mini</span>
              </button>
            )}

            <button
              type="button"
              onClick={toggleFullDisplay}
              title="Rotate screen & open Full Screen"
              className="cp-btn-primary inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              {isFullDisplay ? (
                <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{isFullDisplay ? 'Exit Full' : 'Full Screen'}</span>
            </button>
          </div>
        </div>

        {/* Clean Hindi Audio Tip when a third-party iframe backup is active */}
        {!isLiveSportsMatch &&
          activeServer &&
          activeServer.kind === 'iframe' &&
          !/hdplay4u\.net/i.test(activeServer.embedUrl || '') && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/20 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-200/90">
              <span>
                Backup player: agar audio English ho to player ke gear icon (⚙️) se <strong>Hindi</strong> chuno.
              </span>
              {(() => {
                const hindiDirectSrv = allServers.find(
                  (s) =>
                    s.id !== activeServer.id &&
                    (/\/api\/stream\/hdplay\//i.test(s.embedUrl || '') ||
                      (s.kind === 'video' && /\b(hindi|hin|hdhub|vega|hdplay)\b/i.test(`${s.label || ''} ${s.embedUrl || ''}`)))
                );
                if (!hindiDirectSrv) return null;
                return (
                  <button
                    type="button"
                    onClick={() => {
                      autoHopCountRef.current = 0;
                      handleSelectServerWithResume(hindiDirectSrv, false);
                    }}
                    className="shrink-0 rounded-lg bg-amber-500/20 border border-amber-400/35 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30 transition"
                  >
                    Switch to Hindi Direct
                  </button>
                );
              })()}
            </div>
          )}

        {showServerDrawer && (
          <div className="space-y-2 border-t border-white/[0.06] pt-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(showAllServers ? allServers : allServers.slice(0, 3)).map((srv, idx) => {
                const isSelected = activeServer?.id === srv.id;
                const host = (srv.sourceHost || extractHost(srv.embedUrl) || '').toLowerCase();
                const emp = host ? getEmpiricalProviderScore(host, detectNetworkBucket(Boolean(dataSaver))) : null;
                const isHindiDirect =
                  /\/api\/stream\/hdplay\//i.test(srv.embedUrl || '') ||
                  (srv.kind === 'video' &&
                    /\b(hindi|hin|hdhub|vega|hdplay)\b/i.test(
                      `${srv.label || ''} ${srv.sourceHost || ''} ${srv.embedUrl || ''}`
                    ));
                const shortLabel = isHindiDirect
                  ? `Server ${idx + 1} · Hindi HD`
                  : srv.kind === 'video'
                  ? `Server ${idx + 1} · Direct HD`
                  : `Server ${idx + 1} · ${idx === 0 ? 'Fast HD' : 'Backup'}`;
                const realBadge =
                  emp && emp.samples >= 2 && emp.successRate >= 0.7 && emp.avgStartupMs !== null
                    ? `${(emp.avgStartupMs / 1000).toFixed(1)}s`
                    : emp && emp.samples >= 2 && emp.successRate < 0.35
                    ? 'Slow'
                    : null;
                return (
                  <button
                    key={srv.id}
                    type="button"
                    onClick={() => {
                      autoHopCountRef.current = 0;
                      handleSelectServerWithResume(srv, false);
                    }}
                    className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 ${
                      isSelected ? 'cp-chip-active' : 'cp-chip'
                    }`}
                  >
                    <span>{shortLabel}</span>
                    {realBadge && (
                      <span
                        className={`rounded px-1 py-0.5 text-[9px] font-bold ${
                          realBadge === 'Slow'
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-emerald-500/20 text-emerald-300'
                        }`}
                      >
                        {realBadge}
                      </span>
                    )}
                  </button>
                );
              })}
              {allServers.length > 3 && (
                <button
                  type="button"
                  onClick={() => setShowAllServers((v) => !v)}
                  className="cp-btn-subtle min-h-[34px] rounded-xl px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0"
                >
                  {showAllServers ? 'Show Top 3' : `+${allServers.length - 3} Backups`}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* In-Player Language Switcher & Lip-Match Voice Bar (Only shown for Direct MP4 streams!) */}
      {!isLiveSportsMatch && activeServer?.kind === 'video' && (
      <div className="border-b border-white/[0.06] bg-zinc-950/80 px-4 py-4 sm:px-6 space-y-3">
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
      )}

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
              ? derivePrimaryPosterUrl(video, dataSaver) ||
                movieDetails?.posterUrl ||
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
            {!isLiveSportsMatch && (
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
                className="cp-btn-primary inline-flex min-h-[42px] items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0 disabled:opacity-60"
              >
                {downloadBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Download HD</span>
              </button>
            )}

            {!isLiveSportsMatch && (
              <button
                type="button"
                disabled={downloadBusy}
                onClick={() => void handleMobileDownload('offline')}
                className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold whitespace-nowrap shrink-0 disabled:opacity-60 ${
                  offlineCached ? 'cp-btn-emerald' : 'cp-btn-glass'
                }`}
              >
                {offlineCached ? (
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <HardDriveDownload className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                )}
                <span>{offlineCached ? 'Saved Offline' : 'Save Offline'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => onToggleSave(video.id, video)}
              className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold whitespace-nowrap shrink-0 ${
                isSaved ? 'cp-chip-active' : 'cp-btn-glass'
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
              className="cp-btn-emerald inline-flex min-h-[42px] items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <Users className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Watch Party</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCopyAppShareLink()}
              className="cp-btn-glass inline-flex min-h-[42px] items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              {copiedShareLink ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              ) : (
                <Share2 className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
              )}
              <span>{copiedShareLink ? 'Link Copied' : 'Share'}</span>
            </button>

            {!isLiveSportsMatch && (
              <button
                type="button"
                onClick={() => {
                  stopSpeech();
                  onOpenAiDub(video);
                }}
                className="cp-btn-subtle inline-flex min-h-[42px] items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0"
              >
                <Languages className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                <span>Dub Studio</span>
              </button>
            )}

            <div className="relative">
              <button
                type="button"
                disabled={reportBusy}
                onClick={() => {
                  if (video.isUnavailable) {
                    void fetch(apiUrl('/api/movies/restore'), {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ videoId: video.id }),
                    }).finally(() => {
                      window.dispatchEvent(new CustomEvent('cp:crowd-report-updated'));
                      onToggleUnavailable(video.id);
                    });
                    return;
                  }
                  setReportMenuOpen((o) => !o);
                }}
                className="cp-btn-subtle inline-flex min-h-[42px] items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 disabled:opacity-60"
              >
                <AlertTriangle className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                <span>{video.isUnavailable ? 'Restore' : reportBusy ? 'Reporting…' : 'Report'}</span>
              </button>
              {reportMenuOpen && !video.isUnavailable && (
                <div className="absolute bottom-12 right-0 z-40 w-48 rounded-xl border border-white/15 bg-zinc-950/95 p-1.5 shadow-2xl backdrop-blur-md space-y-1">
                  <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                    Crowd-Shield Report
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSubmitCrowdReport('not_playing')}
                    className="flex w-full items-center rounded-lg px-2.5 py-2 text-left text-xs font-medium text-zinc-100 hover:bg-rose-600/25"
                  >
                    Not Playing / Dead Link
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSubmitCrowdReport('wrong_language')}
                    className="flex w-full items-center rounded-lg px-2.5 py-2 text-left text-xs font-medium text-zinc-100 hover:bg-amber-600/25"
                  >
                    English / Wrong Audio
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSubmitCrowdReport('wrong_movie')}
                    className="flex w-full items-center rounded-lg px-2.5 py-2 text-left text-xs font-medium text-zinc-100 hover:bg-white/10"
                  >
                    Wrong Movie / Clip
                  </button>
                </div>
              )}
            </div>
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

        {/* Dedicated All Parts / Seasons / Episodes Shelf directly under the player */}
        {onPlayVideo && seriesParts.length > 1 && (
          <div className="border-t border-zinc-800 pt-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-base sm:text-lg font-semibold text-white">
                All Parts &amp; Episodes ({seriesParts.length})
              </h3>
              <span className="font-mono-tabular text-xs text-rose-400">
                Select part to play
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 sm:gap-3.5">
              {seriesParts.map((part, idx) => {
                const isCurrent = part.id === video.id;
                const pInfo = getPartSortNumber(part.title);
                const badgeLabel =
                  pInfo.season > 0 && pInfo.episode > 0
                    ? `S${pInfo.season} · Ep ${pInfo.episode}`
                    : pInfo.season > 0
                    ? `Season ${pInfo.season}`
                    : pInfo.episode > 0
                    ? `Episode ${pInfo.episode}`
                    : pInfo.part > 0
                    ? `Part ${pInfo.part}`
                    : `Part ${idx + 1}`;
                return (
                  <button
                    key={`part-${part.id}`}
                    type="button"
                    onClick={() => {
                      if (isCurrent) return;
                      stopSpeech();
                      onPlayVideo(part);
                    }}
                    className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition ${
                      isCurrent
                        ? 'border-rose-500 bg-rose-950/40 text-white shadow-sm'
                        : 'border-zinc-800 bg-zinc-950/75 text-zinc-200 hover:border-rose-500/50 hover:bg-zinc-900'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span
                        className={`rounded px-2 py-0.5 font-mono-tabular text-[11px] font-semibold ${
                          isCurrent ? 'bg-rose-600 text-white' : 'bg-zinc-800 text-rose-300'
                        }`}
                      >
                        {badgeLabel}
                      </span>
                      {isCurrent && (
                        <span className="text-[10px] font-semibold uppercase tracking-wide text-rose-400">
                          Playing
                        </span>
                      )}
                    </div>
                    <p className="line-clamp-2 text-xs font-medium leading-snug text-zinc-100">
                      {sanitizeDisplayTitle(part.title)}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* YouTube-Style Category-Matched "Up Next / Related" Section */}
        {onPlayVideo && (relatedItems.length > 0 || relatedLoading) && (
          <div className="border-t border-zinc-800 pt-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <h3 className="font-display text-base sm:text-lg font-semibold text-white">
                  {getRelatedHeading(
                    video.category,
                    relatedItems.some((r) => {
                      const fk = getFranchiseBaseKey(video.title);
                      const rk = getFranchiseBaseKey(r.title);
                      return fk.length >= 3 && rk.length >= 3 && (fk === rk || (fk.length >= 5 && rk.startsWith(fk)));
                    })
                  )}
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
