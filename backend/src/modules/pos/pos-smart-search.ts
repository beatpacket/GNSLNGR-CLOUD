import type { SalesProductSearchItemDto } from '../../../../shared/index.ts';

/* ============================================================================
 * Forgiving POS Search & Complementary Upsell Helpers
 * Pure, dependency-free, fast (<5ms for thousands of SKUs).
 * Handles:
 *  - Typos & transposed letters ("стрела аралетра", "стрела арбаленаовтат")
 *  - Russian morphology/endings ("стрела" <-> "стрелы", "арбалетная" <-> "арбалетные")
 *  - Any word order ("арбалетная стрела" <-> "стрела карбоновая для арбалета")
 *  - Wrong EN->RU keyboard layout ("cnhtkf" -> "стрела")
 *  - Exact barcode & SKU priority
 * ============================================================================ */

const EN_TO_RU_MAP: Record<string, string> = {
  q: 'й',
  w: 'ц',
  e: 'у',
  r: 'к',
  t: 'е',
  y: 'н',
  u: 'г',
  i: 'ш',
  o: 'щ',
  p: 'з',
  '[': 'х',
  ']': 'ъ',
  a: 'ф',
  s: 'ы',
  d: 'в',
  f: 'а',
  g: 'п',
  h: 'р',
  j: 'о',
  k: 'л',
  l: 'д',
  ';': 'ж',
  "'": 'э',
  z: 'я',
  x: 'ч',
  c: 'с',
  v: 'м',
  b: 'и',
  n: 'т',
  m: 'ь',
  ',': 'б',
  '.': 'ю',
  '`': 'ё',
};

const RU_SUFFIXES = [
  'ами',
  'ями',
  'ого',
  'его',
  'ому',
  'ему',
  'ыми',
  'ими',
  'ая',
  'яя',
  'ое',
  'ее',
  'ые',
  'ие',
  'ый',
  'ий',
  'ой',
  'ов',
  'ев',
  'ей',
  'ом',
  'ем',
  'ам',
  'ям',
  'ах',
  'ях',
  'ую',
  'юю',
  'а',
  'я',
  'ы',
  'и',
  'у',
  'ю',
  'е',
  'о',
  'ь',
];

export function normalizeSearchText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9]+/gi, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function convertEnLayoutToRu(raw: string): string {
  let out = '';
  for (const ch of raw.toLowerCase()) {
    out += EN_TO_RU_MAP[ch] ?? ch;
  }
  return out;
}

export function stemRuToken(token: string): string {
  const clean = token.trim();
  if (clean.length <= 4) return clean;
  // Only stem Cyrillic tokens
  if (!/^[а-я]+$/.test(clean)) return clean;
  for (const suffix of RU_SUFFIXES) {
    if (clean.endsWith(suffix) && clean.length - suffix.length >= 4) {
      return clean.slice(0, clean.length - suffix.length);
    }
  }
  return clean;
}

export function tokenizeQuery(raw: string): string[] {
  const norm = normalizeSearchText(raw);
  if (!norm) return [];
  return norm.split(' ').filter((t) => t.length > 0);
}

/**
 * Optimal String Alignment (Damerau-Levenshtein) distance with early exit threshold.
 */
export function damerauLevenshtein(a: string, b: string, maxDist = 4): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (la === 0) return lb;
  if (lb === 0) return la;

  const dp: number[][] = Array.from({ length: la + 1 }, () => new Array<number>(lb + 1).fill(0));
  for (let i = 0; i <= la; i++) dp[i]![0] = i;
  for (let j = 0; j <= lb; j++) dp[0]![j] = j;

  for (let i = 1; i <= la; i++) {
    let rowMin = maxDist + 1;
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2]![j - 2]! + 1);
      }
      dp[i]![j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return dp[la]![lb]!;
}

/**
 * Character bigram Dice coefficient in [0, 1] — resilient to insertions,
 * deletions, transpositions, and garbled endings ("арбаленаовтат" vs "арбалетная").
 */
export function bigramSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;

  const counts = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const cnt = counts.get(bg) ?? 0;
    if (cnt > 0) {
      overlap += 1;
      counts.set(bg, cnt - 1);
    }
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

