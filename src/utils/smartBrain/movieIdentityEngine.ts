import {
  extractYearFromText,
  isSameMovieIdentity,
  isStrictTitleMatch,
} from '../titleMatch.ts';
import type {
  CandidateIdentityInput,
  MovieIdentityInput,
  MovieIdentityReport,
} from './types.ts';

const TRAILER_PROMO_RE =
  /\b(official\s*trailer|teaser|trailer|first\s*look|motion\s*poster|promo|promotional|sneak\s*peek|glimpse|deleted\s*scenes?|making\s*of|behind\s*the\s*scenes|interview|review|reaction|box\s*office|lyric(?:al)?\s*video|full\s*song|video\s*song|jukebox|soundtrack|ost|bgm|short\s*film|climax\s*scene|fight\s*scene|comedy\s*scene|status\s*video|news\s*report)\b/i;

const LANG_ALIASES: Record<string, string[]> = {
  hi: ['hindi', 'hin', 'bollywood', 'urdu'],
  en: ['english', 'eng', 'hollywood'],
  ta: ['tamil', 'tam'],
  te: ['telugu', 'tel'],
  ml: ['malayalam', 'mal'],
  kn: ['kannada', 'kan'],
  bn: ['bengali', 'bangla', 'ben'],
  pa: ['punjabi', 'pun'],
  mr: ['marathi', 'mar'],
};

function normalizeLang(raw?: string): string {
  if (!raw) return '';
  const lower = raw.toLowerCase();
  for (const [code, aliases] of Object.entries(LANG_ALIASES)) {
    if (lower === code || aliases.some((a) => lower.includes(a))) {
      return code;
    }
  }
  return '';
}

function normalizeImdb(raw?: string): string {
  if (!raw) return '';
  return raw.trim().toLowerCase().match(/\b(tt\d{6,10})\b/)?.[1] ?? '';
}

