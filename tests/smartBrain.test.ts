import assert from 'node:assert/strict';
import test from 'node:test';
import type { EmbedServer } from '../src/types/video.ts';
import {
  DEFAULT_CLOUD_API_ORIGIN,
  OPENFRAME_BUILD_NUMBER,
  PUBLISHED_CLOUD_API_ORIGIN,
  isWatchPartySyncSupported,
  parseAppInviteLink,
} from '../src/utils/appRuntime.ts';
import {
  CINEPULSE_PROVIDER_INVENTORY,
  extractApiStreamPath,
  getCanonicalMovieKey,
  getProviderAdapterForServer,
  isIframeBlockedHost,
  isRemuxEligibleStreamUrl,
  validateProviderPluginConfig,
} from '../src/utils/providerRegistry.ts';
import {
  classifyPlaybackFailure,
  clearBrainLearningStats,
  getEmpiricalProviderScore,
  getMaxHeightForBudget,
  performanceEngine,
  rankAuthorizedSources,
  recordPlaybackOutcome,
  verifyMovieIdentity,
} from '../src/utils/smartBrain/index.ts';

test('Movie Identity Engine verifies exact matches and rejects wrong movies, sequels, and trailers', () => {
  const exact = verifyMovieIdentity(
    { id: 'n27-101', title: 'Pushpa 2', year: 2024, language: 'Hindi', imdbId: 'tt16539454' },
    { title: 'Pushpa 2 (Hindi)', year: 2024, language: 'Hindi', imdbId: 'tt16539454', durationSec: 9600 }
  );
  assert.equal(exact.verified, true);
  assert.equal(exact.idMatch, 'match');
  assert.equal(exact.isTrailerOrPromo, false);
  assert.ok(exact.confidence >= 80);

  const sequelMismatch = verifyMovieIdentity(
    { id: 'm1', title: 'Pushpa', year: 2021 },
    { title: 'Pushpa 2', year: 2024 }
  );
  assert.equal(sequelMismatch.verified, false);

  const trailerRejected = verifyMovieIdentity(
    { id: 'm2', title: 'Dune', year: 2021, category: 'Hollywood' },
    { title: 'Dune Official Trailer', year: 2021 }
  );
  assert.equal(trailerRejected.verified, false);
  assert.equal(trailerRejected.isTrailerOrPromo, true);

  const shortClipRejected = verifyMovieIdentity(
    { id: 'm3', title: 'Interstellar', year: 2014, category: 'Hollywood' },
    { title: 'Interstellar', year: 2014, durationSec: 180 }
  );
  assert.equal(shortClipRejected.verified, false);
  assert.equal(shortClipRejected.isTrailerOrPromo, true);

  const imdbMismatch = verifyMovieIdentity(
    { id: 'm4', title: 'Inception', imdbId: 'tt1375666' },
    { title: 'Inception', imdbId: 'tt0000001' }
  );
  assert.equal(imdbMismatch.verified, false);
  assert.equal(imdbMismatch.idMatch, 'mismatch');
});

test('Self-Healing failure classifier stops retries on permanent errors and allows bounded retries on transient errors', () => {
  const notFound = classifyPlaybackFailure({ httpStatus: 404, message: 'Media not found' });
  assert.equal(notFound.category, 'http_not_found');
  assert.equal(notFound.shouldRetry, false);
  assert.equal(notFound.shouldSwitchSource, true);

  const auth = classifyPlaybackFailure({ httpStatus: 403 });
  assert.equal(auth.category, 'http_auth_required');
  assert.equal(auth.status, 'auth_required');
  assert.equal(auth.shouldRetry, false);

  const blocked = classifyPlaybackFailure({ errorType: 'embed_blocked', message: 'X-Frame-Options: DENY' });
  assert.equal(blocked.category, 'embed_blocked');
  assert.equal(blocked.status, 'unsupported');
  assert.equal(blocked.shouldRetry, false);

  const codec = classifyPlaybackFailure({ message: 'Unsupported codec HEVC' });
  assert.equal(codec.category, 'codec_unsupported');
  assert.equal(codec.status, 'unsupported');

  const offline = classifyPlaybackFailure({ isOffline: true });
  assert.equal(offline.category, 'network_offline');
  assert.equal(offline.shouldRetry, false);
  assert.equal(offline.shouldSwitchSource, false);

  const firstTimeout = classifyPlaybackFailure({ errorType: 'timeout', attemptsSoFar: 0 });
  assert.equal(firstTimeout.shouldRetry, true);
  const secondTimeout = classifyPlaybackFailure({ errorType: 'timeout', attemptsSoFar: 1 });
  assert.equal(secondTimeout.shouldRetry, false);
  assert.equal(secondTimeout.shouldSwitchSource, true);
});

