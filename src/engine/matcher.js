import {
  bigramDiceSimilarity,
  levenshteinSimilarity,
  normalizePtBr,
  tokenizePtBr,
} from './textNormalize.js';

/**
 * Parâmetros padrão calibrados para canto ao vivo / ensaio em pt-BR.
 */
export const DEFAULT_MATCHER_CONFIG = {
  minWords: 2,
  minChars: 6,
  minConfidence: 0.56,
  hysteresisMargin: 0.14,
  cooldownMs: 1800,
  confirmHits: 2,
  debounceWindowMs: 2600,
  highConfidenceFinal: 0.86,
  voiceGateLevel: 0.08,
};

/**
 * Seleciona a janela local de candidatos:
 * - atual (currentIndex)
 * - próximo (currentIndex + 1)
 * - refrão principal (bloco do tipo 'chorus', preferindo o próximo refrão após o atual)
 * @param {Array<object>} slides
 * @param {number} currentIndex
 */
export function selectLocalCandidates(slides, currentIndex) {
  const candidates = [];
  if (!Array.isArray(slides) || slides.length === 0) return candidates;

  const safeCurrent = Math.max(0, Math.min(currentIndex, slides.length - 1));
  candidates.push({
    index: safeCurrent,
    block: slides[safeCurrent],
    role: 'current',
  });

  if (safeCurrent + 1 < slides.length) {
    candidates.push({
      index: safeCurrent + 1,
      block: slides[safeCurrent + 1],
      role: 'next',
    });
  }

  const chorusIndices = slides
    .map((block, idx) => ({ block, idx }))
    .filter(
      ({ block, idx }) =>
        block.type === 'chorus' && idx !== safeCurrent && idx !== safeCurrent + 1,
    )
    .map(({ idx }) => idx);

  if (chorusIndices.length > 0) {
    const forwardChorus = chorusIndices.find((idx) => idx > safeCurrent);
    const chosenChorusIndex = forwardChorus ?? chorusIndices[0];
    candidates.push({
      index: chosenChorusIndex,
      block: slides[chosenChorusIndex],
      role: 'chorus',
    });
  }

  return candidates;
}

function computeTokenCoverage(transcriptTokens, slideTokens) {
  if (transcriptTokens.length === 0 || slideTokens.length === 0) return 0;

  let totalBest = 0;
  for (const tToken of transcriptTokens) {
    let best = 0;
    for (const sToken of slideTokens) {
      if (tToken === sToken) {
        best = 1;
        break;
      }
      const maxLen = Math.max(tToken.length, sToken.length);
      if (maxLen <= 2) continue;
      const sim = levenshteinSimilarity(tToken, sToken);
      if (sim > best) best = sim;
    }
    totalBest += best >= 0.72 ? best : best * 0.25;
  }

  return clamp01(totalBest / transcriptTokens.length);
}

function computeWindowSimilarity(normalizedTranscript, transcriptTokens, slideTokens) {
  if (transcriptTokens.length === 0 || slideTokens.length === 0) {
    return { bestWindow: 0, openingMatch: 0 };
  }

  const winLen = Math.min(transcriptTokens.length, slideTokens.length);
  const startCount = Math.max(1, slideTokens.length - winLen + 1);

  let bestWindow = 0;
  let openingMatch = 0;

  for (let i = 0; i < startCount; i++) {
    const sliceText = slideTokens.slice(i, i + winLen).join(' ');
    const dice = bigramDiceSimilarity(normalizedTranscript, sliceText);
    const lev = levenshteinSimilarity(normalizedTranscript, sliceText);
    const score = dice * 0.55 + lev * 0.45;

    if (i === 0 || i === 1) {
      const weight = i === 0 ? 1 : 0.9;
      openingMatch = Math.max(openingMatch, score * weight);
    }

    if (score > bestWindow) {
      bestWindow = score;
    }
  }

  if (transcriptTokens.length > slideTokens.length) {
    const fullSlide = slideTokens.join(' ');
    const dice = bigramDiceSimilarity(normalizedTranscript, fullSlide);
    const lev = levenshteinSimilarity(normalizedTranscript, fullSlide);
    const score = dice * 0.55 + lev * 0.45;
    bestWindow = Math.max(bestWindow, score);
    openingMatch = Math.max(openingMatch, score);
  }

  return {
    bestWindow: clamp01(bestWindow),
    openingMatch: clamp01(openingMatch),
  };
}

export function scoreSlideCandidate(
  normalizedTranscript,
  transcriptTokens,
  slide,
  role,
  index,
) {
  const slideNormalized = slide.normalizedText || normalizePtBr(slide.text);
  const slideTokens = tokenizePtBr(slideNormalized);

  const tokenCoverage = computeTokenCoverage(transcriptTokens, slideTokens);
  const { bestWindow, openingMatch } = computeWindowSimilarity(
    normalizedTranscript,
    transcriptTokens,
    slideTokens,
  );

  // Para próximo/refrão, o início da frase tem peso extra porque transições abrem o bloco.
  const composite =
    role === 'current'
      ? tokenCoverage * 0.5 + bestWindow * 0.4 + openingMatch * 0.1
      : tokenCoverage * 0.4 + bestWindow * 0.35 + openingMatch * 0.25;

  const metrics = {
    tokenCoverage: round3(tokenCoverage),
    windowSimilarity: round3(bestWindow),
    openingMatch: round3(openingMatch),
    composite: round3(clamp01(composite)),
  };

  return {
    index,
    code: slide.code,
    role,
    score: metrics.composite,
    metrics,
  };
}

/**
 * Núcleo puro e determinístico de decisão para avanço automático por voz.
 * @param {string} transcript
 * @param {{
 *   slides: Array<object>,
 *   currentIndex: number,
 *   controlMode: 'auto' | 'manual',
 *   lastTransitionAt: number,
 *   pendingMatch: object | null,
 *   now: number,
 *   isFinal?: boolean
 * }} state
 * @param {Partial<typeof DEFAULT_MATCHER_CONFIG>} [config]
 */