function scoreSingleTokenAgainstWord(qToken: string, qStem: string, targetWord: string): number {
  if (!qToken || !targetWord) return 0;

  // 1. Exact word match
  if (targetWord === qToken) return 140;

  // 2. Prefix match on full token or Russian stem
  if (targetWord.startsWith(qToken)) return 125;
  if (qStem.length >= 3 && targetWord.startsWith(qStem)) return 115;

  // 3. Stem/token substring match
  if (qToken.length >= 3 && targetWord.includes(qToken)) return 92;
  if (qStem.length >= 4 && targetWord.includes(qStem)) return 84;

  // 4. Shared prefix + fuzzy tolerance for mangled endings (e.g. "арбаленаовтат" vs "арбалетная")
  let commonPrefix = 0;
  const minLen = Math.min(qToken.length, targetWord.length);
  while (commonPrefix < minLen && qToken[commonPrefix] === targetWord[commonPrefix]) {
    commonPrefix += 1;
  }

  // Compare truncated prefixes if user typed extra garbage at the end
  const compareLen = Math.min(Math.max(qStem.length, 5), targetWord.length, qToken.length);
  const qHead = qToken.slice(0, compareLen);
  const wHead = targetWord.slice(0, compareLen);

  const maxEdits = qToken.length <= 4 ? 1 : qToken.length <= 7 ? 2 : 3;
  const distFull = damerauLevenshtein(qToken, targetWord, maxEdits);
  if (distFull <= maxEdits) {
    return Math.max(58, 108 - distFull * 18);
  }

  if (compareLen >= 5) {
    const headMaxEdits = compareLen >= 7 ? 2 : 1;
    const distHead = damerauLevenshtein(qHead, wHead, headMaxEdits);
    if (distHead <= headMaxEdits) {
      return Math.max(52, 92 - distHead * 16 + Math.min(commonPrefix * 3, 15));
    }
  }

  // 5. Bigram Dice similarity (catches dropped letters like "аралетра" vs "арбалетная")
  const diceFull = bigramSimilarity(qToken, targetWord);
  const diceHead =
    qToken.length >= 5 && targetWord.length >= 5
      ? bigramSimilarity(qToken.slice(0, 8), targetWord.slice(0, 8))
      : 0;
  const bestDice = Math.max(diceFull, diceHead);

  if (bestDice >= 0.42) {
    return Math.round(bestDice * 95) + (commonPrefix >= 2 ? 10 : 0);
  }

  if (commonPrefix >= 4) {
    return 44 + Math.min(commonPrefix * 4, 24);
  }

  return 0;
}

