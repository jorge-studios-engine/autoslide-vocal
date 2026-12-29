import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseLyricsToBlocks } from '../src/engine/lyricsParser.js';
import {
  computeKaraokeWordIndex,
  extractTranscriptTail,
  flattenSlidesToLines,
  isKaraokeLineComplete,
  matchLine,
} from '../src/engine/matcher.js';
import { detectStageCommand } from '../src/engine/stageCommands.js';
import { getLastWords } from '../src/ui/micUi.js';

const worshipSong = parseLyricsToBlocks(`[V1]
Quando o silêncio envolve o lugar
E a madrugada começa a passar
Uma esperança renasce em mim

[C1]
Brilha a luz da manhã sobre nós
Trazendo paz ao coração cansado
Nunca estamos sozinhos aqui

[V2]
Cada passo firme vai nos guiar
Mesmo que o vento tente soprar
A Tua graça sustenta o meu lar
Erguemos juntos a nossa canção
Em adoração ao Rei da glória
Porque Tua fidelidade não muda
O Teu amor nos cerca aqui
E para sempre Te louvaremos

[B1]
Santo é o Senhor dos exércitos
Toda a terra celebra o Teu nome`);

const worshipLines = flattenSlidesToLines(worshipSong);

describe('Teleprompter — matchLine', () => {
  it('avança linha a linha pela voz e pausa quando não há correspondência', () => {
    // Linha 0 -> Linha 1
    const advance1 = matchLine('e a madrugada comeca a passar', {
      lines: worshipLines,
      currentLineIndex: 0,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: null,
      now: 1000,
      isFinal: true,
    });
    assert.equal(advance1.action, 'advance');
    assert.equal(advance1.targetLineIndex, 1);

    // Pausa / instrumental / frase aleatória não deve rolar
    const pauseNoise = matchLine('gloria igreja agora vamos', {
      lines: worshipLines,
      currentLineIndex: 1,
      controlMode: 'auto',
      lastTransitionAt: 1000,
      pendingMatch: null,
      now: 4000,
      isFinal: true,
    });
    assert.equal(pauseNoise.action, 'stay');
    assert.equal(pauseNoise.targetLineIndex, 1);
    assert.equal(pauseNoise.reasonCode, 'BELOW_THRESHOLD');

    // Trecho curto também pausa
    const shortPause = matchLine('hum', {
      lines: worshipLines,
      currentLineIndex: 1,
      controlMode: 'auto',
      lastTransitionAt: 1000,
      pendingMatch: null,
      now: 5000,
      isFinal: false,
    });
    assert.equal(shortPause.action, 'ignore');
    assert.equal(shortPause.targetLineIndex, 1);

    // Retoma canto na linha 2 -> avança normalmente
    const resume = matchLine('uma esperanca renasce em mim', {
      lines: worshipLines,
      currentLineIndex: 1,
      controlMode: 'auto',
      lastTransitionAt: 1000,
      pendingMatch: null,
      now: 6000,
      isFinal: false,
    });
    assert.equal(resume.action, 'advance');
    assert.equal(resume.targetLineIndex, 2);
  });

  it('retorna automaticamente ao início do refrão ao cantar a primeira frase dele novamente', () => {
    const chorusStartIdx = worshipLines.findIndex((l) => l.blockType === 'chorus');
    const chorusEndIdx = chorusStartIdx + 2; // última linha de C1 ("Nunca estamos sozinhos aqui")
    assert.ok(chorusStartIdx > 0);
    assert.equal(worshipLines[chorusEndIdx].blockCode, 'C1');

    const repeat = matchLine('brilha a luz da manha sobre nos', {
      lines: worshipLines,
      currentLineIndex: chorusEndIdx,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: null,
      now: 5000,
      isFinal: true,
    });
    assert.equal(repeat.action, 'advance');
    assert.equal(repeat.reasonCode, 'MATCH_CHORUS_REPEAT');
    assert.equal(repeat.targetLineIndex, chorusStartIdx);
    assert.equal(repeat.targetBlockCode, 'C1');
  });

  it('avança imediatamente (confirmHits=1) em resultados interim para currentLine+1/+2 e respeita cooldown reduzido de 400ms', () => {
    const cura = parseLyricsToBlocks(`[C1]
Creio que Tu és a cura
Creio que és tudo para mim
Creio que Tu és a vida
Creio que não há outro igual a Ti
Jesus, eu preciso de Ti`);
    const curaLines = flattenSlidesToLines(cura);

    // Partial exato da próxima linha imediata (sem esperar 2 hits)
    const step1 = matchLine('Creio que és tudo para mim', {
      lines: curaLines,
      currentLineIndex: 0,
      controlMode: 'auto',
      lastTransitionAt: 1000,
      pendingMatch: null,
      now: 1450, // 450ms depois (>= 400ms)
      isFinal: false,
    });
    assert.equal(step1.action, 'advance');
    assert.equal(step1.targetLineIndex, 1);

    // Bloqueia transição consecutiva abaixo de 400ms
    const tooSoon = matchLine('Creio que Tu és a vida', {
      lines: curaLines,
      currentLineIndex: 1,
      controlMode: 'auto',
      lastTransitionAt: 1450,
      pendingMatch: null,
      now: 1700, // 250ms < 400ms
      isFinal: false,
    });
    assert.equal(tooSoon.action, 'stay');
    assert.equal(tooSoon.reasonCode, 'COOLDOWN_ACTIVE');

    // Trecho parcial no meio da linha currentLine+2 ("há outro igual a") também avança com 1 hit
    const midLineInterim = matchLine('há outro igual a', {
      lines: curaLines,
      currentLineIndex: 1,
      controlMode: 'auto',
      lastTransitionAt: 1450,
      pendingMatch: null,
      now: 1900, // 450ms >= 400ms
      isFinal: false,
    });
    assert.equal(midLineInterim.action, 'advance');
    assert.equal(midLineInterim.targetLineIndex, 3);
  });
});

