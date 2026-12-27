import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Loader2, Search, X } from 'lucide-react';
import type { VideoItem } from '../types/video.ts';
import { apiUrl } from '../utils/appRuntime.ts';
import { deduplicateCinemaItems } from '../utils/movieDedupe.ts';
import { VideoCard } from './VideoCard.tsx';

export type OttPlatformId =
  | 'netflix'
  | 'prime'
  | 'appletv'
  | 'jiohotstar'
  | 'crunchyroll'
  | 'zee5'
  | 'mubi'
  | 'sonyliv';

interface OttPlatformDef {
  id: OttPlatformId;
  label: string;
  shortLabel: string;
  matchRe: RegExp;
  apiQueries: string[];
  accentRing: string;
  fallbackMode: 'all' | 'series' | 'anime' | 'classic' | 'sonyliv' | 'hotstar';
}

const OTT_PLATFORMS: OttPlatformDef[] = [
  {
    id: 'netflix',
    label: 'Netflix',
    shortLabel: 'Netflix',
    matchRe: /netflix/i,
    apiQueries: ['netflix'],
    accentRing: 'ring-rose-500/80',
    fallbackMode: 'all',
  },
  {
    id: 'prime',
    label: 'Amazon Prime Video',
    shortLabel: 'Amazon Prime ...',
    matchRe: /prime\s*video|amazon\s*prime|amazon/i,
    apiQueries: ['amazon prime', 'prime'],
    accentRing: 'ring-sky-400/80',
    fallbackMode: 'all',
  },
  {
    id: 'appletv',
    label: 'Apple TV',
    shortLabel: 'Apple TV',
    matchRe: /apple\s*tv|apple\+/i,
    apiQueries: ['apple tv', 'sci-fi'],
    accentRing: 'ring-zinc-300/80',
    fallbackMode: 'series',
  },
  {
    id: 'jiohotstar',
    label: 'JioHotstar',
    shortLabel: 'JioHotstar',
    matchRe: /jio\s*hotstar|hotstar|jio\s*cinema|disney/i,
    apiQueries: ['jiohotstar', 'hotstar'],
    accentRing: 'ring-fuchsia-400/80',
    fallbackMode: 'hotstar',
  },
  {
    id: 'crunchyroll',
    label: 'Crunchyroll',
    shortLabel: 'Crunchyroll',
    matchRe: /crunchyroll|anime|naruto|one\s*piece|attack\s*on\s*titan|jujutsu|demon\s*slayer|dragon\s*ball|animation/i,
    apiQueries: ['anime'],
    accentRing: 'ring-orange-400/80',
    fallbackMode: 'anime',
  },
  {
    id: 'zee5',
    label: 'Zee5',
    shortLabel: 'Zee5',
    matchRe: /zee\s*5|zee5|zee\s*cinema|zee\s*tv/i,
    apiQueries: ['zee5', 'bollywood'],
    accentRing: 'ring-purple-400/80',
    fallbackMode: 'all',
  },
  {
    id: 'mubi',
    label: 'MUBI',
    shortLabel: 'MUBI',
    matchRe: /mubi|classic|criterion|award|festival|drama/i,
    apiQueries: ['classic', 'thriller'],
    accentRing: 'ring-blue-400/80',
    fallbackMode: 'classic',
  },
  {
    id: 'sonyliv',
    label: 'Sony Liv',
    shortLabel: 'Sony Liv',
    matchRe: /sony\s*liv|sonyliv|sony|cid|crime\s*patrol|savdhaan|taarak|kapil|scam|shark\s*tank|indian\s*idol/i,
    apiQueries: ['sonyliv', 'cid'],
    accentRing: 'ring-amber-400/80',
    fallbackMode: 'sonyliv',
  },
];

const AZ_LETTERS = [
  'ALL',
  'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
  'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
];

