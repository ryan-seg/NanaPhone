// MyraCall service worker: makes the portal installable as a home-screen app.
// It deliberately does NOT cache app code (the app has its own versioned cache-busting and
// remote reloads). It only serves a friendly offline page when a page can't load at all.
const OFFLINE_CACHE = 'myracall-offline-v2';
const OFFLINE_FILES = ['offline.html'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(OFFLINE_CACHE).then(c => c.addAll(OFFLINE_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('myracall-') && k !== OFFLINE_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  // Only page loads get the offline fallback; everything else goes straight to the network as normal.
  if (event.request.mode !== 'navigate') return;
  event.respondWith(fetch(event.request).catch(() => caches.match('offline.html')));
});
