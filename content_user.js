// content_user.js — 注入 UP 主页 (space.bilibili.com/<uid>，非 /relation/ 路径)
// 负责：在被 background 标记为「当前查看用户」时，显示悬浮控制条；
//       支持快捷键 1=继续关注 / 2=取消关注 / 3=撤销返回上一个，以及对应按钮。
(function () {
  "use strict";

  const FOLLOW_PATH = "/relation/follow";

  function isFollowPage() {
    return location.pathname.includes(FOLLOW_PATH);
  }

  let bar = null;
  let scanning = false;

  function ensureBar() {
    if (bar) return bar;
    bar = document.createElement("div");
    bar.className = "bili-traverse-bar";
    bar.style.display = "none";
    bar.innerHTML = `
      <div class="bili-traverse-bar__title"></div>
      <div class="bili-traverse-bar__progress"></div>
      <div class="bili-traverse-bar__btns">
        <button class="bili-traverse-bar__keep">继续关注 (1)</button>
        <button class="bili-traverse-bar__unfollow">取消关注 (2)</button>
      </div>
      <div class="bili-traverse-bar__btns bili-traverse-bar__btns2">
        <button class="bili-traverse-bar__undo">↩ 撤销/返回 (3)</button>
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
      .querySelector(".bili-traverse-bar__undo")
      .addEventListener("click", () => send("undo"));
    bar
      .querySelector(".bili-traverse-bar__stop")
      .addEventListener("click", () => send("stop"));
    return bar;
  }

  function send(type) {
    if (!scanning) return;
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
    scanning = true;
  }

  function setStatus(text, isError) {
    if (!bar) return;
    const s = bar.querySelector(".bili-traverse-bar__status");
    s.textContent = text || "";
    s.className = "bili-traverse-bar__status" + (isError ? " bili-traverse-err" : "");
  }

  function hide() {
    scanning = false;
    if (bar) bar.style.display = "none";
  }

  // 点击页面上的「取消关注」按钮（站点自带鉴权，最可靠）
  function findFollowBtn() {
    return (
      document.querySelector(".space-head-follow .space-follow-btn") ||
      document.querySelector(".space-follow-btn.gray") ||
      document.querySelector(".space-follow-btn")
    );
  }

  function isUnfollowed(btn) {
    if (!btn) return false;
    return !btn.classList.contains("gray") && !/已关注/.test(btn.textContent);
  }

  // 若弹出确认框，尝试点击其中的「确定/确认/取消关注」
  function findConfirmBtn() {
    const container = document.querySelector(
      ".v-popconfirm, .bili-popover-content, [class*='popconfirm'], [class*='Popconfirm']"
    );
    if (!container) return null;
    const btns = Array.from(container.querySelectorAll("button"));
    return (
      btns.find((b) => {
        const t = b.textContent.trim();
        return t === "确定" || t === "确认" || t === "取消关注";
      }) || null
    );
  }

  function clickUnfollow() {
    return new Promise((resolve) => {
      const btn = findFollowBtn();
      if (!btn) {
        resolve({ ok: false, reason: "no-button" });
        return;
      }
      if (isUnfollowed(btn)) {
        // 已经不是关注状态
        resolve({ ok: true, reason: "already" });
        return;
      }
      btn.click();
      const start = Date.now();
      const timer = setInterval(() => {
        const b = findFollowBtn();
        if (isUnfollowed(b)) {
          clearInterval(timer);
          resolve({ ok: true });
          return;
        }
        const okBtn = findConfirmBtn();
        if (okBtn) {
          okBtn.click();
          return; // 继续轮询等待状态变化
        }
        if (Date.now() - start > 4000) {
          clearInterval(timer);
          resolve({ ok: false, reason: "timeout" });
        }
      }, 200);
    });
  }

  // 键盘快捷键：仅在遍历中、且焦点不在输入框时生效
  document.addEventListener("keydown", (ev) => {
    if (!scanning) return;
    const t = ev.target;
    if (
      t &&
      (t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        t.isContentEditable)
    ) {
      return;
    }
    if (ev.key === "1") {
      ev.preventDefault();
      send("continue");
    } else if (ev.key === "2") {
      ev.preventDefault();
      send("unfollow");
    } else if (ev.key === "3") {
      ev.preventDefault();
      send("undo");
    }
  });

  browser.runtime.onMessage.addListener((msg) => {
    if (isFollowPage()) return; // 列表页不显示控制条
    if (msg.type === "show") {
      show(msg.name, msg.progress);
    } else if (msg.type === "status") {
      setStatus(msg.text, msg.isError);
    } else if (msg.type === "hide") {
      hide();
    } else if (msg.type === "clickUnfollow") {
      clickUnfollow().then((r) => sendResponse(r));
      return true; // 异步响应
    }
  });
})();
