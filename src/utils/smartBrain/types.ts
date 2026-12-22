import type { EmbedServer, SourceHealthStatus } from '../../types/video.ts';

export type FailureCategory =
  | 'network_offline'
  | 'network_timeout'
  | 'http_not_found'
  | 'http_auth_required'
  | 'http_server_error'
  | 'embed_blocked'
  | 'codec_unsupported'
  | 'manifest_invalid'
  | 'player_exception'
  | 'unknown';

export type NetworkBucket = 'offline' | 'slow' | 'cellular' | 'wifi_fast';

export type DataBudgetPreset = 'unlimited' | '150' | '300' | '500' | '1000';

export interface MovieIdentityInput {
  id: string;
  title: string;
  year?: string | number;
  language?: string;
  category?: string;
  imdbId?: string;
  tmdbId?: string | number;
}

export interface CandidateIdentityInput {
  title: string;
  year?: string | number;
  language?: string;
  imdbId?: string;
  tmdbId?: string | number;
  durationSec?: number;
  sourceHost?: string;
}

export interface MovieIdentityReport {
  verified: boolean;
  confidence: number; // 0..100 deterministic score
  isTrailerOrPromo: boolean;
  languageMatch: 'match' | 'mismatch' | 'unknown';
  yearMatch: 'match' | 'mismatch' | 'unknown';
  idMatch: 'match' | 'mismatch' | 'none';
  reasons: string[];
  warnings: string[];
}

export interface FailureDecision {
  category: FailureCategory;
  status: SourceHealthStatus;
  shouldRetry: boolean;
  maxRetries: number;
  retryDelayMs: number;
  shouldSwitchSource: boolean;
  userMessage: string;
}

export interface PlaybackOutcomeEvent {
  providerHost: string;
  format: 'hls' | 'dash' | 'mp4' | 'iframe' | 'youtube' | 'unknown';
  networkBucket: NetworkBucket;
  startupMs?: number;
  bufferDurationMs?: number;
  success: boolean;
  failureCategory?: FailureCategory;
  height?: number;
  timestamp: number;
}

export interface ProviderHealthStats {
  providerHost: string;
  samples: number;
  successes: number;
  failures: number;
  successRate: number; // 0..1
  avgStartupMs: number | null;
  lastUpdatedAt: number;
  failureCounts: Partial<Record<FailureCategory, number>>;
  networkStats: Partial<Record<NetworkBucket, { samples: number; successes: number }>>;
}

export interface RankedSourceCandidate {
  server: EmbedServer;
  score: number;
  reasons: string[];
  blockedReason?: string;
  empiricalSuccessRate: number | null;
  empiricalAvgStartupMs: number | null;
}

export interface BackupRegistryRecord {
  movieId: string;
  providerId: string;
  sourceHost: string;
  embedUrl: string;
  language: string;
  quality: string;
  format: 'hls' | 'dash' | 'mp4' | 'iframe' | 'youtube';
  kind: 'video' | 'iframe';
  lastVerifiedAt: number;
  status: SourceHealthStatus;
  expiresAt: number;
}

export interface PerformanceMetricsSnapshot {
  coldStartupMs: number | null;
  warmStartupMs: number | null;
  timeToFirstContentMs: number | null;
  lastSelectionToFirstFrameMs: number | null;
  avgSelectionToFirstFrameMs: number | null;
  totalBufferingMs: number;
  bufferingEvents: number;
  networkFailures: number;
  playbackFailures: number;
  apiLatencyAvgMs: number | null;
  apiSamples: number;
  recoveredErrors: number;
  jsHeapUsedMb: number | null;
  updatedAt: number;
}
