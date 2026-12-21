// Offline support for stik.cc, as a website and as an installed app. Network first: online,
// every load gets the latest deploy (and refreshes the copy kept here); offline, the kept copy
// runs instead. tools/build-site.mjs fills in VERSION (a hash of the files) and FILES, so each
// deploy installs a fresh copy and drops the old one. Other requests pass straight through.
const VERSION = "dev";
const FILES = [];

const CACHE = `stik-${VERSION}`;
const KEPT = new Set(FILES.map((f) => new URL(f, self.location).href));
const keyFor = (url) => {
  const u = new URL(url);
  u.search = "";
  u.hash = "";
  return u.href;
};

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const key = keyFor(req.url);
  if (!KEPT.has(key)) return;
  e.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        const res = await fetch(req);
        if (res.ok && !res.redirected) await cache.put(key, res.clone());
        return res;
      } catch (err) {
        const kept = await cache.match(key);
        if (kept) return kept;
        throw err;
      }
    })(),
  );
});