describe('Comandos de Palco — stageCommands.js', () => {
  it('reconhece "cante isso mais uma vez" e volta ao início do bloco lógico atual (mesmo splitado)', () => {
    const lastV2Line = worshipLines.findLast((l) => l.baseBlockCode === 'V2');
    const firstV2Line = worshipLines.find((l) => l.baseBlockCode === 'V2');
    assert.ok(lastV2Line && firstV2Line);
    assert.notEqual(lastV2Line.slideIndex, firstV2Line.slideIndex); // confirma que V2 foi splitado em 2 slides

    const cmd = detectStageCommand('cante isso mais uma vez', {
      lines: worshipLines,
      currentLineIndex: lastV2Line.lineIndex,
      lastCommandAt: 0,
      now: 5000,
    });
    assert.equal(cmd?.matched, true);
    assert.equal(cmd?.commandType, 'repeat_block');
    assert.equal(cmd?.targetLineIndex, firstV2Line.lineIndex);
    assert.equal(cmd?.targetSlideIndex, firstV2Line.slideIndex);
    assert.equal(cmd?.targetCode, 'V2');
  });

  it('reconhece "volta pro refrão" e pula para a primeira linha de C1', () => {
    const chorusFirst = worshipLines.find((l) => l.blockType === 'chorus');
    const cmd = detectStageCommand('volta pro refrão', {
      lines: worshipLines,
      currentLineIndex: worshipLines.length - 1,
      lastCommandAt: 0,
      now: 5000,
    });
    assert.equal(cmd?.matched, true);
    assert.equal(cmd?.commandType, 'go_chorus');
    assert.equal(cmd?.targetLineIndex, chorusFirst.lineIndex);
    assert.equal(cmd?.targetCode, 'C1');
  });

  it('reconhece "diga isso [frase da música]" com busca fuzzy global', () => {
    const target = worshipLines.find((l) => l.text.includes('Toda a terra celebra'));
    assert.ok(target);

    const cmd = detectStageCommand('diga isso toda a terra selebra o teu nome', {
      lines: worshipLines,
      currentLineIndex: 0,
      lastCommandAt: 0,
      now: 5000,
    });
    assert.equal(cmd?.matched, true);
    assert.equal(cmd?.commandType, 'jump_phrase');
    assert.equal(cmd?.targetLineIndex, target.lineIndex);
    assert.equal(cmd?.targetSlideIndex, target.slideIndex);
  });

  it('reconhece "do começo" e volta para a primeira linha e slide 0', () => {
    const cmd = detectStageCommand('do começo', {
      lines: worshipLines,
      currentLineIndex: worshipLines.length - 1,
      lastCommandAt: 0,
      now: 5000,
    });
    assert.equal(cmd?.matched, true);
    assert.equal(cmd?.commandType, 'go_start');
    assert.equal(cmd?.targetLineIndex, 0);
    assert.equal(cmd?.targetSlideIndex, 0);
  });

  it('aplica cooldown para evitar disparo duplo e respeita enabled=false', () => {
    const blocked = detectStageCommand(
      'mais uma vez',
      {
        lines: worshipLines,
        currentLineIndex: 4,
        lastCommandAt: 4000,
        now: 5000,
      },
      { cooldownMs: 2200 },
    );
    assert.equal(blocked?.matched, false);
    assert.equal(blocked?.blockedByCooldown, true);

    const disabled = detectStageCommand(
      'volta pro refrão',
      {
        lines: worshipLines,
        currentLineIndex: 0,
        lastCommandAt: 0,
        now: 5000,
      },
      { enabled: false },
    );
    assert.equal(disabled, null);
  });
});

