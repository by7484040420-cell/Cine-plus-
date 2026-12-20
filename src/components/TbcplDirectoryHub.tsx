import { useEffect, useState, useCallback } from 'react';
import { Globe, ExternalLink, RefreshCw, Tv, Film, Sparkles } from 'lucide-react';
import { apiUrl } from '../utils/appRuntime';

interface TbcplSiteEntry {
  id: string;
  name: string;
  url: string;
  category: 'movies' | 'anime' | 'livetv';
  host: string;
}

interface TbcplDirectoryPayload {
  source: string;
  updatedAt: number;
  liveSynced: boolean;
  totalSites: number;
  counts: { movies: number; anime: number; livetv: number };
  movies: TbcplSiteEntry[];
  anime: TbcplSiteEntry[];
  livetv: TbcplSiteEntry[];
  extraHubs?: TbcplSiteEntry[];
}

type HubTab = 'movies' | 'anime' | 'livetv';

export function TbcplDirectoryHub() {
  const [data, setData] = useState<TbcplDirectoryPayload | null>(null);
  const [tab, setTab] = useState<HubTab>('movies');
  const [loading, setLoading] = useState(false);

  const loadDirectory = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/tbcpl/directory${force ? '?refresh=1' : ''}`), {
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const json = (await res.json()) as TbcplDirectoryPayload;
        setData(json);
      }
    } catch {
      // Keep previous list if offline
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDirectory(false);
  }, [loadDirectory]);

  const activeSites =
    tab === 'movies'
      ? [...(data?.extraHubs ?? []), ...(data?.movies ?? [])]
      : tab === 'anime'
      ? data?.anime ?? []
      : data?.livetv ?? [];

  if (!data && !loading) return null;

  return (
    <section
      aria-label="Global Streaming Directory"
      className="rounded-2xl border border-white/[0.08] bg-zinc-950/80 p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-600/20 text-rose-400">
            <Globe className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-bold text-white truncate">
              TBCPL, RedFlix &amp; Net27 · All Streaming Sites
            </h2>
            <p className="text-[11px] text-zinc-400 truncate">
              {data ? `${data.totalSites + (data.extraHubs?.length ?? 0)} auto-synced sites` : 'Syncing live directory...'}
              {data?.liveSynced ? ' · Auto-updated' : ''}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadDirectory(true)}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/[0.1] bg-zinc-900 px-3 py-1.5 text-[11px] font-semibold text-zinc-200 hover:bg-zinc-800 hover:text-white transition-colors disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Sync Sites
        </button>
      </div>

      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
        <button
          type="button"
          onClick={() => setTab('movies')}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold shrink-0 transition-colors ${
            tab === 'movies'
              ? 'border-rose-500 bg-rose-600 text-white'
              : 'border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:text-white'
          }`}
        >
          <Film className="h-3.5 w-3.5" />
          Movies &amp; Shows ({(data?.counts.movies ?? 0) + (data?.extraHubs?.length ?? 0)})
        </button>
        <button
          type="button"
          onClick={() => setTab('anime')}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold shrink-0 transition-colors ${
            tab === 'anime'
              ? 'border-rose-500 bg-rose-600 text-white'
              : 'border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:text-white'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" />
          Anime ({data?.counts.anime ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setTab('livetv')}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold shrink-0 transition-colors ${
            tab === 'livetv'
              ? 'border-rose-500 bg-rose-600 text-white'
              : 'border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:text-white'
          }`}
        >
          <Tv className="h-3.5 w-3.5" />
          Live TV &amp; Sports ({data?.counts.livetv ?? 0})
        </button>
      </div>

      {activeSites.length > 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-2.5">
          {activeSites.map((site) => (
            <a
              key={site.id}
              href={site.url}
              target="_blank"
              rel="noopener noreferrer"
              className="group flex items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-zinc-900/70 px-3 py-2.5 hover:border-rose-500/40 hover:bg-zinc-900 transition-colors"
            >
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white truncate group-hover:text-rose-300 transition-colors">
                  {site.name}
                </p>
                <p className="text-[10px] text-zinc-400 truncate">{site.host}</p>
              </div>
              <ExternalLink className="h-3.5 w-3.5 shrink-0 text-zinc-500 group-hover:text-rose-400 transition-colors" />
            </a>
          ))}
        </div>
      ) : (
        <div className="rounded-xl border border-white/[0.06] bg-zinc-900/40 px-4 py-6 text-center text-xs text-zinc-400">
          Loading streaming directory sites...
        </div>
      )}
    </section>
  );
}
