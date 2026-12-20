export type VideoCategory =
  | 'Live Cricket'
  | 'Cricket News'
  | 'Live News'
  | 'TV Shows'
  | 'Study & Live'
  | 'Hindi Dub'
  | 'Hindi Songs'
  | 'Bhojpuri Songs'
  | 'Sci-Fi'
  | 'Animation'
  | 'Documentary'
  | 'Series'
  | 'Classic'
  | 'Custom';

export interface AppReleaseInfo {
  version: string;
  buildNumber: number;
  title: string;
  notes: string;
  apkUrl?: string;
  webAppUrl?: string;
  otaManifestUrl?: string;
  githubRepo?: string;
  githubBranch?: string;
  commitSha?: string;
  distHash?: string;
  forceUpdate: boolean;
  updatedAt: number;
}

export interface EmbedServer {
  id: string;
  label: string;
  embedUrl: string;
  sourceUrl: string;
  sourceHost: string;
  kind: 'iframe' | 'video';
  quality?: string;
  codec?: string;
  isExactMatch?: boolean;
  isFallbackTv?: boolean;
  verified?: boolean;
  latencyMs?: number;
}

export interface DownloadOption {
  id: string;
  label: string;
  quality: string;
  format: string;
  size?: string;
  url: string;
  license: string;
}

export interface CastMember {
  name: string;
  role?: string;
  imageUrl?: string;
  imdbCode?: string;
}

export interface VideoItem {
  id: string;
  title: string;
  year: string;
  imdbId?: string;
  rating?: string;
  votes?: string;
  director?: string;
  cast?: string;
  castProfiles?: CastMember[];
  backdropUrl?: string;
  category: VideoCategory;
  duration: string;
  channel: string;
  servers: EmbedServer[];
  downloads: DownloadOption[];
  srtUrl?: string;
  posterUrl?: string;
  fallbackGradient: string;
  description: string;
  addedAt: string;
  published: boolean;
  featured?: boolean;
  isCustom?: boolean;
  isUnavailable?: boolean;
}

export interface PortableFeed {
  version: 2;
  feedTitle: string;
  exportedAt: string;
  items: VideoItem[];
}

export interface MetadataSearchResult {
  source: 'OMDb (IMDb)' | 'TMDb' | 'TVmaze (IMDb)' | 'Internet Archive';
  title: string;
  year: string;
  imdbId?: string;
  rating?: string;
  duration: string;
  director?: string;
  cast?: string;
  category: VideoCategory;
  description: string;
  posterUrl?: string;
  srtUrl?: string;
  suggestedServers: EmbedServer[];
  suggestedDownloads: DownloadOption[];
}

export interface AdConfig {
  enabled: boolean;
  bannerEnabled: boolean;
  bannerTitle: string;
  bannerText: string;
  bannerImageUrl?: string;
  bannerLinkUrl?: string;
  bannerCtaText: string;
  preRollEnabled: boolean;
  preRollTitle: string;
  preRollVastUrl?: string;
  preRollMediaUrl?: string;
  preRollLinkUrl?: string;
  preRollSkipSec: number;
  useGoogleImaSdk?: boolean;
  adEnvironment?: 'auto' | 'test' | 'live';
  inmobiAppKey?: string;
  inmobiPlacementId?: string;
  admobAppId?: string;
  admobAppOpenId?: string;
  admobInterstitialId?: string;
  admobRewardedId?: string;
  footerAdEnabled: boolean;
  footerAdText: string;
  footerAdLinkUrl?: string;
  customHtmlSnippet?: string;
  updatedAt: number;
}

export interface DomainConfig {
  customAppDomain?: string;
  customMirrorDomain?: string;
  updatedAt: number;
}

