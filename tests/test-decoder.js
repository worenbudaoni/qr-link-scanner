const QRCode = require("qrcode");
const { PNG } = require("pngjs");
const Decoder = require("../extension/decoder.js");

function toImageData(png) {
  return { data: new Uint8ClampedArray(png.data), width: png.width, height: png.height };
}

async function makeQr(text, size) {
  const buf = await QRCode.toBuffer(text, { type: "png", width: size || 300, margin: 2, errorCorrectionLevel: "M" });
  return toImageData(PNG.sync.read(buf));
}

function blank(width, height, rgb) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgb[0];
    data[i + 1] = rgb[1];
    data[i + 2] = rgb[2];
    data[i + 3] = 255;
  }
  return { data, width, height };
}

function paste(dst, src, ox, oy) {
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const si = (y * src.width + x) * 4;
      const di = ((oy + y) * dst.width + (ox + x)) * 4;
      const a = src.data[si + 3] / 255;
      dst.data[di] = Math.round(src.data[si] * a + dst.data[di] * (1 - a));
      dst.data[di + 1] = Math.round(src.data[si + 1] * a + dst.data[di + 1] * (1 - a));
      dst.data[di + 2] = Math.round(src.data[si + 2] * a + dst.data[di + 2] * (1 - a));
      dst.data[di + 3] = 255;
    }
  }
}

let failures = 0;
function check(name, condition, extra) {
  if (condition) {
    console.log("  PASS", name, extra || "");
  } else {
    failures++;
    console.log("  FAIL", name, extra || "");
  }
}

(async () => {
  console.log("1) clean QR (https URL)");
  const qr1 = await makeQr("https://example.com/path/page?x=1&y=2#top", 320);
  const r1 = Decoder.decodeImageData(qr1);
  check("decoded", !!r1 && r1.text === "https://example.com/path/page?x=1&y=2#top", r1 && r1.strategy);
  if (r1) {
    const c1 = Decoder.classifyText(r1.text);
    check("classified http", c1.kind === "http" && c1.url === r1.text, c1.url);
  }

  console.log("2) tiny QR (80px)");
  const qr2 = await makeQr("https://tiny.example.org/abc", 100);
  const r2 = Decoder.decodeImageData(qr2);
  check("decoded", !!r2 && r2.text === "https://tiny.example.org/abc", r2 && r2.strategy);

  console.log("3) small QR pasted in 1920x1080 white screenshot");
  const shot = blank(1920, 1080, [245, 247, 250]);
  paste(shot, await makeQr("https://small-in-screenshot.example.com/q?code=42", 150), 1700, 900);
  const t0 = Date.now();
  const r3 = Decoder.decodeImageData(shot);
  check("decoded", !!r3 && r3.text.includes("small-in-screenshot"), r3 && r3.strategy + " in " + (Date.now() - t0) + "ms");

  console.log("4) empty screenshot returns null");
  const r4 = Decoder.decodeImageData(blank(1366, 768, [255, 255, 255]));
  check("null", r4 === null, "elapsed " + (Date.now() - t0) + "ms total");

  console.log("5) inverted QR (light on dark)");
  const inv = await makeQr("https://inverted.example.com/x", 300);
  for (let i = 0; i < inv.data.length; i += 4) {
    inv.data[i] = 255 - inv.data[i];
    inv.data[i + 1] = 255 - inv.data[i + 1];
    inv.data[i + 2] = 255 - inv.data[i + 2];
  }
  const r5 = Decoder.decodeImageData(inv);
  check("decoded", !!r5 && r5.text === "https://inverted.example.com/x", r5 && r5.strategy);

  console.log("6) classifyText cases");
  const cases = [
    ["www.example.com/a/b", "http", "https://www.example.com/a/b"],
    ["example.com", "http", "https://example.com/"],
    ["HTTP://Example.COM/Path", "http", "http://example.com/Path"],
    ["<https://angle.example.com/x>", "http", "https://angle.example.com/x"],
    ["\u200Bhttps://zw.example.com/\uFEFF", "http", "https://zw.example.com/"],
    ["mailto:someone@example.com", "scheme", "mailto:someone@example.com"],
    ["weixin://dl/business/?t=abc", "scheme", "weixin://dl/business/?t=abc"],
    ["C:\\Users\\demo\\file.txt", "text", ""],
    ["hello world", "text", ""],
    ["2026-12-23", "text", ""],
    ["just-text", "text", ""],
  ];
  for (const [input, kind, url] of cases) {
    const c = Decoder.classifyText(input);
    check(JSON.stringify(input), c.kind === kind && c.url === url, `=> ${c.kind} ${c.url}`);
  }

  console.log("7) JSON / plain text QR");
  const payload = '{"name":"张三","tel":"13800000000"}';
  const r7 = Decoder.decodeImageData(await makeQr(payload, 320));
  check("decoded text", !!r7 && r7.text === payload, r7 && r7.strategy);

  console.log("8) 4K-sized photo downscale path");
  const big = blank(3000, 2000, [30, 30, 30]);
  paste(big, await makeQr("https://big-photo.example.com/from4k", 700), 1100, 600);
  const t8 = Date.now();
  const r8 = Decoder.decodeImageData(big);
  check("decoded", !!r8 && r8.text === "https://big-photo.example.com/from4k", r8 && r8.strategy + " in " + (Date.now() - t8) + "ms");

  console.log(failures === 0 ? "\nALL TESTS PASSED" : `\n${failures} TEST(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
