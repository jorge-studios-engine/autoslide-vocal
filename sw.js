self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Não intercepta APIs nem chamadas cross-origin (CORS / SSE)
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) {
    return;
  }
  // Pass-through network-first para sempre servir a versão mais recente durante cultos
  event.respondWith(fetch(event.request));
});
