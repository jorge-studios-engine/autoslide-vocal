import { buildApiUrl } from './apiConfig.js';
import { getSnapshotStorageKey, saveSyncSnapshot } from './storage.js';

const CHANNEL_NAME = 'autoslide-vocal-sync-v1';

export class SyncClient {
  constructor(onMessage) {
    this.senderId = `win-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    this.onMessageCallback = onMessage;
    this.channel = null;
    this.eventSource = null;
    this.destroyed = false;

    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(CHANNEL_NAME);
      this.channel.onmessage = (event) => {
        const msg = event.data;
        if (!msg || msg.senderId === this.senderId) return;
        this.onMessageCallback(msg);
      };
    }

    // Fallback via evento `storage` para quando uma nova aba abre ou BroadcastChannel não existe.
    this.storageHandler = (event) => {
      if (event.key !== getSnapshotStorageKey() || !event.newValue) return;
      try {
        const payload = JSON.parse(event.newValue);
        this.onMessageCallback({
          type: 'STATE_UPDATE',
          senderId: 'storage-fallback',
          payload,
        });
      } catch {
        // ignora payload inválido
      }
    };
    window.addEventListener('storage', this.storageHandler);

    // Relay SSE em tempo real via Wi-Fi (PC <-> Celular/Tablet na mesma rede)
    this.connectSse();
  }

  connectSse() {
    if (this.destroyed || typeof EventSource === 'undefined') return;
    try {
      const es = new EventSource(buildApiUrl('/api/sync/stream'));
      es.onmessage = (event) => {
        if (!event?.data) return;
        try {
          const msg = JSON.parse(event.data);
          if (!msg || msg.senderId === this.senderId) return;
          this.onMessageCallback(msg);
        } catch {
          // ignora mensagem SSE inválida
        }
      };
      // EventSource já faz reconexão automática em quedas breves de Wi-Fi
      this.eventSource = es;
    } catch {
      // ignora se SSE não estiver disponível (ex.: arquivo local)
    }
  }

  postRemote(message) {
    if (this.destroyed || typeof fetch === 'undefined') return;
    fetch(buildApiUrl('/api/sync'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(message),
      keepalive: message.type === 'STATE_UPDATE',
    }).catch(() => {
      // degradar graciosamente se servidor estiver inacessível
    });
  }

  publishState(snapshot) {
    saveSyncSnapshot(snapshot);
    const msg = {
      type: 'STATE_UPDATE',
      senderId: this.senderId,
      payload: snapshot,
    };
    this.post(msg);
    this.postRemote(msg);
  }

  requestState() {
    const msg = {
      type: 'REQUEST_STATE',
      senderId: this.senderId,
    };
    this.post(msg);
    this.postRemote(msg);
  }

  sendHeartbeat(role) {
    const msg = {
      type: 'HEARTBEAT',
      senderId: this.senderId,
      role,
      timestamp: Date.now(),
    };
    this.post(msg);
    this.postRemote(msg);
  }

  post(message) {
    try {
      this.channel?.postMessage(message);
    } catch {
      // canal já encerrado
    }
  }

  destroy() {
    this.destroyed = true;
    window.removeEventListener('storage', this.storageHandler);
    this.channel?.close();
    this.channel = null;
    this.eventSource?.close();
    this.eventSource = null;
  }
}
