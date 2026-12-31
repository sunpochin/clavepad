# ClavePad — Chrome MV3 輕量浮動外掛版

## 小朋友也懂的白話說明（為什麼要做、怎麼用）

很多經典的老 Salsa 影片（例如 Fania、Sony、VEVO 官方頻道）會鎖住「不准別的網站嵌入播放」，所以網頁版有時會跳出 **Error 150**。

這個 Chrome 小外掛就像一張 **「可以貼在 YouTube 影片角落的透明節拍小抄」**：
- 直接浮在原本的 `youtube.com/watch?v=...` 影片頁面上，讀取 YouTube 自己正在播的秒數，**完全不會撞到 Error 150**！
- **單一資料來源**：直接打包網頁版既有的節拍核心（`beat-engine.js`）和分享壓縮工具（`share-codec.js`），不重寫第二套。
- **同一個 `#m=z1...` 暗號互通**：老師在電腦外掛標記完拍點，複製 `#m=z1...` 貼給手機上的同學，網頁版一開就能直接用；反過來貼回外掛也會「非破壞性疊加」，不會蓋掉你原本存好的資料！
- **不偷看、不上傳、不吵人**：只申請「本機儲存（`storage`）」一個權限，不碰 Cookie、不碰瀏覽紀錄、不連任何第三方伺服器。沒在練舞時點一下「收合」，它就縮成角落小徽章，動畫和快捷鍵全部停下來休息。

### 日常操作方式
1. 在 YouTube 打開任一 `/watch?v=...` 影片頁面，右下角會出現 ClavePad 浮動條。
2. 切換減法濾鏡：`1 & 5`、`Conga`、`Son`、`Rumba`、`全 8 拍`。
3. 點 **盲聽 (P)** 蓋上毛玻璃靠耳朵踩步；覺得快跑拍時，按住遮罩或按住鍵盤 **P** 偷看對答案。
4. 用 **耳朵 EQ（E）** 當耳朵顯微鏡抓鼓點：
   - **原音**：不套用濾鏡（Bypass），隨時 A/B 對照。
   - **鼓 & Bass（Low-Pass 260Hz）**：把人聲與銅管濾掉，讓 Conga Open 與 Tumbao Bass 浮出來。
   - **高頻打擊（High-Pass 1800Hz）**：讓 Campana 牛鈴、Güiro 與 Conga Slap 更清楚。
   - 收合面板時會保留目前開啟的 EQ（並在角落徽章顯示 `低頻EQ` / `高頻EQ`），方便邊看舞步邊聽；切換影片或離開 `/watch` 則自動切回原音。
5. 面板**展開**且沒在輸入框打字時：
   - 按 **T**（或點「第 1 拍」）記下每個 8 拍的第 1 拍。
   - 按 **4**（或點「過門翻拍」）把前一段改為 4 拍過門並翻轉 `3-2 ↔ 2-3`。
   - 按 **E** 依序循環切換 **原音 → 鼓 & Bass → 高頻打擊**。
   - 用 **設 A / 設 B / 循環開** 直接控制原生 `<video>` 循環練習片段。
6. 點 **收合** 縮成徽章後，鍵盤 **T / 4 / P / E** 會完全還給 YouTube（劇院模式、跳轉 40% 等原生功能正常運作），動畫迴圈也會立即停止。

---

## English Technical Guide

### Architecture & Privacy Guarantees
- **Manifest V3 minimal permissions** (`extension/manifest.json`):
  - `permissions: ["storage"]` only (per-video BeatMaps & UI preferences stored locally in `chrome.storage.local`).
  - No `host_permissions`, no `<all_urls>`, no `tabs`, no `cookies`, no `scripting`, no background service worker, no `externally_connectable`, and zero third-party network requests.
  - `content_scripts` matches `https://www.youtube.com/*` so SPA transitions from the homepage into `/watch` are captured, while runtime mounting is strictly gated on `https://www.youtube.com/watch?v=<11-char-id>` via `extension/bridge.js`.
- **Single source of truth** (`scripts/build-extension.ts`):
  - Copies `src/beat-engine.js` and `src/share-codec.js` directly alongside `extension/*` (including `extension/audio-eq.js`) into `dist-extension/`, with zero code duplication or modification to `index.html`, `src/*`, or `scripts/build.ts`.
  - Loaded via MV3 dynamic `import(chrome.runtime.getURL(...))` through `web_accessible_resources` scoped strictly to `https://www.youtube.com/*` (leaving `use_dynamic_url` at its default so relative `./beat-engine.js` imports inside `share-codec.js` resolve reliably).
