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
    if (!info?.format || signal.aborted || !dialog.open) return;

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
    if (download && !download.hidden) download.textContent = "下载 HDR 原片";
    let objectUrl, target, previous;
    signal.addEventListener("abort", () => {
      badge.remove();
      if (download) download.textContent = "下载原片";
      if (objectUrl) {
        if (target?.src === objectUrl) target.src = previous;
        URL.revokeObjectURL(objectUrl);
      }
    }, { once: true });

    // A gain-map preview already carries the highlights. Only upgrade legacy
    // previews if the server has explicitly allowed this viewer the original.
    if (info.hdrPreview || !info.original || !high("photo") || navigator.connection?.saveData) return;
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
