/**
 * Normalização de texto otimizada para português brasileiro em tempo real (STT).
 * Remove acentos, pontuação, caracteres invisíveis e colapsa espaços.
 * @param {string} input
 * @returns {string}
 */
export function normalizePtBr(input) {
  return String(input ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Tokeniza uma string normalizada em palavras.
 * @param {string} input
 * @returns {string[]}
 */
export function tokenizePtBr(input) {
  const normalized = normalizePtBr(input);
  if (!normalized) return [];
  return normalized.split(' ').filter(Boolean);
}

/**
 * Similaridade de Dice baseada em bigramas de caracteres (0..1).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function bigramDiceSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) {
    return a === b ? 1 : 0;
  }

  const bigramsA = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) ?? 0) + 1);
  }

  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const count = bigramsA.get(bg) ?? 0;
    if (count > 0) {
      overlap++;
      bigramsA.set(bg, count - 1);
    }
  }

  const total = a.length - 1 + (b.length - 1);
  return (2 * overlap) / total;
}

/**
 * Similaridade normalizada por distância de Levenshtein (0..1).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function levenshteinSimilarity(a, b) {
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  if (a === b) return 1;

  const lenA = a.length;
  const lenB = b.length;
  const maxLen = Math.max(lenA, lenB);

  let prev = new Array(lenB + 1);
  let curr = new Array(lenB + 1);

  for (let j = 0; j <= lenB; j++) {
    prev[j] = j;
  }

  for (let i = 1; i <= lenA; i++) {
    curr[0] = i;
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= lenB; j++) {
      const cost = chA === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return 1 - prev[lenB] / maxLen;
}
