const TITLE_NOISE_RE =
  /\b(full\s+movie|full\s+series|web\s+series|tv\s+show|netflix\s+series|hindi\s+dub(?:bed)?|dubbed\s+in\s+hindi|in\s+hindi|dual\s+audio|multi\s+audio|hindi\s+audio|english\s+audio|clean\s+audio|ddp?\s*\d(?:\.\d)?|eac3|ac3|atmos|dts|hindi|english|telugu|tamil|malayalam|kannada|punjabi|bhojpuri|urdu|south\s+indian|south\s+movie|bollywood|hollywood|jio\s*hotstar|jio\s*cinema|jiocinema|jiohotstar|jio|hotstar|disney\+?|netflix|amazon\s*prime|prime\s*video|prime|zee5|sony\s*liv|sonyliv|mx\s*player|altbalaji|ullu|hoichoi|voot|aha|ott|series|season\s*\d+|seasons?\s*\d+|all\s+episodes?|complete\s+season|episode\s*\d+|ep\s*\d+|s\d{1,2}\s*e\d{1,2}|s\d{1,2}|official|trailer|teaser|hdrip|hqhdtc|hdtc|hdts|hdcam|camrip|cam|tsrip|ts|ds4k|uncut|unrated|org|original|clean|hq|audio|dual|multi|line|web-?dl|webrip|bluray|brrip|dvdrip|pre-?dvd|esub|esubs|msub|msubs|hc-?esub|hevc|x264|x265|av1|vp9|10bit|8bit|aac|ddp|2160p|4k|uhd|1080p|720p|480p|360p|240p|hd|watch\s+online|free|download|new\s+movie|latest|19\d\d|20[0-3]\d)\b/gi;

const SMALL_STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'of',
  'in',
  'on',
  'to',
  'and',
  'or',
  'for',
  'by',
  'with',
  'from',
  'at',
  'as',
  'is',
  'ek',
  'ki',
  'ka',
  'ke',
  'se',
  'mein',
  'me',
  'ko',
]);

const ROMAN_NUMERALS: Record<string, string> = {
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6',
  vii: '7',
  viii: '8',
};

/**
 * Produces a clean search query string stripped of OTT tags, season/episode labels,
 * release years, quality tags, and audio tags so cross-source lookups hit exact matches.
 */
