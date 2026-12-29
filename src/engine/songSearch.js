import { normalizePtBr } from './textNormalize.js';

/**
 * Busca instantânea no acervo local por título, artista, tom ou qualquer trecho da letra.
 * Ignora acentos e maiúsculas/minúsculas.
 * @param {Array<object>} songs
 * @param {string} query
 * @returns {Array<{ song: object, matchField: 'title' | 'artist' | 'lyrics' | 'key' | 'all', snippet: string, score: number }>}
 */
export function searchSongs(songs, query) {
  const list = Array.isArray(songs) ? songs : [];
  const normQuery = normalizePtBr(query);

  if (!normQuery) {
    return list.map((song) => ({
      song,
      matchField: 'all',
      snippet: song.blocks?.[0]?.lines?.[0] ?? '',
      score: 0,
    }));
  }

  const queryTokens = normQuery.split(' ').filter(Boolean);
  const results = [];

  for (const song of list) {
    const titleNorm = normalizePtBr(song.title);
    const artistNorm = normalizePtBr(song.artist ?? '');
    const keyNorm = normalizePtBr(song.key ?? '');

    let bestScore = 0;
    let matchField = 'lyrics';
    let snippet = song.blocks?.[0]?.lines?.[0] ?? '';

    if (titleNorm.includes(normQuery)) {
      bestScore = Math.max(bestScore, titleNorm.startsWith(normQuery) ? 100 : 90);
      matchField = 'title';
    } else if (queryTokens.every((t) => titleNorm.includes(t))) {
      bestScore = Math.max(bestScore, 80);
      matchField = 'title';
    }

    if (artistNorm && artistNorm.includes(normQuery)) {
      const score = artistNorm.startsWith(normQuery) ? 75 : 70;
      if (score > bestScore) {
        bestScore = score;
        matchField = 'artist';
      }
    }

    if (keyNorm && keyNorm === normQuery) {
      if (65 > bestScore) {
        bestScore = 65;
        matchField = 'key';
      }
    }

    // Procura trecho exato ou todos os tokens dentro de cada bloco / letra inteira
    const blocks = Array.isArray(song.blocks) ? song.blocks : [];
    let lyricsMatched = false;
    let matchedLineSnippet = '';

    for (const block of blocks) {
      const lines = Array.isArray(block.lines)
        ? block.lines
        : String(block.text ?? '').split(/\r?\n/).filter(Boolean);

      for (const line of lines) {
        const lineNorm = normalizePtBr(line);
        if (lineNorm.includes(normQuery)) {
          lyricsMatched = true;
          matchedLineSnippet = `${block.code}: ${line}`;
          if (60 > bestScore) {
            bestScore = 60;
            matchField = 'lyrics';
            snippet = matchedLineSnippet;
          }
          break;
        }
      }
      if (lyricsMatched && bestScore >= 60) break;

      const blockNorm = block.normalizedText || normalizePtBr(block.text ?? '');
      if (blockNorm.includes(normQuery)) {
        lyricsMatched = true;
        matchedLineSnippet = `${block.code}: ${lines[0] ?? ''}`;
        if (55 > bestScore) {
          bestScore = 55;
          matchField = 'lyrics';
          snippet = matchedLineSnippet;
        }
      }
    }

    if (!lyricsMatched && blocks.length > 0) {
      const fullNorm = blocks
        .map((b) => b.normalizedText || normalizePtBr(b.text ?? ''))
        .join(' ');
      if (queryTokens.every((t) => fullNorm.includes(t))) {
        if (40 > bestScore) {
          bestScore = 40;
          matchField = 'lyrics';
          const hitBlock = blocks.find((b) => {
            const bn = b.normalizedText || normalizePtBr(b.text ?? '');
            return queryTokens.some((t) => bn.includes(t));
          });
          snippet = hitBlock ? `${hitBlock.code}: ${hitBlock.lines?.[0] ?? ''}` : snippet;
        }
      }
    } else if (matchField !== 'lyrics' && matchedLineSnippet) {
      snippet = matchedLineSnippet;
    }

    if (bestScore > 0) {
      results.push({ song, matchField, snippet, score: bestScore });
    }
  }

  return results.sort((a, b) => b.score - a.score || a.song.title.localeCompare(b.song.title, 'pt-BR'));
}

/**
 * Move um item de uma posição para outra dentro de uma lista sem mutar o array original.
 * @template T
 * @param {T[]} list
 * @param {number} fromIndex
 * @param {number} toIndex
 * @returns {T[]}
 */
export function reorderArray(list, fromIndex, toIndex) {
  const arr = Array.isArray(list) ? [...list] : [];
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= arr.length ||
    toIndex >= arr.length ||
    fromIndex === toIndex
  ) {
    return arr;
  }
  const [item] = arr.splice(fromIndex, 1);
  arr.splice(toIndex, 0, item);
  return arr;
}

/**
 * Retorna o próximo ID de música no setlist a partir da música ativa.
 * @param {string[]} setlistIds
 * @param {string} currentSongId
 * @returns {string | null}
 */
export function getNextSetlistSongId(setlistIds, currentSongId) {
  const ids = Array.isArray(setlistIds) ? setlistIds : [];
  if (ids.length === 0) return null;
  const idx = ids.indexOf(currentSongId);
  if (idx === -1) return ids[0];
  if (idx + 1 < ids.length) return ids[idx + 1];
  return null;
}