- **Audio EQ Microscope (`extension/audio-eq.js`)**:
  - Zero extra permissions (`permissions: ["storage"]` unchanged). Uses native Web Audio `AudioContext.createMediaElementSource(video)` directly on same-origin `video.html5-main-video` — something a cross-origin YouTube IFrame embed cannot do.
  - Lazy attachment & `WeakMap` cache: never attaches on page load (prevents autoplay muting), never calls `audioCtx.close()` on SPA navigation or unmount (closing would permanently silence YouTube's reused `<video>` element); instead smoothly ramps back to dry Bypass.
  - 3-branch parallel mixer with 4th-order (`24 dB/oct` LR4, two cascaded Butterworth stages with `Q = 20 * Math.log10(Math.SQRT1_2) ≈ -3.0103 dB` because Web Audio `lowpass`/`highpass` `Q` is expressed in dB) Low-Pass (`260 Hz`) / High-Pass (`1800 Hz`) `BiquadFilterNode` chains and `20 ms` linear crossfades to eliminate clicks/pops.
  - Verifies/resumes `AudioContext` (handling `suspended`/`interrupted`/`closed`) and checks `mediaKeys` / un-CORS'd cross-origin `currentSrc` **before** calling `createMediaElementSource(video)`, so failed unlocks, mid-resume cancellations, or DRM-protected videos never get permanently muted.
  - EQ mode is intentionally session-only (not persisted across reloads) so non-Salsa videos never start muffled. DRM/EME-protected streams or conflicting audio extensions gracefully fall back to Bypass with an honest status message.
  - Platform limit: desktop browsers only (Chrome / Edge / Brave / Firefox); mobile iOS Safari, LINE in-app browser, and the YouTube App cannot run this MV3 extension.
- **Shadow DOM & XSS Isolation**:
  - Entire UI mounts inside an open Shadow DOM root (`adoptedStyleSheets` with `<style>` fallback) with private CSS tokens so YouTube dark/light CSS never leaks in and ClavePad never alters YouTube layout.
  - All dynamic strings (video titles, authors, notes, status messages) are rendered strictly via `textContent` / DOM creation helpers — zero `innerHTML`.
- **Native `<video>` Sync & SPA Lifecycle**:
  - Reads `currentTime`, `playbackRate`, `paused`, and seeks directly on `video.html5-main-video`, bypassing IFrame API postMessage jitter and Error 150.
  - Listens to `yt-navigate-finish` (plus `popstate` and `pagehide`), cancels `requestAnimationFrame` loops and video event listeners whenever navigating away from `/watch`, pausing, hiding the tab, or collapsing to the badge.
- **Shortcut Isolation**:
  - Uses `ev.composedPath()` inside a capture-phase listener so typing inside Shadow DOM inputs never triggers YouTube hotkeys or ClavePad tapper shortcuts.
  - `T`, `4`, `P`, and `E` are only intercepted when the panel is expanded and focus is not inside an editable element.
- **Share Link Interop (`#m=z1...` / `j1...`)**:
  - Accepts full ClavePad web URLs, `#m=...` hashes, or bare `z1.` / `j1.` tokens.
  - Refuses cross-video imports when `incoming.vid !== currentVid`.
  - Uses `mergeDocuments()` for idempotent, non-destructive layering.
  - Exports raw `#m=z1...` by default (no hardcoded unverified production host); users may optionally enter their own ClavePad web app base URL (validated to `http:`/`https:` without credentials) and save it in `chrome.storage.local`.

### Build & Load Unpacked in Chrome / Chromium
1. Make sure [Bun](https://bun.sh/) is installed (no `npm install` needed).
2. Build the self-contained extension bundle:
   ```bash
   bun run build:ext
   ```
   This validates `extension/manifest.json` and writes `dist-extension/` (gitignored).
3. Open `chrome://extensions` in Chrome or Chromium.
4. Enable **Developer mode** (top-right toggle).
5. Click **Load unpacked** and select the `dist-extension/` folder.
6. Visit `https://www.youtube.com/watch?v=OYtHvS7n7ic` (or any YouTube `/watch` track) to verify the floating overlay.

### Verification Status
- Automated unit tests (`bun test`), web build (`bun run build`), and extension build/manifest validation (`bun run build:ext`) are run on the repo.
- **Unverified on headless VM**: Interactive Chrome GUI loading (`chrome://extensions` → Load unpacked), live playback testing, and real-time Web Audio EQ listening/DRM behavior on `https://www.youtube.com/watch?v=OYtHvS7n7ic` must be verified manually in a desktop Chrome browser.
