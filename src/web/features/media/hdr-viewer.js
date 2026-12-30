(() => {
  const high = kind => typeof matchMedia === "function" &&
    (matchMedia("(dynamic-range: high)").matches ||
     (kind === "video" && matchMedia("(video-dynamic-range: high)").matches));
  let active;

  function endpoint(source, kind) {
    if (!source) return;
    const url = new URL(source, location.href);
    const route = kind === "video"
      ? /^\/(?:files|api\/shares\/[a-f0-9]{64}\/asset)\/[\w-]+$/
      : /^\/(?:media|api\/shares\/[a-f0-9]{64}\/media)\/[\w-]+$/;
    if (url.origin !== location.origin || !route.test(url.pathname)) return;
    for (const key of ["mosaic", "poster", "variant", "background", "download"]) {
      if (url.searchParams.has(key)) return;
    }
    url.searchParams.delete("xyjPreview");
    url.searchParams.delete("xyjTitle");
    if (kind === "photo") url.searchParams.set("preview", "1");
    url.searchParams.set("hdr", "1");
    return url;
  }

  async function metadata(url, controller, timeout) {
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
      if (!response.ok || !response.headers.get("Content-Type")?.includes("application/json")) {
        await response.body?.cancel();
        return;
      }
      return await response.json();
    } catch { return; }
    finally { clearTimeout(timer); }
  }

  function video(source) {
    if (!high("video") || navigator.connection?.saveData || !navigator.onLine) return;
    const url = endpoint(source, "video");
    if (url) return metadata(url, new AbortController(), 1200);
  }

  function clear() {
    active?.abort();
    active = null;
  }

  function installLivePhoto(dialog, endpointUrl, prefix, mode, signal) {
    const stage = dialog.querySelector(".image-stage, .share-image-stage");
    if (!stage) return;
    const clip = new URL(endpointUrl);
    clip.searchParams.delete("hdr");
    clip.searchParams.set("motion", "1");
    const badge = document.createElement("span");
    badge.className = "hdr-mark live-photo-mark";
    badge.textContent = "Live Photo";
    const player = document.createElement("video");
    player.className = "live-photo-video";
    player.playsInline = true;
    player.preload = "none";
    player.hidden = true;
    const tools = document.createElement("div");
    tools.className = "live-photo-tools";
    tools.setAttribute("role", "group");
    tools.setAttribute("aria-label", "动态照片");
    const status = document.createElement("span");
    status.setAttribute("role", "status");
    for (const type of ["pointerdown", "pointermove", "pointerup", "touchstart", "touchend", "click", "dblclick"]) {
      tools.addEventListener(type, event => event.stopPropagation());
    }
    function control(label, fn) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.addEventListener("click", fn);
      tools.append(button);
      return button;
    }
    function sync() {
      play.disabled = !player.paused;
      pause.disabled = player.paused;
      loop.setAttribute("aria-pressed", String(player.loop));
    }
    async function start() {
      if (!player.getAttribute("src")) player.src = clip.href;
      status.textContent = "正在加载…";
      try {
        await player.play();
      } catch (error) {
        if (signal.aborted || error.name === "AbortError") return;
        player.hidden = true;
        status.textContent = "当前设备无法播放这段视频";
      }
      sync();
    }
    const play = control("播放", start);
    const pause = control("暂停", () => player.pause());
    const loop = control("循环播放", () => {
      player.loop = !player.loop;
      if (player.loop && player.paused) start();
      sync();
    });
    player.addEventListener("playing", () => {
      status.textContent = "";
      player.hidden = false;
      sync();
    });
    player.addEventListener("pause", sync);
    player.addEventListener("ended", () => {
      player.hidden = true;
      sync();
    });
    player.addEventListener("error", () => {
      if (signal.aborted) return;
      status.textContent = "视频暂时无法播放";
      player.hidden = true;
      sync();
    });
    tools.append(status);
    stage.append(player, tools, badge);
    const download = document.getElementById(prefix + "download");
    const label = download?.textContent;
    if (download && !download.hidden) download.textContent = mode === "embedded" ? "下载动态原片" : "下载原片和视频 ZIP";
    sync();
    function pauseHidden() { if (document.hidden) player.pause(); }
    document.addEventListener("visibilitychange", pauseHidden);
    signal.addEventListener("abort", () => {
      document.removeEventListener("visibilitychange", pauseHidden);
      player.pause();
      player.removeAttribute("src");
      player.load();
      tools.remove();
      badge.remove();
      player.remove();
      if (download) download.textContent = label;
    }, { once: true });
  }

  function highlightPhoto(dialog, signal) {
    dialog.classList.add("viewing-hdr");
    signal.addEventListener("abort", () => dialog.classList.remove("viewing-hdr"), { once: true });
    const root = document.documentElement;
    if (root.hasAttribute("data-harmony-app") && /XingYueJiHarmony\//.test(navigator.userAgent)) {
      // 鸿蒙窗口亮度与网页标题分离，避免翻页、站内导航改标题时丢失状态。
      function notify() {
        const visible = !signal.aborted && dialog.open && !document.hidden;
        window.prompt("xyj-harmony-hdr", visible ? "on" : "off");
      }
      document.addEventListener("visibilitychange", notify, { signal });
      signal.addEventListener("abort", notify, { once: true });
      notify();
      return;
    }
    if (!root.hasAttribute("data-android-app")) return;
    const previous = document.title;
    document.title = "星月集 · HDR";
    signal.addEventListener("abort", () => {
      if (document.title === "星月集 · HDR") document.title = previous;
    }, { once: true });
  }

  async function photo(source, shared = false) {
    clear();
    const url = endpoint(source, "photo");
    if (!url || !navigator.onLine) return;
    const prefix = shared ? "share-image-" : "image-";
    const dialog = document.getElementById(prefix + "dialog");
    if (!dialog) return;
    const request = active = new AbortController();
    const { signal } = request;
    dialog.addEventListener("close", () => { if (!dialog.open) request.abort(); }, { signal });
    const info = await metadata(url, request, 9000);
    if (!info || signal.aborted || !dialog.open) return;
    if (info.live) installLivePhoto(dialog, url, prefix, info.live, signal);
    if (!info.format) return;
    highlightPhoto(dialog, signal);

    const badge = document.createElement("span");
    badge.className = "hdr-mark";
    badge.textContent = "HDR";
    badge.setAttribute("role", "img");
    const label = "HDR 原片 · " + info.format;
    badge.title = label;
    badge.setAttribute("aria-label", label);
    const host = dialog.querySelector(shared ? ".share-image-toolbar" : ".image-stage");
    host.append(badge);
    const download = document.getElementById(prefix + "download");
    if (!info.live && download && !download.hidden) download.textContent = "下载 HDR 原片";
    let objectUrl, target, previous;
    signal.addEventListener("abort", () => {
      badge.remove();
      if (download) download.textContent = "下载原片";
      if (objectUrl) {
        if (target?.src === objectUrl) target.src = previous;
        URL.revokeObjectURL(objectUrl);
      }
    }, { once: true });

    // 仅在有原图权限时升级画质，解码失败继续显示预览。
    const native = document.documentElement.hasAttribute("data-harmony-app");
    if (!info.original || navigator.connection?.saveData) return;
    if (!high("photo") && !native) return;
    url.searchParams.delete("hdr");
    url.searchParams.delete("preview");
    try {
      const response = await fetch(url, { signal, cache: "no-store" });
      if (!response.ok || !response.headers.get("Content-Type")?.startsWith("image/")) return;
      const blob = await response.blob();
      if (signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      const probe = new Image();
      probe.src = objectUrl;
      await probe.decode();
      if (signal.aborted || !dialog.open) return;
      target = document.getElementById(prefix + "preview");
      if (target && !target.complete) await target.decode();
      if (signal.aborted || !dialog.open || !target?.naturalWidth) return;
      previous = target.src;
      target.src = objectUrl;
    } catch { /* Keep the decoded preview on unsupported HEIF/AVIF devices. */ }
  }
  globalThis.XYJHDR = { photo, clear, video };
})();
