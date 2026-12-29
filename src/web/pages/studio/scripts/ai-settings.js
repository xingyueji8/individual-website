const studioAI = (() => {
  const endpoint = "/api/admin/ai-settings";
  const form = document.getElementById("assistant-config");
  const el = name => document.getElementById("assistant-" + name);
  const key = el("key");
  const provider = el("provider");
  const model = el("model");
  const feedback = el("feedback");
  let saved;
  let generation = 0;

  function selectProvider() {
    const option = saved.providers.find(item => item.id === provider.value);
    const custom = option.id !== "default";
    const reuse = saved.hasKey && option.id === saved.provider;
    model.value = reuse ? saved.model : option.model;
    model.readOnly = !custom;
    model.required = custom;
    key.value = "";
    key.disabled = !custom;
    key.required = custom && !reuse;
    key.placeholder = reuse ? "已配置，留空沿用现有密钥" : "输入此服务商的密钥";
    el("credentials").hidden = !custom;
    el("endpoint").textContent = "接口地址 " + option.base;
    el("hint").textContent = saved.canStoreKey
      ? "密钥在服务端加密保存。切换服务商并保存会删除原密钥。"
      : "请先在 Worker 的 Secrets 中配置 AI_CONFIG_SECRET。";
    feedback.textContent = "";
  }

  function render(data) {
    saved = data;
    clear(provider);
    data.providers.forEach(item => provider.add(new Option(item.name, item.id)));
    provider.value = saved.provider;
    el("enabled").checked = saved.enabled;
    selectProvider();
    el("current").textContent = [saved.enabled ? "使用中" : "已停用",
      provider.selectedOptions[0].textContent, model.value].join(" · ");
    markStudioClean(form);
  }

  async function request(action) {
    const loading = action === "load";
    const testing = action === "test";
    const reset = action === "reset";
    if (!loading && !saved) return;
    if (loading && studioDirtyForms.has(form) && !confirm("放弃未保存的配置并重新读取？")) return;
    const input = loading ? null : {
      revision: saved.revision, enabled: reset ? true : el("enabled").checked,
      provider: reset ? "default" : provider.value, model: reset ? "" : model.value.trim(),
      key: reset ? "" : key.value.trim()
    };
    if (reset && !confirm("恢复云端默认配置、启用助手，并删除在这里保存的密钥？")) return;
    if (!loading && !testing && !reset && saved.hasKey &&
        (input.provider !== saved.provider || input.key) && !confirm("保存后将替换或清除原密钥，确定继续？")) return;
    const current = ++generation;
    el("reload").disabled = true;
    form.querySelector("fieldset").disabled = true;
    feedback.textContent = loading ? "读取中…" : testing ? "正在测试连接…" : "保存中…";
    try {
      const data = await api(endpoint + (testing ? "/test" : ""), loading ? { cache: "no-store" } : {
        method: testing ? "POST" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input)
      });
      if (current !== generation) return;
      if (testing) feedback.textContent = "已收到模型回复。测试不会保存设置。";
      else {
        render(data);
        feedback.textContent = loading ? "" : "已保存，新请求将使用此配置。";
      }
    } catch (error) {
      if (current === generation) feedback.textContent = error.message;
    } finally {
      if (current === generation) {
        el("reload").disabled = false;
        form.querySelector("fieldset").disabled = !saved;
      }
    }
  }

  function leave() {
    generation++;
    key.value = "";
    saved = null;
    markStudioClean(form);
  }

  form.addEventListener("input", () => {
    markStudioDirty(form);
    feedback.textContent = "";
  });
  provider.addEventListener("change", selectProvider);
  form.addEventListener("submit", event => { event.preventDefault(); request("save"); });
  el("test").onclick = () => { if (form.reportValidity()) request("test"); };
  el("reset").onclick = () => request("reset");
  el("reload").onclick = () => request("load");
  window.addEventListener("pagehide", () => { key.value = ""; });
  return { load: () => request("load"), leave };
})();
