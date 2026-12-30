    /* ---------- 10. AI 聊天气泡与 LaTeX 公式排版。 ---------- */
    function atChatEnd(messages) {
      return messages.scrollHeight - messages.scrollTop - messages.clientHeight <= 3;
    }

    function addBubble(role, text) {
      const bubble = document.createElement("div");
      bubble.className = "bubble " + role;
      bubble.textContent = text;
      const messages = document.getElementById("chat-messages");
      const follow = role === "user" || atChatEnd(messages);
      messages.append(bubble);
      if (follow) messages.scrollTop = messages.scrollHeight;
      return bubble;
    }

    // 只排版已闭合的数学片段，保留原文和用户正在查看的横向位置。
    async function typesetAiBubble(bubble) {
      const parts = Array.from(bubble.querySelectorAll("[data-math-pending]"));
      if (!parts.length) return;
      parts.forEach(part => part.removeAttribute("data-math-pending"));
      try {
        if (window.xyjLoadMath && !await window.xyjLoadMath()) return;
        await window.MathJax?.startup?.promise;
        await window.MathJax?.typesetPromise?.(parts);
      } catch (error) {
        console.warn("公式排版失败，已保留原始文字", error);
      }
    }

    // 每次只扫描最后一个未完成片段。用文本节点接收模型输出，避免当作 HTML 执行。
    function chatWriter(bubble, follow = () => {}) {
      const tail = document.createTextNode("");
      bubble.append(tail);
      const closed = /\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$\$[\s\S]*?\$\$/g;
      let pendingMath = Promise.resolve();
      let buffer = "";
      let frame = 0;
      function flush() {
        frame = 0;
        if (!buffer) return;
        tail.appendData(buffer);
        buffer = "";
        const text = tail.data;
        let offset = 0;
        for (const match of text.matchAll(closed)) {
          const formula = document.createElement("span");
          formula.className = match[0].startsWith("\\(") ? "ai-inline-math" : "ai-display-math";
          formula.dataset.mathPending = "";
          formula.textContent = match[0];
          tail.before(text.slice(offset, match.index), formula);
          offset = match.index + match[0].length;
        }
        if (offset) {
          tail.data = text.slice(offset);
          pendingMath = pendingMath.then(() => typesetAiBubble(bubble)).then(follow);
        }
        follow();
      }
      return {
        append(chunk) {
          buffer += chunk;
          if (!frame) frame = requestAnimationFrame(flush);
        },
        finish() {
          cancelAnimationFrame(frame);
          flush();
        },
      };
    }

    async function streamAiAnswer(question, bubble, signal, receive, follow) {
      const response = await fetch("/api/ai?stream=1", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "text/plain", "X-AI-End": "nul" },
        body: JSON.stringify({ question }),
        signal,
      });
      if (!response.ok) {
        const raw = await response.text();
        let message = "请求失败（" + response.status + "）";
        try { message = JSON.parse(raw)?.error || message; } catch {}
        throw new Error(message);
      }
      const messages = bubble.parentElement;
      let pinned = messages && atChatEnd(messages);
      const writer = chatWriter(bubble, follow || (() => {
        if (pinned && bubble === messages.lastElementChild) messages.scrollTop = messages.scrollHeight;
      }));
      const unpin = () => { pinned = false; };
      if (!follow) {
        messages?.addEventListener("touchstart", unpin, { passive: true });
        messages?.addEventListener("wheel", unpin, { passive: true });
      }
      let received = false;
      const framed = response.headers.get("X-AI-End") === "nul";
      function consume(text) {
        if (signal?.aborted) return true;
        const end = framed ? text.indexOf("\0") : -1;
        const chunk = end < 0 ? text : text.slice(0, end);
        if (chunk) {
          if (chunk.trim()) received = true;
          receive?.(chunk);
          writer.append(chunk);
        }
        return end >= 0;
      }
      const reader = response.body?.getReader?.();
      const cancel = () => reader?.cancel().catch(() => {});
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        if (reader) {
          const decoder = new TextDecoder();
          while (!signal?.aborted) {
            const { done, value } = await reader.read();
            if (consume(decoder.decode(value, { stream: !done }))) {
              cancel();
              break;
            }
            if (done) {
              if (framed) throw new Error("连接中断");
              break;
            }
          }
        } else {
          const text = await response.text();
          if (!consume(text) && framed) throw new Error("连接中断");
        }
        if (!received && !signal?.aborted) throw new Error("AI 没有返回内容");
      } catch (error) {
        if (signal?.aborted || !received) throw error;
        consume("\n\n[连接中断，已保留收到的部分回答。]");
      } finally {
        signal?.removeEventListener("abort", cancel);
        messages?.removeEventListener("touchstart", unpin);
        messages?.removeEventListener("wheel", unpin);
        writer.finish();
      }
    }

    function createConversation() {
      const messages = document.getElementById("chat-messages");
      const input = document.getElementById("chat-input");
      const form = input.form;
      const send = form.querySelector("button[type=submit]");
      const idleLabel = send.textContent;
      const status = document.getElementById("chat-status");
      const greeting = messages.firstElementChild;
      const toolbar = document.createElement("div");
      toolbar.className = "chat-tools";
      toolbar.innerHTML = '<button type="button" data-archive>归档</button><button type="button" data-history>历史记录</button><button type="button" data-clear>清空</button>';
      messages.before(toolbar);
      const archive = toolbar.querySelector("[data-archive]");
      const history = toolbar.querySelector("[data-history]");
      const clear = toolbar.querySelector("[data-clear]");
      const latest = document.createElement("button");
      latest.type = "button";
      latest.className = "chat-latest";
      latest.textContent = "回到底部 ↓";
      latest.hidden = true;
      toolbar.prepend(latest);
      const dialog = document.createElement("dialog");
      dialog.className = "chat-history-dialog";
      document.body.append(dialog);
      let key = "";
      let entries = [];
      let request = null;
      let saveTimer = 0;
      let follow = true;
      let previousTop = 0;
      let away = false;

      function pin() {
        if (!follow || !messages.clientHeight) return;
        messages.scrollTop = messages.scrollHeight;
        previousTop = messages.scrollTop;
        latest.hidden = true;
      }
      function pause() {
        follow = false;
        latest.hidden = messages.scrollHeight <= messages.clientHeight;
      }
      function resume() {
        away = false;
        follow = true;
        pin();
      }
      // 在浏览器接管触摸滚动前即停跟，惯性滑动和 touchcancel 都不能解除停跟。
      messages.addEventListener("touchstart", pause, { passive: true });
      messages.addEventListener("pointerdown", pause, { passive: true });
      messages.addEventListener("wheel", event => { if (event.deltaY < 0) pause(); }, { passive: true });
      messages.addEventListener("scroll", () => {
        const top = messages.scrollTop;
        if (top < previousTop - 1 && !atChatEnd(messages)) pause();
        if (!follow) {
          if (!atChatEnd(messages)) {
            away = true;
            latest.hidden = false;
          } else if (away && top > previousTop) {
            follow = true;
            away = false;
            latest.hidden = true;
          }
        }
        previousTop = top;
      }, { passive: true });
      latest.onclick = resume;
      new ResizeObserver(pin).observe(messages);

      function controls() {
        send.disabled = false;
        send.textContent = request ? "停止" : idleLabel;
        send.classList.toggle("chat-stop", !!request);
        send.setAttribute("aria-label", request ? "停止输出" : idleLabel);
        archive.disabled = clear.disabled = !!request || !entries.length;
      }
      function save() {
        clearTimeout(saveTimer);
        saveTimer = 0;
        if (!key) return;
        try {
          if (entries.length) localStorage.setItem(key, JSON.stringify(entries));
          else localStorage.removeItem(key);
        } catch {
          status.textContent = "本机存储不足，当前对话未能保存。";
        }
      }
      function render(items, target) {
        for (const item of items) {
          const node = document.createElement("div");
          node.className = item.role === "user" ? "bubble user" : "bubble ai";
          node.dataset.noTranslate = "";
          target.append(node);
          if (item.role === "user") node.textContent = item.text;
          else {
            const writer = chatWriter(node, target === messages ? pin : undefined);
            writer.append(item.text);
            writer.finish();
          }
        }
      }
      function resetView() {
        window.SiteAgent?.clearChatResources?.();
        messages.replaceChildren(greeting);
        input.value = "";
        status.textContent = "";
        controls();
        resume();
      }
      function syncAccount() {
        const id = hasFullAccess() && state.auth.user?.id;
        const next = id ? "xyj.chat.v1." + id : "";
        if (key === next) return;
        if (request) stop();
        if (saveTimer) save();
        key = next;
        entries = [];
        if (dialog.open) dialog.close();
        dialog.replaceChildren();
        resetView();
        if (!key) return;
        try {
          const saved = JSON.parse(localStorage.getItem(key) || "[]");
          entries = saved.filter(item => item && typeof item.text === "string");
          render(entries, messages);
          controls();
          resume();
        } catch { status.textContent = "无法读取本机对话。"; }
      }
      function resetCurrent() {
        entries = [];
        resetView();
        save();
      }
      function archives() {
        return JSON.parse(localStorage.getItem(key + ".history") || "[]");
      }
      function showDialog(title, confirmLabel, action) {
        dialog.innerHTML = '<h3></h3><div class="chat-archive-body"></div><footer><button type="button" class="btn ghost"></button></footer>';
        dialog.querySelector("h3").textContent = title;
        const footer = dialog.querySelector("footer");
        const close = footer.firstElementChild;
        close.textContent = action ? "取消" : "关闭";
        close.onclick = () => dialog.close();
        if (action) {
          const confirm = document.createElement("button");
          confirm.type = "button";
          confirm.className = "btn";
          confirm.textContent = confirmLabel;
          confirm.onclick = () => { dialog.close(); action(); };
          footer.append(confirm);
        }
        dialog.showModal();
        return dialog.querySelector(".chat-archive-body");
      }
      archive.onclick = () => {
        try {
          const list = archives();
          list.unshift({ date: Date.now(), entries });
          localStorage.setItem(key + ".history", JSON.stringify(list));
          resetCurrent();
          status.textContent = "已归档到本机历史记录。";
        } catch { status.textContent = "归档失败，当前对话已保留。请检查本机存储空间。"; }
      };
      clear.onclick = () => {
        showDialog("清空当前对话？", "确认清空", resetCurrent).textContent =
          "清空后将开始新对话，当前内容无法恢复。已归档的历史记录会保留。";
      };
      history.onclick = () => {
        const body = showDialog("本机历史记录");
        let list;
        try { list = archives(); } catch { body.textContent = "无法读取本机历史记录。"; return; }
        if (!list.length) body.textContent = "还没有归档的对话。";
        for (const record of list) {
          const row = document.createElement("details");
          const title = document.createElement("summary");
          title.textContent = new Date(record.date).toLocaleString() + " · " + record.entries[0].text.slice(0, 48);
          row.append(title);
          row.addEventListener("toggle", () => {
            if (row.open && row.childElementCount === 1) render(record.entries, row);
          });
          body.append(row);
        }
      };
      window.addEventListener("pagehide", () => { if (saveTimer) save(); });
      document.addEventListener("visibilitychange", () => {
        if (document.hidden && saveTimer) save();
      });
      function finish(job, notice = "") {
        if (request !== job) return;
        clearTimeout(job.timer);
        job.bubble?.classList.remove("streaming");
        request = null;
        status.textContent = notice;
        controls();
        save();
      }
      function stop(notice = "已停止输出") {
        const job = request;
        if (!job) return;
        job.controller.abort();
        if (job.answer && !job.answer.text) {
          entries.pop();
          job.bubble.remove();
        }
        finish(job, notice);
      }
      async function submit(renderResources) {
        syncAccount();
        if (request) { stop(); return; }
        if (!hasFullAccess()) { showAuthLock("ai"); return; }
        const question = input.value.trim();
        if (!question) return;
        const job = { controller: new AbortController() };
        request = job;
        const signal = job.controller.signal;
        function heartbeat() {
          clearTimeout(job.timer);
          job.timer = setTimeout(() => {
            if (request === job) stop("等待回答超时，已保留收到的内容。");
          }, 95000);
        }
        heartbeat();
        controls();
        input.value = "";
        addBubble("user", question).dataset.noTranslate = "";
        entries.push({ role: "user", text: question });
        save();
        resume();
        try {
          if (renderResources) {
            status.textContent = "正在理解指令并查找资源…";
            const result = await api("/api/agent", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ question }), signal,
            });
            if (request !== job) return;
            if (result.mode === "resources") {
              renderResources(result, messages, status);
              const titles = result.items?.map(item => item.title) || [];
              entries.push({ role: "ai", text: titles.length ? "找到的资源\n" + titles.join("\n") : "未找到匹配的资源。" });
              return;
            }
          }
          heartbeat();
          status.textContent = "AI 正在生成回答…";
          job.answer = { role: "ai", text: "" };
          entries.push(job.answer);
          job.bubble = addBubble("ai", "");
          job.bubble.dataset.noTranslate = "";
          job.bubble.classList.add("streaming");
          await streamAiAnswer(question, job.bubble, signal, chunk => {
            if (request !== job) return;
            job.answer.text += chunk;
            heartbeat();
            if (!saveTimer) saveTimer = setTimeout(save, 500);
          }, () => { if (job.bubble === messages.lastElementChild) pin(); });
        } catch (error) {
          if (request !== job) return;
          const text = "暂时无法完成：" + (error.message || "请求失败");
          if (!job.answer) {
            addBubble("ai", text);
            entries.push({ role: "ai", text });
          } else if (!job.answer.text) {
            job.bubble.textContent = job.answer.text = text;
          }
        } finally {
          finish(job);
        }
      }
      controls();
      return { submit, syncAccount };
    }
    const chatConversation = createConversation();
