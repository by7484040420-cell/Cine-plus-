import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  FileText,
  FileVideo,
  Globe,
  Languages,
  Loader2,
  Play,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { VideoItem } from '../types/video.ts';
import { apiUrl, resolveMediaUrl } from '../utils/appRuntime.ts';
import {
  computeLipSyncRate,
  DEMO_SINTEL_CUES,
  getBcp47ForLang,
  getVoicePitchForSpeaker,
  parseSrtOrVtt,
  pickDeviceVoice,
  STARTER_BASE_ENGLISH_CUES,
  translateSubtitleCues,
  WATCH_LANGUAGES,
  type SubtitleCue,
} from '../utils/onDeviceDub.ts';

type SourceTab = 'catalog' | 'demo' | 'file' | 'url';
type DubEngineMode = 'device' | 'cloud';

interface LiveDubStudioProps {
  catalogVideos: VideoItem[];
  initialVideo?: VideoItem | null;
}

const CLOUD_VOICE_OPTIONS = [
  { id: 'Kore', label: 'Kore — Warm Expressive' },
  { id: 'Puck', label: 'Puck — Crisp Conversational' },
  { id: 'Charon', label: 'Charon — Deep Cinema' },
  { id: 'Zephyr', label: 'Zephyr — Calm Neutral' },
];

async function parseJsonResponse<T>(res: Response): Promise<T> {
  const raw = await res.text();
  try {
    return JSON.parse(raw) as T;
  } catch {
    if (raw.trim().toLowerCase().startsWith('<!doctype') || raw.trim().startsWith('<html')) {
      throw new Error(
        `Cloud API endpoint returned HTML (HTTP ${res.status}). Use On-Device Voice mode or open in a full tab with GEMINI_API_KEY set.`
      );
    }
    throw new Error(raw || `Request failed with HTTP ${res.status}.`);
  }
}

function base64WavToObjectUrl(base64: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read selected video file.'));
    reader.readAsDataURL(file);
  });
}

interface CloudDubSegment {
  startSec: number;
  endSec: number;
  originalText: string;
  translatedText: string;
  audioUrl: string;
}

