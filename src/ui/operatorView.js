import {
  BLOCK_TYPE_META,
  createSongBlock,
  normalizeSongBlocks,
  parseLyricsToBlocks,
} from '../engine/lyricsParser.js';
import {
  computeKaraokeWordIndex,
  flattenSlidesToLines,
  isKaraokeLineComplete,
  matchLine,
  matchSlide,
  selectLocalCandidates,
} from '../engine/matcher.js';
import { detectStageCommand } from '../engine/stageCommands.js';
import { getNextSetlistSongId, reorderArray, searchSongs } from '../engine/songSearch.js';
import { normalizePtBr } from '../engine/textNormalize.js';
import { AudioMeterService, releaseMicPermissionProbe } from '../services/audioMeter.js';
import { buildApiUrl } from '../services/apiConfig.js';
import {
  formatSpeechErrorMessage,
  isWebSpeechSupported,
  WebSpeechService,
} from '../services/speechService.js';
import {
  applyTheme,
  DEFAULT_HOTKEYS,
  loadActiveSongId,
  loadSetlist,
  loadSettings,
  loadSongs,
  loadTheme,
  saveActiveSongId,
  saveSetlist,
  saveSettings,
  saveSongs,
  saveTheme,
} from '../services/storage.js';
import { SyncClient } from '../services/syncChannel.js';
import { WsSttClient } from '../services/wsSttClient.js';
import { esc, formatTime } from './dom.js';
import {
  classifyMicError,
  getLastWords,
  isInsecureLanContext,
  queryMicPermissionState,
  renderMicIconSvg,
} from './micUi.js';
import { openImporterModal, openQuickEditorModal } from './modals.js';
import { toggleFullscreenLandscape } from './projectionView.js';

const MAX_LOG_ENTRIES = 80;
const ONLINE_DEBOUNCE_MS = 400;
const ONLINE_MIN_CHARS = 3;

const KIND_LABEL = {
  advance: 'AVANÇOU',
  stay: 'SEGUROU',
  pending: 'AGUARDANDO',
  ignore: 'IGNORADO',
  manual: 'MANUAL',
  system: 'SISTEMA',
};
const ROLE_LABEL = { current: 'ATUAL', next: 'PRÓX', chorus: 'REFRÃO' };

