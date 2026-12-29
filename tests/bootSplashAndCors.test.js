import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildApiUrl, getApiBaseUrl, normalizeApiBase } from '../src/services/apiConfig.js';
import { createBootController } from '../src/ui/splashScreen.js';
import { createAppServer } from '../server.mjs';

describe('apiConfig', () => {
  it('usa mesma origem ("") por padrão e remove barras finais da base', () => {
    assert.equal(normalizeApiBase(''), '');
    assert.equal(normalizeApiBase('   '), '');
    assert.equal(
      normalizeApiBase('https://autoslide-vocal.onrender.com///'),
      'https://autoslide-vocal.onrender.com',
    );
    assert.equal(getApiBaseUrl({}), '');
    assert.equal(
      getApiBaseUrl({ __AUTOSLIDE_API_BASE__: 'https://api.exemplo.com/' }),
      'https://api.exemplo.com',
    );
    assert.equal(
      getApiBaseUrl({ API_BASE_URL: 'https://fallback.exemplo.com/' }),
      'https://fallback.exemplo.com',
    );
    assert.equal(buildApiUrl('/api/health', ''), '/api/health');
    assert.equal(
      buildApiUrl('api/lyrics/search?q=teste', 'https://autoslide-vocal.onrender.com/'),
      'https://autoslide-vocal.onrender.com/api/lyrics/search?q=teste',
    );
  });
});

describe('createBootController', () => {
  it('libera o app imediatamente quando /api/health responde 200 OK', async () => {
    let result = null;
    const ctrl = createBootController({
      healthUrl: 'https://example.test/api/health',
      fetchImpl: async () => ({ ok: true, status: 200 }),
      onReady: (info) => {
        result = info;
      },
    });
    ctrl.start();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(result?.reason, 'server_ready');
    assert.equal(result?.attempts, 1);
  });

  it('faz retry automático a cada 1.5s enquanto o servidor do Render acorda', async () => {
    let calls = 0;
    let clock = 0;
    let timerSeq = 1;
    const timers = new Map();
    const statuses = [];
    let result = null;

    const ctrl = createBootController({
      healthUrl: '/api/health',
      retryIntervalMs: 1500,
      maxWaitMs: 25000,
      now: () => clock,
      setTimer: (fn, ms) => {
        const id = timerSeq++;
        timers.set(id, { fn, at: clock + ms, ms });
        return id;
      },
      clearTimer: (id) => timers.delete(id),
      fetchImpl: async () => {
        calls += 1;
        if (calls < 3) throw new Error('waking up');
        return { ok: true, status: 200 };
      },
      onStatus: (s) => statuses.push(s),
      onReady: (info) => {
        result = info;
      },
    });

    ctrl.start();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(calls, 1);
    assert.equal(result, null);

    // Dispara primeiro retry de 1500ms
    const firstRetry = [...timers.values()].find((t) => t.ms === 1500);
    assert.ok(firstRetry);
    clock = firstRetry.at;
    timers.clear();
    firstRetry.fn();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(calls, 2);
    assert.equal(result, null);

    // Dispara segundo retry de 1500ms -> 200 OK
    const secondRetry = [...timers.values()].find((t) => t.ms === 1500);
    assert.ok(secondRetry);
    clock = secondRetry.at;
    timers.clear();
    secondRetry.fn();
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(calls, 3);
    assert.equal(result?.reason, 'server_ready');
    assert.equal(result?.attempts, 3);
    assert.ok(statuses.some((s) => s.phase === 'waking'));
  });

  it('entra no modo local automaticamente quando offline', async () => {
    let result = null;
    const ctrl = createBootController({
      isOnline: () => false,
      setTimer: (fn) => {
        fn();
        return 1;
      },
      clearTimer: () => {},
      onReady: (info) => {
        result = info;
      },
    });
    ctrl.start();
    assert.equal(result?.reason, 'offline');
  });

  it('entra no modo local após timeout de 25s sem travar o usuário', () => {
    let result = null;
    let maxWaitCb = null;
    const ctrl = createBootController({
      maxWaitMs: 25000,
      fetchImpl: () => new Promise(() => {}),
      setTimer: (fn, ms) => {
        if (ms === 25000) maxWaitCb = fn;
        return 1;
      },
      clearTimer: () => {},
      onReady: (info) => {
        result = info;
      },
    });
    ctrl.start();
    assert.equal(result, null);
    assert.ok(maxWaitCb);
    maxWaitCb();
    assert.equal(result?.reason, 'timeout');
  });

  it('permite pular manualmente para o modo local', () => {
    let result = null;
    const ctrl = createBootController({
      fetchImpl: () => new Promise(() => {}),
      setTimer: () => 1,
      clearTimer: () => {},
      onReady: (info) => {
        result = info;
      },
    });
    ctrl.start();
    ctrl.skipToLocal();
    assert.equal(result?.reason, 'manual_local');
  });
});

describe('CORS nas rotas /api/*', () => {
  it('responde OPTIONS preflight com 204 e inclui Access-Control-Allow-Origin: *', async () => {
    const server = createAppServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const optResp = await fetch(`${base}/api/sync`, { method: 'OPTIONS' });
      assert.equal(optResp.status, 204);
      assert.equal(optResp.headers.get('access-control-allow-origin'), '*');
      assert.match(optResp.headers.get('access-control-allow-methods') || '', /POST/);

      const healthResp = await fetch(`${base}/api/health`);
      assert.equal(healthResp.status, 200);
      assert.equal(healthResp.headers.get('access-control-allow-origin'), '*');
      const healthData = await healthResp.json();
      assert.equal(healthData.ok, true);

      const stateResp = await fetch(`${base}/api/sync/state`);
      assert.equal(stateResp.status, 200);
      assert.equal(stateResp.headers.get('access-control-allow-origin'), '*');

      const streamController = new AbortController();
      const streamResp = await fetch(`${base}/api/sync/stream`, { signal: streamController.signal });
      assert.equal(streamResp.status, 200);
      assert.equal(streamResp.headers.get('access-control-allow-origin'), '*');
      assert.match(streamResp.headers.get('content-type') || '', /text\/event-stream/);
      streamController.abort();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
