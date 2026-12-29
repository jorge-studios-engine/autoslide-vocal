import {
  bigramDiceSimilarity,
  levenshteinSimilarity,
  normalizePtBr,
} from './textNormalize.js';
import { flattenSlidesToLines } from './matcher.js';

/**
 * Configurações padrão do detector de comandos de palco / ministração ao vivo.
 */
export const DEFAULT_STAGE_COMMAND_CONFIG = {
  enabled: true,
  cooldownMs: 2200,
  minQuoteWords: 2,
  minQuoteScore: 0.52,
};

const REPEAT_STRONG_PATTERNS = [
  /\b(?:cante|canta|cantar)\s+isso\s+mais\s+uma\s+vez\b/,
  /\b(?:cante|canta|cantar)\s+mais\s+uma\s+vez\b/,
  /\b(?:cante|canta|cantar)\s+isso\s+de\s+novo\b/,
  /\b(?:cante|canta|cantar)\s+de\s+novo\b/,
  /\brepete\s+isso\b/,
  /\brepete\s+essa\s+(?:parte|estrofe|frase|trecho)\b/,
  /\brepete\s+esse\s+(?:trecho|verso|bloco)\b/,
  /\bvamos\s+repetir\b/,
  /\brepetir\s+(?:essa\s+)?parte\b/,
  /\bvolta\s+essa\s+(?:parte|estrofe|frase)\b/,
  /\bvolta\s+esse\s+(?:trecho|verso|bloco)\b/,
  /\bso\s+essa\s+(?:parte|estrofe)\b/,
];

const REPEAT_SHORT_EXACT_RE =
  /^(?:(?:agora|pessoal|igreja|todos|de\s+novo|vai|vamo|vamos|so|por\s+favor)\s+)*(mais\s+uma\s+vez|canta\s+de\s+novo|cante\s+de\s+novo|repete|repetir|de\s+novo)(?:\s+(?:igreja|pessoal|todos|comigo|agora|vai|por\s+favor))*$/;

const CHORUS_PATTERNS = [
  /\b(?:canta|cante|cantar)\s+(?:o\s+)?(?:refrao|coro)\b/,
  /\b(?:refrao|coro)\s+(?:de\s+novo|mais\s+uma\s+vez)\b/,
  /\b(?:volta|volte|voltar)\s+(?:pro|para\s+o|ao|no)\s+(?:refrao|coro)\b/,
  /\b(?:vamos|vamo|vai|direto|pula|pular)\s+(?:pro|para\s+o|ao)\s+(?:refrao|coro)\b/,
  /\bso\s+o\s+(?:refrao|coro)\b/,
  /^(?:pro|para\s+o)\s+(?:refrao|coro)$/,
];

const START_PATTERNS = [
  /\b(?:volta|volte|voltar)\s+(?:do|pro|para\s+o|ao|no|la\s+no)\s+(?:comeco|inicio)\b/,
  /\b(?:vamos|vamo|vai|comeca|comecar)\s+(?:do|de)\s+(?:comeco|inicio|novo)\b/,
  /\bprimeira\s+estrofe\b/,
  /^(?:(?:agora|pessoal|igreja|todos|vai)\s+)*(do\s+comeco|do\s+inicio|desde\s+o\s+comeco|desde\s+o\s+inicio)(?:\s+(?:agora|de\s+novo|por\s+favor))*$/,
];

const PHRASE_TRIGGER_RE =
  /^(?:(?:e|agora|igreja|pessoal|todos|comigo|vamos|vamo|juntos|entao|pode)\s+)*(diga\s+isso|digam\s+isso|diga\s+comigo|digam\s+comigo|diga|digam|declare\s+isso|declare|declara|declarem|proclame|proclama|cante\s+comigo|canta\s+comigo|cante\s+agora|canta\s+agora|cante|canta|fala\s+comigo|fale\s+comigo|fala|fale)\s+(.+)$/;

