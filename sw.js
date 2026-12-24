// Wortinsel service worker (template; tools/pwa.mjs fills in VERSION and FILES).
// - install: precache every shipped file (page, manifest, icons, ALL audio packs);
//   each response is checked against the size and SHA-256 recorded at build time, so a
//   half-finished or mixed upload never becomes the offline copy (install fails and is retried on the next visit).
// - fetch: cache-first for everything in scope; navigations get the cached index.html.
// - activate: delete caches of older builds.
// No skipWaiting: a new build takes over only when no page of the old one is open
// (= the next launch). The page never reloads by itself; the parent area can ask for it.
'use strict';
const VERSION = "e9bee4e7242b";
const FILES = [{"url":"index.html","size":630366,"sha":"01703df302ef70c2"},{"url":"manifest.webmanifest","size":770,"sha":"13f59e4bb41791ca"},{"url":"icons/icon-192.png","size":11080,"sha":"b15775d413c23922"},{"url":"icons/icon-512.png","size":32569,"sha":"b9a6532f2b7cef16"},{"url":"icons/icon-maskable-512.png","size":21178,"sha":"0b65d7c8e4f9be9e"},{"url":"audio/anziehen.mp3","size":663760,"sha":"ee6f3fe6d142ae92"},{"url":"audio/bauernhof.mp3","size":3134062,"sha":"2817f2e157837068"},{"url":"audio/fuettern.mp3","size":591429,"sha":"3d47287e684b4113"},{"url":"audio/koerper.mp3","size":1889650,"sha":"03c930ebf56d0aac"},{"url":"audio/kueche.mp3","size":1941545,"sha":"7def88efde740278"},{"url":"audio/laden.mp3","size":506337,"sha":"bbdbab639c29d786"},{"url":"audio/laute.mp3","size":2705908,"sha":"20dbe51639fe1374"},{"url":"audio/reime.mp3","size":2839035,"sha":"560f567e0c30c496"},{"url":"audio/reimspiel.mp3","size":1520722,"sha":"097b946fa816b066"},{"url":"audio/system.mp3","size":498694,"sha":"9f43154e828a6767"},{"url":"audio/tierarzt.mp3","size":560507,"sha":"403cafb13c09d8f5"},{"url":"audio/unterwegs.mp3","size":2008001,"sha":"2629a3ff920a8ec5"},{"url":"audio/wald.mp3","size":3218529,"sha":"e4cb713848f5d0ef"},{"url":"audio/wetter.mp3","size":1773466,"sha":"4f4d6414f8cabb2f"},{"url":"audio/zuhause.mp3","size":3246167,"sha":"493c0c6f43533889"}];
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
