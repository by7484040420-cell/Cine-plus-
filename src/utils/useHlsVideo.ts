import { useEffect, useRef, type RefObject } from 'react';
import Hls from 'hls.js';
import { isNativeCapacitorApp } from './appRuntime.ts';
import {
  detectStreamCodecTag,
  estimateHourlyMbLabel,
  getBrowserCodecCapabilities,
  type BrowserCodecCapabilities,
} from './codecCapabilities.ts';

export interface HlsQualityLevel {
  index: number;
  height: number;
  bitrate: number;
  codec?: string;
  mbLabel?: string;
  label: string;
}

export function isHlsStreamUrl(url: string): boolean {
  const clean = url.trim();
  if (/\.m3u8(\?.*)?$/i.test(clean)) return true;
  if (/\/(?:api\/stream\/)?(?:dm-hls|vidaraa|hdplay)\//i.test(clean)) return true;
  if (/\/(?:api\/stream\/)?proxy\?[^#]*(?:m3u8|pl=1)/i.test(clean)) return true;
  return false;
}

interface NetworkInformationLike {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  saveData?: boolean;
  type?: string;
}

export function isSlowNetworkConnection(dataSaver = false): boolean {
  if (dataSaver) return true;
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  if (!conn) return false;
  if (conn.saveData || conn.type === 'cellular') return true;
  if (conn.effectiveType && /^(slow-2g|2g|3g)$/i.test(conn.effectiveType)) return true;
  if (typeof conn.downlink === 'number' && conn.downlink > 0 && conn.downlink < 6.0) return true;
  if (typeof conn.rtt === 'number' && conn.rtt > 220) return true;
  return false;
}

export function getInitialAbrEstimateBps(dataSaver = false): number {
  if (typeof navigator === 'undefined') return 42_000;
  const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  if (dataSaver || conn?.saveData) return 42_000;
  if (conn?.effectiveType && /^(slow-2g|2g)$/i.test(conn.effectiveType)) return 42_000;
  if (conn?.effectiveType === '3g') return 55_000;
  return 65_000;
}

function formatHlsLevelLabel(
  height: number,
  bitrate: number,
  index: number,
  codecText?: string
): string {
  const codecTag = detectStreamCodecTag(codecText);
  const codecSuffix = codecTag === 'AV1' || codecTag === 'VP9' || codecTag === 'HEVC' ? ` · ${codecTag}` : '';
  if (height >= 2160) return `4K · 2160p${codecSuffix}`;
  if (height >= 1440) return `1440p QHD${codecSuffix}`;
  if (height >= 1080) return `1080p Full HD${codecSuffix}`;
  if (height >= 720) return `720p HD${codecSuffix}`;
  if (height >= 480) return `480p SD${codecSuffix}`;
  if (height >= 360) return `360p Saver${codecSuffix}`;
  if (height >= 240) return `240p Lite${codecSuffix}`;
  if (height >= 144) return `144p Ultra-Saver${codecSuffix}`;
  if (height > 0) return `${height}p${codecSuffix}`;
  if (bitrate > 0) return `${Math.round(bitrate / 1000)} kbps${codecSuffix}`;
  return `Level ${index + 1}${codecSuffix}`;
}

function scoreCodecForSaver(codecText: string | undefined, caps: BrowserCodecCapabilities): number {
  const tag = detectStreamCodecTag(codecText);
  if (tag === 'AV1' && caps.av1) return 30;
  if (tag === 'VP9' && caps.vp9) return 20;
  if (tag === 'HEVC' && caps.hevc) return 10;
  return 0;
}

const MAX_SAVER_BITRATE_BPS = 550_000; // ~495 MB max for a full 2-hour (7,200s) movie

function pickDataSaverCapLevel(
  levels: Array<{ height?: number; bitrate?: number; videoCodec?: string; codecs?: string }>,
  caps: BrowserCodecCapabilities
): number {
  if (!levels || levels.length === 0) return -1;
  let bestSaverIdx = -1;
  let bestSaverScore = -1;
  let lowestIdx = 0;
  let lowestScore = Number.POSITIVE_INFINITY;
  levels.forEach((lvl, idx) => {
    const h = Number(lvl.height) || 0;
    const br = Number(lvl.bitrate) || 0;
    const codecText = lvl.videoCodec || lvl.codecs || '';
    const codecBonus = scoreCodecForSaver(codecText, caps);
    const score = br > 0 ? br : h > 0 ? h * 10_000 : idx + 1;
    if (score < lowestScore) {
      lowestScore = score;
      lowestIdx = idx;
    }
    // Strictly target <= 550 kbps (~495 MB per 2-hour movie) or <= 360p when bitrate metadata is missing
    const fits500MbBudget =
      br > 0 ? br <= MAX_SAVER_BITRATE_BPS : h > 0 && h <= 360;
    if (fits500MbBudget) {
      const targetHeightScore = h >= 360 ? 500 : h >= 240 ? 380 : 250;
      const saverRank = codecBonus * 100 + targetHeightScore - Math.round(br / 40_000);
      if (saverRank > bestSaverScore) {
        bestSaverScore = saverRank;
        bestSaverIdx = idx;
      }
    }
  });
  return bestSaverIdx >= 0 ? bestSaverIdx : lowestIdx;
}

export interface HlsAudioTrackInfo {
  index: number;
  name: string;
  lang: string;
  isHindi: boolean;
  label: string;
}

const HINDI_TRACK_LANG_RE = /^(?:hi|hin|hindi|hi-in|hi_in)$/i;
const HINDI_TRACK_NAME_RE = /\b(?:hindi|hin|hinglish|ind)\b|हिन्दी|हिंदी/i;
const NON_HINDI_TRACK_LANG_RE = /^(?:en|eng|english|zh|zho|chi|cmn|yue|chinese|mandarin|cantonese|ja|jpn|ko|kor|es|spa|fr|fra|de|deu|ru|rus|pt|por|th|tha|vi|vie|ta|tam|te|tel|ml|mal|kn|kan|bn|ben|mr|mar)$/i;

export function isHindiAudioTrack(track: { name?: string; lang?: string }): boolean {
  const lang = (track.lang || '').trim();
  const name = (track.name || '').trim();
  if (HINDI_TRACK_LANG_RE.test(lang)) return true;
  if (lang.toLowerCase().startsWith('hi-')) return true;
  if (HINDI_TRACK_NAME_RE.test(name)) return true;
  return false;
}

function findBestHindiAudioTrackIndex(
  tracks: Array<{ name?: string; lang?: string; default?: boolean; id?: number }>
): number {
  if (!tracks || tracks.length === 0) return -1;
  // Priority 1: Explicit Hindi language code
  for (let i = 0; i < tracks.length; i++) {
    const lang = (tracks[i].lang || '').trim().toLowerCase();
    if (HINDI_TRACK_LANG_RE.test(lang) || lang.startsWith('hi-')) {
      return i;
    }
  }
  // Priority 2: Hindi in track name
  for (let i = 0; i < tracks.length; i++) {
    if (HINDI_TRACK_NAME_RE.test(tracks[i].name || '')) {
      return i;
    }
  }
  return -1;
}

function formatAudioTrackLabel(track: { name?: string; lang?: string }, idx: number): string {
  const isHi = isHindiAudioTrack(track);
  const rawName = (track.name || '').trim();
  const rawLang = (track.lang || '').trim().toUpperCase();
  if (isHi) return rawName && !/^track/i.test(rawName) ? `${rawName} (Hindi)` : 'Hindi';
  if (rawName && rawName.length >= 2) return rawName;
  if (rawLang) return rawLang;
  return `Audio ${idx + 1}`;
}

export interface HlsSubtitleTrackInfo {
  index: number;
  name: string;
  lang: string;
  label: string;
}

export function findPreferredCappedLevel(
  levels: Array<{ height?: number; bitrate?: number }>,
  maxHeight = 480
): number {
  if (!levels || levels.length === 0) return -1;
  let bestIdx = -1;
  let bestHeight = -1;
  let lowestIdx = 0;
  let lowestScore = Number.POSITIVE_INFINITY;
  levels.forEach((lvl, idx) => {
    const h = Number(lvl.height) || 0;
    const br = Number(lvl.bitrate) || 0;
    const score = h > 0 ? h * 10_000 + br : br || idx + 1;
    if (score < lowestScore) {
      lowestScore = score;
      lowestIdx = idx;
    }
    if (h > 0 && h <= maxHeight && h >= bestHeight) {
      bestHeight = h;
      bestIdx = idx;
    }
  });
  return bestIdx >= 0 ? bestIdx : lowestIdx;
}

export interface HlsDiagnosticError {
  type: string;
  details: string;
  httpStatus?: number;
  url?: string;
  message: string;
  bufferSeconds?: number;
}

export function useHlsVideo(
  videoRef: RefObject<HTMLVideoElement | null>,
  streamUrl: string,
  enabled: boolean,
  onFatalHlsError?: (lastTimeSec?: number, diag?: HlsDiagnosticError) => void,
  options?: {
    dataSaver?: boolean;
    selectedLevel?: number;
    selectedAudioTrack?: number;
    selectedSubtitleTrack?: number;
    startPosition?: number;
    onLevelsLoaded?: (levels: HlsQualityLevel[]) => void;
    onActiveLevelChanged?: (levelIndex: number) => void;
    onAudioTracksLoaded?: (tracks: HlsAudioTrackInfo[]) => void;
    onActiveAudioTrackChanged?: (trackIndex: number) => void;
    onSubtitleTracksLoaded?: (tracks: HlsSubtitleTrackInfo[]) => void;
    onBufferStatusChanged?: (bufferedAheadSec: number) => void;
  }
) {
  const hlsRef = useRef<Hls | null>(null);
  const onFatalRef = useRef(onFatalHlsError);
  const onLevelsRef = useRef(options?.onLevelsLoaded);
  const onActiveLevelRef = useRef(options?.onActiveLevelChanged);
  const onAudioTracksRef = useRef(options?.onAudioTracksLoaded);
  const onActiveAudioTrackRef = useRef(options?.onActiveAudioTrackChanged);
  const onSubtitleTracksRef = useRef(options?.onSubtitleTracksLoaded);
  const onBufferStatusRef = useRef(options?.onBufferStatusChanged);
  const selectedLevelRef = useRef<number>(options?.selectedLevel ?? -1);
  const selectedAudioTrackRef = useRef<number>(options?.selectedAudioTrack ?? -1);
  const selectedSubtitleTrackRef = useRef<number>(options?.selectedSubtitleTrack ?? -1);
  const dataSaverRef = useRef<boolean>(Boolean(options?.dataSaver));
  const startPositionRef = useRef<number>(options?.startPosition ?? -1);
  const dataSaver = Boolean(options?.dataSaver);
  const selectedLevel = options?.selectedLevel ?? -1;
  const selectedAudioTrack = options?.selectedAudioTrack ?? -1;
  const selectedSubtitleTrack = options?.selectedSubtitleTrack ?? -1;

  useEffect(() => {
    onFatalRef.current = onFatalHlsError;
  }, [onFatalHlsError]);

  useEffect(() => {
    onLevelsRef.current = options?.onLevelsLoaded;
  }, [options?.onLevelsLoaded]);

  useEffect(() => {
    onActiveLevelRef.current = options?.onActiveLevelChanged;
  }, [options?.onActiveLevelChanged]);

  useEffect(() => {
    onAudioTracksRef.current = options?.onAudioTracksLoaded;
  }, [options?.onAudioTracksLoaded]);

  useEffect(() => {
    onActiveAudioTrackRef.current = options?.onActiveAudioTrackChanged;
  }, [options?.onActiveAudioTrackChanged]);

  useEffect(() => {
    onSubtitleTracksRef.current = options?.onSubtitleTracksLoaded;
  }, [options?.onSubtitleTracksLoaded]);

  useEffect(() => {
    onBufferStatusRef.current = options?.onBufferStatusChanged;
  }, [options?.onBufferStatusChanged]);

  useEffect(() => {
    selectedLevelRef.current = selectedLevel;
  }, [selectedLevel]);

  useEffect(() => {
    selectedAudioTrackRef.current = selectedAudioTrack;
  }, [selectedAudioTrack]);

  useEffect(() => {
    selectedSubtitleTrackRef.current = selectedSubtitleTrack;
  }, [selectedSubtitleTrack]);

  useEffect(() => {
    dataSaverRef.current = dataSaver;
  }, [dataSaver]);

  useEffect(() => {
    startPositionRef.current = options?.startPosition ?? -1;
  }, [options?.startPosition]);

  useEffect(() => {
    const el = videoRef.current;
    if (!enabled || !el || !streamUrl || !isHlsStreamUrl(streamUrl)) {
      hlsRef.current = null;
      onLevelsRef.current?.([]);
      onAudioTracksRef.current?.([]);
      onSubtitleTracksRef.current?.([]);
      return;
    }

    // Prefer Hls.js whenever MSE is supported (Desktop browsers + Android Chrome / Capacitor WebView)
    if (Hls.isSupported()) {
      let networkRetries = 0;
      let mediaRetries = 0;
      let lastKnownTimeSec = 0;
      let swappedCodecOnce = false;
      const initialDataSaver = dataSaverRef.current;
      const slowNet = isSlowNetworkConnection(initialDataSaver);
      const caps = getBrowserCodecCapabilities();
      const initialStart = startPositionRef.current > 2 ? startPositionRef.current : -1;

      const hls = new Hls({
        enableWorker: !isNativeCapacitorApp(),
        capLevelToPlayerSize: true,
        startPosition: initialStart,
        // Fast start capped at <=480p — never auto-jumps to 720p/1080p unless the user explicitly selects it
        startLevel: 0,
        startFragPrefetch: true,
        abrEwmaDefaultEstimate: getInitialAbrEstimateBps(initialDataSaver),
        abrEwmaFastLive: 2.5,
        abrEwmaSlowLive: 7.0,
        abrBandWidthFactor: initialDataSaver ? 0.5 : slowNet ? 0.55 : 0.72,
        abrBandWidthUpFactor: initialDataSaver ? 0.3 : slowNet ? 0.35 : 0.5,
        abrMaxWithRealBitrate: true,
        maxBufferLength: initialDataSaver ? 20 : slowNet ? 26 : 45,
        maxMaxBufferLength: initialDataSaver ? 60 : slowNet ? 90 : 120,
        maxBufferSize: initialDataSaver ? 30 * 1000 * 1000 : 80 * 1000 * 1000,
        backBufferLength: initialDataSaver ? 15 : 30,
        maxBufferHole: 2.0,
        nudgeMaxRetry: 8,
        nudgeOffset: 0.25,
        lowLatencyMode: false,
        manifestLoadingTimeOut: 10000,
        manifestLoadingMaxRetry: 2,
        manifestLoadingRetryDelay: 350,
        levelLoadingTimeOut: 10000,
        levelLoadingMaxRetry: 3,
        levelLoadingRetryDelay: 350,
        fragLoadingTimeOut: 16000,
        fragLoadingMaxRetry: 4,
        fragLoadingRetryDelay: 400,
      });
      hlsRef.current = hls;

      const trackPlaybackPos = () => {
        if (el && Number.isFinite(el.currentTime) && el.currentTime > 1) {
          lastKnownTimeSec = el.currentTime;
        }
        try {
          if (el && onBufferStatusRef.current) {
            const cur = Number.isFinite(el.currentTime) ? el.currentTime : 0;
            let ahead = 0;
            for (let i = 0; i < el.buffered.length; i += 1) {
              if (el.buffered.start(i) <= cur + 1 && el.buffered.end(i) > cur) {
                ahead = Math.max(ahead, el.buffered.end(i) - cur);
              }
            }
            onBufferStatusRef.current(Number(ahead.toFixed(1)));
          }
        } catch {}
      };
      el.addEventListener('timeupdate', trackPlaybackPos);

      const enforceHindiOrSelectedAudio = (sourceTracks?: Array<{ name?: string; lang?: string; default?: boolean; id?: number }>) => {
        const tracks = sourceTracks && sourceTracks.length > 0 ? sourceTracks : hls.audioTracks ?? [];
        if (!tracks || tracks.length === 0) {
          onAudioTracksRef.current?.([]);
          return;
        }
        const parsedTracks: HlsAudioTrackInfo[] = tracks.map((t, idx) => ({
          index: idx,
          name: (t.name || '').trim(),
          lang: (t.lang || '').trim(),
          isHindi: isHindiAudioTrack(t),
          label: formatAudioTrackLabel(t, idx),
        }));
        onAudioTracksRef.current?.(parsedTracks);

        const desired = selectedAudioTrackRef.current;
        if (desired >= 0 && desired < tracks.length) {
          if (hls.audioTrack !== desired) {
            hls.audioTrack = desired;
          }
          return;
        }

        // Default (-1): STRICTLY lock to Hindi track whenever present so audio NEVER drifts to English/Chinese!
        const hindiIdx = findBestHindiAudioTrackIndex(tracks);
        if (hindiIdx >= 0) {
          if (hls.audioTrack !== hindiIdx) {
            hls.audioTrack = hindiIdx;
          }
          onActiveAudioTrackRef.current?.(hindiIdx);
          return;
        }

        // Secondary safeguard: if current track is explicitly non-Hindi and an unlabeled/other track exists, prefer non-CJK/non-English only if ambiguous
        const curIdx = hls.audioTrack;
        if (curIdx >= 0 && curIdx < tracks.length) {
          const curLang = (tracks[curIdx].lang || '').trim();
          if (NON_HINDI_TRACK_LANG_RE.test(curLang)) {
            const unknownIdx = tracks.findIndex((t) => !NON_HINDI_TRACK_LANG_RE.test((t.lang || '').trim()));
            if (unknownIdx >= 0 && unknownIdx !== curIdx) {
              hls.audioTrack = unknownIdx;
              onActiveAudioTrackRef.current?.(unknownIdx);
            }
          }
        }
      };

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        const rawLevels = data.levels ?? [];
        const parsedLevels: HlsQualityLevel[] = rawLevels
          .map((lvl, idx) => {
            const h = Number(lvl.height) || 0;
            const br = Number(lvl.bitrate) || 0;
            const codecText = (lvl as { videoCodec?: string; codecs?: string }).videoCodec ||
              (lvl as { codecs?: string }).codecs ||
              '';
            const tag = detectStreamCodecTag(codecText);
            return {
              index: idx,
              height: h,
              bitrate: br,
              codec: tag === 'AV1' || tag === 'VP9' || tag === 'HEVC' ? tag : undefined,
              mbLabel: estimateHourlyMbLabel(h, br, codecText),
              label: formatHlsLevelLabel(h, br, idx, codecText),
            };
          })
          .sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));
        onLevelsRef.current?.(parsedLevels);
        const cap480Idx = findPreferredCappedLevel(rawLevels, 480);
        const curSelectedLevel = selectedLevelRef.current;
        if (curSelectedLevel >= 0 && curSelectedLevel < rawLevels.length) {
          // Strict manual resolution lock — never upscales or changes automatically
          hls.autoLevelCapping = curSelectedLevel;
          hls.currentLevel = curSelectedLevel;
          hls.nextLevel = curSelectedLevel;
          hls.loadLevel = curSelectedLevel;
        } else if (curSelectedLevel === -2) {
          // Force lowest available resolution (144p/240p/360p) for very weak networks
          const lowestIdx = findPreferredCappedLevel(rawLevels, 240);
          hls.autoLevelCapping = lowestIdx;
          hls.currentLevel = lowestIdx;
          hls.nextLevel = lowestIdx;
          hls.loadLevel = lowestIdx;
        } else if (curSelectedLevel === -3) {
          // Auto mode strictly capped at <=480p (or data-saver cap) — smooth like YouTube on slow net
          const capIdx = dataSaverRef.current || isSlowNetworkConnection(false)
            ? pickDataSaverCapLevel(rawLevels, caps)
            : cap480Idx;
          hls.autoLevelCapping = capIdx;
          hls.currentLevel = -1;
          hls.nextLevel = -1;
        } else {
          // Default (-1): Strictly lock to ~500MB movie budget (<=550 kbps / 360p) when Data Saver is ON.
          // Users can manually raise quality to 480p / 720p / 1080p anytime from the quality picker.
          const shouldCap500Mb =
            dataSaverRef.current ||
            isSlowNetworkConnection(false) ||
            isNativeCapacitorApp();
          const startCap = shouldCap500Mb
            ? pickDataSaverCapLevel(rawLevels, caps)
            : cap480Idx;
          hls.autoLevelCapping = startCap;
          hls.currentLevel = startCap;
          hls.nextLevel = startCap;
          hls.loadLevel = startCap;
        }
        enforceHindiOrSelectedAudio(data.audioTracks as Array<{ name?: string; lang?: string; default?: boolean; id?: number }>);
        const rawSubs = hls.subtitleTracks ?? [];
        if (rawSubs.length > 0) {
          onSubtitleTracksRef.current?.(
            rawSubs.map((t, idx) => ({
              index: idx,
              name: (t.name || '').trim(),
              lang: (t.lang || '').trim(),
              label: (t.name || t.lang || `Subtitle ${idx + 1}`).trim(),
            }))
          );
          if (selectedSubtitleTrackRef.current >= -1) {
            hls.subtitleTrack = selectedSubtitleTrackRef.current;
          }
        } else {
          onSubtitleTracksRef.current?.([]);
        }
      });

      hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, (_event, data) => {
        const rawSubs = (data.subtitleTracks ?? []) as Array<{ name?: string; lang?: string }>;
        onSubtitleTracksRef.current?.(
          rawSubs.map((t, idx) => ({
            index: idx,
            name: (t.name || '').trim(),
            lang: (t.lang || '').trim(),
            label: (t.name || t.lang || `Subtitle ${idx + 1}`).trim(),
          }))
        );
      });

      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_event, data) => {
        enforceHindiOrSelectedAudio(data.audioTracks as Array<{ name?: string; lang?: string; default?: boolean; id?: number }>);
      });

      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, (_event, data) => {
        const tracks = hls.audioTracks ?? [];
        const desired = selectedAudioTrackRef.current;
        if (desired === -1 && tracks.length > 1) {
          const hindiIdx = findBestHindiAudioTrackIndex(tracks);
          if (hindiIdx >= 0 && data.id !== hindiIdx) {
            // Immediately revert unwanted drift back to Hindi!
            hls.audioTrack = hindiIdx;
            onActiveAudioTrackRef.current?.(hindiIdx);
            return;
          }
        }
        onActiveAudioTrackRef.current?.(data.id);
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        onActiveLevelRef.current?.(data.level);
        // Re-verify Hindi audio lock after ABR quality transitions
        if (selectedAudioTrackRef.current === -1) {
          const hindiIdx = findBestHindiAudioTrackIndex(hls.audioTracks ?? []);
          if (hindiIdx >= 0 && hls.audioTrack !== hindiIdx) {
            hls.audioTrack = hindiIdx;
          }
        }
      });

      hls.loadSource(streamUrl);
      hls.attachMedia(el);
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          const savedTime = Math.max(lastKnownTimeSec, el.currentTime > 1 ? el.currentTime : 0);
          let bufAhead = 0;
          try {
            for (let i = 0; i < el.buffered.length; i += 1) {
              if (el.buffered.start(i) <= el.currentTime + 1 && el.buffered.end(i) > el.currentTime) {
                bufAhead = Math.max(bufAhead, el.buffered.end(i) - el.currentTime);
              }
            }
          } catch {}
          const httpCode = Number(data.response?.code) || undefined;
          const diag: HlsDiagnosticError = {
            type: String(data.type || 'UNKNOWN'),
            details: String(data.details || 'unknownError'),
            httpStatus: httpCode && httpCode >= 100 ? httpCode : undefined,
            url: typeof data.url === 'string' ? data.url : undefined,
            bufferSeconds: Number(bufAhead.toFixed(1)),
            message:
              httpCode === 401 || httpCode === 403
                ? `Authorization required (HTTP ${httpCode}) for this stream.`
                : httpCode === 404 || httpCode === 410
                ? `Media manifest or segment not found (HTTP ${httpCode}).`
                : httpCode && httpCode >= 500
                ? `Streaming server error (HTTP ${httpCode}).`
                : data.type === Hls.ErrorTypes.NETWORK_ERROR
                ? `Network error loading stream (${data.details}).`
                : data.type === Hls.ErrorTypes.MEDIA_ERROR
                ? `Media decode or codec error (${data.details}).`
                : `Playback error (${data.details}).`,
          };
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 3 && httpCode !== 401 && httpCode !== 403 && httpCode !== 404 && httpCode !== 410) {
            networkRetries += 1;
            const delay = Math.min(3500, networkRetries * 500);
            window.setTimeout(() => {
              try {
                hls.startLoad(savedTime > 2 ? savedTime : -1);
                enforceHindiOrSelectedAudio();
              } catch {
                // Ignore if already destroyed
              }
            }, delay);
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 3) {
            mediaRetries += 1;
            try {
              if (mediaRetries >= 2 && !swappedCodecOnce) {
                swappedCodecOnce = true;
                hls.swapAudioCodec();
              }
              hls.recoverMediaError();
              // Restore exact timestamp if browser reset currentTime during buffer recovery
              if (savedTime > 3) {
                window.setTimeout(() => {
                  try {
                    if (el && el.currentTime < 1.5 && savedTime > 3) {
                      el.currentTime = savedTime;
                    }
                    enforceHindiOrSelectedAudio();
                  } catch {}
                }, 350);
              } else {
                enforceHindiOrSelectedAudio();
              }
            } catch {
              hls.destroy();
              hlsRef.current = null;
              onFatalRef.current?.(savedTime, diag);
            }
          } else {
            hls.destroy();
            hlsRef.current = null;
            onFatalRef.current?.(savedTime, diag);
          }
        }
      });

      return () => {
        el.removeEventListener('timeupdate', trackPlaybackPos);
        try {
          hls.stopLoad();
          hls.detachMedia();
          hls.destroy();
        } catch {}
        hlsRef.current = null;
        // Full cleanup of previous <video> instance so no ghost audio or memory leak persists across movie switches
        try {
          el.pause();
          el.removeAttribute('src');
          el.load();
        } catch {}
      };
    }

    // Native HLS fallback (iOS Safari)
    onLevelsRef.current?.([]);
    onAudioTracksRef.current?.([]);
    onSubtitleTracksRef.current?.([]);
    if (el.canPlayType('application/vnd.apple.mpegurl')) {
      el.src = streamUrl;
      el.load();
      return () => {
        try {
          el.pause();
          el.removeAttribute('src');
          el.load();
        } catch {}
      };
    }

    el.src = streamUrl;
    return () => {
      try {
        el.pause();
        el.removeAttribute('src');
        el.load();
      } catch {}
    };
  }, [videoRef, streamUrl, enabled]);

  // Live manual/capped quality switch WITHOUT destroying/reloading the stream or losing position
  useEffect(() => {
    const hls = hlsRef.current;
    if (!hls) return;
    const rawLevels = hls.levels ?? [];
    if (rawLevels.length === 0) return;
    const cap480Idx = findPreferredCappedLevel(rawLevels, 480);
    if (selectedLevel === -2) {
      const lowestIdx = findPreferredCappedLevel(rawLevels, 240);
      hls.config.capLevelToPlayerSize = true;
      hls.autoLevelCapping = lowestIdx;
      hls.currentLevel = lowestIdx;
      hls.nextLevel = lowestIdx;
      hls.loadLevel = lowestIdx;
    } else if (selectedLevel === -3) {
      // Auto adaptive mode — respects Data Saver on slow/metered connections
      const caps = getBrowserCodecCapabilities();
      hls.config.capLevelToPlayerSize = true;
      if (dataSaver || isSlowNetworkConnection(false)) {
        hls.autoLevelCapping = pickDataSaverCapLevel(rawLevels, caps);
      } else {
        hls.autoLevelCapping = -1;
      }
      hls.currentLevel = -1;
      hls.nextLevel = -1;
    } else if (selectedLevel < 0) {
      // Default start cap <=480p for fast startup on mobile (user can raise to 720p/1080p manually)
      hls.config.capLevelToPlayerSize = true;
      const startCap = isSlowNetworkConnection(dataSaver)
        ? findPreferredCappedLevel(rawLevels, 360)
        : cap480Idx;
      hls.autoLevelCapping = startCap;
      hls.currentLevel = startCap;
      hls.nextLevel = startCap;
      hls.loadLevel = startCap;
    } else if (selectedLevel < rawLevels.length) {
      // Strict manual lock to exact chosen real resolution without shrinking to portrait player size
      hls.config.capLevelToPlayerSize = false;
      hls.autoLevelCapping = selectedLevel;
      hls.currentLevel = selectedLevel;
      hls.nextLevel = selectedLevel;
      hls.loadLevel = selectedLevel;
    }
  }, [selectedLevel, dataSaver]);

  // Live subtitle track switch without restarting playback
  useEffect(() => {
    const hls = hlsRef.current;
    if (!hls) return;
    const tracks = hls.subtitleTracks ?? [];
    if (tracks.length === 0 && selectedSubtitleTrack !== -1) return;
    try {
      hls.subtitleTrack = selectedSubtitleTrack;
    } catch {}
  }, [selectedSubtitleTrack]);

  // Live manual/auto Hindi audio track switch without restarting playback
  useEffect(() => {
    const hls = hlsRef.current;
    if (!hls) return;
    const tracks = hls.audioTracks ?? [];
    if (tracks.length === 0) return;
    if (selectedAudioTrack >= 0 && selectedAudioTrack < tracks.length) {
      if (hls.audioTrack !== selectedAudioTrack) {
        hls.audioTrack = selectedAudioTrack;
      }
      onActiveAudioTrackRef.current?.(selectedAudioTrack);
      return;
    }
    const hindiIdx = findBestHindiAudioTrackIndex(tracks);
    if (hindiIdx >= 0 && hls.audioTrack !== hindiIdx) {
      hls.audioTrack = hindiIdx;
      onActiveAudioTrackRef.current?.(hindiIdx);
    }
  }, [selectedAudioTrack]);
}
