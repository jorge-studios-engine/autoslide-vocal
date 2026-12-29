import { buildApiUrl } from '../services/apiConfig.js';

export const SPLASH_DEFAULTS = {
  retryIntervalMs: 1500,
  requestTimeoutMs: 5000,
  maxWaitMs: 25000,
  localButtonDelayMs: 4000,
  fadeOutMs: 380,
};

export function createBootController({
  fetchImpl = globalThis.fetch,
  healthUrl = buildApiUrl('/api/health'),
  retryIntervalMs = SPLASH_DEFAULTS.retryIntervalMs,
  requestTimeoutMs = SPLASH_DEFAULTS.requestTimeoutMs,
  maxWaitMs = SPLASH_DEFAULTS.maxWaitMs,
  isOnline = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  onStatus = () => {},
  onReady = () => {},
} = {}) {
  const startedAt = now();
  let stopped = false;
  let retryTimerId = null;
  let maxWaitTimerId = null;
  let activeAbort = null;
  let attempts = 0;

  const cleanupTimers = () => {
    if (retryTimerId !== null) {
      clearTimer(retryTimerId);
      retryTimerId = null;
    }
    if (maxWaitTimerId !== null) {
      clearTimer(maxWaitTimerId);
      maxWaitTimerId = null;
    }
    if (activeAbort) {
      try {
        activeAbort.abort();
      } catch {
        // ignora
      }
      activeAbort = null;
    }
  };

  const finish = (reason, extra = {}) => {
    if (stopped) return;
    stopped = true;
    cleanupTimers();
    onReady({ reason, attempts, elapsedMs: now() - startedAt, ...extra });
  };

  const scheduleRetry = () => {
    if (stopped) return;
    const elapsed = now() - startedAt;
    if (elapsed >= maxWaitMs) {
      finish('timeout');
      return;
    }
    const waitMs = Math.min(retryIntervalMs, Math.max(0, maxWaitMs - elapsed));
    retryTimerId = setTimer(() => {
      retryTimerId = null;
      void checkHealth();
    }, waitMs);
  };

  const checkHealth = async () => {
    if (stopped) return;
    if (!isOnline()) {
      onStatus({ phase: 'offline', attempts, elapsedMs: now() - startedAt });
      finish('offline');
      return;
    }
    if (typeof fetchImpl !== 'function') {
      finish('no_fetch');
      return;
    }

    attempts += 1;
    onStatus({ phase: 'checking', attempts, elapsedMs: now() - startedAt });

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    activeAbort = controller;
    const timeoutId = controller
      ? setTimer(() => {
          try {
            controller.abort();
          } catch {
            // ignora
          }
        }, requestTimeoutMs)
      : null;

    try {
      const resp = await fetchImpl(healthUrl, {
        method: 'GET',
        cache: 'no-store',
        signal: controller?.signal,
      });
      if (timeoutId !== null) clearTimer(timeoutId);
      if (activeAbort === controller) activeAbort = null;
      if (stopped) return;

      if (resp && resp.ok && resp.status === 200) {
        onStatus({ phase: 'ready', attempts, elapsedMs: now() - startedAt });
        finish('server_ready');
        return;
      }

      onStatus({
        phase: 'waking',
        attempts,
        elapsedMs: now() - startedAt,
        status: resp?.status ?? 0,
      });
    } catch {
      if (timeoutId !== null) clearTimer(timeoutId);
      if (activeAbort === controller) activeAbort = null;
      if (stopped) return;
      onStatus({ phase: 'waking', attempts, elapsedMs: now() - startedAt });
    }

    scheduleRetry();
  };

  const start = () => {
    if (stopped) return;
    if (!isOnline()) {
      onStatus({ phase: 'offline', attempts: 0, elapsedMs: 0 });
      // Libera rápido em modo offline sem travar o usuário
      retryTimerId = setTimer(() => finish('offline'), 350);
      return;
    }
    maxWaitTimerId = setTimer(() => {
      maxWaitTimerId = null;
      finish('timeout');
    }, maxWaitMs);
    void checkHealth();
  };

  return {
    start,
    skipToLocal: () => finish('manual_local'),
    destroy: () => {
      stopped = true;
      cleanupTimers();
    },
  };
}

export function initBootSplash() {
  const splashEl = document.getElementById('boot-splash');
  if (!splashEl) return null;

  const statusTextEl = splashEl.querySelector('[data-splash-status]');
  const localBtnEl = splashEl.querySelector('[data-splash-local]');
  let dismissed = false;
  let localRevealTimer = null;

  const revealLocalButton = () => {
    if (localBtnEl && localBtnEl.hidden) {
      localBtnEl.hidden = false;
    }
  };

  const dismissSplash = (reason) => {
    if (dismissed) return;
    dismissed = true;
    if (localRevealTimer !== null) {
      clearTimeout(localRevealTimer);
      localRevealTimer = null;
    }

    if (reason === 'offline') {
      if (statusTextEl) statusTextEl.textContent = 'Modo local ativo • abrindo aplicativo';
    } else if (reason === 'timeout') {
      if (statusTextEl) statusTextEl.textContent = 'Entrando no modo local • servidor ainda acordando';
    } else if (reason === 'server_ready') {
      if (statusTextEl) statusTextEl.textContent = 'Servidor conectado!';
    }

    const delayBeforeFade = reason === 'timeout' || reason === 'offline' ? 220 : 80;
    window.setTimeout(() => {
      splashEl.classList.add('is-hidden');
      splashEl.setAttribute('aria-hidden', 'true');
      window.setTimeout(() => {
        splashEl.remove();
      }, SPLASH_DEFAULTS.fadeOutMs + 40);
    }, delayBeforeFade);
  };

  const controller = createBootController({
    healthUrl: buildApiUrl('/api/health'),
    onStatus: ({ phase, attempts }) => {
      if (dismissed || !statusTextEl) return;
      if (phase === 'waking' && attempts >= 2) {
        statusTextEl.textContent = 'Acordando servidor • pode levar alguns segundos';
      } else if (phase === 'offline') {
        statusTextEl.textContent = 'Sem conexão • entrando no modo local';
      }
    },
    onReady: ({ reason }) => {
      dismissSplash(reason);
    },
  });

  if (localBtnEl) {
    localBtnEl.addEventListener('click', () => {
      controller.skipToLocal();
    });
  }

  localRevealTimer = window.setTimeout(revealLocalButton, SPLASH_DEFAULTS.localButtonDelayMs);
  controller.start();

  return controller;
}
