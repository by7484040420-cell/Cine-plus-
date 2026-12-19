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
  if (typeof navigator === 'undefined') return 95_000;
  const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  if (dataSaver || conn?.saveData) return 85_000;
  if (conn?.effectiveType && /^(slow-2g|2g)$/i.test(conn.effectiveType)) return 80_000;
  if (conn?.effectiveType === '3g') return 95_000;
  return 110_000;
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
    const score = h > 0 ? h * 10_000 + br : br || idx + 1;
    if (score < lowestScore) {
      lowestScore = score;
      lowestIdx = idx;
    }
    const fitsSaverHeight = h > 0 ? h <= 480 : br > 0 && br <= 850_000;
    if (fitsSaverHeight) {
      const targetHeightScore = h >= 360 ? 500 : h > 0 ? 350 : 300;
      const saverRank = codecBonus * 100 + targetHeightScore - Math.round(br / 50_000);
      if (saverRank > bestSaverScore) {
        bestSaverScore = saverRank;
        bestSaverIdx = idx;
      }
    }
  });
  return bestSaverIdx >= 0 ? bestSaverIdx : lowestIdx;
}

export function useHlsVideo(
  videoRef: RefObject<HTMLVideoElement | null>,
  streamUrl: string,
  enabled: boolean,
  onFatalHlsError?: () => void,
  options?: {
    dataSaver?: boolean;
    selectedLevel?: number;
    onLevelsLoaded?: (levels: HlsQualityLevel[]) => void;
    onActiveLevelChanged?: (levelIndex: number) => void;
  }
) {
  const hlsRef = useRef<Hls | null>(null);
  const onFatalRef = useRef(onFatalHlsError);
  const onLevelsRef = useRef(options?.onLevelsLoaded);
  const onActiveLevelRef = useRef(options?.onActiveLevelChanged);
  const dataSaver = Boolean(options?.dataSaver);
  const selectedLevel = options?.selectedLevel ?? -1;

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
    const el = videoRef.current;
    if (!enabled || !el || !streamUrl || !isHlsStreamUrl(streamUrl)) {
      hlsRef.current = null;
      onLevelsRef.current?.([]);
      return;
    }

    // Prefer Hls.js whenever MSE is supported (Desktop browsers + Android Chrome / Capacitor WebView)
    if (Hls.isSupported()) {
      let networkRetries = 0;
      let mediaRetries = 0;
      const slowNet = isSlowNetworkConnection(dataSaver);
      const caps = getBrowserCodecCapabilities();
      const hls = new Hls({
        enableWorker: !isNativeCapacitorApp(),
        capLevelToPlayerSize: true,
        // Start from lowest bitrate + prefetch first fragment with tight buffer for millisecond startup
        startLevel: 0,
        startFragPrefetch: true,
        abrEwmaDefaultEstimate: getInitialAbrEstimateBps(dataSaver),
        abrEwmaFastLive: 1.8,
        abrEwmaSlowLive: 5.5,
        abrBandWidthFactor: dataSaver ? 0.65 : slowNet ? 0.7 : 0.78,
        abrBandWidthUpFactor: dataSaver ? 0.45 : slowNet ? 0.5 : 0.62,
        abrMaxWithRealBitrate: true,
        maxBufferLength: dataSaver ? 3 : 3.5,
        maxMaxBufferLength: dataSaver ? 8 : slowNet ? 9 : 11,
        backBufferLength: 3,
        maxBufferHole: 1.0,
        nudgeMaxRetry: 3,
        nudgeOffset: 0.2,
        lowLatencyMode: false,
        manifestLoadingTimeOut: 6000,
        manifestLoadingMaxRetry: 2,
        manifestLoadingRetryDelay: 150,
        levelLoadingTimeOut: 6000,
        levelLoadingMaxRetry: 2,
        levelLoadingRetryDelay: 150,
        fragLoadingTimeOut: 10000,
        fragLoadingMaxRetry: 2,
        fragLoadingRetryDelay: 150,
      });
      hlsRef.current = hls;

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
        const lowestIdx = parsedLevels.length > 0 ? parsedLevels[parsedLevels.length - 1].index : 0;
        if (selectedLevel >= 0) {
          hls.autoLevelCapping = -1;
          hls.currentLevel = selectedLevel;
          hls.nextLevel = selectedLevel;
        } else if (selectedLevel === -3) {
          // User explicitly picked Auto (HD Adaptive)
          hls.autoLevelCapping = dataSaver ? pickDataSaverCapLevel(rawLevels, caps) : -1;
          hls.currentLevel = -1;
          hls.nextLevel = -1;
        } else {
          // Default (-1): Instant Fast Start locked at lowest quality until user manually raises quality
          hls.currentLevel = lowestIdx;
          hls.nextLevel = lowestIdx;
          hls.autoLevelCapping = lowestIdx;
        }
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        onActiveLevelRef.current?.(data.level);
      });

      hls.loadSource(streamUrl);
      hls.attachMedia(el);
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 2) {
            networkRetries += 1;
            window.setTimeout(() => {
              try {
                hls.startLoad();
              } catch {
                // Ignore if already destroyed
              }
            }, networkRetries * 150);
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 2) {
            mediaRetries += 1;
            hls.recoverMediaError();
          } else {
            hls.destroy();
            hlsRef.current = null;
            onFatalRef.current?.();
          }
        }
      });

      return () => {
        hls.destroy();
        hlsRef.current = null;
      };
    }

    // Native HLS fallback (iOS Safari)
    onLevelsRef.current?.([]);
    if (el.canPlayType('application/vnd.apple.mpegurl')) {
      el.src = streamUrl;
      el.load();
      return;
    }

    el.src = streamUrl;
  }, [videoRef, streamUrl, enabled, dataSaver]);

  // Live manual/auto quality switch without restarting playback
  useEffect(() => {
    const hls = hlsRef.current;
    if (!hls) return;
    const rawLevels = hls.levels ?? [];
    let lowestIdx = 0;
    let lowestScore = Number.POSITIVE_INFINITY;
    rawLevels.forEach((lvl, idx) => {
      const h = Number(lvl.height) || 0;
      const br = Number(lvl.bitrate) || 0;
      const score = h > 0 ? h * 10_000 + br : br || idx + 1;
      if (score < lowestScore) {
        lowestScore = score;
        lowestIdx = idx;
      }
    });
    if (selectedLevel === -3) {
      const caps = getBrowserCodecCapabilities();
      hls.autoLevelCapping = dataSaver ? pickDataSaverCapLevel(rawLevels, caps) : -1;
      hls.currentLevel = -1;
      hls.nextLevel = -1;
    } else if (selectedLevel < 0) {
      hls.autoLevelCapping = lowestIdx;
      hls.currentLevel = lowestIdx;
      hls.nextLevel = lowestIdx;
    } else {
      hls.autoLevelCapping = -1;
      hls.currentLevel = selectedLevel;
      hls.nextLevel = selectedLevel;
    }
  }, [selectedLevel, dataSaver]);
}
