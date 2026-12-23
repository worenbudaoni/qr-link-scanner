/*
 * popup.js
 * Popup UI logic: scan tab screenshot, start region selection, image files (drop / pick / paste),
 * render results, copy/open links and keep recent history.
 */
(() => {
  "use strict";

  const $ = (sel) => document.querySelector(sel);

  const scanTabBtn = $("#scanTabBtn");
  const regionBtn = $("#regionBtn");
  const dropZone = $("#dropZone");
  const fileInput = $("#fileInput");
  const statusRow = $("#statusRow");
  const statusText = $("#statusText");
  const resultPanel = $("#resultPanel");
  const historyList = $("#historyList");
  const clearHistoryBtn = $("#clearHistoryBtn");

  const SESSION_FRESH_MS = 10 * 60 * 1000;
  const HISTORY_LIMIT = 10;

  let busy = false;
  let history = [];

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function isRestrictedUrl(url) {
    if (!url) return true;
    if (/^(chrome|edge|about|devtools|view-source|chrome-extension|moz-extension|opera|brave|vivaldi):/i.test(url)) return true;
    if (/^https:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com)/i.test(url)) return true;
    return false;
  }

  function kindInfo(kind) {
    if (kind === "http") return { label: "网址链接", chip: "chip-http", dot: "dot-http" };
    if (kind === "scheme") return { label: "URI 链接", chip: "chip-scheme", dot: "dot-scheme" };
    return { label: "文本内容", chip: "chip-text", dot: "dot-text" };
  }

  function formatTime(ts) {
    const d = new Date(ts);
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  }

  function setBusy(on, text) {
    busy = on;
    scanTabBtn.disabled = on;
    regionBtn.disabled = on;
    statusRow.hidden = !on;
    if (text) statusText.textContent = text;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (err) {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        return ok;
      } catch (e) {
        return false;
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Result rendering                                                    */
  /* ------------------------------------------------------------------ */

  function renderResult(payload) {
    resultPanel.hidden = false;
    resultPanel.textContent = "";

    const head = el("div", "result-head");
    const source = el("span", "result-source", payload.source ? `来源：${payload.source}` : "");

    if (!payload.ok) {
      head.appendChild(el("span", "chip chip-err", "未识别"));
      head.appendChild(source);
      resultPanel.appendChild(head);
      resultPanel.appendChild(el("div", "result-box error", payload.error || "未识别到二维码"));
      return;
    }

    const r = payload.result || {};
    const kind = r.kind || "text";
    const info = kindInfo(kind);
    head.appendChild(el("span", `chip ${info.chip}`, info.label));
    head.appendChild(source);
    resultPanel.appendChild(head);

    const display = r.url || r.text || "";
    const box = el("div", "result-box");
    if (kind === "http" || kind === "scheme") {
      const a = el("a", "url", display);
      a.href = "#";
      a.title = "点击打开";
      a.addEventListener("click", (e) => {
        e.preventDefault();
        openUrlFromPopup(display, feedback);
      });
      box.appendChild(a);
    } else {
      box.textContent = r.text || "";
    }
    resultPanel.appendChild(box);

    if (kind === "text") {
      resultPanel.appendChild(el("div", "result-hint", "该二维码不包含网址，已按纯文本显示，可复制后自行使用。"));
    } else if (kind === "scheme") {
      resultPanel.appendChild(el("div", "result-hint", "这是应用自定义链接：可能唤起本机 App，无法打开时可复制到对应应用中。"));
    }

    const actions = el("div", "result-actions");
    const feedback = el("div", "feedback");

    const makeCopyButton = (textToCopy, label) => {
      const btn = el("button", "btn btn-ghost", label);
      btn.type = "button";
      btn.addEventListener("click", async () => {
        const ok = await copyText(textToCopy);
        btn.textContent = ok ? "已复制 ✓" : "复制失败";
        if (ok) {
          setTimeout(() => {
            if (btn.isConnected) btn.textContent = label;
          }, 1500);
        }
      });
      return btn;
    };

    if (kind === "http" || kind === "scheme") {
      const openBtn = el("button", "btn btn-primary", kind === "http" ? "打开链接" : "尝试打开");
      openBtn.type = "button";
      openBtn.addEventListener("click", () => openUrlFromPopup(display, feedback));
      actions.appendChild(openBtn);
      actions.appendChild(makeCopyButton(display, kind === "scheme" ? "复制链接" : "复制"));
    } else {
      actions.appendChild(makeCopyButton(r.text || "", "复制文本"));
    }

    resultPanel.appendChild(actions);
    resultPanel.appendChild(feedback);
  }

  async function openUrlFromPopup(url, feedback) {
    if (feedback) feedback.textContent = "";
    try {
      const parsed = new URL(url);
      if (!/^(https?|mailto|tel):$/.test(parsed.protocol)) throw new Error("unsupported scheme");
      await chrome.tabs.create({ url });
      window.close();
    } catch (err) {
      if (feedback) feedback.textContent = "无法直接打开该链接，请复制后在浏览器中打开。";
    }
  }

  async function commitPayload(payload, options) {
    const saveHistory = !options || options.saveHistory !== false;
    renderResult(payload);
    try {
      await chrome.storage.session.set({ lastResult: payload });
    } catch (err) {
      /* session storage is optional */
    }
    if (payload.ok && payload.result && saveHistory) {
      try {
        const stored = await chrome.storage.local.get({ history: [] });
        const items = Array.isArray(stored.history) ? stored.history : [];
        const item = {
          text: payload.result.text,
          url: payload.result.url,
          kind: payload.result.kind,
          source: payload.source || "",
          time: payload.time || Date.now(),
        };
        const next = [item, ...items.filter((h) => !(h.text === item.text && h.url === item.url))].slice(0, HISTORY_LIMIT);
        await chrome.storage.local.set({ history: next });
        history = next;
        renderHistory();
      } catch (err) {
        console.warn("[qr-scanner] failed to save history", err);
      }
    }
  }

  function errorPayload(message, source) {
    return { ok: false, result: null, error: message, source, time: Date.now() };
  }

  function successPayload(decoded, source) {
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

  async function showDecoded(decoded, source) {
    if (!decoded) {
      await commitPayload(
        errorPayload(`未在${source}中识别到二维码。请确保二维码清晰完整、包含四周白边，或放大后重新尝试。`, source),
        { saveHistory: false }
      );
      return;
    }
    await commitPayload(successPayload(decoded, source));
  }

  /* ------------------------------------------------------------------ */
  /* Actions                                                             */
  /* ------------------------------------------------------------------ */

  async function scanCurrentTab() {
    if (busy) return;
    setBusy(true, "正在截取当前页面并识别…");
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) throw new Error("未找到当前标签页");
      if (isRestrictedUrl(tab.url)) {
        throw new Error("当前页面不支持截图扫描（浏览器内置页面或受保护页面），请切换到普通网页后重试。");
      }
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
      const decoded = await QrDecoder.decodeDataUrl(dataUrl);
      setBusy(false);
      await showDecoded(decoded, "当前页面截图");
    } catch (err) {
      setBusy(false);
      await commitPayload(
        errorPayload((err && err.message) || "截图识别失败，请重试。", "当前页面截图"),
        { saveHistory: false }
      );
    }
  }

  async function startRegionScan() {
    if (busy) return;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab) throw new Error("未找到当前标签页");
      if (isRestrictedUrl(tab.url)) {
        throw new Error("当前页面不支持框选扫描（浏览器内置页面或受保护页面），请切换到普通网页后重试。");
      }
      const res = await chrome.runtime.sendMessage({ type: "START_REGION_SCAN" });
      if (!res || !res.ok) throw new Error("无法启动框选扫描，请重试。");
      window.close();
    } catch (err) {
      await commitPayload(
        errorPayload((err && err.message) || "无法启动框选扫描，请重试。", "框选区域"),
        { saveHistory: false }
      );
    }
  }

  async function handleFile(file) {
    if (busy || !file) return;
    if (!/^image\//i.test(file.type || "")) {
      await commitPayload(errorPayload("请选择图片文件（PNG / JPG / WebP / BMP 等）。", "本地图片"), {
        saveHistory: false,
      });
      return;
    }
    setBusy(true, "正在识别图片…");
    try {
      // Yield once so the spinner paints before the synchronous decode starts.
      await new Promise((resolve) => setTimeout(resolve, 16));
      const decoded = await QrDecoder.decodeBlob(file);
      setBusy(false);
      await showDecoded(decoded, "本地图片");
    } catch (err) {
      setBusy(false);
      await commitPayload(
        errorPayload("图片读取失败：" + ((err && err.message) || "格式不受支持"), "本地图片"),
        { saveHistory: false }
      );
    }
  }

  /* ------------------------------------------------------------------ */
  /* History                                                             */
  /* ------------------------------------------------------------------ */

  function renderHistory() {
    historyList.textContent = "";
    clearHistoryBtn.hidden = history.length === 0;
    if (!history.length) {
      historyList.appendChild(
        el("div", "history-empty", "暂无记录。扫描结果会自动保存在这里，方便再次复制或打开。")
      );
      return;
    }
    history.forEach((item) => {
      const row = el("div", "hist-item");
      const kind = item.kind || "text";
      const info = kindInfo(kind);
      row.appendChild(el("span", `hist-dot ${info.dot}`));

      const main = el("div", "hist-main");
      const text = el("div", "hist-text", item.kind === "text" ? item.text : item.url || item.text);
      text.title = text.textContent;
      const meta = el("div", "hist-meta", `${info.label} · ${item.source || "未知来源"} · ${formatTime(item.time)}`);
      main.appendChild(text);
      main.appendChild(meta);

      if (kind === "http" || kind === "scheme") {
        main.classList.add("clickable");
        main.title = "点击打开链接";
        main.addEventListener("click", () => openUrlFromPopup(item.url));
      }
      row.appendChild(main);

      const copyBtn = el("button", "hist-btn", "复制");
      copyBtn.type = "button";
      copyBtn.addEventListener("click", async () => {
        const value = kind === "text" ? item.text : item.url || item.text;
        const ok = await copyText(value);
        copyBtn.textContent = ok ? "已复制" : "失败";
        setTimeout(() => {
          if (copyBtn.isConnected) copyBtn.textContent = "复制";
        }, 1200);
      });
      row.appendChild(copyBtn);

      if (kind === "http" || kind === "scheme") {
        const openBtn = el("button", "hist-btn", "打开");
        openBtn.type = "button";
        openBtn.addEventListener("click", () => openUrlFromPopup(item.url));
        row.appendChild(openBtn);
      }

      historyList.appendChild(row);
    });
  }

  async function loadHistory() {
    try {
      const stored = await chrome.storage.local.get({ history: [] });
      history = Array.isArray(stored.history) ? stored.history : [];
    } catch (err) {
      history = [];
    }
    renderHistory();
  }

  async function restoreLastResult() {
    try {
      const stored = await chrome.storage.session.get("lastResult");
      const last = stored && stored.lastResult;
      if (last && typeof last.time === "number" && Date.now() - last.time < SESSION_FRESH_MS) {
        renderResult(last);
      }
    } catch (err) {
      /* ignore */
    }
  }

  /* ------------------------------------------------------------------ */
  /* Events                                                              */
  /* ------------------------------------------------------------------ */

  scanTabBtn.addEventListener("click", scanCurrentTab);
  regionBtn.addEventListener("click", startRegionScan);

  dropZone.addEventListener("click", () => {
    if (!busy) fileInput.click();
  });
  dropZone.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && !busy) {
      e.preventDefault();
      fileInput.click();
    }
  });

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = "";
    await handleFile(file);
  });

  let dragDepth = 0;
  const hasFiles = (e) => {
    const types = e.dataTransfer && e.dataTransfer.types;
    return !!types && Array.from(types).includes("Files");
  };

  dropZone.addEventListener("dragenter", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    dropZone.classList.add("dragover");
  });
  dropZone.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    dropZone.classList.add("dragover");
  });
  dropZone.addEventListener("dragleave", (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropZone.classList.remove("dragover");
  });
  dropZone.addEventListener("drop", async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dropZone.classList.remove("dragover");
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    await handleFile(file);
  });

  // Dropping outside the zone must never navigate the popup away.
  window.addEventListener("dragover", (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  window.addEventListener("drop", (e) => {
    if (hasFiles(e)) e.preventDefault();
  });

  document.addEventListener("paste", async (e) => {
    if (busy) return;
    const items = (e.clipboardData && e.clipboardData.items) || [];
    let imageFile = null;
    for (const item of items) {
      if (item.kind === "file" && /^image\//i.test(item.type)) {
        imageFile = item.getAsFile();
        if (imageFile) break;
      }
    }
    if (imageFile) {
      e.preventDefault();
      await handleFile(imageFile);
    } else if (items.length && Array.from(items).every((i) => i.kind === "string")) {
      // Plain text clipboard: tell the user no image was found instead of failing silently.
      await commitPayload(
        errorPayload("剪贴板里没有图片。请先复制图片或截图（如系统截图工具），再按 Ctrl+V 粘贴。", "剪贴板"),
        { saveHistory: false }
      );
    }
  });

  clearHistoryBtn.addEventListener("click", async () => {
    history = [];
    try {
      await chrome.storage.local.set({ history: [] });
    } catch (err) {
      /* ignore */
    }
    renderHistory();
  });

  /* ------------------------------------------------------------------ */
  /* Init                                                                */
  /* ------------------------------------------------------------------ */

  loadHistory();
  restoreLastResult();
})();
