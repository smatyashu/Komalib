// KOMA service worker: makes the app installable and lets the shell open offline.
// It only caches this site's own files. AniList data, Firebase and Netlify Functions always go to the network.
const VERSION = 'koma-v10';
const SHELL = ['./', 'index.html', 'offline.html', 'css/style.css', 'js/app.js', 'js/tracker.js', 'js/motion.js', 'js/insights.js', 'js/importer.js', 'js/db.js', 'js/anilist.js', 'js/chapters.js', 'js/firebase-config.js', 'manifest.webmanifest', 'icons/icon-192.png', 'css/legal.css'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/.netlify/')) return;
  // Network first (so updates show up right away), fall back to the cache when offline.
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    }).catch(async () => (await caches.match(req)) || (req.mode === 'navigate' ? (await caches.match('index.html')) || caches.match('offline.html') : Response.error()))
  );
});