export function matchSlide(transcript, state, config = {}) {
  const cfg = { ...DEFAULT_MATCHER_CONFIG, ...config };
  const normalizedTranscript = normalizePtBr(transcript);
  const transcriptTokens = normalizedTranscript ? normalizedTranscript.split(' ') : [];
  const slides = Array.isArray(state.slides) ? state.slides : [];

  const safeCurrentIndex =
    slides.length === 0
      ? 0
      : Math.max(0, Math.min(state.currentIndex, slides.length - 1));
  const currentSlide = slides[safeCurrentIndex] ?? null;

  if (slides.length === 0 || !currentSlide) {
    return {
      action: 'ignore',
      targetIndex: 0,
      targetSlideCode: null,
      reasonCode: 'NO_SLIDES',
      reasonText: 'Nenhum slide carregado na música atual.',
      normalizedTranscript,
      scores: [],
      nextPending: null,
    };
  }

  if (state.controlMode === 'manual') {
    return {
      action: 'ignore',
      targetIndex: safeCurrentIndex,
      targetSlideCode: currentSlide.code,
      reasonCode: 'MANUAL_MODE',
      reasonText: 'Modo MANUAL ativo — transcrição registrada apenas para monitoramento.',
      normalizedTranscript,
      scores: [],
      nextPending: null,
    };
  }

  if (
    transcriptTokens.length < cfg.minWords ||
    normalizedTranscript.length < cfg.minChars
  ) {
    return {
      action: 'ignore',
      targetIndex: safeCurrentIndex,
      targetSlideCode: currentSlide.code,
      reasonCode: 'TRANSCRIPT_TOO_SHORT',
      reasonText: `Trecho curto demais (${transcriptTokens.length} palavra(s), ${normalizedTranscript.length} car.) — mínimo ${cfg.minWords} palavras / ${cfg.minChars} car.`,
      normalizedTranscript,
      scores: [],
      nextPending: prunePending(state.pendingMatch, state.now, cfg.debounceWindowMs),
    };
  }

  const candidates = selectLocalCandidates(slides, safeCurrentIndex);
  const scores = candidates
    .map((c) =>
      scoreSlideCandidate(
        normalizedTranscript,
        transcriptTokens,
        c.block,
        c.role,
        c.index,
      ),
    )
    .sort((a, b) => b.score - a.score);

  const currentScoreObj = scores.find((s) => s.role === 'current');
  const currentScore = currentScoreObj?.score ?? 0;

  const elapsedSinceTransition = state.now - (state.lastTransitionAt || 0);
  if (state.lastTransitionAt > 0 && elapsedSinceTransition < cfg.cooldownMs) {
    const remaining = Math.max(0, cfg.cooldownMs - elapsedSinceTransition);
    return {
      action: 'stay',
      targetIndex: safeCurrentIndex,
      targetSlideCode: currentSlide.code,
      reasonCode: 'COOLDOWN_ACTIVE',
      reasonText: `Segurando em ${currentSlide.code}: cooldown ativo (${remaining} ms restantes).`,
      normalizedTranscript,
      scores,
      nextPending: null,
    };
  }

  const challengers = scores.filter((s) => s.role !== 'current');
  if (challengers.length === 0) {
    return {
      action: 'stay',
      targetIndex: safeCurrentIndex,
      targetSlideCode: currentSlide.code,
      reasonCode: 'NO_CHALLENGER',
      reasonText: `Segurando em ${currentSlide.code}: não há próximo slide nem refrão distinto na janela local.`,
      normalizedTranscript,
      scores,
      nextPending: null,
    };
  }

  const bestChallenger = challengers[0];

  if (currentScore >= bestChallenger.score) {
    return {
      action: 'stay',
      targetIndex: safeCurrentIndex,
      targetSlideCode: currentSlide.code,
      reasonCode: 'CURRENT_BEST',
      reasonText: `Segurando em ${currentSlide.code}: atual (${pct(currentScore)}) segue melhor ou empatado com ${bestChallenger.code} (${pct(bestChallenger.score)}).`,
      normalizedTranscript,
      scores,
      nextPending: null,
    };
  }

  if (bestChallenger.score < cfg.minConfidence) {
    return {
      action: 'stay',
      targetIndex: safeCurrentIndex,
      targetSlideCode: currentSlide.code,
      reasonCode: 'BELOW_THRESHOLD',
      reasonText: `Segurando em ${currentSlide.code}: melhor candidato ${bestChallenger.code} (${pct(bestChallenger.score)}) abaixo do mínimo (${pct(cfg.minConfidence)}).`,
      normalizedTranscript,
      scores,
      nextPending: null,
    };
  }

  const margin = bestChallenger.score - currentScore;
  if (margin < cfg.hysteresisMargin) {
    return {
      action: 'stay',
      targetIndex: safeCurrentIndex,
      targetSlideCode: currentSlide.code,
      reasonCode: 'INSUFFICIENT_MARGIN',
      reasonText: `Segurando em ${currentSlide.code}: vantagem de ${bestChallenger.code} (${pct(margin)}) menor que a histerese (${pct(cfg.hysteresisMargin)}).`,
      normalizedTranscript,
      scores,
      nextPending: null,
    };
  }

  const activePending = prunePending(state.pendingMatch, state.now, cfg.debounceWindowMs);
  const nextPending =
    activePending && activePending.targetIndex === bestChallenger.index
      ? {
          targetIndex: bestChallenger.index,
          targetCode: bestChallenger.code,
          hits: activePending.hits + 1,
          firstSeenAt: activePending.firstSeenAt,
          lastSeenAt: state.now,
          lastScore: bestChallenger.score,
        }
      : {
          targetIndex: bestChallenger.index,
          targetCode: bestChallenger.code,
          hits: 1,
          firstSeenAt: state.now,
          lastSeenAt: state.now,
          lastScore: bestChallenger.score,
        };

  const fastTrackFinal =
    Boolean(state.isFinal) && bestChallenger.score >= cfg.highConfidenceFinal;

  if (!fastTrackFinal && nextPending.hits < cfg.confirmHits) {
    return {
      action: 'stay',
      targetIndex: safeCurrentIndex,
      targetSlideCode: currentSlide.code,
      reasonCode: 'PENDING_CONFIRMATION',
      reasonText: `Aguardando confirmação para ${bestChallenger.code} (${nextPending.hits}/${cfg.confirmHits} hit(s), score ${pct(bestChallenger.score)}, margem +${pct(margin)}).`,
      normalizedTranscript,
      scores,
      nextPending,
    };
  }

  const reasonCode = fastTrackFinal
    ? 'HIGH_CONFIDENCE_FINAL'
    : bestChallenger.role === 'chorus'
      ? 'MATCH_CHORUS'
      : 'MATCH_NEXT';

  const roleLabel = bestChallenger.role === 'chorus' ? 'refrão' : 'próximo slide';
  const reasonText = fastTrackFinal
    ? `Avançou para ${bestChallenger.code} (${roleLabel}): transcrição final de alta confiança (${pct(bestChallenger.score)}, margem +${pct(margin)}).`
    : `Avançou para ${bestChallenger.code} (${roleLabel}): ${nextPending.hits} hit(s) consistentes (${pct(bestChallenger.score)}, margem +${pct(margin)} sobre ${currentSlide.code}).`;

  return {
    action: 'advance',
    targetIndex: bestChallenger.index,
    targetSlideCode: bestChallenger.code,
    reasonCode,
    reasonText,
    normalizedTranscript,
    scores,
    nextPending: null,
  };
}

