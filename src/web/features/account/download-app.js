(() => {
  const open = document.getElementById("download-app");
  if (!open || document.documentElement.hasAttribute("data-android-app")) return;
  const dialog = document.getElementById("download-app-dialog");
  const description = document.getElementById("download-app-description");
  const confirm = document.getElementById("confirm-apk");
  let downloadUrl, pending;

  async function checkRelease() {
    pending?.abort();
    const request = pending = new AbortController();
    const timer = setTimeout(() => request.abort(), 12000);
    downloadUrl = null;
    description.textContent = "正在获取 Android 安装包信息…";
    confirm.textContent = "确认下载";
    confirm.disabled = true;
    try {
      const response = await fetch("/api/android/update?package=cn.com.xingyueji.reader", {
        cache: "no-store", signal: request.signal
      });
      if (!response.ok) throw new Error();
      const { release } = await response.json();
      if (!release || release.packageName !== "cn.com.xingyueji.reader" ||
          !/^\/api\/android\/releases\/[a-f0-9-]{36}\/apk$/.test(release.downloadUrl) ||
          !(release.bytes > 0)) throw new Error();
      if (pending !== request) return;
      downloadUrl = release.downloadUrl;
      const size = (release.bytes / 1048576).toFixed(1);
      description.textContent = `Android 安装包（APK）\n版本 ${release.versionName} · ${size} MB`;
    } catch {
      if (pending !== request) return;
      description.textContent = "暂时无法获取安装包，请稍后重试。";
      confirm.textContent = "重试";
    } finally {
      clearTimeout(timer);
      if (pending === request) confirm.disabled = false;
    }
  }

  open.addEventListener("click", () => {
    if (dialog.open) return;
    dialog.showModal();
    checkRelease();
  });
  dialog.addEventListener("close", () => {
    pending?.abort();
    pending = null;
    downloadUrl = null;
  });
  document.getElementById("cancel-apk").addEventListener("click", () => dialog.close());
  confirm.addEventListener("click", () => {
    if (dialog.classList.contains("is-closing")) return;
    if (!downloadUrl) return checkRelease();
    confirm.disabled = true;
    const link = document.createElement("a");
    link.href = downloadUrl;
    link.download = "Xingyueji-Android.apk";
    dialog.append(link);
    link.click();
    link.remove();
    dialog.close();
  });
})();
