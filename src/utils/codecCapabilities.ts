export interface BrowserCodecCapabilities {
  av1: boolean;
  vp9: boolean;
  hevc: boolean;
  preferredCodecsParam: string;
}

let cachedCaps: BrowserCodecCapabilities | null = null;

function canPlayCodec(mimeList: string[]): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (typeof MediaSource !== 'undefined' && typeof MediaSource.isTypeSupported === 'function') {
      for (const mime of mimeList) {
        if (MediaSource.isTypeSupported(mime)) return true;
      }
    }
  } catch {
    // Ignore MediaSource check errors
  }
  try {
    const vid = document.createElement('video');
    if (typeof vid.canPlayType === 'function') {
      for (const mime of mimeList) {
        const res = vid.canPlayType(mime);
        if (res === 'probably' || res === 'maybe') return true;
      }
    }
  } catch {
    // Ignore HTMLVideoElement check errors
  }
  return false;
}

export function getBrowserCodecCapabilities(): BrowserCodecCapabilities {
  if (cachedCaps) return cachedCaps;

  const av1 = canPlayCodec([
    'video/mp4; codecs="av01.0.04M.08"',
    'video/webm; codecs="av01.0.04M.08"',
    'video/mp4; codecs="av01.0.05M.08"',
  ]);
  const vp9 = canPlayCodec([
    'video/webm; codecs="vp9"',
    'video/webm; codecs="vp09.00.10.08"',
    'video/mp4; codecs="vp09.00.10.08"',
  ]);
  const hevc = canPlayCodec([
    'video/mp4; codecs="hvc1.1.6.L93.B0"',
    'video/mp4; codecs="hev1.1.6.L93.B0"',
  ]);

  const list: string[] = [];
  if (av1) list.push('av1');
  if (vp9) list.push('vp9');
  if (hevc) list.push('hevc');
  list.push('h264');

  cachedCaps = {
    av1,
    vp9,
    hevc,
    preferredCodecsParam: list.join(','),
  };
  return cachedCaps;
}

export type StreamCodecTag = 'AV1' | 'VP9' | 'HEVC' | 'HLS' | 'MP4';

export function detectStreamCodecTag(text: string | undefined): StreamCodecTag {
  const s = (text || '').toLowerCase();
  if (/av01|\bav1\b/.test(s)) return 'AV1';
  if (/vp0?9|\bvp9\b|\.webm\b/.test(s)) return 'VP9';
  if (/hevc|hvc1|hev1|x265|h\.?265/.test(s)) return 'HEVC';
  if (/\.m3u8|dm-hls|\bhls\b/.test(s)) return 'HLS';
  return 'MP4';
}

export function estimateHourlyMbLabel(height: number, bitrateBps: number, codecText?: string): string {
  const codec = detectStreamCodecTag(codecText);
  let effectiveBps = bitrateBps;
  if (!effectiveBps || effectiveBps <= 0) {
    if (height >= 1080) effectiveBps = 2_200_000;
    else if (height >= 720) effectiveBps = 1_100_000;
    else if (height >= 480) effectiveBps = 550_000;
    else if (height >= 360) effectiveBps = 320_000;
    else effectiveBps = 220_000;
    if (codec === 'AV1') effectiveBps = Math.round(effectiveBps * 0.55);
    else if (codec === 'VP9' || codec === 'HEVC') effectiveBps = Math.round(effectiveBps * 0.68);
  }
  const mbPerHour = Math.max(30, Math.round((effectiveBps / 8) * 3600 / (1024 * 1024)));
  const codecPrefix = codec === 'AV1' || codec === 'VP9' || codec === 'HEVC' ? `${codec} · ` : '';
  return `${codecPrefix}~${mbPerHour} MB/hr`;
}
