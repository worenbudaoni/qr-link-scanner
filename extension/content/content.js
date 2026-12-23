/*
 * content/content.js
 * Injected on demand by the service worker.
 *  - Shows the full-screen region-selection overlay (with the screenshot as background)
 *  - Shows the in-page result card for right-click image scans and region scans
 */
(() => {
  if (window.__qrLinkScannerContentLoaded) return;
  window.__qrLinkScannerContentLoaded = true;

  const Z_OVERLAY = 2147483647;
  const Z_CARD = 2147483646;
  const CARD_AUTO_CLOSE_MS = 30000;

  let overlayHost = null;
  let overlayCleanup = null;
  let resultHost = null;
  let cardTimer = null;
  let processingHost = null;
  let processingTimer = null;

  const FONT =
    '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

  /* ------------------------------------------------------------------ */
  /* Region selection overlay                                            */
  /* ------------------------------------------------------------------ */

  function removeOverlay() {
    if (overlayHost) {
      overlayHost.remove();
      overlayHost = null;
    }
    if (overlayCleanup) {
      overlayCleanup();
      overlayCleanup = null;
    }
  }

  function cancelSelection() {
    const wasOpen = !!overlayHost;
    removeOverlay();
    if (wasOpen) {
      try {
        chrome.runtime.sendMessage({ type: "REGION_CANCELLED" });
      } catch (err) {
        /* ignore */
      }
    }
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function showSelectOverlay(screenshot) {
    removeOverlay();
    closeResultCard();
    removeProcessingToast();

    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const host = document.createElement("div");
    host.setAttribute("data-qr-scanner-overlay", "1");
    host.style.cssText =
      "position:fixed;left:0;top:0;width:100vw;height:100vh;margin:0;padding:0;border:0;z-index:" + Z_OVERLAY + ";";
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .stage {
          position: fixed; inset: 0; overflow: hidden; background: #0f172a;
          cursor: crosshair; user-select: none; -webkit-user-select: none; touch-action: none;
          font-family: ${FONT};
        }
        .shot { position: absolute; left: 0; top: 0; display: block; pointer-events: none; }
        .dim { position: absolute; inset: 0; background: rgba(15, 23, 42, 0.22); pointer-events: none; }
        .rect {
          position: absolute; box-sizing: border-box; border: 2px solid #3b82f6; border-radius: 4px;
          box-shadow: 0 0 0 9999px rgba(15, 23, 42, 0.5), inset 0 0 0 1px rgba(255, 255, 255, 0.55);
          pointer-events: none;
        }
        .rect[hidden] { display: none; }
        .hint {
          position: absolute; top: 18px; left: 50%; transform: translateX(-50%);
          background: rgba(15, 23, 42, 0.88); color: #fff; padding: 9px 18px; border-radius: 999px;
          font-size: 13px; line-height: 1; letter-spacing: 0.2px; white-space: nowrap;
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28); pointer-events: none;
        }
        .hint kbd {
          display: inline-block; padding: 2px 6px; margin: 0 2px; border-radius: 5px;
          background: rgba(255, 255, 255, 0.16); border: 1px solid rgba(255, 255, 255, 0.25);
          font-family: inherit; font-size: 12px;
        }
      </style>
      <div class="stage">
        <img class="shot" alt="" draggable="false">
        <div class="dim"></div>
        <div class="rect" hidden></div>
        <div class="hint">拖动鼠标框选二维码区域 · 按 <kbd>Esc</kbd> 取消</div>
      </div>`;

    const stage = shadow.querySelector(".stage");
    const img = shadow.querySelector(".shot");
    const dim = shadow.querySelector(".dim");
    const rectEl = shadow.querySelector(".rect");

    img.style.width = vw + "px";
    img.style.height = vh + "px";
    img.src = screenshot;

    let start = null;

    const paintRect = (x, y, w, h) => {
      rectEl.style.left = x + "px";
      rectEl.style.top = y + "px";
      rectEl.style.width = w + "px";
      rectEl.style.height = h + "px";
    };

    const onPointerDown = (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      start = { x: clamp(e.clientX, 0, vw), y: clamp(e.clientY, 0, vh) };
      try {
        stage.setPointerCapture(e.pointerId);
      } catch (err) {
        /* ignore */
      }
      dim.style.display = "none";
      rectEl.hidden = false;
      paintRect(start.x, start.y, 0, 0);
    };

    const onPointerMove = (e) => {
      if (!start) return;
      e.preventDefault();
      const cx = clamp(e.clientX, 0, vw);
      const cy = clamp(e.clientY, 0, vh);
      const x = Math.min(start.x, cx);
      const y = Math.min(start.y, cy);
      paintRect(x, y, Math.abs(cx - start.x), Math.abs(cy - start.y));
    };

    const endDrag = (e) => {
      if (!start) return;
      const cx = clamp(e.clientX, 0, vw);
      const cy = clamp(e.clientY, 0, vh);
      const x = Math.min(start.x, cx);
      const y = Math.min(start.y, cy);
      const w = Math.abs(cx - start.x);
      const h = Math.abs(cy - start.y);
      start = null;

      if (w < 12 || h < 12) {
        // Accidental click: reset the visual selection and wait for a real drag.
        rectEl.hidden = true;
        dim.style.display = "";
        return;
      }

      removeOverlay();
      showProcessingToast();
      try {
        chrome.runtime.sendMessage({
          type: "REGION_SELECTED",
          rect: { x, y, w, h },
          viewport: { w: vw, h: vh },
        });
      } catch (err) {
        removeProcessingToast();
      }
    };

    const onPointerUp = (e) => {
      endDrag(e);
    };

    const onPointerCancel = () => {
      // Treat as cancel of the current drag, keep the overlay open.
      start = null;
      rectEl.hidden = true;
      dim.style.display = "";
    };

    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancelSelection();
      }
    };

    const onWheel = (e) => e.preventDefault();

    stage.addEventListener("pointerdown", onPointerDown);
    stage.addEventListener("pointermove", onPointerMove);
    stage.addEventListener("pointerup", onPointerUp);
    stage.addEventListener("pointercancel", onPointerCancel);
    stage.addEventListener("wheel", onWheel, { passive: false });
    stage.addEventListener("contextmenu", (e) => e.preventDefault());
    window.addEventListener("keydown", onKeyDown, true);

    overlayCleanup = () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };

    (document.documentElement || document.body).appendChild(host);
    overlayHost = host;
  }

  /* ------------------------------------------------------------------ */
  /* Processing toast                                                    */
  /* ------------------------------------------------------------------ */

  function removeProcessingToast() {
    if (processingTimer) {
      clearTimeout(processingTimer);
      processingTimer = null;
    }
    if (processingHost) {
      processingHost.remove();
      processingHost = null;
    }
  }

  function showProcessingToast() {
    removeProcessingToast();
    const host = document.createElement("div");
    host.setAttribute("data-qr-scanner-processing", "1");
    host.style.cssText =
      "position:fixed;right:20px;bottom:20px;z-index:" + Z_OVERLAY + ";margin:0;padding:0;border:0;";
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .toast {
          display: flex; align-items: center; gap: 9px; padding: 10px 16px; border-radius: 999px;
          background: rgba(15, 23, 42, 0.92); color: #fff; font-size: 13px; line-height: 1;
          font-family: ${FONT}; box-shadow: 0 10px 30px rgba(15, 23, 42, 0.3);
        }
        .spin {
          width: 14px; height: 14px; border-radius: 50%;
          border: 2px solid rgba(255, 255, 255, 0.3); border-top-color: #fff;
          animation: spin 0.8s linear infinite;
        }
        @keyframes spin { to { transform: rotate(360deg); } }
      </style>
      <div class="toast"><span class="spin"></span><span>正在识别二维码…</span></div>`;
    (document.documentElement || document.body).appendChild(host);
    processingHost = host;
    processingTimer = setTimeout(removeProcessingToast, 15000);
  }

  /* ------------------------------------------------------------------ */
  /* Result card                                                         */
  /* ------------------------------------------------------------------ */

  function closeResultCard() {
    if (cardTimer) {
      clearTimeout(cardTimer);
      cardTimer = null;
    }
    if (resultHost) {
      resultHost.remove();
      resultHost = null;
    }
  }

  function armAutoClose() {
    if (cardTimer) clearTimeout(cardTimer);
    cardTimer = setTimeout(closeResultCard, CARD_AUTO_CLOSE_MS);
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

  function kindLabel(kind) {
    if (kind === "http") return { text: "网址链接", cls: "chip-http" };
    if (kind === "scheme") return { text: "URI 链接", cls: "chip-scheme" };
    return { text: "文本内容", cls: "chip-text" };
  }

  function renderResultCard(payload) {
    closeResultCard();
    removeProcessingToast();

    const isOk = !!(payload && payload.ok && payload.result);
    const result = isOk ? payload.result : null;
    const errMsg = (payload && payload.error) || "未识别到二维码";
    const source = (payload && payload.source) || "";

    const host = document.createElement("div");
    host.setAttribute("data-qr-scanner-card", "1");
    host.style.cssText =
      "position:fixed;right:20px;bottom:20px;z-index:" + Z_CARD + ";width:376px;max-width:calc(100vw - 32px);margin:0;padding:0;border:0;";
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; }
        .card {
          background: #ffffff; color: #0f172a; border-radius: 16px; overflow: hidden;
          border: 1px solid rgba(148, 163, 184, 0.28);
          box-shadow: 0 18px 48px rgba(15, 23, 42, 0.26), 0 2px 8px rgba(15, 23, 42, 0.1);
          font-family: ${FONT};
          animation: qrCardIn 0.2s cubic-bezier(0.22, 0.9, 0.36, 1);
        }
        @keyframes qrCardIn {
          from { opacity: 0; transform: translateY(10px) scale(0.98); }
          to { opacity: 1; transform: translateY(0) scale(1); }
        }
        .head {
          display: flex; align-items: center; justify-content: space-between;
          padding: 13px 14px 13px 16px; border-bottom: 1px solid #eef2f7;
        }
        .brand { display: flex; align-items: center; gap: 9px; min-width: 0; }
        .logo {
          width: 28px; height: 28px; border-radius: 9px; flex: none; color: #fff;
          background: linear-gradient(135deg, #2563eb, #7c3aed);
          display: flex; align-items: center; justify-content: center;
        }
        .title { font-size: 14px; font-weight: 600; letter-spacing: 0.1px; color: #0f172a; }
        .close {
          width: 26px; height: 26px; flex: none; border: none; border-radius: 8px; cursor: pointer;
          background: transparent; color: #64748b; font-size: 19px; line-height: 1; padding: 0;
          display: flex; align-items: center; justify-content: center;
        }
        .close:hover { background: #f1f5f9; color: #0f172a; }
        .body { padding: 14px 16px 4px; }
        .chip {
          display: inline-flex; align-items: center; height: 22px; padding: 0 10px; border-radius: 999px;
          font-size: 11.5px; font-weight: 600; letter-spacing: 0.2px;
        }
        .chip-http { background: #e8f0ff; color: #1d4ed8; }
        .chip-scheme { background: #f3e8ff; color: #7e22ce; }
        .chip-text { background: #eef2f7; color: #475569; }
        .chip-err { background: #fee2e2; color: #b91c1c; }
        .box {
          margin-top: 10px; padding: 10px 12px; border-radius: 10px; background: #f8fafc;
          border: 1px solid #e2e8f0; font-size: 13px; line-height: 1.6; color: #0f172a;
          word-break: break-all; overflow-wrap: anywhere; white-space: pre-wrap;
          max-height: 132px; overflow-y: auto; user-select: text; -webkit-user-select: text;
        }
        .box.error { background: #fef2f2; border-color: #fecaca; color: #991b1b; }
        a.url { color: #1d4ed8; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
        a.url:hover { color: #1e40af; }
        .hint-line { margin-top: 8px; font-size: 12px; line-height: 1.55; color: #64748b; }
        .feedback { margin-top: 6px; font-size: 12px; line-height: 1.5; color: #b91c1c; }
        .feedback:empty { display: none; }
        .source {
          margin-top: 9px; display: flex; justify-content: space-between; gap: 8px;
          font-size: 11.5px; color: #94a3b8;
        }
        .actions { display: flex; gap: 10px; padding: 12px 16px 16px; }
        .btn {
          flex: 1; height: 36px; border-radius: 10px; font-size: 13px; font-weight: 600;
          cursor: pointer; transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
          font-family: ${FONT}; padding: 0 14px; white-space: nowrap;
        }
        .btn:disabled { opacity: 0.55; cursor: default; }
        .btn-primary { flex: 1.35; background: #2563eb; color: #fff; border: 1px solid #2563eb; }
        .btn-primary:hover { background: #1d4ed8; border-color: #1d4ed8; }
        .btn-ghost { background: #fff; color: #334155; border: 1px solid #cbd5e1; }
        .btn-ghost:hover { background: #f8fafc; border-color: #94a3b8; }
      </style>
      <div class="card" role="dialog" aria-label="二维码识别结果">
        <div class="head">
          <div class="brand">
            <span class="logo">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="7" height="7" rx="1.2"></rect>
                <rect x="14" y="3" width="7" height="7" rx="1.2"></rect>
                <rect x="3" y="14" width="7" height="7" rx="1.2"></rect>
                <path d="M14.5 14.5h3v3h-3zM20.5 14.5v3M14.5 20.5h3M20.5 20.5v-1.5" stroke-width="2"></path>
              </svg>
            </span>
            <span class="title">二维码识别结果</span>
          </div>
          <button class="close" type="button" title="关闭" aria-label="关闭">×</button>
        </div>
        <div class="body"></div>
        <div class="actions"></div>
      </div>`;

    const card = shadow.querySelector(".card");
    const body = shadow.querySelector(".body");
    const actions = shadow.querySelector(".actions");
    const closeBtn = shadow.querySelector(".close");
    const feedback = document.createElement("div");
    feedback.className = "feedback";

    closeBtn.addEventListener("click", closeResultCard);

    const openResult = async (url) => {
      feedback.textContent = "";
      try {
        const res = await chrome.runtime.sendMessage({ type: "OPEN_URL", url });
        if (!res || !res.ok) {
          feedback.textContent = "无法直接打开该链接，请复制后在浏览器中打开。";
        } else {
          closeResultCard();
        }
      } catch (err) {
        feedback.textContent = "无法直接打开该链接，请复制后在浏览器中打开。";
      }
    };

    const addCopyButton = (textToCopy, label) => {
      const caption = label || "复制";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-ghost";
      btn.textContent = caption;
      btn.addEventListener("click", async () => {
        const ok = await copyText(textToCopy);
        btn.textContent = ok ? "已复制 ✓" : "复制失败";
        if (ok) {
          setTimeout(() => {
            if (btn.isConnected) btn.textContent = caption;
          }, 1600);
        }
      });
      return btn;
    };

    if (!isOk) {
      const chip = document.createElement("span");
      chip.className = "chip chip-err";
      chip.textContent = "未识别";
      body.appendChild(chip);

      const box = document.createElement("div");
      box.className = "box error";
      box.textContent = errMsg;
      body.appendChild(box);

      if (source) {
        const src = document.createElement("div");
        src.className = "source";
        src.innerHTML = "<span></span><span></span>";
        src.children[0].textContent = "来源：" + source;
        src.children[1].textContent = "可重试：右键图片，或重新框选";
        body.appendChild(src);
      }
      actions.remove();
    } else {
      const kind = result.kind || "text";
      const label = kindLabel(kind);
      const chip = document.createElement("span");
      chip.className = "chip " + label.cls;
      chip.textContent = label.text;
      body.appendChild(chip);

      const box = document.createElement("div");
      box.className = "box";
      const displayUrl = result.url || result.text || "";
      if (kind === "http" || kind === "scheme") {
        const a = document.createElement("a");
        a.className = "url";
        a.href = "#";
        a.textContent = displayUrl;
        a.title = "点击打开";
        a.addEventListener("click", (e) => {
          e.preventDefault();
          openResult(displayUrl);
        });
        box.appendChild(a);
      } else {
        box.textContent = result.text || "";
      }
      body.appendChild(box);

      if (kind === "text") {
        const hint = document.createElement("div");
        hint.className = "hint-line";
        hint.textContent = "该二维码不包含网址，已按纯文本显示，可复制后自行使用。";
        body.appendChild(hint);
      } else if (kind === "scheme") {
        const hint = document.createElement("div");
        hint.className = "hint-line";
        hint.textContent = "这是应用自定义链接：可能唤起本机 App，无法打开时可复制到对应应用中。";
        body.appendChild(hint);
      }

      body.appendChild(feedback);

      const src = document.createElement("div");
      src.className = "source";
      const left = document.createElement("span");
      left.textContent = source ? "来源：" + source : "";
      const right = document.createElement("span");
      right.textContent = result.strategy ? "解码方式：" + result.strategy : "";
      src.appendChild(left);
      src.appendChild(right);
      body.appendChild(src);

      if (kind === "http" || kind === "scheme") {
        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "btn btn-primary";
        openBtn.textContent = kind === "http" ? "打开链接" : "尝试打开";
        openBtn.addEventListener("click", () => openResult(displayUrl));
        actions.appendChild(openBtn);

        const copyBtn = addCopyButton(displayUrl);
        if (kind === "scheme") copyBtn.textContent = "复制链接";
        actions.appendChild(copyBtn);
      } else {
        actions.appendChild(addCopyButton(result.text || "", "复制文本"));
      }
    }

    card.addEventListener("pointerenter", () => {
      if (cardTimer) clearTimeout(cardTimer);
      cardTimer = null;
    });
    card.addEventListener("pointerleave", armAutoClose);
    card.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeResultCard();
    });

    (document.documentElement || document.body).appendChild(host);
    resultHost = host;
    armAutoClose();
  }

  /* ------------------------------------------------------------------ */
  /* Message bridge                                                      */
  /* ------------------------------------------------------------------ */

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || !message.type) return;
    switch (message.type) {
      case "SHOW_SELECT_OVERLAY":
        showSelectOverlay(message.screenshot);
        sendResponse({ ok: true });
        return;
      case "SHOW_RESULT":
        renderResultCard(message.payload);
        sendResponse({ ok: true });
        return;
      default:
        return;
    }
  });
})();
