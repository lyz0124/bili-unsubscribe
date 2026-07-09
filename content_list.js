// content_list.js — 注入 B站「关注列表」页 (space.bilibili.com/<uid>/relation/follow)
// 负责：渲染「开始遍历」按钮；抓取当前页用户；点击「下一页」并等待重渲染。
(function () {
  "use strict";

  const FOLLOW_PATH = "/relation/follow";

  function isFollowPage() {
    return location.pathname.includes(FOLLOW_PATH);
  }

  // ---------- DOM 抓取 ----------
  function extractUsers() {
    const cards = Array.from(document.querySelectorAll(".items .item"));
    const users = [];
    for (const card of cards) {
      const avatarA = card.querySelector("a.relation-card-avatar");
      const unameA = card.querySelector("a.relation-card-info__uname");
      if (!avatarA && !unameA) continue;
      const link = avatarA || unameA;
      const href = link.getAttribute("href") || "";
      const m = href.match(/space\.bilibili\.com\/(\d+)/);
      const uid =
        (m && m[1]) ||
        (avatarA && avatarA.getAttribute("data-user-profile-id")) ||
        "";
      if (!uid) continue;
      const name =
        (unameA &&
          (unameA.getAttribute("title") || unameA.textContent.trim())) ||
        uid;
      users.push({ uid, name, url: "https://space.bilibili.com/" + uid });
    }
    return users;
  }

  function findPageBtn(text) {
    const btns = document.querySelectorAll(".vui_pagenation--btn-side");
    for (const b of btns) {
      if (b.textContent.trim() === text) return b;
    }
    return null;
  }

  function hasNext() {
    const btn = findPageBtn("下一页");
    if (!btn) return false;
    if (btn.disabled) return false;
    if (btn.classList.contains("disabled")) return false;
    return true;
  }

  function getTotal() {
    const el = document.querySelector(".vui_pagenation-go__count");
    if (!el) return null;
    const m = el.textContent.match(/共\s*(\d+)\s*页\s*\/\s*(\d+)/);
    if (!m) return null;
    return { pages: parseInt(m[1], 10), users: parseInt(m[2], 10) };
  }

  function firstUid() {
    const a = document.querySelector(".items .item a.relation-card-avatar");
    if (!a) return "";
    const m = (a.getAttribute("href") || "").match(/space\.bilibili\.com\/(\d+)/);
    return m ? m[1] : a.getAttribute("data-user-profile-id") || "";
  }

  // 点击「下一页」后轮询，直到列表重渲染（首卡片 uid 变化或卡片数变化），最多 ~4s
  function gotoNext() {
    const btn = findPageBtn("下一页");
    if (!btn || btn.disabled || btn.classList.contains("disabled")) {
      return Promise.resolve({ users: [], hasNext: false, total: getTotal() });
    }
    const before = firstUid();
    btn.click();
    return new Promise((resolve) => {
      const start = Date.now();
      const timer = setInterval(() => {
        const now = firstUid();
        const count = document.querySelectorAll(".items .item").length;
        const changed = now && now !== before;
        if (changed || Date.now() - start > 4000) {
          clearInterval(timer);
          // 若 4s 超时仍未变化，说明已到末页或加载慢，按 hasNext 判定
          resolve({
            users: extractUsers(),
            hasNext: hasNext(),
            total: getTotal(),
          });
        }
      }, 200);
    });
  }

  // ---------- 取消关注（点击列表卡片里的「已关注」按钮） ----------
  function findCardByUid(uid) {
    const cards = Array.from(document.querySelectorAll(".items .item"));
    return (
      cards.find((card) => {
        const a = card.querySelector("a.relation-card-avatar");
        if (!a) return false;
        const m = (a.getAttribute("href") || "").match(
          /space\.bilibili\.com\/(\d+)/
        );
        const id = (m && m[1]) || a.getAttribute("data-user-profile-id");
        return id === String(uid);
      }) || null
    );
  }

  function cardFollowBtn(card) {
    return (
      card.querySelector(
        ".relation-card-info-option .follow-btn__trigger"
      ) || card.querySelector(".follow-btn__trigger")
    );
  }

  // 若弹出菜单，点击其中的「取消关注」
  function findMenuUnfollow() {
    const items = Array.from(
      document.querySelectorAll(
        ".menu-popover__panel-item, .bili-popover-content [class*='item'], [class*='popover'] [class*='item']"
      )
    );
    return items.find((el) => /取消关注/.test(el.textContent)) || null;
  }

  function unfollowCard(uid) {
    return new Promise((resolve) => {
      const card = findCardByUid(uid);
      if (!card) {
        resolve({ ok: false, reason: "no-card" });
        return;
      }
      const btn = cardFollowBtn(card);
      if (!btn) {
        resolve({ ok: false, reason: "no-btn" });
        return;
      }
      if (!btn.classList.contains("gray")) {
        // 已经不是关注状态
        resolve({ ok: true, reason: "already" });
        return;
      }
      btn.click();
      const start = Date.now();
      const timer = setInterval(() => {
        const c = findCardByUid(uid);
        const b = c && cardFollowBtn(c);
        if (b && !b.classList.contains("gray")) {
          clearInterval(timer);
          resolve({ ok: true });
          return;
        }
        const item = findMenuUnfollow();
        if (item) {
          item.click();
          return; // 继续轮询
        }
        if (Date.now() - start > 4000) {
          clearInterval(timer);
          resolve({ ok: false, reason: "timeout" });
        }
      }, 200);
    });
  }

  // ---------- 「开始遍历」按钮 ----------
  let startBtn = null;
  function buildStartButton() {
    if (startBtn || !isFollowPage()) return;
    startBtn = document.createElement("button");
    startBtn.className = "bili-traverse-start-btn";
    startBtn.textContent = "▶ 开始遍历关注";
    startBtn.addEventListener("click", () => {
      if (startBtn.classList.contains("bili-traverse-scanning")) return;
      const csrf = readCsrf();
      setScanningUI(true);
      browser.runtime.sendMessage({ type: "start", csrf }).catch(() => {});
    });
    document.body.appendChild(startBtn);
  }

  function setScanningUI(scanning) {
    if (!startBtn) return;
    if (scanning) {
      startBtn.classList.add("bili-traverse-scanning");
      startBtn.textContent = "遍历中…（在打开的主页上操作）";
    } else {
      startBtn.classList.remove("bili-traverse-scanning");
      startBtn.textContent = "▶ 开始遍历关注";
    }
  }

  function readCsrf() {
    // bili_jct 存在于 .bilibili.com 的 cookie 中
    const m = document.cookie.match(/bili_jct=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : "";
  }

  // ---------- 消息 ----------
  browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!isFollowPage()) return;
    if (msg.type === "getPage") {
      sendResponse({
        users: extractUsers(),
        hasNext: hasNext(),
        total: getTotal(),
      });
      return true;
    }
    if (msg.type === "gotoNext") {
      gotoNext().then((res) => sendResponse(res));
      return true; // 异步响应
    }
    if (msg.type === "unfollowCard") {
      unfollowCard(msg.uid).then((res) => sendResponse(res));
      return true; // 异步响应
    }
    if (msg.type === "setScanning") {
      setScanningUI(!!msg.scanning);
    }
  });

  // ---------- 初始化 ----------
  if (isFollowPage()) {
    if (document.body) buildStartButton();
    else document.addEventListener("DOMContentLoaded", buildStartButton);
    // 询问 background 当前是否已在遍历（例如刷新后）
    browser.runtime
      .sendMessage({ type: "getScanState" })
      .then((r) => {
        if (r && r.scanning) setScanningUI(true);
      })
      .catch(() => {});
  }
})();
