# 二维码链接扫描器（QR Link Scanner）

一款 Manifest V3 浏览器扩展：从图片、网页截图或手动框选的页面区域中识别二维码，提取其中的网址、URI 链接或文本，一键打开或复制。**全部解码在本地完成**，不上传图片、不联网、无账号、无统计追踪。

适用于 Chrome / Edge 116 及以上版本（Chromium MV3）。

<p align="center">  
  <img src="assets/preview.png" alt="二维码链接扫描器：扫一下，链接即得——弹窗中显示识别出的链接结果与最近记录">  
</p>

## 功能特性

- **四种入口**
  - **扫描当前页面**：一键截取当前标签页，自动在整页中查找二维码并提取链接。
  - **框选区域**：页面冻结为带截图的遮罩，拖动鼠标框选任意区域即可识别，`Esc` 取消。
  - **图片识别**：弹窗内拖入图片、点击选择文件，或直接 `Ctrl+V` 粘贴截图（支持 PNG / JPG / WebP / BMP 等常见格式）。
  - **右键图片**：在任意网页图片上右键 →「识别图片中的二维码」，结果卡片直接显示在页面右下角。
- **结果自动分类**
  - 网址链接：`http/https` 地址，以及未写协议的裸域名（自动补全 `https://`）。
  - URI 链接：`mailto:`、`tel:`、应用自定义协议等。
  - 文本内容：会议纪要、地址、编号等非链接内容按纯文本展示，支持一键复制。
  - 未识别时给出清晰原因与重试建议。
