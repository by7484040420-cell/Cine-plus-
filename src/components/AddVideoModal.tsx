import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import { CheckCircle2, CloudUpload, Link2, Loader2, Upload, X } from 'lucide-react';
import type { DownloadOption, EmbedServer, VideoCategory, VideoItem } from '../types/video.ts';
import {
  apiUrl,
  getSavedCloudinaryConfig,
  setSavedCloudinaryConfig,
} from '../utils/appRuntime.ts';
import { isValidHttpsUrl, parseEmbedInput } from '../utils/embedParser.ts';

interface AddVideoModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAddVideo: (video: VideoItem, publishLive?: boolean) => void;
}

type ModalInputMode = 'upload' | 'link';
type CloudHostProvider = 'filebin' | 'cloudinary';

const CATEGORIES: VideoCategory[] = [
  'Custom',
  'Study & Live',
  'Hindi Dub',
  'TV Shows',
  'Series',
  'Live Cricket',
  'Cricket News',
  'Live News',
  'Hindi Songs',
  'Bhojpuri Songs',
  'Sci-Fi',
  'Animation',
  'Documentary',
  'Classic',
];

export function AddVideoModal({ isOpen, onClose, onAddVideo }: AddVideoModalProps) {
  const [mode, setMode] = useState<ModalInputMode>('upload');
  const [cloudHost, setCloudHost] = useState<CloudHostProvider>('filebin');
  const [cldCloudName, setCldCloudName] = useState(() => getSavedCloudinaryConfig().cloudName);
  const [cldPreset, setCldPreset] = useState(() => getSavedCloudinaryConfig().uploadPreset);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [uploadedHostLabel, setUploadedHostLabel] = useState<string | null>(null);

  const [rawUrl, setRawUrl] = useState('');
  const [backupDirectUrl, setBackupDirectUrl] = useState('');
  const [title, setTitle] = useState('');
  const [channel, setChannel] = useState('');
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [duration, setDuration] = useState('HD');
  const [category, setCategory] = useState<VideoCategory>('Custom');
  const [downloadUrl, setDownloadUrl] = useState('');
  const [description, setDescription] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [autoPosterUrl, setAutoPosterUrl] = useState<string | undefined>(undefined);
  const [autoDirectServers, setAutoDirectServers] = useState<EmbedServer[]>([]);
  const [fetchingMeta, setFetchingMeta] = useState(false);
  const [publishLiveToAll, setPublishLiveToAll] = useState(true);

  const parsedPreview = useMemo(() => {
    if (!rawUrl.trim()) return null;
    return parseEmbedInput(rawUrl);
  }, [rawUrl]);

  useEffect(() => {
    if (!parsedPreview?.ok || parsedPreview.kind === 'video' || parsedPreview.sourceUrl.startsWith('/api/')) {
      setAutoDirectServers([]);
      setFetchingMeta(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setFetchingMeta(true);
      try {
        const res = await fetch(
          apiUrl(`/api/stream/metadata?url=${encodeURIComponent(parsedPreview.sourceUrl)}`)
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          title?: string;
          posterUrl?: string;
          duration?: string;
          year?: string;
          description?: string;
          directServers?: EmbedServer[];
        };
        if (cancelled) return;
        if (data.title) {
          setTitle((prev) => (prev.trim() ? prev : data.title!));
        }
        if (data.duration && data.duration !== 'HD') {
          setDuration((prev) => (prev === 'HD' || prev === '10:00' || !prev.trim() ? data.duration! : prev));
        }
        if (data.year) {
          setYear(data.year);
        }
        if (data.description) {
          setDescription((prev) => (prev.trim() ? prev : data.description!));
        }
        if (data.posterUrl) setAutoPosterUrl(data.posterUrl);
        setAutoDirectServers(Array.isArray(data.directServers) ? data.directServers : []);
      } catch {
        // Keep manual entry available
      } finally {
        if (!cancelled) setFetchingMeta(false);
      }
    }, 420);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [parsedPreview]);

  if (!isOpen) return null;

  const handleCloudFileSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setSubmitError(null);
    setUploadedHostLabel(null);

    if (cloudHost === 'cloudinary') {
      const cn = cldCloudName.trim();
      const preset = cldPreset.trim();
      if (!cn || !preset) {
        setSubmitError('Enter your free Cloudinary Cloud Name & Unsigned Upload Preset first.');
        return;
      }
      if (file.size > 100 * 1024 * 1024) {
        setSubmitError('Cloudinary free video tier supports up to 100 MB per file. Switch to Built-in Free Cloud S3 for up to 200 MB.');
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
            playback_url?: string;
            duration?: number;
            error?: { message?: string };
          };
          if (xhr.status >= 200 && xhr.status < 300 && data.secure_url) {
            const mp4Url = data.secure_url;
            const thumbUrl = mp4Url.replace(/\.(mp4|webm|mov|mkv)(\?.*)?$/i, '.jpg');
            const cleanName = file.name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[-_]+/g, ' ').trim();
            setRawUrl(mp4Url);
            setDownloadUrl(mp4Url);
            if (data.playback_url) setBackupDirectUrl(data.playback_url);
            if (/^https:\/\//i.test(thumbUrl)) setAutoPosterUrl(thumbUrl);
            if (cleanName && !title.trim()) setTitle(cleanName);
            if (typeof data.duration === 'number' && data.duration > 0) {
              const mins = Math.floor(data.duration / 60);
              const secs = Math.floor(data.duration % 60);
              setDuration(`${mins}:${String(secs).padStart(2, '0')}`);
            }
            setUploadedHostLabel('Cloudinary Free CDN (Permanent Cloud Stream Ready)');
          } else {
            setSubmitError(data.error?.message || 'Cloudinary upload rejected — verify your Unsigned Preset.');
          }
        } catch {
          setSubmitError('Unexpected response from Cloudinary server.');
        }
      };
      xhr.onerror = () => {
        setUploadPct(null);
        setSubmitError('Network error while uploading to Cloudinary CDN.');
      };
      xhr.send(form);
      return;
    }

    // Default: Built-in Free Fast External Cloud S3 CDN (up to 200 MB, zero account needed)
    if (file.size > 200 * 1024 * 1024) {
      setSubmitError('Maximum free cloud upload size is 200 MB per video.');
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
          title?: string;
          error?: string;
        };
        if (xhr.status >= 200 && xhr.status < 300 && res.streamUrl) {
          setRawUrl(res.streamUrl);
          setDownloadUrl(res.streamUrl);
          if (!title.trim()) {
            setTitle(
              res.title ||
                file.name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[-_]+/g, ' ').trim() ||
                'Uploaded Video'
            );
          }
          setChannel((prev) => prev.trim() || 'OpenFrame Cloud');
          setUploadedHostLabel(res.hostName || 'External Cloud S3 CDN');
        } else {
          setSubmitError(res.error || 'Could not upload video to free cloud server.');
        }
      } catch {
        setSubmitError('Unexpected response from external cloud uploader.');
      }
    };
    xhr.onerror = () => {
      setUploadPct(null);
      setSubmitError('Network error uploading video to free cloud server.');
    };
    xhr.send(file);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (!rawUrl.trim()) {
      setSubmitError(
        mode === 'upload'
          ? 'Select a video file to upload to the free cloud server first.'
          : 'Enter a valid video link or embed code.'
      );
      return;
    }

    const parsed = parseEmbedInput(rawUrl);
    if (!parsed.ok) {
      setSubmitError(parsed.error);
      return;
    }

    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setSubmitError('Please enter a title for this video.');
      return;
    }

    const trimmedDl = downloadUrl.trim();
    const downloads: DownloadOption[] = [];
    if (trimmedDl) {
      if (!trimmedDl.startsWith('/api/') && !isValidHttpsUrl(trimmedDl)) {
        setSubmitError('Optional download link must be a valid HTTPS URL.');
        return;
      }
      downloads.push({
        id: `dl-${Date.now().toString(36)}`,
        label: uploadedHostLabel ? 'Cloud MP4 Download' : 'Direct Source File',
        quality: 'HD',
        format: trimmedDl.toLowerCase().includes('.webm') ? 'WebM' : 'MP4',
        url: trimmedDl,
        license: 'OpenFrame Cloud Release',
      });
    }

    const primaryLabel = uploadedHostLabel
      ? `Server 1 · ${uploadedHostLabel}`
      : `Server ${autoDirectServers.length + 1} · ${parsed.providerLabel.split(' ')[0]}`;

    const servers: VideoItem['servers'] = [
      ...autoDirectServers,
      {
        id: `srv-${Date.now().toString(36)}`,
        label: primaryLabel,
        embedUrl: parsed.embedUrl,
        sourceUrl: parsed.sourceUrl,
        sourceHost: parsed.sourceHost,
        kind: parsed.kind,
        quality: 'HD',
      },
    ];

    const trimmedBackup = backupDirectUrl.trim();
    if (trimmedBackup) {
      const parsedBackup = parseEmbedInput(trimmedBackup);
      if (!parsedBackup.ok) {
        setSubmitError(`Backup direct link invalid: ${parsedBackup.error}`);
        return;
      }
      servers.push({
        id: `srv-backup-${Date.now().toString(36)}`,
        label: parsedBackup.kind === 'video' ? 'Cloud HLS / Direct Backup' : 'Mirror Backup',
        embedUrl: parsedBackup.embedUrl,
        sourceUrl: parsedBackup.sourceUrl,
        sourceHost: parsedBackup.sourceHost,
        kind: parsedBackup.kind,
        quality: 'HD',
      });
    }

    const newItem: VideoItem = {
      id: `custom-${Date.now().toString(36)}`,
      title: cleanTitle,
      year: year.trim() || String(new Date().getFullYear()),
      category,
      duration: duration.trim() || 'HD',
      channel: channel.trim() || 'OpenFrame Cloud',
      servers,
      downloads,
      posterUrl: autoPosterUrl,
      fallbackGradient: 'from-rose-950/50 via-zinc-900 to-zinc-950',
      description:
        description.trim() ||
        (uploadedHostLabel
          ? `Hosted fast on ${uploadedHostLabel} and streaming directly inside OpenFrame.`
          : 'Added with zero-branding playback and automatic direct backup resolution.'),
      addedAt: new Date().toISOString().slice(0, 10),
      published: true,
      isCustom: true,
    };

    onAddVideo(newItem, publishLiveToAll);
    setRawUrl('');
    setBackupDirectUrl('');
    setTitle('');
    setChannel('');
    setYear(String(new Date().getFullYear()));
    setDuration('HD');
    setDownloadUrl('');
    setDescription('');
    setAutoPosterUrl(undefined);
    setAutoDirectServers([]);
    setUploadedHostLabel(null);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/75 backdrop-blur-sm p-0 md:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-video-heading"
    >
      <div className="w-full max-w-lg rounded-t-3xl md:rounded-2xl border border-zinc-800 bg-zinc-950 p-6 max-h-[90vh] overflow-y-auto">
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-zinc-800 md:hidden" />

        <div className="flex items-center justify-between gap-4 pb-4 border-b border-zinc-800">
          <div>
            <h2 id="add-video-heading" className="text-lg font-semibold text-zinc-100">
              Upload or Add Video Stream
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5">
              Upload to a free fast external cloud server &amp; stream straight inside OpenFrame.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
            aria-label="Close dialog"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="mt-4 grid grid-cols-2 gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 p-1">
          <button
            type="button"
            onClick={() => {
              setMode('upload');
              setSubmitError(null);
            }}
            className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors ${
              mode === 'upload' ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <CloudUpload className="h-4 w-4" aria-hidden="true" />
            <span>Upload Video (Free Cloud)</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('link');
              setSubmitError(null);
            }}
            className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors ${
              mode === 'link' ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Link2 className="h-4 w-4" aria-hidden="true" />
            <span>Paste Link / Embed</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {mode === 'upload' ? (
            <div className="space-y-3">
              <div>
                <p className="text-xs font-medium text-zinc-300 mb-1.5">
                  Choose External Free Video Server
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setCloudHost('filebin')}
                    className={`rounded-xl border px-3 py-2 text-left text-xs transition-colors ${
                      cloudHost === 'filebin'
                        ? 'border-rose-500 bg-rose-950/35 text-white'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                    }`}
                  >
                    <span className="block font-semibold">Built-in Free Cloud S3</span>
                    <span className="block text-[11px] text-zinc-400">
                      Zero account · Fast CDN · Up to 200 MB
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCloudHost('cloudinary')}
                    className={`rounded-xl border px-3 py-2 text-left text-xs transition-colors ${
                      cloudHost === 'cloudinary'
                        ? 'border-rose-500 bg-rose-950/35 text-white'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                    }`}
                  >
                    <span className="block font-semibold">Cloudinary Free CDN</span>
                    <span className="block text-[11px] text-zinc-400">
                      Permanent 25 GB + HLS · Needs Free Preset
                    </span>
                  </button>
                </div>
              </div>

              {cloudHost === 'cloudinary' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 rounded-xl border border-zinc-800 bg-zinc-900/70 p-3">
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-300 mb-1">
                      Cloudinary Cloud Name
                    </label>
                    <input
                      type="text"
                      value={cldCloudName}
                      onChange={(e) => setCldCloudName(e.target.value)}
                      placeholder="e.g. demo-cloud"
                      className="w-full min-h-[38px] rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-white focus:border-rose-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-zinc-300 mb-1">
                      Unsigned Upload Preset
                    </label>
                    <input
                      type="text"
                      value={cldPreset}
                      onChange={(e) => setCldPreset(e.target.value)}
                      placeholder="e.g. openframe_unsigned"
                      className="w-full min-h-[38px] rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 text-xs text-white focus:border-rose-500 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <label className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-rose-500/60 bg-rose-950/20 px-4 py-5 text-center cursor-pointer hover:bg-rose-950/35 transition-colors">
                {uploadPct !== null ? (
                  <>
                    <Loader2 className="h-6 w-6 animate-spin text-rose-400" aria-hidden="true" />
                    <span className="text-xs font-semibold text-white">
                      Uploading to {cloudHost === 'cloudinary' ? 'Cloudinary CDN' : 'External Cloud S3'}... {uploadPct}%
                    </span>
                    <div className="w-full max-w-xs h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                      <div
                        className="h-full bg-rose-500 transition-all duration-150"
                        style={{ width: `${uploadPct}%` }}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <Upload className="h-6 w-6 text-rose-400" aria-hidden="true" />
                    <span className="text-xs font-semibold text-white">
                      Tap to Select Video from Phone / PC (MP4, WebM, MOV)
                    </span>
                    <span className="text-[11px] text-zinc-400">
                      Automatically hosts externally &amp; streams directly in OpenFrame player
                    </span>
                  </>
                )}
                <input
                  type="file"
                  accept="video/mp4,video/webm,video/quicktime,video/*"
                  onChange={handleCloudFileSelected}
                  disabled={uploadPct !== null}
                  className="sr-only"
                />
              </label>

              {uploadedHostLabel && rawUrl && (
                <div className="flex items-start gap-2 rounded-xl border border-emerald-500/40 bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-200">
                  <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-400" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="font-semibold">{uploadedHostLabel} · Ready to Play</p>
                    <p className="font-mono-tabular text-[11px] text-emerald-300/80 truncate">
                      {rawUrl}
                    </p>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <>
              <div>
                <label htmlFor="embed-url-input" className="block text-xs font-medium text-zinc-300 mb-1.5">
                  Video Link or &lt;iframe&gt; Code
                </label>
                <textarea
                  id="embed-url-input"
                  rows={2}
                  value={rawUrl}
                  onChange={(e) => {
                    setRawUrl(e.target.value);
                    setUploadedHostLabel(null);
                  }}
                  placeholder="https://.../stream.mp4 or .m3u8 or <iframe src='https://...'></iframe>"
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                />
                {parsedPreview && (
                  <div className="mt-2 text-xs">
                    {parsedPreview.ok ? (
                      <div className="flex items-start gap-2 text-emerald-400">
                        {fetchingMeta ? (
                          <Loader2 className="h-4 w-4 shrink-0 mt-0.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                        )}
                        <div className="min-w-0">
                          <p className="font-medium">
                            {parsedPreview.providerLabel}
                            {fetchingMeta
                              ? ' · Auto-filling title & checking direct stream...'
                              : autoDirectServers.length > 0
                              ? ` · ${autoDirectServers.length} Direct HLS/MP4 server ready`
                              : ''}
                          </p>
                          <p className="font-mono-tabular text-[11px] text-zinc-400 truncate">
                            {parsedPreview.embedUrl}
                          </p>
                        </div>
                      </div>
                    ) : (
                      <p className="text-amber-400">{parsedPreview.error}</p>
                    )}
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="backup-direct-input" className="block text-xs font-medium text-zinc-300 mb-1.5">
                  Backup Direct Video Link (Optional MP4 / M3U8 if iframe blocks)
                </label>
                <input
                  id="backup-direct-input"
                  type="text"
                  value={backupDirectUrl}
                  onChange={(e) => setBackupDirectUrl(e.target.value)}
                  placeholder="https://.../movie.mp4 or https://.../stream.m3u8"
                  className="w-full min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                />
              </div>
            </>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="video-title-input" className="block text-xs font-medium text-zinc-300 mb-1.5">
                Title
              </label>
              <input
                id="video-title-input"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Movie or Video Title"
                className="w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="video-channel-input" className="block text-xs font-medium text-zinc-300 mb-1.5">
                Channel / Uploader Name
              </label>
              <input
                id="video-channel-input"
                type="text"
                value={channel}
                onChange={(e) => setChannel(e.target.value)}
                placeholder="OpenFrame Cloud"
                className="w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label htmlFor="video-category-select" className="block text-xs font-medium text-zinc-300 mb-1.5">
                Category
              </label>
              <select
                id="video-category-select"
                value={category}
                onChange={(e) => setCategory(e.target.value as VideoCategory)}
                className="w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-sm text-zinc-100 focus:border-rose-500 focus:outline-none"
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="video-year-input" className="block text-xs font-medium text-zinc-300 mb-1.5">
                Year
              </label>
              <input
                id="video-year-input"
                type="text"
                value={year}
                onChange={(e) => setYear(e.target.value)}
                placeholder="2026"
                className="font-mono-tabular w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="video-duration-input" className="block text-xs font-medium text-zinc-300 mb-1.5">
                Duration
              </label>
              <input
                id="video-duration-input"
                type="text"
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
                placeholder="HD"
                className="font-mono-tabular w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
              />
            </div>
          </div>

          {mode === 'link' && (
            <div>
              <label htmlFor="video-dl-input" className="block text-xs font-medium text-zinc-300 mb-1.5">
                Direct Download URL (Optional)
              </label>
              <input
                id="video-dl-input"
                type="url"
                value={downloadUrl}
                onChange={(e) => setDownloadUrl(e.target.value)}
                placeholder="https://archive.org/details/..."
                className="w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
              />
            </div>
          )}

          <div>
            <label htmlFor="video-desc-input" className="block text-xs font-medium text-zinc-300 mb-1.5">
              Description (Optional)
            </label>
            <input
              id="video-desc-input"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short summary for this video"
              className="w-full min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
            />
          </div>

          <label className="flex items-center gap-2.5 rounded-xl border border-zinc-800 bg-zinc-900/60 px-3.5 py-2.5 text-xs text-zinc-200 cursor-pointer">
            <input
              type="checkbox"
              checked={publishLiveToAll}
              onChange={(e) => setPublishLiveToAll(e.target.checked)}
              className="accent-rose-600 h-4 w-4 shrink-0"
            />
            <span>Publish Live to All Users (push automatically to everyone&apos;s app)</span>
          </label>

          {submitError && (
            <p className="text-xs text-rose-400" role="alert">
              {submitError}
            </p>
          )}

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-zinc-800 px-4 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-900 whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={uploadPct !== null}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-rose-600 px-5 py-2 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {mode === 'upload' ? (
                <CloudUpload className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{mode === 'upload' ? 'Save & Play Live' : 'Save Embed'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

