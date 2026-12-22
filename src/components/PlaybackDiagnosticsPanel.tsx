import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Clock,
  Flag,
  Gauge,
  Lock,
  RefreshCw,
  ShieldAlert,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import type { SourceDiagnosticRecord, SourceHealthStatus } from '../types/video.ts';
import {
  DATA_BUDGET_PRESETS,
  type DataBudgetPreset,
  type PerformanceMetricsSnapshot,
} from '../utils/smartBrain/index.ts';

interface PlaybackDiagnosticsPanelProps {
  current: SourceDiagnosticRecord | null;
  history: SourceDiagnosticRecord[];
  performanceSnapshot?: PerformanceMetricsSnapshot | null;
  dataBudget?: DataBudgetPreset;
  onDataBudgetChange?: (preset: DataBudgetPreset) => void;
  retryBusy?: boolean;
  reportBusy?: boolean;
  onRetry: () => void;
  onReportProblem: (reason: 'not_playing' | 'wrong_language' | 'wrong_movie') => void;
}

const STATUS_META: Record<
  SourceHealthStatus,
  { label: string; badgeClass: string; Icon: typeof CheckCircle2 }
> = {
  available: {
    label: 'Available',
    badgeClass: 'border-emerald-500/40 bg-emerald-950/50 text-emerald-300',
    Icon: CheckCircle2,
  },
  checking: {
    label: 'Checking',
    badgeClass: 'border-sky-500/40 bg-sky-950/50 text-sky-300',
    Icon: Activity,
  },
  slow: {
    label: 'Slow',
    badgeClass: 'border-amber-500/40 bg-amber-950/50 text-amber-300',
    Icon: Clock,
  },
  unavailable: {
    label: 'Unavailable',
    badgeClass: 'border-rose-500/40 bg-rose-950/50 text-rose-300',
    Icon: XCircle,
  },
  unsupported: {
    label: 'Unsupported',
    badgeClass: 'border-orange-500/40 bg-orange-950/50 text-orange-300',
    Icon: ShieldAlert,
  },
  auth_required: {
    label: 'Authorization required',
    badgeClass: 'border-purple-500/40 bg-purple-950/50 text-purple-300',
    Icon: Lock,
  },
};