test('Source Intelligence Engine respects Data Saver budget caps and blocks unsafe schemes', () => {
  assert.equal(getMaxHeightForBudget(true, 'unlimited'), 480);
  assert.equal(getMaxHeightForBudget(true, '150'), 240);
  assert.equal(getMaxHeightForBudget(false, '300'), 360);
  assert.equal(getMaxHeightForBudget(false, 'unlimited'), 2160);

  const servers: EmbedServer[] = [
    {
      id: 'bad-js',
      label: 'Unsafe',
      embedUrl: 'javascript:alert(1)',
      sourceUrl: '',
      sourceHost: 'evil',
      kind: 'iframe',
      quality: '1080p',
    },
    {
      id: 'hd-mp4',
      label: 'Direct 1080p',
      embedUrl: 'https://cdn.example.com/movie-1080.mp4',
      sourceUrl: 'https://cdn.example.com',
      sourceHost: 'cdn.example.com',
      kind: 'video',
      quality: '1080p',
    },
    {
      id: 'saver-hls',
      label: 'Adaptive 360p HLS',
      embedUrl: 'https://hls.example.com/master.m3u8',
      sourceUrl: 'https://hls.example.com',
      sourceHost: 'hls.example.com',
      kind: 'video',
      quality: '360p',
    },
  ];

  const ranked = rankAuthorizedSources(servers, {
    dataSaver: true,
    dataBudget: '300',
    networkBucket: 'slow',
  });
  assert.equal(ranked[0]?.server.id, 'saver-hls');
  const unsafe = ranked.find((r) => r.server.id === 'bad-js');
  assert.ok(unsafe?.blockedReason);
  assert.ok((unsafe?.score ?? 0) < 0);
});

test('Learning Engine reports null when uncollected and aggregates real outcomes accurately', () => {
  const store = new Map<string, string>();
  const origLs = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  });

  try {
    clearBrainLearningStats();
    assert.equal(getEmpiricalProviderScore('fresh.example.com', 'cellular'), null);

    recordPlaybackOutcome(
      {
        providerHost: 'fresh.example.com',
        format: 'hls',
        networkBucket: 'cellular',
        startupMs: 1200,
        success: true,
      },
      { sendRemote: false }
    );
    recordPlaybackOutcome(
      {
        providerHost: 'fresh.example.com',
        format: 'hls',
        networkBucket: 'cellular',
        success: false,
        failureCategory: 'http_not_found',
      },
      { sendRemote: false }
    );

    const score = getEmpiricalProviderScore('fresh.example.com', 'cellular');
    assert.ok(score);
    assert.equal(score.samples, 2);
    assert.equal(score.successRate, 0.5);
    assert.equal(score.avgStartupMs, 1200);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: origLs,
    });
  }
});

