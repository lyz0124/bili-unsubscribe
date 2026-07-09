// background.js — 状态机 + 消息中枢（Firefox MV2，持久 background page）
"use strict";

const state = {
  scanning: false,
  listTabId: null,
  viewerTabId: null,
  prefetchTabId: null,
  prefetchUrl: null,
  queue: [], // 当前页待处理 UP（队首为下一个要查看的）
  history: [], // 已处理 UP：{ up, action: 'unfollow' | 'continue' }
  current: null, // 当前正在查看的 UP
  csrf: "",
  pageNo: 1,
  pageTotal: null,
  globalTotal: null,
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
  const pagePart = `第 ${state.pageNo} 页 · 本页剩余 ${state.queue.length} 位`;
  if (state.globalTotal != null) {
    return `${pagePart} · 共 ${state.globalTotal} 位`;
  }
  return pagePart;
}

function sendShow() {
  if (!state.scanning || state.viewerTabId == null || !state.current) return;
  sendToViewer({
    type: "show",
    name: state.current.name,
    progress: buildProgress(),
  }).catch(() => {});
}

function sendStatus(text, isError) {
  sendToViewer({ type: "status", text: text || "", isError: !!isError }).catch(
    () => {}
  );
}

// ---------- 标签页管理 ----------
async function openUser(up) {
  let tabToClose = null;

  if (state.prefetchTabId != null && state.prefetchUrl === up.url) {
    // 把预缓存标签页提升为当前查看标签
    tabToClose = state.viewerTabId;
    state.viewerTabId = state.prefetchTabId;
    state.prefetchTabId = null;
    state.prefetchUrl = null;
    await browser.tabs.update(state.viewerTabId, { active: true });
    sendShow(); // 该标签此前已在后台加载完成
  } else {
    // 没有可用预缓存：直接新建查看标签（show 会在 onUpdated 加载完成后发送）
    const tab = await browser.tabs.create({ url: up.url, active: true });
    tabToClose = state.viewerTabId;
    state.viewerTabId = tab.id;
  }

  // 预缓存下一位（队首）
  if (state.queue.length > 0) {
    const nextUp = state.queue[0];
    const tab = await browser.tabs.create({
      url: nextUp.url,
      active: false,
    });
    state.prefetchTabId = tab.id;
    state.prefetchUrl = nextUp.url;
  } else {
    state.prefetchTabId = null;
    state.prefetchUrl = null;
  }

  // 关闭上一个查看标签
  if (tabToClose != null && tabToClose !== state.viewerTabId) {
    await browser.tabs.remove(tabToClose).catch(() => {});
  }
}

// 取下一个 UP：本页队列空了就翻页
async function showNext() {
  if (state.queue.length === 0) {
    let page;
    try {
      page = await sendToList({ type: "gotoNext" });
    } catch (e) {
      page = null;
    }
    if (!page || page.users.length === 0 || !page.hasNext) {
      await finish("遍历完成 🎉");
      return;
    }
    state.queue = page.users;
    state.pageNo++;
  }
  const up = state.queue.shift();
  state.current = up;
  await openUser(up);
}

// 当查看标签加载完成时，显示控制条
browser.tabs.onUpdated.addListener((tabId, info) => {
  if (!state.scanning) return;
  if (tabId === state.viewerTabId && info.status === "complete") {
    sendShow();
  }
});

// ---------- B站关注接口（act: 1=关注, 2=取消关注） ----------
// 参数对照 sample_user_space 中站点实际发出的请求（多字段，缺字段可能直接失败）
async function biliModify(uid, act, csrf) {
  const body = new URLSearchParams({
    fid: String(uid),
    act: String(act),
    re_src: "11",
    gaia_source: "web_main",
    spmid: "333.1387.0.0",
    extend_content: JSON.stringify({ entity: "user", entity_id: String(uid) }),
    csrf,
  });
  const url =
    "https://api.bilibili.com/x/relation/modify?statistics=" +
    encodeURIComponent(JSON.stringify({ appId: 100, platform: 5 }));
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
  console.warn("[bili-traverse] modify failed:", data);
  return false;
}

