// Offline shell: the app opens even with no signal, showing the last saved data.
const SHELL = 'solar-shell-v25';
const ASSETS = ['/', '/app.css', '/app.js', '/scene.js', '/bill.js', '/vendor/three.module.min.js', '/fonts/roboto-var.woff2', '/manifest.webmanifest', '/icon-180.png', '/icon-192.png', '/icon.svg'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(SHELL).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return; // API: the page keeps its own last-good copy
  e.respondWith(
    fetch(e.request).then((r) => {
      if (r.ok && r.type === 'basic') { const copy = r.clone(); caches.open(SHELL).then((c) => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request).then((m) => m || caches.match('/'))),
  );
});
