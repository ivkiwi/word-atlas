/* Word Atlas offline cache: app shell network-first, everything else cache-first. */
const PREFIX = "atlas-";
const VERSION = `${PREFIX}ru-v3`;
const SHELL = `${VERSION}-shell`;
const MEDIA = `${VERSION}-media`;

function htmlURLs(html, base) {
  return new Set([...html.matchAll(/(?:src|href)=["']([^"']+)["']/g)].map((m) => new URL(m[1], base).href).filter((u) => u.startsWith(base)));
}

function cssURLs(css, url) {
  return [...css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]+))\s*\)/g)].map((m) => new URL(m[1] ?? m[2] ?? m[3], url).href).filter((u) => u.startsWith(self.registration.scope));
}

async function saveShell(request, response) {
  const body = response.clone();
  const cache = await caches.open(SHELL);
  await put(SHELL, request, response);
  const url = new URL(request.url || request);
  if (url.pathname.endsWith("/index.json")) {
    const index = await body.json().catch(() => null);
    if (typeof index?.rev !== "string" || !index.rev) return;
    const prefix = new URL("entries/", url).href;
    for (const key of await cache.keys())
      if (key.url.startsWith(prefix) && new URL(key.url).searchParams.get("v") !== index.rev) await cache.delete(key);
  } else {
    const base = self.registration.scope;
    const keep = htmlURLs(await body.text(), base);
    // Lazy route chunks and their CSS are referenced only from JS, so follow JS too.
    // Iterating the Set also visits the assets added inside the loop.
    for (const asset of keep) {
      const path = new URL(asset).pathname;
      const isCSS = path.endsWith(".css");
      if (!isCSS && !path.endsWith(".js")) continue;
      const hit = await caches.match(asset, { cacheName: SHELL });
      const res = hit || await fetch(asset, { cache: "no-cache" }).catch(() => null);
      // Keep old assets if we cannot establish the current build's dependencies.
      if (!res?.ok) return false;
      const text = await res.clone().text();
      const dependencies = isCSS ? cssURLs(text, asset) : [...text.matchAll(/assets\/[\w.-]+\.(?:js|css)/g)].map((m) => new URL(m[0], base).href);
      for (const dependency of dependencies) keep.add(dependency);
      if (!hit) await put(SHELL, asset, res);
    }
    const prefix = new URL("assets/", base).href;
    for (const key of await cache.keys())
      if (key.url.startsWith(prefix) && !keep.has(key.url)) await cache.delete(key);
  }
  return true;
}

async function precache() {
  const base = self.registration.scope;
  const page = await fetch(new URL("./", base), { cache: "no-cache" });
  if (!page.ok) throw new Error("Could not cache the app shell");
  const html = await page.clone().text();
  const urls = htmlURLs(html, base);
  urls.add(new URL("atlas/index.json", base).href);
  await Promise.all([...urls].map(async (url) => {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) throw new Error(`Could not cache ${url}`);
    if (new URL(url).pathname.endsWith(".css")) {
      const css = await res.clone().text();
      await Promise.all([...new Set(cssURLs(css, url))].map(async (font) => {
        const res = await fetch(font);
        if (!res.ok) throw new Error(`Could not cache ${font}`);
        await put(SHELL, font, res);
      }));
    }
    if (new URL(url).pathname.endsWith("/index.json")) await saveShell(url, res);
    else await put(SHELL, url, res);
  }));
  // A missing lazy chunk must fail the install, or offline pages would lack their code.
  if (!(await saveShell(base, page.clone()))) throw new Error("Could not cache the app's code");
  await put(SHELL, new URL("index.html", base), page);
}

self.addEventListener("install", (event) => event.waitUntil(precache().then(() => self.skipWaiting())));
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== SHELL && k !== MEDIA).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// No fixed media cap: offline packs need whole CEFR levels. When the browser runs out of quota,
// drop the oldest quarter of media (images and audio) and retry the write once.
async function put(name, request, response) {
  const cache = await caches.open(name);
  try {
    await cache.put(request, response.clone());
  } catch (error) {
    if (error?.name !== "QuotaExceededError") throw error;
    const media = await caches.open(MEDIA);
    const keys = await media.keys();
    await Promise.all(keys.slice(0, Math.ceil(keys.length / 4)).map((key) => media.delete(key)));
    await cache.put(request, response);
  }
}

async function partial(response, range) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return response;
  const bytes = await response.arrayBuffer();
  const size = bytes.byteLength;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.set("Accept-Ranges", "bytes");
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
    headers.set("Content-Range", `bytes */${size}`);
    headers.set("Content-Length", "0");
    return new Response(null, { status: 416, headers });
  }
  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  headers.set("Content-Length", String(end - start + 1));
  return new Response(bytes.slice(start, end + 1), { status: 206, headers });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  const isShell = req.mode === "navigate" || url.pathname.endsWith("/index.json");
  if (isShell) {
    event.respondWith(
      fetch(req, { cache: "no-cache" })
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            event.waitUntil(saveShell(req, copy));
          }
          return res;
        })
        .catch(async () => {
          const hit = await caches.match(req, { cacheName: SHELL });
          if (hit) return hit;
          if (req.mode === "navigate") return caches.match(self.registration.scope, { cacheName: SHELL });
          throw new Error("Offline data is not cached");
        }),
    );
    return;
  }
  const range = req.headers.get("range");
  const headers = new Headers(req.headers);
  headers.delete("range");
  headers.delete("if-range");
  const full = range ? new Request(req, { headers }) : req;
  const name = /\/atlas\/(img|thumb|audio)\//.test(url.pathname) ? MEDIA : SHELL;
  event.respondWith(
    caches.match(full, { cacheName: name }).then(async (hit) => {
      const res = hit || await fetch(full);
      if (!hit && res.status === 200 && res.type === "basic") {
        const copy = res.clone();
        event.waitUntil(put(name, full, copy));
      }
      return range && res.status === 200 ? partial(res, range) : res;
    }),
  );
});