function prunePending(pending, now, windowMs) {
  if (!pending) return null;
  if (now - pending.lastSeenAt > windowMs) return null;
  return pending;
}

function clamp01(value) {
  if (Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function pct(value) {
  return `${Math.round(value * 100)}%`;
}

// ================= MODO TELEPROMPTER (MATCHER LINHA A LINHA + KARAOKÊ) =================

/**
 * Palavras funcionais curtas em pt-BR (stopwords) que não devem disparar match
 * isoladamente em ambientes ruidosos (proteção contra falsos positivos).
 */
const PT_BR_STOPWORDS = new Set([
  'a', 'o', 'as', 'os', 'e', 'de', 'da', 'do', 'das', 'dos',
  'em', 'na', 'no', 'nas', 'nos', 'um', 'uma', 'uns', 'umas',
  'que', 'se', 'me', 'te', 'ao', 'aos', 'por', 'pro', 'pra',
]);

/**
 * Verifica se um token normalizado é uma palavra-chave relevante (não-stopword).
 * @param {string} token
 * @returns {boolean}
 */
function isContentToken(token) {
  if (!token) return false;
  if (PT_BR_STOPWORDS.has(token)) return false;
  return token.length >= 2;
}

/**
 * Compara dois tokens normalizados ignorando acentos, caixa e pequenas variações fuzzy.
 * Para palavras muito curtas (<= 2 chars), exige igualdade exata.
 * @param {string} a
 * @param {string} b
 * @param {number} [threshold=0.72]
 * @returns {number} similaridade 0..1 ou 0 se abaixo do limiar
 */
function tokenFuzzyScore(a, b, threshold = 0.72) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen <= 2) return 0;
  const sim = levenshteinSimilarity(a, b);
  return sim >= threshold ? sim : 0;
}

/**
 * Extrai uma janela deslizante das últimas `maxWords` palavras do transcript,
 * evitando que ruído acumulado no início derrube a pontuação.
 * @param {string} transcript
 * @param {number} [maxWords=10]
 * @returns {string}
 */
export function extractTranscriptTail(transcript, maxWords = 10) {
  const tokens = tokenizePtBr(transcript);
  if (tokens.length === 0) return '';
  const limit = Math.max(1, Math.floor(maxWords) || 10);
  return tokens.slice(-limit).join(' ');
}

/**
 * Divide uma linha de letra preservando espaços e pontuação originais por palavra.
 * @param {string} lineText
 * @returns {string[]}
 */
export function splitLineWords(lineText) {
  const trimmed = String(lineText ?? '').trim();
  if (!trimmed) return [];
  return trimmed.split(/\s+/).filter(Boolean);
}

/**
 * Verifica se a linha ativa já teve >= 85% das palavras pintadas e a última
 * palavra foi atingida (facilitando a transição imediata para a próxima linha).
 * @param {string} lineText
 * @param {number} wordIndex índice 0-based da última palavra pintada
 * @param {number} [minRatio=0.85]
 * @returns {boolean}
 */
export function isKaraokeLineComplete(lineText, wordIndex, minRatio = 0.85) {
  const words = splitLineWords(lineText);
  if (words.length === 0) return false;
  if (wordIndex < words.length - 1) return false;
  const paintedCount = Math.min(words.length, Math.max(0, wordIndex + 1));
  return paintedCount / words.length >= minRatio;
}

/**
 * Calcula o índice (0-based, inclusivo) da última palavra pintada na linha ativa
 * com avanço monotônico e janela de cauda tolerante a ruído.
 *
 * Regras anti-ruído:
 * - Usa apenas as últimas `tailWords` (padrão 10, faixa 8–12) palavras ouvidas.
 * - Palavras genéricas curtas ("a", "o", "de", "e", ...) não avançam isoladas:
 *   precisam estar em sequência com outra palavra ou após o cursor já iniciado.
 * - Avança monotonicamente (nunca "despinta" palavras já cantadas).
 *
 * @param {string} lineText
 * @param {string} transcript
 * @param {number} [currentWordIndex=-1]
 * @param {{ tailWords?: number, fuzzyThreshold?: number }} [options]
 * @returns {number}
 */
