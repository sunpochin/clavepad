<!-- 檔案用途：ClavePad 繁體中文完整說明書（保留白話介紹與技術架構取捨）。所在層：專案文件。主要關聯：README.md、CONTRIBUTING.md、AGENTS.md、LICENSE。 -->
[English](README.md) · **繁體中文** · [貢獻指南 (Contributing)](CONTRIBUTING.md)

# ClavePad — Salsa YouTube 重音共筆

## 小朋友也懂的介紹（怎麼用、為什麼有效）

以前練 Salsa 聽不準 Clave 跟 Conga 的時候，大家常常盯著影片或亂猜哪一下是第 1 拍。**ClavePad** 就像替同一首 YouTube 歌曲疊上「三張透明貼紙」：

1. **最下面：節拍貼紙（Beat Map）** — 老師邊聽邊點每個 8 拍的第 1 拍（或 4 拍過門翻拍），不怕老歌速度忽快忽慢。
2. **中間：老師小抄層** — 寫上哪段有 Conga 雙擊、Clave 翻邊、或要練的動作，學生打開預設不會誤刪。
3. **最上面：學生筆記層** — 學生可以寫自己的心得、卡關提醒，存進自己的瀏覽器；按一下「分享連結」就能把自己的貼紙壓成一條短短網址丟回群組，讓老師或同學確認後疊加進去，完全不蓋掉原本資料！

而且畫面故意「做減法」：
- **教學濾鏡**：一次只看 `1 & 5`、`Conga Tumbao (2, 4, 4&, 6, 8, 8&)`、`Son Clave` 或 `Rumba Clave`，配合老師正在教的那一層。
- **盲聽毛玻璃（Peek to Check）**：預設可以先蓋上霧面玻璃，純靠耳朵踩步；覺得快跑拍時按住畫面（或按住鍵盤 `P` 鍵）掀開偷看對答案，放開又蓋回去！
- **輕量提示音**：不用一直看螢幕，可以開一點點木魚 Clave 或 Conga 聲音陪著練耳朵，也能在沒播影片時直接試聽拍型。
- **雙引擎播放**：遇到 YouTube 限制嵌入（例如 Error 150 / 101）或有廣告干擾時，一鍵改選本機 MP3 / MP4 音檔，照樣套用同一份共筆，還能真正用 `0.85×` 慢速跟無縫 A-B 循環。
- **細緻播放速度滑桿與快捷鍵**：本機音檔可用滑桿或 `Shift+,`／`Shift+.` 每 `0.05×` 微調（`0.25×`–`2.00×`），特別補齊 Salsa 最實用的 `0.85×／0.90×` 黃金練耳區間且慢放不變調；按 `0` 鍵一鍵回到原速 `1.00×`。若在 YouTube 播放遇到固定檔位限制，畫面也會誠實顯示實際貼齊的速度，不騙人。
- **貼身循環陪練（自動練習設定）**：就像請了一個不會累的小幫手——可以設定重播前先「退 4 拍」聽前一段 `5-6-7-8` 再穩穩接進第 1 拍、每遍之間停 1–5 秒回想剛剛的 `3-2`／`2-3`、每練滿 N 遍自動升速回原速，或是練滿指定次數自動暫停，不用一直跑去按螢幕！
- **多組循環書籤與 `1–9` 快切**：把前奏、過門翻邊（`2-3`／`3-2`）與副歌各自存成書籤（按 `S`），之後按鍵盤 `1–9` 就能一秒跳回那一段的範圍與速度對照聽；打拍區展開或書籤還不到 4 段時，按 `4` 還是會優先標 4 拍過門。

## 為什麼獨立 Repo（不與 Dance Stamp 硬綁）

