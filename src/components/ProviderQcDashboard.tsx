import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  XCircle,
} from 'lucide-react';
import { apiUrl } from '../utils/appRuntime.ts';
import type { PluginValidationResult } from '../utils/providerRegistry.ts';

interface QcProbe {
  host: string;
  httpStatus: number;
  latencyMs: number;
  xFrameOptions: string;
  cspFrameAncestors: string;
  iframeBlocked: boolean;
  reachable: boolean;
  failureReason: string | null;
}

interface QcRecord {
  providerId: string;
  name: string;
  category: string;
  authorizationStatus: string;
  authorizationRequirements: string;
  webCompatibility: string;
  androidCompatibility: string;
  formats: string[];
  healthStatus: 'healthy' | 'degraded' | 'blocked_iframe' | 'unreachable' | 'unprobed';
  lastVerifiedAt: number | null;
  startupLatencyMs: number | null;
  successRatePct: number | null;
  totalSamples: number;
  failureReason: string | null;
  probes: QcProbe[];
}

interface QcResponse {
  ok: boolean;
  lastRunAt: number | null;
  catalogRevision?: number;
  buildNumber?: number;
  version?: string;
  dynamicPluginsCount?: number;
  records: QcRecord[];
}

const SAMPLE_PLUGIN_JSON = JSON.stringify(
  {
    id: 'open_example',
    name: 'Example Licensed Provider',
    baseUrl: 'https://example.org',
    playbackKind: 'hls',
    formats: ['HLS', 'MP4'],
    authorizationStatus: 'public_open',
    authorizationNotes: 'Licensed public domain catalog with explicit HTTPS playback rights.',
    identityScheme: 'imdb',
  },
  null,
  2
);

function authBadgeClass(status: string): string {
  if (status === 'public_open') return 'border-emerald-500/40 bg-emerald-950/50 text-emerald-300';
  if (status === 'platform_terms') return 'border-sky-500/40 bg-sky-950/50 text-sky-300';
  if (status === 'iframe_blocked') return 'border-rose-500/40 bg-rose-950/50 text-rose-300';
  return 'border-amber-500/40 bg-amber-950/50 text-amber-300';
}

function authLabel(status: string): string {
  if (status === 'public_open') return 'Public / Open';
  if (status === 'platform_terms') return 'Platform Terms';
  if (status === 'iframe_blocked') return 'Iframe Blocked';
  return 'Unverified External';
}

function healthBadge(status: QcRecord['healthStatus']) {
  if (status === 'healthy') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-950/50 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
        <CheckCircle2 className="h-3 w-3" /> Healthy
      </span>
    );
  }
  if (status === 'degraded') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-950/50 px-2 py-0.5 text-[11px] font-medium text-amber-300">
        <AlertTriangle className="h-3 w-3" /> Degraded
      </span>
    );
  }
  if (status === 'blocked_iframe') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-950/50 px-2 py-0.5 text-[11px] font-medium text-rose-300">
        <ShieldOff className="h-3 w-3" /> Iframe Blocked
      </span>
    );
  }
  if (status === 'unreachable') {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-950/50 px-2 py-0.5 text-[11px] font-medium text-rose-300">
        <XCircle className="h-3 w-3" /> Unreachable
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-zinc-400">
      Pending
    </span>
  );
}

