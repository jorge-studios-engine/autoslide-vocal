import { normalizeSongBlocks } from '../engine/lyricsParser.js';
import {
  computeKaraokeWordIndex,
  flattenSlidesToLines,
  isKaraokeLineComplete,
  matchLine,
  matchSlide,
  splitLineWords,
} from '../engine/matcher.js';
import { detectStageCommand } from '../engine/stageCommands.js';
import { releaseMicPermissionProbe } from '../services/audioMeter.js';
import { formatSpeechErrorMessage, WebSpeechService } from '../services/speechService.js';
import {
  applyTheme,
  DEFAULT_PROJECTION_SETTINGS,
  loadSettings,
  loadSyncSnapshot,
  loadTheme,
  saveSettings,
  saveTheme,
} from '../services/storage.js';
import { SyncClient } from '../services/syncChannel.js';
import { esc } from './dom.js';
import {
  classifyMicError,
  getLastWords,
  isInsecureLanContext,
  queryMicPermissionState,
  renderMicIconSvg,
} from './micUi.js';

function emptySnapshot() {
  return {
    songId: null,
    songTitle: 'AutoSlide Vocal',
    slides: [],
    currentIndex: 0,
    currentLineIndex: 0,
    controlMode: 'manual',
    micActive: false,
    stageCommandsEnabled: true,
    blackout: false,
    projectionSettings: { ...DEFAULT_PROJECTION_SETTINGS },
    updatedAt: Date.now(),
  };
}

function sanitizeSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return emptySnapshot();
  const normalized = normalizeSongBlocks({ blocks: Array.isArray(raw.slides) ? raw.slides : [] });
  const slides = normalized.blocks ?? [];
  const lines = flattenSlidesToLines(slides);
  const safeIndex =
    slides.length === 0
      ? 0
      : Number.isInteger(raw.currentIndex)
        ? Math.max(0, Math.min(raw.currentIndex, slides.length - 1))
        : 0;
  let safeLineIndex = 0;
  if (lines.length > 0) {
    if (Number.isInteger(raw.currentLineIndex)) {
      safeLineIndex = Math.max(0, Math.min(raw.currentLineIndex, lines.length - 1));
    } else {
      const firstOfSlide = lines.find((l) => l.slideIndex === safeIndex);
      safeLineIndex = firstOfSlide ? firstOfSlide.lineIndex : 0;
    }
  }

  const incomingProj =
    raw.projectionSettings && typeof raw.projectionSettings === 'object'
      ? raw.projectionSettings
      : {};
  const savedVersion = Number(incomingProj.version || 1);
  const validMode =
    incomingProj.displayMode === 'slides' || incomingProj.displayMode === 'teleprompter'
      ? incomingProj.displayMode
      : DEFAULT_PROJECTION_SETTINGS.displayMode;

  const projSettings =
    savedVersion < 2
      ? {
          ...DEFAULT_PROJECTION_SETTINGS,
          ...incomingProj,
          version: DEFAULT_PROJECTION_SETTINGS.version,
          displayMode: validMode,
          autoFit: true,
          textScalePct: DEFAULT_PROJECTION_SETTINGS.textScalePct,
          fontSizePx: DEFAULT_PROJECTION_SETTINGS.fontSizePx,
        }
      : {
          ...DEFAULT_PROJECTION_SETTINGS,
          ...incomingProj,
          version: DEFAULT_PROJECTION_SETTINGS.version,
          displayMode: validMode,
        };
  projSettings.karaokeHighlight =
    typeof incomingProj.karaokeHighlight === 'boolean'
      ? incomingProj.karaokeHighlight
      : true;

  return {
    ...emptySnapshot(),
    ...raw,
    slides,
    currentIndex: safeIndex,
    currentLineIndex: safeLineIndex,
    stageCommandsEnabled:
      typeof raw.stageCommandsEnabled === 'boolean' ? raw.stageCommandsEnabled : true,
    projectionSettings: projSettings,
  };
}

/**
 * Agrupa linhas achatadas em blocos lógicos contíguos (estrofe/refrão) para renderização
 * visual clara no modo Teleprompter.
 */
function groupLinesByLogicalBlock(lines) {
  const groups = [];
  for (const line of lines) {
    const last = groups[groups.length - 1];
    if (
      last &&
      last.baseBlockCode === line.baseBlockCode &&
      last.blockType === line.blockType &&
      !line.isLogicalBlockStart
    ) {
      last.lines.push(line);
    } else {
      groups.push({
        baseBlockCode: line.baseBlockCode,
        blockType: line.blockType,
        blockLabel: line.blockLabel,
        startLineIndex: line.lineIndex,
        lines: [line],
      });
    }
  }
  return groups;
}

/**
 * Solicita Fullscreen API e tenta travar em landscape com fallback gracioso.
 */
export async function toggleFullscreenLandscape(targetEl = document.documentElement) {
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
  try {
    if (!fsEl) {
      if (targetEl.requestFullscreen) {
        await targetEl.requestFullscreen();
      } else if (targetEl.webkitRequestFullscreen) {
        await targetEl.webkitRequestFullscreen();
      }
      if (screen.orientation?.lock) {
        try {
          await screen.orientation.lock('landscape');
        } catch {
          // Fallback gracioso: iOS/desktop podem negar orientation.lock
        }
      }
      return true;
    } else {
      if (screen.orientation?.unlock) {
        try {
          screen.orientation.unlock();
        } catch {
          // ignora
        }
      }
      if (document.exitFullscreen) {
        await document.exitFullscreen();
      } else if (document.webkitExitFullscreen) {
        await document.webkitExitFullscreen();
      }
      return false;
    }
  } catch {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  }
}

