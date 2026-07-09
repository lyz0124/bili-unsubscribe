// content_user.js — 注入 UP 主页 (space.bilibili.com/<uid>，非 /relation/ 路径)
// 负责：在被 background 标记为「当前查看用户」时，显示悬浮控制条（进度+昵称+继续关注/取消关注/停止）。
(function () {
  "use strict";

  const FOLLOW_PATH = "/relation/follow";

  function isFollowPage() {
    return location.pathname.includes(FOLLOW_PATH);
  }

  let bar = null;

  function ensureBar() {
    if (bar) return bar;
    bar = document.createElement("div");
    bar.className = "bili-traverse-bar";
    bar.style.display = "none";
    bar.innerHTML = `
      <div class="bili-traverse-bar__title"></div>
      <div class="bili-traverse-bar__progress"></div>
      <div class="bili-traverse-bar__btns">
        <button class="bili-traverse-bar__keep">继续关注</button>
        <button class="bili-traverse-bar__unfollow">取消关注</button>
        <button class="bili-traverse-bar__stop">停止</button>
      </div>
      <div class="bili-traverse-bar__status"></div>
    `;
    document.body.appendChild(bar);

    bar
      .querySelector(".bili-traverse-bar__keep")
      .addEventListener("click", () => send("continue"));
    bar
      .querySelector(".bili-traverse-bar__unfollow")
      .addEventListener("click", () => send("unfollow"));
    bar
      .querySelector(".bili-traverse-bar__stop")
      .addEventListener("click", () => send("stop"));
    return bar;
  }

  function send(type) {
    // 防止重复点击
    const btns = bar ? bar.querySelectorAll("button") : [];
    btns.forEach((b) => (b.disabled = true));
    setTimeout(() => btns.forEach((b) => (b.disabled = false)), 1500);
    browser.runtime.sendMessage({ type }).catch(() => {});
  }

  function show(name, progress) {
    const b = ensureBar();
    b.querySelector(".bili-traverse-bar__title").textContent = "@" + name;
    b.querySelector(".bili-traverse-bar__progress").textContent = progress || "";
    b.querySelector(".bili-traverse-bar__status").textContent = "";
    b.querySelector(".bili-traverse-bar__status").className =
      "bili-traverse-bar__status";
    b.style.display = "block";
  }

  function setStatus(text, isError) {
    if (!bar) return;
    const s = bar.querySelector(".bili-traverse-bar__status");
    s.textContent = text || "";
    s.className = "bili-traverse-bar__status" + (isError ? " bili-traverse-err" : "");
  }

  function hide() {
    if (bar) bar.style.display = "none";
  }

  browser.runtime.onMessage.addListener((msg, sender) => {
    if (isFollowPage()) return; // 列表页不显示控制条
    if (msg.type === "show") {
      show(msg.name, msg.progress);
    } else if (msg.type === "status") {
      setStatus(msg.text, msg.isError);
    } else if (msg.type === "hide") {
      hide();
    }
  });
})();
