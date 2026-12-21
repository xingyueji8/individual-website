import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { parseHTML } from "linkedom";

const html = await readFile("dist/public/index.html", "utf8");
const { document } = parseHTML(html);
const state = { imageSequence: [], currentImageIndex: -1, imageTargetIndex: -1, imageRequestId: 0, preloadedImages: new Map(), data: {} };
const loads = [], releases = [], accessCalls = [];
const context = vm.createContext({
  document, state, URL, Map, Set, console, navigator: {}, androidApp: false,
  location: { href: "https://example.test/", origin: "https://example.test" },
  Image: function () { const image = document.createElement("img"); loads.push(image); return image; },
  clampNumber: (value, min, max) => Math.min(max, Math.max(min, value)),
  mediaIdFromUrl: source => { try { return new URL(source, "https://example.test/").pathname.match(/^\/media\/([^/]+)$/)?.[1] || ""; } catch { return ""; } },
  hideImageBoundaryNotice() {}, resetImageZoom() {}, renderImageZoom() {}, syncProtectedDownloadControls() {},
  requestAnimationFrame: callback => callback(), showImageBoundaryNotice: message => { context.boundary = message; },
  fetch: async () => Response.json({ ok: true }), alert: () => {},
});
const run = code => vm.runInContext(code, context);
run(await readFile("dist/public/portfolio-organize.js", "utf8"));
const realEnsure = run("ensureContentUnlocked");
context.ensureContentUnlocked = async (kind, item) => { accessCalls.push(item.id); item.locked = false; item.locks = []; return true; };
context.closeProtectedView = async owner => releases.push(owner);
run(html.slice(html.indexOf("    function warmImagePreview("), html.indexOf("    function imagePinchMetrics(")));
const preview = document.getElementById("image-preview");
const dialog = document.getElementById("image-dialog");
dialog.open = true;
dialog.showModal = () => { dialog.open = true; };
const photos = ["a", "b", "c", "d"].map(id => ({ id, locked: false, previewUrl: `/media/${id}?preview=1&v=updated`, caption: id }));
state.imageSequence = photos;

// Ordinary previews start without a separate access fetch and preserve v.
assert.equal(await run("showImageAt(0)"), true);
assert.deepEqual(accessCalls, []);
assert.equal(preview.src, "/media/a?preview=1&v=updated");
assert.equal(document.getElementById("image-load-status").hidden, false);
assert.equal(loads.length, 0, "neighbour downloads wait for the requested image");
preview.onload();
assert.equal(document.getElementById("image-load-status").hidden, true);
assert.equal(loads.length, 1);
assert.equal(loads[0].src, "/media/b?preview=1&v=updated");

// Two quick next presses advance twice; old async checks cannot put the first
// image back after a later selection is already on screen.
run("stepImage(1);stepImage(1);");
assert.equal(state.currentImageIndex, 2);
assert.equal(preview.src, "/media/c?preview=1&v=updated");
assert.deepEqual(accessCalls, []);
let finishUnlock;
context.ensureContentUnlocked = async (_, item) => {
  accessCalls.push(item.id);
  await new Promise(resolve => { finishUnlock = resolve; });
  item.locked = false; item.locks = []; return true;
};
photos[0].locked = true;
const slow = run("showImageAt(0)");
assert.equal(state.imageTargetIndex, 0);
assert.equal(await run("showImageAt(3)"), true);
finishUnlock();
assert.equal(await slow, false);
assert.equal(state.currentImageIndex, 3);
assert.equal(preview.src, "/media/d?preview=1&v=updated");
assert.ok(releases.includes("media:a"));

// A failed/newly locked byte request checks current access once and recovers;
// a repeated network/decode failure stays an error instead of a retry loop.
context.ensureContentUnlocked = async (_, item) => { accessCalls.push(item.id); return true; };
const beforeRecovery = accessCalls.length;
await preview.onerror();
assert.equal(accessCalls.length, beforeRecovery + 1);
await preview.onerror();
assert.equal(accessCalls.length, beforeRecovery + 1);
assert.match(document.getElementById("image-load-status").textContent, /加载失败/);