/**
 * Ajusta dinamicamente o tamanho da fonte via busca binária para que a letra
 * ocupe praticamente toda a largura e altura útil da tela (92%–96% da largura,
 * de uma ponta a outra), tanto na vertical (portrait) quanto na horizontal
 * (landscape), sem cortar o topo nem as laterais.
 */
function fitTextToContainer(containerEl, lyricsEl, maxFontPx = 260, minFontPx = 22) {
  if (!containerEl || !lyricsEl) return;

  const metaEl = containerEl.querySelector('.projection-meta');
  const metaHeight = metaEl ? metaEl.getBoundingClientRect().height + 10 : 0;
  const rectW = Math.floor(containerEl.clientWidth || containerEl.getBoundingClientRect().width || window.innerWidth);
  const rectH = Math.floor(containerEl.clientHeight || containerEl.getBoundingClientRect().height || window.innerHeight);
  if (rectW < 80 || rectH < 80) return;

  const availW = Math.max(120, Math.floor(rectW * 0.96));
  const availH = Math.max(100, Math.floor((rectH - metaHeight) * 0.93));
  const safeMax = Math.max(minFontPx, Math.min(300, Math.round(Number(maxFontPx) || 260)));

  const fitsAt = (px) => {
    lyricsEl.style.fontSize = `${px}px`;
    if (lyricsEl.scrollHeight > availH) return false;
    if (lyricsEl.scrollWidth > availW + 2) return false;
    return true;
  };

  if (fitsAt(safeMax)) {
    lyricsEl.style.fontSize = `${safeMax}px`;
    return;
  }

  let low = minFontPx;
  let high = safeMax;
  let best = minFontPx;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (fitsAt(mid)) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  lyricsEl.style.fontSize = `${best}px`;
}

