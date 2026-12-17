const THIRD_PARTY_CHANNEL_TAIL_RE =
  /\s*[|•·\-–—]\s*(goldmines[^|]*|t-series[^|]*|saregama[^|]*|tips\s*official[^|]*|zee\s*music[^|]*|aaj\s*tak[^|]*|abp\s*news[^|]*|ndtv[^|]*|india\s*tv[^|]*|news18[^|]*|republic[^|]*|zee\s*news[^|]*|wion[^|]*|cnn[^|]*|bbc[^|]*|sony\s*liv[^|]*|sony\s*tv[^|]*|sony\s*sab[^|]*|set\s*india[^|]*|colors\s*tv[^|]*|dangal\s*tv[^|]*|star\s*plus[^|]*|zee\s*tv[^|]*|star\s*sports[^|]*|jio\s*hotstar[^|]*|jio\s*cinema[^|]*|hotstar[^|]*|disney\+?\s*hotstar[^|]*|netflix[^|]*|fancode[^|]*|adwise[^|]*|eagle[^|]*|aadishakti[^|]*|wave\s*music[^|]*|bhojpuri\s*hits[^|]*|youtube[^|]*|dailymotion[^|]*|archive\.org[^|]*)$/i;

const INLINE_BRAND_NOISE_RE =
  /\b(goldmines|t-series|aadishakti\s*films?|aaj\s*tak\s*live?|abp\s*news|ndtv\s*profit|ndtv\s*india|india\s*tv|zee\s*news|news18|republic\s*bharat|colors\s*tv|sony\s*tv|set\s*india|sony\s*sab|dangal\s*tv|sony\s*liv|jio\s*hotstar|hotstar|disney\+?\s*hotstar|youtube|dailymotion|archive\.org)\b/gi;

export function sanitizeDisplayTitle(rawTitle: string): string {
  if (!rawTitle) return 'Untitled Stream';
  let cleaned = rawTitle
    .replace(/#[\p{L}\p{N}_-]+/gu, ' ')
    .replace(/@[\p{L}\p{N}._-]+/gu, ' ')
    .replace(/\b(official\s*youtube\s*channel|subscribe\s*now)\b/gi, ' ')
    .replace(THIRD_PARTY_CHANNEL_TAIL_RE, '')
    .replace(THIRD_PARTY_CHANNEL_TAIL_RE, '')
    .replace(INLINE_BRAND_NOISE_RE, '')
    .replace(/\s*\|\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (cleaned.length < 4) {
    cleaned = rawTitle.replace(/#[\p{L}\p{N}_-]+/gu, ' ').replace(/\s{2,}/g, ' ').trim();
  }
  return cleaned || 'OpenFrame Stream';
}

export function getCleanServerLabel(label: string | undefined, idx: number, kind: 'iframe' | 'video'): string {
  if (kind === 'video') {
    return `Server ${idx + 1} · Direct Dub-Ready`;
  }
  if (!label) return `Server ${idx + 1} · HD Stream`;
  const lower = label.toLowerCase();
  if (lower.includes('live')) return `Live Feed ${idx + 1} · HD`;
  if (lower.includes('4k')) return `Server ${idx + 1} · 4K Stream`;
  if (lower.includes('full film') || lower.includes('movie')) return `Server ${idx + 1} · Cinema HD`;
  return `Server ${idx + 1} · HD Stream`;
}

export function isLiveStreamItem(duration: string, category: string): boolean {
  if (/live/i.test(duration)) return true;
  return category === 'Live Cricket' || category === 'Live News';
}

const NON_HINDI_JUNK_TITLE_RE =
  /(indy\s*300|indianapolis|taste\s*test|nyheter|march\s*madness|ddlc|playthrough|persona3r|sokol\s*movement|l['’]?atalante|dawson\s*city|voyage\s*to\s*the\s*planet|broadway\s*melody|lokala|test%20title|feiti[cç]o|destroys\s*family|steal\s*this\s*film|capitalism\s*is\s*the\s*crisis|capcut|template|tiktok|whatsapp\s*status|ringtone)/i;

const HINDI_INDICATOR_RE =
  /\b(hindi|hind[iy]|dubbed|bollywood|hindustani|bhojpuri|dual\s*audio|indian\s*(?:film|cinema|movie)|south\s*hindi|salman\s*khan|shah\s*rukh|shahrukh|akshay\s*kumar|ajay\s*devgn|amitabh|hrithik|ranbir|allu\s*arjun|prabhas|rajinikanth|govinda|mithun|sunny\s*deol|sanjay\s*dutt|khesari|pawan\s*singh|nirahua|sholay|lagaan|hera\s*pheri|singham|baahubali|pushpa|kgf|rrr|jawan|pathaan|animal|kapil\s*sharma|bigg?\s*boss|cid|taarak|tarak)\b/i;

export function isHindiCinemaVideo(item: {
  id: string;
  title?: string;
  category?: string;
  description?: string;
  channel?: string;
  isCustom?: boolean;
}): boolean {
  const cat = item.category ?? '';
  if (
    item.isCustom ||
    item.id.startsWith('custom-') ||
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

  const title = item.title ?? '';
  const hay = `${title} ${item.description ?? ''} ${item.channel ?? ''}`;
  if (NON_HINDI_JUNK_TITLE_RE.test(title)) {
    return false;
  }

  if (
    item.id.startsWith('hp4u-') ||
    item.id.startsWith('vega-') ||
    item.id.startsWith('ff-') ||
    item.id.startsWith('hdhub-') ||
    item.id.startsWith('tp-') ||
    item.id.startsWith('auto-')
  ) {
    if (
      /\b(english\s*only|only\s*english|raw\s*english|korean\s*only|spanish\s*only)\b/i.test(hay) &&
      !HINDI_INDICATOR_RE.test(hay)
    ) {
      return false;
    }
    return true;
  }

  if (item.id.startsWith('ia-') || item.id.startsWith('pt-') || item.id.startsWith('dm-')) {
    return HINDI_INDICATOR_RE.test(hay);
  }

  if (cat === 'Hindi Dub') {
    return true;
  }

  return HINDI_INDICATOR_RE.test(hay);
}

