// Bump CACHE on every release so clients pick up new files.
const CACHE = "dict-v11";
const VENDOR = "vendor-v1"; // big OCR files: cached on first scan, kept across releases
const ASSETS = [
  "./", "index.html", "app.js", "style.css", "manifest.webmanifest",
  "data/dictionary.json", "data/common.txt", "icons/icon-192.png", "icons/icon-512.png",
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
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== VENDOR).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// The big dictionary is cache-first (it only changes with a release).
// App files are network-first so updates show up immediately when online, and fall back to cache offline.
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  const path = new URL(req.url).pathname;
  if (path.includes("/vendor/")) return e.respondWith(cacheFirst(req, VENDOR));
  e.respondWith(path.endsWith("/data/dictionary.json") ? cacheFirst(req, CACHE) : networkFirst(req));
});

async function cacheFirst(req, name) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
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
