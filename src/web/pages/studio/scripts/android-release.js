const androidReleaseForm = document.getElementById("android-release-form");
const androidReleaseStatus = document.getElementById("android-release-status");
const androidReleaseSubmit = document.getElementById("android-release-submit");
const androidReleaseEndpoint = "/api/admin/android-release";
let androidReleaseUploading = false;
let androidReleasePolling;

async function loadAndroidRelease() {
  clearTimeout(androidReleasePolling);
  if (androidReleaseUploading) return;
  try {
    const { status, release } = await api(androidReleaseEndpoint);
    const pending = status?.status === "queued";
    const link = document.getElementById("android-release-github");
    link.hidden = !release;
    if (release) link.href = release.githubUrl;
    androidReleaseSubmit.disabled = pending;
    if (pending) {
      androidReleaseStatus.textContent = "已上传，等待 GitHub 验证并发布。";
      androidReleasePolling = setTimeout(() => {
        if (app.currentView === "settings" && !document.hidden) loadAndroidRelease();
      }, 20_000);
    } else if (status?.status === "rejected") {
      androidReleaseStatus.textContent = "发布失败。 " + status.error;
    } else {
      androidReleaseStatus.textContent = release ? "当前推送版本 v" + release.versionName : "暂无推送版本。";
    }
  } catch (error) {
    androidReleaseStatus.textContent = error.message;
  }
}

document.getElementById("android-release-refresh").addEventListener("click", loadAndroidRelease);
androidReleaseForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (androidReleaseUploading) return;
  const apk = document.getElementById("android-release-apk").files[0];
  if (!apk || !/\.apk$/i.test(apk.name) || apk.size > 64 * 1024 * 1024) {
    androidReleaseStatus.textContent = "请选择不超过 64 MB 的 APK 安装包。";
    return;
  }
  androidReleaseUploading = true;
  androidReleaseSubmit.disabled = true;
  androidReleaseStatus.textContent = "正在上传安装包…";
  try {
    await api(androidReleaseEndpoint, { method: "POST",
      headers: { "Content-Type": "application/vnd.android.package-archive",
        "X-Release-Notes": encodeURIComponent(document.getElementById("android-release-notes").value) }, body: apk });
    androidReleaseForm.reset();
  } catch (error) {
    androidReleaseStatus.textContent = error.message;
    androidReleaseSubmit.disabled = false;
    return;
  } finally {
    androidReleaseUploading = false;
  }
  await loadAndroidRelease();
});
