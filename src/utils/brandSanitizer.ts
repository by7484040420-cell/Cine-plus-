const THIRD_PARTY_CHANNEL_TAIL_RE =
  /\s*[|•·\-–—]\s*(goldmines[^|]*|t-series[^|]*|saregama[^|]*|tips\s*official[^|]*|zee\s*music[^|]*|aaj\s*tak[^|]*|abp\s*news[^|]*|ndtv[^|]*|india\s*tv[^|]*|news18[^|]*|republic[^|]*|zee\s*news[^|]*|wion[^|]*|cnn[^|]*|bbc[^|]*|sony\s*liv[^|]*|sony\s*tv[^|]*|sony\s*sab[^|]*|set\s*india[^|]*|colors\s*tv[^|]*|dangal\s*tv[^|]*|star\s*plus[^|]*|zee\s*tv[^|]*|star\s*sports[^|]*|jio\s*hotstar[^|]*|jio\s*cinema[^|]*|hotstar[^|]*|disney\+?\s*hotstar[^|]*|netflix[^|]*|fancode[^|]*|adwise[^|]*|eagle[^|]*|aadishakti[^|]*|shemaroo[^|]*|wave\s*music[^|]*|bhojpuri\s*hits[^|]*|youtube[^|]*|dailymotion[^|]*|archive\.org[^|]*)$/i;

const INLINE_BRAND_NOISE_RE =
  /\b(goldmines|t-series|aadishakti\s*films?|aaj\s*tak\s*live?|abp\s*news|ndtv\s*profit|ndtv\s*india|india\s*tv|zee\s*news|news18|republic\s*bharat|colors\s*tv|sony\s*tv|set\s*india|sony\s*sab|dangal\s*tv|sony\s*liv|jio\s*hotstar|hotstar|disney\+?\s*hotstar|youtube|dailymotion|archive\.org)\b/gi;