export function computeKaraokeWordIndex(
  lineText,
  transcript,
  currentWordIndex = -1,
  options = {},
) {
  const displayWords = splitLineWords(lineText);
  if (displayWords.length === 0) return -1;

  const baseCursor = Number.isInteger(currentWordIndex)
    ? Math.max(-1, Math.min(currentWordIndex, displayWords.length - 1))
    : -1;

  const tailWords = Math.max(8, Math.min(12, Number(options.tailWords) || 10));
  const fuzzyThreshold = Number(options.fuzzyThreshold) || 0.72;

  const tailTokens = tokenizePtBr(transcript).slice(-tailWords);
  if (tailTokens.length === 0) return baseCursor;

  // Mapeia cada palavra exibida para seu token normalizado (ignora acentos/pontuação)
  const lineTokens = displayWords.map((w) => normalizePtBr(w).replace(/\s+/g, ''));

  const tokensMatch = (lTok, tTok) => {
    if (!lTok || !tTok) return false;
    return tokenFuzzyScore(lTok, tTok, fuzzyThreshold) > 0;
  };

  let bestCursor = baseCursor;

  // Busca melhor alinhamento progressivo a partir de qualquer ponto da janela de cauda
  for (let startT = 0; startT < tailTokens.length; startT++) {
    let lIdx = Math.max(0, baseCursor + 1);
    if (lIdx >= lineTokens.length) break;

    let tIdx = startT;
    let cursor = baseCursor;
    let matchedCount = 0;
    let matchedContentCount = 0;
    let firstMatchInRun = -1;

    // 1) Se ainda estamos antes do primeiro match da run, permite pular palavras iniciais
    //    apenas se encontrarmos uma âncora confiável:
    //    - palavra-chave imediatamente em (baseCursor + 1), ou
    //    - palavra-chave após apenas stopwords não ouvidas, ou
    //    - >= 2 palavras consecutivas da linha em sequência no transcript.
    let anchorL = -1;
    for (let candL = lIdx; candL < lineTokens.length; candL++) {
      if (!tokensMatch(lineTokens[candL], tailTokens[tIdx])) continue;

      const isStopword = !isContentToken(lineTokens[candL]);
      const onlyStopwordsSkipped = lineTokens
        .slice(lIdx, candL)
        .every((tok) => !isContentToken(tok));
      const hasNextPair =
        candL + 1 < lineTokens.length &&
        tIdx + 1 < tailTokens.length &&
        tokensMatch(lineTokens[candL + 1], tailTokens[tIdx + 1]);

      if (hasNextPair) {
        anchorL = candL;
        break;
      }

      if (!isStopword && (candL === baseCursor + 1 || onlyStopwordsSkipped)) {
        anchorL = candL;
        break;
      }

      // Se já estamos no meio da linha (cursor >= 0), permite tolerar 1 palavra perdida no STT
      if (baseCursor >= 0 && !isStopword && candL - baseCursor <= 2) {
        anchorL = candL;
        break;
      }
    }

    if (anchorL < 0) continue;

    // 2) A partir da âncora, avança casando palavras da linha com a cauda do transcript
    //    (permite pular no máximo 1 palavra da linha se o STT comeu uma sílaba,
    //    ou 1 palavra extra de ruído no meio do transcript).
    lIdx = anchorL;
    firstMatchInRun = anchorL;

    while (lIdx < lineTokens.length && tIdx < tailTokens.length) {
      if (tokensMatch(lineTokens[lIdx], tailTokens[tIdx])) {
        if (isContentToken(lineTokens[lIdx])) matchedContentCount++;
        matchedCount++;
        cursor = lIdx;
        lIdx++;
        tIdx++;
        continue;
      }

      // Tolera 1 palavra de ruído inserida no meio do transcript
      if (
        tIdx + 1 < tailTokens.length &&
        tokensMatch(lineTokens[lIdx], tailTokens[tIdx + 1])
      ) {
        tIdx++;
        continue;
      }

      // Tolera 1 palavra da linha perdida pelo STT se a próxima já casar
      if (
        lIdx + 1 < lineTokens.length &&
        tokensMatch(lineTokens[lIdx + 1], tailTokens[tIdx]) &&
        (isContentToken(lineTokens[lIdx + 1]) ||
          (lIdx + 2 < lineTokens.length &&
            tIdx + 1 < tailTokens.length &&
            tokensMatch(lineTokens[lIdx + 2], tailTokens[tIdx + 1])))
      ) {
        lIdx++;
        continue;
      }

      break;
    }

    // Proteção final: se só houve 1 palavra curta/stopword casada sem sequência, ignora
    const validRun =
      matchedContentCount >= 1 || matchedCount >= 2 || (firstMatchInRun === baseCursor + 1 && matchedCount >= 2);

    if (validRun && cursor > bestCursor) {
      bestCursor = cursor;
    }
  }

  return Math.max(baseCursor, bestCursor);
}

/**
 * Parâmetros padrão calibrados para rolagem linha a linha no modo Teleprompter.
 */
export const LINE_MATCHER_VERSION = 4;

export const DEFAULT_LINE_MATCHER_CONFIG = {
  version: LINE_MATCHER_VERSION,
  minWords: 2,
  minChars: 5,
  minConfidence: 0.54,
  hysteresisMargin: 0.08,
  lookAheadLines: 4,
  tailWindowWords: 10,
  cooldownMs: 750,
  consecutiveCooldownMs: 400,
  confirmHits: 2,
  immediateNextConfirmHits: 1,
  immediateNextMinCoverage: 0.72,
  recoveryMinConfidence: 0.66,
  recoveryMinCoverage: 0.7,
  recoveryMinContentWords: 2,
  recoveryFastTrackScore: 0.74,
  recoveryFastTrackFinal: 0.68,
  debounceWindowMs: 2200,
  highConfidenceFinal: 0.76,
  highConfidenceInterim: 0.7,
  chorusRepeatMinConfidence: 0.68,
  blockJumpMinConfidence: 0.74,
  blockJumpMinContentWords: 2,
  blockJumpMinCoverage: 0.65,
};

/**
 * Retorna o código lógico base de um bloco (ex.: "V2.2" -> "V2", "C1.3" -> "C1").
 * @param {string} code
 * @returns {string}
 */
export function getBaseBlockCode(code) {
  const raw = String(code ?? '').trim().toUpperCase();
  if (!raw) return 'V1';
  return raw.replace(/\.\d+$/, '');
}

/**
 * Achata os slides de uma música em uma lista contínua de linhas com metadados
 * de bloco lógico (para agrupar estrofes, destacar refrão e voltar ao início do bloco).
 * @param {Array<object>} slides
 */
export function flattenSlidesToLines(slides) {
  if (!Array.isArray(slides) || slides.length === 0) return [];
  const result = [];
  let prevBaseCode = null;
  let prevType = null;
  let currentBlockStart = 0;

  slides.forEach((slide, slideIndex) => {
    const code = String(slide?.code ?? `V${slideIndex + 1}`).trim().toUpperCase();
    const baseBlockCode = getBaseBlockCode(code);
    const blockType = slide?.type ?? 'verse';
    const blockLabel = String(slide?.label ?? code).trim();
    const isSameLogicalBlock = baseBlockCode === prevBaseCode && blockType === prevType;

    if (!isSameLogicalBlock) {
      currentBlockStart = result.length;
      prevBaseCode = baseBlockCode;
      prevType = blockType;
    }

    const rawLines = Array.isArray(slide?.lines) && slide.lines.length > 0
      ? slide.lines
      : String(slide?.text ?? '').split(/\r?\n/);

    rawLines
      .map((l) => String(l ?? '').trim())
      .filter(Boolean)
      .forEach((text, lineInSlide) => {
        result.push({
          lineIndex: result.length,
          slideIndex,
          lineInSlide,
          blockCode: code,
          baseBlockCode,
          blockType,
          blockLabel,
          isSlideStart: lineInSlide === 0,
          isLogicalBlockStart: !isSameLogicalBlock && lineInSlide === 0,
          blockStartLineIndex: currentBlockStart,
          text,
          normalizedText: normalizePtBr(text),
        });
      });
  });

  return result;
}

/**
 * Seleciona candidatos locais para o matcher linha a linha:
 * - linha atual ('current')
 * - próximas 1..lookAheadLines linhas ('next', padrão 4 para auto-recuperação)
 * - primeira linha do refrão principal ('chorus_repeat', inclusive se já passou, para repetir o refrão)
 * - início do bloco atual quando estamos dentro de um refrão/bloco longo ('chorus_repeat' / 'block_start')
 */
