import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  expandBlocksByOrder,
  extractUniqueBlocks,
  formatExecutionOrder,
  getExecutionOrder,
  parseExecutionOrder,
  parseLyricsToBlocks,
} from '../src/engine/lyricsParser.js';
import { getNextSetlistSongId, reorderArray, searchSongs } from '../src/engine/songSearch.js';
import { computeCalibratedGate } from '../src/services/audioMeter.js';
import { getLocalLanIps, isPrivateLanIpv4 } from '../server.mjs';

const demoLibrary = [
  {
    id: 'song-cura',
    title: 'Creio que Tu és a Cura',
    artist: 'Gabriela Rocha',
    key: 'G',
    blocks: parseLyricsToBlocks(`[V1]
Me escutas quando clamo
E acendes o que se apagou

[C1]
Creio que Tu és a cura
Creio que Tu és tudo para mim`),
  },
  {
    id: 'song-luz',
    title: 'Luz da Manhã',
    artist: 'Repertório de Ensaio',
    key: 'D',
    blocks: parseLyricsToBlocks(`[V1]
Quando o silêncio envolve o lugar

[C1]
Brilha a luz da manhã sobre o nosso caminho`),
  },
];

describe('searchSongs', () => {
  it('encontra música por trecho da letra ignorando acentos e maiúsculas', () => {
    const res = searchSongs(demoLibrary, 'creio que tu es');
    assert.equal(res.length, 1);
    assert.equal(res[0].song.id, 'song-cura');
  });

  it('encontra música por artista', () => {
    const res = searchSongs(demoLibrary, 'gabriela');
    assert.equal(res.length, 1);
    assert.equal(res[0].matchField, 'artist');
  });

  it('encontra música por frase dentro do refrão', () => {
    const res = searchSongs(demoLibrary, 'sobre o nosso caminho');
    assert.equal(res.length, 1);
    assert.equal(res[0].song.id, 'song-luz');
    assert.equal(res[0].matchField, 'lyrics');
    assert.ok(res[0].snippet.includes('C1:'));
  });
});

describe('setlist helpers', () => {
  it('reordena array sem mutar o original', () => {
    const orig = ['a', 'b', 'c', 'd'];
    const moved = reorderArray(orig, 3, 1);
    assert.deepEqual(moved, ['a', 'd', 'b', 'c']);
    assert.deepEqual(orig, ['a', 'b', 'c', 'd']);
  });

  it('retorna a próxima música do setlist corretamente', () => {
    assert.equal(getNextSetlistSongId(['a', 'b', 'c'], 'a'), 'b');
    assert.equal(getNextSetlistSongId(['a', 'b', 'c'], 'c'), null);
    assert.equal(getNextSetlistSongId(['a', 'b', 'c'], 'x'), 'a');
  });
});

describe('execution order helpers', () => {
  it('converte string com setas em códigos e expande refrão repetido sem reescrever', () => {
    const base = parseLyricsToBlocks(`[V1]
Verso um

[C1]
Refrão principal

[V2]
Verso dois

[P1]
Pré-refrão

[C1]
Refrão principal`);

    const unique = extractUniqueBlocks(base);
    assert.deepEqual(
      unique.map((b) => b.code),
      ['V1', 'C1', 'V2', 'P1'],
    );

    const parsed = parseExecutionOrder('V1 -> C1 -> V2 -> C1 -> P1 -> C1');
    assert.deepEqual(parsed, ['V1', 'C1', 'V2', 'C1', 'P1', 'C1']);
    assert.equal(formatExecutionOrder(parsed), 'V1 -> C1 -> V2 -> C1 -> P1 -> C1');

    const { blocks, missingCodes } = expandBlocksByOrder(unique, parsed);
    assert.deepEqual(missingCodes, []);
    assert.deepEqual(getExecutionOrder(blocks), ['V1', 'C1', 'V2', 'C1', 'P1', 'C1']);
    assert.equal(blocks[1].text, 'Refrão principal');
    assert.equal(blocks[3].text, 'Refrão principal');
    assert.equal(blocks[5].text, 'Refrão principal');
    assert.notEqual(blocks[1].id, blocks[3].id);
  });

  it('reporta códigos desconhecidos ao expandir', () => {
    const base = parseLyricsToBlocks('[V1]\nAlpha');
    const { blocks, missingCodes } = expandBlocksByOrder(base, ['V1', 'Z9']);
    assert.equal(blocks.length, 1);
    assert.deepEqual(missingCodes, ['Z9']);
  });
});

describe('computeCalibratedGate', () => {
  it('calcula margem de segurança acima do ruído ambiente p95', () => {
    const calm = computeCalibratedGate([0.01, 0.012, 0.015, 0.018, 0.02]);
    assert.ok(calm.gate >= 0.03 && calm.gate <= 0.12);
    assert.ok(calm.gate > calm.p95);

    const loud = computeCalibratedGate([0.1, 0.12, 0.15, 0.18, 0.2]);
    assert.ok(loud.gate > loud.p95);
    assert.ok(loud.gate <= 0.4);
  });
});

describe('LAN IP detection', () => {
  it('aceita apenas IPv4 privados RFC1918 e ignora loopback virtual como Topaz', () => {
    assert.equal(isPrivateLanIpv4('192.168.237.69'), true);
    assert.equal(isPrivateLanIpv4('10.0.0.5'), true);
    assert.equal(isPrivateLanIpv4('172.16.10.2'), true);
    assert.equal(isPrivateLanIpv4('54.232.189.113'), false);
    assert.equal(isPrivateLanIpv4('127.0.0.1'), false);

    const detected = getLocalLanIps({
      'Topaz Loopback': [{ family: 'IPv4', internal: false, address: '54.232.189.113' }],
      'Wi-Fi': [{ family: 'IPv4', internal: false, address: '192.168.237.69' }],
      'Loopback': [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    });
    assert.deepEqual(detected, [{ name: 'Wi-Fi', address: '192.168.237.69' }]);
  });
});