- **授權分離**：本專案程式碼採 **MIT License**，純 JSON 節拍共筆格式規格採 **CC0 1.0**（見 [LICENSE](LICENSE)），方便老師、DJ、社群與任何商業舞蹈教室自由使用與共建圖譜；`dance-stamp` 本體則是 PolyForm Noncommercial 1.0.0。
- **隱私與 CSP 邊界分離**：`dance-stamp` 主站採零第三方連線與嚴格離線 CSP；本工具需要連網載入 YouTube IFrame API，獨立運作才不會污染主工作台的安全承諾。
- **模組可共用**：核心純運算模組（`src/beat-engine.js`、`src/share-codec.js`）為零相依 Vanilla ES Modules，日後若需要可輕鬆雙向共用。

## 技術架構與取捨

### 1. 三層資料結構（`v: 1` JSON Schema）
```json
{
  "v": 1,
  "vid": "HEv0iBz4Xlc",
  "title": "CALLE VAPOR - NOCHECITA",
  "claveType": "son",
  "fallbackBpm": 180,
  "loop": { "aMs": null, "bMs": null },
  "anchors": [
    { "ms": 0, "beats": 8, "clave": "3-2" },
    { "ms": 2667, "beats": 8, "clave": "3-2" }
  ],
  "layers": [
    {
      "id": "teacher-default",
      "role": "teacher",
      "author": "老師",
      "notes": [
        { "id": "note-1", "startMs": 0, "endMs": 8000, "tag": "conga", "text": "..." }
      ]
    }
  ]
}
```
- **分段線性錨點（Piecewise Linear Anchors）**：真人樂團錄音常有漂拍（Tempo Drift）與 4 拍過門翻邊（Bridge），以每個 8 拍／4 拍的點擊毫秒陣列做區段內插，比單一 BPM＋第一拍精準許多。當只有 1 個錨點時才用 `fallbackBpm`（預設 180 舞者數拍/分）外推；有 2 個以上錨點時僅在前後 1 個樂句內外推，超出則誠實顯示 `outOfRange`，不憑空偽造拍點。
- **16 格半拍網格（`0..15`）**：支援半拍 `&` 擊點，完整表達 Salsa 核心節奏：
  - `1-5`：`1`（index 0）、`5`（index 8）
  - `conga`：Slap `2`（2）、`6`（10）；Open Tone 雙擊 `4`（6）、`4&`（7）、`8`（14）、`8&`（15）
  - `son-clave`：3-2 為 `1, 2&, 4, 6, 7`（0, 3, 6, 10, 12）；2-3 為 `2, 3, 5, 6&, 8`（2, 4, 8, 11, 14）
  - `rumba-clave`：3-2 為 `1, 2&, 4&, 6, 7`（0, 3, 7, 10, 12）；2-3 為 `2, 3, 5, 6&, 8&`（2, 4, 8, 11, 15）

### 2. YouTube 時鐘平滑（PLL-like Smooth Clock）
- YouTube IFrame API 的 `getCurrentTime()` 僅約 4–10 Hz 更新，直接驅動視覺會一格一格跳。
- `createSmoothClock()` 結合 `performance.now()` 與 `playbackRate` 進行本地補間：誤差小於 `280ms` 時每次柔和修正 `25%` 漂移；誤差 `>= 280ms`（例如使用者拖進度條）時立即硬貼齊；暫停或緩衝時立即凍結。

### 3. 零後端網址壓縮分享與非破壞性合併
- `src/share-codec.js` 使用瀏覽器原生 `CompressionStream('deflate-raw')` ＋ Base64URL（前綴 `z1.`；不支援時自動回退純 JSON Base64URL `j1.`）把共筆壓進 `#m=...`。
- 內建白名單驗證：拒絕 `__proto__`／`constructor`／`prototype`、超過 512 KiB、超過 200 個錨點、超過 20 個圖層、每層超過 500 則筆記及無效區間（文字欄位如 `text`/`title`/`author`/`id` 由 `cleanString` 截斷至上限，例如單則最多 1000 字元）。
- 所有外部或使用者文字一律透過 `textContent` 渲染，杜絕 XSS。
- 匯入採用分層非破壞性合併（`mergeDocuments`）：永不覆蓋或刪除本地學生筆記；重複匯入依 `note.id` 保持冪等；若同學的 `student` 圖層 ID 與本地衝突（例如同為 `student-local`），自動重新命名以保留雙方內容。