export function ProviderQcDashboard() {
  const [data, setData] = useState<QcResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [filter, setFilter] = useState<'all' | 'official' | 'external' | 'blocked'>('all');
  const [pluginText, setPluginText] = useState(SAMPLE_PLUGIN_JSON);
  const [pluginResult, setPluginResult] = useState<PluginValidationResult | null>(null);
  const [pluginError, setPluginError] = useState<string | null>(null);

  const loadQc = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(apiUrl('/api/providers/qc'), { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as QcResponse;
      setData(json);
    } catch {
      // Ignore offline fetch error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadQc();
  }, [loadQc]);

  const handleRunQc = async () => {
    setRunning(true);
    try {
      const res = await fetch(apiUrl('/api/providers/qc/run'), { method: 'POST' });
      if (res.ok) {
        const json = (await res.json()) as { lastRunAt: number | null; records: QcRecord[] };
        setData((prev) => ({
          ok: true,
          lastRunAt: json.lastRunAt,
          catalogRevision: prev?.catalogRevision,
          buildNumber: prev?.buildNumber,
          version: prev?.version,
          dynamicPluginsCount: prev?.dynamicPluginsCount,
          records: json.records,
        }));
      }
    } finally {
      setRunning(false);
    }
  };

  const handleValidatePlugin = async () => {
    setPluginError(null);
    setPluginResult(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(pluginText);
    } catch {
      setPluginError('Invalid JSON syntax.');
      return;
    }
    try {
      const res = await fetch(apiUrl('/api/providers/plugins/validate'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const json = (await res.json()) as PluginValidationResult;
      setPluginResult(json);
    } catch {
      setPluginError('Unable to reach validation endpoint.');
    }
  };

  const records = data?.records ?? [];
  const filtered = useMemo(() => {
    if (filter === 'official') {
      return records.filter(
        (r) => r.authorizationStatus === 'public_open' || r.authorizationStatus === 'platform_terms'
      );
    }
    if (filter === 'external') {
      return records.filter((r) => r.authorizationStatus === 'unverified_external');
    }
    if (filter === 'blocked') {
      return records.filter(
        (r) =>
          r.authorizationStatus === 'iframe_blocked' ||
          r.healthStatus === 'blocked_iframe' ||
          r.healthStatus === 'degraded' ||
          r.healthStatus === 'unreachable'
      );
    }
    return records;
  }, [records, filter]);

  const summary = useMemo(() => {
    const healthy = records.filter((r) => r.healthStatus === 'healthy').length;
    const blocked = records.filter(
      (r) => r.healthStatus === 'blocked_iframe' || r.authorizationStatus === 'iframe_blocked'
    ).length;
    const external = records.filter((r) => r.authorizationStatus === 'unverified_external').length;
    return { total: records.length, healthy, blocked, external };
  }, [records]);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/90 p-4">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
            <ShieldCheck className="h-4 w-4 text-rose-400" />
            Provider Quality Control (Developer Diagnostics)
          </h3>
          <p className="mt-0.5 text-xs text-zinc-400">
            Rev {data?.catalogRevision ?? '—'} · Build #{data?.buildNumber ?? '—'} · Last QC:{' '}
            {data?.lastRunAt ? new Date(data.lastRunAt).toLocaleTimeString() : 'Pending'}
          </p>
        </div>
        <button
          type="button"
          onClick={handleRunQc}
          disabled={running}
          className="cp-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-60"
        >
          {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          {running ? 'Checking Providers...' : 'Run QC Check'}
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3">
          <p className="text-[11px] text-zinc-400">Registered</p>
          <p className="font-mono-tabular mt-0.5 text-lg font-bold text-white">{summary.total}</p>
        </div>
        <div className="rounded-xl border border-emerald-900/50 bg-emerald-950/20 p-3">
          <p className="text-[11px] text-emerald-300/80">Healthy</p>
          <p className="font-mono-tabular mt-0.5 text-lg font-bold text-emerald-300">{summary.healthy}</p>
        </div>
        <div className="rounded-xl border border-amber-900/50 bg-amber-950/20 p-3">
          <p className="text-[11px] text-amber-300/80">Unverified Ext.</p>
          <p className="font-mono-tabular mt-0.5 text-lg font-bold text-amber-300">{summary.external}</p>
        </div>
        <div className="rounded-xl border border-rose-900/50 bg-rose-950/20 p-3">
          <p className="text-[11px] text-rose-300/80">Iframe Blocked</p>
          <p className="font-mono-tabular mt-0.5 text-lg font-bold text-rose-300">{summary.blocked}</p>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {([
          ['all', 'All Providers'],
          ['official', 'Public & Official'],
          ['external', 'Unverified External'],
          ['blocked', 'Blocked / Degraded'],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
              filter === key ? 'cp-chip-active' : 'cp-chip'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {loading && records.length === 0 ? (
        <div className="flex items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950/60 py-10 text-xs text-zinc-400">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading provider quality matrix...
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((rec) => (
            <div
              key={rec.providerId}
              className="rounded-xl border border-zinc-800/90 bg-zinc-950/80 p-3 text-xs"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-zinc-100">{rec.name}</span>
                    <span className="font-mono-tabular text-[10px] text-zinc-500">{rec.providerId}</span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-zinc-400">{rec.authorizationRequirements}</p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${authBadgeClass(rec.authorizationStatus)}`}>
                    {authLabel(rec.authorizationStatus)}
                  </span>
                  {healthBadge(rec.healthStatus)}
                </div>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 border-t border-zinc-800/70 pt-2 text-[11px] text-zinc-400 sm:grid-cols-4">
                <span>Web: <strong className="text-zinc-200">{rec.webCompatibility}</strong></span>
                <span>Android: <strong className="text-zinc-200">{rec.androidCompatibility}</strong></span>
                <span className="font-mono-tabular">
                  Latency: <strong className="text-zinc-200">{rec.startupLatencyMs != null ? `${rec.startupLatencyMs}ms` : '—'}</strong>
                </span>
                <span className="font-mono-tabular">
                  Success: <strong className="text-zinc-200">{rec.successRatePct != null ? `${rec.successRatePct}% (${rec.totalSamples})` : '—'}</strong>
                </span>
              </div>
              {rec.failureReason && (
                <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-amber-300">
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" /> {rec.failureReason}
                </p>
              )}
              {rec.probes.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {rec.probes.map((p) => (
                    <span
                      key={p.host}
                      className={`font-mono-tabular rounded border px-1.5 py-0.5 text-[10px] ${
                        p.reachable && !p.iframeBlocked
                          ? 'border-emerald-900/60 bg-emerald-950/30 text-emerald-300'
                          : 'border-rose-900/60 bg-rose-950/30 text-rose-300'
                      }`}
                    >
                      {p.host}: {p.httpStatus || 'ERR'} · {p.latencyMs}ms
                      {p.iframeBlocked ? ' · XFO/CSP' : ''}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="rounded-xl border border-zinc-800 bg-zinc-950/90 p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-semibold text-zinc-100">Future Provider Plug-in Validator</h4>
            <p className="text-[11px] text-zinc-400">
              Validates HTTPS, SSRF safety, authorization declaration, formats, and unique provider ID before registration.
            </p>
          </div>
          <button
            type="button"
            onClick={handleValidatePlugin}
            className="cp-btn-glass rounded-lg px-3 py-1.5 text-xs font-semibold"
          >
            Validate Plug-in
          </button>
        </div>
        <textarea
          value={pluginText}
          onChange={(e) => setPluginText(e.target.value)}
          rows={9}
          spellCheck={false}
          className="font-mono-tabular w-full rounded-lg border border-zinc-800 bg-zinc-900 p-2.5 text-[11px] text-zinc-200 focus:border-rose-500/60 focus:outline-none"
        />
        {pluginError && <p className="text-xs text-rose-300">{pluginError}</p>}
        {pluginResult && (
          <div
            className={`rounded-lg border p-3 text-xs ${
              pluginResult.ok
                ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
                : 'border-rose-500/40 bg-rose-950/30 text-rose-200'
            }`}
          >
            <p className="font-semibold">
              {pluginResult.ok ? 'Plug-in passed all security & contract checks.' : 'Plug-in rejected:'}
            </p>
            {pluginResult.errors.length > 0 && (
              <ul className="mt-1 list-disc list-inside space-y-0.5 text-[11px]">
                {pluginResult.errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            )}
            {pluginResult.warnings.length > 0 && (
              <ul className="mt-1 list-disc list-inside space-y-0.5 text-[11px] text-amber-200">
                {pluginResult.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