// Preloads are bounded, skip locked images, use current grants, and retry a
// failed download. Saving data disables speculative neighbours.
run("clearImagePreloads()");
photos[0].locked = false;
run(`contentViewGrants.set('media:test',{token:'${"a".repeat(64)}',expiresAt:Date.now()+10000,owner:'media:test'});`);
run("warmImagePreview(state.imageSequence[0])");
const firstWarm = loads.at(-1);
assert.match(firstWarm.src, /v=updated&grants=/);
firstWarm.onerror();
assert.equal(state.preloadedImages.size, 0);
run("state.imageSequence.forEach(photo => warmImagePreview(photo))");
assert.equal(state.preloadedImages.size, 3);
const count = loads.length;
photos[1].locked = true;
run("warmImagePreview(state.imageSequence[1])");
assert.equal(loads.length, count);
run("clearImagePreloads()");
context.navigator.connection = { saveData: true };
state.currentImageIndex = 2;
run("preloadAdjacentImages()");
assert.equal(state.preloadedImages.size, 0);

// Refreshing media access preserves the preview's cache/version key.
context.api = async () => ({ id: "versioned", locked: false, locks: [], canDownload: false });
const versioned = { id: "versioned", previewUrl: "/media/versioned?preview=1&v=2026-10-05" };
assert.equal(await realEnsure("media", versioned), true);
assert.equal(versioned.previewUrl, "/media/versioned?preview=1&v=2026-10-05");
assert.equal(versioned.downloadUrl, "");

// Article insertion configures lazy decoding before nodes enter the document.
context.enhanceArticleLinks = () => {};
run(html.slice(html.indexOf("    const queuedReaderImages ="), html.indexOf("    const IMAGE_ZOOM_MIN")));
run(`renderReaderBody('<p>正文</p>', {content:{id:'article',coverUrl:'/media/cover?preview=1'}})`);
const cover = document.querySelector("#reader-body").firstElementChild;
assert.equal(cover.tagName, "IMG");
assert.equal(cover.getAttribute("role"), "button");
assert.equal(cover.nextElementSibling.textContent, "正文");
run(`renderReaderBody('<p><img src="/media/cover"></p>', {content:{id:'article',coverUrl:'/media/cover?preview=1'}})`);
assert.equal(document.querySelectorAll("#reader-body img").length, 1);
run(`renderReaderBody('<img src="/media/versioned" alt="test">',{content:{id:'article',inlineMedia:[]}})`);
const inline = document.querySelector("#reader-body img");
assert.equal(inline.getAttribute("loading"), "lazy");
assert.equal(inline.getAttribute("decoding"), "async");
assert.match(inline.src, /preview=1/);

// Real click/keyboard events on reader images open the existing viewer at the
// clicked image. A surrounding article link must not steal the click.
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
run("contentViewGrants.clear()");
run(`renderReaderBody('<a href="https://example.test/other"><img src="/media/first?v=article" alt="第一张"></a><img src="/media/second?download=1" alt="第二张">', {content:{id:'clickable',inlineMedia:[]}})`);
const articleImages = [...document.querySelectorAll("#reader-body img")];
dialog.open = false;
articleImages[1].click(); await settle();
assert.equal(dialog.open, true);
assert.equal(state.currentImageIndex, 1);
assert.equal(state.imageSequence.length, 2);
assert.equal(preview.src, "/media/second?preview=1");
assert.equal(state.imageSequence[1].canDownload, false);
assert.equal(state.imageSequence[1].downloadUrl, "");
let linkClicks = 0;
articleImages[0].parentElement.addEventListener("click", () => { linkClicks++; });
articleImages[0].click(); await settle();
assert.equal(linkClicks, 0);
assert.equal(state.currentImageIndex, 0);
assert.equal(preview.src, "/media/first?v=article&preview=1");
const key = new document.defaultView.Event("keydown", { bubbles: true, cancelable: true });
Object.defineProperty(key, "key", { value: "Enter" });
articleImages[1].dispatchEvent(key); await settle();
assert.equal(key.defaultPrevented, true);
assert.equal(state.currentImageIndex, 1);

