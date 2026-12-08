/*
 * The smallest service worker that does its three jobs and nothing else.
 *
 * Job one is installability: Chrome will not fire `beforeinstallprompt`
 * without a registered worker that has a fetch handler. Job two is an honest
 * offline navigation. Job three is sealed media, see the section below.
 *
 * What it deliberately does NOT do is cache the app shell. An earlier version
 * precached `/` and served it for every offline navigation, which failed three
 * ways at once: none of the script chunks that document references were
 * cached, so it rendered a loading spinner and hung there forever; every
 * route in scope got that same document under the wrong URL; and because the
 * cache name was a literal no build step ever changed, the copy taken on a
 * user's first visit was pinned for the lifetime of the install.
 *
 * Precaching exactly one self-contained static page removes all three. It also
 * removes the need to version the cache from the build: `offline.html` refers
 * to nothing that changes between deploys, so a stale copy is still a correct
 * copy. Bump CACHE_NAME by hand if that page's contents ever change.
 */
const CACHE_NAME = "tmuxde-offline-v3";
const OFFLINE_URL = "/offline.html";

/*
 * Sealed media.
 *
 * Nodes send file bytes sealed in chunks. A video, an audio element or a PDF
 * frame cannot decrypt, so the page hands the file key to this worker and
 * points the element at `/_sealed/<fileId>/file.<ext>`. The worker answers
 * that path itself: it maps the plaintext range to whole sealed chunks,
 * fetches them from the hub's `/file` URL, opens them and answers 200 or
 * 206. Only the file ID in the path counts. The last part never holds the
 * real file name, so a request that skips the worker tells the hub nothing
 * more than the extension.
 *
 * Keys live in memory only. The page drops them when the viewer closes. A
 * restarted worker has none, so on a miss it asks its pages for the key. A
 * page that still shows the file answers. Otherwise the answer is 404 and the
 * page falls back to its own decrypt.
 *
 * The worker trusts its pages only so far. It takes messages from windows of
 * its own origin only. It fetches only `/file` on its own origin for the same
 * file ID. It serves images, audio, video and PDF with their type and the
 * rest as application/octet-stream, always with nosniff, and every answer but
 * a PDF under `Content-Security-Policy: sandbox`.
 *
 * Chunk format, see ui/src/protocol/PROTOCOL.md: chunk i is
 * nonce12 ‖ AES-256-GCM(key, nonce12, aad, plain) with at most 65536 plain
 * bytes, aad = "tmuxde v2 file" ‖ fileId ‖ u64(i) ‖ u8(last) ‖ u64(size).
 * This file is a classic script and imports nothing, so the math is written
 * out here. Tests load this file and compare it with fileChunk.ts.
 */
const SEALED_PREFIX = "/_sealed/";
const SEALED_VERSION = 1;
const PLAIN_CHUNK = 65536;
const CHUNK_OVERHEAD = 28;
const SEALED_STRIDE = PLAIN_CHUNK + CHUNK_OVERHEAD;
/** Chunks per upstream request, 1 MiB of plaintext. */
const CHUNKS_PER_FETCH = 16;
/** How long a page may take to answer a key request. */
const KEY_REQUEST_MS = 1500;
const AAD_LABEL = new TextEncoder().encode("tmuxde v2 file");
const FILE_ID_PATTERN = /^[0-9a-f]{32}$/;
/** Content types the worker serves as sent. Anything else is octet-stream. */
const MEDIA_TYPE_PATTERN = /^(?:image|audio|video)\/[a-z0-9][a-z0-9.+-]{0,126}$/;
const PDF_TYPE = "application/pdf";

/** fileId hex to { id, key, size, type, name, sealedUrl }. name is `file.<ext>`. */
const sealedFiles = new Map();

/** n = max(1, ceil(size / 65536)). */
function chunkCount(size) {
  return Math.max(1, Math.ceil(size / PLAIN_CHUNK));
}

/** Plaintext bytes in chunk index. */
function plainChunkLength(size, index) {
  return Math.min(PLAIN_CHUNK, size - index * PLAIN_CHUNK);
}

/**
 * The first range of a Range header, in plaintext bytes, end inclusive.
 * Null without a usable header, so the whole file goes out with 200.
 * "unsatisfiable" for a range past the end, which gets 416.
 */
function parsePlainRange(header, size) {
  if (!header) return null;
  const match = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*(?:,|$)/i.exec(header);
  if (!match || (match[1] === "" && match[2] === "")) return null;
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (start >= size || end < start) return "unsatisfiable";
  return { start, end };
}

