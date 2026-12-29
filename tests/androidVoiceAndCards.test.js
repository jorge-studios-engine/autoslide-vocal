import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isMobileDevice, releaseMicPermissionProbe } from '../src/services/audioMeter.js';
import { formatSpeechErrorMessage, WebSpeechService } from '../src/services/speechService.js';

describe('Android Voice & Mic Probe', () => {
  it('detecta corretamente dispositivos móveis (Android, iPhone, iPadOS) e desktop', () => {
    assert.equal(
      isMobileDevice({
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36',
        maxTouchPoints: 5,
      }),
      true,
    );
    assert.equal(
      isMobileDevice({
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
        maxTouchPoints: 5,
      }),
      true,
    );
    assert.equal(
      isMobileDevice({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
        maxTouchPoints: 5,
      }),
      true,
    );
    assert.equal(
      isMobileDevice({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36',
        maxTouchPoints: 0,
      }),
      false,
    );
  });

  it('encerra imediatamente todos os tracks de getUserMedia em releaseMicPermissionProbe', async () => {
    const origNavigator = globalThis.navigator;
    let stoppedCount = 0;
    const fakeStream = {
      getTracks: () => [
        { stop: () => { stoppedCount += 1; } },
        { stop: () => { stoppedCount += 1; } },
      ],
    };

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => fakeStream,
        },
      },
    });

    try {
      await releaseMicPermissionProbe();
      assert.equal(stoppedCount, 2);
    } finally {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: origNavigator,
      });
    }
  });

  it('formata códigos reais de erro do SpeechRecognition em pt-BR', () => {
    assert.ok(formatSpeechErrorMessage('no-speech').includes('no-speech'));
    assert.ok(formatSpeechErrorMessage('network').includes('network'));
    assert.ok(formatSpeechErrorMessage('audio-capture').includes('audio-capture'));
    assert.ok(formatSpeechErrorMessage('not-allowed').includes('not-allowed'));
    assert.ok(formatSpeechErrorMessage('service-not-allowed').includes('service-not-allowed'));
  });

  it('WebSpeechService usa pt-BR, interimResults=true, continuous=true e reporta erros reais sem engolir no-speech', () => {
    const origWindow = globalThis.window;
    const instances = [];

    class FakeSpeechRecognition {
      constructor() {
        this.lang = '';
        this.continuous = false;
        this.interimResults = false;
        this.maxAlternatives = 0;
        this.started = false;
        instances.push(this);
      }
      start() {
        this.started = true;
        this.onstart?.();
      }
      abort() {}
      stop() {}
    }

    globalThis.window = {
      webkitSpeechRecognition: FakeSpeechRecognition,
      setTimeout: () => 1,
      clearTimeout: () => {},
    };

    const transcripts = [];
    const statuses = [];
    const service = new WebSpeechService();

    try {
      service.start(
        {
          onTranscript: (ev) => transcripts.push(ev),
          onStatus: (status, message, meta) => statuses.push({ status, message, meta }),
        },
        'pt-BR',
      );

      assert.equal(instances.length, 1);
      const rec = instances[0];
      assert.equal(rec.lang, 'pt-BR');
      assert.equal(rec.continuous, true);
      assert.equal(rec.interimResults, true);
      assert.equal(rec.started, true);

      // Resultado parcial imediato
      rec.onresult({
        resultIndex: 0,
        results: [{ isFinal: false, 0: { transcript: 'brilha a luz', confidence: 0.8 } }],
      });
      assert.equal(transcripts.length, 1);
      assert.equal(transcripts[0].transcript, 'brilha a luz');
      assert.equal(transcripts[0].isFinal, false);

      // Erro no-speech NÃO deve ser silenciado e NÃO deve matar keepAlive
      rec.onerror({ error: 'no-speech' });
      const noSpeechEvt = statuses.find((s) => s.meta?.errorCode === 'no-speech');
      assert.ok(noSpeechEvt);
      assert.equal(noSpeechEvt.meta.fatal, false);
      assert.equal(service.keepAlive, true);

      // Erro network reporta código real
      rec.onerror({ error: 'network' });
      const netEvt = statuses.find((s) => s.meta?.errorCode === 'network');
      assert.ok(netEvt);
      assert.equal(netEvt.meta.fatal, false);

      // Erro audio-capture é fatal
      rec.onerror({ error: 'audio-capture' });
      const capEvt = statuses.find((s) => s.meta?.errorCode === 'audio-capture');
      assert.ok(capEvt);
      assert.equal(capEvt.meta.fatal, true);
      assert.equal(service.keepAlive, false);
    } finally {
      service.stop();
      globalThis.window = origWindow;
    }
  });

  it('watchdog silencioso reinicia instância limpa quando interim ultrapassa 22 palavras ou fica sem onresult', () => {
    const origWindow = globalThis.window;
    const instances = [];
    const scheduled = [];
    let nextTimerId = 1;

    class FakeSpeechRecognition {
      constructor() {
        this.lang = '';
        this.continuous = false;
        this.interimResults = false;
        this.maxAlternatives = 0;
        this.started = false;
        this.aborted = false;
        instances.push(this);
      }
      start() {
        this.started = true;
        this.onstart?.();
      }
      abort() {
        this.aborted = true;
      }
      stop() {}
    }

    globalThis.window = {
      webkitSpeechRecognition: FakeSpeechRecognition,
      setTimeout: (fn, ms) => {
        const id = nextTimerId++;
        scheduled.push({ id, fn, ms, cleared: false });
        return id;
      },
      clearTimeout: (id) => {
        const found = scheduled.find((t) => t.id === id);
        if (found) found.cleared = true;
      },
    };

    const restartReasons = [];
    const errors = [];
    const service = new WebSpeechService({
      maxInterimWords: 22,
      silenceTimeoutMs: 6000,
      watchdogRestartDelayMs: 0,
    });

    try {
      service.start(
        {
          onTranscript: () => {},
          onStatus: (status, _msg, meta) => {
            if (status === 'error') errors.push(meta?.errorCode);
          },
          onWatchdogRestart: (reason) => restartReasons.push(reason),
        },
        'pt-BR',
      );

      assert.equal(instances.length, 1);

      // 1) Dispara interim gigante (25 palavras > 22) -> deve reiniciar silenciosamente
      const giantInterim = new Array(25).fill('ruido').join(' ');
      instances[0].onresult({
        resultIndex: 0,
        results: [{ isFinal: false, 0: { transcript: giantInterim, confidence: 0.5 } }],
      });

      assert.equal(instances[0].aborted, true);
      assert.equal(instances.length, 2);
      assert.equal(restartReasons[0], 'interim-overflow');
      assert.equal(errors.length, 0);

      // 2) Simula silêncio > 6000ms (dispara o último watchdog agendado) -> reinicia em segundo plano
      const pendingWatchdog = [...scheduled].reverse().find((t) => !t.cleared && t.ms === 6000);
      assert.ok(pendingWatchdog);
      pendingWatchdog.fn();

      assert.equal(instances[1].aborted, true);
      assert.equal(instances.length, 3);
      assert.equal(restartReasons[1], 'silence-timeout');
      assert.equal(errors.length, 0);
    } finally {
      service.stop();
      globalThis.window = origWindow;
    }
  });
});
