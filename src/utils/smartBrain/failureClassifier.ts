import type { FailureCategory, FailureDecision } from './types.ts';

export interface RawFailureInput {
  httpStatus?: number;
  errorType?: string; // e.g., 'networkError', 'mediaError', 'timeout', 'embed_blocked', 'exception'
  message?: string;
  isOffline?: boolean;
  attemptsSoFar?: number;
}

export function classifyPlaybackFailure(input: RawFailureInput): FailureDecision {
  const status = typeof input.httpStatus === 'number' ? input.httpStatus : 0;
  const msg = (input.message || '').toLowerCase();
  const type = (input.errorType || '').toLowerCase();
  const attempts = Math.max(0, input.attemptsSoFar ?? 0);

  if (input.isOffline || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return {
      category: 'network_offline',
      status: 'unavailable',
      shouldRetry: false,
      maxRetries: 0,
      retryDelayMs: 0,
      shouldSwitchSource: false,
      userMessage: 'No internet connection. Reconnect to resume playback.',
    };
  }

  if (status === 401 || status === 403 || /authorization required|forbidden|unauthorized/.test(msg)) {
    return {
      category: 'http_auth_required',
      status: 'auth_required',
      shouldRetry: false,
      maxRetries: 0,
      retryDelayMs: 0,
      shouldSwitchSource: true,
      userMessage: 'This source requires authorization or sign-in. Checking authorized alternatives.',
    };
  }

  if (status === 404 || status === 410 || /media not found|404|not found|removed|deleted/.test(msg)) {
    return {
      category: 'http_not_found',
      status: 'unavailable',
      shouldRetry: false,
      maxRetries: 0,
      retryDelayMs: 0,
      shouldSwitchSource: true,
      userMessage: 'Source media was not found on this provider. Trying another verified source.',
    };
  }

  if (
    type === 'embed_blocked' ||
    /x-frame-options|frame-ancestors|refused to connect|sandbox/.test(msg)
  ) {
    return {
      category: 'embed_blocked',
      status: 'unsupported',
      shouldRetry: false,
      maxRetries: 0,
      retryDelayMs: 0,
      shouldSwitchSource: true,
      userMessage: 'This provider blocks embedded playback here. Trying another authorized source.',
    };
  }

  if (
    /codec|unsupported|cannot decode|mediasource|not supported|demux/.test(msg) ||
    /invalid hls playlist|extm3u/.test(msg)
  ) {
    const isManifest = /playlist|manifest|extm3u/.test(msg);
    return {
      category: isManifest ? 'manifest_invalid' : 'codec_unsupported',
      status: 'unsupported',
      shouldRetry: false,
      maxRetries: 0,
      retryDelayMs: 0,
      shouldSwitchSource: true,
      userMessage: isManifest
        ? 'The stream playlist is invalid or unreadable. Switching source.'
        : 'This video format or codec is not supported by your device.',
    };
  }

  if (status >= 500 && status <= 599) {
    const canRetry = attempts < 1;
    return {
      category: 'http_server_error',
      status: 'unavailable',
      shouldRetry: canRetry,
      maxRetries: 1,
      retryDelayMs: 1200,
      shouldSwitchSource: !canRetry,
      userMessage: `Provider server error (HTTP ${status}). ${canRetry ? 'Retrying once.' : 'Switching source.'}`,
    };
  }

  if (type === 'timeout' || /timed?\s*out|abort|stall/.test(msg)) {
    const canRetry = attempts < 1;
    return {
      category: 'network_timeout',
      status: 'slow',
      shouldRetry: canRetry,
      maxRetries: 1,
      retryDelayMs: 1500,
      shouldSwitchSource: !canRetry,
      userMessage: canRetry
        ? 'Stream timed out on this connection. Retrying once...'
        : 'Stream was too slow to start. Trying a faster source.',
    };
  }

  if (type === 'exception') {
    return {
      category: 'player_exception',
      status: 'unavailable',
      shouldRetry: attempts < 1,
      maxRetries: 1,
      retryDelayMs: 600,
      shouldSwitchSource: attempts >= 1,
      userMessage: 'Player hit an unexpected error and recovered safely.',
    };
  }

  if (type === 'networkerror' || /network|fetch|cors|failed to load/.test(msg)) {
    const canRetry = attempts < 1;
    return {
      category: 'network_timeout',
      status: 'unavailable',
      shouldRetry: canRetry,
      maxRetries: 1,
      retryDelayMs: 1000,
      shouldSwitchSource: !canRetry,
      userMessage: 'Network error while reaching the source. Switching to backup if available.',
    };
  }

  const category: FailureCategory = 'unknown';
  return {
    category,
    status: 'unavailable',
    shouldRetry: false,
    maxRetries: 0,
    retryDelayMs: 0,
    shouldSwitchSource: true,
    userMessage: 'Currently unavailable. We are checking for another source.',
  };
}
