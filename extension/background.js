/*
 * background.js - MV3 service worker.
 * Handles: image context-menu scanning, region-select screenshot flow,
 * session result storage, history, badge feedback and opening links.
 */
importScripts("lib/jsQR.js", "decoder.js");

const MENU_SCAN_IMAGE = "qr-scan-image";
const RESULT_CLEAR_MS = 8000;
const HISTORY_LIMIT = 10;

/** @type {null | {tabId:number, dataUrl:string, windowId:number}} */
let pendingRegion = null;

/* ------------------------------------------------------------------ */
/* Install / context menu                                              */
/* ------------------------------------------------------------------ */

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_SCAN_IMAGE,
      title: "识别图片中的二维码",
      contexts: ["image"],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_SCAN_IMAGE) return;
  scanContextImage(info, tab).catch((err) => {
    console.error("[qr-scanner] context menu failed", err);
  });
});

/* ------------------------------------------------------------------ */
/* Helpers: storage / badge / content script                           */
/* ------------------------------------------------------------------ */

async function saveLastResult(payload) {
  try {
    await chrome.storage.session.set({ lastResult: payload });
  } catch (err) {
    console.warn("[qr-scanner] failed to save lastResult", err);
  }
}

async function storeHistoryItem(item) {
  if (!item || !item.text) return;
  try {
    const stored = await chrome.storage.local.get({ history: [] });
    const history = Array.isArray(stored.history) ? stored.history : [];
    const entry = {
      text: String(item.text),
      url: item.url || "",
      kind: item.kind || "text",
      source: item.source || "",
      time: item.time || Date.now(),
    };
    const next = [
      entry,
      ...history.filter((h) => !(h.text === entry.text && h.url === entry.url)),
    ].slice(0, HISTORY_LIMIT);
    await chrome.storage.local.set({ history: next });
  } catch (err) {
    console.warn("[qr-scanner] failed to save history", err);
  }
}

async function addHistory(payload) {
  if (!payload || !payload.ok || !payload.result) return;
  await storeHistoryItem({
    text: payload.result.text,
    url: payload.result.url,
    kind: payload.result.kind,
    source: payload.source || "",
    time: payload.time || Date.now(),
  });
}

function flashBadge(tabId, ok) {
  if (typeof tabId !== "number") return;
  try {
    chrome.action.setBadgeBackgroundColor({ tabId, color: ok ? "#16a34a" : "#dc2626" });
    chrome.action.setBadgeText({ tabId, text: ok ? "✓" : "!" });
    setTimeout(() => {
      chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
    }, RESULT_CLEAR_MS);
  } catch (err) {
    /* badge is best-effort */
  }
}

function buildPayload(decoded, source) {
  if (!decoded) {
    return {
      ok: false,
      result: null,
      error: "未识别到二维码",
      source,
      time: Date.now(),
    };
  }
  const info = QrDecoder.classifyText(decoded.text);
  return {
    ok: true,
    result: {
      text: decoded.text,
      url: info.url,
      kind: info.kind,
      strategy: decoded.strategy || "",
    },
    error: null,
    source,
    time: Date.now(),
  };
}

/** Make sure content.js is present in the tab and send it a message. */
async function sendToTab(tabId, message, { inject = true } = {}) {
  if (typeof tabId !== "number") throw new Error("无效的标签页");
  if (inject) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content/content.js"] });
  }
  return chrome.tabs.sendMessage(tabId, message);
}

async function presentPayload(tabId, payload) {
  await saveLastResult(payload);
  await addHistory(payload);
  flashBadge(tabId, payload.ok);
  try {
    await sendToTab(tabId, { type: "SHOW_RESULT", payload });
  } catch (err) {
    console.warn("[qr-scanner] cannot show in-page result", err);
  }
}

function isRestrictedUrl(url) {
  if (!url) return true;
  if (/^(chrome|edge|about|devtools|view-source|chrome-extension|moz-extension|opera|brave|vivaldi):/i.test(url)) return true;
  if (/^https:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com)/i.test(url)) return true;
  return false;
}

/* ------------------------------------------------------------------ */
/* Context menu: scan an image on the page                             */
/* ------------------------------------------------------------------ */

async function fetchImageBlob(url) {
  const response = await fetch(url, { credentials: "include" });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.blob();
}

/** Fallback: draw the <img> that was right-clicked from inside the page. */
async function grabImageFromPage(tabId, srcUrl) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: (url) => {
      const img = Array.from(document.images).find((el) => el.currentSrc === url || el.src === url);
      if (!img || !img.naturalWidth) return null;
      const w = Math.min(img.naturalWidth, 4096);
      const h = Math.round((img.naturalHeight * w) / img.naturalWidth);
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL("image/png");
    },
    args: [srcUrl],
  });
  return (results && results[0] && results[0].result) || null;
}

async function decodeImageUrl(srcUrl, tab) {
  if (/^data:image\//i.test(srcUrl)) {
    return QrDecoder.decodeDataUrl(srcUrl);
  }
  // 1) Direct fetch from the service worker (host permissions bypass CORS).
  try {
    const blob = await fetchImageBlob(srcUrl);
    const decoded = await QrDecoder.decodeBlob(blob);
    if (decoded) return decoded;
    // Fetched fine, so no need to try the DOM fallback.
    return null;
  } catch (err) {
    // 2) Fallback: let the page draw its own <img> (works for blob: URLs etc.).
    if (tab && typeof tab.id === "number" && !isRestrictedUrl(tab.url)) {
      try {
        const dataUrl = await grabImageFromPage(tab.id, srcUrl);
        if (dataUrl) return QrDecoder.decodeDataUrl(dataUrl);
      } catch (fallbackErr) {
        console.warn("[qr-scanner] DOM fallback failed", fallbackErr);
      }
    }
    throw new Error("无法读取该图片（可能受跨域或登录保护），可改用弹窗中的「扫描当前页面」或「框选区域」");
  }
}