### 4. 預載 4 首實測 YouTube 歌曲
2026-12-29 從 VM 環境進行 oEmbed 與 embed 頁面實測（實際可嵌入狀況可能因台灣地區 IP 或版權設定不同）：
1. `HEv0iBz4Xlc` — **CALLE VAPOR - NOCHECITA**（Calle Vapor，8:32）— 可嵌入（`playableInEmbed: true`）
2. `r2-N4hh2DWM` — **Maite Hontelé - Nochecita ft. Herencia de Timbiquí**（Maite Hontelé，5:56）— 可嵌入（`playableInEmbed: true`）
3. `qkoqQUcGH1A` — **Marc Anthony x Karol G - Donde Muere el Orgullo (Video Musical 2026)**（Eldorado Música，3:47）— 可嵌入（`playableInEmbed: true`）
4. `OYtHvS7n7ic` — **Marc Anthony, NATHY PELUSO - Como en el Idilio (Official Video)**（marcanthonyVEVO，4:34）— 此環境檢查回傳 `UNPLAYABLE`（恰好可用來測試錯誤診斷與本機音檔切換備援）

> 預載的錨點與筆記均明確標註 `[示範範本]`，僅用於展示三層結構與教學濾鏡操作，並非由自動偵測分析真實音訊產生。

### 5. 細緻播放速度控制（`src/speed-control.js`）
- **純運算模組（零 DOM）**：將 `clampSpeed`（`0.25×`–`2.00×`、以 `Math.round(clamped * 20) / 20` 避開浮點誤差）、`formatSpeedLabel`、`resolveAppliedSpeed` 與 `stepSpeed` 抽離至 `src/speed-control.js` 並附單元測試。
- **雙引擎誠實回報**：本機音檔啟用 `preservesPitch`（含 `webkitPreservesPitch`／`mozPreservesPitch` 檢查）提供連續 `0.05×` 微調；YouTube IFrame API 僅接受離散檔位，滑桿可連續移動避免鍵盤方向鍵卡住，並由 `<output>`、`aria-valuetext` 與提示列誠實回報請求值與實際貼齊檔位，同時把實際倍速同步至 `smoothClock`。
- **原生滑桿樣式與回退**：`<input type="range" id="speed-slider">` 分離 WebKit 與 Firefox 偽元素規則，透過 CSS `progress()` 計算軌道填滿比例並提供 `@supports not` `calc()` 與 JS `--attr-min`／`--attr-max`／`--control-value` 回退，軌道與背景維持 >= 3:1 對比。

### 6. A/B 循環點精細微調（`src/loop-trim.js`）
- **白話說（小朋友也懂）**：以前設循環起點跟終點只能憑感覺按，差 0.1 秒整個 8 拍聽起來就卡卡的。現在播放器下面多了一條軌道與兩支可拖曳的小旗子（A 與 B），還能按 `-1s / -0.1s / +0.1s / +1s` 微調、直接打精準時間（例如 `1:04.25`），或按「吸第 1 拍」自動貼齊老師標好的第 1 拍、「+1句」往後多包一個 8 拍。
- **技術實作與取捨**：純運算邏輯抽離至零 DOM 相依的 `src/loop-trim.js`（不更動 `src/share-codec.js` v1 schema），支援 `formatTimeCentis`（`m:ss.cc`）、嚴格 `parseTimecodeMs`（阻擋負數與秒數 `>= 60`）、`resolveTrackDurationMs`（已知媒體長度直接使用實際值，未載入時才回退估計值與 `60_000ms` 保底防除以 0）、`MIN_LOOP_GAP_MS = 200` 最小間距夾緊且絕不輸出 `aMs >= bMs`、`snapPointToNearestAnchor`（先過濾 `maxDurationMs` 內錨點再排序＋間距守衛）與 `expandLoopByOnePhrase`（依當地錨點區段 BPM 計算 8 拍）。旗子拖曳採用 Pointer Capture（`touch-action: none`）並在放開後寫入儲存；聚焦旗子可用方向鍵微調（`±1s`、`Shift` `±50ms`、`Alt` `±5s`）；時間碼輸入採用 IME 安全 `Enter`（`isComposing || keyCode === 229`）與 `dataset.dirty` 守衛 `blur`（避免截斷既有毫秒精度），觸控裝置熱區 `>= 44px`。