- **多策略本地解码**：整图 → 半尺寸 → 2×2 / 3×3 重叠分块逐块识别，支持反色二维码（浅色码点在深色背景上）和截图中较小的二维码。
- **最近记录**：自动保存最近 10 条成功结果并去重，可再次复制或打开，支持一键清空。
- **隐私友好**：所有解码使用内置的 [jsQR](https://github.com/cozmo/jsQR) 在浏览器本地完成，不加载任何远程代码，不上传用户数据。

## 安装

1. 克隆或下载本仓库（Code → Download ZIP 后解压）。
2. 打开 `chrome://extensions/`（Edge 为 `edge://extensions/`），开启右上角「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择仓库里的 **`extension/`** 文件夹。
4. 建议把扩展图标固定到工具栏。

## 使用说明

1. **扫描当前页面**：切换到要识别的网页，点击工具栏扩展图标 →「扫描当前页面」。适合页面上的二维码较大、较清晰的场景。
2. **框选区域**：点击「框选区域」后弹窗自动关闭，页面变暗并显示当前截图；按住鼠标左键拖动框住二维码区域，松开即开始识别，按 `Esc` 取消。结果卡片出现在页面右下角。
3. **图片识别**：打开弹窗，把图片拖入虚线框、点击虚线框选择文件，或直接按 `Ctrl+V` 粘贴截图。
4. **右键图片**：在网页的二维码图片上点右键 →「识别图片中的二维码」。成功时扩展图标角标显示 `✓`，未识别显示 `!`（8 秒后自动消失）。
5. **最近记录**：弹窗底部保留最近 10 条成功结果（按内容去重），可点击记录重新打开/复制，或点「清空」删除。

## 权限说明

| 权限                             | 用途                                                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `host_permissions: <all_urls>` | 用户主动操作时：① 用 `chrome.tabs.captureVisibleTab` 截取当前标签页；② 右键图片识别时读取该图片像素（图片可能托管在 CDN 等不同域名）；③ 向当前页面注入框选遮罩与结果卡片。 |
| `scripting`                    | 在用户主动点击后，向当前标签页注入 `content/content.js`。                                                                     |
| `storage`                      | `chrome.storage.local` 保存最近 10 条结果；`chrome.storage.session` 临时保存最近一次结果用于恢复显示。均仅保存在本地。                       |
| `contextMenus`                 | 添加图片右键菜单项「识别图片中的二维码」。                                                                                       |
| `clipboardWrite`               | 仅在用户点击「复制」时写入剪贴板。                                                                                           |

- 扩展不收集、不出售、不共享任何用户数据；不包含统计、广告或第三方 SDK。
- 页面上的截图与图片只在内存中解码，识别后即释放；不保存原图。
- 唯一的网络请求发生在用户主动对图片点击右键菜单时：读取该图片本身的像素用于本地解码；扩展不会在后台主动发起网络请求。

## 识别策略

核心逻辑位于 [`extension/decoder.js`](extension/decoder.js)（不依赖 DOM，可在 Node 中直接测试）：

1. 原尺寸整图识别（超过 2400px 自动等比缩小，避免卡顿）；
2. 整图缩小到 50% 再识别（适合大二维码、有噪点或轻微透视的照片）；
3. 2×2 重叠分块逐块识别；
4. 3×3 重叠分块逐块识别；
5. jsQR 启用 `attemptBoth` 反色尝试，总时间预算约 8 秒。

结果分类 `classifyText()` 会清理不可见字符、处理尖括号包裹的 URL、补全裸域名协议，并区分 `http` / `scheme` / `text` 三类。

## 目录结构

```
qr-link-scanner/
├─ extension/                  # 可直接加载到浏览器的扩展本体
│  ├─ manifest.json            # Manifest V3 配置
│  ├─ background.js            # Service Worker：右键菜单、区域扫描流程、角标、打开链接
│  ├─ decoder.js               # 解码核心：多策略扫描 + 结果分类（UMD，可在 Node 中测试）
│  ├─ popup.html / popup.css / popup.js
│  ├─ content/content.js       # 注入脚本：框选遮罩 + 页面内结果卡片（Shadow DOM 隔离样式）
│  ├─ lib/jsQR.js              # 内置 jsQR 1.4.0（Apache-2.0）
│  ├─ icons/                   # 16 / 32 / 48 / 128 图标
│  └─ THIRD_PARTY_NOTICES.txt  # 第三方许可声明
├─ tests/                      # 单元测试与端到端测试（Node + puppeteer-core）
├─ scripts/package.py          # 打开发布包 dist/qr-link-scanner-<version>.zip
├─ assets/preview.png          # README 简介图
├─ .github/workflows/ci.yml    # CI：解码单元测试 + 打包校验
├─ LICENSE                     # MIT（jsQR 为 Apache-2.0，见 THIRD_PARTY_NOTICES.txt）
└─ README.md
```

## 开发与测试

无需构建步骤，修改 `extension/` 后在扩展管理页点击刷新即可。

### 解码单元测试

不需要浏览器，Node 18+ 即可运行：

```bash
cd tests
npm install
npm run test:decoder
```

覆盖：清晰二维码、小尺寸二维码、嵌入 1920×1080 截图的小二维码、反色二维码、3000×2000 大图、纯文本 / JSON 负载、URL 分类边界（裸域名、尖括号、不可见字符、`mailto:`、`weixin://`、`C:\` 路径等）。

### 端到端测试（无头 Chrome）

`tests/e2e.js` 会加载 `extension/` 并驱动弹窗上传、剪贴板复制、框选遮罩、右键图片流程、历史记录恢复等 32 项检查。

> **注意**：正式版 Chrome 137+ 已禁用 `--load-extension`，端到端测试需要使用 **Chrome for Testing**。可用 `npx @puppeteer/browsers install chrome@stable --path .browsers` 下载，并把 `CHROME_PATH` 指向其可执行文件。

```bash
cd tests
npm install

# macOS / Linux 示例（路径以实际下载结果为准）
CHROME_PATH="$PWD/../.browsers/chrome/mac-arm64-*/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
  npm run test:e2e

# Windows（Git Bash）示例
CHROME_PATH="../.browsers/chrome/win64-*/chrome-win64/chrome.exe" npm run test:e2e
```

测试过程中生成的图片与截图位于 `tests/fixtures/`、`tests/screenshots/`（已在 `.gitignore` 中忽略）。

### 打包发布

```bash
python scripts/package.py
# → dist/qr-link-scanner-1.0.0.zip  （manifest.json 位于 zip 根目录）
```

打包脚本会校验必需文件、`manifest.json` 位置与 zip 完整性。

## 已知限制

- 浏览器内置受保护页面（浏览器设置页、扩展管理页、扩展商店等）不支持截图或脚本注入，会提示切换到普通网页。
- 少数受登录态或防盗链保护的图片，右键识别失败时请改用弹窗里的「扫描当前页面」或「框选区域」。
- 如需识别本地 `file://` 页面或其中的图片，请先在扩展详情页开启「允许访问文件网址」。
- 仅支持二维码（QR Code），不支持条形码等其他码制；界面目前为简体中文。
- 识别不到时请尽量保证二维码清晰、完整并留出四周白边，或放大页面后框选更小的区域再试。

## 贡献

欢迎提交 Issue 和 Pull Request。提交前请先运行 `npm run test:decoder`，改动交互或注入逻辑时建议同时跑通 `npm run test:e2e`。

## 许可证

- 本项目代码以 [MIT License](LICENSE) 开源，版权归 `qr-link-scanner contributors` 所有。
- 内置的 `extension/lib/jsQR.js`（jsQR 1.4.0）使用 [Apache License 2.0](https://github.com/cozmo/jsQR)，声明见 [`extension/THIRD_PARTY_NOTICES.txt`](extension/THIRD_PARTY_NOTICES.txt)。

## English Overview

**QR Link Scanner** is a Manifest V3 browser extension that decodes QR codes from uploaded/pasted images, screenshots of the active tab, a user-dragged screen region, or right-clicked web images. It classifies the payload (URL / URI / plain text) and lets you open or copy it in one click. All decoding happens locally via the bundled jsQR library — no remote code, no accounts, no tracking, and no data leaves the device. Includes Node unit tests and 32 headless-Chrome E2E checks.
