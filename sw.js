const STATIC_CACHE = "mg-static-v2";
const AUDIO_CACHE = "mg-audio-v2";
const IMAGE_CACHE = "mg-images-v2";
const VIDEO_CACHE = "mg-video-v1";
const ACTIVE_CACHES = [STATIC_CACHE, AUDIO_CACHE, IMAGE_CACHE, VIDEO_CACHE];

const MAX_AUDIO_ENTRIES = 80;
const MAX_IMAGE_ENTRIES = 250;
const MAX_VIDEO_ENTRIES = 60;
const MAX_VIDEO_BYTES = 1_048_576;

const APP_SHELL_FILES = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./assets/index-qDW47c7B.js",
  "./assets/index-CT2v3eAe.css",
  "./assets/vendor-react-BgWCUZd2.js",
  "./assets/vendor-glass-C8DYdEH9.js",
  "./assets/game-data-1sAhhjgN.js",
  "./assets/vendor-motion-CxMcNVk0.js",
  "./assets/vendor-icons-CZUxMywj.js",
];

function isCacheable(response) {
  return Boolean(
    response &&
      response.ok &&
      response.status === 200 &&
      response.type !== "opaque" &&
      response.type !== "error"
  );
}

async function trimCache(cacheName, maxEntries) {
  if (!maxEntries || maxEntries <= 0) return;
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    const excess = keys.length - maxEntries;
    if (excess > 0) {
      await Promise.all(keys.slice(0, excess).map((key) => cache.delete(key)));
    }
  } catch (_) {
    // Ignore transient storage errors
  }
}

async function precacheAppShell() {
  const cache = await caches.open(STATIC_CACHE);
  await Promise.allSettled(
    APP_SHELL_FILES.map(async (relPath) => {
      const targetUrl = new URL(relPath, self.registration.scope).href;
      const req = new Request(targetUrl, { cache: "no-cache" });
      const res = await fetch(req);
      if (isCacheable(res)) {
        await cache.put(targetUrl, res);
      }
    })
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(precacheAppShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => !ACTIVE_CACHES.includes(key))
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});
async function networkFirstIndex(request, event) {
  const indexKey = new URL("./index.html", self.registration.scope).href;
  const rootKey = new URL("./", self.registration.scope).href;
  try {
    const response = await fetch(request);
    if (isCacheable(response)) {
      const copy = response.clone();
      event.waitUntil(
        caches
          .open(STATIC_CACHE)
          .then((cache) => cache.put(indexKey, copy))
          .catch(() => {})
      );
    }
    return response;
  } catch (err) {
    const cache = await caches.open(STATIC_CACHE);
    const cached =
      (await cache.match(indexKey)) ||
      (await cache.match(rootKey)) ||
      (await cache.match(request));
    if (cached) return cached;
    throw err;
  }
}

async function staleWhileRevalidate(request, cacheName, event) {
  const cache = await caches.open(cacheName);
  const cacheKey = new URL(request.url).href;
  const cached = (await cache.match(request)) || (await cache.match(cacheKey));

  const networkPromise = fetch(request, { cache: "no-cache" })
    .then(async (response) => {
      if (isCacheable(response)) {
        await cache.put(cacheKey, response.clone());
      }
      return response;
    })
    .catch((err) => {
      if (cached) return null;
      throw err;
    });

  if (cached) {
    event.waitUntil(networkPromise.catch(() => {}));
    return cached;
  }
  return networkPromise;
}

async function cacheFirst(request, cacheName, event, maxEntries) {
  const cache = await caches.open(cacheName);
  const cacheKey = new URL(request.url).href;
  const cached = (await cache.match(request)) || (await cache.match(cacheKey));
  if (cached) return cached;

  const response = await fetch(request);
  if (isCacheable(response)) {
    const copy = response.clone();
    event.waitUntil(
      cache
        .put(cacheKey, copy)
        .then(() => trimCache(cacheName, maxEntries))
        .catch(() => {})
    );
  }
  return response;
}
async function sliceRangeResponse(fullResponse, rangeHeader) {
  const buf = await fullResponse.arrayBuffer();
  const total = buf.byteLength;
  const rawType = fullResponse.headers.get("content-type");
  const contentType = rawType && rawType.startsWith("video/") ? rawType : "video/mp4";

  if (!rangeHeader) {
    return new Response(buf, {
      status: 200,
      statusText: "OK",
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(total),
        "Accept-Ranges": "bytes",
      },
    });
  }

  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match || (match[1] === "" && match[2] === "") || total === 0) {
    return new Response(null, {
      status: 416,
      statusText: "Range Not Satisfiable",
      headers: { "Content-Range": "bytes */" + total },
    });
  }

  let start;
  let end;
  if (match[1] === "") {
    const suffixLength = Number(match[2]);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return new Response(null, {
        status: 416,
        statusText: "Range Not Satisfiable",
        headers: { "Content-Range": "bytes */" + total },
      });
    }
    start = Math.max(0, total - suffixLength);
    end = total - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? total - 1 : Math.min(Number(match[2]), total - 1);
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || end >= total) {
    return new Response(null, {
      status: 416,
      statusText: "Range Not Satisfiable",
      headers: { "Content-Range": "bytes */" + total },
    });
  }

  return new Response(buf.slice(start, end + 1), {
    status: 206,
    statusText: "Partial Content",
    headers: {
      "Content-Type": contentType,
      "Content-Range": "bytes " + start + "-" + end + "/" + total,
      "Content-Length": String(end - start + 1),
      "Accept-Ranges": "bytes",
    },
  });
}