/**
 * Whole sealed chunks that cover plaintext bytes start to end, inclusive.
 * sealedEnd is inclusive, as in a Range header. skip is the plaintext to
 * drop from the first chunk.
 */
function sealedSpan(size, start, end) {
  if (size === 0) {
    return { firstChunk: 0, lastChunk: 0, sealedStart: 0, sealedEnd: CHUNK_OVERHEAD - 1, skip: 0 };
  }
  const firstChunk = Math.floor(start / PLAIN_CHUNK);
  const lastChunk = Math.floor(end / PLAIN_CHUNK);
  return {
    firstChunk,
    lastChunk,
    sealedStart: firstChunk * SEALED_STRIDE,
    sealedEnd: lastChunk * SEALED_STRIDE + plainChunkLength(size, lastChunk) + CHUNK_OVERHEAD - 1,
    skip: start - firstChunk * PLAIN_CHUNK,
  };
}

function setU64(view, offset, value) {
  view.setUint32(offset, Math.floor(value / 0x100000000));
  view.setUint32(offset + 4, value >>> 0);
}

/** "tmuxde v2 file" ‖ fileId ‖ u64(index) ‖ u8(last) ‖ u64(size). */
function chunkAad(id, size, index) {
  const aad = new Uint8Array(AAD_LABEL.length + 16 + 17);
  const view = new DataView(aad.buffer);
  aad.set(AAD_LABEL, 0);
  aad.set(id, AAD_LABEL.length);
  let at = AAD_LABEL.length + 16;
  setU64(view, at, index);
  aad[at + 8] = index === chunkCount(size) - 1 ? 1 : 0;
  setU64(view, at + 9, size);
  return aad;
}

/** Opens one sealed chunk. Rejects on a wrong length or a bad tag. */
async function openChunk(key, id, size, index, sealed) {
  if (sealed.length !== plainChunkLength(size, index) + CHUNK_OVERHEAD) {
    throw new Error("sealed chunk has the wrong length");
  }
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: sealed.subarray(0, 12),
      additionalData: chunkAad(id, size, index),
      tagLength: 128,
    },
    key,
    sealed.subarray(12),
  );
  return new Uint8Array(plain);
}

function fromHex(text) {
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function fromBase64(text) {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * The hub's sealed file URL for fileId. Only `/file` on this worker's own
 * origin, and only for the same file ID, so a page cannot point the worker
 * at another host or another file.
 */
function validSealedUrl(value, fileId) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value, self.location.origin);
    return (
      url.origin === self.location.origin &&
      url.pathname === "/file" &&
      url.searchParams.get("id") === fileId
    );
  } catch {
    return false;
  }
}

/**
 * The content type a file is served with. Only images, audio, video and
 * PDF keep their type. SVG can carry script, so it does not. The rest is
 * served as application/octet-stream, so a page cannot make the worker
 * answer HTML on the app origin.
 */
function servedType(type) {
  const value = typeof type === "string" ? type.trim().toLowerCase() : "";
  if (value === PDF_TYPE) return value;
  if (MEDIA_TYPE_PATTERN.test(value) && value !== "image/svg+xml") return value;
  return "application/octet-stream";
}

/** Whether a message came from a window of this worker's own origin. */
function fromOwnPage(event) {
  if (typeof event.origin === "string" && event.origin !== "" && event.origin !== self.location.origin) {
    return false;
  }
  const source = event.source;
  if (!source || source.type !== "window" || typeof source.url !== "string") return false;
  try {
    return new URL(source.url).origin === self.location.origin;
  } catch {
    return false;
  }
}

/** Checks a file from a page and imports its key. Null when malformed. */
async function importSealedFile(data) {
  if (!data || typeof data !== "object") return null;
  const { fileId, key, size, type, name, sealedUrl } = data;
  if (typeof fileId !== "string" || !FILE_ID_PATTERN.test(fileId)) return null;
  if (!Number.isSafeInteger(size) || size < 0) return null;
  if (typeof type !== "string" || typeof name !== "string" || !validSealedUrl(sealedUrl, fileId)) {
    return null;
  }
  let raw;
  try {
    raw = typeof key === "string" ? fromBase64(key) : null;
  } catch {
    return null;
  }
  if (!raw || raw.length !== 32) return null;
  try {
    const cryptoKey = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
    return {
      fileId,
      id: fromHex(fileId),
      key: cryptoKey,
      size,
      type: servedType(type),
      name,
      sealedUrl,
    };
  } catch {
    return null;
  } finally {
    raw.fill(0);
  }
}

/**
 * Navigation preload would send a PDF frame's `/_sealed/` navigation to the
 * hub as well, file ID included. It stays off while any sealed file is
 * known. It is only a speed gain for the app's own navigations.
 */