### 7. 循環訓練自動化（`src/practice-automation.js`）
- **白話說（小朋友也懂）**：設定好 A-B 區間後，只要打開「自動練習設定」，它就會照你的節奏幫你先倒數退 2 拍或 4 拍讓你穩穩接進第 1 拍、每遍之間停幾秒喘口氣回想、練滿指定次數自動停下來，甚至每幾遍偷偷幫你加一點速度，雙手完全不用碰螢幕。
- **技術實作與取捨（不更動 `v: 1` Schema）**：
  - 純函式計算固定毫秒（`0.5 / 1 / 2s`）與依 A 點當地 `localBpm` 換算的 Salsa `2 / 4` 拍前導緩衝（`computeLoopStartMs` 夾緊 `>= 0`）。
  - 自動升速依引擎區分：`local` 模式連續累加並四捨五入至小數點 2 位（夾緊 `min(2.0, rampMaxRate)`）；`youtube` 模式改選排序後嚴格大於目前速度且 `<= rampMaxRate` 的最小離散檔位，避免 `+0.05×` 被 IFrame API 彈回卡死，並統一透過 `applySpeed(nextRate, false)` 同步滑桿、`<output>`、`requestedRate`、`playbackRate`、`smoothClock` 與 `#speed-note`。
  - 休息倒數採單一 `restTimerId` 並於手動暫停、手動跳轉、本機 `seeking`、手動調整循環起終點（`applyLoopNudge`／`snapLoopPointToAnchor`／`commitLoopInput`／拖曳旗子／`+1句`）、清除／關閉循環、切歌、切換本機檔、試聽拍型及 `pagehide` 時統一呼叫 `cancelPracticeRest()`，杜絕過期計時器幽靈續播；休息期間手動按播放／Space 或觸發播放器 `play`／`PLAYING` 事件則改經 `resumeFromPracticeRest()` 回到含前導起點並更新冷卻時間，避免重複計數同一遍；針對 YouTube iframe 暫停拖曳不發出 `seeking` 的限制，另以 `shouldCancelRestOnPausedDrift()` 偵測偏移 `>= 500ms`（前 `400ms` 含高倍速停穩緩衝）自動取消休息。

### 8. 多組獨立循環區間書籤與 `1–9` 快切（`src/loop-sections.js`）
- **白話說（小朋友也懂）**：一首 Salsa 歌常常有好幾段想反覆聽（像前奏 `2-3`、過門翻邊變 `3-2`、副歌動作）。先把 A-B 循環調好後按 `S` 存成書籤（還能取名字、順便記下速度跟 Clave 方向），以後按鍵盤 `1–9` 就能一秒切過去對照聽；如果打開打拍區或書籤還不到 4 段，按 `4` 還是會優先幫你標 4 拍過門。
- **技術實作與取捨（不更動 `v: 1` Schema）**：
  - 每首曲目獨立以 `clavepad-loop-sections-v1:<videoKey>` 存在瀏覽器 `localStorage`（上限 30 段、單檔匯入上限 256 KiB），**完全不改動** `src/share-codec.js` 的 `v: 1` 分享格式；`loadLoopSections()`／`saveLoopSections()` 在 `try` 區塊內延後解析 `globalThis.localStorage`，避免隱私瀏覽阻擋時 `SecurityError` 從預設參數逃逸。
  - 內建原型污染與循環參照防護（拒絕 `__proto__`／`constructor`／`prototype`）、純函式 CRUD 與 `↑↓` 排序、IME 安全 `Enter`（`isComposing || keyCode === 229`）行內改名，所有動態文字一律以 `textContent` 渲染；非破壞性 JSON 匯入在 `await file.text()` 前先鎖定 `targetVideoKey`，避免讀檔期間切歌導致書籤誤存至新曲目。
  - 數字鍵裁決抽成純函式 `resolveNumberHotkeyAction()` 以利單元測試；套用書籤統一串接 `applySpeed(section.rate, false)`、`cancelPracticeRest()`、重設 `completedReps` 與 `getLoopStartTargetMs()` 前導緩衝，並在任何手動調整 A-B 循環時清除作用中書籤高亮，避免顯示過期狀態。

