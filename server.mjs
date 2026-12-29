import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));
const PORT = Number(process.env.PORT || 5173);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 5443);
const HOST = process.env.HOST || '0.0.0.0';
const FETCH_TIMEOUT_MS = 8500;
const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
const SEARCH_CACHE_MAX = 80;
const MAX_SYNC_BODY_BYTES = 2 * 1024 * 1024;
const CERTS_DIR = join(ROOT, '.certs');
const CERT_FILE = join(CERTS_DIR, 'cert.pem');
const KEY_FILE = join(CERTS_DIR, 'key.pem');
const SAN_META_FILE = join(CERTS_DIR, 'sans.txt');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

// Cache em memória para buscas online (respostas instantâneas no celular)
const searchCache = new Map();

// Estado compartilhado de sincronização em tempo real (SSE relay via Wi-Fi)
let latestSyncState = null;
const sseClients = new Set();

export function isPrivateLanIpv4(ip) {
  if (typeof ip !== 'string') return false;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function getLocalLanIps(interfaces = networkInterfaces()) {
  const candidates = [];
  for (const [name, addrs] of Object.entries(interfaces || {})) {
    if (!Array.isArray(addrs)) continue;
    const lowerName = name.toLowerCase();
    // Ignora adaptadores virtuais/loopback comuns (ex.: Topaz Loopback, vEthernet, VirtualBox)
    const isSuspicious =
      lowerName.includes('loopback') ||
      lowerName.includes('topaz') ||
      lowerName.includes('virtual') ||
      lowerName.includes('vmware') ||
      lowerName.includes('wsl') ||
      lowerName.includes('hyper-v');
    for (const addr of addrs) {
      const family = typeof addr.family === 'number' ? `IPv${addr.family}` : addr.family;
      if (family !== 'IPv4' || addr.internal) continue;
      if (!isPrivateLanIpv4(addr.address)) continue;
      const priority =
        lowerName.includes('wi-fi') || lowerName.includes('wifi') || lowerName.includes('wlan')
          ? 0
          : lowerName.includes('ethernet') || lowerName.includes('eth')
            ? 1
            : isSuspicious
              ? 3
              : 2;
      candidates.push({ name, address: addr.address, priority });
    }
  }
  candidates.sort((a, b) => a.priority - b.priority || a.address.localeCompare(b.address));
  const seen = new Set();
  const result = [];
  for (const c of candidates) {
    if (seen.has(c.address)) continue;
    seen.add(c.address);
    result.push({ name: c.name, address: c.address });
  }
  return result;
}

function normalizeMatchText(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTrackDecorators(title) {
  return String(title ?? '')
    .replace(/\((?:ao vivo|live|playback|ac[uú]stico|remix|official|feat\.?[^)]*|ft\.?[^)]*)\)/gi, '')
    .replace(/\s*[-•–—]\s*(?:ao vivo|live|playback|ac[uú]stico).*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanSyncedLyrics(syncedLyrics) {
  if (typeof syncedLyrics !== 'string') return '';
  return syncedLyrics
    .replace(/\[\d{2}:\d{2}(?:\.\d{1,3})?\]\s*/g, '')
    .trim();
}

function makeSnippet(rawLyrics, fallback = '') {
  const lines = String(rawLyrics ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length > 0) return lines.slice(0, 2).join(' / ');
  return fallback;
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Cache-Control',
  'Access-Control-Max-Age': '86400',
};

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...CORS_HEADERS,
  });
  res.end(JSON.stringify(payload));
}

function classifyFetchError(err) {
  const name = err && typeof err === 'object' && 'name' in err ? String(err.name) : '';
  const status = err && typeof err === 'object' && 'status' in err ? Number(err.status) : 0;
  const message = err instanceof Error ? err.message : String(err ?? 'Erro desconhecido');
  if (name === 'TimeoutError' || name === 'AbortError') {
    return { type: 'timeout', message: 'Tempo esgotado ao consultar servidor de letras online.' };
  }
  if (status >= 400) {
    return { type: 'http', status, message: `Servidor de letras respondeu HTTP ${status}.` };
  }
  return {
    type: 'network',
    message: `Falha de rede ao consultar letras online (${message}).`,
  };
}

