import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Film,
  HardDriveDownload,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import type { VideoItem } from '../types/video.ts';
import { copyTextSafe } from '../utils/appRuntime.ts';
import { sanitizeDisplayTitle } from '../utils/brandSanitizer.ts';
import {
  downloadToPhoneFiles,
  fetchDownloadQualityOptions,
  isSavedOffline,
  saveOfflineCopy,
  type DownloadProgressInfo,
  type DownloadQualityOption,
} from '../utils/mobileDownload.ts';

interface DownloadQualityModalProps {
  video: VideoItem | null;
  onClose: () => void;
  onOfflineVaultChanged?: () => void;
}

type QualityTierFilter = 'all' | 'uhd_fhd' | 'hd' | 'sd';

export function DownloadQualityModal({
  video,
  onClose,
  onOfflineVaultChanged,
}: DownloadQualityModalProps) {
  const [loading, setLoading] = useState(false);
  const [options, setOptions] = useState<DownloadQualityOption[]>([]);
  const [reason, setReason] = useState<string | null>(null);
  const [tierFilter, setTierFilter] = useState<QualityTierFilter>('all');
  const [activeOptionId, setActiveOptionId] = useState<string | null>(null);
  const [lastDownloadOption, setLastDownloadOption] = useState<DownloadQualityOption | null>(null);
  const [progress, setProgress] = useState<DownloadProgressInfo | null>(null);
  const [offlineSaved, setOfflineSaved] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (!video) return;
    let cancelled = false;
    setLoading(true);
    setOptions([]);
    setReason(null);
    setTierFilter('all');
    setActiveOptionId(null);
    setLastDownloadOption(null);
    setProgress(null);
    setOfflineSaved(isSavedOffline(video.id));

    void fetchDownloadQualityOptions(video).then((res) => {
      if (cancelled) return;
      setLoading(false);
      if (res.downloadable && res.options.length > 0) {
        setOptions(res.options);
      } else {
        setReason(
          res.reason ||
            'Direct download is unavailable for this stream. Try another movie for HD / 4K downloads.'
        );
      }
    });

    return () => {
      cancelled = true;
    };
  }, [video]);

  const filteredOptions = useMemo(() => {
    if (tierFilter === 'uhd_fhd') {
      return options.filter((o) => o.resolutionRank >= 1080);
    }
    if (tierFilter === 'hd') {
      return options.filter((o) => o.resolutionRank >= 720 && o.resolutionRank < 1080);
    }
    if (tierFilter === 'sd') {
      return options.filter((o) => o.resolutionRank < 720);
    }
    return options;
  }, [options, tierFilter]);

  const directQuickOption = useMemo(() => {
    const directOnly = options.filter((o) => !o.isExternalMirror);
    if (directOnly.length === 0) return null;
    // Prefer 720p HD for reliable mobile speed, otherwise highest available direct file
    return directOnly.find((o) => o.resolutionRank === 720) || directOnly[0];
  }, [options]);

  if (!video) return null;

  const displayTitle = sanitizeDisplayTitle(video.title);

  const handleDownloadChoice = async (
    opt: DownloadQualityOption,
    mode: 'phone' | 'offline'
  ) => {
    if (activeOptionId) return;
    setActiveOptionId(opt.id);
    setProgress({
      status: 'downloading',
      percent: 5,
      label: `Preparing ${opt.quality}...`,
    });

    try {
      if (mode === 'offline') {
        const res = await saveOfflineCopy(video, opt.directUrl, (info) =>
          setProgress(info)
        );
        if (res.ok) {
          setOfflineSaved(true);
          onOfflineVaultChanged?.();
        }
        setProgress({
          status: res.ok ? 'completed' : 'error',
          percent: res.ok ? 100 : 0,
          label: res.message,
        });
      } else {
        setLastDownloadOption(opt);
        const res = await downloadToPhoneFiles({
          directUrl: opt.directUrl,
          title: `${displayTitle}-${opt.quality}`,
          filename: opt.filename,
          onProgress: (info) => setProgress(info),
        });
        setProgress({
          status: res.ok ? 'completed' : 'error',
          percent: res.ok ? 100 : 0,
          label: res.message,
        });
      }
    } catch {
      setProgress({
        status: 'error',
        percent: 0,
        label: 'Download failed for this quality option. Try another mirror or quality.',
      });
    } finally {
      setActiveOptionId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Download ${displayTitle}`}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget && !activeOptionId) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-t-3xl sm:rounded-3xl border border-white/[0.1] cp-card-surface shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] p-4 sm:p-5">
          <div className="flex items-center gap-3 min-w-0">
            {video.posterUrl ? (
              <img
                src={video.posterUrl}
                alt={displayTitle}
                referrerPolicy="no-referrer"
                className="h-16 w-12 rounded-xl object-cover shrink-0 border border-white/10"
              />
            ) : (
              <div
                className={`flex h-16 w-12 items-center justify-center rounded-xl bg-gradient-to-br ${video.fallbackGradient} shrink-0 border border-white/10`}
              >
                <Film className="h-5 w-5 text-zinc-300" aria-hidden="true" />
              </div>
            )}
            <div className="min-w-0 space-y-1">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-rose-400">
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Choose Download Quality (HD / 4K)</span>
              </div>
              <h2 className="font-display text-sm sm:text-base font-bold text-white line-clamp-2 leading-snug">
                {displayTitle}
              </h2>
              <p className="text-[11px] text-zinc-400">
                {video.year} · {video.category} · {video.duration}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close download quality selector"
            className="cp-btn-glass flex h-9 w-9 items-center justify-center rounded-xl text-zinc-300 shrink-0"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto">
          {loading ? (
            <div className="flex flex-col items-center justify-center gap-2.5 py-10 text-center">
              <Loader2 className="h-6 w-6 animate-spin text-rose-500" aria-hidden="true" />
              <p className="text-xs font-medium text-zinc-300">
                Checking available 4K, 1080p Full HD, 720p HD &amp; 480p files...
              </p>
            </div>
          ) : options.length > 0 ? (
            <>
              {directQuickOption && (
                <button
                  type="button"
                  disabled={Boolean(activeOptionId)}
                  onClick={() => void handleDownloadChoice(directQuickOption, 'phone')}
                  className="w-full min-h-[46px] rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 px-4 py-2.5 text-xs sm:text-sm font-bold text-white shadow-lg flex items-center justify-center gap-2 disabled:opacity-50 transition-all"
                >
                  {activeOptionId === directQuickOption.id ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Download className="h-4 w-4" aria-hidden="true" />
                  )}
                  <span>
                    1-Tap Save to Phone / Gallery ({directQuickOption.quality} {directQuickOption.format})
                  </span>
                </button>
              )}

              {/* Tier filter chips */}
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['all', `All Qualities (${options.length})`],
                    ['uhd_fhd', '4K / 1080p'],
                    ['hd', '720p HD'],
                    ['sd', '480p / Saver'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTierFilter(key)}
                    className={`min-h-[32px] rounded-xl border px-3 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      tierFilter === key
                        ? 'border-rose-500 bg-rose-600 text-white'
                        : 'border-zinc-800 bg-zinc-900/90 text-zinc-300 hover:bg-zinc-800'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Quality list */}
              {filteredOptions.length === 0 ? (
                <div className="rounded-2xl border border-zinc-800 bg-zinc-950/70 p-4 text-center text-xs text-zinc-400">
                  No file in this specific resolution tier. Tap &quot;All Qualities&quot; to pick from available resolutions.
                </div>
              ) : (
                <div className="divide-y divide-white/[0.06] rounded-2xl border border-white/[0.08] bg-zinc-950/70 overflow-hidden">
                  {filteredOptions.map((opt) => {
                    const isBusy = activeOptionId === opt.id;
                    const isUhd = opt.resolutionRank >= 2160;
                    const isFhd = opt.resolutionRank >= 1080 && opt.resolutionRank < 2160;
                    return (
                      <div
                        key={opt.id}
                        className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 font-mono-tabular text-[11px] font-bold ${
                                isUhd
                                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                                  : isFhd
                                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                                  : 'bg-zinc-800 text-zinc-200 border border-zinc-700'
                              }`}
                            >
                              {isUhd && <Sparkles className="h-3 w-3" aria-hidden="true" />}
                              {opt.quality}
                            </span>
                            <span className="font-mono-tabular text-[11px] font-medium text-zinc-400">
                              {opt.format}
                            </span>
                            {opt.sizeLabel && (
                              <span className="font-mono-tabular text-[11px] text-emerald-300">
                                {opt.sizeLabel}
                              </span>
                            )}
                          </div>
                          <p className="truncate text-xs text-zinc-300">{opt.label}</p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {opt.isExternalMirror ? (
                            <>
                              <a
                                href={opt.directUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="cp-btn-primary inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold whitespace-nowrap"
                              >
                                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Download Link</span>
                              </a>
                              <button
                                type="button"
                                onClick={() => {
                                  void copyTextSafe(opt.directUrl).then((ok) => {
                                    if (ok) {
                                      setCopiedId(opt.id);
                                      window.setTimeout(() => setCopiedId((prev) => (prev === opt.id ? null : prev)), 2000);
                                    }
                                  });
                                }}
                                title="Copy download link"
                                className="cp-btn-glass inline-flex min-h-[38px] items-center justify-center gap-1 rounded-xl px-2.5 text-xs font-semibold text-zinc-200 whitespace-nowrap"
                              >
                                {copiedId === opt.id ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                                <span>{copiedId === opt.id ? 'Copied' : 'Copy'}</span>
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={Boolean(activeOptionId)}
                                onClick={() => void handleDownloadChoice(opt, 'phone')}
                                className="cp-btn-primary inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
                              >
                                {isBusy ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                                <span>Download</span>
                              </button>

                              <button
                                type="button"
                                disabled={Boolean(activeOptionId)}
                                onClick={() => void handleDownloadChoice(opt, 'offline')}
                                title="Save inside CinePulse Offline Vault"
                                className="cp-btn-glass inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-zinc-200 disabled:opacity-50 whitespace-nowrap"
                              >
                                {offlineSaved ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                                ) : (
                                  <HardDriveDownload className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                                )}
                                <span>Offline</span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <div className="rounded-2xl border border-amber-700/40 bg-amber-950/25 p-4 text-xs text-amber-100 leading-relaxed space-y-2">
              <p className="font-semibold text-amber-300">Direct download unavailable for this title</p>
              <p className="text-amber-200/90">
                {reason ||
                  'This movie only plays inside a third-party streaming player that does not provide a direct MP4 download file.'}
              </p>
              <p className="text-[11px] text-zinc-300">
                Tip: Turn on the <strong className="text-sky-300">Downloadable</strong> filter on Home or look for cards with the green <strong className="text-emerald-300">DL</strong> badge to save MP4 files directly to your phone&apos;s Downloads / Gallery.
              </p>
            </div>
          )}

          {progress && (
            <div
              role="status"
              className={`rounded-2xl border px-4 py-3 text-xs space-y-2 ${
                progress.status === 'error'
                  ? 'border-amber-700/60 bg-amber-950/30 text-amber-200'
                  : 'border-emerald-600/40 bg-emerald-950/25 text-emerald-200'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{progress.label}</span>
                {progress.status === 'downloading' && (
                  <span className="font-mono-tabular text-[11px] font-bold">
                    {progress.percent}%
                  </span>
                )}
              </div>
              {progress.status === 'downloading' && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className="h-full bg-rose-500 transition-all duration-200"
                    style={{ width: `${Math.max(8, progress.percent)}%` }}
                  />
                </div>
              )}
              {progress.status === 'completed' && lastDownloadOption && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] text-emerald-300/80">
                    If auto-save didn&apos;t start in your browser:
                  </span>
                  <a
                    href={lastDownloadOption.proxyDownloadUrl}
                    download={lastDownloadOption.filename}
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 transition-colors"
                  >
                    <Download className="h-3 w-3" aria-hidden="true" />
                    <span>Save {lastDownloadOption.quality} File</span>
                  </a>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
