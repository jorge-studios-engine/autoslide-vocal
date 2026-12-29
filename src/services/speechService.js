function getSpeechRecognitionCtor() {
  return window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
}

export function isWebSpeechSupported() {
  return getSpeechRecognitionCtor() !== null;
}

export function formatSpeechErrorMessage(errorCode) {
  switch (String(errorCode || '').toLowerCase()) {
    case 'no-speech':
      return 'Sem voz detectada (no-speech)';
    case 'audio-capture':
      return 'Microfone sem áudio / ocupado (audio-capture)';
    case 'network':
      return 'Falha de rede no STT (network)';
    case 'not-allowed':
    case 'service-not-allowed':
      return `Permissão negada (${errorCode})`;
    case 'aborted':
      return 'Captura interrompida (aborted)';
    case 'language-not-supported':
      return 'Idioma pt-BR não suportado (language-not-supported)';
    default:
      return errorCode
        ? `Erro de voz (${errorCode})`
        : 'Erro no reconhecimento de voz';
  }
}

const DEFAULT_MAX_INTERIM_WORDS = 22;
const DEFAULT_SILENCE_TIMEOUT_MS = 6000;
const DEFAULT_WATCHDOG_RESTART_DELAY_MS = 80;

/**
 * Wrapper da Web Speech API em pt-BR com resultados parciais contínuos,
 * reinício automático com instância limpa e watchdog silencioso anti-travamento
 * (essencial em ambientes ruidosos no Android Chrome).
 */
export class WebSpeechService {
  constructor(options = {}) {
    this.recognition = null;
    this.keepAlive = false;
    this.restartTimer = null;
    this.watchdogTimer = null;
    this.callbacks = null;
    this.lang = 'pt-BR';
    this.lastErrorCode = '';
    this.receivedAnyResult = false;
    this.lastResultAt = 0;
    this.maxInterimWords =
      Number(options.maxInterimWords) > 0
        ? Math.floor(Number(options.maxInterimWords))
        : DEFAULT_MAX_INTERIM_WORDS;
    this.silenceTimeoutMs =
      Number(options.silenceTimeoutMs) > 0
        ? Math.floor(Number(options.silenceTimeoutMs))
        : DEFAULT_SILENCE_TIMEOUT_MS;
    this.watchdogRestartDelayMs =
      options.watchdogRestartDelayMs !== undefined
        ? Math.max(0, Math.floor(Number(options.watchdogRestartDelayMs)))
        : DEFAULT_WATCHDOG_RESTART_DELAY_MS;
  }