async function fetchJsonWithTimeout(url, timeoutMs = FETCH_TIMEOUT_MS) {
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'User-Agent': 'AutoSlideVocal/0.4 (https://localhost; local-worship-app)',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

function linesLookSimilar(normA, normB) {
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  const shorter = normA.length <= normB.length ? normA : normB;
  const longer = normA.length <= normB.length ? normB : normA;
  // Tolera pequenas variações no fim da frase (ex.: ", Deus"), mas exige mesmo início
  // e tamanho próximo para não confundir tags curtas ("Não há outro igual a Ti") com versos inteiros.
  return (
    shorter.length >= 16 &&
    shorter.length / longer.length >= 0.72 &&
    longer.startsWith(shorter)
  );
}

function computeMedian(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Converte `syncedLyrics` do lrclib.net em texto com quebras de estrofe (linha em branco)
 * quando há pausa musical natural maior entre linhas ou quando uma frase de abertura
 * de estrofe/refrão se repete.
 */
export function segmentSyncedLyrics(syncedLyrics) {
  if (typeof syncedLyrics !== 'string' || !syncedLyrics.trim()) return '';
  const rawLines = syncedLyrics.replace(/\r\n/g, '\n').split('\n');
  const entries = [];
  let hadManualBlank = false;

  for (const raw of rawLines) {
    const match = raw.match(/^\s*\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]\s*(.*)$/);
    if (!match) {
      if (!raw.trim() && entries.length > 0) hadManualBlank = true;
      continue;
    }
    const text = match[3].trim();
    if (!text) {
      if (entries.length > 0) hadManualBlank = true;
      continue;
    }
    const timeSec = Number(match[1]) * 60 + Number(match[2]);
    entries.push({
      timeSec,
      text,
      norm: normalizeMatchText(text),
      blankBefore: hadManualBlank,
    });
    hadManualBlank = false;
  }

  if (entries.length === 0) return '';

  // Calcula limiar de pausa musical adaptativo (funciona tanto em músicas rápidas quanto lentas de adoração)
  const positiveGaps = [];
  for (let i = 1; i < entries.length; i++) {
    const gap = entries[i].timeSec - entries[i - 1].timeSec;
    if (gap > 0.2) positiveGaps.push(gap);
  }
  const medianGap = computeMedian(positiveGaps);
  const pauseThreshold =
    medianGap > 3.0
      ? Math.max(3.0, medianGap * 2.1)
      : Math.max(3.0, medianGap * 1.85);

  const isRepeatedSectionStart = (idx) => {
    const curr = entries[idx];
    const next = entries[idx + 1];
    if (!curr || curr.norm.length < 6) return false;

    for (let j = 0; j < entries.length; j++) {
      if (j === idx) continue;
      const other = entries[j];
      if (!linesLookSimilar(curr.norm, other.norm)) continue;

      // Garante que é uma abertura de bloco repetido:
      // a linha seguinte também precisa bater (evita quebrar em linhas avulsas no meio do bloco)
      const otherNext = entries[j + 1];
      if (!next || !otherNext || !linesLookSimilar(next.norm, otherNext.norm)) continue;

      // Se a linha anterior também bate com a anterior da outra ocorrência, estamos no MEIO de um bloco
      if (j > 0 && idx > 0 && linesLookSimilar(entries[idx - 1].norm, entries[j - 1].norm)) {
        continue;
      }
      return true;
    }
    return false;
  };

  const stanzas = [];
  let current = [entries[0].text];

  for (let i = 1; i < entries.length; i++) {
    const entry = entries[i];
    const gap = entry.timeSec - entries[i - 1].timeSec;
    const isPauseBreak = gap >= pauseThreshold;
    const isRepeatBreak = current.length >= 2 && isRepeatedSectionStart(i);

    if (entry.blankBefore || (current.length >= 2 && isPauseBreak) || isRepeatBreak) {
      stanzas.push(current.join('\n'));
      current = [entry.text];
    } else {
      current.push(entry.text);
    }
  }

  if (current.length > 0) {
    stanzas.push(current.join('\n'));
  }

  return stanzas.join('\n\n');
}

function normalizeLrclibItem(item) {
  const plainLyrics = typeof item?.plainLyrics === 'string' ? item.plainLyrics.trim() : '';
  const hasPlainParagraphs = plainLyrics && /\n\s*\n/.test(plainLyrics);
  const segmentedSynced = segmentSyncedLyrics(item?.syncedLyrics);
  const cleanedSynced = cleanSyncedLyrics(item?.syncedLyrics);

  let rawLyrics = '';
  let hasSyncedBreaks = false;
  if (hasPlainParagraphs) {
    rawLyrics = plainLyrics;
  } else if (segmentedSynced && /\n\s*\n/.test(segmentedSynced)) {
    rawLyrics = segmentedSynced;
    hasSyncedBreaks = true;
  } else {
    rawLyrics = plainLyrics || segmentedSynced || cleanedSynced;
  }

  const title = String(item?.trackName ?? item?.name ?? '').trim();
  const artist = String(item?.artistName ?? '').trim();
  const album = String(item?.albumName ?? '').trim();
  return {
    id: item?.id ? `lrc-${item.id}` : `lrc-${normalizeMatchText(title)}-${normalizeMatchText(artist)}`,
    title,
    titleShort: stripTrackDecorators(title) || title,
    artist,
    album,
    duration: Number.isFinite(Number(item?.duration)) ? Math.round(Number(item.duration)) : null,
    rawLyrics,
    hasLyrics: rawLyrics.length > 0,
    hasSyncedBreaks,
    snippet: makeSnippet(rawLyrics, album),
    source: 'lrclib',
  };
}

function normalizeSuggestItem(item) {
  const title = String(item?.title ?? '').trim();
  const titleShort = stripTrackDecorators(item?.title_short || title) || title;
  const artist = String(item?.artist?.name ?? '').trim();
  const album = String(item?.album?.title ?? '').trim();
  return {
    id: item?.id ? `ovh-${item.id}` : `ovh-${normalizeMatchText(title)}-${normalizeMatchText(artist)}`,
    title,
    titleShort,
    artist,
    album,
    duration: Number.isFinite(Number(item?.duration)) ? Math.round(Number(item.duration)) : null,
    rawLyrics: '',
    hasLyrics: false,
    snippet: album ? `Álbum: ${album} · Toque para carregar a letra` : 'Toque para carregar a letra',
    source: 'lyrics.ovh',
  };
}

function dedupeKey(item) {
  const baseTitle = normalizeMatchText(stripTrackDecorators(item.titleShort || item.title));
  const firstArtist = normalizeMatchText(String(item.artist || '').split(/[,&/]|\bfeat\.?\b|\be\b/i)[0]);
  return `${baseTitle}::${firstArtist}`;
}

function scoreLyricsCandidate(item, queryNorm, titleShortNorm, artistNorm) {
  const itemTitle = normalizeMatchText(item.title);
  const itemBase = normalizeMatchText(stripTrackDecorators(item.titleShort || item.title));
  const itemArtist = normalizeMatchText(item.artist);
  let score = 0;

  if (item.hasLyrics) score += 20;
  if (titleShortNorm) {
    if (itemBase === titleShortNorm) score += 60;
    else if (itemBase.includes(titleShortNorm) || titleShortNorm.includes(itemBase)) score += 35;
  }
  if (artistNorm) {
    const artistFirst = normalizeMatchText(artistNorm.split(/[,&/]/)[0]);
    if (itemArtist === artistNorm) score += 50;
    else if (artistFirst && itemArtist.includes(artistFirst)) score += 35;
  }
  if (queryNorm) {
    if (itemTitle.includes(queryNorm)) score += 25;
    if (item.rawLyrics && normalizeMatchText(item.rawLyrics).includes(queryNorm)) score += 18;
  }
  return score;
}

function mergeSearchResults(suggestItems, lrclibItems, query) {
  const queryNorm = normalizeMatchText(query);
  const lrcByKey = new Map();
  const lrcByTitle = new Map();

  for (const item of lrclibItems) {
    if (!item.title || !item.hasLyrics) continue;
    const k = dedupeKey(item);
    const existing = lrcByKey.get(k);
    if (!existing || item.rawLyrics.length > existing.rawLyrics.length) {
      lrcByKey.set(k, item);
    }
    const tk = normalizeMatchText(stripTrackDecorators(item.titleShort || item.title));
    if (tk && !lrcByTitle.has(tk)) {
      lrcByTitle.set(tk, item);
    }
  }

  const merged = [];
  const seenKeys = new Set();

  // 1) Prioriza resultados do api.lyrics.ovh/suggest (ótimo para trechos em pt-BR como "Como Maria")
  for (const sug of suggestItems) {
    if (!sug.title) continue;
    const k = dedupeKey(sug);
    if (seenKeys.has(k)) continue;
    seenKeys.add(k);

    const exactLrc = lrcByKey.get(k);
    const titleLrc =
      exactLrc || lrcByTitle.get(normalizeMatchText(stripTrackDecorators(sug.titleShort || sug.title)));

    if (exactLrc) {
      merged.push({
        ...sug,
        id: exactLrc.id,
        artist: exactLrc.artist || sug.artist,
        rawLyrics: exactLrc.rawLyrics,
        hasLyrics: true,
        hasSyncedBreaks: exactLrc.hasSyncedBreaks,
        snippet: makeSnippet(exactLrc.rawLyrics, sug.snippet),
        source: 'lrclib+ovh',
      });
    } else if (
      titleLrc &&
      queryNorm &&
      normalizeMatchText(titleLrc.artist).includes(
        normalizeMatchText(String(sug.artist || '').split(/[,&/]/)[0]),
      )
    ) {
      merged.push({
        ...sug,
        id: titleLrc.id,
        artist: titleLrc.artist || sug.artist,
        rawLyrics: titleLrc.rawLyrics,
        hasLyrics: true,
        hasSyncedBreaks: titleLrc.hasSyncedBreaks,
        snippet: makeSnippet(titleLrc.rawLyrics, sug.snippet),
        source: 'lrclib+ovh',
      });
    } else {
      merged.push(sug);
    }
  }

  // 2) Complementa com resultados do lrclib que já vêm com letra completa
  for (const lrc of lrclibItems) {
    if (!lrc.title || !lrc.hasLyrics) continue;
    const k = dedupeKey(lrc);
    if (seenKeys.has(k)) continue;
    seenKeys.add(k);
    merged.push(lrc);
  }

  return merged.slice(0, 12);
}

function getCachedSearch(cacheKey) {
  const entry = searchCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.at > SEARCH_CACHE_TTL_MS) {
    searchCache.delete(cacheKey);
    return null;
  }
  return entry.payload;
}