function PlatformIcon({ id }: { id: OttPlatformId }) {
  switch (id) {
    case 'netflix':
      return (
        <div className="w-full h-full bg-black flex items-center justify-center">
          <svg viewBox="0 0 64 64" className="w-10 h-10 sm:w-12 sm:h-12" aria-hidden="true">
            <path d="M18 8h9v48h-9z" fill="#B20710" />
            <path d="M37 8h9v48h-9z" fill="#B20710" />
            <path d="M18 8h9l19 48h-9z" fill="#E50914" />
          </svg>
        </div>
      );
    case 'prime':
      return (
        <div className="w-full h-full bg-white flex flex-col items-center justify-center px-2">
          <span className="text-[#00A8E1] font-extrabold text-[15px] sm:text-[18px] leading-[0.95] tracking-tight">
            prime
          </span>
          <span className="text-[#00A8E1] font-extrabold text-[15px] sm:text-[18px] leading-[0.95] tracking-tight">
            video
          </span>
          <svg viewBox="0 0 80 16" className="w-11 sm:w-14 h-3 mt-0.5" aria-hidden="true">
            <path
              d="M8 3c18 11 46 11 63 1"
              fill="none"
              stroke="#00A8E1"
              strokeWidth="4.2"
              strokeLinecap="round"
            />
            <path d="M64 1l9 2.5-4.5 7.5" fill="none" stroke="#00A8E1" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      );
    case 'appletv':
      return (
        <div className="w-full h-full bg-gradient-to-b from-zinc-700 via-zinc-900 to-black flex items-center justify-center">
          <div className="flex items-center gap-0.5 text-white">
            <svg viewBox="0 0 24 24" className="w-6 h-6 sm:w-7 sm:h-7 fill-current" aria-hidden="true">
              <path d="M16.5 12.6c0-2.1 1.7-3.1 1.8-3.2-1-1.5-2.5-1.7-3.1-1.7-1.3-.1-2.5.8-3.2.8-.7 0-1.7-.8-2.8-.7-1.4 0-2.8.8-3.5 2.1-1.5 2.6-.4 6.5 1.1 8.6.7 1 1.6 2.2 2.7 2.1 1.1 0 1.5-.7 2.8-.7 1.3 0 1.7.7 2.8.7 1.2 0 1.9-1 2.6-2.1.8-1.2 1.2-2.4 1.2-2.4 0 0-2.4-.9-2.4-3.9zM14.3 6.2c.6-.7 1-1.7.9-2.7-.9 0-1.9.6-2.5 1.3-.5.6-1 1.6-.9 2.6 1 .1 1.9-.5 2.5-1.2z" />
            </svg>
            <span className="font-semibold text-[22px] sm:text-[26px] tracking-tight leading-none">tv</span>
          </div>
        </div>
      );
    case 'jiohotstar':
      return (
        <div className="w-full h-full bg-[linear-gradient(135deg,#0066ff_0%,#3b82f6_30%,#8b5cf6_65%,#ec4899_100%)] flex items-center justify-center">
          <svg viewBox="0 0 64 64" className="w-11 h-11 sm:w-14 sm:h-14" aria-hidden="true">
            <path
              d="M32 6l4 19 16-10-10 16 18 5-18 5 10 15-16-10-4 12-4-12-16 10 10-15-18-5 18-5-10-16 16 10z"
              fill="#FFFFFF"
              opacity="0.96"
            />
          </svg>
        </div>
      );
    case 'crunchyroll':
      return (
        <div className="w-full h-full bg-[#F47521] flex items-center justify-center">
          <svg viewBox="0 0 64 64" className="w-11 h-11 sm:w-14 sm:h-14" aria-hidden="true">
            <circle cx="32" cy="32" r="22" fill="#FFFFFF" />
            <circle cx="37" cy="35" r="15.5" fill="#F47521" />
            <circle cx="34" cy="33" r="6.2" fill="#FFFFFF" />
          </svg>
        </div>
      );
    case 'zee5':
      return (
        <div className="w-full h-full bg-gradient-to-br from-zinc-600 via-zinc-700 to-zinc-800 flex items-center justify-center">
          <span className="text-white font-black text-[28px] sm:text-[34px] tracking-tighter leading-none">
            Z5
          </span>
        </div>
      );
    case 'mubi':
      return (
        <div className="w-full h-full bg-[#001B8E] flex items-center justify-center px-1.5">
          <div className="flex items-center gap-1">
            <span className="text-white font-black text-[13px] sm:text-[15px] tracking-tight leading-none">
              MUBI
            </span>
            <div className="grid grid-cols-3 gap-0.5">
              {Array.from({ length: 7 }).map((_, i) => (
                <span
                  key={i}
                  className={`w-1.5 h-1.5 rounded-full bg-white ${i === 2 ? 'opacity-0' : 'opacity-100'}`}
                />
              ))}
            </div>
          </div>
        </div>
      );
    case 'sonyliv':
      return (
        <div className="w-full h-full bg-[linear-gradient(145deg,#09090f_0%,#1e1b4b_38%,#6d28d9_62%,#ec4899_80%,#f59e0b_100%)] flex flex-col items-center justify-center">
          <span className="text-white font-black text-[12px] sm:text-[14px] tracking-[0.18em] leading-none">
            SONY
          </span>
          <span className="text-[#facc15] font-black text-[26px] sm:text-[32px] leading-[0.88] tracking-tight drop-shadow-[0_2px_6px_rgba(0,0,0,0.65)]">
            liv
          </span>
        </div>
      );
  }
}

