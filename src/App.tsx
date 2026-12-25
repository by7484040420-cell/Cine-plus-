import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Bookmark,
  Check,
  ChevronDown,
  Clapperboard,
  Crown,
  Download,
  Eye,
  Film,
  Globe,
  GraduationCap,
  HardDrive,
  Home,
  Languages,
  LayoutGrid,
  Loader2,
  Megaphone,
  MessageCircle,
  Monitor,
  Music,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Rocket,
  Settings,
  ShieldCheck,
  Star,
  Trash2,
  Trophy,
  Tv,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { AddVideoModal } from './components/AddVideoModal.tsx';
import { AdminPanel, type AdminSection } from './components/AdminPanel.tsx';
import { CinemaCarouselShelf } from './components/CinemaCarouselShelf.tsx';
import { DownloadQualityModal } from './components/DownloadQualityModal.tsx';
import { FeedManagerModal } from './components/FeedManagerModal.tsx';
import { FloatingMiniPlayer, type MiniPlayerSession } from './components/FloatingMiniPlayer.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { HeroSpotlight } from './components/HeroSpotlight.tsx';
import { TbcplDirectoryHub } from './components/TbcplDirectoryHub.tsx';
import { LiveDubStudio } from './components/LiveDubStudio.tsx';
import { NetflixIntroSplash } from './components/NetflixIntroSplash.tsx';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import { OpenFrameEmblem } from './components/OpenFrameLogo.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { ReelsFeed } from './components/ReelsFeed.tsx';
import { SearchBar } from './components/SearchBar.tsx';
import { SocialConnectHub } from './components/SocialConnectHub.tsx';
import { TheaterPlayer } from './components/TheaterPlayer.tsx';
import { VastPreRollPlayer } from './components/VastPreRollPlayer.tsx';
import { VideoCard } from './components/VideoCard.tsx';
import { WatchPartyRoom } from './components/WatchPartyRoom.tsx';
import { WhatsAppCallOverlay } from './components/WhatsAppCallOverlay.tsx';
import {
  performanceEngine,
  preconnectAuthorizedOrigin,
  preloadPosterHint,
} from './utils/smartBrain/index.ts';
import {
  BUNDLED_CINEMA_MOVIES,
  BUNDLED_FRAMEX_ITEMS,
  BUNDLED_HINDI_DUB_ITEMS,
  BUNDLED_LIVE_SPORTS_ITEMS,
  BUNDLED_OTT_SHELVES,
  BUNDLED_OTT_TRENDING_ITEMS,
  BUNDLED_TRENDING_5K_ITEMS,
} from './data/bundledCinemaCatalog.ts';
import { BUNDLED_MASS_CATALOG } from './data/bundledMassCatalog.ts';
import {
  FALLBACK_LIVE_CRICKET_MATCHES,
  fetchClientAllrounderLiveCricketFallback,
  sortCricketIndiaFirst,
} from './data/fallbackLiveCricket.ts';
import { STARTER_CATALOG } from './data/starterCatalog.ts';
import {
  useSocialNetwork,
  type ReelUpdateEvent,
  type SystemSyncEvent,
} from './hooks/useSocialNetwork.ts';
import type { AdConfig, AppReleaseInfo, DomainConfig, VideoCategory, VideoItem } from './types/video.ts';
import {
  apiUrl,
  applyAppUpdateReload,
  applyViewportMode,
  consumePendingNativeDeepLink,
  ensureBootCacheCoherence,
  fetchDirectHdPlayFallback,
  getAppliedDistHash,
  getInstalledBuildNumber,
  getSavedDataSaverMode,
  getSavedDesktopMode,
  getSeenAppBuild,
  GITHUB_OTA_FALLBACK_MANIFEST,
  GITHUB_LIVE_CATALOG_URL,
  hasNativeOtaEngine,
  isEffectiveDataSaver,
  optimizePosterUrl,
  parseAppInviteLink,
  prewarmStreamForVideo,
  readApiCache,
  resolveActiveCloudOrigin,
  sanitizeAppReleaseInfo,
  sanitizePublicUpdateText,
  sanitizePublicUpdateTitle,
  setAppliedDistHash,
  setNativePlaybackActiveForPip,
  setSavedBackendOrigin,
  setSavedDataSaverMode,
  setSavedDesktopMode,
  setSeenAppBuild,
  setSharedCustomDomain,
  syncCatalogRevisionCache,
  showNativeAdmobInterstitial,
  syncNativeAdmobAppOpenId,
  syncNativeAdmobInterstitialId,
  syncNativeAdmobRewardedId,
  triggerNativeOtaUpdate,
  writeApiCache,
  type DataSaverMode,
} from './utils/appRuntime.ts';
import {
  DEFAULT_ADMOB_APP_ID,
  DEFAULT_ADMOB_INTERSTITIAL_ID,
  DEFAULT_ADMOB_REWARDED_ID,
  DEFAULT_INMOBI_APP_KEY,
  DEFAULT_INMOBI_PLACEMENT_ID,
  DEFAULT_VAST_PREROLL_URL,
  buildInMobiVastUrl,
} from './utils/vastParser.ts';
import {
  isHindiCinemaVideo,
  isLiveStreamItem,
  isStrictNewTrendingMovie,
  sanitizeDisplayTitle,
} from './utils/brandSanitizer.ts';
import {
  fetchClientArchiveMovies,
  fetchClientDailymotionVideos,
  fetchClientPeerTubeVideos,
  fetchResilientCatalogFallback,
} from './utils/clientFallbacks.ts';
import {
  downloadToPhoneFiles,
  formatBytesCompact,
  listOfflineCopies,
  removeOfflineCopy,
  resolveVideoDownload,
  type OfflineSavedFile,
} from './utils/mobileDownload.ts';
import {
  clearWatchHistory,
  readWatchHistory,
  recordWatchHistory,
  type WatchHistoryEntry,
} from './utils/watchHistory.ts';
import { deduplicateCinemaItems } from './utils/movieDedupe.ts';
import { computeFuzzySearchScore } from './utils/fuzzySearch.ts';
import { parseEmbedInput } from './utils/embedParser.ts';

function inferYearNum(yearStr: string | undefined, title: string): number {
  const fromYear = yearStr?.match(/\b(19\d{2}|20\d{2})\b/)?.[1];
  const fromTitle = title.match(/\b(19\d{2}|20\d{2})\b/)?.[1];
  const parsed = Number(fromYear || fromTitle || '2026');
  if (!Number.isFinite(parsed) || parsed < 1900 || parsed > 2030) return 2026;
  return Math.trunc(parsed);
}

type ActiveTab = 'browse' | 'reels' | 'social' | 'party' | 'library';
type LibrarySubTab = 'watchlist' | 'downloads' | 'dub' | 'admin';
type CategoryFilter = 'All' | VideoCategory;
type ExplorerMode =
  | 'cricket'
  | 'news'
  | 'tvshows'
  | 'study'
  | 'worldtv'
  | 'movies'
  | 'songs'
  | 'freemovies'
  | 'peertube'
  | 'archive';
type CricketSection = 'cricket_live' | 'cricket_highlights' | 'cricket_news';
type NewsSection = 'news_hindi' | 'news_world' | 'news_business';
type TvShowCat =
  | 'all'
  | 'live'
  | 'biggboss'
  | 'kapil'
  | 'cid'
  | 'comedy'
  | 'reality'
  | 'serials';
type StudyCat = 'all' | 'live' | 'upsc' | 'jeeneet' | 'coding' | 'boards' | 'english';
type WorldTvCat =
  | 'all'
  | 'movies'
  | 'entertainment'
  | 'music'
  | 'sports'
  | 'news'
  | 'comedy'
  | 'kids';
type MovieCat =
  | 'all'
  | 'netflix'
  | 'hotstar'
  | 'ott_hits'
  | 'webseries'
  | 'south'
  | 'bollywood'
  | 'hollywood'
  | 'thriller'
  | 'action'
  | 'comedy'
  | 'horror'
  | 'punjabi'
  | 'bhojpuri_movies'
  | 'anime';
type OttHubFilter = 'all' | 'netflix' | 'hotstar' | 'archive_years';
type SongCat = 'all' | 'hindi' | 'bhojpuri' | 'arijit' | 'pawan' | 'khesari' | 'romantic' | 'dj';
type FreeMovieCat = 'hindi' | 'south' | 'hollywood' | 'bollywood' | 'songs' | 'bhojpuri';
type PeerTubeCat = 'all' | 'hindi' | 'action' | 'scifi' | 'animation' | 'documentary';
type ArchiveCollection = 'all' | 'hindi' | 'cartoons' | 'scifi' | 'world';
type MovieSourceFilter =
  | 'all'
  | 'hindidub'
  | 'framextv'
  | 'arrowtv'
  | 'hdplay'
  | 'hdhub4u'
  | 'vegamovies'
  | 'filmyfly'
  | 'redflix'
  | 'net27'
  | 'cinema'
  | 'archive'
  | 'peertube'
  | 'dailymotion';

const MOVIE_YEARS = [
  'ALL',
  '2016-2027',
  '2027',
  '2026',
  '2025',
  '2024',
  '2023',
  '2022',
  '2021',
  '2020',
  '2019',
  '2018',
  '2017',
  '2016',
] as const;

const AZ_LETTERS = [
  'ALL',
  '0-9',
  'A',
  'B',
  'C',
  'D',
  'E',
  'F',
  'G',
  'H',
  'I',
  'J',
  'K',
  'L',
  'M',
  'N',
  'O',
  'P',
  'Q',
  'R',
  'S',
  'T',
  'U',
  'V',
  'W',
  'X',
  'Y',
  'Z',
] as const;

interface OttShelvesPayload {
  trendingLatest?: VideoItem[];
  hdhubLatest?: VideoItem[];
  vegaLatest?: VideoItem[];
  filmyFlyLatest?: VideoItem[];
  redflixLatest?: VideoItem[];
  net27Latest?: VideoItem[];
  hdCinema?: VideoItem[];
  thirdPartyWorld?: VideoItem[];
  hotstarMix?: VideoItem[];
  netflixOriginals?: VideoItem[];
  actionHits?: VideoItem[];
  comedyRomance?: VideoItem[];
  horrorMystery?: VideoItem[];
  cricketLiveTv?: VideoItem[];
  southHindi?: VideoItem[];
  bollywoodHits?: VideoItem[];
  worldLiveTv?: VideoItem[];
  studyLive?: VideoItem[];
  webSeries?: VideoItem[];
  tvShows?: VideoItem[];
  crimeThriller?: VideoItem[];
  hollywoodSciFi?: VideoItem[];
  animeFamily?: VideoItem[];
  bhojpuriMovies?: VideoItem[];
}

interface LiveCricketMatchCard {
  id: string;
  leagueId: string;
  leagueName: string;
  shortName: string;
  name: string;
  status: 'live' | 'upcoming' | 'result';
  statusDetail: string;
  summary: string;
  isIpl: boolean;
  competitors: Array<{
    name: string;
    abbreviation: string;
    score: string;
    logo?: string;
  }>;
}

interface CricketMatchDetailPayload {
  statusDetail: string;
  session: string;
  venue: string;
  note: string;
  competitors: Array<{ name: string; abbreviation: string; score: string }>;
  matchcards: Array<{
    headline: string;
    players: Array<{
      name: string;
      runs?: string;
      balls?: string;
      fours?: string;
      sixes?: string;
      sr?: string;
      dismissal?: string;
      overs?: string;
      wickets?: string;
      conceded?: string;
      econ?: string;
    }>;
  }>;
}

const STORAGE_VIDEOS_KEY = 'openframe_custom_videos_v3';
const STORAGE_WATCHLIST_KEY = 'openframe_watchlist_v1';
const STARTER_ID_SET = new Set([
  ...STARTER_CATALOG.map((item) => item.id),
  ...BUNDLED_CINEMA_MOVIES.map((item) => item.id),
  ...BUNDLED_MASS_CATALOG.map((item) => item.id),
]);

const GLOWING_CATEGORIES: Array<{
  id: string;
  label: string;
  filter: CategoryFilter;
  explorer?: ExplorerMode;
  movieCat?: MovieCat;
  songCat?: SongCat;
  gradientClass: string;
}> = [
  {
    id: 'trending_movies',
    label: 'Movies',
    filter: 'Hindi Dub',
    explorer: 'movies',
    movieCat: 'all',
    gradientClass:
      'from-rose-600/85 via-rose-800/75 to-rose-950/90 border-rose-400/50 shadow-[0_8px_22px_-8px_rgba(244,63,94,0.65)]',
  },
  {
    id: 'webseries',
    label: 'Web Series',
    filter: 'Series',
    explorer: 'movies',
    movieCat: 'webseries',
    gradientClass:
      'from-sky-500/80 via-blue-700/75 to-slate-950/90 border-sky-400/50 shadow-[0_8px_22px_-8px_rgba(56,189,248,0.55)]',
  },
  {
    id: 'songs',
    label: 'Songs',
    filter: 'Hindi Songs',
    explorer: 'songs',
    songCat: 'all',
    gradientClass:
      'from-fuchsia-600/80 via-purple-700/75 to-zinc-950/90 border-fuchsia-400/50 shadow-[0_8px_22px_-8px_rgba(217,70,239,0.5)]',
  },
  {
    id: 'tvshows',
    label: 'Shows',
    filter: 'TV Shows',
    explorer: 'tvshows',
    gradientClass:
      'from-amber-500/85 via-orange-700/75 to-zinc-950/90 border-amber-400/50 shadow-[0_8px_22px_-8px_rgba(245,158,11,0.55)]',
  },
  {
    id: 'cricket',
    label: 'Cricket',
    filter: 'Live Cricket',
    explorer: 'cricket',
    gradientClass:
      'from-emerald-500/85 via-teal-700/75 to-zinc-950/90 border-emerald-400/50 shadow-[0_8px_22px_-8px_rgba(16,185,129,0.55)]',
  },
  {
    id: 'news',
    label: 'Live News',
    filter: 'Live News',
    explorer: 'news',
    gradientClass:
      'from-violet-600/85 via-indigo-800/75 to-zinc-950/90 border-violet-400/50 shadow-[0_8px_22px_-8px_rgba(139,92,246,0.55)]',
  },
];

function getInitialPartyCode(): string | null {
  try {
    const parsed = parseAppInviteLink(window.location.href);
    if (parsed?.partyCode && parsed.partyCode.length >= 4) {
      return parsed.partyCode.toUpperCase();
    }
    const code = new URLSearchParams(window.location.search).get('party')?.trim();
    return code && code.length >= 4 ? code.toUpperCase() : null;
  } catch {
    return null;
  }
}

function getInitialWatchVideoId(): string | null {
  try {
    const parsed = parseAppInviteLink(window.location.href);
    if (parsed && !parsed.partyCode && parsed.movieId && parsed.movieId.length >= 2) {
      return parsed.movieId;
    }
    const id = new URLSearchParams(window.location.search).get('watch')?.trim();
    return id && id.length >= 2 && id.length <= 180 ? id : null;
  } catch {
    return null;
  }
}

function getInitialConnectParams(): { userId: string | null; name?: string } {
  try {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('connect')?.trim();
    const name = params.get('name')?.trim();
    if (id && id.length >= 3 && id.length <= 64) {
      return { userId: id, name: name ? name.slice(0, 28) : undefined };
    }
    return { userId: null };
  } catch {
    return { userId: null };
  }
}

function normalizeCatalogItem(
  raw: Partial<VideoItem> & { embedUrl?: string; sourceUrl?: string; sourceHost?: string },
  starterMap: Map<string, VideoItem>
): VideoItem | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.title !== 'string') {
    return null;
  }
  const starter = starterMap.get(raw.id);
  const rawServers = Array.isArray(raw.servers)
    ? raw.servers
    : typeof raw.embedUrl === 'string' && raw.embedUrl
    ? [
        {
          id: `srv-${raw.id}-1`,
          label: 'Server 1 · HD Stream',
          embedUrl: raw.embedUrl,
          sourceUrl: raw.sourceUrl ?? raw.embedUrl,
          sourceHost: 'stream-hd',
          kind: 'iframe' as const,
          quality: 'HD',
        },
      ]
    : [];

  const cleanServers = (!raw.isCustom && starter ? starter.servers : rawServers).filter(
    (s) =>
      Boolean(s?.embedUrl) &&
      !/youtube(?:-nocookie)?\.com|youtu\.be/i.test(`${s.embedUrl} ${s.sourceUrl ?? ''}`)
  );

  return {
    id: raw.id,
    title: starter ? starter.title : raw.title,
    year: typeof raw.year === 'string' && raw.year ? raw.year : '2026',
    imdbId: typeof raw.imdbId === 'string' ? raw.imdbId : starter?.imdbId,
    rating: typeof raw.rating === 'string' ? raw.rating : starter?.rating,
    director: typeof raw.director === 'string' ? raw.director : starter?.director,
    cast: typeof raw.cast === 'string' ? raw.cast : starter?.cast,
    category: starter?.category ?? raw.category ?? 'Custom',
    duration: starter?.duration ?? (typeof raw.duration === 'string' ? raw.duration : 'HD'),
    channel: starter?.channel ?? 'OpenFrame Broadcast',
    servers: cleanServers,
    downloads: Array.isArray(raw.downloads) ? raw.downloads : [],
    srtUrl: typeof raw.srtUrl === 'string' ? raw.srtUrl : starter?.srtUrl,
    posterUrl: starter?.posterUrl ?? raw.posterUrl,
    fallbackGradient:
      typeof raw.fallbackGradient === 'string'
        ? raw.fallbackGradient
        : 'from-zinc-800 via-zinc-900 to-zinc-950',
    description: starter?.description ?? (typeof raw.description === 'string' ? raw.description : ''),
    addedAt: typeof raw.addedAt === 'string' ? raw.addedAt : new Date().toISOString().slice(0, 10),
    published: raw.published !== false,
    featured: starter?.featured ?? Boolean(raw.featured),
    isCustom: Boolean(raw.isCustom),
    isUnavailable: Boolean(raw.isUnavailable),
  };
}

const isYoutubeLegacyItem = (item: Pick<VideoItem, 'id' | 'servers'>) =>
  item.id.startsWith('yt-') ||
  !Array.isArray(item.servers) ||
  item.servers.length === 0 ||
  item.servers.every((s) =>
    /youtube(?:-nocookie)?\.com|youtu\.be/i.test(`${s?.embedUrl ?? ''} ${s?.sourceUrl ?? ''}`)
  );