function setCachedSearch(cacheKey, payload) {
  if (searchCache.size >= SEARCH_CACHE_MAX) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey) searchCache.delete(oldestKey);
  }
  searchCache.set(cacheKey, { at: Date.now(), payload });
}

async function handleLyricsSearch(reqUrl, res) {
  const q = String(reqUrl.searchParams.get('q') ?? '').trim().slice(0, 120);
  if (q.length < 2) {
    sendJson(res, 400, {
      ok: false,
      offline: false,
      errorType: 'validation',
      error: 'Digite ao menos 2 caracteres para buscar letras online.',
      results: [],
    });
    return;
  }

  const cacheKey = normalizeMatchText(q);
  const cached = getCachedSearch(cacheKey);
  if (cached) {
    sendJson(res, 200, { ...cached, cached: true });
    return;
  }

  const suggestUrl = `https://api.lyrics.ovh/suggest/${encodeURIComponent(q)}`;
  const lrclibUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`;

  const [suggestSettled, lrclibSettled] = await Promise.allSettled([
    fetchJsonWithTimeout(suggestUrl, 8000),
    fetchJsonWithTimeout(lrclibUrl, 8500),
  ]);

  const providersOk = [];
  const providerErrors = [];
  let suggestItems = [];
  let lrclibItems = [];

  if (suggestSettled.status === 'fulfilled') {
    providersOk.push('lyrics.ovh');
    const data = suggestSettled.value?.data;
    if (Array.isArray(data)) {
      suggestItems = data.map(normalizeSuggestItem).filter((i) => i.title);
    }
  } else {
    providerErrors.push({ provider: 'lyrics.ovh', ...classifyFetchError(suggestSettled.reason) });
  }

  if (lrclibSettled.status === 'fulfilled') {
    providersOk.push('lrclib.net');
    const data = lrclibSettled.value;
    if (Array.isArray(data)) {
      lrclibItems = data.map(normalizeLrclibItem).filter((i) => i.title && i.hasLyrics);
    }
  } else {
    providerErrors.push({ provider: 'lrclib.net', ...classifyFetchError(lrclibSettled.reason) });
  }

  // Se TODOS os provedores falharam por rede/timeout/HTTP -> offline/erro real
  if (providersOk.length === 0) {
    const anyTimeout = providerErrors.some((e) => e.type === 'timeout');
    const errorType = anyTimeout ? 'timeout' : 'network';
    const message = anyTimeout
      ? 'Tempo esgotado ao consultar os servidores de letras online.'
      : 'Sem conexão com os servidores de letras online (verifique internet ou tente novamente).';
    sendJson(res, 502, {
      ok: false,
      offline: true,
      errorType,
      error: message,
      details: providerErrors,
      results: [],
    });
    return;
  }

  const results = mergeSearchResults(suggestItems, lrclibItems, q);
  const payload = {
    ok: true,
    offline: false,
    query: q,
    providers: providersOk,
    partialErrors: providerErrors.length > 0 ? providerErrors : undefined,
    results,
  };
  setCachedSearch(cacheKey, payload);
  sendJson(res, 200, payload);
}

async function handleLyricsGet(reqUrl, res) {
  const title = String(reqUrl.searchParams.get('title') ?? '').trim().slice(0, 120);
  const titleShortRaw = String(reqUrl.searchParams.get('titleShort') ?? '').trim().slice(0, 120);
  const artist = String(reqUrl.searchParams.get('artist') ?? '').trim().slice(0, 120);

  if (!title) {
    sendJson(res, 400, {
      ok: false,
      offline: false,
      errorType: 'validation',
      error: 'Parâmetro "title" obrigatório.',
    });
    return;
  }

  const baseTitle = stripTrackDecorators(titleShortRaw || title) || title;
  const titleShortNorm = normalizeMatchText(baseTitle);
  const artistNorm = normalizeMatchText(artist);
  const errors = [];
  let anyProviderResponded = false;

  // 1) Tenta lrclib.net/api/get (exato)
  for (const candidateTitle of [...new Set([title, baseTitle])]) {
    try {
      const params = new URLSearchParams({ track_name: candidateTitle });
      if (artist) params.set('artist_name', artist);
      const data = await fetchJsonWithTimeout(`https://lrclib.net/api/get?${params.toString()}`, 6500);
      anyProviderResponded = true;
      const normalized = normalizeLrclibItem(data);
      if (normalized.hasLyrics) {
        sendJson(res, 200, { ok: true, offline: false, song: normalized });
        return;
      }
    } catch (err) {
      const info = classifyFetchError(err);
      if (info.status === 404) anyProviderResponded = true;
      errors.push({ provider: 'lrclib.net/get', title: candidateTitle, ...info });
    }
  }

  // 2) Busca no lrclib.net/api/search por "titulo artista" e depois só "titulo base"
  const searchQueries = [...new Set([
    artist ? `${baseTitle} ${artist}` : '',
    baseTitle,
    title !== baseTitle ? title : '',
  ].filter(Boolean))];

  for (const sq of searchQueries) {
    try {
      const data = await fetchJsonWithTimeout(
        `https://lrclib.net/api/search?q=${encodeURIComponent(sq)}`,
        8000,
      );
      anyProviderResponded = true;
      if (Array.isArray(data) && data.length > 0) {
        const candidates = data
          .map(normalizeLrclibItem)
          .filter((item) => item.title && item.hasLyrics)
          .map((item) => ({
            item,
            score: scoreLyricsCandidate(item, normalizeMatchText(sq), titleShortNorm, artistNorm),
          }))
          .sort((a, b) => b.score - a.score);

        if (candidates.length > 0 && candidates[0].score >= 35) {
          sendJson(res, 200, { ok: true, offline: false, song: candidates[0].item });
          return;
        }
      }
    } catch (err) {
      errors.push({ provider: 'lrclib.net/search', query: sq, ...classifyFetchError(err) });
    }
  }

  // 3) Fallback: api.lyrics.ovh/v1 (quando há artista)
  if (artist) {
    for (const candidateTitle of [...new Set([baseTitle, title])]) {
      try {
        const ovhUrl = `https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(candidateTitle)}`;
        const data = await fetchJsonWithTimeout(ovhUrl, 6000);
        anyProviderResponded = true;
        const rawLyrics = typeof data?.lyrics === 'string' ? data.lyrics.trim() : '';
        if (rawLyrics) {
          sendJson(res, 200, {
            ok: true,
            offline: false,
            song: {
              id: `ovh-${normalizeMatchText(artist)}-${normalizeMatchText(candidateTitle)}`,
              title,
              titleShort: baseTitle,
              artist,
              album: '',
              duration: null,
              rawLyrics,
              hasLyrics: true,
              snippet: makeSnippet(rawLyrics),
              source: 'lyrics.ovh',
            },
          });
          return;
        }
      } catch (err) {
        const info = classifyFetchError(err);
        if (info.status === 404) anyProviderResponded = true;
        errors.push({ provider: 'lyrics.ovh/v1', title: candidateTitle, ...info });
      }
    }
  }

  if (anyProviderResponded) {
    sendJson(res, 404, {
      ok: false,
      offline: false,
      errorType: 'not_found',
      error: `Letra completa não encontrada para “${title}”.`,
      details: errors,
    });
  } else {
    sendJson(res, 502, {
      ok: false,
      offline: true,
      errorType: 'network',
      error: 'Sem conexão com os servidores de letras para baixar esta música.',
      details: errors,
    });
  }
}