// WebViews without native lazy loading start only two visible image requests.
let observer;
context.IntersectionObserver = class {
  constructor(callback) { observer = this; this.callback = callback; this.observed = new Set(); }
  observe(image) { this.observed.add(image); }
  unobserve(image) { this.observed.delete(image); }
  disconnect() { this.observed.clear(); }
  update(images, isIntersecting) { this.callback(images.map(target => ({ target, isIntersecting }))); }
};
context.setTimeout = setTimeout;
context.clearTimeout = clearTimeout;
context.AbortController = AbortController;
context.readerAbort = new AbortController();
const reader = document.getElementById("reader-dialog");
reader.open = true;
run(`renderReaderBody(Array.from({length: 16},(_, i) => '<img src="/media/p' + i + '">').join(''), { content: { id: 'photos' }, signal: readerAbort.signal })`);
const largeArticle = [...document.querySelectorAll("#reader-body img")];
assert.ok(largeArticle.every(image => !image.hasAttribute("src")));
observer.update(largeArticle.slice(0, 4), true);
assert.equal(largeArticle.filter(image => image.hasAttribute("src")).length, 2);
observer.update([largeArticle[2]], false);
largeArticle[0].dispatchEvent(new document.defaultView.Event("load"));
assert.equal(largeArticle[2].hasAttribute("src"), false);
assert.equal(largeArticle[3].hasAttribute("src"), true);
largeArticle[1].dispatchEvent(new document.defaultView.Event("error"));
const retryImage = document.querySelector("#reader-body .reader-image-retry");
assert.match(retryImage.textContent, /图片加载失败/);
assert.equal(largeArticle[1].hasAttribute("src"), false);
retryImage.click();
assert.equal(largeArticle[1].isConnected, true);
assert.match(largeArticle[1].src, /preview=1/);
assert.equal(largeArticle[15].hasAttribute("src"), false);
context.readerAbort.abort();
assert.equal(largeArticle[3].hasAttribute("src"), false);
assert.equal(observer.observed.size, 0);
assert.equal(run("loadingReaderImages.size"), 0);

// A deferred or failed comments request cannot hold the article open on its
// loading screen. An abort stops an old request from repainting the reader.
reader.close = () => { reader.open = false; reader.removeAttribute("open"); };
reader.close();
reader.showModal = () => { reader.open = true; reader.setAttribute("open", ""); };
context.empty = text => { const p = document.createElement("p"); p.textContent = text; return p; };
context.contentTimeLabels = () => ({ published: "", updated: "" });
let failComments;
context.api = path => path.includes("/api/comments")
  ? new Promise((resolve, reject) => { failComments = reject; })
  : Promise.resolve({ id: "photos", title: "多图文章", body_html: "<p>先显示正文</p>" });
run(html.slice(html.indexOf("    let readerLoad ="), html.indexOf("    async function sendReaction(")));
await run("openContent('photos')");
assert.match(document.getElementById("reader-body").textContent, /先显示正文/);
assert.match(document.getElementById("comment-list").textContent, /正在读取评论/);
failComments(new Error("fixture network timeout"));
await settle();
assert.match(document.getElementById("reader-body").textContent, /先显示正文/);
assert.match(document.getElementById("comment-list").textContent, /评论暂时无法读取/);

// The photo layer handles edge gestures and delegated system back without
// closing the article underneath it. Pinch gestures are ignored by dismissal.
context.window = { innerWidth: 390 };
run(html.slice(html.indexOf('    const imageDialog = document.getElementById("image-dialog");'), html.indexOf("    function stopResourcePlayback(")));
dialog.showModal = () => { dialog.open = true; dialog.setAttribute("open", ""); };
dialog.close = () => { dialog.open = false; dialog.removeAttribute("open"); };
dialog.showModal();
assert.equal(run("window.xyjDismissReaderDialog()"), true);
assert.equal(reader.open, true);
assert.equal(dialog.open, false);
const touch = (type, touches, changedTouches = []) => {
  const event = new document.defaultView.Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { touches, changedTouches });
  dialog.querySelector(".image-stage").dispatchEvent(event);
};
const point = (clientX, clientY) => ({ identifier: 2, clientX, clientY });
dialog.showModal();
touch("touchstart", [point(45, 150)]);
touch("touchend", [], [point(178, 151)]);
assert.equal(dialog.open, true);
touch("touchstart", [point(20, 150), point(75, 152)]);
touch("touchend", [], [point(160, 151)]);
assert.equal(dialog.open, true);
touch("touchstart", [point(377, 151)]);
touch("touchend", [], [point(220, 154)]);
assert.equal(reader.open, true);
assert.equal(dialog.open, false);
console.log("Photo preview, bounded article requests, independent comments and edge-swipe dismissal passed");
