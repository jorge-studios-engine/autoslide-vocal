import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  blocksToEditableText,
  normalizeSongBlocks,
  parseLyricsToBlocks,
  splitLinesIntoSlideChunks,
} from '../src/engine/lyricsParser.js';
import { segmentSyncedLyrics } from '../server.mjs';

describe('parseLyricsToBlocks', () => {
  it('interpreta marcadores explícitos em português e códigos curtos', () => {
    const blocks = parseLyricsToBlocks(`[V1]
Linha um
Linha dois

Pré-Refrão:
Preparando o coração

[Refrão]
Canto alto essa canção

[B1]
Ponte final`);

    assert.equal(blocks.length, 4);
    assert.deepEqual(
      blocks.map((b) => ({ code: b.code, type: b.type })),
      [
        { code: 'V1', type: 'verse' },
        { code: 'P1', type: 'pre_chorus' },
        { code: 'C1', type: 'chorus' },
        { code: 'B1', type: 'bridge' },
      ],
    );
  });

  it('detecta automaticamente estrofe repetida como refrão (C1)', () => {
    const blocks = parseLyricsToBlocks(`Primeira estrofe diferente
Com duas linhas

Este bloco se repete igual
No meio da música

Segunda estrofe diferente
Outras duas linhas

Este bloco se repete igual
No meio da música`);

    assert.equal(blocks.length, 4);
    assert.deepEqual(
      blocks.map((b) => ({ code: b.code, type: b.type })),
      [
        { code: 'V1', type: 'verse' },
        { code: 'C1', type: 'chorus' },
        { code: 'V2', type: 'verse' },
        { code: 'C1', type: 'chorus' },
      ],
    );
  });

  it('normaliza texto pt-BR removendo acentos e pontuação', () => {
    const blocks = parseLyricsToBlocks('[C1]\nCoração, paz & esperança!');
    assert.equal(blocks[0].normalizedText, 'coracao paz esperanca');
  });

  it('faz round-trip com blocksToEditableText', () => {
    const original = parseLyricsToBlocks(`[V1]\nAlpha beta\n\n[C1]\nGama delta`);
    const editable = blocksToEditableText(original);
    const reparsed = parseLyricsToBlocks(editable);
    assert.deepEqual(
      reparsed.map((b) => ({ code: b.code, text: b.text })),
      original.map((b) => ({ code: b.code, text: b.text })),
    );
  });

  it('divide automaticamente letra de 24 linhas sem linhas em branco em slides de até 4 linhas começando na linha 1', () => {
    const lines = Array.from({ length: 24 }, (_, i) => `Linha ${i + 1} da música`);
    const blocks = parseLyricsToBlocks(lines.join('\n'));

    assert.equal(blocks.length, 6);
    assert.equal(blocks[0].lines[0], 'Linha 1 da música');
    assert.equal(blocks[blocks.length - 1].lines.at(-1), 'Linha 24 da música');
    for (const block of blocks) {
      assert.ok(block.lines.length >= 2 && block.lines.length <= 4);
    }
    assert.deepEqual(
      blocks.flatMap((b) => b.lines),
      lines,
    );
  });

  it('rebalanceia último bloco para evitar slide órfão de 1 linha (25 -> 4..3+2)', () => {
    const lines = Array.from({ length: 25 }, (_, i) => `Verso ${i + 1}`);
    const chunks = splitLinesIntoSlideChunks(lines, 4);
    assert.deepEqual(
      chunks.map((c) => c.length),
      [4, 4, 4, 4, 4, 3, 2],
    );
    assert.equal(chunks[0][0], 'Verso 1');
    assert.deepEqual(chunks.flat(), lines);
  });

  it('divide estrofe longa com cabeçalho explícito sem colidir com [V2]', () => {
    const blocks = parseLyricsToBlocks(`[V1]
L1
L2
L3
L4
L5
L6
L7
L8

[V2]
L9
L10`);

    assert.equal(blocks.length, 3);
    assert.deepEqual(
      blocks.map((b) => b.code),
      ['V1', 'V1.2', 'V2'],
    );
    assert.equal(blocks[0].lines[0], 'L1');
    assert.equal(blocks[1].lines[0], 'L5');
    assert.equal(blocks[2].lines[0], 'L9');
  });

  it('normaliza música já salva com 1 slide gigante de 30 linhas sem afetar músicas já corretas', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `Trecho ${i + 1}`);
    const giantSong = {
      id: 'saved-giant',
      title: 'Creio Que Tu És a Cura',
      blocks: [
        {
          id: 'blk-1',
          code: 'V1',
          label: 'Estrofe 1',
          type: 'verse',
          text: lines.join('\n'),
          lines,
          normalizedText: '',
        },
      ],
    };

    const fixed = normalizeSongBlocks(giantSong);
    assert.equal(fixed.blocks.length, 8);
    assert.equal(fixed.blocks[0].lines[0], 'Trecho 1');
    for (const block of fixed.blocks) {
      assert.ok(block.lines.length >= 2 && block.lines.length <= 4);
    }
    assert.deepEqual(
      fixed.blocks.flatMap((b) => b.lines),
      lines,
    );

    const alreadyClean = normalizeSongBlocks(fixed);
    assert.equal(alreadyClean, fixed);
  });

  it('preserva refrão natural de 6 linhas em um único bloco sem cortar no meio', () => {
    const blocks = parseLyricsToBlocks(`Me escutas quando clamo
E acalma o meu pensar
Me levas pelo fogo
Curando todo meu ser
Confio em Ti

Creio que Tu és a cura
Creio que és tudo para mim
Creio que Tu és a vida
Creio que não há outro igual a Ti
Jesus, eu preciso de Ti
Oh oh oh

Me escutas quando clamo
E acalma o meu pensar
Me levas pelo fogo
Curando todo meu ser
Senhor confio em Ti

Creio que Tu és a cura
Creio que és tudo para mim
Creio que Tu és a vida
Creio que não há outro igual a Ti
Jesus, eu preciso de Ti
Não há outro igual a Ti

Creio que Tu és a cura
Creio que és tudo para mim
Creio que Tu és a vida
Creio que não há outro igual a Ti, Deus
Jesus, eu preciso de Ti`);

    assert.equal(blocks.length, 5);
    assert.equal(blocks[0].lines.length, 5);
    assert.equal(blocks[1].lines.length, 6);
    assert.equal(blocks[1].type, 'chorus');
    assert.equal(blocks[2].lines[0], 'Me escutas quando clamo');
    assert.equal(blocks[3].type, 'chorus');
    assert.equal(blocks[4].type, 'chorus');
  });

  it('segmentSyncedLyrics insere quebras de estrofe em pausas musicais e aberturas repetidas', () => {
    const synced = `[00:00.00] Primeira linha da estrofe
[00:02.00] Segunda linha da estrofe
[00:08.00] Inicio do refrao
[00:10.00] Segunda linha do refrao
[00:12.00] Terceira linha do refrao
[00:14.00] Quarta linha do refrao
[00:16.00] Quinta linha do refrao
[00:18.50] Primeira linha da estrofe
[00:20.50] Segunda linha da estrofe
[00:27.00] Inicio do refrao
[00:29.00] Segunda linha do refrao`;

    const segmented = segmentSyncedLyrics(synced);
    const stanzas = segmented.split('\n\n');
    assert.equal(stanzas.length, 4);
    assert.equal(stanzas[0].split('\n').length, 2);
    assert.equal(stanzas[1].split('\n').length, 5);
    assert.ok(stanzas[2].startsWith('Primeira linha da estrofe'));
    assert.ok(stanzas[3].startsWith('Inicio do refrao'));
  });
});