// ================= RELAY SSE DE SINCRONIZAÇÃO VIA WI-FI =================
function broadcastSse(msg) {
  const data = `data: ${JSON.stringify(msg)}\n\n`;
  for (const clientRes of sseClients) {
    try {
      clientRes.write(data);
    } catch {
      sseClients.delete(clientRes);
    }
  }
}

function handleSyncStream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    ...CORS_HEADERS,
  });
  res.write(': connected\n\n');

  sseClients.add(res);

  if (latestSyncState) {
    res.write(
      `data: ${JSON.stringify({
        type: 'STATE_UPDATE',
        senderId: 'server-relay',
        payload: latestSyncState,
      })}\n\n`,
    );
  }

  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
      sseClients.delete(res);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(res);
  });
}

function readJsonBody(req, maxBytes = MAX_SYNC_BODY_BYTES) {
  return new Promise((resolveBody, rejectBody) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        rejectBody(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolveBody(raw ? JSON.parse(raw) : {});
      } catch {
        rejectBody(new Error('INVALID_JSON'));
      }
    });
    req.on('error', rejectBody);
  });
}

async function handleSyncPost(req, res) {
  try {
    const body = await readJsonBody(req);
    if (!body || typeof body !== 'object' || typeof body.type !== 'string') {
      sendJson(res, 400, { ok: false, error: 'Mensagem de sync inválida.' });
      return;
    }
    const allowedTypes = new Set(['STATE_UPDATE', 'REQUEST_STATE', 'HEARTBEAT']);
    if (!allowedTypes.has(body.type)) {
      sendJson(res, 400, { ok: false, error: 'Tipo de mensagem não suportado.' });
      return;
    }

    if (body.type === 'STATE_UPDATE' && body.payload && typeof body.payload === 'object') {
      latestSyncState = body.payload;
    }

    broadcastSse({
      ...body,
      relayedAt: Date.now(),
    });

    sendJson(res, 200, { ok: true, clients: sseClients.size });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    sendJson(res, msg === 'PAYLOAD_TOO_LARGE' ? 413 : 400, {
      ok: false,
      error: msg === 'PAYLOAD_TOO_LARGE' ? 'Payload muito grande.' : 'JSON inválido.',
    });
  }
}

