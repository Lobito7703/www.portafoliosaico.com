// Guarda la app para que abra sin internet cuando está instalada en el celular.
const CACHE = 'saico-org-v9';
const FILES = ['./', './index.html', './manifest.json', './firebase-config.js?v=2',
  './img/oficina.webp', './img/oficina.mp4', './img/px-cabeza.png', './img/px-cabeza-cam.png', './img/lobo-logo.png', './img/px-retrato.png', './img/px-retrato-cam.png', './img/px-fine.png',
  './img/px-fine-cam.png', './img/px-lego.png', './img/logo-px.png', './img/icon-192.png', './img/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, (e.request.mode === 'navigate' || /\.(html|js|json)(\?|$)/.test(e.request.url) || e.request.url.endsWith('/')) ? {cache: 'no-cache'} : {}).then(r => {
      const copy = r.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return r;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('./index.html')))
  );
});