async function setNavigationPreload(on) {
  const preload = self.registration && self.registration.navigationPreload;
  if (!preload) return;
  try {
    if (on) await preload.enable();
    else await preload.disable();
  } catch {
    // Not supported. Nothing to switch.
  }
}

async function putSealedFile(data) {
  const file = await importSealedFile(data);
  if (!file) return false;
  await setNavigationPreload(false);
  sealedFiles.set(file.fileId, file);
  return true;
}

async function dropSealedFile(fileId) {
  sealedFiles.delete(fileId);
  if (sealedFiles.size === 0) await setNavigationPreload(true);
}

function reply(port, message) {
  if (port) port.postMessage(message);
}

self.addEventListener("message", (event) => {
  // Only the app's own windows hand over keys and URLs.
  if (!fromOwnPage(event)) return;
  const data = event.data;
  if (!data || typeof data !== "object") return;
  const port = event.ports && event.ports[0];
  switch (data.type) {
    case "sealed:ping":
      reply(port, { type: "sealed:pong", version: SEALED_VERSION });
      break;
    case "sealed:put":
      event.waitUntil(
        putSealedFile(data.file).then((ok) => reply(port, { type: "sealed:put", ok })),
      );
      break;
    case "sealed:renew": {
      const file = sealedFiles.get(data.fileId);
      const ok = !!file && validSealedUrl(data.sealedUrl, file.fileId);
      if (ok) file.sealedUrl = data.sealedUrl;
      reply(port, { type: "sealed:renew", ok });
      break;
    }
    case "sealed:drop":
      event.waitUntil(
        dropSealedFile(data.fileId).then(() => reply(port, { type: "sealed:drop", ok: true })),
      );
      break;
  }
});