export function normalizeMovieSearchTitle(raw: string): string {
  if (!raw) return '';
  let s = raw;
  s = s.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ');
  const pipeParts = s.split(/\s*[|•·]\s*/);
  if (pipeParts[0] && pipeParts[0].trim().length >= 3) {
    s = pipeParts[0];
  }
  s = s.replace(/\s+[—–-]\s+(?:ep(?:isode)?\s*\d+|s\d+|season\s*\d+|full\s+movie|hindi).*$/i, '');
  s = s.replace(TITLE_NOISE_RE, ' ');
  s = s.replace(/[^a-zA-Z0-9\s':&]/g, ' ').replace(/\s+/g, ' ').trim();
  return s || raw.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
}

function cleanNormalizedTitle(raw: string): string {
  if (!raw) return '';
  let s = raw.toLowerCase();
  s = s.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ');
  const pipeParts = s.split(/\s*[|•·]\s*/);
  if (pipeParts[0] && pipeParts[0].trim().length >= 3) {
    s = pipeParts[0];
  }
  s = s.replace(TITLE_NOISE_RE, ' ');
  s = s.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  return s;
}

function extractTitleTokens(raw: string): { tokens: string[]; numbers: string[]; normalized: string } {
  const normalized = cleanNormalizedTitle(raw);
  const rawTokens = normalized.split(' ').filter(Boolean);
  const tokens: string[] = [];
  const numbers: string[] = [];
  for (const tok of rawTokens) {
    if (/^\d+$/.test(tok)) {
      // Ignore standalone 4-digit years if any remain
      if (tok.length <= 2) {
        numbers.push(tok);
        tokens.push(tok);
      }
      continue;
    }
    if (ROMAN_NUMERALS[tok]) {
      numbers.push(ROMAN_NUMERALS[tok]);
      tokens.push(ROMAN_NUMERALS[tok]);
      continue;
    }
    if (tok.length >= 2 && !SMALL_STOP_WORDS.has(tok)) {
      tokens.push(tok);
    }
  }
  return { tokens, numbers, normalized };
}

const CLIP_OR_NEWS_RE =
  /\b(official\s*trailer|movie\s*trailer|trailer\s*review|concept\s*trailer|fan\s*made|\btrailer\b|\bteaser\b|first\s*look|motion\s*poster|glimpse|promotional|\bpromo\b|dialogue\s*promo|sneak\s*peek|deleted\s*scenes?|movie\s*review|public\s*review|critic\s*review|review|reaction|news\s*report|breaking\s*news|press\s*meet|audio\s*launch|success\s*meet|trailer\s*launch|interview|podcast|explainer|ending\s*explained|box\s*office|making\s*of|behind\s*the\s*scenes|\bbts\b|short\s*film|whatsapp\s*status|status\s*video|lyric(?:al)?\s*video|full\s*song|video\s*song|jukebox|soundtrack|\bost\b|title\s*track|theme\s*song|full\s*album|bgm|shemaroo|climax\s*scene|fight\s*scene|comedy\s*scene|best\s*scene|dialogue\s*scene|movie\s*scene|mashup|tribute|gameplay|walkthrough|playthrough|longplay|let'?s\s*play|speedrun|boss\s*fight|all\s*cutscenes|full\s*game|game\s*movie|ps4|ps5|xbox|nintendo\s*switch|pc\s*game(?:play)?|mobile\s*game(?:play)?|roblox|bgmi|pubg|free\s*fire|fortnite|valorant|gta\s*(?:5|v|vi|6|online|rp)|minecraft\s*(?:gameplay|mod|smp)|cod\s*mobile|esports|gaming|emulator)\b/i;

export interface MovieIdentityOptions {
  targetYear?: string | number;
  candidateYear?: string | number;
  targetImdbId?: string;
  candidateImdbId?: string;
  targetTmdbId?: string | number;
  candidateTmdbId?: string | number;
  minDurationSec?: number;
  candidateDurationSec?: number;
  maxYearDiff?: number;
}

function parseReleaseYear(raw: string | number | undefined): number {
  if (typeof raw === 'number') {
    return raw >= 1900 && raw <= 2035 ? Math.trunc(raw) : 0;
  }
  if (!raw) return 0;
  const match = String(raw).match(/\b(19\d{2}|20\d{2})\b/);
  if (!match) return 0;
  const parsed = Number(match[1]);
  return parsed >= 1900 && parsed <= 2035 ? parsed : 0;
}

function normalizeImdbId(raw: string | undefined): string {
  if (!raw) return '';
  const match = raw.trim().toLowerCase().match(/\b(tt\d{6,10})\b/);
  return match?.[1] ?? '';
}

/**
 * Strict title integrity check to prevent a wrong movie / trailer / news clip mirror
 * from ever being attached to or played inside another movie.
 */
export function isStrictTitleMatch(candidateTitle: string | undefined, targetTitle: string | undefined): boolean {
  if (!candidateTitle || !targetTitle) return false;
  if (CLIP_OR_NEWS_RE.test(candidateTitle) && !CLIP_OR_NEWS_RE.test(targetTitle)) {
    return false;
  }
  const cand = extractTitleTokens(candidateTitle);
  const targ = extractTitleTokens(targetTitle);

  if (targ.tokens.length === 0 || cand.tokens.length === 0) return false;

  // Sequel/part numbers must match when either specifies a sequel number (e.g. "Pushpa" != "Pushpa 2")
  if (targ.numbers.length > 0) {
    for (const num of targ.numbers) {
      if (!cand.numbers.includes(num)) return false;
    }
  } else if (cand.numbers.length > 0 && targ.tokens.length <= 3) {
    return false;
  }

  // Exact normalized containment when target is meaningful
  if (targ.normalized.length >= 4 && cand.normalized === targ.normalized) {
    return true;
  }

  if (targ.tokens.length === 1) {
    const key = targ.tokens[0];
    if (key.length < 3) return false;
    if (!cand.tokens.includes(key)) return false;
    // Reject unrelated longer titles that merely mention one common word
    return cand.tokens.length <= 3;
  }

  const candSet = new Set(cand.tokens);
  const hits = targ.tokens.filter((t) => candSet.has(t)).length;
  const targetCoverage = hits / targ.tokens.length;
  const candidateCoverage = hits / cand.tokens.length;

  if (targ.tokens.length === 2) {
    return hits === 2 && candidateCoverage >= 0.5;
  }

  return targetCoverage >= 0.75 && candidateCoverage >= 0.45 && hits >= 2;
}

/**
 * Full movie identity verification: IMDb/TMDb ID equality first, then release year check,
 * optional minimum duration guard (blocks trailers/promos masquerading as full movies),
 * and strict normalized title matching.
 */
export function isSameMovieIdentity(
  candidateTitle: string | undefined,
  targetTitle: string | undefined,
  options?: MovieIdentityOptions
): boolean {
  const targetImdb = normalizeImdbId(options?.targetImdbId);
  const candidateImdb = normalizeImdbId(options?.candidateImdbId);
  if (targetImdb && candidateImdb) {
    return targetImdb === candidateImdb;
  }

  const targetTmdb = options?.targetTmdbId ? String(options.targetTmdbId).trim() : '';
  const candidateTmdb = options?.candidateTmdbId ? String(options.candidateTmdbId).trim() : '';
  if (targetTmdb && candidateTmdb && targetTmdb !== candidateTmdb) {
    return false;
  }

  if (
    typeof options?.minDurationSec === 'number' &&
    typeof options?.candidateDurationSec === 'number' &&
    options.candidateDurationSec > 0 &&
    options.candidateDurationSec < options.minDurationSec
  ) {
    return false;
  }

  if (!isStrictTitleMatch(candidateTitle, targetTitle)) {
    return false;
  }

  const targetYear =
    parseReleaseYear(options?.targetYear) || parseReleaseYear(targetTitle);
  const candidateYear =
    parseReleaseYear(options?.candidateYear) || parseReleaseYear(candidateTitle);
  const maxDiff = options?.maxYearDiff ?? 1;
  if (targetYear > 0 && candidateYear > 0 && Math.abs(targetYear - candidateYear) > maxDiff) {
    return false;
  }

  return true;
}

export function extractYearFromText(raw: string | number | undefined): string {
  const yr = parseReleaseYear(raw);
  return yr > 0 ? String(yr) : '';
}