describe('getLastWords', () => {
  it('retorna apenas as últimas 3-4 palavras ouvidas', () => {
    assert.equal(getLastWords('quando o silencio envolve o lugar', 4), 'silencio envolve o lugar');
    assert.equal(getLastWords('ola mundo', 4), 'ola mundo');
    assert.equal(getLastWords('   ', 4), '');
  });
});

describe('Karaokê por Voz — computeKaraokeWordIndex', () => {
  it('pinta progressivamente palavra a palavra ("E os anjos clamam, santo"), ignora acentos/fuzzy e mantém avanço monotônico', () => {
    const line = 'E os anjos clamam, santo';
    let idx = -1;

    idx = computeKaraokeWordIndex(line, 'e os', idx);
    assert.equal(idx, 1);

    idx = computeKaraokeWordIndex(line, 'e os anjo', idx);
    assert.equal(idx, 2);

    // Oscilação do interim voltando para "e os" NUNCA deve despintar
    idx = computeKaraokeWordIndex(line, 'e os', idx);
    assert.equal(idx, 2);

    // Ruído fora da música não deve alterar progresso nem despintar
    idx = computeKaraokeWordIndex(line, 'fala pessoal pega o cabo ali na mesa', idx);
    assert.equal(idx, 2);

    idx = computeKaraokeWordIndex(line, 'e os anjos clama', idx);
    assert.equal(idx, 3);
    assert.equal(isKaraokeLineComplete(line, idx), false);

    idx = computeKaraokeWordIndex(line, 'E os anjos clamam, santo!', idx);
    assert.equal(idx, 4);
    assert.equal(isKaraokeLineComplete(line, idx), true);
  });

  it('não pinta palavras quando recebe apenas ruído ou stopwords isoladas', () => {
    const line = 'E os anjos clamam, santo';
    assert.equal(computeKaraokeWordIndex(line, 'fala pessoal pega o cabo ali na mesa', -1), -1);
    assert.equal(computeKaraokeWordIndex(line, 'a o de e em na', -1), -1);
    assert.equal(computeKaraokeWordIndex(line, 'e', -1), -1);
  });

  it('funciona com ruído pesado antes da frase usando janela de cauda', () => {
    const line = 'E os anjos clamam, santo';
    const noisy = 'fala galera liga o som pega o cabo ali na mesa e os anjos clamam';
    assert.equal(computeKaraokeWordIndex(line, noisy, -1), 3);
  });
});

