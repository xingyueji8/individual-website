/*
 * 星月集 Service Worker
 * ------------------------------------------------------------------
 * 只为“可安装应用”和弱网下的静态外壳提供支持。API、用户媒体、原片和文件
 * 下载全部绕过缓存，防止账号内容或受限资源残留在浏览器公共缓存中。
 */
const CACHE_PREFIX = "xyj-static-shell-";
// 修改此名称会让已安装的桌面/PWA 版本立即替换旧的离线首页外壳。
const STATIC_CACHE = `${CACHE_PREFIX}album-live-20261229`;
const APP_SHELL = [
  "/",
  "/theme.css",
  "/vnext.css",
  "/material.css",
  "/organize.css",
  "/portfolio-organize.js",
  "/personal-space.css",
  "/personal-space.js",
  "/article-pdf.js",
  "/article-pdf.css",
  "/theme.js",
  "/entry-auth.js",
  "/mobile.css",
  "/media-performance.css",
  "/download-app.js",
  "/download-app.css",
  "/hdr-viewer.js",
  "/hdr-viewer.css",
  "/video-playback.js",
  "/liquid-glass.js",
  "/experience.js",
  "/community.js",
  "/site-agent.css",
  "/site-agent.js",
  "/assets/agent-companion-sprites-v3.png",
  "/pwa.js",
  "/manifest.webmanifest",
  "/assets/avatar-glass-192.png",
  "/assets/avatar-glass.png",
];
const CACHEABLE_PATHS = new Set(APP_SHELL.map((path) => new URL(path, self.location.origin).pathname));
const PRIVATE_PATH_PREFIXES = ["/api/", "/media/", "/files/"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith(CACHE_PREFIX) && key !== STATIC_CACHE)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.searchParams.has("xyjPlay") && handleVideo(event, url)) return;
  if (PRIVATE_PATH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) return;
  if (!CACHEABLE_PATHS.has(url.pathname)) return;

  /*
   * 网络优先保证网站更新后立即取得新 HTML/CSS/JS；断网时才回退到缓存。
   * 因为 /api、/media、/files 已在上方排除，这里不会缓存用户数据或私密资源。
   */
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response.ok && response.type === "basic") {
        const cache = await caches.open(STATIC_CACHE);
        await cache.put(request, response.clone());
      }
      return response;
    } catch {
      const cached = await caches.match(request, { ignoreSearch: true });
      if (cached) return cached;
      if (request.mode === "navigate") {
        return (await caches.match("/")) || new Response("星月集暂时无法连接网络。", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
      return Response.error();
    }
  })());
});

// Only a marked <video> request may open this path. Bytes live for one playback
// in one tab, never in Cache Storage or in the offline site shell.
const previews = new Map();
const MiB = 1024 * 1024;
function blockStart(offset) {
  if (offset < 128 * 1024) return 0;
  if (offset < MiB / 2) return 128 * 1024;
  if (offset < MiB * 2) return MiB / 2;
  return MiB * 2 + Math.floor((offset - MiB * 2) / (4 * MiB)) * 4 * MiB;
}
function nextBlock(start) {
  if (start === 0) return 128 * 1024;
  if (start === 128 * 1024) return MiB / 2;
  if (start === MiB / 2) return 2 * MiB;
  return start + 4 * MiB;
}

