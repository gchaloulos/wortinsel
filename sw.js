// Wortinsel service worker (template; tools/pwa.mjs fills in VERSION and FILES).
// - install: precache every shipped file (page, manifest, icons, ALL audio packs);
//   each response is checked against the size and SHA-256 recorded at build time, so a
//   half-finished or mixed upload never becomes the offline copy (install fails and is retried on the next visit).
// - fetch: cache-first for everything in scope; navigations get the cached index.html.
// - activate: delete caches of older builds.
// No skipWaiting: a new build takes over only when no page of the old one is open
// (= the next launch). The page never reloads by itself; the parent area can ask for it.
'use strict';
const VERSION = "151ac59e2c73";
const FILES = [{"url":"index.html","size":631400,"sha":"1bd9a498dd00c713"},{"url":"manifest.webmanifest","size":770,"sha":"13f59e4bb41791ca"},{"url":"icons/icon-192.png","size":11080,"sha":"b15775d413c23922"},{"url":"icons/icon-512.png","size":32569,"sha":"b9a6532f2b7cef16"},{"url":"icons/icon-maskable-512.png","size":21178,"sha":"0b65d7c8e4f9be9e"},{"url":"audio/anziehen.mp3","size":703333,"sha":"a84f765c50599db2"},{"url":"audio/bauernhof.mp3","size":3392022,"sha":"8ef78199fc7c6da7"},{"url":"audio/fuettern.mp3","size":640537,"sha":"abf658b8650ada7e"},{"url":"audio/koerper.mp3","size":2007597,"sha":"744c87a4227d9987"},{"url":"audio/kueche.mp3","size":2085483,"sha":"3d4652b8d9d2874b"},{"url":"audio/laden.mp3","size":538857,"sha":"82a2dcb023896323"},{"url":"audio/laute.mp3","size":3142415,"sha":"46d1cd5e2df74202"},{"url":"audio/reime.mp3","size":2993025,"sha":"f6269328623c1c43"},{"url":"audio/reimspiel.mp3","size":1651325,"sha":"8e1425a8e829a662"},{"url":"audio/system.mp3","size":538525,"sha":"7be1867cf3da4d7a"},{"url":"audio/tierarzt.mp3","size":580617,"sha":"e694fc7ec5c2c79e"},{"url":"audio/unterwegs.mp3","size":2070700,"sha":"58f511007c703e7a"},{"url":"audio/wald.mp3","size":3389237,"sha":"e1b07fc6bb3f737a"},{"url":"audio/wetter.mp3","size":1909554,"sha":"a4357d8cbc0333df"},{"url":"audio/zuhause.mp3","size":3436719,"sha":"d7f4f55afa22bb5d"}];
const PREFIX = 'wortinsel-';
const CACHE = PREFIX + VERSION;
const SCOPE = self.registration.scope;
const abs = u => new URL(u, SCOPE).href;
const INDEX = abs('index.html');

async function fetchChecked(f) {
  const r = await fetch(new Request(abs(f.url), { cache: 'reload', credentials: 'same-origin' }));
  if (!r.ok) throw new Error(f.url + ': HTTP ' + r.status);
  const buf = await r.clone().arrayBuffer();
  if (buf.byteLength !== f.size) throw new Error(f.url + ': ' + buf.byteLength + ' bytes, expected ' + f.size);
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  const hex = Array.from(d.slice(0, 8), x => x.toString(16).padStart(2, '0')).join('');
  if (hex !== f.sha) throw new Error(f.url + ': content differs from this build');
  return r;
}

// Download every file that is not in `cache` yet (or all of them when `force`).
async function fill(cache, force) {
  let done = 0;
  const queue = FILES.slice();
  async function worker() {
    while (queue.length) {
      const f = queue.shift();
      if (!force && await cache.match(abs(f.url))) { done++; continue; }
      await cache.put(abs(f.url), await fetchChecked(f));
      done++;
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return done;
}

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => fill(c, false)));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith(PREFIX) && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

// Serve a byte range from a cached full response (media elements may ask for one).
async function rangeResponse(cached, range) {
  const buf = await cached.arrayBuffer();
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  let start = m && m[1] !== '' ? Number(m[1]) : 0;
  let end = m && m[2] !== '' ? Number(m[2]) : buf.byteLength - 1;
  if (m && m[1] === '' && m[2] !== '') { start = Math.max(0, buf.byteLength - Number(m[2])); end = buf.byteLength - 1; }
  if (!m || start >= buf.byteLength || end < start) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + buf.byteLength } });
  }
  end = Math.min(end, buf.byteLength - 1);
  return new Response(buf.slice(start, end + 1), { status: 206, headers: {
    'Content-Type': cached.headers.get('Content-Type') || 'application/octet-stream',
    'Content-Range': 'bytes ' + start + '-' + end + '/' + buf.byteLength,
    'Content-Length': String(end - start + 1),
  } });
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || !req.url.startsWith(SCOPE)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (req.mode === 'navigate') {
      const page = await cache.match(INDEX);
      if (page) return page;
      return fetch(req);
    }
    const url = new URL(req.url);
    url.hash = '';
    const key = url.href === SCOPE ? INDEX : url.href;
    const hit = await cache.match(key, { ignoreSearch: true });
    if (hit) {
      const range = req.headers.get('range');
      return range ? rangeResponse(hit, range) : hit;
    }
    return fetch(req);
  })());
});

// The page asks for the offline status and can trigger a full re-download.
self.addEventListener('message', event => {
  const msg = event.data || {};
  const port = event.ports && event.ports[0];
  const reply = v => { try { if (port) port.postMessage(v); } catch (e) { /* page gone */ } };
  if (msg.type === 'status') {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE);
      const missing = [];
      for (const f of FILES) if (!(await cache.match(abs(f.url)))) missing.push(f.url);
      reply({ version: VERSION, files: FILES.map(f => f.url), missing });
    })());
  } else if (msg.type === 'refresh') {
    event.waitUntil((async () => {
      try {
        const n = await fill(await caches.open(CACHE), true);
        reply({ ok: true, files: n });
      } catch (e) { reply({ ok: false, error: String(e && e.message || e) }); }
    })());
  } else if (msg.type === 'skipWaiting') {
    self.skipWaiting();
  }
});