export default function App() {
  ensureBootCacheCoherence();
  const [videos, setVideos] = useState<VideoItem[]>(() => {
    const baseCombined = deduplicateCinemaItems([
      ...STARTER_CATALOG,
      ...BUNDLED_CINEMA_MOVIES,
      ...BUNDLED_MASS_CATALOG,
    ]).filter((item) => !isYoutubeLegacyItem(item));
    const starterMap = new Map(baseCombined.map((item) => [item.id, item]));
    try {
      const savedCustom = localStorage.getItem(STORAGE_VIDEOS_KEY);
      if (savedCustom) {
        const parsed = JSON.parse(savedCustom) as Array<Partial<VideoItem>>;
        if (Array.isArray(parsed) && parsed.length > 0) {
          const customNormalized = parsed
            .map((item) => normalizeCatalogItem(item, starterMap))
            .filter(
              (item): item is VideoItem =>
                item !== null && item.servers.length > 0 && !isYoutubeLegacyItem(item)
            );
          const customIds = new Set(customNormalized.map((v) => v.id));
          return [
            ...customNormalized,
            ...baseCombined.filter((s) => !customIds.has(s.id)),
          ];
        }
      }

      // One-time lightweight migration from legacy bloated catalog key
      const legacy =
        localStorage.getItem('openframe_catalog_v2') ??
        localStorage.getItem('openframe_catalog_v1');
      if (legacy) {
        const parsed = JSON.parse(legacy) as Array<Partial<VideoItem>>;
        if (Array.isArray(parsed)) {
          const customOnly = parsed
            .filter((item) => item && item.id && (item.isCustom || !STARTER_ID_SET.has(item.id)))
            .slice(0, 120)
            .map((item) => normalizeCatalogItem(item, starterMap))
            .filter(
              (item): item is VideoItem =>
                item !== null && item.servers.length > 0 && !isYoutubeLegacyItem(item)
            );
          localStorage.setItem(STORAGE_VIDEOS_KEY, JSON.stringify(customOnly));
          localStorage.removeItem('openframe_catalog_v2');
          localStorage.removeItem('openframe_catalog_v1');
          const customIds = new Set(customOnly.map((v) => v.id));
          return [...customOnly, ...baseCombined.filter((s) => !customIds.has(s.id))];
        }
      }
    } catch {
      // Fallback cleanly to starter + bundled catalog
    }
    return baseCombined;
  });

  const [watchlistIds, setWatchlistIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_WATCHLIST_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as string[];
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Ignore storage read failure
    }
    return [];
  });

  const [initialConnectParams] = useState(getInitialConnectParams);
  const [activePartyCode, setActivePartyCode] = useState<string | null>(getInitialPartyCode);
  const pendingWatchIdRef = useRef<string | null>(getInitialWatchVideoId());
  const watchLookupDoneRef = useRef(false);
  const [activeTab, setActiveTab] = useState<ActiveTab>(() =>
    getInitialPartyCode() ? 'party' : initialConnectParams.userId ? 'social' : 'browse'
  );
  const [librarySubTab, setLibrarySubTab] = useState<LibrarySubTab>('watchlist');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleShelfCount, setVisibleShelfCount] = useState(12);
  const shelfSentinelRef = useRef<HTMLDivElement | null>(null);
  const [moreCategoriesOpen, setMoreCategoriesOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);
  const [activeSeekSec, setActiveSeekSec] = useState<number | undefined>(undefined);
  const [activeServerId, setActiveServerId] = useState<string | undefined>(undefined);
  const [showIntroSplash, setShowIntroSplash] = useState<boolean>(true);
  const [miniPlayer, setMiniPlayer] = useState<MiniPlayerSession | null>(null);
  const activePlaybackRef = useRef<{ videoId: string; serverId?: string; timeSec: number } | null>(null);
  const [visibleGridLimit, setVisibleGridLimit] = useState<number>(36);
  const [dubTargetVideo, setDubTargetVideo] = useState<VideoItem | null>(null);
  const [partyTargetVideo, setPartyTargetVideo] = useState<VideoItem | null>(null);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [feedModalOpen, setFeedModalOpen] = useState(false);
  const [desktopMode, setDesktopMode] = useState<boolean>(getSavedDesktopMode);
  const [playerFullDisplay, setPlayerFullDisplay] = useState(false);
  const [systemPipActive, setSystemPipActive] = useState(false);
  const [historyEntries, setHistoryEntries] = useState<WatchHistoryEntry[]>(() =>
    readWatchHistory()
  );
  const [offlineFiles, setOfflineFiles] = useState<OfflineSavedFile[]>(() => listOfflineCopies());
  const [downloadModalVideo, setDownloadModalVideo] = useState<VideoItem | null>(null);
  const [quickDownloadToast, setQuickDownloadToast] = useState<string | null>(null);
  // Crowd-Shield hidden movie IDs (2+ user reports) + Verified-Only Home + Request Movie modal
  const [crowdHiddenIds, setCrowdHiddenIds] = useState<Set<string>>(() => new Set());
  const [verifiedOnlyHome, setVerifiedOnlyHome] = useState<boolean>(true);
  const [requestModalOpen, setRequestModalOpen] = useState<boolean>(false);
  const [requestTitle, setRequestTitle] = useState<string>('');
  const [requestLang, setRequestLang] = useState<string>('Hindi');
  const [requestSubmitting, setRequestSubmitting] = useState<boolean>(false);
  const [requestFeedback, setRequestFeedback] = useState<string | null>(null);
  const [recentRequests, setRecentRequests] = useState<
    Array<{ id: string; title: string; language: string; status: string; votes: number }>
  >([]);

  const refreshCrowdShield = useCallback(() => {
    void fetch(apiUrl('/api/movies/reports/summary'), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { hiddenIds?: string[] } | null) => {
        if (data && Array.isArray(data.hiddenIds)) {
          setCrowdHiddenIds(new Set(data.hiddenIds));
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshCrowdShield();
    const onUpdated = () => refreshCrowdShield();
    window.addEventListener('cp:crowd-report-updated', onUpdated);
    return () => window.removeEventListener('cp:crowd-report-updated', onUpdated);
  }, [refreshCrowdShield]);

  const loadMovieRequests = useCallback(() => {
    void fetch(apiUrl('/api/movies/requests'), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { requests?: Array<{ id: string; title: string; language: string; status: string; votes: number }> } | null) => {
        if (data && Array.isArray(data.requests)) {
          setRecentRequests(data.requests);
        }
      })
      .catch(() => {});
  }, []);

  const handleSubmitMovieRequest = useCallback(async () => {
    const clean = requestTitle.trim();
    if (clean.length < 2 || requestSubmitting) return;
    setRequestSubmitting(true);
    setRequestFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/movies/request'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: clean, language: requestLang }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        request?: { status?: string; votes?: number };
        duplicate?: boolean;
        error?: string;
      } | null;
      if (data?.ok) {
        setRequestFeedback(
          data.request?.status === 'found'
            ? `"${clean}" मिल गई! Search me check karein.`
            : data.duplicate
            ? `Vote added! (${data.request?.votes ?? 2} users requested "${clean}")`
            : `Request saved! "${clean}" (${requestLang}) ke liye Hindi print search start ho gaya hai.`
        );
        setRequestTitle('');
        loadMovieRequests();
      } else {
        setRequestFeedback(data?.error || 'Request save nahi ho saki.');
      }
    } catch {
      setRequestFeedback('Network error — please try again.');
    } finally {
      setRequestSubmitting(false);
    }
  }, [requestTitle, requestLang, requestSubmitting, loadMovieRequests]);
  const [latestRelease, setLatestRelease] = useState<AppReleaseInfo | null>(null);
  const [seenBuildNumber, setSeenBuildNumber] = useState<number>(() =>
    Math.max(getSeenAppBuild(), getInstalledBuildNumber())
  );
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
  const [swUpdateReady, setSwUpdateReady] = useState(false);
  const [otaUpdating, setOtaUpdating] = useState(false);
  const [otaProgressPct, setOtaProgressPct] = useState(0);
  const [otaStatusText, setOtaStatusText] = useState<string | null>(null);
  const [otaErrorText, setOtaErrorText] = useState<string | null>(null);
  const [liveSyncNotice, setLiveSyncNotice] = useState<string | null>(null);
  const normalizeIncomingAdConfig = useCallback((incoming: AdConfig): AdConfig => {
    const inmobiAppKey = incoming.inmobiAppKey?.replace(/\D/g, '') || DEFAULT_INMOBI_APP_KEY;
    const inmobiPlacementId =
      incoming.inmobiPlacementId?.replace(/\D/g, '') || DEFAULT_INMOBI_PLACEMENT_ID;
    const hasExplicitVastField = typeof incoming.preRollVastUrl === 'string';
    const rawVast = hasExplicitVastField ? incoming.preRollVastUrl?.trim() || '' : '';
    const preRollVastUrl =
      rawVast && !/\/21775744923\/external\/single_preroll_skippable/i.test(rawVast)
        ? rawVast
        : buildInMobiVastUrl(inmobiPlacementId, inmobiAppKey);
    return {
      ...incoming,
      enabled: incoming.enabled ?? true,
      preRollEnabled: hasExplicitVastField ? incoming.preRollEnabled : true,
      preRollVastUrl,
      inmobiAppKey,
      inmobiPlacementId,
      admobAppId: incoming.admobAppId?.trim() || DEFAULT_ADMOB_APP_ID,
      admobInterstitialId: (() => {
        const clean = incoming.admobInterstitialId?.trim() || '';
        return !clean || clean === 'ca-app-pub-8931115059091732/6568601012'
          ? DEFAULT_ADMOB_INTERSTITIAL_ID
          : clean;
      })(),
      admobRewardedId: incoming.admobRewardedId?.trim() || DEFAULT_ADMOB_REWARDED_ID,
    };
  }, []);

  const [adConfig, setAdConfig] = useState<AdConfig | null>(() => ({
    enabled: true,
    bannerEnabled: true,
    bannerTitle: 'CinePulse House · Free 4K Cinema & All-Country Cricket',
    bannerText: 'Stream 2025–2027 new movie launches, JioHotstar & Netflix hubs, and live cricket free.',
    bannerCtaText: 'Explore Trending',
    bannerLinkUrl: '#trending',
    preRollEnabled: true,
    preRollTitle: 'CinePulse Video Ad',
    preRollVastUrl: DEFAULT_VAST_PREROLL_URL,
    preRollSkipSec: 5,
    inmobiAppKey: DEFAULT_INMOBI_APP_KEY,
    inmobiPlacementId: DEFAULT_INMOBI_PLACEMENT_ID,
    admobAppId: DEFAULT_ADMOB_APP_ID,
    admobInterstitialId: DEFAULT_ADMOB_INTERSTITIAL_ID,
    admobRewardedId: DEFAULT_ADMOB_REWARDED_ID,
    footerAdEnabled: true,
    footerAdText: 'CinePulse Official · Own Ads Active (Edit in Admin Panel)',
    footerAdLinkUrl: '#admin-ads',
    updatedAt: 0,
  }));
  const [domainConfig, setDomainConfig] = useState<DomainConfig | null>(null);

  const hasClickedMovieSessionRef = useRef(false);
  const idleBrowsingSecondsRef = useRef(0);
  const idleAdShownRoundsRef = useRef<Set<number>>(new Set());
  const [idleAdState, setIdleAdState] = useState<{ open: boolean; round: number }>({
    open: false,
    round: 0,
  });

  useEffect(() => {
    // NEVER show App Open Ads on launch — ads only play on movie click OR after 2m/5m idle browsing if no movie clicked.
    syncNativeAdmobAppOpenId('');
    if (adConfig?.enabled && adConfig.admobInterstitialId) {
      syncNativeAdmobInterstitialId(adConfig.admobInterstitialId);
    }
    if (adConfig?.enabled && adConfig.admobRewardedId) {
      syncNativeAdmobRewardedId(adConfig.admobRewardedId);
    }
  }, [
    adConfig?.enabled,
    adConfig?.admobInterstitialId,
    adConfig?.admobRewardedId,
  ]);

  // Idle browsing ad rule:
  // If user has NOT clicked any movie yet, show an ad at 2 minutes (120s) and again at 5 minutes (300s).
  // Once user clicks ANY movie, idle timers stop permanently and movie-click ads trigger regardless of timers.
  useEffect(() => {
    if (!adConfig?.enabled || !adConfig?.preRollEnabled) return;
    const timer = window.setInterval(() => {
      if (hasClickedMovieSessionRef.current) {
        window.clearInterval(timer);
        return;
      }
      if (document.hidden || idleAdState.open) return;
      idleBrowsingSecondsRef.current += 1;
      const secs = idleBrowsingSecondsRef.current;
      if (secs >= 120 && !idleAdShownRoundsRef.current.has(1)) {
        idleAdShownRoundsRef.current.add(1);
        setIdleAdState({ open: true, round: 1 });
      } else if (secs >= 300 && !idleAdShownRoundsRef.current.has(2)) {
        idleAdShownRoundsRef.current.add(2);
        setIdleAdState({ open: true, round: 2 });
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [adConfig?.enabled, adConfig?.preRollEnabled, idleAdState.open]);
  const [adminReqSection, setAdminReqSection] = useState<{
    section: AdminSection;
    nonce: number;
  } | null>(null);
  const autoOtaAttemptedBuildRef = useRef<number>(0);
  const autoOtaAttemptedHashRef = useRef<string>('');
  const lastOtaAttemptTimeRef = useRef<number>(0);
  const seenCatalogRevisionRef = useRef<number>(0);
  const sharedCatalogEtagRef = useRef<string>('');

  const openAdminPanel = useCallback((section: AdminSection = 'editor') => {
    setAdminReqSection({ section, nonce: Date.now() });
    setLibrarySubTab('admin');
    setActiveTab('library');
    setActiveVideoId(null);
    setNotificationsOpen(false);
    setMoreCategoriesOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const [lastReelEvent, setLastReelEvent] = useState<ReelUpdateEvent | null>(null);
  const handleReelEvent = useCallback((evt: ReelUpdateEvent) => {
    setLastReelEvent(evt);
  }, []);

  const mergeSharedCatalogItems = useCallback((incoming: VideoItem[], deletedIds?: string[]) => {
    const deleteSet = new Set(deletedIds ?? []);
    const cleanIncoming = incoming.filter((item) => !deleteSet.has(item.id) && !isYoutubeLegacyItem(item));
    if (cleanIncoming.length === 0 && deleteSet.size === 0) return;
    setVideos((prev) => {
      const cleanedPrev = deleteSet.size > 0 ? prev.filter((v) => !deleteSet.has(v.id)) : prev;
      const incomingMap = new Map<string, VideoItem>();
      for (const item of cleanIncoming) {
        incomingMap.set(item.id, item);
      }
      const updated = cleanedPrev.map((v) => incomingMap.get(v.id) ?? v);
      const existingIds = new Set(updated.map((v) => v.id));
      const brandNew = cleanIncoming.filter((item) => !existingIds.has(item.id));
      return [...brandNew, ...updated];
    });
  }, []);

  const syncSharedFromServer = useCallback(async () => {
    try {
      const headers: Record<string, string> = {};
      if (sharedCatalogEtagRef.current) {
        headers['If-None-Match'] = sharedCatalogEtagRef.current;
      }
      type SharedCatalogPayload = {
        items?: VideoItem[];
        deletedIds?: string[];
        catalogRevision?: number;
        appRelease?: AppReleaseInfo;
        adConfig?: AdConfig;
        domainConfig?: DomainConfig;
      };
      let data: SharedCatalogPayload | null = null;
      try {
        const res = await fetch(apiUrl('/api/catalog/shared'), {
          cache: 'no-cache',
          headers,
          signal: AbortSignal.timeout(12000),
        });
        if (res.status === 304) return;
        if (res.ok) {
          const nextEtag = res.headers.get('etag');
          if (nextEtag) sharedCatalogEtagRef.current = nextEtag;
          data = (await res.json()) as SharedCatalogPayload;
        }
      } catch {
        data = null;
      }
      // Zero-update APK fallback: if cloud backend is unreachable/404, pull live catalog snapshot from ota-dist
      if (data === null) {
        const ghRes = await fetch(`${GITHUB_LIVE_CATALOG_URL}?_t=${Date.now()}`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(10000),
        });
        if (!ghRes.ok) return;
        data = (await ghRes.json()) as SharedCatalogPayload;
      }
      if (!data) return;
      if (Array.isArray(data.items) || Array.isArray(data.deletedIds)) {
        mergeSharedCatalogItems(data.items ?? [], data.deletedIds);
      }
      if (typeof data.catalogRevision === 'number' && data.catalogRevision > 0) {
        const revisionBumped = syncCatalogRevisionCache(data.catalogRevision);
        if (
          (seenCatalogRevisionRef.current > 0 &&
            data.catalogRevision > seenCatalogRevisionRef.current) ||
          revisionBumped
        ) {
          setLiveSyncNotice('New movies & channels synced automatically!');
          window.setTimeout(() => setLiveSyncNotice(null), 4500);
        }
        seenCatalogRevisionRef.current = Math.max(
          seenCatalogRevisionRef.current,
          data.catalogRevision
        );
      }
      if (data.appRelease && typeof data.appRelease.buildNumber === 'number') {
        setLatestRelease(sanitizeAppReleaseInfo(data.appRelease));
      }
      if (data.adConfig) {
        setAdConfig(normalizeIncomingAdConfig(data.adConfig));
      }
      if (data.domainConfig) {
        setDomainConfig(data.domainConfig);
        if (data.domainConfig.customAppDomain) {
          setSharedCustomDomain(data.domainConfig.customAppDomain);
          setSavedBackendOrigin(data.domainConfig.customAppDomain);
        }
      }
    } catch {
      // Ignore offline/network timeout during background sync
    }
  }, [mergeSharedCatalogItems, normalizeIncomingAdConfig]);

  const handleSystemSyncEvent = useCallback(
    (evt: SystemSyncEvent) => {
      if (evt.type === 'init_sync') {
        if (evt.appRelease) setLatestRelease(sanitizeAppReleaseInfo(evt.appRelease));
        if (evt.adConfig) setAdConfig(normalizeIncomingAdConfig(evt.adConfig));
        if (evt.domainConfig) {
          setDomainConfig(evt.domainConfig);
          if (evt.domainConfig.customAppDomain) {
            setSharedCustomDomain(evt.domainConfig.customAppDomain);
            setSavedBackendOrigin(evt.domainConfig.customAppDomain);
          }
        }
        void syncSharedFromServer();
      } else if (evt.type === 'catalog_upsert') {
        seenCatalogRevisionRef.current = Math.max(
          seenCatalogRevisionRef.current,
          evt.catalogRevision
        );
        const alreadyKnown = actionStateRef.current.videos.some((v) => v.id === evt.item.id);
        const isCurrentlyOpen = actionStateRef.current.activeVideoId === evt.item.id;
        mergeSharedCatalogItems([evt.item]);
        if (!alreadyKnown && !isCurrentlyOpen) {
          setLiveSyncNotice(`New stream live: ${sanitizeDisplayTitle(evt.item.title)}`);
          window.setTimeout(() => setLiveSyncNotice(null), 5000);
        }
      } else if (evt.type === 'catalog_bulk') {
        seenCatalogRevisionRef.current = Math.max(
          seenCatalogRevisionRef.current,
          evt.catalogRevision
        );
        mergeSharedCatalogItems(evt.items);
        if (evt.items.length > 0) {
          setLiveSyncNotice(`${evt.items.length} new streams added live!`);
          window.setTimeout(() => setLiveSyncNotice(null), 5000);
        }
      } else if (evt.type === 'catalog_delete') {
        seenCatalogRevisionRef.current = Math.max(
          seenCatalogRevisionRef.current,
          evt.catalogRevision
        );
        mergeSharedCatalogItems([], [evt.id]);
      } else if (evt.type === 'app_update') {
        const cleanRelease = sanitizeAppReleaseInfo(evt.release);
        setLatestRelease(cleanRelease);
        if (cleanRelease.buildNumber > getInstalledBuildNumber()) {
          setUpdateBannerDismissed(false);
        }
      } else if (evt.type === 'ads_update') {
        setAdConfig(normalizeIncomingAdConfig(evt.adConfig));
      } else if (evt.type === 'domain_update') {
        setDomainConfig(evt.domainConfig);
        setSharedCustomDomain(evt.domainConfig.customAppDomain || '');
        if (evt.domainConfig.customAppDomain) {
          setSavedBackendOrigin(evt.domainConfig.customAppDomain);
        }
      }
    },
    [mergeSharedCatalogItems, normalizeIncomingAdConfig, syncSharedFromServer]
  );

  const social = useSocialNetwork(handleReelEvent, handleSystemSyncEvent);

  useEffect(() => {
    const win = window as unknown as { __openframeOnSwUpdateAvailable?: () => void };
    win.__openframeOnSwUpdateAvailable = () => {
      setSwUpdateReady(true);
      setUpdateBannerDismissed(false);
    };
    return () => {
      delete win.__openframeOnSwUpdateAvailable;
    };
  }, []);

  const checkLatestReleaseNow = useCallback(async () => {
    const pickBestRelease = async () => {
      let serverRelease: AppReleaseInfo | null = null;
      let githubRelease: AppReleaseInfo | null = null;

      await resolveActiveCloudOrigin().catch(() => {});

      const [serverResult, githubResult] = await Promise.allSettled([
        fetch(apiUrl(`/api/app-update?_t=${Date.now()}`), {
          cache: 'no-store',
          signal: AbortSignal.timeout(4500),
        }).then(async (res) => {
          if (!res.ok) return null;
          return (await res.json()) as {
            release?: AppReleaseInfo;
            catalogRevision?: number;
            domainConfig?: DomainConfig;
          };
        }),
        fetch(`${GITHUB_OTA_FALLBACK_MANIFEST}?_t=${Date.now()}`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(4500),
        }).then(async (res) => {
          if (!res.ok) return null;
          return (await res.json()) as Partial<AppReleaseInfo> & {
            zipUrl?: string;
            publishedAt?: string;
          };
        }),
      ]);

      if (serverResult.status === 'fulfilled' && serverResult.value) {
        const data = serverResult.value;
        const serverBuild =
          data.release && typeof data.release.buildNumber === 'number'
            ? data.release.buildNumber
            : 0;
        if (data.release && typeof data.release.buildNumber === 'number') {
          serverRelease = sanitizeAppReleaseInfo({
            ...data.release,
            forceUpdate: true,
          });
        }
        if (
          typeof data.catalogRevision === 'number' &&
          data.catalogRevision > seenCatalogRevisionRef.current
        ) {
          void syncSharedFromServer();
        }
        if (data.domainConfig && serverBuild >= getInstalledBuildNumber()) {
          setDomainConfig(data.domainConfig);
          if (data.domainConfig.customAppDomain) {
            setSharedCustomDomain(data.domainConfig.customAppDomain);
            setSavedBackendOrigin(data.domainConfig.customAppDomain);
          }
        }
      }

      if (githubResult.status === 'fulfilled' && githubResult.value) {
        const m = githubResult.value as Partial<AppReleaseInfo> & {
          apiOrigin?: string;
          commitSha?: string;
          zipUrl?: string;
          publishedAt?: string;
        };
        if (typeof m.apiOrigin === 'string' && /^https:\/\//i.test(m.apiOrigin.trim())) {
          setSavedBackendOrigin(m.apiOrigin.trim());
        }
        if (typeof m.buildNumber === 'number' && typeof m.version === 'string') {
          githubRelease = sanitizeAppReleaseInfo({
            buildNumber: m.buildNumber,
            version: m.version,
            title:
              typeof m.title === 'string' && m.title
                ? m.title
                : `CinePulse v${m.version} Update`,
            notes: typeof m.notes === 'string' ? m.notes : 'New CinePulse update available.',
            otaManifestUrl: GITHUB_OTA_FALLBACK_MANIFEST,
            apkUrl: typeof m.apkUrl === 'string' ? m.apkUrl : undefined,
            distHash:
              typeof m.distHash === 'string'
                ? m.distHash
                : typeof m.commitSha === 'string'
                ? m.commitSha
                : undefined,
            updatedAt: Date.now(),
            forceUpdate: true,
          });
        }
      }

      const bestRelease =
        serverRelease && githubRelease
          ? githubRelease.buildNumber > serverRelease.buildNumber
            ? githubRelease
            : serverRelease
          : serverRelease || githubRelease;

      if (bestRelease) {
        setLatestRelease(bestRelease);
        const installedBuild = getInstalledBuildNumber();
        const isNewerBuild = bestRelease.buildNumber > installedBuild;
        const isNewerHash = Boolean(
          bestRelease.distHash && bestRelease.distHash !== getAppliedDistHash()
        );
        if (isNewerBuild || isNewerHash) {
          setUpdateBannerDismissed(false);
        }
        // Zero-touch automatic background OTA update inside native APK when online
        if (
          hasNativeOtaEngine() &&
          (isNewerBuild || isNewerHash) &&
          typeof navigator !== 'undefined' &&
          navigator.onLine !== false
        ) {
          const attemptKey = `cinepulse_auto_ota_${bestRelease.buildNumber}_${bestRelease.distHash || ''}`;
          try {
            if (!sessionStorage.getItem(attemptKey)) {
              sessionStorage.setItem(attemptKey, '1');
              void triggerNativeOtaUpdate(bestRelease, (pct, status) => {
                setOtaProgressPct(pct);
                setOtaStatusText(status);
              }).then((res) => {
                // Keep popup locked until native APK actually restarts into the new buildNumber.
                if (res.ok) {
                  setOtaProgressPct(100);
                  setOtaStatusText('Update downloaded — restarting app...');
                } else {
                  setOtaErrorText(
                    res.message || 'Update could not finish. Please check internet and tap Update Now.'
                  );
                }
              });
            }
          } catch {
            // Ignore sessionStorage restrictions
          }
        }
      }
    };

    try {
      await pickBestRelease();
    } catch {
      // Ignore transient offline errors
    }
  }, [syncSharedFromServer]);

  useEffect(() => {
    void checkLatestReleaseNow();
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void checkLatestReleaseNow();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    window.addEventListener('online', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    const interval = window.setInterval(() => {
      void checkLatestReleaseNow();
    }, 15_000);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      window.removeEventListener('online', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      window.clearInterval(interval);
    };
  }, [checkLatestReleaseNow]);

  const handleApplyAppUpdate = useCallback(async () => {
    if (otaUpdating) return;
    setOtaErrorText(null);
    setOtaUpdating(true);
    setOtaProgressPct(10);
    setOtaStatusText('Preparing update...');

    if (latestRelease && hasNativeOtaEngine()) {
      const res = await triggerNativeOtaUpdate(latestRelease, (pct, status) => {
        setOtaProgressPct(pct);
        setOtaStatusText(status);
      });
      if (res.ok) {
        // Keep the update popup visible until the reloaded APK reports the new buildNumber.
        setOtaProgressPct(100);
        setOtaStatusText('Installing update — restarting CinePulse...');
        setOtaUpdating(false);
        return;
      }
      setOtaUpdating(false);
      setOtaErrorText(res.message || 'Update download failed. Please check internet and tap Update Again.');
      return;
    }

    // Offline guard: keep hard lock active until internet returns
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setOtaUpdating(false);
      setOtaErrorText('No internet connection. Please connect to internet to finish the mandatory update.');
      return;
    }

    try {
      setOtaProgressPct(35);
      setOtaStatusText('Syncing latest CinePulse bundle...');
      await syncSharedFromServer();
      setOtaProgressPct(75);
      setOtaStatusText('Installing update and restarting...');
      setSwUpdateReady(false);
      await applyAppUpdateReload();
      // Only mark applied after reload actually triggers cleanly
      if (latestRelease) {
        setSeenAppBuild(latestRelease.buildNumber);
        setSeenBuildNumber(latestRelease.buildNumber);
        if (latestRelease.distHash) setAppliedDistHash(latestRelease.distHash);
      }
      setOtaUpdating(false);
    } catch {
      setOtaUpdating(false);
      setOtaErrorText('Update could not complete. Please check your internet and tap Retry.');
    }
  }, [otaUpdating, latestRelease, syncSharedFromServer]);

  const effectiveInstalledOrAppliedBuild = hasNativeOtaEngine()
    ? getInstalledBuildNumber()
    : Math.max(getInstalledBuildNumber(), seenBuildNumber);
  const currentAppliedHash = hasNativeOtaEngine() ? '' : getAppliedDistHash();
  const isDistHashChanged = Boolean(
    !hasNativeOtaEngine() &&
      latestRelease?.distHash &&
      currentAppliedHash &&
      latestRelease.distHash !== currentAppliedHash
  );
  const isMandatoryUpdateActive = Boolean(
    swUpdateReady ||
      isDistHashChanged ||
      (latestRelease &&
        (latestRelease.buildNumber > effectiveInstalledOrAppliedBuild ||
          Boolean(hasNativeOtaEngine() && latestRelease.buildNumber > getInstalledBuildNumber())))
  );

  // Block Escape key and keep update modal locked until update genuinely completes
  useEffect(() => {
    if (!isMandatoryUpdateActive) return;
    const blockEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', blockEscape, true);
    return () => window.removeEventListener('keydown', blockEscape, true);
  }, [isMandatoryUpdateActive]);

  const isUserBusyInMedia = Boolean(
    activeVideoId ||
      partyTargetVideo ||
      dubTargetVideo ||
      addModalOpen ||
      social.callState.status !== 'idle'
  );

  // Fast Mandatory In-App OTA Update across ALL apps (Android APK, PWA, & Web)
  useEffect(() => {
    if (otaUpdating) return;
    if (!isMandatoryUpdateActive) return;

    const targetBuild = latestRelease?.buildNumber ?? effectiveInstalledOrAppliedBuild;
    const targetHash = latestRelease?.distHash ?? '';
    const now = Date.now();

    if (hasNativeOtaEngine()) {
      if (!latestRelease || latestRelease.buildNumber <= getInstalledBuildNumber()) return;
      if (
        autoOtaAttemptedBuildRef.current >= latestRelease.buildNumber &&
        now - lastOtaAttemptTimeRef.current < 15_000
      ) {
        return;
      }
      autoOtaAttemptedBuildRef.current = latestRelease.buildNumber;
      lastOtaAttemptTimeRef.current = now;
      const timer = window.setTimeout(() => {
        void handleApplyAppUpdate();
      }, 250);
      return () => window.clearTimeout(timer);
    }

    if (
      !swUpdateReady &&
      autoOtaAttemptedBuildRef.current >= targetBuild &&
      (!targetHash || autoOtaAttemptedHashRef.current === targetHash)
    ) {
      return;
    }

    autoOtaAttemptedBuildRef.current = targetBuild;
    if (targetHash) autoOtaAttemptedHashRef.current = targetHash;
    lastOtaAttemptTimeRef.current = now;

    const timer = window.setTimeout(() => {
      void handleApplyAppUpdate();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [
    isMandatoryUpdateActive,
    latestRelease,
    effectiveInstalledOrAppliedBuild,
    swUpdateReady,
    otaUpdating,
    isUserBusyInMedia,
    handleApplyAppUpdate,
  ]);

  useEffect(() => {
    const lockDesktopViewport = () => {
      setSavedDesktopMode(true);
      applyViewportMode({ desktopMode: true, isFullDisplay: playerFullDisplay });
    };
    lockDesktopViewport();
    document.addEventListener('fullscreenchange', lockDesktopViewport);
    window.addEventListener('orientationchange', lockDesktopViewport);
    window.addEventListener('resize', lockDesktopViewport);
    return () => {
      document.removeEventListener('fullscreenchange', lockDesktopViewport);
      window.removeEventListener('orientationchange', lockDesktopViewport);
      window.removeEventListener('resize', lockDesktopViewport);
    };
  }, [desktopMode, playerFullDisplay, activeVideoId]);

  useEffect(() => {
    const win = window as unknown as {
      __openframeOnSystemPipChanged?: (active: boolean) => void;
    };
    win.__openframeOnSystemPipChanged = (active: boolean) => {
      setSystemPipActive(Boolean(active));
    };
    return () => {
      delete win.__openframeOnSystemPipChanged;
    };
  }, []);

  useEffect(() => {
    if (initialConnectParams.userId) {
      if (initialConnectParams.name) {
        social.registerKnownPeer(initialConnectParams.userId, initialConnectParams.name);
      }
      if (!activePartyCode) {
        social.clearUnreadFor(initialConnectParams.userId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    performanceEngine.installBrowserObservers();
    performanceEngine.markFirstContent();
  }, []);

  const lastHandledDeepLinkRef = useRef<{ url: string; at: number }>({ url: '', at: 0 });

  const handleOpenAppInvite = useCallback(
    (parsed: {
      partyCode?: string;
      movieId?: string;
      movieTitle?: string;
      connectUserId?: string;
      connectName?: string;
    }) => {
      if (parsed.partyCode) {
        if (parsed.movieId) {
          const match = videos.find((v) => v.id === parsed.movieId);
          if (match) setPartyTargetVideo(match);
        }
        setActivePartyCode(parsed.partyCode);
        setActiveVideoId(null);
        setActiveTab('party');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      if (parsed.movieId) {
        setActiveVideoId(parsed.movieId);
        setActiveTab('browse');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      if (parsed.connectUserId) {
        if (parsed.connectName) {
          social.registerKnownPeer(parsed.connectUserId, parsed.connectName);
        }
        social.clearUnreadFor(parsed.connectUserId);
        setActiveTab('social');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [social, videos]
  );

  useEffect(() => {
    const dispatchDeepLinkUrl = (rawUrl: string | null) => {
      if (!rawUrl || typeof rawUrl !== 'string') return;
      const clean = rawUrl.trim();
      if (!clean) return;
      const now = Date.now();
      if (
        lastHandledDeepLinkRef.current.url === clean &&
        now - lastHandledDeepLinkRef.current.at < 2500
      ) {
        return;
      }
      lastHandledDeepLinkRef.current = { url: clean, at: now };
      const parsed = parseAppInviteLink(clean);
      if (parsed && (parsed.partyCode || parsed.movieId || parsed.connectUserId)) {
        handleOpenAppInvite(parsed);
      }
    };

    const win = window as Window & { __openframeDeepLink?: (url: string) => void };
    win.__openframeDeepLink = (url: string) => dispatchDeepLinkUrl(url);

    // Cold-start native Android App Link / cinepulse:// intent check
    const pending = consumePendingNativeDeepLink();
    if (pending) dispatchDeepLinkUrl(pending);

    return () => {
      if (win.__openframeDeepLink) {
        delete win.__openframeDeepLink;
      }
    };
  }, [handleOpenAppInvite]);

  useEffect(() => {
    if (activeTab !== 'party') {
      try {
        const url = new URL(window.location.href);
        if (url.searchParams.has('party') || url.searchParams.has('connect')) {
          url.searchParams.delete('party');
          url.searchParams.delete('connect');
          url.searchParams.delete('name');
          window.history.replaceState(window.history.state ?? {}, '', url.toString());
        }
      } catch {
        // Ignore URL cleanup errors
      }
    }
  }, [activeTab]);

  const explorerSectionRef = useRef<HTMLElement | null>(null);

  const canStepBack =
    playerFullDisplay ||
    addModalOpen ||
    feedModalOpen ||
    activeVideoId !== null ||
    activeTab !== 'browse' ||
    categoryFilter !== 'All' ||
    searchQuery.trim().length > 0;

  const handleStepBack = useCallback((): boolean => {
    const win = window as unknown as {
      __openframeExitFullDisplay?: () => void;
      __openframeCloseReelsSheet?: () => boolean;
    };

    // Hard lock: never allow Android hardware Back / swipe Back to dismiss mandatory update popup
    if (isMandatoryUpdateActiveRef.current) {
      return true;
    }

    if (playerFullDisplay || win.__openframeExitFullDisplay) {
      win.__openframeExitFullDisplay?.();
      setPlayerFullDisplay(false);
      return true;
    }
    if (activeTab === 'reels' && win.__openframeCloseReelsSheet?.()) {
      return true;
    }
    if (addModalOpen) {
      setAddModalOpen(false);
      return true;
    }
    if (feedModalOpen) {
      setFeedModalOpen(false);
      return true;
    }
    if (activeVideoId !== null) {
      const stateSnap = actionStateRef.current;
      const vid =
        stateSnap.partyCatalog.find((v) => v.id === activeVideoId) ??
        stateSnap.videos.find((v) => v.id === activeVideoId);
      setPlayerFullDisplay(false);
      setActiveVideoId(null);
      setActiveSeekSec(undefined);
      setActiveServerId(undefined);
      if (vid) {
        const tick =
          activePlaybackRef.current?.videoId === vid.id ? activePlaybackRef.current : null;
        setMiniPlayer({
          video: vid,
          serverId: tick?.serverId,
          seekSec: tick && tick.timeSec > 1 ? tick.timeSec : undefined,
        });
      }
      return true;
    }
    if (activeTab === 'social' && social.activeChatPartnerId) {
      social.setActiveChatPartnerId(null);
      return true;
    }
    if (activeTab === 'library' && librarySubTab !== 'watchlist') {
      setLibrarySubTab('watchlist');
      return true;
    }
    if (activeTab !== 'browse') {
      setActiveTab('browse');
      return true;
    }
    if (searchQuery.trim().length > 0) {
      setSearchQuery('');
      return true;
    }
    if (categoryFilter !== 'All') {
      setCategoryFilter('All');
      return true;
    }
    return false;
  }, [
    playerFullDisplay,
    activeTab,
    addModalOpen,
    feedModalOpen,
    activeVideoId,
    social,
    librarySubTab,
    searchQuery,
    categoryFilter,
  ]);

  const isMandatoryUpdateActiveRef = useRef(isMandatoryUpdateActive);
  const stepBackRef = useRef(handleStepBack);
  const canStepBackRef = useRef(canStepBack);
  useEffect(() => {
    isMandatoryUpdateActiveRef.current = isMandatoryUpdateActive;
    stepBackRef.current = handleStepBack;
    canStepBackRef.current = canStepBack || isMandatoryUpdateActive;
  }, [handleStepBack, canStepBack, isMandatoryUpdateActive]);

  useEffect(() => {
    const win = window as unknown as { __openframeHandleBack?: () => boolean };
    win.__openframeHandleBack = () => {
      if (isMandatoryUpdateActiveRef.current) return true;
      return stepBackRef.current();
    };
    return () => {
      delete win.__openframeHandleBack;
    };
  }, []);

  // Hard-lock media, body scroll, keys, context menu, browser history Back, and Android backbutton during mandatory update
  useEffect(() => {
    if (!isMandatoryUpdateActive) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.history.pushState({ ofUpdateLock: true }, '');

    const pauseAllMedia = () => {
      document.querySelectorAll('video, audio').forEach((el) => {
        try {
          const media = el as HTMLMediaElement;
          media.muted = true;
          media.pause();
        } catch {
          // Ignore individual media element restrictions
        }
      });
    };
    pauseAllMedia();

    const blockKeys = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'BrowserBack') {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const blockBack = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const blockContext = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', blockKeys, true);
    window.addEventListener('contextmenu', blockContext, true);
    document.addEventListener('backbutton', blockBack, true);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', blockKeys, true);
      window.removeEventListener('contextmenu', blockContext, true);
      document.removeEventListener('backbutton', blockBack, true);
    };
  }, [isMandatoryUpdateActive]);

  // Self-heal transient OTA download failures automatically while keeping the mandatory lock active
  useEffect(() => {
    if (!isMandatoryUpdateActive || !otaErrorText || otaUpdating) return;
    const onOnlineRetry = () => {
      void handleApplyAppUpdate();
    };
    window.addEventListener('online', onOnlineRetry);
    const retryTimer = window.setInterval(() => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      void handleApplyAppUpdate();
    }, 12_000);
    return () => {
      window.removeEventListener('online', onOnlineRetry);
      window.clearInterval(retryTimer);
    };
  }, [isMandatoryUpdateActive, otaErrorText, otaUpdating, handleApplyAppUpdate]);

  useEffect(() => {
    if (canStepBack || isMandatoryUpdateActive) {
      const state = window.history.state as { ofGuard?: boolean; ofUpdateLock?: boolean } | null;
      if (!state?.ofGuard && !state?.ofUpdateLock) {
        window.history.pushState({ ofGuard: true }, '');
      }
    }
  }, [canStepBack, isMandatoryUpdateActive]);

  useEffect(() => {
    const onPopState = () => {
      if (isMandatoryUpdateActiveRef.current) {
        window.history.pushState({ ofUpdateLock: true }, '');
        return;
      }
      const handled = stepBackRef.current();
      if (handled && canStepBackRef.current) {
        window.history.pushState({ ofGuard: true }, '');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Data Saver (Slow-Net) mode
  const [dataSaverMode, setDataSaverMode] = useState<DataSaverMode>(getSavedDataSaverMode);
  const [effectiveDataSaver, setEffectiveDataSaver] = useState<boolean>(() =>
    isEffectiveDataSaver(getSavedDataSaverMode())
  );

  useEffect(() => {
    setSavedDataSaverMode(dataSaverMode);
    setEffectiveDataSaver(isEffectiveDataSaver(dataSaverMode));

    const conn = (
      navigator as unknown as {
        connection?: {
          addEventListener?: (t: string, cb: () => void) => void;
          removeEventListener?: (t: string, cb: () => void) => void;
        };
      }
    ).connection;
    const handleConnChange = () => {
      setEffectiveDataSaver(isEffectiveDataSaver(dataSaverMode));
    };
    conn?.addEventListener?.('change', handleConnChange);
    return () => conn?.removeEventListener?.('change', handleConnChange);
  }, [dataSaverMode]);

  const cycleDataSaverMode = () => {
    setDataSaverMode((prev) => (prev === 'auto' ? 'on' : prev === 'on' ? 'off' : 'auto'));
  };

  const [explorerMode, setExplorerMode] = useState<ExplorerMode>('cricket');

  // Live Cricket & All-Country Sports TV state
  const [cricketCountryFilter, setCricketCountryFilter] = useState<string>('ALL');
  const [cricketSection, setCricketSection] = useState<CricketSection>('cricket_live');
  const [cricketSearch, setCricketSearch] = useState('');
  const [cricketStreams, setCricketStreams] = useState<VideoItem[]>(() =>
    (readApiCache<VideoItem[]>('live3:cricket_live:') ?? []).filter(
      (v) =>
        !v.id.startsWith('yt-') &&
        !(v.servers ?? []).some((s) =>
          /youtube(?:-nocookie)?\.com|youtu\.be/i.test(`${s.embedUrl || ''} ${s.sourceUrl || ''}`)
        )
    )
  );
  const [liveSportsStreams, setLiveSportsStreams] = useState<VideoItem[]>(() => {
    const cached = (readApiCache<VideoItem[]>('live:allrounder_sports:v2') ?? []).filter(
      (v) =>
        !v.id.startsWith('yt-') &&
        !v.id.startsWith('sport-fb-') &&
        !(v.servers ?? []).some((s) =>
          /youtube(?:-nocookie)?\.com|youtu\.be/i.test(`${s.embedUrl || ''} ${s.sourceUrl || ''}`)
        )
    );
    return cached.length > 0 ? cached : BUNDLED_LIVE_SPORTS_ITEMS;
  });
  const [cricketPage, setCricketPage] = useState(1);
  const [cricketHasMore, setCricketHasMore] = useState(true);
  const [cricketLoading, setCricketLoading] = useState(false);
  const [cricketError, setCricketError] = useState<string | null>(null);
  const [cricketLiveCenter, setCricketLiveCenter] = useState<{
    matches: LiveCricketMatchCard[];
    ticker: string[];
    updatedAt?: number;
  } | null>(() => readApiCache('cricket-center-v1'));
  const [cricketCenterLoading, setCricketCenterLoading] = useState(false);
  const [selectedCricketMatch, setSelectedCricketMatch] = useState<LiveCricketMatchCard | null>(null);
  const [cricketMatchDetail, setCricketMatchDetail] = useState<CricketMatchDetailPayload | null>(null);
  const [cricketMatchDetailLoading, setCricketMatchDetailLoading] = useState(false);
  const [liveWatchLoadingId, setLiveWatchLoadingId] = useState<string | null>(null);

  // Live 24x7 News state
  const [newsSection, setNewsSection] = useState<NewsSection>('news_hindi');
  const [newsSearch, setNewsSearch] = useState('');
  const [newsStreams, setNewsStreams] = useState<VideoItem[]>(
    () =>
      readApiCache<VideoItem[]>('live3:news_hindi:') ??
      STARTER_CATALOG.filter((v) => v.category === 'Live News')
  );
  const [newsPage, setNewsPage] = useState(1);
  const [newsHasMore, setNewsHasMore] = useState(true);
  const [newsLoading, setNewsLoading] = useState(false);
  const [newsError, setNewsError] = useState<string | null>(null);

  // Live TV Shows & Full Episodes Hub (Bigg Boss Direct HLS, Kapil Comedy Live, CID, Taarak Mehta)
  const [tvShowCat, setTvShowCat] = useState<TvShowCat>('all');
  const [tvShowSearch, setTvShowSearch] = useState('');
  const [tvShowStreams, setTvShowStreams] = useState<VideoItem[]>(
    () =>
      readApiCache<VideoItem[]>('tv-shows-v7:all:') ??
      STARTER_CATALOG.filter((v) => v.category === 'TV Shows')
  );
  const [tvShowPage, setTvShowPage] = useState(1);
  const [tvShowHasMore, setTvShowHasMore] = useState(true);
  const [tvShowLoading, setTvShowLoading] = useState(false);
  const [tvShowError, setTvShowError] = useState<string | null>(null);

  // Study & Live Classes Hub (Live 24x7 Classes, UPSC/SSC, JEE/NEET, Coding & AI, Boards, English)
  const [studyCat, setStudyCat] = useState<StudyCat>('all');
  const [studySearch, setStudySearch] = useState('');
  const [studyStreams, setStudyStreams] = useState<VideoItem[]>(
    () =>
      readApiCache<VideoItem[]>('study-v2:all:') ??
      STARTER_CATALOG.filter((v) => v.category === 'Study & Live')
  );
  const [studyPage, setStudyPage] = useState(1);
  const [studyHasMore, setStudyHasMore] = useState(true);
  const [studyLoading, setStudyLoading] = useState(false);
  const [studyError, setStudyError] = useState<string | null>(null);

  // World Live TV Hub (100% Zero-Iframe Direct HLS Channels: India & Global Movies, Music, Sports, News)
  const [worldTvCat, setWorldTvCat] = useState<WorldTvCat>('all');
  const [worldTvSearch, setWorldTvSearch] = useState('');
  const [worldTvStreams, setWorldTvStreams] = useState<VideoItem[]>(
    () => readApiCache<VideoItem[]>('world-tv-v1:all:') ?? []
  );
  const [worldTvPage, setWorldTvPage] = useState(1);
  const [worldTvHasMore, setWorldTvHasMore] = useState(true);
  const [worldTvLoading, setWorldTvLoading] = useState(false);
  const [worldTvError, setWorldTvError] = useState<string | null>(null);

  // 5,000+ (5K) Strict Newest-First Trending Movies Pool
  const [trending5kItems, setTrending5kItems] = useState<VideoItem[]>(() => {
    const cached = readApiCache<VideoItem[]>('trending-5k-v5:p1') ?? [];
    return cached.length > 0 ? cached : BUNDLED_TRENDING_5K_ITEMS;
  });
  const [trending5kPage, setTrending5kPage] = useState(1);
  const [trending5kTotalCount, setTrending5kTotalCount] = useState(5000);
  const [trending5kStrictCount, setTrending5kStrictCount] = useState(0);
  const [trending5kHasMore, setTrending5kHasMore] = useState(true);
  const [trending5kLoading, setTrending5kLoading] = useState(false);

  // Multi-Source 5,000+ / A–Z Cinema State + Netflix/Hotstar Hub & 2016-2027 Year Filter
  const [ottHubFilter, setOttHubFilter] = useState<OttHubFilter>('all');
  const [focusedExplorerView, setFocusedExplorerView] = useState<'none' | 'cricket_only' | 'trending_only'>('none');
  const [showCricketTvDrawer, setShowCricketTvDrawer] = useState(false);
  const [frameXArrowItems, setFrameXArrowItems] = useState<VideoItem[]>(() => {
    const cached = readApiCache<VideoItem[]>('fxaw-catalog-v4') ?? [];
    return cached.length > 0 ? cached : BUNDLED_FRAMEX_ITEMS;
  });
  const [hindiDubMovies, setHindiDubMovies] = useState<VideoItem[]>(() => {
    const cached = readApiCache<VideoItem[]>('hindidub-fast-v4') ?? [];
    const bundledHindi = BUNDLED_CINEMA_MOVIES.filter(
      (v) =>
        !/v\d+cam/i.test(v.title) &&
        (v.category === 'Hindi Dub' || /\bhindi\s*dub|dubbed|dual\s*audio/i.test(`${v.title} ${v.description}`))
    ).slice(0, 60);
    return deduplicateCinemaItems([...cached, ...BUNDLED_HINDI_DUB_ITEMS, ...bundledHindi]);
  });
  const [trendingMovieGenre, setTrendingMovieGenre] = useState<'all' | '2026_2027' | 'south' | 'bollywood' | 'hollywood'>('all');
  const [movieYear, setMovieYear] = useState<string>('ALL');
  const [movieCategory, setMovieCategory] = useState<MovieCat>('all');
  const [movieLetter, setMovieLetter] = useState<string>('ALL');
  const [movieSource, setMovieSource] = useState<MovieSourceFilter>('all');
  const [movieTotalCount, setMovieTotalCount] = useState<number>(500000);
  const [movieSearch, setMovieSearch] = useState('');
  const [liveMovies, setLiveMovies] = useState<VideoItem[]>(() =>
    deduplicateCinemaItems([
      ...(readApiCache<VideoItem[]>('movies-multi-v7:all:all:ALL:ALL:') ?? []),
      ...BUNDLED_CINEMA_MOVIES,
      ...BUNDLED_MASS_CATALOG.filter((v) => !isYoutubeLegacyItem(v)),
      ...STARTER_CATALOG.filter(
        (v) =>
          !isYoutubeLegacyItem(v) &&
          (v.category === 'Hindi Dub' ||
            v.category === 'Sci-Fi' ||
            v.category === 'Series' ||
            v.category === 'Classic')
      ),
    ])
  );
  const [moviePage, setMoviePage] = useState(1);
  const [movieHasMore, setMovieHasMore] = useState(true);
  const [movieLoading, setMovieLoading] = useState(false);
  const [movieError, setMovieError] = useState<string | null>(null);

  // Hindi & Bhojpuri Songs state
  const [songCategory, setSongCategory] = useState<SongCat>('all');
  const [songSearch, setSongSearch] = useState('');
  const [liveSongs, setLiveSongs] = useState<VideoItem[]>(
    () =>
      readApiCache<VideoItem[]>('music-songs-v3:all:') ??
      STARTER_CATALOG.filter((v) => !isYoutubeLegacyItem(v) && (v.category === 'Hindi Songs' || v.category === 'Bhojpuri Songs'))
  );
  const [songPage, setSongPage] = useState(1);
  const [songHasMore, setSongHasMore] = useState(true);
  const [songLoading, setSongLoading] = useState(false);
  const [songError, setSongError] = useState<string | null>(null);

  // Extra Free Movies Hub state
  const [dmCategory, setDmCategory] = useState<FreeMovieCat>('hindi');
  const [dmSearch, setDmSearch] = useState('');
  const [dmMovies, setDmMovies] = useState<VideoItem[]>(
    () =>
      readApiCache<VideoItem[]>('dm-movies-v2:hindi:') ??
      STARTER_CATALOG.filter((v) => v.id.startsWith('dm-') || (!v.id.startsWith('yt-') && v.category === 'Hindi Dub')).slice(0, 48)
  );
  const [dmPage, setDmPage] = useState(1);
  const [dmHasMore, setDmHasMore] = useState(true);
  const [dmLoading, setDmLoading] = useState(false);
  const [dmError, setDmError] = useState<string | null>(null);

  // OpenTube / PeerTube Federated Platform state (Ad-Free Iframe + Direct HLS/MP4)
  const [peertubeCat, setPeertubeCat] = useState<PeerTubeCat>('all');
  const [peertubeSearch, setPeertubeSearch] = useState('');
  const [peertubeVideos, setPeertubeVideos] = useState<VideoItem[]>(() => {
    const raw =
      readApiCache<VideoItem[]>('pt-videos-v2:all:') ??
      STARTER_CATALOG.filter((v) => v.id.startsWith('pt-') || v.servers.some((s) => s.kind === 'video'));
    const seen = new Set<string>();
    return raw.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  });
  const [peertubePage, setPeertubePage] = useState(1);
  const [peertubeHasMore, setPeertubeHasMore] = useState(true);
  const [peertubeLoading, setPeertubeLoading] = useState(false);
  const [peertubeError, setPeertubeError] = useState<string | null>(null);

  // Open Cinema Archive (1L+ Movies & Hindi Classics) state
  const [iaCollection, setIaCollection] = useState<ArchiveCollection>('all');
  const [iaLetter, setIaLetter] = useState<string>('ALL');
  const [iaSearch, setIaSearch] = useState('');
  const [iaMovies, setIaMovies] = useState<VideoItem[]>(() =>
    (readApiCache<VideoItem[]>('ia-movies-v3:hindi:ALL:') ??
      readApiCache<VideoItem[]>('ia-movies-v2:hindi:') ??
      STARTER_CATALOG.filter((v) => v.id.startsWith('ia-') || v.category === 'Classic')
    ).filter((v) => isHindiCinemaVideo(v))
  );
  const [iaPage, setIaPage] = useState(1);
  const [iaNumFound, setIaNumFound] = useState(100000);
  const [iaHasMore, setIaHasMore] = useState(true);
  const [iaLoading, setIaLoading] = useState(false);
  const [iaError, setIaError] = useState<string | null>(null);

  // Curated OTT Multi-Genre Shelves + Live Online Search State
  const [ottShelves, setOttShelves] = useState<OttShelvesPayload>(() => {
    const cached = readApiCache<OttShelvesPayload>('ott-shelves:v24');
    const pick = (key: keyof typeof BUNDLED_OTT_SHELVES) => {
      const c = Array.isArray(cached?.[key])
        ? cached![key]!.filter((v) => !v.id.startsWith('yt-') && isHindiCinemaVideo(v))
        : [];
      const b = BUNDLED_OTT_SHELVES[key] ?? [];
      return c.length > 0 ? deduplicateCinemaItems([...c, ...b]) : b;
    };
    const cachedTrending = Array.isArray(cached?.trendingLatest)
      ? cached!.trendingLatest!.filter((v) => !v.id.startsWith('yt-') && isStrictNewTrendingMovie(v))
      : [];
    const cachedThirdParty = Array.isArray(cached?.thirdPartyWorld)
      ? cached!.thirdPartyWorld!.filter((v) => !v.id.startsWith('yt-'))
      : [];
    return {
      trendingLatest:
        cachedTrending.length > 0
          ? deduplicateCinemaItems([...cachedTrending, ...BUNDLED_OTT_TRENDING_ITEMS])
          : BUNDLED_OTT_TRENDING_ITEMS,
      hdhubLatest: pick('hdhubLatest'),
      vegaLatest: pick('vegaLatest'),
      filmyFlyLatest: pick('filmyFlyLatest'),
      redflixLatest: Array.isArray(cached?.redflixLatest) ? cached!.redflixLatest!.filter((v) => !v.id.startsWith('yt-')) : [],
      net27Latest: Array.isArray(cached?.net27Latest) ? cached!.net27Latest!.filter((v) => !v.id.startsWith('yt-')) : [],
      hdCinema: pick('hdCinema'),
      thirdPartyWorld: cachedThirdParty,
      hotstarMix: pick('hotstarMix'),
      netflixOriginals: pick('netflixOriginals'),
      actionHits: pick('actionHits'),
      comedyRomance: pick('comedyRomance'),
      horrorMystery: pick('horrorMystery'),
      cricketLiveTv: pick('cricketLiveTv'),
      southHindi: pick('southHindi'),
      bollywoodHits: pick('bollywoodHits'),
      worldLiveTv: pick('worldLiveTv'),
      studyLive: pick('studyLive'),
      webSeries: pick('webSeries'),
      tvShows: pick('tvShows'),
      crimeThriller: pick('crimeThriller'),
      hollywoodSciFi: pick('hollywoodSciFi'),
      animeFamily: pick('animeFamily'),
      bhojpuriMovies: pick('bhojpuriMovies'),
    };
  });
  const [onlineSearchResults, setOnlineSearchResults] = useState<VideoItem[]>([]);
  const [onlineSearchLoading, setOnlineSearchLoading] = useState(false);

  const mergeUniqueItems = (prev: VideoItem[], incoming: VideoItem[]) => {
    return deduplicateCinemaItems([...prev, ...incoming]);
  };

  const loadLiveSports = async () => {
    try {
      const res = await fetch(apiUrl('/api/sports/live?cat=all'), {
        signal: AbortSignal.timeout(5500),
      });
      if (res.ok) {
        const data = (await res.json()) as { items?: VideoItem[] };
        const items = (Array.isArray(data.items) ? data.items : []).filter(
          (v) =>
            !v.id.startsWith('yt-') &&
            !(v.servers ?? []).some((s) =>
              /youtube(?:-nocookie)?\.com|youtu\.be/i.test(`${s.embedUrl || ''} ${s.sourceUrl || ''}`)
            )
        );
        if (items.length > 0) {
          const ordered = sortCricketIndiaFirst(items);
          setLiveSportsStreams(ordered);
          writeApiCache('live:allrounder_sports:v2', ordered.slice(0, 60));
          return;
        }
      }
    } catch {
      // Backend unavailable or cold-starting — fall through to direct AllrounderLive JSON
    }
    try {
      const fallbackLive = sortCricketIndiaFirst(await fetchClientAllrounderLiveCricketFallback());
      if (fallbackLive.length > 0) {
        setLiveSportsStreams(fallbackLive);
        writeApiCache('live:allrounder_sports:', fallbackLive.slice(0, 60));
      }
    } catch {
      // Built-in 6-country live cricket shelf stays visible regardless
    }
  };

  const loadCricketMatchCenter = async () => {
    setCricketCenterLoading(true);
    try {
      const res = await fetch(apiUrl('/api/cricket/live-center'), {
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        matches?: LiveCricketMatchCard[];
        ticker?: string[];
        updatedAt?: number;
      };
      if (Array.isArray(data.matches)) {
        const nextPayload = {
          matches: data.matches,
          ticker: Array.isArray(data.ticker) ? data.ticker : [],
          updatedAt: data.updatedAt ?? Date.now(),
        };
        setCricketLiveCenter(nextPayload);
        writeApiCache('cricket-center-v1', nextPayload);
      }
    } catch {
      // Retain cached live cricket matches cleanly when offline
    } finally {
      setCricketCenterLoading(false);
    }
  };

  const loadCricketMatchDetail = async (match: LiveCricketMatchCard) => {
    if (selectedCricketMatch?.id === match.id) {
      setSelectedCricketMatch(null);
      setCricketMatchDetail(null);
      return;
    }
    setSelectedCricketMatch(match);
    setCricketMatchDetail(null);
    setCricketMatchDetailLoading(true);
    try {
      const res = await fetch(
        apiUrl(
          `/api/cricket/match?leagueId=${encodeURIComponent(match.leagueId)}&eventId=${encodeURIComponent(match.id)}`
        ),
        { signal: AbortSignal.timeout(8000) }
      );
      if (res.ok) {
        const data = (await res.json()) as CricketMatchDetailPayload;
        setCricketMatchDetail(data);
      }
    } catch {
      // Keep card open cleanly if detail fails
    } finally {
      setCricketMatchDetailLoading(false);
    }
  };

  const handleWatchLiveCricketMatch = async (match: LiveCricketMatchCard) => {
    if (liveWatchLoadingId) return;
    setLiveWatchLoadingId(match.id);
    try {
      const q = encodeURIComponent(match.shortName || match.name);
      const name = encodeURIComponent(match.name);
      const isIpl = match.isIpl ? '1' : '0';
      const res = await fetch(
        apiUrl(`/api/cricket/watch-match?q=${q}&name=${name}&isIpl=${isIpl}`),
        { signal: AbortSignal.timeout(12000) }
      );
      if (res.ok) {
        const data = (await res.json()) as { item?: VideoItem };
        if (data.item) {
          const liveItem = data.item;
          setVideos((prev) => (prev.some((x) => x.id === liveItem.id) ? prev : [liveItem, ...prev]));
          setCricketStreams((prev) => mergeUniqueItems([liveItem], prev));
          setActiveVideoId(liveItem.id);
          return;
        }
      }
      setCricketSection('cricket_live');
      setCricketSearch(match.shortName);
      void loadLiveHub('cricket_live', match.shortName, 1, false);
    } catch {
      setCricketSection('cricket_live');
      setCricketSearch(match.shortName);
      void loadLiveHub('cricket_live', match.shortName, 1, false);
    } finally {
      setLiveWatchLoadingId(null);
    }
  };

  const loadLiveHub = async (
    section: CricketSection | NewsSection,
    queryText: string,
    page = 1,
    append = false
  ) => {
    const isNews = section.startsWith('news_');
    const cacheKey = `live3:${section}:${queryText.trim().toLowerCase()}`;
    if (page === 1 && !append) {
      const cached = readApiCache<VideoItem[]>(cacheKey);
      if (cached && cached.length > 0) {
        if (isNews) setNewsStreams(cached);
        else setCricketStreams(cached);
      }
    }

    if (isNews) {
      setNewsLoading(true);
      setNewsError(null);
    } else {
      setCricketLoading(true);
      setCricketError(null);
    }

    let fetched: VideoItem[] = [];
    let hasMore = page < 8;

    try {
      const params = new URLSearchParams();
      params.set('section', section);
      params.set('page', String(page));
      if (queryText.trim()) params.set('q', queryText.trim());
      const isStrictLiveCricket = !isNews && section !== 'cricket_news';
      const [hubRes, sportsRes] = await Promise.all([
        isStrictLiveCricket
          ? Promise.resolve(null)
          : fetch(apiUrl(`/api/live-hub?${params.toString()}`), {
              signal: AbortSignal.timeout(9500),
            }),
        !isNews && page === 1
          ? fetch(apiUrl(`/api/sports/live?cat=${isStrictLiveCricket ? 'cricket' : 'all'}`), {
              signal: AbortSignal.timeout(7000),
            }).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (hubRes && hubRes.ok) {
        const data = (await hubRes.json()) as { items?: VideoItem[]; hasMore?: boolean };
        fetched = Array.isArray(data.items) ? data.items : [];
        if (typeof data.hasMore === 'boolean') hasMore = data.hasMore;
      }
      if (sportsRes && sportsRes.ok) {
        const sData = (await sportsRes.json()) as { items?: VideoItem[] };
        const qNorm = queryText.trim().toLowerCase();
        const liveSports = (Array.isArray(sData.items) ? sData.items : []).filter(
          (v) =>
            !v.id.startsWith('yt-') &&
            !(v.servers ?? []).some((s) =>
              /youtube(?:-nocookie)?\.com|youtu\.be/i.test(`${s.embedUrl || ''} ${s.sourceUrl || ''}`)
            ) &&
            (!qNorm || `${v.title} ${v.channel} ${v.description}`.toLowerCase().includes(qNorm))
        );
        if (liveSports.length > 0) {
          fetched = isStrictLiveCricket ? liveSports : mergeUniqueItems(liveSports, fetched);
          if (isStrictLiveCricket) hasMore = false;
        }
      }
    } catch {
      // Fall through cleanly to CORS client fallback
    }

    if (fetched.length === 0) {
      const fallbackQuery = queryText.trim()
        ? `${queryText.trim()} ${isNews ? 'hindi news live' : 'cricket highlights live'}`
        : section === 'news_hindi'
        ? 'hindi news breaking india'
        : section === 'news_world'
        ? 'world breaking news report'
        : section === 'news_business'
        ? 'stock market business news india'
        : section === 'cricket_news'
        ? 'india cricket news today'
        : 'india cricket match highlights t20';
      fetched = await fetchResilientCatalogFallback({
        query: fallbackQuery,
        category: isNews
          ? 'Live News'
          : section === 'cricket_news'
          ? 'Cricket News'
          : 'Live Cricket',
        minSeconds: 60,
        page,
        starterFilter: (v) =>
          isNews
            ? v.category === 'Live News'
            : v.category === 'Live Cricket' || v.category === 'Cricket News',
      });
      hasMore = fetched.length > 0 && page < 8;
    }

    if (fetched.length > 0) {
      if (isNews) {
        setNewsStreams((prev) => {
          const next = mergeUniqueItems(append ? prev : [], fetched);
          writeApiCache(cacheKey, next.slice(0, 48));
          return next;
        });
        setNewsPage(page);
        setNewsHasMore(hasMore);
      } else {
        setCricketStreams((prev) => {
          const next = mergeUniqueItems(append ? prev : [], fetched);
          writeApiCache(cacheKey, next.slice(0, 48));
          return next;
        });
        setCricketPage(page);
        setCricketHasMore(hasMore);
      }
    } else if (!append) {
      const starterBackup = STARTER_CATALOG.filter((v) =>
        isNews
          ? v.category === 'Live News'
          : v.category === 'Live Cricket' || v.category === 'Cricket News'
      );
      if (isNews) {
        setNewsStreams((prev) => (prev.length > 0 ? prev : starterBackup));
        if (starterBackup.length === 0) {
          setNewsError('Check internet connection and tap Find to refresh live news.');
        }
      } else {
        setCricketStreams((prev) => (prev.length > 0 ? prev : starterBackup));
        if (starterBackup.length === 0) {
          setCricketError('Check internet connection and tap Find to refresh cricket feeds.');
        }
      }
    }

    if (isNews) setNewsLoading(false);
    else setCricketLoading(false);
  };

  const loadTvShows = async (
    cat: TvShowCat,
    queryText: string,
    page = 1,
    append = false
  ) => {
    const cacheKey = `tv-shows-v7:${cat}:${queryText.trim().toLowerCase()}`;
    if (page === 1 && !append) {
      const cached = readApiCache<VideoItem[]>(cacheKey);
      if (cached && cached.length > 0) setTvShowStreams(cached);
    }
    setTvShowLoading(true);
    setTvShowError(null);

    let fetched: VideoItem[] = [];
    let hasMore = page < 12;

    try {
      const params = new URLSearchParams();
      params.set('cat', cat);
      params.set('page', String(page));
      if (queryText.trim()) params.set('q', queryText.trim());
      const res = await fetch(apiUrl(`/api/tv-shows?${params.toString()}`), {
        signal: AbortSignal.timeout(12000),
      });
      if (res.ok) {
        const data = (await res.json()) as { items?: VideoItem[]; hasMore?: boolean };
        fetched = Array.isArray(data.items) ? data.items : [];
        if (typeof data.hasMore === 'boolean') hasMore = data.hasMore;
      }
    } catch {
      // Fall through cleanly to resilient fallback
    }

    if (fetched.length === 0) {
      const tvQueries: Record<TvShowCat, string> = {
        all: 'kapil sharma bigg boss cid full episode hindi',
        live: 'kapil sharma show comedy live 24x7',
        biggboss: 'bigg boss 18 full episode',
        kapil: 'the kapil sharma show full episode',
        cid: 'cid full episode hindi crime patrol',
        comedy: 'taarak mehta ka ooltah chashmah comedy episode',
        reality: 'khatron ke khiladi bigg boss full episode',
        serials: 'hindi tv serial full episode',
      };
      const qClean = queryText.trim().toLowerCase();
      fetched = await fetchResilientCatalogFallback({
        query: qClean ? `${queryText.trim()} hindi tv show full episode` : tvQueries[cat],
        category: 'TV Shows',
        minSeconds: 300,
        page,
        starterFilter: (v) => {
          if (v.category !== 'TV Shows') return false;
          const hay = `${v.title} ${v.description}`.toLowerCase();
          if (qClean) return hay.includes(qClean);
          if (cat === 'live') return v.duration === 'LIVE';
          if (cat === 'biggboss') return /bigg boss/i.test(hay) && v.servers.some((s) => s.kind === 'video');
          if (cat === 'kapil') return /kapil/i.test(hay);
          if (cat === 'cid') return /\bcid\b|crime patrol/i.test(hay);
          if (cat === 'comedy') return /comedy|kapil|taarak/i.test(hay);
          if (cat === 'reality') return /bigg boss|khatron|reality/i.test(hay) && v.servers.some((s) => s.kind === 'video');
          if (cat === 'serials') return /taarak|serial|episode/i.test(hay);
          return true;
        },
      });
      hasMore = fetched.length > 0 && page < 12;
    }

    if (cat === 'biggboss' || cat === 'reality') {
      fetched = fetched.filter(
        (v) =>
          v.servers.some((s) => s.kind === 'video') &&
          !v.id.startsWith('yt-tv-') &&
          !v.id.startsWith('yt-all-')
      );
    }

    if (fetched.length > 0) {
      setTvShowStreams((prev) => {
        const next = mergeUniqueItems(append ? prev : [], fetched);
        writeApiCache(cacheKey, next.slice(0, 60));
        return next;
      });
      setTvShowPage(page);
      setTvShowHasMore(hasMore);
    } else if (!append) {
      const starterBackup = STARTER_CATALOG.filter((v) => {
        if (v.category !== 'TV Shows') return false;
        if (cat === 'biggboss') return /bigg boss/i.test(v.title) && v.servers.some((s) => s.kind === 'video');
        return true;
      });
      setTvShowStreams((prev) => (prev.length > 0 ? prev : starterBackup));
      if (starterBackup.length === 0) {
        setTvShowError('Check connection and tap Find to refresh live TV shows.');
      }
    }
    setTvShowLoading(false);
  };

  const loadWorldTv = async (
    cat: WorldTvCat,
    queryText: string,
    page = 1,
    append = false
  ) => {
    const cacheKey = `world-tv-v1:${cat}:${queryText.trim().toLowerCase()}`;
    if (page === 1 && !append) {
      const cached = readApiCache<VideoItem[]>(cacheKey);
      if (cached && cached.length > 0) setWorldTvStreams(cached);
    }
    setWorldTvLoading(true);
    setWorldTvError(null);

    let fetched: VideoItem[] = [];
    let hasMore = page < 12;

    try {
      const params = new URLSearchParams();
      params.set('cat', cat);
      params.set('page', String(page));
      if (queryText.trim()) params.set('q', queryText.trim());
      const res = await fetch(apiUrl(`/api/world-tv?${params.toString()}`), {
        signal: AbortSignal.timeout(14000),
      });
      if (res.ok) {
        const data = (await res.json()) as { items?: VideoItem[]; hasMore?: boolean };
        fetched = Array.isArray(data.items) ? data.items : [];
        if (typeof data.hasMore === 'boolean') hasMore = data.hasMore;
      }
    } catch {
      // Handle offline cleanly below
    }

    if (fetched.length > 0) {
      setWorldTvStreams((prev) => {
        const next = mergeUniqueItems(append ? prev : [], fetched);
        writeApiCache(cacheKey, next.slice(0, 60));
        return next;
      });
      setWorldTvPage(page);
      setWorldTvHasMore(hasMore);
    } else if (!append && worldTvStreams.length === 0) {
      setWorldTvError('Live TV channels need an active internet connection — tap Find to retry.');
    }
    setWorldTvLoading(false);
  };

  const loadTrending5k = async (page = 1, append = false, queryText = '') => {
    setTrending5kLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', '60');
      params.set('strictOnly', '1');
      if (queryText.trim()) params.set('q', queryText.trim());
      const res = await fetch(apiUrl(`/api/movies/trending-5k?${params.toString()}`), {
        signal: AbortSignal.timeout(14000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          items?: VideoItem[];
          totalCount?: number;
          totalAllCount?: number;
          strictNewCount?: number;
          hasMore?: boolean;
        };
        const incoming = Array.isArray(data.items)
          ? data.items.filter((v) => !isYoutubeLegacyItem(v))
          : [];
        if (incoming.length > 0) {
          setTrending5kItems((prev) => {
            const next = mergeUniqueItems(append ? prev : [], incoming);
            if (page === 1 && !append && !queryText.trim()) {
              writeApiCache('trending-5k-v5:p1', next.slice(0, 90));
            }
            return next;
          });
        }
        setTrending5kPage(page);
        if (typeof data.hasMore === 'boolean') setTrending5kHasMore(data.hasMore);
        const reportedTotal =
          typeof data.totalAllCount === 'number' && data.totalAllCount > 0
            ? data.totalAllCount
            : data.totalCount;
        if (typeof reportedTotal === 'number' && reportedTotal > 0) {
          setTrending5kTotalCount(reportedTotal);
        }
        if (typeof data.strictNewCount === 'number') {
          setTrending5kStrictCount(data.strictNewCount);
        }
      }
    } catch {
      // Retain cached/bundled newest-first pool gracefully
    } finally {
      setTrending5kLoading(false);
    }
  };

  const loadHindiMovies = async (
    cat: MovieCat,
    queryText: string,
    page = 1,
    append = false,
    letter: string = movieLetter,
    source: MovieSourceFilter = movieSource,
    year: string = movieYear
  ) => {
    const cleanLetter = letter.toUpperCase();
    const cleanYear = year.trim() || 'ALL';
    const cacheKey = `movies-multi-v7:${source}:${cat}:${cleanLetter}:${cleanYear}:${queryText.trim().toLowerCase()}`;
    if (page === 1 && !append) {
      const cached = readApiCache<VideoItem[]>(cacheKey);
      if (cached && cached.length > 0) setLiveMovies(cached);
    }
    setMovieLoading(true);
    setMovieError(null);

    let fetched: VideoItem[] = [];
    let hasMore = page < 100;
    let totalAvailable = 0;

    if (source === 'hindidub') {
      try {
        const params = new URLSearchParams();
        params.set('page', String(page));
        params.set('limit', '48');
        if (queryText.trim()) params.set('q', queryText.trim());
        const hdRes = await fetch(apiUrl(`/api/movies/hindi-dub?${params.toString()}`), {
          signal: AbortSignal.timeout(7000),
        });
        if (hdRes.ok) {
          const hdData = (await hdRes.json()) as {
            items?: VideoItem[];
            hasMore?: boolean;
            totalAvailable?: number;
          };
          fetched = Array.isArray(hdData.items) ? hdData.items : [];
          hasMore = Boolean(hdData.hasMore);
          if (typeof hdData.totalAvailable === 'number' && hdData.totalAvailable > 0) {
            totalAvailable = hdData.totalAvailable;
          }
          if (page === 1 && !queryText.trim() && fetched.length > 0) {
            setHindiDubMovies(fetched);
            writeApiCache('hindidub-fast-v4', fetched);
          }
        }
      } catch {
        // Fall through to standard sources
      }
    }

    if (source === 'framextv' || source === 'arrowtv') {
      try {
        const params = new URLSearchParams();
        params.set('source', source);
        params.set('type', cat === 'webseries' ? 'tv' : cat === 'all' ? 'all' : 'movie');
        params.set('page', String(page));
        params.set('limit', '36');
        if (cleanYear !== 'ALL') params.set('year', cleanYear);
        if (queryText.trim()) params.set('q', queryText.trim());
        const fxRes = await fetch(apiUrl(`/api/movies/framex-arrow?${params.toString()}`), {
          signal: AbortSignal.timeout(8000),
        });
        if (fxRes.ok) {
          const fxData = (await fxRes.json()) as {
            items?: VideoItem[];
            hasMore?: boolean;
            totalAvailable?: number;
          };
          fetched = Array.isArray(fxData.items) ? fxData.items : [];
          hasMore = Boolean(fxData.hasMore);
          if (typeof fxData.totalAvailable === 'number' && fxData.totalAvailable > 0) {
            totalAvailable = fxData.totalAvailable;
          }
          if (page === 1 && !queryText.trim() && fetched.length > 0) {
            setFrameXArrowItems(fetched);
            writeApiCache('fxaw-catalog-v4', fetched);
          }
        }
      } catch {
        // Fall through to standard catalog sources
      }
    }

    if (source === 'hdplay') {
      const directFirst = await fetchDirectHdPlayFallback({
        q: queryText,
        cat,
        letter: cleanLetter,
        year: cleanYear,
        page,
      });
      if (directFirst.items.length > 0) {
        fetched = directFirst.items;
        hasMore = directFirst.hasMore;
      }
    }

    if (fetched.length === 0) {
      try {
      const params = new URLSearchParams();
      params.set('cat', cat);
      params.set('page', String(page));
      params.set('letter', cleanLetter);
      params.set('source', source);
      if (cleanYear !== 'ALL') params.set('year', cleanYear);
      if (queryText.trim()) params.set('q', queryText.trim());
      const res = await fetch(apiUrl(`/api/movies/catalog?${params.toString()}`), {
        signal: AbortSignal.timeout(6500),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          items?: VideoItem[];
          hasMore?: boolean;
          totalAvailable?: number;
        };
        fetched = Array.isArray(data.items)
          ? data.items.filter((v) => !isYoutubeLegacyItem(v) && isHindiCinemaVideo(v))
          : [];
        if (typeof data.hasMore === 'boolean') hasMore = data.hasMore;
        if (typeof data.totalAvailable === 'number' && data.totalAvailable > 0) {
          totalAvailable = data.totalAvailable;
        }
      }
      } catch {
        // Fall through cleanly to direct multi-source endpoints
      }
    }

    if (fetched.length === 0) {
      try {
        const encoded = encodeURIComponent(queryText.trim());
        const letterQs = `&letter=${encodeURIComponent(cleanLetter)}`;
        const yearQs = cleanYear !== 'ALL' ? `&year=${encodeURIComponent(cleanYear)}` : '';
        const [hpRes, hubRes, vgRes, ffRes, rfRes, n27Res, iaRes] = await Promise.allSettled([
          fetch(
            apiUrl(`/api/hdplay/catalog?cat=${encodeURIComponent(cat)}&page=${page}${letterQs}${yearQs}${encoded ? `&q=${encoded}` : ''}`),
            { signal: AbortSignal.timeout(5500) }
          ).then((r) => (r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] })),
          fetch(
            apiUrl(`/api/hdhub4u/catalog?cat=${encodeURIComponent(cat)}&page=${page}${letterQs}${yearQs}${encoded ? `&q=${encoded}` : ''}`),
            { signal: AbortSignal.timeout(5500) }
          ).then((r) => (r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] })),
          fetch(
            apiUrl(`/api/vegamovies/catalog?cat=${encodeURIComponent(cat)}&page=${page}${letterQs}${yearQs}${encoded ? `&q=${encoded}` : ''}`),
            { signal: AbortSignal.timeout(5500) }
          ).then((r) => (r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] })),
          Promise.resolve({ items: [] as VideoItem[] }),
          fetch(
            apiUrl(`/api/redflix/catalog?page=${page}${yearQs}${encoded ? `&q=${encoded}` : ''}`),
            { signal: AbortSignal.timeout(6500) }
          ).then((r) => (r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] })),
          fetch(
            apiUrl(`/api/net27/catalog?lang=hi&page=${page}${encoded ? `&q=${encoded}` : ''}`),
            { signal: AbortSignal.timeout(6500) }
          ).then((r) => (r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] })),
          fetch(
            apiUrl(
              `/api/archive/movies?collection=hindi&cat=${encodeURIComponent(cat)}&letter=${encodeURIComponent(cleanLetter)}&page=${page}&rows=36${
                encoded ? `&q=${encoded}` : ''
              }`
            ),
            { signal: AbortSignal.timeout(5500) }
          ).then((r) =>
            r.ok ? (r.json() as Promise<{ items?: VideoItem[]; numFound?: number }>) : { items: [] }
          ),
        ]);
        const hpItems = hpRes.status === 'fulfilled' && Array.isArray(hpRes.value.items) ? hpRes.value.items : [];
        const hubItems = hubRes.status === 'fulfilled' && Array.isArray(hubRes.value.items) ? hubRes.value.items : [];
        const vgItems = vgRes.status === 'fulfilled' && Array.isArray(vgRes.value.items) ? vgRes.value.items : [];
        const ffItems = ffRes.status === 'fulfilled' && Array.isArray(ffRes.value.items) ? ffRes.value.items : [];
        const rfItems = rfRes.status === 'fulfilled' && Array.isArray(rfRes.value.items) ? rfRes.value.items : [];
        const n27Items = n27Res.status === 'fulfilled' && Array.isArray(n27Res.value.items) ? n27Res.value.items : [];
        const iaItems = iaRes.status === 'fulfilled' && Array.isArray(iaRes.value.items) ? iaRes.value.items : [];
        if (iaRes.status === 'fulfilled' && typeof iaRes.value.numFound === 'number') {
          totalAvailable = iaRes.value.numFound;
        }
        const pool =
          source === 'hdplay'
            ? hpItems
            : source === 'hdhub4u'
            ? hubItems
            : source === 'vegamovies'
            ? vgItems
            : source === 'filmyfly'
            ? []
            : source === 'redflix'
            ? rfItems
            : source === 'net27'
            ? n27Items
            : source === 'cinema'
            ? [...hpItems, ...hubItems, ...vgItems, ...ffItems, ...rfItems, ...n27Items]
            : source === 'archive'
            ? iaItems
            : [...hpItems, ...hubItems, ...vgItems, ...ffItems, ...rfItems, ...n27Items, ...iaItems];
        fetched = deduplicateCinemaItems(pool).filter((v) => isHindiCinemaVideo(v));
        hasMore = fetched.length > 0 && page < 2500;
      } catch {
        // Proceed to bundled + starter cinema fallback
      }
    }

    let usedDirectFallback = false;
    if (fetched.length === 0) {
      const directHp = await fetchDirectHdPlayFallback({
        q: queryText,
        cat,
        letter: cleanLetter,
        year: cleanYear,
        page,
      });
      const hindiDirectItems = directHp.items.filter((v) => isHindiCinemaVideo(v));
      if (hindiDirectItems.length > 0) {
        usedDirectFallback = true;
        fetched = hindiDirectItems;
        hasMore = directHp.hasMore;
      }
    }

    if (fetched.length > 0) {
      const isDefaultUnfilteredPage1 =
        page === 1 &&
        !append &&
        cat === 'all' &&
        source === 'all' &&
        cleanLetter === 'ALL' &&
        cleanYear === 'ALL' &&
        !queryText.trim();
      const mergedBatch =
        isDefaultUnfilteredPage1 || (usedDirectFallback && !append && !queryText.trim() && cat === 'all')
          ? mergeUniqueItems(fetched, [
              ...BUNDLED_CINEMA_MOVIES,
              ...BUNDLED_MASS_CATALOG.filter((v) => !isYoutubeLegacyItem(v)),
            ])
          : fetched;
      setLiveMovies((prev) => {
        const next = mergeUniqueItems(append ? prev : [], mergedBatch);
        writeApiCache(cacheKey, next.slice(0, 120));
        return next;
      });
      setMoviePage(page);
      setMovieHasMore(hasMore);
      if (totalAvailable > 0) setMovieTotalCount((prev) => Math.max(prev, totalAvailable));
    } else if (!append) {
      const qClean = queryText.trim().toLowerCase();
      const backupPool = deduplicateCinemaItems([
        ...BUNDLED_CINEMA_MOVIES,
        ...BUNDLED_MASS_CATALOG.filter((v) => !isYoutubeLegacyItem(v)),
        ...STARTER_CATALOG.filter((v) => !isYoutubeLegacyItem(v)),
      ]);
      const starterBackup = backupPool.filter((v) => {
        if (
          v.category !== 'Hindi Dub' &&
          v.category !== 'Series' &&
          v.category !== 'Sci-Fi' &&
          v.category !== 'Animation' &&
          v.category !== 'Classic'
        ) {
          return false;
        }
        const hay = `${v.title} ${v.description}`.toLowerCase();
        if (cleanLetter !== 'ALL') {
          const ch = v.title.replace(/^[^a-zA-Z0-9]+/, '').trim()[0]?.toUpperCase() ?? '';
          if (cleanLetter === '0-9' ? !/^[0-9]$/.test(ch) : ch !== cleanLetter) return false;
        }
        if (qClean) return hay.includes(qClean);
        if (cat === 'webseries') return v.category === 'Series';
        if (cat === 'hollywood') return v.category === 'Sci-Fi' || /hollywood|english/i.test(hay);
        if (cat === 'anime') return v.category === 'Animation';
        if (cat === 'south') return /south|telugu|tamil|kannada|malayalam|allu|prabhas|kgf|salaar|pushpa/i.test(hay);
        if (cat === 'bollywood') return /bollywood|hindi|pathaan|jawan|animal|kapoor/i.test(hay);
        if (cat === 'action') return /action|fight|war|commando|mission/i.test(hay);
        if (cat === 'thriller') return /thriller|crime|mystery|suspense/i.test(hay);
        if (cat === 'comedy') return /comedy|romance|love|family/i.test(hay);
        if (cat === 'horror') return /horror|ghost|bhoot|haunted/i.test(hay);
        if (cat === 'bhojpuri_movies') return /bhojpuri|khesari|pawan|nirahua/i.test(hay);
        return true;
      });
      setLiveMovies(starterBackup);
      setMovieHasMore(false);
    }
    setMovieLoading(false);
  };

  const loadSongs = async (cat: SongCat, queryText: string, page = 1, append = false) => {
    const cacheKey = `music-songs-v3:${cat}:${queryText.trim().toLowerCase()}`;
    if (page === 1 && !append) {
      const cached = readApiCache<VideoItem[]>(cacheKey);
      if (cached && cached.length > 0) setLiveSongs(cached);
    }
    setSongLoading(true);
    setSongError(null);

    let fetched: VideoItem[] = [];
    let hasMore = page < 15;

    try {
      const params = new URLSearchParams();
      params.set('cat', cat);
      params.set('page', String(page));
      if (queryText.trim()) params.set('q', queryText.trim());
      const res = await fetch(apiUrl(`/api/music/songs?${params.toString()}`), {
        signal: AbortSignal.timeout(9500),
      });
      if (res.ok) {
        const data = (await res.json()) as { items?: VideoItem[]; hasMore?: boolean };
        fetched = Array.isArray(data.items) ? data.items.filter((v) => !isYoutubeLegacyItem(v)) : [];
        if (typeof data.hasMore === 'boolean') hasMore = data.hasMore;
      }
    } catch {
      // Fall through cleanly to CORS client fallback
    }

    if (fetched.length === 0) {
      const songQueries: Record<SongCat, string> = {
        all: 'bollywood hindi bhojpuri video song',
        hindi: 'new hindi video song bollywood',
        bhojpuri: 'bhojpuri superhit video song',
        arijit: 'arijit singh hindi song',
        pawan: 'pawan singh bhojpuri song',
        khesari: 'khesari lal bhojpuri song',
        romantic: 'hindi romantic love song',
        dj: 'hindi bhojpuri dj party song',
      };
      const isBhoj = cat === 'bhojpuri' || cat === 'pawan' || cat === 'khesari';
      const sClean = queryText.trim().toLowerCase();
      fetched = await fetchResilientCatalogFallback({
        query: sClean ? `${queryText.trim()} song` : songQueries[cat],
        category: isBhoj ? 'Bhojpuri Songs' : 'Hindi Songs',
        minSeconds: 60,
        page,
        starterFilter: (v) => {
          const hay = `${v.title} ${v.description}`.toLowerCase();
          if (sClean) return hay.includes(sClean);
          if (cat === 'bhojpuri') return v.category === 'Bhojpuri Songs';
          if (cat === 'hindi') return v.category === 'Hindi Songs';
          if (cat === 'arijit') return /arijit/i.test(hay);
          if (cat === 'pawan') return /pawan/i.test(hay);
          if (cat === 'khesari') return /khesari/i.test(hay);
          if (cat === 'dj') return /dj|party|dance/i.test(hay);
          if (cat === 'romantic') return /romantic|love/i.test(hay);
          return v.category === 'Hindi Songs' || v.category === 'Bhojpuri Songs';
        },
      });
      hasMore = fetched.length > 0 && page < 15;
    }

    if (fetched.length > 0) {
      setLiveSongs((prev) => {
        const next = mergeUniqueItems(append ? prev : [], fetched);
        writeApiCache(cacheKey, next.slice(0, 60));
        return next;
      });
      setSongPage(page);
      setSongHasMore(hasMore);
    } else if (!append) {
      const starterBackup = STARTER_CATALOG.filter(
        (v) => v.category === 'Hindi Songs' || v.category === 'Bhojpuri Songs'
      );
      setLiveSongs((prev) => (prev.length > 0 ? prev : starterBackup));
    }
    setSongLoading(false);
  };

  const loadFreeMovies = async (
    cat: FreeMovieCat,
    queryText: string,
    page = 1,
    append = false
  ) => {
    const cacheKey = `dm-movies-v2:${cat}:${queryText.trim().toLowerCase()}`;
    if (page === 1 && !append) {
      const cached = readApiCache<VideoItem[]>(cacheKey);
      if (cached && cached.length > 0) setDmMovies(cached);
    }
    setDmLoading(true);
    setDmError(null);

    let fetched: VideoItem[] = [];
    let hasMore = page < 25;
    try {
      const params = new URLSearchParams();
      params.set('cat', cat);
      params.set('page', String(page));
      params.set('limit', effectiveDataSaver ? '12' : '24');
      if (queryText.trim()) params.set('q', queryText.trim());
      const res = await fetch(apiUrl(`/api/free-movies?${params.toString()}`), {
        signal: AbortSignal.timeout(9000),
      });
      if (res.ok) {
        const data = (await res.json()) as { items?: VideoItem[]; hasMore?: boolean };
        fetched = Array.isArray(data.items) ? data.items : [];
        if (typeof data.hasMore === 'boolean') hasMore = data.hasMore;
      }
    } catch {
      // Fallback to direct Dailymotion CORS API
    }

    if (fetched.length === 0) {
      const dmQ: Record<FreeMovieCat, string> = {
        hindi: 'full hindi movie',
        south: 'south indian hindi dubbed full movie',
        hollywood: 'hollywood hindi dubbed full movie',
        bollywood: 'bollywood classic full movie',
        songs: 'hindi video song bollywood',
        bhojpuri: 'bhojpuri song video',
      };
      const isSong = cat === 'songs' || cat === 'bhojpuri';
      fetched = await fetchClientDailymotionVideos(
        queryText.trim() || dmQ[cat] || dmQ.hindi,
        cat === 'bhojpuri' ? 'Bhojpuri Songs' : isSong ? 'Hindi Songs' : 'Hindi Dub',
        isSong ? 60 : 900,
        page,
        effectiveDataSaver ? 12 : 24
      );
      hasMore = fetched.length > 0 && page < 25;
    }

    if (fetched.length > 0) {
      setDmMovies((prev) => {
        const next = mergeUniqueItems(append ? prev : [], fetched);
        writeApiCache(cacheKey, next.slice(0, 60));
        return next;
      });
      setDmPage(page);
      setDmHasMore(hasMore);
    } else if (!append && dmMovies.length === 0) {
      setDmError('Tap Find to refresh free movies.');
    }
    setDmLoading(false);
  };

  const loadArchiveMovies = async (
    queryText: string,
    page = 1,
    append = false,
    collection: ArchiveCollection = iaCollection,
    letter: string = iaLetter
  ) => {
    const cleanLetter = letter.toUpperCase();
    const cacheKey = `ia-movies-v3:${collection}:${cleanLetter}:${queryText.trim().toLowerCase()}`;
    if (page === 1 && !append) {
      const cached = readApiCache<VideoItem[]>(cacheKey);
      if (cached && cached.length > 0) setIaMovies(cached);
    }
    setIaLoading(true);
    setIaError(null);

    let fetched: VideoItem[] = [];
    let numFound = 0;
    let hasMore = true;

    try {
      const params = new URLSearchParams();
      params.set('collection', collection);
      params.set('letter', cleanLetter);
      params.set('page', String(page));
      params.set('rows', effectiveDataSaver ? '20' : '48');
      if (queryText.trim()) params.set('q', queryText.trim());
      const res = await fetch(apiUrl(`/api/archive/movies?${params.toString()}`), {
        signal: AbortSignal.timeout(9500),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          items?: VideoItem[];
          numFound?: number;
          hasMore?: boolean;
        };
        fetched = Array.isArray(data.items) ? data.items : [];
        if (typeof data.numFound === 'number') numFound = data.numFound;
        if (typeof data.hasMore === 'boolean') hasMore = data.hasMore;
      }
    } catch {
      // Fallback to direct Archive.org CORS endpoint
    }

    if (fetched.length === 0) {
      const qWithLetter =
        cleanLetter !== 'ALL' && cleanLetter !== '0-9'
          ? `${queryText.trim()} ${cleanLetter}`.trim()
          : queryText;
      const direct = await fetchClientArchiveMovies(
        collection,
        qWithLetter,
        page,
        effectiveDataSaver ? 20 : 36
      );
      fetched = direct.items;
      numFound = direct.numFound;
      hasMore = direct.hasMore;
    }

    if (fetched.length > 0) {
      setIaMovies((prev) => {
        const next = mergeUniqueItems(append ? prev : [], fetched);
        writeApiCache(cacheKey, next.slice(0, 60));
        return next;
      });
      setIaPage(page);
      if (numFound > 0) {
        setIaNumFound(numFound);
        setMovieTotalCount((prev) => Math.max(prev, numFound));
      }
      setIaHasMore(hasMore);
    } else if (!append && iaMovies.length === 0) {
      setIaError('Unable to reach Cinema Archive right now — tap Search to retry.');
    }
    setIaLoading(false);
  };

  const loadPeerTubeVideos = async (
    cat: PeerTubeCat,
    queryText: string,
    page = 1,
    append = false
  ) => {
    const cacheKey = `pt-videos-v2:${cat}:${queryText.trim().toLowerCase()}`;
    if (page === 1 && !append) {
      const cached = readApiCache<VideoItem[]>(cacheKey);
      if (cached && cached.length > 0) setPeertubeVideos(mergeUniqueItems([], cached));
    }
    setPeertubeLoading(true);
    setPeertubeError(null);

    let fetched: VideoItem[] = [];
    let hasMore = page < 25;

    try {
      const params = new URLSearchParams();
      params.set('cat', cat);
      params.set('page', String(page));
      params.set('limit', effectiveDataSaver ? '12' : '24');
      if (queryText.trim()) params.set('q', queryText.trim());
      const res = await fetch(apiUrl(`/api/peertube/videos?${params.toString()}`), {
        signal: AbortSignal.timeout(9000),
      });
      if (res.ok) {
        const data = (await res.json()) as { items?: VideoItem[]; hasMore?: boolean };
        fetched = Array.isArray(data.items) ? data.items : [];
        if (typeof data.hasMore === 'boolean') hasMore = data.hasMore;
      }
    } catch {
      // Fallback to direct SepiaSearch CORS API
    }

    if (fetched.length === 0) {
      const ptQ: Record<PeerTubeCat, string> = {
        all: 'full movie film',
        hindi: 'hindi bollywood movie',
        action: 'action thriller full movie',
        scifi: 'sci-fi fantasy short film',
        animation: 'animation short film',
        documentary: 'documentary film',
      };
      fetched = await fetchClientPeerTubeVideos(
        queryText.trim() || ptQ[cat] || ptQ.all,
        cat === 'animation' ? 'Animation' : cat === 'scifi' ? 'Sci-Fi' : 'Hindi Dub',
        cat === 'animation' || cat === 'scifi' ? 120 : 1200,
        page,
        effectiveDataSaver ? 12 : 20
      );
      hasMore = fetched.length > 0 && page < 25;
    }

    if (fetched.length > 0) {
      setPeertubeVideos((prev) => {
        const next = mergeUniqueItems(append ? prev : [], fetched);
        writeApiCache(cacheKey, next.slice(0, 60));
        return next;
      });
      setPeertubePage(page);
      setPeertubeHasMore(hasMore);
    } else if (!append && peertubeVideos.length === 0) {
      setPeertubeError('Tap Search to refresh OpenTube catalog.');
    }
    setPeertubeLoading(false);
  };

  const loadStudyStreams = async (
    cat: StudyCat,
    queryText: string,
    page = 1,
    append = false
  ) => {
    const cacheKey = `study-v2:${cat}:${queryText.trim().toLowerCase()}`;
    if (page === 1 && !append) {
      const cached = readApiCache<VideoItem[]>(cacheKey);
      if (cached && cached.length > 0) setStudyStreams(cached);
    }
    setStudyLoading(true);
    setStudyError(null);

    let fetched: VideoItem[] = [];
    let hasMore = page < 15;

    try {
      const params = new URLSearchParams();
      params.set('cat', cat);
      params.set('page', String(page));
      if (queryText.trim()) params.set('q', queryText.trim());
      const res = await fetch(apiUrl(`/api/study?${params.toString()}`), {
        signal: AbortSignal.timeout(12000),
      });
      if (res.ok) {
        const data = (await res.json()) as { items?: VideoItem[]; hasMore?: boolean };
        fetched = Array.isArray(data.items) ? data.items : [];
        if (typeof data.hasMore === 'boolean') hasMore = data.hasMore;
      }
    } catch {
      // Fall through cleanly to starter & client fallback
    }

    if (fetched.length === 0) {
      const studyQueries: Record<StudyCat, string> = {
        all: 'upsc jee neet coding python study hindi class',
        live: 'live study class upsc current affairs ssc',
        upsc: 'upsc ias ssc current affairs hindi',
        jeeneet: 'jee neet physics chemistry biology lecture',
        coding: 'python coding programming tutorial',
        boards: 'class 10 12 ncert maths science hindi',
        english: 'spoken english grammar maths tricks',
      };
      const qClean = queryText.trim().toLowerCase();
      fetched = await fetchResilientCatalogFallback({
        query: qClean ? `${queryText.trim()} study class` : studyQueries[cat],
        category: 'Study & Live',
        minSeconds: 180,
        page,
        starterFilter: (v) => {
          if (v.category !== 'Study & Live') return false;
          const hay = `${v.title} ${v.description}`.toLowerCase();
          if (qClean) return hay.includes(qClean);
          if (cat === 'live') return v.duration === 'LIVE' || /live/i.test(hay);
          if (cat === 'upsc') return /upsc|ssc|current affairs|hindu|polity/i.test(hay);
          if (cat === 'jeeneet') return /jee|neet|physics|chemistry|mole/i.test(hay);
          if (cat === 'coding') return /python|coding|programming|developer|ai/i.test(hay);
          if (cat === 'boards') return /class\s*10|class\s*12|ncert|cbse|board/i.test(hay);
          if (cat === 'english') return /english|spoken|conversation|maths/i.test(hay);
          return true;
        },
      });
      hasMore = fetched.length > 0 && page < 15;
    }

    if (fetched.length > 0) {
      setStudyStreams((prev) => {
        const next = mergeUniqueItems(append ? prev : [], fetched);
        writeApiCache(cacheKey, next.slice(0, 60));
        return next;
      });
      setStudyPage(page);
      setStudyHasMore(hasMore);
    } else if (!append) {
      const starterBackup = STARTER_CATALOG.filter((v) => v.category === 'Study & Live');
      setStudyStreams((prev) => (prev.length > 0 ? prev : starterBackup));
      if (starterBackup.length === 0) {
        setStudyError('Check connection and tap Find to load Live Study classes.');
      }
    }
    setStudyLoading(false);
  };

  const loadOttShelves = async (): Promise<boolean> => {
    void fetch(apiUrl('/api/catalog/stats'), { signal: AbortSignal.timeout(10000) })
      .then((r) => (r.ok ? (r.json() as Promise<{ archiveCount?: number; totalIndexed?: number }>) : null))
      .then((stats) => {
        if (!stats) return;
        if (typeof stats.archiveCount === 'number' && stats.archiveCount > 0) {
          setIaNumFound(stats.archiveCount);
        }
        if (typeof stats.totalIndexed === 'number' && stats.totalIndexed > 0) {
          setMovieTotalCount(stats.totalIndexed);
        }
      })
      .catch(() => {});
    try {
      const res = await fetch(apiUrl('/api/ott-shelves'), { signal: AbortSignal.timeout(24000) });
      if (!res.ok) return false;
      const data = (await res.json()) as OttShelvesPayload;
      const onlyCinema = (items?: VideoItem[]) =>
        Array.isArray(items)
          ? items.filter((v) => !v.id.startsWith('yt-') && isHindiCinemaVideo(v))
          : [];
      const hasAnyItems = Object.values(data).some(
        (list) => Array.isArray(list) && list.length > 0
      );
      setOttShelves((prev) => {
        const payload: OttShelvesPayload = {
          trendingLatest: mergeUniqueItems(
            onlyCinema(data.trendingLatest).filter((v) => isStrictNewTrendingMovie(v)),
            onlyCinema(prev.trendingLatest).filter((v) => isStrictNewTrendingMovie(v))
          ),
          hdhubLatest: mergeUniqueItems(onlyCinema(data.hdhubLatest), onlyCinema(prev.hdhubLatest)),
          vegaLatest: mergeUniqueItems(onlyCinema(data.vegaLatest), onlyCinema(prev.vegaLatest)),
          filmyFlyLatest: mergeUniqueItems(onlyCinema(data.filmyFlyLatest), onlyCinema(prev.filmyFlyLatest)),
          redflixLatest: mergeUniqueItems(
            Array.isArray(data.redflixLatest) ? data.redflixLatest.filter((v) => !v.id.startsWith('yt-')) : [],
            prev.redflixLatest ?? []
          ),
          net27Latest: mergeUniqueItems(
            Array.isArray(data.net27Latest) ? data.net27Latest.filter((v) => !v.id.startsWith('yt-')) : [],
            prev.net27Latest ?? []
          ),
          hdCinema: mergeUniqueItems(onlyCinema(data.hdCinema), onlyCinema(prev.hdCinema)),
          thirdPartyWorld: mergeUniqueItems(
            Array.isArray(data.thirdPartyWorld) ? data.thirdPartyWorld : [],
            prev.thirdPartyWorld ?? []
          ),
          hotstarMix: mergeUniqueItems(onlyCinema(data.hotstarMix), onlyCinema(prev.hotstarMix)),
          netflixOriginals: mergeUniqueItems(
            onlyCinema(data.netflixOriginals),
            onlyCinema(prev.netflixOriginals)
          ),
          actionHits: mergeUniqueItems(onlyCinema(data.actionHits), onlyCinema(prev.actionHits)),
          comedyRomance: mergeUniqueItems(
            onlyCinema(data.comedyRomance),
            onlyCinema(prev.comedyRomance)
          ),
          horrorMystery: mergeUniqueItems(
            onlyCinema(data.horrorMystery),
            onlyCinema(prev.horrorMystery)
          ),
          cricketLiveTv: mergeUniqueItems(
            Array.isArray(data.cricketLiveTv) ? data.cricketLiveTv : [],
            prev.cricketLiveTv ?? []
          ),
          southHindi: mergeUniqueItems(onlyCinema(data.southHindi), onlyCinema(prev.southHindi)),
          bollywoodHits: mergeUniqueItems(onlyCinema(data.bollywoodHits), onlyCinema(prev.bollywoodHits)),
          worldLiveTv: mergeUniqueItems(
            Array.isArray(data.worldLiveTv) ? data.worldLiveTv : [],
            prev.worldLiveTv ?? []
          ),
          studyLive: mergeUniqueItems(
            Array.isArray(data.studyLive) ? data.studyLive : [],
            prev.studyLive ?? []
          ),
          webSeries: mergeUniqueItems(onlyCinema(data.webSeries), onlyCinema(prev.webSeries)),
          tvShows: mergeUniqueItems(
            Array.isArray(data.tvShows) ? data.tvShows : [],
            prev.tvShows ?? []
          ),
          crimeThriller: mergeUniqueItems(
            onlyCinema(data.crimeThriller),
            onlyCinema(prev.crimeThriller)
          ),
          hollywoodSciFi: mergeUniqueItems(
            onlyCinema(data.hollywoodSciFi),
            onlyCinema(prev.hollywoodSciFi)
          ),
          animeFamily: mergeUniqueItems(onlyCinema(data.animeFamily), onlyCinema(prev.animeFamily)),
          bhojpuriMovies: mergeUniqueItems(
            onlyCinema(data.bhojpuriMovies),
            onlyCinema(prev.bhojpuriMovies)
          ),
        };
        writeApiCache('ott-shelves:v24', payload);
        return payload;
      });
      return hasAnyItems;
    } catch {
      return false;
    }
  };

  const handleOnlineCatalogSearch = async (rawQuery: string) => {
    const clean = rawQuery.trim();
    if (clean.length < 2) return;
    setOnlineSearchLoading(true);
    try {
      // If user pasted an hdplay4u, IMDb ID (tt...), VegaMovies, or HDHub4u URL, resolve and play immediately!
      if (/hdplay4u\.[a-z.]{2,}|^tt\d{6,10}$|vegamovies\d*\.[a-z.]{2,}|hdhub4u\.[a-z.]{2,}/i.test(clean)) {
        const parsed = parseEmbedInput(clean);
        if (parsed.ok) {
          let resolvedTitle = 'Full HD Movie';
          let resolvedPoster: string | undefined;
          let resolvedDuration = 'Full Movie';
          let resolvedYear = '2026';
          let resolvedDesc = 'Full HD Cinema Multi-Audio Stream';
          let extraServers: VideoItem['servers'] = [];
          try {
            const metaRes = await fetch(
              apiUrl(`/api/stream/metadata?url=${encodeURIComponent(parsed.sourceUrl)}`),
              { signal: AbortSignal.timeout(7500) }
            );
            if (metaRes.ok) {
              const meta = (await metaRes.json()) as {
                title?: string;
                posterUrl?: string;
                duration?: string;
                year?: string;
                description?: string;
                directServers?: VideoItem['servers'];
              };
              if (meta.title) resolvedTitle = meta.title;
              if (meta.posterUrl) resolvedPoster = meta.posterUrl;
              if (meta.duration) resolvedDuration = meta.duration;
              if (meta.year) resolvedYear = meta.year;
              if (meta.description) resolvedDesc = meta.description;
              if (Array.isArray(meta.directServers)) extraServers = meta.directServers;
            }
          } catch {
            // Proceed cleanly with parsed embed URL
          }
          const slugMatch =
            clean.match(/tt\d{6,10}/i)?.[0]?.toLowerCase() ||
            clean.match(/\/(\d+)-/)?.[1] ||
            Date.now().toString(36);
          const directItem: VideoItem = {
            id: `direct-${slugMatch}`,
            title: resolvedTitle,
            year: resolvedYear,
            category:
              parsed.embedUrl.includes('/series/') || /season\s*\d+|all\s*episodes/i.test(resolvedTitle)
                ? 'Series'
                : 'Hindi Dub',
            duration: resolvedDuration,
            channel: 'HD Cinema · 1080p',
            servers:
              extraServers.length > 0
                ? extraServers
                : [
                    {
                      id: `srv-direct-${slugMatch}`,
                      label: `Server 1 · ${parsed.providerLabel}`,
                      embedUrl: parsed.embedUrl,
                      sourceUrl: parsed.sourceUrl,
                      sourceHost: parsed.sourceHost,
                      kind: parsed.kind,
                      quality: '1080p',
                    },
                  ],
            downloads: [],
            posterUrl: resolvedPoster,
            fallbackGradient: 'from-rose-950/60 via-zinc-900 to-zinc-950',
            description: resolvedDesc,
            addedAt: new Date().toISOString().slice(0, 10),
            published: true,
          };
          setOnlineSearchResults((prev) => mergeUniqueItems([directItem], prev).slice(0, 80));
          setVideos((prev) => (prev.some((x) => x.id === directItem.id) ? prev : [directItem, ...prev]));
          setActiveVideoId(directItem.id);
          return;
        }
      }

      const encoded = encodeURIComponent(clean);
      const [
        hdPlayRes,
        hubRes,
        vegaRes,
        filmyRes,
        redFlixRes,
        net27Res,
        mmRes,
        movieRes,
        studyRes,
        tvRes,
        worldTvRes,
        songRes,
        liveRes,
      ] = await Promise.allSettled([
        fetch(apiUrl(`/api/hdplay/catalog?q=${encoded}&page=1`), { signal: AbortSignal.timeout(5500) }).then((r) =>
          r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }
        ),
        fetch(apiUrl(`/api/hdhub4u/catalog?q=${encoded}&page=1`), { signal: AbortSignal.timeout(5500) }).then((r) =>
          r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }
        ),
        fetch(apiUrl(`/api/vegamovies/catalog?q=${encoded}&page=1`), { signal: AbortSignal.timeout(5500) }).then((r) =>
          r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }
        ),
        Promise.resolve({ items: [] as VideoItem[] }),
        fetch(apiUrl(`/api/redflix/catalog?q=${encoded}&page=1`), { signal: AbortSignal.timeout(5500) }).then((r) =>
          r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }
        ),
        fetch(apiUrl(`/api/net27/catalog?lang=hi&q=${encoded}&page=1`), { signal: AbortSignal.timeout(5500) }).then((r) =>
          r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }
        ),
        fetch(apiUrl(`/api/multimovies/catalog?q=${encoded}&page=1&limit=20`), { signal: AbortSignal.timeout(5500) }).then((r) =>
          r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }
        ),
        fetch(apiUrl(`/api/movies/catalog?q=${encoded}&page=1`), { signal: AbortSignal.timeout(6500) }).then((r) =>
          r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }
        ),
        fetch(apiUrl(`/api/study?q=${encoded}&page=1`), { signal: AbortSignal.timeout(5500) }).then((r) =>
          r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }
        ),
        fetch(apiUrl(`/api/tv-shows?q=${encoded}&page=1`), { signal: AbortSignal.timeout(5500) }).then((r) =>
          r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }
        ),
        fetch(apiUrl(`/api/world-tv?q=${encoded}&page=1`), { signal: AbortSignal.timeout(5500) }).then((r) =>
          r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }
        ),
        fetch(apiUrl(`/api/music/songs?q=${encoded}&page=1`), { signal: AbortSignal.timeout(5500) }).then((r) =>
          r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }
        ),
        fetch(apiUrl(`/api/live-hub?section=news_hindi&q=${encoded}&page=1`), { signal: AbortSignal.timeout(5500) }).then((r) =>
          r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }
        ),
      ]);
      const collected: VideoItem[] = [];
      for (const settled of [
        hdPlayRes,
        movieRes,
        hubRes,
        vegaRes,
        filmyRes,
        mmRes,
        redFlixRes,
        net27Res,
        songRes,
        liveRes,
        tvRes,
        studyRes,
        worldTvRes,
      ]) {
        if (settled.status === 'fulfilled' && Array.isArray(settled.value.items)) {
          collected.push(...settled.value.items.filter((v) => !isYoutubeLegacyItem(v)));
        }
      }
      if (collected.length === 0) {
        const directHpSearch = await fetchDirectHdPlayFallback({ q: clean, page: 1 });
        if (directHpSearch.items.length > 0) {
          collected.push(...directHpSearch.items);
        }
        const qLower = clean.toLowerCase();
        const localPool = deduplicateCinemaItems([...BUNDLED_CINEMA_MOVIES, ...STARTER_CATALOG]).filter(
          (v) => !isYoutubeLegacyItem(v)
        );
        collected.push(
          ...localPool.filter((v) =>
            `${v.title} ${v.category} ${v.imdbId ?? ''} ${v.description}`.toLowerCase().includes(qLower)
          ).slice(0, 48)
        );
      }
      setOnlineSearchResults((prev) => mergeUniqueItems(collected, prev).slice(0, 80));
    } finally {
      setOnlineSearchLoading(false);
    }
  };

  useEffect(() => {
    // Automatically sync all live movies, 5K Trending, JioHotstar/Netflix shelves into app on boot + every 5m
    let cancelled = false;
    let retryTimer: number | undefined;
    const loadFrameXArrowBoot = async () => {
      try {
        const res = await fetch(apiUrl('/api/movies/framex-arrow?type=all&page=1&limit=80'), {
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return;
        const data = (await res.json()) as { items?: VideoItem[] };
        if (Array.isArray(data.items) && data.items.length > 0 && !cancelled) {
          setFrameXArrowItems(data.items);
          writeApiCache('fxaw-catalog-v4', data.items);
        }
      } catch {
        // Ignore transient network error; cached items remain visible
      }
    };
    const loadHindiDubBoot = async () => {
      try {
        const res = await fetch(apiUrl('/api/movies/hindi-dub?page=1&limit=48'), {
          signal: AbortSignal.timeout(7000),
        });
        if (!res.ok) return;
        const data = (await res.json()) as { items?: VideoItem[] };
        if (Array.isArray(data.items) && data.items.length > 0 && !cancelled) {
          setHindiDubMovies((prev) => deduplicateCinemaItems([...data.items!, ...prev]).slice(0, 120));
          writeApiCache('hindidub-fast-v4', data.items);
        }
      } catch {
        // Keep cached Hindi Dub items visible
      }
    };
    // Resolve healthy backend origin before initial catalog fetches inside native APK
    // so stale servers lacking /api/health (e.g. old Dec 18 builds) are bypassed immediately.
    const startBootFetches = async () => {
      await resolveActiveCloudOrigin();
      if (cancelled) return;
      void loadHindiDubBoot();
      void loadLiveSports();
      const ok = await loadOttShelves();
      if (!ok && !cancelled) {
        retryTimer = window.setTimeout(() => {
          void loadOttShelves();
        }, 2000);
      }
    };
    const ottTimer = window.setTimeout(() => {
      void startBootFetches();
    }, 0);
    const secondaryBootTimer = window.setTimeout(async () => {
      await resolveActiveCloudOrigin();
      if (cancelled) return;
      void syncSharedFromServer();
      void loadTrending5k(1, false);
      void loadFrameXArrowBoot();
    }, 250);
    const sportsIntervalId = window.setInterval(() => {
      void loadLiveSports();
    }, 2 * 60 * 1000);
    const p1Timer = window.setTimeout(() => {
      if (!cancelled) {
        void loadHindiMovies('all', '', 1, false, 'ALL', 'all', 'ALL');
      }
    }, 350);
    const p2Timer = window.setTimeout(() => {
      if (!cancelled && !actionStateRef.current.activeVideoId) {
        void loadHindiMovies('all', '', 2, true, 'ALL', 'all', 'ALL');
      }
    }, 3200);
    const autoSyncId = window.setInterval(() => {
      void syncSharedFromServer();
      void loadOttShelves();
      void loadTrending5k(1, false);
      void loadHindiDubBoot();
      void loadFrameXArrowBoot();
    }, 150 * 1000);
    return () => {
      cancelled = true;
      window.clearTimeout(ottTimer);
      window.clearTimeout(secondaryBootTimer);
      window.clearTimeout(p1Timer);
      window.clearTimeout(p2Timer);
      if (retryTimer) window.clearTimeout(retryTimer);
      window.clearInterval(autoSyncId);
      window.clearInterval(sportsIntervalId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (activeTab !== 'browse' || !activeVideoId) {
      setPlayerFullDisplay(false);
    }
  }, [activeTab, activeVideoId]);

  useEffect(() => {
    setVisibleGridLimit(36);
  }, [categoryFilter, searchQuery, activeTab, librarySubTab]);

  useEffect(() => {
    setVisibleShelfCount(8);
  }, [ottHubFilter, movieYear]);


  useEffect(() => {
    if (activeTab !== 'browse' || explorerMode !== 'cricket') return;
    if (!cricketLiveCenter) {
      void loadCricketMatchCenter();
    }
    const id = window.setInterval(() => {
      void loadCricketMatchCenter();
    }, 45000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, explorerMode]);

  const handleSelectCategoryDock = (
    cat: CategoryFilter,
    targetExplorer?: ExplorerMode,
    options?: { movieCat?: MovieCat; songCat?: SongCat }
  ) => {
    setCategoryFilter(cat);
    if (targetExplorer === 'cricket') {
      setExplorerMode('cricket');
      const sec: CricketSection = cat === 'Cricket News' ? 'cricket_news' : 'cricket_live';
      setCricketSection(sec);
      void loadCricketMatchCenter();
      void loadLiveHub(sec, '', 1, false);
    } else if (targetExplorer === 'news') {
      setExplorerMode('news');
      void loadLiveHub(newsSection, '', 1, false);
    } else if (targetExplorer === 'tvshows') {
      setExplorerMode('tvshows');
      void loadTvShows(tvShowCat, '', 1, false);
    } else if (targetExplorer === 'study') {
      setExplorerMode('study');
      void loadStudyStreams(studyCat, '', 1, false);
    } else if (targetExplorer === 'worldtv') {
      setExplorerMode('worldtv');
      void loadWorldTv(worldTvCat, '', 1, false);
    } else if (targetExplorer === 'movies') {
      setExplorerMode('movies');
      const mc: MovieCat =
        options?.movieCat ??
        (cat === 'Series'
          ? 'webseries'
          : cat === 'Sci-Fi'
          ? 'hollywood'
          : cat === 'Animation'
          ? 'anime'
          : 'all');
      setMovieCategory(mc);
      void loadHindiMovies(mc, '', 1, false);
    } else if (targetExplorer === 'songs') {
      setExplorerMode('songs');
      const sc: SongCat =
        options?.songCat ?? (cat === 'Bhojpuri Songs' ? 'bhojpuri' : 'all');
      setSongCategory(sc);
      void loadSongs(sc, '', 1, false);
    } else if (targetExplorer === 'archive') {
      setExplorerMode('archive');
      const col: ArchiveCollection = cat === 'Animation' ? 'cartoons' : 'all';
      setIaCollection(col);
      void loadArchiveMovies('', 1, false, col);
    }
  };

  useEffect(() => {
    try {
      // Only persist custom/shared user items (<30KB) instead of dumping the full starter catalog
      const customOnly = videos
        .filter((v) => v.isCustom || !STARTER_ID_SET.has(v.id))
        .slice(0, 120);
      localStorage.setItem(STORAGE_VIDEOS_KEY, JSON.stringify(customOnly));
    } catch {
      // Ignore storage quota failure
    }
  }, [videos]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_WATCHLIST_KEY, JSON.stringify(watchlistIds));
    } catch {
      // Ignore storage quota failure
    }
  }, [watchlistIds]);

  const ottMergedItems = useMemo(
    () => [
      ...(ottShelves.trendingLatest ?? []),
      ...(ottShelves.hdhubLatest ?? []),
      ...(ottShelves.thirdPartyWorld ?? []),
      ...(ottShelves.netflixOriginals ?? []),
      ...(ottShelves.actionHits ?? []),
      ...(ottShelves.comedyRomance ?? []),
      ...(ottShelves.horrorMystery ?? []),
      ...(ottShelves.cricketLiveTv ?? []),
      ...(ottShelves.vegaLatest ?? []),
      ...(ottShelves.filmyFlyLatest ?? []),
      ...(ottShelves.redflixLatest ?? []),
      ...(ottShelves.net27Latest ?? []),
      ...(ottShelves.hdCinema ?? []),
      ...(ottShelves.hotstarMix ?? []),
      ...(ottShelves.southHindi ?? []),
      ...(ottShelves.bollywoodHits ?? []),
      ...(ottShelves.worldLiveTv ?? []),
      ...(ottShelves.studyLive ?? []),
      ...(ottShelves.tvShows ?? []),
      ...(ottShelves.webSeries ?? []),
      ...(ottShelves.crimeThriller ?? []),
      ...(ottShelves.hollywoodSciFi ?? []),
      ...(ottShelves.animeFamily ?? []),
      ...(ottShelves.bhojpuriMovies ?? []),
    ],
    [ottShelves]
  );

  const activeVideo = useMemo(
    () =>
      videos.find((v) => v.id === activeVideoId) ??
      cricketStreams.find((v) => v.id === activeVideoId) ??
      newsStreams.find((v) => v.id === activeVideoId) ??
      tvShowStreams.find((v) => v.id === activeVideoId) ??
      studyStreams.find((v) => v.id === activeVideoId) ??
      worldTvStreams.find((v) => v.id === activeVideoId) ??
      trending5kItems.find((v) => v.id === activeVideoId) ??
      liveMovies.find((v) => v.id === activeVideoId) ??
      liveSongs.find((v) => v.id === activeVideoId) ??
      ottMergedItems.find((v) => v.id === activeVideoId) ??
      onlineSearchResults.find((v) => v.id === activeVideoId) ??
      peertubeVideos.find((v) => v.id === activeVideoId) ??
      dmMovies.find((v) => v.id === activeVideoId) ??
      iaMovies.find((v) => v.id === activeVideoId) ??
      historyEntries.find((h) => h.video.id === activeVideoId)?.video ??
      offlineFiles.find((o) => o.video.id === activeVideoId)?.video ??
      null,
    [
      videos,
      cricketStreams,
      newsStreams,
      tvShowStreams,
      studyStreams,
      worldTvStreams,
      trending5kItems,
      liveMovies,
      liveSongs,
      ottMergedItems,
      onlineSearchResults,
      peertubeVideos,
      dmMovies,
      iaMovies,
      historyEntries,
      offlineFiles,
      activeVideoId,
    ]
  );

  useEffect(() => {
    setNativePlaybackActiveForPip(Boolean(activeVideo || miniPlayer));
  }, [activeVideo, miniPlayer]);

  useEffect(() => {
    if (!activeVideo) return;
    performanceEngine.markMovieSelected();
    preloadPosterHint(activeVideo.posterUrl, effectiveDataSaver);
    for (const s of activeVideo.servers.slice(0, 2)) {
      preconnectAuthorizedOrigin(s.embedUrl);
    }
  }, [activeVideo?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const partyCatalog = useMemo(() => {
    const map = new Map<string, VideoItem>();
    for (const v of videos.filter((x) => x.published !== false)) map.set(v.id, v);
    for (const w of worldTvStreams) if (!map.has(w.id)) map.set(w.id, w);
    for (const c of cricketStreams) if (!map.has(c.id)) map.set(c.id, c);
    for (const n of newsStreams) if (!map.has(n.id)) map.set(n.id, n);
    for (const tv of tvShowStreams) if (!map.has(tv.id)) map.set(tv.id, tv);
    for (const st of studyStreams) if (!map.has(st.id)) map.set(st.id, st);
    for (const t5 of trending5kItems) if (!map.has(t5.id)) map.set(t5.id, t5);
    for (const o of ottMergedItems) if (!map.has(o.id)) map.set(o.id, o);
    for (const m of liveMovies) if (!map.has(m.id)) map.set(m.id, m);
    for (const s of liveSongs) if (!map.has(s.id)) map.set(s.id, s);
    for (const r of onlineSearchResults) if (!map.has(r.id)) map.set(r.id, r);
    for (const p of peertubeVideos) if (!map.has(p.id)) map.set(p.id, p);
    for (const d of dmMovies) if (!map.has(d.id)) map.set(d.id, d);
    for (const a of iaMovies) if (!map.has(a.id)) map.set(a.id, a);
    return Array.from(map.values());
  }, [
    videos,
    worldTvStreams,
    cricketStreams,
    newsStreams,
    tvShowStreams,
    studyStreams,
    trending5kItems,
    ottMergedItems,
    liveMovies,
    liveSongs,
    onlineSearchResults,
    peertubeVideos,
    dmMovies,
    iaMovies,
  ]);

  const publishedVideos = useMemo(
    () => videos.filter((v) => v.published !== false && !isYoutubeLegacyItem(v)),
    [videos]
  );

  // Hero Spotlights: Strictly newest blockbuster trending movies (2025–2027), never songs or TV shows
  const heroSpotlights = useMemo(() => {
    const hasDirectHttpsPoster = (v: VideoItem) =>
      Boolean(v.posterUrl && /^https:\/\//i.test(v.posterUrl));
    const hasDirectExternalServer = (v: VideoItem) =>
      (v.servers ?? []).some((s) => /^https?:\/\//i.test(s.embedUrl || ''));
    const prioritizedShared = [...publishedVideos].sort((a, b) => {
      const aScore = (hasDirectHttpsPoster(a) ? 2 : 0) + (hasDirectExternalServer(a) ? 2 : 0);
      const bScore = (hasDirectHttpsPoster(b) ? 2 : 0) + (hasDirectExternalServer(b) ? 2 : 0);
      return bScore - aScore;
    });
    const newMovies = deduplicateCinemaItems([
      ...prioritizedShared.filter((v) => /avengers[:\s]+doomsday/i.test(v.title) && hasDirectExternalServer(v)),
      ...(ottShelves.trendingLatest ?? []),
      ...trending5kItems,
      ...(ottShelves.hdhubLatest ?? []),
      ...(ottShelves.hdCinema ?? []),
      ...(ottShelves.thirdPartyWorld ?? []),
      ...prioritizedShared,
      ...(ottShelves.vegaLatest ?? []),
      ...(ottShelves.filmyFlyLatest ?? []),
      ...(ottShelves.redflixLatest ?? []),
      ...(ottShelves.net27Latest ?? []),
      ...BUNDLED_CINEMA_MOVIES,
    ])
      .filter((v) => !v.id.startsWith('yt-') && isStrictNewTrendingMovie(v))
      .sort((a, b) => {
        const aIsDm = a.id.startsWith('dm-') ? 1 : 0;
        const bIsDm = b.id.startsWith('dm-') ? 1 : 0;
        if (aIsDm !== bIsDm) return aIsDm - bIsDm;
        const aPlayable = hasDirectExternalServer(a) ? 1 : 0;
        const bPlayable = hasDirectExternalServer(b) ? 1 : 0;
        if (aPlayable !== bPlayable) return bPlayable - aPlayable;
        const aPosterRank = hasDirectHttpsPoster(a) ? 2 : a.posterUrl ? 1 : 0;
        const bPosterRank = hasDirectHttpsPoster(b) ? 2 : b.posterUrl ? 1 : 0;
        if (aPosterRank !== bPosterRank) return bPosterRank - aPosterRank;
        const yDiff = inferYearNum(b.year, b.title) - inferYearNum(a.year, a.title);
        if (yDiff !== 0) return yDiff;
        return String(b.addedAt || '').localeCompare(String(a.addedAt || ''));
      });

    const kingLatest = newMovies.find((v) => /^king\b/i.test(v.title) && inferYearNum(v.year, v.title) >= 2026);
    const avengers = newMovies.find((v) => /avengers[:\s]+doomsday/i.test(v.title));
    const picks: VideoItem[] = [];
    if (kingLatest) picks.push(kingLatest);
    if (avengers && !picks.some((p) => p.id === avengers.id)) picks.push(avengers);
    for (const candidate of newMovies) {
      if (!picks.some((p) => p.id === candidate.id)) {
        picks.push(candidate);
      }
      if (picks.length >= 6) break;
    }
    if (picks.length === 0) {
      const fallback = publishedVideos.find((v) => isStrictNewTrendingMovie(v)) ?? publishedVideos[0];
      if (fallback) picks.push(fallback);
    }
    return picks;
  }, [publishedVideos, ottShelves, trending5kItems]);

  const watchlistSet = useMemo(() => new Set(watchlistIds), [watchlistIds]);

  const trimmedSearchQuery = searchQuery.trim().toLowerCase();
  const searchHaystackMap = useMemo(() => {
    const map = new Map<string, string>();
    if (!trimmedSearchQuery) return map;
    for (const item of partyCatalog) {
      map.set(
        item.id,
        `${item.title} ${item.category} ${item.imdbId ?? ''} ${item.description}`.toLowerCase()
      );
    }
    return map;
  }, [partyCatalog, trimmedSearchQuery]);

  const filteredVideos = useMemo(() => {
    const query = trimmedSearchQuery;
    const scoreMap = new Map<string, number>();
    const matched = partyCatalog.filter((item) => {
      if (
        activeTab === 'library' &&
        librarySubTab === 'watchlist' &&
        !watchlistSet.has(item.id)
      ) {
        return false;
      }
      if (!isHindiCinemaVideo(item)) {
        return false;
      }
      // Crowd-Shield: auto-hide dead/wrong-language movies reported 2+ times
      if (verifiedOnlyHome && (item.isUnavailable || crowdHiddenIds.has(item.id))) {
        return false;
      }
      if (activeTab === 'browse' && categoryFilter !== 'All' && item.category !== categoryFilter) {
        return false;
      }
      if (query) {
        const hay = searchHaystackMap.get(item.id) ?? '';
        const score = computeFuzzySearchScore(item.title, hay, query);
        if (score <= 0) return false;
        scoreMap.set(item.id, score);
      }
      return true;
    });
    const deduped = deduplicateCinemaItems(matched);
    if (!query) {
      if (!verifiedOnlyHome) return deduped;
      // Prioritize direct HLS/MP4 movies first so click-to-play feels instant and popup-free
      return [...deduped].sort((a, b) => {
        const aDirect = a.servers?.some((s) => s.kind === 'video') ? 0 : 1;
        const bDirect = b.servers?.some((s) => s.kind === 'video') ? 0 : 1;
        return aDirect - bDirect;
      });
    }
    const songIntent = /\b(song|gana|music|bhojpuri\s*song|dj)\b/i.test(query);
    return [...deduped].sort((a, b) => {
      if (!songIntent) {
        const isShortSong = (v: VideoItem) => {
          if (v.category === 'Hindi Songs' || v.category === 'Bhojpuri Songs') return 2;
          const clk = String(v.duration || '').match(/^(\d{1,2}):(\d{2})$/);
          if (clk && Number(clk[1]) < 15) return 1;
          return 0;
        };
        const sd = isShortSong(a) - isShortSong(b);
        if (sd !== 0) return sd;
      }
      return (scoreMap.get(b.id) ?? 0) - (scoreMap.get(a.id) ?? 0);
    });
  }, [partyCatalog, searchHaystackMap, activeTab, librarySubTab, watchlistSet, categoryFilter, trimmedSearchQuery, verifiedOnlyHome, crowdHiddenIds]);

  const isWatchlistView = activeTab === 'library' && librarySubTab === 'watchlist';
  const showHotstarShelves =
    activeTab === 'browse' &&
    categoryFilter === 'All' &&
    searchQuery.trim().length === 0 &&
    focusedExplorerView === 'none';

  const customShelfItems = useMemo(
    () => publishedVideos.filter((v) => v.category === 'Custom' || v.isCustom),
    [publishedVideos]
  );

  const continueItems = useMemo(() => historyEntries.map((h) => h.video), [historyEntries]);
  const continueProgressMap = useMemo(
    () =>
      Object.fromEntries(
        historyEntries.map((h) => [
          h.video.id,
          h.durationSec && h.durationSec > 0 && h.progressSec
            ? Math.round((h.progressSec / h.durationSec) * 100)
            : h.progressSec && h.progressSec > 60
            ? 58
            : 34,
        ])
      ),
    [historyEntries]
  );

  const actionStateRef = useRef({
    videos,
    partyCatalog,
    watchlistIds,
    historyEntries,
    activeTab,
    librarySubTab,
    activeVideoId,
  });

  useEffect(() => {
    actionStateRef.current = {
      videos,
      partyCatalog,
      watchlistIds,
      historyEntries,
      activeTab,
      librarySubTab,
      activeVideoId,
    };
  }, [
    videos,
    partyCatalog,
    watchlistIds,
    historyEntries,
    activeTab,
    librarySubTab,
    activeVideoId,
  ]);

  const handleToggleSave = useCallback((id: string, item?: VideoItem) => {
    const { partyCatalog: catalog, videos: currentVideos, watchlistIds: currentWatchlist } =
      actionStateRef.current;
    const resolvedItem =
      item ?? catalog.find((x) => x.id === id) ?? currentVideos.find((x) => x.id === id);
    if (resolvedItem && !currentVideos.some((x) => x.id === id)) {
      setVideos((prev) => (prev.some((x) => x.id === id) ? prev : [...prev, resolvedItem]));
    }
    const willSave = !currentWatchlist.includes(id);
    setWatchlistIds((prev) =>
      willSave ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((entry) => entry !== id)
    );
  }, []);

  const shelfFilterStateRef = useRef({
    movieLetter,
    movieSource,
    movieCategory,
    movieSearch,
    moviePage,
    worldTvCat,
    worldTvSearch,
    worldTvPage,
    studyCat,
    studySearch,
    studyPage,
    cricketSection,
    cricketSearch,
    cricketPage,
    newsSection,
    newsSearch,
    newsPage,
    tvShowCat,
    tvShowSearch,
    tvShowPage,
    songCategory,
    songSearch,
    songPage,
    peertubeCat,
    peertubeSearch,
    peertubePage,
  });
  useEffect(() => {
    shelfFilterStateRef.current = {
      movieLetter,
      movieSource,
      movieCategory,
      movieSearch,
      moviePage,
      worldTvCat,
      worldTvSearch,
      worldTvPage,
      studyCat,
      studySearch,
      studyPage,
      cricketSection,
      cricketSearch,
      cricketPage,
      newsSection,
      newsSearch,
      newsPage,
      tvShowCat,
      tvShowSearch,
      tvShowPage,
      songCategory,
      songSearch,
      songPage,
      peertubeCat,
      peertubeSearch,
      peertubePage,
    };
  }, [
    movieLetter,
    movieSource,
    movieCategory,
    movieSearch,
    moviePage,
    worldTvCat,
    worldTvSearch,
    worldTvPage,
    studyCat,
    studySearch,
    studyPage,
    cricketSection,
    cricketSearch,
    cricketPage,
    newsSection,
    newsSearch,
    newsPage,
    tvShowCat,
    tvShowSearch,
    tvShowPage,
    songCategory,
    songSearch,
    songPage,
    peertubeCat,
    peertubeSearch,
    peertubePage,
  ]);

  // Ordered Netflix + JioHotstar OTT Shelves + Live Cricket TV
  const slidingShelves = useMemo(() => {
    const filterByHomeYear = (list: VideoItem[]) => {
      if (movieYear === 'ALL') return list;
      return list.filter((it) => {
        const yr = inferYearNum(it.year, it.title);
        if (movieYear === '2016-2027') return yr >= 2016 && yr <= 2027;
        const target = Number(movieYear);
        return Number.isFinite(target) ? yr === target : true;
      });
    };

    const customTopMovies = publishedVideos.filter(
      (v) =>
        (v.isCustom || v.id.startsWith('auto-')) &&
        isHindiCinemaVideo(v) &&
        (v.category === 'Custom' ||
          v.category === 'Hindi Dub' ||
          v.category === 'Sci-Fi' ||
          v.category === 'Series' ||
          v.category === 'Animation' ||
          v.category === 'Classic' ||
          v.category === 'Documentary')
    );
    const allMoviePool = filterByHomeYear(
      mergeUniqueItems(
        [
          ...customTopMovies,
          ...(ottShelves.trendingLatest ?? []),
          ...(ottShelves.netflixOriginals ?? []),
          ...(ottShelves.hdCinema ?? []),
          ...(ottShelves.hdhubLatest ?? []),
          ...(ottShelves.vegaLatest ?? []),
          ...(ottShelves.filmyFlyLatest ?? []),
          ...(ottShelves.redflixLatest ?? []),
          ...(ottShelves.net27Latest ?? []),
          ...(ottShelves.thirdPartyWorld ?? []),
          ...(ottShelves.hotstarMix ?? []),
          ...(ottShelves.southHindi ?? []),
          ...(ottShelves.bollywoodHits ?? []),
          ...publishedVideos.filter(
            (v) =>
              isHindiCinemaVideo(v) &&
              (v.category === 'Hindi Dub' ||
                v.category === 'Sci-Fi' ||
                v.category === 'Series' ||
                v.category === 'Animation' ||
                v.category === 'Classic' ||
                v.category === 'Documentary')
          ),
        ],
        liveMovies
      ).filter((v) => isHindiCinemaVideo(v))
    );

    const isNonMovieCategory = (cat: string) =>
      cat === 'Live Cricket' ||
      cat === 'Live News' ||
      cat === 'TV Shows' ||
      cat === 'Hindi Songs' ||
      cat === 'Bhojpuri Songs' ||
      cat === 'Study & Live';

    // Strictly NEW MOVIES ONLY (2025–2027) in Trending: newest releases first at top, excludes Series, TV Shows, Songs, Classics & Archive.org
    const rawNewTrendingPool = filterByHomeYear(
      mergeUniqueItems(
        [
          ...customTopMovies,
          ...frameXArrowItems.filter((v) => v.category !== 'Series'),
          ...(ottShelves.trendingLatest ?? []),
          ...trending5kItems,
          ...(ottShelves.hdhubLatest ?? []),
          ...(ottShelves.vegaLatest ?? []),
          ...(ottShelves.filmyFlyLatest ?? []),
          ...(ottShelves.redflixLatest ?? []),
          ...(ottShelves.net27Latest ?? []),
          ...(ottShelves.hdCinema ?? []),
          ...(ottShelves.thirdPartyWorld ?? []),
          ...publishedVideos.filter((v) => isStrictNewTrendingMovie(v)),
          ...BUNDLED_CINEMA_MOVIES,
        ],
        liveMovies.filter((v) => isStrictNewTrendingMovie(v))
      )
    )
      .filter((v) => !v.id.startsWith('yt-') && isStrictNewTrendingMovie(v))
      .sort((a, b) => {
        const aIsDm = a.id.startsWith('dm-') ? 1 : 0;
        const bIsDm = b.id.startsWith('dm-') ? 1 : 0;
        if (aIsDm !== bIsDm) return aIsDm - bIsDm;
        const aNoPoster = !a.posterUrl || /webp\.iwebp\.store/i.test(a.posterUrl) ? 1 : 0;
        const bNoPoster = !b.posterUrl || /webp\.iwebp\.store/i.test(b.posterUrl) ? 1 : 0;
        if (aNoPoster !== bNoPoster) return aNoPoster - bNoPoster;
        const aCam = /\*?\bv\d+cam\b|\bcamrip\b|\bhdtc\b/i.test(a.title) ? 1 : 0;
        const bCam = /\*?\bv\d+cam\b|\bcamrip\b|\bhdtc\b/i.test(b.title) ? 1 : 0;
        if (aCam !== bCam) return aCam - bCam;
        const aDirect = (a.servers ?? []).some((s) => s?.embedUrl && !/^\/api\//i.test(s.embedUrl)) ? 0 : 1;
        const bDirect = (b.servers ?? []).some((s) => s?.embedUrl && !/^\/api\//i.test(s.embedUrl)) ? 0 : 1;
        if (aDirect !== bDirect) return aDirect - bDirect;
        const yDiff = inferYearNum(b.year, b.title) - inferYearNum(a.year, a.title);
        if (yDiff !== 0) return yDiff;
        const aDoom = /avengers:\s*doomsday/i.test(a.title) ? 1 : 0;
        const bDoom = /avengers:\s*doomsday/i.test(b.title) ? 1 : 0;
        if (bDoom !== aDoom) return bDoom - aDoom;
        const dateDiff = String(b.addedAt || '').localeCompare(String(a.addedAt || ''));
        if (dateDiff !== 0) return dateDiff;
        return 0;
      });

    const filteredTrendingByGenre = rawNewTrendingPool.filter((v) => {
      if (trendingMovieGenre === 'all') return true;
      const hay = `${v.title} ${v.description} ${v.category}`.toLowerCase();
      if (trendingMovieGenre === '2026_2027') return inferYearNum(v.year, v.title) >= 2026;
      if (trendingMovieGenre === 'south') {
        return /south|telugu|tamil|kannada|malayalam|allu|prabhas|vijay|kgf|salaar|pushpa|ramayana|bhogi|naa saami/i.test(hay);
      }
      if (trendingMovieGenre === 'bollywood') {
        return /bollywood|hindi|dhurandhar|jawan|pathaan|animal|chor nikal|chhaava|sky force|deva|raid|sikandar|war 2/i.test(hay);
      }
      if (trendingMovieGenre === 'hollywood') {
        return v.category === 'Sci-Fi' || v.id.startsWith('tp-') || /avengers|doomsday|marvel|dc|spider|mission|hollywood|english/i.test(hay);
      }
      return true;
    });

    const trending30Items = (
      filteredTrendingByGenre.length > 0 ? filteredTrendingByGenre : rawNewTrendingPool
    ).slice(0, 60);

    const top20Pool: VideoItem[] = [];
    const jioHotstarList = filterByHomeYear(
      mergeUniqueItems(
        ottShelves.hotstarMix ?? [],
        [...(ottShelves.bollywoodHits ?? []), ...(ottShelves.southHindi ?? [])]
      )
    );
    const netflixList = filterByHomeYear(
      mergeUniqueItems(
        ottShelves.netflixOriginals ?? [],
        [...(ottShelves.actionHits ?? []), ...(ottShelves.hollywoodSciFi ?? [])]
      )
    );
    const maxTopLen = Math.max(jioHotstarList.length, netflixList.length);
    for (let i = 0; i < maxTopLen; i++) {
      if (jioHotstarList[i]) top20Pool.push(jioHotstarList[i]);
      if (netflixList[i]) top20Pool.push(netflixList[i]);
    }
    const top20Items = mergeUniqueItems(top20Pool, allMoviePool).slice(0, 20);

    const netflixOriginalsItems = filterByHomeYear(
      mergeUniqueItems(
        ottShelves.netflixOriginals ?? [],
        ottShelves.webSeries ?? []
      )
    ).slice(0, 24);

    const actionHitsItems = filterByHomeYear(
      mergeUniqueItems(
        ottShelves.actionHits ?? [],
        allMoviePool.filter((v) => /\b(action|fight|war|commando|mission|kgf|salaar)\b/i.test(`${v.title} ${v.description}`))
      )
    ).slice(0, 24);

    const comedyRomanceItems = filterByHomeYear(
      mergeUniqueItems(
        ottShelves.comedyRomance ?? [],
        allMoviePool.filter((v) => /\b(comedy|romance|romantic|love|funny|family)\b/i.test(`${v.title} ${v.description}`))
      )
    ).slice(0, 24);

    const horrorMysteryItems = filterByHomeYear(
      mergeUniqueItems(
        ottShelves.horrorMystery ?? [],
        allMoviePool.filter((v) => /\b(horror|ghost|bhoot|haunted|conjuring|zombie)\b/i.test(`${v.title} ${v.description}`))
      )
    ).slice(0, 24);

    const hdCinemaItems = filterByHomeYear(
      (ottShelves.hdCinema ?? []).filter((v) => !v.id.startsWith('yt-'))
    ).slice(0, 40);
    const hdHubLatestItems = filterByHomeYear(
      (ottShelves.hdhubLatest ?? []).filter((v) => !v.id.startsWith('yt-'))
    ).slice(0, 40);
    const vegaLatestItems = filterByHomeYear(
      (ottShelves.vegaLatest ?? []).filter((v) => !v.id.startsWith('yt-'))
    ).slice(0, 40);
    const filmyFlyLatestItems = filterByHomeYear(
      (ottShelves.filmyFlyLatest ?? []).filter((v) => !v.id.startsWith('yt-'))
    ).slice(0, 40);
    const redflixLatestItems = filterByHomeYear(
      (ottShelves.redflixLatest ?? []).filter((v) => !v.id.startsWith('yt-'))
    ).slice(0, 30);
    const net27LatestItems = filterByHomeYear(
      (ottShelves.net27Latest ?? []).filter((v) => !v.id.startsWith('yt-'))
    ).slice(0, 30);
    const thirdPartyWorldItems = filterByHomeYear(
      (ottShelves.thirdPartyWorld ?? []).filter((v) => !v.id.startsWith('yt-'))
    ).slice(0, 48);
    const ottHitsItems = filterByHomeYear(
      mergeUniqueItems(
        ottShelves.hotstarMix ?? [],
        allMoviePool.slice(0, 14)
      )
    ).slice(0, 24);
    const seriesItems = filterByHomeYear(
      mergeUniqueItems(
        ottShelves.webSeries ?? [],
        publishedVideos.filter((v) => !v.id.startsWith('yt-') && v.category === 'Series')
      )
    );
    const musicItems = mergeUniqueItems(
      publishedVideos.filter((v) => v.category === 'Hindi Songs' || v.category === 'Bhojpuri Songs'),
      liveSongs
    );
    const tvShowItems = mergeUniqueItems(
      mergeUniqueItems(
        publishedVideos.filter((v) => v.category === 'TV Shows'),
        tvShowStreams
      ),
      ottShelves.tvShows ?? []
    );
    const isNonYouTubeSport = (v: VideoItem) =>
      !v.id.startsWith('yt-') &&
      !(v.servers ?? []).some((s) =>
        /youtube(?:-nocookie)?\.com|youtu\.be/i.test(`${s.embedUrl || ''} ${s.sourceUrl || ''}`)
      );
    const allCountryLiveCricket = liveSportsStreams.filter(
      (v) =>
        isNonYouTubeSport(v) &&
        (v.category === 'Live Cricket' || /cricket/i.test(`${v.title} ${v.channel}`))
    );
    const allCountryLiveFootball = liveSportsStreams.filter(
      (v) =>
        isNonYouTubeSport(v) &&
        v.category !== 'Live Cricket' &&
        !/cricket/i.test(`${v.title} ${v.channel}`)
    );
    // Top Home Live Cricket shelf: STRICTLY real live Cricket from alrounderlive.in (NO fake/old cards when live feed is loaded!)
    const cricketItems = sortCricketIndiaFirst(
      allCountryLiveCricket.length > 0 ? allCountryLiveCricket : FALLBACK_LIVE_CRICKET_MATCHES
    );
    const newsItems = mergeUniqueItems(
      publishedVideos.filter((v) => v.category === 'Live News' || v.category === 'Cricket News'),
      newsStreams
    );

    const southItems = filterByHomeYear(
      mergeUniqueItems(
        ottShelves.southHindi ?? [],
        allMoviePool.filter((v) =>
          /south|allu|prabhas|vijay|kgf|pushpa|salaar|rrr|kalki|telugu|tamil|kannada|malayalam|hindi dubbed|naa saami|ismart|bhogi/i.test(
            `${v.title} ${v.description}`
          )
        )
      )
    );
    const bollywoodItems = filterByHomeYear(
      mergeUniqueItems(
        ottShelves.bollywoodHits ?? [],
        allMoviePool.filter((v) =>
          /bollywood|jawan|pathaan|animal|akshay|salman|shahrukh|ajay|hrithik|ranbir|90s|kapoor|hindi full movie|maarrich|dalimb/i.test(
            `${v.title} ${v.description}`
          )
        )
      )
    );
    const bhojpuriMoviePool = filterByHomeYear(
      mergeUniqueItems(
        ottShelves.bhojpuriMovies ?? [],
        allMoviePool.filter(
          (v) =>
            v.category !== 'Bhojpuri Songs' &&
            v.category !== 'Hindi Songs' &&
            /bhojpuri|khesari|pawan\s*singh|nirahua|dinesh\s*lal|amrapali|ravi\s*kishan|manoj\s*tiwari/i.test(
              `${v.title} ${v.description} ${v.channel}`
            )
        )
      )
    );

    const sciFiItems = filterByHomeYear(
      mergeUniqueItems(
        ottShelves.hollywoodSciFi ?? [],
        publishedVideos.filter((v) => !v.id.startsWith('yt-') && v.category === 'Sci-Fi')
      )
    );
    const crimeThrillerItems = filterByHomeYear(
      mergeUniqueItems(
        ottShelves.crimeThriller ?? [],
        publishedVideos.filter(
          (v) => !v.id.startsWith('yt-') && /thriller|crime|mystery|horror|squad|dexter|signal/i.test(v.title)
        )
      )
    );
    const animeItems = filterByHomeYear(
      mergeUniqueItems(
        ottShelves.animeFamily ?? [],
        publishedVideos.filter((v) => !v.id.startsWith('yt-') && v.category === 'Animation')
      )
    );
    const classicDubItems = mergeUniqueItems(
      publishedVideos.filter(
        (v) =>
          isHindiCinemaVideo(v) &&
          (v.category === 'Classic' ||
            v.category === 'Documentary' ||
            v.servers.some((s) => s.kind === 'video'))
      ),
      iaMovies.filter((v) => isHindiCinemaVideo(v))
    );
    const worldTvItems = mergeUniqueItems(worldTvStreams, ottShelves.worldLiveTv ?? []);
    const studyItems = mergeUniqueItems(
      mergeUniqueItems(
        publishedVideos.filter((v) => v.category === 'Study & Live'),
        studyStreams
      ),
      ottShelves.studyLive ?? []
    );

    const cloud2016To2027Items = filterByHomeYear(
      allMoviePool.filter((v) => {
        const y = inferYearNum(v.year, v.title);
        return y >= 2016 && y <= 2027;
      })
    ).slice(0, 24);

    type ShelfLoadingKey =
      | 'cricket'
      | 'tvshow'
      | 'movie'
      | 'trending5k'
      | 'song'
      | 'news'
      | 'study'
      | 'worldtv'
      | 'peertube';

    type ShelfSpec = {
      title: string;
      hub: 'netflix' | 'hotstar' | 'both' | 'archive';
      variant: 'default' | 'poster' | 'continue';
      forceAutoSlide?: boolean;
      rankedTop10?: boolean;
      rankedCount?: number;
      maxItems?: number;
      items: VideoItem[];
      onViewAll?: () => void;
      onLoadMore?: () => void;
      loadingKey?: ShelfLoadingKey;
    };

    const rawShelves: ShelfSpec[] = [
      ...(cricketItems.length > 0
        ? [
            {
              title: 'Live Cricket (LIVE)',
              hub: 'hotstar' as const,
              variant: 'default' as const,
              forceAutoSlide: true,
              maxItems: 30,
              items: cricketItems,
              onViewAll: () => {
                setFocusedExplorerView('cricket_only');
                setShowCricketTvDrawer(false);
                setExplorerMode('cricket');
                setCricketSection('cricket_live');
                setCricketSearch('');
                void loadCricketMatchCenter();
                void loadLiveSports();
                window.scrollTo({ top: 0, behavior: 'smooth' });
              },
              onLoadMore: cricketHasMore
                ? () => {
                    const s = shelfFilterStateRef.current;
                    void loadLiveHub(s.cricketSection, s.cricketSearch, s.cricketPage + 1, true);
                  }
                : undefined,
              loadingKey: 'cricket' as const,
            },
          ]
        : []),
      ...(allCountryLiveFootball.length > 0
        ? [
            {
              title: 'Live Football (LIVE)',
              hub: 'hotstar' as const,
              variant: 'default' as const,
              maxItems: 20,
              items: allCountryLiveFootball,
            },
          ]
        : []),
      ...(trending30Items.length > 0
        ? [
            {
              title: `Trending New Releases · New Movies Only (${Math.max(5000, trending5kTotalCount).toLocaleString()}+ Pool)`,
              hub: 'both' as const,
              variant: 'poster' as const,
              maxItems: 60,
              items: trending30Items,
              onViewAll: () => {
                setFocusedExplorerView('trending_only');
                void loadTrending5k(1, false);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              },
              onLoadMore: trending5kHasMore
                ? () => {
                    void loadTrending5k(trending5kPage + 1, true);
                  }
                : movieHasMore
                ? () => {
                    const s = shelfFilterStateRef.current;
                    void loadHindiMovies(s.movieCategory, s.movieSearch, s.moviePage + 1, true, s.movieLetter, s.movieSource, movieYear);
                  }
                : undefined,
              loadingKey: 'trending5k' as const,
            },
          ]
        : []),
      ...(hindiDubMovies.length > 0
        ? [
            {
              title: `Hindi Dubbed Cinema (${hindiDubMovies.length}+)`,
              hub: 'both' as const,
              variant: 'poster' as const,
              maxItems: 48,
              items: hindiDubMovies,
              onViewAll: () => {
                setFocusedExplorerView('none');
                setMovieSource('hindidub');
                setMovieCategory('all');
                setMovieYear('ALL');
                jumpToExplorer('movies');
                void loadHindiMovies('all', '', 1, false, 'ALL', 'hindidub', 'ALL');
              },
            },
          ]
        : []),
      ...(frameXArrowItems.length > 0
        ? [
            {
              title: `Latest Cinema & Series (${frameXArrowItems.length}+)`,
              hub: 'both' as const,
              variant: 'poster' as const,
              maxItems: 50,
              items: frameXArrowItems,
              onViewAll: () => {
                setFocusedExplorerView('none');
                setMovieSource('framextv');
                setMovieCategory('all');
                setMovieYear('ALL');
                jumpToExplorer('movies');
                void loadHindiMovies('all', '', 1, false, 'ALL', 'framextv', 'ALL');
              },
            },
          ]
        : []),
      ...(top20Items.length > 0
        ? [
            {
              title: 'Top 20 · JioHotstar & Netflix',
              hub: 'both' as const,
              variant: 'poster' as const,
              rankedTop10: true,
              rankedCount: 20,
              maxItems: 20,
              items: top20Items,
              onViewAll: () => {
                const s = shelfFilterStateRef.current;
                setMovieCategory('all');
                jumpToExplorer('movies');
                void loadHindiMovies('all', '', 1, false, s.movieLetter, 'all', movieYear);
              },
            },
          ]
        : []),
      ...(netflixOriginalsItems.length > 0
        ? [
            {
              title: 'Netflix Originals & Web Series',
              hub: 'netflix' as const,
              variant: 'poster' as const,
              items: netflixOriginalsItems,
              onViewAll: () => {
                const s = shelfFilterStateRef.current;
                setMovieCategory('netflix');
                jumpToExplorer('movies');
                void loadHindiMovies('netflix', '', 1, false, s.movieLetter, 'all', movieYear);
              },
            },
          ]
        : []),
      ...(cloud2016To2027Items.length > 0
        ? [
            {
              title:
                movieYear !== 'ALL' && movieYear !== '2016-2027'
                  ? `${movieYear} Movies · Fast Cloud Archive`
                  : '2016–2027 Movies · Fast Cloud Archive',
              hub: 'archive' as const,
              variant: 'poster' as const,
              items: cloud2016To2027Items,
              onViewAll: () => {
                const yr = movieYear === 'ALL' ? '2016-2027' : movieYear;
                setMovieYear(yr);
                setMovieCategory('all');
                jumpToExplorer('movies');
                void loadHindiMovies('all', '', 1, false, 'ALL', 'all', yr);
              },
            },
          ]
        : []),
      {
        title: 'JioHotstar Specials, Bigg Boss, Kapil & TV Shows',
        hub: 'hotstar' as const,
        variant: 'poster' as const,
        items: mergeUniqueItems(ottHitsItems.slice(0, 8), tvShowItems),
        onViewAll: () => {
          setMovieCategory('hotstar');
          jumpToExplorer('tvshows');
          void loadTvShows('all', '', 1, false);
        },
        onLoadMore: tvShowHasMore
          ? () => {
              const s = shelfFilterStateRef.current;
              void loadTvShows(s.tvShowCat, s.tvShowSearch, s.tvShowPage + 1, true);
            }
          : undefined,
        loadingKey: 'tvshow' as const,
      },
      ...(actionHitsItems.length > 0
        ? [
            {
              title: 'Netflix Action & Adventure Blockbusters',
              hub: 'netflix' as const,
              variant: 'poster' as const,
              items: actionHitsItems,
              onViewAll: () => {
                const s = shelfFilterStateRef.current;
                setMovieCategory('action');
                jumpToExplorer('movies');
                void loadHindiMovies('action', '', 1, false, s.movieLetter, 'all', movieYear);
              },
            },
          ]
        : []),
      ...(southItems.length > 0
        ? [
            {
              title: 'JioHotstar · South Hindi Dubbed',
              hub: 'hotstar' as const,
              variant: 'poster' as const,
              items: southItems,
              onViewAll: () => {
                const s = shelfFilterStateRef.current;
                setMovieCategory('south');
                jumpToExplorer('movies');
                void loadHindiMovies('south', '', 1, false, s.movieLetter, 'all', movieYear);
              },
            },
          ]
        : []),
      ...(bollywoodItems.length > 0
        ? [
            {
              title: 'JioHotstar · Bollywood Blockbusters',
              hub: 'hotstar' as const,
              variant: 'poster' as const,
              items: bollywoodItems,
              onViewAll: () => {
                const s = shelfFilterStateRef.current;
                setMovieCategory('bollywood');
                jumpToExplorer('movies');
                void loadHindiMovies('bollywood', '', 1, false, s.movieLetter, 'all', movieYear);
              },
            },
          ]
        : []),
      {
        title: 'Netflix · Crime, Mystery & Thrillers',
        hub: 'netflix' as const,
        variant: 'poster' as const,
        items: crimeThrillerItems,
        onViewAll: () => {
          const s = shelfFilterStateRef.current;
          setMovieCategory('thriller');
          jumpToExplorer('movies');
          void loadHindiMovies('thriller', '', 1, false, s.movieLetter, 'all', movieYear);
        },
      },
      {
        title: 'Netflix · Hollywood Sci-Fi & Fantasy',
        hub: 'netflix' as const,
        variant: 'poster' as const,
        items: sciFiItems,
        onViewAll: () => {
          const s = shelfFilterStateRef.current;
          setMovieCategory('hollywood');
          jumpToExplorer('movies');
          void loadHindiMovies('hollywood', '', 1, false, s.movieLetter, 'all', movieYear);
        },
      },
      ...(comedyRomanceItems.length > 0
        ? [
            {
              title: 'Netflix · Comedy & Romance',
              hub: 'netflix' as const,
              variant: 'poster' as const,
              items: comedyRomanceItems,
              onViewAll: () => {
                const s = shelfFilterStateRef.current;
                setMovieCategory('comedy');
                jumpToExplorer('movies');
                void loadHindiMovies('comedy', '', 1, false, s.movieLetter, 'all', movieYear);
              },
            },
          ]
        : []),
      ...(horrorMysteryItems.length > 0
        ? [
            {
              title: 'Netflix · Horror & Supernatural',
              hub: 'netflix' as const,
              variant: 'poster' as const,
              items: horrorMysteryItems,
              onViewAll: () => {
                const s = shelfFilterStateRef.current;
                setMovieCategory('horror');
                jumpToExplorer('movies');
                void loadHindiMovies('horror', '', 1, false, s.movieLetter, 'all', movieYear);
              },
            },
          ]
        : []),
      ...(hdCinemaItems.length > 0
        ? [
            {
              title: 'Multi-Audio Cinema',
              hub: 'archive' as const,
              variant: 'poster' as const,
              items: hdCinemaItems,
              onViewAll: () => {
                setMovieCategory('all');
                setMovieSource('hdplay');
                setMovieLetter('ALL');
                jumpToExplorer('movies');
                void loadHindiMovies('all', '', 1, false, 'ALL', 'hdplay', movieYear);
              },
            },
          ]
        : []),
      ...(hdHubLatestItems.length > 0
        ? [
            {
              title: 'Daily Fresh Releases',
              hub: 'archive' as const,
              variant: 'poster' as const,
              items: hdHubLatestItems,
              onViewAll: () => {
                setMovieCategory('all');
                setMovieSource('hdhub4u');
                setMovieLetter('ALL');
                jumpToExplorer('movies');
                void loadHindiMovies('all', '', 1, false, 'ALL', 'hdhub4u', movieYear);
              },
            },
          ]
        : []),
      ...(vegaLatestItems.length > 0
        ? [
            {
              title: 'Trending Blockbusters',
              hub: 'archive' as const,
              variant: 'poster' as const,
              items: vegaLatestItems,
              onViewAll: () => {
                setMovieCategory('all');
                setMovieSource('vegamovies');
                setMovieLetter('ALL');
                jumpToExplorer('movies');
                void loadHindiMovies('all', '', 1, false, 'ALL', 'vegamovies', movieYear);
              },
            },
          ]
        : []),
      ...(filmyFlyLatestItems.length > 0
        ? [
            {
              title: 'Fast HD Movies · FilmyFly',
              hub: 'archive' as const,
              variant: 'poster' as const,
              items: filmyFlyLatestItems,
              onViewAll: () => {
                setMovieCategory('all');
                setMovieSource('filmyfly');
                setMovieLetter('ALL');
                jumpToExplorer('movies');
                void loadHindiMovies('all', '', 1, false, 'ALL', 'filmyfly', movieYear);
              },
            },
          ]
        : []),
      ...(redflixLatestItems.length > 0
        ? [
            {
              title: 'RedFlix HD · Auto-Synced Movies',
              hub: 'archive' as const,
              variant: 'poster' as const,
              items: redflixLatestItems,
              onViewAll: () => {
                setMovieCategory('all');
                setMovieSource('redflix');
                setMovieLetter('ALL');
                jumpToExplorer('movies');
                void loadHindiMovies('all', '', 1, false, 'ALL', 'redflix', movieYear);
              },
            },
          ]
        : []),
      ...(net27LatestItems.length > 0
        ? [
            {
              title: 'Net27 Watch · Hindi & Global HD',
              hub: 'archive' as const,
              variant: 'poster' as const,
              items: net27LatestItems,
              onViewAll: () => {
                setMovieCategory('all');
                setMovieSource('net27');
                setMovieLetter('ALL');
                jumpToExplorer('movies');
                void loadHindiMovies('all', '', 1, false, 'ALL', 'net27', movieYear);
              },
            },
          ]
        : []),
      ...(thirdPartyWorldItems.length > 0
        ? [
            {
              title: 'Global Blockbusters · Multi-Server Streams',
              hub: 'both' as const,
              variant: 'poster' as const,
              maxItems: 48,
              items: thirdPartyWorldItems,
              onViewAll: () => {
                setMovieCategory('all');
                setMovieSource('all');
                setMovieLetter('ALL');
                jumpToExplorer('movies');
                void loadHindiMovies('all', '', 1, false, 'ALL', 'all', movieYear);
              },
            },
          ]
        : []),
      {
        title: 'Latest Web Series & Episodes',
        hub: 'both' as const,
        variant: 'poster' as const,
        items: seriesItems,
        onViewAll: () => {
          const s = shelfFilterStateRef.current;
          setMovieCategory('webseries');
          jumpToExplorer('movies');
          void loadHindiMovies('webseries', '', 1, false, s.movieLetter, s.movieSource, movieYear);
        },
        onLoadMore: movieHasMore
          ? () => {
              const s = shelfFilterStateRef.current;
              void loadHindiMovies('webseries', s.movieSearch, s.moviePage + 1, true, s.movieLetter, s.movieSource, movieYear);
            }
          : undefined,
        loadingKey: 'movie' as const,
      },
      {
        title: 'Hit Songs (Hindi & Bhojpuri)',
        hub: 'hotstar' as const,
        variant: 'poster' as const,
        items: musicItems,
        onViewAll: () => {
          setSongCategory('all');
          jumpToExplorer('songs');
          void loadSongs('all', '', 1, false);
        },
        onLoadMore: songHasMore
          ? () => {
              const s = shelfFilterStateRef.current;
              void loadSongs(s.songCategory, s.songSearch, s.songPage + 1, true);
            }
          : undefined,
        loadingKey: 'song' as const,
      },
      {
        title: '24x7 Live News',
        hub: 'hotstar' as const,
        variant: 'default' as const,
        items: newsItems,
        onViewAll: () => {
          const s = shelfFilterStateRef.current;
          jumpToExplorer('news');
          void loadLiveHub(s.newsSection, '', 1, false);
        },
        onLoadMore: newsHasMore
          ? () => {
              const s = shelfFilterStateRef.current;
              void loadLiveHub(s.newsSection, s.newsSearch, s.newsPage + 1, true);
            }
          : undefined,
        loadingKey: 'news' as const,
      },
      ...(bhojpuriMoviePool.length > 0
        ? [
            {
              title: 'Bhojpuri Movies & Superhits',
              hub: 'hotstar' as const,
              variant: 'poster' as const,
              items: bhojpuriMoviePool,
              onViewAll: () => {
                const s = shelfFilterStateRef.current;
                setMovieCategory('bhojpuri_movies');
                jumpToExplorer('movies');
                void loadHindiMovies('bhojpuri_movies', '', 1, false, s.movieLetter, s.movieSource, movieYear);
              },
            },
          ]
        : []),
      {
        title: 'Anime & Family Cartoons',
        hub: 'netflix' as const,
        variant: 'poster' as const,
        items: animeItems,
        onViewAll: () => {
          const s = shelfFilterStateRef.current;
          setMovieCategory('anime');
          jumpToExplorer('movies');
          void loadHindiMovies('anime', '', 1, false, s.movieLetter, s.movieSource, movieYear);
        },
      },
      {
        title: 'Live Study & Classes',
        hub: 'both' as const,
        variant: 'default' as const,
        items: studyItems,
        onViewAll: () => jumpToExplorer('study'),
        onLoadMore: studyHasMore
          ? () => {
              const s = shelfFilterStateRef.current;
              void loadStudyStreams(s.studyCat, s.studySearch, s.studyPage + 1, true);
            }
          : undefined,
        loadingKey: 'study' as const,
      },
      ...(worldTvItems.length > 0
        ? [
            {
              title: 'World Live TV Channels',
              hub: 'hotstar' as const,
              variant: 'default' as const,
              items: worldTvItems,
              onViewAll: () => jumpToExplorer('worldtv'),
              onLoadMore: worldTvHasMore
                ? () => {
                    const s = shelfFilterStateRef.current;
                    void loadWorldTv(s.worldTvCat, s.worldTvSearch, s.worldTvPage + 1, true);
                  }
                : undefined,
              loadingKey: 'worldtv' as const,
            },
          ]
        : []),
      {
        title: 'Indie & World Cinema',
        hub: 'archive' as const,
        variant: 'poster' as const,
        items: peertubeVideos,
        onViewAll: () => jumpToExplorer('peertube'),
        onLoadMore: peertubeHasMore
          ? () => {
              const s = shelfFilterStateRef.current;
              void loadPeerTubeVideos(s.peertubeCat, s.peertubeSearch, s.peertubePage + 1, true);
            }
          : undefined,
        loadingKey: 'peertube' as const,
      },
      {
        title: 'Classic World Cinema',
        hub: 'archive' as const,
        variant: 'poster' as const,
        items: classicDubItems,
        onViewAll: () => jumpToExplorer('archive'),
      },
    ];

    if (ottHubFilter === 'netflix') {
      return rawShelves.filter((s) => s.hub === 'netflix' || s.hub === 'both');
    }
    if (ottHubFilter === 'hotstar') {
      return rawShelves.filter((s) => s.hub === 'hotstar' || s.hub === 'both');
    }
    if (ottHubFilter === 'archive_years') {
      return rawShelves.filter((s) => s.hub === 'archive' || s.hub === 'both' || s.title.includes('2016'));
    }
    return rawShelves;
  }, [
    publishedVideos,
    ottHubFilter,
    trendingMovieGenre,
    hindiDubMovies,
    frameXArrowItems,
    movieYear,
    worldTvStreams,
    worldTvHasMore,
    cricketStreams,
    newsStreams,
    tvShowStreams,
    studyStreams,
    studyHasMore,
    ottShelves,
    trending5kItems,
    trending5kPage,
    trending5kTotalCount,
    trending5kHasMore,
    liveMovies,
    liveSongs,
    peertubeVideos,
    iaMovies,
    cricketStreams,
    liveSportsStreams,
    cricketHasMore,
    newsHasMore,
    tvShowHasMore,
    movieHasMore,
    songHasMore,
    peertubeHasMore,
  ]);

  useEffect(() => {
    if (!showHotstarShelves) return;
    const node = shelfSentinelRef.current;
    if (!node || visibleShelfCount >= slidingShelves.length) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisibleShelfCount(slidingShelves.length);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleShelfCount((prev) => Math.min(slidingShelves.length, prev + 6));
        }
      },
      { rootMargin: '1200px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [showHotstarShelves, visibleShelfCount, slidingShelves.length]);

  const shelfLoadingMap = useMemo(
    () => ({
      cricket: cricketLoading,
      tvshow: tvShowLoading,
      movie: movieLoading,
      trending5k: trending5kLoading,
      song: songLoading,
      news: newsLoading,
      study: studyLoading,
      worldtv: worldTvLoading,
      peertube: peertubeLoading,
    }),
    [
      cricketLoading,
      tvShowLoading,
      movieLoading,
      trending5kLoading,
      songLoading,
      newsLoading,
      studyLoading,
      worldTvLoading,
      peertubeLoading,
    ]
  );

  const handleToggleUnavailable = (id: string) => {
    setVideos((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, isUnavailable: !item.isUnavailable } : item
      )
    );
  };

  const publishItemLive = (item: VideoItem) => {
    void fetch(apiUrl('/api/catalog/publish'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item }),
    }).catch(() => {
      // Offline devices keep local copy until reconnect
    });
  };

  const handleAddVideo = (newItem: VideoItem, publishLive = true) => {
    setVideos((prev) => [newItem, ...prev]);
    setActiveTab('browse');
    setCategoryFilter('All');
    setActiveVideoId(newItem.id);
    if (publishLive) {
      publishItemLive(newItem);
    }
  };

  const handleSaveAdminVideo = (savedItem: VideoItem, isEdit: boolean, publishLive = true) => {
    setVideos((prev) => {
      const clearedFeatured = savedItem.featured
        ? prev.map((v) => ({ ...v, featured: false }))
        : prev;
      if (isEdit) {
        return clearedFeatured.map((v) => (v.id === savedItem.id ? savedItem : v));
      }
      return [savedItem, ...clearedFeatured];
    });
    if (publishLive) {
      publishItemLive(savedItem);
    }
  };

  const handleRepairMovieItem = useCallback((repaired: VideoItem) => {
    if (!repaired?.id || !Array.isArray(repaired.servers) || repaired.servers.length === 0) return;
    const patchList = (list: VideoItem[]) =>
      list.map((v) =>
        v.id === repaired.id
          ? {
              ...v,
              servers: repaired.servers,
              imdbId: v.imdbId || repaired.imdbId,
              posterUrl: v.posterUrl || repaired.posterUrl,
              isUnavailable: false,
            }
          : v
      );
    setVideos((prev) =>
      prev.some((v) => v.id === repaired.id) ? patchList(prev) : [repaired, ...prev]
    );
    setLiveMovies((prev) => patchList(prev));
    setTrending5kItems((prev) => patchList(prev));
    setOttShelves((prev) => ({
      ...prev,
      trendingLatest: prev.trendingLatest ? patchList(prev.trendingLatest) : prev.trendingLatest,
      hdCinema: prev.hdCinema ? patchList(prev.hdCinema) : prev.hdCinema,
      hdhubLatest: prev.hdhubLatest ? patchList(prev.hdhubLatest) : prev.hdhubLatest,
      vegaLatest: prev.vegaLatest ? patchList(prev.vegaLatest) : prev.vegaLatest,
      filmyFlyLatest: prev.filmyFlyLatest ? patchList(prev.filmyFlyLatest) : prev.filmyFlyLatest,
      redflixLatest: prev.redflixLatest ? patchList(prev.redflixLatest) : prev.redflixLatest,
      net27Latest: prev.net27Latest ? patchList(prev.net27Latest) : prev.net27Latest,
      hotstarMix: prev.hotstarMix ? patchList(prev.hotstarMix) : prev.hotstarMix,
      netflixOriginals: prev.netflixOriginals ? patchList(prev.netflixOriginals) : prev.netflixOriginals,
    }));
  }, []);

  const handleRemoveVideo = useCallback((id: string) => {
    const target = actionStateRef.current.videos.find((item) => item.id === id);
    setVideos((prev) => prev.filter((item) => item.id !== id));
    setWatchlistIds((prev) => prev.filter((item) => item !== id));
    if (actionStateRef.current.activeVideoId === id) setActiveVideoId(null);
    if (target?.isCustom) {
      void fetch(apiUrl('/api/catalog/delete'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      }).catch(() => {});
    }
  }, []);

  const handleTogglePublished = (id: string) => {
    setVideos((prev) =>
      prev.map((item) => (item.id === id ? { ...item, published: !item.published } : item))
    );
  };

  const handleToggleFeatured = (id: string) => {
    setVideos((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, featured: !item.featured } : { ...item, featured: false }
      )
    );
  };

  const handleImportVideos = (
    imported: VideoItem[],
    mode: 'merge' | 'replace',
    publishLive = true
  ) => {
    if (publishLive && imported.length > 0) {
      void fetch(apiUrl('/api/catalog/bulk-publish'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: imported.slice(0, 50) }),
      }).catch(() => {});
    }
    if (mode === 'replace') {
      setVideos(imported);
      setActiveVideoId(imported[0]?.id ?? null);
      return;
    }
    setVideos((prev) => {
      const existingPrimaryUrls = new Set(
        prev.map((v) => v.servers[0]?.embedUrl).filter((url): url is string => Boolean(url))
      );
      const fresh = imported.filter((v) => !existingPrimaryUrls.has(v.servers[0]?.embedUrl ?? ''));
      return [...fresh, ...prev];
    });
  };

  const handleResetDefaults = () => {
    setVideos(STARTER_CATALOG);
    setActiveVideoId(null);
    setCategoryFilter('All');
  };

  const minimizeActivePlayerToPop = useCallback(() => {
    const curId = actionStateRef.current.activeVideoId;
    if (!curId) return;
    const vid =
      actionStateRef.current.partyCatalog.find((v) => v.id === curId) ??
      actionStateRef.current.videos.find((v) => v.id === curId);
    setPlayerFullDisplay(false);
    setActiveVideoId(null);
    setActiveSeekSec(undefined);
    setActiveServerId(undefined);
    if (vid) {
      const tick =
        activePlaybackRef.current?.videoId === vid.id ? activePlaybackRef.current : null;
      setMiniPlayer({
        video: vid,
        serverId: tick?.serverId,
        seekSec: tick && tick.timeSec > 1 ? tick.timeSec : undefined,
      });
    }
  }, []);

  const handleSelectVideo = useCallback(
    (video: VideoItem, seekSec?: number, serverId?: string) => {
      // Movie clicked: permanently stop 2m/5m idle browsing ads for this session; movie-click ads play regardless of timers.
      hasClickedMovieSessionRef.current = true;
      setIdleAdState((prev) => (prev.open ? { open: false, round: prev.round } : prev));
      prewarmStreamForVideo(video.servers);
      setMiniPlayer(null);
      activePlaybackRef.current = { videoId: video.id, serverId, timeSec: seekSec ?? 0 };
      if (!actionStateRef.current.videos.some((x) => x.id === video.id)) {
        setVideos((prev) => (prev.some((x) => x.id === video.id) ? prev : [...prev, video]));
      }
      setActiveSeekSec(seekSec);
      setActiveServerId(serverId);
      setActiveVideoId(video.id);
      setHistoryEntries(recordWatchHistory(video, seekSec));
      if (
        actionStateRef.current.activeTab === 'library' &&
        actionStateRef.current.librarySubTab === 'downloads'
      ) {
        setActiveTab('browse');
      }
      window.scrollTo({ top: 0, behavior: 'auto' });
    },
    []
  );

  // Auto-open shared app-only link (/?watch=<videoId>) directly inside CinePulse
  useEffect(() => {
    const targetId = pendingWatchIdRef.current;
    if (!targetId) return;
    const allLoaded: VideoItem[] = [
      ...videos,
      ...hindiDubMovies,
      ...frameXArrowItems,
      ...liveSportsStreams,
      ...liveMovies,
      ...trending5kItems,
    ];
    const found = allLoaded.find((v) => v.id === targetId);
    if (found) {
      pendingWatchIdRef.current = null;
      try {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('watch');
        window.history.replaceState(window.history.state ?? {}, '', cleanUrl.toString());
      } catch {}
      setActiveTab('browse');
      handleSelectVideo(found);
      return;
    }
    if (watchLookupDoneRef.current) return;
    watchLookupDoneRef.current = true;
    void (async () => {
      try {
        const [hdRes, fxRes, spRes] = await Promise.allSettled([
          fetch(apiUrl('/api/movies/hindi-dub?page=1&limit=100'), { signal: AbortSignal.timeout(6000) }).then((r) =>
            r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }
          ),
          fetch(apiUrl('/api/movies/framex-arrow?page=1&limit=100'), { signal: AbortSignal.timeout(6000) }).then((r) =>
            r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }
          ),
          fetch(apiUrl('/api/sports/live'), { signal: AbortSignal.timeout(6000) }).then((r) =>
            r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }
          ),
        ]);
        const pool: VideoItem[] = [];
        if (hdRes.status === 'fulfilled' && Array.isArray(hdRes.value.items)) pool.push(...hdRes.value.items);
        if (fxRes.status === 'fulfilled' && Array.isArray(fxRes.value.items)) pool.push(...fxRes.value.items);
        if (spRes.status === 'fulfilled' && Array.isArray(spRes.value.items)) pool.push(...spRes.value.items);
        const hit = pool.find((v) => v.id === targetId);
        if (hit) {
          pendingWatchIdRef.current = null;
          try {
            const cleanUrl = new URL(window.location.href);
            cleanUrl.searchParams.delete('watch');
            window.history.replaceState(window.history.state ?? {}, '', cleanUrl.toString());
          } catch {}
          setActiveTab('browse');
          handleSelectVideo(hit);
        }
      } catch {}
    })();
  }, [videos, hindiDubMovies, frameXArrowItems, liveSportsStreams, liveMovies, trending5kItems, handleSelectVideo]);

  const handleContinuePlay = useCallback(
    (v: VideoItem) => {
      const hit = actionStateRef.current.historyEntries.find((h) => h.video.id === v.id);
      handleSelectVideo(v, hit?.progressSec);
    },
    [handleSelectVideo]
  );

  const handleOpenDownloadModal = useCallback((video: VideoItem) => {
    setDownloadModalVideo(video);
  }, []);

  const handleQuickDownloadVideo = useCallback(async (video: VideoItem) => {
    setDownloadModalVideo(video);
  }, []);

  const handleStartWatchParty = useCallback((video: VideoItem) => {
    setPartyTargetVideo(video);
    setActiveTab('party');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const jumpToExplorer = (mode: ExplorerMode) => {
    setExplorerMode(mode);
    if (mode === 'freemovies' && dmMovies.length === 0) void loadFreeMovies('hindi', '', 1, false);
    if (mode === 'peertube' && peertubeVideos.length === 0) void loadPeerTubeVideos('all', '', 1, false);
    if (mode === 'archive' && iaMovies.length === 0) void loadArchiveMovies('', 1, false, iaCollection);
    if (mode === 'news' && newsStreams.length === 0) void loadLiveHub(newsSection, '', 1, false);
    if (mode === 'cricket' && cricketStreams.length === 0) void loadLiveHub(cricketSection, '', 1, false);
    if (mode === 'tvshows' && tvShowStreams.length === 0) void loadTvShows(tvShowCat, '', 1, false);
    if (mode === 'study' && studyStreams.length === 0) void loadStudyStreams(studyCat, '', 1, false);
    if (mode === 'worldtv' && worldTvStreams.length === 0) void loadWorldTv(worldTvCat, '', 1, false);
    explorerSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleSearchBarDebounced = useCallback(
    (q: string) => {
      if (/[?&](?:party|connect)=/i.test(q)) {
        const parsedInvite = parseAppInviteLink(q);
        if (parsedInvite?.partyCode || parsedInvite?.connectUserId) {
          setSearchQuery('');
          handleOpenAppInvite(parsedInvite);
          return;
        }
      }
      setSearchQuery(q);
      if (q.trim()) {
        setActiveTab((prev) => (prev !== 'browse' ? 'browse' : prev));
      }
    },
    [handleOpenAppInvite]
  );

  const handleSearchBarSubmit = useCallback(
    (q: string) => {
      const parsedInvite = parseAppInviteLink(q);
      if (
        (/[?&](?:party|connect)=/i.test(q) || /^of-[a-z0-9-]+$/i.test(q.trim())) &&
        (parsedInvite?.partyCode || parsedInvite?.connectUserId)
      ) {
        setSearchQuery('');
        handleOpenAppInvite(parsedInvite);
        return;
      }
      setActiveTab((prev) => (prev !== 'browse' ? 'browse' : prev));
      void handleOnlineCatalogSearch(q);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [handleOpenAppInvite]
  );

  const handleSearchBarClear = useCallback(() => {
    setSearchQuery('');
  }, []);

  const totalNotifications =
    social.totalUnreadSms + (isMandatoryUpdateActive ? 1 : 0);

  return (
    <div
      className={
        systemPipActive
          ? 'fixed inset-0 z-[999] bg-black text-zinc-100 overflow-hidden'
          : 'min-h-screen w-full max-w-full overflow-x-clip cp-cinema-canvas text-zinc-100 pb-20 md:pb-12'
      }
    >
      {/* Top OTT Header matching VYRO dark layout: Brand | Rounded Search Pill | Party CTA, Bell, Profile */}
      {!systemPipActive && (
      <header className="sticky top-0 z-30 w-full border-b border-white/[0.08] bg-[#060609]/92 backdrop-blur-xl">
        <div className="flex h-14 md:h-15 w-full items-center justify-between gap-2 px-2 sm:px-3.5">
          <div className="flex items-center gap-2 min-w-0 shrink-0">
            {canStepBack && (
              <button
                type="button"
                onClick={() => {
                  handleStepBack();
                }}
                aria-label="Go back one step"
                title="Back"
                className="cp-btn-glass inline-flex h-9 w-9 items-center justify-center rounded-xl text-white shrink-0"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                if (activeVideoId) minimizeActivePlayerToPop();
                setActiveTab('browse');
                setCategoryFilter('All');
                setSearchQuery('');
              }}
              className="inline-flex items-center gap-2 font-display text-lg md:text-xl font-extrabold tracking-tight text-white whitespace-nowrap shrink-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 rounded"
            >
              <OpenFrameEmblem className="h-7 w-7 shrink-0" />
              <span className="tracking-wide bg-gradient-to-r from-white via-zinc-100 to-rose-200 bg-clip-text text-transparent">
                CinePulse
              </span>
            </button>
          </div>

          {/* Center Rounded Search Bar (isolated local draft + debounce so typing is instant) */}
          <SearchBar
            externalQuery={searchQuery}
            loading={onlineSearchLoading}
            onDebouncedQueryChange={handleSearchBarDebounced}
            onSubmitSearch={handleSearchBarSubmit}
            onClear={handleSearchBarClear}
          />

          {/* Right Action Cluster: Party Gold Pill, Bell Notifications, User Avatar */}
          <div className="relative flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (activeVideoId) minimizeActivePlayerToPop();
                setActiveTab('party');
              }}
              className={`hidden sm:inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3.5 text-xs font-bold transition-all whitespace-nowrap ${
                activeTab === 'party'
                  ? 'border-amber-400 bg-amber-500 text-zinc-950'
                  : 'border-amber-400/60 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
              }`}
            >
              <Crown className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              <span>Party</span>
            </button>

            <button
              type="button"
              onClick={() => setNotificationsOpen((v) => !v)}
              aria-label="Notifications"
              className="relative inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/[0.1] bg-zinc-900/90 text-zinc-200 hover:bg-zinc-800 hover:text-white transition-colors"
            >
              <Bell className="h-4.5 w-4.5" aria-hidden="true" />
              {totalNotifications > 0 && (
                <span className="font-mono-tabular absolute -top-1 -right-1 flex min-w-[18px] h-[18px] items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
                  {totalNotifications}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                if (activeVideoId) minimizeActivePlayerToPop();
                setActiveTab('library');
              }}
              aria-label="Profile and Library"
              title={`${social.me.displayName} · My List & Settings`}
              className="flex h-9 w-9 items-center justify-center rounded-full border-2 border-white/25 text-xs font-extrabold text-white shadow hover:border-rose-400 transition-colors"
              style={{ backgroundColor: social.me.avatarColor }}
            >
              {social.me.displayName.slice(0, 1).toUpperCase()}
            </button>

            {notificationsOpen && (
              <div className="absolute right-0 top-12 z-50 w-72 sm:w-80 rounded-2xl border border-zinc-800 bg-zinc-950/95 p-3 shadow-2xl space-y-2.5">
                <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
                  <span className="text-xs font-bold text-white">Activity &amp; Quick Tools</span>
                  <button
                    type="button"
                    onClick={() => setNotificationsOpen(false)}
                    className="text-zinc-400 hover:text-white"
                    aria-label="Close notifications"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>

                {social.totalUnreadSms > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setNotificationsOpen(false);
                      setActiveTab('social');
                    }}
                    className="w-full rounded-xl border border-rose-500/40 bg-rose-950/35 px-3 py-2 text-left text-xs text-rose-100 hover:bg-rose-950/60"
                  >
                    {social.totalUnreadSms} unread chat message{social.totalUnreadSms === 1 ? '' : 's'} — Tap to open Chat &amp; Call
                  </button>
                )}

                {isMandatoryUpdateActive && latestRelease && (
                  <button
                    type="button"
                    onClick={() => {
                      setNotificationsOpen(false);
                      void handleApplyAppUpdate();
                    }}
                    className="w-full rounded-xl border border-emerald-500/40 bg-emerald-950/35 px-3 py-2 text-left text-xs text-emerald-100 hover:bg-emerald-950/60"
                  >
                    CinePulse update ready: v{latestRelease.version}
                  </button>
                )}

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => openAdminPanel('editor')}
                    className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 text-xs font-semibold text-zinc-200 hover:bg-zinc-800"
                  >
                    <ShieldCheck className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                    <span>Admin Upload</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openAdminPanel('ads')}
                    className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 text-xs font-semibold text-zinc-200 hover:bg-zinc-800"
                  >
                    <Megaphone className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                    <span>Ads Manager</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDesktopMode((v) => !v)}
                    className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 text-xs font-semibold text-zinc-200 hover:bg-zinc-800"
                  >
                    <Monitor className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                    <span>{desktopMode ? 'Desktop Size' : 'Mobile Size'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setNotificationsOpen(false);
                      setActiveTab('social');
                    }}
                    className="inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 text-xs font-semibold text-zinc-200 hover:bg-zinc-800"
                  >
                    <MessageCircle className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                    <span>Chat &amp; Call</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Clean Desktop Navigation Sub-Bar */}
        <nav
          aria-label="Desktop navigation"
          className="hidden md:flex w-full items-center justify-between gap-2 border-t border-white/[0.05] px-2 sm:px-3.5 h-10 text-[12px] font-semibold overflow-hidden"
        >
          <div className="flex flex-1 min-w-0 items-center gap-2.5 lg:gap-4 overflow-x-auto no-scrollbar whitespace-nowrap pr-2">
            <button
              type="button"
              onClick={() => {
                if (activeVideoId) minimizeActivePlayerToPop();
                setActiveTab('browse');
                setCategoryFilter('All');
                setFocusedExplorerView('none');
              }}
              className={`py-1 shrink-0 transition-colors ${
                activeTab === 'browse' && categoryFilter === 'All'
                  ? 'text-rose-400'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Home
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeVideoId) minimizeActivePlayerToPop();
                setActiveTab('browse');
                handleSelectCategoryDock('Hindi Dub', 'movies', { movieCat: 'all' });
              }}
              className={`py-1 shrink-0 transition-colors ${
                activeTab === 'browse' && categoryFilter === 'Hindi Dub'
                  ? 'text-rose-400'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Movies
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeVideoId) minimizeActivePlayerToPop();
                setActiveTab('browse');
                handleSelectCategoryDock('Series', 'movies', { movieCat: 'webseries' });
              }}
              className={`py-1 shrink-0 transition-colors ${
                activeTab === 'browse' && categoryFilter === 'Series'
                  ? 'text-rose-400'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Web Series
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeVideoId) minimizeActivePlayerToPop();
                setActiveTab('reels');
              }}
              className={`py-1 shrink-0 transition-colors ${
                activeTab === 'reels' ? 'text-rose-400' : 'text-zinc-400 hover:text-white'
              }`}
            >
              Reels
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeVideoId) minimizeActivePlayerToPop();
                setActiveTab('social');
              }}
              className={`inline-flex items-center gap-1 py-1 shrink-0 transition-colors ${
                activeTab === 'social' ? 'text-rose-400' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <span>Chat &amp; Call</span>
              {social.totalUnreadSms > 0 && (
                <span className="font-mono-tabular rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                  {social.totalUnreadSms}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeVideoId) minimizeActivePlayerToPop();
                setActiveTab('party');
              }}
              className={`py-1 shrink-0 transition-colors ${
                activeTab === 'party' ? 'text-rose-400' : 'text-zinc-400 hover:text-white'
              }`}
            >
              Watch Party
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeVideoId) minimizeActivePlayerToPop();
                setActiveTab('library');
              }}
              className={`py-1 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'library' && librarySubTab !== 'admin'
                  ? 'text-rose-400'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Library
            </button>
            <button
              type="button"
              onClick={() => openAdminPanel('editor')}
              className={`inline-flex items-center gap-1 py-1 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'library' && librarySubTab === 'admin'
                  ? 'text-rose-400'
                  : 'text-zinc-300 hover:text-white'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
              <span className="hidden lg:inline">Admin Panel</span>
              <span className="lg:hidden">Admin</span>
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={cycleDataSaverMode}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                effectiveDataSaver
                  ? 'border-emerald-500/50 bg-emerald-950/50 text-emerald-300'
                  : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:text-white'
              }`}
              title="3G/4G Fast Adaptive Mode avoids buffering on weak connections"
            >
              <Zap className="h-3 w-3 text-emerald-400" aria-hidden="true" />
              <span>
                {dataSaverMode === 'auto'
                  ? effectiveDataSaver
                    ? 'Kam MB · AV1'
                    : 'Auto Net'
                  : dataSaverMode === 'on'
                  ? 'AV1 Saver ON'
                  : 'HD Mode'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setDesktopMode((v) => !v)}
              className="inline-flex items-center gap-1 text-zinc-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
              title="Toggle Desktop / Mobile Size"
            >
              <Monitor className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
              <span className="hidden lg:inline">{desktopMode ? 'Desktop View' : 'Mobile View'}</span>
              <span className="lg:hidden">{desktopMode ? 'Desktop' : 'Mobile'}</span>
            </button>

            <button
              type="button"
              onClick={() => setAddModalOpen(true)}
              className="inline-flex items-center gap-1 text-zinc-300 hover:text-rose-400 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden lg:inline">Add Stream</span>
              <span className="lg:hidden">Add</span>
            </button>
          </div>
        </nav>
      </header>
      )}

      <main
        className={
          systemPipActive
            ? 'h-full w-full p-0 m-0'
            : 'w-full max-w-full space-y-5 px-1.5 sm:px-3 pt-2 md:pt-3 overflow-x-clip'
        }
      >
        {liveSyncNotice && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-xl border border-sky-500/40 bg-sky-950/50 px-4 py-2.5 text-xs text-sky-100"
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <Tv className="h-4 w-4 text-sky-400 shrink-0" aria-hidden="true" />
              <span>{liveSyncNotice}</span>
            </span>
            <button
              type="button"
              onClick={() => setLiveSyncNotice(null)}
              className="text-zinc-400 hover:text-white"
              aria-label="Dismiss live sync notice"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {quickDownloadToast && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/40 bg-emerald-950/50 px-4 py-2.5 text-xs text-emerald-100"
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <Download className="h-4 w-4 text-emerald-400 shrink-0" aria-hidden="true" />
              <span>{quickDownloadToast}</span>
            </span>
            <button
              type="button"
              onClick={() => setQuickDownloadToast(null)}
              className="text-zinc-400 hover:text-white"
              aria-label="Dismiss download message"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {activeTab === 'library' && (
          <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800/90 pb-3">
            <button
              type="button"
              onClick={() => setLibrarySubTab('watchlist')}
              className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl border px-3.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                librarySubTab === 'watchlist'
                  ? 'border-rose-500 bg-rose-600 text-white'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
              }`}
            >
              <Bookmark className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Saved ({watchlistIds.length})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setOfflineFiles(listOfflineCopies());
                setLibrarySubTab('downloads');
              }}
              className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl border px-3.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                librarySubTab === 'downloads'
                  ? 'border-rose-500 bg-rose-600 text-white'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
              }`}
            >
              <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Downloads ({offlineFiles.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setLibrarySubTab('dub')}
              className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl border px-3.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                librarySubTab === 'dub'
                  ? 'border-rose-500 bg-rose-600 text-white'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
              }`}
            >
              <Languages className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Dub Studio</span>
            </button>
            <button
              type="button"
              onClick={() => setLibrarySubTab('admin')}
              className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl border px-3.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                librarySubTab === 'admin'
                  ? 'border-rose-500 bg-rose-600 text-white'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
              }`}
            >
              <Settings className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Admin &amp; Ads</span>
            </button>
          </div>
        )}

        {activeTab === 'reels' ? (
          <ReelsFeed
            me={social.me}
            followingIds={social.followingIds}
            users={social.users}
            lastReelEvent={lastReelEvent}
            onToggleFollow={social.toggleFollow}
            onToggleLike={social.toggleLikeReel}
            onAddComment={social.addReelComment}
            onMessageCreator={(creator) => {
              social.clearUnreadFor(creator.userId);
              setActiveTab('social');
            }}
            onCallCreator={(creator, mode) => {
              void social.startCall(creator, mode);
            }}
            onShareReelToUser={(toUserId, reelShare) => {
              social.sendDirectSms(toUserId, 'Shared a reel with you', reelShare);
            }}
          />
        ) : activeTab === 'social' ? (
          <SocialConnectHub
            me={social.me}
            connState={social.connState}
            users={social.users}
            knownPeers={social.knownPeers}
            followingIds={social.followingIds}
            threads={social.threads}
            typingByUserId={social.typingByUserId}
            unreadByUserId={social.unreadByUserId}
            activeChatPartnerId={social.activeChatPartnerId}
            activePartyCode={activePartyCode ?? undefined}
            onSelectChatPartner={(uid) => {
              if (uid) social.clearUnreadFor(uid);
              else social.setActiveChatPartnerId(null);
            }}
            onUpdateProfile={social.updateProfile}
            onToggleFollow={social.toggleFollow}
            onSendSms={(toUserId, text) => social.sendDirectSms(toUserId, text)}
            onSendTyping={social.sendTyping}
            onStartCall={(peer, mode) => {
              void social.startCall(peer, mode);
            }}
            onConnectByCode={social.connectByCode}
            onOpenAppInvite={handleOpenAppInvite}
          />
        ) : activeTab === 'party' ? (
          <WatchPartyRoom
            catalogVideos={partyCatalog}
            initialVideo={partyTargetVideo}
            initialRoomCode={activePartyCode}
            dataSaver={effectiveDataSaver}
            onFullDisplayChange={setPlayerFullDisplay}
            onRoomCodeChange={(code) => setActivePartyCode(code)}
          />
        ) : activeTab === 'library' && librarySubTab === 'downloads' ? (
          <section aria-label="Downloads and offline files" className="space-y-6">
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                    <HardDrive className="h-5 w-5 text-rose-500" aria-hidden="true" />
                    <span>Offline Vault &amp; Mobile Downloads</span>
                  </h2>
                  <p className="text-xs text-zinc-400 mt-1">
                    Save any Reel, Hindi MP4 movie, or Archive film straight to your phone Downloads folder or store offline inside CinePulse.
                  </p>
                </div>
              </div>

              {offlineFiles.length === 0 ? (
                <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950/60 p-8 text-center space-y-2">
                  <p className="text-sm font-medium text-zinc-200">No offline videos cached inside app yet.</p>
                  <p className="text-xs text-zinc-400 max-w-md mx-auto">
                    Open any movie or tap the Download icon on a Reel/Movie card to save MP4 files to your phone Downloads folder or cache here for offline viewing.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {offlineFiles.map((entry) => (
                    <article
                      key={entry.id}
                      className="flex flex-col justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/85 p-4"
                    >
                      <div className="space-y-1.5">
                        <p className="text-sm font-semibold text-white line-clamp-2">{entry.title}</p>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400 font-mono-tabular">
                          <span>{entry.category}</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatBytesCompact(entry.bytes)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{entry.duration}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 pt-2 border-t border-zinc-800/80">
                        <button
                          type="button"
                          onClick={() => handleSelectVideo(entry.video)}
                          className="flex-1 inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-500"
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Play Offline</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleQuickDownloadVideo(entry.video)}
                          className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800"
                          title="Export MP4 to phone Downloads folder"
                          aria-label={`Save ${entry.title} to mobile files`}
                        >
                          <Download className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void removeOfflineCopy(entry.videoId).then(setOfflineFiles);
                          }}
                          className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-rose-400"
                          aria-label={`Delete offline file ${entry.title}`}
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-3">
              <h3 className="font-display text-base font-semibold text-white">
                Instant MP4 Mobile Download Ready
              </h3>
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 sm:gap-5">
                {partyCatalog
                  .filter(
                    (v) =>
                      v.servers.some((s) => s.kind === 'video') || v.downloads.length > 0
                  )
                  .slice(0, 12)
                  .map((v) => (
                    <VideoCard
                      key={`dl-ready-${v.id}`}
                      video={v}
                      isActive={activeVideoId === v.id}
                      isSaved={watchlistIds.includes(v.id)}
                      dataSaver={effectiveDataSaver}
                      onPlay={handleSelectVideo}
                      onToggleSave={(id) => handleToggleSave(id, v)}
                      onWatchParty={handleStartWatchParty}
                      onDownload={handleQuickDownloadVideo}
                    />
                  ))}
              </div>
            </div>
          </section>
        ) : activeTab === 'library' && librarySubTab === 'dub' ? (
          <LiveDubStudio catalogVideos={publishedVideos} initialVideo={dubTargetVideo} />
        ) : activeTab === 'library' && librarySubTab === 'admin' ? (
          <AdminPanel
            videos={videos}
            currentRelease={latestRelease}
            adConfig={adConfig}
            domainConfig={domainConfig}
            requestedSection={adminReqSection}
            onlineUsersCount={social.users.filter((u) => u.online).length}
            onSaveVideo={handleSaveAdminVideo}
            onDeleteVideo={handleRemoveVideo}
            onTogglePublished={handleTogglePublished}
            onToggleFeatured={handleToggleFeatured}
            onOpenFeedManager={() => setFeedModalOpen(true)}
            onReleasePublished={(rel) => {
              setLatestRelease(rel);
              if (!hasNativeOtaEngine()) {
                setSeenAppBuild(rel.buildNumber);
                setSeenBuildNumber(rel.buildNumber);
              }
            }}
            onAdConfigUpdated={setAdConfig}
            onDomainConfigUpdated={setDomainConfig}
          />
        ) : (
          <>
            {/* Active Cinema / Broadcast Player (isolated recovery boundary) */}
            {activeVideo && (
              <ErrorBoundary
                key={activeVideo.id}
                variant="player"
                onRecover={() => {
                  setPlayerFullDisplay(false);
                }}
              >
                <TheaterPlayer
                  video={activeVideo}
                  isSaved={watchlistIds.includes(activeVideo.id)}
                  dataSaver={effectiveDataSaver}
                  adConfig={adConfig}
                  relatedCatalog={partyCatalog}
                  watchlistIds={watchlistIds}
                  initialSeekSec={activeSeekSec}
                  initialServerId={activeServerId}
                  onToggleSave={handleToggleSave}
                  onToggleUnavailable={handleToggleUnavailable}
                  onOpenAiDub={(v) => {
                    setDubTargetVideo(v);
                    setLibrarySubTab('dub');
                    setActiveTab('library');
                  }}
                  onStartWatchParty={handleStartWatchParty}
                  onPlayVideo={handleSelectVideo}
                  onRepairMovieItem={handleRepairMovieItem}
                  onRequestQualityDownload={handleOpenDownloadModal}
                  onOfflineVaultChanged={() => setOfflineFiles(listOfflineCopies())}
                  onFullDisplayChange={setPlayerFullDisplay}
                  onPlaybackTick={(timeSec, srvId) => {
                    activePlaybackRef.current = {
                      videoId: activeVideo.id,
                      serverId: srvId,
                      timeSec,
                    };
                  }}
                  onMinimizeToPop={(payload) => {
                    setPlayerFullDisplay(false);
                    setActiveVideoId(null);
                    setActiveSeekSec(undefined);
                    setActiveServerId(undefined);
                    setMiniPlayer(payload);
                  }}
                  systemPipActive={systemPipActive}
                  hideNativeOverlay={addModalOpen || feedModalOpen || Boolean(downloadModalVideo) || activeTab !== 'browse'}
                  onClose={() => {
                    setPlayerFullDisplay(false);
                    setActiveVideoId(null);
                    setActiveSeekSec(undefined);
                    setActiveServerId(undefined);
                  }}
                />
              </ErrorBoundary>
            )}

            {/* Full-Width OTT Hero Banner (isolated state so 12s auto-rotate doesn't re-render App) */}
            {!activeVideo && activeTab === 'browse' && focusedExplorerView === 'none' && heroSpotlights.length > 0 && (
              <HeroSpotlight
                spotlights={heroSpotlights}
                watchlistIds={watchlistIds}
                dataSaver={effectiveDataSaver}
                onPlay={handleSelectVideo}
                onToggleSave={handleToggleSave}
                onWatchParty={handleStartWatchParty}
                onDownload={handleQuickDownloadVideo}
              />
            )}

            {/* Ads disabled on app open/home screen — ads show only when the user clicks to watch a movie. */}

            {/* Glowing Category Tile Strip (Movies, Web Series, Songs, Shows, Cricket, News, More) */}
            <section aria-label="Categories" className="space-y-3">
              {activeTab === 'browse' && focusedExplorerView === 'none' && (
                <>
                  <div className="grid grid-cols-4 sm:grid-cols-7 gap-2 sm:gap-3">
                    {GLOWING_CATEGORIES.map((tile) => {
                      const isSelected = categoryFilter === tile.filter;
                      const TileIcon =
                        tile.id === 'trending_movies'
                          ? Film
                          : tile.id === 'webseries'
                          ? Clapperboard
                          : tile.id === 'songs'
                          ? Music
                          : tile.id === 'tvshows'
                          ? Tv
                          : tile.id === 'cricket'
                          ? Trophy
                          : Radio;
                      return (
                        <button
                          key={tile.id}
                          type="button"
                          onClick={() =>
                            handleSelectCategoryDock(tile.filter, tile.explorer, {
                              movieCat: tile.movieCat,
                              songCat: tile.songCat,
                            })
                          }
                          className={`group flex min-h-[64px] sm:min-h-[70px] flex-col items-center justify-center gap-1 rounded-2xl border bg-gradient-to-b px-2 py-2 text-white transition-transform active:scale-95 ${
                            tile.gradientClass
                          } ${isSelected ? 'ring-2 ring-white/80 scale-[1.02]' : 'opacity-95 hover:opacity-100'}`}
                        >
                          <TileIcon className="h-5 w-5 drop-shadow" aria-hidden="true" />
                          <span className="text-[11px] sm:text-xs font-bold tracking-tight truncate max-w-full">
                            {tile.label}
                          </span>
                        </button>
                      );
                    })}

                    <button
                      type="button"
                      onClick={() => setMoreCategoriesOpen((v) => !v)}
                      className={`flex min-h-[64px] sm:min-h-[70px] flex-col items-center justify-center gap-1 rounded-2xl border px-2 py-2 transition-colors ${
                        moreCategoriesOpen
                          ? 'border-rose-500 bg-rose-950/60 text-white'
                          : 'border-white/[0.14] bg-zinc-900/90 text-zinc-200 hover:bg-zinc-800'
                      }`}
                    >
                      <div className="flex items-center gap-0.5">
                        <LayoutGrid className="h-4.5 w-4.5" aria-hidden="true" />
                        <ChevronDown
                          className={`h-3.5 w-3.5 transition-transform ${
                            moreCategoriesOpen ? 'rotate-180' : ''
                          }`}
                          aria-hidden="true"
                        />
                      </div>
                      <span className="text-[11px] sm:text-xs font-bold">More</span>
                    </button>
                  </div>

                  {/* Always-visible Full Category Quick Strip so every genre/section is 1 tap away */}
                  <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                    {[
                      { label: 'Hindi Dubbed', action: () => { setFocusedExplorerView('none'); setMovieSource('hindidub'); setMovieCategory('all'); setMovieYear('ALL'); jumpToExplorer('movies'); void loadHindiMovies('all', '', 1, false, 'ALL', 'hindidub', 'ALL'); } },
                      { label: 'South Hindi', action: () => { setMovieCategory('south'); jumpToExplorer('movies'); void loadHindiMovies('south', '', 1, false); } },
                      { label: 'Bollywood', action: () => { setMovieCategory('bollywood'); jumpToExplorer('movies'); void loadHindiMovies('bollywood', '', 1, false); } },
                      { label: 'Action', action: () => { setMovieCategory('action'); jumpToExplorer('movies'); void loadHindiMovies('action', '', 1, false); } },
                      { label: 'Sci-Fi', action: () => { setMovieCategory('hollywood'); jumpToExplorer('movies'); void loadHindiMovies('hollywood', '', 1, false); } },
                      { label: 'Crime & Thriller', action: () => { setMovieCategory('thriller'); jumpToExplorer('movies'); void loadHindiMovies('thriller', '', 1, false); } },
                      { label: 'Comedy', action: () => { setMovieCategory('comedy'); jumpToExplorer('movies'); void loadHindiMovies('comedy', '', 1, false); } },
                      { label: 'Horror', action: () => { setMovieCategory('horror'); jumpToExplorer('movies'); void loadHindiMovies('horror', '', 1, false); } },
                      { label: 'Anime', action: () => handleSelectCategoryDock('Animation', 'movies', { movieCat: 'anime' }) },
                      { label: 'Punjabi', action: () => { setMovieCategory('punjabi'); jumpToExplorer('movies'); void loadHindiMovies('punjabi', '', 1, false); } },
                      { label: 'Bhojpuri', action: () => { setMovieCategory('bhojpuri_movies'); jumpToExplorer('movies'); void loadHindiMovies('bhojpuri_movies', '', 1, false); } },
                      { label: 'World Live TV', action: () => jumpToExplorer('worldtv') },
                      { label: 'Study Live', action: () => handleSelectCategoryDock('Study & Live', 'study') },
                      { label: 'Classic HD', action: () => handleSelectCategoryDock('Classic', 'archive') },
                    ].map((cat) => (
                      <button
                        key={`quick-cat-${cat.label}`}
                        type="button"
                        onClick={cat.action}
                        className="cp-chip min-h-[32px] shrink-0 whitespace-nowrap rounded-xl px-3 py-1 text-[11px] font-semibold"
                      >
                        {cat.label}
                      </button>
                    ))}
                  </div>

                  {/* Expandable More Genres & Tools Tray */}
                  {moreCategoriesOpen && (
                    <div className="rounded-2xl border border-white/[0.08] cp-card-surface p-3 space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        {[
                          {
                            label: 'Hindi Dubbed Cinema',
                            action: () => {
                              setFocusedExplorerView('none');
                              setMovieSource('hindidub');
                              setMovieCategory('all');
                              setMovieYear('ALL');
                              jumpToExplorer('movies');
                              void loadHindiMovies('all', '', 1, false, 'ALL', 'hindidub', 'ALL');
                            },
                          },
                          {
                            label: 'South Hindi',
                            action: () => {
                              setMovieCategory('south');
                              jumpToExplorer('movies');
                              void loadHindiMovies('south', '', 1, false);
                            },
                          },
                          {
                            label: 'Bollywood',
                            action: () => {
                              setMovieCategory('bollywood');
                              jumpToExplorer('movies');
                              void loadHindiMovies('bollywood', '', 1, false);
                            },
                          },
                          {
                            label: 'Bhojpuri',
                            action: () => {
                              setMovieCategory('bhojpuri_movies');
                              jumpToExplorer('movies');
                              void loadHindiMovies('bhojpuri_movies', '', 1, false);
                            },
                          },
                          {
                            label: 'Live Study',
                            action: () =>
                              handleSelectCategoryDock('Study & Live', 'study'),
                          },
                          {
                            label: 'World Live TV',
                            action: () => jumpToExplorer('worldtv'),
                          },
                          {
                            label: 'Anime & Kids',
                            action: () =>
                              handleSelectCategoryDock('Animation', 'movies', {
                                movieCat: 'anime',
                              }),
                          },
                          {
                            label: 'World Archive',
                            action: () => handleSelectCategoryDock('Classic', 'archive'),
                          },
                          {
                            label: 'Dub Studio',
                            action: () => {
                              setLibrarySubTab('dub');
                              setActiveTab('library');
                            },
                          },
                        ].map((chip) => (
                          <button
                            key={chip.label}
                            type="button"
                            onClick={() => {
                              setMoreCategoriesOpen(false);
                              chip.action();
                            }}
                            className="inline-flex min-h-[36px] items-center rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs font-semibold text-zinc-200 hover:border-rose-500/50 hover:text-white"
                          >
                            {chip.label}
                          </button>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-2.5">
                        <button
                          type="button"
                          onClick={() => setDesktopMode((v) => !v)}
                          className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold ${
                            desktopMode ? 'cp-btn-primary' : 'cp-btn-glass text-zinc-300'
                          }`}
                        >
                          <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{desktopMode ? 'Desktop View' : 'Mobile View'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => openAdminPanel('editor')}
                          className="cp-btn-glass inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-zinc-200"
                        >
                          <ShieldCheck className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                          <span>Admin Panel</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => openAdminPanel('ads')}
                          className="cp-btn-glass inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-zinc-200"
                        >
                          <Megaphone className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                          <span>Ads Manager</span>
                        </button>

                        <button
                          type="button"
                          onClick={cycleDataSaverMode}
                          className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold ${
                            effectiveDataSaver ? 'cp-btn-emerald' : 'cp-btn-glass text-zinc-300'
                          }`}
                        >
                          <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {dataSaverMode === 'auto'
                              ? effectiveDataSaver
                                ? 'Kam Net (Auto)'
                                : 'Auto Net'
                              : dataSaverMode === 'on'
                              ? 'Kam Net ON'
                              : 'HD Mode'}
                          </span>
                        </button>

                        <PWAInstallButton />

                        <button
                          type="button"
                          onClick={() => setAddModalOpen(true)}
                          className="cp-btn-glass inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-zinc-200"
                        >
                          <Plus className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                          <span>Add Stream</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setFeedModalOpen(true)}
                          className="cp-btn-glass inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-zinc-200"
                        >
                          <span>Import Feed</span>
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}

              {!showHotstarShelves && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/[0.08] cp-card-surface px-4 py-3 text-xs text-zinc-400">
                  <div className="flex flex-wrap items-center gap-2.5">
                    {((categoryFilter !== 'All' && !isWatchlistView) || focusedExplorerView !== 'none') && (
                      <button
                        type="button"
                        onClick={() => {
                          setCategoryFilter('All');
                          setFocusedExplorerView('none');
                        }}
                        className="cp-btn-glass inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-zinc-100"
                      >
                        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Back to Home</span>
                      </button>
                    )}
                    <h2 className="font-display text-sm sm:text-base font-bold text-white">
                      {focusedExplorerView === 'cricket_only'
                        ? 'Live Cricket · All Matches Only'
                        : focusedExplorerView === 'trending_only'
                        ? 'Trending New Releases · Movies Only'
                        : isWatchlistView
                        ? 'Saved Watchlist'
                        : `${categoryFilter}`}
                    </h2>
                  </div>
                  <span className="font-mono-tabular">
                    {focusedExplorerView === 'cricket_only'
                      ? `${liveSportsStreams.filter((v) => v.category === 'Live Cricket').length} cricket matches`
                      : focusedExplorerView === 'trending_only'
                      ? `${mergeUniqueItems(frameXArrowItems.filter((v) => v.category !== 'Series'), [...(ottShelves.trendingLatest ?? []), ...trending5kItems]).length} trending movies`
                      : `${filteredVideos.length} ${filteredVideos.length === 1 ? 'stream' : 'streams'}`}
                  </span>
                </div>
              )}
            </section>

            {/* STRICT FOCUSED VIEW: Trending New Releases ONLY */}
            {activeTab === 'browse' && focusedExplorerView === 'trending_only' && (
              <section aria-label="Trending New Movies Only" className="space-y-4">
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 sm:gap-5">
                  {mergeUniqueItems(
                    frameXArrowItems.filter((v) => v.category !== 'Series'),
                    [...(ottShelves.trendingLatest ?? []), ...trending5kItems]
                  ).map((video) => (
                    <VideoCard
                      key={`trend-only-${video.id}`}
                      video={video}
                      isActive={activeVideoId === video.id}
                      isSaved={watchlistIds.includes(video.id)}
                      dataSaver={effectiveDataSaver}
                      onPlay={handleSelectVideo}
                      onToggleSave={(id) => {
                        if (!videos.some((x) => x.id === id)) {
                          setVideos((prev) => [...prev, video]);
                        }
                        handleToggleSave(id);
                      }}
                      onWatchParty={handleStartWatchParty}
                    />
                  ))}
                </div>
                {trending5kHasMore && (
                  <div className="flex justify-center pt-2">
                    <button
                      type="button"
                      disabled={trending5kLoading}
                      onClick={() => void loadTrending5k(trending5kPage + 1, true)}
                      className="min-h-[42px] rounded-xl bg-rose-600 px-5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                    >
                      {trending5kLoading ? 'Loading More Trending...' : 'Load More Trending Movies'}
                    </button>
                  </div>
                )}
              </section>
            )}

            {/* Ordered OTT Shelves (Netflix + JioHotstar Hubs & 2016–2027 Year Filter) */}
            {showHotstarShelves ? (
              <div className="space-y-8">
                {/* Netflix & JioHotstar Hub Switcher + 2016–2027 Release Years Bar */}
                <div className="rounded-2xl border border-white/[0.08] cp-card-surface p-3 sm:p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          ['all', 'All OTT Hubs'],
                          ['netflix', 'Netflix Style'],
                          ['hotstar', 'JioHotstar & Cricket'],
                          ['archive_years', '2016–2027 Cloud'],
                        ] as const
                      ).map(([hubKey, hubLabel]) => (
                        <button
                          key={hubKey}
                          type="button"
                          onClick={() => setOttHubFilter(hubKey)}
                          className={`min-h-[34px] rounded-xl border px-3 text-xs font-bold transition-all whitespace-nowrap ${
                            ottHubFilter === hubKey
                              ? hubKey === 'netflix'
                                ? 'border-rose-500 bg-rose-600 text-white shadow'
                                : hubKey === 'hotstar'
                                ? 'border-sky-400 bg-sky-600 text-white shadow'
                                : 'border-emerald-400 bg-emerald-600 text-white shadow'
                              : 'border-white/[0.08] bg-zinc-900/90 text-zinc-300 hover:text-white'
                          }`}
                        >
                          {hubLabel}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setVerifiedOnlyHome((v) => !v)}
                        title="Hide dead or reported links automatically"
                        className={`min-h-[34px] rounded-xl border px-3 text-xs font-bold transition-all whitespace-nowrap ${
                          verifiedOnlyHome
                            ? 'border-emerald-500/60 bg-emerald-600/20 text-emerald-300'
                            : 'border-white/[0.08] bg-zinc-900/90 text-zinc-400 hover:text-white'
                        }`}
                      >
                        {verifiedOnlyHome ? '✓ Verified Only' : 'Show All'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRequestTitle(searchQuery.trim());
                          setRequestFeedback(null);
                          setRequestModalOpen(true);
                          loadMovieRequests();
                        }}
                        className="min-h-[34px] rounded-xl border border-rose-500/50 bg-rose-600/15 px-3 text-xs font-bold text-rose-300 hover:bg-rose-600/25 transition-all whitespace-nowrap"
                      >
                        + Request Movie
                      </button>
                    </div>
                  </div>

                  {/* 2016–2027 Release Year Filter Strip */}
                  <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-0.5">
                    {MOVIE_YEARS.map((yr) => {
                      const active = movieYear === yr;
                      return (
                        <button
                          key={`home-yr-${yr}`}
                          type="button"
                          onClick={() => {
                            setMovieYear(yr);
                            if (yr !== 'ALL') {
                              void loadHindiMovies(movieCategory, movieSearch, 1, false, movieLetter, movieSource, yr);
                            }
                          }}
                          className={`min-h-[30px] rounded-lg border px-2.5 font-mono-tabular text-[11px] font-bold transition-colors shrink-0 ${
                            active
                              ? 'border-amber-400 bg-amber-500 text-zinc-950'
                              : 'border-zinc-800 bg-zinc-950/80 text-zinc-400 hover:text-white'
                          }`}
                        >
                          {yr === 'ALL' ? 'All Years' : yr}
                        </button>
                      );
                    })}
                  </div>

                  {/* Quick Trending New Movies Filter Strip */}
                  <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar border-t border-white/[0.06] pt-2">
                    <span className="text-[11px] font-bold text-rose-400 shrink-0 pr-1">Trending Filter:</span>
                    {(
                      [
                        ['all', 'All New Movies'],
                        ['2026_2027', '2026–2027 Fresh'],
                        ['hollywood', 'Hollywood & Sci-Fi'],
                        ['bollywood', 'Bollywood'],
                        ['south', 'South Hindi'],
                      ] as const
                    ).map(([gKey, gLabel]) => (
                      <button
                        key={`trending-filter-${gKey}`}
                        type="button"
                        onClick={() => setTrendingMovieGenre(gKey)}
                        className={`min-h-[30px] rounded-lg border px-2.5 text-[11px] font-semibold transition-colors shrink-0 ${
                          trendingMovieGenre === gKey
                            ? 'border-rose-500 bg-rose-600 text-white'
                            : 'border-zinc-800 bg-zinc-950/80 text-zinc-300 hover:text-white'
                        }`}
                      >
                        {gLabel}
                      </button>
                    ))}
                  </div>
                </div>

                {(() => {
                  const trendingIdx = slidingShelves.findIndex((s) => /Trending New Releases/i.test(s.title));
                  const splitAt = Math.min(
                    visibleShelfCount,
                    trendingIdx >= 0 ? trendingIdx + 1 : Math.min(1, slidingShelves.length)
                  );
                  const renderShelf = (shelf: (typeof slidingShelves)[number]) => (
                    <CinemaCarouselShelf
                      key={shelf.title}
                      title={shelf.title}
                      items={shelf.items}
                      activeVideoId={activeVideoId}
                      watchlistIds={watchlistIds}
                      watchlistSet={watchlistSet}
                      dataSaver={effectiveDataSaver}
                      variant={shelf.variant}
                      forceAutoSlide={Boolean(shelf.forceAutoSlide)}
                      rankedTop10={Boolean(shelf.rankedTop10)}
                      rankedCount={shelf.rankedCount}
                      maxItems={shelf.maxItems}
                      onPlay={handleSelectVideo}
                      onToggleSave={handleToggleSave}
                      onWatchParty={handleStartWatchParty}
                      onDownload={handleQuickDownloadVideo}
                      onRemove={handleRemoveVideo}
                      onViewAll={shelf.onViewAll}
                      onLoadMore={shelf.onLoadMore}
                      loadingMore={shelf.loadingKey ? shelfLoadingMap[shelf.loadingKey] : false}
                    />
                  );
                  return (
                    <>
                      {slidingShelves.slice(0, splitAt).map(renderShelf)}

                      {historyEntries.length > 0 && (
                        <div className="space-y-2">
                          <div className="flex items-center justify-end">
                            <button
                              type="button"
                              onClick={() => setHistoryEntries(clearWatchHistory())}
                              className="text-[11px] text-zinc-400 hover:text-zinc-200 whitespace-nowrap"
                            >
                              Clear History
                            </button>
                          </div>
                          <CinemaCarouselShelf
                            title="Continue Watching"
                            items={continueItems}
                            activeVideoId={activeVideoId}
                            watchlistIds={watchlistIds}
                            watchlistSet={watchlistSet}
                            dataSaver={effectiveDataSaver}
                            variant="continue"
                            progressMap={continueProgressMap}
                            onPlay={handleContinuePlay}
                            onToggleSave={handleToggleSave}
                            onWatchParty={handleStartWatchParty}
                            onDownload={handleQuickDownloadVideo}
                            onRemove={handleRemoveVideo}
                          />
                        </div>
                      )}

                      {visibleShelfCount > splitAt &&
                        slidingShelves.slice(splitAt, visibleShelfCount).map(renderShelf)}
                    </>
                  );
                })()}

                {visibleShelfCount < slidingShelves.length && (
                  <div ref={shelfSentinelRef} className="h-6 w-full" aria-hidden="true" />
                )}

                {customShelfItems.length > 0 && (
                  <CinemaCarouselShelf
                    title="Your Added Streams"
                    items={customShelfItems}
                    activeVideoId={activeVideoId}
                    watchlistIds={watchlistIds}
                    watchlistSet={watchlistSet}
                    dataSaver={effectiveDataSaver}
                    variant="poster"
                    onPlay={handleSelectVideo}
                    onToggleSave={handleToggleSave}
                    onWatchParty={handleStartWatchParty}
                    onDownload={handleQuickDownloadVideo}
                    onRemove={handleRemoveVideo}
                    onViewAll={() => setCategoryFilter('Custom')}
                  />
                )}

                <TbcplDirectoryHub />
              </div>
            ) : focusedExplorerView !== 'none' ? null : filteredVideos.length > 0 ? (
              <div className="space-y-4">
                <section
                  aria-label="Stream catalog grid"
                  className="grid grid-cols-2 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 sm:gap-5"
                >
                  {filteredVideos.slice(0, visibleGridLimit).map((video) => (
                    <VideoCard
                      key={video.id}
                      video={video}
                      isActive={activeVideoId === video.id}
                      isSaved={watchlistSet.has(video.id)}
                      dataSaver={effectiveDataSaver}
                      onPlay={handleSelectVideo}
                      onToggleSave={handleToggleSave}
                      onWatchParty={handleStartWatchParty}
                      onDownload={handleQuickDownloadVideo}
                      onRemove={video.isCustom ? handleRemoveVideo : undefined}
                    />
                  ))}
                </section>
                {filteredVideos.length > visibleGridLimit && (
                  <div className="flex justify-center pt-1">
                    <button
                      type="button"
                      onClick={() => setVisibleGridLimit((prev) => prev + 36)}
                      className="cp-btn-primary inline-flex min-h-[42px] items-center gap-2 rounded-xl px-6 py-2 text-xs font-semibold"
                    >
                      Load More Movies ({filteredVideos.length - visibleGridLimit} remaining)
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <section className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-10 text-center space-y-3">
                <p className="text-sm font-medium text-zinc-200">
                  {isWatchlistView
                    ? 'Your saved watchlist is empty.'
                    : 'No streams matched your current filter.'}
                </p>
                <p className="text-xs text-zinc-400 max-w-md mx-auto">
                  {isWatchlistView
                    ? 'Tap Save on any movie, live cricket stream, news channel, or song.'
                    : 'Clear your search query or explore live cricket, news, and movies below.'}
                </p>
                <div className="pt-2 flex flex-wrap justify-center gap-3">
                  {isWatchlistView ? (
                    <button
                      type="button"
                      onClick={() => setActiveTab('browse')}
                      className="min-h-[44px] rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500"
                    >
                      Discover Streams
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setSearchQuery('');
                          setCategoryFilter('All');
                        }}
                        className="min-h-[44px] rounded-xl bg-zinc-800 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-700"
                      >
                        Clear Search
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRequestTitle(searchQuery.trim());
                          setRequestFeedback(null);
                          setRequestModalOpen(true);
                          loadMovieRequests();
                        }}
                        className="min-h-[44px] rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500"
                      >
                        Request &ldquo;{searchQuery.trim() || 'Movie'}&rdquo;
                      </button>
                    </>
                  )}
                </div>
              </section>
            )}

            {/* Unified Live Broadcast & On-Demand Explorer */}
            {activeTab === 'browse' && focusedExplorerView !== 'trending_only' && (
              <section
                ref={explorerSectionRef}
                aria-label="Live Cricket, News, Movies and Music Explorer"
                className="rounded-3xl border border-white/[0.08] cp-card-surface p-4 sm:p-6 space-y-5"
              >
                {focusedExplorerView === 'none' && (
                <div className="flex flex-col gap-3 border-b border-white/[0.07] pb-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="h-5 w-1 rounded-full bg-gradient-to-b from-rose-500 to-amber-500" aria-hidden="true" />
                      <h2 className="font-display text-base sm:text-lg font-bold text-white">
                        Broadcast &amp; On-Demand Studio
                      </h2>
                    </div>
                    <span className="text-[11px] text-zinc-400">
                      {effectiveDataSaver ? 'Kam Net Mode active' : 'Direct Clean Player'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
                    <button
                      type="button"
                      onClick={() => setExplorerMode('cricket')}
                      className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                        explorerMode === 'cricket' ? 'cp-btn-primary' : 'cp-btn-glass text-zinc-300'
                      }`}
                    >
                      <Trophy className="h-4 w-4" aria-hidden="true" />
                      <span>Live Cricket</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setExplorerMode('news');
                        if (newsStreams.length === 0) void loadLiveHub(newsSection, '', 1, false);
                      }}
                      className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                        explorerMode === 'news' ? 'cp-btn-primary' : 'cp-btn-glass text-zinc-300'
                      }`}
                    >
                      <Radio className="h-4 w-4" aria-hidden="true" />
                      <span>Live News 24x7</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setExplorerMode('tvshows');
                        if (tvShowStreams.length === 0) void loadTvShows(tvShowCat, '', 1, false);
                      }}
                      className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                        explorerMode === 'tvshows' ? 'cp-btn-primary' : 'cp-btn-glass text-zinc-300'
                      }`}
                    >
                      <Tv className="h-4 w-4" aria-hidden="true" />
                      <span>TV Shows &amp; Bigg Boss</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setExplorerMode('study');
                        if (studyStreams.length === 0) void loadStudyStreams(studyCat, '', 1, false);
                      }}
                      className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                        explorerMode === 'study' ? 'cp-btn-primary' : 'cp-btn-glass text-zinc-300'
                      }`}
                    >
                      <GraduationCap className="h-4 w-4" aria-hidden="true" />
                      <span>Study &amp; Live Classes</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setExplorerMode('worldtv');
                        if (worldTvStreams.length === 0) void loadWorldTv(worldTvCat, '', 1, false);
                      }}
                      className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                        explorerMode === 'worldtv' ? 'cp-btn-primary' : 'cp-btn-glass text-zinc-300'
                      }`}
                    >
                      <Globe className="h-4 w-4" aria-hidden="true" />
                      <span>World Live TV</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setExplorerMode('movies')}
                      className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                        explorerMode === 'movies' ? 'cp-btn-primary' : 'cp-btn-glass text-zinc-300'
                      }`}
                    >
                      <Film className="h-4 w-4" aria-hidden="true" />
                      <span>Hindi Dub Movies</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setExplorerMode('songs')}
                      className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                        explorerMode === 'songs' ? 'cp-btn-primary' : 'cp-btn-glass text-zinc-300'
                      }`}
                    >
                      <Music className="h-4 w-4" aria-hidden="true" />
                      <span>Hindi &amp; Bhojpuri Songs</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setExplorerMode('freemovies');
                        if (dmMovies.length === 0) void loadFreeMovies('hindi', '', 1, false);
                      }}
                      className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                        explorerMode === 'freemovies' ? 'cp-btn-primary' : 'cp-btn-glass text-zinc-300'
                      }`}
                    >
                      <Tv className="h-4 w-4" aria-hidden="true" />
                      <span>Free Cinema Hub</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setExplorerMode('peertube');
                        if (peertubeVideos.length === 0) void loadPeerTubeVideos('all', '', 1, false);
                      }}
                      className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                        explorerMode === 'peertube' ? 'cp-btn-primary' : 'cp-btn-glass text-zinc-300'
                      }`}
                    >
                      <Clapperboard className="h-4 w-4" aria-hidden="true" />
                      <span>Indie Cinema</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setExplorerMode('archive');
                        if (iaMovies.length === 0) void loadArchiveMovies('', 1, false, iaCollection);
                      }}
                      className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                        explorerMode === 'archive' ? 'cp-btn-primary' : 'cp-btn-glass text-zinc-300'
                      }`}
                    >
                      <Globe className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {iaNumFound > 0
                          ? `${iaNumFound.toLocaleString()}+ Cinema Archive`
                          : '500,000+ Cinema Archive'}
                      </span>
                    </button>
                  </div>
                </div>
                )}

                {/* EXPLORER 1: LIVE CRICKET & CRICKET NEWS */}
                {explorerMode === 'cricket' && (
                  <div className="space-y-4">
                    {/* Live Cricket & IPL Match Center Scoreboard */}
                    <div className="rounded-2xl border border-emerald-500/30 bg-gradient-to-br from-emerald-950/35 via-zinc-950 to-zinc-950 p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="space-y-0.5">
                          <h3 className="text-sm font-bold text-white flex items-center gap-2">
                            <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" />
                            <span>Live Cricket &amp; IPL Match Center</span>
                          </h3>
                          <p className="text-[11px] text-zinc-400">
                            Real-time live scores, scorecards &amp; free Sports TV. Paid JioHotstar/Star Sports IPL telecasts require official rights &amp; subscription.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void loadCricketMatchCenter()}
                          disabled={cricketCenterLoading}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 text-xs font-semibold text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${cricketCenterLoading ? 'animate-spin' : ''}`}
                            aria-hidden="true"
                          />
                          <span>{cricketCenterLoading ? 'Updating...' : 'Refresh Scores'}</span>
                        </button>
                      </div>

                      {cricketLiveCenter && cricketLiveCenter.matches.length > 0 ? (
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                          {cricketLiveCenter.matches.slice(0, 9).map((m) => {
                            const isSelected = selectedCricketMatch?.id === m.id;
                            return (
                              <div
                                key={`${m.leagueId}-${m.id}`}
                                className={`rounded-xl border p-3 transition-colors space-y-2 ${
                                  isSelected
                                    ? 'border-emerald-500 bg-emerald-950/30'
                                    : 'border-zinc-800/90 bg-zinc-900/75 hover:border-zinc-700'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2 text-[11px]">
                                  <span className="truncate font-semibold text-zinc-300">
                                    {m.isIpl ? `IPL / WPL · ${m.leagueName}` : m.leagueName}
                                  </span>
                                  <span
                                    className={`shrink-0 rounded px-1.5 py-0.5 font-semibold uppercase ${
                                      m.status === 'live'
                                        ? 'bg-rose-600/25 text-rose-300'
                                        : m.status === 'upcoming'
                                        ? 'bg-sky-600/20 text-sky-300'
                                        : 'bg-zinc-800 text-zinc-400'
                                    }`}
                                  >
                                    {m.status === 'live' ? 'LIVE' : m.status}
                                  </span>
                                </div>

                                <div className="space-y-1.5">
                                  {m.competitors.map((team, tIdx) => (
                                    <div
                                      key={`${m.id}-t-${tIdx}`}
                                      className="flex items-center justify-between gap-2 text-xs"
                                    >
                                      <span className="inline-flex items-center gap-1.5 font-semibold text-white truncate">
                                        {team.logo && (
                                          <img
                                            src={team.logo}
                                            alt={team.abbreviation}
                                            className="h-4 w-4 rounded-full object-contain bg-zinc-800"
                                            referrerPolicy="no-referrer"
                                          />
                                        )}
                                        <span className="truncate">{team.name}</span>
                                      </span>
                                      <span className="font-mono-tabular font-bold text-emerald-300 shrink-0">
                                        {team.score || '—'}
                                      </span>
                                    </div>
                                  ))}
                                </div>

                                <p className="text-[11px] text-zinc-400 line-clamp-1">
                                  {m.summary || m.statusDetail}
                                </p>

                                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                  <button
                                    type="button"
                                    disabled={liveWatchLoadingId === m.id}
                                    onClick={() => void handleWatchLiveCricketMatch(m)}
                                    className="flex-1 min-h-[32px] rounded-lg bg-emerald-600 px-2.5 text-[11px] font-bold text-white hover:bg-emerald-500 disabled:opacity-60 whitespace-nowrap"
                                  >
                                    {liveWatchLoadingId === m.id ? 'Finding Live...' : 'Watch Live'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void loadCricketMatchDetail(m)}
                                    className="flex-1 min-h-[32px] rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 text-[11px] font-semibold text-zinc-200 hover:bg-zinc-800 whitespace-nowrap"
                                  >
                                    {isSelected ? 'Hide Score' : 'Scorecard'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setCricketSection('cricket_highlights');
                                      setCricketSearch(m.shortName);
                                      void loadLiveHub('cricket_highlights', m.shortName, 1, false);
                                    }}
                                    className="min-h-[32px] rounded-lg bg-rose-600/90 px-2.5 text-[11px] font-semibold text-white hover:bg-rose-500 whitespace-nowrap"
                                  >
                                    Clips
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-xs text-zinc-400">
                          {cricketCenterLoading
                            ? 'Fetching live IPL & international cricket scores...'
                            : 'Tap Refresh Scores to load latest live matches.'}
                        </p>
                      )}

                      {selectedCricketMatch && (
                        <div className="rounded-xl border border-zinc-800 bg-zinc-950/95 p-3.5 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-2">
                            <div>
                              <p className="text-xs font-bold text-white">
                                {selectedCricketMatch.name}
                              </p>
                              <p className="text-[11px] text-zinc-400">
                                {cricketMatchDetail?.venue || selectedCricketMatch.leagueName}
                                {cricketMatchDetail?.statusDetail ? ` · ${cricketMatchDetail.statusDetail}` : ''}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedCricketMatch(null);
                                setCricketMatchDetail(null);
                              }}
                              className="text-xs text-zinc-400 hover:text-white"
                            >
                              Close
                            </button>
                          </div>

                          {cricketMatchDetailLoading ? (
                            <div className="flex items-center gap-2 py-4 text-xs text-zinc-400">
                              <Loader2 className="h-4 w-4 animate-spin text-emerald-400" aria-hidden="true" />
                              <span>Loading full live scorecard...</span>
                            </div>
                          ) : cricketMatchDetail && cricketMatchDetail.matchcards.length > 0 ? (
                            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                              {cricketMatchDetail.matchcards.slice(0, 4).map((card, idx) => (
                                <div key={`mc-${idx}`} className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-2.5 space-y-1.5">
                                  <p className="text-[11px] font-semibold text-emerald-300">
                                    {card.headline}
                                  </p>
                                  <div className="overflow-x-auto">
                                    <table className="w-full text-left text-[11px] font-mono-tabular">
                                      <tbody className="divide-y divide-zinc-800/70">
                                        {card.players.slice(0, 8).map((p, pIdx) => (
                                          <tr key={`pl-${pIdx}`}>
                                            <td className="py-1 pr-2 font-sans text-zinc-200 truncate max-w-[130px]">
                                              {p.name}
                                              {p.dismissal && (
                                                <span className="block text-[10px] text-zinc-500 truncate">
                                                  {p.dismissal}
                                                </span>
                                              )}
                                            </td>
                                            {p.runs !== undefined ? (
                                              <>
                                                <td className="py-1 px-1.5 font-semibold text-white">
                                                  {p.runs}({p.balls ?? '-'})
                                                </td>
                                                <td className="py-1 px-1.5 text-zinc-400">
                                                  4s:{p.fours ?? 0} 6s:{p.sixes ?? 0}
                                                </td>
                                                <td className="py-1 pl-1.5 text-right text-zinc-400">
                                                  SR {p.sr ?? '-'}
                                                </td>
                                              </>
                                            ) : (
                                              <>
                                                <td className="py-1 px-1.5 text-zinc-300">
                                                  {p.overs ?? '-'} ov
                                                </td>
                                                <td className="py-1 px-1.5 font-semibold text-emerald-300">
                                                  {p.wickets ?? 0}/{p.conceded ?? 0}
                                                </td>
                                                <td className="py-1 pl-1.5 text-right text-zinc-400">
                                                  Econ {p.econ ?? '-'}
                                                </td>
                                              </>
                                            )}
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <p className="text-xs text-zinc-400">
                              {cricketMatchDetail?.note ||
                                cricketMatchDetail?.statusDetail ||
                                'Detailed batting/bowling scorecard opens once innings begins.'}
                            </p>
                          )}
                        </div>
                      )}
                    </div>

                    {/* 24x7 Verified Free Live Cricket & All-Country Sports TV Channels (collapsed in strict Cricket-only view) */}
                    {(ottShelves.cricketLiveTv?.length ?? 0) > 0 && (
                      focusedExplorerView === 'cricket_only' && !showCricketTvDrawer ? (
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() => setShowCricketTvDrawer(true)}
                            className="min-h-[32px] rounded-xl border border-zinc-700 bg-zinc-900 px-3 text-[11px] font-semibold text-zinc-300 hover:text-white"
                          >
                            Show 24x7 Sports TV Channels ({ottShelves.cricketLiveTv?.length})
                          </button>
                        </div>
                      ) : (
                      <div className="rounded-2xl border border-rose-500/25 bg-zinc-950/80 p-3.5 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-bold text-white flex items-center gap-2">
                            <span className="h-2 w-2 rounded-full bg-rose-500 animate-pulse" aria-hidden="true" />
                            <span>All-Country Free Live Cricket &amp; Sports TV (Direct HLS)</span>
                          </p>
                          <div className="flex items-center gap-2">
                            <span className="font-mono-tabular text-[11px] text-emerald-400">
                              {ottShelves.cricketLiveTv?.length} Live Channels
                            </span>
                            {focusedExplorerView === 'cricket_only' && (
                              <button
                                type="button"
                                onClick={() => setShowCricketTvDrawer(false)}
                                className="rounded-lg border border-zinc-700 px-2 py-0.5 text-[10px] font-semibold text-zinc-300 hover:text-white"
                              >
                                Hide
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                          {(
                            [
                              ['ALL', 'All Countries'],
                              ['India', 'India'],
                              ['Australia', 'Australia'],
                              ['England', 'England & UK'],
                              ['Pakistan', 'Pakistan'],
                              ['Bangladesh', 'Bangladesh'],
                              ['Sri Lanka', 'Sri Lanka'],
                              ['South Africa', 'South Africa'],
                              ['New Zealand', 'New Zealand'],
                              ['Global', 'UAE / USA / Global'],
                            ] as const
                          ).map(([cKey, cLabel]) => (
                            <button
                              key={`crk-country-${cKey}`}
                              type="button"
                              onClick={() => setCricketCountryFilter(cKey)}
                              className={`min-h-[28px] rounded-lg border px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                                cricketCountryFilter === cKey
                                  ? 'border-emerald-400 bg-emerald-600 text-white'
                                  : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-100'
                              }`}
                            >
                              {cLabel}
                            </button>
                          ))}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {sortCricketIndiaFirst(ottShelves.cricketLiveTv ?? [])
                            .filter((ch) => {
                              if (cricketCountryFilter === 'ALL') return true;
                              const hay = `${ch.title} ${ch.channel} ${ch.description}`.toLowerCase();
                              if (cricketCountryFilter === 'Global') {
                                return /global|uae|usa|canada|west indies|zimbabwe|ireland|netherlands|malaysia|singapore/i.test(hay);
                              }
                              return hay.includes(cricketCountryFilter.toLowerCase());
                            })
                            .map((ch) => (
                            <button
                              key={`crk-tv-${ch.id}`}
                              type="button"
                              onClick={() => handleSelectVideo(ch)}
                              className={`inline-flex min-h-[36px] items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-all ${
                                activeVideoId === ch.id
                                  ? 'border-rose-500 bg-rose-600 text-white'
                                  : 'border-zinc-800 bg-zinc-900 text-zinc-200 hover:border-rose-500/60 hover:text-white'
                              }`}
                            >
                              <Play className="h-3.5 w-3.5 fill-current text-rose-400" aria-hidden="true" />
                              <span>{sanitizeDisplayTitle(ch.title)}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                      )
                    )}

                    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            ['cricket_live', 'Live Sports TV & Matches'],
                            ['cricket_highlights', 'Match Highlights'],
                            ['cricket_news', 'Cricket News Desk'],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              setCricketSection(key);
                              setCricketSearch('');
                              void loadLiveHub(key, '', 1, false);
                            }}
                            className={`min-h-[34px] rounded-lg border px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                              cricketSection === key
                                ? 'border-rose-500 bg-rose-600 text-white'
                                : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:bg-zinc-800'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void loadLiveHub(cricketSection, cricketSearch, 1, false);
                        }}
                        className="flex items-center gap-2 w-full md:w-auto"
                      >
                        <input
                          type="search"
                          value={cricketSearch}
                          onChange={(e) => setCricketSearch(e.target.value)}
                          placeholder="Search match, team, IPL, T20, Virat..."
                          aria-label="Search cricket streams"
                          className="flex-1 md:w-64 min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={cricketLoading}
                          className="min-h-[38px] rounded-xl bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
                        >
                          {cricketLoading ? 'Loading...' : 'Find'}
                        </button>
                      </form>
                    </div>

                    {cricketError && (
                      <p className="text-xs text-amber-400" role="alert">
                        {cricketError}
                      </p>
                    )}

                    {cricketLoading && cricketStreams.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
                        <Loader2 className="h-4 w-4 animate-spin text-rose-500" aria-hidden="true" />
                        <span>Tuning live cricket broadcasts &amp; highlights...</span>
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 sm:gap-5">
                          {(cricketSection === 'cricket_live' && !cricketSearch.trim()
                            ? (() => {
                                const realLive = liveSportsStreams.filter(
                                  (v) =>
                                    !isYoutubeLegacyItem(v) &&
                                    !v.id.startsWith('sport-fb-') &&
                                    (v.category === 'Live Cricket' || /cricket/i.test(`${v.title} ${v.channel}`))
                                );
                                return sortCricketIndiaFirst(
                                  realLive.length > 0 ? realLive : FALLBACK_LIVE_CRICKET_MATCHES
                                );
                              })()
                            : sortCricketIndiaFirst(cricketStreams.filter((v) => !isYoutubeLegacyItem(v)))
                          ).map((item) => (
                            <VideoCard
                              key={`cric-${item.id}`}
                              video={item}
                              isActive={activeVideoId === item.id}
                              isSaved={watchlistIds.includes(item.id)}
                              dataSaver={effectiveDataSaver}
                              onPlay={handleSelectVideo}
                              onToggleSave={(id) => {
                                if (!videos.some((x) => x.id === id)) {
                                  setVideos((prev) => [...prev, item]);
                                }
                                handleToggleSave(id);
                              }}
                              onWatchParty={handleStartWatchParty}
                            />
                          ))}
                        </div>

                        {cricketHasMore && (
                          <div className="flex justify-center pt-2">
                            <button
                              type="button"
                              disabled={cricketLoading}
                              onClick={() =>
                                void loadLiveHub(
                                  cricketSection,
                                  cricketSearch,
                                  cricketPage + 1,
                                  true
                                )
                              }
                              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-5 py-2.5 text-xs font-semibold text-white hover:bg-zinc-700 disabled:opacity-50"
                            >
                              {cricketLoading ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                  <span>Loading Page {cricketPage + 1}...</span>
                                </>
                              ) : (
                                <span>
                                  Load More Cricket ({cricketStreams.length} loaded · Page{' '}
                                  {cricketPage})
                                </span>
                              )}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* EXPLORER 2: 24x7 LIVE NEWS (HINDI, WORLD, BUSINESS) */}
                {explorerMode === 'news' && (
                  <div className="space-y-4">
                    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            ['news_hindi', 'Hindi Live News 24x7'],
                            ['news_world', 'World Live News'],
                            ['news_business', 'Business & Market Live'],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              setNewsSection(key);
                              setNewsSearch('');
                              void loadLiveHub(key, '', 1, false);
                            }}
                            className={`min-h-[34px] rounded-lg border px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                              newsSection === key
                                ? 'border-rose-500 bg-rose-600 text-white'
                                : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:bg-zinc-800'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void loadLiveHub(newsSection, newsSearch, 1, false);
                        }}
                        className="flex items-center gap-2 w-full md:w-auto"
                      >
                        <input
                          type="search"
                          value={newsSearch}
                          onChange={(e) => setNewsSearch(e.target.value)}
                          placeholder="Search breaking news topic (e.g. Budget, Election, Tech)..."
                          aria-label="Search live news streams"
                          className="flex-1 md:w-64 min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={newsLoading}
                          className="min-h-[38px] rounded-xl bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
                        >
                          {newsLoading ? 'Loading...' : 'Find'}
                        </button>
                      </form>
                    </div>

                    {newsError && (
                      <p className="text-xs text-amber-400" role="alert">
                        {newsError}
                      </p>
                    )}

                    {newsLoading && newsStreams.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
                        <Loader2 className="h-4 w-4 animate-spin text-rose-500" aria-hidden="true" />
                        <span>Connecting 24x7 live news bulletins...</span>
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 sm:gap-5">
                          {newsStreams.map((item) => (
                            <VideoCard
                              key={`news-${item.id}`}
                              video={item}
                              isActive={activeVideoId === item.id}
                              isSaved={watchlistIds.includes(item.id)}
                              dataSaver={effectiveDataSaver}
                              onPlay={handleSelectVideo}
                              onToggleSave={(id) => {
                                if (!videos.some((x) => x.id === id)) {
                                  setVideos((prev) => [...prev, item]);
                                }
                                handleToggleSave(id);
                              }}
                              onWatchParty={handleStartWatchParty}
                            />
                          ))}
                        </div>

                        {newsHasMore && (
                          <div className="flex justify-center pt-2">
                            <button
                              type="button"
                              disabled={newsLoading}
                              onClick={() =>
                                void loadLiveHub(newsSection, newsSearch, newsPage + 1, true)
                              }
                              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-5 py-2.5 text-xs font-semibold text-white hover:bg-zinc-700 disabled:opacity-50"
                            >
                              {newsLoading ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                  <span>Loading Page {newsPage + 1}...</span>
                                </>
                              ) : (
                                <span>
                                  Load More News Streams ({newsStreams.length} loaded · Page{' '}
                                  {newsPage})
                                </span>
                              )}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* EXPLORER 2B: LIVE TV SHOWS (BIGG BOSS, KAPIL COMEDY LIVE, CID, COMEDY, SERIALS) */}
                {explorerMode === 'tvshows' && (
                  <div className="space-y-4">
                    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            ['all', 'All TV Shows'],
                            ['live', '24x7 Comedy Live'],
                            ['biggboss', 'Bigg Boss'],
                            ['kapil', 'Kapil Sharma Show'],
                            ['cid', 'CID & Crime Patrol'],
                            ['comedy', 'Comedy & TMKOC'],
                            ['reality', 'Reality Shows'],
                            ['serials', 'Hindi Serials'],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              setTvShowCat(key);
                              setTvShowSearch('');
                              void loadTvShows(key, '', 1, false);
                            }}
                            className={`min-h-[34px] rounded-lg border px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                              tvShowCat === key
                                ? 'border-rose-500 bg-rose-600 text-white'
                                : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:bg-zinc-800'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void loadTvShows(tvShowCat, tvShowSearch, 1, false);
                        }}
                        className="flex items-center gap-2 w-full md:w-auto"
                      >
                        <input
                          type="search"
                          value={tvShowSearch}
                          onChange={(e) => setTvShowSearch(e.target.value)}
                          placeholder="Search Bigg Boss, Kapil, CID, episode..."
                          aria-label="Search TV Shows"
                          className="flex-1 md:w-64 min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={tvShowLoading}
                          className="min-h-[38px] rounded-xl bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
                        >
                          {tvShowLoading ? 'Loading...' : 'Find'}
                        </button>
                      </form>
                    </div>

                    {tvShowError && (
                      <p className="text-xs text-amber-400" role="alert">
                        {tvShowError}
                      </p>
                    )}

                    {tvShowLoading && tvShowStreams.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
                        <Loader2 className="h-4 w-4 animate-spin text-rose-500" aria-hidden="true" />
                        <span>Loading Bigg Boss, Kapil Comedy Live, CID &amp; TV Shows...</span>
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 sm:gap-5">
                          {tvShowStreams.map((tvItem) => (
                            <VideoCard
                              key={`tv-live-${tvItem.id}`}
                              video={tvItem}
                              isActive={activeVideoId === tvItem.id}
                              isSaved={watchlistIds.includes(tvItem.id)}
                              dataSaver={effectiveDataSaver}
                              onPlay={handleSelectVideo}
                              onToggleSave={(id) => {
                                if (!videos.some((x) => x.id === id)) {
                                  setVideos((prev) => [...prev, tvItem]);
                                }
                                handleToggleSave(id);
                              }}
                              onWatchParty={handleStartWatchParty}
                              onDownload={handleQuickDownloadVideo}
                            />
                          ))}
                        </div>

                        {tvShowHasMore && (
                          <div className="flex justify-center pt-2">
                            <button
                              type="button"
                              disabled={tvShowLoading}
                              onClick={() =>
                                void loadTvShows(tvShowCat, tvShowSearch, tvShowPage + 1, true)
                              }
                              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-5 py-2.5 text-xs font-semibold text-white hover:bg-zinc-700 disabled:opacity-50"
                            >
                              {tvShowLoading ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                  <span>Loading Page {tvShowPage + 1}...</span>
                                </>
                              ) : (
                                <span>
                                  Load More TV Shows ({tvShowStreams.length} loaded · Page {tvShowPage})
                                </span>
                              )}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* EXPLORER 2C: WORLD LIVE TV CHANNELS (ZERO-IFRAME DIRECT HLS VIA IPTV-ORG) */}
                {explorerMode === 'worldtv' && (
                  <div className="space-y-4">
                    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            ['all', 'All India & World TV'],
                            ['movies', '24x7 Movies TV'],
                            ['entertainment', 'Entertainment TV'],
                            ['music', 'Music TV Channels'],
                            ['sports', 'Sports TV'],
                            ['news', 'Live News TV'],
                            ['comedy', 'Comedy TV'],
                            ['kids', 'Kids & Cartoons TV'],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              setWorldTvCat(key);
                              setWorldTvSearch('');
                              void loadWorldTv(key, '', 1, false);
                            }}
                            className={`min-h-[34px] rounded-lg border px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                              worldTvCat === key
                                ? 'border-rose-500 bg-rose-600 text-white'
                                : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:bg-zinc-800'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void loadWorldTv(worldTvCat, worldTvSearch, 1, false);
                        }}
                        className="flex items-center gap-2 w-full md:w-auto"
                      >
                        <input
                          type="search"
                          value={worldTvSearch}
                          onChange={(e) => setWorldTvSearch(e.target.value)}
                          placeholder="Search channel (e.g. Hindi, Movies, Music, DD Sports)..."
                          aria-label="Search World Live TV channels"
                          className="flex-1 md:w-64 min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={worldTvLoading}
                          className="min-h-[38px] rounded-xl bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
                        >
                          {worldTvLoading ? 'Loading...' : 'Find'}
                        </button>
                      </form>
                    </div>

                    {worldTvError && (
                      <p className="text-xs text-amber-400" role="alert">
                        {worldTvError}
                      </p>
                    )}

                    {worldTvLoading && worldTvStreams.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
                        <Loader2 className="h-4 w-4 animate-spin text-rose-500" aria-hidden="true" />
                        <span>Probing &amp; connecting live zero-iframe TV channels...</span>
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 sm:gap-5">
                          {worldTvStreams.map((wtv) => (
                            <VideoCard
                              key={`wtv-${wtv.id}`}
                              video={wtv}
                              isActive={activeVideoId === wtv.id}
                              isSaved={watchlistIds.includes(wtv.id)}
                              dataSaver={effectiveDataSaver}
                              onPlay={handleSelectVideo}
                              onToggleSave={(id) => {
                                if (!videos.some((x) => x.id === id)) {
                                  setVideos((prev) => [...prev, wtv]);
                                }
                                handleToggleSave(id);
                              }}
                              onWatchParty={handleStartWatchParty}
                            />
                          ))}
                        </div>

                        {worldTvHasMore && (
                          <div className="flex justify-center pt-2">
                            <button
                              type="button"
                              disabled={worldTvLoading}
                              onClick={() =>
                                void loadWorldTv(worldTvCat, worldTvSearch, worldTvPage + 1, true)
                              }
                              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-5 py-2.5 text-xs font-semibold text-white hover:bg-zinc-700 disabled:opacity-50"
                            >
                              {worldTvLoading ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                  <span>Loading Page {worldTvPage + 1}...</span>
                                </>
                              ) : (
                                <span>
                                  Load More Live TV ({worldTvStreams.length} loaded · Page {worldTvPage})
                                </span>
                              )}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* EXPLORER 3: HINDI DUBBED MOVIES + NETFLIX/HOTSTAR CATEGORIES + 2016–2027 + A-Z INDEX */}
                {explorerMode === 'movies' && (
                  <div className="space-y-4">
                    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            ['all', 'All Movies'],
                            ['south', 'South Hindi'],
                            ['bollywood', 'Bollywood'],
                            ['webseries', 'Web Series'],
                            ['hollywood', 'Sci-Fi'],
                            ['thriller', 'Crime & Thriller'],
                            ['action', 'Action'],
                            ['comedy', 'Comedy'],
                            ['horror', 'Horror'],
                            ['punjabi', 'Punjabi'],
                            ['bhojpuri_movies', 'Bhojpuri'],
                            ['anime', 'Anime'],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              setMovieCategory(key);
                              setMovieSearch('');
                              void loadHindiMovies(key, '', 1, false, movieLetter, movieSource, movieYear);
                            }}
                            className={`min-h-[34px] rounded-xl px-3.5 py-1 text-xs font-semibold whitespace-nowrap ${
                              movieCategory === key ? 'cp-chip-active' : 'cp-chip'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void loadHindiMovies(movieCategory, movieSearch, 1, false, movieLetter, movieSource, movieYear);
                        }}
                        className="flex items-center gap-2 w-full md:w-auto"
                      >
                        <input
                          type="search"
                          value={movieSearch}
                          onChange={(e) => setMovieSearch(e.target.value)}
                          placeholder="Search movie, actor or genre (Crime, Comedy, Drama)..."
                          aria-label="Search Hindi dubbed movies"
                          className="flex-1 md:w-64 min-h-[38px] rounded-xl border border-white/10 bg-zinc-950/90 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={movieLoading}
                          className="cp-btn-primary min-h-[38px] rounded-xl px-4 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
                        >
                          {movieLoading ? 'Loading...' : 'Find'}
                        </button>
                      </form>
                    </div>

                    {/* Mood / Genre Collections + Year (2016–2027) — Zero Source Names */}
                    <div className="flex flex-col gap-2.5 rounded-2xl border border-white/[0.08] bg-zinc-950/65 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                          {(
                            [
                              { id: 'all-genre', label: 'All Genres', src: 'all' as const, q: '' },
                              { id: 'hindi-dub', label: `Hindi Dub (${hindiDubMovies.length || 'HD'})`, src: 'hindidub' as const, q: '' },
                              { id: 'crime', label: 'Crime', src: 'all' as const, q: 'crime' },
                              { id: 'drama', label: 'Drama', src: 'all' as const, q: 'drama' },
                              { id: 'romance', label: 'Romance', src: 'all' as const, q: 'romance' },
                              { id: 'mystery', label: 'Mystery', src: 'all' as const, q: 'mystery' },
                              { id: 'family', label: 'Family', src: 'all' as const, q: 'family' },
                              { id: 'adventure', label: 'Adventure', src: 'all' as const, q: 'adventure' },
                              { id: 'fantasy', label: 'Fantasy', src: 'all' as const, q: 'fantasy' },
                              { id: 'classic', label: 'Classic HD', src: 'archive' as const, q: '' },
                            ]
                          ).map((chip) => {
                            const active =
                              (chip.q && movieSearch.toLowerCase() === chip.q) ||
                              (!chip.q && movieSource === chip.src && !movieSearch);
                            return (
                              <button
                                key={chip.id}
                                type="button"
                                onClick={() => {
                                  setMovieSource(chip.src);
                                  setMovieSearch(chip.q);
                                  setMovieCategory('all');
                                  void loadHindiMovies('all', chip.q, 1, false, movieLetter, chip.src, movieYear);
                                }}
                                className={`min-h-[32px] rounded-xl px-3 py-1 text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                                  active ? 'cp-chip-active' : 'cp-chip'
                                }`}
                              >
                                {chip.label}
                              </button>
                            );
                          })}
                        </div>

                        <span className="font-mono-tabular text-[11px] text-zinc-400">
                          {liveMovies.length} loaded · {Math.max(500000, movieTotalCount).toLocaleString()}+ indexed
                        </span>
                      </div>

                      {/* 2016–2027 Release Year Filter Bar */}
                      <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pt-0.5" role="navigation" aria-label="2016 to 2027 year filter">
                        {MOVIE_YEARS.map((yr) => {
                          const active = movieYear === yr;
                          return (
                            <button
                              key={`mov-yr-${yr}`}
                              type="button"
                              onClick={() => {
                                setMovieYear(yr);
                                void loadHindiMovies(movieCategory, movieSearch, 1, false, movieLetter, movieSource, yr);
                              }}
                              className={`min-h-[30px] rounded-lg px-2.5 font-mono-tabular text-[11px] font-bold transition-colors shrink-0 ${
                                active
                                  ? 'bg-amber-500 text-zinc-950 shadow'
                                  : 'bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-white'
                              }`}
                            >
                              {yr === 'ALL' ? 'All Years' : yr}
                            </button>
                          );
                        })}
                      </div>

                      {/* A–Z Alphabet Index Bar */}
                      <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pt-1" role="navigation" aria-label="A to Z movie index">
                        {AZ_LETTERS.map((ltr) => {
                          const active = movieLetter === ltr;
                          return (
                            <button
                              key={`mov-az-${ltr}`}
                              type="button"
                              onClick={() => {
                                setMovieLetter(ltr);
                                void loadHindiMovies(movieCategory, movieSearch, 1, false, ltr, movieSource, movieYear);
                              }}
                              className={`min-h-[30px] min-w-[30px] rounded-lg px-2 text-[11px] font-mono-tabular font-bold transition-colors shrink-0 ${
                                active
                                  ? 'bg-rose-600 text-white shadow'
                                  : 'bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-white'
                              }`}
                            >
                              {ltr === 'ALL' ? 'A–Z' : ltr}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {movieError && (
                      <p className="text-xs text-amber-400" role="alert">
                        {movieError}
                      </p>
                    )}

                    {movieLoading && liveMovies.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
                        <Loader2 className="h-4 w-4 animate-spin text-rose-500" aria-hidden="true" />
                        <span>Loading A–Z movies across all sources...</span>
                      </div>
                    ) : liveMovies.length === 0 ? (
                      <div className="rounded-2xl border border-zinc-800 bg-zinc-950/60 p-6 text-center text-xs text-zinc-400 space-y-2">
                        <p>No movies matched &quot;{movieSearch || movieLetter}&quot; in this filter.</p>
                        <button
                          type="button"
                          onClick={() => {
                            setMovieLetter('ALL');
                            setMovieYear('ALL');
                            setMovieSearch('');
                            void loadHindiMovies(movieCategory, '', 1, false, 'ALL', movieSource, 'ALL');
                          }}
                          className="cp-btn-primary inline-flex min-h-[36px] items-center rounded-xl px-4 text-xs font-semibold"
                        >
                          Reset A–Z Filter
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 sm:gap-5">
                          {liveMovies.map((item) => (
                            <VideoCard
                              key={`mov-live-${item.id}`}
                              video={item}
                              isActive={activeVideoId === item.id}
                              isSaved={watchlistIds.includes(item.id)}
                              dataSaver={effectiveDataSaver}
                              onPlay={handleSelectVideo}
                              onToggleSave={(id) => {
                                if (!videos.some((x) => x.id === id)) {
                                  setVideos((prev) => [...prev, item]);
                                }
                                handleToggleSave(id);
                              }}
                              onWatchParty={handleStartWatchParty}
                              onDownload={handleOpenDownloadModal}
                            />
                          ))}
                        </div>

                        {movieHasMore && (
                          <div className="flex justify-center pt-2">
                            <button
                              type="button"
                              disabled={movieLoading}
                              onClick={() =>
                                void loadHindiMovies(
                                  movieCategory,
                                  movieSearch,
                                  moviePage + 1,
                                  true,
                                  movieLetter,
                                  movieSource,
                                  movieYear
                                )
                              }
                              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-5 py-2.5 text-xs font-semibold text-white hover:bg-zinc-700 disabled:opacity-50"
                            >
                              {movieLoading ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                  <span>Loading Page {moviePage + 1}...</span>
                                </>
                              ) : (
                                <span>
                                  Load More Movies ({liveMovies.length} loaded · Page{' '}
                                  {moviePage})
                                </span>
                              )}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* EXPLORER 4: HINDI & BHOJPURI SONGS */}
                {explorerMode === 'songs' && (
                  <div className="space-y-4">
                    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            ['all', 'All Songs'],
                            ['hindi', 'Hindi Songs'],
                            ['bhojpuri', 'Bhojpuri Songs'],
                            ['arijit', 'Arijit Singh'],
                            ['pawan', 'Pawan Singh'],
                            ['khesari', 'Khesari Lal'],
                            ['romantic', 'Romantic'],
                            ['dj', 'DJ Party'],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              setSongCategory(key);
                              setSongSearch('');
                              void loadSongs(key, '', 1, false);
                            }}
                            className={`min-h-[34px] rounded-lg border px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                              songCategory === key
                                ? 'border-rose-500 bg-rose-600 text-white'
                                : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:bg-zinc-800'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void loadSongs(songCategory, songSearch, 1, false);
                        }}
                        className="flex items-center gap-2 w-full md:w-auto"
                      >
                        <input
                          type="search"
                          value={songSearch}
                          onChange={(e) => setSongSearch(e.target.value)}
                          placeholder="Search song, singer (Arijit, Pawan Singh, DJ)..."
                          aria-label="Search Hindi and Bhojpuri songs"
                          className="flex-1 md:w-64 min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={songLoading}
                          className="min-h-[38px] rounded-xl bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
                        >
                          {songLoading ? 'Loading...' : 'Find'}
                        </button>
                      </form>
                    </div>

                    {songError && (
                      <p className="text-xs text-amber-400" role="alert">
                        {songError}
                      </p>
                    )}

                    {songLoading && liveSongs.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
                        <Loader2 className="h-4 w-4 animate-spin text-rose-500" aria-hidden="true" />
                        <span>Loading Hindi &amp; Bhojpuri video songs...</span>
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 sm:gap-5">
                          {liveSongs.map((songItem) => (
                            <VideoCard
                              key={`song-live-${songItem.id}`}
                              video={songItem}
                              isActive={activeVideoId === songItem.id}
                              isSaved={watchlistIds.includes(songItem.id)}
                              dataSaver={effectiveDataSaver}
                              onPlay={handleSelectVideo}
                              onToggleSave={(id) => {
                                if (!videos.some((x) => x.id === id)) {
                                  setVideos((prev) => [...prev, songItem]);
                                }
                                handleToggleSave(id);
                              }}
                              onWatchParty={handleStartWatchParty}
                            />
                          ))}
                        </div>

                        {songHasMore && (
                          <div className="flex justify-center pt-2">
                            <button
                              type="button"
                              disabled={songLoading}
                              onClick={() =>
                                void loadSongs(songCategory, songSearch, songPage + 1, true)
                              }
                              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-5 py-2.5 text-xs font-semibold text-white hover:bg-zinc-700 disabled:opacity-50"
                            >
                              {songLoading ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                  <span>Loading Page {songPage + 1}...</span>
                                </>
                              ) : (
                                <span>
                                  Load More Songs ({liveSongs.length} loaded · Page {songPage})
                                </span>
                              )}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* EXPLORER 4B: LIVE STUDY & CLASSES (LIVE 24x7, UPSC, JEE/NEET, CODING, BOARDS, ENGLISH) */}
                {explorerMode === 'study' && (
                  <div className="space-y-4">
                    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            ['all', 'All Study & Live'],
                            ['live', 'Live Classes 24x7'],
                            ['upsc', 'UPSC & SSC'],
                            ['jeeneet', 'JEE & NEET'],
                            ['coding', 'Coding & AI'],
                            ['boards', 'Class 10 & 12'],
                            ['english', 'English & Math'],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              setStudyCat(key);
                              setStudySearch('');
                              void loadStudyStreams(key, '', 1, false);
                            }}
                            className={`min-h-[34px] rounded-lg border px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                              studyCat === key
                                ? 'border-rose-500 bg-rose-600 text-white'
                                : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:bg-zinc-800'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void loadStudyStreams(studyCat, studySearch, 1, false);
                        }}
                        className="flex items-center gap-2 w-full md:w-auto"
                      >
                        <input
                          type="search"
                          value={studySearch}
                          onChange={(e) => setStudySearch(e.target.value)}
                          placeholder="Search UPSC, Physics, Python, Class 10, Live..."
                          aria-label="Search Study and Live Classes"
                          className="flex-1 md:w-64 min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={studyLoading}
                          className="min-h-[38px] rounded-xl bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
                        >
                          {studyLoading ? 'Loading...' : 'Find'}
                        </button>
                      </form>
                    </div>

                    {studyError && (
                      <p className="text-xs text-amber-400" role="alert">
                        {studyError}
                      </p>
                    )}

                    {studyLoading && studyStreams.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
                        <Loader2 className="h-4 w-4 animate-spin text-rose-500" aria-hidden="true" />
                        <span>Loading Live Study &amp; Classes (UPSC, JEE, Coding, Boards)...</span>
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 sm:gap-5">
                          {studyStreams.map((studyItem) => (
                            <VideoCard
                              key={`study-live-${studyItem.id}`}
                              video={studyItem}
                              isActive={activeVideoId === studyItem.id}
                              isSaved={watchlistIds.includes(studyItem.id)}
                              dataSaver={effectiveDataSaver}
                              onPlay={handleSelectVideo}
                              onToggleSave={(id) => {
                                if (!videos.some((x) => x.id === id)) {
                                  setVideos((prev) => [...prev, studyItem]);
                                }
                                handleToggleSave(id);
                              }}
                              onWatchParty={handleStartWatchParty}
                              onDownload={handleQuickDownloadVideo}
                            />
                          ))}
                        </div>

                        {studyHasMore && (
                          <div className="flex justify-center pt-2">
                            <button
                              type="button"
                              disabled={studyLoading}
                              onClick={() =>
                                void loadStudyStreams(studyCat, studySearch, studyPage + 1, true)
                              }
                              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-5 py-2.5 text-xs font-semibold text-white hover:bg-zinc-700 disabled:opacity-50"
                            >
                              {studyLoading ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                  <span>Loading Page {studyPage + 1}...</span>
                                </>
                              ) : (
                                <span>
                                  Load More Study &amp; Live Classes ({studyStreams.length} loaded · Page{' '}
                                  {studyPage})
                                </span>
                              )}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* EXPLORER 5: FREE CINEMA HUB */}
                {explorerMode === 'freemovies' && (
                  <div className="space-y-4">
                    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            ['hindi', 'Full Hindi Movies'],
                            ['south', 'South Hindi Dubbed'],
                            ['hollywood', 'Hollywood Hindi'],
                            ['bollywood', 'Bollywood Classics'],
                            ['songs', 'Hindi Songs'],
                            ['bhojpuri', 'Bhojpuri Videos'],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              setDmCategory(key);
                              setDmSearch('');
                              void loadFreeMovies(key, '', 1, false);
                            }}
                            className={`min-h-[34px] rounded-lg border px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                              dmCategory === key
                                ? 'border-rose-500 bg-rose-600 text-white'
                                : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:bg-zinc-800'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void loadFreeMovies(dmCategory, dmSearch, 1, false);
                        }}
                        className="flex items-center gap-2 w-full md:w-auto"
                      >
                        <input
                          type="search"
                          value={dmSearch}
                          onChange={(e) => setDmSearch(e.target.value)}
                          placeholder="Search free movies or songs (e.g. Action, Comedy)..."
                          aria-label="Search Free Cinema Hub"
                          className="flex-1 md:w-64 min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={dmLoading}
                          className="min-h-[38px] rounded-xl bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
                        >
                          {dmLoading ? 'Loading...' : 'Find'}
                        </button>
                      </form>
                    </div>

                    {dmError && (
                      <p className="text-xs text-amber-400" role="alert">
                        {dmError}
                      </p>
                    )}

                    {dmLoading && dmMovies.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
                        <Loader2 className="h-4 w-4 animate-spin text-rose-500" aria-hidden="true" />
                        <span>Loading extra free movies...</span>
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 sm:gap-5">
                          {dmMovies.map((dmItem) => (
                            <VideoCard
                              key={`dm-live-${dmItem.id}`}
                              video={dmItem}
                              isActive={activeVideoId === dmItem.id}
                              isSaved={watchlistIds.includes(dmItem.id)}
                              dataSaver={effectiveDataSaver}
                              onPlay={handleSelectVideo}
                              onToggleSave={(id) => {
                                if (!videos.some((x) => x.id === id)) {
                                  setVideos((prev) => [...prev, dmItem]);
                                }
                                handleToggleSave(id);
                              }}
                              onWatchParty={handleStartWatchParty}
                              onDownload={handleOpenDownloadModal}
                            />
                          ))}
                        </div>

                        {dmHasMore && (
                          <div className="flex justify-center pt-2">
                            <button
                              type="button"
                              disabled={dmLoading}
                              onClick={() =>
                                void loadFreeMovies(dmCategory, dmSearch, dmPage + 1, true)
                              }
                              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-5 py-2.5 text-xs font-semibold text-white hover:bg-zinc-700 disabled:opacity-50"
                            >
                              {dmLoading ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                  <span>Loading Page {dmPage + 1}...</span>
                                </>
                              ) : (
                                <span>
                                  Load More Free Movies ({dmMovies.length} loaded · Page {dmPage})
                                </span>
                              )}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* EXPLORER 6: OPENTUBE FEDERATED VIDEO & MOVIES PLATFORM (Direct HLS/MP4 + Clean Iframe) */}
                {explorerMode === 'peertube' && (
                  <div className="space-y-4">
                    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            ['all', 'All Indie'],
                            ['hindi', 'Hindi & Indian'],
                            ['action', 'Action & Thriller'],
                            ['scifi', 'Sci-Fi & Fantasy'],
                            ['animation', 'Animation'],
                            ['documentary', 'Documentary'],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              setPeertubeCat(key);
                              setPeertubeSearch('');
                              void loadPeerTubeVideos(key, '', 1, false);
                            }}
                            className={`min-h-[34px] rounded-xl px-3 py-1 text-xs font-semibold whitespace-nowrap ${
                              peertubeCat === key ? 'cp-chip-active' : 'cp-chip'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void loadPeerTubeVideos(peertubeCat, peertubeSearch, 1, false);
                        }}
                        className="flex items-center gap-2 w-full md:w-auto"
                      >
                        <input
                          type="search"
                          value={peertubeSearch}
                          onChange={(e) => setPeertubeSearch(e.target.value)}
                          placeholder="Search indie movies & videos..."
                          aria-label="Search indie catalog"
                          className="flex-1 md:w-72 min-h-[38px] rounded-xl border border-white/10 bg-zinc-950/90 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={peertubeLoading}
                          className="cp-btn-primary min-h-[38px] rounded-xl px-3.5 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
                        >
                          {peertubeLoading ? 'Loading...' : 'Search'}
                        </button>
                      </form>
                    </div>

                    {peertubeError && (
                      <p className="text-xs text-amber-400" role="alert">
                        {peertubeError}
                      </p>
                    )}

                    {peertubeLoading && peertubeVideos.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
                        <Loader2 className="h-4 w-4 animate-spin text-rose-500" aria-hidden="true" />
                        <span>Loading indie movies...</span>
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 sm:gap-5">
                          {peertubeVideos.map((ptItem) => (
                            <VideoCard
                              key={`pt-live-${ptItem.id}`}
                              video={ptItem}
                              isActive={activeVideoId === ptItem.id}
                              isSaved={watchlistIds.includes(ptItem.id)}
                              dataSaver={effectiveDataSaver}
                              onPlay={handleSelectVideo}
                              onToggleSave={(id) => {
                                if (!videos.some((x) => x.id === id)) {
                                  setVideos((prev) => [...prev, ptItem]);
                                }
                                handleToggleSave(id);
                              }}
                              onWatchParty={handleStartWatchParty}
                              onDownload={handleOpenDownloadModal}
                            />
                          ))}
                        </div>

                        {peertubeHasMore && (
                          <div className="flex justify-center pt-2">
                            <button
                              type="button"
                              disabled={peertubeLoading}
                              onClick={() =>
                                void loadPeerTubeVideos(
                                  peertubeCat,
                                  peertubeSearch,
                                  peertubePage + 1,
                                  true
                                )
                              }
                              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-5 py-2.5 text-xs font-semibold text-white hover:bg-zinc-700 disabled:opacity-50"
                            >
                              {peertubeLoading ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                  <span>Loading Page {peertubePage + 1}...</span>
                                </>
                              ) : (
                                <span>Load More Movies</span>
                              )}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* EXPLORER 7: 22,400+ CINEMA ARCHIVE (A–Z + HD/4K MP4 DOWNLOAD) */}
                {explorerMode === 'archive' && (
                  <div className="space-y-4">
                    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            ['all', 'Feature Films (22k+)'],
                            ['hindi', 'Hindi & Indian'],
                            ['cartoons', 'Cartoons & Anime'],
                            ['scifi', 'Sci-Fi & Noir'],
                            ['world', 'World Cinema'],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => {
                              setIaCollection(key);
                              setIaSearch('');
                              void loadArchiveMovies('', 1, false, key, iaLetter);
                            }}
                            className={`min-h-[34px] rounded-lg border px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                              iaCollection === key
                                ? 'border-rose-500 bg-rose-600 text-white'
                                : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:bg-zinc-800'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void loadArchiveMovies(iaSearch, 1, false, iaCollection, iaLetter);
                        }}
                        className="flex items-center gap-2 w-full md:w-auto"
                      >
                        <input
                          type="search"
                          value={iaSearch}
                          onChange={(e) => setIaSearch(e.target.value)}
                          placeholder="Search 22,000+ movies (e.g. Chaplin, Sci-Fi, Hindi)..."
                          aria-label="Search Cinema Archive"
                          className="flex-1 md:w-72 min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={iaLoading}
                          className="min-h-[38px] rounded-xl bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
                        >
                          {iaLoading ? 'Loading...' : 'Search'}
                        </button>
                      </form>
                    </div>

                    {/* A–Z Alphabet Index Bar for 22,400+ Cinema Archive */}
                    <div className="flex items-center gap-1 overflow-x-auto no-scrollbar rounded-xl border border-white/[0.06] bg-zinc-950/60 p-2" role="navigation" aria-label="Archive A to Z index">
                      {AZ_LETTERS.map((ltr) => {
                        const active = iaLetter === ltr;
                        return (
                          <button
                            key={`ia-az-${ltr}`}
                            type="button"
                            onClick={() => {
                              setIaLetter(ltr);
                              void loadArchiveMovies(iaSearch, 1, false, iaCollection, ltr);
                            }}
                            className={`min-h-[30px] min-w-[30px] rounded-lg px-2 text-[11px] font-mono-tabular font-bold transition-colors shrink-0 ${
                              active
                                ? 'bg-rose-600 text-white shadow'
                                : 'bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-white'
                            }`}
                          >
                            {ltr === 'ALL' ? 'A–Z' : ltr}
                          </button>
                        );
                      })}
                    </div>

                    {iaNumFound > 0 && (
                      <p className="text-xs text-zinc-400">
                        Showing {iaMovies.length} of {iaNumFound.toLocaleString()} free cinema archive titles.
                      </p>
                    )}

                    {iaError && (
                      <p className="text-xs text-amber-400" role="alert">
                        {iaError}
                      </p>
                    )}

                    {iaLoading && iaMovies.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
                        <Loader2 className="h-4 w-4 animate-spin text-rose-500" aria-hidden="true" />
                        <span>Loading Cinema Archive films...</span>
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 sm:gap-5">
                          {iaMovies.map((iaItem) => (
                            <VideoCard
                              key={`ia-live-${iaItem.id}`}
                              video={iaItem}
                              isActive={activeVideoId === iaItem.id}
                              isSaved={watchlistIds.includes(iaItem.id)}
                              dataSaver={effectiveDataSaver}
                              onPlay={handleSelectVideo}
                              onToggleSave={(id) => {
                                if (!videos.some((x) => x.id === id)) {
                                  setVideos((prev) => [...prev, iaItem]);
                                }
                                handleToggleSave(id);
                              }}
                              onWatchParty={handleStartWatchParty}
                              onDownload={handleOpenDownloadModal}
                            />
                          ))}
                        </div>

                        {iaHasMore && (
                          <div className="flex justify-center pt-2">
                            <button
                              type="button"
                              disabled={iaLoading}
                              onClick={() =>
                                void loadArchiveMovies(iaSearch, iaPage + 1, true, iaCollection, iaLetter)
                              }
                              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-5 py-2.5 text-xs font-semibold text-white hover:bg-zinc-700 disabled:opacity-50"
                            >
                              {iaLoading ? (
                                <>
                                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                                  <span>Loading Page {iaPage + 1}...</span>
                                </>
                              ) : (
                                <span>
                                  Load More Movies ({iaMovies.length} / {iaNumFound.toLocaleString()})
                                </span>
                              )}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </main>

      {/* Home Sponsor Banner Ad (controlled by Admin Panel → Ads Manager) */}
      {!systemPipActive &&
        activeTab !== 'reels' &&
        !activeVideoId &&
        adConfig?.enabled &&
        adConfig.bannerEnabled &&
        (adConfig.bannerTitle || adConfig.bannerText || adConfig.bannerImageUrl) && (
          <section
            aria-label="Sponsored Banner"
            className="mx-auto mt-8 w-full max-w-[1440px] px-2.5 sm:px-4"
          >
            <div className="flex flex-col gap-3 rounded-2xl border border-amber-500/25 bg-gradient-to-r from-zinc-900/95 via-zinc-900/80 to-rose-950/40 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-3.5">
                {adConfig.bannerImageUrl && (
                  <img
                    src={adConfig.bannerImageUrl}
                    alt={adConfig.bannerTitle || 'Sponsored'}
                    className="h-14 w-24 shrink-0 rounded-lg object-cover border border-white/10"
                    loading="lazy"
                  />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-300 border border-amber-500/30">
                      Ad
                    </span>
                    {adConfig.bannerTitle && (
                      <h3 className="truncate text-sm font-semibold text-white">
                        {adConfig.bannerTitle}
                      </h3>
                    )}
                  </div>
                  {adConfig.bannerText && (
                    <p className="mt-1 line-clamp-2 text-xs text-zinc-300/90">
                      {adConfig.bannerText}
                    </p>
                  )}
                </div>
              </div>
              {adConfig.bannerCtaText && (
                <a
                  href={adConfig.bannerLinkUrl || '#trending'}
                  onClick={(e) => {
                    const url = (adConfig.bannerLinkUrl || '').trim();
                    if (url === '#admin-ads') {
                      e.preventDefault();
                      openAdminPanel('ads');
                    } else if (!url || url === '#trending') {
                      e.preventDefault();
                      setActiveTab('browse');
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }
                  }}
                  target={
                    adConfig.bannerLinkUrl && /^https?:\/\//i.test(adConfig.bannerLinkUrl)
                      ? '_blank'
                      : undefined
                  }
                  rel={
                    adConfig.bannerLinkUrl && /^https?:\/\//i.test(adConfig.bannerLinkUrl)
                      ? 'noopener noreferrer'
                      : undefined
                  }
                  className="shrink-0 rounded-full bg-rose-600 px-4 py-2 text-center text-xs font-semibold text-white transition hover:bg-rose-500"
                >
                  {adConfig.bannerCtaText}
                </a>
              )}
            </div>
          </section>
        )}

      {/* Quiet Footer + Footer Ad Bar */}
      {!systemPipActive && activeTab !== 'reels' && (
        <footer className="mt-6 w-full border-t border-zinc-900 px-2.5 sm:px-4 py-6 text-xs text-zinc-500 flex flex-col gap-3">
          {adConfig?.enabled && adConfig.footerAdEnabled && adConfig.footerAdText && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800/80 bg-zinc-900/60 px-3.5 py-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-300 border border-amber-500/30">
                  Sponsored
                </span>
                {adConfig.footerAdLinkUrl && /^https?:\/\//i.test(adConfig.footerAdLinkUrl) ? (
                  <a
                    href={adConfig.footerAdLinkUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="truncate text-zinc-200 hover:text-white underline underline-offset-2"
                  >
                    {adConfig.footerAdText}
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => openAdminPanel('ads')}
                    className="truncate text-left text-zinc-200 hover:text-white"
                  >
                    {adConfig.footerAdText}
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => openAdminPanel('ads')}
                className="shrink-0 text-[11px] text-amber-300 hover:text-amber-200 underline underline-offset-2"
              >
                Manage Ads
              </button>
            </div>
          )}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-3">
              <p>CinePulse — Live Cricket, 24x7 News, Cinema, Songs &amp; Group Watch Party.</p>
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={() => openAdminPanel('editor')}
                className="text-left text-zinc-400 hover:text-white underline underline-offset-4 whitespace-nowrap shrink-0"
              >
                Admin Panel &amp; Ads
              </button>
              <button
                type="button"
                onClick={() => setFeedModalOpen(true)}
                className="text-left text-zinc-400 hover:text-zinc-200 underline underline-offset-4 whitespace-nowrap shrink-0"
              >
                Manage Portable JSON Feed
              </button>
            </div>
          </div>
        </footer>
      )}

      {/* Mobile Bottom Navigation Bar matching reference layout */}
      {!systemPipActive && (
      <nav
        aria-label="Mobile navigation"
        className="fixed bottom-0 left-0 right-0 z-40 grid h-15 grid-cols-6 border-t border-white/[0.08] bg-[#060609]/95 backdrop-blur-xl md:hidden"
      >
        <button
          type="button"
          onClick={() => {
            if (activeVideoId) minimizeActivePlayerToPop();
            setActiveTab('browse');
            setCategoryFilter('All');
          }}
          className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[48px] transition-colors ${
            activeTab === 'browse' && categoryFilter === 'All'
              ? 'text-rose-400'
              : 'text-zinc-400'
          }`}
        >
          {activeTab === 'browse' && categoryFilter === 'All' && (
            <span className="absolute top-0 h-0.5 w-7 rounded-full bg-rose-500" aria-hidden="true" />
          )}
          <Home className="h-4.5 w-4.5" aria-hidden="true" />
          <span className="text-[10px] font-semibold">Home</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (activeVideoId) minimizeActivePlayerToPop();
            setActiveTab('browse');
            handleSelectCategoryDock('Hindi Dub', 'movies', { movieCat: 'all' });
          }}
          className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[48px] transition-colors ${
            activeTab === 'browse' && categoryFilter === 'Hindi Dub'
              ? 'text-rose-400'
              : 'text-zinc-400'
          }`}
        >
          {activeTab === 'browse' && categoryFilter === 'Hindi Dub' && (
            <span className="absolute top-0 h-0.5 w-7 rounded-full bg-rose-500" aria-hidden="true" />
          )}
          <Film className="h-4.5 w-4.5" aria-hidden="true" />
          <span className="text-[10px] font-semibold">Movies</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (activeVideoId) minimizeActivePlayerToPop();
            setActiveTab('reels');
          }}
          className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[48px] transition-colors ${
            activeTab === 'reels' ? 'text-rose-400' : 'text-zinc-400'
          }`}
        >
          {activeTab === 'reels' && (
            <span className="absolute top-0 h-0.5 w-7 rounded-full bg-rose-500" aria-hidden="true" />
          )}
          <Clapperboard className="h-4.5 w-4.5" aria-hidden="true" />
          <span className="text-[10px] font-semibold">Reels</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (activeVideoId) minimizeActivePlayerToPop();
            setActiveTab('social');
          }}
          className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[48px] transition-colors ${
            activeTab === 'social' ? 'text-rose-400' : 'text-zinc-400'
          }`}
        >
          {activeTab === 'social' && (
            <span className="absolute top-0 h-0.5 w-7 rounded-full bg-rose-500" aria-hidden="true" />
          )}
          <MessageCircle className="h-4.5 w-4.5" aria-hidden="true" />
          <span className="text-[10px] font-semibold">Chat</span>
          {social.totalUnreadSms > 0 && (
            <span className="font-mono-tabular absolute right-2 top-1.5 rounded-full bg-rose-600 px-1 text-[9px] font-bold leading-tight text-white">
              {social.totalUnreadSms}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            if (activeVideoId) minimizeActivePlayerToPop();
            setActiveTab('party');
          }}
          className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[48px] transition-colors ${
            activeTab === 'party' ? 'text-rose-400' : 'text-zinc-400'
          }`}
        >
          {activeTab === 'party' && (
            <span className="absolute top-0 h-0.5 w-7 rounded-full bg-rose-500" aria-hidden="true" />
          )}
          <Users className="h-4.5 w-4.5" aria-hidden="true" />
          <span className="text-[10px] font-semibold">Party</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (activeVideoId) minimizeActivePlayerToPop();
            setActiveTab('library');
          }}
          className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[48px] transition-colors ${
            activeTab === 'library' ? 'text-rose-400' : 'text-zinc-400'
          }`}
        >
          {activeTab === 'library' && (
            <span className="absolute top-0 h-0.5 w-7 rounded-full bg-rose-500" aria-hidden="true" />
          )}
          <Bookmark className="h-4.5 w-4.5" aria-hidden="true" />
          <span className="text-[10px] font-semibold">Profile</span>
        </button>
      </nav>
      )}

      <AddVideoModal
        isOpen={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        onAddVideo={handleAddVideo}
      />

      <FeedManagerModal
        isOpen={feedModalOpen}
        videos={videos}
        onClose={() => setFeedModalOpen(false)}
        onImportVideos={handleImportVideos}
        onResetDefaults={handleResetDefaults}
      />

      <WhatsAppCallOverlay
        callState={social.callState}
        myUserId={social.me.userId}
        localStream={social.localCallStream}
        remoteStream={social.remoteCallStream}
        micMuted={social.micMuted}
        camOff={social.camOff}
        facingMode={social.facingMode}
        threadMessages={
          social.callState.peer ? social.threads[social.callState.peer.userId] ?? [] : []
        }
        onAccept={social.acceptIncomingCall}
        onDecline={social.declineIncomingCall}
        onEnd={social.endCall}
        onToggleMic={social.toggleCallMic}
        onToggleCam={social.toggleCallCam}
        onFlipCamera={social.flipCallCamera}
        onSendInCallSms={(toUserId, text) => social.sendDirectSms(toUserId, text)}
        onClearNotice={social.clearCallNotice}
      />

      {isMandatoryUpdateActive && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="CinePulse Update Required"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            className="fixed inset-0 z-[99999] flex items-center justify-center bg-black p-5 select-none touch-none"
          >
            <div className="w-full max-w-md rounded-3xl border border-rose-500/60 bg-zinc-950 p-6 sm:p-8 shadow-[0_28px_90px_-12px_rgba(225,29,72,0.65)] space-y-5 text-center">
              <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-2xl border border-rose-500/50 bg-zinc-900 shadow-lg shadow-rose-900/40">
                <OpenFrameEmblem className="h-14 w-14" />
              </div>

              <div className="space-y-2">
                <p className="font-mono-tabular text-xs font-bold uppercase tracking-wider text-rose-400">
                  CinePulse Update · v{latestRelease?.version || 'Latest'}
                </p>
                <h2 className="font-display text-2xl font-bold text-white leading-tight [text-wrap:balance]">
                  {sanitizePublicUpdateTitle(latestRelease?.title)}
                </h2>
                <p className="text-sm text-zinc-300 leading-relaxed">
                  {sanitizePublicUpdateText(
                    latestRelease?.notes,
                    'A new version of CinePulse is required to continue. All movies, live channels, and performance improvements are included.'
                  )}
                </p>
              </div>

              <div className="space-y-2 text-left">
                <div className="flex items-center justify-between text-xs font-mono-tabular text-zinc-300">
                  <span>
                    {otaUpdating
                      ? otaStatusText && !/(?:github|by\d{6,}|7484040420|http)/i.test(otaStatusText)
                        ? otaStatusText
                        : 'Updating CinePulse...'
                      : otaErrorText
                      ? 'Waiting for internet connection...'
                      : 'Ready to install CinePulse update'}
                  </span>
                  <span>{otaUpdating ? `${otaProgressPct}%` : '0%'}</span>
                </div>
                <div className="h-3 w-full overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-rose-600 via-orange-500 to-amber-400 transition-all duration-200"
                    style={{ width: `${otaUpdating ? Math.max(12, otaProgressPct) : 6}%` }}
                  />
                </div>
              </div>

              {otaErrorText && (
                <p
                  role="alert"
                  className="rounded-xl border border-rose-500/40 bg-rose-950/45 px-3.5 py-2.5 text-xs text-rose-200"
                >
                  {sanitizePublicUpdateText(
                    otaErrorText,
                    'Update could not finish. Please check your internet connection and tap Update Now.'
                  )}
                </p>
              )}

              <div className="space-y-2.5 pt-1">
                <button
                  type="button"
                  disabled={otaUpdating}
                  onClick={() => void handleApplyAppUpdate()}
                  className="cp-btn-primary inline-flex min-h-[50px] w-full items-center justify-center gap-2 rounded-2xl px-6 py-3 text-sm font-bold disabled:opacity-70"
                >
                  {otaUpdating ? (
                    <Loader2 className="h-4.5 w-4.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Rocket className="h-4.5 w-4.5" aria-hidden="true" />
                  )}
                  <span>
                    {otaUpdating
                      ? `Updating CinePulse (${otaProgressPct}%)...`
                      : otaErrorText
                      ? 'Retry CinePulse Update'
                      : 'Update CinePulse Now'}
                  </span>
                </button>
              </div>
              <p className="text-[11px] text-zinc-500">
                Please keep CinePulse open until the update finishes completely.
              </p>
            </div>
          </div>
        )}

      {idleAdState.open && !activeVideoId && adConfig?.enabled && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Sponsored Ad"
          className="fixed inset-0 z-[9980] flex items-center justify-center bg-black/95 p-3 sm:p-6"
        >
          <div className="relative w-full max-w-2xl aspect-video overflow-hidden rounded-2xl border border-zinc-800 bg-black shadow-2xl">
            <VastPreRollPlayer
              adConfig={adConfig}
              videoKey={`idle-browse:r${idleAdState.round}`}
              onComplete={(adDisplayed) => {
                if (!adDisplayed && adConfig.admobInterstitialId) {
                  void showNativeAdmobInterstitial().finally(() => {
                    setIdleAdState((prev) => ({ open: false, round: prev.round }));
                  });
                  return;
                }
                setIdleAdState((prev) => ({ open: false, round: prev.round }));
              }}
            />
          </div>
        </div>
      )}

            <DownloadQualityModal
        video={downloadModalVideo}
        onClose={() => setDownloadModalVideo(null)}
        onOfflineVaultChanged={() => setOfflineFiles(listOfflineCopies())}
      />

      {miniPlayer && !activeVideo && (
        <FloatingMiniPlayer
          session={miniPlayer}
          dataSaver={effectiveDataSaver}
          systemPipActive={systemPipActive}
          onExpand={(resumeSec, srvId) => {
            const vid = miniPlayer.video;
            setMiniPlayer(null);
            setActiveTab('browse');
            handleSelectVideo(vid, resumeSec, srvId);
          }}
          onClose={() => setMiniPlayer(null)}
        />
      )}

      {showIntroSplash && !systemPipActive && (
        <NetflixIntroSplash onFinish={() => setShowIntroSplash(false)} />
      )}

      {requestModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Request a Hindi movie"
          className="fixed inset-0 z-[1200] flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4 backdrop-blur-md"
          onClick={(e) => {
            if (e.target === e.currentTarget) setRequestModalOpen(false);
          }}
        >
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl border border-white/10 bg-zinc-950 p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-white">Request Hindi Movie</h2>
                <p className="text-xs text-zinc-400">
                  Jo movie nahi mil rahi uska naam daalo — hamara server search queue me daal dega.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRequestModalOpen(false)}
                aria-label="Close request modal"
                className="flex h-9 w-9 items-center justify-center rounded-xl bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-2.5">
              <input
                type="text"
                value={requestTitle}
                onChange={(e) => setRequestTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSubmitMovieRequest();
                }}
                placeholder="Example: Pushpa 2 Hindi, Jawan, KGF..."
                className="w-full rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
              />
              <div className="flex items-center gap-2">
                {(['Hindi', 'Hindi Dub', 'Web Series'] as const).map((langOpt) => (
                  <button
                    key={langOpt}
                    type="button"
                    onClick={() => setRequestLang(langOpt)}
                    className={`min-h-[34px] flex-1 rounded-xl border px-2 text-xs font-semibold transition-colors ${
                      requestLang === langOpt
                        ? 'border-rose-500 bg-rose-600 text-white'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                    }`}
                  >
                    {langOpt}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={requestSubmitting || requestTitle.trim().length < 2}
                onClick={() => void handleSubmitMovieRequest()}
                className="w-full min-h-[42px] rounded-xl bg-rose-600 text-xs font-bold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                {requestSubmitting ? 'Sending Request…' : 'Send Movie Request'}
              </button>
            </div>

            {requestFeedback && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-200">
                {requestFeedback}
              </div>
            )}

            {recentRequests.length > 0 && (
              <div className="space-y-1.5 border-t border-white/10 pt-3 max-h-44 overflow-y-auto">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Recent Requests
                </p>
                {recentRequests.slice(0, 8).map((req) => (
                  <div
                    key={req.id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-zinc-900/90 px-3 py-2 text-xs"
                  >
                    <span className="truncate font-medium text-zinc-100">{req.title}</span>
                    <span
                      className={`shrink-0 rounded-md px-2 py-0.5 text-[10px] font-bold ${
                        req.status === 'found'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-amber-500/20 text-amber-300'
                      }`}
                    >
                      {req.status === 'found' ? 'Found!' : `Searching (${req.votes})`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {!systemPipActive && <OfflineIndicator />}
    </div>
  );
}
