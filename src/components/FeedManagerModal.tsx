import { useState, type ChangeEvent } from 'react';
import { Check, Copy, Download, RotateCcw, Upload, X } from 'lucide-react';
import type {
  DownloadOption,
  EmbedServer,
  PortableFeed,
  VideoCategory,
  VideoItem,
} from '../types/video.ts';
import { isValidHttpsUrl, parseEmbedInput } from '../utils/embedParser.ts';

interface FeedManagerModalProps {
  isOpen: boolean;
  videos: VideoItem[];
  onClose: () => void;
  onImportVideos: (items: VideoItem[], mode: 'merge' | 'replace', publishLive?: boolean) => void;
  onResetDefaults: () => void;
}

const VALID_CATEGORIES = new Set<VideoCategory>([
  'Live Cricket',
  'Cricket News',
  'Live News',
  'TV Shows',
  'Hindi Dub',
  'Hindi Songs',
  'Bhojpuri Songs',
  'Sci-Fi',
  'Animation',
  'Documentary',
  'Series',
  'Classic',
  'Custom',
]);

interface LegacyOrV2Item extends Partial<VideoItem> {
  embedUrl?: string;
  sourceUrl?: string;
}

export function FeedManagerModal({
  isOpen,
  videos,
  onClose,
  onImportVideos,
  onResetDefaults,
}: FeedManagerModalProps) {
  const [importText, setImportText] = useState('');
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [publishLiveToAll, setPublishLiveToAll] = useState(true);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const buildFeedPayload = (): PortableFeed => ({
    version: 2,
    feedTitle: 'OpenFrame Portable Catalog Feed',
    exportedAt: new Date().toISOString(),
    items: videos.map((v) => ({
      ...v,
      posterUrl: undefined,
    })),
  });

  const handleDownloadJson = () => {
    const json = JSON.stringify(buildFeedPayload(), null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'openframe-catalog-v2.json';
    a.click();
    URL.revokeObjectURL(url);
    setStatusMessage('Downloaded portable catalog JSON file.');
  };

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(buildFeedPayload(), null, 2));
      setCopied(true);
      setStatusMessage('Copied portable catalog JSON to clipboard.');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setStatusMessage('Clipboard unavailable in this browser context. Use Download JSON instead.');
    }
  };

  const processFeedJson = (raw: string) => {
    try {
      const data = JSON.parse(raw) as Partial<PortableFeed> | LegacyOrV2Item[];
      const rawItems = Array.isArray(data)
        ? data
        : Array.isArray(data.items)
        ? (data.items as LegacyOrV2Item[])
        : [];

      if (rawItems.length === 0) {
        setStatusMessage('No valid video items found in this JSON playlist.');
        return;
      }

      const validItems: VideoItem[] = [];
      for (const item of rawItems) {
        if (!item || typeof item.title !== 'string' || !item.title.trim()) continue;

        const validServers: EmbedServer[] = [];
        if (Array.isArray(item.servers) && item.servers.length > 0) {
          for (const srv of item.servers) {
            if (!srv || typeof srv.embedUrl !== 'string') continue;
            const parsed = parseEmbedInput(srv.embedUrl || srv.sourceUrl || '');
            if (!parsed.ok) continue;
            validServers.push({
              id:
                typeof srv.id === 'string' && srv.id
                  ? srv.id
                  : `srv-${Date.now().toString(36)}-${validServers.length}`,
              label:
                typeof srv.label === 'string' && srv.label.trim()
                  ? srv.label.trim()
                  : `Server ${validServers.length + 1}`,
              embedUrl: parsed.embedUrl,
              sourceUrl: parsed.sourceUrl,
              sourceHost: parsed.sourceHost,
              kind: parsed.kind,
              quality: typeof srv.quality === 'string' ? srv.quality : 'HD',
            });
          }
        } else {
          // Backwards compatibility with v1 flat feed format
          const candidateUrl =
            typeof item.embedUrl === 'string' && item.embedUrl
              ? item.embedUrl
              : typeof item.sourceUrl === 'string'
              ? item.sourceUrl
              : '';
          const parsed = parseEmbedInput(candidateUrl);
          if (parsed.ok) {
            validServers.push({
              id: `srv-${Date.now().toString(36)}-0`,
              label: `Server 1 · ${parsed.providerLabel.split(' ')[0]}`,
              embedUrl: parsed.embedUrl,
              sourceUrl: parsed.sourceUrl,
              sourceHost: parsed.sourceHost,
              kind: parsed.kind,
              quality: 'HD',
            });
          }
        }

        if (validServers.length === 0) continue;

        const validDownloads: DownloadOption[] = [];
        if (Array.isArray(item.downloads)) {
          for (const dl of item.downloads) {
            if (!dl || typeof dl.url !== 'string') continue;
            if (!dl.url.startsWith('/api/') && !isValidHttpsUrl(dl.url)) continue;
            validDownloads.push({
              id:
                typeof dl.id === 'string' && dl.id
                  ? dl.id
                  : `dl-${Date.now().toString(36)}-${validDownloads.length}`,
              label: typeof dl.label === 'string' && dl.label ? dl.label : 'Direct File',
              quality: typeof dl.quality === 'string' ? dl.quality : 'HD',
              format: typeof dl.format === 'string' ? dl.format : 'MP4',
              size: typeof dl.size === 'string' ? dl.size : undefined,
              url: dl.url,
              license: typeof dl.license === 'string' ? dl.license : 'Open License',
            });
          }
        }

        const cat =
          typeof item.category === 'string' && VALID_CATEGORIES.has(item.category as VideoCategory)
            ? (item.category as VideoCategory)
            : 'Custom';

        validItems.push({
          id:
            typeof item.id === 'string' && item.id
              ? item.id
              : `imported-${Date.now().toString(36)}-${validItems.length}`,
          title: item.title.trim(),
          year:
            typeof item.year === 'string' && item.year.trim()
              ? item.year.trim()
              : String(new Date().getFullYear()),
          imdbId: typeof item.imdbId === 'string' ? item.imdbId : undefined,
          rating: typeof item.rating === 'string' ? item.rating : undefined,
          director: typeof item.director === 'string' ? item.director : undefined,
          cast: typeof item.cast === 'string' ? item.cast : undefined,
          category: cat,
          duration: typeof item.duration === 'string' ? item.duration : 'Embed',
          channel: typeof item.channel === 'string' ? item.channel : 'Imported Feed',
          servers: validServers,
          downloads: validDownloads,
          fallbackGradient:
            typeof item.fallbackGradient === 'string'
              ? item.fallbackGradient
              : 'from-zinc-800 via-zinc-900 to-zinc-950',
          description: typeof item.description === 'string' ? item.description : '',
          addedAt:
            typeof item.addedAt === 'string'
              ? item.addedAt
              : new Date().toISOString().slice(0, 10),
          published: item.published !== false,
          featured: Boolean(item.featured),
          isCustom: true,
        });
      }

      if (validItems.length === 0) {
        setStatusMessage('No items passed HTTPS embed validation.');
        return;
      }

      onImportVideos(validItems, importMode, publishLiveToAll);
      setImportText('');
      setStatusMessage(
        `Imported ${validItems.length} verified entries (${importMode})${
          publishLiveToAll ? ' and synced live to all users.' : '.'
        }`
      );
    } catch {
      setStatusMessage('Invalid JSON syntax. Please check the playlist file or text.');
    }
  };

  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        processFeedJson(reader.result);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/75 backdrop-blur-sm p-0 md:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="feed-manager-heading"
    >
      <div className="w-full max-w-xl rounded-t-3xl md:rounded-2xl border border-zinc-800 bg-zinc-950 p-6 max-h-[90vh] overflow-y-auto">
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-zinc-800 md:hidden" />

        <div className="flex items-center justify-between gap-4 pb-4 border-b border-zinc-800">
          <div>
            <h2 id="feed-manager-heading" className="text-lg font-semibold text-zinc-100">
              Portable JSON Catalog Feed
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Export or import multi-server playlists &amp; IMDb metadata without a central database.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
            aria-label="Close playlist manager"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-5 space-y-6">
          <div className="space-y-2.5">
            <h3 className="text-xs font-semibold text-zinc-300">Export Current Catalog</h3>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleDownloadJson}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-800 whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Download JSON</span>
              </button>

              <button
                type="button"
                onClick={handleCopyJson}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-800 whitespace-nowrap shrink-0"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{copied ? 'Copied' : 'Copy Feed JSON'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onResetDefaults();
                  setStatusMessage('Restored default open-license catalog.');
                }}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-800 px-4 py-2 text-xs font-medium text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Reset Defaults</span>
              </button>
            </div>
          </div>

          <div className="space-y-3 border-t border-zinc-800 pt-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-zinc-300">Import Catalog JSON</h3>
              <div className="flex items-center gap-1 rounded-lg bg-zinc-900 p-1 border border-zinc-800">
                <button
                  type="button"
                  onClick={() => setImportMode('merge')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    importMode === 'merge'
                      ? 'bg-zinc-800 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Merge
                </button>
                <button
                  type="button"
                  onClick={() => setImportMode('replace')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    importMode === 'replace'
                      ? 'bg-zinc-800 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  Replace
                </button>
              </div>
            </div>

            <label className="flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-zinc-700 bg-zinc-900/50 px-4 py-3 text-xs font-medium text-zinc-300 hover:border-zinc-500 hover:bg-zinc-900">
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>Choose .json Catalog File</span>
              <input
                type="file"
                accept=".json,application/json"
                onChange={handleFileUpload}
                className="sr-only"
              />
            </label>

            <textarea
              rows={4}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder='Or paste JSON playlist here: { "version": 2, "items": [...] }'
              className="font-mono-tabular w-full rounded-xl border border-zinc-800 bg-zinc-900 p-3 text-xs text-zinc-200 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
            />

            <label className="flex items-center gap-2.5 rounded-xl border border-zinc-800 bg-zinc-900/60 px-3.5 py-2.5 text-xs text-zinc-200 cursor-pointer">
              <input
                type="checkbox"
                checked={publishLiveToAll}
                onChange={(e) => setPublishLiveToAll(e.target.checked)}
                className="accent-rose-600 h-4 w-4 shrink-0"
              />
              <span>Publish imported titles live to all users immediately</span>
            </label>

            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-zinc-400">
                {statusMessage ?? 'All imported server and download links are verified for HTTPS safety.'}
              </p>
              <button
                type="button"
                disabled={!importText.trim()}
                onClick={() => processFeedJson(importText)}
                className="min-h-[42px] rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              >
                Import Pasted JSON
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