  _clearWatchdog() {
    if (this.watchdogTimer !== null) {
      window.clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  _armSilenceWatchdog() {
    this._clearWatchdog();
    if (!this.keepAlive) return;
    this.watchdogTimer = window.setTimeout(() => {
      this.watchdogTimer = null;
      if (!this.keepAlive) return;
      this._silentRestart('silence-timeout');
    }, this.silenceTimeoutMs);
  }

  _teardownRecognition() {
    if (!this.recognition) return;
    const old = this.recognition;
    this.recognition = null;
    try {
      old.onstart = null;
      old.onresult = null;
      old.onerror = null;
      old.onend = null;
      old.abort();
    } catch {
      try {
        old.stop();
      } catch {
        // ignora
      }
    }
  }

  _silentRestart(reason) {
    if (!this.keepAlive || !this.callbacks) return;
    this._clearWatchdog();
    if (this.restartTimer !== null) {
      window.clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    // Abort limpo da instância atual sem disparar erros para o usuário
    this._teardownRecognition();
    this.lastErrorCode = '';
    this.callbacks.onWatchdogRestart?.(reason);

    const launch = () => {
      this.restartTimer = null;
      if (!this.keepAlive) return;
      const NextCtor = getSpeechRecognitionCtor();
      if (!NextCtor) return;
      this._createAndStart(NextCtor);
    };

    if (this.watchdogRestartDelayMs === 0) {
      launch();
    } else {
      this.restartTimer = window.setTimeout(launch, this.watchdogRestartDelayMs);
    }
  }

  _createAndStart(Ctor) {
    if (!this.keepAlive || !this.callbacks) return;

    const callbacks = this.callbacks;
    const lang = this.lang;
    const recognition = new Ctor();
    recognition.lang = lang;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      this.lastResultAt = Date.now();
      this._armSilenceWatchdog();
      callbacks.onStatus('listening', `Escutando voz em ${lang}...`, {
        errorCode: '',
        fatal: false,
      });
    };

    recognition.onresult = (event) => {
      this.lastResultAt = Date.now();
      this._armSilenceWatchdog();

      let interimText = '';
      let finalText = '';
      let lastConfidence = 0;

      const startIdx = typeof event.resultIndex === 'number' ? event.resultIndex : 0;
      for (let i = startIdx; i < event.results.length; i++) {
        const result = event.results[i];
        const alt = result?.[0];
        if (!alt || !alt.transcript) continue;
        if (result.isFinal) {
          finalText += ` ${alt.transcript}`;
          lastConfidence = alt.confidence;
        } else {
          interimText += ` ${alt.transcript}`;
        }
      }

      const trimmedInterim = interimText.trim();
      const trimmedFinal = finalText.trim();

      if (trimmedInterim) {
        this.lastErrorCode = '';
        this.receivedAnyResult = true;
        callbacks.onTranscript({
          transcript: trimmedInterim,
          isFinal: false,
          provider: 'web_speech',
        });
      }

      if (trimmedFinal) {
        this.lastErrorCode = '';
        this.receivedAnyResult = true;
        callbacks.onTranscript({
          transcript: trimmedFinal,
          isFinal: true,
          confidence: lastConfidence || undefined,
          provider: 'web_speech',
        });
      }

      // Watchdog anti-travamento no Android: interim inchado por ruído contínuo
      // (> ~22 palavras sem finalizar) força reinício limpo e imediato.
      if (!trimmedFinal && trimmedInterim) {
        const interimWordCount = trimmedInterim.split(/\s+/).filter(Boolean).length;
        if (interimWordCount > this.maxInterimWords) {
          this._silentRestart('interim-overflow');
        }
      }
    };

    recognition.onerror = (event) => {
      const code = String(event?.error || 'unknown');
      this.lastErrorCode = code;

      if (code === 'not-allowed' || code === 'service-not-allowed') {
        this.keepAlive = false;
        this._clearWatchdog();
        callbacks.onStatus('error', formatSpeechErrorMessage(code), {
          errorCode: code,
          fatal: true,
        });
        return;
      }

      if (code === 'audio-capture') {
        this.keepAlive = false;
        this._clearWatchdog();
        callbacks.onStatus('error', formatSpeechErrorMessage(code), {
          errorCode: code,
          fatal: true,
        });
        return;
      }

      if (code === 'aborted') {
        if (!this.keepAlive) return;
        callbacks.onStatus('error', formatSpeechErrorMessage(code), {
          errorCode: code,
          fatal: false,
        });
        return;
      }

      if (code === 'no-speech') {
        callbacks.onStatus('error', formatSpeechErrorMessage(code), {
          errorCode: code,
          fatal: false,
        });
        return;
      }

      callbacks.onStatus('error', formatSpeechErrorMessage(code), {
        errorCode: code,
        fatal: false,
      });
    };

    recognition.onend = () => {
      this._clearWatchdog();
      if (!this.keepAlive) {
        callbacks.onStatus('stopped', 'Reconhecimento de voz parado.', {
          errorCode: '',
          fatal: false,
        });
        return;
      }

      const delay = this.lastErrorCode === 'network' ? 900 : 280;
      this.restartTimer = window.setTimeout(() => {
        this.restartTimer = null;
        if (!this.keepAlive) return;
        const NextCtor = getSpeechRecognitionCtor();
        if (!NextCtor) return;
        // Cria nova instância a cada reinício para evitar estado travado no Android Chrome
        this._createAndStart(NextCtor);
      }, delay);
    };

    this.recognition = recognition;
    try {
      recognition.start();
    } catch (err) {
      this.keepAlive = false;
      this._clearWatchdog();
      callbacks.onStatus(
        'error',
        err instanceof Error ? err.message : 'Não foi possível iniciar o reconhecimento.',
        { errorCode: 'start-failed', fatal: true },
      );
    }
  }

  start(callbacks, lang = 'pt-BR') {
    this.stop();

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      callbacks.onStatus(
        'error',
        'Web Speech API não disponível neste navegador. Use Chrome/Edge, WebSocket STT local ou o Simulador.',
        { errorCode: 'unsupported', fatal: true },
      );
      return;
    }

    this.callbacks = callbacks;
    this.lang = lang || 'pt-BR';
    this.lastErrorCode = '';
    this.receivedAnyResult = false;
    this.lastResultAt = Date.now();
    this.keepAlive = true;
    this._createAndStart(Ctor);
  }

  stop() {
    this.keepAlive = false;
    this.callbacks = null;
    this._clearWatchdog();
    if (this.restartTimer !== null) {
      window.clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this._teardownRecognition();
  }
}
