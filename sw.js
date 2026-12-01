// Offline support: network-first for everything, falling back to the cache.
// Bump VERSION to force clients to drop old caches.
const VERSION = 'longshot-v1';
const CORE = [
  './', 'index.html', 'css/style.css', 'assets/logo.svg', 'manifest.webmanifest',
  'js/app.js', 'js/engine.js', 'js/normalize.js', 'js/daily.js', 'js/ui.js', 'js/fx.js', 'js/audio.js',
  'js/store.js', 'js/round.js', 'js/play.js', 'js/party.js', 'js/net.js', 'data/bank.json', 'data/words.json',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('index.html'))),
  );
});
