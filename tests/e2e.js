/*
 * End-to-end test: loads the unpacked extension in headless Chrome (Chrome for Testing)
 * and drives the popup + page overlay flows.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const puppeteer = require("puppeteer-core");
const QRCode = require("qrcode");
const { PNG } = require("pngjs");

const EXT_DIR = path.resolve(__dirname, "../extension");
// Branded Chrome 137+ ignores --load-extension; point CHROME_PATH to Chrome for Testing (see README).
const CHROME_PATH = process.env.CHROME_PATH || "";
if (!CHROME_PATH || !fs.existsSync(CHROME_PATH)) {
  console.error(
    "CHROME_PATH is not set or does not exist. Set it to a Chrome for Testing binary " +
      "(branded Chrome 137+ ignores --load-extension). See README > 开发与测试."
  );
  process.exit(1);
}
const FIX = path.join(__dirname, "fixtures");
const SHOTS = path.join(__dirname, "screenshots");

const URL_TEXT = "https://example.com/landing?from=qr&id=42";
const TEXT_PAYLOAD = "会议纪要：周五 14:00 3 号会议室";

const results = [];
function check(name, cond, extra) {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeBlankPng(file, w, h) {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const v = 225 + Math.round(20 * Math.sin(x / 23) * Math.cos(y / 17));
      png.data[i] = v;
      png.data[i + 1] = v + 5;
      png.data[i + 2] = v + 12;
      png.data[i + 3] = 255;
    }
  }
  fs.writeFileSync(file, PNG.sync.write(png));
}

async function prepareFixtures() {
  fs.mkdirSync(FIX, { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  const urlPng = await QRCode.toBuffer(URL_TEXT, { type: "png", width: 360, margin: 2, errorCorrectionLevel: "M" });
  const textPng = await QRCode.toBuffer(TEXT_PAYLOAD, { type: "png", width: 340, margin: 2, errorCorrectionLevel: "M" });
  fs.writeFileSync(path.join(FIX, "url.png"), urlPng);
  fs.writeFileSync(path.join(FIX, "text.png"), textPng);
  makeBlankPng(path.join(FIX, "blank.png"), 260, 260);
  return { urlPng, textPng };
}

function startServer(fixtures) {
  const html = (imgSrc, extraStyle = "") => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>QR test page</title>
<style>
  html, body { margin: 0; height: 100%; background: #eef2f7; font-family: "Microsoft YaHei", sans-serif; }
  .wrap { position: absolute; left: 100px; top: 100px; padding: 16px; background: #ffffff; border-radius: 18px; box-shadow: 0 10px 30px rgba(15,23,42,.12); }
  .wrap img { display: block; width: 320px; height: 320px; }
  .caption { position: absolute; left: 100px; top: 486px; width: 352px; text-align: center; color: #64748b; font-size: 14px; }
  ${extraStyle}
</style></head>
<body><div class="wrap"><img src="${imgSrc}" width="320" height="320" alt="qr"></div><div class="caption">测试页面 · 二维码</div></body></html>`;

  const routes = {
    "/qr-page": { type: "text/html; charset=utf-8", body: html("/qr.png") },
    "/qr.png": { type: "image/png", body: fixtures.urlPng },
    "/text-qr.png": { type: "image/png", body: fixtures.textPng },
    "/blank.png": { type: "image/png", body: fs.readFileSync(path.join(FIX, "blank.png")) },
  };

  const server = http.createServer((req, res) => {
    const route = routes[req.url.split("?")[0]];
    if (!route) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, { "Content-Type": route.type, "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" });
    res.end(route.body);
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

async function readCard(page) {
  return page.evaluate(() => {
    const host = document.querySelector("[data-qr-scanner-card]");
    if (!host || !host.shadowRoot) return null;
    const root = host.shadowRoot;
    const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
    const box = root.querySelector(".box");
    return {
      fullText: clean(root.textContent),
      chip: clean(root.querySelector(".chip") && root.querySelector(".chip").textContent),
      box: clean(box && box.textContent),
      source: clean(root.querySelector(".source") && root.querySelector(".source").textContent),
      buttons: Array.from(root.querySelectorAll(".btn")).map((b) => clean(b.textContent)),
      hasOpenLink: !!root.querySelector(".btn-primary"),
    };
  });
}

async function main() {
  const fixtures = await prepareFixtures();
  const { server, port } = await startServer(fixtures);
  const base = `http://127.0.0.1:${port}`;

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "qr-ext-e2e-"));
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: true,
    userDataDir,
    defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    args: [
      `--disable-extensions-except=${EXT_DIR}`,
      `--load-extension=${EXT_DIR}`,
      "--window-size=1280,860",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
    ],
  });

  try {
    console.log("== Extension bootstrap ==");
    let swTarget;
    let extId;
    try {
      swTarget = await browser.waitForTarget(
        (t) => t.type() === "service_worker" && t.url().startsWith("chrome-extension://"),
        { timeout: 15000 }
      );
      extId = new URL(swTarget.url()).host;
    } catch (err) {
      throw new Error("Extension service worker did not start (use Chrome for Testing; branded Chrome blocks --load-extension): " + err.message);
    }
    const worker = await swTarget.worker();
    console.log("  extension id:", extId);

    const swInfo = await worker.evaluate(() => ({
      decoder: typeof QrDecoder,
      jsqr: typeof jsQR,
      regionScan: typeof startRegionScan,
      contextScan: typeof scanContextImage,
      openUrl: typeof openUrl,
    }));
    check("service worker loaded decoder + jsQR", swInfo.decoder === "object" && swInfo.jsqr === "function", JSON.stringify(swInfo));
    check("background handlers registered", swInfo.regionScan === "function" && swInfo.contextScan === "function" && swInfo.openUrl === "function");

    /* ---------------- Popup: initial UI ---------------- */
    console.log("== Popup UI ==");
    const popupPage = await browser.newPage();
    await popupPage.setViewport({ width: 384, height: 640, deviceScaleFactor: 2 });
    const popupErrors = [];
    popupPage.on("pageerror", (e) => popupErrors.push("pageerror: " + e.message));
    popupPage.on("console", (m) => {
      if (m.type() === "error") popupErrors.push("console: " + m.text());
    });
    await popupPage.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "load" });
    await sleep(400);

    const ui = await popupPage.evaluate(() => ({
      title: document.querySelector(".hero-text h1")?.textContent,
      hasScanTab: !!document.querySelector("#scanTabBtn"),
      hasRegion: !!document.querySelector("#regionBtn"),
      hasDrop: !!document.querySelector("#dropZone"),
      resultHidden: document.querySelector("#resultPanel").hidden,
      historyEmpty: document.querySelector(".history-empty")?.textContent || "",
      historyCount: document.querySelectorAll(".hist-item").length,
    }));
    check("popup header + actions render", ui.title === "二维码链接扫描器" && ui.hasScanTab && ui.hasRegion && ui.hasDrop);
    check("result panel hidden initially", ui.resultHidden === true);
    check("empty history placeholder shown", ui.historyCount === 0 && ui.historyEmpty.includes("暂无记录"), ui.historyEmpty);
    await popupPage.screenshot({ path: path.join(SHOTS, "popup-initial.png") });

    /* ---------------- Popup: upload URL QR ---------------- */
    console.log("== Popup: upload URL QR image ==");
    const urlPngPath = path.join(FIX, "url.png");
    let input = await popupPage.$("#fileInput");
    await input.uploadFile(urlPngPath);
    await popupPage.waitForFunction(
      () => {
        const p = document.querySelector("#resultPanel");
        return !p.hidden && p.querySelector(".result-box") && p.textContent.includes("example.com");
      },
      { timeout: 10000 }
    );
    await popupPage.waitForFunction(() => document.querySelectorAll(".hist-item").length === 1, { timeout: 5000 });
    let panel = await popupPage.evaluate(() => {
      const p = document.querySelector("#resultPanel");
      return {
        text: p.innerText.replace(/\s+/g, " ").trim(),
        chip: p.querySelector(".chip")?.textContent,
        url: p.querySelector(".result-box a.url")?.textContent,
        openBtn: p.querySelector(".btn-primary")?.textContent,
        ghostBtn: p.querySelector(".btn-ghost")?.textContent,
        historyCount: document.querySelectorAll(".hist-item").length,
        firstHist: document.querySelector(".hist-item")?.innerText.replace(/\s+/g, " ").trim(),
      };
    });
    check("URL QR decoded in popup", panel.chip === "网址链接" && panel.url === URL_TEXT, panel.chip + " | " + panel.url);
    check("open/copy buttons rendered", panel.openBtn === "打开链接" && panel.ghostBtn === "复制");
    check("history appended after upload", panel.historyCount === 1 && panel.firstHist.includes("本地图片"), panel.firstHist);
    await popupPage.screenshot({ path: path.join(SHOTS, "popup-url.png") });

    // copy button
    await popupPage.bringToFront();
    const cdp = await popupPage.createCDPSession();
    let clipboardOk = false;
    try {
      await cdp.send("Browser.grantPermissions", {
        origin: `chrome-extension://${extId}`,
        permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
      });
      clipboardOk = true;
    } catch (e) {
      console.log("  (skip clipboard permission grant)", e.message);
    }
    await popupPage.click("#resultPanel .btn-ghost");
    await sleep(300);
    const copyLabel = await popupPage.$eval("#resultPanel .btn-ghost", (b) => b.textContent);
    check("copy button reports success", copyLabel.includes("已复制"), copyLabel);
    if (clipboardOk) {
      const clip = await popupPage.evaluate(() => navigator.clipboard.readText().catch(() => ""));
      check("clipboard holds the extracted URL", clip === URL_TEXT, clip);
    }

    /* ---------------- Popup: upload text QR ---------------- */
    console.log("== Popup: upload text QR image ==");
    input = await popupPage.$("#fileInput");
    await input.uploadFile(path.join(FIX, "text.png"));
    await popupPage.waitForFunction(
      () => {
        const p = document.querySelector("#resultPanel");
        return !p.hidden && p.textContent.includes("会议纪要");
      },
      { timeout: 10000 }
    );
    panel = await popupPage.evaluate(() => {
      const p = document.querySelector("#resultPanel");
      return {
        chip: p.querySelector(".chip")?.textContent,
        box: p.querySelector(".result-box")?.textContent,
        hint: p.querySelector(".result-hint")?.textContent || "",
        buttons: Array.from(p.querySelectorAll(".btn")).map((b) => b.textContent),
        openLink: !!p.querySelector(".result-box a.url"),
        historyCount: document.querySelectorAll(".hist-item").length,
      };
    });
    check("plain text QR classified as text", panel.chip === "文本内容" && panel.box === TEXT_PAYLOAD, panel.chip + " | " + panel.box);
    check("text result has no open link, copy only", !panel.openLink && panel.buttons.length === 1 && panel.buttons[0] === "复制文本");
    check("text hint explains no URL", panel.hint.includes("不包含网址"));
    await popupPage.screenshot({ path: path.join(SHOTS, "popup-text.png") });

    /* ---------------- Popup: upload blank image ---------------- */
    console.log("== Popup: upload image without QR ==");
    input = await popupPage.$("#fileInput");
    await input.uploadFile(path.join(FIX, "blank.png"));
    await popupPage.waitForFunction(
      () => {
        const p = document.querySelector("#resultPanel");
        return !p.hidden && !!p.querySelector(".chip-err");
      },
      { timeout: 10000 }
    );
    panel = await popupPage.evaluate(() => ({
      chip: document.querySelector("#resultPanel .chip")?.textContent,
      box: document.querySelector("#resultPanel .result-box")?.textContent,
      historyCount: document.querySelectorAll(".hist-item").length,
    }));
    check("blank image shows '未识别' error", panel.chip === "未识别" && panel.box.includes("未在本地图片中识别到二维码"), panel.box);
    check("errors are not added to history", panel.historyCount === 2, String(panel.historyCount));

    /* ---------------- Page: region select flow ---------------- */
    console.log("== Region select flow ==");
    const qrPage = await browser.newPage();
    await qrPage.goto(base + "/qr-page", { waitUntil: "load" });
    await qrPage.bringToFront();
    await sleep(200);

    await worker.evaluate(() => startRegionScan());
    await qrPage.waitForFunction(() => !!document.querySelector("[data-qr-scanner-overlay]"), { timeout: 8000 });
    check("selection overlay injected into page", true);
    await sleep(250);
    await qrPage.screenshot({ path: path.join(SHOTS, "overlay.png") });

    // drag a rectangle around the QR code (image occupies 116..436)
    await qrPage.mouse.move(92, 92);
    await qrPage.mouse.down();
    await qrPage.mouse.move(300, 300, { steps: 8 });
    await qrPage.mouse.move(456, 456, { steps: 8 });
    await sleep(120);
    await qrPage.screenshot({ path: path.join(SHOTS, "overlay-dragging.png") });
    await qrPage.mouse.up();

    await qrPage.waitForFunction(
      () => {
        const h = document.querySelector("[data-qr-scanner-card]");
        return !!h && !!h.shadowRoot && h.shadowRoot.textContent.includes("框选区域");
      },
      { timeout: 12000 }
    );
    const overlayGone = await qrPage.evaluate(() => !document.querySelector("[data-qr-scanner-overlay]"));
    check("overlay removed after selection", overlayGone);
    let card = await readCard(qrPage);
    check("region scan decoded URL card", card.chip === "网址链接" && card.box === URL_TEXT && card.source.includes("框选区域"), JSON.stringify({ chip: card.chip, box: card.box, source: card.source }));
    check("card offers open + copy", card.buttons.join(",") === "打开链接,复制", card.buttons.join(","));
    await sleep(200);
    await qrPage.screenshot({ path: path.join(SHOTS, "card-region.png"), clip: { x: 1280 - 430, y: 800 - 320, width: 430, height: 320 } });

    let last = await worker.evaluate(() => chrome.storage.session.get("lastResult"));
    check("lastResult saved to session storage", !!last.lastResult && last.lastResult.ok && last.lastResult.result.url === URL_TEXT && last.lastResult.source === "框选区域", JSON.stringify(last.lastResult && { source: last.lastResult.source, ok: last.lastResult.ok }));

    /* ---------------- Context menu flow ---------------- */
    console.log("== Context-menu image scan flow ==");
    const tabInfo = await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      return { id: tab.id, url: tab.url, windowId: tab.windowId };
    });
    check("active tab is QR test page", tabInfo.url === base + "/qr-page", tabInfo.url);

    // 1) plain text QR
    await worker.evaluate((srcUrl, tab) => scanContextImage({ srcUrl }, tab), base + "/text-qr.png", tabInfo);
    await qrPage.waitForFunction(
      () => {
        const h = document.querySelector("[data-qr-scanner-card]");
        return !!h && !!h.shadowRoot && h.shadowRoot.textContent.includes("右键图片");
      },
      { timeout: 10000 }
    );
    card = await readCard(qrPage);
    check("context scan decoded text QR", card.chip === "文本内容" && card.box === TEXT_PAYLOAD && card.source.includes("右键图片"), JSON.stringify({ chip: card.chip, box: card.box }));
    check("text card only has copy button", card.buttons.join(",") === "复制文本", card.buttons.join(","));
    const badgeAfterOk = await worker.evaluate((tabId) => chrome.action.getBadgeText({ tabId }), tabInfo.id);
    check("success badge shown on tab", badgeAfterOk === "✓", badgeAfterOk);
    await sleep(150);
    await qrPage.screenshot({ path: path.join(SHOTS, "card-context-text.png"), clip: { x: 1280 - 430, y: 800 - 320, width: 430, height: 320 } });

    // 2) URL QR image
    await worker.evaluate((srcUrl, tab) => scanContextImage({ srcUrl }, tab), base + "/qr.png", tabInfo);
    await qrPage.waitForFunction(
      (url) => {
        const h = document.querySelector("[data-qr-scanner-card]");
        return !!h && !!h.shadowRoot && h.shadowRoot.textContent.includes("example.com") && h.shadowRoot.textContent.includes("右键图片");
      },
      { timeout: 10000 },
      URL_TEXT
    );
    card = await readCard(qrPage);
    check("context scan decoded URL image", card.chip === "网址链接" && card.box === URL_TEXT && card.source.includes("右键图片"), JSON.stringify({ chip: card.chip, box: card.box }));

    // 3) image without QR -> error card
    await worker.evaluate((srcUrl, tab) => scanContextImage({ srcUrl }, tab), base + "/blank.png", tabInfo);
    await qrPage.waitForFunction(
      () => {
        const h = document.querySelector("[data-qr-scanner-card]");
        return !!h && !!h.shadowRoot && !!h.shadowRoot.querySelector(".chip-err");
      },
      { timeout: 10000 }
    );
    card = await readCard(qrPage);
    check("context scan reports no QR found", card.chip === "未识别" && card.box.includes("未在该图片中识别到二维码") && card.source.includes("右键图片"), card.box);
    const badgeAfterErr = await worker.evaluate((tabId) => chrome.action.getBadgeText({ tabId }), tabInfo.id);
    check("error badge shown on tab", badgeAfterErr === "!", badgeAfterErr);
    await sleep(150);
    await qrPage.screenshot({ path: path.join(SHOTS, "card-context-error.png"), clip: { x: 1280 - 430, y: 800 - 320, width: 430, height: 320 } });

    /* ---------------- Popup: capture current tab path (core) ---------------- */
    console.log("== Capture-visible-tab decode (popup scan-tab core) ==");
    await qrPage.bringToFront();
    const cap = await popupPage.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
      const decoded = await QrDecoder.decodeDataUrl(dataUrl);
      if (!decoded) return { ok: false };
      const info = QrDecoder.classifyText(decoded.text);
      return { ok: true, text: decoded.text, kind: info.kind, strategy: decoded.strategy };
    });
    check("captureVisibleTab screenshot decoded", cap.ok && cap.text === URL_TEXT && cap.kind === "http", JSON.stringify(cap));

    /* ---------------- Storage / no console errors ---------------- */
    const storage = await popupPage.evaluate(async () => {
      const local = await chrome.storage.local.get({ history: [] });
      return { history: local.history };
    });
    const texts = storage.history.map((h) => h.text);
    const uniqueKeys = new Set(storage.history.map((h) => h.text + "|" + h.url));
    check(
      "history persisted + deduplicated (same QR scanned again replaces the old entry)",
      storage.history.length === 2 && texts.includes(URL_TEXT) && texts.includes(TEXT_PAYLOAD) && uniqueKeys.size === storage.history.length,
      JSON.stringify(storage.history.map((h) => ({ source: h.source, kind: h.kind, text: h.text.slice(0, 18) })))
    );
    // Reload the popup: history comes from storage, last result (error card) is restored from session storage.
    await popupPage.reload({ waitUntil: "load" });
    await popupPage.waitForFunction(() => document.querySelectorAll(".hist-item").length === 2, { timeout: 5000 });
    const afterReload = await popupPage.evaluate(() => ({
      histCount: document.querySelectorAll(".hist-item").length,
      histFirst: document.querySelector(".hist-item")?.innerText.replace(/\s+/g, " ").trim() || "",
      resultVisible: !document.querySelector("#resultPanel").hidden,
      resultChip: document.querySelector("#resultPanel .chip")?.textContent || "",
      resultHidden: document.querySelector("#resultPanel .result-box")?.textContent || "",
    }));
    check("history restored from storage after popup reload", afterReload.histCount === 2 && afterReload.histFirst.includes("example.com"), afterReload.histFirst);
    check("last result restored from session storage on popup reopen", afterReload.resultVisible && afterReload.resultChip === "未识别" && afterReload.resultHidden.includes("未在"), JSON.stringify({ chip: afterReload.resultChip }));
    check("no console/page errors in popup", popupErrors.length === 0, popupErrors.join(" || "));

    const failed = results.filter((r) => !r.ok);
    console.log(`\n${failed.length === 0 ? "ALL E2E CHECKS PASSED" : failed.length + " E2E CHECK(S) FAILED"} (${results.length} total)`);
    if (failed.length) process.exitCode = 1;
  } finally {
    await browser.close().catch(() => {});
    server.close();
  }
}

main().catch((err) => {
  console.error("E2E ERROR:", err);
  process.exit(1);
});