test('Performance Engine reports null for unmeasured metrics and records real durations', () => {
  performanceEngine.resetForTests();
  const initial = performanceEngine.getSnapshot();
  assert.equal(initial.lastSelectionToFirstFrameMs, null);
  assert.equal(initial.avgSelectionToFirstFrameMs, null);
  assert.equal(initial.coldStartupMs, null);

  performanceEngine.markMovieSelected();
  const firstFrame = performanceEngine.markFirstVideoFrame();
  assert.ok(firstFrame !== null && firstFrame >= 0);

  performanceEngine.markBufferStart();
  const bufMs = performanceEngine.markBufferEnd();
  assert.ok(bufMs >= 0);

  performanceEngine.recordRecoveredError();
  performanceEngine.recordApiLatency(145);
  const snap = performanceEngine.getSnapshot();
  assert.equal(snap.bufferingEvents, 1);
  assert.equal(snap.recoveredErrors, 1);
  assert.equal(snap.apiLatencyAvgMs, 145);
});

test('App Link parser handles HTTPS paths, custom cinepulse:// scheme, and query invite links', () => {
  const httpsParty = parseAppInviteLink('https://cine-plus.ai.studio/party/ABCD12?movie=open-sintel&title=Sintel');
  assert.equal(httpsParty?.partyCode, 'ABCD12');
  assert.equal(httpsParty?.movieId, 'open-sintel');
  assert.equal(httpsParty?.movieTitle, 'Sintel');

  const schemeParty = parseAppInviteLink('cinepulse://party/XYZ789?movie=n27-123');
  assert.equal(schemeParty?.partyCode, 'XYZ789');
  assert.equal(schemeParty?.movieId, 'n27-123');

  const watchPath = parseAppInviteLink('https://cine-plus.ai.studio/watch/open-sintel?title=Sintel');
  assert.equal(watchPath?.movieId, 'open-sintel');
  assert.equal(watchPath?.movieTitle, 'Sintel');
});

test('Watch Party sync support honestly identifies direct media vs cross-origin iframe', () => {
  const direct = isWatchPartySyncSupported('video', 'https://cdn.example.com/movie.mp4');
  assert.equal(direct.supported, true);
  assert.equal(direct.mode, 'direct');

  const iframe = isWatchPartySyncSupported('iframe', 'https://thirdparty.example.com/embed/123');
  assert.equal(iframe.supported, false);
  assert.equal(iframe.mode, 'unsupported-iframe');
});

test('Provider Registry covers all existing CinePulse sources and supports APK absolute remux URLs', () => {
  assert.ok(CINEPULSE_PROVIDER_INVENTORY.length >= 10);
  const ids = new Set(CINEPULSE_PROVIDER_INVENTORY.map((p) => p.id));
  for (const required of ['hdplay4u', 'vegamovies', 'filmyfly', 'hdhub4u', 'redflix', 'net27', 'multimovies', 'cinemeta', 'framextv_arrowtv', 'embed_mirrors', 'archive_org', 'dailymotion', 'peertube', 'youtube']) {
    assert.ok(ids.has(required), `Missing provider: ${required}`);
  }
  const rel = '/api/vegamovies/stream?path=%2Ftest%2F&title=Demo';
  const abs = `https://ais-pre-zpiiqhxe6a2tl3vf2qlbrp-384253300801.asia-northeast1.run.app${rel}`;
  assert.equal(isRemuxEligibleStreamUrl(rel), true);
  assert.equal(isRemuxEligibleStreamUrl(abs), true);
  assert.equal(extractApiStreamPath(abs), rel);
  assert.equal(isRemuxEligibleStreamUrl('https://example.com/movie.mp4'), false);

  const adapter = getProviderAdapterForServer({
    id: 'srv-ff',
    label: 'FilmyFly',
    embedUrl: abs,
    sourceUrl: 'https://www.filmyfly.gifts/',
    sourceHost: 'openframe-direct',
    kind: 'video',
  });
  assert.equal(adapter?.providerId, 'vegamovies');
  assert.equal(adapter?.supportsRemuxFallback({ id: 'srv-ff', label: 'FilmyFly', embedUrl: abs, sourceUrl: '', kind: 'video' }), true);
});

