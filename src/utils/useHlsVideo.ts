import { useEffect, useRef, type RefObject } from 'react';
import Hls from 'hls.js';
import { isNativeCapacitorApp } from './appRuntime.ts';

export interface HlsQualityLevel {
  index: number;
  height: number;
  bitrate: number;
  label: string;
}

export function isHlsStreamUrl(url: string): boolean {
  const clean = url.trim();
  if (/\.m3u8(\?.*)?$/i.test(clean)) return true;
  if (/\/api\/stream\/dm-hls\//i.test(clean)) return true;
  if (/\/api\/stream\/proxy\?.*m3u8/i.test(clean)) return true;
  return false;
}

interface NetworkInformationLike {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  saveData?: boolean;
}

export function isSlowNetworkConnection(dataSaver = false): boolean {
  if (dataSaver) return true;
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  if (!conn) return false;
  if (conn.saveData) return true;
  if (conn.effectiveType && /^(slow-2g|2g|3g)$/i.test(conn.effectiveType)) return true;
  if (typeof conn.downlink === 'number' && conn.downlink > 0 && conn.downlink < 4.0) return true;
  if (typeof conn.rtt === 'number' && conn.rtt > 280) return true;
  return false;
}

export function getInitialAbrEstimateBps(dataSaver = false): number {
  if (typeof navigator === 'undefined') return 320_000;
  const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  if (dataSaver || conn?.saveData) return 160_000;
  if (conn?.effectiveType && /^(slow-2g|2g)$/i.test(conn.effectiveType)) return 140_000;
  if (conn?.effectiveType === '3g') return 220_000;
  if (conn?.effectiveType === '4g') {
    if (typeof conn.downlink === 'number' && conn.downlink > 0) {
      return Math.max(220_000, Math.min(1_200_000, Math.round(conn.downlink * 260_000)));
    }
    return 360_000;
  }
  if (typeof conn?.downlink === 'number' && conn.downlink > 0) {
    return Math.max(180_000, Math.min(1_600_000, Math.round(conn.downlink * 300_000)));
  }
  return 320_000;
}

function formatHlsLevelLabel(height: number, bitrate: number, index: number): string {
  if (height >= 2160) return '4K · 2160p';
  if (height >= 1440) return '1440p QHD';
  if (height >= 1080) return '1080p Full HD';
  if (height >= 720) return '720p HD';
  if (height >= 480) return '480p SD';
  if (height >= 360) return '360p Saver';
  if (height > 0) return `${height}p`;
  if (bitrate > 0) return `${Math.round(bitrate / 1000)} kbps`;
  return `Level ${index + 1}`;
}

function pickDataSaverCapLevel(
  levels: Array<{ height?: number; bitrate?: number }>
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
    if (h > 0 && h <= 480 && h >= bestHeight) {
      bestHeight = h;
      bestIdx = idx;
    }
  });
  return bestIdx >= 0 ? bestIdx : lowestIdx;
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
      const hls = new Hls({
        enableWorker: !isNativeCapacitorApp(),
        capLevelToPlayerSize: true,
        // Start from lowest bitrate + prefetch first fragment for instant YouTube-style startup even on 3G/4G
        startLevel: 0,
        startFragPrefetch: true,
        abrEwmaDefaultEstimate: getInitialAbrEstimateBps(dataSaver),
        abrEwmaFastLive: 1.8,
        abrEwmaSlowLive: 5.5,
        abrBandWidthFactor: slowNet ? 0.7 : 0.8,
        abrBandWidthUpFactor: slowNet ? 0.55 : 0.68,
        abrMaxWithRealBitrate: true,
        maxBufferLength: slowNet ? 8 : 14,
        maxMaxBufferLength: slowNet ? 18 : 30,
        backBufferLength: 10,
        maxBufferHole: 1.0,
        lowLatencyMode: false,
        manifestLoadingTimeOut: 12000,
        manifestLoadingMaxRetry: 4,
        manifestLoadingRetryDelay: 350,
        levelLoadingTimeOut: 12000,
        levelLoadingMaxRetry: 4,
        levelLoadingRetryDelay: 350,
        fragLoadingTimeOut: 18000,
        fragLoadingMaxRetry: 8,
        fragLoadingRetryDelay: 250,
      });
      hlsRef.current = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        const parsedLevels: HlsQualityLevel[] = (data.levels ?? [])
          .map((lvl, idx) => ({
            index: idx,
            height: Number(lvl.height) || 0,
            bitrate: Number(lvl.bitrate) || 0,
            label: formatHlsLevelLabel(Number(lvl.height) || 0, Number(lvl.bitrate) || 0, idx),
          }))
          .sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));
        onLevelsRef.current?.(parsedLevels);
        if (selectedLevel >= 0) {
          hls.autoLevelCapping = -1;
          hls.currentLevel = selectedLevel;
        } else {
          hls.autoLevelCapping = dataSaver ? pickDataSaverCapLevel(data.levels ?? []) : -1;
        }
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
        onActiveLevelRef.current?.(data.level);
      });

      hls.loadSource(streamUrl);
      hls.attachMedia(el);
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 5) {
            networkRetries += 1;
            window.setTimeout(() => {
              try {
                hls.startLoad();
              } catch {
                // Ignore if already destroyed
              }
            }, networkRetries * 400);
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 3) {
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
    if (selectedLevel < 0) {
      hls.autoLevelCapping = dataSaver ? pickDataSaverCapLevel(hls.levels ?? []) : -1;
      hls.currentLevel = -1;
      hls.nextLevel = -1;
    } else {
      hls.autoLevelCapping = -1;
      hls.currentLevel = selectedLevel;
      hls.nextLevel = selectedLevel;
    }
  }, [selectedLevel, dataSaver]);
}
