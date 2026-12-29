/**
 * Cliente WebSocket opcional para servidor STT local (ex.: faster-whisper, Vosk, whisper.cpp).
 * Aceita JSON `{ transcript, isFinal, confidence? }` (ou `{ text, final }`) ou texto puro.
 */
export class WsSttClient {
  constructor() {
    this.ws = null;
    this.shouldReconnect = false;
    this.reconnectTimer = null;
  }

  connect(url, callbacks) {
    this.disconnect();
    this.shouldReconnect = true;

    const open = () => {
      callbacks.onStatus('connecting', `Conectando a ${url}...`);
      try {
        this.ws = new WebSocket(url);
      } catch (err) {
        callbacks.onStatus(
          'error',
          err instanceof Error ? err.message : 'URL WebSocket inválida.',
        );
        return;
      }

      this.ws.onopen = () => {
        callbacks.onStatus('connected', `STT local conectado (${url})`);
      };

      this.ws.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        try {
          const parsed = JSON.parse(event.data);
          const transcript = String(parsed.transcript ?? parsed.text ?? '').trim();
          if (!transcript) return;
          const isFinal = Boolean(parsed.isFinal ?? parsed.final ?? false);
          const confidence =
            typeof parsed.confidence === 'number' ? parsed.confidence : undefined;
          callbacks.onTranscript({
            transcript,
            isFinal,
            confidence,
            provider: 'websocket',
          });
        } catch {
          const plain = event.data.trim();
          if (plain) {
            callbacks.onTranscript({
              transcript: plain,
              isFinal: false,
              provider: 'websocket',
            });
          }
        }
      };

      this.ws.onerror = () => {
        callbacks.onStatus('error', 'Falha na conexão com servidor STT local.');
      };

      this.ws.onclose = () => {
        this.ws = null;
        if (this.shouldReconnect) {
          callbacks.onStatus('disconnected', 'STT local desconectado. Tentando reconectar...');
          this.reconnectTimer = window.setTimeout(open, 2500);
        } else {
          callbacks.onStatus('disconnected', 'STT local desconectado.');
        }
      };
    };

    open();
  }

  disconnect() {
    this.shouldReconnect = false;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
