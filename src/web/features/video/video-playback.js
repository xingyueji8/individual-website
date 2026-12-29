/* Playback policy depends on the device, not only on network buffering. */
(() => {
  function constrainedDevice() {
    return /Android|iPhone|iPad|iPod|HarmonyOS/i.test(navigator.userAgent || "")
      || (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches)
      || Number(navigator.deviceMemory || 8) <= 4;
  }
  function qualityLimit() {
    if (navigator.connection?.saveData || /(^|-)2g|3g/.test(navigator.connection?.effectiveType || "")) return 480;
    return constrainedDevice() ? 720 : 1080;
  }
  function videoVariants(variants = []) {
    return variants.filter(item => (!item.status || item.status === "ready") && /^(360|480|720|1080)p$/.test(item.label))
      .sort((a, b) => parseInt(a.label) - parseInt(b.label));
  }
  function preferredVariant(variants) {
    const available = videoVariants(variants);
    return available.filter(item => parseInt(item.label) <= qualityLimit()).slice(-1)[0] || available[0] || null;
  }
  function hlsConfig() {
    const constrained = constrainedDevice();
    return { enableWorker: true, startLevel: -1, capLevelToPlayerSize: true,
      capLevelOnFPSDrop: true, maxDevicePixelRatio: constrained ? 1 : 2,
      maxBufferLength: constrained ? 45 : 90, maxMaxBufferLength: constrained ? 90 : 180,
      backBufferLength: constrained ? 10 : 30, maxBufferSize: (constrained ? 20 : 60) * 1000 * 1000 };
  }
  // Keep the decoder's live window bounded. Completed VOD segments outside
  // that window are Blobs and are handed to hls.js only when it needs them.
  function createHlsPlayer(Hls) {
    const config = hlsConfig();
    const Base = Hls.DefaultConfig?.loader;
    if (!Base || typeof fetch !== "function") return new Hls(config);
    const tracks = new Map();
    const eligible = frag => frag && (frag.type === "main" || frag.type === "audio") &&
      Number.isInteger(frag.sn) && !frag.byteRange?.length && !frag.gap && /^https:/.test(frag.url);
    const reset = track => {
      track.controller.abort();
      track.parts.clear();
    };
    config.fLoader = class extends Base {
      abort() {
        if (this.context && !this.loader) this.stats.aborted = true;
        super.abort();
      }
      load(context, options, callbacks) {
        const frag = context.frag;
        const part = eligible(frag) && !context.part && tracks.get(frag.type)?.parts.get(context.url);
        if (!part) return super.load(context, options, callbacks);
        this.context = context;
        this.callbacks = callbacks;
        const start = performance.now();
        part.then(blob => blob.arrayBuffer()).then(data => {
          if (this.stats.aborted || this.context !== context) return;
          this.stats.loaded = this.stats.total = data.byteLength;
          this.stats.loading = { start, first: start, end: performance.now() };
          callbacks.onSuccess({ url: context.url, data, code: 200 }, this.stats, context, null);
        }, () => {
          if (this.stats.aborted || this.context !== context) return;
          this.context = null;
          super.load(context, options, callbacks);
        });
      }
    };
    const player = new Hls(config);
    async function warm(track, fragments) {
      for (const next of fragments) {
        if (track.controller.signal.aborted) break;
        if (!eligible(next) || next.sn <= track.played || track.parts.has(next.url)) continue;
        const controller = new AbortController();
        const abort = () => controller.abort();
        track.controller.signal.addEventListener("abort", abort, { once: true });
        const timeout = setTimeout(abort, 15000);
        const request = fetch(next.url, { signal: controller.signal, priority: "low" }).then(response => {
          if (response.status !== 200) throw Error("segment unavailable");
          return response.blob();
        });
        track.parts.set(next.url, request);
        try { await request; } catch {
          track.parts.delete(next.url);
          break;
        } finally {
          clearTimeout(timeout);
          track.controller.signal.removeEventListener("abort", abort);
        }
      }
    }
    player.on(Hls.Events.FRAG_BUFFERED, (_, { frag }) => {
      if (!eligible(frag)) return;
      const details = (frag.type === "audio" ? player.audioTracks : player.levels)?.[frag.level]?.details;
      let track = tracks.get(frag.type);
      if (track && track.details !== details) {
        reset(track);
        tracks.delete(frag.type);
        track = null;
      }
      if (!details || details.live) return;
      if (track) {
        track.played = frag.sn;
        track.parts.delete(frag.url);
        return;
      }
      if (frag.end - (player.media?.currentTime || 0) < 12) return;
      track = { details, played: frag.sn, parts: new Map(), controller: new AbortController() };
      tracks.set(frag.type, track);
      warm(track, details.fragments);
    });
    player.on(Hls.Events.DESTROYING, () => {
      tracks.forEach(reset);
      tracks.clear();
    });
    return player;
  }
  function capHlsLevels(player) {
    const cap = qualityLimit();
    const levels = player.levels || [];
    let selected = -1, height = -1;
    levels.forEach((level, index) => { if (Number(level.height) > height && level.height <= cap) { selected = index; height = Number(level.height); } });
    if (selected < 0 && levels.length) selected = levels.reduce((best, level, index) => Number(level.height) < Number(levels[best].height) ? index : best, 0);
    player.autoLevelCapping = selected;
  }
  function disposeMedia(media) {
    managed.get(media)?.dispose();
    try { media.pause(); } catch { /* Uninitialized or removed media. */ }
    media.removeAttribute("src");
    media.querySelectorAll?.("source").forEach(source => source.removeAttribute("src"));
    try { media.load(); } catch { /* Some embedded preview environments do not implement load. */ }
  }
  function watchPlaybackHealth(video, onProblem) {
    let timer = null, previous = null, lastTime = Number(video.currentTime) || 0, advancedAt = Date.now(), waitingAt = 0, finished = false;
    const reset = () => { previous = null; waitingAt = 0; lastTime = Number(video.currentTime) || 0; advancedAt = Date.now(); };
    const stop = () => { if (timer !== null) clearInterval(timer); timer = null; reset(); };
    const report = reason => { if (finished) return; finished = true; stop(); Promise.resolve(onProblem({ reason })).catch(() => {}); };
    const sample = () => {
      if (document.hidden || video.paused || video.seeking || video.ended || video.playbackRate === 0) { reset(); return; }
      const now = Date.now(), position = Number(video.currentTime) || 0;
      if (position > lastTime + .1 || position < lastTime - .1) { lastTime = position; advancedAt = now; }
      if ((waitingAt || video.readyState < 3) && now - advancedAt >= 8000) { report("buffering"); return; }
      if (video.readyState >= 3 && now - advancedAt >= 10000) { report("decoding"); return; }
      if (video.readyState < 3) { previous = null; return; }
      const quality = video.getVideoPlaybackQuality?.();
      if (!quality) return;
      const next = { total: quality.totalVideoFrames, dropped: quality.droppedVideoFrames };
      if (previous) {
        const frames = next.total - previous.total;
        if (frames >= 30 && (next.dropped - previous.dropped) / frames > .15) {
          report("decoding"); return;
        }
      }
      previous = next;
    };
    const start = () => { if (!finished && timer === null) { reset(); timer = setInterval(sample, 1500); } };
    const playing = () => { reset(); start(); };
    const waiting = () => { start(); if (!waitingAt) waitingAt = Date.now(); };
    video.addEventListener("play", start); video.addEventListener("playing", playing); video.addEventListener("pause", stop);
    video.addEventListener("waiting", waiting); video.addEventListener("stalled", waiting);
    video.addEventListener("ended", stop); video.addEventListener("seeking", reset); video.addEventListener("seeked", reset);
    // Re-arming after an HLS downgrade must also monitor an already-playing video.
    if (!video.paused && video.readyState >= 2) start();
    return () => {
      finished = true; stop(); video.removeEventListener("play", start); video.removeEventListener("playing", playing); video.removeEventListener("pause", stop);
      video.removeEventListener("waiting", waiting); video.removeEventListener("stalled", waiting);
      video.removeEventListener("ended", stop); video.removeEventListener("seeking", reset); video.removeEventListener("seeked", reset);
    };
  }
  function watchFrameDrops(video, onDrop) { return watchPlaybackHealth(video, onDrop); }
  const managed = new Map();
  let playEpoch = 0;
  function updateVideoRendering() {
    const active = [...managed.keys()].some(video => !video.paused && !video.ended);
    document.body?.classList.toggle("video-preview-active", active);
  }
  // WebView saves validated video ranges in its account-scoped preview cache.
  // Wait for the player to have a head start. A local 206 may end early at
  // the last stored byte, so advance by Content-Range, not by the request size.
  function fillAndroidPreview(video, url) {
    let offset = 0, size = Infinity, running = false, closed = false, retries = 0;
    let timer, request;
    const capacity = fetch("/__android_cache").then(response => response.json())
      .then(cache => Number(cache.limit) || Infinity).catch(() => Infinity);
    function schedule(delay = 0) {
      if (running || closed || offset >= size) return;
      clearTimeout(timer);
      timer = setTimeout(fill, delay);
    }
    async function fill() {
      if (closed || running || offset >= size) return;
      running = true;
      request = new AbortController();
      const timeout = setTimeout(() => request.abort(), 45000);
      try {
        const end = Math.min(size, offset + 4 * 1024 * 1024) - 1;
        const response = await fetch(url, { signal: request.signal, cache: "no-store",
          headers: { Range: "bytes=" + offset + "-" + end } });
        const part = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("Content-Range"));
        if (response.status !== 206 || !part || +part[1] !== offset || +part[2] > end ||
            +part[2] < offset || +part[3] <= +part[2] || (size !== Infinity && size !== +part[3]) ||
            !response.headers.get("Content-Type")?.startsWith("video/")) {
          request.abort();
          if (response.status >= 500) throw Error("temporary");
          closed = true;
          return;
        }
        size = +part[3];
        // PreviewCache reserves 8 KiB per entry and rejects oversized files.
        // Avoid a second transfer that could never be reused by the player.
        if (closed || size + 8192 > await capacity) {
          closed = true;
          request.abort();
          return;
        }
        const reader = response.body.getReader();
        let count = 0;
        while (!closed) {
          const chunk = await reader.read();
          if (chunk.done) break;
          count += chunk.value.byteLength;
        }
        if (count !== +part[2] + 1 - offset) throw Error("incomplete");
        offset += count;
        retries = 0;
      } catch {
        if (closed || ++retries > 2) {
          closed = true;
          return;
        }
      } finally {
        clearTimeout(timeout);
        running = false;
      }
      schedule(retries * 1200);
    }
    function progress() {
      const ranges = video.buffered;
      if (ranges?.length && ranges.end(ranges.length - 1) - video.currentTime > 8) schedule();
    }
    const suspended = () => schedule(100);
    video.addEventListener("suspend", suspended);
    video.addEventListener("progress", progress);
    schedule(3500);
    return () => {
      closed = true;
      request?.abort();
      clearTimeout(timer);
      video.removeEventListener("suspend", suspended);
      video.removeEventListener("progress", progress);
    };
  }

  function videoTransport(video, source, eager) {
    const direct = { url: source.url, start() {}, close() {} };
    if (source.hls || typeof location === "undefined") return direct;
    const url = new URL(source.url, location.href);
    if (url.origin !== location.origin || url.searchParams.has("download")) return direct;
    if (document.documentElement?.hasAttribute("data-android-app")) {
      if (url.searchParams.get("xyjPreview") !== "1" || !url.pathname.startsWith("/files/")) return direct;
      let stop;
      direct.start = () => { if (!stop) stop = fillAndroidPreview(video, url.href); };
      direct.close = () => { stop?.(); stop = null; };
      if (eager) direct.start();
      return direct;
    }
    if (!navigator.serviceWorker || !globalThis.isSecureContext ||
        !/^\/(?:files|api\/shares\/[a-f0-9]{64}\/asset)\/[\w-]{1,80}$/.test(url.pathname)) return direct;
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
    url.searchParams.set("xyjPlay", id);
    const ping = type => navigator.serviceWorker.controller?.postMessage({ type, id });
    let timer;
    direct.url = url.href;
    direct.start = () => {
      if (!timer) timer = setInterval(() => ping("video-active"), 30000);
    };
    direct.close = () => {
      clearInterval(timer);
      timer = null;
      ping("video-release");
    };
    if (eager) direct.start();
    return direct;
  }

  function attachPlayer(video, { originalUrl, variants = [], streamUrl = "", preload = "none", setSource, lowerStream, onStatus = () => {}, onSourceChange = () => {} } = {}) {
    managed.get(video)?.dispose();
    const versions = videoVariants(variants).filter(item => item.url);
    const original = { url: originalUrl, label: "原始文件", height: Infinity, hls: false };
    const prepared = versions.map(item => ({ ...item, height: parseInt(item.label), hls: false }));
    const best = prepared.find(item => item.url === preferredVariant(versions)?.url) || (originalUrl ? original : prepared[0]);
    const standardSource = streamUrl ? { url: streamUrl, label: "自动画质", height: Infinity, hls: true } : best;
    let automaticSource = standardSource;
    let current = null, automatic = true, disposed = false, generation = 0, stopHealth = null, restore = null, pendingPosition = null, switching = false, wantsPlayback = false, intentEpoch = 0, sourceNotice = "";
    const failed = new Set(), unsupported = new Set();
    let transport;
    const releaseBuffer = () => transport?.close();
    video.preload = preload; video.playsInline = true;
    video.classList?.add("video-playback-managed");
    const notify = () => { if (current) { onSourceChange({ ...current, automatic }); if (sourceNotice) onStatus(sourceNotice); } };
    const resetFailures = () => { failed.clear(); for (const url of unsupported) failed.add(url); };
    const arm = () => { stopHealth?.(); stopHealth = watchPlaybackHealth(video, issue => downgrade(issue.reason)); };
    const picture = () => {
      if (disposed || !current) return;
      const width = Number(video.videoWidth), height = Number(video.videoHeight);
      if (width > 0 && height > 0) {
        video.style?.setProperty("--video-aspect-ratio", `${width} / ${height}`);
      } else if (!switching && !current.hls && video.readyState >= 2 && width === 0 && height === 0 && !unsupported.has(current.url)) {
        // Some browsers play only the AAC track of an unsupported HEVC file,
        // reporting canplay and no MediaError despite having no video picture.
        unsupported.add(current.url);
        downgrade("unsupported-video").catch(() => {});
      }
    };
    const load = setSource || ((source, options) => { if (options.hls) throw new Error("此处暂不支持自动流"); video.src = source; video.load(); });
    async function change(next, { auto = automatic } = {}) {
      if (disposed || !next?.url) return;
      automatic = auto;
      if (current?.url === next.url && current.hls === next.hls) { notify(); arm(); return; }
      // load() immediately resets currentTime. Another selection must retain
      // the saved position until the replacement's metadata has restored it.
      const sequence = ++generation, position = pendingPosition ?? (Number(video.currentTime) || 0), resume = wantsPlayback || !video.paused, restoreIntent = intentEpoch;
      pendingPosition = position;
      stopHealth?.(); stopHealth = null;
      if (restore) video.removeEventListener("loadedmetadata", restore);
      restore = () => {
        if (disposed || sequence !== generation) return;
        restore = null; pendingPosition = null;
        if (position > 0 && Number.isFinite(video.duration) && video.duration > 0) video.currentTime = Math.min(position, Math.max(0, video.duration - .05));
        if (resume && restoreIntent === intentEpoch && restoreIntent === playEpoch) { wantsPlayback = true; Promise.resolve(video.play()).catch(() => onStatus("请点击播放继续观看。")); }
      };
      video.addEventListener("loadedmetadata", restore, { once: true });
      current = next; switching = true; notify();
      releaseBuffer();
      try {
        const eager = preload === "auto" || wantsPlayback || sequence > 1;
        if (eager) video.preload = "auto";
        transport = videoTransport(video, next, eager);
        await load(transport.url, { hls: next.hls });
      }
      catch { if (!disposed && sequence === generation) { failed.add(next.url); await downgrade("source-error"); } }
      finally { if (!disposed && sequence === generation) { switching = false; arm(); picture(); updateVideoRendering(); } }
    }
    async function downgrade(reason) {
      if (disposed || !current) return;
      if (reason !== "source-error" && current.hls && lowerStream?.()) {
        onStatus("已降低自动画质，优先保证流畅播放。"); arm(); return;
      }
      const sourceFailed = reason === "source-error" || reason === "unsupported-video";
      if (sourceFailed) failed.add(current.url);
      const lower = current.hls ? (prepared.length ? best : null) : prepared.filter(item => item.height < current.height && !failed.has(item.url)).slice(-1)[0];
      // A device can report HDR while lacking a decoder for this camera codec.
      if (current === original && automaticSource === original && standardSource !== original) {
        automaticSource = standardSource;
        if (!failed.has(standardSource.url)) return change(standardSource, { auto: true });
      }
      const candidate = lower && !failed.has(lower.url) ? lower : sourceFailed ? [...prepared].reverse().find(item => !failed.has(item.url)) || (originalUrl && !failed.has(originalUrl) ? original : null) : null;
      if (!candidate || candidate.url === current.url) {
        if (reason === "unsupported-video") {
          sourceNotice = "当前浏览器无法解码此视频的画面，暂无兼容清晰度可切换。"; onStatus(sourceNotice); return;
        }
        onStatus(reason === "source-error" ? "当前视频版本无法播放，请尝试其他清晰度或联系站长。" : "当前视频没有更低清晰度的预览版本，无法继续降低画质。"); return;
      }
      if (reason === "unsupported-video") sourceNotice = `当前浏览器无法解码${current.label}的视频画面，已切换为 ${candidate.label}。`;
      onStatus(`${reason === "buffering" ? "检测到持续缓冲" : reason === "decoding" ? "检测到播放掉帧" : "当前视频版本播放失败"}，正在切换为 ${candidate.label}。`);
      await change(candidate, { auto: true });
    }
    const play = () => {
      wantsPlayback = true;
      intentEpoch = ++playEpoch;
      video.preload = "auto";
      for (const [other, player] of managed) {
        if (other === video) continue;
        player.releaseBuffer();
        if (!other.paused) { other.pause(); other.preload = "metadata"; }
      }
      transport?.start();
      updateVideoRendering();
    };
    const pause = () => { if (!switching) wantsPlayback = false; updateVideoRendering(); };
    const error = () => { if (!switching) downgrade("source-error").catch(() => {}); };
    const controller = {
      releaseBuffer,
      select(url, options = {}) {
        if (unsupported.has(url)) {
          sourceNotice = `当前浏览器无法解码所选文件的视频画面，${current && current.url !== url ? `当前保留 ${current.label}。` : "请使用兼容的视频版本。"}`;
          notify(); return Promise.resolve();
        }
        sourceNotice = ""; resetFailures();
        return change(prepared.find(item => item.url === url) || { url, label: options.label || (options.hls ? "自动画质" : "原始文件"), height: Infinity, hls: Boolean(options.hls) }, { auto: false });
      },
      auto() { sourceNotice = ""; resetFailures(); return change(automaticSource, { auto: true }); },
      get current() { return current; },
      dispose() {
        if (disposed) return; disposed = true; generation += 1; stopHealth?.();
        releaseBuffer();
        if (restore) video.removeEventListener("loadedmetadata", restore);
        video.removeEventListener("play", play); video.removeEventListener("pause", pause); video.removeEventListener("ended", pause);
        video.removeEventListener("error", error); video.removeEventListener("xyj-video-source-error", error);
        for (const event of ["loadedmetadata", "loadeddata", "canplay"]) video.removeEventListener(event, picture);
        managed.delete(video); updateVideoRendering();
      },
    };
    managed.set(video, controller);
    video.addEventListener("play", play); video.addEventListener("pause", pause); video.addEventListener("ended", pause);
    video.addEventListener("error", error); video.addEventListener("xyj-video-source-error", error);
    for (const event of ["loadedmetadata", "loadeddata", "canplay"]) video.addEventListener(event, picture);
    const probe = originalUrl && standardSource !== original && globalThis.XYJHDR?.video(originalUrl);
    controller.ready = probe ? probe.then(info => {
      if (disposed || generation !== 0) return;
      if (info?.format) automaticSource = original;
      return change(automaticSource, { auto: true });
    }) : change(automaticSource, { auto: true });
    return controller;
  }
  function previewControls(video, { originalUrl, variants = [], preload = "none" } = {}) {
    const controls = document.createElement("div"); controls.className = "video-quality-controls";
    const label = document.createElement("label"), select = document.createElement("select"); select.setAttribute("aria-label", "视频播放画质");
    const name = document.createElement("span"); name.textContent = "播放画质"; label.append(name, select);
    for (const source of [{ url: "", label: "自动流畅" }, ...videoVariants(variants), { url: originalUrl, label: "原始文件" }]) {
      const option = document.createElement("option"); option.value = source.url; option.textContent = source.label; select.append(option);
    }
    const status = document.createElement("p"); status.className = "video-playback-status"; status.setAttribute("role", "status");
    controls.append(label, status); label.hidden = !videoVariants(variants).length;
    const controller = attachPlayer(video, { originalUrl, variants, preload,
      onStatus(message) { status.textContent = message; },
      onSourceChange(source) { select.value = source.automatic ? "" : source.url; status.textContent = source.label === "原始文件" && !videoVariants(variants).length ? "当前只有原始文件，暂无较低清晰度预览版本。" : `当前画质：${source.label}${source.automatic ? "（流畅优先）" : ""}`; },
    });
    select.addEventListener("change", () => { if (select.value) controller.select(select.value); else controller.auto(); });
    return controls;
  }
  globalThis.addEventListener?.("pagehide", () => {
    for (const player of managed.values()) player.releaseBuffer();
  });
  globalThis.XYJVideo = { constrainedDevice, preferredVariant, videoVariants, hlsConfig, createHlsPlayer, capHlsLevels, disposeMedia, watchFrameDrops, watchPlaybackHealth, attachPlayer, previewControls };
})();
