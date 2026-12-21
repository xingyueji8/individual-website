    /*
     * 从正文图片地址中识别本站 R2 媒体编号。只有本站 /media/:id 图片才有
     * 可验证的“原片”概念；外部图片可以放大预览，但不会伪造下载地址。
     */
    function mediaIdFromUrl(source) {
      const value = String(source || "").trim();
      if (!value) return null;
      try {
        const url = new URL(value, location.href);
        if (url.origin !== location.origin) return null;
        return url.pathname.match(/^\/media\/([A-Za-z0-9_-]{1,80})$/)?.[1] || null;
      } catch {
        return null;
      }
    }

    /*
     * 只接受明确写出的 http:// 或 https:// 网址。这里不接受 javascript:、data:
     * 或带用户名/密码的伪装地址；同一校验同时用于自动识别、卡片渲染和最终
     * 确认跳转，避免只在某一个入口做检查而被绕过。
     */
    function safeArticleHttpUrl(value) {
      const source = String(value || "").trim();
      if (!/^https?:\/\//i.test(source) || source.length > 2048) return null;
      try {
        const url = new URL(source);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
        return url;
      } catch {
        return null;
      }
    }

    /* 中文或英文句号、逗号经常紧跟在网址后面，它们属于正文而不是网址。 */
    function trimArticleUrlPunctuation(value) {
      let linkText = String(value || "");
      const trailing = /[.,!?;:，。！？；：、》〉】｝）)\]\}]/u;
      while (linkText && trailing.test(linkText.slice(-1))) linkText = linkText.slice(0, -1);
      return linkText;
    }

    function prepareArticleAnchor(anchor, url, label = "") {
      anchor.href = url.href;
      anchor.dataset.articleUrl = url.href;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer external";
      anchor.referrerPolicy = "no-referrer";
      anchor.classList.add("article-smart-link");
      anchor.title = `确认后访问 ${url.hostname}`;
      if (label) anchor.textContent = label;
      return anchor;
    }

    /*
     * 把正文中的纯文本网址转换成安全链接。TreeWalker 只访问文字节点，并跳过
     * 已有链接、代码块和表单内容，因此不会破坏作者写好的 HTML 或代码示例。
     */
    function autoLinkArticleText(root) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const textNodes = [];
      while (walker.nextNode()) textNodes.push(walker.currentNode);

      textNodes.forEach((textNode) => {
        const parent = textNode.parentElement;
        if (!parent || parent.closest("a, code, pre, script, style, textarea, noscript")) return;
        const source = textNode.nodeValue || "";
        const matches = [];
        const urlPattern = /https?:\/\/[^\s<>"'`]+/giu;
        for (let match = urlPattern.exec(source); match; match = urlPattern.exec(source)) {
          const linkText = trimArticleUrlPunctuation(match[0]);
          const url = safeArticleHttpUrl(linkText);
          if (url && linkText) matches.push({ index: match.index, raw: match[0], linkText, url });
        }
        if (!matches.length) return;

        const fragment = document.createDocumentFragment();
        let cursor = 0;
        matches.forEach((match) => {
          fragment.append(document.createTextNode(source.slice(cursor, match.index)));
          const anchor = prepareArticleAnchor(document.createElement("a"), match.url, match.linkText);
          anchor.dataset.articleAutoLink = "true";
          fragment.append(anchor);
          /* 未计入 linkText 的末尾标点会由下一段普通文字切片原样保留。 */
          cursor = match.index + match.linkText.length;
        });
        fragment.append(document.createTextNode(source.slice(cursor)));
        textNode.replaceWith(fragment);
      });
    }

    /*
     * 只有“整段仅一个网址”才提升为预览卡；句子中的网址仍保持行内链接。
     * 卡片只包含浏览器本地解析出的域名与标准地址，不请求外站元数据。
     */
    function promoteStandaloneArticleLinks(root) {
      root.querySelectorAll("p").forEach((paragraph) => {
        const directLinks = Array.from(paragraph.children).filter((child) => child.matches("a.article-smart-link"));
        if (directLinks.length !== 1 || paragraph.querySelectorAll("a.article-smart-link").length !== 1) return;
        const anchor = directLinks[0];
        if (!anchor.textContent.trim() || anchor.querySelector("img, picture, video, audio, svg")) return;
        /* 只有自动识别的纯网址或作者直接把网址作为链接文字时才升级为卡片。 */
        if (anchor.dataset.articleAutoLink !== "true" && !/^https?:\/\//i.test(anchor.textContent.trim())) return;
        const hasOtherContent = Array.from(paragraph.childNodes).some((node) => {
          if (node === anchor) return false;
          return node.nodeType !== Node.TEXT_NODE || Boolean(node.textContent.trim());
        });
        if (hasOtherContent) return;

        const url = safeArticleHttpUrl(anchor.dataset.articleUrl);
        if (!url) return;
        const icon = document.createElement("span"); icon.className = "article-link-icon"; icon.textContent = "↗";
        const copy = document.createElement("span"); copy.className = "article-link-copy";
        const label = document.createElement("span"); label.textContent = "外部链接";
        const host = document.createElement("strong"); host.textContent = url.hostname.replace(/^www\./i, "") || url.origin;
        const address = document.createElement("small"); address.textContent = url.href;
        copy.append(label, host, address);
        const action = document.createElement("span"); action.className = "article-link-action"; action.textContent = "确认后访问";
        anchor.classList.add("article-link-card");
        anchor.setAttribute("aria-label", `确认后访问外部网站 ${host.textContent}`);
        anchor.replaceChildren(icon, copy, action);
        paragraph.replaceWith(anchor);
      });
    }

    function enhanceArticleLinks(root) {
      /* Studio 已经插入的链接与自动识别出的纯文本网址使用同一套安全规则。 */
      root.querySelectorAll("a[href]").forEach((anchor) => {
        const url = safeArticleHttpUrl(anchor.getAttribute("href"));
        if (url) prepareArticleAnchor(anchor, url);
      });
      autoLinkArticleText(root);
      promoteStandaloneArticleLinks(root);
    }

    function showArticleLinkConfirmation(value) {
      const url = safeArticleHttpUrl(value);
      if (!url) return;
      document.getElementById("external-link-host").textContent = url.hostname.replace(/^www\./i, "") || url.origin;
      document.getElementById("external-link-address").textContent = url.href;
      document.getElementById("external-link-continue").href = url.href;
      const dialog = document.getElementById("external-link-dialog");
      if (!dialog.open) dialog.showModal();
    }

    const queuedReaderImages = new Set();
    const loadingReaderImages = new Set();

    function pumpReaderImages() {
      const reader = document.getElementById("reader-dialog");
      for (const task of queuedReaderImages) {
        if (loadingReaderImages.size >= 2) break;
        if (!task.image.isConnected) { queuedReaderImages.delete(task); continue; }
        if (reader?.open && !reader.contains(task.image)) continue;
        queuedReaderImages.delete(task);
        task.start();
      }
    }

    function observeReaderImages(root, pictures, signal) {
      if (!pictures.length) return;
      const tasks = new Map();
      const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const task = tasks.get(entry.target);
          if (!task || loadingReaderImages.has(task) || signal?.aborted) continue;
          if (entry.isIntersecting) queuedReaderImages.add(task);
          else queuedReaderImages.delete(task);
        }
        pumpReaderImages();
      }, { root: root.closest(".reader-scroll, .content-section"), rootMargin: "160px 0px" });

      for (const { image, source, srcset } of pictures) {
        const task = { image, start() {
          observer.unobserve(image);
          loadingReaderImages.add(task);
          let finished = false;
          const finish = (result) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            image.removeEventListener("load", loaded);
            image.removeEventListener("error", failed);
            loadingReaderImages.delete(task);
            tasks.delete(image);
            if (result !== "loaded") {
              image.removeAttribute("srcset");
              image.removeAttribute("src");
            }
            image.classList.remove("reader-image-pending");
            if (result === "failed") {
              const retry = document.createElement("button");
              retry.type = "button";
              retry.className = "btn ghost reader-image-retry";
              retry.textContent = "图片加载失败，点击重试";
              retry.addEventListener("click", (event) => {
                event.preventDefault();
                event.stopPropagation();
                if (signal?.aborted || !retry.isConnected) return;
                retry.replaceWith(image);
                image.classList.add("reader-image-pending");
                tasks.set(image, task);
                queuedReaderImages.add(task);
                pumpReaderImages();
              }, { once: true });
              image.replaceWith(retry);
            }
            pumpReaderImages();
          };
          const loaded = () => {
            if (typeof image.decode !== "function") {
              finish("loaded");
              return;
            }
            image.decode().then(() => finish("loaded"), () => finish(image.naturalWidth ? "loaded" : "failed"));
          };
          const failed = () => finish("failed");
          const timer = setTimeout(failed, 24_000);
          task.cancel = () => finish("cancelled");
          image.addEventListener("load", loaded, { once: true });
          image.addEventListener("error", failed, { once: true });
          image.loading = "eager";
          if (srcset) image.setAttribute("srcset", srcset);
          if (source) image.src = source;
        } };
        tasks.set(image, task);
        observer.observe(image);
      }
      signal?.addEventListener("abort", () => {
        observer.disconnect();
        for (const task of tasks.values()) queuedReaderImages.delete(task);
        for (const task of tasks.values()) task.cancel?.();
        tasks.clear();
      }, { once: true });
    }

    /*
     * 安全地装载文章正文，并把正文中的图片接入与照片专栏相同的大图弹窗。
     * 旧文章可能保存的是 /media/:id 原片地址，所以在节点进入页面前统一改写为
     * ?preview=1；这样游客浏览正文时只会请求压缩预览，不会误取原片。
     */
    function renderReaderBody(html, { root = document.getElementById("reader-body"), content = state.currentContent, signal } = {}) {
      if (signal?.aborted) return;
      const template = document.createElement("template");
      template.innerHTML = html || "<p>暂无正文。</p>";
      if (root.id === "reader-body" && content && content.coverUrl && !content.locked) {
        const coverId = mediaIdFromUrl(content.coverUrl);
        const lead = template.content.firstElementChild;
        const first = lead && (lead.tagName === "IMG" ? lead : lead.querySelector("img:first-child"));
        if (coverId && (!first || mediaIdFromUrl(first.getAttribute("src")) !== coverId)) {
          const cover = template.content.ownerDocument.createElement("img");
          cover.alt = (content.title || "文章") + "的封面";
          cover.setAttribute("src", content.coverUrl);
          template.content.prepend(cover);
        }
      }
      const pictures = [];
      template.content.querySelectorAll("img").forEach((image) => {
        image.setAttribute("loading", "lazy");
        image.setAttribute("decoding", "async");
        let source = image.getAttribute("src") || "";
        const mediaId = mediaIdFromUrl(source);
        if (mediaId) {
          const previewUrl = new URL(source, location.href);
          previewUrl.searchParams.delete("download");
          previewUrl.searchParams.set("preview", "1");
          source = protectedMediaUrl(`${previewUrl.pathname}${previewUrl.search}${previewUrl.hash}`);
          if (androidApp) source = xyjPreviewURL(source, image.alt || content?.title, true);
          image.removeAttribute("srcset");
        }
        const srcset = image.getAttribute("srcset") || "";
        if (typeof IntersectionObserver === "function" && (source || srcset)) {
          image.dataset.readerPreview = source;
          image.removeAttribute("src");
          image.removeAttribute("srcset");
          image.classList.add("reader-image-pending");
          pictures.push({ image, source, srcset });
        } else if (source) image.setAttribute("src", source);
      });

      /*
       * Studio 插入正文的资源只有 type + id。公开页面从当前身份的 bootstrap
       * 中查找元数据并替换为真实卡片；无权访问或已删除的资源不会泄露名称。
       */
      template.content.querySelectorAll(".resource-embed[data-resource-type][data-resource-id]").forEach((placeholder) => {
        const type = placeholder.dataset.resourceType;
        const id = placeholder.dataset.resourceId;
        const item = type === "folder"
          ? null
          : (state.data?.articleAssets || []).find((asset) => asset.id === id && asset.status === "ready");
        const replacement = item
          ? (type === "folder" ? resourceCardForFolder(item) : resourceCardForAsset(item))
          : empty("该资源不存在，或当前账号没有访问权限。");
        placeholder.replaceWith(replacement);
      });

      root.replaceChildren(template.content);
      enhanceArticleLinks(root);
      enhanceReaderImages(root, { content });
      observeReaderImages(root, pictures, signal);
    }

    function enhanceReaderImages(root, { content = state.currentContent } = {}) {
      const images = Array.from(root.querySelectorAll("img"));
      const mediaAccess = new Map((content?.inlineMedia || []).map(item => [item.id, item]));
      const photos = images.map((image, index) => {
        const source = image.dataset.readerPreview || image.getAttribute("src") || image.currentSrc || "";
        const mediaId = mediaIdFromUrl(source);
        const caption = String(image.getAttribute("alt") || image.getAttribute("title") || "").trim();
        const access = mediaAccess.get(mediaId);
        return {
          ...(access || {}), mediaId,
          // 同一张图片可能在一篇文章出现多次，因此预览序列使用“文章 + 位置”作为唯一编号。
          id: `reader-${content?.id || "content"}-${index}`,
          previewUrl: source,
          url: source,
          canDownload: Boolean(access?.canDownload),
          downloadUrl: access?.canDownload && mediaId ? `/media/${encodeURIComponent(mediaId)}?download=1` : "",
          caption,
        };
      });

      images.forEach((image, index) => {
        const photo = photos[index];
        image.classList.add("reader-inline-image");
        image.tabIndex = 0;
        image.setAttribute("role", "button");
        image.setAttribute("aria-label", photo.caption ? `查看图片：${photo.caption}` : "查看文章图片");
        if (!image.title) image.title = "点击放大查看";

        const openPreview = (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!photo.previewUrl && image.currentSrc) photo.previewUrl = photo.url = image.currentSrc;
          if (!photo.previewUrl) return;
          openImage(photo, photos);
        };
        image.addEventListener("click", openPreview);
        image.addEventListener("keydown", (event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          openPreview(event);
        });
      });
    }
