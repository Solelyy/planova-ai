/* Planova service worker — offline app shell.
 *
 * - Install: precache the shell (index.html, manifest, icons) plus the hashed
 *   JS/CSS bundles that index.html references, so the app opens offline.
 * - Navigations: network first, falling back to the cached shell.
 * - Same-origin static files + Google Fonts: stale-while-revalidate.
 * - Never touches API calls (Gemini, Firebase), non-GET requests, or Vite dev
 *   modules, so development and live data behave normally.
 */
const VERSION = "planova-v8";
const SHELL_CACHE = `${VERSION}-shell`;
const RUNTIME_CACHE = `${VERSION}-runtime`;
const SCOPE = self.registration.scope; // e.g. http://localhost:8443/
const SHELL = ["", "index.html", "manifest.json", "favicon.png", "icon-192.png", "icon-512.png"].map((p) => new URL(p, SCOPE).href);
// Fonts + Focus Guard model files (MediaPipe wasm/model, COCO-SSD weights): cached after first use.
const FONT_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com", "cdn.jsdelivr.net", "storage.googleapis.com"];

const isDevRequest = (url) =>
  url.pathname.includes("/@") || url.pathname.includes("/node_modules/") || url.pathname.includes("/src/") || url.searchParams.has("import") || url.searchParams.has("t");

async function precache() {
  const cache = await caches.open(SHELL_CACHE);
  await Promise.all(SHELL.map((url) => cache.add(url).catch(() => undefined)));
  // Also cache the bundles referenced by the built index.html (hashed names change per build).
  try {
    const html = await (await fetch(SCOPE, { cache: "no-store" })).text();
    const assets = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)]
      .map((m) => new URL(m[1], SCOPE))
      .filter((u) => u.origin === self.location.origin && !isDevRequest(u))
      .map((u) => u.href);
    await Promise.all(assets.map((url) => cache.add(url).catch(() => undefined)));
    // Lazy-loaded chunks (e.g. the Calendar page) are referenced from inside the JS bundles.
    const chunks = new Set();
    for (const url of assets.filter((u) => u.endsWith(".js"))) {
      const res = await cache.match(url);
      const code = res ? await res.text() : "";
      for (const m of code.matchAll(/["'`]((?:\.\/|\/?assets\/)[\w.-]+\.(?:js|css))["'`]/g)) {
        // Skip large optional chunks (Focus Guard ML, Firebase SDK) — cached on first use instead.
        if (!/vision_bundle|coco-ssd|tfjs|dist-|index.esm-/.test(m[1])) chunks.add(new URL(m[1], url).href);
      }
    }
    await Promise.all([...chunks].map((url) => cache.add(url).catch(() => undefined)));
  } catch {
    // offline during install — runtime caching fills in later
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function networkFirstNavigation(request) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(SHELL_CACHE);
      cache.put(SCOPE, response.clone());
    }
    return response;
  } catch {
    return (await caches.match(SCOPE)) || (await caches.match(new URL("index.html", SCOPE).href)) || Response.error();
  }
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = (await caches.match(event.request)) || undefined;
  const network = fetch(event.request)
    .then((response) => {
      if (response.ok || response.type === "opaque") cache.put(event.request, response.clone());
      return response;
    })
    .catch(() => undefined);
  if (cached) {
    event.waitUntil(network);
    return cached;
  }
  return (await network) || Response.error();
}

// Reminder notifications: focus an open Planova window, or open one.
self.addEventListener("notificationclick", (event) => {
  const tag = event.notification.tag;
  event.notification.close();
  const page = tag && tag.startsWith("guard") ? "#/focus" : "#/calendar";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (list) => {
      const open = list.find((c) => c.url.startsWith(SCOPE));
      if (open) {
        await open.focus();
        open.postMessage({ type: "notification-click", tag }); // e.g. stops a Focus Guard reminder sound
        return open;
      }
      return self.clients.openWindow(new URL(page, SCOPE).href);
    }),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;

  if (sameOrigin && isDevRequest(url)) return; // Vite dev server / HMR
  if (!sameOrigin && !FONT_HOSTS.includes(url.hostname)) return; // APIs and other origins

  if (request.mode === "navigate") {
    event.respondWith(networkFirstNavigation(request));
    return;
  }
  event.respondWith(staleWhileRevalidate(event));
});