const EXPLICIT_QUOTE_TRIGGERS = new Set([
  'diga isso',
  'digam isso',
  'diga comigo',
  'digam comigo',
  'declare isso',
  'declare',
  'declara',
  'declarem',
  'proclame',
  'proclama',
]);

const LEADING_FILLERS_RE = /^(?:assim|comigo|agora|igreja|todos|bem\s+alto|alto|juntos|que)\s+/;

function clamp01(value) {
  if (Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function scorePhraseAgainstText(queryNorm, targetNorm) {
  if (!queryNorm || !targetNorm) return 0;
  if (queryNorm === targetNorm) return 1;
  if (targetNorm.includes(queryNorm) && queryNorm.length >= 6) {
    const ratio = queryNorm.length / Math.max(queryNorm.length, targetNorm.length);
    return round3(clamp01(0.84 + ratio * 0.16));
  }

  const qTokens = queryNorm.split(' ').filter(Boolean);
  const tTokens = targetNorm.split(' ').filter(Boolean);
  if (qTokens.length === 0 || tTokens.length === 0) return 0;

  let tokenHits = 0;
  for (const qt of qTokens) {
    let best = 0;
    for (const tt of tTokens) {
      if (qt === tt) {
        best = 1;
        break;
      }
      if (Math.max(qt.length, tt.length) <= 2) continue;
      const sim = levenshteinSimilarity(qt, tt);
      if (sim > best) best = sim;
    }
    tokenHits += best >= 0.72 ? best : best * 0.2;
  }
  const coverage = tokenHits / qTokens.length;

  const winLen = Math.min(qTokens.length, tTokens.length);
  const maxStart = Math.max(0, tTokens.length - winLen);
  let bestWin = 0;
  for (let i = 0; i <= maxStart; i++) {
    const slice = tTokens.slice(i, i + winLen).join(' ');
    const dice = bigramDiceSimilarity(queryNorm, slice);
    const lev = levenshteinSimilarity(queryNorm, slice);
    const sc = dice * 0.55 + lev * 0.45;
    if (sc > bestWin) bestWin = sc;
  }

  return round3(clamp01(coverage * 0.52 + bestWin * 0.48));
}

function resolveLines(state) {
  if (Array.isArray(state?.lines) && state.lines.length > 0) return state.lines;
  return flattenSlidesToLines(Array.isArray(state?.slides) ? state.slides : []);
}

function getCurrentLine(lines, state) {
  if (lines.length === 0) return null;
  if (Number.isInteger(state?.currentLineIndex)) {
    const safe = Math.max(0, Math.min(state.currentLineIndex, lines.length - 1));
    return lines[safe];
  }
  if (Number.isInteger(state?.currentIndex)) {
    const bySlide = lines.find((l) => l.slideIndex === state.currentIndex);
    if (bySlide) return bySlide;
  }
  return lines[0];
}

function isPartOfCurrentOrNextLyric(norm, lines, currentLine) {
  if (!norm || !currentLine) return false;
  const checkIndices = [currentLine.lineIndex, currentLine.lineIndex + 1];
  for (const idx of checkIndices) {
    const line = lines[idx];
    if (!line) continue;
    if (line.normalizedText.includes(norm)) return true;
  }
  return false;
}

function checkCooldown(now, lastCommandAt, cooldownMs, commandType, phrase) {
  const elapsed = (Number(now) || 0) - (Number(lastCommandAt) || 0);
  if (lastCommandAt > 0 && elapsed < cooldownMs) {
    const remaining = Math.max(0, cooldownMs - elapsed);
    return {
      matched: false,
      blockedByCooldown: true,
      commandType,
      phrase,
      reasonCode: 'STAGE_CMD_COOLDOWN',
      reasonText: `Comando de palco "${phrase}" em cooldown (${remaining} ms restantes).`,
    };
  }
  return null;
}

function findGlobalBestLine(queryRaw, lines, minWords, minScore) {
  const variants = [queryRaw];
  const stripped = queryRaw.replace(LEADING_FILLERS_RE, '').trim();
  if (stripped && stripped !== queryRaw && stripped.split(' ').filter(Boolean).length >= minWords) {
    variants.push(stripped);
  }

  let best = null;
  for (const queryNorm of variants) {
    const qWords = queryNorm.split(' ').filter(Boolean);
    if (qWords.length < minWords || queryNorm.length < 5) continue;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      let score = scorePhraseAgainstText(queryNorm, line.normalizedText);

      // Também avalia par de linhas consecutivas quando a fala cruza uma quebra de linha
      const nextLine = lines[i + 1];
      if (nextLine && qWords.length >= 4) {
        const pairNorm = `${line.normalizedText} ${nextLine.normalizedText}`.trim();
        const pairScore = scorePhraseAgainstText(queryNorm, pairNorm);
        // Só usa o par se a consulta realmente melhorar e tocar a primeira linha
        if (pairScore > score + 0.04) {
          score = pairScore * 0.98;
        }
      }

      if (!best || score > best.score) {
        best = {
          line,
          score: round3(score),
          queryUsed: queryNorm,
        };
      }
    }
  }

  if (!best || best.score < minScore) return null;
  return best;
}

/**
 * Detector inteligente e determinístico de comandos espontâneos de palco/ministração.
 * Deve ser avaliado ANTES do matcher normal de letras para latência zero.
 *
 * @param {string} transcript
 * @param {{
 *   slides?: Array<object>,
 *   lines?: Array<object>,
 *   currentIndex?: number,
 *   currentLineIndex?: number,
 *   lastCommandAt?: number,
 *   now?: number,
 *   isFinal?: boolean
 * }} state
 * @param {Partial<typeof DEFAULT_STAGE_COMMAND_CONFIG>} [config]
 */
export function detectStageCommand(transcript, state = {}, config = {}) {
  const cfg = { ...DEFAULT_STAGE_COMMAND_CONFIG, ...config };
  if (!cfg.enabled) return null;

  const lines = resolveLines(state);
  if (lines.length === 0) return null;

  const norm = normalizePtBr(transcript);
  if (!norm || norm.length < 5) return null;

  const words = norm.split(' ').filter(Boolean);
  const currentLine = getCurrentLine(lines, state);
  const now = Number(state.now) || 0;
  const lastCommandAt = Number(state.lastCommandAt) || 0;

  // 1) Repetir bloco atual ("cante isso mais uma vez", "mais uma vez", "canta de novo", "repete")
  let repeatMatch = null;
  for (const re of REPEAT_STRONG_PATTERNS) {
    const m = norm.match(re);
    if (m) {
      repeatMatch = m[0];
      break;
    }
  }
  if (!repeatMatch && words.length <= 6) {
    const m = norm.match(REPEAT_SHORT_EXACT_RE);
    if (m && !isPartOfCurrentOrNextLyric(norm, lines, currentLine)) {
      repeatMatch = m[1];
    }
  }

  if (repeatMatch && currentLine) {
    const cd = checkCooldown(now, lastCommandAt, cfg.cooldownMs, 'repeat_block', repeatMatch);
    if (cd) return cd;

    const targetIdx = Math.max(0, Math.min(currentLine.blockStartLineIndex ?? 0, lines.length - 1));
    const targetLine = lines[targetIdx];
    const targetCode = targetLine?.baseBlockCode || targetLine?.blockCode || 'V1';
    return {
      matched: true,
      commandType: 'repeat_block',
      phrase: repeatMatch,
      targetLineIndex: targetLine.lineIndex,
      targetSlideIndex: targetLine.slideIndex,
      targetCode,
      score: 1,
      reasonCode: 'STAGE_CMD_REPEAT',
      reasonText: `Comando de palco: "${repeatMatch}" → voltou ao início de ${targetCode}.`,
    };
  }

  // 2) Ir para o refrão ("canta o refrão", "volta pro refrão", "refrão de novo", "vamos pro refrão")
  let chorusMatch = null;
  for (const re of CHORUS_PATTERNS) {
    const m = norm.match(re);
    if (m) {
      chorusMatch = m[0];
      break;
    }
  }
  if (chorusMatch) {
    const firstChorus = lines.find((l) => l.blockType === 'chorus');
    if (firstChorus) {
      const cd = checkCooldown(now, lastCommandAt, cfg.cooldownMs, 'go_chorus', chorusMatch);
      if (cd) return cd;

      const targetCode = firstChorus.baseBlockCode || firstChorus.blockCode || 'C1';
      return {
        matched: true,
        commandType: 'go_chorus',
        phrase: chorusMatch,
        targetLineIndex: firstChorus.lineIndex,
        targetSlideIndex: firstChorus.slideIndex,
        targetCode,
        score: 1,
        reasonCode: 'STAGE_CMD_CHORUS',
        reasonText: `Comando de palco: "${chorusMatch}" → pulou para o início do refrão (${targetCode}).`,
      };
    }
  }

  // 3) Voltar ao início ("do começo", "volta do início")
  let startMatch = null;
  for (const re of START_PATTERNS) {
    const m = norm.match(re);
    if (m) {
      startMatch = m[0];
      break;
    }
  }
  if (startMatch) {
    const cd = checkCooldown(now, lastCommandAt, cfg.cooldownMs, 'go_start', startMatch);
    if (cd) return cd;

    const firstLine = lines[0];
    const targetCode = firstLine.baseBlockCode || firstLine.blockCode || 'V1';
    return {
      matched: true,
      commandType: 'go_start',
      phrase: startMatch,
      targetLineIndex: firstLine.lineIndex,
      targetSlideIndex: firstLine.slideIndex,
      targetCode,
      score: 1,
      reasonCode: 'STAGE_CMD_START',
      reasonText: `Comando de palco: "${startMatch}" → voltou ao início da música (${targetCode}).`,
    };
  }

  // 4) Pular por frase falada ("diga isso [trecho]", "declare [trecho]", "cante [trecho]")
  const phraseMatch = norm.match(PHRASE_TRIGGER_RE);
  if (phraseMatch) {
    const trigger = phraseMatch[1].replace(/\s+/g, ' ').trim();
    const extracted = phraseMatch[2].trim();

    // Para gatilhos curtos como "cante"/"canta", se a frase INTEIRA já é literalmente
    // um verso da música (ex.: "Cante ao Senhor"), prioriza como canto normal.
    if (!EXPLICIT_QUOTE_TRIGGERS.has(trigger)) {
      const literalLine = lines.find((l) => scorePhraseAgainstText(norm, l.normalizedText) >= 0.85);
      if (literalLine) return null;
    }

    const best = findGlobalBestLine(extracted, lines, cfg.minQuoteWords, cfg.minQuoteScore);
    if (best) {
      const cd = checkCooldown(now, lastCommandAt, cfg.cooldownMs, 'jump_phrase', `${trigger} ${extracted}`);
      if (cd) return cd;

      const targetCode = best.line.blockCode || best.line.baseBlockCode || 'V1';
      return {
        matched: true,
        commandType: 'jump_phrase',
        phrase: `${trigger} ${best.queryUsed}`,
        extractedQuery: best.queryUsed,
        targetLineIndex: best.line.lineIndex,
        targetSlideIndex: best.line.slideIndex,
        targetCode,
        score: best.score,
        reasonCode: 'STAGE_CMD_PHRASE',
        reasonText: `Comando de palco: "${trigger} ${best.queryUsed}" → pulou para ${targetCode} ("${best.line.text}", ${Math.round(best.score * 100)}%).`,
      };
    }
  }

  return null;
}