## 本地開發與測試

僅需安裝 [Bun](https://bun.sh/)（無須 `npm install`）：

```bash
bun test        # 執行純邏輯與分享編解碼單元測試
bun run dev     # 啟動本地靜態伺服器（預設 http://localhost:4173）
bun run build   # 打包靜態資產與 Cloudflare _headers 至 dist/
```

## 部署到 Cloudflare（Workers Static Assets）

白話說，這就像把已經裝箱的網頁放上全世界都連得到的免費書架，學生只要點網址就能開，不用再開著你自己的電腦。

技術上，專案已附 [wrangler.jsonc](wrangler.jsonc) 與 [scripts/build.ts](scripts/build.ts)：執行 `bun run build` 只會輸出 `index.html`、`src/`、`LICENSE` 與 `dist/_headers`（含 YouTube 嵌入必須的 `Referrer-Policy: strict-origin-when-cross-origin`、`Content-Security-Policy`、`X-Content-Type-Options: nosniff` 與 `Permissions-Policy`），排除 `tests/`、`server.ts`、文件與 `.github/`。兩種部署方式擇一：

1. **CLI 部署**：設定 `CLOUDFLARE_API_TOKEN`（需具備 Edit Cloudflare Workers 權限）後執行：
   ```bash
   bun run deploy:cf
   ```
2. **Git 自動部署（免提供 Token）**：將本專案推上獨立 GitHub repo 後，在 Cloudflare Dashboard 連接該 repo（Workers Builds 會自動讀取 `wrangler.jsonc` 執行 `bun run build` 並發布 `./dist`）。

## 競品對照與開源宣傳資源

| 面向 | ClavePad（MIT + CC0 1.0） | 通用 YouTube Looper（如免費無廣告的 TubeRepeat） |
| --- | --- | --- |
| 核心定位 | Salsa 樂理視覺化與師生共筆 | 通用 A-B 區間循環（樂器、語言、一般編舞） |
| 減法重音視覺化 | 16 格半拍網格（`1 & 5`／Conga／Son／Rumba Clave） | 無 |
| 盲聽對答案 | 盲聽毛玻璃，按住畫面或 `P` 鍵暫時掀開 | 無 |
| 抗漂拍打拍器 | `T` 標第 1 拍、`4` 標過門翻邊，分段線性內插 | 無 |
| 共筆與分享 | 三層筆記（IndexedDB 為主、`localStorage` 備援）、`#m=z1.` 壓縮分享與非破壞性合併 | 單一 A-B 循環區間網址分享 |
| 嵌入受阻備援 | 一鍵切換本機 MP3／MP4 續用同一份共筆與 `0.85×` | 無（不讀本機音檔） |

> 公平註記：TubeRepeat（`tuberepeat.app`）同樣免費、免帳號且無額外網站廣告，適合通用循環練習；完整對照與 ClavePad 的誠實限制（無 AI 自動抓拍、YouTube 檔位限制、手機真機驗收追蹤中）詳見 [docs/COMPARISON.md](docs/COMPARISON.md)。

更多資源：
- 競品對照與誠實限制：[docs/COMPARISON.md](docs/COMPARISON.md)
- 多管道宣傳文案與 20 秒 Demo GIF 分鏡腳本：[docs/LAUNCH_COPY.md](docs/LAUNCH_COPY.md)