let httpsEnabledRuntime = false;

function handleHealth(res) {
  const lanIps = getLocalLanIps();
  sendJson(res, 200, {
    ok: true,
    host: HOST,
    port: PORT,
    httpsPort: httpsEnabledRuntime ? HTTPS_PORT : null,
    httpsEnabled: httpsEnabledRuntime,
    sseClients: sseClients.size,
    lanIps,
  });
}

function findOpenSslBinary() {
  const candidates = [
    'openssl',
    'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
    'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe',
    'C:\\Program Files\\OpenSSL-Win64\\bin\\openssl.exe',
  ];
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // tenta próximo
    }
  }
  return null;
}

function ensureLocalTlsCert(lanIps = []) {
  const ipList = [...new Set(['127.0.0.1', ...lanIps.map((x) => x.address)])].sort();
  const sanSignature = ipList.join(',');

  if (existsSync(CERT_FILE) && existsSync(KEY_FILE) && existsSync(SAN_META_FILE)) {
    try {
      const savedSig = readFileSync(SAN_META_FILE, 'utf8').trim();
      if (savedSig === sanSignature) {
        return {
          key: readFileSync(KEY_FILE),
          cert: readFileSync(CERT_FILE),
        };
      }
    } catch {
      // regenera abaixo
    }
  }

  const opensslBin = findOpenSslBinary();
  if (!opensslBin) {
    return null;
  }

  try {
    mkdirSync(CERTS_DIR, { recursive: true });
    const extPath = join(CERTS_DIR, 'openssl.cnf');
    const sanLines = ['DNS.1 = localhost', ...ipList.map((ip, i) => `IP.${i + 1} = ${ip}`)];
    const conf = `[req]
default_bits = 2048
prompt = no
default_md = sha256
x509_extensions = v3_req
distinguished_name = dn

[dn]
CN = AutoSlide Vocal Local

[v3_req]
basicConstraints = CA:FALSE
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = @alt_names

[alt_names]
${sanLines.join('\n')}
`;
    writeFileSync(extPath, conf, 'utf8');

    execFileSync(
      opensslBin,
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        KEY_FILE,
        '-out',
        CERT_FILE,
        '-days',
        '365',
        '-config',
        extPath,
        '-extensions',
        'v3_req',
      ],
      { stdio: 'ignore' },
    );

    writeFileSync(SAN_META_FILE, sanSignature, 'utf8');
    return {
      key: readFileSync(KEY_FILE),
      cert: readFileSync(CERT_FILE),
    };
  } catch {
    return null;
  }
}

