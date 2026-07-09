// background.js — 状态机 + 消息中枢（Firefox MV2，持久 background page）
"use strict";

const state = {
  scanning: false,
  listTabId: null,
  viewerTabId: null,
  prefetchTabId: null,
  prefetchIndex: -1,
  users: [], // 当前页用户
  idx: 0, // 当前页内下标
  csrf: "",
  pageNo: 1,
  pageTotal: null,
  globalTotal: null,
  globalIndex: 0, // 全局已处理计数（含当前）
};

// ---------- 与 content script 通信 ----------
function sendToList(msg) {
  if (state.listTabId == null) return Promise.reject("no list tab");
  return browser.tabs.sendMessage(state.listTabId, msg);
}

function sendToViewer(msg) {
  if (state.viewerTabId == null) return Promise.reject("no viewer");
  return browser.tabs.sendMessage(state.viewerTabId, msg);
}

// ---------- 进度文本 ----------
function buildProgress() {
  const pagePart = `第 ${state.pageNo} 页 · 本页第 ${state.idx + 1}/${state.users.length} 位`;
  if (state.globalTotal != null) {
    return `${pagePart} · 共 ${state.globalTotal} 位`;
  }
  return pagePart;
}

function sendShow() {
  if (!state.scanning || state.viewerTabId == null) return;
  const u = state.users[state.idx];
  sendToViewer({
    type: "show",
    name: u ? u.name : "",
    progress: buildProgress(),
  }).catch(() => {});
}

function sendStatus(text, isError) {
  sendToViewer({ type: "status", text: text || "", isError: !!isError }).catch(
    () => {}
  );
}

// ---------- 标签页管理 ----------
async function openPrefetch(i) {
  if (i < state.users.length) {
    const tab = await browser.tabs.create({
      url: state.users[i].url,
      active: false,
    });
    state.prefetchTabId = tab.id;
    state.prefetchIndex = i;
  } else {
    state.prefetchTabId = null;
    state.prefetchIndex = -1;
  }
}

async function openUser(i) {
  let tabToClose = null;

  if (state.prefetchTabId != null && state.prefetchIndex === i) {
    // 把预缓存标签页提升为当前查看标签
    tabToClose = state.viewerTabId;
    state.viewerTabId = state.prefetchTabId;
    state.prefetchTabId = null;
    await browser.tabs.update(state.viewerTabId, { active: true });
    sendShow(); // 该标签此前已在后台加载完成
  } else {
    // 没有可用预缓存：直接新建查看标签（show 会在 onUpdated 加载完成后发送）
    const tab = await browser.tabs.create({
      url: state.users[i].url,
      active: true,
    });
    tabToClose = state.viewerTabId;
    state.viewerTabId = tab.id;
  }

  // 预缓存下一位
  state.prefetchIndex = i + 1;
  await openPrefetch(i + 1);

  // 关闭上一个查看标签
  if (tabToClose != null && tabToClose !== state.viewerTabId) {
    await browser.tabs.remove(tabToClose).catch(() => {});
  }
}

// 当查看标签加载完成时，显示控制条
browser.tabs.onUpdated.addListener((tabId, info) => {
  if (!state.scanning) return;
  if (tabId === state.viewerTabId && info.status === "complete") {
    sendShow();
  }
});

// ---------- 推进 ----------
async function advance() {
  state.idx++;
  state.globalIndex++;
  if (state.idx < state.users.length) {
    await openUser(state.idx);
    return;
  }
  // 当前页遍历完 → 翻页
  let page;
  try {
    page = await sendToList({ type: "gotoNext" });
  } catch (e) {
    page = null;
  }
  if (!page || page.users.length === 0 || !page.hasNext) {
    await finish("已到末页，遍历完成 🎉");
    return;
  }
  state.users = page.users;
  state.pageNo++;
  state.idx = 0;
  await openUser(0);
}

// ---------- 取消关注（B站 API） ----------
async function biliUnfollow(uid, csrf) {
  const url = "https://api.bilibili.com/x/relation/modify";
  const body = new URLSearchParams({ fid: String(uid), act: "2", csrf });
  const res = await fetch(url, {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: "https://space.bilibili.com",
    },
    body: body.toString(),
  });
  const data = await res.json();
  if (data && data.code === 0) return true;
  console.warn("[bili-traverse] unfollow failed:", data);
  return false;
}

async function onUnfollow() {
  const u = state.users[state.idx];
  if (!u) {
    await advance();
    return;
  }
  try {
    const ok = await biliUnfollow(u.uid, state.csrf);
    if (ok) sendStatus(`✓ 已取消关注 @${u.name}`, false);
    else sendStatus(`✗ 取消关注失败 @${u.name}（请手动处理）`, true);
  } catch (e) {
    sendStatus(`✗ 取关出错：${e.message}`, true);
  }
  await advance();
}

async function onContinue() {
  await advance();
}

// ---------- 开始 / 停止 ----------
async function startScan(msg, sender) {
  if (state.scanning) return;
  if (!sender.tab) return;
  state.scanning = true;
  state.listTabId = sender.tab.id;
  state.csrf = msg.csrf || "";
  state.pageNo = 1;
  state.idx = 0;
  state.globalIndex = 0;
  state.viewerTabId = null;
  state.prefetchTabId = null;
  state.prefetchIndex = -1;

  let page;
  try {
    page = await sendToList({ type: "getPage" });
  } catch (e) {
    page = null;
  }
  if (!page || page.users.length === 0) {
    state.scanning = false;
    return;
  }
  state.users = page.users;
  if (page.total) {
    state.pageTotal = page.total.pages;
    state.globalTotal = page.total.users;
  }
  sendToList({ type: "setScanning", scanning: true }).catch(() => {});
  await openUser(0);
}

async function stop(reason) {
  if (!state.scanning) return;
  state.scanning = false;
  // 关闭预缓存标签（保留当前查看标签，方便用户继续浏览）
  if (state.prefetchTabId != null) {
    await browser.tabs.remove(state.prefetchTabId).catch(() => {});
  }
  state.prefetchTabId = null;
  state.prefetchIndex = -1;
  if (state.listTabId != null) {
    sendToList({ type: "setScanning", scanning: false }).catch(() => {});
  }
  sendStatus(reason || "已停止", false);
  state.users = [];
  state.idx = 0;
  state.listTabId = null;
}

async function finish(reason) {
  state.scanning = false;
  if (state.prefetchTabId != null) {
    await browser.tabs.remove(state.prefetchTabId).catch(() => {});
  }
  state.prefetchTabId = null;
  state.prefetchIndex = -1;
  if (state.listTabId != null) {
    sendToList({ type: "setScanning", scanning: false }).catch(() => {});
  }
  sendStatus(reason || "遍历完成", false);
  // 保留 viewer 标签，方便用户最后浏览
  state.users = [];
  state.idx = 0;
  state.listTabId = null;
}

// ---------- 消息入口 ----------
browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg.type) {
    case "start":
      startScan(msg, sender);
      return;
    case "continue":
      onContinue();
      return;
    case "unfollow":
      onUnfollow();
      return;
    case "stop":
      stop("已停止");
      return;
    case "getScanState":
      sendResponse({ scanning: state.scanning });
      return true;
  }
});