export function mountProjectionView(root) {
  const params = new URLSearchParams(window.location.search);
  let snapshot = sanitizeSnapshot(loadSyncSnapshot());
  const localSettings = loadSettings();
  let currentTheme = applyTheme(loadTheme());
  let wakeLockSentinel = null;
  let connected = false;
  let lastOperatorPing = 0;
  let showHud = params.get('fs') === '1';
  let hideTimer = null;
  let fitRaf = null;
  let fitTimers = [];
  let lastTouchAt = 0;
  let resizeObserver = null;
  let renderedSongKey = '';
  let renderedMode = '';
  let renderedActiveLineIndex = -1;
  let karaokeWordIndex = -1;

  // Estado do microfone na projeção (auto-ativado se o Operador já ligou Mic Auto)
  let micState = isInsecureLanContext() ? 'denied' : 'off'; // 'off' | 'listening' | 'denied'
  let micNotice = null; // { title, message, httpsUrl }
  let micStarting = false;
  let micStartedBySync = false;
  let micDismissedByUser = false;
  let lastOperatorMicActive = Boolean(snapshot.micActive);
  let lastHeardWords = '';
  let speechPeekStatus = ''; // texto de erro/status real para exibir na pílula
  let speechPeekLevel = 'normal'; // 'normal' | 'warn' | 'error'
  let micPulseTimer = null;
  let pendingMatch = null;
  let lastTransitionAt = 0;
  let lastStageCommandAt = 0;

  const speechService = new WebSpeechService();

  const getDisplayMode = () =>
    snapshot.projectionSettings?.displayMode === 'slides' ? 'slides' : 'teleprompter';

  const isKaraokeEnabled = () =>
    snapshot.projectionSettings?.karaokeHighlight !== false;

  const renderLineWordsHtml = (lineText, wordIdx) => {
    const words = splitLineWords(lineText);
    if (words.length === 0) return esc(lineText);
    return words
      .map((word, idx) => {
        const sungCls = idx <= wordIdx ? ' is-sung' : '';
        return `<span class="tp-word${sungCls}" data-tp-word-idx="${idx}">${esc(word)}</span>`;
      })
      .join(' ');
  };

  const updateActiveLineKaraokeDom = () => {
    if (!isKaraokeEnabled() || getDisplayMode() !== 'teleprompter') return;
    const activeEl = root.querySelector('.tp-line.is-active');
    if (!activeEl) return;
    const wordEls = activeEl.querySelectorAll('[data-tp-word-idx]');
    if (wordEls.length === 0) return;
    wordEls.forEach((el) => {
      const idx = Number(el.getAttribute('data-tp-word-idx'));
      el.classList.toggle('is-sung', idx <= karaokeWordIndex);
    });
  };

  const getSongKey = () =>
    `${snapshot.songId ?? ''}|${snapshot.slides?.length ?? 0}|${(snapshot.slides ?? []).map((b) => b.id || b.code).join(',')}|${snapshot.blackout ? 'B' : 'L'}|${currentTheme}|${Math.round(Number(snapshot.projectionSettings?.textScalePct) || 100)}|${snapshot.projectionSettings?.uppercase ? 'U' : 'N'}|${snapshot.projectionSettings?.showSongTitle ? 'T' : '0'}|${snapshot.projectionSettings?.showBlockBadge ? 'K' : '0'}|${snapshot.projectionSettings?.karaokeHighlight !== false ? 'KR1' : 'KR0'}|${snapshot.projectionSettings?.textAlign ?? 'center'}`;

  const updateTranscriptPeekDom = () => {
    const el = root.querySelector('[data-proj-transcript-peek]');
    if (!el) return;
    if (micState !== 'listening' && !speechPeekStatus) {
      el.style.display = 'none';
      el.className = 'proj-transcript-peek';
      el.innerHTML = '';
      return;
    }
    el.style.display = 'inline-flex';
    const hasStatusError = Boolean(speechPeekStatus);
    el.className = `proj-transcript-peek${hasStatusError ? ` is-${speechPeekLevel}` : ''}`;
    const preview = hasStatusError
      ? esc(speechPeekStatus)
      : lastHeardWords
        ? `“${esc(lastHeardWords)}”`
        : 'Ouvindo voz...';
    el.innerHTML = `<span class="peek-dot"></span><span class="peek-text">${preview}</span>`;
  };

  const bumpMicPulse = () => {
    setMicPulse(0.75);
    if (micPulseTimer !== null) window.clearTimeout(micPulseTimer);
    micPulseTimer = window.setTimeout(() => {
      micPulseTimer = null;
      setMicPulse(0);
    }, 260);
  };

  const updateMicVisuals = () => {
    const btn = root.querySelector('[data-action="proj-mic"]');
    if (btn) {
      btn.className = `proj-mic-fab state-${micState}`;
      btn.setAttribute(
        'aria-label',
        micState === 'listening'
          ? 'Microfone ativo (toque para desligar)'
          : micState === 'denied'
            ? 'Microfone bloqueado (toque para tentar novamente)'
            : 'Ativar microfone automático',
      );
      btn.setAttribute('title', btn.getAttribute('aria-label'));
      btn.innerHTML = renderMicIconSvg(micState, 19);
    }
    updateTranscriptPeekDom();
  };

  const setMicPulse = (rms) => {
    const btn = root.querySelector('[data-action="proj-mic"]');
    if (!btn) return;
    const pulse = Math.max(0, Math.min(1, Number(rms) || 0));
    btn.style.setProperty('--mic-pulse', pulse.toFixed(3));
  };

  const renderMicNoticeOnly = () => {
    const host = root.querySelector('[data-proj-mic-notice]');
    if (!host) return;
    if (!micNotice) {
      host.innerHTML = '';
      host.style.display = 'none';
      return;
    }
    host.style.display = 'block';
    host.innerHTML = `
      <div class="mic-help-toast" role="alert">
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
          <button type="button" class="btn btn-sm btn-accent" data-action="retry-proj-mic">Tentar novamente</button>
        </div>
      </div>
    `;
    host.querySelector('[data-action="close-mic-notice"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      micNotice = null;
      renderMicNoticeOnly();
    });
    host.querySelector('[data-action="retry-proj-mic"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      micDismissedByUser = false;
      void startProjMic({ fromSync: false });
    });
  };

  const clearFitTimers = () => {
    if (fitRaf !== null) {
      cancelAnimationFrame(fitRaf);
      fitRaf = null;
    }
    for (const id of fitTimers) {
      window.clearTimeout(id);
    }
    fitTimers = [];
  };

  const requestScreenWakeLock = async () => {
    if (typeof navigator === 'undefined' || !navigator.wakeLock?.request) return;
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    try {
      if (wakeLockSentinel && !wakeLockSentinel.released) return;
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinel.addEventListener?.('release', () => {
        wakeLockSentinel = null;
      });
    } catch {
      // Fallback silencioso caso o navegador/bateria recuse Wake Lock
      wakeLockSentinel = null;
    }
  };

  const releaseScreenWakeLock = async () => {
    if (!wakeLockSentinel) return;
    try {
      await wakeLockSentinel.release();
    } catch {
      // ignora
    }
    wakeLockSentinel = null;
  };

  const toggleTheme = () => {
    currentTheme = applyTheme(saveTheme(currentTheme === 'dark' ? 'light' : 'dark'));
    snapshot = {
      ...snapshot,
      theme: currentTheme,
      source: 'projection',
      updatedAt: Date.now(),
    };
    client.publishState(snapshot);
    render();
    scheduleHideHud();
  };

  const runFitTextNow = () => {
    if (getDisplayMode() !== 'slides') return;
    const stage = root.querySelector('.projection-stage');
    const lyrics = root.querySelector('.projection-lyrics');
    const proj = snapshot.projectionSettings ?? DEFAULT_PROJECTION_SETTINGS;
    if (stage && lyrics) {
      const w = stage.clientWidth || stage.getBoundingClientRect().width || window.innerWidth;
      const h = stage.clientHeight || stage.getBoundingClientRect().height || window.innerHeight;
      if (w < 80 || h < 80) return;

      const autoFit = proj.autoFit !== false;
      const scalePct = Math.max(60, Math.min(150, Number(proj.textScalePct) || 100)) / 100;
      const maxCap = autoFit
        ? Math.max(40, Math.min(320, Math.round(Math.min(h * 0.85, Math.max(w * 0.42, h * 0.72)) * scalePct)))
        : Math.max(36, Math.min(260, Number(proj.fontSizePx) || 180));

      fitTextToContainer(stage, lyrics, maxCap, 20);
    }
  };

  const scheduleFitText = () => {
    if (fitRaf !== null) cancelAnimationFrame(fitRaf);
    fitRaf = requestAnimationFrame(() => {
      fitRaf = null;
      runFitTextNow();
    });
  };

  /**
   * Reagendamento duplo (requestAnimationFrame + 180ms + 350ms) para evitar calcular
   * a fonte no meio da animação de rotação portrait <-> landscape no celular.
   */
  const scheduleFitTextBurst = () => {
    clearFitTimers();
    fitRaf = requestAnimationFrame(() => {
      fitRaf = null;
      runFitTextNow();
    });
    fitTimers.push(window.setTimeout(runFitTextNow, 180));
    fitTimers.push(window.setTimeout(runFitTextNow, 350));
  };

  /**
   * Atualiza visualmente o destaque das linhas no modo Teleprompter e rola
   * suavemente para posicionar a linha ativa no terço superior/central (~34%).
   */
  const updateTeleprompterActiveLine = (smooth = true) => {
    const scroller = root.querySelector('[data-tp-scroll]');
    if (!scroller) return;
    const lines = flattenSlidesToLines(snapshot.slides ?? []);
    const activeIdx = snapshot.currentLineIndex ?? 0;
    const lineChanged = activeIdx !== renderedActiveLineIndex;
    if (lineChanged) {
      karaokeWordIndex = -1;
    }

    const lineEls = scroller.querySelectorAll('[data-tp-line-idx]');
    let activeEl = null;

    lineEls.forEach((el) => {
      const idx = Number(el.getAttribute('data-tp-line-idx'));
      const isPast = idx < activeIdx;
      const isActive = idx === activeIdx;
      const isUpcoming = idx > activeIdx;
      const wasActive = el.classList.contains('is-active');
      el.classList.toggle('is-past', isPast);
      el.classList.toggle('is-active', isActive);
      el.classList.toggle('is-upcoming', isUpcoming);

      if (isActive) {
        activeEl = el;
        if (isKaraokeEnabled() && (lineChanged || !el.querySelector('[data-tp-word-idx]'))) {
          const lineObj = lines[idx];
          if (lineObj) {
            el.innerHTML = renderLineWordsHtml(lineObj.text, karaokeWordIndex);
          }
        }
      } else if (wasActive && el.querySelector('[data-tp-word-idx]')) {
        const lineObj = lines[idx];
        el.textContent = lineObj ? lineObj.text : el.textContent;
      }
    });

    renderedActiveLineIndex = activeIdx;
    updateActiveLineKaraokeDom();

    if (activeEl) {
      const viewportH = scroller.clientHeight || window.innerHeight;
      const targetOffset =
        activeEl.offsetTop - Math.round(viewportH * 0.34) + Math.round(activeEl.offsetHeight / 2);
      const clampedTop = Math.max(0, targetOffset);
      try {
        scroller.scrollTo({
          top: clampedTop,
          behavior: smooth ? 'smooth' : 'auto',
        });
      } catch {
        scroller.scrollTop = clampedTop;
      }
    }

    updateHudStatusText();
  };

  const updateHudStatusText = () => {
    const textEl = root.querySelector('[data-hud-text]');
    const dotEl = root.querySelector('[data-hud-dot]');
    if (dotEl) {
      dotEl.className = `hud-dot ${connected ? 'online' : 'offline'}`;
    }
    if (textEl) {
      const lines = flattenSlidesToLines(snapshot.slides ?? []);
      const mode = getDisplayMode();
      let info = '';
      if (mode === 'teleprompter' && lines.length > 0) {
        info = ` · L${(snapshot.currentLineIndex ?? 0) + 1}/${lines.length}`;
      } else if (snapshot.slides?.length > 0) {
        info = ` · ${snapshot.currentIndex + 1}/${snapshot.slides.length}`;
      }
      textEl.textContent = `${connected ? 'Ao vivo' : 'Offline'}${info}`;
    }
  };

  const scheduleHideHud = () => {
    if (hideTimer) window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      showHud = false;
      root.querySelector('.projection-hud')?.classList.remove('visible');
      root.querySelector('.proj-bottom-dock')?.classList.remove('hud-open');
    }, 3000);
  };

  const revealHud = () => {
    if (!showHud) {
      showHud = true;
      root.querySelector('.projection-hud')?.classList.add('visible');
      root.querySelector('.proj-bottom-dock')?.classList.add('hud-open');
    }
    scheduleHideHud();
  };

  const setDisplayMode = (nextMode) => {
    const mode = nextMode === 'slides' ? 'slides' : 'teleprompter';
    if (getDisplayMode() === mode) return;
    snapshot = {
      ...snapshot,
      projectionSettings: {
        ...(snapshot.projectionSettings ?? DEFAULT_PROJECTION_SETTINGS),
        displayMode: mode,
      },
      source: 'projection',
      updatedAt: Date.now(),
    };
    const latest = loadSettings();
    latest.projection.displayMode = mode;
    saveSettings(latest);
    client.publishState(snapshot);
    render();
    if (mode === 'slides') {
      scheduleFitTextBurst();
    } else {
      window.setTimeout(() => updateTeleprompterActiveLine(false), 60);
    }
    scheduleHideHud();
  };

  const handleToggleFullscreen = async () => {
    await toggleFullscreenLandscape(document.documentElement);
    render();
    if (getDisplayMode() === 'slides') {
      scheduleFitTextBurst();
    } else {
      window.setTimeout(() => updateTeleprompterActiveLine(false), 180);
      window.setTimeout(() => updateTeleprompterActiveLine(false), 350);
    }
    scheduleHideHud();
  };

  const publishProjectionUpdate = (lastVoiceEvent = null) => {
    const payload = {
      ...snapshot,
      source: 'projection',
      updatedAt: Date.now(),
    };
    if (lastVoiceEvent) {
      payload.lastVoiceEvent = lastVoiceEvent;
    } else {
      delete payload.lastVoiceEvent;
    }
    snapshot = payload;
    client.publishState(payload);
  };

  const jumpToLineManual = (lineIndex) => {
    const lines = flattenSlidesToLines(snapshot.slides ?? []);
    if (lines.length === 0) return;
    const clamped = Math.max(0, Math.min(lineIndex, lines.length - 1));
    const target = lines[clamped];
    const now = Date.now();
    const prevCode = lines[snapshot.currentLineIndex ?? 0]?.blockCode ?? '-';
    snapshot = {
      ...snapshot,
      currentLineIndex: clamped,
      currentIndex: target.slideIndex,
      updatedAt: now,
    };
    lastTransitionAt = now;
    pendingMatch = null;
    karaokeWordIndex = -1;
    updateTeleprompterActiveLine(true);
    publishProjectionUpdate({
      kind: 'manual',
      source: 'projeção-toque',
      transcript: '',
      fromCode: prevCode,
      toCode: target.blockCode,
      reasonCode: 'MANUAL_LINE_TAP',
      reasonText: `Toque na projeção: pulou para linha ${clamped + 1} (${target.blockCode}).`,
      scores: [],
    });
  };

  const stopProjMic = ({ byUser = false, clearPeekStatus = true } = {}) => {
    speechService.stop();
    if (micPulseTimer !== null) {
      window.clearTimeout(micPulseTimer);
      micPulseTimer = null;
    }
    micState = 'off';
    micStarting = false;
    micStartedBySync = false;
    if (byUser) micDismissedByUser = true;
    lastHeardWords = '';
    if (clearPeekStatus) {
      speechPeekStatus = '';
      speechPeekLevel = 'normal';
    }
    setMicPulse(0);
    updateMicVisuals();
  };

  const handleProjectionTranscript = (ev) => {
    const text = String(ev.transcript ?? '').trim();
    if (!text) return;

    speechPeekStatus = '';
    speechPeekLevel = 'normal';
    // Mantém na pílula apenas as últimas 4–5 palavras da janela limpa (preservando acentos)
    lastHeardWords = getLastWords(text, 4);
    bumpMicPulse();
    updateTranscriptPeekDom();

    if (!snapshot.slides?.length || snapshot.blackout) return;
    const lines = flattenSlidesToLines(snapshot.slides);
    const now = Date.now();
    const prevLineIdx = snapshot.currentLineIndex ?? 0;
    const prevSlideIdx = snapshot.currentIndex ?? 0;
    const fromCode = lines[prevLineIdx]?.blockCode ?? snapshot.slides[prevSlideIdx]?.code ?? '-';

    // 1) Detector de comandos de palco (antes do matcher normal)
    if (snapshot.stageCommandsEnabled !== false && localSettings.stageCommandsEnabled !== false) {
      const cmd = detectStageCommand(
        text,
        {
          slides: snapshot.slides,
          lines,
          currentIndex: prevSlideIdx,
          currentLineIndex: prevLineIdx,
          lastCommandAt: lastStageCommandAt,
          now,
          isFinal: Boolean(ev.isFinal),
        },
        localSettings.stageCommands,
      );

      if (cmd?.blockedByCooldown) return;
      if (cmd?.matched) {
        snapshot = {
          ...snapshot,
          currentIndex: cmd.targetSlideIndex,
          currentLineIndex: cmd.targetLineIndex,
          controlMode: 'auto',
          updatedAt: now,
        };
        lastTransitionAt = now;
        lastStageCommandAt = now;
        pendingMatch = null;
        karaokeWordIndex = -1;
        publishProjectionUpdate({
          kind: 'advance',
          source: 'projeção-comando',
          transcript: text,
          fromCode,
          toCode: cmd.targetCode,
          reasonCode: cmd.reasonCode,
          reasonText: cmd.reasonText,
          scores: [],
        });
        if (getDisplayMode() === 'teleprompter') {
          updateTeleprompterActiveLine(true);
        } else {
          render();
          scheduleFitTextBurst();
        }
        return;
      }
    }

    // 2) Matcher linha a linha (Teleprompter) ou por slide (Slides)
    if (getDisplayMode() === 'teleprompter') {
      const activeLineText = lines[prevLineIdx]?.text ?? '';
      let karaokeLineComplete = false;
      if (isKaraokeEnabled() && activeLineText) {
        const nextWordIdx = computeKaraokeWordIndex(activeLineText, text, karaokeWordIndex);
        if (nextWordIdx !== karaokeWordIndex) {
          karaokeWordIndex = nextWordIdx;
          updateActiveLineKaraokeDom();
        }
        karaokeLineComplete = isKaraokeLineComplete(activeLineText, karaokeWordIndex);
      }

      const res = matchLine(
        text,
        {
          lines,
          slides: snapshot.slides,
          currentLineIndex: prevLineIdx,
          controlMode: 'auto',
          lastTransitionAt,
          pendingMatch,
          karaokeLineComplete,
          now,
          isFinal: Boolean(ev.isFinal),
        },
        localSettings.lineMatcher,
      );
      pendingMatch = res.nextPending;
      if (res.action === 'advance' && res.targetLineIndex !== prevLineIdx) {
        snapshot = {
          ...snapshot,
          currentLineIndex: res.targetLineIndex,
          currentIndex: res.targetSlideIndex,
          controlMode: 'auto',
          updatedAt: now,
        };
        lastTransitionAt = now;
        pendingMatch = null;
        karaokeWordIndex = -1;
        publishProjectionUpdate({
          kind: 'advance',
          source: 'projeção-voz',
          transcript: text,
          fromCode,
          toCode: res.targetBlockCode ?? fromCode,
          reasonCode: res.reasonCode,
          reasonText: res.reasonText,
          scores: res.scores,
        });
        updateTeleprompterActiveLine(true);
      }
      return;
    }

    const result = matchSlide(
      text,
      {
        slides: snapshot.slides,
        currentIndex: prevSlideIdx,
        controlMode: 'auto',
        lastTransitionAt,
        pendingMatch,
        now,
        isFinal: Boolean(ev.isFinal),
      },
      localSettings.matcher,
    );
    pendingMatch = result.nextPending;
    if (result.action === 'advance' && result.targetIndex !== prevSlideIdx) {
      const firstLineOfSlide = lines.find((l) => l.slideIndex === result.targetIndex);
      snapshot = {
        ...snapshot,
        currentIndex: result.targetIndex,
        currentLineIndex: firstLineOfSlide ? firstLineOfSlide.lineIndex : 0,
        controlMode: 'auto',
        updatedAt: now,
      };
      lastTransitionAt = now;
      pendingMatch = null;
      publishProjectionUpdate({
        kind: 'advance',
        source: 'projeção-voz',
        transcript: text,
        fromCode,
        toCode: result.targetSlideCode ?? fromCode,
        reasonCode: result.reasonCode,
        reasonText: result.reasonText,
        scores: result.scores,
      });
      render();
      scheduleFitTextBurst();
    }
  };

  const startProjMic = async ({ fromSync = false } = {}) => {
    if (micState === 'listening' || micStarting) return;
    if (fromSync && isInsecureLanContext()) {
      micState = 'denied';
      updateMicVisuals();
      return;
    }

    micStarting = true;
    micNotice = null;
    speechPeekStatus = '';
    speechPeekLevel = 'normal';
    renderMicNoticeOnly();

    // IMPORTANTE (Android Chrome): solicita permissão via getUserMedia e ENCERRA
    // imediatamente todos os tracks antes de chamar SpeechRecognition.start(),
    // para não travar o microfone e deixar o reconhecimento sem áudio.
    try {
      await releaseMicPermissionProbe(localSettings.selectedMicId || undefined);
    } catch (err) {
      micStarting = false;
      const info = classifyMicError(err);
      micState = info.state;
      speechPeekStatus = info.title || 'Microfone indisponível';
      speechPeekLevel = 'error';
      if (!fromSync || info.state === 'denied') {
        micNotice = { title: info.title, message: info.message, httpsUrl: info.httpsUrl };
      }
      updateMicVisuals();
      renderMicNoticeOnly();
      return;
    }

    micStarting = false;
    micState = 'listening';
    micStartedBySync = fromSync;
    micDismissedByUser = false;
    updateMicVisuals();

    speechService.start(
      {
        onTranscript: handleProjectionTranscript,
        onStatus: (status, message, meta) => {
          if (status === 'listening') {
            if (!lastHeardWords) {
              speechPeekStatus = '';
              speechPeekLevel = 'normal';
            }
            updateMicVisuals();
            return;
          }
          if (status === 'error') {
            const code = String(meta?.errorCode || '');
            const fatal = Boolean(meta?.fatal);
            const friendly = message || formatSpeechErrorMessage(code);
            speechPeekStatus = friendly;
            speechPeekLevel = fatal || code === 'network' || code === 'audio-capture' ? 'error' : 'warn';

            if (fatal) {
              const info = classifyMicError(new Error(friendly));
              micState = info.state;
              micNotice = { title: info.title, message: info.message, httpsUrl: info.httpsUrl };
              renderMicNoticeOnly();
            }
            updateMicVisuals();
          }
        },
      },
      'pt-BR',
    );
  };

  const toggleProjMic = () => {
    if (micState === 'listening') {
      stopProjMic({ byUser: true });
    } else {
      micDismissedByUser = false;
      void startProjMic({ fromSync: false });
    }
  };

  const attachResizeObserver = () => {
    if (typeof ResizeObserver === 'undefined') return;
    if (resizeObserver) resizeObserver.disconnect();
    const frame = root.querySelector('.projection-frame');
    if (!frame) return;
    resizeObserver = new ResizeObserver(() => {
      if (getDisplayMode() === 'slides') {
        scheduleFitTextBurst();
      }
    });
    resizeObserver.observe(frame);
  };

  const render = () => {
    const proj = snapshot.projectionSettings ?? DEFAULT_PROJECTION_SETTINGS;
    const mode = getDisplayMode();
    const currentSlide = snapshot.slides?.[snapshot.currentIndex] ?? null;
    const lines = flattenSlidesToLines(snapshot.slides ?? []);
    const isFullscreen = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    const nextSongKey = getSongKey();

    // Otimização no modo Teleprompter: se a música e configs não mudaram, apenas atualiza
    // a linha ativa e rola suavemente sem destruir o DOM (scroll ultra suave).
    if (
      mode === 'teleprompter' &&
      renderedMode === 'teleprompter' &&
      renderedSongKey === nextSongKey &&
      root.querySelector('[data-tp-scroll]')
    ) {
      updateTeleprompterActiveLine(true);
      updateMicVisuals();
      return;
    }

    const songKeyChanged = renderedSongKey !== nextSongKey;
    renderedMode = mode;
    renderedSongKey = nextSongKey;
    if (songKeyChanged || (snapshot.currentLineIndex ?? 0) !== renderedActiveLineIndex) {
      karaokeWordIndex = -1;
      renderedActiveLineIndex = snapshot.currentLineIndex ?? 0;
    }

    const metaHtml =
      proj.showSongTitle || proj.showBlockBadge
        ? `<div class="projection-meta">
            ${proj.showSongTitle ? `<span>${esc(snapshot.songTitle)}</span>` : ''}
            ${proj.showBlockBadge && currentSlide ? `<span class="projection-meta-badge">${esc(currentSlide.code)}</span>` : ''}
          </div>`
        : '';

    let bodyHtml = '';
    if (snapshot.blackout || lines.length === 0) {
      bodyHtml = `<div class="projection-blank">
        ${snapshot.blackout ? '' : '<span class="projection-standby">Aguardando música do operador...</span>'}
      </div>`;
    } else if (mode === 'teleprompter') {
      const groups = groupLinesByLogicalBlock(lines);
      const activeIdx = snapshot.currentLineIndex ?? 0;
      const alignClass = proj.textAlign === 'left' ? 'align-left' : 'align-center';
      bodyHtml = `
        <main class="teleprompter-viewport ${alignClass}" data-tp-scroll>
          ${proj.showSongTitle ? `<div class="tp-song-title">${esc(snapshot.songTitle)}</div>` : ''}
          <div class="teleprompter-content" style="text-transform:${proj.uppercase ? 'uppercase' : 'none'}">
            ${groups
              .map(
                (group) => `
                  <section class="tp-group type-${esc(group.blockType)}">
                    ${
                      proj.showBlockBadge || group.blockType === 'chorus'
                        ? `<div class="tp-group-tag">${esc(group.blockLabel || group.baseBlockCode)}</div>`
                        : ''
                    }
                    ${group.lines
                      .map((line) => {
                        const cls =
                          line.lineIndex < activeIdx
                            ? 'is-past'
                            : line.lineIndex === activeIdx
                              ? 'is-active'
                              : 'is-upcoming';
                        const lineInner =
                          line.lineIndex === activeIdx && isKaraokeEnabled()
                            ? renderLineWordsHtml(line.text, karaokeWordIndex)
                            : esc(line.text);
                        return `<p class="tp-line ${cls}" data-tp-line-idx="${line.lineIndex}">${lineInner}</p>`;
                      })
                      .join('')}
                  </section>
                `,
              )
              .join('')}
          </div>
          <div class="tp-bottom-spacer" aria-hidden="true"></div>
        </main>
      `;
    } else {
      bodyHtml = currentSlide
        ? `<main class="projection-stage align-${esc(proj.textAlign)}" style="animation-duration:${Number(proj.transitionMs) || 220}ms">
            ${metaHtml}
            <div class="projection-lyrics" style="text-transform:${proj.uppercase ? 'uppercase' : 'none'}">
              ${currentSlide.lines.map((line) => `<p class="projection-line">${esc(line)}</p>`).join('')}
            </div>
          </main>`
        : `<div class="projection-blank"><span class="projection-standby">Aguardando música do operador...</span></div>`;
    }

    const slideInfo =
      mode === 'teleprompter' && lines.length > 0
        ? ` · L${(snapshot.currentLineIndex ?? 0) + 1}/${lines.length}`
        : currentSlide
          ? ` · ${snapshot.currentIndex + 1}/${snapshot.slides.length}`
          : '';

    const tpFontScale = Math.max(0.6, Math.min(1.5, (Number(proj.textScalePct) || 100) / 100));
    root.innerHTML = `
      <div class="projection-root mode-${esc(mode)} ${snapshot.blackout ? 'is-blackout' : ''}" style="--tp-font-scale:${tpFontScale.toFixed(2)}">
        <div class="projection-frame">
          ${bodyHtml}
        </div>
        <div class="proj-mic-notice-host" data-proj-mic-notice style="display:none"></div>
        <div class="proj-bottom-dock ${showHud ? 'hud-open' : ''}">
          <div class="proj-dock-voice">
            <button
              type="button"
              class="proj-mic-fab state-${micState}"
              data-action="proj-mic"
              aria-label="Ativar microfone automático"
            >
              ${renderMicIconSvg(micState, 19)}
            </button>
            <div class="proj-transcript-peek" data-proj-transcript-peek style="display:none" aria-live="polite"></div>
          </div>
          <div class="projection-hud ${showHud ? 'visible' : ''}" role="toolbar" aria-label="Controles da projeção">
            <span class="hud-dot ${connected ? 'online' : 'offline'}" data-hud-dot></span>
            <span class="hud-text" data-hud-text>${connected ? 'Ao vivo' : 'Offline'}${slideInfo}</span>
            <div class="hud-mode-switch" role="group" aria-label="Modo de exibição">
              <button type="button" class="hud-mode-btn ${mode === 'teleprompter' ? 'active' : ''}" data-set-mode="teleprompter">Rolagem</button>
              <button type="button" class="hud-mode-btn ${mode === 'slides' ? 'active' : ''}" data-set-mode="slides">Slides</button>
            </div>
            <button type="button" class="hud-btn" data-action="proj-theme" aria-label="Alternar tema Claro ou Escuro">
              ${currentTheme === 'dark' ? '🌙 Escuro' : '☀️ Claro'}
            </button>
            <button type="button" class="hud-btn" data-action="fullscreen">
              ${isFullscreen ? 'Sair Tela Cheia' : '⛶ Tela Cheia'}
            </button>
          </div>
        </div>
      </div>
    `;

    const projRoot = root.querySelector('.projection-root');
    projRoot?.addEventListener('dblclick', (e) => {
      if (e.target.closest('button, a, .mic-help-toast, [data-tp-line-idx]')) return;
      void handleToggleFullscreen();
    });
    projRoot?.addEventListener('click', (e) => {
      if (e.target.closest('button, a, .mic-help-toast, [data-tp-line-idx]')) return;
      revealHud();
    });
    root.querySelector('[data-action="proj-theme"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleTheme();
    });
    root.querySelector('[data-action="fullscreen"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      void handleToggleFullscreen();
    });
    root.querySelector('[data-action="proj-mic"]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleProjMic();
    });
    root.querySelectorAll('[data-set-mode]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        setDisplayMode(btn.getAttribute('data-set-mode'));
      });
    });

    // Toque em qualquer linha no modo Teleprompter pula diretamente para ela
    root.querySelectorAll('[data-tp-line-idx]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(el.getAttribute('data-tp-line-idx'));
        if (Number.isInteger(idx)) {
          jumpToLineManual(idx);
        }
        revealHud();
      });
    });

    attachResizeObserver();
    renderMicNoticeOnly();
    updateTranscriptPeekDom();

    if (mode === 'slides') {
      scheduleFitTextBurst();
    } else {
      requestAnimationFrame(() => updateTeleprompterActiveLine(false));
    }
  };

  const client = new SyncClient((msg) => {
    if (msg.type === 'STATE_UPDATE' && msg.payload) {
      const nextSnap = sanitizeSnapshot(msg.payload);
      const operatorMicActive = Boolean(nextSnap.micActive);
      const prevOperatorMic = lastOperatorMicActive;
      lastOperatorMicActive = operatorMicActive;

      if (nextSnap.theme === 'light' || nextSnap.theme === 'dark') {
        if (nextSnap.theme !== currentTheme) {
          currentTheme = applyTheme(saveTheme(nextSnap.theme));
        }
      }
      snapshot = nextSnap;
      lastOperatorPing = Date.now();
      connected = true;
      render();

      // Auto-ativa microfone na Projeção quando Operador está com Mic Auto ligado
      if (operatorMicActive && micState === 'off' && (!micDismissedByUser || !prevOperatorMic)) {
        micDismissedByUser = false;
        void startProjMic({ fromSync: true });
      } else if (!operatorMicActive && prevOperatorMic && micStartedBySync && micState === 'listening') {
        stopProjMic({ byUser: false });
      }
    } else if (msg.type === 'HEARTBEAT' && msg.role === 'operator') {
      lastOperatorPing = Date.now();
      if (!connected) {
        connected = true;
        updateHudStatusText();
      }
    }
  });

  client.requestState();
  client.sendHeartbeat('projection');

  // Se o snapshot salvo localmente já veio com Mic Auto ligado, tenta iniciar automaticamente
  if (snapshot.micActive && !isInsecureLanContext()) {
    void startProjMic({ fromSync: true });
  }

  // Detecta permissão previamente negada sem travar o primeiro render
  queryMicPermissionState()
    .then((perm) => {
      if ((perm === 'denied' || perm === 'insecure') && micState !== 'listening') {
        micState = 'denied';
        updateMicVisuals();
      }
    })
    .catch(() => {});

  const hbTimer = window.setInterval(() => {
    client.sendHeartbeat('projection');
    if (connected && Date.now() - lastOperatorPing > 8500) {
      connected = false;
      updateHudStatusText();
    }
  }, 2500);

  const onViewportChange = () => {
    if (getDisplayMode() === 'slides') {
      scheduleFitTextBurst();
    } else {
      window.setTimeout(() => updateTeleprompterActiveLine(false), 180);
      window.setTimeout(() => updateTeleprompterActiveLine(false), 350);
    }
  };

  const onFsChange = () => {
    render();
    onViewportChange();
  };

  const onTouchStart = (e) => {
    if (e.target?.closest?.('[data-action="proj-mic"], .mic-help-toast')) return;
    lastTouchAt = Date.now();
    revealHud();
  };

  const onMouseMove = () => {
    if (Date.now() - lastTouchAt < 700) return;
    revealHud();
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      void requestScreenWakeLock();
    }
  };

  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('touchstart', onTouchStart, { passive: true });
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('orientationchange', onViewportChange);
  window.visualViewport?.addEventListener('resize', onViewportChange);
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);
  document.addEventListener('visibilitychange', onVisibilityChange);

  if (document.fonts?.ready) {
    document.fonts.ready.then(() => onViewportChange()).catch(() => {});
  }

  void requestScreenWakeLock();
  render();
  if (showHud) {
    scheduleHideHud();
  }

  return () => {
    window.clearInterval(hbTimer);
    if (hideTimer) window.clearTimeout(hideTimer);
    clearFitTimers();
    if (resizeObserver) resizeObserver.disconnect();
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('touchstart', onTouchStart);
    window.removeEventListener('resize', onViewportChange);
    window.removeEventListener('orientationchange', onViewportChange);
    window.visualViewport?.removeEventListener('resize', onViewportChange);
    document.removeEventListener('fullscreenchange', onFsChange);
    document.removeEventListener('webkitfullscreenchange', onFsChange);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    void releaseScreenWakeLock();
    stopProjMic();
    client.destroy();
  };
}