export function SourceStatusPill({ status }: { status: SourceHealthStatus }) {
  const meta = STATUS_META[status] ?? STATUS_META.checking;
  const Icon = meta.Icon;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide whitespace-nowrap ${meta.badgeClass}`}
    >
      <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{meta.label}</span>
    </span>
  );
}

export function PlaybackDiagnosticsPanel({
  current,
  history,
  performanceSnapshot,
  dataBudget,
  onDataBudgetChange,
  retryBusy = false,
  reportBusy = false,
  onRetry,
  onReportProblem,
}: PlaybackDiagnosticsPanelProps) {
  const [expanded, setExpanded] = useState(false);

  if (!current) return null;

  const isFailed =
    current.status === 'unavailable' ||
    current.status === 'unsupported' ||
    current.status === 'auth_required';

  return (
    <div className="border-t border-white/[0.06] bg-zinc-950/80 px-3 sm:px-4 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex items-center gap-2 text-left text-xs text-zinc-300 hover:text-white transition-colors"
          aria-expanded={expanded}
        >
          <Activity className="h-3.5 w-3.5 text-rose-400 shrink-0" aria-hidden="true" />
          <span className="font-semibold">Smart Brain Diagnostics</span>
          <SourceStatusPill status={current.status} />
          <ChevronDown
            className={`h-3.5 w-3.5 text-zinc-500 transition-transform ${expanded ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={retryBusy}
            onClick={onRetry}
            className="cp-btn-subtle inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${retryBusy ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Retry</span>
          </button>
          <button
            type="button"
            disabled={reportBusy}
            onClick={() => onReportProblem('not_playing')}
            className="cp-btn-subtle inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold disabled:opacity-50"
          >
            <Flag className="h-3 w-3 text-rose-400" aria-hidden="true" />
            <span>Report Problem</span>
          </button>
        </div>
      </div>

      {isFailed && current.lastError && !expanded && (
        <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-rose-300">
          <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="truncate">{current.lastError}</span>
        </p>
      )}

      {expanded && (
        <div className="mt-3 space-y-3 rounded-xl border border-white/[0.07] bg-zinc-900/70 p-3 text-xs">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div>
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Source</p>
              <p className="font-medium text-zinc-100 truncate" title={current.sourceName}>
                {current.sourceName}
              </p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">HTTP Status</p>
              <p className="font-mono-tabular text-zinc-100">
                {current.httpStatus ? `HTTP ${current.httpStatus}` : 'Browser-managed'}
                {typeof current.latencyMs === 'number' && current.latencyMs > 0
                  ? ` · ${current.latencyMs}ms`
                  : ''}
              </p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Format</p>
              <p className="font-medium text-zinc-100">{current.format}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Codec Support</p>
              <p className="font-mono-tabular text-zinc-100 truncate">
                {current.codecSupport || 'H.264'}
              </p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Buffer Ahead</p>
              <p className="font-mono-tabular text-zinc-100">
                {typeof current.bufferSeconds === 'number'
                  ? `${current.bufferSeconds.toFixed(1)}s`
                  : 'N/A (embed)'}
              </p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Network</p>
              <p className="inline-flex items-center gap-1 font-medium text-zinc-100 capitalize">
                {current.networkState === 'offline' ? (
                  <WifiOff className="h-3 w-3 text-rose-400" aria-hidden="true" />
                ) : (
                  <Wifi
                    className={`h-3 w-3 ${
                      current.networkState === 'slow' ? 'text-amber-400' : 'text-emerald-400'
                    }`}
                    aria-hidden="true"
                  />
                )}
                <span>{current.networkState || 'online'}</span>
              </p>
            </div>
            <div className="col-span-2">
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Last Playback Error</p>
              <p className={`truncate ${current.lastError ? 'text-rose-300' : 'text-zinc-400'}`}>
                {current.lastError || 'No playback errors recorded'}
              </p>
            </div>
          </div>

          {onDataBudgetChange && dataBudget && (
            <div className="border-t border-white/[0.06] pt-2.5 flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-400 font-semibold">
                <Gauge className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                <span>Data Budget Cap</span>
              </span>
              <select
                value={dataBudget}
                onChange={(e) => onDataBudgetChange(e.target.value as DataBudgetPreset)}
                aria-label="Maximum hourly data budget"
                className="rounded-lg border border-white/15 bg-zinc-950 px-2.5 py-1 text-[11px] font-medium text-zinc-100 focus:border-rose-500 focus:outline-none"
              >
                {DATA_BUDGET_PRESETS.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    {preset.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {performanceSnapshot && (
            <div className="border-t border-white/[0.06] pt-2.5 grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div>
                <p className="text-[10px] uppercase tracking-wider text-zinc-500">First Frame</p>
                <p className="font-mono-tabular text-zinc-200">
                  {performanceSnapshot.lastSelectionToFirstFrameMs !== null
                    ? `${performanceSnapshot.lastSelectionToFirstFrameMs}ms`
                    : 'Not measured'}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wider text-zinc-500">Total Buffering</p>
                <p className="font-mono-tabular text-zinc-200">
                  {(performanceSnapshot.totalBufferingMs / 1000).toFixed(1)}s ({performanceSnapshot.bufferingEvents})
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wider text-zinc-500">App Startup</p>
                <p className="font-mono-tabular text-zinc-200">
                  {performanceSnapshot.coldStartupMs !== null
                    ? `${performanceSnapshot.coldStartupMs}ms`
                    : 'Not measured'}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wider text-zinc-500">JS Heap</p>
                <p className="font-mono-tabular text-zinc-200">
                  {performanceSnapshot.jsHeapUsedMb !== null
                    ? `${performanceSnapshot.jsHeapUsedMb} MB`
                    : 'Unavailable'}
                </p>
              </div>
            </div>
          )}

          {history.length > 0 && (
            <div className="border-t border-white/[0.06] pt-2.5">
              <p className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1.5">
                Tested Sources ({history.length})
              </p>
              <div className="space-y-1 max-h-32 overflow-y-auto pr-1">
                {history.map((entry) => (
                  <div
                    key={`${entry.sourceId}-${entry.checkedAt}`}
                    className="flex items-center justify-between gap-2 rounded-lg bg-zinc-950/70 px-2.5 py-1.5"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-zinc-200 truncate block">
                        {entry.sourceName}
                      </span>
                      {entry.lastError && (
                        <span className="text-[10px] text-rose-300/90 truncate block">
                          {entry.lastError}
                        </span>
                      )}
                    </div>
                    <SourceStatusPill status={entry.status} />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