async function handleRequest(req, res) {
  try {
    const method = req.method || 'GET';
    const proto = req.socket?.encrypted ? 'https' : 'http';
    const reqUrl = new URL(req.url || '/', `${proto}://localhost:${PORT}`);
    const urlPath = reqUrl.pathname;

    if (urlPath.startsWith('/api/') && method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    if (urlPath === '/api/health' && method === 'GET') {
      handleHealth(res);
      return;
    }
    if (urlPath === '/api/lyrics/search' && method === 'GET') {
      await handleLyricsSearch(reqUrl, res);
      return;
    }
    if (urlPath === '/api/lyrics/get' && method === 'GET') {
      await handleLyricsGet(reqUrl, res);
      return;
    }
    if (urlPath === '/api/sync/stream' && method === 'GET') {
      handleSyncStream(req, res);
      return;
    }
    if (urlPath === '/api/sync/state' && method === 'GET') {
      sendJson(res, 200, { ok: true, state: latestSyncState, clients: sseClients.size });
      return;
    }
    if (urlPath === '/api/sync' && method === 'POST') {
      await handleSyncPost(req, res);
      return;
    }
    if (urlPath.startsWith('/api/')) {
      sendJson(res, 404, { ok: false, error: 'Endpoint de API não encontrado.' });
      return;
    }

    const targetPath = urlPath === '/' ? '/index.html' : urlPath;
    const safeRel = normalize(targetPath).replace(/^(\.\.(\/|\\|$))+/, '');
    // Nunca servir certificados/chaves locais
    if (safeRel.startsWith('.certs') || safeRel.startsWith('/.certs') || safeRel.startsWith('\\.certs')) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Acesso negado');
      return;
    }
    const fullPath = resolve(join(ROOT, '.' + safeRel));

    if (!fullPath.startsWith(ROOT)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Acesso negado');
      return;
    }

    const data = await readFile(fullPath);
    const ext = extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Arquivo não encontrado');
      return;
    }
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Erro interno ao servir arquivo');
  }
}