function makeLogId() {
  return `log-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function formatKeyCode(code) {
  if (!code) return '—';
  const map = {
    ArrowRight: '→',
    ArrowLeft: '←',
    ArrowUp: '↑',
    ArrowDown: '↓',
    Space: 'Espaço',
    PageDown: 'PgDn',
    PageUp: 'PgUp',
    Enter: 'Enter',
    Escape: 'Esc',
    Home: 'Home',
    End: 'End',
    Backspace: 'Backspace',
  };
  if (map[code]) return map[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  return code;
}

export function mountOperatorView(root) {
  let songs = loadSongs();
  let setlistIds = loadSetlist(songs);
  let activeSongId = loadActiveSongId(setlistIds[0] ?? songs[0]?.id ?? '');
  if (!songs.some((s) => s.id === activeSongId)) {
    activeSongId = setlistIds[0] ?? songs[0]?.id ?? '';
  }

  let settings = loadSettings();
  let currentTheme = applyTheme(loadTheme());
  let currentIndex = 0;
  let currentLineIndex = 0;
  let controlMode = 'auto';
  let blackout = false;
  let searchQuery = '';
  let sidebarTab = setlistIds.length > 0 ? 'setlist' : 'library'; // 'setlist' | 'library'

  // Estado da busca online automática (debounce + AbortController)
  let onlineDebounceTimer = null;
  let onlineAbortController = null;
  let onlineQueryFetched = '';
  let onlineLoading = false;
  let onlineError = '';
  let onlineErrorType = ''; // '' | 'offline' | 'empty'
  let onlineResults = [];
  let onlineBusyKey = ''; // key do item sendo baixado/salvo

  // Estado de áudio/STT
  let isListening = false;
  let isCalibrating = false;
  let calibrationProgress = 0;
  let calibrationNote = '';
  let micStatusText = 'Microfone desligado';
  let micError = '';
  let micUiState = isInsecureLanContext() ? 'denied' : 'off'; // 'off' | 'listening' | 'denied'
  let micNotice = null; // { title, message, httpsUrl }
  let micLiveStatus = ''; // última palavra ou erro real exibido na tela principal
  let micLiveLevel = 'normal'; // 'normal' | 'warn' | 'error'
  let micPulseTimer = null;
  let wsStatus = 'Desconectado';
  let audioDevices = [];
  let audioLevel = { rms: 0, peak: 0, db: -60, clipping: false };
  let partialTranscript = '';
  let lastFinalTranscript = '';
  let logEntries = [];
  let logFilter = 'all';

  // Estado do modal de Configurações (⚙️)
  let settingsOpen = false;

  let lastTransitionAt = 0;
  let lastStageCommandAt = 0;
  let lastPublishedAt = 0;
  let pendingMatch = null;
  let karaokeWordIndex = -1;
  let lastAutoJump = null;
  let dragSetlistIdx = null;
  let editingCardIdx = null;
  let editingCardText = '';
  const projectionPeers = new Map();

  const audioMeter = new AudioMeterService();
  const speechService = new WebSpeechService();
  const wsClient = new WsSttClient();

  const modalContainer = document.createElement('div');
  modalContainer.id = 'modal-root';

  const getSongById = (id) => songs.find((s) => s.id === id) ?? null;
  const getActiveSong = () => getSongById(activeSongId) ?? songs[0] ?? null;
  const getSlides = () => getActiveSong()?.blocks ?? [];
  const getLines = () => flattenSlidesToLines(getSlides());
  const getSafeLineIndex = () => {
    const lines = getLines();
    return lines.length === 0 ? 0 : Math.max(0, Math.min(currentLineIndex, lines.length - 1));
  };
  const syncLineIndexFromSlide = (slideIdx) => {
    const lines = getLines();
    const first = lines.find((l) => l.slideIndex === slideIdx);
    currentLineIndex = first ? first.lineIndex : 0;
    karaokeWordIndex = -1;
  };

  const getSetlistSongs = () =>
    setlistIds.map((id) => getSongById(id)).filter(Boolean);

  const getNextSongInSetlist = () => {
    const nextId = getNextSetlistSongId(setlistIds, activeSongId);
    return nextId ? getSongById(nextId) : null;
  };

  const findLocalMatchForOnline = (item) => {
    const targetTitle = normalizePtBr(item?.title ?? '');
    const targetArtist = normalizePtBr(item?.artist ?? '');
    if (!targetTitle) return null;
    return (
      songs.find((s) => {
        const st = normalizePtBr(s.title);
        const sa = normalizePtBr(s.artist ?? '');
        if (st !== targetTitle) return false;
        if (targetArtist && sa) return sa === targetArtist;
        return true;
      }) ?? null
    );
  };

  const getSafeIndex = () => {
    const slides = getSlides();
    return slides.length === 0 ? 0 : Math.max(0, Math.min(currentIndex, slides.length - 1));
  };

  const buildSnapshot = () => {
    const song = getActiveSong();
    const now = Date.now();
    return {
      songId: song?.id ?? null,
      songTitle: song?.title ?? 'AutoSlide Vocal',
      songArtist: song?.artist,
      slides: song?.blocks ?? [],
      currentIndex: getSafeIndex(),
      currentLineIndex: getSafeLineIndex(),
      controlMode,
      micActive: Boolean(isListening && controlMode === 'auto'),
      stageCommandsEnabled: settings.stageCommandsEnabled !== false,
      blackout,
      theme: currentTheme,
      projectionSettings: settings.projection,
      source: 'operator',
      updatedAt: now,
    };
  };

  const syncClient = new SyncClient((msg) => {
    if (msg.type === 'REQUEST_STATE') {
      publish();
    } else if (msg.type === 'HEARTBEAT' && msg.role === 'projection') {
      const prevSize = projectionPeers.size;
      projectionPeers.set(msg.senderId, Date.now());
      if (projectionPeers.size !== prevSize) updateSyncPill();
    } else if (msg.type === 'STATE_UPDATE' && msg.payload && msg.payload.source === 'projection') {
      const p = msg.payload;
      if (p.updatedAt && p.updatedAt <= lastPublishedAt) return;
      let changed = false;

      if (p.theme === 'light' || p.theme === 'dark') {
        if (p.theme !== currentTheme) {
          currentTheme = applyTheme(saveTheme(p.theme));
          changed = true;
        }
      }

      if (p.projectionSettings?.displayMode && p.projectionSettings.displayMode !== settings.projection.displayMode) {
        if (p.projectionSettings.displayMode === 'teleprompter' || p.projectionSettings.displayMode === 'slides') {
          settings.projection.displayMode = p.projectionSettings.displayMode;
          saveSettings(settings);
          changed = true;
        }
      }

      if (p.songId && p.songId === activeSongId) {
        const slides = getSlides();
        const lines = getLines();
        if (Number.isInteger(p.currentIndex) && p.currentIndex !== currentIndex) {
          currentIndex = Math.max(0, Math.min(p.currentIndex, Math.max(0, slides.length - 1)));
          changed = true;
        }
        if (Number.isInteger(p.currentLineIndex) && p.currentLineIndex !== currentLineIndex) {
          currentLineIndex = Math.max(0, Math.min(p.currentLineIndex, Math.max(0, lines.length - 1)));
          karaokeWordIndex = -1;
          changed = true;
        }
        if (p.lastVoiceEvent) {
          const ev = p.lastVoiceEvent;
          appendLog({
            kind: ev.kind || 'advance',
            source: ev.source || 'projeção-voz',
            transcript: ev.transcript || '',
            fromCode: ev.fromCode || '-',
            toCode: ev.toCode || '-',
            reasonCode: ev.reasonCode || 'PROJECTION_SYNC',
            reasonText: ev.reasonText || 'Avanço sincronizado da tela de projeção.',
            scores: ev.scores || [],
          });
        }
      }

      if (changed) {
        lastPublishedAt = p.updatedAt || Date.now();
        render();
        if (settingsOpen) renderSettingsModal();
      }
    }
  });

  const publish = () => {
    const snap = buildSnapshot();
    lastPublishedAt = snap.updatedAt;
    syncClient.publishState(snap);
  };

  const appendLog = (entry) => {
    logEntries = [
      { ...entry, id: makeLogId(), timestamp: Date.now() },
      ...logEntries.slice(0, MAX_LOG_ENTRIES - 1),
    ];
    updateLogPanel();
  };

  const updateSyncPill = () => {
    const count = projectionPeers.size;
    modalContainer.querySelectorAll('[data-sync-pill]').forEach((pill) => {
      pill.className = `sync-pill ${count > 0 ? 'online' : 'offline'}`;
      pill.innerHTML = `<span class="dot"></span>${
        count > 0 ? `Projeção conectada (${count})` : 'Nenhuma projeção aberta'
      }`;
    });
  };

  const updateMeterDom = () => {
    const gate = settings.matcher.voiceGateLevel;
    const gatePct = Math.round(Math.min(100, gate * 100));
    const voiceActive = audioLevel.rms >= gate;
    const levelPct = Math.round(Math.min(100, audioLevel.rms * 100));
    const peakPct = Math.round(Math.min(100, audioLevel.peak * 100));

    // Atualiza barra compacta na tela inicial (quando microfone está ligado)
    const miniFill = root.querySelector('[data-mini-meter-fill]');
    if (miniFill) {
      miniFill.style.width = `${levelPct}%`;
      miniFill.className = `mini-meter-fill ${audioLevel.clipping ? 'clipping' : voiceActive ? 'active' : ''}`;
    }

    // Pulsa o botão flutuante do microfone conforme o nível do áudio
    const fabMic = root.querySelector('[data-action="fab-mic"]');
    if (fabMic) {
      const pulse = isListening ? Math.max(0, Math.min(1, audioLevel.rms)) : 0;
      fabMic.style.setProperty('--mic-pulse', pulse.toFixed(3));
    }

    // Atualiza medidor completo dentro do modal de Configurações
    const fill = modalContainer.querySelector('[data-meter-fill]');
    const peak = modalContainer.querySelector('[data-meter-peak]');
    const gateEl = modalContainer.querySelector('[data-meter-gate]');
    const dbEl = modalContainer.querySelector('[data-meter-db]');
    const voiceEl = modalContainer.querySelector('[data-meter-voice]');
    if (!fill || !peak || !dbEl || !voiceEl) return;

    fill.style.width = `${levelPct}%`;
    fill.className = `meter-fill ${audioLevel.clipping ? 'clipping' : voiceActive ? 'active' : ''}`;
    peak.style.left = `${peakPct}%`;
    if (gateEl) {
      gateEl.style.left = `${gatePct}%`;
      gateEl.title = `Gate de voz: ${gatePct}%`;
    }
    dbEl.textContent = `${audioLevel.db} dB${audioLevel.clipping ? ' · CLIP!' : ''}`;
    voiceEl.textContent = voiceActive ? 'VOZ ATIVA' : 'silêncio';
    voiceEl.className = voiceActive ? 'text-ok' : 'text-muted';
  };

  const updateTranscriptDom = () => {
    const partialEl = modalContainer.querySelector('[data-partial-text]');
    const finalEl = modalContainer.querySelector('[data-final-text]');
    if (partialEl) {
      partialEl.className = partialTranscript ? 'transcript-live' : 'transcript-empty';
      partialEl.textContent = partialTranscript || 'Aguardando transcrição em tempo real...';
    }
    if (finalEl) {
      finalEl.className = lastFinalTranscript ? 'transcript-final' : 'transcript-empty';
      finalEl.textContent = lastFinalTranscript || 'Nenhuma frase finalizada ainda.';
    }
    updateMicLiveDom();
  };

  const updateMicLiveDom = () => {
    const host = root.querySelector('[data-operator-mic-live]');
    if (!host) return;
    if (!isListening && !micLiveStatus) {
      host.style.display = 'none';
      host.className = 'operator-mic-live';
      host.innerHTML = '';
      return;
    }
    host.style.display = 'inline-flex';
    const text = micLiveStatus
      ? micLiveStatus
      : partialTranscript
        ? `“${getLastWords(partialTranscript, 6)}”`
        : lastFinalTranscript
          ? `“${getLastWords(lastFinalTranscript, 6)}”`
          : 'Ouvindo voz...';
    host.className = `operator-mic-live is-${micLiveLevel}`;
    host.innerHTML = `<span class="peek-dot"></span><span class="peek-text">${esc(text)}</span>`;
  };

  const bumpOperatorMicPulse = () => {
    const fabMic = root.querySelector('[data-action="fab-mic"]');
    if (!fabMic) return;
    fabMic.style.setProperty('--mic-pulse', '0.8');
    if (micPulseTimer !== null) window.clearTimeout(micPulseTimer);
    micPulseTimer = window.setTimeout(() => {
      micPulseTimer = null;
      const btn = root.querySelector('[data-action="fab-mic"]');
      if (btn) btn.style.setProperty('--mic-pulse', '0');
    }, 260);
  };

  const stripTechnicalPrefix = (text) =>
    String(text ?? '').replace(/^[A-Z]\d+(?:\.\d+)?\s*:\s*/i, '');

  const updateLogPanel = () => {
    const listEl = modalContainer.querySelector('[data-log-list]');
    const countEl = modalContainer.querySelector('[data-log-count]');
    if (countEl) countEl.textContent = String(logEntries.length);
    if (!listEl) return;

    const filtered =
      logFilter === 'advance'
        ? logEntries.filter((e) => e.kind === 'advance' || e.kind === 'manual')
        : logFilter === 'hold'
          ? logEntries.filter(
              (e) => e.kind === 'stay' || e.kind === 'pending' || e.kind === 'ignore',
            )
          : logEntries;

    if (filtered.length === 0) {
      listEl.innerHTML = '<div class="empty-state">Nenhum evento registrado ainda neste filtro.</div>';
      return;
    }

    listEl.innerHTML = filtered
      .map(
        (entry) => `
          <article class="log-item kind-${esc(entry.kind)}">
            <div class="log-item-top">
              <span class="mono log-time">${formatTime(entry.timestamp)}</span>
              <span class="log-badge kind-${esc(entry.kind)}">${esc(KIND_LABEL[entry.kind] ?? entry.kind)}</span>
              <span class="log-source">${esc(entry.source)}</span>
              <span class="mono log-route">${esc(
                entry.fromCode === entry.toCode
                  ? entry.fromCode
                  : `${entry.fromCode} → ${entry.toCode}`,
              )}</span>
            </div>
            ${entry.transcript ? `<p class="log-transcript">“${esc(entry.transcript)}”</p>` : ''}
            <p class="log-reason">${esc(entry.reasonText)}</p>
            ${
              entry.scores?.length
                ? `<div class="log-scores">
                    ${entry.scores
                      .map(
                        (s) => `
                          <span class="score-pill role-${esc(s.role)}" title="Cobertura: ${Math.round(s.metrics.tokenCoverage * 100)}% | Janela: ${Math.round(s.metrics.windowSimilarity * 100)}% | Abertura: ${Math.round(s.metrics.openingMatch * 100)}%">
                            ${esc(ROLE_LABEL[s.role] ?? s.role)} ${esc(s.code)}: <strong>${Math.round(s.score * 100)}%</strong>
                          </span>
                        `,
                      )
                      .join('')}
                  </div>`
                : ''
            }
          </article>
        `,
      )
      .join('');
  };

  // ================= BUSCA ONLINE AUTOMÁTICA =================
  const cancelOnlineSearch = () => {
    if (onlineDebounceTimer) {
      window.clearTimeout(onlineDebounceTimer);
      onlineDebounceTimer = null;
    }
    if (onlineAbortController) {
      onlineAbortController.abort();
      onlineAbortController = null;
    }
  };

  const resetOnlineSearchState = () => {
    cancelOnlineSearch();
    onlineQueryFetched = '';
    onlineLoading = false;
    onlineError = '';
    onlineErrorType = '';
    onlineResults = [];
  };

  const executeOnlineSearch = async (rawQuery, { force = false } = {}) => {
    const q = String(rawQuery ?? '').trim();
    const minChars = force ? 2 : ONLINE_MIN_CHARS;
    if (q.length < minChars) {
      if (force) {
        onlineError = 'Digite ao menos 2 letras para buscar online.';
        onlineErrorType = 'empty';
        onlineResults = [];
        updateSearchResultsDom();
      } else {
        resetOnlineSearchState();
      }
      return;
    }

    cancelOnlineSearch();
    onlineLoading = true;
    onlineError = '';
    onlineErrorType = '';
    onlineQueryFetched = q;
    updateSearchResultsDom();

    const controller = new AbortController();
    onlineAbortController = controller;

    try {
      const resp = await fetch(buildApiUrl(`/api/lyrics/search?q=${encodeURIComponent(q)}`), {
        signal: controller.signal,
        cache: 'no-store',
      });
      const contentType = resp.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        throw new Error(`HTTP ${resp.status} (resposta inválida)`);
      }
      const data = await resp.json();
      if (controller.signal.aborted) return;

      if (!resp.ok || !data?.ok) {
        const isOffline = Boolean(data?.offline) || resp.status >= 500;
        onlineErrorType = isOffline ? 'offline' : 'empty';
        onlineError =
          data?.error ||
          (isOffline
            ? 'Sem conexão com os servidores de busca online no momento.'
            : `Nenhuma letra online encontrada para “${q}”.`);
        onlineResults = [];
      } else {
        onlineResults = Array.isArray(data.results) ? data.results.slice(0, 8) : [];
        if (onlineResults.length === 0) {
          onlineErrorType = 'empty';
          onlineError = `Nenhum resultado online encontrado para “${q}”.`;
        } else {
          onlineErrorType = '';
          onlineError = '';
        }
      }
    } catch (err) {
      if (err && typeof err === 'object' && 'name' in err && err.name === 'AbortError') {
        return;
      }
      onlineErrorType = 'offline';
      onlineError = 'Sem conexão com a busca online no momento. Verifique o Wi-Fi/servidor e tente novamente.';
      onlineResults = [];
    } finally {
      if (onlineAbortController === controller) {
        onlineAbortController = null;
        onlineLoading = false;
        updateSearchResultsDom();
      }
    }
  };

  const scheduleOnlineSearch = (rawQuery) => {
    const q = rawQuery.trim();
    if (q.length < ONLINE_MIN_CHARS) {
      resetOnlineSearchState();
      return;
    }
    if (q === onlineQueryFetched && (onlineLoading || onlineResults.length > 0)) {
      return;
    }

    cancelOnlineSearch();
    onlineLoading = true;
    onlineError = '';
    onlineErrorType = '';

    onlineDebounceTimer = window.setTimeout(() => {
      onlineDebounceTimer = null;
      void executeOnlineSearch(q, { force: false });
    }, ONLINE_DEBOUNCE_MS);
  };

  const importOnlineItemDirect = async (item, { openNow = false, addSetlist = false } = {}) => {
    if (!item) return;
    const itemKey = String(item.id ?? `${item.title}-${item.artist}`);

    // Reaproveita música já existente no acervo local se título/artista baterem
    const existing = findLocalMatchForOnline(item);
    if (existing) {
      const normalizedExisting = normalizeSongBlocks(existing);
      if (normalizedExisting !== existing) {
        songs = songs.map((s) => (s.id === existing.id ? normalizedExisting : s));
        saveSongs(songs);
      }
      if (addSetlist) addToSetlist(existing.id, { skipRender: openNow });
      if (openNow) {
        clearSearchBar();
        selectSong(existing.id);
      } else {
        updateSearchResultsDom();
      }
      return;
    }

    onlineBusyKey = itemKey;
    updateSearchResultsDom();

    try {
      let lyrics = item.rawLyrics;
      if (!lyrics) {
        const params = new URLSearchParams({
          title: item.title || '',
          artist: item.artist || '',
        });
        if (item.titleShort) params.set('titleShort', item.titleShort);
        const resp = await fetch(buildApiUrl(`/api/lyrics/get?${params.toString()}`), {
          cache: 'no-store',
        });
        const data = await resp.json();
        if (data?.ok && data.song?.rawLyrics) {
          lyrics = data.song.rawLyrics;
        } else if (data?.error) {
          onlineErrorType = data?.offline ? 'offline' : 'empty';
          onlineError = data.error;
          return;
        }
      }

      if (!lyrics) {
        onlineErrorType = 'empty';
        onlineError = `Não foi possível baixar a letra completa de “${item.title}”.`;
        return;
      }

      const blocks = parseLyricsToBlocks(lyrics, {
        autoDetectChorus: settings.autoDetectChorusOnImport,
      });
      if (blocks.length === 0) {
        onlineError = `A letra de “${item.title}” veio vazia.`;
        return;
      }

      const now = Date.now();
      const newSong = {
        id: `song-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        title: item.title.trim() || 'Nova Música',
        artist: item.artist?.trim() || undefined,
        createdAt: now,
        updatedAt: now,
        blocks,
      };

      songs = [newSong, ...songs];
      saveSongs(songs);

      if (addSetlist && !setlistIds.includes(newSong.id)) {
        setlistIds = [...setlistIds, newSong.id];
        saveSetlist(setlistIds);
        sidebarTab = 'setlist';
      }

      appendLog({
        kind: 'system',
        source: 'online',
        transcript: '',
        fromCode: '-',
        toCode: blocks[0]?.code ?? '-',
        reasonCode: 'ONLINE_IMPORT_1TAP',
        reasonText: `“${newSong.title}” baixada (${blocks.length} slides de 2–4 linhas)${addSetlist ? ' e adicionada ao Setlist' : ''}.`,
        scores: [],
      });

      if (openNow) {
        clearSearchBar();
        selectSong(newSong.id);
      } else {
        render();
      }
    } catch {
      onlineError = `Falha ao baixar “${item.title}”. Verifique a conexão.`;
    } finally {
      onlineBusyKey = '';
      updateSearchResultsDom();
    }
  };

  const clearSearchBar = () => {
    searchQuery = '';
    resetOnlineSearchState();
    const input = root.querySelector('[data-input="quick-search"]');
    if (input) input.value = '';
    const box = root.querySelector('[data-search-results]');
    if (box) {
      box.innerHTML = '';
      box.style.display = 'none';
    }
    const clearBtn = root.querySelector('[data-action="clear-search"]');
    if (clearBtn) clearBtn.style.display = 'none';
  };

  const updateSearchResultsDom = () => {
    const box = root.querySelector('[data-search-results]');
    const clearBtn = root.querySelector('[data-action="clear-search"]');
    if (clearBtn) {
      clearBtn.style.display = searchQuery.trim() ? 'inline-flex' : 'none';
    }
    if (!box) return;

    const q = searchQuery.trim();
    if (!q) {
      box.innerHTML = '';
      box.style.display = 'none';
      return;
    }

    const matches = searchSongs(songs, q).slice(0, 6);
    box.style.display = 'block';

    const matchBadge = {
      title: 'Título',
      artist: 'Artista',
      lyrics: 'Trecho',
      key: 'Tom',
      all: '',
    };

    const localHtml = matches.length
      ? `<div class="search-section-label">Acervo local</div>
         <div class="search-results-list">
           ${matches
             .map(({ song, matchField, snippet }) => {
               const inSetlist = setlistIds.includes(song.id);
               return `
                 <div class="search-result-row" data-search-open="${esc(song.id)}">
                   <div class="search-result-info">
                     <div class="search-result-title">
                       <strong>${esc(song.title)}</strong>
                       ${song.key ? `<span class="mini-tag">${esc(song.key)}</span>` : ''}
                       ${matchField && matchBadge[matchField] ? `<span class="mini-tag accent">${esc(matchBadge[matchField])}</span>` : ''}
                     </div>
                     <span class="search-result-sub">
                       ${song.artist ? `${esc(song.artist)} · ` : ''}${esc(stripTechnicalPrefix(snippet))}
                     </span>
                   </div>
                   <div class="search-result-actions">
                     <button
                       type="button"
                       class="btn btn-sm ${inSetlist ? '' : 'btn-accent'}"
                       data-search-add-setlist="${esc(song.id)}"
                     >
                       ${inSetlist ? '✓ Setlist' : '+ Setlist'}
                     </button>
                     <button type="button" class="btn btn-sm btn-primary" data-search-open-btn="${esc(song.id)}">
                       Abrir
                     </button>
                   </div>
                 </div>
               `;
             })
             .join('')}
         </div>`
      : q.length < ONLINE_MIN_CHARS
        ? `<div class="search-empty">
             <span>Nenhuma música local para “<strong>${esc(q)}</strong>”. Digite 3+ letras para buscar online automaticamente.</span>
           </div>`
        : '';

    let onlineHtml = '';
    if (q.length >= ONLINE_MIN_CHARS) {
      if (onlineLoading) {
        onlineHtml = `
          <div class="search-section-label">Online</div>
          <div class="search-online-status">Buscando letras online automaticamente...</div>
        `;
      } else if (onlineResults.length > 0) {
        onlineHtml = `
          <div class="search-section-label">Online</div>
          <div class="search-results-list">
            ${onlineResults
              .map((item, idx) => {
                const key = String(item.id ?? `${item.title}-${item.artist}`);
                const busy = onlineBusyKey === key;
                const existing = findLocalMatchForOnline(item);
                const inSetlist = existing ? setlistIds.includes(existing.id) : false;
                return `
                  <div class="search-result-row is-online" data-online-row="${idx}">
                    <div class="search-result-info">
                      <div class="search-result-title">
                        <strong>${esc(item.title)}</strong>
                        <span class="mini-tag online">Online</span>
                        ${existing ? '<span class="mini-tag">Salva</span>' : ''}
                      </div>
                      <span class="search-result-sub">
                        ${item.artist ? `${esc(item.artist)} · ` : ''}${esc(item.snippet || '')}
                      </span>
                    </div>
                    <div class="search-result-actions">
                      <button
                        type="button"
                        class="btn btn-sm ${inSetlist ? '' : 'btn-accent'}"
                        data-online-add="${idx}"
                        ${busy ? 'disabled' : ''}
                      >
                        ${busy ? '...' : inSetlist ? '✓ Setlist' : '+ Setlist'}
                      </button>
                      <button
                        type="button"
                        class="btn btn-sm btn-primary"
                        data-online-open="${idx}"
                        ${busy ? 'disabled' : ''}
                      >
                        ${busy ? '...' : 'Abrir'}
                      </button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        `;
      } else if (onlineError) {
        const isOffline = onlineErrorType === 'offline';
        onlineHtml = `
          <div class="search-section-label">Online</div>
          <div class="search-online-status ${isOffline ? 'is-error' : 'muted'}">
            <span>${esc(onlineError)}</span>
            ${
              isOffline
                ? `<button type="button" class="btn btn-sm btn-accent" data-online-retry>Tentar novamente</button>`
                : ''
            }
          </div>
        `;
      }
    }

    const emptyAllHtml =
      matches.length === 0 && q.length >= ONLINE_MIN_CHARS && !onlineLoading && onlineResults.length === 0 && !onlineError
        ? `<div class="search-empty">Nenhum resultado encontrado para “<strong>${esc(q)}</strong>”.</div>`
        : '';

    box.innerHTML = `${localHtml}${onlineHtml}${emptyAllHtml}`;

    box.querySelector('[data-online-retry]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      void executeOnlineSearch(searchQuery, { force: true });
    });

    // Eventos locais: clique no card adiciona ao Setlist (se não estiver) + abre no palco
    box.querySelectorAll('[data-search-open]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        const id = row.getAttribute('data-search-open');
        if (id) {
          addToSetlist(id, { skipRender: true });
          clearSearchBar();
          selectSong(id);
        }
      });
    });
    box.querySelectorAll('[data-search-open-btn]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-search-open-btn');
        if (id) {
          addToSetlist(id, { skipRender: true });
          clearSearchBar();
          selectSong(id);
        }
      });
    });
    box.querySelectorAll('[data-search-add-setlist]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-search-add-setlist');
        if (id) {
          addToSetlist(id);
          updateSearchResultsDom();
        }
      });
    });

    // Eventos online: clique único no card baixa/salva + adiciona ao Setlist + abre no palco
    box.querySelectorAll('[data-online-row]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        const idx = Number(row.getAttribute('data-online-row'));
        void importOnlineItemDirect(onlineResults[idx], { openNow: true, addSetlist: true });
      });
    });
    box.querySelectorAll('[data-online-open]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.getAttribute('data-online-open'));
        void importOnlineItemDirect(onlineResults[idx], { openNow: true, addSetlist: true });
      });
    });
    box.querySelectorAll('[data-online-add]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.getAttribute('data-online-add'));
        void importOnlineItemDirect(onlineResults[idx], { openNow: false, addSetlist: true });
      });
    });
  };

  // ================= AÇÕES DE SETLIST & MÚSICA =================
  const addToSetlist = (songId, { skipRender = false } = {}) => {
    const song = getSongById(songId);
    if (!song) return;
    if (!setlistIds.includes(songId)) {
      setlistIds = [...setlistIds, songId];
      saveSetlist(setlistIds);
      sidebarTab = 'setlist';
      appendLog({
        kind: 'system',
        source: 'setlist',
        transcript: '',
        fromCode: '-',
        toCode: '-',
        reasonCode: 'SETLIST_ADD',
        reasonText: `"${song.title}" adicionada ao Repertório do Dia (#${setlistIds.length}).`,
        scores: [],
      });
    } else {
      sidebarTab = 'setlist';
    }
    if (!skipRender) render();
  };

  const removeFromSetlist = (songId) => {
    setlistIds = setlistIds.filter((id) => id !== songId);
    saveSetlist(setlistIds);
    render();
  };

  const moveSetlistItem = (fromIdx, toIdx) => {
    setlistIds = reorderArray(setlistIds, fromIdx, toIdx);
    saveSetlist(setlistIds);
    render();
  };

  const clearSetlist = () => {
    setlistIds = [];
    saveSetlist(setlistIds);
    render();
  };

  const selectSong = (songId) => {
    const target = getSongById(songId);
    if (target) {
      const normalized = normalizeSongBlocks(target);
      if (normalized !== target) {
        songs = songs.map((s) => (s.id === target.id ? normalized : s));
        saveSongs(songs);
      }
    }
    activeSongId = songId;
    saveActiveSongId(songId);
    // Sempre inicia no primeiro card / linha 1
    currentIndex = 0;
    currentLineIndex = 0;
    karaokeWordIndex = -1;
    editingCardIdx = null;
    editingCardText = '';
    pendingMatch = null;
    lastAutoJump = null;
    lastTransitionAt = 0;
    lastStageCommandAt = 0;
    publish();
    render();
  };

  // ================= EDIÇÃO DIRETA NOS CARDS =================
  const saveCardEdit = (cardIdx, newRawText) => {
    const song = getActiveSong();
    if (!song || !song.blocks[cardIdx]) return;
    const cleaned = String(newRawText ?? '')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (cleaned.length === 0) return;

    const oldBlock = song.blocks[cardIdx];
    const updatedBlock = createSongBlock(oldBlock.type, cleaned.join('\n'), {
      id: oldBlock.id,
      code: oldBlock.code,
      label: oldBlock.label,
    });
    const nextBlocks = song.blocks.map((b, i) => (i === cardIdx ? updatedBlock : b));
    const updatedSong = { ...song, blocks: nextBlocks, updatedAt: Date.now() };
    songs = songs.map((s) => (s.id === song.id ? updatedSong : s));
    saveSongs(songs);
    editingCardIdx = null;
    editingCardText = '';
    pendingMatch = null;
    publish();
    render();
  };

  const duplicateCard = (cardIdx) => {
    const song = getActiveSong();
    if (!song || !song.blocks[cardIdx]) return;
    const src = song.blocks[cardIdx];
    const copy = createSongBlock(src.type, src.text, {
      id: `blk-dup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      code: src.code,
      label: src.label,
    });
    const nextBlocks = [...song.blocks];
    nextBlocks.splice(cardIdx + 1, 0, copy);
    const updatedSong = { ...song, blocks: nextBlocks, updatedAt: Date.now() };
    songs = songs.map((s) => (s.id === song.id ? updatedSong : s));
    saveSongs(songs);
    if (cardIdx < currentIndex) {
      currentIndex += 1;
    }
    editingCardIdx = null;
    editingCardText = '';
    pendingMatch = null;
    publish();
    render();
  };

  const deleteCard = (cardIdx) => {
    const song = getActiveSong();
    if (!song || song.blocks.length <= 1 || !song.blocks[cardIdx]) return;
    const nextBlocks = song.blocks.filter((_, i) => i !== cardIdx);
    const updatedSong = { ...song, blocks: nextBlocks, updatedAt: Date.now() };
    songs = songs.map((s) => (s.id === song.id ? updatedSong : s));
    saveSongs(songs);
    if (currentIndex >= nextBlocks.length) {
      currentIndex = Math.max(0, nextBlocks.length - 1);
    } else if (cardIdx < currentIndex) {
      currentIndex = Math.max(0, currentIndex - 1);
    }
    syncLineIndexFromSlide(currentIndex);
    editingCardIdx = null;
    editingCardText = '';
    pendingMatch = null;
    publish();
    render();
  };

  const moveCard = (fromIdx, toIdx) => {
    const song = getActiveSong();
    if (!song || fromIdx === toIdx) return;
    if (fromIdx < 0 || fromIdx >= song.blocks.length) return;
    const safeTo = Math.max(0, Math.min(toIdx, song.blocks.length - 1));
    if (fromIdx === safeTo) return;

    const activeBlock = song.blocks[getSafeIndex()];
    const nextBlocks = reorderArray(song.blocks, fromIdx, safeTo);
    const updatedSong = { ...song, blocks: nextBlocks, updatedAt: Date.now() };
    songs = songs.map((s) => (s.id === song.id ? updatedSong : s));
    saveSongs(songs);

    if (activeBlock) {
      const nextActiveIdx = nextBlocks.findIndex((b) => b.id === activeBlock.id);
      if (nextActiveIdx >= 0) currentIndex = nextActiveIdx;
    }
    syncLineIndexFromSlide(currentIndex);
    editingCardIdx = null;
    editingCardText = '';
    pendingMatch = null;
    publish();
    render();
  };

  const goToNextSong = () => {
    const nextSong = getNextSongInSetlist();
    if (!nextSong) return;
    selectSong(nextSong.id);
    appendLog({
      kind: 'manual',
      source: 'setlist',
      transcript: '',
      fromCode: '-',
      toCode: nextSong.blocks[0]?.code ?? '-',
      reasonCode: 'NEXT_SONG',
      reasonText: `Próxima música do Repertório: "${nextSong.title}".`,
      scores: [],
    });
  };

  const goToSlide = (targetIndex, reason, source = 'manual') => {
    const slides = getSlides();
    if (slides.length === 0) return;
    const clamped = Math.max(0, Math.min(targetIndex, slides.length - 1));
    const fromCode = slides[getSafeIndex()]?.code ?? '-';
    const toCode = slides[clamped]?.code ?? '-';

    currentIndex = clamped;
    syncLineIndexFromSlide(clamped);
    lastTransitionAt = Date.now();
    pendingMatch = null;
    publish();
    render();

    if (source === 'manual') {
      appendLog({
        kind: 'manual',
        source: 'manual',
        transcript: '',
        fromCode,
        toCode,
        reasonCode: 'MANUAL_NAV',
        reasonText: reason,
        scores: [],
      });
    }
  };

  const undoLastAutoJump = () => {
    if (!lastAutoJump) return;
    const jump = lastAutoJump;
    if (jump.songId !== activeSongId) {
      lastAutoJump = null;
      render();
      return;
    }
    const slides = getSlides();
    const safeTarget = Math.max(0, Math.min(jump.fromIndex, Math.max(0, slides.length - 1)));
    currentIndex = safeTarget;
    if (Number.isInteger(jump.fromLineIndex)) {
      currentLineIndex = jump.fromLineIndex;
    } else {
      syncLineIndexFromSlide(safeTarget);
    }
    lastTransitionAt = Date.now();
    pendingMatch = null;
    lastAutoJump = null;
    publish();
    render();
    appendLog({
      kind: 'manual',
      source: 'desfazer',
      transcript: '',
      fromCode: jump.toCode,
      toCode: jump.fromCode,
      reasonCode: 'UNDO_AUTO_JUMP',
      reasonText: `Salto automático revertido de ${jump.toCode} para ${jump.fromCode} (atalho ${formatKeyCode(settings.hotkeys.undo)}).`,
      scores: [],
    });
  };

  const jumpToChorus = () => {
    const slides = getSlides();
    const chorusIdx = slides.findIndex((b) => b.type === 'chorus');
    if (chorusIdx >= 0) {
      goToSlide(chorusIdx, `Salto manual direto para o refrão (${slides[chorusIdx].code}).`);
    }
  };

  const toggleControlMode = () => {
    controlMode = controlMode === 'auto' ? 'manual' : 'auto';
    pendingMatch = null;
    const code = getSlides()[getSafeIndex()]?.code ?? '-';
    publish();
    render();
    if (settingsOpen) renderSettingsModal();
    appendLog({
      kind: 'system',
      source: 'sistema',
      transcript: '',
      fromCode: code,
      toCode: code,
      reasonCode: 'MODE_CHANGE',
      reasonText:
        controlMode === 'auto'
          ? 'Modo alterado para AUTOMÁTICO (avanço por voz ativado).'
          : 'Modo alterado para MANUAL (avanço por voz pausado).',
      scores: [],
    });
  };

  const handleTranscript = (event, sourceOverride) => {
    const text = String(event.transcript ?? '').trim();
    if (!text) return;

    if (event.isFinal) {
      lastFinalTranscript = text;
      partialTranscript = '';
    } else {
      partialTranscript = text;
    }
    micLiveStatus = '';
    micLiveLevel = 'normal';
    bumpOperatorMicPulse();
    updateTranscriptDom();

    const slides = getSlides();
    const lines = getLines();
    const safeIdx = getSafeIndex();
    const safeLineIdx = getSafeLineIndex();
    const now = Date.now();
    const source = sourceOverride ?? (event.isFinal ? 'voz-final' : 'voz-parcial');
    const fromCode = slides[safeIdx]?.code ?? '-';

    // 1) Detector inteligente de comandos de palco (antes do matcher normal)
    if (controlMode === 'auto' && settings.stageCommandsEnabled !== false) {
      const cmd = detectStageCommand(
        text,
        {
          slides,
          lines,
          currentIndex: safeIdx,
          currentLineIndex: safeLineIdx,
          lastCommandAt: lastStageCommandAt,
          now,
          isFinal: Boolean(event.isFinal),
        },
        settings.stageCommands,
      );

      if (cmd?.blockedByCooldown) {
        appendLog({
          kind: 'stay',
          source: 'comando-palco',
          transcript: text,
          fromCode,
          toCode: fromCode,
          reasonCode: cmd.reasonCode,
          reasonText: cmd.reasonText,
          scores: [],
        });
        return;
      }

      if (cmd?.matched) {
        lastAutoJump = {
          songId: activeSongId,
          fromIndex: safeIdx,
          fromLineIndex: safeLineIdx,
          toIndex: cmd.targetSlideIndex,
          fromCode,
          toCode: cmd.targetCode,
          timestamp: now,
        };
        currentIndex = cmd.targetSlideIndex;
        currentLineIndex = cmd.targetLineIndex;
        karaokeWordIndex = -1;
        lastTransitionAt = now;
        lastStageCommandAt = now;
        pendingMatch = null;
        publish();
        render();
        appendLog({
          kind: 'advance',
          source: 'comando-palco',
          transcript: text,
          fromCode,
          toCode: cmd.targetCode,
          reasonCode: cmd.reasonCode,
          reasonText: cmd.reasonText,
          scores: [],
        });
        return;
      }
    }

    // 2) Matcher normal (linha a linha no Teleprompter ou por slide no modo Slides)
    const isTeleprompter = settings.projection?.displayMode !== 'slides';
    if (isTeleprompter) {
      const activeLineText = lines[safeLineIdx]?.text ?? '';
      let lineCompletedByKaraoke = false;
      if (settings.projection?.karaokeHighlight !== false && activeLineText) {
        karaokeWordIndex = computeKaraokeWordIndex(activeLineText, text, karaokeWordIndex);
        lineCompletedByKaraoke = isKaraokeLineComplete(activeLineText, karaokeWordIndex);
      }

      const lineResult = matchLine(
        text,
        {
          lines,
          slides,
          currentLineIndex: safeLineIdx,
          controlMode,
          lastTransitionAt,
          pendingMatch,
          karaokeLineComplete: lineCompletedByKaraoke,
          now,
          isFinal: Boolean(event.isFinal),
        },
        settings.lineMatcher,
      );
      pendingMatch = lineResult.nextPending;
      const toCode = lineResult.targetBlockCode ?? fromCode;

      if (lineResult.action === 'advance') {
        lastAutoJump = {
          songId: activeSongId,
          fromIndex: safeIdx,
          fromLineIndex: safeLineIdx,
          toIndex: lineResult.targetSlideIndex,
          fromCode,
          toCode,
          timestamp: now,
        };
        currentIndex = lineResult.targetSlideIndex;
        currentLineIndex = lineResult.targetLineIndex;
        karaokeWordIndex = -1;
        lastTransitionAt = now;
        pendingMatch = null;
        publish();
        render();
        appendLog({
          kind: 'advance',
          source,
          transcript: text,
          fromCode,
          toCode,
          reasonCode: lineResult.reasonCode,
          reasonText: lineResult.reasonText,
          scores: lineResult.scores,
        });
      } else if (lineResult.reasonCode === 'PENDING_CONFIRMATION') {
        appendLog({
          kind: 'pending',
          source,
          transcript: text,
          fromCode,
          toCode,
          reasonCode: lineResult.reasonCode,
          reasonText: lineResult.reasonText,
          scores: lineResult.scores,
        });
      } else {
        appendLog({
          kind: lineResult.action === 'stay' ? 'stay' : 'ignore',
          source,
          transcript: text,
          fromCode,
          toCode: fromCode,
          reasonCode: lineResult.reasonCode,
          reasonText: lineResult.reasonText,
          scores: lineResult.scores,
        });
      }
      return;
    }

    const result = matchSlide(
      text,
      {
        slides,
        currentIndex: safeIdx,
        controlMode,
        lastTransitionAt,
        pendingMatch,
        now,
        isFinal: Boolean(event.isFinal),
      },
      settings.matcher,
    );

    pendingMatch = result.nextPending;
    const toCode = result.targetSlideCode ?? slides[result.targetIndex]?.code ?? fromCode;

    if (result.action === 'advance') {
      lastAutoJump = {
        songId: activeSongId,
        fromIndex: safeIdx,
        fromLineIndex: safeLineIdx,
        toIndex: result.targetIndex,
        fromCode,
        toCode,
        timestamp: now,
      };
      currentIndex = result.targetIndex;
      syncLineIndexFromSlide(result.targetIndex);
      lastTransitionAt = now;
      pendingMatch = null;
      publish();
      render();
      appendLog({
        kind: 'advance',
        source,
        transcript: text,
        fromCode,
        toCode,
        reasonCode: result.reasonCode,
        reasonText: result.reasonText,
        scores: result.scores,
      });
    } else if (result.reasonCode === 'PENDING_CONFIRMATION') {
      appendLog({
        kind: 'pending',
        source,
        transcript: text,
        fromCode,
        toCode,
        reasonCode: result.reasonCode,
        reasonText: result.reasonText,
        scores: result.scores,
      });
    } else if (result.action === 'stay') {
      appendLog({
        kind: 'stay',
        source,
        transcript: text,
        fromCode,
        toCode: fromCode,
        reasonCode: result.reasonCode,
        reasonText: result.reasonText,
        scores: result.scores,
      });
    } else {
      appendLog({
        kind: 'ignore',
        source,
        transcript: text,
        fromCode,
        toCode: fromCode,
        reasonCode: result.reasonCode,
        reasonText: result.reasonText,
        scores: result.scores,
      });
    }
  };

  const stopListening = () => {
    audioMeter.stop();
    speechService.stop();
    wsClient.disconnect();
    if (micPulseTimer !== null) {
      window.clearTimeout(micPulseTimer);
      micPulseTimer = null;
    }
    audioLevel = { rms: 0, peak: 0, db: -60, clipping: false };
    isListening = false;
    micLiveStatus = '';
    micLiveLevel = 'normal';
    if (micUiState === 'listening') micUiState = 'off';
    micStatusText = 'Microfone desligado';
    wsStatus = 'Desconectado';
    render();
    if (settingsOpen) renderSettingsModal();
  };

  const renderMicNoticeOnly = () => {
    const host = root.querySelector('[data-mic-notice-host]');
    if (!host) return;
    if (!micNotice) {
      host.innerHTML = '';
      host.style.display = 'none';
      return;
    }
    host.style.display = 'block';
    host.innerHTML = `
      <div class="mic-help-toast operator-toast" role="alert">
        <div class="mic-help-head">
          <strong>${esc(micNotice.title)}</strong>
          <button type="button" class="mic-help-close" data-action="close-mic-notice" aria-label="Fechar aviso">×</button>
        </div>
        <p>${esc(micNotice.message)}</p>
        <div class="mic-help-actions">
          ${
            micNotice.httpsUrl
              ? `<a class="btn btn-sm btn-primary" href="${esc(micNotice.httpsUrl)}">Abrir versão HTTPS</a>`
              : ''
          }
          <button type="button" class="btn btn-sm btn-accent" data-action="retry-mic">Tentar novamente</button>
        </div>
      </div>
    `;
    host.querySelector('[data-action="close-mic-notice"]')?.addEventListener('click', () => {
      micNotice = null;
      renderMicNoticeOnly();
    });
    host.querySelector('[data-action="retry-mic"]')?.addEventListener('click', () => {
      void startListening();
    });
  };

  const startListening = async () => {
    micError = '';
    micNotice = null;
    micLiveStatus = '';
    micLiveLevel = 'normal';
    isListening = true;
    controlMode = 'auto';

    if (settings.speechProvider === 'web_speech') {
      // IMPORTANTE (Android Chrome): NUNCA manter getUserMedia (audioMeter) aberto
      // simultaneamente com SpeechRecognition. Validamos permissão e encerramos os tracks!
      audioMeter.stop();
      try {
        await releaseMicPermissionProbe(settings.selectedMicId || undefined);
        micUiState = 'listening';
        micStatusText = 'Escutando voz em pt-BR...';
        audioDevices = await AudioMeterService.listAudioInputs();
      } catch (err) {
        const info = classifyMicError(err);
        micUiState = info.state;
        micNotice = { title: info.title, message: info.message, httpsUrl: info.httpsUrl };
        micError = info.message;
        micLiveStatus = info.title;
        micLiveLevel = 'error';
        micStatusText = info.title;
        isListening = false;
        render();
        if (settingsOpen) renderSettingsModal();
        return;
      }
    } else if (settings.speechProvider === 'websocket') {
      try {
        await audioMeter.start(
          settings.selectedMicId || undefined,
          (sample) => {
            audioLevel = sample;
            updateMeterDom();
          },
          { vocalBandpass: Boolean(settings.vocalBandpass) },
        );
        micUiState = 'listening';
        audioDevices = await AudioMeterService.listAudioInputs();
      } catch (err) {
        const info = classifyMicError(err);
        micUiState = info.state;
        micNotice = { title: info.title, message: info.message, httpsUrl: info.httpsUrl };
        micError = info.message;
        micStatusText = info.title;
        isListening = false;
        render();
        if (settingsOpen) renderSettingsModal();
        return;
      }
    } else {
      micUiState = 'listening';
    }

    if (settings.speechProvider === 'web_speech') {
      speechService.start(
        {
          onTranscript: (ev) => handleTranscript(ev),
          onStatus: (status, message, meta) => {
            if (status === 'listening') {
              micStatusText = message ?? 'Escutando voz em pt-BR...';
              micUiState = 'listening';
              if (!partialTranscript && !lastFinalTranscript) {
                micLiveStatus = '';
                micLiveLevel = 'normal';
              }
            } else if (status === 'error') {
              const code = String(meta?.errorCode || '');
              const fatal = Boolean(meta?.fatal);
              const friendly = message || formatSpeechErrorMessage(code);
              micStatusText = friendly;
              micLiveStatus = friendly;
              micLiveLevel = fatal || code === 'network' || code === 'audio-capture' ? 'error' : 'warn';

              if (fatal) {
                const info = classifyMicError(new Error(friendly));
                micError = info.message;
                micUiState = info.state;
                micNotice = { title: info.title, message: info.message, httpsUrl: info.httpsUrl };
                isListening = false;
              }
            } else {
              micStatusText = message ?? 'Reconhecimento parado';
            }
            const sub = modalContainer.querySelector('[data-mic-status]');
            if (sub) sub.textContent = micStatusText;
            updateMicLiveDom();
            if (meta?.fatal) {
              render();
              if (settingsOpen) renderSettingsModal();
            }
          },
        },
        'pt-BR',
      );
    } else if (settings.speechProvider === 'websocket') {
      micStatusText = 'Conectando ao STT local via WebSocket...';
      wsClient.connect(settings.wsUrl, {
        onTranscript: (ev) => handleTranscript(ev),
        onStatus: (status, message) => {
          wsStatus = message ?? status;
          if (status === 'connected') {
            micStatusText = 'STT local conectado (WebSocket)';
          } else if (status === 'error') {
            micError = message ?? 'Erro no WebSocket STT.';
          }
          const sub = modalContainer.querySelector('[data-mic-status]');
          if (sub) sub.textContent = micStatusText;
          const wsEl = modalContainer.querySelector('[data-ws-status]');
          if (wsEl) wsEl.textContent = wsStatus;
        },
      });
    } else {
      micStatusText = 'Modo Simulador ativo (sem captura de microfone)';
    }

    publish();
    render();
    if (settingsOpen) renderSettingsModal();
  };

  const toggleListening = () => {
    if (isListening) stopListening();
    else void startListening();
  };

  const runCalibrateSilence = async () => {
    if (isCalibrating) return;
    micError = '';
    isCalibrating = true;
    calibrationProgress = 0;
    calibrationNote = 'Fique em silêncio por 2 segundos...';
    const pauseSpeechDuringCal = isListening && settings.speechProvider === 'web_speech';
    if (pauseSpeechDuringCal) {
      speechService.stop();
    }
    if (settingsOpen) renderSettingsModal();

    try {
      const result = await audioMeter.calibrateSilence({
        deviceId: settings.selectedMicId || undefined,
        vocalBandpass: Boolean(settings.vocalBandpass),
        durationMs: 2000,
        onProgress: (pct) => {
          calibrationProgress = pct;
          const btn = modalContainer.querySelector('[data-action="calibrate-silence"]');
          if (btn) btn.textContent = `Calibrando... ${pct}%`;
        },
      });

      settings.matcher.voiceGateLevel = result.gate;
      saveSettings(settings);
      calibrationNote = `Gate calibrado: ${Math.round(result.gate * 100)}% (ruído p95: ${Math.round(result.p95 * 100)}%).`;
      appendLog({
        kind: 'system',
        source: 'calibragem',
        transcript: '',
        fromCode: '-',
        toCode: '-',
        reasonCode: 'GATE_CALIBRATED',
        reasonText: `Silêncio calibrado em 2s${settings.vocalBandpass ? ' (com passa-banda 250Hz–3.5kHz)' : ''}: gate ajustado para ${Math.round(result.gate * 100)}% (média ${Math.round(result.noiseFloor * 100)}%, p95 ${Math.round(result.p95 * 100)}%).`,
        scores: [],
      });
    } catch (err) {
      micError =
        err instanceof Error
          ? err.message
          : 'Não foi possível calibrar o silêncio via AudioContext.';
      calibrationNote = '';
    } finally {
      isCalibrating = false;
      calibrationProgress = 0;
      if (pauseSpeechDuringCal && isListening) {
        // Reabre SpeechRecognition somente depois que calibrateSilence encerrou os tracks
        speechService.start(
          {
            onTranscript: (ev) => handleTranscript(ev),
            onStatus: (status, message, meta) => {
              if (status === 'error') {
                micLiveStatus = message || formatSpeechErrorMessage(meta?.errorCode);
                micLiveLevel = meta?.fatal ? 'error' : 'warn';
                updateMicLiveDom();
              }
            },
          },
          'pt-BR',
        );
      }
      if (settingsOpen) renderSettingsModal();
    }
  };

  const openProjectionWindow = (withFsPrompt = false) => {
    const query = withFsPrompt ? '?mode=projection&fs=1' : '?mode=projection';
    const url = `${window.location.origin}${window.location.pathname}${query}`;
    window.open(url, 'autoslide-projection', 'width=1280,height=720');
  };

  const openImporter = (initialOnlineQuery = '') => {
    settingsOpen = false;
    openImporterModal({
      container: modalContainer,
      autoDetectChorusDefault: settings.autoDetectChorusOnImport,
      allSongs: songs,
      initialOnlineQuery,
      onImportSong: (song, opts = {}) => {
        const normalizedSong = normalizeSongBlocks(song);
        songs = [normalizedSong, ...songs];
        saveSongs(songs);
        if (opts.addToSetlist && !setlistIds.includes(normalizedSong.id)) {
          setlistIds = [...setlistIds, normalizedSong.id];
          saveSetlist(setlistIds);
          sidebarTab = 'setlist';
        }
        selectSong(normalizedSong.id);
        appendLog({
          kind: 'system',
          source: 'sistema',
          transcript: '',
          fromCode: '-',
          toCode: normalizedSong.blocks[0]?.code ?? '-',
          reasonCode: 'SONG_IMPORTED',
          reasonText: `Música "${normalizedSong.title}" importada (${normalizedSong.blocks.length} slides)${opts.addToSetlist ? ' e adicionada ao Repertório do Dia' : ''}.`,
          scores: [],
        });
      },
      onReplaceLibrary: (nextSongs) => {
        const normalizedList = nextSongs.map((s) => normalizeSongBlocks(s));
        songs = normalizedList;
        saveSongs(songs);
        const validIds = new Set(normalizedList.map((s) => s.id));
        setlistIds = setlistIds.filter((id) => validIds.has(id));
        saveSetlist(setlistIds);
        selectSong(normalizedList[0].id);
      },
    });
  };

  const openEditor = () => {
    const song = getActiveSong();
    if (!song) return;
    settingsOpen = false;
    openQuickEditorModal({
      container: modalContainer,
      song,
      onSave: (updated) => {
        const normalized = normalizeSongBlocks(updated);
        songs = songs.map((s) => (s.id === normalized.id ? normalized : s));
        saveSongs(songs);
        currentIndex = Math.min(currentIndex, Math.max(0, normalized.blocks.length - 1));
        pendingMatch = null;
        lastAutoJump = null;
        publish();
        render();
        appendLog({
          kind: 'system',
          source: 'sistema',
          transcript: '',
          fromCode: '-',
          toCode: normalized.blocks[getSafeIndex()]?.code ?? '-',
          reasonCode: 'SONG_EDITED',
          reasonText: `Edição aplicada em "${normalized.title}" (${normalized.blocks.length} slide(s)).`,
          scores: [],
        });
      },
    });
  };

  const toggleTheme = () => {
    currentTheme = applyTheme(saveTheme(currentTheme === 'dark' ? 'light' : 'dark'));
    publish();
    render();
    if (settingsOpen) renderSettingsModal();
  };

  // ================= MODAL DE CONFIGURAÇÕES (⚙️) =================
  const closeSettingsModal = () => {
    settingsOpen = false;
    modalContainer.innerHTML = '';
  };

  const openSettingsModal = () => {
    settingsOpen = true;
    renderSettingsModal();
  };

  const renderSettingsModal = () => {
    if (!settingsOpen) return;
    const proj = settings.projection;
    const displayMode = proj.displayMode === 'slides' ? 'slides' : 'teleprompter';
    const karaokeOn = proj.karaokeHighlight !== false;
    const stageCmdsOn = settings.stageCommandsEnabled !== false;
    const textScale = Math.max(60, Math.min(150, Math.round(Number(proj.textScalePct) || 100)));

    modalContainer.innerHTML = `
      <div class="modal-backdrop" data-settings-backdrop>
        <div class="modal-card settings-modal settings-simple-modal" role="dialog" aria-modal="true" aria-label="Configurações">
          <div class="modal-header">
            <h2>Configurações</h2>
            <button type="button" class="btn btn-sm" data-action="close-settings">Fechar</button>
          </div>

          <div class="modal-body settings-simple-body">
            <!-- 1) Modo de exibição -->
            <div class="simple-setting-group">
              <span class="simple-setting-label">Modo de exibição</span>
              <div class="simple-segmented" role="group" aria-label="Modo de exibição">
                <button
                  type="button"
                  class="simple-seg-btn ${displayMode === 'teleprompter' ? 'active' : ''}"
                  data-set-display-mode="teleprompter"
                >
                  Rolagem (Teleprompter)
                </button>
                <button
                  type="button"
                  class="simple-seg-btn ${displayMode === 'slides' ? 'active' : ''}"
                  data-set-display-mode="slides"
                >
                  Slides (Igreja)
                </button>
              </div>
            </div>

            <!-- 2) Efeito Karaokê -->
            <button
              type="button"
              class="simple-toggle-row ${karaokeOn ? 'is-on' : ''}"
              data-action="toggle-karaoke"
              aria-pressed="${karaokeOn}"
            >
              <span class="simple-toggle-text">
                <strong>Efeito Karaokê</strong>
                <small>Pintar palavras conforme canta</small>
              </span>
              <span class="simple-switch-pill">${karaokeOn ? 'Ligado' : 'Desligado'}</span>
            </button>

            <!-- 3) Comandos de palco por voz -->
            <button
              type="button"
              class="simple-toggle-row ${stageCmdsOn ? 'is-on' : ''}"
              data-action="toggle-stage-commands"
              aria-pressed="${stageCmdsOn}"
            >
              <span class="simple-toggle-text">
                <strong>Comandos de palco por voz</strong>
                <small>“mais uma vez”, “refrão”, “do começo”</small>
              </span>
              <span class="simple-switch-pill">${stageCmdsOn ? 'Ligado' : 'Desligado'}</span>
            </button>

            <!-- 4) Tamanho da letra na projeção -->
            <div class="simple-setting-group">
              <span class="simple-setting-label">Tamanho da letra na projeção</span>
              <div class="font-size-stepper">
                <button type="button" class="btn stepper-btn" data-action="font-dec" aria-label="Diminuir tamanho da letra">A-</button>
                <strong class="stepper-value mono">${textScale}%</strong>
                <button type="button" class="btn stepper-btn" data-action="font-inc" aria-label="Aumentar tamanho da letra">A+</button>
              </div>
            </div>

            <!-- 5) Limpar tela / Blackout -->
            <div class="simple-setting-group">
              <button
                type="button"
                class="btn blackout-big-btn ${blackout ? 'is-active' : ''}"
                data-action="toggle-blackout"
              >
                ${blackout ? 'Mostrar letra (Sair do Blackout)' : 'Limpar tela / Blackout'}
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    modalContainer.querySelector('[data-settings-backdrop]')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) closeSettingsModal();
    });
    modalContainer.querySelector('[data-action="close-settings"]')?.addEventListener('click', closeSettingsModal);

    modalContainer.querySelectorAll('[data-set-display-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        settings.projection.displayMode =
          btn.getAttribute('data-set-display-mode') === 'slides' ? 'slides' : 'teleprompter';
        saveSettings(settings);
        publish();
        renderSettingsModal();
      });
    });

    modalContainer.querySelector('[data-action="toggle-karaoke"]')?.addEventListener('click', () => {
      settings.projection.karaokeHighlight = settings.projection.karaokeHighlight === false;
      saveSettings(settings);
      publish();
      renderSettingsModal();
    });

    modalContainer.querySelector('[data-action="toggle-stage-commands"]')?.addEventListener('click', () => {
      settings.stageCommandsEnabled = settings.stageCommandsEnabled === false;
      saveSettings(settings);
      publish();
      renderSettingsModal();
    });

    const changeScale = (delta) => {
      const current = Number(settings.projection.textScalePct) || 100;
      const next = Math.max(60, Math.min(150, Math.round((current + delta) / 10) * 10));
      settings.projection.textScalePct = next;
      settings.projection.autoFit = true;
      saveSettings(settings);
      publish();
      renderSettingsModal();
    };
    modalContainer.querySelector('[data-action="font-dec"]')?.addEventListener('click', () => changeScale(-10));
    modalContainer.querySelector('[data-action="font-inc"]')?.addEventListener('click', () => changeScale(10));

    modalContainer.querySelector('[data-action="toggle-blackout"]')?.addEventListener('click', () => {
      blackout = !blackout;
      publish();
      render();
      renderSettingsModal();
    });
  };

  // ================= RENDER PRINCIPAL (SIMPLIFICADO) =================
  const render = () => {
    const activeSong = getActiveSong();
    const slides = activeSong?.blocks ?? [];
    const safeIdx = getSafeIndex();
    const setlistSongs = getSetlistSongs();
    const nextSetlistSong = getNextSongInSetlist();
    const canUndo = Boolean(lastAutoJump && lastAutoJump.songId === activeSongId);

    const prevFocused = document.activeElement?.getAttribute?.('data-input') === 'quick-search';
    const prevSelStart = prevFocused ? document.activeElement.selectionStart : null;

    root.innerHTML = `
      <div class="operator-shell clean-home">
        <header class="topbar topbar-clean">
          <div class="brand">
            <div class="brand-mark">AS</div>
            <h1>AutoSlide Vocal</h1>
          </div>

          <div class="topbar-actions-clean">
            <button
              type="button"
              class="btn theme-toggle-btn"
              data-action="toggle-theme"
              title="Alternar tema Claro / Escuro"
              aria-label="Alternar tema Claro ou Escuro"
            >
              ${currentTheme === 'dark' ? '🌙 Escuro' : '☀️ Claro'}
            </button>
            <button
              type="button"
              class="btn icon-gear-btn"
              data-action="open-settings"
              title="Configurações"
              aria-label="Configurações"
            >
              ⚙
            </button>
          </div>
        </header>

        <main class="clean-main">
          <!-- 1) Campo de Busca Destacado (Local + Online Automático) -->
          <section class="quick-search-section">
            <div class="quick-search-input-wrap">
              <span class="search-icon" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="11" cy="11" r="7"></circle>
                  <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
                </svg>
              </span>
              <input
                type="search"
                data-input="quick-search"
                value="${esc(searchQuery)}"
                placeholder="Buscar música, artista ou trecho da letra..."
                autocomplete="off"
                enterkeyhint="search"
              />
              <button
                type="button"
                class="search-clear-btn"
                data-action="clear-search"
                aria-label="Limpar busca"
                style="display:${searchQuery.trim() ? 'inline-flex' : 'none'}"
              >
                ×
              </button>
              <button
                type="button"
                class="btn btn-primary search-submit-btn"
                data-action="trigger-search"
              >
                Buscar
              </button>
            </div>
            <div class="search-results-popover" data-search-results style="display:none"></div>
          </section>

          <div class="clean-grid">
            <!-- 2) Repertório do Dia (Setlist) -->
            <section class="panel setlist-panel clean-setlist">
              <div class="segmented-tabs">
                <button type="button" data-sidebar-tab="setlist" class="${sidebarTab === 'setlist' ? 'active' : ''}">
                  Repertório do Dia (${setlistSongs.length})
                </button>
                <button type="button" data-sidebar-tab="library" class="${sidebarTab === 'library' ? 'active' : ''}">
                  Acervo (${songs.length})
                </button>
              </div>

              ${
                sidebarTab === 'setlist'
                  ? `
                    <div class="setlist-body">
                      ${
                        setlistSongs.length === 0
                          ? `<div class="empty-state">
                              Seu Repertório do Dia está vazio.<br/>
                              Busque acima ou abra o <strong>Acervo</strong> para adicionar músicas (1ª, 2ª, 3ª...).
                            </div>`
                          : `<div class="setlist-list">
                              ${setlistSongs
                                .map((song, idx) => {
                                  const isActive = song.id === activeSong?.id;
                                  return `
                                    <div
                                      class="setlist-item ${isActive ? 'active' : ''}"
                                      draggable="true"
                                      data-setlist-idx="${idx}"
                                      data-song-id="${esc(song.id)}"
                                    >
                                      <span class="setlist-pos mono">${idx + 1}ª</span>
                                      <div class="song-item-info">
                                        <strong>${esc(song.title)}</strong>
                                        <span>${song.blocks.length} slides${song.key ? ` · ${esc(song.key)}` : ''}</span>
                                      </div>
                                      <div class="setlist-item-actions">
                                        <button type="button" class="mini-icon-btn" data-setlist-move="${idx}:-1" title="Subir" ${idx === 0 ? 'disabled' : ''}>↑</button>
                                        <button type="button" class="mini-icon-btn" data-setlist-move="${idx}:1" title="Descer" ${idx === setlistSongs.length - 1 ? 'disabled' : ''}>↓</button>
                                        <button type="button" class="mini-icon-btn danger" data-setlist-remove="${esc(song.id)}" title="Remover">×</button>
                                      </div>
                                    </div>
                                  `;
                                })
                                .join('')}
                            </div>`
                      }

                      ${
                        nextSetlistSong
                          ? `<div class="setlist-footer">
                              <button
                                type="button"
                                class="btn btn-primary btn-block"
                                data-action="next-song"
                              >
                                Próxima: ${esc(nextSetlistSong.title)} →
                              </button>
                            </div>`
                          : ''
                      }
                    </div>
                  `
                  : `
                    <div class="song-list">
                      ${songs
                        .map((song) => {
                          const inSetlist = setlistIds.includes(song.id);
                          return `
                            <div class="song-item ${song.id === activeSong?.id ? 'active' : ''}" data-song-id="${esc(song.id)}">
                              <div class="song-item-info">
                                <strong>${esc(song.title)}</strong>
                                <span>${song.blocks.length} slides${song.key ? ` · ${esc(song.key)}` : ''}${song.artist ? ` · ${esc(song.artist)}` : ''}</span>
                              </div>
                              <div class="song-item-btns">
                                <button
                                  type="button"
                                  class="btn btn-sm ${inSetlist ? '' : 'btn-accent'}"
                                  data-add-setlist="${esc(song.id)}"
                                  title="${inSetlist ? 'Já está no Repertório' : 'Adicionar ao Repertório'}"
                                >
                                  ${inSetlist ? '✓' : '+ Setlist'}
                                </button>
                                ${
                                  songs.length > 1
                                    ? `<button type="button" class="icon-btn" data-delete-song="${esc(song.id)}" title="Remover do acervo">×</button>`
                                    : ''
                                }
                              </div>
                            </div>
                          `;
                        })
                        .join('')}
                    </div>
                  `
              }
            </section>

            <!-- 3) Música Atual: Controles Essenciais + Letra Direta em Cards Limpos -->
            <section class="clean-stage">
              <div class="stage-header-card">
                <div class="stage-song-head">
                  <div class="stage-song-meta">
                    <h2 class="current-song-title">
                      ${esc(activeSong ? activeSong.title : 'Nenhuma música selecionada')}
                    </h2>
                    ${
                      activeSong?.artist
                        ? `<span class="stage-song-artist">${esc(activeSong.artist)}</span>`
                        : ''
                    }
                  </div>
                  ${
                    blackout
                      ? `<button type="button" class="btn btn-sm btn-danger" data-action="toggle-blackout">Mostrar letra</button>`
                      : ''
                  }
                </div>

                <!-- Controles Essenciais -->
                <div class="essential-controls three-cols">
                  <button type="button" class="btn essential-btn" data-action="prev" ${safeIdx <= 0 ? 'disabled' : ''}>
                    ← Anterior
                  </button>
                  <button type="button" class="btn btn-primary essential-btn" data-action="next" ${safeIdx >= slides.length - 1 ? 'disabled' : ''}>
                    Próximo →
                  </button>
                  <button type="button" class="btn btn-primary essential-btn" data-action="open-projection-stage">
                    Abrir Projeção
                  </button>
                </div>

                <div class="operator-mic-live" data-operator-mic-live style="display:none" aria-live="polite"></div>

                ${
                  isListening && settings.speechProvider !== 'web_speech'
                    ? `<div class="mini-meter-wrap" aria-hidden="true">
                        <div class="mini-meter-track">
                          <div class="mini-meter-fill" data-mini-meter-fill style="width:0%"></div>
                        </div>
                      </div>`
                    : ''
                }
                ${micError ? `<div class="inline-alert error" style="margin:0">${esc(micError)}</div>` : ''}
                ${
                  canUndo
                    ? `<div class="essential-extras">
                        <button type="button" class="btn btn-sm btn-danger-ghost" data-action="undo-jump">↶ Desfazer último salto</button>
                      </div>`
                    : ''
                }
              </div>

              <section class="lyrics-cards-section" aria-label="Letra da música em cards">
                ${
                  slides.length === 0
                    ? `<div class="panel empty-state">Busque ou selecione uma música para ver a letra em cards.</div>`
                    : `<div class="lyrics-cards-list" data-cards-list>
                        ${slides
                          .map((b, idx) => {
                            const isCurrent = idx === safeIdx;
                            const isChorus = b.type === 'chorus';
                            const isEditing = editingCardIdx === idx;
                            const kindLabel = isChorus ? 'Refrão' : '';
                            return `
                              <article
                                class="lyric-card ${isChorus ? 'is-chorus' : ''} ${isCurrent ? 'is-current' : ''} ${isEditing ? 'is-editing' : ''}"
                                data-card-idx="${idx}"
                              >
                                <div class="lyric-card-top">
                                  <div class="lyric-card-left">
                                    <button
                                      type="button"
                                      class="card-drag-handle"
                                      data-card-drag-handle="${idx}"
                                      title="Segure e arraste para reordenar"
                                      aria-label="Segure e arraste para reordenar"
                                    >⋮⋮</button>
                                    ${kindLabel ? `<span class="card-tag-chorus">${kindLabel}</span>` : ''}
                                    ${isCurrent ? `<span class="card-tag-live">No ar</span>` : ''}
                                  </div>
                                  <div class="lyric-card-actions">
                                    <button
                                      type="button"
                                      class="card-icon-btn"
                                      data-card-move="${idx}:-1"
                                      title="Mover para cima"
                                      aria-label="Mover para cima"
                                      ${idx === 0 ? 'disabled' : ''}
                                    >↑</button>
                                    <button
                                      type="button"
                                      class="card-icon-btn"
                                      data-card-move="${idx}:1"
                                      title="Mover para baixo"
                                      aria-label="Mover para baixo"
                                      ${idx === slides.length - 1 ? 'disabled' : ''}
                                    >↓</button>
                                    <button
                                      type="button"
                                      class="card-icon-btn"
                                      data-card-edit="${idx}"
                                      title="Editar este trecho"
                                      aria-label="Editar este trecho"
                                    >✏️</button>
                                    <button
                                      type="button"
                                      class="card-icon-btn"
                                      data-card-dup="${idx}"
                                      title="Duplicar logo abaixo"
                                      aria-label="Duplicar logo abaixo"
                                    >📋</button>
                                    ${
                                      slides.length > 1
                                        ? `<button
                                            type="button"
                                            class="card-icon-btn is-danger"
                                            data-card-del="${idx}"
                                            title="Remover trecho"
                                            aria-label="Remover trecho"
                                          >🗑️</button>`
                                        : ''
                                    }
                                  </div>
                                </div>

                                ${
                                  isEditing
                                    ? `<div class="lyric-card-editor">
                                        <textarea
                                          class="card-edit-textarea"
                                          data-card-textarea="${idx}"
                                          rows="${Math.max(3, Math.min(8, editingCardText.split('\n').length + 1))}"
                                        >${esc(editingCardText)}</textarea>
                                        <div class="lyric-card-editor-btns">
                                          <button type="button" class="btn btn-sm" data-card-cancel="${idx}">Cancelar</button>
                                          <button type="button" class="btn btn-sm btn-primary" data-card-save="${idx}">Salvar</button>
                                        </div>
                                      </div>`
                                    : `<div class="lyric-card-body" data-card-select="${idx}" role="button" tabindex="0">
                                        ${b.lines.map((line) => `<p>${esc(line)}</p>`).join('')}
                                      </div>`
                                }
                              </article>
                            `;
                          })
                          .join('')}
                      </div>`
                }
              </section>
            </section>
          </div>
        </main>

        <!-- Botão fixo sempre visível do Microfone + Aviso amigável de permissão -->
        <div class="mic-notice-host" data-mic-notice-host style="display:none"></div>
        <button
          type="button"
          class="mic-fab state-${micUiState}"
          data-action="fab-mic"
          title="${micUiState === 'listening' ? 'Microfone ativo (toque para parar)' : micUiState === 'denied' ? 'Microfone bloqueado (toque para liberar)' : 'Ativar microfone automático'}"
          aria-label="${micUiState === 'listening' ? 'Microfone ativo (toque para parar)' : micUiState === 'denied' ? 'Microfone bloqueado (toque para liberar)' : 'Ativar microfone automático'}"
        >
          ${renderMicIconSvg(micUiState, 24)}
          <span class="mic-fab-label">${micUiState === 'listening' ? 'Ouvindo' : micUiState === 'denied' ? 'Liberar' : 'Mic'}</span>
        </button>
      </div>
    `;

    root.appendChild(modalContainer);

    if (prevFocused) {
      const searchEl = root.querySelector('[data-input="quick-search"]');
      if (searchEl) {
        searchEl.focus();
        if (typeof prevSelStart === 'number') {
          try {
            searchEl.setSelectionRange(prevSelStart, prevSelStart);
          } catch {
            // ignora em input[type=search] se não suportar
          }
        }
      }
    }

    updateMeterDom();
    updateMicLiveDom();
    updateSearchResultsDom();
    renderMicNoticeOnly();
    bindMainEvents();

    if (editingCardIdx !== null) {
      const ta = root.querySelector(`[data-card-textarea="${editingCardIdx}"]`);
      if (ta) {
        ta.focus();
        try {
          ta.setSelectionRange(ta.value.length, ta.value.length);
        } catch {
          // ignora
        }
      }
    }
  };

  const bindMainEvents = () => {
    root.querySelector('[data-action="open-projection-stage"]')?.addEventListener('click', () => openProjectionWindow(false));
    root.querySelector('[data-action="toggle-theme"]')?.addEventListener('click', toggleTheme);
    root.querySelector('[data-action="open-settings"]')?.addEventListener('click', () => openSettingsModal());
    root.querySelector('[data-action="toggle-blackout"]')?.addEventListener('click', () => {
      blackout = !blackout;
      publish();
      render();
    });
    root.querySelector('[data-action="undo-jump"]')?.addEventListener('click', undoLastAutoJump);
    root.querySelector('[data-action="prev"]')?.addEventListener('click', () => goToSlide(getSafeIndex() - 1, 'Retrocesso manual.'));
    root.querySelector('[data-action="next"]')?.addEventListener('click', () => goToSlide(getSafeIndex() + 1, 'Avanço manual.'));
    root.querySelector('[data-action="next-song"]')?.addEventListener('click', goToNextSong);
    root.querySelector('[data-action="fab-mic"]')?.addEventListener('click', () => {
      if (isListening) {
        stopListening();
      } else {
        void startListening();
      }
    });
    root.querySelector('[data-action="trigger-search"]')?.addEventListener('click', () => {
      const q = root.querySelector('[data-input="quick-search"]')?.value ?? searchQuery;
      searchQuery = q;
      void executeOnlineSearch(q, { force: true });
    });
    root.querySelector('[data-action="clear-search"]')?.addEventListener('click', () => {
      clearSearchBar();
      root.querySelector('[data-input="quick-search"]')?.focus();
    });

    const quickSearchInput = root.querySelector('[data-input="quick-search"]');
    quickSearchInput?.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      scheduleOnlineSearch(searchQuery);
      updateSearchResultsDom();
    });
    quickSearchInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        clearSearchBar();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        searchQuery = e.target.value;
        void executeOnlineSearch(searchQuery, { force: true });
      }
    });

    root.querySelectorAll('[data-sidebar-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sidebarTab = btn.getAttribute('data-sidebar-tab');
        render();
      });
    });

    root.querySelectorAll('[data-song-id]').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        selectSong(el.getAttribute('data-song-id'));
      });
    });

    root.querySelectorAll('[data-add-setlist]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        addToSetlist(btn.getAttribute('data-add-setlist'));
      });
    });

    root.querySelectorAll('[data-setlist-remove]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeFromSetlist(btn.getAttribute('data-setlist-remove'));
      });
    });

    root.querySelectorAll('[data-setlist-move]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const [idxStr, deltaStr] = (btn.getAttribute('data-setlist-move') ?? '').split(':');
        const idx = Number(idxStr);
        const delta = Number(deltaStr);
        moveSetlistItem(idx, idx + delta);
      });
    });

    // Drag-and-drop para reordenar o Setlist
    root.querySelectorAll('[data-setlist-idx]').forEach((row) => {
      const idx = Number(row.getAttribute('data-setlist-idx'));
      row.addEventListener('dragstart', (e) => {
        dragSetlistIdx = idx;
        row.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(idx));
        }
      });
      row.addEventListener('dragover', (e) => {
        e.preventDefault();
        row.classList.add('drag-over');
      });
      row.addEventListener('dragleave', () => {
        row.classList.remove('drag-over');
      });
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drag-over');
        if (dragSetlistIdx !== null && dragSetlistIdx !== idx) {
          moveSetlistItem(dragSetlistIdx, idx);
        }
        dragSetlistIdx = null;
      });
      row.addEventListener('dragend', () => {
        row.classList.remove('dragging');
        dragSetlistIdx = null;
      });
    });

    root.querySelectorAll('[data-delete-song]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (songs.length <= 1) return;
        const id = btn.getAttribute('data-delete-song');
        songs = songs.filter((s) => s.id !== id);
        saveSongs(songs);
        setlistIds = setlistIds.filter((sid) => sid !== id);
        saveSetlist(setlistIds);
        if (activeSongId === id) {
          selectSong(songs[0].id);
        } else {
          render();
        }
      });
    });

    // Clique no corpo do card envia/seleciona aquela estrofe para o palco/projeção
    root.querySelectorAll('[data-card-select]').forEach((body) => {
      const selectCard = () => {
        const idx = Number(body.getAttribute('data-card-select'));
        if (Number.isInteger(idx)) {
          goToSlide(idx, `Seleção manual direta da parte ${idx + 1}.`);
        }
      };
      body.addEventListener('click', selectCard);
      body.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectCard();
        }
      });
    });

    // Botões de editar (inline), duplicar, remover e setas ↑/↓
    root.querySelectorAll('[data-card-edit]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.getAttribute('data-card-edit'));
        const block = getSlides()[idx];
        if (!block) return;
        editingCardIdx = editingCardIdx === idx ? null : idx;
        editingCardText = editingCardIdx === null ? '' : block.lines.join('\n');
        render();
      });
    });

    root.querySelectorAll('[data-card-cancel]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        editingCardIdx = null;
        editingCardText = '';
        render();
      });
    });

    root.querySelectorAll('[data-card-save]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.getAttribute('data-card-save'));
        const ta = root.querySelector(`[data-card-textarea="${idx}"]`);
        saveCardEdit(idx, ta ? ta.value : editingCardText);
      });
    });

    root.querySelectorAll('[data-card-textarea]').forEach((ta) => {
      ta.addEventListener('input', (e) => {
        editingCardText = e.target.value;
      });
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          editingCardIdx = null;
          editingCardText = '';
          render();
        } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          const idx = Number(ta.getAttribute('data-card-textarea'));
          saveCardEdit(idx, ta.value);
        }
      });
    });

    root.querySelectorAll('[data-card-dup]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.getAttribute('data-card-dup'));
        duplicateCard(idx);
      });
    });

    root.querySelectorAll('[data-card-del]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.getAttribute('data-card-del'));
        deleteCard(idx);
      });
    });

    root.querySelectorAll('[data-card-move]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const [idxStr, deltaStr] = (btn.getAttribute('data-card-move') ?? '').split(':');
        const idx = Number(idxStr);
        const delta = Number(deltaStr);
        moveCard(idx, idx + delta);
      });
    });

    // Arrastar e soltar unificado (Pointer Events: compatível com toque no Android/iOS + mouse no desktop)
    const cardsList = root.querySelector('[data-cards-list]');
    if (cardsList) {
      let activeDrag = null; // { pointerId, fromIdx, currentTargetIdx, sourceEl }

      const clearDragClasses = () => {
        cardsList.querySelectorAll('.lyric-card').forEach((c) => {
          c.classList.remove('is-dragging', 'is-drop-above', 'is-drop-below');
        });
      };

      const findTargetCard = (clientY) => {
        const cards = [...cardsList.querySelectorAll('[data-card-idx]')];
        for (const card of cards) {
          const rect = card.getBoundingClientRect();
          if (clientY >= rect.top && clientY <= rect.bottom) {
            return { card, idx: Number(card.getAttribute('data-card-idx')), rect };
          }
        }
        if (cards.length === 0) return null;
        const firstRect = cards[0].getBoundingClientRect();
        if (clientY < firstRect.top) {
          return { card: cards[0], idx: 0, rect: firstRect };
        }
        const lastCard = cards[cards.length - 1];
        return {
          card: lastCard,
          idx: Number(lastCard.getAttribute('data-card-idx')),
          rect: lastCard.getBoundingClientRect(),
        };
      };

      cardsList.querySelectorAll('[data-card-drag-handle]').forEach((handle) => {
        handle.addEventListener('pointerdown', (e) => {
          if (editingCardIdx !== null) return;
          if (e.button !== 0 && e.pointerType === 'mouse') return;
          const fromIdx = Number(handle.getAttribute('data-card-drag-handle'));
          const sourceEl = handle.closest('[data-card-idx]');
          if (!sourceEl || !Number.isInteger(fromIdx)) return;

          e.preventDefault();
          e.stopPropagation();
          try {
            handle.setPointerCapture(e.pointerId);
          } catch {
            // ignora se navegador recusar
          }
          activeDrag = {
            pointerId: e.pointerId,
            fromIdx,
            targetIdx: fromIdx,
            sourceEl,
          };
          sourceEl.classList.add('is-dragging');
        });

        handle.addEventListener('pointermove', (e) => {
          if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
          e.preventDefault();
          const hit = findTargetCard(e.clientY);
          cardsList.querySelectorAll('.is-drop-above, .is-drop-below').forEach((c) => {
            c.classList.remove('is-drop-above', 'is-drop-below');
          });
          if (hit && hit.idx !== activeDrag.fromIdx) {
            activeDrag.targetIdx = hit.idx;
            hit.card.classList.add(hit.idx < activeDrag.fromIdx ? 'is-drop-above' : 'is-drop-below');
          } else {
            activeDrag.targetIdx = activeDrag.fromIdx;
          }
        });

        const finishDrag = (e) => {
          if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
          const { fromIdx, targetIdx } = activeDrag;
          activeDrag = null;
          clearDragClasses();
          try {
            handle.releasePointerCapture(e.pointerId);
          } catch {
            // ignora
          }
          if (fromIdx !== targetIdx) {
            moveCard(fromIdx, targetIdx);
          }
        };

        handle.addEventListener('pointerup', finishDrag);
        handle.addEventListener('pointercancel', finishDrag);
      });
    }
  };

  const onKeyDown = (e) => {
    if (settingsOpen && e.key === 'Escape') {
      closeSettingsModal();
      return;
    }

    if (modalContainer.innerHTML.trim() !== '') return;
    const target = e.target;
    const tag = target?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
      return;
    }

    const hk = settings.hotkeys ?? DEFAULT_HOTKEYS;

    if (
      e.code === hk.next ||
      (hk.next === 'ArrowRight' &&
        (e.code === 'ArrowDown' || e.code === 'Space' || e.code === 'PageDown'))
    ) {
      e.preventDefault();
      goToSlide(getSafeIndex() + 1, 'Avanço manual por atalho de teclado.');
    } else if (
      e.code === hk.prev ||
      (hk.prev === 'ArrowLeft' && (e.code === 'ArrowUp' || e.code === 'PageUp'))
    ) {
      e.preventDefault();
      goToSlide(getSafeIndex() - 1, 'Retrocesso manual por atalho de teclado.');
    } else if (e.code === 'Home') {
      e.preventDefault();
      goToSlide(0, 'Retorno ao primeiro slide (Home).');
    } else if (e.code === 'End') {
      e.preventDefault();
      goToSlide(getSlides().length - 1, 'Salto para o último slide (End).');
    } else if (e.code === hk.mode) {
      e.preventDefault();
      toggleControlMode();
    } else if (e.code === hk.blackout) {
      e.preventDefault();
      blackout = !blackout;
      publish();
      render();
    } else if (e.code === hk.chorus) {
      e.preventDefault();
      jumpToChorus();
    } else if (e.code === hk.mic) {
      e.preventDefault();
      toggleListening();
    } else if (e.code === hk.undo) {
      e.preventDefault();
      undoLastAutoJump();
    } else if (e.code === hk.nextSong) {
      e.preventDefault();
      goToNextSong();
    }
  };

  window.addEventListener('keydown', onKeyDown);

  publish();
  syncClient.sendHeartbeat('operator');
  const hbTimer = window.setInterval(() => {
    syncClient.sendHeartbeat('operator');
    const now = Date.now();
    let changed = false;
    for (const [peerId, ts] of projectionPeers.entries()) {
      if (now - ts > 6500) {
        projectionPeers.delete(peerId);
        changed = true;
      }
    }
    if (changed) updateSyncPill();
  }, 2000);

  AudioMeterService.listAudioInputs()
    .then((list) => {
      audioDevices = list;
    })
    .catch(() => {});

  queryMicPermissionState()
    .then((perm) => {
      if ((perm === 'denied' || perm === 'insecure') && !isListening) {
        micUiState = 'denied';
        const btn = root.querySelector('[data-action="fab-mic"]');
        if (btn) {
          btn.className = 'mic-fab state-denied';
          btn.innerHTML = `${renderMicIconSvg('denied', 24)}<span class="mic-fab-label">Liberar</span>`;
        }
      }
    })
    .catch(() => {});

  render();

  return () => {
    cancelOnlineSearch();
    window.clearInterval(hbTimer);
    window.removeEventListener('keydown', onKeyDown);
    stopListening();
    syncClient.destroy();
  };
}
