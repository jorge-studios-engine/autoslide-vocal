/**
 * Detecta se o ambiente atual é um dispositivo móvel (Android/iOS/tablet),
 * onde manter `getUserMedia` aberto simultaneamente com `SpeechRecognition`
 * trava o áudio do reconhecimento de voz.
 */
export function isMobileDevice(nav = typeof navigator !== 'undefined' ? navigator : null) {
  if (!nav) return false;
  if (nav.userAgentData && typeof nav.userAgentData.mobile === 'boolean' && nav.userAgentData.mobile) {
    return true;
  }
  const ua = String(nav.userAgent || '');
  if (/android|iphone|ipad|ipod|mobile|blackberry|iemobile|opera mini/i.test(ua)) {
    return true;
  }
  if (/macintosh/i.test(ua) && Number(nav.maxTouchPoints || 0) > 1) {
    return true;
  }
  return false;
}

/**
 * Solicita/verifica a permissão de microfone via `getUserMedia` e ENCERRA
 * imediatamente todos os tracks antes de iniciar `SpeechRecognition`,
 * evitando o conflito de microfone travado no Android Chrome.
 * @param {string} [deviceId]
 */
export async function releaseMicPermissionProbe(deviceId) {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Navegador não suporta captura de microfone (getUserMedia).');
  }
  const audioConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
  if (deviceId) {
    audioConstraints.deviceId = { exact: deviceId };
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
  try {
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // ignora
      }
    });
  } catch {
    // ignora
  }
}

/**
 * Calcula o novo voiceGateLevel a partir de amostras RMS do ambiente silencioso.
 * Usa percentil 95 + margem de segurança para reduzir disparos falsos sem perder voz real.
 * @param {number[]} samples
 * @returns {{ gate: number, noiseFloor: number, p95: number, maxRms: number }}
 */
export function computeCalibratedGate(samples) {
  const clean = (Array.isArray(samples) ? samples : [])
    .filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);

  if (clean.length === 0) {
    return { gate: 0.08, noiseFloor: 0, p95: 0, maxRms: 0 };
  }

  const sum = clean.reduce((acc, v) => acc + v, 0);
  const mean = sum / clean.length;
  const p95Idx = Math.min(clean.length - 1, Math.floor(clean.length * 0.95));
  const p95 = clean[p95Idx];
  const maxRms = clean[clean.length - 1];

  const rawGate = Math.max(mean * 2.2, p95 * 1.45) + 0.018;
  const gate = Math.round(Math.min(0.4, Math.max(0.03, rawGate)) * 100) / 100;

  return {
    gate,
    noiseFloor: Math.round(mean * 1000) / 1000,
    p95: Math.round(p95 * 1000) / 1000,
    maxRms: Math.round(maxRms * 1000) / 1000,
  };
}

export class AudioMeterService {
  constructor() {
    this.audioCtx = null;
    this.analyser = null;
    this.source = null;
    this.highpass = null;
    this.lowpass = null;
    this.stream = null;
    this.rafId = null;
    this.dataBuffer = null;
    this.onLevel = null;
    this.vocalBandpass = false;
    this.lastRms = 0;
  }

  connectGraph() {
    if (!this.source || !this.analyser || !this.audioCtx) return;
    try {
      this.source.disconnect();
    } catch {
      // ignora
    }
    try {
      this.highpass?.disconnect();
    } catch {
      // ignora
    }
    try {
      this.lowpass?.disconnect();
    } catch {
      // ignora
    }

    if (this.vocalBandpass) {
      if (!this.highpass) {
        this.highpass = this.audioCtx.createBiquadFilter();
        this.highpass.type = 'highpass';
        this.highpass.frequency.value = 250;
        this.highpass.Q.value = 0.707;
      }
      if (!this.lowpass) {
        this.lowpass = this.audioCtx.createBiquadFilter();
        this.lowpass.type = 'lowpass';
        this.lowpass.frequency.value = 3500;
        this.lowpass.Q.value = 0.707;
      }
      this.source.connect(this.highpass);
      this.highpass.connect(this.lowpass);
      this.lowpass.connect(this.analyser);
    } else {
      this.source.connect(this.analyser);
    }
  }

