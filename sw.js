// Bump CACHE on every release so clients pick up new files.
const CACHE = "dict-v6";
const ASSETS = [
  "./", "index.html", "app.js", "style.css", "manifest.webmanifest",
  "data/dictionary.json", "icons/icon-192.png", "icons/icon-512.png",
];

self.addEventListener("install", (e) => {
  // cache:"reload" bypasses the HTTP cache so we never precache stale files.
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// The big dictionary is cache-first (it only changes with a release).
// App files are network-first so updates show up immediately when online, and fall back to cache offline.
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  const isData = new URL(req.url).pathname.endsWith("/data/dictionary.json");
  e.respondWith(isData ? cacheFirst(req) : networkFirst(req));
});

async function cacheFirst(req) {
  return (await caches.match(req)) || fetch(req);
}

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req, { cache: "no-cache" });
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    return (await cache.match(req, { ignoreSearch: true })) || (await cache.match("index.html"));
  }
}
