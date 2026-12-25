import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Activity, ArrowRight, Globe, Loader2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { apiUrl } from '../utils/appRuntime.ts';
import {
  MONITORED_MIRROR_HOSTS,
  mergeDomainRegistrySnapshot,
  type DomainRegistrySnapshot,
} from '../utils/domainRegistry.ts';

export function DomainResilienceCard() {
  const [snapshot, setSnapshot] = useState<DomainRegistrySnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [probing, setProbing] = useState(false);
  const [oldHost, setOldHost] = useState('');
  const [newHost, setNewHost] = useState('');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const loadRegistry = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(apiUrl('/api/domain-registry'), { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as DomainRegistrySnapshot & { ok?: boolean };
      if (data?.ok) {
        const merged = mergeDomainRegistrySnapshot(data);
        setSnapshot({ ...merged });
      }
    } catch {
      // Ignore offline error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRegistry();
  }, [loadRegistry]);

  const handleRunProbe = async () => {
    if (probing) return;
    setProbing(true);
    setFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/domain-registry/probe'), { method: 'POST' });
      const data = (await res.json()) as DomainRegistrySnapshot & { ok?: boolean; cached?: boolean };
      if (!res.ok || !data?.ok) {
        setFeedback({ ok: false, text: 'Could not run domain health check right now.' });
        return;
      }
      const merged = mergeDomainRegistrySnapshot(data);
      setSnapshot({ ...merged });
      const healthyCount = Object.values(merged.hosts).filter(
        (h) => h.status === 'healthy' || h.status === 'slow'
      ).length;
      setFeedback({
        ok: true,
        text: data.cached
          ? `Showing fresh scan (${healthyCount} hosts reachable). Wait 15s to re-scan.`
          : `Health scan complete! ${healthyCount} mirror hosts are live and healthy.`,
      });
    } catch {
      setFeedback({ ok: false, text: 'Network error during domain health check.' });
    } finally {
      setProbing(false);
    }
  };

  const handleSaveAlias = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || !oldHost.trim() || !newHost.trim()) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/domain-registry/override'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oldHost: oldHost.trim(), newHost: newHost.trim() }),
      });
      const data = (await res.json()) as DomainRegistrySnapshot & { ok?: boolean; error?: string };
      if (!res.ok || !data?.ok) {
        setFeedback({ ok: false, text: data?.error || 'Could not save domain redirect rule.' });
        return;
      }
      const merged = mergeDomainRegistrySnapshot(data);
      setSnapshot({ ...merged });
      setOldHost('');
      setNewHost('');
      setFeedback({
        ok: true,
        text: 'Live domain redirect saved! All movies now route automatically without rebuilding the app.',
      });
    } catch {
      setFeedback({ ok: false, text: 'Network error saving domain rule.' });
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveAlias = async (targetOldHost: string) => {
    setFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/domain-registry/override'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oldHost: targetOldHost, remove: true }),
      });
      const data = (await res.json()) as DomainRegistrySnapshot & { ok?: boolean };
      if (res.ok && data?.ok) {
        setSnapshot({
          aliases: data.aliases,
          hosts: data.hosts,
          updatedAt: data.updatedAt,
          lastProbeAt: data.lastProbeAt,
        });
        setFeedback({ ok: true, text: `Removed redirect for ${targetOldHost}.` });
      }
    } catch {
      setFeedback({ ok: false, text: 'Could not remove redirect rule.' });
    }
  };

  const aliasEntries = Object.entries(snapshot?.aliases ?? {});
  const hostRecords = MONITORED_MIRROR_HOSTS.map((h) => {
    const active = snapshot?.aliases?.[h] || h;
    const rec = snapshot?.hosts?.[active] || snapshot?.hosts?.[h];
    return { host: active, aliasFrom: active !== h ? h : null, rec };
  });
  const healthyTotal = hostRecords.filter(
    (x) => x.rec?.status === 'healthy' || x.rec?.status === 'slow'
  ).length;

  return (
    <section className="rounded-2xl border border-emerald-500/25 bg-zinc-900/70 p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="flex items-center gap-2 text-base font-bold text-white">
            <Activity className="h-5 w-5 text-emerald-400" />
            <span>Auto Domain-Change Shield &amp; Live Mirror Health</span>
          </h3>
          <p className="text-xs text-zinc-400 max-w-xl leading-relaxed">
            If any movie provider changes its domain (example: <span className="font-mono-tabular text-zinc-200">oldhost.io</span> → <span className="font-mono-tabular text-zinc-200">newhost.to</span>), update it once here. Every player and card switches instantly with zero app rebuild.
          </p>
        </div>

        <button
          type="button"
          disabled={probing}
          onClick={() => void handleRunProbe()}
          className="inline-flex min-h-[38px] items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-600/20 px-3.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-600/30 disabled:opacity-50 whitespace-nowrap"
        >
          {probing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          <span>{probing ? 'Scanning...' : 'Check All Domains Now'}</span>
        </button>
      </div>

      {feedback && (
        <p
          role="status"
          className={`text-xs rounded-xl border px-3.5 py-2.5 ${
            feedback.ok
              ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
              : 'border-amber-500/40 bg-amber-950/40 text-amber-200'
          }`}
        >
          {feedback.text}
        </p>
      )}

      {/* Live Host Health Grid */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between text-xs text-zinc-400">
          <span className="font-semibold text-zinc-200">
            Monitored Mirror Hosts ({healthyTotal}/{hostRecords.length} live)
          </span>
          {snapshot?.lastProbeAt ? (
            <span className="font-mono-tabular text-[11px]">
              Last scan: {new Date(snapshot.lastProbeAt).toLocaleTimeString()}
            </span>
          ) : loading ? (
            <span>Loading...</span>
          ) : (
            <span>Tap Check All Domains Now</span>
          )}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
          {hostRecords.map(({ host, rec }) => {
            const st = rec?.status ?? 'unknown';
            const dotClass =
              st === 'healthy'
                ? 'bg-emerald-400'
                : st === 'slow'
                ? 'bg-amber-400'
                : st === 'down'
                ? 'bg-rose-500'
                : 'bg-zinc-600';
            return (
              <div
                key={host}
                className="flex flex-col gap-0.5 rounded-xl border border-zinc-800 bg-zinc-950/80 px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className={`h-2 w-2 rounded-full shrink-0 ${dotClass}`} aria-hidden="true" />
                  <span className="font-mono-tabular truncate text-zinc-100">{host}</span>
                </div>
                <div className="flex items-center justify-between text-[10px] text-zinc-400">
                  <span className="capitalize">{st}</span>
                  <span className="font-mono-tabular">
                    {rec?.avgLatencyMs ? `${rec.avgLatencyMs}ms` : rec?.httpCode ? `HTTP ${rec.httpCode}` : '—'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Add Live Domain Redirect Rule */}
      <form onSubmit={handleSaveAlias} className="space-y-2.5 border-t border-zinc-800 pt-4">
        <p className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
          <Globe className="h-3.5 w-3.5 text-sky-400" />
          <span>Add Live Domain Redirect Rule</span>
        </p>
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <input
            type="text"
            value={oldHost}
            onChange={(e) => setOldHost(e.target.value)}
            placeholder="Old domain (e.g. vidcore.io)"
            className="flex-1 min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
          />
          <ArrowRight className="hidden sm:block h-4 w-4 text-zinc-500 shrink-0" aria-hidden="true" />
          <input
            type="text"
            value={newHost}
            onChange={(e) => setNewHost(e.target.value)}
            placeholder="New live domain (e.g. vidcore.to)"
            className="flex-1 min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={saving || !oldHost.trim() || !newHost.trim()}
            className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 whitespace-nowrap"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
            <span>Save Redirect</span>
          </button>
        </div>
      </form>

      {/* Active Redirect Rules List */}
      {aliasEntries.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[11px] font-semibold text-zinc-400">Active Auto-Redirect Rules ({aliasEntries.length})</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-48 overflow-y-auto">
            {aliasEntries.map(([from, to]) => (
              <div
                key={`${from}->${to}`}
                className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950/70 px-2.5 py-1.5 text-[11px]"
              >
                <div className="flex items-center gap-1.5 min-w-0 font-mono-tabular">
                  <span className="text-zinc-400 truncate">{from}</span>
                  <ArrowRight className="h-3 w-3 text-emerald-400 shrink-0" />
                  <span className="text-emerald-300 truncate">{to}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRemoveAlias(from)}
                  title={`Remove redirect ${from}`}
                  className="text-zinc-500 hover:text-rose-400 p-1 rounded"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
