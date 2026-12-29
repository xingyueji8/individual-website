/* Multi-page personal space. Routes are URL-backed; protected content still
 * comes exclusively from the existing access-aware APIs. */
function personalSpaceRouteFromHash(hash = location.hash) {
  const parts = String(hash || "").replace(/^#/, "").split("/");
  if (parts[0] !== "portfolio") return { category: "", sectionId: "", subsectionId: "", all: false };
  if (parts[1] === "works") return { category: "works", sectionId: worksSectionId, subsectionId: "", all: false };
  try {
    return { category: parts[1] || "", sectionId: decodeURIComponent(parts[2] || ""),
      subsectionId: parts[3] === "~all" ? "" : decodeURIComponent(parts[3] || ""), all: parts[3] === "~all" || parts[4] === "~all" };
  } catch { return { category: "", sectionId: "", subsectionId: "", all: false }; }
}
let personalSpaceRoute = personalSpaceRouteFromHash();
let personalSpaceRenderId = 0;
let personalSpaceObserver = null;
let personalSpaceRequests = null;
let personalSpaceClickTimer = 0;
let personalSpacePermissionLoad = 0;
let personalSpacePermissionsPending = false;
let personalSpaceRefreshError = "";

function personalSpaceHash(route = personalSpaceRoute) {
  const parts = ["portfolio"];
  if (route.category) parts.push(route.category);
  if (route.category === "works") return "portfolio/works";
  if (route.sectionId) parts.push(encodeURIComponent(route.sectionId));
  if (route.sectionId && route.subsectionId) parts.push(encodeURIComponent(route.subsectionId));
  if (route.sectionId && route.all) parts.push("~all");
  return parts.join("/");
}
function personalSpaceMotionReduced() { return matchMedia("(prefers-reduced-motion: reduce)").matches; }

// Reuse the global button feedback and navigate halfway through its actual
// rebound duration, without waiting for an entrance or bootstrap response.
function personalSpaceActivate(button, action, delay) {
  if (button?.disabled) return;
  clearTimeout(personalSpaceClickTimer);
  if (androidApp) {
    if (personalSpaceMotionReduced() || !button?.animate) { action(); return; }
    button.animate([
      { transform: "scale(1)" },
      { transform: "scale(1.018)", offset: 0.48 },
      { transform: "scale(1)" },
    ], { duration: 112, easing: "ease-out" });
    personalSpaceClickTimer = setTimeout(action, 68);
    return;
  }
  const duration = button && typeof getComputedStyle === "function"
    ? getComputedStyle(button).getPropertyValue("--xyj-motion-rebound").trim() : "";
  const match = duration.match(/^([\d.]+)(ms|s)$/);
  const reboundMs = match ? Number(match[1]) * (match[2] === "s" ? 1000 : 1) : 940;
  personalSpaceClickTimer = setTimeout(action, personalSpaceMotionReduced() ? 0 : delay ?? reboundMs / 2);
}
function stopPersonalSpaceContent() {
  personalSpaceRenderId += 1;
  personalSpaceObserver?.disconnect(); personalSpaceObserver = null;
  personalSpaceRequests?.abort(); personalSpaceRequests = null;
}
function personalSpaceNavigate(next, { historyMode = "push", focus = true, preserveFolder = false } = {}) {
  stopPersonalSpaceContent();
  personalSpaceRoute = { category: "", sectionId: "", subsectionId: "", all: false, ...next };
  activePortfolioCategory = personalSpaceRoute.category || "content";
  state.activePortfolioSection = personalSpaceRoute.sectionId || null;
  if (!preserveFolder) state.currentResourceFolder = "";
  const keep = subsectionGrantPath(personalSpaceRoute.sectionId, personalSpaceRoute.subsectionId);
  if (preserveFolder) {
    let folder = (state.data?.assetFolders || []).find(item => item.id === state.currentResourceFolder);
    while (folder && !keep.has(`assetFolder:${folder.id}`)) {
      keep.add(`assetFolder:${folder.id}`);
      folder = (state.data?.assetFolders || []).find(item => item.id === folder.parent_id);
    }
  }
  // Remove grants from memory immediately. If any were removed, discard the
  // old unlocked bootstrap before drawing; server revocation runs in parallel.
  const removed = [...contentViewGrants.values()].some(grant => !keep.has(`${grant.kind}:${grant.id}`));
  const releasing = releaseViewGrants(grant => !keep.has(`${grant.kind}:${grant.id}`));
  if (removed) { personalSpacePermissionsPending = true; personalSpaceRefreshError = ""; }
  renderPersonalSpace({ entrance: false, hideContent: removed });
  if (historyMode !== "none") updateSectionHistory("portfolio", historyMode);
  document.getElementById("portfolio").scrollTop = 0;
  if (focus) document.getElementById("personal-space-title")?.focus({ preventScroll: true });
  const permissionLoad = removed ? ++personalSpacePermissionLoad : personalSpacePermissionLoad;
  if (removed) releasing.then(() => reloadPersonalSpacePermissions(permissionLoad));
}
function reloadPersonalSpacePermissions(permissionLoad = personalSpacePermissionLoad) {
  personalSpaceRefreshError = "";
  return api("/api/bootstrap").then(data => {
    if (permissionLoad !== personalSpacePermissionLoad) return;
    state.data = data; state.bootstrapPromise = null; personalSpacePermissionsPending = false; renderPersonalSpace();
  }).catch(error => {
    if (permissionLoad !== personalSpacePermissionLoad) return;
    personalSpaceRefreshError = error.message; renderPersonalSpace();
  });
}
function personalSpaceRestoreLocation() {
  personalSpaceNavigate(personalSpaceRouteFromHash(), { historyMode: "none" });
}
function personalSpaceLayout(section, current, field, fallback) {
  const subsections = state.data?.subsections || [];
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (current[field] && current[field] !== "inherit") return current[field];
    current = subsections.find(item => item.id === current.parent_id && item.section_id === section.id);
  }
  return section[field] || fallback;
}
function personalSpaceEntry(label, next, small = false) {
  const button = document.createElement("button"); button.type = "button";
  button.className = `ps-entry${small ? " ps-entry-small" : ""}`;
  const name = document.createElement("strong"); name.textContent = label;
  const arrow = document.createElement("span"); arrow.className = "ps-entry-arrow"; arrow.textContent = "↗"; arrow.setAttribute("aria-hidden", "true");
  button.append(name, arrow);
  button.addEventListener("click", () => personalSpaceActivate(button, () => personalSpaceNavigate(next)));
  return button;
}
function personalSpaceRow(host, item, next, small = false) {
  const row = document.createElement("div"); row.className = `ps-section-row${small ? " ps-section-row-small" : ""}`;
  const button = personalSpaceEntry(`${item.name}${item.locked ? " · 已锁定" : ""}`, next, small);
  const description = document.createElement("div"); description.className = "ps-description";
  const text = document.createElement("p"); text.textContent = item.description || "点击左侧查看板块内容。";
  description.append(text); row.append(button, description); host.append(row);
}
function personalSpaceBreadcrumbs(tabs, section, current) {
  tabs.replaceChildren(); tabs.className = "ps-breadcrumbs"; tabs.removeAttribute("role");
  tabs.setAttribute("aria-label", "个人空间层级导航");
  const add = (label, route, last = false) => {
    if (tabs.childElementCount) { const slash = document.createElement("span"); slash.textContent = "/"; slash.setAttribute("aria-hidden", "true"); tabs.append(slash); }
    if (last) { const node = document.createElement("span"); node.textContent = label; node.setAttribute("aria-current", "page"); tabs.append(node); return; }
    const button = document.createElement("button"); button.type = "button"; button.textContent = label;
    button.addEventListener("click", () => personalSpaceActivate(button, () => personalSpaceNavigate(route))); tabs.append(button);
  };
  const route = personalSpaceRoute;
  add("个人空间", {}, !route.category);
  if (!route.category) return;
  if (route.category !== "works" || !section) add(categoryLabels[route.category], { category: route.category }, !section);
  if (!section) return;
  add(section.name, { category: route.category, sectionId: section.id }, !current && !route.all);
  if (current?.parent_id) {
    const parent = state.data.subsections.find(item => item.id === current.parent_id);
    if (parent) add(parent.name, { category: route.category, sectionId: section.id, subsectionId: parent.id });
  }
  if (current) add(current.name, { ...route, all: false }, !route.all);
  if (route.all && (current || Number(section.show_all) !== 0)) add(current ? "本板块内容" : "全部内容", route, true);
}
function playPersonalSpaceEntrance() {
  if (androidApp || personalSpaceRoute.category || personalSpaceMotionReduced()) return;
  const page = document.getElementById("portfolio");
  const title = document.getElementById("personal-space-title");
  if (!title || !page.classList.contains("active")) return;
  page.classList.remove("ps-entering");
  const box = page.getBoundingClientRect(); const rect = title.getBoundingClientRect();
  title.style.setProperty("--ps-title-x", `${box.left + box.width / 2 - rect.left - rect.width / 2}px`);
  title.style.setProperty("--ps-title-y", `${Math.min(box.height * .19, 145) - (rect.top - box.top)}px`);
  void title.offsetWidth; page.classList.add("ps-entering");
}
function renderPersonalSpace({ entrance = false, hideContent = false } = {}) {
  stopPersonalSpaceContent();
  const page = document.getElementById("portfolio");
  const host = document.getElementById("portfolio-panel-host");
  const tabs = document.getElementById("portfolio-tabs");
  const title = document.getElementById("personal-space-title");
  state.resourcePanelNode ||= document.querySelector("#resources .section-inner");
  host.replaceChildren(); page.classList.remove("ps-entering");
  let route = personalSpaceRoute;
  if (!Object.hasOwn(categoryLabels, route.category)) route = personalSpaceRoute = { category: "", sectionId: "", subsectionId: "", all: false };
  if (route.category === "works") route.sectionId = worksSectionId;
  activePortfolioCategory = route.category || "content";
  const sections = organizedSections();
  const section = sections.find(item => item.id === route.sectionId);
  if (route.sectionId && !section) route = personalSpaceRoute = { category: route.category, sectionId: "", subsectionId: "", all: false };
  const subsections = (state.data?.subsections || []).filter(item => item.section_id === section?.id);
  let current = subsections.find(item => item.id === route.subsectionId);
  if (route.subsectionId && !current) { route.subsectionId = ""; route.all = false; }
  state.activePortfolioSection = section?.id || null;
  state.activeSubsections ||= {};
  if (section) state.activeSubsections[section.id] = route.all ? "all" : current?.id || "all";
  personalSpaceBreadcrumbs(tabs, section, current);
  title.textContent = current?.name || section?.name || categoryLabels[route.category] || "个人空间";
  title.classList.toggle("ps-title-root", !route.category);
  page.dataset.psLevel = !route.category ? "1" : !section ? "2" : current ? "4" : "3";
  if (!route.category) {
    tabs.hidden = true; host.className = "ps-landing";
    const categories = ["content", "gallery", "resources"];
    if (portfolioSections().some(item => item.id === worksSectionId)) categories.push("works");
    categories.forEach((category, index) => {
      const target = category === "works" ? { category, sectionId: worksSectionId } : { category };
      const button = personalSpaceEntry(categoryLabels[category], target);
      button.style.setProperty("--ps-order", index); host.append(button);
    });
    if (entrance) playPersonalSpaceEntrance();
    return;
  }
  tabs.hidden = false; host.className = "ps-page";
  if (!section) {
    sections.forEach(item => personalSpaceRow(host, item, { category: route.category, sectionId: item.id }));
    if (!sections.length) host.append(empty("这个分类还没有可查看的板块。"));
    return;
  }
  if (hideContent || personalSpacePermissionsPending) {
    host.append(empty(personalSpaceRefreshError || "正在更新内容权限…"));
    if (personalSpaceRefreshError) {
      const retry = document.createElement("button"); retry.type = "button"; retry.className = "btn small ghost"; retry.textContent = "重新读取";
      retry.addEventListener("click", () => { retry.disabled = true; reloadPersonalSpacePermissions(); }); host.append(retry);
    }
    return;
  }
  const lockedParent = subsectionAncestorsForSpace(section.id, current).find(item => item.locked);
  if (section.locked || lockedParent) { lockedContentNotice(host, section.locked ? "section" : "subsection", section.locked ? section : lockedParent); return; }
  const children = subsections.filter(item => (item.parent_id || "") === (current?.id || ""));
  const hideAll = !current && Number(section.show_all) === 0 && route.category !== "works" && children.length > 0;
  if (route.category !== "works" && children.length && (!route.all || hideAll)) {
    page.dataset.psLevel = current ? "3" : "2";
    if (!hideAll) {
      personalSpaceRow(host, { name: current ? "本板块内容" : "全部内容", description: current ? "查看这个板块及其下属板块的内容。" : "按发布时间浏览本大板块中的全部内容。" },
        { ...route, all: true }, Boolean(current));
    }
    children.forEach(item => personalSpaceRow(host, item, { category: route.category, sectionId: section.id, subsectionId: item.id }, Boolean(current)));
    if (!hideAll || !personalSpaceHasDirectContent(section.id)) return;
    const directTitle = document.createElement("h3");
    directTitle.textContent = "直属内容";
    host.append(directTitle);
  }
  page.dataset.psLevel = "4";
  if (current?.description || section.description) {
    const note = document.createElement("p"); note.className = "ps-content-description"; note.textContent = current?.description || section.description; host.append(note);
  }
  const selected = hideAll ? "~direct" : current?.id || "all";
  if (route.category === "resources") {
    if (state.resourcePanelNode) host.append(state.resourcePanelNode);
    renderOrganizedResources(selected); return;
  }
  if (route.category === "gallery") { renderPersonalSpaceGallery(host, section, current, selected); return; }
  const items = (state.data?.content || []).filter(item => item.section_id === section.id && subsectionMatches(item.subsection_id, selected));
  items.sort((a, b) => (Date.parse(b.published_at || b.created_at) || 0) - (Date.parse(a.published_at || a.created_at) || 0) || String(a.id).localeCompare(String(b.id)));
  if (route.category === "works") return renderWorksTimeline(host, items, section);
  if (personalSpaceLayout(section, current, "article_layout", "article") === "feed") renderPersonalSpaceFeed(host, items);
  else {
    const grid = document.createElement("div"); grid.className = "content-grid ps-article-list";
    items.forEach(item => grid.append(contentCard(item, section))); host.append(grid);
  }
  if (!items.length) host.append(empty("这个板块还没有可查看的文章。"));
}
function renderWorksTimeline(host, items, section) {
  if (!items.length) {
    host.append(empty("暂时没有可查看的作品记录。"));
    return;
  }
  const timeline = document.createElement("ol");
  timeline.className = "ps-works";
  timeline.setAttribute("aria-label", "作品时间线");
  const format = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "long", day: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
  for (const item of items) {
    const note = item.work_format === "note";
    const row = document.createElement("li");
    const meta = document.createElement("div");
    meta.className = "ps-work-date";
    const time = document.createElement("time");
    const stamp = Date.parse(item.published_at || item.created_at);
    if (Number.isFinite(stamp)) {
      time.dateTime = new Date(stamp).toISOString();
      time.textContent = format.format(stamp);
    }
    const type = document.createElement("span");
    type.textContent = note ? "短句" : "文章";
    meta.append(time, type);
    row.append(meta);
    if (note && !item.locked) {
      const text = document.createElement("p");
      text.className = "ps-work-note";
      text.textContent = item.excerpt;
      row.append(text);
    } else {
      row.append(contentCard(item, section));
    }
    timeline.append(row);
  }
  host.append(timeline);
}
function subsectionAncestorsForSpace(sectionId, current) {
  const result = []; const seen = new Set();
  while (current && !seen.has(current.id)) {
    result.unshift(current); seen.add(current.id);
    current = (state.data?.subsections || []).find(item => item.id === current.parent_id && item.section_id === sectionId);
  }
  return result;
}
function personalSpaceHasDirectContent(sectionId) {
  const items = activePortfolioCategory === "content" ? state.data?.content : activePortfolioCategory === "gallery" ? state.data?.media : organizedAssets();
  return (items || []).some(item => item.section_id === sectionId && !item.subsection_id);
}
// Use tiny backing images while the compositor repaints a fast-scrolling grid.
async function galleryTileUrl(image, original, url, signal) {
  const width = original.naturalWidth;
  const height = original.naturalHeight;
  const card = image.parentElement;
  const edge = Math.min(576, Math.max(320, Math.round(card.clientWidth * 1.5)));
  const scale = Math.min(1, edge / Math.max(width, height));
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context || !width || !height) return url;
  try {
    const draw = ratio => {
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      context.drawImage(original, 0, 0, canvas.width, canvas.height);
    };
    // Preserve geometry for masonry and row layouts even during decoding.
    image.style.aspectRatio = width + " / " + height;
    draw(Math.min(1, 32 / Math.max(width, height)));
    card.style.backgroundImage = "url(" + canvas.toDataURL("image/webp", 0.55) + ")";
    let tile = url;
    if (scale < 1) {
      draw(scale);
      const small = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", 0.84));
      if (signal.aborted || !image.isConnected) return;
      if (small) {
        tile = URL.createObjectURL(small);
        signal.addEventListener("abort", () => URL.revokeObjectURL(tile), { once: true });
      }
    }
    return tile;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// Keep visible requests at the front while two workers fill the rest of the album.
function prepareGallery(gallery) {
  personalSpaceRequests = new AbortController();
  const { signal } = personalSpaceRequests;
  const pending = new Set(gallery.querySelectorAll("img[data-tile-source]"));
  if (typeof HTMLImageElement === "undefined" || typeof HTMLImageElement.prototype.decode !== "function") {
    for (const image of pending) {
      image.loading = "lazy";
      image.src = image.dataset.tileSource;
    }
    return;
  }
  const near = new Set();
  if (typeof IntersectionObserver === "function") {
    personalSpaceObserver = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting && pending.has(target)) near.add(target);
        else near.delete(target);
      }
    }, { rootMargin: "125% 0px" });
    pending.forEach(image => personalSpaceObserver.observe(image));
  }
  async function fill() {
    while (pending.size && !signal.aborted) {
      const image = (near.size ? near : pending).values().next().value;
      pending.delete(image);
      near.delete(image);
      personalSpaceObserver?.unobserve(image);
      const source = image.dataset.tileSource;
      image.src = source;
      try {
        await image.decode();
        if (signal.aborted || !image.isConnected) return;
        const tile = await galleryTileUrl(image, image, source, signal);
        if (!signal.aborted && tile && tile !== source) image.src = tile;
      } catch { /* Leave the original preview in place if resizing is unavailable. */ }
    }
  }
  fill();
  fill();
}