/** Asks one page for a file it shows. Null on no answer in time. */
function askClient(client, fileId) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(null);
    }, KEY_REQUEST_MS);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(event.data && event.data.type === "sealed:key" ? event.data.file : null);
    };
    try {
      client.postMessage({ type: "sealed:key-request", fileId }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

/**
 * A restarted worker lost its keys. The page that asked, or else any open
 * page, may still have the file. The first good answer is kept.
 */
async function recoverSealedFile(event, fileId) {
  let clients = [];
  const own = event.clientId && (await self.clients.get(event.clientId));
  if (own) clients = [own];
  else clients = await self.clients.matchAll({ type: "window" });
  const answers = await Promise.all(clients.map((client) => askClient(client, fileId)));
  for (const answer of answers) {
    if (answer && answer.fileId === fileId && (await putSealedFile(answer))) {
      return sealedFiles.get(fileId) || null;
    }
  }
  return null;
}

/**
 * Fetches sealed chunks first to last and opens them. Rejects on any
 * upstream failure, a short body or a chunk that does not open.
 */
async function fetchChunks(file, firstChunk, lastChunk, signal) {
  const start = firstChunk * SEALED_STRIDE;
  const end =
    lastChunk * SEALED_STRIDE + plainChunkLength(file.size, lastChunk) + CHUNK_OVERHEAD - 1;
  const response = await fetch(file.sealedUrl, {
    headers: { Range: `bytes=${start}-${end}` },
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal,
  });
  if (response.status !== 206 && !(response.status === 200 && start === 0)) {
    const error = new Error(`sealed fetch failed with ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const body = new Uint8Array(await response.arrayBuffer());
  if (body.length < end - start + 1) throw new Error("sealed body too short");
  const parts = [];
  for (let index = firstChunk; index <= lastChunk; index++) {
    const offset = (index - firstChunk) * SEALED_STRIDE;
    const length = plainChunkLength(file.size, index) + CHUNK_OVERHEAD;
    const sealed = body.subarray(offset, offset + length);
    parts.push(await openChunk(file.key, file.id, file.size, index, sealed));
  }
  return parts;
}

const SAFE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
};

/**
 * Headers for an answer of this content type. A sandboxed document runs no
 * script and has an opaque origin, so a file opened on its own cannot reach
 * the app. PDF goes without the sandbox: Chromium does not render a PDF in
 * a sandboxed document. Its type stays application/pdf, which only the
 * browser's PDF viewer shows.
 */
function sealedHeaders(type) {
  if (type === PDF_TYPE) return { ...SAFE_HEADERS };
  return { ...SAFE_HEADERS, "Content-Security-Policy": "sandbox" };
}

function sealedError(status) {
  return new Response(null, { status, headers: sealedHeaders("") });
}

/**
 * Plaintext of bytes start to end, inclusive, as a stream. The first batch
 * is fetched before the answer, so an upstream failure becomes a status.
 */
async function plainStream(file, start, end) {
  const span = sealedSpan(file.size, start, end);
  const controller = new AbortController();
  let next = span.firstChunk;
  let position = span.firstChunk * PLAIN_CHUNK;
  const batch = async () => {
    const last = Math.min(span.lastChunk, next + CHUNKS_PER_FETCH - 1);
    const parts = await fetchChunks(file, next, last, controller.signal);
    next = last + 1;
    const out = [];
    for (const part of parts) {
      const from = Math.max(0, start - position);
      const to = Math.min(part.length, end - position + 1);
      if (to > from) out.push(part.subarray(from, to));
      position += part.length;
    }
    return out;
  };
  const first = await batch();
  return new ReadableStream({
    start(stream) {
      for (const part of first) stream.enqueue(part);
      if (next > span.lastChunk) stream.close();
    },
    async pull(stream) {
      try {
        for (const part of await batch()) stream.enqueue(part);
        if (next > span.lastChunk) stream.close();
      } catch (error) {
        stream.error(error);
      }
    },
    cancel() {
      controller.abort();
    },
  });
}

async function serveSealed(event, url) {
  const fileId = url.pathname.slice(SEALED_PREFIX.length).split("/", 1)[0];
  if (!FILE_ID_PATTERN.test(fileId)) return sealedError(404);
  const file = sealedFiles.get(fileId) || (await recoverSealedFile(event, fileId));
  if (!file) return sealedError(404);
  const size = file.size;
  const range = parsePlainRange(event.request.headers.get("Range"), size);
  if (range === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: { ...sealedHeaders(""), "Content-Range": `bytes */${size}` },
    });
  }
  const type = servedType(file.type);
  const headers = {
    ...sealedHeaders(type),
    "Content-Type": type,
    "Accept-Ranges": "bytes",
  };
  if (size === 0) {
    return new Response(null, { status: 200, headers: { ...headers, "Content-Length": "0" } });
  }
  const start = range ? range.start : 0;
  const end = range ? range.end : size - 1;
  let body;
  try {
    body = await plainStream(file, start, end);
  } catch (error) {
    // A ticket that ran out or a file ID that died with its socket. The
    // page opens the file again when the element reports the error.
    return sealedError(error && error.status === 404 ? 404 : 502);
  }
  headers["Content-Length"] = String(end - start + 1);
  if (!range) return new Response(body, { status: 200, headers });
  headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  return new Response(body, { status: 206, headers });
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(CACHE_NAME);
        // `cache: "reload"` so a refreshed page is picked up even when the HTTP
        // cache still holds the old one. Guarded on `ok` and wrapped, because
        // `cache.add` rejects on any non-2xx and a rejected `waitUntil` FAILS
        // THE INSTALL. One flaky first load would otherwise leave the user
        // with no worker at all, and so no install prompt, until they cleared
        // the site.
        const response = await fetch(OFFLINE_URL, { cache: "reload" });
        if (response.ok) await cache.put(OFFLINE_URL, response);
      } catch {
        // Offline on first load. The worker still activates; the fetch handler
        // falls through to a synthesized response until the next install.
      }
    })(),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Without this every navigation waits for the worker to boot before its
      // network request even starts. That adds a round trip to every page load
      // in exchange for a fallback that is only reached when the network is down.
      if (self.registration.navigationPreload) {
        try {
          await self.registration.navigationPreload.enable();
        } catch {
          // Not supported (Safari). The fetch below still works.
        }
      }
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  // Sealed media first, navigations included: a PDF frame navigates.
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname.startsWith(SEALED_PREFIX)) {
    event.respondWith(
      event.request.method === "GET" ? serveSealed(event, url) : sealedError(405),
    );
    return;
  }

  // Navigations only. Everything else goes straight to the network untouched:
  // `/assets/*`, API calls and above all the `/_relay` WebSocket upgrade.
  if (event.request.mode !== "navigate") return;

  event.respondWith(
    (async () => {
      try {
        const preloaded = await event.preloadResponse;
        if (preloaded) return preloaded;
        return await fetch(event.request);
      } catch {
        const cached = await caches.match(OFFLINE_URL);
        if (cached) return cached;
        return new Response(
          "<!doctype html><meta charset=utf-8><title>TmuxDE | Offline</title><p>You're offline.",
          {
            status: 503,
            // Without an explicit type the browser sniffs, and may offer the
            // body as a download rather than rendering it.
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
              "Referrer-Policy": "no-referrer",
              "X-Content-Type-Options": "nosniff",
              "X-Frame-Options": "DENY",
              "Cache-Control": "no-store",
            },
          },
        );
      }
    })(),
  );
});
