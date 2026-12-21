async function checkSession() {
  try {
    const session = await api("/api/admin/session", { cache: "no-store" });
    if (session.viaMember) {
      document.getElementById("logout").dataset.member = "true";
      document.getElementById("logout").textContent = "退出账号";
    }
  } catch (error) {
    if (error.status === 403) {
      location.replace("/");
      return;
    }
    document.getElementById("login-shell").classList.remove("hidden");
    return;
  }
  showStudio();
  await loadAll();
}
function showStudio() {
  document.getElementById("login-shell").classList.add("hidden");
  document.getElementById("studio").classList.remove("hidden");
}
