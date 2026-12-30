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
    function chatWriter(bubble) {
      const messages = bubble.parentElement;
      let follow = atChatEnd(messages);
      let touching = false;
      const tail = document.createTextNode("");
      bubble.append(tail);
      const closed = /\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$\$[\s\S]*?\$\$/g;
      let lastTop = messages.scrollTop;
      function updateFollow() {
        // 自动滚动事件可能晚于下一段增高的内容，只有上滑才暂停跟随。
        if (atChatEnd(messages)) follow = true;
        else if (messages.scrollTop < lastTop) follow = false;
        lastTop = messages.scrollTop;
      }
      function startTouch() { touching = true; }
      function endTouch() { touching = false; updateFollow(); }
      function scrollToEnd() {
        if (!follow || touching || !messages.clientHeight) return;
        messages.scrollTop = messages.scrollHeight;
        lastTop = messages.scrollTop;
      }
      messages.addEventListener("scroll", updateFollow, { passive: true });
      messages.addEventListener("touchstart", startTouch, { passive: true });
      messages.addEventListener("touchend", endTouch);
      messages.addEventListener("touchcancel", endTouch);
      const resize = new ResizeObserver(scrollToEnd);
      resize.observe(bubble);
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
          pendingMath = pendingMath.then(() => typesetAiBubble(bubble));
        }
      }
      return {
        append(chunk) {
          buffer += chunk;
          if (!frame) frame = requestAnimationFrame(flush);
        },
        async finish() {
          cancelAnimationFrame(frame);
          flush();
          // 字体或排版服务迟迟未就绪时，仍可继续提问。
          let timeout;
          await Promise.race([pendingMath, new Promise(resolve => { timeout = setTimeout(resolve, 1500); })]);
          clearTimeout(timeout);
          scrollToEnd();
          resize.disconnect();
          messages.removeEventListener("scroll", updateFollow);
          messages.removeEventListener("touchstart", startTouch);
          messages.removeEventListener("touchend", endTouch);
          messages.removeEventListener("touchcancel", endTouch);
        },
      };
    }

    async function streamAiAnswer(question, bubble, signal) {
      const response = await fetch("/api/ai?stream=1", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "text/plain" },
        body: JSON.stringify({ question }),
        signal,
      });
      if (!response.ok) {
        const raw = await response.text();
        let message = "请求失败（" + response.status + "）";
        try { message = JSON.parse(raw)?.error || message; } catch { if (raw.trim()) message = raw.trim(); }
        throw new Error(message);
      }

      const writer = chatWriter(bubble);
      let answer = "";
      try {
        if (response.body?.getReader) {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          while (true) {
            const { done, value } = await reader.read();
            const chunk = decoder.decode(value, { stream: !done });
            answer += chunk;
            writer.append(chunk);
            if (done) break;
          }
        } else {
          answer = await response.text();
          writer.append(answer);
        }
        if (!answer.trim()) throw new Error("AI 没有返回内容");
        return answer;
      } catch (error) {
        if (!answer.trim() || error.name === "AbortError") throw error;
        writer.append("\n\n[连接中断，已保留收到的部分回答。]");
        return answer;
      } finally {
        await writer.finish();
      }
    }
