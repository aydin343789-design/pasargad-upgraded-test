const CACHE = 'pasargad-shell-3';
const root = self.registration.scope;
const shell = [
  '', 'pasargad.webmanifest', 'images/pasargad-emblem.jpg', 'images/pasargad-landscape.jpg',
  'images/icon-192.png', 'images/icon-512.png', 'images/channel-public.jpg',
  'images/channel-announcement.jpg', 'images/persepolis.jpg', 'images/damavand.jpg', 'images/garden.jpg',
  'reels/persepolis.mp4', 'reels/damavand.mp4', 'reels/garden.mp4',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(shell.map((path) => new URL(path, root)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    await Promise.all((await caches.keys()).filter((key) => key.startsWith('pasargad-shell-') && key !== CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || !url.href.startsWith(root)) return;
  if (request.headers.has('Range') && request.destination === 'video') {
    event.respondWith((async () => {
      const stored = await (await caches.open(CACHE)).match(url.href);
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get('Range') || '');
      if (!stored || !range) return fetch(request);
      const blob = await stored.blob();
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), blob.size - 1) : blob.size - 1;
      if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${blob.size}` } });
      return new Response(blob.slice(start, end + 1), { status: 206, headers: {
        'Content-Type': 'video/mp4', 'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${blob.size}`, 'Accept-Ranges': 'bytes',
      } });
    })());
    return;
  }
  if (request.headers.has('Range')) return;
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const response = await fetch(request);
        const rootPath = new URL(root).pathname;
        if (response.ok && (url.pathname === rootPath || url.pathname === `${rootPath}index.html`)) {
          await cache.put(root, response.clone());
        }
        return response;
      } catch {
        return (await cache.match(root)) || Response.error();
      }
    })());
    return;
  }
  if (['style', 'script', 'image', 'font', 'video'].includes(request.destination)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    })());
  }
});
// Web Push from the Pasargad cloud relay: content-free "new message" notification.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  const title = (data && typeof data.title === 'string' && data.title) || 'پاسارگاد';
  const body = (data && typeof data.body === 'string' && data.body) || 'برای شما پیام جدید آمده است';
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    windows.forEach((client) => client.postMessage({ type: 'INBOX_PULL' }));
    if (windows.some((client) => client.visibilityState === 'visible')) return;
    await self.registration.showNotification(title, {
      body,
      icon: new URL('images/icon-192.png', root).href,
      badge: new URL('images/icon-192.png', root).href,
      dir: 'rtl',
      lang: 'fa',
      tag: 'pasargad-inbox',
      renotify: true,
      data: { url: new URL('?inbox=1', root).href },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || root;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows[0];
    if (existing) {
      existing.postMessage({ type: 'INBOX_PULL' });
      if ('focus' in existing) await existing.focus();
      return;
    }
    await self.clients.openWindow(target);
  })());
});