async function scanContextImage(info, tab) {
  const tabId = tab && tab.id;
  let payload;
  try {
    const decoded = await decodeImageUrl(info.srcUrl, tab);
    payload = buildPayload(decoded, "右键图片");
    if (!payload.ok) payload.error = "未在该图片中识别到二维码";
  } catch (err) {
    payload = {
      ok: false,
      result: null,
      error: (err && err.message) || "识别失败",
      source: "右键图片",
      time: Date.now(),
    };
  }
  if (typeof tabId === "number" && !isRestrictedUrl(tab.url)) {
    await presentPayload(tabId, payload);
  } else {
    await saveLastResult(payload);
    flashBadge(tabId, false);
  }
}

/* ------------------------------------------------------------------ */
/* Region-select screenshot flow                                       */
/* ------------------------------------------------------------------ */

async function startRegionScan() {
  let tab;
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    tab = tabs && tabs[0];
  } catch (err) {
    tab = null;
  }

  if (!tab || typeof tab.id !== "number" || isRestrictedUrl(tab.url)) {
    const payload = {
      ok: false,
      result: null,
      error: "当前页面不支持框选扫描（浏览器内置页面、扩展页和应用商店受保护），请切换到普通网页后重试。",
      source: "框选区域",
      time: Date.now(),
    };
    await saveLastResult(payload);
    flashBadge(tab && tab.id, false);
    return;
  }

  let dataUrl;
  try {
    dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  } catch (err) {
    const payload = {
      ok: false,
      result: null,
      error: "无法截取当前页面：" + ((err && err.message) || "未知错误"),
      source: "框选区域",
      time: Date.now(),
    };
    await saveLastResult(payload);
    flashBadge(tab.id, false);
    return;
  }

  pendingRegion = { tabId: tab.id, windowId: tab.windowId, dataUrl };
  try {
    await sendToTab(tab.id, { type: "SHOW_SELECT_OVERLAY", screenshot: dataUrl });
  } catch (err) {
    pendingRegion = null;
    const payload = {
      ok: false,
      result: null,
      error: "无法在当前页面启动框选：该页面可能不允许扩展注入脚本。",
      source: "框选区域",
      time: Date.now(),
    };
    await saveLastResult(payload);
    flashBadge(tab.id, false);
  }
}

async function handleRegionSelected(message, sender) {
  const pending = pendingRegion;
  const tabId = sender && sender.tab && sender.tab.id;
  if (!pending || tabId !== pending.tabId) return;
  pendingRegion = null;

  let payload;
  try {
    const rect = message.rect || {};
    const viewport = message.viewport || {};
    if (!(rect.w > 0 && rect.h > 0) || !(viewport.w > 0 && viewport.h > 0)) {
      throw new Error("选区无效");
    }

    const blob = QrDecoder.dataUrlToBlob(pending.dataUrl);
    const full = await QrDecoder.imageDataFromBlob(blob, 8192);
    const scaleX = full.width / viewport.w;
    const scaleY = full.height / viewport.h;
    const pad = 10; // include the quiet zone around the selection
    const sx = (rect.x - pad) * scaleX;
    const sy = (rect.y - pad) * scaleY;
    const sw = (rect.w + pad * 2) * scaleX;
    const sh = (rect.h + pad * 2) * scaleY;
    const crop = QrDecoder.cropImageData(full, sx, sy, sw, sh);

    const decoded = QrDecoder.decodeImageData(crop);
    payload = buildPayload(decoded, "框选区域");
    if (!payload.ok) {
      payload.error = "未在所选区域识别到二维码，请重新框选并尽量包含完整的二维码及四周白边。";
    }
  } catch (err) {
    payload = {
      ok: false,
      result: null,
      error: "识别失败：" + ((err && err.message) || "未知错误"),
      source: "框选区域",
      time: Date.now(),
    };
  }

  await presentPayload(tabId, payload);
}

/* ------------------------------------------------------------------ */
/* Misc messages                                                       */
/* ------------------------------------------------------------------ */

async function openUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (!/^(https?|mailto|tel):$/.test(parsed.protocol)) {
      return { ok: false, error: "仅支持打开 http/https/mailto/tel 链接" };
    }
    await chrome.tabs.create({ url: rawUrl });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err && err.message) || "无法打开链接" };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return;

  switch (message.type) {
    case "START_REGION_SCAN":
      // Reply first so the popup can close, then capture (popup is not part of the tab capture).
      sendResponse({ ok: true });
      startRegionScan().catch((err) => console.error("[qr-scanner] region scan failed", err));
      return;

    case "REGION_SELECTED":
      handleRegionSelected(message, sender).catch((err) => {
        console.error("[qr-scanner] region decode failed", err);
      });
      return;

    case "REGION_CANCELLED":
      pendingRegion = null;
      return;

    case "OPEN_URL":
      openUrl(message.url).then(sendResponse);
      return true;

    default:
      return;
  }
});