  setVocalBandpass(enabled) {
    this.vocalBandpass = Boolean(enabled);
    this.connectGraph();
  }

  async start(deviceId, onLevel, options = {}) {
    this.stop();

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Navegador não suporta captura de microfone (getUserMedia).');
    }

    this.vocalBandpass = Boolean(options.vocalBandpass);
    this.onLevel = onLevel;

    const audioConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    };
    if (deviceId) {
      audioConstraints.deviceId = { exact: deviceId };
    }

    this.stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
    this.audioCtx = new AudioContext();
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.5;

    this.source = this.audioCtx.createMediaStreamSource(this.stream);
    this.connectGraph();
    this.dataBuffer = new Uint8Array(this.analyser.fftSize);

    const tick = () => {
      if (!this.analyser || !this.dataBuffer || !this.onLevel) return;
      this.analyser.getByteTimeDomainData(this.dataBuffer);

      let sumSquares = 0;
      let peak = 0;
      for (let i = 0; i < this.dataBuffer.length; i++) {
        const centered = (this.dataBuffer[i] - 128) / 128;
        const abs = Math.abs(centered);
        sumSquares += centered * centered;
        if (abs > peak) peak = abs;
      }

      const rms = Math.sqrt(sumSquares / this.dataBuffer.length);
      const scaledRms = Math.min(1, rms * 2.4);
      this.lastRms = scaledRms;
      const db = rms > 0.0001 ? Math.max(-60, 20 * Math.log10(rms)) : -60;
      this.onLevel({
        rms: scaledRms,
        peak: Math.min(1, peak),
        db: Math.round(db),
        clipping: peak >= 0.96,
      });

      this.rafId = requestAnimationFrame(tick);
    };

    tick();
  }

  /**
   * Mede o ruído ambiente durante `durationMs` (padrão 2s) via AudioContext.
   * Se o microfone não estiver aberto, abre temporariamente e fecha ao concluir.
   */
  async calibrateSilence({ deviceId, vocalBandpass, durationMs = 2000, onProgress } = {}) {
    const startedTemp = !this.analyser || !this.audioCtx;
    const tempSamples = [];

    if (startedTemp) {
      await this.start(
        deviceId || undefined,
        (sample) => {
          tempSamples.push(sample.rms);
        },
        { vocalBandpass: Boolean(vocalBandpass) },
      );
    }

    const startAt = Date.now();
    const collected = [];

    try {
      await new Promise((resolve) => {
        const sampleTimer = window.setInterval(() => {
          const elapsed = Date.now() - startAt;
          collected.push(this.lastRms);
          const pct = Math.min(100, Math.round((elapsed / durationMs) * 100));
          onProgress?.(pct);
          if (elapsed >= durationMs) {
            window.clearInterval(sampleTimer);
            resolve();
          }
        }, 60);
      });

      return computeCalibratedGate(startedTemp && tempSamples.length > 0 ? tempSamples : collected);
    } finally {
      if (startedTemp) {
        this.stop();
      }
    }
  }

  stop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.source) {
      try {
        this.source.disconnect();
      } catch {
        // ignora
      }
      this.source = null;
    }
    if (this.highpass) {
      try {
        this.highpass.disconnect();
      } catch {
        // ignora
      }
      this.highpass = null;
    }
    if (this.lowpass) {
      try {
        this.lowpass.disconnect();
      } catch {
        // ignora
      }
      this.lowpass = null;
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // ignora
      }
      this.analyser = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.dataBuffer = null;
    this.onLevel = null;
    this.lastRms = 0;
  }

  static async listAudioInputs() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'audioinput');
  }
}
