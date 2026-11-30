'use strict';

const assetCache = 'crew-remote-static-0914-astra5';
const root = new URL('./', self.registration.scope);
const names = ['./', './index.html', './remote.css', './wire.js', './remote.js', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
const allowed = new Set(names.map(path => new URL(path, root).href));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(assetCache).then(cache => cache.addAll(names)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(names => Promise.all(names.filter(name =>
    name.startsWith('crew-remote-static-') && name !== assetCache).map(name => caches.delete(name))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !allowed.has(event.request.url)) return;
  event.respondWith(fetch(event.request).then(response => {
    if (!response.ok || response.redirected) throw Error('offline');
    return response;
  }).catch(() => caches.open(assetCache).then(cache => cache.match(event.request))));
});

self.addEventListener('push', event => {
  let data;
  try { data = event.data.json(); } catch { return; }
  const status = data.event === 'needs' ? 'Cần duyệt' : data.event === 'finished' ? 'Đã xong' : null;
  if (!status) return;
  const options = {icon: new URL('icon-192.png', root).href};
  if (typeof data.sessionTitle === 'string' && data.sessionTitle) options.body = data.sessionTitle;
  event.waitUntil(self.registration.showNotification('CREW · ' + status, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(windows => {
    const client = windows.find(window => window.url.startsWith(root.href));
    return client ? client.focus() : self.clients.openWindow(root.href);
  }));
});