test('Canonical movie key and cloud origin stay aligned across web and APK', () => {
  assert.equal(DEFAULT_CLOUD_API_ORIGIN, PUBLISHED_CLOUD_API_ORIGIN);
  assert.ok(DEFAULT_CLOUD_API_ORIGIN.includes('ais-pre-zpiiqhxe6a2tl3vf2qlbrp-384253300801.asia-northeast1.run.app'));
  assert.ok(OPENFRAME_BUILD_NUMBER >= 346);
  assert.equal(getCanonicalMovieKey({ id: 'hp4u-tt1234567', imdbId: 'TT1234567', title: 'Foo', year: '2025' }), 'imdb:tt1234567');
  assert.equal(getCanonicalMovieKey({ id: 'x1', title: 'Pushpa 2: The Rule!', year: '2024' }), 'title:pushpa 2 the rule:2024');
});

test('V5 audit tracks netplayz, rivestream, rivo, cinelite and SmartBrain demotes iframe-blocked hosts', () => {
  const ids = new Set(CINEPULSE_PROVIDER_INVENTORY.map((p) => p.id));
  for (const id of ['cinelite', 'netplayz_dir', 'rivestream_dir', 'rivo_dir']) {
    assert.ok(ids.has(id), `Missing audited provider: ${id}`);
  }
  assert.equal(isIframeBlockedHost('https://netplayz.top/'), true);
  assert.equal(isIframeBlockedHost('https://www.rivestream.app/'), true);
  assert.equal(isIframeBlockedHost('https://rivo.st/'), true);
  assert.equal(isIframeBlockedHost('https://vidfast.vc/movie/tt123'), true);
  assert.equal(isIframeBlockedHost('https://vidcore.io/'), true);
  assert.equal(isIframeBlockedHost('https://embed.cinelite.st/movie/tt123'), false);

  const ranked = rankAuthorizedSources([
    { id: 'blocked', label: 'VidFast', embedUrl: 'https://vidfast.vc/movie/tt123', sourceUrl: '', sourceHost: 'vidfast.vc', kind: 'iframe' },
    { id: 'allowed', label: 'CineLite', embedUrl: 'https://embed.cinelite.st/movie/tt123', sourceUrl: '', sourceHost: 'embed.cinelite.st', kind: 'iframe' },
  ]);
  assert.equal(ranked[0].server.id, 'allowed');
  assert.ok(ranked[1].blockedReason?.includes('iframe'));
});

test('V5 provider plug-in validator enforces HTTPS, SSRF safety, authorization, and uniqueness', () => {
  const valid = validateProviderPluginConfig({
    id: 'licensed_demo',
    name: 'Licensed Demo Stream',
    baseUrl: 'https://media.example.org',
    playbackKind: 'hls',
    formats: ['HLS', 'MP4'],
    authorizationStatus: 'public_open',
    authorizationNotes: 'Public domain licensed catalog API.',
    identityScheme: 'imdb',
  });
  assert.equal(valid.ok, true);

  const badSsrf = validateProviderPluginConfig({
    id: 'bad_ssrf',
    name: 'Bad SSRF',
    baseUrl: 'http://127.0.0.1:8080',
    playbackKind: 'hls',
    formats: ['HLS'],
    authorizationStatus: 'public_open',
    authorizationNotes: 'Invalid internal test URL.',
    identityScheme: 'slug',
  });
  assert.equal(badSsrf.ok, false);
  assert.equal(badSsrf.checks.httpsOnly, false);
  assert.equal(badSsrf.checks.ssrfSafe, false);

  const dup = validateProviderPluginConfig({
    id: 'hdplay4u',
    name: 'Duplicate',
    baseUrl: 'https://example.org',
    playbackKind: 'hls',
    formats: ['HLS'],
    authorizationStatus: 'public_open',
    authorizationNotes: 'Should fail duplicate id check.',
    identityScheme: 'imdb',
  });
  assert.equal(dup.ok, false);
  assert.equal(dup.checks.uniqueId, false);
});
