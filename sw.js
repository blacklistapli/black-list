// Service worker de BLACK LIST: caché básica para abrir sin conexión y notificaciones push.
const CACHE = 'lb-v6';
const SHELL = ['./', './index.html', './cena.html', './config.js', './questions.js', './manifest.webmanifest',
  './icon-192.png', './icon-512.png', './apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Red primero para nuestros archivos (así se actualizan), caché si no hay conexión.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Con cobertura mala la red puede tardar muchísimo: si en 3 s no responde, se sirve lo guardado (y se actualiza por detrás)
  // no-cache: pregunta siempre a GitHub si hay versión nueva (si no la hay, responde rápido con 304)
  const net = fetch(e.request.mode === 'navigate' ? new Request(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }) : e.request, { cache: 'no-cache' }).then(res => { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return res; });
  const cached = () => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('./index.html'));
  e.respondWith(new Promise(resolve => {
    let done = false; const finish = r => { if (!done && r) { done = true; resolve(r); } };
    const t = setTimeout(() => cached().then(r => r ? finish(r) : net.then(finish)), 3000);
    net.then(r => { clearTimeout(t); finish(r); }).catch(() => { clearTimeout(t); cached().then(r => finish(r || new Response('Sin conexión', { status: 503 }))); });
  }));
});

self.addEventListener('push', e => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { body: e.data && e.data.text() }; }
  const title = data.title || 'BLACK LIST';
  e.waitUntil(self.registration.showNotification(title, {
    body: data.body || 'Tienes 3 preguntas nuevas hoy',
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    tag: 'lb-diaria',
    data: { url: data.url || './#galderak' }
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const target = new URL(e.notification.data.url, self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) { if ('focus' in c) { c.navigate(target); return c.focus(); } }
    return self.clients.openWindow(target);
  }));
});
