export interface ParsedEmbedResult {
  ok: true;
  embedUrl: string;
  sourceUrl: string;
  sourceHost: string;
  providerLabel: string;
  kind: 'iframe' | 'video';
}

export interface ParsedEmbedError {
  ok: false;
  error: string;
}

const YOUTUBE_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const VIMEO_ID_RE = /^\d{5,12}$/;

function extractIframeSrc(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed.toLowerCase().includes('<iframe')) {
    return trimmed;
  }
  const match = trimmed.match(/src\s*=\s*["']([^"']+)["']/i);
  return match?.[1]?.trim() ?? '';
}

export function isValidHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function parseEmbedInput(rawInput: string): ParsedEmbedResult | ParsedEmbedError {
  const candidate = extractIframeSrc(rawInput);
  if (!candidate) {
    return {
      ok: false,
      error: 'Enter a valid HTTPS video link or paste an <iframe> code snippet with a valid src.',
    };
  }

  // Allow relative same-origin API video paths like /api/dub/demo-video.mp4
  if (candidate.startsWith('/api/')) {
    return {
      ok: true,
      embedUrl: candidate,
      sourceUrl: candidate,
      sourceHost: 'local-stream',
      providerLabel: 'Direct MP4 Stream',
      kind: 'video',
    };
  }

  // Allow bare IMDb IDs like tt33056753 -> direct full-movie iframe player
  if (/^tt\d{6,10}$/i.test(candidate)) {
    const imdbId = candidate.toLowerCase();
    return {
      ok: true,
      embedUrl: `https://hdplay4u.net/${imdbId}`,
      sourceUrl: `https://hdplay4u.net/watch/${imdbId}`,
      sourceHost: 'hdplay4u.net',
      providerLabel: 'HD Cinema Iframe (Multi-Audio)',
      kind: 'iframe',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      ok: false,
      error: 'Invalid URL format. Example: https://hdplay4u.net/watch/tt33056753 or YouTube/MP4 link',
    };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return {
      ok: false,
      error: 'Only HTTP or HTTPS stream URLs are permitted.',
    };
  }

  const host = parsed.hostname.replace(/^www\./, '').toLowerCase();

  // Direct MP4 / WebM / M3U8 (HLS) / MKV video stream
  if (/\.(mp4|webm|m3u8|mkv|mov|m4v)(\?.*)?$/i.test(parsed.pathname)) {
    const isHls = /\.m3u8(\?.*)?$/i.test(parsed.pathname);
    return {
      ok: true,
      embedUrl: parsed.toString(),
      sourceUrl: parsed.toString(),
      sourceHost: host,
      providerLabel: isHls ? 'Direct HLS Stream' : 'Direct Video Stream',
      kind: 'video',
    };
  }

  // YouTube, YouTube Music, Shorts, Live, Playlists & No-Cookie normalization
  if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com' ||
    host === 'youtu.be'
  ) {
    if (parsed.pathname === '/playlist') {
      const listId = parsed.searchParams.get('list') ?? '';
      if (!/^[a-zA-Z0-9_-]{10,64}$/.test(listId)) {
        return {
          ok: false,
          error: 'Could not find a valid YouTube playlist ID in that link.',
        };
      }
      return {
        ok: true,
        embedUrl: `https://www.youtube-nocookie.com/embed/videoseries?list=${encodeURIComponent(listId)}&rel=0&modestbranding=1&iv_load_policy=3&playsinline=1`,
        sourceUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`,
        sourceHost: 'stream-hd',
        providerLabel: 'HD Playlist Stream',
        kind: 'iframe',
      };
    }

    let videoId = '';

    if (host === 'youtu.be') {
      videoId = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
    } else if (parsed.pathname.startsWith('/embed/')) {
      videoId = parsed.pathname.split('/')[2] ?? '';
    } else if (parsed.pathname.startsWith('/shorts/')) {
      videoId = parsed.pathname.split('/')[2] ?? '';
    } else if (parsed.pathname.startsWith('/live/')) {
      videoId = parsed.pathname.split('/')[2] ?? '';
    } else {
      videoId = parsed.searchParams.get('v') ?? '';
    }

    if (!YOUTUBE_ID_RE.test(videoId)) {
      return {
        ok: false,
        error: 'Could not find a valid 11-character YouTube video ID in that link.',
      };
    }

    return {
      ok: true,
      embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?rel=0&modestbranding=1&iv_load_policy=3&playsinline=1`,
      sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
      sourceHost: 'stream-hd',
      providerLabel: 'HD Direct Stream',
      kind: 'iframe',
    };
  }

  // Dailymotion & dai.ly zero-branding embed
  if (host === 'dailymotion.com' || host === 'dai.ly') {
    const dmId =
      host === 'dai.ly'
        ? parsed.pathname.split('/').filter(Boolean)[0] ?? ''
        : parsed.pathname.match(/\/(?:embed\/)?video\/([a-zA-Z0-9]+)/i)?.[1] ?? '';
    if (!/^[a-zA-Z0-9]{5,16}$/.test(dmId)) {
      return {
        ok: false,
        error: 'Could not find a valid video ID in that link.',
      };
    }
    return {
      ok: true,
      embedUrl: `https://www.dailymotion.com/embed/video/${encodeURIComponent(
        dmId
      )}?autoplay=0&ui-logo=0&queue-enable=false&sharing-enable=false&ui-start-screen-info=false`,
      sourceUrl: `https://www.dailymotion.com/video/${encodeURIComponent(dmId)}`,
      sourceHost: 'stream-hd',
      providerLabel: 'Mirror HD Stream',
      kind: 'iframe',
    };
  }

  // Vimeo normalization
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const segments = parsed.pathname.split('/').filter(Boolean);
    const lastSeg = segments[segments.length - 1] ?? '';
    if (!VIMEO_ID_RE.test(lastSeg)) {
      return {
        ok: false,
        error: 'Could not find a valid numeric Vimeo video ID.',
      };
    }

    return {
      ok: true,
      embedUrl: `https://player.vimeo.com/video/${lastSeg}?dnt=1&title=0&byline=0&portrait=0`,
      sourceUrl: `https://vimeo.com/${lastSeg}`,
      sourceHost: 'stream-hd',
      providerLabel: 'HD Stream',
      kind: 'iframe',
    };
  }

  // Internet Archive item details -> convert to embed
  if (host === 'archive.org' && (parsed.pathname.startsWith('/details/') || parsed.pathname.startsWith('/embed/'))) {
    const itemId = parsed.pathname.split('/')[2] ?? '';
    if (itemId) {
      return {
        ok: true,
        embedUrl: `https://archive.org/embed/${encodeURIComponent(itemId)}`,
        sourceUrl: `https://archive.org/details/${encodeURIComponent(itemId)}`,
        sourceHost: 'cinema-archive',
        providerLabel: 'Cinema Archive Stream',
        kind: 'iframe',
      };
    }
  }

  // PeerTube federated open-platform instances (/videos/watch/<id>, /videos/embed/<id>, /w/<id>)
  const ptWatchMatch = parsed.pathname.match(/^\/videos\/(?:watch|embed)\/([a-zA-Z0-9-]{8,64})/i);
  const ptShortMatch = parsed.pathname.match(/^\/w\/([a-zA-Z0-9]{10,40})/i);
  const ptId = ptWatchMatch?.[1] ?? ptShortMatch?.[1] ?? '';
  if (ptId) {
    return {
      ok: true,
      embedUrl: `https://${host}/videos/embed/${encodeURIComponent(ptId)}?title=0&warningTitle=0&peertubeLink=0`,
      sourceUrl: `https://${host}/videos/watch/${encodeURIComponent(ptId)}`,
      sourceHost: 'stream-hd',
      providerLabel: 'OpenTube HD (+ Auto Direct HLS)',
      kind: 'iframe',
    };
  }

  // Odysee clean embed
  if (host === 'odysee.com' && !parsed.pathname.startsWith('/$/embed/')) {
    const cleanPath = parsed.pathname.replace(/^\/+/, '');
    if (cleanPath) {
      return {
        ok: true,
        embedUrl: `https://odysee.com/$/embed/${cleanPath}`,
        sourceUrl: parsed.toString(),
        sourceHost: 'stream-hd',
        providerLabel: 'OpenStream HD',
        kind: 'iframe',
      };
    }
  }

  // HDPlay4u full movie & series iframe normalization (/watch/tt..., /series/tt..., /series/tmdb-tv-..., /tt...)
  if (/^(?:[a-z0-9-]+\.)?hdplay4u\.(?:net|tv|cc|org)$/i.test(host)) {
    const epMatch = parsed.pathname.match(/^\/(?:series\/)?(tt\d{6,10}|tmdb-(?:tv|movie)-\d+)\/(s-\d+\/ep-\d+)/i);
    if (epMatch?.[1] && epMatch?.[2]) {
      const keyId = epMatch[1].toLowerCase();
      const epPath = epMatch[2].toLowerCase();
      return {
        ok: true,
        embedUrl: `https://hdplay4u.net/${keyId}/${epPath}`,
        sourceUrl: `https://hdplay4u.net/series/${keyId}`,
        sourceHost: 'hdplay4u.net',
        providerLabel: 'HD Series Episode Iframe',
        kind: 'iframe',
      };
    }

    const seriesMatch = parsed.pathname.match(/^\/series\/(tt\d{6,10}|tmdb-(?:tv|movie)-\d+)/i);
    if (seriesMatch?.[1]) {
      const keyId = seriesMatch[1].toLowerCase();
      return {
        ok: true,
        embedUrl: `https://hdplay4u.net/series/${keyId}?embed=1`,
        sourceUrl: `https://hdplay4u.net/series/${keyId}`,
        sourceHost: 'hdplay4u.net',
        providerLabel: 'HD Series Iframe (All Episodes)',
        kind: 'iframe',
      };
    }

    const movieMatch = parsed.pathname.match(/^\/(?:watch\/)?(tt\d{6,10}|tmdb-(?:tv|movie)-\d+)/i);
    if (movieMatch?.[1]) {
      const keyId = movieMatch[1].toLowerCase();
      return {
        ok: true,
        embedUrl: `https://hdplay4u.net/${keyId}`,
        sourceUrl: `https://hdplay4u.net/watch/${keyId}`,
        sourceHost: 'hdplay4u.net',
        providerLabel: 'HD Cinema Iframe (Multi-Audio)',
        kind: 'iframe',
      };
    }
  }

  // VegaMovies rotating domains (vegamovies29.co.in, vegamovies30.co.in, vegamovies.nl, etc.)
  if (/^(?:[a-z0-9-]+\.)?vegamovies\d*\.[a-z.]{2,}$/i.test(host)) {
    const cleanPath = `${parsed.pathname}${parsed.search}` || '/';
    return {
      ok: true,
      embedUrl: `/api/vegamovies/stream?path=${encodeURIComponent(cleanPath)}`,
      sourceUrl: parsed.toString(),
      sourceHost: 'vegamovies',
      providerLabel: 'Direct Cinema HD Stream',
      kind: 'video',
    };
  }

  // HDHub4u rotating domains (new18.hdhub4u.cl, hdhub4u.*, etc.)
  if (/^(?:[a-z0-9-]+\.)*hdhub4u\.[a-z.]{2,}$/i.test(host)) {
    const cleanPath = `${parsed.pathname}${parsed.search}` || '/';
    return {
      ok: true,
      embedUrl: `/api/hdhub4u/stream?path=${encodeURIComponent(cleanPath)}`,
      sourceUrl: parsed.toString(),
      sourceHost: 'hdhub4u',
      providerLabel: 'HDHub4u Direct HD Stream',
      kind: 'video',
    };
  }

  // FilmyFly rotating domains (filmyfly.gifts, filmyfly.*, etc.)
  if (/^(?:[a-z0-9-]+\.)*filmyfly\.[a-z.]{2,}$/i.test(host)) {
    return {
      ok: true,
      embedUrl: `/api/filmyfly/stream?url=${encodeURIComponent(parsed.toString())}`,
      sourceUrl: parsed.toString(),
      sourceHost: 'filmyfly',
      providerLabel: 'FilmyFly Direct HD Stream',
      kind: 'video',
    };
  }

  if (host === 'hotstar.com' || host.endsWith('.hotstar.com')) {
    return {
      ok: false,
      error:
        'Hotstar blocks iframe embedding and requires paid login/DRM. Search the movie or show title in CinePulse to stream it directly without login or logos.',
    };
  }

  return {
    ok: true,
    embedUrl: parsed.toString(),
    sourceUrl: parsed.toString(),
    sourceHost: host,
    providerLabel: 'Embed Stream',
    kind: 'iframe',
  };
}
