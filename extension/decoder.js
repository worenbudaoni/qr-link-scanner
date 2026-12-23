/*
 * QrDecoder - shared QR decoding helpers.
 * Works in extension pages (window), service worker (importScripts) and Node (for tests).
 * Depends on jsQR being available as a global (lib/jsQR.js) or via require().
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(root);
  } else {
    root.QrDecoder = factory(root);
  }
})(typeof self !== "undefined" ? self : this, function (root) {
  "use strict";

  var MAX_FULL_DIM = 2400;
  var TIME_BUDGET_MS = 8000;

  function getJsQR() {
    if (typeof jsQR !== "undefined" && jsQR) return jsQR;
    if (root && root.jsQR) return root.jsQR;
    if (typeof require === "function") return require("./lib/jsQR.js");
    throw new Error("jsQR 解码库尚未加载");
  }

  function now() {
    return typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
  }

  /* ------------------------------------------------------------------ */
  /* Image helpers (pure typed arrays, usable in workers)               */
  /* ------------------------------------------------------------------ */

  function cloneImageData(imageData) {
    return {
      data: new Uint8ClampedArray(imageData.data),
      width: imageData.width,
      height: imageData.height,
    };
  }

  function cropImageData(imageData, sx, sy, sw, sh) {
    sx = Math.max(0, Math.min(imageData.width - 1, Math.floor(sx)));
    sy = Math.max(0, Math.min(imageData.height - 1, Math.floor(sy)));
    sw = Math.max(1, Math.min(imageData.width - sx, Math.floor(sw)));
    sh = Math.max(1, Math.min(imageData.height - sy, Math.floor(sh)));
    var out = new Uint8ClampedArray(sw * sh * 4);
    for (var y = 0; y < sh; y++) {
      var srcStart = ((sy + y) * imageData.width + sx) * 4;
      out.set(imageData.data.subarray(srcStart, srcStart + sw * 4), y * sw * 4);
    }
    return { data: out, width: sw, height: sh };
  }

  // Area-average downscale, good enough for QR modules and avoids aliasing.
  function downscaleImageData(imageData, scale) {
    var sw = imageData.width;
    var sh = imageData.height;
    var src = imageData.data;
    var dw = Math.max(1, Math.round(sw * scale));
    var dh = Math.max(1, Math.round(sh * scale));
    var dst = new Uint8ClampedArray(dw * dh * 4);
    for (var y = 0; y < dh; y++) {
      var y0 = Math.floor((y * sh) / dh);
      var y1 = Math.max(y0 + 1, Math.floor(((y + 1) * sh) / dh));
      for (var x = 0; x < dw; x++) {
        var x0 = Math.floor((x * sw) / dw);
        var x1 = Math.max(x0 + 1, Math.floor(((x + 1) * sw) / dw));
        var r = 0, g = 0, b = 0, a = 0, n = 0;
        for (var yy = y0; yy < y1; yy++) {
          var base = (yy * sw + x0) * 4;
          for (var xx = x0; xx < x1; xx++) {
            r += src[base];
            g += src[base + 1];
            b += src[base + 2];
            a += src[base + 3];
            base += 4;
            n++;
          }
        }
        var o = (y * dw + x) * 4;
        dst[o] = r / n;
        dst[o + 1] = g / n;
        dst[o + 2] = b / n;
        dst[o + 3] = a / n;
      }
    }
    return { data: dst, width: dw, height: dh };
  }

  // Sliding tiles (with overlap) so small QR codes inside big screenshots have a chance.
  function tileRects(width, height, cols, rows, overlap) {
    overlap = overlap == null ? 0.18 : overlap;
    var tw = Math.min(width, Math.ceil((width / cols) * (1 + overlap * (cols - 1))));
    var th = Math.min(height, Math.ceil((height / rows) * (1 + overlap * (rows - 1))));
    var rects = [];
    var xs = [];
    var ys = [];
    var i, x, y;
    for (i = 0; i < cols; i++) xs.push(Math.round(cols === 1 ? 0 : ((width - tw) * i) / (cols - 1)));
    for (i = 0; i < rows; i++) ys.push(Math.round(rows === 1 ? 0 : ((height - th) * i) / (rows - 1)));
    for (y = 0; y < rows; y++) {
      for (x = 0; x < cols; x++) rects.push({ x: xs[x], y: ys[y], w: tw, h: th });
    }
    return rects;
  }

  /* ------------------------------------------------------------------ */
  /* Decoding                                                           */
  /* ------------------------------------------------------------------ */

  function decodeOnce(imageData) {
    var jsqr = getJsQR();
    if (!imageData || !imageData.data || imageData.width < 8 || imageData.height < 8) return null;
    var result = jsqr(imageData.data, imageData.width, imageData.height, {
      inversionAttempts: "attemptBoth",
    });
    if (!result || !result.data) return null;
    return { text: result.data, location: result.location || null };
  }

  /**
   * Multi-strategy decode for screenshots / photos.
   * Returns { text, location, strategy } or null.
   */
  function decodeImageData(imageData, options) {
    options = options || {};
    var started = now();
    var budget = options.timeBudgetMs || TIME_BUDGET_MS;
    var hit;

    if (!imageData || !imageData.data || !imageData.width || !imageData.height) return null;

    var maxDim = Math.max(imageData.width, imageData.height);
    var base = imageData;
    var baseNote = "full";
    if (maxDim > MAX_FULL_DIM) {
      var factor = MAX_FULL_DIM / maxDim;
      base = downscaleImageData(imageData, factor);
      baseNote = "resized-full";
    }

    // 1) Whole image at native (capped) resolution.
    hit = decodeOnce(base);
    if (hit) return { text: hit.text, location: hit.location, strategy: baseNote };
    if (now() - started > budget) return null;

    // 2) Half-size: helps when a large QR is photographed at an angle / with noise.
    hit = decodeOnce(downscaleImageData(base, 0.5));
    if (hit) return { text: hit.text, location: hit.location, strategy: "half" };
    if (now() - started > budget) return null;

    // 3) Overlapping tiles (2x2, then 3x3 for big images).
    var passes = [
      { cols: 2, rows: 2, name: "tiles-2x2" },
      { cols: 3, rows: 3, name: "tiles-3x3" },
    ];
    for (var p = 0; p < passes.length; p++) {
      var pass = passes[p];
      var rects = tileRects(base.width, base.height, pass.cols, pass.rows);
      for (var i = 0; i < rects.length; i++) {
        var r = rects[i];
        if (r.w < 160 || r.h < 160) continue;
        hit = decodeOnce(cropImageData(base, r.x, r.y, r.w, r.h));
        if (hit) return { text: hit.text, location: hit.location, strategy: pass.name + "#" + i };
        if (now() - started > budget) return null;
      }
    }
    return null;
  }

  /**
   * Decode a single clean image (e.g. an <img>, uploaded file or pasted screenshot).
   * Tries the original size first, then a few rescaled / tiled variants.
   */
  function decodeCleanImage(imageData, options) {
    return decodeImageData(imageData, options);
  }

  /* ------------------------------------------------------------------ */
  /* Blob / dataURL loading (createImageBitmap + OffscreenCanvas)       */
  /* ------------------------------------------------------------------ */

  function dataUrlToBlob(dataUrl) {
    var parts = String(dataUrl).split(",");
    var meta = parts[0] || "";
    var body = parts.slice(1).join(",");
    var mimeMatch = /data:([^;]+)/.exec(meta);
    var mime = mimeMatch ? mimeMatch[1] : "application/octet-stream";
    var isBase64 = /;base64/i.test(meta);
    var bytes;
    if (isBase64) {
      var bin = atob(body);
      bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
      var text = decodeURIComponent(body);
      bytes = new Uint8Array(text.length);
      for (var j = 0; j < text.length; j++) bytes[j] = text.charCodeAt(j);
    }
    return new Blob([bytes], { type: mime });
  }

  async function imageDataFromBlob(blob, maxDim) {
    maxDim = maxDim || 4096;
    var bitmap = await createImageBitmap(blob);
    try {
      var w = bitmap.width;
      var h = bitmap.height;
      var scale = Math.min(1, maxDim / Math.max(w, h));
      var dw = Math.max(1, Math.round(w * scale));
      var dh = Math.max(1, Math.round(h * scale));
      var canvas = new OffscreenCanvas(dw, dh);
      var ctx = canvas.getContext("2d", { willReadFrequently: true });
      // White background so transparent PNG QR codes stay readable.
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, dw, dh);
      ctx.drawImage(bitmap, 0, 0, dw, dh);
      return ctx.getImageData(0, 0, dw, dh);
    } finally {
      if (bitmap.close) bitmap.close();
    }
  }

  /**
   * Decode an image Blob (uploaded file, pasted clipboard image, fetched image...).
   * Returns { text, url, kind, strategy } or null.
   */
  async function decodeBlob(blob, options) {
    if (!blob) return null;
    var imageData;
    if (typeof ImageData !== "undefined" && blob instanceof ImageData) {
      imageData = blob;
    } else {
      imageData = await imageDataFromBlob(blob, options && options.maxDim);
    }
    var result = decodeImageData(imageData, options);
    if (!result) return null;
    return Object.assign({}, result, classifyText(result.text));
  }

  async function decodeDataUrl(dataUrl, options) {
    return decodeBlob(dataUrlToBlob(dataUrl), options);
  }

  /* ------------------------------------------------------------------ */
  /* Result classification                                              */
  /* ------------------------------------------------------------------ */

  var INVISIBLE = /[\u200B-\u200F\u2028\u2029\uFEFF]/g;

  function cleanText(text) {
    return String(text == null ? "" : text).replace(INVISIBLE, "").trim();
  }

  function isHttpUrl(value) {
    try {
      var u = new URL(value);
      return u.protocol === "http:" || u.protocol === "https:";
    } catch (e) {
      return false;
    }
  }

  /**
   * Classify QR payload:
   *  kind "http"   -> URL that can be opened directly (auto https:// added when missing)
   *  kind "scheme" -> other URI scheme (mailto:, tel:, weixin:// ...)
   *  kind "text"   -> plain text / contact card etc.
   */
  function classifyText(rawText) {
    var text = cleanText(rawText);
    if (!text) return { text: "", kind: "text", url: "" };

    var candidate = text;
    // Strip surrounding angle brackets some generators add: <https://...>
    if (/^<.+>$/.test(candidate)) candidate = candidate.slice(1, -1).trim();

    if (/^https?:\/\//i.test(candidate)) {
      try {
        var normalized = new URL(candidate).href;
        return { text: text, kind: "http", url: normalized };
      } catch (e) {
        /* fall through */
      }
    }

    // Bare domain like "example.com/path" or "www.example.com"
    if (/^(www\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}(:\d+)?([/?#][^\s]*)?$/i.test(candidate) &&
        !/\s/.test(candidate)) {
      var withScheme = "https://" + candidate;
      if (isHttpUrl(withScheme)) {
        return { text: text, kind: "http", url: new URL(withScheme).href };
      }
    }

    if (/^[a-z][a-z0-9+.-]*:/i.test(candidate)) {
      var scheme = candidate.slice(0, candidate.indexOf(":")).toLowerCase();
      // Single letters like "C:\path" are not URI schemes we want to offer.
      if (scheme.length > 1 && !/^[a-z]:[\\/]/i.test(candidate)) {
        return { text: text, kind: "scheme", url: candidate };
      }
    }

    return { text: text, kind: "text", url: "" };
  }

  return {
    decodeOnce: decodeOnce,
    decodeImageData: decodeImageData,
    decodeCleanImage: decodeCleanImage,
    decodeBlob: decodeBlob,
    decodeDataUrl: decodeDataUrl,
    classifyText: classifyText,
    cleanText: cleanText,
    dataUrlToBlob: dataUrlToBlob,
    imageDataFromBlob: imageDataFromBlob,
    cropImageData: cropImageData,
    downscaleImageData: downscaleImageData,
    tileRects: tileRects,
    cloneImageData: cloneImageData,
    MAX_FULL_DIM: MAX_FULL_DIM,
  };
});