class VideoBuffer {
  constructor(url) {
    this.url = url;
    this.blocks = new Map();
    this.abort = new AbortController();
    this.ready = this.block(0);
    this.done = this.ready.then(async () => {
      // Small first read for fast start, then keep two ranges in flight.
      let cursor = nextBlock(0);
      const fill = async () => {
        while (cursor < this.size && !this.abort.signal.aborted) {
          const start = cursor;
          cursor = nextBlock(start);
          try {
            await this.block(start);
          } catch {
            // A missed range can be retried when the reader reaches it.
            if (this.abort.signal.aborted) return;
          }
        }
      };
      await Promise.all([fill(), fill()]);
    }).catch(() => { /* A foreground read can retry a missed block. */ });
  }
  stop() {
    clearTimeout(this.timer);
    this.abort.abort();
    this.blocks.clear();
  }
  block(start) {
    if (this.blocks.has(start)) return this.blocks.get(start);
    const task = this.read(start).catch(error => {
      this.blocks.delete(start);
      throw error;
    });
    this.blocks.set(start, task);
    return task;
  }
  async read(start) {
    const end = Math.min(nextBlock(start), this.size || Infinity) - 1;
    const headers = { Range: "bytes=" + start + "-" + end };
    if (this.tag) headers["If-Match"] = this.tag;
    for (let attempt = 0; ; attempt++) {
      const controller = new AbortController();
      const stop = () => controller.abort();
      if (this.abort.signal.aborted) throw new Error("closed");
      this.abort.signal.addEventListener("abort", stop, { once: true });
      const timeout = setTimeout(stop, 45000);
      let response;
      try {
        response = await fetch(this.url, { headers, signal: controller.signal,
          credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error" });
        if ([401, 403, 404, 412, 416, 423].includes(response.status)) this.stop();
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("Content-Range"));
        const tag = response.headers.get("ETag");
        const type = response.headers.get("Content-Type") || "";
        if (response.status !== 206 || !range || !tag || !type.startsWith("video/") ||
            +range[1] !== start || +range[2] !== Math.min(end, +range[3] - 1) ||
            (this.tag && (this.tag !== tag || this.size !== +range[3]))) {
          if (this.tag && response.status < 500) this.stop();
          stop();
          throw new Error("invalid video range");
        }
        const data = await response.blob();
        if (data.size !== +range[2] + 1 - start) throw new Error("short video range");
        if (!this.tag) {
          this.size = +range[3];
          this.tag = tag;
          this.type = type;
        }
        return data;
      } catch (error) {
        if (this.abort.signal.aborted || attempt >= 2 || (response && response.status < 500 && response.status !== 206)) throw error;
      } finally {
        clearTimeout(timeout);
        this.abort.signal.removeEventListener("abort", stop);
      }
    }
  }
  async respond(request) {
    try { await this.ready; } catch {
      if (request.signal.aborted) return Response.error();
      return fetch(request);
    }
    const raw = request.headers.get("Range");
    const match = raw && /^bytes=(\d*)-(\d*)$/i.exec(raw);
    if (raw && (!match || !(match[1] || match[2]))) return fetch(request);
    const size = this.size;
    let position = !match ? 0 : match[1] ? +match[1] : Math.max(0, size - Number(match[2]));
    const end = match && match[1] && match[2] ? Math.min(size, +match[2] + 1) : size;
    if (position >= end) return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
    const headers = new Headers({ "Content-Type": this.type, "Content-Length": String(end - position),
      "Cache-Control": "private, no-store", "Accept-Ranges": "bytes", ETag: this.tag });
    if (match) headers.set("Content-Range", "bytes " + position + "-" + (end - 1) + "/" + size);
    const stream = new ReadableStream({
      pull: async output => {
        const start = blockStart(position);
        const data = await this.block(start);
        const until = Math.min(end, start + data.size, position + 256 * 1024);
        output.enqueue(new Uint8Array(await data.slice(position - start, until - start).arrayBuffer()));
        position = until;
        if (position === end) output.close();
      },
    });
    return new Response(stream, { status: match ? 206 : 200, headers });
  }
}

function keepPreview(client, entry) {
  clearTimeout(entry.buffer.timer);
  entry.buffer.timer = setTimeout(() => {
    entry.buffer.stop();
    previews.delete(client);
  }, 120000);
}
self.addEventListener("message", event => {
  const entry = previews.get(event.source?.id);
  if (!entry || event.data?.id !== entry.id) return;
  if (event.data.type === "video-release") {
    entry.buffer.stop();
    previews.delete(event.source.id);
  } else if (event.data.type === "video-active") keepPreview(event.source.id, entry);
});

function handleVideo(event, url) {
  const id = url.searchParams.get("xyjPlay");
  if (!event.clientId || event.request.destination !== "video" || !/^[a-f0-9]{32}$/.test(id || "") ||
      !/^\/(?:files|api\/shares\/[a-f0-9]{64}\/asset)\/[\w-]{1,80}$/.test(url.pathname) ||
      ["download", "poster", "hdr"].some(key => url.searchParams.has(key))) return false;
  url.searchParams.delete("xyjPlay");
  let entry = previews.get(event.clientId);
  if (!entry || entry.id !== id || entry.buffer.url !== url.href) {
    entry?.buffer.stop();
    entry = { id, buffer: new VideoBuffer(url.href) };
    previews.set(event.clientId, entry);
  }
  keepPreview(event.clientId, entry);
  event.waitUntil(entry.buffer.done);
  event.respondWith(entry.buffer.respond(event.request));
  return true;
}
