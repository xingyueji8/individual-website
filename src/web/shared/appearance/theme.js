/* 夜览偏好可选 light、dark 或 system。data-theme 只保存当前实际配色。 */
(function initializeXingyuejiTheme() {
  "use strict";

  const STORAGE_KEY = "xyj_theme_preference";
  const LEGACY_SCHEDULE_KEY = "xyj_theme_schedule";
  const root = document.documentElement;
  const device = globalThis.navigator || {};
  const agent = `${device.userAgent || ""} ${device.platform || ""}`;
  // Harmony/ArkWeb identify newer devices; Huawei browsers also cover older
  // Android-compatible UAs. Unavailable local fonts fall back to system-ui.
  root.dataset.platformFont = /HarmonyOS|OpenHarmony|ArkWeb|HongMeng|HUAWEI|HuaweiBrowser|\bohos\b/i.test(agent)
    ? "harmony" : /iPhone|iPad|iPod|Macintosh|MacIntel|Mac OS X/i.test(agent) ? "apple" : "default";
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

  function legacyScheduledTheme() {
    let start = "22:00";
    let end = "07:00";
    try {
      const parsed = JSON.parse(localStorage.getItem(LEGACY_SCHEDULE_KEY) || "{}");
      const validTime = (value) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(value || ""));
      if (validTime(parsed.start)) start = parsed.start;
      if (validTime(parsed.end)) end = parsed.end;
    } catch { /* 使用旧版默认时间完成一次性迁移。 */ }

    const minutes = (value) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
    const startMinutes = minutes(start);
    const endMinutes = minutes(end);
    const now = new Date();
    const current = now.getHours() * 60 + now.getMinutes();
    const dark = startMinutes === endMinutes
      ? true
      : startMinutes < endMinutes
        ? current >= startMinutes && current < endMinutes
        : current >= startMinutes || current < endMinutes;
    return dark ? "dark" : "light";
  }

  function normalizePreference(value) {
    if (value === "dark" || value === "light" || value === "system") return value;
    if (value === "scheduled") return legacyScheduledTheme();
    return root.dataset.themeDefault === "dark" ? "dark" : "light";
  }

  function readSavedPreference() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      const preference = normalizePreference(saved);
      return { preference, migrated: saved !== null && saved !== preference };
    } catch {
      return { preference: normalizePreference(null), migrated: false };
    }
  }

  function updateControls(theme) {
    const enabled = theme === "dark";
    document.querySelectorAll("[data-theme-follow]").forEach((input) => {
      input.checked = root.dataset.themePreference === "system";
    });
    document.querySelectorAll("[data-theme-switch]").forEach((control) => {
      control.classList.toggle("is-on", enabled);
      control.dataset.themeState = enabled ? "on" : "off";
    });
    document.querySelectorAll("[data-theme-switch-button]").forEach((button) => {
      button.classList.toggle("is-on", enabled);
      button.setAttribute("aria-checked", String(enabled));
      button.title = enabled ? "关闭夜览模式" : "打开夜览模式";
    });
  }

  function apply(value, options = {}) {
    const preference = normalizePreference(value);
    const resolved = preference === "system" ? (systemDark.matches ? "dark" : "light") : preference;
    root.dataset.themePreference = preference;
    root.dataset.theme = resolved;
    root.style.colorScheme = resolved;

    if (options.persist) {
      try { localStorage.setItem(STORAGE_KEY, preference); } catch { /* 隐私模式可能禁止写入。 */ }
    }
    updateControls(resolved);
    if (options.announce !== false) {
      window.dispatchEvent(new CustomEvent("xyjthemechange", {
        detail: { preference, resolved },
      }));
    }
    return { preference, resolved };
  }

  function installControls() {
    root.dataset.themeReady = "true";
    updateControls(root.dataset.theme);
    document.querySelectorAll("[data-theme-follow]").forEach((input) => {
      input.addEventListener("change", () => {
        apply(input.checked ? "system" : root.dataset.theme, { persist: true });
      });
    });
    document.querySelectorAll("[data-theme-switch-button]").forEach((button) => {
      button.addEventListener("click", (event) => {
        if (event.isTrusted && typeof device.vibrate === "function") {
          try { device.vibrate(18); } catch { /* 设备关闭触感时仍可切换配色。 */ }
        }
        apply(root.dataset.theme === "dark" ? "light" : "dark", { persist: true });
      });
    });
  }

  const initial = readSavedPreference();
  apply(initial.preference, { announce: false, persist: initial.migrated });
  function refreshSystemTheme() {
    const next = systemDark.matches ? "dark" : "light";
    if (root.dataset.themePreference === "system" && root.dataset.theme !== next) apply("system");
  }
  if (systemDark.addEventListener) systemDark.addEventListener("change", refreshSystemTheme);
  else if (systemDark.addListener) systemDark.addListener(refreshSystemTheme);
  window.addEventListener("pageshow", refreshSystemTheme);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshSystemTheme();
  });
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY) return;
    apply(event.newValue);
  });
  document.addEventListener("DOMContentLoaded", installControls, { once: true });

  window.XYJTheme = Object.freeze({
    apply: (preference) => apply(preference, { persist: true }),
    current: () => ({
      preference: root.dataset.themePreference || "light",
      resolved: root.dataset.theme || "light",
    }),
  });
})();
