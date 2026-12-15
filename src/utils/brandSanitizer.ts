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
