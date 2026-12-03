'use strict';

const version = '0.9.24-remote';
const assetRevision = '0.9.24-remote.10';
const assetCache = 'crew-remote-static-' + assetRevision;
const root = new URL('./', self.registration.scope);
const assets = {
  'index.html': 'sha256-uBP+RT1wh/wKIT3OYPuBf8PlKWgnrIqKYZIXdFomlFs=',
  'remote.css': 'sha256-kFnrbCO2IyAR7c2usReafy7P0L+FrMmqWnGh7fH0lBY=',
  'wire.js': 'sha256-zoR4XPpJl5ao/3tgrOxhmQOHQgHhnnQvGAwjXHzV96Y=',
  'vendor/jsQR.js': 'sha256-vEDIoVGWI2sjFNsIVvcsoLSZgM1UE7jIUqc0n1/uCFk=',
  'vendor/jsQR-LICENSE.txt': 'sha256-xllut76FgcGL5zbIRvuRc7aezPbvlMUTWJPsVr2Sugg=',
  'remote.js': 'sha256-MDBBxfwNc22dzV1ZD3U6jKHZRcti7y7+v46YrhrV6eQ=',
  'manifest.webmanifest': 'sha256-B9Y7vjAT6wSvazDq/20Ae3FwkeJZJTKNteJYxrcvyHI=',
  'icon-192.png': 'sha256-13DkjKMwZSyJtdZAM2DqBNpZfvS+TKnQz/zxTm+QTgA=',
  'icon-512.png': 'sha256-BsI3fjqYCgHEAcGpDx/2hRkDiHtx9bmBiGQG6lbLHt4='
};
const versioned = new Set(['remote.css', 'wire.js', 'vendor/jsQR.js', 'remote.js']);
const pathFor = name => new URL(name + (versioned.has(name) ? '?v=' + assetRevision : ''), root);
const home = client => {
  const url = new URL(client.url);
  return url.origin === root.origin && [root.pathname, new URL('index.html', root).pathname].includes(url.pathname);
};

async function verifiedAsset(name) {
  const response = await fetch(pathFor(name), {cache: 'reload', redirect: 'error', integrity: assets[name]});
  if (!response.ok) throw Error('CREW chưa tải đủ giao diện');
  return response;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const bundle = await Promise.all(Object.keys(assets).map(async name => [name, await verifiedAsset(name)]));
    const cache = await caches.open(assetCache);
    await Promise.all(bundle.map(([name, response]) => cache.put(pathFor(name), response)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const previous = (await caches.keys()).filter(name => name.startsWith('crew-remote-static-') && name !== assetCache);
    await self.clients.claim();
    const windows = await self.clients.matchAll({type: 'window'});
    for (const client of windows.filter(home)) {
      const url = new URL(client.url);
      if (url.searchParams.get('build') === assetRevision) continue;
      url.searchParams.set('build', assetRevision);
      // Navigation waits for activation to finish.
      client.navigate(url.href).catch(() => {});
    }
    await Promise.all(previous.map(name => caches.delete(name)));
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== root.origin) return;
  let name = Object.keys(assets).find(key => pathFor(key).href === url.href);
  if (event.request.mode === 'navigate' && [root.pathname, pathFor('index.html').pathname].includes(url.pathname)
      && [...url.searchParams.keys()].every(key => key === 'build')) name = 'index.html';
  if (!name) return;
  event.respondWith(caches.open(assetCache).then(async cache =>
    (await cache.match(pathFor(name))) ?? verifiedAsset(name)));
});

self.addEventListener('message', event => {
  if (event.data?.type === 'crew-worker-version') event.ports[0]?.postMessage({version, capabilities: ['pushTargets']});
});

const id = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);

self.addEventListener('push', event => {
  let data;
  try { data = event.data.json(); } catch { return; }
  const statuses = {needs: 'Cần duyệt', finished: 'Đã xong', error: 'Có phiên gặp lỗi', quota: 'Tài khoản AI hết hạn mức'};
  if (!data || !Object.hasOwn(statuses, data.event)) return;
  const kind = ['approval', 'question', 'proposal', 'error', 'quota', 'finished'].includes(data.kind) ? data.kind : data.event;
  const status = Object.hasOwn(statuses, kind) ? kind : 'needs';
  const target = kind === 'quota' && id(data.account) ? {view: 'quota', id: data.account}
    : id(data.session) ? {view: 'session', id: data.session, item: data.item} : {view: 'list'};
  target.kind = kind;
  if (id(data.id)) target.event = data.id;
  const quotaGroup = status === 'quota' && typeof data.modelGroup === 'string' && data.modelGroup.trim().slice(0, 100);
  const title = quotaGroup ? quotaGroup + ' hết hạn mức' : statuses[status];
  event.waitUntil(self.registration.showNotification('CREW · ' + title, {
    icon: new URL('icon-192.png', root).href, data: target, tag: target.event
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = event.notification.data;
  const link = new URL(root.href);
  const params = new URLSearchParams({open: 'list', update: '1'});
  if ((target?.view === 'quota' || target?.view === 'session') && id(target.id)) {
    params.set('open', target.view);
    params.delete('update');
    params.set('id', target.id);
    if (target.view === 'session' && id(target.item)) params.set('item', target.item);
  }
  link.hash = params.toString();
  event.waitUntil(self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(async windows => {
    const client = windows.find(home);
    if (!client) await self.clients.openWindow(link.href);
    else if (new URL(client.url).searchParams.get('build') === assetRevision) {
      await client.focus();
      client.postMessage({type: 'crew-open-notification', target: link.hash});
    } else {
      link.searchParams.set('build', assetRevision);
      const updated = await client.navigate(link.href);
      await updated?.focus();
    }
  }));
});