export function createAppServer() {
  return createServer(handleRequest);
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const lanIps = getLocalLanIps();
  const httpServer = createAppServer();
  httpServer.listen(PORT, HOST, () => {
    console.log(`\nAutoSlide Vocal HTTP ativo em http://${HOST}:${PORT}:`);
    console.log(`  PC (Operador)       : http://localhost:${PORT}/`);
    console.log(`  PC (Projeção)       : http://localhost:${PORT}/?mode=projection`);
    for (const ip of lanIps) {
      console.log(`  Wi-Fi [${ip.name}] Op  : http://${ip.address}:${PORT}/`);
      console.log(`  Wi-Fi [${ip.name}] Prj : http://${ip.address}:${PORT}/?mode=projection`);
    }
  });

  const isCloudEnv =
    process.env.ENABLE_LOCAL_HTTPS === 'false' ||
    Boolean(process.env.RENDER) ||
    Boolean(process.env.PORT && process.env.ENABLE_LOCAL_HTTPS !== 'true');

  if (isCloudEnv) {
    console.log('\nModo nuvem detectado (HTTPS gerenciado pelo proxy): rodando HTTP na porta dinâmica PORT.\n');
  } else {
    const tlsCreds = ensureLocalTlsCert(lanIps);
    if (tlsCreds) {
      const httpsServer = createHttpsServer(tlsCreds, handleRequest);
      httpsServer.listen(HTTPS_PORT, HOST, () => {
        httpsEnabledRuntime = true;
        console.log(`\nAutoSlide Vocal HTTPS ativo em https://${HOST}:${HTTPS_PORT} (microfone liberado no celular):`);
        console.log(`  PC (HTTPS)          : https://localhost:${HTTPS_PORT}/`);
        for (const ip of lanIps) {
          console.log(`  Celular [${ip.name}] Op : https://${ip.address}:${HTTPS_PORT}/`);
          console.log(`  Celular [${ip.name}] Prj: https://${ip.address}:${HTTPS_PORT}/?mode=projection`);
        }
        console.log(`\nDica no celular (certificado autoassinado): toque em "Avançado" → "Continuar para o site" na 1ª vez.\n`);
      });
      httpsServer.on('error', (err) => {
        console.warn(`\nAviso: não foi possível iniciar HTTPS na porta ${HTTPS_PORT}: ${err.message}\n`);
      });
    } else {
      console.warn('\nAviso: OpenSSL não encontrado para gerar certificado local; rodando apenas em HTTP.\n');
    }
  }
}
