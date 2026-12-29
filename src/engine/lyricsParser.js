import { normalizePtBr } from './textNormalize.js';

export const BLOCK_TYPE_META = {
  verse: { prefix: 'V', label: 'Estrofe', shortLabel: 'Estrofe' },
  chorus: { prefix: 'C', label: 'Refrão', shortLabel: 'Refrão' },
  pre_chorus: { prefix: 'P', label: 'Pré-Refrão', shortLabel: 'Pré' },
  bridge: { prefix: 'B', label: 'Ponte', shortLabel: 'Ponte' },
  intro: { prefix: 'I', label: 'Intro', shortLabel: 'Intro' },
  outro: { prefix: 'O', label: 'Outro', shortLabel: 'Outro' },
  tag: { prefix: 'T', label: 'Tag', shortLabel: 'Tag' },
};

const HEADER_REGEX = /^\s*(?:\[([^\]]+)\]|([A-Za-zÀ-ÿ0-9\s-]{1,20}):)\s*$/;

function detectBlockHeader(line) {
  const match = line.match(HEADER_REGEX);
  if (!match) return null;

  const raw = (match[1] ?? match[2] ?? '').trim();
  if (!raw) return null;

  const norm = normalizePtBr(raw);
  const numMatch = raw.match(/(\d+)/);
  const num = numMatch ? numMatch[1] : undefined;

  const shortMatch = norm.match(/^([vcpbiot])\s*(\d+)?$/);
  if (shortMatch) {
    const letter = shortMatch[1];
    const index = shortMatch[2] ?? '1';
    const map = {
      v: 'verse',
      c: 'chorus',
      p: 'pre_chorus',
      b: 'bridge',
      i: 'intro',
      o: 'outro',
      t: 'tag',
    };
    const type = map[letter];
    return {
      type,
      customCode: `${letter.toUpperCase()}${index}`,
      customLabel: `${BLOCK_TYPE_META[type].label} ${index}`,
    };
  }

  if (norm.startsWith('pre refrao') || norm.startsWith('pre chorus') || norm.startsWith('pre')) {
    return { type: 'pre_chorus', customCode: num ? `P${num}` : undefined };
  }
  if (norm.startsWith('refrao') || norm.startsWith('coro') || norm.startsWith('chorus')) {
    return { type: 'chorus', customCode: num ? `C${num}` : undefined };
  }
  if (
    norm.startsWith('estrofe') ||
    norm.startsWith('verso') ||
    norm.startsWith('verse') ||
    norm.startsWith('parte')
  ) {
    return { type: 'verse', customCode: num ? `V${num}` : undefined };
  }
  if (norm.startsWith('ponte') || norm.startsWith('bridge')) {
    return { type: 'bridge', customCode: num ? `B${num}` : undefined };
  }
  if (norm.startsWith('intro')) {
    return { type: 'intro', customCode: num ? `I${num}` : undefined };
  }
  if (norm.startsWith('outro') || norm.startsWith('final')) {
    return { type: 'outro', customCode: num ? `O${num}` : undefined };
  }
  if (norm.startsWith('tag') || norm.startsWith('coda')) {
    return { type: 'tag', customCode: num ? `T${num}` : undefined };
  }

  return null;
}