describe('Blindagem contra Ruído no Android — matchLine', () => {
  const cura = parseLyricsToBlocks(`[V1]
Me escutas quando clamo
E acalmas meu coração
Quando as ondas vêm me cercar
Confio em Ti Senhor

[C1]
Creio que Tu és a cura
Creio que és tudo para mim
Creio que Tu és a vida
Creio que não há outro igual a Ti
Jesus, eu preciso de Ti`);
  const curaLines = flattenSlidesToLines(cura);

  it('extrai janela deslizante das últimas palavras com extractTranscriptTail', () => {
    const noisy = 'fala pessoal pega o cabo ali na mesa creio que tu es a cura';
    const tail = extractTranscriptTail(noisy, 10);
    assert.equal(tail, 'cabo ali na mesa creio que tu es a cura');
  });

  it('avança corretamente mesmo com ruído pesado antes da frase cantada', () => {
    const curaIdx = curaLines.findIndex((l) => l.text.includes('Creio que Tu és a cura'));
    assert.ok(curaIdx > 0);

    const res = matchLine('fala pessoal pega o cabo ali na mesa creio que tu es a cura', {
      lines: curaLines,
      currentLineIndex: curaIdx - 1,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: null,
      now: 5000,
      isFinal: false,
    });
    assert.equal(res.action, 'advance');
    assert.equal(res.targetLineIndex, curaIdx);
  });

  it('bloqueia ruído composto apenas por palavras genéricas curtas (a, o, de, e)', () => {
    const res = matchLine('a o de e a o de e', {
      lines: curaLines,
      currentLineIndex: 0,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: null,
      now: 5000,
      isFinal: true,
    });
    assert.equal(res.action, 'stay');
    assert.equal(res.targetLineIndex, 0);
  });

  it('auto-recupera pulando direto para currentLine + 3 quando o cantor avançou durante pico de ruído', () => {
    const curaStart = curaLines.findIndex((l) => l.text.includes('Creio que Tu és a cura'));
    const targetPlus3 = curaStart + 3; // "Creio que não há outro igual a Ti"
    assert.ok(curaLines[targetPlus3].text.includes('não há outro igual a Ti'));

    const res = matchLine('barulho forte agora creio que nao ha outro igual a ti', {
      lines: curaLines,
      currentLineIndex: curaStart,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: null,
      now: 5000,
      isFinal: false,
    });
    assert.equal(res.action, 'advance');
    assert.equal(res.targetLineIndex, targetPlus3);
    assert.equal(res.reasonCode, 'MATCH_RECOVERY_LINE');
  });

  it('exige cobertura maior em salto de recuperação (+3/+4) para evitar falso positivo', () => {
    const curaStart = curaLines.findIndex((l) => l.text.includes('Creio que Tu és a cura'));
    const res = matchLine('igual a', {
      lines: curaLines,
      currentLineIndex: curaStart,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: null,
      now: 5000,
      isFinal: false,
    });
    assert.equal(res.action, 'stay');
    assert.equal(res.targetLineIndex, curaStart);
  });

  it('facilita transição imediata para a próxima linha quando karaokê conclui >= 85% da linha ativa', () => {
    const res = matchLine('E acalmas meu', {
      lines: curaLines,
      currentLineIndex: 0,
      controlMode: 'auto',
      lastTransitionAt: 1000,
      pendingMatch: null,
      karaokeLineComplete: true,
      now: 1300, // 300ms (abaixo dos 400ms normais, mas >= 260ms pós-karaokê completo)
      isFinal: false,
    });
    assert.equal(res.action, 'advance');
    assert.equal(res.targetLineIndex, 1);
  });

  it('Vídeo 1: volta automaticamente para a linha 0 quando o cantor termina a estrofe 1 ("Confio em Ti") e canta o início novamente', () => {
    const video1Song = parseLyricsToBlocks(`[V1]
Me escutas quando clamo e acalma o meu pensar
Quando as ondas vêm me cercar
Eu levanto as minhas mãos
Confio em Ti

[C1]
Creio que Tu és a cura
Creio que és tudo para mim
Creio que Tu és a vida`);
    const v1Lines = flattenSlidesToLines(video1Song);
    const endOfV1 = v1Lines.findIndex((l) => l.text === 'Confio em Ti');
    assert.ok(endOfV1 >= 2);

    // Interim (1 hit) ao voltar espontaneamente para o início da estrofe 1
    const res = matchLine('Me escutas quando clamo e acalma o meu pensar', {
      lines: v1Lines,
      currentLineIndex: endOfV1,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: null,
      now: 5000,
      isFinal: false,
    });
    assert.equal(res.action, 'advance');
    assert.equal(res.targetLineIndex, 0);
    assert.equal(res.reasonCode, 'MATCH_BLOCK_REPEAT');

    // Também funciona se o cantor estiver em outro bloco (ex.: Refrão) e voltar espontaneamente para a estrofe 1
    const inChorus = v1Lines.findIndex((l) => l.text.includes('Creio que és tudo'));
    const crossBlock = matchLine('Me escutas quando clamo e acalma o meu pensar', {
      lines: v1Lines,
      currentLineIndex: inChorus,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: null,
      now: 9000,
      isFinal: false,
    });
    assert.equal(crossBlock.action, 'advance');
    assert.equal(crossBlock.targetLineIndex, 0);
    assert.equal(crossBlock.reasonCode, 'MATCH_BLOCK_JUMP');

    // Ruído curto/apenas 1 palavra-chave não deve disparar salto falso para trás
    const noFalseJump = matchLine('clamo agora', {
      lines: v1Lines,
      currentLineIndex: endOfV1,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: null,
      now: 12000,
      isFinal: false,
    });
    assert.equal(noFalseJump.action, 'stay');
    assert.equal(noFalseJump.targetLineIndex, endOfV1);
  });
});