export function LiveDubStudio({ catalogVideos, initialVideo }: LiveDubStudioProps) {
  const dubReadyMovies = useMemo(
    () => catalogVideos.filter((v) => v.servers.some((s) => s.kind === 'video')),
    [catalogVideos]
  );

  const [engineMode, setEngineMode] = useState<DubEngineMode>('device');
  const [sourceTab, setSourceTab] = useState<SourceTab>(
    initialVideo?.servers.some((s) => s.kind === 'video') ? 'catalog' : 'demo'
  );
  const [selectedCatalogId, setSelectedCatalogId] = useState<string>(
    initialVideo?.servers.some((s) => s.kind === 'video')
      ? initialVideo.id
      : dubReadyMovies[0]?.id ?? ''
  );

  const [selectedLang, setSelectedLang] = useState('en');
  const [lipMatchEnabled, setLipMatchEnabled] = useState(true);
  const [duckOriginal, setDuckOriginal] = useState(true);
  const [speechRate, setSpeechRate] = useState(1.0);
  const [deviceVoices, setDeviceVoices] = useState<SpeechSynthesisVoice[]>([]);

  // Local video + .srt/.vtt subtitle cues + translated cache
  const [localFile, setLocalFile] = useState<File | null>(null);
  const [localVideoUrl, setLocalVideoUrl] = useState<string | null>(null);
  const [customSrtName, setCustomSrtName] = useState<string | null>(null);
  const [customSrtCues, setCustomSrtCues] = useState<SubtitleCue[] | null>(null);
  const [translatedDeviceCache, setTranslatedDeviceCache] = useState<Record<string, SubtitleCue[]>>(
    {}
  );
  const [translatingLang, setTranslatingLang] = useState<string | null>(null);

  const [remoteUrlInput, setRemoteUrlInput] = useState('');
  const [activeRemoteUrl, setActiveRemoteUrl] = useState<string | null>(null);

  // Cloud AI cache
  const [cloudVoiceChoice, setCloudVoiceChoice] = useState('Kore');
  const [cloudDubCache, setCloudDubCache] = useState<Record<string, CloudDubSegment[]>>({});
  const [cloudPreparingLang, setCloudPreparingLang] = useState<string | null>(null);

  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [quickSpeakText, setQuickSpeakText] = useState(
    'डटे रहो, तूफ़ान बहुत तेज़ी से करीब आ रहा है। कुछ रिश्तों के लिए आख़िरी साँस तक लड़ा जाता है।'
  );

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cloudAudioRef = useRef<HTMLAudioElement | null>(null);
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const lastTriggeredIdxRef = useRef<number>(-1);

  const selectedCatalogMovie = useMemo(
    () => dubReadyMovies.find((m) => m.id === selectedCatalogId) ?? dubReadyMovies[0] ?? null,
    [dubReadyMovies, selectedCatalogId]
  );

  useEffect(() => {
    if (initialVideo && initialVideo.servers.some((s) => s.kind === 'video')) {
      setSourceTab('catalog');
      setSelectedCatalogId(initialVideo.id);
      setSelectedLang('en');
    } else if (initialVideo && !initialVideo.servers.some((s) => s.kind === 'video')) {
      setSourceTab('file');
      setSelectedLang('en');
      setErrorMsg(
        `"${initialVideo.title}" uses an external iframe embed, so pick a local MP4 file or paste a direct .mp4 link here to dub it.`
      );
    }
  }, [initialVideo]);

  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const syncVoices = () => {
      setDeviceVoices(window.speechSynthesis.getVoices());
    };
    syncVoices();
    window.speechSynthesis.addEventListener('voiceschanged', syncVoices);
    return () => {
      window.speechSynthesis.removeEventListener('voiceschanged', syncVoices);
      window.speechSynthesis.cancel();
    };
  }, []);

  const activeVideoSrc = useMemo(() => {
    if (sourceTab === 'catalog') {
      return selectedCatalogMovie?.servers.find((s) => s.kind === 'video')?.embedUrl ?? null;
    }
    if (sourceTab === 'demo') return '/api/dub/demo-video.mp4';
    if (sourceTab === 'file') return localVideoUrl;
    return activeRemoteUrl;
  }, [sourceTab, selectedCatalogMovie, localVideoUrl, activeRemoteUrl]);

  const sourceCacheKey = useMemo(() => {
    if (sourceTab === 'catalog') return `cat-${selectedCatalogMovie?.id ?? 'none'}`;
    if (sourceTab === 'demo') return 'demo';
    if (sourceTab === 'file') return `file-${localFile?.name ?? 'none'}-${localFile?.size ?? 0}`;
    return `url-${activeRemoteUrl ?? 'none'}`;
  }, [sourceTab, selectedCatalogMovie, localFile, activeRemoteUrl]);

  const activeDeviceCues: SubtitleCue[] | null = useMemo(() => {
    if (engineMode !== 'device' || selectedLang === 'en') return null;
    if (sourceTab === 'demo' || (sourceTab === 'catalog' && selectedCatalogMovie?.id === 'open-sintel')) {
      return DEMO_SINTEL_CUES[selectedLang] ?? DEMO_SINTEL_CUES.hi;
    }
    const cacheKey = `${sourceCacheKey}:${selectedLang}`;
    return translatedDeviceCache[cacheKey] ?? customSrtCues;
  }, [engineMode, selectedLang, sourceTab, selectedCatalogMovie, sourceCacheKey, translatedDeviceCache, customSrtCues]);

  const activeCloudSegments: CloudDubSegment[] | null = useMemo(() => {
    if (engineMode !== 'cloud' || selectedLang === 'en') return null;
    return cloudDubCache[`${sourceCacheKey}:${selectedLang}:${cloudVoiceChoice}`] ?? null;
  }, [engineMode, selectedLang, cloudDubCache, sourceCacheKey, cloudVoiceChoice]);

  const activeSubtitle = useMemo(() => {
    if (activeDeviceCues) {
      return (
        activeDeviceCues.find(
          (c) => currentTimeSec >= c.startSec - 0.08 && currentTimeSec <= c.endSec + 0.4
        ) ?? null
      );
    }
    if (activeCloudSegments) {
      return (
        activeCloudSegments.find(
          (s) => currentTimeSec >= s.startSec && currentTimeSec <= s.endSec + 0.6
        ) ?? null
      );
    }
    return null;
  }, [activeDeviceCues, activeCloudSegments, currentTimeSec]);

  const stopAllDubAudio = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    activeUtteranceRef.current = null;
    if (cloudAudioRef.current) {
      cloudAudioRef.current.pause();
      cloudAudioRef.current.src = '';
      cloudAudioRef.current = null;
    }
    lastTriggeredIdxRef.current = -1;
  }, []);

  useEffect(() => {
    return () => {
      stopAllDubAudio();
      if (localVideoUrl) URL.revokeObjectURL(localVideoUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const isDubActive = Boolean(activeDeviceCues) || Boolean(activeCloudSegments);
    v.volume = isDubActive && duckOriginal ? 0.1 : 1;
  }, [activeDeviceCues, activeCloudSegments, duckOriginal]);

  const speakCueOnDevice = useCallback(
    (cue: SubtitleCue, langCode: string) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(cue.spokenText);
      utterance.lang = getBcp47ForLang(langCode);
      utterance.pitch = getVoicePitchForSpeaker(cue.speaker);
      utterance.rate = lipMatchEnabled
        ? computeLipSyncRate(cue.spokenText, cue.startSec, cue.endSec, speechRate)
        : speechRate;
      const matchedVoice = pickDeviceVoice(langCode, cue.speaker);
      if (matchedVoice) {
        utterance.voice = matchedVoice;
      }
      activeUtteranceRef.current = utterance;
      window.speechSynthesis.speak(utterance);
    },
    [speechRate, lipMatchEnabled]
  );

  const handleVideoTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    const t = v.currentTime;
    setCurrentTimeSec(t);

    if (v.paused) return;

    if (activeDeviceCues) {
      const idx = activeDeviceCues.findIndex(
        (cue) => t >= cue.startSec - 0.08 && t <= Math.max(cue.endSec + 0.15, cue.startSec + 1.2)
      );
      if (idx !== -1 && idx !== lastTriggeredIdxRef.current) {
        lastTriggeredIdxRef.current = idx;
        speakCueOnDevice(activeDeviceCues[idx], selectedLang);
        return;
      }
      if (
        lastTriggeredIdxRef.current !== -1 &&
        activeDeviceCues[lastTriggeredIdxRef.current] &&
        t > activeDeviceCues[lastTriggeredIdxRef.current].endSec + 0.45 &&
        idx === -1
      ) {
        window.speechSynthesis?.cancel();
      }
      return;
    }

    if (activeCloudSegments) {
      const idx = activeCloudSegments.findIndex(
        (seg) => t >= seg.startSec && t <= Math.max(seg.endSec, seg.startSec + 1.5)
      );
      if (idx !== -1 && idx !== lastTriggeredIdxRef.current) {
        lastTriggeredIdxRef.current = idx;
        if (cloudAudioRef.current) {
          cloudAudioRef.current.pause();
        }
        const audio = new Audio(activeCloudSegments[idx].audioUrl);
        cloudAudioRef.current = audio;
        void audio.play().catch(() => {
          // Ignore autoplay interruption
        });
      }
    }
  };

  const handleVideoPauseOrEnd = () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (cloudAudioRef.current) {
      cloudAudioRef.current.pause();
    }
  };

  const handleVideoSeeked = () => {
    stopAllDubAudio();
  };

  const handleSelectLanguage = async (langCode: string) => {
    setErrorMsg(null);
    stopAllDubAudio();

    if (langCode === 'en') {
      setSelectedLang('en');
      return;
    }

    if (engineMode === 'device') {
      if (!('speechSynthesis' in window)) {
        setErrorMsg('Your browser does not support built-in SpeechSynthesis.');
        return;
      }

      // Prime speechSynthesis directly inside user click gesture for mobile Chrome
      const prime = new SpeechSynthesisUtterance(' ');
      prime.volume = 0;
      window.speechSynthesis.speak(prime);

      const isSintel =
        sourceTab === 'demo' || (sourceTab === 'catalog' && selectedCatalogMovie?.id === 'open-sintel');

      if (!isSintel) {
        const cacheKey = `${sourceCacheKey}:${langCode}`;
        if (!translatedDeviceCache[cacheKey]) {
          let baseCues = customSrtCues;

          // If catalog movie has an Archive.org .srt URL or starter English cues, load & translate automatically
          if (!baseCues && sourceTab === 'catalog' && selectedCatalogMovie) {
            setTranslatingLang(langCode);
            try {
              if (selectedCatalogMovie.srtUrl) {
                const srtRes = await fetch(
                  apiUrl(`/api/dub/archive-srt?url=${encodeURIComponent(selectedCatalogMovie.srtUrl)}`)
                );
                if (srtRes.ok) {
                  const parsed = parseSrtOrVtt(await srtRes.text());
                  if (parsed.length > 0) baseCues = parsed;
                }
              }
              if (!baseCues) {
                baseCues = STARTER_BASE_ENGLISH_CUES[selectedCatalogMovie.id] ?? null;
              }
            } finally {
              setTranslatingLang(null);
            }
          }

          if (!baseCues || baseCues.length === 0) {
            setErrorMsg(
              'Load an English or target-language .srt/.vtt file below so the app can translate & speak every dialogue synced to your video.'
            );
            return;
          }

          setTranslatingLang(langCode);
          try {
            const translated = await translateSubtitleCues(baseCues, langCode);
            setTranslatedDeviceCache((prev) => ({ ...prev, [cacheKey]: translated }));
          } finally {
            setTranslatingLang(null);
          }
        }
      }

      const matchedVoice = pickDeviceVoice(langCode);
      if (!matchedVoice && deviceVoices.length > 0) {
        setErrorMsg(
          `Your device does not have an offline "${langCode}" voice pack installed yet — subtitles will still display, and browser will attempt default speech.`
        );
      }

      setSelectedLang(langCode);
      if (videoRef.current) {
        lastTriggeredIdxRef.current = -1;
        void videoRef.current.play();
      }
      return;
    }

    // Optional Cloud Gemini AI Mode
    const cacheKey = `${sourceCacheKey}:${langCode}:${cloudVoiceChoice}`;
    if (cloudDubCache[cacheKey]) {
      setSelectedLang(langCode);
      if (videoRef.current) {
        videoRef.current.currentTime = 0;
        void videoRef.current.play();
      }
      return;
    }

    if (!activeVideoSrc) {
      setErrorMsg('Load a video first.');
      return;
    }

    if (sourceTab === 'file' && localFile && localFile.size > 16 * 1024 * 1024) {
      setErrorMsg('Files over 16 MB cannot be uploaded in one call; use On-Device + SRT mode.');
      return;
    }

    setCloudPreparingLang(langCode);
    try {
      let bodyPayload: Record<string, string> = {
        sourceType: 'demo',
        targetLang: langCode,
        voiceName: cloudVoiceChoice,
      };
      if (sourceTab === 'file' && localFile) {
        const videoBase64 = await fileToBase64(localFile);
        bodyPayload = {
          sourceType: 'upload',
          videoBase64,
          mimeType: localFile.type || 'video/mp4',
          targetLang: langCode,
          voiceName: cloudVoiceChoice,
        };
      }

      const res = await fetch(apiUrl('/api/dub/full-video'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });

      const data = await parseJsonResponse<{
        segments?: Array<{
          startSec: number;
          endSec: number;
          originalText: string;
          translatedText: string;
          audioBase64: string;
        }>;
        error?: string;
      }>(res);

      if (!res.ok || !data.segments || data.segments.length === 0) {
        throw new Error(data.error || `Cloud AI dubbing failed (HTTP ${res.status}).`);
      }

      const mapped: CloudDubSegment[] = data.segments.map((seg) => ({
        startSec: seg.startSec,
        endSec: seg.endSec,
        originalText: seg.originalText,
        translatedText: seg.translatedText,
        audioUrl: base64WavToObjectUrl(seg.audioBase64),
      }));

      setCloudDubCache((prev) => ({ ...prev, [cacheKey]: mapped }));
      setSelectedLang(langCode);
      if (videoRef.current) {
        videoRef.current.currentTime = 0;
        lastTriggeredIdxRef.current = -1;
        void videoRef.current.play();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to generate cloud dubbed audio.');
    } finally {
      setCloudPreparingLang(null);
    }
  };

  const handleFilePick = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    stopAllDubAudio();
    if (localVideoUrl) URL.revokeObjectURL(localVideoUrl);
    setLocalFile(file);
    setLocalVideoUrl(URL.createObjectURL(file));
    setSelectedLang('en');
    setErrorMsg(null);
    e.target.value = '';
  };

  const handleSubtitlePick = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      const cues = parseSrtOrVtt(reader.result);
      if (cues.length === 0) {
        setErrorMsg('Could not parse timestamps from that .srt or .vtt subtitle file.');
        return;
      }
      setCustomSrtCues(cues);
      setCustomSrtName(file.name);
      setTranslatedDeviceCache({});
      setErrorMsg(null);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleLoadRemoteUrl = () => {
    const trimmed = remoteUrlInput.trim();
    if (!trimmed) return;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:') {
        setErrorMsg('Only HTTPS direct video URLs are supported.');
        return;
      }
      stopAllDubAudio();
      setActiveRemoteUrl(parsed.toString());
      setSelectedLang('en');
      setErrorMsg(null);
    } catch {
      setErrorMsg('Enter a valid HTTPS direct .mp4 or .webm URL.');
    }
  };

  const handleQuickDeviceSpeak = () => {
    const langForTest = selectedLang === 'en' ? 'hi' : selectedLang;
    speakCueOnDevice(
      {
        startSec: 0,
        endSec: 6,
        originalText: quickSpeakText,
        spokenText: quickSpeakText,
        speaker: 'female',
      },
      langForTest
    );
  };

  const timelineItems = useMemo(() => {
    if (activeDeviceCues) {
      return activeDeviceCues.map((c) => ({
        startSec: c.startSec,
        endSec: c.endSec,
        originalText: c.originalText,
        translatedText: c.spokenText,
      }));
    }
    if (activeCloudSegments) {
      return activeCloudSegments.map((s) => ({
        startSec: s.startSec,
        endSec: s.endSec,
        originalText: s.originalText,
        translatedText: s.translatedText,
      }));
    }
    return null;
  }, [activeDeviceCues, activeCloudSegments]);

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-1.5 max-w-2xl">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white [text-wrap:balance]">
            Universal Lip-Timed Dubbing Studio
          </h1>
          <p className="text-sm text-zinc-400 leading-relaxed">
            Switch languages for any catalog movie, local phone video, or direct MP4 link. Adaptive
            Lip-Timing Sync fits speech pace &amp; character pitch to actor dialogue windows.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div
            className="flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900 p-1"
            role="tablist"
            aria-label="Dubbing engine mode"
          >
            <button
              type="button"
              role="tab"
              aria-selected={engineMode === 'device'}
              onClick={() => {
                stopAllDubAudio();
                setEngineMode('device');
                setSelectedLang('en');
                setErrorMsg(null);
              }}
              className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                engineMode === 'device' ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              On-Device Voice (No API)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={engineMode === 'cloud'}
              onClick={() => {
                stopAllDubAudio();
                setEngineMode('cloud');
                setSelectedLang('en');
                setErrorMsg(null);
              }}
              className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                engineMode === 'cloud' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Cloud Gemini AI (Optional)
            </button>
          </div>

          <div
            className="flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900 p-1"
            role="tablist"
            aria-label="Video source mode"
          >
            {dubReadyMovies.length > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={sourceTab === 'catalog'}
                onClick={() => {
                  stopAllDubAudio();
                  setSourceTab('catalog');
                  setSelectedLang('en');
                }}
                className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  sourceTab === 'catalog' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Catalog Movies
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'demo'}
              onClick={() => {
                stopAllDubAudio();
                setSourceTab('demo');
                setSelectedLang('en');
              }}
              className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                sourceTab === 'demo' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              English Demo
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'file'}
              onClick={() => {
                stopAllDubAudio();
                setSourceTab('file');
                setSelectedLang('en');
              }}
              className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                sourceTab === 'file' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Local Video
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'url'}
              onClick={() => {
                stopAllDubAudio();
                setSourceTab('url');
                setSelectedLang('en');
              }}
              className={`min-h-[36px] px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                sourceTab === 'url' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Direct MP4 URL
            </button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <section className="lg:col-span-8 space-y-5">
          {sourceTab === 'catalog' && dubReadyMovies.length > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/70 px-4 py-3">
              <span className="text-xs font-medium text-zinc-300">Select Catalog Film:</span>
              <select
                aria-label="Choose catalog movie to dub"
                value={selectedCatalogMovie?.id ?? ''}
                onChange={(e) => {
                  stopAllDubAudio();
                  setSelectedCatalogId(e.target.value);
                  setSelectedLang('en');
                  setErrorMsg(null);
                }}
                className="min-h-[40px] flex-1 max-w-md rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
              >
                {dubReadyMovies.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title} ({m.year}) — {m.duration}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/90 overflow-hidden">
            <div className="relative aspect-video w-full bg-black flex flex-col items-center justify-center">
              {activeVideoSrc ? (
                <>
                  <video
                    ref={videoRef}
                    key={activeVideoSrc}
                    src={resolveMediaUrl(activeVideoSrc)}
                    controls
                    playsInline
                    onTimeUpdate={handleVideoTimeUpdate}
                    onPause={handleVideoPauseOrEnd}
                    onEnded={handleVideoPauseOrEnd}
                    onSeeked={handleVideoSeeked}
                    className="h-full w-full object-contain"
                  />

                  {activeSubtitle && (
                    <div className="pointer-events-none absolute inset-x-4 bottom-14 flex justify-center">
                      <div className="rounded-xl bg-black/85 px-4 py-2 text-center backdrop-blur-sm border border-zinc-700/60 max-w-xl">
                        <p className="text-sm font-medium text-white">
                          {'spokenText' in activeSubtitle
                            ? activeSubtitle.spokenText
                            : activeSubtitle.translatedText}
                        </p>
                        <p className="text-[11px] text-zinc-400 mt-0.5">
                          {activeSubtitle.originalText}
                        </p>
                      </div>
                    </div>
                  )}
                </>
              ) : sourceTab === 'file' ? (
                <label className="flex cursor-pointer flex-col items-center justify-center gap-3 p-6 text-center">
                  <FileVideo className="h-10 w-10 text-zinc-400" aria-hidden="true" />
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-zinc-200">
                      Pick an English video file from your device
                    </p>
                    <p className="text-xs text-zinc-400">
                      Zero video hosting needed — plays straight from your phone or computer.
                    </p>
                  </div>
                  <span className="inline-flex min-h-[44px] items-center rounded-xl bg-rose-600 px-5 py-2 text-xs font-semibold text-white hover:bg-rose-500">
                    Select MP4 / WebM
                  </span>
                  <input
                    type="file"
                    accept="video/*"
                    onChange={handleFilePick}
                    className="sr-only"
                  />
                </label>
              ) : (
                <div className="w-full max-w-lg p-6 space-y-3 text-center">
                  <Globe className="h-9 w-9 text-zinc-400 mx-auto" aria-hidden="true" />
                  <p className="text-sm font-medium text-zinc-200">
                    Paste a direct .mp4 or .webm URL
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2 pt-1">
                    <input
                      type="url"
                      value={remoteUrlInput}
                      onChange={(e) => setRemoteUrlInput(e.target.value)}
                      placeholder="https://example.org/english-clip.mp4"
                      className="flex-1 min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleLoadRemoteUrl}
                      className="min-h-[44px] rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 whitespace-nowrap shrink-0"
                    >
                      Load Video
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="border-t border-zinc-800 p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-white">Choose Audio Language</h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    {sourceTab === 'catalog' && selectedCatalogMovie
                      ? `${selectedCatalogMovie.title} — Lip-Timing Sync & multi-voice pitch active.`
                      : sourceTab === 'demo'
                      ? 'Sintel (52s Original English Video) — click any language to hear synced voiceover.'
                      : customSrtName
                      ? `Subtitle track loaded: ${customSrtName} (auto-translated on click)`
                      : 'Attach any English or regional .srt/.vtt subtitle track below to dub offline videos.'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {engineMode === 'device' && (
                    <button
                      type="button"
                      onClick={() => setLipMatchEnabled((v) => !v)}
                      className={`min-h-[40px] rounded-xl border px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                        lipMatchEnabled
                          ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-400'
                      }`}
                    >
                      {lipMatchEnabled ? 'Lip-Timing Sync: ON' : 'Lip-Timing Sync: OFF'}
                    </button>
                  )}

                  {engineMode === 'device' ? (
                    <select
                      aria-label="Device speech speed"
                      value={speechRate}
                      onChange={(e) => setSpeechRate(Number(e.target.value))}
                      className="min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-200 focus:border-rose-500 focus:outline-none"
                    >
                      <option value={0.9}>Pace 0.9x</option>
                      <option value={1}>Pace 1.0x</option>
                      <option value={1.15}>Pace 1.15x</option>
                      <option value={1.3}>Pace 1.3x</option>
                    </select>
                  ) : (
                    <select
                      aria-label="Cloud AI voice"
                      value={cloudVoiceChoice}
                      disabled={Boolean(cloudPreparingLang)}
                      onChange={(e) => {
                        stopAllDubAudio();
                        setCloudVoiceChoice(e.target.value);
                      }}
                      className="min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-200 focus:border-rose-500 focus:outline-none"
                    >
                      {CLOUD_VOICE_OPTIONS.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.label}
                        </option>
                      ))}
                    </select>
                  )}

                  <button
                    type="button"
                    onClick={() => setDuckOriginal((d) => !d)}
                    title={duckOriginal ? 'Original audio at 10%' : 'Original audio at 100%'}
                    aria-label="Toggle original audio ducking"
                    className={`inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border transition-colors ${
                      duckOriginal
                        ? 'border-zinc-700 bg-zinc-800 text-zinc-100'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400'
                    }`}
                  >
                    {duckOriginal ? (
                      <VolumeX className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Volume2 className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {WATCH_LANGUAGES.map((lang) => {
                  const isCurrent = selectedLang === lang.code;
                  const isBusy =
                    cloudPreparingLang === lang.code || translatingLang === lang.code;
                  return (
                    <button
                      key={lang.code}
                      type="button"
                      disabled={Boolean(cloudPreparingLang || translatingLang)}
                      onClick={() => handleSelectLanguage(lang.code)}
                      className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        isCurrent
                          ? 'border-rose-500 bg-rose-600 text-white'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-200 hover:border-zinc-700 hover:bg-zinc-800'
                      } disabled:opacity-50`}
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : isCurrent ? (
                        <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                      ) : (
                        <Languages className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                      )}
                      <span>{lang.label}</span>
                    </button>
                  );
                })}
              </div>

              {sourceTab !== 'demo' && engineMode === 'device' && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800/80 pt-3">
                  <p className="text-xs text-zinc-400">
                    Load any English or regional{' '}
                    <span className="font-mono-tabular text-zinc-300">.srt</span> /{' '}
                    <span className="font-mono-tabular text-zinc-300">.vtt</span> subtitle file —
                    lines auto-translate &amp; pace-match to lip timing:
                  </p>
                  <label className="inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 whitespace-nowrap shrink-0">
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{customSrtName ? 'Change .SRT/.VTT' : 'Load .SRT / .VTT'}</span>
                    <input
                      type="file"
                      accept=".srt,.vtt,text/vtt"
                      onChange={handleSubtitlePick}
                      className="sr-only"
                    />
                  </label>
                </div>
              )}

              {(cloudPreparingLang || translatingLang) && (
                <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-4 py-3 text-xs text-zinc-300 flex items-center gap-2.5">
                  <Loader2 className="h-4 w-4 animate-spin text-rose-500 shrink-0" />
                  <span>
                    {cloudPreparingLang
                      ? 'Generating Cloud Gemini AI dubbed voiceover...'
                      : 'Translating dialogue lines & fitting speech duration to lip windows...'}
                  </span>
                </div>
              )}

              {errorMsg && (
                <p
                  role="alert"
                  className="rounded-xl border border-amber-800/60 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-200"
                >
                  {errorMsg}
                </p>
              )}
            </div>
          </div>

          {timelineItems && (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-3">
              <h3 className="text-sm font-semibold text-white">Synced Dubbed Dialogue Timeline</h3>
              <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
                {timelineItems.map((seg, i) => {
                  const isPlayingNow =
                    currentTimeSec >= seg.startSec - 0.08 && currentTimeSec <= seg.endSec + 0.4;
                  return (
                    <button
                      key={`${seg.startSec}-${i}`}
                      type="button"
                      onClick={() => {
                        if (videoRef.current) {
                          lastTriggeredIdxRef.current = -1;
                          videoRef.current.currentTime = seg.startSec;
                          void videoRef.current.play();
                        }
                      }}
                      className={`w-full text-left rounded-xl border p-3 transition-colors ${
                        isPlayingNow
                          ? 'border-rose-500/60 bg-rose-950/20'
                          : 'border-zinc-800 bg-zinc-950/60 hover:border-zinc-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-zinc-400">
                        <span className="font-mono-tabular">
                          {seg.startSec.toFixed(1)}s – {seg.endSec.toFixed(1)}s
                        </span>
                        <span>{isPlayingNow ? 'Speaking now' : 'Jump to line'}</span>
                      </div>
                      <p className="mt-1 text-sm font-medium text-zinc-100">{seg.translatedText}</p>
                      <p className="mt-0.5 text-xs text-zinc-400">{seg.originalText}</p>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        <aside className="lg:col-span-4 space-y-5">
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 space-y-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-white">
                In-App Device Voice Test (No API)
              </h2>
              <p className="text-xs text-zinc-400 leading-relaxed">
                Hear your phone/browser’s built-in voice engine speak Hindi directly inside the app —
                zero API keys required.
              </p>
            </div>

            <textarea
              rows={3}
              value={quickSpeakText}
              onChange={(e) => setQuickSpeakText(e.target.value)}
              aria-label="Hindi or regional dialogue to speak on device"
              className="w-full rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
            />

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleQuickDeviceSpeak}
                className="flex-1 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-white transition-colors whitespace-nowrap"
              >
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                <span>Speak On Device</span>
              </button>
              <button
                type="button"
                onClick={() => window.speechSynthesis?.cancel()}
                className="min-h-[44px] rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800 whitespace-nowrap"
              >
                Stop
              </button>
            </div>

            <p className="text-[11px] text-zinc-500">
              Detected device voices: <span className="font-mono-tabular">{deviceVoices.length}</span>
            </p>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-2.5">
            <h3 className="text-sm font-semibold text-zinc-100">
              How Lip-Timing Sync Works (Honest Limit)
            </h3>
            <ul className="space-y-2 text-xs text-zinc-400 leading-relaxed">
              <li>
                <strong className="text-zinc-200">Duration &amp; Mouth-Window Matching:</strong>{' '}
                Automatically speeds or slows each translated line (0.88x–1.55x) with an 80ms
                pre-trigger and cutoff so dialogue starts and finishes inside the actor’s speaking
                window, plus distinct pitch per speaker.
              </li>
              <li>
                <strong className="text-zinc-200">Video Pixel Re-Animation:</strong> Changing the
                actual visual shape of an actor’s lips in video pixels (like Wav2Lip/MuseTalk)
                requires dedicated GPU video rendering on a backend server and cannot run live on
                third-party iframes in a browser.
              </li>
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}