export function createSongBlock(type, text, options = {}) {
  const cleanedLines = String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const joined = cleanedLines.join('\n');
  const meta = BLOCK_TYPE_META[type] ?? BLOCK_TYPE_META.verse;
  const idx = options.indexHint ?? 1;

  return {
    id:
      options.id ??
      `blk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    code: options.code?.trim().toUpperCase() || `${meta.prefix}${idx}`,
    label: options.label?.trim() || `${meta.label} ${idx}`,
    type,
    text: joined,
    lines: cleanedLines,
    normalizedText: normalizePtBr(joined),
  };
}

export const MAX_LINES_PER_SLIDE = 4;
export const MAX_NATURAL_BLOCK_LINES = 7;

/**
 * Divide uma lista de linhas em slides de 2 a 4 linhas (padrão de projeção de igreja),
 * preservando a ordem exata desde a primeira linha. Evita criar um último slide órfão
 * de apenas 1 linha quando houver mais de 4 linhas (ex.: 5 -> 3+2, 9 -> 4+3+2).
 * @param {string[]} lines
 * @param {number} [maxLines=4]
 * @returns {string[][]}
 */
export function splitLinesIntoSlideChunks(lines, maxLines = MAX_LINES_PER_SLIDE) {
  const cleaned = (Array.isArray(lines) ? lines : [])
    .map((l) => String(l ?? '').trim())
    .filter(Boolean);
  const limit = Math.max(2, Math.floor(Number(maxLines) || MAX_LINES_PER_SLIDE));

  if (cleaned.length === 0) return [];
  if (cleaned.length <= limit) return [cleaned];

  const groups = [];
  for (let i = 0; i < cleaned.length; i += limit) {
    groups.push(cleaned.slice(i, i + limit));
  }

  if (groups.length >= 2 && groups[groups.length - 1].length === 1) {
    const prev = groups[groups.length - 2];
    const last = groups[groups.length - 1];
    if (prev.length >= 3) {
      last.unshift(prev.pop());
    }
  }

  return groups;
}

/**
 * Garante que blocos gigantes (sem pausas / > 7 linhas) sejam divididos em slides
 * de 2–4 linhas, preservando intactas estrofes e refrões naturais de 5–7 linhas
 * para não cortar o refrão no meio.
 * @param {object} song
 * @param {number} [maxLines=4]
 * @param {number} [maxNaturalLines=7]
 */
export function normalizeSongBlocks(
  song,
  maxLines = MAX_LINES_PER_SLIDE,
  maxNaturalLines = MAX_NATURAL_BLOCK_LINES,
) {
  if (!song || !Array.isArray(song.blocks)) return song;
  const limit = Math.max(2, Math.floor(Number(maxLines) || MAX_LINES_PER_SLIDE));
  const naturalLimit = Math.max(limit, Math.floor(Number(maxNaturalLines) || MAX_NATURAL_BLOCK_LINES));

  let changed = false;
  const nextBlocks = [];
  const usedCodes = new Set();

  song.blocks.forEach((block, blockIdx) => {
    const rawLines = Array.isArray(block?.lines) && block.lines.length > 0
      ? block.lines
      : String(block?.text ?? '').split(/\r?\n/);
    const cleanedLines = rawLines.map((l) => String(l ?? '').trim()).filter(Boolean);

    if (cleanedLines.length <= naturalLimit) {
      const code = String(block?.code ?? `V${blockIdx + 1}`).trim().toUpperCase();
      usedCodes.add(code);
      nextBlocks.push(block);
      return;
    }

    changed = true;
    const type = block?.type ?? 'verse';
    const baseCode = String(block?.code ?? `${BLOCK_TYPE_META[type]?.prefix ?? 'V'}${blockIdx + 1}`)
      .trim()
      .toUpperCase();
    const baseLabel = String(block?.label ?? `${BLOCK_TYPE_META[type]?.label ?? 'Estrofe'} ${blockIdx + 1}`).trim();
    const groups = splitLinesIntoSlideChunks(cleanedLines, limit);

    groups.forEach((group, partIdx) => {
      let code = partIdx === 0 ? baseCode : `${baseCode}.${partIdx + 1}`;
      if (partIdx > 0 && usedCodes.has(code)) {
        let suffix = partIdx + 2;
        while (usedCodes.has(`${baseCode}.${suffix}`)) suffix += 1;
        code = `${baseCode}.${suffix}`;
      }
      usedCodes.add(code);
      nextBlocks.push(
        createSongBlock(type, group.join('\n'), {
          id: `${block?.id ?? `blk-${blockIdx + 1}`}-p${partIdx + 1}`,
          code,
          label: `${baseLabel} (${partIdx + 1}/${groups.length})`,
        }),
      );
    });
  });

  if (!changed) return song;
  return {
    ...song,
    blocks: nextBlocks,
    updatedAt: Date.now(),
  };
}

/**
 * Converte texto livre em blocos estruturados (V1, C1, P1, B1...),
 * dividindo automaticamente blocos com mais de 4 linhas em slides de 2–4 linhas.
 * @param {string} rawText
 * @param {{ autoDetectChorus?: boolean, maxLinesPerSlide?: number }} [options]
 */
export function parseLyricsToBlocks(rawText, options = {}) {
  const autoDetectChorus = options.autoDetectChorus ?? true;
  const maxLinesPerSlide = options.maxLinesPerSlide ?? MAX_LINES_PER_SLIDE;
  const maxNaturalBlockLines =
    options.maxNaturalBlockLines ??
    Math.max(maxLinesPerSlide, MAX_NATURAL_BLOCK_LINES);
  const lines = String(rawText ?? '').replace(/\r\n/g, '\n').split('\n');

  const rawChunks = [];
  let current = null;

  const flushCurrent = () => {
    if (current && current.lines.length > 0) {
      rawChunks.push(current);
    }
    current = null;
  };

  for (const line of lines) {
    const header = detectBlockHeader(line);
    if (header) {
      flushCurrent();
      current = {
        type: header.type,
        customCode: header.customCode,
        customLabel: header.customLabel,
        lines: [],
      };
      continue;
    }

    if (!line.trim()) {
      flushCurrent();
      continue;
    }

    if (!current) {
      current = { type: null, lines: [] };
    }
    current.lines.push(line.trim());
  }
  flushCurrent();

  if (rawChunks.length === 0) return [];

  // Respeita estrofes/refrões naturais de até 7 linhas (ex.: refrão de 5–6 linhas inteiro);
  // aplica o corte de 4 linhas apenas se um bloco ultrapassar esse limite sem pausa.
  const chunks = [];
  for (const raw of rawChunks) {
    const lineGroups =
      raw.lines.length <= maxNaturalBlockLines
        ? [raw.lines]
        : splitLinesIntoSlideChunks(raw.lines, maxLinesPerSlide);
    if (lineGroups.length === 1) {
      chunks.push({ ...raw, lines: lineGroups[0] });
    } else {
      lineGroups.forEach((group, partIdx) => {
        chunks.push({
          type: raw.type,
          customCode: raw.customCode
            ? partIdx === 0
              ? raw.customCode
              : `${raw.customCode}.${partIdx + 1}`
            : undefined,
          customLabel: raw.customLabel
            ? `${raw.customLabel} (${partIdx + 1}/${lineGroups.length})`
            : undefined,
          lines: group,
        });
      });
    }
  }

  const hasExplicitChorus = chunks.some((c) => c.type === 'chorus');
  const normCounts = new Map();
  const opening2Counts = new Map();
  for (const chunk of chunks) {
    const norm = normalizePtBr(chunk.lines.join(' '));
    if (norm) {
      normCounts.set(norm, (normCounts.get(norm) ?? 0) + 1);
    }
    if (chunk.lines.length >= 2) {
      const openingKey = normalizePtBr(chunk.lines.slice(0, 2).join(' '));
      if (openingKey.length >= 10) {
        opening2Counts.set(openingKey, (opening2Counts.get(openingKey) ?? 0) + 1);
      }
    }
  }

  const counters = {
    verse: 0,
    chorus: 0,
    pre_chorus: 0,
    bridge: 0,
    intro: 0,
    outro: 0,
    tag: 0,
  };

  const repeatedChorusCode = new Map();

  return chunks.map((chunk, idx) => {
    const joined = chunk.lines.join('\n');
    const norm = normalizePtBr(joined);
    const openingKey =
      chunk.lines.length >= 2 ? normalizePtBr(chunk.lines.slice(0, 2).join(' ')) : '';

    let type = chunk.type ?? 'verse';
    const isExactRepeat = (normCounts.get(norm) ?? 0) >= 2;
    const isFrequentChorusOpening =
      openingKey.length >= 10 && (opening2Counts.get(openingKey) ?? 0) >= 3;
    if (
      !chunk.type &&
      autoDetectChorus &&
      !hasExplicitChorus &&
      (isExactRepeat || isFrequentChorusOpening)
    ) {
      type = 'chorus';
    }

    if (type === 'chorus' && !chunk.customCode) {
      const chorusGroupKey = isFrequentChorusOpening ? `open:${openingKey}` : norm;
      const existing = repeatedChorusCode.get(chorusGroupKey);
      if (existing) {
        return createSongBlock('chorus', joined, {
          id: `blk-${idx + 1}-${existing.code.toLowerCase()}`,
          code: existing.code,
          label: existing.label,
        });
      }
      counters.chorus += 1;
      const code = `C${counters.chorus}`;
      const label = `Refrão ${counters.chorus}`;
      repeatedChorusCode.set(chorusGroupKey, { code, label });
      return createSongBlock('chorus', joined, {
        id: `blk-${idx + 1}-${code.toLowerCase()}`,
        code,
        label,
      });
    }

    counters[type] += 1;
    const code = chunk.customCode ?? `${BLOCK_TYPE_META[type].prefix}${counters[type]}`;
    const label = chunk.customLabel ?? `${BLOCK_TYPE_META[type].label} ${counters[type]}`;

    return createSongBlock(type, joined, {
      id: `blk-${idx + 1}-${code.toLowerCase()}`,
      code,
      label,
    });
  });
}

export function blocksToEditableText(blocks) {
  return blocks.map((b) => `[${b.code}]\n${b.text}`).join('\n\n');
}

/**
 * Extrai a lista única de blocos-base (por código normalizado), preservando a primeira ocorrência.
 * Permite editar um refrão (ex.: C1) uma única vez e reutilizá-lo na Ordem de Execução.
 * @param {Array<object>} blocks
 */
export function extractUniqueBlocks(blocks) {
  const seen = new Set();
  const unique = [];
  for (const block of Array.isArray(blocks) ? blocks : []) {
    const code = String(block?.code ?? '').trim().toUpperCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    unique.push({
      ...block,
      code,
      lines: Array.isArray(block.lines) ? [...block.lines] : String(block.text ?? '').split(/\r?\n/).filter(Boolean),
    });
  }
  return unique;
}

/**
 * Extrai a ordem de execução atual (ex.: ['V1', 'C1', 'V2', 'C1']).
 * @param {Array<object>} blocks
 * @returns {string[]}
 */
export function getExecutionOrder(blocks) {
  return (Array.isArray(blocks) ? blocks : [])
    .map((b) => String(b?.code ?? '').trim().toUpperCase())
    .filter(Boolean);
}

/**
 * Formata uma ordem de execução para exibição legível (ex.: "V1 -> C1 -> V2 -> C1").
 * @param {string[]} order
 * @returns {string}
 */
export function formatExecutionOrder(order) {
  return (Array.isArray(order) ? order : []).filter(Boolean).join(' -> ');
}

/**
 * Converte string de ordem de execução (ex.: "V1 -> C1 -> V2 -> C1" ou "V1, C1 V2 → C1")
 * em array de códigos em maiúsculas.
 * @param {string} input
 * @returns {string[]}
 */
export function parseExecutionOrder(input) {
  return String(input ?? '')
    .split(/(?:->|=>|→|>|,|;|\s)+/)
    .map((part) => part.trim().toUpperCase().replace(/^\[|\]$/g, ''))
    .filter(Boolean);
}

/**
 * Expande blocos-base seguindo uma ordem de execução sem precisar reescrever o texto repetido.
 * @param {Array<object>} templateBlocks
 * @param {string[]} order
 * @returns {{ blocks: Array<object>, missingCodes: string[] }}
 */
export function expandBlocksByOrder(templateBlocks, order) {
  const byCode = new Map();
  for (const block of extractUniqueBlocks(templateBlocks)) {
    byCode.set(block.code, block);
  }

  const expanded = [];
  const missingCodes = [];

  (Array.isArray(order) ? order : []).forEach((rawCode, idx) => {
    const code = String(rawCode ?? '').trim().toUpperCase();
    if (!code) return;
    const tpl = byCode.get(code);
    if (!tpl) {
      if (!missingCodes.includes(code)) missingCodes.push(code);
      return;
    }
    expanded.push(
      createSongBlock(tpl.type, tpl.text, {
        id: `blk-ord-${idx + 1}-${code.toLowerCase()}`,
        code: tpl.code,
        label: tpl.label,
      }),
    );
  });

  return { blocks: expanded, missingCodes };
}