export function verifyMovieIdentity(
  target: MovieIdentityInput,
  candidate: CandidateIdentityInput
): MovieIdentityReport {
  const reasons: string[] = [];
  const warnings: string[] = [];

  const targetIsPromo = TRAILER_PROMO_RE.test(target.title);
  const candidateIsPromo = TRAILER_PROMO_RE.test(candidate.title);
  const isTrailerOrPromo = candidateIsPromo && !targetIsPromo;

  if (isTrailerOrPromo) {
    return {
      verified: false,
      confidence: 0,
      isTrailerOrPromo: true,
      languageMatch: 'unknown',
      yearMatch: 'unknown',
      idMatch: 'none',
      reasons: ['Rejected trailer, promo, song, or review clip instead of full movie.'],
      warnings: [],
    };
  }

  // Duration guard: reject short promotional clips (< 20 minutes) for full-length movies
  const isFeatureMovie =
    !target.category || /movie|film|hindi|bollywood|hollywood|south/i.test(target.category);
  const isShortSeries = Boolean(target.category && /series|show|reel|short|live|sport/i.test(target.category));
  if (
    isFeatureMovie &&
    !isShortSeries &&
    typeof candidate.durationSec === 'number' &&
    candidate.durationSec > 0 &&
    candidate.durationSec < 1200
  ) {
    return {
      verified: false,
      confidence: 5,
      isTrailerOrPromo: true,
      languageMatch: 'unknown',
      yearMatch: 'unknown',
      idMatch: 'none',
      reasons: [`Rejected short clip (${Math.round(candidate.durationSec / 60)} min) for full-length movie.`],
      warnings: [],
    };
  }

  let score = 0;
  let idMatch: MovieIdentityReport['idMatch'] = 'none';
  const targetImdb = normalizeImdb(target.imdbId);
  const candImdb = normalizeImdb(candidate.imdbId);
  const targetTmdb = target.tmdbId ? String(target.tmdbId).trim() : '';
  const candTmdb = candidate.tmdbId ? String(candidate.tmdbId).trim() : '';

  if (targetImdb && candImdb) {
    if (targetImdb === candImdb) {
      idMatch = 'match';
      score += 60;
      reasons.push(`Exact IMDb ID match (${targetImdb}).`);
    } else {
      return {
        verified: false,
        confidence: 0,
        isTrailerOrPromo: false,
        languageMatch: 'unknown',
        yearMatch: 'unknown',
        idMatch: 'mismatch',
        reasons: [`IMDb mismatch (${candImdb} !== ${targetImdb}).`],
        warnings: [],
      };
    }
  } else if (targetTmdb && candTmdb) {
    if (targetTmdb === candTmdb) {
      idMatch = 'match';
      score += 55;
      reasons.push(`Exact TMDb ID match (${targetTmdb}).`);
    } else {
      return {
        verified: false,
        confidence: 0,
        isTrailerOrPromo: false,
        languageMatch: 'unknown',
        yearMatch: 'unknown',
        idMatch: 'mismatch',
        reasons: [`TMDb mismatch (${candTmdb} !== ${targetTmdb}).`],
        warnings: [],
      };
    }
  }

  const titleOk = isStrictTitleMatch(candidate.title, target.title);
  if (titleOk) {
    score += idMatch === 'match' ? 25 : 55;
    reasons.push('Title matches strictly with sequel guard.');
  } else if (idMatch !== 'match') {
    return {
      verified: false,
      confidence: 10,
      isTrailerOrPromo: false,
      languageMatch: 'unknown',
      yearMatch: 'unknown',
      idMatch,
      reasons: ['Title did not pass strict normalized matching.'],
      warnings: [],
    };
  } else {
    warnings.push('ID matched even though display title phrasing differed.');
  }

  const targetYr = Number(extractYearFromText(target.year) || extractYearFromText(target.title) || 0);
  const candYr = Number(extractYearFromText(candidate.year) || extractYearFromText(candidate.title) || 0);
  let yearMatch: MovieIdentityReport['yearMatch'] = 'unknown';
  if (targetYr > 0 && candYr > 0) {
    if (Math.abs(targetYr - candYr) <= 1) {
      yearMatch = 'match';
      score += 15;
      reasons.push(`Release year verified (${candYr}).`);
    } else {
      yearMatch = 'mismatch';
      if (idMatch !== 'match') {
        return {
          verified: false,
          confidence: 15,
          isTrailerOrPromo: false,
          languageMatch: 'unknown',
          yearMatch: 'mismatch',
          idMatch,
          reasons: [`Release year mismatch (${candYr} vs ${targetYr}).`],
          warnings: [],
        };
      }
      warnings.push(`Release year differs slightly (${candYr} vs ${targetYr}) but ID matched.`);
    }
  }

  const targetLang = normalizeLang(target.language || target.category);
  const candLang = normalizeLang(candidate.language || candidate.title);
  let languageMatch: MovieIdentityReport['languageMatch'] = 'unknown';
  if (targetLang && candLang) {
    if (targetLang === candLang) {
      languageMatch = 'match';
      score += 10;
      reasons.push(`Audio language matches (${targetLang.toUpperCase()}).`);
    } else {
      languageMatch = 'mismatch';
      score = Math.max(0, score - 15);
      warnings.push(`Candidate language (${candLang.toUpperCase()}) differs from preferred (${targetLang.toUpperCase()}).`);
    }
  }

  const sameIdentity = isSameMovieIdentity(candidate.title, target.title, {
    targetYear: target.year,
    candidateYear: candidate.year,
    targetImdbId: target.imdbId,
    candidateImdbId: candidate.imdbId,
    targetTmdbId: target.tmdbId,
    candidateTmdbId: candidate.tmdbId,
    maxYearDiff: 1,
  });

  const confidence = Math.min(100, Math.max(0, score));
  const verified = (idMatch === 'match' || sameIdentity) && confidence >= 55;

  return {
    verified,
    confidence,
    isTrailerOrPromo: false,
    languageMatch,
    yearMatch,
    idMatch,
    reasons,
    warnings,
  };
}

export function isTrailerOrPromoTitle(raw: string): boolean {
  return TRAILER_PROMO_RE.test(raw || '');
}
