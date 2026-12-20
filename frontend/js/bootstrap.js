(async function () {
  const mounts = Array.from(document.querySelectorAll("[data-partial]"));
  await Promise.all(mounts.map(async function (mount) {
    const response = await fetch("/partials/" + mount.dataset.partial + ".html", { cache: "no-store" });
    if (!response.ok) {
      throw new Error("โหลดส่วน " + mount.dataset.partial + " ไม่สำเร็จ (" + response.status + ")");
    }
    mount.innerHTML = await response.text();
  }));

  const application = document.createElement("script");
  application.src = "/js/app.js?v=20261220g";
  application.onerror = function () {
    showLoadError("โหลดสคริปต์ของระบบไม่สำเร็จ");
  };
  document.body.appendChild(application);
})().catch(function (error) {
  showLoadError(error.message || "โหลดหน้าเว็บไม่สำเร็จ");
});

function showLoadError(message) {
  const error = document.createElement("div");
  error.setAttribute("role", "alert");
  error.style.cssText = "position:fixed;inset:16px 16px auto;z-index:9999;padding:14px 18px;border-radius:10px;color:#7f1d1d;background:#fee2e2;font:14px sans-serif";
  error.textContent = message + " กรุณาโหลดหน้าใหม่หรือติดต่อผู้ดูแลระบบ";
  document.body.appendChild(error);
}
