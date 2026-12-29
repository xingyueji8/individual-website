(() => {
  "use strict";
  const token = location.pathname.match(/^\/share\/([a-f0-9]{64})\/?$/)?.[1];
  const prefix = `/api/shares/${token}`;
  const node = id => document.getElementById(id);
  const state = { data: null, article: null, folder: "", loading: 0, pdf: false, authenticated: false };
  const imagePreview = { photos: [], index: 0, generation: 0 };
  const imageDialog = node("share-image-dialog");
  function clearImagePreview() {
    globalThis.XYJHDR?.clear();
    node("share-image-download").removeAttribute("href");
    imagePreview.generation++;
    imagePreview.photos = [];
    const image = node("share-image-preview");
    image.onload = image.onerror = null;
    image.removeAttribute("src");
    node("share-image-status").hidden = true;
    node("share-image-stage").classList.remove("is-zoomed");
    node("share-image-zoom").setAttribute("aria-pressed", "false");
  }
  function closeImagePreview() {
    if (imageDialog.open) imageDialog.close();
    else clearImagePreview();
  }
  function showImagePreview(index) {
    if (!state.data || index < 0 || index >= imagePreview.photos.length) return;
    imagePreview.index = index;
    const generation = ++imagePreview.generation;
    const photo = imagePreview.photos[index], image = node("share-image-preview");
    const status = node("share-image-status"), stage = node("share-image-stage");
    stage.classList.remove("is-zoomed"); stage.scrollTop = stage.scrollLeft = 0;
    node("share-image-zoom").setAttribute("aria-pressed", "false");
    node("share-image-zoom").textContent = "放大图片";
    status.textContent = "正在加载图片…"; status.hidden = false;
    image.onload = () => { if (generation === imagePreview.generation) status.hidden = true; };
    image.onerror = () => {
      if (generation === imagePreview.generation) status.textContent = "图片加载失败，请关闭后重试。";
    };
    image.alt = photo.caption || "文章图片";
    image.src = photo.url;
    const download = node("share-image-download");
    download.hidden = !state.data.canDownload || !photo.downloadUrl;
    if (download.hidden) download.removeAttribute("href");
    else download.href = photo.downloadUrl;
    globalThis.XYJHDR?.photo(photo.url, true);
    node("share-image-caption").textContent = `${index + 1} / ${imagePreview.photos.length}${photo.caption ? ` · ${photo.caption}` : ""}`;
    node("share-image-previous").hidden = node("share-image-next").hidden = imagePreview.photos.length < 2;
    node("share-image-previous").disabled = index === 0;
    node("share-image-next").disabled = index === imagePreview.photos.length - 1;
  }
  function enhanceArticleImages(root) {
    const photos = [];
    root.querySelectorAll("img").forEach(image => {
      const source = image.getAttribute("src");
      if (!source) return;
      let url;
      try { url = new URL(source, location.href); } catch { return; }
      if (!["http:", "https:"].includes(url.protocol)) return;
      if (url.origin === location.origin) {
        // Keep the server-issued share scope; never fall back to /media or originals.
        if (!url.pathname.startsWith(prefix + "/media/") || !/^[a-zA-Z0-9_-]{1,80}$/.test(url.pathname.slice((prefix + "/media/").length))) return;
        url.searchParams.delete("download"); url.searchParams.set("preview", "1");
      }
      photos.push({ image, url: url.href, caption: (image.alt || image.title || "").trim() });
    });
    photos.forEach((photo, index) => {
      const image = photo.image;
      image.classList.add("reader-inline-image"); image.tabIndex = 0;
      image.setAttribute("role", "button");
      image.setAttribute("aria-label", photo.caption ? `查看图片：${photo.caption}` : "查看文章图片");
      image.title = "点击放大查看";
      const open = event => {
        event.preventDefault(); event.stopPropagation();
        if (!state.data || !image.isConnected) return;
        imagePreview.photos = photos; showImagePreview(index);
        if (!imageDialog.open) imageDialog.showModal();
      };
      image.addEventListener("click", open);
      image.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") open(event); });
    });
  }
  imageDialog.addEventListener("close", clearImagePreview);
  imageDialog.addEventListener("click", event => { if (event.target === imageDialog) closeImagePreview(); });
  imageDialog.addEventListener("keydown", event => {
    if (event.key === "ArrowLeft") { event.preventDefault(); showImagePreview(imagePreview.index - 1); }
    if (event.key === "ArrowRight") { event.preventDefault(); showImagePreview(imagePreview.index + 1); }
  });
  node("share-image-close").addEventListener("click", closeImagePreview);
  node("share-image-previous").addEventListener("click", () => showImagePreview(imagePreview.index - 1));
  node("share-image-next").addEventListener("click", () => showImagePreview(imagePreview.index + 1));
  const toggleImageZoom = () => {
    const zoomed = node("share-image-stage").classList.toggle("is-zoomed");
    node("share-image-zoom").setAttribute("aria-pressed", String(zoomed));
    node("share-image-zoom").textContent = zoomed ? "适应窗口" : "放大图片";
  };
  node("share-image-zoom").addEventListener("click", toggleImageZoom);
  node("share-image-preview").addEventListener("click", toggleImageZoom);
  async function api(path) {
    const response = await fetch(path, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) { const error = new Error(data.error || "分享内容暂时无法打开"); error.status = response.status; throw error; }
    return data;
  }
  function expire(message) {
    closeImagePreview();
    document.querySelector(".pdf-options-dialog[open]")?.close();
    document.querySelectorAll("#share-works video,#share-works audio,#share-reader video,#share-reader audio").forEach(media => globalThis.XYJVideo?.disposeMedia(media));
    node("share-title").textContent = "分享链接已失效";
    node("share-status").textContent = message;
    node("share-works").replaceChildren(); node("share-folders").replaceChildren();
    node("share-reader").hidden = true; node("reader-body").replaceChildren(); node("reader-attachments").replaceChildren();
    state.data = null; state.article = null;
  }
  function promptLogin(next = "/") {
    let target;
    try { target = new URL(next, location.origin); } catch { target = new URL("/", location.origin); }
    const safe = target.origin === location.origin ? target.pathname + target.search + target.hash : "/";
    node("share-login").href = `/login?next=${encodeURIComponent(safe)}`;
    node("share-register").href = `/login?mode=register&next=${encodeURIComponent(safe)}`;
    if (!node("share-login-dialog").open) node("share-login-dialog").showModal();
  }
  document.addEventListener("click", event => {
    const control = event.target.closest("a,button[data-login-prompt]");
    if (!control || control.closest("#share-login-dialog")) return;
    if (control.hasAttribute("data-login-prompt")) { event.preventDefault(); promptLogin(); return; }
    if (control.tagName !== "A") return;
    const url = new URL(control.href, location.origin);
    // Only server-issued scoped bytes and local share navigation are allowed.
    if (url.origin === location.origin && (url.pathname.startsWith(prefix + "/") && control.hasAttribute("data-share-resource")
      || url.pathname === location.pathname && url.hash)) return;
    if (state.authenticated && control.hasAttribute("data-site-navigation")) return;
    event.preventDefault(); promptLogin(control.getAttribute("href"));
  });
  // Middle-click is also a navigation gesture; it must not skip the gate.
  document.addEventListener("auxclick", event => {
    const anchor = event.target.closest("a");
    if (event.button !== 1 || !anchor || anchor.closest("#share-login-dialog") || anchor.hasAttribute("data-share-resource")) return;
    if (!state.authenticated || !anchor.hasAttribute("data-site-navigation")) { event.preventDefault(); promptLogin(anchor.getAttribute("href")); }
  });
  node("share-login-close").addEventListener("click", () => node("share-login-dialog").close());
  function scopedLink(label, url) {
    const link = document.createElement("a"); link.className = "primary"; link.textContent = label; link.href = url;
    link.dataset.shareResource = ""; return link;
  }
  function card(title) {
    const item = document.createElement("section"); item.className = "work-card";
    const info = document.createElement("div"); info.className = "work-info";
    const heading = document.createElement("h2"); heading.textContent = title;
    const actions = document.createElement("div"); actions.className = "work-actions";
    info.append(heading, actions); item.append(info); return { item, info, actions };
  }
  function assetCard(asset) {
    const { item, info, actions } = card(asset.title);
    let playbackControls = null;
    if (asset.kind === "video") {
      const video = document.createElement("video"); video.controls = true; video.playsInline = true; video.preload = "metadata";
      if (!state.data?.canDownload) video.setAttribute("controlsList", "nodownload");
      if (globalThis.XYJVideo?.previewControls) playbackControls = globalThis.XYJVideo.previewControls(video, { originalUrl: asset.url, variants: asset.variants, preload: state.data?.kind === "asset" ? "auto" : "none" });
      else video.src = globalThis.XYJVideo?.preferredVariant(asset.variants)?.url || asset.url;
      if (asset.posterUrl) video.poster = asset.posterUrl; item.prepend(video);
    }
    const meta = document.createElement("p"); meta.textContent = `${asset.kind.toUpperCase()} · ${(asset.sizeBytes / 1024 / 1024).toFixed(1)} MB`;
    info.insertBefore(meta, actions);
    if (playbackControls) info.insertBefore(playbackControls, actions);
    if (asset.kind === "audio") {
      const audio = document.createElement("audio"); audio.controls = true; audio.preload = "metadata"; audio.src = asset.url;
      if (!state.data?.canDownload) audio.setAttribute("controlsList", "nodownload"); item.prepend(audio);
    }
    if (state.data?.canDownload && asset.downloadUrl) actions.append(scopedLink("下载文件", asset.downloadUrl));
    const previewUrl = asset.previewUrl || (asset.kind === "pdf" ? asset.url : "");
    if (previewUrl) { const preview = scopedLink("浏览 PDF", previewUrl); preview.target = "_blank"; preview.rel = "noopener"; actions.append(preview); }
    if (!state.data?.canDownload && !previewUrl && !["video", "audio"].includes(asset.kind)) {
      const status = document.createElement("p"); status.textContent = "此文件暂不支持在线预览，分享未开放下载。"; info.append(status);
    }
    return item;
  }
  function renderWorks() {
    const data = state.data; if (!data) return;
    const host = node("share-works"); host.querySelectorAll("video,audio").forEach(media => globalThis.XYJVideo?.disposeMedia(media)); host.replaceChildren();
    const selectedBoards = new Set([state.folder]);
    if (state.folder) {
      let changed = true;
      while (changed) {
        changed = false;
        for (const board of data.subsections) if (selectedBoards.has(board.parentId) && !selectedBoards.has(board.id)) {
          selectedBoards.add(board.id); changed = true;
        }
      }
    }
    const includes = item => !state.folder || selectedBoards.has(item.subsectionId);
    for (const article of data.content.filter(includes)) {
      const { item, actions } = card(article.title);
      const open = document.createElement("button"); open.type = "button"; open.textContent = "浏览文章";
      open.addEventListener("click", () => openArticle(article.id)); actions.append(open); host.append(item);
    }
    const gallery = data.media.filter(item => item.role === "item" && includes(item));
    for (const [index, photo] of gallery.entries()) {
      const { item, actions } = card(photo.title); const image = document.createElement("img");
      image.src = photo.url; image.alt = photo.title; image.loading = "lazy"; item.prepend(image);
      if (data.kind === "media") item.classList.add("single-image");
      const preview = document.createElement("button");
      preview.type = "button"; preview.textContent = "浏览大图";
      const view = () => {
        if (state.data !== data || !image.isConnected) return;
        imagePreview.photos = gallery.map(photo => ({ ...photo, caption: photo.title }));
        showImagePreview(index);
        if (!imageDialog.open) imageDialog.showModal();
      };
      image.style.cursor = "zoom-in";
      image.addEventListener("click", view);
      preview.addEventListener("click", view);
      actions.append(preview);
      if (data.canDownload && photo.downloadUrl) actions.append(scopedLink("下载原图", photo.downloadUrl)); host.append(item);
    }
    for (const asset of data.assets.filter(item => (!item.contentId || data.kind === "asset") && includes(item))) host.append(assetCard(asset));
    if (!host.children.length) { const empty = document.createElement("p"); empty.textContent = "这个分享范围内暂无已发布作品。"; host.append(empty); }
  }
  function renderFolders() {
    const host = node("share-folders"); host.replaceChildren(); host.hidden = !["section", "subsection"].includes(state.data.kind);
    if (host.hidden) return;
    for (const folder of [{ id: "", name: "全部分享作品" }, ...state.data.subsections]) {
      const control = document.createElement("button"); control.type = "button"; control.textContent = folder.name;
      control.classList.toggle("active", state.folder === folder.id); control.setAttribute("aria-pressed", String(state.folder === folder.id));
      control.addEventListener("click", () => { state.folder = folder.id; showList(); renderFolders(); renderWorks(); }); host.append(control);
    }
  }
  function showList() {
    closeImagePreview();
    state.loading++; state.article = null; node("share-reader").hidden = true; node("share-works").hidden = false;
    node("share-reader").querySelectorAll("video,audio").forEach(media => globalThis.XYJVideo?.disposeMedia(media));
    node("reader-body").replaceChildren(); node("reader-attachments").replaceChildren();
  }
  node("share-back").addEventListener("click", showList);
  async function openArticle(id) {
    const generation = ++state.loading;
    node("share-status").textContent = "正在打开文章…";
    try {
      const article = await api(`${prefix}/content/${encodeURIComponent(id)}`);
      if (generation !== state.loading || !state.data) return;
      closeImagePreview();
      state.article = article; node("share-reader").hidden = false; node("share-works").hidden = true;
      node("share-pdf").hidden = !state.data.canDownload || !article.canDownload;
      node("share-back").hidden = state.data.kind === "content";
      node("reader-title").textContent = article.title;
      node("reader-meta").textContent = `发布于 ${new Date(article.published_at).toLocaleString("zh-CN")} · 更新于 ${new Date(article.updated_at).toLocaleString("zh-CN")}`;
      node("reader-body").querySelectorAll("video,audio").forEach(media => globalThis.XYJVideo?.disposeMedia(media));
      node("reader-body").innerHTML = article.body_html;
      if (article.coverUrl) {
        const body = node("reader-body");
        const first = body.querySelector(":scope > img:first-child, :scope > p:first-child > img:first-child");
        if (!first || first.getAttribute("src") !== article.coverUrl) {
          const cover = document.createElement("img");
          cover.alt = (article.title || "文章") + "的封面";
          cover.decoding = "async";
          cover.src = article.coverUrl;
          body.prepend(cover);
        }
      }
      node("reader-body").querySelectorAll(".resource-embed[data-resource-id]").forEach(element => {
        const asset = state.data.assets.find(item => item.id === element.dataset.resourceId);
        if (asset) element.replaceChildren(assetCard(asset));
        else element.textContent = "此附件未包含在分享中";
      });
      enhanceArticleImages(node("reader-body"));
      const attachments = node("reader-attachments"); attachments.replaceChildren();
      const embedded = new Set([...node("reader-body").querySelectorAll(".resource-embed[data-resource-id]")].map(element => element.dataset.resourceId));
      state.data.assets.filter(asset => asset.contentId === article.id && !embedded.has(asset.id)).forEach(asset => attachments.append(assetCard(asset)));
      node("share-status").textContent = shareStatus();
    } catch (error) {
      if (error.status === 410) expire(error.message); else node("share-status").textContent = error.message;
    }
  }
  let pdfLibrary;
  async function loadPdf() {
    if (window.html2pdf) return;
    if (!pdfLibrary) pdfLibrary = new Promise((resolve, reject) => {
      const script = document.createElement("script"); script.src = "/pdf-engine.js";
      script.onload = () => window.html2pdf ? resolve() : reject(new Error("PDF 组件未加载"));
      script.onerror = () => { pdfLibrary = null; script.remove(); reject(new Error("PDF 组件加载失败，请重试")); };
      document.head.append(script);
    });
    await pdfLibrary;
  }
  node("share-pdf").addEventListener("click", async () => {
    if (!state.article?.canDownload || !state.data?.canDownload || state.pdf) return;
    const id = state.article.id, button = node("share-pdf"); state.pdf = true; button.disabled = true; button.textContent = "确认下载权限…";
    let root;
    try {
      const article = await api(`${prefix}/content/${id}?download=1`);
      root = document.createElement("article"); root.className = "share-pdf-export";
      const title = document.createElement("h1"); title.textContent = article.title;
      const body = document.createElement("div"); body.innerHTML = article.body_html;
      body.querySelectorAll(".resource-embed").forEach(element => element.remove());
      root.append(title, body);
      const { chooseImageRatio, prepareImages, render } = globalThis.XYJArticlePdf;
      if (state.article?.id !== id || !state.data?.canDownload) return;
      const imageRatio = await chooseImageRatio(root);
      if (imageRatio === null || state.article?.id !== id || !state.data?.canDownload) return;
      button.textContent = "加载组件…";
      await loadPdf();
      await prepareImages(root, { imageRatio, onProgress: (done, total) => { button.textContent = `准备图片 ${done}/${total}…`; } });
      document.body.append(root);
      button.textContent = "正在生成 PDF…";
      // Revalidate after image/PDF loading too, so an in-progress withdrawal stops export.
      await api(`${prefix}/content/${id}?download=1`);
      const filename = (article.title || "文章").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").slice(0, 100) + ".pdf";
      const pdf = await render(root, { margin: [12, 12, 14, 12], filename, image: { type: "jpeg", quality: .98 },
        html2canvas: { scale: 2, useCORS: true, backgroundColor: "#ffffff", logging: false },
        jsPDF: { unit: "mm", format: "a4", orientation: "portrait" }, pagebreak: { mode: ["css", "legacy"], avoid: ["img", "pre", "blockquote"] } },
        { imageRatio, onProgress: (page, total) => { button.textContent = `生成第 ${page}/${total} 页…`; } });
      await api(`${prefix}/content/${id}?download=1`);
      await pdf.save(filename);
    } catch (error) { if (error.status === 410) expire(error.message); else node("share-status").textContent = `PDF 下载失败：${error.message}`; }
    finally { root?.remove(); state.pdf = false; button.disabled = false; button.textContent = "下载文章 PDF"; }
  });
  function shareStatus() {
    return `${state.data?.canDownload ? "可直接浏览和下载分享的作品" : "本链接仅支持在线浏览，未开放下载"}；访问更多内容请注册／登录。`;
  }
  async function start() {
    if (!token) { expire("链接格式无效，请向站长索取新的分享链接。"); return; }
    try {
      const data = await api(prefix); state.data = data;
      node("share-title").textContent = data.title; document.title = `${data.title} · 星月集分享`;
      node("share-description").textContent = data.description;
      node("share-status").textContent = shareStatus();
      renderFolders(); renderWorks(); if (data.kind === "content") await openArticle(data.targetId);
      const session = await api("/api/auth/session").catch(() => null);
      state.authenticated = Boolean(session?.user?.fullAccess);
    } catch (error) { expire(error.message); }
  }
  // Open pages also stop showing content once the owner revokes their link.
  setInterval(async () => {
    if (document.hidden || !state.data) return;
    try { await api(prefix); } catch (error) { if (error.status === 410) expire(error.message); }
  }, 30000);
  document.addEventListener("visibilitychange", async () => {
    if (document.hidden || !state.data) return;
    try { await api(prefix); } catch (error) { if (error.status === 410) expire(error.message); }
  });
  start();
})();