export function selectLineCandidates(lines, currentLineIndex, lookAheadLines = 4) {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const safeCurrent = Math.max(0, Math.min(currentLineIndex, lines.length - 1));
  const candidates = [];
  const seen = new Set();

  const push = (lineIndex, role) => {
    if (lineIndex < 0 || lineIndex >= lines.length || seen.has(lineIndex)) return;
    seen.add(lineIndex);
    candidates.push({
      index: lineIndex,
      line: lines[lineIndex],
      role,
    });
  };

  push(safeCurrent, 'current');

  const maxNext = Math.min(lines.length - 1, safeCurrent + Math.max(1, Math.floor(lookAheadLines)));
  for (let i = safeCurrent + 1; i <= maxNext; i++) {
    push(i, 'next');
  }

  // Primeira linha do refrão principal (permite voltar ao início do refrão ao cantá-lo de novo)
  const firstChorus = lines.find((l) => l.blockType === 'chorus');
  if (firstChorus && firstChorus.lineIndex !== safeCurrent) {
    push(firstChorus.lineIndex, 'chorus_repeat');
  }

  // Se estiver no meio/fim de um bloco de refrão diferente do primeiro, também monitora o início dele
  const currentLine = lines[safeCurrent];
  if (
    currentLine &&
    currentLine.blockType === 'chorus' &&
    currentLine.blockStartLineIndex !== safeCurrent
  ) {
    push(currentLine.blockStartLineIndex, 'chorus_repeat');
  }

  // Monitora início do bloco atual caso não seja um refrão (ex.: repetição espontânea da estrofe)
  if (
    currentLine &&
    currentLine.blockType !== 'chorus' &&
    currentLine.blockStartLineIndex !== safeCurrent
  ) {
    push(currentLine.blockStartLineIndex, 'block_start');
  }

  // Monitora a primeira linha da música e a abertura de cada bloco/estrofe lógico
  // (permite pular/voltar automaticamente quando a banda repete ou muda a ordem sem avisar).
  if (lines.length > 0 && lines[0].lineIndex !== safeCurrent) {
    push(lines[0].lineIndex, currentLine?.blockStartLineIndex === 0 ? 'block_start' : 'block_jump');
  }

  for (const line of lines) {
    if (!line.isLogicalBlockStart || line.lineIndex === safeCurrent) continue;
    push(
      line.lineIndex,
      line.blockType === 'chorus'
        ? 'chorus_repeat'
        : line.lineIndex === currentLine?.blockStartLineIndex
          ? 'block_start'
          : 'block_jump',
    );
  }

  return candidates;
}

/**
 * Calcula recall ponderado de palavras-chave da linha dentro da janela de cauda,
 * sem penalizar severamente palavras extras de ruído fora da música.
 */
function computeKeywordRecall(lineTokens, tailTokens) {
  if (lineTokens.length === 0 || tailTokens.length === 0) {
    return {
      weightedRecall: 0,
      contentRecall: 0,
      matchedContentCount: 0,
      totalContentCount: 0,
      matchedTotalCount: 0,
    };
  }

  const usedTail = new Set();
  let weightSum = 0;
  let matchedWeight = 0;
  let totalContentCount = 0;
  let matchedContentCount = 0;
  let matchedTotalCount = 0;

  for (const lTok of lineTokens) {
    const isContent = isContentToken(lTok);
    const weight = isContent ? 1.0 : 0.35;
    weightSum += weight;
    if (isContent) totalContentCount++;

    let bestSim = 0;
    let bestT = -1;
    // Prefere ocorrências mais recentes em caso de empate
    for (let t = tailTokens.length - 1; t >= 0; t--) {
      if (usedTail.has(t)) continue;
      const sim = tokenFuzzyScore(lTok, tailTokens[t], 0.72);
      if (sim > bestSim) {
        bestSim = sim;
        bestT = t;
        if (sim === 1) break;
      }
    }

    if (bestSim > 0 && bestT >= 0) {
      usedTail.add(bestT);
      matchedWeight += weight * bestSim;
      matchedTotalCount++;
      if (isContent) matchedContentCount++;
    }
  }

  return {
    weightedRecall: weightSum > 0 ? clamp01(matchedWeight / weightSum) : 0,
    contentRecall:
      totalContentCount > 0
        ? clamp01(matchedContentCount / totalContentCount)
        : matchedTotalCount / lineTokens.length,
    matchedContentCount,
    totalContentCount,
    matchedTotalCount,
  };
}

/**
 * Encontra a melhor janela contígua da cauda do transcript contra qualquer trecho
 * da linha (protege tanto contra ruído ANTES da letra quanto contra parciais no meio da linha).
 */
function findBestSpanMatch(tailTokens, lineTokens, lineNorm) {
  if (tailTokens.length === 0 || lineTokens.length === 0) {
    return {
      bestSpan: 0,
      openingMatch: 0,
      spanPrecision: 0,
      recencyBonus: 0,
    };
  }

  let bestSpan = 0;
  let openingMatch = 0;
  let bestSpanPrecision = 0;
  let bestRecency = 0;

  const maxStart = tailTokens.length - 1;

  // Caso A: tail >= line -> procura melhor janela de tamanho lineTokens.length (com leve bônus de recência)
  if (tailTokens.length >= lineTokens.length) {
    const winLen = lineTokens.length;
    const maxTailStart = tailTokens.length - winLen;
    for (let i = 0; i <= maxTailStart; i++) {
      const sliceTokens = tailTokens.slice(i, i + winLen);
      const sliceNorm = sliceTokens.join(' ');
      const dice = bigramDiceSimilarity(sliceNorm, lineNorm);
      const lev = levenshteinSimilarity(sliceNorm, lineNorm);
      const raw = dice * 0.55 + lev * 0.45;
      const recency = maxTailStart > 0 ? i / maxTailStart : 1;
      const cov = computeTokenCoverage(sliceTokens, lineTokens);
      if (raw + recency * 0.03 > bestSpan + bestRecency * 0.03) {
        bestSpan = raw;
        openingMatch = Math.max(openingMatch, raw);
        bestSpanPrecision = cov;
        bestRecency = recency;
      }
    }
  }

  // Caso B: ruído antes + trecho parcial da linha (ex.: "fala pessoal pega o cabo creio que tu es")
  // ou parcial no meio da linha (ex.: "ha outro igual a")
  const minSubLen = Math.min(2, tailTokens.length, lineTokens.length);
  const maxSubLen = Math.min(tailTokens.length, lineTokens.length);
  for (let len = minSubLen; len <= maxSubLen; len++) {
    const maxTailStart = tailTokens.length - len;
    const maxLineStart = lineTokens.length - len;

    // Foca especialmente nas janelas que chegam perto do final do transcript (mais recentes)
    for (let tStart = Math.max(0, maxTailStart - 3); tStart <= maxTailStart; tStart++) {
      const tSlice = tailTokens.slice(tStart, tStart + len);
      const tSliceNorm = tSlice.join(' ');
      const recency = maxStart > 0 ? (tStart + len - 1) / maxStart : 1;

      for (let lStart = 0; lStart <= maxLineStart; lStart++) {
        const lSlice = lineTokens.slice(lStart, lStart + len);
        const lSliceNorm = lSlice.join(' ');
        const dice = bigramDiceSimilarity(tSliceNorm, lSliceNorm);
        const lev = levenshteinSimilarity(tSliceNorm, lSliceNorm);
        const raw = dice * 0.55 + lev * 0.45;
        // Só pontua bem janelas curtas quando representam boa parte da linha ou alta exatidão
        const lengthFactor = 0.72 + 0.28 * (len / lineTokens.length);
        const weighted = raw * lengthFactor;

        if (lStart === 0 || lStart === 1) {
          const openWeight = lStart === 0 ? 1 : 0.9;
          openingMatch = Math.max(openingMatch, raw * openWeight);
        }

        if (weighted + recency * 0.03 > bestSpan + bestRecency * 0.03) {
          bestSpan = weighted;
          bestSpanPrecision = computeTokenCoverage(tSlice, lineTokens);
          bestRecency = recency;
        }
      }
    }
  }

  return {
    bestSpan: clamp01(bestSpan),
    openingMatch: clamp01(openingMatch),
    spanPrecision: clamp01(bestSpanPrecision),
    recencyBonus: bestRecency * 0.03,
  };
}