export function sanitizeDisplayTitle(rawTitle: string): string {
  if (!rawTitle) return 'Untitled Stream';
  let cleaned = rawTitle
    .replace(/#[\p{L}\p{N}_-]+/gu, ' ')
    .replace(/@[\p{L}\p{N}._-]+/gu, ' ')
    .replace(/\b(official\s*youtube\s*channel|subscribe\s*now)\b/gi, ' ')
    .replace(/\[\s*(?:hindi|english|dual|multi|clean|hq|org|audio|\s|\/|-|&|\(|\))+\s*\]/gi, ' ')
    .replace(/\*?\b(1080p|720p|480p|360p|2160p|4k)\s*(cam|hdcam|tsrip|hdts|hdtc|hqhdtc|web-?dl|webrip|bluray)?\b/gi, ' ')
    .replace(/\b(?:ddp?|eac3|ac3|aac|dts|atmos)\s*\d(?:\.\d)?(?:\s*(?:audio|ch))?\b/gi, ' ')
    .replace(/\b(hindi\s*clean\s*dual\s*audio(\s*hq)?|english\s*clean\s*audio|hindi\s*audio\s*(tsrip|hdts|hdtc|cam|hdcam)?|dual\s*audio(\s*hq)?|multi\s*audio(\s*hq)?|clean\s*audio|hqhdtc|hdtc|hdts|tsrip|hdcam|camrip|ds4k|hindi\s*\(clean\))\b/gi, ' ')
    .replace(/\b(web-?dl|webrip|hdrip|bluray|brrip|dvdrip|pre-?dvd|hevc|x264|x265|10bit|esubs?|msubs?)\b/gi, ' ')
    .replace(/\[[\s/&\-–]*\]|\(\s*\)/g, ' ')
    .replace(/&\s*\[\s*\/\s*-\s*\]/g, ' ')
    .replace(THIRD_PARTY_CHANNEL_TAIL_RE, '')
    .replace(THIRD_PARTY_CHANNEL_TAIL_RE, '')
    .replace(INLINE_BRAND_NOISE_RE, '')
    .replace(/\s*[|•·\-–—&*]+\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (cleaned.length < 3) {
    cleaned = rawTitle.replace(/#[\p{L}\p{N}_-]+/gu, ' ').replace(/\s{2,}/g, ' ').trim();
  }
  return cleaned || 'OpenFrame Stream';
}

export function getCleanServerLabel(label: string | undefined, idx: number, kind: 'iframe' | 'video'): string {
  if (kind === 'video') {
    return `Fast Direct ${idx + 1}`;
  }
  if (!label) return `Mirror ${idx + 1} · HD`;
  const lower = label.toLowerCase();
  if (lower.includes('live')) return `Live Feed ${idx + 1} · HD`;
  if (lower.includes('4k')) return `Mirror ${idx + 1} · 4K`;
  if (lower.includes('full film') || lower.includes('movie')) return `Mirror ${idx + 1} · Cinema`;
  return `Mirror ${idx + 1} · HD`;
}

export function isLiveStreamItem(duration: string, category: string): boolean {
  if (/live/i.test(duration)) return true;
  return category === 'Live Cricket' || category === 'Live News';
}

const NON_HINDI_JUNK_TITLE_RE =
  /(indy\s*300|indianapolis|taste\s*test|nyheter|march\s*madness|ddlc|playthrough|persona3r|sokol\s*movement|l['’]?atalante|dawson\s*city|voyage\s*to\s*the\s*planet|broadway\s*melody|lokala|test%20title|feiti[cç]o|destroys\s*family|steal\s*this\s*film|capitalism\s*is\s*the\s*crisis|capcut|template|tiktok|whatsapp\s*status|ringtone|tomris\s*hatun|largest\s*underground\s*business|bodycam|dance\s*workout|bellydance|layover\s*tour|desert\s*safari|musicals\s*vol|random\s*collection|meeting\s*recording|convert\s*vhs|speech\s*by|islam(?:ic)?\s*reminder|darood|fatawy|mylf|brazzers|br-4zz|milf|fuck|boob|wetlook|s3xual|porn|xxx|erotic|nsfw|fetish|hotx|aagmaals|hot\s*sort\s*film|hot\s*short\s*film|swapping|drawn\s*together)/i;

const GAMING_VIDEO_RE =
  /\b(gameplay|walkthrough|playthrough|longplay|let'?s\s*play|speedrun|boss\s*fight|all\s*cutscenes|full\s*game|game\s*movie|gaming\s*(?:channel|live|stream|montage|highlights)|ps[345]\s*(?:pro|slim|gameplay|edition)|xbox\s*(?:one|series|360|gameplay)|nintendo\s*switch|pc\s*game(?:play)?|mobile\s*game(?:play)?|roblox|bgmi|pubg\s*(?:mobile|gameplay|live|montage)|free\s*fire|fortnite|valorant|gta\s*(?:5|v|vi|6|online|roleplay|rp)|minecraft\s*(?:gameplay|mod|survival|smp)?|survivalcraft|cod\s*mobile|call\s*of\s*duty\s*(?:gameplay|warzone|campaign)|fifa\s*\d+|esports|emulator\s*test|x-plane)\b/i;

const NON_MOVIE_CLIP_RE =
  /\b(official\s*trailer|movie\s*trailer|teaser\s*trailer|concept\s*trailer|fan\s*made\s*trailer|trailer\s*launch|\btrailer\b|\bteaser\b|first\s*look|motion\s*poster|glimpse|promotional|promo\s*video|\bpromo\b|movie\s*review|public\s*review|critic\s*review|trailer\s*reaction|reaction\s*video|news\s*report|breaking\s*news|press\s*meet|audio\s*launch|success\s*meet|making\s*of|behind\s*the\s*scenes|\bbts\b|interview|podcast|explainer|ending\s*explained|box\s*office\s*collection|short\s*film|audiobook|unboxing|deleted\s*scenes?|sneak\s*peek|dialogue\s*promo|whatsapp\s*status|status\s*video|music\s*videos?|lyric(?:al)?\s*video|full\s*song|video\s*song|jukebox|soundtrack|\bost\b|studio[\s-]*dub[\s-]*ost|title\s*track|theme\s*song|audio\s*jukebox|full\s*album|bgm|climax\s*scene|fight\s*scene|comedy\s*scene|best\s*scene|dialogue\s*scene|movie\s*scene|directo\s*-\s*clip)\b/i;

export function isNonMovieTrailerOrNewsTitle(text: string | undefined): boolean {
  if (!text) return false;
  return NON_MOVIE_CLIP_RE.test(text) || GAMING_VIDEO_RE.test(text) || NON_HINDI_JUNK_TITLE_RE.test(text);
}

const EXPLICIT_HINDI_AUDIO_RE =
  /\b(hindi|hind[iy]|hin-?eng|hi-?en|hinglish|hindi\s*(?:audio|line|clean|dub|dubbed|voice)|dual\s*audio\s*hindi|bollywood|hindustani|bhojpuri|south\s*hindi|hin\s*\+|hin\s*[-–/&])\b|हिन्दी|हिंदी/i;

const HINDI_INDICATOR_RE =
  /\b(hindi|hind[iy]|hin-?eng|hi-?en|hinglish|hindi\s*(?:audio|line|clean|dub|dubbed|voice)|dual\s*audio\s*hindi|bollywood|hindustani|bhojpuri|south\s*hindi|salman\s*khan|shah\s*rukh|shahrukh|akshay\s*kumar|ajay\s*devgn|amitabh|hrithik|ranbir|govinda|mithun|sunny\s*deol|sanjay\s*dutt|khesari|pawan\s*singh|nirahua|sholay|lagaan|hera\s*pheri|singham|jawan|pathaan|animal|kapil\s*sharma|bigg?\s*boss|cid|taarak|tarak)\b|हिन्दी|हिंदी/i;

const HARD_NON_HINDI_ONLY_RE =
  /\b(english\s*only|only\s*english|raw\s*english|no\s*hindi|without\s*hindi|not\s*in\s*hindi|chinese\s*only|only\s*chinese|mandarin\s*only|cantonese\s*only|korean\s*only|only\s*korean|japanese\s*only|only\s*japanese|spanish\s*only|french\s*only|russian\s*only|thai\s*only|tamil\s*only|only\s*tamil|telugu\s*only|only\s*telugu|malayalam\s*only|kannada\s*only|bengali\s*only|marathi\s*only|punjabi\s*only|gujarati\s*only|undubbed|un-?dubbed|eng\s*sub\s*only|subbed\s*only|english\s*audio|eng\s*audio|telugu\s*audio|tamil\s*audio|malayalam\s*audio|kannada\s*audio|bengali\s*audio|marathi\s*audio|punjabi\s*audio|original\s*english|sobsomoy\s*audio)\b/i;

const NON_HINDI_LANGUAGE_RE =
  /\b(chinese|mandarin|cantonese|hong\s*kong\s*dub|korean|japanese|thai\s*(?:audio|dub|movie)|vietnamese|russian|french\s*(?:audio|dub)|spanish\s*(?:audio|dub)|portuguese|german\s*(?:audio|dub)|italian\s*(?:audio|dub)|turkish|arabic\s*(?:audio|dub)|persian|indonesian|filipino|tagalog|english\s*audio|eng\s*audio|eng\s*sub|eng-?dub|raw\s*cam|chi\s*audio|jpn\s*audio|kor\s*audio|original\s*audio|sub\s*eng|telugu|tamil|malayalam|kannada|bengali|marathi|punjabi|gujarati|odia|assamese|tollywood|kollywood|sandalwood|mollywood)\b/i;

const NON_HINDI_TITLE_WORD_RE =
  /\b(english|telugu|tamil|malayalam|kannada|bengali|marathi|punjabi|gujarati|odia|assamese|tollywood|kollywood|sandalwood|mollywood|korean|japanese|chinese|mandarin|cantonese|spanish|french|german|italian|russian|turkish|arabic|thai|vietnamese|indonesian|filipino|tagalog)\b/i;

const CJK_SCRIPT_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;

const NON_MOVIE_SERIES_OR_SHOW_RE =
  /\b(season\s*\d+|s\d{1,2}\s*e\d{1,2}|s\d{1,2}e\d{1,2}|full\s*series|all\s*episodes?|episode\s*\d+|ep\s*[-–]?\s*\d+|web\s*series|bigg?\s*boss|kapil\s*sharma|koffee\s*with|panchayat|reality\s*show|tv\s*show|serial|jukebox|music\s*video|lyrical|full\s*album|highlights|sex\s+and\s+games)\b/i;

export function isHindiSafeServer(srv: { label?: string; embedUrl?: string; sourceUrl?: string }): boolean {
  const hay = `${srv.label ?? ''} ${srv.embedUrl ?? ''} ${srv.sourceUrl ?? ''}`;
  const hasExplicitHi = EXPLICIT_HINDI_AUDIO_RE.test(hay);
  if (HARD_NON_HINDI_ONLY_RE.test(hay) && !hasExplicitHi) return false;
  if (CJK_SCRIPT_RE.test(hay) && !hasExplicitHi) return false;
  if (NON_HINDI_LANGUAGE_RE.test(hay) && !hasExplicitHi) return false;
  return true;
}

export function hasExplicitHindiTag(text: string | undefined): boolean {
  if (!text) return false;
  return EXPLICIT_HINDI_AUDIO_RE.test(text);
}

export function isExplicitlyNonHindi(item: {
  title?: string;
  description?: string;
  channel?: string;
}): boolean {
  const title = item.title ?? '';
  const hay = `${title} ${item.description ?? ''} ${item.channel ?? ''}`;
  if (NON_HINDI_JUNK_TITLE_RE.test(title) || GAMING_VIDEO_RE.test(`${title} ${item.channel ?? ''}`)) {
    return true;
  }
  const hasHindi = EXPLICIT_HINDI_AUDIO_RE.test(hay);
  if (HARD_NON_HINDI_ONLY_RE.test(hay) && !hasHindi) return true;
  if (/\b(?:english\s*only|only\s*english|no\s*hindi|without\s*hindi|not\s*in\s*hindi|telugu\s*only|tamil\s*only|bengali\s*only|marathi\s*only|punjabi\s*only|undubbed|un-?dubbed|sobsomoy\s*audio)\b/i.test(hay)) {
    return true;
  }
  if (CJK_SCRIPT_RE.test(title) && !hasHindi) return true;
  if (NON_HINDI_TITLE_WORD_RE.test(title) && !hasHindi) return true;
  if (NON_HINDI_LANGUAGE_RE.test(hay) && !hasHindi) return true;
  return false;
}

export function isHindiCinemaVideo(item: {
  id: string;
  title?: string;
  category?: string;
  description?: string;
  channel?: string;
  servers?: Array<{ label?: string; embedUrl?: string }>;
  isCustom?: boolean;
}): boolean {
  const title = item.title ?? '';
  if (GAMING_VIDEO_RE.test(`${title} ${item.channel ?? ''}`)) {
    return false;
  }
  const cat = item.category ?? '';
  if (
    cat === 'Live Cricket' ||
    cat === 'Live News' ||
    cat === 'Cricket News' ||
    cat === 'TV Shows' ||
    cat === 'Hindi Songs' ||
    cat === 'Bhojpuri Songs' ||
    cat === 'Study & Live' ||
    cat === 'World Live TV'
  ) {
    return true;
  }

  if (NON_HINDI_JUNK_TITLE_RE.test(title) || NON_MOVIE_CLIP_RE.test(title)) {
    return false;
  }

  if (item.isCustom || item.id.startsWith('custom-')) {
    return true;
  }

  const serverLabels = Array.isArray(item.servers) ? item.servers.map((s) => s?.label || '').join(' ') : '';
  const hasHdPlayDirectServer =
    Array.isArray(item.servers) &&
    item.servers.some((s) => typeof s?.embedUrl === 'string' && /\/api\/stream\/hdplay\//i.test(s.embedUrl));
  const hay = `${title} ${item.description ?? ''} ${item.channel ?? ''}`;
  const hasExplicitHindi = EXPLICIT_HINDI_AUDIO_RE.test(hay) || /\b(?:HI|HIN)\b/.test(serverLabels);
  const hasHindi = hasExplicitHindi || HINDI_INDICATOR_RE.test(hay);

  // Hard reject explicitly non-Hindi-only / English-only / Regional-only releases
  if (/\b(?:english\s*only|only\s*english|no\s*hindi|without\s*hindi|not\s*in\s*hindi|telugu\s*only|tamil\s*only|malayalam\s*only|kannada\s*only|bengali\s*only|marathi\s*only|punjabi\s*only|undubbed|un-?dubbed|eng\s*sub\s*only|subbed\s*only|sobsomoy\s*audio)\b/i.test(hay)) {
    return false;
  }
  if (HARD_NON_HINDI_ONLY_RE.test(title) && !hasExplicitHindi) {
    return false;
  }
  if (NON_HINDI_TITLE_WORD_RE.test(title) && !hasExplicitHindi) {
    return false;
  }
  if (CJK_SCRIPT_RE.test(title) && !hasExplicitHindi) {
    return false;
  }
  if (NON_HINDI_LANGUAGE_RE.test(hay) && !hasExplicitHindi) {
    return false;
  }

  // Strictly require Hindi evidence (explicit Hindi tag/indicator or Hindi-locked stream server)
  if (item.id.startsWith('hp4u-')) {
    return hasExplicitHindi || hasHindi || hasHdPlayDirectServer;
  }

  if (
    item.id.startsWith('vega-') ||
    item.id.startsWith('ff-') ||
    item.id.startsWith('hdhub-') ||
    item.id.startsWith('tp-') ||
    item.id.startsWith('auto-')
  ) {
    return hasExplicitHindi || hasHindi;
  }

  if (item.id.startsWith('ia-') || item.id.startsWith('pt-') || item.id.startsWith('dm-') || item.id.startsWith('rf-') || item.id.startsWith('n27-')) {
    return hasExplicitHindi || hasHindi;
  }

  if (cat === 'Hindi Dub') {
    return hasExplicitHindi || hasHindi;
  }

  return hasExplicitHindi || hasHindi;
}

export function isStrictNewTrendingMovie(item: {
  id: string;
  title?: string;
  year?: string;
  category?: string;
  duration?: string;
  description?: string;
  channel?: string;
  isCustom?: boolean;
}): boolean {
  if (!item || !item.id || !item.title) return false;
  const cat = (item.category ?? '').trim();
  if (
    cat === 'Series' ||
    cat === 'TV Shows' ||
    cat === 'Live Cricket' ||
    cat === 'Live News' ||
    cat === 'Cricket News' ||
    cat === 'Hindi Songs' ||
    cat === 'Bhojpuri Songs' ||
    cat === 'Study & Live' ||
    cat === 'World Live TV' ||
    cat === 'Classic' ||
    cat === 'Documentary'
  ) {
    return false;
  }
  if (!item.isCustom && !item.id.startsWith('custom-')) {
    if (item.id.startsWith('ia-') || item.id.startsWith('pt-') || item.id.startsWith('dm-')) {
      return false;
    }
  }
  if (!isHindiCinemaVideo(item)) return false;

  const dur = (item.duration ?? '').trim();
  if (/full\s*series|episode|\blive\b/i.test(dur)) return false;
  const clockMatch = dur.match(/^(\d{1,3}):(\d{2})$/);
  if (clockMatch && Number(clockMatch[1]) < 65) return false;

  const hay = `${item.title} ${item.description ?? ''}`;
  if (NON_MOVIE_SERIES_OR_SHOW_RE.test(hay) || NON_MOVIE_CLIP_RE.test(hay)) return false;

  const yearMatch = `${item.year ?? ''} ${item.title}`.match(/\b(19\d{2}|20\d{2})\b/);
  const yearNum = yearMatch ? Number(yearMatch[1]) : 0;
  return yearNum >= 2025 && yearNum <= 2027;
}