export function scorePosProductMatch(
  product: SalesProductSearchItemDto,
  rawQuery: string,
): number {
  const trimmed = rawQuery.trim();
  if (!trimmed) return 1;

  const lowerRaw = trimmed.toLowerCase();
  // Exact barcode / SKU match always wins instantaneously
  if (product.primaryBarcode && product.primaryBarcode.toLowerCase() === lowerRaw) {
    return 2000;
  }
  if (product.sku && product.sku.toLowerCase() === lowerRaw) {
    return 1800;
  }

  const hayName = normalizeSearchText(product.name);
  const hayCat = normalizeSearchText(product.categoryName ?? '');
  const haySku = normalizeSearchText(product.sku ?? '');
  const hayBarcode = (product.primaryBarcode ?? '').toLowerCase();
  const fullHay = `${hayName} ${hayCat} ${haySku}`.trim();

  // Build candidate query variants (original + EN->RU layout if Latin letters present)
  const variants = [trimmed];
  if (/[a-z\[\];',.`]/i.test(trimmed)) {
    const converted = convertEnLayoutToRu(trimmed);
    if (converted !== lowerRaw) variants.push(converted);
  }

  const nameWords = hayName ? hayName.split(' ') : [];
  const catWords = hayCat ? hayCat.split(' ') : [];
  const skuWords = haySku ? haySku.split(' ') : [];

  let bestVariantScore = 0;

  for (const variant of variants) {
    const normQuery = normalizeSearchText(variant);
    if (!normQuery) continue;

    // Barcode / SKU prefix match
    if (hayBarcode && hayBarcode.startsWith(lowerRaw)) {
      bestVariantScore = Math.max(bestVariantScore, 1400);
      continue;
    }
    if (product.sku && product.sku.toLowerCase().includes(lowerRaw)) {
      bestVariantScore = Math.max(bestVariantScore, 950);
    }

    const tokens = normQuery.split(' ').filter(Boolean);
    if (tokens.length === 0) continue;

    let score = 0;
    if (hayName.includes(normQuery)) {
      score += 240;
    } else if (fullHay.includes(normQuery)) {
      score += 170;
    }

    let matchedTokens = 0;
    let strongMatches = 0;

    for (const token of tokens) {
      const stem = stemRuToken(token);
      let bestTokenScore = 0;

      for (const w of nameWords) {
        const s = scoreSingleTokenAgainstWord(token, stem, w);
        if (s > bestTokenScore) bestTokenScore = s;
      }
      for (const w of catWords) {
        const s = Math.round(scoreSingleTokenAgainstWord(token, stem, w) * 0.72);
        if (s > bestTokenScore) bestTokenScore = s;
      }
      for (const w of skuWords) {
        const s = Math.round(scoreSingleTokenAgainstWord(token, stem, w) * 0.9);
        if (s > bestTokenScore) bestTokenScore = s;
      }

      if (bestTokenScore >= 42) {
        matchedTokens += 1;
        score += bestTokenScore;
        if (bestTokenScore >= 80) strongMatches += 1;
      }
    }

    // Require at least 1 matched token; reward matching ALL tokens heavily
    if (matchedTokens === 0) continue;

    if (matchedTokens === tokens.length) {
      score += 140;
    } else if (tokens.length > 1) {
      // Loyal partial matching: if user typed "стрела арбаленаовтат" and "стрела" matched strongly,
      // still show arrows ranked by how close the second word is!
      const coverage = matchedTokens / tokens.length;
      if (strongMatches === 0 && coverage < 0.5) continue;
      score = Math.round(score * (0.65 + 0.35 * coverage));
    }

    if (score > bestVariantScore) {
      bestVariantScore = score;
    }
  }

  if (bestVariantScore <= 0) return 0;

  // Small tie-breaker boost for in-stock products
  const stockNum =
    product.physicalQty !== null ? Number.parseFloat(product.physicalQty) : null;
  if (stockNum !== null && stockNum > 0) {
    bestVariantScore += 18;
  }

  return bestVariantScore;
}

export function rankPosProductMatches(
  candidates: SalesProductSearchItemDto[],
  rawQuery: string,
  limit: number,
): SalesProductSearchItemDto[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return candidates.slice(0, limit);

  const scored: Array<{ item: SalesProductSearchItemDto; score: number }> = [];
  for (const item of candidates) {
    const score = scorePosProductMatch(item, trimmed);
    if (score > 0) {
      scored.push({ item, score });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.item.name.localeCompare(b.item.name, 'ru');
  });

  return scored.slice(0, limit).map((x) => x.item);
}

/**
 * Domain-aware complementary keyword hints for instant POS upsell when
 * historical `analytics_basket_pairs` has no pairs yet for a cart item.
 * Prevents recommending 8 rival crossbows when the customer already has a crossbow in cart!
 */
export interface ComplementaryHintPlan {
  preferKeywords: string[];
  excludeNameKeywords: string[];
}

export function buildComplementaryHintPlan(anchorTexts: string[]): ComplementaryHintPlan {
  const joined = normalizeSearchText(anchorTexts.join(' '));
  const prefer = new Set<string>();
  const exclude = new Set<string>();

  if (joined.includes('арбалет')) {
    for (const kw of [
      'стрел',
      'болт',
      'наконеч',
      'воск',
      'тетив',
      'чехол',
      'мишен',
      'прицел',
      'кивер',
      'ремен',
      'смазк',
      'вынимат',
    ]) {
      prefer.add(kw);
    }
    exclude.add('арбалет блочн');
    exclude.add('арбалет рекурсивн');
  }

  if (/\bлук\b|\bлука\b|\bлуки\b|блочный лук|рекурсивный лук|классический лук/.test(joined)) {
    for (const kw of [
      'стрел',
      'наконеч',
      'релиз',
      'полочк',
      'прицел',
      'краг',
      'напальч',
      'колчан',
      'чехол',
      'мишен',
      'воск',
      'вынимат',
    ]) {
      prefer.add(kw);
    }
    exclude.add('лук блочн');
    exclude.add('лук рекурсивн');
  }

  if (joined.includes('стрел') || joined.includes('болт')) {
    for (const kw of ['наконеч', 'оперен', 'хвостовик', 'вынимат', 'мишен', 'колчан', 'тубус', 'воск']) {
      prefer.add(kw);
    }
  }

  if (joined.includes('нож') || joined.includes('мультитул')) {
    for (const kw of ['точилк', 'чехол', 'ножн', 'темляк', 'смазк', 'масл']) {
      prefer.add(kw);
    }
  }

  if (joined.includes('пневмат') || joined.includes('пистолет') || joined.includes('винтовк')) {
    for (const kw of ['пул', 'шарик', 'баллон', 'мишен', 'кобур', 'чехол', 'масл', 'смазк', 'очки']) {
      prefer.add(kw);
    }
  }

  return {
    preferKeywords: Array.from(prefer),
    excludeNameKeywords: Array.from(exclude),
  };
}
