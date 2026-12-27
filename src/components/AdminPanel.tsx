import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  CheckCircle2,
  CloudUpload,
  Database,
  Download,
  Edit3,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Megaphone,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Server,
  Star,
  Trash2,
  Upload,
  Zap,
} from 'lucide-react';
import type {
  AdConfig,
  AppReleaseInfo,
  DomainConfig,
  DownloadOption,
  EmbedServer,
  MetadataSearchResult,
  VideoCategory,
  VideoItem,
} from '../types/video.ts';
import { isValidHttpsUrl, parseEmbedInput } from '../utils/embedParser.ts';
import { ProviderQcDashboard } from './ProviderQcDashboard.tsx';
import { DomainResilienceCard } from './DomainResilienceCard.tsx';
import {
  DEFAULT_ADMOB_APP_ID,
  DEFAULT_ADMOB_INTERSTITIAL_ID,
  DEFAULT_ADMOB_REWARDED_ID,
  DEFAULT_INMOBI_APP_KEY,
  DEFAULT_INMOBI_PLACEMENT_ID,
  DEFAULT_VAST_PREROLL_URL,
  buildInMobiVastUrl,
} from '../utils/vastParser.ts';
import {
  OPENFRAME_APP_VERSION,
  apiUrl,
  getBackendOrigin,
  getNativeAdmobStatus,
  getSavedBackendOrigin,
  getSavedCloudinaryConfig,
  hasNativeAdmobEngine,
  isNativeCapacitorApp,
  normalizeDomainToOrigin,
  setSavedBackendOrigin,
  setSavedCloudinaryConfig,
  setSharedCustomDomain,
} from '../utils/appRuntime.ts';

export type AdminSection = 'editor' | 'importer' | 'catalog' | 'ads' | 'updates' | 'domain' | 'providers';

interface AdminPanelProps {
  videos: VideoItem[];
  currentRelease?: AppReleaseInfo | null;
  adConfig?: AdConfig | null;
  domainConfig?: DomainConfig | null;
  requestedSection?: { section: AdminSection; nonce: number } | null;
  onlineUsersCount?: number;
  onSaveVideo: (video: VideoItem, isEdit: boolean, publishLive?: boolean) => void;
  onDeleteVideo: (id: string) => void;
  onTogglePublished: (id: string) => void;
  onToggleFeatured: (id: string) => void;
  onOpenFeedManager: () => void;
  onReleasePublished?: (release: AppReleaseInfo) => void;
  onAdConfigUpdated?: (adConfig: AdConfig) => void;
  onDomainConfigUpdated?: (domainConfig: DomainConfig) => void;
}

const CATEGORIES: VideoCategory[] = [
  'Live Cricket',
  'Cricket News',
  'Live News',
  'TV Shows',
  'Study & Live',
  'Hindi Dub',
  'Hindi Songs',
  'Bhojpuri Songs',
  'Sci-Fi',
  'Animation',
  'Documentary',
  'Series',
  'Classic',
  'Custom',
];

function createEmptyDraft(): VideoItem {
  return {
    id: `item-${Date.now().toString(36)}`,
    title: '',
    year: String(new Date().getFullYear()),
    imdbId: '',
    rating: '',
    director: '',
    cast: '',
    category: 'Custom',
    duration: '12m',
    channel: 'Catalog Release',
    servers: [],
    downloads: [],
    fallbackGradient: 'from-rose-950/50 via-zinc-900 to-zinc-950',
    description: '',
    addedAt: new Date().toISOString().slice(0, 10),
    published: true,
    featured: false,
    isCustom: true,
  };
}

const DEFAULT_AD_CONFIG: AdConfig = {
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
  cricketOverBreakAdsEnabled: true,
  inmobiAppKey: DEFAULT_INMOBI_APP_KEY,
  inmobiPlacementId: DEFAULT_INMOBI_PLACEMENT_ID,
  admobAppId: DEFAULT_ADMOB_APP_ID,
  admobInterstitialId: DEFAULT_ADMOB_INTERSTITIAL_ID,
  admobRewardedId: DEFAULT_ADMOB_REWARDED_ID,
  footerAdEnabled: true,
  footerAdText: 'CinePulse Official · Own Ads Active (Edit in Admin Panel)',
  footerAdLinkUrl: '#admin-ads',
  updatedAt: 0,
};