function renderPersonalSpaceGallery(host, section, current, selected) {
  const photos = (state.data?.media || []).filter(item => item.section_id === section.id && subsectionMatches(item.subsection_id, selected));
  const gallery = document.createElement("div");
  gallery.className = `gallery ps-gallery ps-gallery-${personalSpaceLayout(section, current, "gallery_layout", "grid")}`;
  photos.forEach(photo => {
    const card = document.createElement("div"); card.className = `photo-card${photo.locked ? " is-locked" : ""}`; card.tabIndex = 0; card.setAttribute("role", "button");
    card.setAttribute("aria-label", photo.locked ? "解锁照片" : `查看照片：${photo.caption || photo.filename}`);
    const image = document.createElement("img");
    image.decoding = "async";
    image.dataset.tileSource = protectedMediaUrl(photo.previewUrl || photo.url);
    image.alt = photo.caption || "照片";
    const name = document.createElement("span"); name.className = "photo-name"; name.textContent = `${photo.caption || photo.filename}${photo.note ? ` · ${photo.note}` : ""}${photo.locked ? " · 已锁定" : ""}`;
    card.append(image, name);
    const open = () => {
      if (typeof warmImagePreview === "function") warmImagePreview(photo);
      personalSpaceActivate(card, () => openImage(photo, photos));
    };
    card.addEventListener("click", open); card.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } }); gallery.append(card);
  });
  if (!photos.length) gallery.append(empty("这个板块还没有可查看的照片。"));
  host.append(gallery);
  if (typeof mobileReading === "undefined") prepareGallery(gallery);
}
function personalSpaceDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "日期未标注";
  return new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "long", day: "numeric", weekday: "long" }).format(date);
}
function personalSpaceArticleCover(item) {
  if (item.locked || !item.coverUrl) return null;
  let source; try { source = new URL(item.coverUrl, location.href); } catch { return null; }
  if (source.origin !== location.origin || !/^\/media\/[a-zA-Z0-9_-]{1,80}$/.test(source.pathname)) return null;
  source.searchParams.set("preview", "1"); source.searchParams.delete("download");
  const figure = document.createElement("figure"); figure.className = "ps-article-cover";
  const image = document.createElement("img"); image.alt = `${item.title || "文章"}的封面`;
  image.loading = "lazy"; image.decoding = "async"; image.width = 1600; image.height = 900;
  image.addEventListener("error", () => {
    figure.classList.add("is-unavailable");
    const hint = document.createElement("span"); hint.textContent = "封面暂时无法加载，仍可打开文章";
    figure.replaceChildren(hint);
  }, { once: true });
  image.src = protectedMediaUrl(`${source.pathname}${source.search}`); figure.append(image); return figure;
}
function renderPersonalSpaceFeed(host, items) {
  const generation = personalSpaceRenderId;
  const controller = personalSpaceRequests = new AbortController();
  const feed = document.createElement("div"); feed.className = "ps-feed";
  const jobs = new Map(); const queue = []; let running = 0;
  const pump = () => {
    while (running < 2 && queue.length && !controller.signal.aborted) {
      const job = queue.shift(); running += 1;
      const path = `/api/content/${encodeURIComponent(job.item.id)}`;
      api(androidApp ? xyjPreviewURL(path, job.item.title, true) : path, { signal: controller.signal }).then(content => {
        if (generation !== personalSpaceRenderId || !job.body.isConnected) return;
        renderReaderBody(content.body_html, { root: job.body, content, signal: controller.signal });
      }).catch(error => {
        if (controller.signal.aborted || generation !== personalSpaceRenderId || !job.body.isConnected) return;
        job.body.replaceChildren(empty(error.message || "正文读取失败。"));
        const retry = document.createElement("button"); retry.type = "button"; retry.className = "btn small ghost"; retry.textContent = "重新读取";
        retry.addEventListener("click", () => { retry.remove(); queue.push(job); pump(); }); job.body.append(retry);
      }).finally(() => { running -= 1; pump(); });
    }
  };
  if (typeof IntersectionObserver === "function") personalSpaceObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => { if (!entry.isIntersecting) return; const job = jobs.get(entry.target); if (job) { jobs.delete(entry.target); queue.push(job); personalSpaceObserver?.unobserve(entry.target); } }); pump();
  }, { root: document.getElementById("portfolio"), rootMargin: androidApp ? "0px" : "240px" });
  items.forEach(item => {
    const card = document.createElement("article"); card.className = "ps-feed-entry"; card.dataset.contentId = item.id;
    const date = document.createElement("time"); date.className = "ps-feed-date"; date.dateTime = item.published_at || item.created_at || ""; date.textContent = personalSpaceDate(date.dateTime);
    const title = document.createElement("h2"); title.textContent = item.title;
    const body = document.createElement("div"); body.className = "reader-body ps-feed-body";
    body.addEventListener("click", event => { const link = event.target.closest?.("a[data-article-url]"); if (link) { event.preventDefault(); showArticleLinkConfirmation(link.dataset.articleUrl); } });
    const actions = document.createElement("div"); actions.className = "ps-feed-actions";
    const read = document.createElement("button"); read.type = "button"; read.className = "btn small ghost"; read.textContent = "阅读全文与评论";
    read.addEventListener("click", () => personalSpaceActivate(read, () => openContent(item.id))); actions.append(read);
    card.append(date, document.createElement("hr"));
    const cover = personalSpaceArticleCover(item);
    if (cover) { enhanceReaderImages(cover, { content: item }); card.append(cover); }
    card.append(title, body, actions); feed.append(card);
    if (item.locked) lockedContentNotice(body, "content", item);
    else { body.append(empty("正在读取正文…")); jobs.set(card, { item, body }); }
  });
  host.append(feed);
  jobs.forEach((job, card) => { if (personalSpaceObserver) personalSpaceObserver.observe(card); else queue.push(job); });
  if (!personalSpaceObserver) pump();
}