async function handleVideoRequest(request, url, event) {
  const rangeHeader = request.headers.get("range");
  const cacheKey = new Request(url.href, { method: "GET" });
  const cache = await caches.open(VIDEO_CACHE);

  const cached = (await cache.match(cacheKey)) || (await cache.match(url.href));
  if (cached) {
    const lruCopy = cached.clone();
    event.waitUntil(
      cache
        .delete(cacheKey)
        .then(() => cache.put(cacheKey, lruCopy))
        .catch(() => {})
    );
    return sliceRangeResponse(cached, rangeHeader);
  }

  try {
    const fullRes = await fetch(cacheKey);
    if (!isCacheable(fullRes)) {
      return fetch(request);
    }

    const clHeader = fullRes.headers.get("content-length");
    const declaredBytes = clHeader ? Number(clHeader) : NaN;
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_VIDEO_BYTES) {
      if (fullRes.body && typeof fullRes.body.cancel === "function") {
        fullRes.body.cancel().catch(() => {});
      }
      return rangeHeader ? fetch(request) : fullRes;
    }

    const buf = await fullRes.arrayBuffer();
    const rawType = fullRes.headers.get("content-type");
    const contentType = rawType && rawType.startsWith("video/") ? rawType : "video/mp4";
    const normalized = new Response(buf, {
      status: 200,
      statusText: "OK",
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(buf.byteLength),
        "Accept-Ranges": "bytes",
      },
    });

    if (buf.byteLength <= MAX_VIDEO_BYTES) {
      const storeCopy = normalized.clone();
      event.waitUntil(
        cache
          .put(cacheKey, storeCopy)
          .then(() => trimCache(VIDEO_CACHE, MAX_VIDEO_ENTRIES))
          .catch(() => {})
      );
      return sliceRangeResponse(normalized, rangeHeader);
    }

    return rangeHeader ? fetch(request) : normalized;
  } catch (_) {
    return fetch(request);
  }
}
self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const scopeUrl = new URL(self.registration.scope);
  const scopePath = scopeUrl.pathname.endsWith("/")
    ? scopeUrl.pathname
    : scopeUrl.pathname + "/";
  if (!url.pathname.startsWith(scopePath)) return;

  const relPath = url.pathname.slice(scopePath.length);
  if (relPath === "sw.js") return;

  if (/(?:^|\/)videos\//i.test(relPath) || /\.mp4$/i.test(relPath)) {
    event.respondWith(handleVideoRequest(request, url, event));
    return;
  }

  if (request.headers.has("range")) return;

  if (
    request.mode === "navigate" ||
    relPath === "" ||
    relPath === "index.html"
  ) {
    event.respondWith(networkFirstIndex(request, event));
    return;
  }

  if (
    (relPath.startsWith("assets/") && /\.(?:js|css)$/i.test(relPath)) ||
    relPath === "manifest.webmanifest" ||
    /\.(?:ico|svg|webmanifest)$/i.test(relPath)
  ) {
    event.respondWith(staleWhileRevalidate(request, STATIC_CACHE, event));
    return;
  }

  if (relPath.startsWith("audio/")) {
    event.respondWith(cacheFirst(request, AUDIO_CACHE, event, MAX_AUDIO_ENTRIES));
    return;
  }

  if (
    relPath.startsWith("photos/") ||
    relPath.startsWith("cg/") ||
    relPath === "og-image.png"
  ) {
    event.respondWith(cacheFirst(request, IMAGE_CACHE, event, MAX_IMAGE_ENTRIES));
  }
});