interface StreamingInIndiaRowProps {
  allItems: VideoItem[];
  activeVideoId: string | null;
  watchlistSet: Set<string>;
  dataSaver?: boolean;
  selectedId?: OttPlatformId | null;
  onSelectId?: (id: OttPlatformId | null) => void;
  onPlay: (video: VideoItem) => void;
  onToggleSave: (id: string, item?: VideoItem) => void;
  onWatchParty?: (video: VideoItem) => void;
  onDownload?: (video: VideoItem) => void;
  onRemove?: (id: string) => void;
}

function hasPlayableServer(item: VideoItem): boolean {
  if (!item || !Array.isArray(item.servers) || item.servers.length === 0) return false;
  return item.servers.some((s) => {
    const url = (s?.embedUrl || s?.sourceUrl || '').trim();
    return Boolean(url && /^https?:\/\//i.test(url));
  });
}

function getPlayabilityScore(item: VideoItem): number {
  const servers = Array.isArray(item.servers) ? item.servers : [];
  let score = 0;
  if (
    servers.some(
      (s) =>
        s.kind === 'video' ||
        /\.(m3u8|mp4)(\?|$)/i.test(s.sourceUrl || s.embedUrl || '')
    )
  ) {
    score += 40;
  }
  if (servers.some((s) => s.verified || s.healthStatus === 'available')) {
    score += 15;
  }
  const usableCount = servers.filter((s) =>
    /^https?:\/\//i.test((s?.embedUrl || s?.sourceUrl || '').trim())
  ).length;
  score += Math.min(usableCount * 5, 25);
  if (/^tt\d+$/i.test(item.imdbId || '') || item.tmdbId) score += 10;
  if (servers.some((s) => /dailymotion/i.test(s.embedUrl || s.sourceUrl || ''))) score += 8;
  return score;
}

export function StreamingInIndiaRow({
  allItems,
  activeVideoId,
  watchlistSet,
  dataSaver = false,
  selectedId: controlledSelectedId,
  onSelectId,
  onPlay,
  onToggleSave,
  onWatchParty,
  onDownload,
  onRemove,
}: StreamingInIndiaRowProps) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [internalSelectedId, setInternalSelectedId] = useState<OttPlatformId | null>(null);
  const selectedId = controlledSelectedId !== undefined ? controlledSelectedId : internalSelectedId;
  const setSelectedId = useCallback(
    (id: OttPlatformId | null) => {
      if (onSelectId) onSelectId(id);
      if (controlledSelectedId === undefined) setInternalSelectedId(id);
    },
    [onSelectId, controlledSelectedId]
  );

  const [mediaFilter, setMediaFilter] = useState<'all' | 'movies' | 'series' | 'cid'>('all');
  const [letter, setLetter] = useState<string>('ALL');
  const [searchText, setSearchText] = useState<string>('');
  const [remoteItems, setRemoteItems] = useState<VideoItem[]>([]);
  const [loadingRemote, setLoadingRemote] = useState(false);
  const [visibleCount, setVisibleCount] = useState(24);

  const selectedPlatform = useMemo(
    () => OTT_PLATFORMS.find((p) => p.id === selectedId) ?? null,
    [selectedId]
  );

  const scrollRail = useCallback((dir: -1 | 1) => {
    const el = railRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(260, el.clientWidth * 0.72), behavior: 'smooth' });
  }, []);

  // Fetch extra CinePulse catalog items when a platform tile is opened
  useEffect(() => {
    if (!selectedPlatform) {
      setRemoteItems([]);
      return;
    }
    let cancelled = false;
    setLoadingRemote(true);
    setVisibleCount(24);
    const load = async () => {
      try {
        const requests: Promise<VideoItem[]>[] = [];
        const q = searchText.trim();
        const letterQs = letter !== 'ALL' ? `&letter=${encodeURIComponent(letter)}` : '';
        if (selectedPlatform.id === 'sonyliv') {
          requests.push(
            fetch(apiUrl(`/api/tv-shows?cat=cid&page=1${q ? `&q=${encodeURIComponent(q)}` : ''}`), {
              signal: AbortSignal.timeout(7000),
            })
              .then((r) => (r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }))
              .then((d) => d.items ?? [])
              .catch(() => [])
          );
          requests.push(
            fetch(apiUrl(`/api/tv-shows?cat=cid&page=2${q ? `&q=${encodeURIComponent(q)}` : ''}`), {
              signal: AbortSignal.timeout(7000),
            })
              .then((r) => (r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }))
              .then((d) => d.items ?? [])
              .catch(() => [])
          );
          requests.push(
            fetch(apiUrl(`/api/tv-shows?cat=kapil&page=1`), {
              signal: AbortSignal.timeout(6500),
            })
              .then((r) => (r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }))
              .then((d) => d.items ?? [])
              .catch(() => [])
          );
        }
        if (selectedPlatform.id === 'crunchyroll') {
          requests.push(
            fetch(apiUrl(`/api/hdplay/catalog?cat=anime&page=1${letterQs}${q ? `&q=${encodeURIComponent(q)}` : ''}`), {
              signal: AbortSignal.timeout(6500),
            })
              .then((r) => (r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }))
              .then((d) => d.items ?? [])
              .catch(() => [])
          );
        }
        requests.push(
          fetch(
            apiUrl(
              `/api/hdplay/catalog?cat=${
                selectedPlatform.id === 'netflix'
                  ? 'netflix'
                  : selectedPlatform.id === 'jiohotstar'
                  ? 'jiohotstar'
                  : mediaFilter === 'series'
                  ? 'webseries'
                  : 'all'
              }&page=1${letterQs}${q ? `&q=${encodeURIComponent(q)}` : ''}`
            ),
            { signal: AbortSignal.timeout(6500) }
          )
            .then((r) => (r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }))
            .then((d) => d.items ?? [])
            .catch(() => [])
        );
        if (letter !== 'ALL' || q) {
          requests.push(
            fetch(
              apiUrl(`/api/movies/catalog?page=1${letterQs}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
              { signal: AbortSignal.timeout(6500) }
            )
              .then((r) => (r.ok ? (r.json() as Promise<{ items?: VideoItem[] }>) : { items: [] }))
              .then((d) => d.items ?? [])
              .catch(() => [])
          );
        }
        const results = await Promise.all(requests);
        if (!cancelled) {
          setRemoteItems(deduplicateCinemaItems(results.flat()));
        }
      } finally {
        if (!cancelled) setLoadingRemote(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [selectedPlatform, mediaFilter, letter, searchText]);

  const filteredItems = useMemo(() => {
    if (!selectedPlatform) return [];
    const combined = deduplicateCinemaItems([...remoteItems, ...allItems]).filter(hasPlayableServer);
    const isCidItem = (v: VideoItem) =>
      /\bcid\b|acp\s*pradyuman|inspector\s*daya|abhijeet/i.test(`${v.title} ${v.description || ''}`);

    const matched = combined.filter((v) =>
      selectedPlatform.matchRe.test(`${v.title} ${v.channel || ''} ${v.description || ''} ${v.category || ''}`)
    );
    // Keep platform rich by appending general CinePulse catalog items if direct tag matches are limited
    const basePool =
      mediaFilter === 'cid'
        ? combined.filter(isCidItem)
        : matched.length >= 24
        ? matched
        : deduplicateCinemaItems([
            ...matched,
            ...combined.filter((v) => {
              if (selectedPlatform.fallbackMode === 'series') return v.category === 'Series' || v.category === 'TV Shows';
              if (selectedPlatform.fallbackMode === 'anime') return v.category === 'Animation' || /anime/i.test(v.title);
              if (selectedPlatform.fallbackMode === 'classic') return v.category === 'Classic' || v.category === 'Documentary';
              return (
                v.category === 'Hindi Dub' ||
                v.category === 'Series' ||
                v.category === 'Sci-Fi' ||
                v.category === 'Animation' ||
                v.category === 'TV Shows'
              );
            }),
          ]);

    const q = searchText.trim().toLowerCase();
    const filtered = basePool.filter((v) => {
      if (mediaFilter === 'cid' && !isCidItem(v)) return false;
      if (mediaFilter === 'movies' && (v.category === 'Series' || v.category === 'TV Shows')) return false;
      if (mediaFilter === 'series' && v.category !== 'Series' && v.category !== 'TV Shows') return false;
      if (letter !== 'ALL') {
        const first = (v.title || '').trim().replace(/^[^a-zA-Z0-9]+/, '').charAt(0).toUpperCase();
        if (first !== letter) return false;
      }
      if (q && !`${v.title} ${v.description || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });

    // Prioritize reliable playable streams (direct HLS/MP4 & multi-mirror IMDb/TMDB items); surface CID first on Sony Liv
    return [...filtered].sort((a, b) => {
      if (selectedPlatform.id === 'sonyliv') {
        const aCid = isCidItem(a) ? 1 : 0;
        const bCid = isCidItem(b) ? 1 : 0;
        if (aCid !== bCid) return bCid - aCid;
      }
      return getPlayabilityScore(b) - getPlayabilityScore(a);
    });
  }, [selectedPlatform, remoteItems, allItems, mediaFilter, letter, searchText]);

  const handleSelectTile = (id: OttPlatformId) => {
    if (selectedId === id) {
      setSelectedId(null);
      return;
    }
    setSelectedId(id);
    setMediaFilter(id === 'sonyliv' ? 'cid' : 'all');
    setLetter('ALL');
    setSearchText('');
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }
  };

  return (
    <section aria-label="Streaming in India" className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[19px] sm:text-[22px] font-bold text-white tracking-tight">
          Streaming in India
        </h2>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => scrollRail(-1)}
            aria-label="Scroll platforms left"
            className="h-8 w-8 rounded-full bg-zinc-900/90 border border-white/[0.08] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => scrollRail(1)}
            aria-label="Scroll platforms right"
            className="h-8 w-8 rounded-full bg-zinc-900/90 border border-white/[0.08] flex items-center justify-center text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div
        ref={railRef}
        className="flex items-start gap-3 sm:gap-4 overflow-x-auto no-scrollbar pb-1"
      >
        {OTT_PLATFORMS.map((platform) => {
          const isActive = selectedId === platform.id;
          return (
            <button
              key={platform.id}
              type="button"
              onClick={() => handleSelectTile(platform.id)}
              className="group shrink-0 flex flex-col items-center gap-2 focus:outline-none"
            >
              <div
                className={`w-[78px] h-[78px] sm:w-[92px] sm:h-[92px] rounded-[20px] sm:rounded-[22px] overflow-hidden border transition-transform duration-150 group-hover:scale-[1.04] group-active:scale-[0.97] ${
                  isActive
                    ? `border-white ring-2 ${platform.accentRing} scale-[1.03]`
                    : 'border-white/[0.09]'
                }`}
              >
                <PlatformIcon id={platform.id} />
              </div>
              <span
                className={`text-[11px] sm:text-xs font-medium max-w-[82px] sm:max-w-[94px] truncate transition-colors ${
                  isActive ? 'text-white font-semibold' : 'text-zinc-400 group-hover:text-zinc-200'
                }`}
              >
                {platform.shortLabel}
              </span>
            </button>
          );
        })}
      </div>

      {selectedPlatform && (
        <div
          ref={panelRef}
          className="rounded-2xl border border-white/[0.09] bg-zinc-950/90 p-3.5 sm:p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                aria-label="Back to Home"
                className="shrink-0 inline-flex items-center gap-1 h-8 rounded-lg border border-white/[0.12] bg-zinc-900 px-2.5 text-xs font-semibold text-white hover:bg-zinc-800 active:scale-[0.97] transition-all"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>
              <div className="min-w-0">
                <h3 className="text-base sm:text-lg font-bold text-white truncate">
                  {selectedPlatform.label} · CinePulse A–Z Collection
                </h3>
                <p className="text-[11px] text-zinc-400">
                  {loadingRemote
                    ? 'Loading CinePulse library...'
                    : `${filteredItems.length} playable titles ready`}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder={`Search in ${selectedPlatform.label}...`}
                  className="h-8 w-40 sm:w-52 rounded-lg border border-white/[0.1] bg-zinc-900 pl-8 pr-2.5 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-rose-500/70"
                />
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                aria-label="Close platform collection"
                className="h-8 w-8 rounded-lg border border-white/[0.1] bg-zinc-900 flex items-center justify-center text-zinc-300 hover:text-white hover:bg-zinc-800 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {(
                selectedPlatform.id === 'sonyliv'
                  ? ([
                      ['cid', 'CID Episodes'],
                      ['all', 'All'],
                      ['series', 'Web Series'],
                      ['movies', 'Movies'],
                    ] as const)
                  : ([
                      ['all', 'All'],
                      ['movies', 'Movies'],
                      ['series', 'Web Series'],
                    ] as const)
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setMediaFilter(k)}
                  className={`h-8 shrink-0 rounded-lg border px-3 text-xs font-semibold transition-colors ${
                    mediaFilter === k
                      ? 'border-rose-500 bg-rose-600 text-white'
                      : 'border-white/[0.08] bg-zinc-900 text-zinc-300 hover:text-white'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar max-w-full pb-0.5">
              {AZ_LETTERS.map((ch) => (
                <button
                  key={ch}
                  type="button"
                  onClick={() => setLetter(ch)}
                  className={`min-w-[28px] h-7 rounded-md border px-1.5 text-[11px] font-bold transition-colors shrink-0 ${
                    letter === ch
                      ? 'border-amber-400 bg-amber-500 text-zinc-950'
                      : 'border-zinc-800 bg-zinc-900/80 text-zinc-400 hover:text-white'
                  }`}
                >
                  {ch === 'ALL' ? 'A–Z' : ch}
                </button>
              ))}
            </div>
          </div>

          {loadingRemote && filteredItems.length === 0 ? (
            <div className="flex items-center justify-center py-10 gap-2 text-xs text-zinc-400">
              <Loader2 className="w-4 h-4 animate-spin text-rose-500" />
              Loading {selectedPlatform.label} library on CinePulse...
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-400">
              No titles matched &ldquo;{letter !== 'ALL' ? letter : searchText}&rdquo; right now. Try switching back to A–Z.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
                {filteredItems.slice(0, visibleCount).map((item) => (
                  <VideoCard
                    key={`${selectedPlatform.id}-${item.id}`}
                    video={item}
                    isActive={activeVideoId === item.id}
                    isSaved={watchlistSet.has(item.id)}
                    dataSaver={dataSaver}
                    variant="poster"
                    onPlay={onPlay}
                    onToggleSave={onToggleSave}
                    onWatchParty={onWatchParty}
                    onDownload={onDownload}
                    onRemove={onRemove}
                  />
                ))}
              </div>
              {filteredItems.length > visibleCount && (
                <div className="flex justify-center pt-1">
                  <button
                    type="button"
                    onClick={() => setVisibleCount((n) => n + 24)}
                    className="h-9 rounded-xl border border-white/[0.12] bg-zinc-900 px-5 text-xs font-semibold text-zinc-200 hover:bg-zinc-800 hover:text-white transition-colors"
                  >
                    Load More ({filteredItems.length - visibleCount} remaining)
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
