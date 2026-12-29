import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseLyricsToBlocks } from '../src/engine/lyricsParser.js';
import { matchSlide, selectLocalCandidates } from '../src/engine/matcher.js';

const sampleSong = parseLyricsToBlocks(`[V1]
Quando o silêncio envolve o lugar
E a madrugada começa a passar
Uma esperança renasce em mim

[P1]
Nada pode apagar essa voz
Que acende a chama dentro de nós

[C1]
Brilha a luz da manhã sobre o nosso caminho
Trazendo paz ao coração cansado
Não caminhamos jamais sozinhos

[V2]
Cada passo firme vai nos guiar
Mesmo que o vento tente soprar
Cantamos juntos em uma só canção

[B1]
Ergue a voz mais alto agora
Deixa o som atravessar o salão`);

describe('selectLocalCandidates', () => {
  it('inclui apenas atual, próximo e refrão na janela local', () => {
    const candidates = selectLocalCandidates(sampleSong, 0);
    assert.deepEqual(
      candidates.map((c) => ({ code: c.block.code, role: c.role })),
      [
        { code: 'V1', role: 'current' },
        { code: 'P1', role: 'next' },
        { code: 'C1', role: 'chorus' },
      ],
    );
  });

  it('não duplica o refrão quando ele já é o próximo slide', () => {
    const candidates = selectLocalCandidates(sampleSong, 1);
    assert.deepEqual(
      candidates.map((c) => ({ code: c.block.code, role: c.role })),
      [
        { code: 'P1', role: 'current' },
        { code: 'C1', role: 'next' },
      ],
    );
  });
});

describe('matchSlide', () => {
  it('ignora transcrição no modo manual', () => {
    const res = matchSlide('brilha a luz da manha sobre o nosso caminho', {
      slides: sampleSong,
      currentIndex: 0,
      controlMode: 'manual',
      lastTransitionAt: 0,
      pendingMatch: null,
      now: 5000,
    });
    assert.equal(res.action, 'ignore');
    assert.equal(res.reasonCode, 'MANUAL_MODE');
  });

  it('ignora trechos curtos demais para evitar ruído', () => {
    const res = matchSlide('a luz', {
      slides: sampleSong,
      currentIndex: 0,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: null,
      now: 5000,
    });
    assert.equal(res.action, 'ignore');
    assert.equal(res.reasonCode, 'TRANSCRIPT_TOO_SHORT');
  });

  it('segura no slide atual quando a frase ainda pertence ao atual', () => {
    const res = matchSlide('quando o silencio envolve o lugar', {
      slides: sampleSong,
      currentIndex: 0,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: null,
      now: 5000,
    });
    assert.equal(res.action, 'stay');
    assert.equal(res.reasonCode, 'CURRENT_BEST');
    assert.equal(res.targetIndex, 0);
  });

  it('exige debounce de 2 hits consistentes para transcrição parcial do próximo slide', () => {
    const first = matchSlide('nada pode apagar essa voz', {
      slides: sampleSong,
      currentIndex: 0,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: null,
      now: 5000,
      isFinal: false,
    });
    assert.equal(first.action, 'stay');
    assert.equal(first.reasonCode, 'PENDING_CONFIRMATION');
    assert.equal(first.nextPending?.hits, 1);
    assert.equal(first.nextPending?.targetCode, 'P1');

    const second = matchSlide('nada pode apagar essa voz', {
      slides: sampleSong,
      currentIndex: 0,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: first.nextPending,
      now: 5700,
      isFinal: false,
    });
    assert.equal(second.action, 'advance');
    assert.equal(second.reasonCode, 'MATCH_NEXT');
    assert.equal(second.targetIndex, 1);
    assert.equal(second.targetSlideCode, 'P1');
  });

  it('avança direto para o refrão com erro fuzzy em transcrição final de alta confiança', () => {
    const res = matchSlide('brilha a lus da manha sobre o nosso camingo', {
      slides: sampleSong,
      currentIndex: 0,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: null,
      now: 5000,
      isFinal: true,
    });
    assert.equal(res.action, 'advance');
    assert.equal(res.targetSlideCode, 'C1');
    assert.equal(res.reasonCode, 'HIGH_CONFIDENCE_FINAL');
  });

  it('bloqueia transição enquanto cooldown pós-troca está ativo', () => {
    const res = matchSlide('brilha a luz da manhã sobre o nosso caminho', {
      slides: sampleSong,
      currentIndex: 0,
      controlMode: 'auto',
      lastTransitionAt: 4000,
      pendingMatch: null,
      now: 4800,
      isFinal: true,
    });
    assert.equal(res.action, 'stay');
    assert.equal(res.reasonCode, 'COOLDOWN_ACTIVE');
  });

  it('descarta pending expirado fora da janela de debounce', () => {
    const res = matchSlide('nada pode apagar essa voz', {
      slides: sampleSong,
      currentIndex: 0,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: {
        targetIndex: 1,
        targetCode: 'P1',
        hits: 1,
        firstSeenAt: 1000,
        lastSeenAt: 1000,
        lastScore: 0.9,
      },
      now: 6000,
      isFinal: false,
    });
    assert.equal(res.action, 'stay');
    assert.equal(res.reasonCode, 'PENDING_CONFIRMATION');
    assert.equal(res.nextPending?.hits, 1);
  });

  it('não salta para ponte fora da janela local (atual, próximo, refrão)', () => {
    const res = matchSlide('ergue a voz mais alto agora deixa o som', {
      slides: sampleSong,
      currentIndex: 0,
      controlMode: 'auto',
      lastTransitionAt: 0,
      pendingMatch: null,
      now: 5000,
      isFinal: true,
    });
    assert.equal(res.action, 'stay');
    assert.equal(res.reasonCode, 'BELOW_THRESHOLD');
    assert.ok(res.scores.every((s) => s.code !== 'B1'));
  });
});