export function AdminPanel({
  videos,
  currentRelease,
  adConfig,
  domainConfig,
  requestedSection,
  onlineUsersCount = 0,
  onSaveVideo,
  onDeleteVideo,
  onTogglePublished,
  onToggleFeatured,
  onOpenFeedManager,
  onReleasePublished,
  onAdConfigUpdated,
  onDomainConfigUpdated,
}: AdminPanelProps) {
  const [section, setSection] = useState<AdminSection>(() => requestedSection?.section ?? 'editor');

  useEffect(() => {
    if (requestedSection?.section) {
      setSection(requestedSection.section);
    }
  }, [requestedSection]);

  // Direct Cloud Video Upload state inside Admin Panel
  const [cloudHost, setCloudHost] = useState<'filebin' | 'cloudinary'>('filebin');
  const [cldCloudName, setCldCloudName] = useState(() => getSavedCloudinaryConfig().cloudName);
  const [cldPreset, setCldPreset] = useState(() => getSavedCloudinaryConfig().uploadPreset);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [uploadedHostLabel, setUploadedHostLabel] = useState<string | null>(null);

  // Metadata Importer state
  const [lookupQuery, setLookupQuery] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupResults, setLookupResults] = useState<MetadataSearchResult[]>([]);
  const [apiInfo, setApiInfo] = useState<{ omdb: boolean; tmdb: boolean } | null>(null);

  // Zero-Touch Auto Movie Uploader state
  const [autoIngest, setAutoIngest] = useState<{
    enabled: boolean;
    intervalMinutes: number;
    lastRunAt: number;
    lastAddedCount: number;
    totalAutoUploaded: number;
    lastSourceSummary: string;
    running: boolean;
  }>({
    enabled: true,
    intervalMinutes: 15,
    lastRunAt: 0,
    lastAddedCount: 0,
    totalAutoUploaded: 0,
    lastSourceSummary: '',
    running: false,
  });
  const [discoveredDomains, setDiscoveredDomains] = useState<{
    hdhub4u?: string;
    vega?: string;
    filmyfly?: string;
    hdplay?: string;
    updatedAt?: number;
  }>({});
  const [refreshingDomains, setRefreshingDomains] = useState(false);
  const [autoIngestBusy, setAutoIngestBusy] = useState(false);
  const [autoIngestFeedback, setAutoIngestFeedback] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch(apiUrl('/api/dub/status'))
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { omdbConfigured?: boolean; tmdbConfigured?: boolean } | null) => {
        if (active && data) {
          setApiInfo({
            omdb: Boolean(data.omdbConfigured),
            tmdb: Boolean(data.tmdbConfigured),
          });
        }
      })
      .catch(() => {
        // Ignore silent status check errors
      });
    fetch(apiUrl('/api/catalog/auto-ingest'), { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            enabled?: boolean;
            intervalMinutes?: number;
            lastRunAt?: number;
            lastAddedCount?: number;
            totalAutoUploaded?: number;
            lastSourceSummary?: string;
            running?: boolean;
            discoveredDomains?: {
              hdhub4u?: string;
              vega?: string;
              filmyfly?: string;
              hdplay?: string;
              updatedAt?: number;
            };
          } | null
        ) => {
          if (active && data && typeof data.enabled === 'boolean') {
            setAutoIngest({
              enabled: data.enabled !== false,
              intervalMinutes: Number(data.intervalMinutes) || 15,
              lastRunAt: Number(data.lastRunAt) || 0,
              lastAddedCount: Number(data.lastAddedCount) || 0,
              totalAutoUploaded: Number(data.totalAutoUploaded) || 0,
              lastSourceSummary: String(data.lastSourceSummary || ''),
              running: Boolean(data.running),
            });
            if (data.discoveredDomains) {
              setDiscoveredDomains(data.discoveredDomains);
            }
          }
        }
      )
      .catch(() => {
        // Ignore silent status check errors
      });
    return () => {
      active = false;
    };
  }, []);

  const handleUpdateAutoIngest = async (patch: {
    enabled?: boolean;
    intervalMinutes?: number;
    triggerNow?: boolean;
  }) => {
    if (autoIngestBusy) return;
    setAutoIngestBusy(true);
    setAutoIngestFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/catalog/auto-ingest'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        enabled?: boolean;
        intervalMinutes?: number;
        lastRunAt?: number;
        lastAddedCount?: number;
        totalAutoUploaded?: number;
        lastSourceSummary?: string;
        running?: boolean;
        triggeredAdded?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not update auto-uploader settings.');
      }
      const nextEnabled = data.enabled !== false;
      const nextInterval = Number(data.intervalMinutes) || 15;
      setAutoIngest({
        enabled: nextEnabled,
        intervalMinutes: nextInterval,
        lastRunAt: Number(data.lastRunAt) || 0,
        lastAddedCount: Number(data.lastAddedCount) || 0,
        totalAutoUploaded: Number(data.totalAutoUploaded) || 0,
        lastSourceSummary: String(data.lastSourceSummary || ''),
        running: Boolean(data.running),
      });
      if (patch.triggerNow) {
        const added = Number(data.triggeredAdded ?? 0);
        setAutoIngestFeedback(
          added > 0
            ? `Auto-uploaded ${added} new movies live across all devices!`
            : 'Checked all upstream movie feeds — catalog is already up to date.'
        );
      } else {
        setAutoIngestFeedback(
          nextEnabled
            ? `Auto-upload enabled (scans every ${nextInterval} min).`
            : 'Auto-upload paused.'
        );
      }
    } catch (err) {
      setAutoIngestFeedback(
        err instanceof Error ? err.message : 'Failed to update auto-upload settings.'
      );
    } finally {
      setAutoIngestBusy(false);
    }
  };

  const handleRefreshLiveDomains = async () => {
    if (refreshingDomains) return;
    setRefreshingDomains(true);
    setAutoIngestFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/catalog/refresh-domains'), {
        method: 'POST',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        discoveredDomains?: {
          hdhub4u?: string;
          vega?: string;
          filmyfly?: string;
          hdplay?: string;
          updatedAt?: number;
        };
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not refresh live domains.');
      }
      if (data.discoveredDomains) {
        setDiscoveredDomains(data.discoveredDomains);
      }
      setAutoIngestFeedback('Refreshed live upstream domains.');
    } catch (err) {
      setAutoIngestFeedback(
        err instanceof Error ? err.message : 'Failed to refresh live domains.'
      );
    } finally {
      setRefreshingDomains(false);
    }
  };

  // Editor state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<VideoItem>(createEmptyDraft);
  const [newServerLabel, setNewServerLabel] = useState('Server 1 · HD Stream');
  const [newServerQuality, setNewServerQuality] = useState('1080p');
  const [newServerInput, setNewServerInput] = useState('');
  const [newDlLabel, setNewDlLabel] = useState('HD Open Release');
  const [newDlQuality, setNewDlQuality] = useState('1080p');
  const [newDlFormat, setNewDlFormat] = useState('MP4');
  const [newDlLicense, setNewDlLicense] = useState('CC-BY / Public Domain');
  const [newDlUrl, setNewDlUrl] = useState('');
  const [editorMessage, setEditorMessage] = useState<string | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [syncLiveOnSave, setSyncLiveOnSave] = useState(true);

  // Ads Manager state
  const [adDraft, setAdDraft] = useState<AdConfig>(() => adConfig ?? DEFAULT_AD_CONFIG);
  const [adSaving, setAdSaving] = useState(false);
  const [adFeedback, setAdFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [inmobiTesting, setInmobiTesting] = useState(false);
  const [inmobiStatus, setInmobiStatus] = useState<string>(
    'Ready (App Key: 10000272245 · Tap Test Fill)'
  );
  const [admobStatus, setAdmobStatus] = useState<string>(() =>
    isNativeCapacitorApp() ? getNativeAdmobStatus() : 'Web Preview (InMobi VAST Video Ad active)'
  );

  useEffect(() => {
    if (adConfig) {
      setAdDraft(adConfig);
    }
  }, [adConfig]);

  useEffect(() => {
    let active = true;
    fetch(apiUrl('/api/ads/config'), { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { adConfig?: AdConfig } | null) => {
        if (active && data?.adConfig) {
          setAdDraft(data.adConfig);
        }
      })
      .catch(() => {
        // Keep current state cleanly
      });
    return () => {
      active = false;
    };
  }, []);

  // App Update Broadcast state
  const [relVersion, setRelVersion] = useState(
    currentRelease?.version || OPENFRAME_APP_VERSION
  );
  const [relTitle, setRelTitle] = useState('New Movies, TV Shows & Features Update');
  const [relNotes, setRelNotes] = useState(
    'New movies, live TV shows (Bigg Boss, Kapil Comedy, CID), and app enhancements are live!'
  );
  const [relApkUrl, setRelApkUrl] = useState(currentRelease?.apkUrl || '');
  const [relForceUpdate, setRelForceUpdate] = useState(true);
  const [relSubmitting, setRelSubmitting] = useState(false);
  const [relFeedback, setRelFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [githubRepoInput, setGithubRepoInput] = useState(
    currentRelease?.githubRepo && !/^by7484040420-cell\/Ai$/i.test(currentRelease.githubRepo.trim())
      ? currentRelease.githubRepo
      : ''
  );
  const [githubBranchInput, setGithubBranchInput] = useState(
    currentRelease?.githubBranch || 'main'
  );
  const [githubSyncing, setGithubSyncing] = useState(false);
  const [githubFeedback, setGithubFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [backendOriginInput, setBackendOriginInput] = useState(
    () => domainConfig?.customAppDomain || getSavedBackendOrigin() || getBackendOrigin()
  );
  const [backendSavedMsg, setBackendSavedMsg] = useState<string | null>(null);

  // Custom Domain Name state
  const [customAppDomainInput, setCustomAppDomainInput] = useState(
    () => domainConfig?.customAppDomain || getSavedBackendOrigin() || ''
  );
  const [customMirrorDomainInput, setCustomMirrorDomainInput] = useState(
    () => domainConfig?.customMirrorDomain || ''
  );
  const [domainSaving, setDomainSaving] = useState(false);
  const [domainVerifying, setDomainVerifying] = useState(false);
  const [domainFeedback, setDomainFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (domainConfig) {
      if (domainConfig.customAppDomain) {
        setCustomAppDomainInput(domainConfig.customAppDomain);
        setBackendOriginInput(domainConfig.customAppDomain);
      }
      if (domainConfig.customMirrorDomain !== undefined) {
        setCustomMirrorDomainInput(domainConfig.customMirrorDomain || '');
      }
    }
  }, [domainConfig]);

  useEffect(() => {
    let active = true;
    fetch(apiUrl('/api/domain/config'), { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { domainConfig?: DomainConfig } | null) => {
        if (active && data?.domainConfig) {
          if (data.domainConfig.customAppDomain) {
            setCustomAppDomainInput(data.domainConfig.customAppDomain);
            setBackendOriginInput(data.domainConfig.customAppDomain);
          }
          if (data.domainConfig.customMirrorDomain) {
            setCustomMirrorDomainInput(data.domainConfig.customMirrorDomain);
          }
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleSaveCustomDomain = async (e?: FormEvent) => {
    e?.preventDefault();
    if (domainSaving) return;
    setDomainSaving(true);
    setDomainFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/domain/config'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customAppDomain: customAppDomainInput.trim(),
          customMirrorDomain: customMirrorDomainInput.trim(),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        domainConfig?: DomainConfig;
        error?: string;
      };
      if (!res.ok || !data.domainConfig) {
        setDomainFeedback({ ok: false, text: data.error || 'Could not save custom domain.' });
        return;
      }
      const savedOrigin = data.domainConfig.customAppDomain || '';
      setSharedCustomDomain(savedOrigin);
      setSavedBackendOrigin(savedOrigin);
      if (savedOrigin) setBackendOriginInput(savedOrigin);
      onDomainConfigUpdated?.(data.domainConfig);
      setDomainFeedback({
        ok: true,
        text: savedOrigin
          ? `Custom domain saved (${savedOrigin})! Share links, Watch Party invites & Android APK sync now use your domain.`
          : 'Custom domain cleared. Reverted to default app server URL.',
      });
    } catch {
      setDomainFeedback({ ok: false, text: 'Network error saving domain settings.' });
    } finally {
      setDomainSaving(false);
    }
  };

  const handleVerifyCustomDomain = async () => {
    const clean = normalizeDomainToOrigin(customAppDomainInput);
    if (!clean) {
      setDomainFeedback({ ok: false, text: 'Enter a valid domain first (e.g. movies.yourdomain.com).' });
      return;
    }
    setDomainVerifying(true);
    setDomainFeedback(null);
    try {
      const res = await fetch(apiUrl(`/api/domain/verify?domain=${encodeURIComponent(clean)}`));
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      setDomainFeedback({
        ok: Boolean(data.ok),
        text: data.message || data.error || 'Could not verify domain.',
      });
    } catch {
      setDomainFeedback({ ok: false, text: 'DNS verification request timed out.' });
    } finally {
      setDomainVerifying(false);
    }
  };

  // Catalog filter
  const [adminSearch, setAdminSearch] = useState('');

  const handleMetadataSearch = async (e: FormEvent) => {
    e.preventDefault();
    const q = lookupQuery.trim();
    if (!q) return;

    setLookupLoading(true);
    setLookupError(null);
    try {
      const res = await fetch(apiUrl(`/api/metadata/lookup?q=${encodeURIComponent(q)}`));
      const raw = await res.text();
      let data: {
        results?: MetadataSearchResult[];
        omdbConfigured?: boolean;
        tmdbConfigured?: boolean;
        error?: string;
      };
      try {
        data = JSON.parse(raw);
      } catch {
        throw new Error(`Unexpected response from metadata endpoint (HTTP ${res.status}).`);
      }

      if (!res.ok) {
        throw new Error(data.error || `Metadata lookup failed (${res.status})`);
      }

      setApiInfo({
        omdb: Boolean(data.omdbConfigured),
        tmdb: Boolean(data.tmdbConfigured),
      });
      setLookupResults(data.results ?? []);
      if ((data.results ?? []).length === 0) {
        setLookupError('No matching titles found across TVmaze, Internet Archive, or IMDb/TMDb.');
      }
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : 'Unable to query metadata API.');
    } finally {
      setLookupLoading(false);
    }
  };

  const handleLoadResultToEditor = (item: MetadataSearchResult) => {
    setEditingId(null);
    setDraft({
      ...createEmptyDraft(),
      title: item.title,
      year: item.year,
      imdbId: item.imdbId ?? '',
      rating: item.rating ?? '',
      director: item.director ?? '',
      cast: item.cast ?? '',
      category: item.category,
      duration: item.duration,
      channel: item.source,
      servers: item.suggestedServers,
      downloads: item.suggestedDownloads,
      srtUrl: item.srtUrl,
      posterUrl: item.posterUrl,
      description: item.description,
    });
    setEditorMessage(`Loaded metadata from ${item.source}. Add or review servers, then save.`);
    setEditorError(null);
    setSection('editor');
  };

  const handleAddServerToDraft = () => {
    setEditorError(null);
    const parsed = parseEmbedInput(newServerInput);
    if (!parsed.ok) {
      setEditorError(parsed.error);
      return;
    }

    const server: EmbedServer = {
      id: `srv-${Date.now().toString(36)}`,
      label: newServerLabel.trim() || `Server ${draft.servers.length + 1}`,
      embedUrl: parsed.embedUrl,
      sourceUrl: parsed.sourceUrl,
      sourceHost: parsed.sourceHost,
      kind: parsed.kind,
      quality: newServerQuality.trim() || 'HD',
    };

    setDraft((prev) => ({
      ...prev,
      servers: [...prev.servers, server],
    }));
    setNewServerInput('');
    setNewServerLabel(`Server ${draft.servers.length + 2} · Mirror`);
  };

  const handleAddDownloadToDraft = () => {
    setEditorError(null);
    const trimmed = newDlUrl.trim();
    if (!trimmed.startsWith('/api/') && !isValidHttpsUrl(trimmed)) {
      setEditorError('Download links must be valid HTTPS URLs.');
      return;
    }

    const dl: DownloadOption = {
      id: `dl-${Date.now().toString(36)}`,
      label: newDlLabel.trim() || 'Direct Download',
      quality: newDlQuality.trim() || '1080p',
      format: newDlFormat.trim() || 'MP4',
      url: trimmed,
      license: newDlLicense.trim() || 'Open License',
    };

    setDraft((prev) => ({
      ...prev,
      downloads: [...prev.downloads, dl],
    }));
    setNewDlUrl('');
  };

  const handleAdminMovieFileSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setEditorError(null);
    setEditorMessage(null);
    setUploadedHostLabel(null);

    const applyUploadedStream = (
      streamUrl: string,
      hostLabel: string,
      posterOverride?: string,
      durationLabel?: string
    ) => {
      const cleanName =
        file.name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[-_]+/g, ' ').trim() ||
        'Uploaded Movie';
      const newSrv: EmbedServer = {
        id: `srv-up-${Date.now().toString(36)}`,
        label: 'Direct Cloud MP4 · HD',
        embedUrl: streamUrl,
        sourceUrl: streamUrl,
        sourceHost: 'cloud-cdn',
        kind: 'video',
        quality: '1080p',
      };
      const newDl: DownloadOption = {
        id: `dl-up-${Date.now().toString(36)}`,
        label: 'Direct Cloud MP4',
        quality: '1080p',
        format: file.name.toLowerCase().endsWith('.webm') ? 'WEBM' : 'MP4',
        url: streamUrl,
        license: 'Admin Upload',
      };
      setDraft((prev) => ({
        ...prev,
        title: prev.title.trim() ? prev.title : cleanName,
        duration:
          durationLabel && (prev.duration === '12m' || prev.duration === 'HD' || !prev.duration.trim())
            ? durationLabel
            : prev.duration,
        posterUrl: prev.posterUrl?.trim() ? prev.posterUrl : posterOverride,
        category: prev.category === 'Custom' ? 'Hindi Dub' : prev.category,
        servers: [newSrv, ...prev.servers.filter((s) => s.embedUrl !== streamUrl)],
        downloads: [newDl, ...prev.downloads.filter((d) => d.url !== streamUrl)],
      }));
      setUploadedHostLabel(hostLabel);
      setEditorMessage(
        `Video uploaded to ${hostLabel}! Review title/category below and click "Publish Live" to share with all users.`
      );
    };

    if (cloudHost === 'cloudinary') {
      const cn = cldCloudName.trim();
      const preset = cldPreset.trim();
      if (!cn || !preset) {
        setEditorError('Enter your Cloudinary Cloud Name & Unsigned Upload Preset first.');
        return;
      }
      if (file.size > 100 * 1024 * 1024) {
        setEditorError('Cloudinary free video tier supports up to 100 MB. Switch to Built-in Free Cloud S3 for up to 200 MB.');
        return;
      }
      setSavedCloudinaryConfig({ cloudName: cn, uploadPreset: preset });
      setUploadPct(1);
      const form = new FormData();
      form.append('file', file);
      form.append('upload_preset', preset);

      const xhr = new XMLHttpRequest();
      xhr.open('POST', `https://api.cloudinary.com/v1_1/${encodeURIComponent(cn)}/video/upload`);
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          setUploadPct(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
        }
      };
      xhr.onload = () => {
        setUploadPct(null);
        try {
          const data = JSON.parse(xhr.responseText) as {
            secure_url?: string;
            duration?: number;
            error?: { message?: string };
          };
          if (xhr.status >= 200 && xhr.status < 300 && data.secure_url) {
            const thumbUrl = data.secure_url.replace(/\.(mp4|webm|mov|mkv)(\?.*)?$/i, '.jpg');
            let durLabel: string | undefined;
            if (typeof data.duration === 'number' && data.duration > 0) {
              const mins = Math.floor(data.duration / 60);
              const secs = Math.floor(data.duration % 60);
              durLabel = `${mins}:${String(secs).padStart(2, '0')}`;
            }
            applyUploadedStream(
              data.secure_url,
              'Cloudinary Free CDN',
              /^https:\/\//i.test(thumbUrl) ? thumbUrl : undefined,
              durLabel
            );
          } else {
            setEditorError(data.error?.message || 'Cloudinary upload rejected.');
          }
        } catch {
          setEditorError('Unexpected response from Cloudinary.');
        }
      };
      xhr.onerror = () => {
        setUploadPct(null);
        setEditorError('Network error uploading to Cloudinary.');
      };
      xhr.send(form);
      return;
    }

    if (file.size > 200 * 1024 * 1024) {
      setEditorError('Maximum free cloud upload size is 200 MB per movie file.');
      return;
    }

    setUploadPct(1);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', apiUrl(`/api/videos/external-upload?filename=${encodeURIComponent(file.name)}`));
    xhr.setRequestHeader('Content-Type', file.type || 'video/mp4');
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        setUploadPct(Math.min(98, Math.round((ev.loaded / ev.total) * 100)));
      }
    };
    xhr.onload = () => {
      setUploadPct(null);
      try {
        const res = JSON.parse(xhr.responseText) as {
          ok?: boolean;
          hostName?: string;
          streamUrl?: string;
          error?: string;
        };
        if (xhr.status >= 200 && xhr.status < 300 && res.streamUrl) {
          applyUploadedStream(res.streamUrl, res.hostName || 'External Cloud S3 CDN');
        } else {
          setEditorError(res.error || 'Could not upload movie to cloud server.');
        }
      } catch {
        setEditorError('Unexpected response from cloud uploader.');
      }
    };
    xhr.onerror = () => {
      setUploadPct(null);
      setEditorError('Network error while uploading movie.');
    };
    xhr.send(file);
  };

  const handleSaveAdsConfig = async (e: FormEvent) => {
    e.preventDefault();
    setAdSaving(true);
    setAdFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/ads/config'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adConfig: adDraft }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        adConfig?: AdConfig;
        onlineUsersNotified?: number;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.adConfig) {
        throw new Error(data.error || 'Could not save Ads settings.');
      }
      setAdDraft(data.adConfig);
      onAdConfigUpdated?.(data.adConfig);
      setAdFeedback({
        ok: true,
        text: data.adConfig.enabled
          ? `Ads are now LIVE across all users (${data.onlineUsersNotified ?? 0} online connected).`
          : 'Ads are saved and currently OFF — users see a clean ad-free app.',
      });
    } catch (err) {
      setAdFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to update Ads settings.',
      });
    } finally {
      setAdSaving(false);
    }
  };

  const handleSaveDraft = (e: FormEvent) => {
    e.preventDefault();
    setEditorError(null);
    setEditorMessage(null);

    let nextServers = [...draft.servers];
    if (newServerInput.trim()) {
      const parsedPending = parseEmbedInput(newServerInput);
      if (!parsedPending.ok) {
        setEditorError(parsedPending.error);
        return;
      }
      nextServers = [
        ...nextServers,
        {
          id: `srv-${Date.now().toString(36)}`,
          label: newServerLabel.trim() || `Server ${nextServers.length + 1}`,
          embedUrl: parsedPending.embedUrl,
          sourceUrl: parsedPending.sourceUrl,
          sourceHost: parsedPending.sourceHost,
          kind: parsedPending.kind,
          quality: newServerQuality.trim() || 'HD',
        },
      ];
      setNewServerInput('');
    }

    if (!draft.title.trim()) {
      setEditorError('Movie / Show Title is required.');
      return;
    }
    if (nextServers.length === 0) {
      setEditorError('Upload a movie file OR paste a video/iframe link before publishing.');
      return;
    }

    const cleanPoster = draft.posterUrl?.trim();
    if (cleanPoster && !isValidHttpsUrl(cleanPoster)) {
      setEditorError('Poster URL must be a valid HTTPS link.');
      return;
    }

    const normalizedItem: VideoItem = {
      ...draft,
      servers: nextServers,
      title: draft.title.trim(),
      year: draft.year.trim() || '2026',
      posterUrl: cleanPoster || undefined,
    };

    onSaveVideo(normalizedItem, Boolean(editingId), syncLiveOnSave);

    setEditorMessage(
      editingId
        ? `Updated catalog entry${syncLiveOnSave ? ' and synced live to all users.' : '.'}`
        : `Published "${draft.title.trim()}"${syncLiveOnSave ? ' live to all users.' : '.'}`
    );
    setEditingId(null);
    setUploadedHostLabel(null);
    setDraft(createEmptyDraft());
    setSection('catalog');
  };

  const handleSaveGithubConfig = async (e: FormEvent) => {
    e.preventDefault();
    setGithubSyncing(true);
    setGithubFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/github/config'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          githubRepo: githubRepoInput.trim(),
          githubBranch: githubBranchInput.trim() || 'main',
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        updated?: boolean;
        release?: AppReleaseInfo;
        statusText?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Could not save GitHub configuration.');
      }
      if (data.updated && data.release) {
        onReleasePublished?.(data.release);
      }
      setGithubFeedback({
        ok: true,
        text: data.statusText || 'GitHub Auto-OTA connected!',
      });
    } catch (err) {
      setGithubFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'GitHub config failed.',
      });
    } finally {
      setGithubSyncing(false);
    }
  };

  const handleSyncGithubNow = async (forceBroadcast = false) => {
    setGithubSyncing(true);
    setGithubFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/github/sync'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: forceBroadcast }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        updated?: boolean;
        release?: AppReleaseInfo;
        statusText?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'GitHub sync failed.');
      }
      if (data.updated && data.release) {
        onReleasePublished?.(data.release);
      }
      setGithubFeedback({
        ok: true,
        text: data.statusText || 'Checked GitHub repository.',
      });
    } catch (err) {
      setGithubFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'GitHub sync failed.',
      });
    } finally {
      setGithubSyncing(false);
    }
  };

  const handlePublishAppUpdate = async (e: FormEvent) => {
    e.preventDefault();
    setRelSubmitting(true);
    setRelFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/app-update'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: relVersion.trim() || OPENFRAME_APP_VERSION,
          title: relTitle.trim(),
          notes: relNotes.trim(),
          apkUrl: relApkUrl.trim() || undefined,
          forceUpdate: relForceUpdate,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        release?: AppReleaseInfo;
        onlineUsersNotified?: number;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.release) {
        throw new Error(data.error || 'Could not publish update.');
      }
      onReleasePublished?.(data.release);
      setRelFeedback({
        ok: true,
        text: `Update v${data.release.version} (Build #${data.release.buildNumber}) pushed live! ${
          data.onlineUsersNotified ?? 0
        } connected users locked until they update, and APK users apply it inside the app with zero reinstall.`,
      });
    } catch (err) {
      setRelFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Failed to push update.',
      });
    } finally {
      setRelSubmitting(false);
    }
  };

  const handleAutoSyncAllApps = async () => {
    setRelSubmitting(true);
    setRelFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/app-update/auto-sync'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = (await res.json()) as {
        ok?: boolean;
        release?: AppReleaseInfo;
        catalogRevision?: number;
        onlineUsersNotified?: number;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.release) {
        throw new Error(data.error || 'Auto-sync broadcast failed.');
      }
      onReleasePublished?.(data.release);
      setRelFeedback({
        ok: true,
        text: `Auto-synced Build #${data.release.buildNumber} & Catalog Rev #${
          data.catalogRevision ?? 1
        } to all Android APK, PWA, and Web users (${data.onlineUsersNotified ?? 0} online right now).`,
      });
    } catch (err) {
      setRelFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Auto-sync broadcast failed.',
      });
    } finally {
      setRelSubmitting(false);
    }
  };

  const handleEditExisting = (item: VideoItem) => {
    setEditingId(item.id);
    setDraft(item);
    setEditorMessage(null);
    setEditorError(null);
    setSection('editor');
  };

  const filteredCatalog = videos.filter((v) => {
    if (!adminSearch.trim()) return true;
    const q = adminSearch.toLowerCase();
    return (
      v.title.toLowerCase().includes(q) ||
      (v.imdbId ?? '').toLowerCase().includes(q) ||
      v.category.toLowerCase().includes(q)
    );
  });

  const publishedCount = videos.filter((v) => v.published).length;
  const totalServers = videos.reduce((sum, v) => sum + v.servers.length, 0);
  const totalDownloads = videos.reduce((sum, v) => sum + v.downloads.length, 0);

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div className="space-y-1.5">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Catalog Admin Panel
          </h1>
          <p className="text-sm text-zinc-400">
            Import IMDb/public metadata via API, attach multiple iframe servers and open-license
            downloads, and manage your catalog locally.
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenFeedManager}
          className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-800 whitespace-nowrap shrink-0 self-start"
        >
          <Database className="h-4 w-4 text-rose-400" aria-hidden="true" />
          <span>Backup / Export JSON</span>
        </button>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4">
          <p className="text-xs text-zinc-400">Total Titles</p>
          <p className="mt-1 font-mono-tabular text-2xl font-bold text-white">{videos.length}</p>
        </div>
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4">
          <p className="text-xs text-zinc-400">Published</p>
          <p className="mt-1 font-mono-tabular text-2xl font-bold text-emerald-400">
            {publishedCount}
          </p>
        </div>
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4">
          <p className="text-xs text-zinc-400">Embed Servers</p>
          <p className="mt-1 font-mono-tabular text-2xl font-bold text-white">{totalServers}</p>
        </div>
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4">
          <p className="text-xs text-zinc-400">Download Mirrors</p>
          <p className="mt-1 font-mono-tabular text-2xl font-bold text-white">{totalDownloads}</p>
        </div>
        <div className="col-span-2 sm:col-span-1 rounded-xl border border-zinc-800 bg-zinc-900/70 p-4">
          <p className="text-xs text-zinc-400">Ads Status</p>
          <p
            className={`mt-1 font-mono-tabular text-2xl font-bold ${
              adDraft.enabled ? 'text-amber-400' : 'text-zinc-400'
            }`}
          >
            {adDraft.enabled ? 'ON' : 'OFF'}
          </p>
        </div>
      </div>

      {/* Section Tabs */}
      <div
        className="flex flex-wrap items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900 p-1 w-fit"
        role="tablist"
        aria-label="Admin sections"
      >
        <button
          type="button"
          role="tab"
          aria-selected={section === 'editor'}
          onClick={() => setSection('editor')}
          className={`inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
            section === 'editor' ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          <span>1. {editingId ? 'Edit Movie' : 'Upload / Add Movie'}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'importer'}
          onClick={() => setSection('importer')}
          className={`min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
            section === 'importer' ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          2. IMDb / API Importer
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'catalog'}
          onClick={() => setSection('catalog')}
          className={`min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
            section === 'catalog' ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          3. Manage Catalog ({videos.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'ads'}
          onClick={() => setSection('ads')}
          className={`inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
            section === 'ads' ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Megaphone className="h-3.5 w-3.5" aria-hidden="true" />
          <span>4. Ads Manager ({adDraft.enabled ? 'ON' : 'OFF'})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'updates'}
          onClick={() => setSection('updates')}
          className={`inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
            section === 'updates' ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Rocket className="h-3.5 w-3.5" aria-hidden="true" />
          <span>5. Push App Update</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'domain'}
          onClick={() => setSection('domain')}
          className={`inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
            section === 'domain' ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Globe className="h-3.5 w-3.5" aria-hidden="true" />
          <span>6. Custom Domain</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'providers'}
          onClick={() => setSection('providers')}
          className={`inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
            section === 'providers' ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Server className="h-3.5 w-3.5" aria-hidden="true" />
          <span>7. Provider QC</span>
        </button>
      </div>

      {/* TAB 7: Developer Provider Quality Control & Plug-in Validator */}
      {section === 'providers' && <ProviderQcDashboard />}

      {/* TAB 2: IMDb / Public API Importer & Zero-Touch Auto-Uploader */}
      {section === 'importer' && (
        <div className="space-y-6">
          <section className="rounded-2xl border border-emerald-500/30 bg-emerald-950/15 p-5 sm:p-6 space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Zap className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                  <h2 className="text-base font-semibold text-white">
                    Zero-Touch Auto Movie Uploader
                  </h2>
                </div>
                <p className="text-xs text-zinc-300 leading-relaxed">
                  Automatically discovers rotating domains and scans HDHub4u, VegaMovies,
                  HDPlay4u, Internet Archive &amp; Dailymotion to publish new daily movies without
                  breaking existing titles.
                </p>
              </div>

              <button
                type="button"
                disabled={autoIngestBusy}
                onClick={() => void handleUpdateAutoIngest({ enabled: !autoIngest.enabled })}
                className={`inline-flex min-h-[40px] items-center justify-center rounded-xl px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  autoIngest.enabled
                    ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                    : 'border border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                }`}
              >
                {autoIngest.enabled ? 'Auto-Upload: ON' : 'Auto-Upload: PAUSED'}
              </button>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-t border-emerald-500/20 pt-4">
              <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-300">
                <label className="inline-flex items-center gap-2">
                  <span className="text-zinc-400">Scan every</span>
                  <select
                    value={autoIngest.intervalMinutes}
                    disabled={autoIngestBusy}
                    onChange={(e) =>
                      void handleUpdateAutoIngest({ intervalMinutes: Number(e.target.value) })
                    }
                    className="min-h-[36px] rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 text-xs text-white focus:border-emerald-500 focus:outline-none"
                  >
                    <option value={5}>5 min</option>
                    <option value={15}>15 min</option>
                    <option value={30}>30 min</option>
                    <option value={60}>60 min</option>
                  </select>
                </label>
                <span className="font-mono-tabular text-zinc-400">
                  Total auto-added: <strong className="text-emerald-300">{autoIngest.totalAutoUploaded}</strong>
                </span>
                {autoIngest.lastRunAt > 0 && (
                  <span className="font-mono-tabular text-zinc-400">
                    Last scan: {new Date(autoIngest.lastRunAt).toLocaleTimeString()} (+
                    {autoIngest.lastAddedCount})
                  </span>
                )}
                {autoIngest.lastSourceSummary && (
                  <span className="font-mono-tabular text-zinc-500">
                    {autoIngest.lastSourceSummary}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={refreshingDomains}
                  onClick={() => void handleRefreshLiveDomains()}
                  className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${refreshingDomains ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{refreshingDomains ? 'Detecting...' : 'Refresh Live Domains'}</span>
                </button>
                <button
                  type="button"
                  disabled={autoIngestBusy || autoIngest.running}
                  onClick={() => void handleUpdateAutoIngest({ triggerNow: true })}
                  className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-600/20 px-4 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-600/30 disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${autoIngestBusy || autoIngest.running ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>
                    {autoIngestBusy || autoIngest.running ? 'Scanning Feeds...' : 'Scan & Upload Now'}
                  </span>
                </button>
              </div>
            </div>

            {(discoveredDomains.hdhub4u ||
              discoveredDomains.vega ||
              discoveredDomains.filmyfly ||
              discoveredDomains.hdplay) && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-emerald-500/15 pt-3 text-[11px] font-mono-tabular text-zinc-400">
                {discoveredDomains.hdhub4u && (
                  <span>
                    HDHub4u: <strong className="text-zinc-200">{discoveredDomains.hdhub4u.replace(/^https?:\/\//i, '')}</strong>
                  </span>
                )}
                {discoveredDomains.vega && (
                  <span>
                    VegaMovies: <strong className="text-zinc-200">{discoveredDomains.vega.replace(/^https?:\/\//i, '')}</strong>
                  </span>
                )}
                {discoveredDomains.filmyfly && (
                  <span>
                    FilmyFly: <strong className="text-zinc-200">{discoveredDomains.filmyfly.replace(/^https?:\/\//i, '')}</strong>
                  </span>
                )}
                {discoveredDomains.hdplay && (
                  <span>
                    HDPlay4u: <strong className="text-zinc-200">{discoveredDomains.hdplay.replace(/^https?:\/\//i, '')}</strong>
                  </span>
                )}
              </div>
            )}

            {autoIngestFeedback && (
              <p className="text-xs text-emerald-300" role="status">
                {autoIngestFeedback}
              </p>
            )}
          </section>

          <section className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 sm:p-6 space-y-5">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-white">
                Import Movie or Series via IMDb ID / Title Search
              </h2>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Queries TVmaze (free IMDb lookup) and Internet Archive (public-domain movies &amp;
                direct embeds) immediately, plus OMDb and TMDb automatically if `OMDB_API_KEY` or
                `TMDB_API_KEY` is added in Settings &gt; Secrets.
              </p>
            </div>

          <form onSubmit={handleMetadataSearch} className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500"
                aria-hidden="true"
              />
              <input
                type="text"
                value={lookupQuery}
                onChange={(e) => setLookupQuery(e.target.value)}
                placeholder="Enter IMDb ID (e.g. tt0944947) or title (e.g. Sintel, Cosmos, Metropolis)"
                className="w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-950 pl-10 pr-4 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={lookupLoading || !lookupQuery.trim()}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-rose-600 px-5 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              {lookupLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Search className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{lookupLoading ? 'Fetching API...' : 'Lookup Metadata'}</span>
            </button>
          </form>

          {apiInfo && (
            <p className="text-xs text-zinc-400">
              Active APIs: TVmaze IMDb + Internet Archive
              {apiInfo.omdb ? ' + OMDb (IMDb)' : ''}
              {apiInfo.tmdb ? ' + TMDb' : ''}
            </p>
          )}

          {lookupError && (
            <p className="text-xs text-amber-300" role="alert">
              {lookupError}
            </p>
          )}

          {lookupResults.length > 0 && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {lookupResults.map((res, idx) => (
                <div
                  key={`${res.source}-${res.title}-${idx}`}
                  className="flex flex-col justify-between gap-4 rounded-xl border border-zinc-800 bg-zinc-950/70 p-4"
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                      <span className="font-medium text-rose-400">{res.source}</span>
                      <span className="font-mono-tabular">
                        {res.year}
                        {res.rating ? ` · ★ ${res.rating}` : ''}
                        {res.imdbId ? ` · ${res.imdbId}` : ''}
                      </span>
                    </div>
                    <h3 className="text-sm font-semibold text-white">{res.title}</h3>
                    <p className="text-xs text-zinc-400 line-clamp-3 leading-relaxed">
                      {res.description || 'No synopsis returned by API.'}
                    </p>
                    {res.suggestedServers.length > 0 && (
                      <p className="text-[11px] text-emerald-400">
                        Includes {res.suggestedServers.length} embed server &amp;{' '}
                        {res.suggestedDownloads.length} open download link
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => handleLoadResultToEditor(res)}
                    className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-800 whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Load into Editor</span>
                  </button>
                </div>
              ))}
            </div>
          )}
          </section>
        </div>
      )}

      {/* TAB 1: Upload / Add / Edit Movie Form */}
      {section === 'editor' && (
        <form
          onSubmit={handleSaveDraft}
          className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 sm:p-6 space-y-6"
        >
          <div className="flex items-center justify-between gap-3 border-b border-zinc-800 pb-4">
            <h2 className="text-base font-semibold text-white">
              {editingId ? `Editing: ${draft.title}` : 'Upload Movie File or Add Stream Link'}
            </h2>
            {editingId && (
              <button
                type="button"
                onClick={() => {
                  setEditingId(null);
                  setDraft(createEmptyDraft());
                }}
                className="text-xs text-zinc-400 hover:text-zinc-200 underline underline-offset-4"
              >
                Reset to New Entry
              </button>
            )}
          </div>

          {/* Direct Movie / Video Cloud Uploader */}
          <div className="rounded-xl border border-zinc-800 bg-zinc-950/80 p-4 space-y-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-0.5">
                <p className="text-xs font-semibold text-white flex items-center gap-2">
                  <CloudUpload className="h-4 w-4 text-rose-400" aria-hidden="true" />
                  <span>Direct Movie Upload (MP4 / WebM / MOV)</span>
                </p>
                <p className="text-[11px] text-zinc-400">
                  Select a movie or video file from your device — uploads to cloud CDN and publishes live to all users.
                </p>
              </div>
              <div className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 p-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setCloudHost('filebin')}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                    cloudHost === 'filebin' ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  Free Cloud S3 (200 MB)
                </button>
                <button
                  type="button"
                  onClick={() => setCloudHost('cloudinary')}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                    cloudHost === 'cloudinary' ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  Cloudinary CDN
                </button>
              </div>
            </div>

            {cloudHost === 'cloudinary' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  type="text"
                  value={cldCloudName}
                  onChange={(e) => setCldCloudName(e.target.value)}
                  placeholder="Cloudinary Cloud Name"
                  className="min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
                />
                <input
                  type="text"
                  value={cldPreset}
                  onChange={(e) => setCldPreset(e.target.value)}
                  placeholder="Unsigned Upload Preset"
                  className="min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
                />
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <label
                className={`inline-flex min-h-[42px] cursor-pointer items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-600/15 px-4 text-xs font-semibold text-rose-200 hover:bg-rose-600 hover:text-white transition-colors ${
                  uploadPct !== null ? 'pointer-events-none opacity-60' : ''
                }`}
              >
                {uploadPct !== null ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Upload className="h-4 w-4" aria-hidden="true" />
                )}
                <span>
                  {uploadPct !== null
                    ? `Uploading ${uploadPct}%...`
                    : 'Choose Movie File to Upload'}
                </span>
                <input
                  type="file"
                  accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.mkv"
                  onChange={handleAdminMovieFileSelected}
                  className="sr-only"
                />
              </label>

              {uploadedHostLabel && (
                <span className="text-xs font-medium text-emerald-400">
                  Ready on {uploadedHostLabel}
                </span>
              )}
            </div>

            {uploadPct !== null && (
              <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
                <div
                  className="h-full bg-rose-500 transition-all duration-200"
                  style={{ width: `${Math.max(5, uploadPct)}%` }}
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">Title</label>
              <input
                type="text"
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                placeholder="Movie or Series Title"
                className="w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">Year</label>
              <input
                type="text"
                value={draft.year}
                onChange={(e) => setDraft({ ...draft, year: e.target.value })}
                placeholder="2026"
                className="font-mono-tabular w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">Category</label>
              <select
                value={draft.category}
                onChange={(e) =>
                  setDraft({ ...draft, category: e.target.value as VideoCategory })
                }
                className="w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">IMDb ID</label>
              <input
                type="text"
                value={draft.imdbId ?? ''}
                onChange={(e) => setDraft({ ...draft, imdbId: e.target.value })}
                placeholder="tt1727587"
                className="font-mono-tabular w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">IMDb Rating</label>
              <input
                type="text"
                value={draft.rating ?? ''}
                onChange={(e) => setDraft({ ...draft, rating: e.target.value })}
                placeholder="7.8"
                className="font-mono-tabular w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">Runtime</label>
              <input
                type="text"
                value={draft.duration}
                onChange={(e) => setDraft({ ...draft, duration: e.target.value })}
                placeholder="15m"
                className="font-mono-tabular w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">Director</label>
              <input
                type="text"
                value={draft.director ?? ''}
                onChange={(e) => setDraft({ ...draft, director: e.target.value })}
                placeholder="Director name"
                className="w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-4">
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">Cast</label>
              <input
                type="text"
                value={draft.cast ?? ''}
                onChange={(e) => setDraft({ ...draft, cast: e.target.value })}
                placeholder="Actor 1, Actor 2"
                className="w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-4">
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                Poster Image URL (HTTPS, Optional)
              </label>
              <input
                type="url"
                value={draft.posterUrl ?? ''}
                onChange={(e) => setDraft({ ...draft, posterUrl: e.target.value })}
                placeholder="https://..."
                className="w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-4">
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">Synopsis</label>
              <textarea
                rows={2}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                placeholder="Brief storyline description..."
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
            </div>
          </div>

          {/* Multi-Server Embeds Builder */}
          <div className="border-t border-zinc-800 pt-5 space-y-3">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <Server className="h-4 w-4 text-rose-400" aria-hidden="true" />
              <span>Embed Servers ({draft.servers.length})</span>
            </h3>

            {draft.servers.length > 0 && (
              <div className="space-y-2">
                {draft.servers.map((srv) => (
                  <div
                    key={srv.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-zinc-100">
                        {srv.label} ({srv.quality || 'HD'})
                      </p>
                      <p className="font-mono-tabular text-[11px] text-zinc-400 truncate">
                        {srv.embedUrl}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          servers: prev.servers.filter((s) => s.id !== srv.id),
                        }))
                      }
                      className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-rose-400"
                      aria-label={`Remove ${srv.label}`}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
              <input
                type="text"
                value={newServerLabel}
                onChange={(e) => setNewServerLabel(e.target.value)}
                placeholder="Server 1 · HD Stream"
                className="sm:col-span-3 min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
              <input
                type="text"
                value={newServerQuality}
                onChange={(e) => setNewServerQuality(e.target.value)}
                placeholder="1080p"
                className="sm:col-span-2 min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
              <input
                type="text"
                value={newServerInput}
                onChange={(e) => setNewServerInput(e.target.value)}
                placeholder="Stream URL, .mp4 link, or <iframe> code"
                className="sm:col-span-5 min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleAddServerToDraft}
                className="sm:col-span-2 min-h-[42px] rounded-xl border border-zinc-700 bg-zinc-800 px-3 text-xs font-medium text-white hover:bg-zinc-700 whitespace-nowrap"
              >
                + Add Server
              </button>
            </div>
          </div>

          {/* Open-License Downloads Builder */}
          <div className="border-t border-zinc-800 pt-5 space-y-3">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <Download className="h-4 w-4 text-rose-400" aria-hidden="true" />
              <span>Open-License Download Links ({draft.downloads.length})</span>
            </h3>

            {draft.downloads.length > 0 && (
              <div className="space-y-2">
                {draft.downloads.map((dl) => (
                  <div
                    key={dl.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-zinc-100">
                        {dl.label} · {dl.quality} · {dl.format} · {dl.license}
                      </p>
                      <p className="font-mono-tabular text-[11px] text-zinc-400 truncate">
                        {dl.url}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          downloads: prev.downloads.filter((d) => d.id !== dl.id),
                        }))
                      }
                      className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-rose-400"
                      aria-label={`Remove ${dl.label}`}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
              <input
                type="text"
                value={newDlLabel}
                onChange={(e) => setNewDlLabel(e.target.value)}
                placeholder="Label"
                className="sm:col-span-3 min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
              <input
                type="text"
                value={newDlQuality}
                onChange={(e) => setNewDlQuality(e.target.value)}
                placeholder="1080p"
                className="sm:col-span-2 min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
              <input
                type="text"
                value={newDlFormat}
                onChange={(e) => setNewDlFormat(e.target.value)}
                placeholder="MP4"
                className="sm:col-span-2 min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
              <input
                type="text"
                value={newDlLicense}
                onChange={(e) => setNewDlLicense(e.target.value)}
                placeholder="CC-BY 4.0"
                className="sm:col-span-2 min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
              <input
                type="url"
                value={newDlUrl}
                onChange={(e) => setNewDlUrl(e.target.value)}
                placeholder="https://archive.org/..."
                className="sm:col-span-3 min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={handleAddDownloadToDraft}
              className="min-h-[40px] rounded-xl border border-zinc-700 bg-zinc-800 px-4 text-xs font-medium text-white hover:bg-zinc-700"
            >
              + Add Download Link
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-800 pt-4">
            <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-300">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.published}
                  onChange={(e) => setDraft({ ...draft, published: e.target.checked })}
                  className="accent-rose-600 h-4 w-4"
                />
                <span>Published on Home</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(draft.featured)}
                  onChange={(e) => setDraft({ ...draft, featured: e.target.checked })}
                  className="accent-rose-600 h-4 w-4"
                />
                <span>Featured Hero Banner</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-emerald-300">
                <input
                  type="checkbox"
                  checked={syncLiveOnSave}
                  onChange={(e) => setSyncLiveOnSave(e.target.checked)}
                  className="accent-emerald-500 h-4 w-4"
                />
                <span>Push Live to All Users</span>
              </label>
            </div>

            <button
              type="submit"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-rose-600 px-6 py-2 text-xs font-semibold text-white hover:bg-rose-500 transition-colors whitespace-nowrap"
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              <span>{editingId ? 'Save Changes' : 'Publish Entry'}</span>
            </button>
          </div>

          {editorError && (
            <p className="text-xs text-rose-400" role="alert">
              {editorError}
            </p>
          )}
          {editorMessage && <p className="text-xs text-emerald-400">{editorMessage}</p>}
        </form>
      )}

      {/* TAB 3: Manage Catalog Table */}
      {section === 'catalog' && (
        <section className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1 max-w-sm">
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500"
                aria-hidden="true"
              />
              <input
                type="search"
                value={adminSearch}
                onChange={(e) => setAdminSearch(e.target.value)}
                placeholder="Filter catalog by title, IMDb ID, or genre..."
                className="w-full min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-950 pl-10 pr-4 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => {
                setEditingId(null);
                setDraft(createEmptyDraft());
                setSection('editor');
              }}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 whitespace-nowrap shrink-0 self-start"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>New Title</span>
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800 text-zinc-400">
                <tr>
                  <th className="py-3 pr-4 font-medium">Title</th>
                  <th className="py-3 px-3 font-medium">Year / IMDb</th>
                  <th className="py-3 px-3 font-medium">Category</th>
                  <th className="py-3 px-3 font-medium">Servers</th>
                  <th className="py-3 px-3 font-medium">Downloads</th>
                  <th className="py-3 px-3 font-medium">Status</th>
                  <th className="py-3 pl-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {filteredCatalog.map((item) => (
                  <tr key={item.id} className="hover:bg-zinc-950/40">
                    <td className="py-3 pr-4 font-medium text-zinc-100 max-w-[220px] truncate">
                      {item.title}
                    </td>
                    <td className="py-3 px-3 font-mono-tabular text-zinc-400 whitespace-nowrap">
                      {item.year}
                      {item.imdbId ? ` · ${item.imdbId}` : ''}
                    </td>
                    <td className="py-3 px-3 text-zinc-300 whitespace-nowrap">{item.category}</td>
                    <td className="py-3 px-3 font-mono-tabular text-zinc-300">
                      {item.servers.length}
                    </td>
                    <td className="py-3 px-3 font-mono-tabular text-zinc-300">
                      {item.downloads.length}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span
                        className={
                          item.published ? 'text-emerald-400 font-medium' : 'text-zinc-500'
                        }
                      >
                        {item.published ? 'Published' : 'Draft'}
                      </span>
                    </td>
                    <td className="py-3 pl-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onToggleFeatured(item.id)}
                          title="Set as Hero Featured"
                          aria-label={`Feature ${item.title}`}
                          className={`min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg hover:bg-zinc-800 ${
                            item.featured ? 'text-amber-400' : 'text-zinc-500'
                          }`}
                        >
                          <Star
                            className={`h-4 w-4 ${item.featured ? 'fill-current' : ''}`}
                            aria-hidden="true"
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => onTogglePublished(item.id)}
                          title={item.published ? 'Unpublish' : 'Publish'}
                          aria-label={`Toggle publish for ${item.title}`}
                          className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                        >
                          {item.published ? (
                            <Eye className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <EyeOff className="h-4 w-4" aria-hidden="true" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleEditExisting(item)}
                          title="Edit"
                          aria-label={`Edit ${item.title}`}
                          className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
                        >
                          <Edit3 className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteVideo(item.id)}
                          title="Delete"
                          aria-label={`Delete ${item.title}`}
                          className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-800 hover:text-rose-400"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 4: Ads Manager (Disabled by Default Until Admin Turns ON) */}
      {section === 'ads' && (
        <form
          onSubmit={handleSaveAdsConfig}
          className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 sm:p-6 space-y-6"
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b border-zinc-800 pb-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-white flex items-center gap-2">
                <Megaphone className="h-4.5 w-4.5 text-amber-400" aria-hidden="true" />
                <span>Ads &amp; Sponsorship Manager</span>
              </h2>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Ads are currently{' '}
                <strong className={adDraft.enabled ? 'text-amber-300' : 'text-zinc-200'}>
                  {adDraft.enabled ? 'ENABLED' : 'OFF (No ads shown to users)'}
                </strong>
                . Turn the master switch ON whenever you are ready to run banner, pre-roll, or footer ads across all users.
              </p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={adDraft.enabled}
              onClick={() => setAdDraft((prev) => ({ ...prev, enabled: !prev.enabled }))}
              className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl border px-4 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                adDraft.enabled
                  ? 'border-emerald-500/60 bg-emerald-600 text-white hover:bg-emerald-500'
                  : 'border-zinc-700 bg-zinc-950 text-zinc-300 hover:bg-zinc-800'
              }`}
            >
              <span>{adDraft.enabled ? 'Master Ads: ON' : 'Master Ads: OFF'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Slot 1: Home Banner Ad */}
            <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">1. Home Banner Ad</h3>
                  <p className="text-[11px] text-zinc-400">Shown below the spotlight hero on Browse Home.</p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={adDraft.bannerEnabled}
                    onChange={(e) => setAdDraft((prev) => ({ ...prev, bannerEnabled: e.target.checked }))}
                    className="accent-rose-600 h-4 w-4"
                  />
                  <span>Enable Slot</span>
                </label>
              </div>

              <div className="space-y-2.5">
                <input
                  type="text"
                  value={adDraft.bannerTitle}
                  onChange={(e) => setAdDraft((prev) => ({ ...prev, bannerTitle: e.target.value }))}
                  placeholder="Headline (e.g. Sponsored Offer)"
                  className="w-full min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
                />
                <input
                  type="text"
                  value={adDraft.bannerText}
                  onChange={(e) => setAdDraft((prev) => ({ ...prev, bannerText: e.target.value }))}
                  placeholder="Short description text..."
                  className="w-full min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="url"
                    value={adDraft.bannerImageUrl ?? ''}
                    onChange={(e) => setAdDraft((prev) => ({ ...prev, bannerImageUrl: e.target.value }))}
                    placeholder="Banner Image URL (HTTPS)"
                    className="min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={adDraft.bannerCtaText}
                    onChange={(e) => setAdDraft((prev) => ({ ...prev, bannerCtaText: e.target.value }))}
                    placeholder="Button text (Visit Now)"
                    className="min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
                  />
                </div>
                <input
                  type="url"
                  value={adDraft.bannerLinkUrl ?? ''}
                  onChange={(e) => setAdDraft((prev) => ({ ...prev, bannerLinkUrl: e.target.value }))}
                  placeholder="Target Link URL (https://...)"
                  className="w-full min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
                />
              </div>
            </div>

            {/* Slot 2: Pre-Roll Video / Sponsor Ad */}
            <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">2. Player Video Ads (Google IMA / InMobi VAST)</h3>
                  <p className="text-[11px] text-zinc-400">
                    YouTube-style skippable in-stream video ads rendered strictly inside the player frame (never full-screen AdMob popups during movies). AdMob Rewarded stays active for optional Ad-Free passes, and HTTP 204 No-Fill resumes the movie cleanly.
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-zinc-200 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={adDraft.preRollEnabled}
                    onChange={(e) => setAdDraft((prev) => ({ ...prev, preRollEnabled: e.target.checked }))}
                    className="accent-rose-600 h-4 w-4"
                  />
                  <span>Enable Slot</span>
                </label>
              </div>

              <div className="space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
                  <label className="inline-flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={adDraft.useGoogleImaSdk !== false}
                      onChange={(e) =>
                        setAdDraft((prev) => ({ ...prev, useGoogleImaSdk: e.target.checked }))
                      }
                      className="accent-amber-500 h-4 w-4"
                    />
                    <span>Use Google IMA HTML5 SDK (in-player)</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-emerald-200 cursor-pointer sm:col-span-2">
                    <input
                      type="checkbox"
                      checked={adDraft.cricketOverBreakAdsEnabled !== false}
                      onChange={(e) =>
                        setAdDraft((prev) => ({
                          ...prev,
                          cricketOverBreakAdsEnabled: e.target.checked,
                        }))
                      }
                      className="accent-emerald-500 h-4 w-4"
                    />
                    <span>Live Cricket Over-Break Ads (har completed over par 1 short ad)</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer sm:col-span-2">
                    <input
                      type="checkbox"
                      checked={Boolean(adDraft.useFullscreenAdmobFallback)}
                      onChange={(e) =>
                        setAdDraft((prev) => ({
                          ...prev,
                          useFullscreenAdmobFallback: e.target.checked,
                        }))
                      }
                      className="accent-rose-500 h-4 w-4"
                    />
                    <span>Allow fullscreen AdMob popup fallback (off = sirf YouTube-style player ke andar video ads)</span>
                  </label>
                  <p className="sm:col-span-2 text-[11px] leading-relaxed text-zinc-400">
                    AdMob Interstitial hamesha fullscreen popup banner banata hai. YouTube jaisa video-box ad ke liye <strong className="text-zinc-200">InMobi VAST</strong> (Pending Review), <strong className="text-zinc-200">Google Ad Manager VAST tag</strong>, ya apna <strong className="text-zinc-200">Direct Sponsor MP4 / Banner image</strong> use karein — ye Private DNS (<code className="text-amber-300">dns.adguard.com</code>) par bhi player ke andar hi smoothly chalta hai.
                  </p>
                  <div className="flex items-center gap-2">
                    <label
                      htmlFor="cp-ad-env-select"
                      className="text-[10px] font-medium uppercase tracking-wide text-zinc-400 whitespace-nowrap"
                    >
                      Ad Mode
                    </label>
                    <select
                      id="cp-ad-env-select"
                      value={adDraft.adEnvironment ?? 'auto'}
                      onChange={(e) =>
                        setAdDraft((prev) => ({
                          ...prev,
                          adEnvironment: e.target.value as 'auto' | 'test' | 'live',
                        }))
                      }
                      className="w-full min-h-[34px] rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 text-xs text-zinc-100 focus:border-amber-400 focus:outline-none"
                    >
                      <option value="auto">Auto (Real Configured Tag — No Auto Test Ad)</option>
                      <option value="test">Test Mode (Google Sample Ad)</option>
                      <option value="live">Live Production Only</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <label className="text-[10px] font-medium uppercase tracking-wide text-amber-300">
                      InMobi App Key
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={adDraft.inmobiAppKey ?? ''}
                      onChange={(e) => {
                        const val = e.target.value.replace(/\D/g, '').slice(0, 24);
                        setAdDraft((prev) => ({
                          ...prev,
                          inmobiAppKey: val,
                          preRollVastUrl: buildInMobiVastUrl(
                            prev.inmobiPlacementId || DEFAULT_INMOBI_PLACEMENT_ID,
                            val || DEFAULT_INMOBI_APP_KEY
                          ),
                        }));
                      }}
                      placeholder="10000272245"
                      className="w-full min-h-[40px] rounded-xl border border-amber-500/40 bg-zinc-900 px-3 text-xs font-mono text-zinc-100 focus:border-amber-400 focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-medium uppercase tracking-wide text-amber-300">
                      InMobi Video Placement ID
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={adDraft.inmobiPlacementId ?? ''}
                      onChange={(e) => {
                        const val = e.target.value.replace(/\D/g, '').slice(0, 24);
                        setAdDraft((prev) => ({
                          ...prev,
                          inmobiPlacementId: val,
                          preRollVastUrl: buildInMobiVastUrl(
                            val || DEFAULT_INMOBI_PLACEMENT_ID,
                            prev.inmobiAppKey || DEFAULT_INMOBI_APP_KEY
                          ),
                        }));
                      }}
                      placeholder="10000936904"
                      className="w-full min-h-[40px] rounded-xl border border-amber-500/40 bg-zinc-900 px-3 text-xs font-mono text-zinc-100 focus:border-amber-400 focus:outline-none"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/25 bg-zinc-900/70 px-3 py-2 text-[11px]">
                  <span className="text-zinc-300 min-w-0 truncate">
                    InMobi VAST:{' '}
                    <span className={inmobiStatus.includes('live skippable') ? 'text-emerald-400 font-medium' : 'text-amber-300 font-medium'}>
                      {inmobiStatus}
                    </span>
                  </span>
                  <button
                    type="button"
                    disabled={inmobiTesting}
                    onClick={() => {
                      setInmobiTesting(true);
                      const key = adDraft.inmobiAppKey || DEFAULT_INMOBI_APP_KEY;
                      const pid = adDraft.inmobiPlacementId || DEFAULT_INMOBI_PLACEMENT_ID;
                      fetch(
                        apiUrl(
                          `/api/ads/inmobi/vast?debug=1&appKey=${encodeURIComponent(key)}&placementId=${encodeURIComponent(pid)}`
                        ),
                        { cache: 'no-store' }
                      )
                        .then((r) => r.json())
                        .then((data: { message?: string; filled?: boolean }) => {
                          setInmobiStatus(
                            data?.message || (data?.filled ? 'Ad Filled (200)' : 'No Fill (204)')
                          );
                        })
                        .catch(() => setInmobiStatus('Network check failed'))
                        .finally(() => setInmobiTesting(false));
                    }}
                    className="rounded-lg border border-amber-500/40 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/15 disabled:opacity-60"
                  >
                    {inmobiTesting ? 'Checking…' : 'Test InMobi Fill'}
                  </button>
                </div>
                <input
                  type="text"
                  value={adDraft.preRollTitle}
                  onChange={(e) => setAdDraft((prev) => ({ ...prev, preRollTitle: e.target.value }))}
                  placeholder="Sponsor Title"
                  className="w-full min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
                />
                <input
                  type="url"
                  value={adDraft.preRollVastUrl ?? ''}
                  onChange={(e) => setAdDraft((prev) => ({ ...prev, preRollVastUrl: e.target.value }))}
                  placeholder="Google Ad Manager / InMobi VAST Skippable Video Tag URL (HTTPS)"
                  className="w-full min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
                />
                <input
                  type="url"
                  value={adDraft.preRollMediaUrl ?? ''}
                  onChange={(e) => setAdDraft((prev) => ({ ...prev, preRollMediaUrl: e.target.value }))}
                  placeholder="Fallback Pre-Roll MP4 Video or Poster Image URL (HTTPS, optional)"
                  className="w-full min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <label className="text-[10px] font-medium uppercase tracking-wide text-zinc-400">
                      AdMob App ID
                    </label>
                    <input
                      type="text"
                      value={adDraft.admobAppId ?? ''}
                      onChange={(e) => setAdDraft((prev) => ({ ...prev, admobAppId: e.target.value }))}
                      placeholder="ca-app-pub-...~..."
                      className="w-full min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs font-mono text-zinc-100 focus:border-rose-500 focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-medium uppercase tracking-wide text-zinc-400">
                      App Open Ad Unit ID (optional, Test ID in Debug)
                    </label>
                    <input
                      type="text"
                      value={adDraft.admobAppOpenId ?? ''}
                      onChange={(e) =>
                        setAdDraft((prev) => ({ ...prev, admobAppOpenId: e.target.value }))
                      }
                      placeholder="ca-app-pub-.../..."
                      className="w-full min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs font-mono text-zinc-100 focus:border-rose-500 focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-medium uppercase tracking-wide text-zinc-400">
                      Interstitial Ad Unit ID (Full-screen backup only)
                    </label>
                    <input
                      type="text"
                      value={adDraft.admobInterstitialId ?? ''}
                      onChange={(e) =>
                        setAdDraft((prev) => ({ ...prev, admobInterstitialId: e.target.value }))
                      }
                      placeholder="ca-app-pub-.../1178855189"
                      className="w-full min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs font-mono text-zinc-100 focus:border-rose-500 focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-medium uppercase tracking-wide text-amber-300">
                      Banner Ad Unit ID (16:9 In-Player Video Style)
                    </label>
                    <input
                      type="text"
                      value={adDraft.admobBannerId ?? ''}
                      onChange={(e) =>
                        setAdDraft((prev) => ({ ...prev, admobBannerId: e.target.value }))
                      }
                      placeholder="ca-app-pub-.../XXXXXXXXXX (Test ID in Debug)"
                      className="w-full min-h-[40px] rounded-xl border border-amber-500/40 bg-zinc-900 px-3 text-xs font-mono text-zinc-100 focus:border-amber-400 focus:outline-none"
                    />
                    <p className="text-[10px] text-amber-200/80">
                      Paste your real Google AdMob Banner Ad Unit ID here to show Google Ads in the 16:9 player box style (live earnings require a Release APK). Currently empty if blank.
                    </p>
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-medium uppercase tracking-wide text-emerald-400">
                      Rewarded Video Ad ID
                    </label>
                    <input
                      type="text"
                      value={adDraft.admobRewardedId ?? ''}
                      onChange={(e) =>
                        setAdDraft((prev) => ({ ...prev, admobRewardedId: e.target.value }))
                      }
                      placeholder="ca-app-pub-.../2150668849"
                      className="w-full min-h-[40px] rounded-xl border border-emerald-500/40 bg-zinc-900 px-3 text-xs font-mono text-zinc-100 focus:border-emerald-400 focus:outline-none"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800/80 bg-zinc-900/60 px-3 py-2 text-[11px]">
                  <span className="text-zinc-300">
                    AdMob Status:{' '}
                    <span className={hasNativeAdmobEngine() ? 'text-emerald-400 font-medium' : 'text-amber-300 font-medium'}>
                      {admobStatus}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setAdmobStatus(
                        isNativeCapacitorApp()
                          ? getNativeAdmobStatus()
                          : 'Web Preview (InMobi VAST Video Ad active)'
                      )
                    }
                    className="rounded-lg border border-zinc-700 px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800"
                  >
                    Refresh Status
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <input
                    type="url"
                    value={adDraft.preRollLinkUrl ?? ''}
                    onChange={(e) => setAdDraft((prev) => ({ ...prev, preRollLinkUrl: e.target.value }))}
                    placeholder="Sponsor Link (https://...)"
                    className="sm:col-span-2 min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
                  />
                  <div className="flex items-center gap-2">
                    <label className="text-[11px] text-zinc-400 whitespace-nowrap">Skip (sec)</label>
                    <input
                      type="number"
                      min={2}
                      max={30}
                      value={adDraft.preRollSkipSec}
                      onChange={(e) =>
                        setAdDraft((prev) => ({
                          ...prev,
                          preRollSkipSec: Math.min(30, Math.max(2, Number(e.target.value) || 5)),
                        }))
                      }
                      className="font-mono-tabular w-full min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Slot 3: Footer Sponsor Strip & Optional Custom Network Script */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 border-t border-zinc-800 pt-4">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-white">3. Footer Sponsor Strip</h3>
                <label className="inline-flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={adDraft.footerAdEnabled}
                    onChange={(e) => setAdDraft((prev) => ({ ...prev, footerAdEnabled: e.target.checked }))}
                    className="accent-rose-600 h-4 w-4"
                  />
                  <span>Enable Footer Slot</span>
                </label>
              </div>
              <input
                type="text"
                value={adDraft.footerAdText}
                onChange={(e) => setAdDraft((prev) => ({ ...prev, footerAdText: e.target.value }))}
                placeholder="Footer sponsor text..."
                className="w-full min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
              <input
                type="url"
                value={adDraft.footerAdLinkUrl ?? ''}
                onChange={(e) => setAdDraft((prev) => ({ ...prev, footerAdLinkUrl: e.target.value }))}
                placeholder="Footer link URL (https://...)"
                className="w-full min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-white">
                4. Custom Ad Network Embed Tag (Optional, Sandboxed Iframe)
              </h3>
              <textarea
                rows={3}
                value={adDraft.customHtmlSnippet ?? ''}
                onChange={(e) => setAdDraft((prev) => ({ ...prev, customHtmlSnippet: e.target.value }))}
                placeholder="Optional AdSense / third-party banner HTML snippet (only runs inside sandboxed iframe when Master Ads is ON)..."
                className="font-mono-tabular w-full rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800 pt-4">
            <p className="text-xs text-zinc-400">
              Changes sync immediately to all web &amp; APK users via WebSocket.
            </p>
            <button
              type="submit"
              disabled={adSaving}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-rose-600 px-6 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
            >
              {adSaving ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{adSaving ? 'Saving Ads...' : 'Save & Sync Ads Settings'}</span>
            </button>
          </div>

          {adFeedback && (
            <p
              role="status"
              className={`text-xs rounded-xl border px-3.5 py-2.5 ${
                adFeedback.ok
                  ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
                  : 'border-rose-500/40 bg-rose-950/40 text-rose-200'
              }`}
            >
              {adFeedback.text}
            </p>
          )}
        </form>
      )}

      {/* TAB 4: Push Live App & Feature Update Broadcast */}
      {section === 'updates' && (
        <section className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 sm:p-6 space-y-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-zinc-800 pb-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-white flex items-center gap-2">
                <Rocket className="h-4.5 w-4.5 text-rose-500" aria-hidden="true" />
                <span>Live Auto-Sync &amp; Feature Update Broadcast</span>
              </h2>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Movies added via Admin/API and any new app features automatically sync across every Android APK, PWA, and Web app with zero reinstall. Use the button below to push an instant live sync right now.
              </p>
            </div>
            <div className="flex flex-col sm:items-end gap-2 shrink-0">
              <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2 text-xs font-mono-tabular text-zinc-300">
                <div>
                  Live Build: <span className="text-emerald-400 font-semibold">v{currentRelease?.version || OPENFRAME_APP_VERSION} (#{currentRelease?.buildNumber || 200})</span>
                </div>
                <div className="text-[11px] text-zinc-400 mt-0.5">
                  Online Users Connected: <span className="text-white font-semibold">{onlineUsersCount}</span>
                </div>
              </div>
              <button
                type="button"
                disabled={relSubmitting}
                onClick={() => void handleAutoSyncAllApps()}
                className="cp-btn-emerald inline-flex min-h-[38px] items-center gap-1.5 rounded-xl px-4 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
              >
                <Rocket className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{relSubmitting ? 'Syncing...' : 'Sync All Apps Now (Movies + UI)'}</span>
              </button>
            </div>
          </div>

          <form onSubmit={handlePublishAppUpdate} className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  Version Number
                </label>
                <input
                  type="text"
                  value={relVersion}
                  onChange={(e) => setRelVersion(e.target.value)}
                  placeholder="2.2.0"
                  required
                  className="font-mono-tabular w-full min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  Update Headline
                </label>
                <input
                  type="text"
                  value={relTitle}
                  onChange={(e) => setRelTitle(e.target.value)}
                  placeholder="Added Bigg Boss Live & New Hindi Movies"
                  required
                  className="w-full min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                What&apos;s New (Visible to All Users on Update Banner)
              </label>
              <textarea
                rows={3}
                value={relNotes}
                onChange={(e) => setRelNotes(e.target.value)}
                placeholder="Describe new features, TV shows, movies, or improvements..."
                required
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                Optional Updated Android APK Download URL (HTTPS only, for native APK upgrades)
              </label>
              <input
                type="url"
                value={relApkUrl}
                onChange={(e) => setRelApkUrl(e.target.value)}
                placeholder="https://github.com/.../releases/latest/download/OpenFrame.apk"
                className="w-full min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={relForceUpdate}
                  onChange={(e) => setRelForceUpdate(e.target.checked)}
                  className="accent-rose-600 h-4 w-4"
                />
                <span>Mandatory Update Lock (APK chalne ke liye user ko Update Now dabana hoga)</span>
              </label>

              <button
                type="submit"
                disabled={relSubmitting}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-rose-600 px-6 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
              >
                {relSubmitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Rocket className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{relSubmitting ? 'Broadcasting...' : 'Push Mandatory In-App Update'}</span>
              </button>
            </div>

            {relFeedback && (
              <p
                role="status"
                className={`text-xs rounded-xl border px-3.5 py-2.5 ${
                  relFeedback.ok
                    ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-950/40 text-rose-200'
                }`}
              >
                {relFeedback.text}
              </p>
            )}
          </form>

          <div className="border-t border-zinc-800 pt-5 space-y-3">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-white">
                GitHub Auto-OTA Sync (Git Push = Auto Update Inside APK)
              </h3>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Connect your GitHub repository below. Whenever you push code changes to GitHub, CinePulse builds the live web bundle on branch <span className="font-mono-tabular text-zinc-200">ota-dist</span> and pushes an automatic in-app update to every user&apos;s APK without reinstalling.
              </p>
            </div>

            <form onSubmit={handleSaveGithubConfig} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <input
                type="text"
                value={githubRepoInput}
                onChange={(e) => setGithubRepoInput(e.target.value)}
                placeholder="owner/repo (e.g. username/cinepulse)"
                className="sm:col-span-6 min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
              <input
                type="text"
                value={githubBranchInput}
                onChange={(e) => setGithubBranchInput(e.target.value)}
                placeholder="main"
                className="sm:col-span-2 min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={githubSyncing}
                className="sm:col-span-2 min-h-[40px] rounded-xl cp-btn-glass px-3 text-xs font-semibold text-white disabled:opacity-50 whitespace-nowrap"
              >
                Save Repo
              </button>
              <button
                type="button"
                disabled={githubSyncing}
                onClick={() => void handleSyncGithubNow(true)}
                className="sm:col-span-2 min-h-[40px] rounded-xl cp-btn-emerald px-3 text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
              >
                {githubSyncing ? 'Syncing...' : 'Sync GitHub'}
              </button>
            </form>

            {githubFeedback && (
              <p
                role="status"
                className={`text-xs rounded-xl border px-3 py-2 ${
                  githubFeedback.ok
                    ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-950/40 text-rose-200'
                }`}
              >
                {githubFeedback.text}
              </p>
            )}
          </div>

          <div className="border-t border-zinc-800 pt-5 space-y-2.5">
            <h3 className="text-xs font-semibold text-white">
              APK Cloud Backend URL (For Native Android App Sync)
            </h3>
            <p className="text-[11px] text-zinc-400">
              Your installed Android APKs connect here for live streams, Watch Party, and instant OTA updates without rebuilding the APK.
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="url"
                value={backendOriginInput}
                onChange={(e) => setBackendOriginInput(e.target.value)}
                placeholder="https://your-cinepulse-server.run.app"
                className="flex-1 min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  setSavedBackendOrigin(backendOriginInput);
                  setBackendSavedMsg('Backend server URL saved. Reloading catalog...');
                  window.setTimeout(() => setBackendSavedMsg(null), 4000);
                }}
                className="min-h-[40px] rounded-xl border border-zinc-700 bg-zinc-800 px-4 text-xs font-semibold text-white hover:bg-zinc-700 whitespace-nowrap"
              >
                Save Server URL
              </button>
            </div>
            {backendSavedMsg && <p className="text-xs text-emerald-400">{backendSavedMsg}</p>}
          </div>
        </section>
      )}

      {/* TAB 6: Custom Domain Name Configuration */}
      {section === 'domain' && (
        <section className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 sm:p-6 space-y-5">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-white flex items-center gap-2">
              <Globe className="h-4 w-4 text-rose-400" aria-hidden="true" />
              <span>Custom Domain Name (Web, Share Links &amp; Android APK)</span>
            </h2>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Add your own domain name (for example <span className="font-mono-tabular text-zinc-200">movies.yourdomain.com</span>) so Watch Party invites, share links, and your Android APK connect under your own domain.
            </p>
          </div>

          <form onSubmit={handleSaveCustomDomain} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="custom-app-domain" className="block text-xs font-medium text-zinc-300">
                Your Custom App Domain Name
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="custom-app-domain"
                  type="text"
                  value={customAppDomainInput}
                  onChange={(e) => setCustomAppDomainInput(e.target.value)}
                  placeholder="movies.yourdomain.com or https://movies.yourdomain.com"
                  className="flex-1 min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={domainVerifying || !customAppDomainInput.trim()}
                  onClick={() => void handleVerifyCustomDomain()}
                  className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800 px-4 text-xs font-semibold text-zinc-100 hover:bg-zinc-700 disabled:opacity-50 whitespace-nowrap"
                >
                  {domainVerifying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  <span>Verify DNS</span>
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="custom-mirror-domain" className="block text-xs font-medium text-zinc-300">
                Optional Custom Media Mirror Domain (Optional)
              </label>
              <input
                id="custom-mirror-domain"
                type="text"
                value={customMirrorDomainInput}
                onChange={(e) => setCustomMirrorDomainInput(e.target.value)}
                placeholder="https://cdn-mirror.yourdomain.com (leave empty for default)"
                className="w-full min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="submit"
                disabled={domainSaving}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-rose-600 px-5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                {domainSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                <span>{domainSaving ? 'Saving...' : 'Save Custom Domain'}</span>
              </button>

              {(customAppDomainInput || customMirrorDomainInput) && (
                <button
                  type="button"
                  disabled={domainSaving}
                  onClick={() => {
                    setCustomAppDomainInput('');
                    setCustomMirrorDomainInput('');
                    setSharedCustomDomain('');
                    setSavedBackendOrigin('');
                  }}
                  className="inline-flex min-h-[42px] items-center rounded-xl border border-zinc-800 bg-zinc-950 px-4 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
                >
                  Clear Fields
                </button>
              )}
            </div>

            {domainFeedback && (
              <p
                role="status"
                className={`text-xs rounded-xl border px-3.5 py-2.5 ${
                  domainFeedback.ok
                    ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
                    : 'border-amber-500/40 bg-amber-950/40 text-amber-200'
                }`}
              >
                {domainFeedback.text}
              </p>
            )}
          </form>

          <div className="rounded-xl border border-zinc-800 bg-zinc-950/80 p-4 space-y-2 text-xs text-zinc-400">
            <p className="font-semibold text-zinc-200">How to connect your domain live (DNS Setup):</p>
            <ol className="list-decimal list-inside space-y-1 leading-relaxed">
              <li>
                Open your domain DNS panel (Cloudflare, GoDaddy, or Namecheap) and add a{' '}
                <span className="font-mono-tabular text-zinc-200">CNAME</span> record pointing your domain to{' '}
                <span className="font-mono-tabular text-emerald-300">
                  {typeof window !== 'undefined' ? window.location.host : 'your-server-host'}
                </span>
                .
              </li>
              <li>Enable SSL / Full HTTPS proxy (Cloudflare Orange Cloud or Cloud Run custom domain mapping).</li>
              <li>Enter your domain above and tap <strong className="text-zinc-200">Save Custom Domain</strong> &amp; <strong className="text-zinc-200">Verify DNS</strong>.</li>
            </ol>
          </div>

          <DomainResilienceCard />
        </section>
      )}
    </div>
  );
}