// ---------- 动作 ----------
async function onAction(action) {
  if (!state.current) return;
  const up = state.current;
  if (action === "unfollow") {
    // 1) 优先点击关注列表里的「已关注」按钮（原地重渲染，响应可靠，且不用动主页）
    let listOk = false;
    try {
      const r = await sendToList({ type: "unfollowCard", uid: up.uid });
      listOk = !!(r && r.ok);
    } catch (e) {
      listOk = false;
    }
    if (listOk) {
      sendStatus(`✓ 已取消关注 @${up.name}`, false);
      state.history.push({ up, action });
      await showNext();
      return;
    }
    // 2) 兜底：点击 UP 主页上的「取消关注」按钮
    let domOk = false;
    try {
      const r = await sendToViewer({ type: "clickUnfollow" });
      domOk = !!(r && r.ok);
    } catch (e) {
      domOk = false;
    }
    if (domOk) {
      sendStatus(`✓ 已取消关注 @${up.name}`, false);
      state.history.push({ up, action });
      await showNext();
      return;
    }
    // 3) 兜底：直接调接口（参数已对齐站点实际请求）
    let apiOk = false;
    try {
      apiOk = await biliModify(up.uid, 2, state.csrf);
    } catch (e) {
      sendStatus(`✗ 取关出错：${e.message}（可再次按下取消关注重试）`, true);
      return;
    }
    if (apiOk) {
      sendStatus(`✓ 已取消关注(接口) @${up.name}`, false);
      state.history.push({ up, action });
      await showNext();
      return;
    }
    // 都失败：停留当前 UP，等待用户再次按下取消关注
    sendStatus(
      `✗ 取消关注失败 @${up.name}（可再次按下取消关注重试）`,
      true
    );
    return;
  } else {
    // 继续关注：无接口调用，直接前进
    state.history.push({ up, action });
    await showNext();
  }
}

async function onUndo() {
  if (state.history.length === 0) {
    sendStatus("已在最前，无法返回", true);
    return;
  }
  const e = state.history.pop();
  if (e.action === "unfollow") {
    // 撤销取关 → 重新关注
    try {
      const ok = await biliModify(e.up.uid, 1, state.csrf);
      sendStatus(
        ok ? `↩ 已撤销取消关注 @${e.up.name}` : `↩ 重新关注失败 @${e.up.name}`,
        !ok
      );
    } catch (err) {
      sendStatus(`↩ 重新关注出错：${err.message}`, true);
    }
  } else {
    sendStatus(`↩ 返回上一个 @${e.up.name}`);
  }
  // 把该 UP 放回队首，重新打开其主页（forward 继续时不会遗漏）
  state.queue.unshift(e.up);
  state.current = e.up;
  await openUser(e.up);
}

// ---------- 开始 / 停止 ----------
async function startScan(msg, sender) {
  if (state.scanning) return;
  if (!sender.tab) return;
  state.scanning = true;
  state.listTabId = sender.tab.id;
  state.csrf = msg.csrf || "";
  state.pageNo = 1;
  state.queue = [];
  state.history = [];
  state.current = null;
  state.viewerTabId = null;
  state.prefetchTabId = null;
  state.prefetchUrl = null;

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
  state.queue = page.users;
  if (page.total) {
    state.pageTotal = page.total.pages;
    state.globalTotal = page.total.users;
  }
  sendToList({ type: "setScanning", scanning: true }).catch(() => {});
  await showNext();
}

async function clearScan(keepViewer) {
  state.scanning = false;
  if (state.prefetchTabId != null) {
    await browser.tabs.remove(state.prefetchTabId).catch(() => {});
  }
  state.prefetchTabId = null;
  state.prefetchUrl = null;
  if (state.listTabId != null) {
    sendToList({ type: "setScanning", scanning: false }).catch(() => {});
  }
  if (!keepViewer && state.viewerTabId != null) {
    await browser.tabs.remove(state.viewerTabId).catch(() => {});
  }
  state.queue = [];
  state.history = [];
  state.current = null;
  state.listTabId = null;
  state.viewerTabId = null;
}

async function stop() {
  if (!state.scanning) return;
  sendStatus("已停止", false);
  await clearScan(true); // 保留当前查看标签，方便继续浏览
}

async function finish(reason) {
  if (!state.scanning) return;
  sendStatus(reason || "遍历完成", false);
  await clearScan(true); // 保留最后一个查看标签
}

// ---------- 消息入口 ----------
browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg.type) {
    case "start":
      startScan(msg, sender);
      return;
    case "continue":
      onAction("continue");
      return;
    case "unfollow":
      onAction("unfollow");
      return;
    case "undo":
      onUndo();
      return;
    case "stop":
      stop();
      return;
    case "getScanState":
      sendResponse({ scanning: state.scanning });
      return true;
  }
});