function scoreLineCandidate(tailTokens, line, role, index) {
  const lineNorm = line.normalizedText || normalizePtBr(line.text);
  const lineTokens = tokenizePtBr(lineNorm);

  if (lineTokens.length === 0 || tailTokens.length === 0) {
    return {
      index,
      slideIndex: line.slideIndex,
      code: line.blockCode,
      role,
      score: 0,
      metrics: {
        tokenCoverage: 0,
        keywordRecall: 0,
        matchedContentCount: 0,
        totalContentCount: 0,
        windowSimilarity: 0,
        openingMatch: 0,
        composite: 0,
      },
    };
  }

  const recall = computeKeywordRecall(lineTokens, tailTokens);
  const { bestSpan, openingMatch, spanPrecision, recencyBonus } = findBestSpanMatch(
    tailTokens,
    lineTokens,
    lineNorm,
  );

  // Proteção contra ruído feito apenas de palavras genéricas curtas ("a", "o", "de", "e").
  if (recall.totalContentCount > 0 && recall.matchedContentCount === 0) {
    const capped = Math.min(0.25, bestSpan * 0.35);
    return {
      index,
      slideIndex: line.slideIndex,
      code: line.blockCode,
      role,
      score: round3(capped),
      metrics: {
        tokenCoverage: round3(recall.weightedRecall),
        keywordRecall: round3(recall.weightedRecall),
        matchedContentCount: 0,
        totalContentCount: recall.totalContentCount,
        windowSimilarity: round3(bestSpan),
        openingMatch: round3(openingMatch),
        composite: round3(capped),
      },
    };
  }

  // Prioriza cobertura/recall das palavras-chave da letra dentro da janela de cauda,
  // sem penalizar severamente palavras extras de ruído fora da música.
  const effectiveCoverage = Math.max(recall.weightedRecall, spanPrecision * 0.88);
  const compositeRaw =
    role === 'current'
      ? recall.weightedRecall * 0.44 +
        bestSpan * 0.34 +
        openingMatch * 0.1 +
        spanPrecision * 0.12
      : recall.weightedRecall * 0.44 +
        bestSpan * 0.3 +
        openingMatch * 0.16 +
        spanPrecision * 0.1 +
        recencyBonus;

  const metrics = {
    tokenCoverage: round3(effectiveCoverage),
    keywordRecall: round3(recall.weightedRecall),
    matchedContentCount: recall.matchedContentCount,
    totalContentCount: recall.totalContentCount,
    windowSimilarity: round3(bestSpan),
    openingMatch: round3(openingMatch),
    composite: round3(clamp01(compositeRaw)),
  };

  return {
    index,
    slideIndex: line.slideIndex,
    code: line.blockCode,
    role,
    score: metrics.composite,
    metrics,
  };
}

/**
 * Matcher puro linha a linha para o modo Teleprompter (com repetição automática de refrão,
 * janela de cauda tolerante a ruído e auto-recuperação de até +4 linhas à frente).
 *
 * @param {string} transcript
 * @param {{
 *   lines?: Array<object>,
 *   slides?: Array<object>,
 *   currentLineIndex?: number,
 *   controlMode?: 'auto' | 'manual',
 *   lastTransitionAt?: number,
 *   pendingMatch?: object | null,
 *   karaokeLineComplete?: boolean,
 *   now: number,
 *   isFinal?: boolean
 * }} state
 * @param {Partial<typeof DEFAULT_LINE_MATCHER_CONFIG>} [config]
 */
