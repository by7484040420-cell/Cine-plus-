// Lightweight fuzzy/phonetic search matcher for Hindi/Bollywood movie titles
// Matches typos like "puspa" -> "Pushpa", "bahubli" -> "Baahubali", "kgf2" -> "KGF Chapter 2", "pathan" -> "Pathaan"

function normalizeBasic(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function phoneticSkeleton(text: string): string {
  return normalizeBasic(text)
    .replace(/\b(the|of|a|an|full|movie|hindi|dub|dubbed|hd|chapter|part)\b/g, ' ')
    .replace(/ph/g, 'f')
    .replace(/sh/g, 's')
    .replace(/kh/g, 'k')
    .replace(/gh/g, 'g')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/bh/g, 'b')
    .replace(/ch/g, 'c')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/q/g, 'k')
    .replace(/ck/g, 'k')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/aa/g, 'a')
    .replace(/([a-z0-9])\1+/g, '$1')
    .replace(/\s+/g, '');
}

function levenshteinBounded(a: string, b: string, maxDist = 2): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (la === 0) return lb;
  if (lb === 0) return la;
  const prev = new Array<number>(lb + 1);
  const curr = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > maxDist) return maxDist + 1;
    for (let j = 0; j <= lb; j++) prev[j] = curr[j];
  }
  return prev[lb];
}

export function computeFuzzySearchScore(title: string, extraHaystack: string, rawQuery: string): number {
  const q = normalizeBasic(rawQuery);
  if (!q) return 0;

  const t = normalizeBasic(title);
  const hay = normalizeBasic(`${title} ${extraHaystack}`);

  // Fast exact / substring matches get highest scores
  if (t === q) return 100;
  if (t.startsWith(q)) return 92;
  if (t.includes(q)) return 85;
  if (hay.includes(q)) return 72;

  // Compact alphanumeric check ("kgf2" -> "kgf 2", "stree2" -> "stree 2")
  const qCompact = q.replace(/\s+/g, '');
  const tCompact = t.replace(/\s+/g, '');
  if (qCompact.length >= 3 && tCompact.includes(qCompact)) return 78;

  // Phonetic skeleton match ("puspa" -> "pspa" matches "pushpa" -> "pspa", "pathan" matches "pathaan")
  const qSkel = phoneticSkeleton(q);
  const tSkel = phoneticSkeleton(t);
  if (qSkel.length >= 3 && tSkel.includes(qSkel)) return 68;

  // Token-level fuzzy match (each query token matches a title token within edit distance 1–2)
  const qTokens = q.split(' ').filter((tok) => tok.length >= 2);
  const tTokens = t.split(' ').filter((tok) => tok.length >= 2);
  if (qTokens.length === 0 || tTokens.length === 0) return 0;

  let matchedCount = 0;
  for (const qt of qTokens) {
    const qtSkel = phoneticSkeleton(qt);
    const maxDist = qt.length <= 3 ? 1 : 2;
    const hit = tTokens.some((tt) => {
      if (tt === qt || tt.includes(qt)) return true;
      const ttSkel = phoneticSkeleton(tt);
      if (qtSkel.length >= 3 && ttSkel && (ttSkel.includes(qtSkel) || levenshteinBounded(qtSkel, ttSkel, 1) <= 1)) {
        return true;
      }
      return levenshteinBounded(qt, tt, maxDist) <= maxDist;
    });
    if (hit) matchedCount += 1;
  }

  if (matchedCount === qTokens.length) return 60;
  if (qTokens.length >= 2 && matchedCount >= qTokens.length - 1) return 40;
  return 0;
}