export function matchLine(transcript, state, config = {}) {
  const cfg = { ...DEFAULT_LINE_MATCHER_CONFIG, ...config };
  const tailWindowWords = Math.max(8, Math.min(12, Number(cfg.tailWindowWords) || 10));
  const fullNormalized = normalizePtBr(transcript);
  const fullTokens = fullNormalized ? fullNormalized.split(' ') : [];
  const tailTokens = fullTokens.slice(-tailWindowWords);
  const normalizedTranscript = tailTokens.join(' ');

  const lines =
    Array.isArray(state.lines) && state.lines.length > 0
      ? state.lines
      : flattenSlidesToLines(Array.isArray(state.slides) ? state.slides : []);

  const safeCurrent =
    lines.length === 0
      ? 0
      : Math.max(0, Math.min(Number(state.currentLineIndex) || 0, lines.length - 1));
  const currentLine = lines[safeCurrent] ?? null;

  if (lines.length === 0 || !currentLine) {
    return {
      action: 'ignore',
      targetLineIndex: 0,
      targetSlideIndex: 0,
      targetBlockCode: null,
      reasonCode: 'NO_LINES',
      reasonText: 'Nenhuma linha carregada na música atual.',
      normalizedTranscript,
      scores: [],
      nextPending: null,
    };
  }

  if (state.controlMode === 'manual') {
    return {
      action: 'ignore',
      targetLineIndex: safeCurrent,
      targetSlideIndex: currentLine.slideIndex,
      targetBlockCode: currentLine.blockCode,
      reasonCode: 'MANUAL_MODE',
      reasonText: 'Modo MANUAL ativo — rolagem por voz pausada.',
      normalizedTranscript,
      scores: [],
      nextPending: null,
    };
  }

  if (
    tailTokens.length < cfg.minWords ||
    normalizedTranscript.length < cfg.minChars
  ) {
    return {
      action: 'ignore',
      targetLineIndex: safeCurrent,
      targetSlideIndex: currentLine.slideIndex,
      targetBlockCode: currentLine.blockCode,
      reasonCode: 'TRANSCRIPT_TOO_SHORT',
      reasonText: `Trecho curto demais (${tailTokens.length} palavra(s)) — rolagem pausada.`,
      normalizedTranscript,
      scores: [],
      nextPending: prunePending(state.pendingMatch, state.now, cfg.debounceWindowMs),
    };
  }

  const candidates = selectLineCandidates(lines, safeCurrent, cfg.lookAheadLines);
  const scores = candidates
    .map((c) =>
      scoreLineCandidate(tailTokens, c.line, c.role, c.index),
    )
    .sort((a, b) => {
      if (Math.abs(b.score - a.score) > 0.005) return b.score - a.score;
      // Em empate, prioriza: atual > próxima linha mais próxima > repetição de refrão > retorno/salto de bloco
      const order = { current: 0, next: 1, chorus_repeat: 2, block_start: 3, block_jump: 4 };
      const diff = (order[a.role] ?? 9) - (order[b.role] ?? 9);
      if (diff !== 0) return diff;
      return a.index - b.index;
    });

  const currentScoreObj = scores.find((s) => s.role === 'current');
  const currentScore = currentScoreObj?.score ?? 0;

  const challengers = scores.filter((s) => s.role !== 'current');
  if (challengers.length === 0) {
    return {
      action: 'stay',
      targetLineIndex: safeCurrent,
      targetSlideIndex: currentLine.slideIndex,
      targetBlockCode: currentLine.blockCode,
      reasonCode: 'NO_CHALLENGER',
      reasonText: `Segurando linha ${safeCurrent + 1}: fim da música.`,
      normalizedTranscript,
      scores,
      nextPending: null,
    };
  }

  const bestChallenger = challengers[0];
  const distance = bestChallenger.index - safeCurrent;
  const isImmediateNext =
    bestChallenger.role === 'next' && distance >= 1 && distance <= 2;
  const isRecoveryJump =
    bestChallenger.role === 'next' && distance >= 3 && distance <= 4;
  const isBlockReturn =
    bestChallenger.role === 'block_start' || bestChallenger.role === 'block_jump';
  const isChorusRepeat = bestChallenger.role === 'chorus_repeat';
  const karaokeBoost = Boolean(state.karaokeLineComplete) && isImmediateNext;

  // Cooldown menor para avanço consecutivo (+1/+2); se o karaokê completou a linha,
  // facilita transição imediata na próxima frase.
  const effectiveCooldownMs = karaokeBoost
    ? Math.min(cfg.consecutiveCooldownMs ?? 400, 260)
    : isImmediateNext
      ? (cfg.consecutiveCooldownMs ?? 400)
      : cfg.cooldownMs;
  const elapsedSinceTransition = state.now - (state.lastTransitionAt || 0);
  if (state.lastTransitionAt > 0 && elapsedSinceTransition < effectiveCooldownMs) {
    const remaining = Math.max(0, effectiveCooldownMs - elapsedSinceTransition);
    return {
      action: 'stay',
      targetLineIndex: safeCurrent,
      targetSlideIndex: currentLine.slideIndex,
      targetBlockCode: currentLine.blockCode,
      reasonCode: 'COOLDOWN_ACTIVE',
      reasonText: `Segurando linha ${safeCurrent + 1}: cooldown ativo (${remaining} ms).`,
      normalizedTranscript,
      scores,
      nextPending: null,
    };
  }

  let minThreshold = cfg.minConfidence;
  if (isChorusRepeat) {
    minThreshold = Math.max(cfg.minConfidence, cfg.chorusRepeatMinConfidence);
  } else if (isBlockReturn) {
    minThreshold = Math.max(cfg.minConfidence, cfg.blockJumpMinConfidence ?? 0.74);
  } else if (isRecoveryJump) {
    // Auto-recuperação (+3/+4): exige confiança e cobertura um pouco maiores contra falsos positivos
    minThreshold = Math.max(cfg.minConfidence, cfg.recoveryMinConfidence ?? 0.66);
  } else if (karaokeBoost) {
    minThreshold = Math.max(0.46, cfg.minConfidence - 0.08);
  }

  if (currentScore >= bestChallenger.score) {
    return {
      action: 'stay',
      targetLineIndex: safeCurrent,
      targetSlideIndex: currentLine.slideIndex,
      targetBlockCode: currentLine.blockCode,
      reasonCode: 'CURRENT_BEST',
      reasonText: `Segurando linha ${safeCurrent + 1} (${currentLine.blockCode}): atual (${pct(currentScore)}) segue à frente.`,
      normalizedTranscript,
      scores,
      nextPending: null,
    };
  }

  if (bestChallenger.score < minThreshold) {
    return {
      action: 'stay',
      targetLineIndex: safeCurrent,
      targetSlideIndex: currentLine.slideIndex,
      targetBlockCode: currentLine.blockCode,
      reasonCode: 'BELOW_THRESHOLD',
      reasonText: `Pausado na linha ${safeCurrent + 1}: melhor candidato ${bestChallenger.code} (${pct(bestChallenger.score)}) abaixo de ${pct(minThreshold)}.`,
      normalizedTranscript,
      scores,
      nextPending: null,
    };
  }

  // Proteção adicional de auto-recuperação (+3/+4): exige boa cobertura e >= 2 palavras-chave
  if (isRecoveryJump) {
    const recRecall = bestChallenger.metrics?.keywordRecall ?? 0;
    const recContent = bestChallenger.metrics?.matchedContentCount ?? 0;
    const recTotalContent = bestChallenger.metrics?.totalContentCount ?? 0;
    const minContentRequired = Math.min(
      cfg.recoveryMinContentWords ?? 2,
      Math.max(1, recTotalContent),
    );
    if (
      recRecall < (cfg.recoveryMinCoverage ?? 0.7) ||
      (recTotalContent > 0 && recContent < minContentRequired)
    ) {
      return {
        action: 'stay',
        targetLineIndex: safeCurrent,
        targetSlideIndex: currentLine.slideIndex,
        targetBlockCode: currentLine.blockCode,
        reasonCode: 'RECOVERY_INSUFFICIENT_COVERAGE',
        reasonText: `Segurando linha ${safeCurrent + 1}: salto de recuperação para linha ${bestChallenger.index + 1} sem cobertura suficiente (${pct(recRecall)}).`,
        normalizedTranscript,
        scores,
        nextPending: null,
      };
    }
  }

  // Proteção adicional de retorno/salto de bloco espontâneo (Vídeo 1):
  // exige >= 2 palavras-chave e boa cobertura da abertura da estrofe.
  if (isBlockReturn) {
    const blkRecall = bestChallenger.metrics?.keywordRecall ?? 0;
    const blkContent = bestChallenger.metrics?.matchedContentCount ?? 0;
    const blkTotalContent = bestChallenger.metrics?.totalContentCount ?? 0;
    const minContentRequired = Math.min(
      cfg.blockJumpMinContentWords ?? 2,
      Math.max(1, blkTotalContent),
    );
    if (
      blkRecall < (cfg.blockJumpMinCoverage ?? 0.65) ||
      (blkTotalContent > 0 && blkContent < minContentRequired)
    ) {
      return {
        action: 'stay',
        targetLineIndex: safeCurrent,
        targetSlideIndex: currentLine.slideIndex,
        targetBlockCode: currentLine.blockCode,
        reasonCode: 'BLOCK_JUMP_INSUFFICIENT_COVERAGE',
        reasonText: `Segurando linha ${safeCurrent + 1}: retorno para ${bestChallenger.code} sem palavras-chave suficientes (${blkContent}/${minContentRequired}).`,
        normalizedTranscript,
        scores,
        nextPending: null,
      };
    }
  }

  const effectiveHysteresis = karaokeBoost
    ? Math.min(cfg.hysteresisMargin, 0.04)
    : cfg.hysteresisMargin;
  const margin = bestChallenger.score - currentScore;
  if (margin < effectiveHysteresis) {
    return {
      action: 'stay',
      targetLineIndex: safeCurrent,
      targetSlideIndex: currentLine.slideIndex,
      targetBlockCode: currentLine.blockCode,
      reasonCode: 'INSUFFICIENT_MARGIN',
      reasonText: `Segurando linha ${safeCurrent + 1}: margem de ${bestChallenger.code} (${pct(margin)}) abaixo da histerese.`,
      normalizedTranscript,
      scores,
      nextPending: null,
    };
  }

  const activePending = prunePending(state.pendingMatch, state.now, cfg.debounceWindowMs);
  const nextPending =
    activePending && activePending.targetIndex === bestChallenger.index
      ? {
          targetIndex: bestChallenger.index,
          targetCode: bestChallenger.code,
          hits: activePending.hits + 1,
          firstSeenAt: activePending.firstSeenAt,
          lastSeenAt: state.now,
          lastScore: bestChallenger.score,
        }
      : {
          targetIndex: bestChallenger.index,
          targetCode: bestChallenger.code,
          hits: 1,
          firstSeenAt: state.now,
          lastSeenAt: state.now,
          lastScore: bestChallenger.score,
        };

  const hasClearImmediateCoverage =
    isImmediateNext &&
    (bestChallenger.metrics?.tokenCoverage ?? 0) >= (cfg.immediateNextMinCoverage ?? 0.72);
  const recoveryFastTrack =
    isRecoveryJump &&
    ((Boolean(state.isFinal) &&
      bestChallenger.score >= (cfg.recoveryFastTrackFinal ?? 0.68)) ||
      bestChallenger.score >= (cfg.recoveryFastTrackScore ?? 0.74));
  const blockJumpFastTrack =
    isBlockReturn &&
    bestChallenger.score >= (cfg.blockJumpMinConfidence ?? 0.74) &&
    (bestChallenger.metrics?.matchedContentCount ?? 0) >= (cfg.blockJumpMinContentWords ?? 2);
  const requiredConfirmHits =
    karaokeBoost || hasClearImmediateCoverage || recoveryFastTrack || blockJumpFastTrack
      ? (cfg.immediateNextConfirmHits ?? 1)
      : cfg.confirmHits;

  const fastTrackFinal = Boolean(state.isFinal) && bestChallenger.score >= cfg.highConfidenceFinal;
  const fastTrackInterim =
    !state.isFinal &&
    isImmediateNext &&
    (karaokeBoost ||
      bestChallenger.score >= cfg.highConfidenceInterim ||
      hasClearImmediateCoverage) &&
    margin >= effectiveHysteresis;

  if (
    !fastTrackFinal &&
    !fastTrackInterim &&
    !recoveryFastTrack &&
    !blockJumpFastTrack &&
    nextPending.hits < requiredConfirmHits
  ) {
    return {
      action: 'stay',
      targetLineIndex: safeCurrent,
      targetSlideIndex: currentLine.slideIndex,
      targetBlockCode: currentLine.blockCode,
      reasonCode: 'PENDING_CONFIRMATION',
      reasonText: `Aguardando confirmação para linha ${bestChallenger.index + 1} (${bestChallenger.code}, ${nextPending.hits}/${requiredConfirmHits}).`,
      normalizedTranscript,
      scores,
      nextPending,
    };
  }

  const targetLine = lines[bestChallenger.index];
  const reasonCode =
    bestChallenger.role === 'chorus_repeat'
      ? 'MATCH_CHORUS_REPEAT'
      : bestChallenger.role === 'block_start'
        ? 'MATCH_BLOCK_REPEAT'
        : bestChallenger.role === 'block_jump'
          ? 'MATCH_BLOCK_JUMP'
          : isRecoveryJump
            ? 'MATCH_RECOVERY_LINE'
            : fastTrackFinal
              ? 'HIGH_CONFIDENCE_FINAL'
              : 'MATCH_NEXT_LINE';

  const reasonText =
    bestChallenger.role === 'chorus_repeat'
      ? `Refrão repetido: voltou para o início de ${targetLine.blockCode} ("${targetLine.text}", ${pct(bestChallenger.score)}).`
      : bestChallenger.role === 'block_start'
        ? `Bloco repetido: voltou para o início de ${targetLine.blockCode} ("${targetLine.text}", ${pct(bestChallenger.score)}).`
        : bestChallenger.role === 'block_jump'
          ? `Mudança de ordem: pulou para o início de ${targetLine.blockCode} ("${targetLine.text}", ${pct(bestChallenger.score)}).`
          : isRecoveryJump
            ? `Auto-recuperação: saltou para linha ${targetLine.lineIndex + 1} (${targetLine.blockCode}): "${targetLine.text}" (${pct(bestChallenger.score)}).`
            : `Rolou para linha ${targetLine.lineIndex + 1} (${targetLine.blockCode}): "${targetLine.text}" (${pct(bestChallenger.score)}).`;

  return {
    action: 'advance',
    targetLineIndex: targetLine.lineIndex,
    targetSlideIndex: targetLine.slideIndex,
    targetBlockCode: targetLine.blockCode,
    reasonCode,
    reasonText,
    normalizedTranscript,
    scores,
    nextPending: null,
  };
}
