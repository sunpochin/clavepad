<!-- 檔案用途：ClavePad 多管道發布與宣傳文案範本（含 20 秒 Demo GIF 分鏡腳本），統一使用佔位符且嚴禁不實競品敘述或未授權影音。所在層：專案文件層。主要關聯：README.md、docs/COMPARISON.md、src/songs.js。 -->
# ClavePad 發布文案包（Launch Copy Kit）

> **發布前必讀檢查清單**
> 1. 下列文案中的 **`[LIVE_URL]`** 與 **`[DEMO_GIF_URL]`** 為佔位符。**部署完成並實測可用前，請勿填入未驗證網址**；發布前請手動替換成真實網址，或只附 GitHub Repo（`https://github.com/sunpochin/clavepad`）。
> 2. **事實紅線**：絕對**不要**把 `tuberepeat.app`（TubeRepeat）寫成付費、塞滿廣告或營利型 SaaS；它同樣免費、無額外網站廣告、免帳號。正確的切入點是「通用 A-B 循環 vs Salsa 專屬樂理＋抗漂拍＋三層共筆」。
> 3. **隱私與版權紅線**：示範 GIF 或截圖**只用可公開嵌入的示範曲（如 `HEv0iBz4Xlc`）**或合成畫面；**嚴禁**錄入私人學員影片、教室側拍人臉或未授權音源檔案。
> 4. **誠實標示限制**：預載錨點請明確說明為 `[示範範本]`（無 AI 自動抓拍），且 YouTube 嵌入會受 VEVO／版權限制（可切本機檔備援）。

---

## 白話說與受眾策略（為什麼不同地方要講不同重點）

就像賣一把「會自動提醒節拍的廚師刀」，你跟媽媽聊天會說「切菜比較整齊不累」，但跟工程師朋友聊天會說「鋼材角度和免插電設計」。宣傳 ClavePad 也是一樣：

- **舞者／Salsa 教室／LINE 群組**：大家最痛的是「聽不到 Conga 4/4& 與 Clave」、「盯著影片不敢踩」、「老師講完下課就忘」。所以先講 **盲聽毛玻璃、減法濾鏡、丟 LINE 就能疊加筆記**，少講技術名詞。
- **社群短貼文（Threads／Facebook）**：重點在「共鳴＋有梗＋3 秒看懂差異」，點出為什麼一般的 YouTube 循環器還少一味，再附一句免費免帳號＋開源。
- **華語開發者週刊（阮一峰科技愛好者週刊）**：讀者喜歡小而美、零後端、解決真實問題、技術設計有意思的免費工具。要講清楚 `deflate-raw` 網址壓縮、`PLL-like` 平滑時鐘、MIT + CC0 授權分離。
- **英文 Salsa 社群（`r/Salsa`／`r/latinmusic`）**：強調 Salsa 音樂性（Son vs Rumba Clave、3-2/2-3 flip on 4-beat bridges、Conga tumbao、tempo drift），語氣謙虛實用、誠實說明沒有 AI 自動抓拍。
- **英文工程師社群（Hacker News `Show HN`／`r/opensource`／`r/webdev`）**：直球講零相依 Vanilla ES Modules、Zero-backend URL hash state（`CompressionStream('deflate-raw')`）、piecewise linear interpolation、PLL-like clock smoothing for YouTube IFrame API、prototype-pollution hardened non-destructive merge，並主動提到現有限制與與 `tuberepeat.app` 等免費工具的定位差異。

---

## 範本 1：台灣 Salsa 教室／LINE 群組／舞友分享短文（繁體中文）

```text
跟大家分享一個自己做來練 Salsa 音樂性的免費小工具「ClavePad」🎶

練舞時是不是常常遇到這幾件事：
1. 老師叫大家聽 Conga 的 4/4&、8/8& 雙擊，結果耳朵只聽到銅管跟主唱
2. 盯著螢幕看拍子很順，一轉頭去跳 social 又飄掉
3. 群組裡大家截圖、貼時間點筆記超亂，想整理在一起卻很麻煩

ClavePad 不用註冊帳號、完全免費也沒有額外廣告，打開網址就能把 YouTube 歌疊上「三張透明貼紙」：
✅ 減法重音濾鏡：一次只看 1 & 5、Conga、Son Clave 或 Rumba Clave，畫面不會閃到眼花
✅ 盲聽毛玻璃：預設把拍子蓋住純用耳朵踩，懷疑走歪再按住畫面（或 P 鍵）偷看對答案
✅ 輕量提示音：可疊加一點木魚 Clave／Conga 聲，也能微調 ±150 ms 對拍
✅ 三層共筆：老師層預設唯讀不怕誤刪，自己的筆記按「分享」就壓成短網址丟回群組，別人點開能疊加不會蓋掉原本的
✅ 遇到 VEVO 不能播也沒關係：一鍵切自己本機的 MP3／MP4，繼續套用同一份筆記，還能開 0.85× 慢速循環

試玩網址：[LIVE_URL]
原始碼（MIT 開源）：https://github.com/sunpochin/clavepad

小提醒：目前沒有 AI 自動抓拍，內建 4 首歌的拍點是 [示範範本]；真正要練某段 20–40 秒，可以請老師或自己用 T 鍵點第 1 拍、4 鍵標 4 拍過門翻拍！歡迎試玩跟我說哪邊不好用（iPhone／LINE 內建瀏覽器也還在持續測～）。
```

---

## 範本 2：Threads / Facebook 貼文（繁體中文、有梗好讀）

```text
學 Salsa 最崩潰的瞬間之一：
老師：「這首很簡單，就聽 Conga 的雙擊跟 2-3 Clave 啊！」
我：「有喔，我聽到了（其實只聽到主唱跟空氣）。」

於是週末怒寫了一個零後端、免費免帳號的小工具——ClavePad 🥁

概念很簡單，就像在 YouTube 上疊三張透明貼紙：
1️⃣ 最下面放節拍底圖（老歌會漂拍？遇到 4 拍過門翻邊？按 T 跟 4 手動釘圖釘，分段線性內插不跑掉）
2️⃣ 中間放老師小抄（預設唯讀，手滑刪不掉）
3️⃣ 最上面放你的崩潰筆記（按分享直接用瀏覽器壓成 #m= 網址丟 LINE，朋友點開是「疊加」不是覆蓋）

我最愛的功能是「盲聽毛玻璃」：
平常把 16 格拍點霧化蓋起來，逼自己先靠耳朵踩步；覺得快出事的時候按住畫面（或 P 鍵）偷掀開一角對答案，放開又蓋回去，超像考試偷看小抄但其實是在練耳朵 😂

另外也很怕遇到某些 VEVO 歌鎖嵌入（Error 150），所以做了一鍵切換本機 MP3／MP4 備援，剛寫的筆記完全不會不見，本機還多解鎖 0.85× 慢速！

※ 先講清楚：沒有什麼 AI 神級抓拍（內建幾首只是示範範本，靠耳朵點 T 才是真的），也沒有要取代像 TubeRepeat 那種超好用的免費通用循環器——只是把 Salsa 最煩的 Clave／Conga／過門翻拍／師生共筆補齊而已。

體驗網址：[LIVE_URL]
動圖預覽：[DEMO_GIF_URL]
開源（程式碼 MIT／JSON 格式 CC0 1.0）：https://github.com/sunpochin/clavepad

有在跳 Salsa 或教課的朋友歡迎玩玩看，尤其是如果你用手機開覺得卡或哪個按鈕難按，拜託直接噴我，我來修 🙏
```

---

## 範本 3：阮一峰科技愛好者週刊（`ruanyf/weekly`）工具自薦稿

> 說明：投稿至 `github.com/ruanyf/weekly` 的 Issues 時，建議附上真實截圖或 `[DEMO_GIF_URL]`，精簡說明定位與技術亮點。

```markdown
標題：ClavePad：零後端開源的 Salsa YouTube 重音視覺化與分層共筆工具

一個免費、開源（程式碼 MIT、BeatMap JSON 格式 CC0 1.0）、免註冊帳號的 Salsa 音樂性練習網頁工具。

- 在線試用：[LIVE_URL]
- 專案倉庫：https://github.com/sunpochin/clavepad
- 演示動圖：[DEMO_GIF_URL]

![ClavePad 演示]([DEMO_GIF_URL])

### 解決什麼問題
Salsa 舞者練聽感時，需要分辨 `1 & 5`、Conga Tumbao（`2/6` Slap、`4/4&` 與 `8/8&` Open Tone）與 Son／Rumba Clave（且真人樂團會漂拍、常有 4 拍過門造成 `3-2`／`2-3` 翻邊）。通用免費的 A-B 循環器（如 TubeRepeat）適合重複片段，但缺乏針對 Salsa 的分層節奏視覺化與師生共筆工作流。

### 主要特色與技術亮點
- **減法視覺化與盲聽毛玻璃**：16 格半拍網格可切換單一樂器濾鏡；開啟盲聽模式會蓋上霧面遮罩，按住畫面或 `P` 鍵才暫時掀開核對。
- **Web Audio 輕量提示音**：零外部音檔即時合成木魚 Clave 與 Conga 聲音，支援 `±150 ms` 對拍微調與免影片拍型試聽。
- **分段線性錨點＋鎖相平滑時鐘**：以 `T` 標記第 1 拍、`4` 標記 4 拍過門翻拍做區段內插；自製類 PLL 平滑時鐘補償 YouTube IFrame API `getCurrentTime()` 僅 4–10 Hz 更新造成的跳格（誤差 `< 280 ms` 柔和修正 25%）。
- **零後端網址壓縮共筆**：利用瀏覽器原生 `CompressionStream('deflate-raw')` 將老師／學生多層筆記壓入 `#m=z1.`（不支援時回退 `j1.`），匯入時採非破壞性冪等合併並防範原型污染與 XSS。
- **雙引擎備援**：遇到 YouTube `Error 101/150` 禁止嵌入時，可一鍵改選本機 MP3／MP4 檔案繼續套用同一份共筆，並支援 `0.85×` 慢速與無縫 A-B 循環。

（說明：目前無自動 AI 抓拍，預載曲目錨點僅為 `[示範範本]`。）
```

---

## 範本 4：Reddit `r/Salsa` / `r/latinmusic` English Post

```text
Title: I built ClavePad — a free, open-source, zero-account web tool for Salsa timing layers, blind-listening checks & shareable YouTube notes

Hey everyone,

One of the hardest parts of training Salsa musicality is isolating *one* layer at a time (e.g., only the Conga 4/4& and 8/8& tumbao open tones, or Son vs. Rumba clave) without staring at the screen like a rhythm game — and doing it on real live bands that drift in tempo or flip 3-2 / 2-3 on a 4-beat bridge.

Generic free loopers like TubeRepeat are awesome for plain A-B looping, so I didn't try to replace them. Instead, I built **ClavePad** specifically around Salsa timing and teacher/student note-sharing:

- **Subtractive 16-step half-beat grid**: Filter down to *just* `1 & 5`, `Conga Tumbao` (`2/6` slap, `4/4&` & `8/8&` open tone), `Son Clave`, `Rumba Clave`, or full layered view.
- **Blind-listening veil ("Peek to Check")**: Blur out the beat grid so you actually dance/count by ear. Hold the veil (or press and hold `P`) to peek when you think you slipped, release to hide again.
- **Optional Web Audio cue layer & preview**: Synthesized woodblock clave / conga cues with a `±150 ms` sync offset slider — plus a standalone pattern preview so you can hear Son vs. Rumba clave without playing a track.
- **Drift-proof tapper (no single-BPM drift)**: Tap `T` on the `1` (or `4` for a 4-beat bridge / clave flip) just for the 20–40s phrase you're studying. It uses piecewise linear interpolation instead of assuming a rigid metronome.
- **3-layer zero-backend notes via URL**: BeatMap base layer, read-only-by-default teacher layer, and your own local student layer. Hit Share to compress everything into a `#m=z1.` URL you can drop into a group chat — importing merges layers non-destructively so nobody overwrites their own notes.
- **Local MP3/MP4 fallback**: If a YouTube track blocks embeds (Error 101/150, common on VEVO), switch to your own local audio/video file in one click and keep the exact same beat map and notes (plus `0.85×` speed).

Try it: [LIVE_URL]
Demo GIF: [DEMO_GIF_URL]
Source (MIT code + CC0 1.0 JSON BeatMap schema): https://github.com/sunpochin/clavepad

**Honest caveats:**
- No AI auto-beat-detection yet — preloaded anchors on the 4 sample tracks are explicitly labeled `[示範範本]` (demo templates) so you can try the UI before tapping your own.
- YouTube playback speed steps are limited by the YouTube player (use local audio for `0.85×`).
- Currently the UI is in Traditional Chinese (繁體中文); if there's interest from `r/Salsa`, I'd love feedback on prioritizing English UI localization.
- Physical iPhone Safari / in-app WebView QA is still ongoing.

Would love any feedback from dancers, teachers, or musicians on what helps most when training ear + timing!
```

---

## 範本 5：Hacker News (`Show HN`) / `r/opensource` / `r/webdev` English Post

```text
Title: Show HN: ClavePad – Zero-backend Salsa YouTube beat-map visualizer with deflate-raw URL collab

Live demo: [LIVE_URL]
Source: https://github.com/sunpochin/clavepad
Demo GIF: [DEMO_GIF_URL]

Hi HN,

I built ClavePad, a zero-dependency Vanilla ES Modules web app for Salsa dancers and teachers to annotate YouTube tracks with tempo-drift-tolerant beat maps and layered notes — with no backend, no account, and no analytics/tracking.

Existing free, ad-free loopers like tuberepeat.app already nail generic A-B looping. ClavePad targets a narrower musicology and collaboration problem: live Salsa bands drift in tempo, insert 4-beat bridges that flip 3-2 / 2-3 clave direction, and students need to isolate specific percussion layers (Conga tumbao `2, 4, 4&, 6, 8, 8&`, Son vs. Rumba clave) rather than just looping timestamps.

Technical details you might find interesting:
- **Piecewise linear beat interpolation (`src/beat-engine.js`)**: Instead of BPM + offset, teachers tap `T` (8-beat downbeat) or `4` (4-beat bridge/flip) over just the 20–40s phrase they want to study. Outside 2+ anchors it extrapolates at most one phrase before honestly returning `outOfRange`.
- **PLL-like smooth clock for YouTube IFrame API**: `getCurrentTime()` only ticks ~4–10 Hz. `createSmoothClock()` blends `performance.now()` + `playbackRate` with soft drift correction (25% gain under `280ms` error), hard-snaps on seeks (`>= 280ms`), and freezes cleanly while paused/buffering.
- **Zero-backend URL hash compression (`src/share-codec.js`)**: Uses native `CompressionStream('deflate-raw')` + Base64URL (`#m=z1.`, falling back to `j1.` plain JSON) with bounded `DecompressionStream` inflation (512 KiB cap) to defend against zip bombs.
- **Hardened non-destructive merge**: Strict allowlist validation rejects `__proto__` / `constructor` / `prototype` / circular references and inputs exceeding `512 KiB`, `200` anchors, `20` layers, or `500` notes/layer (while truncating string fields such as `text`/`title`/`author`/`id` to their max lengths), renders user text strictly via `textContent`, deduplicates idempotently by `note.id`, and renames colliding peer `student-local` layer IDs so importing a friend's link never clobbers your local notes.
- **Web Audio synth cues (`src/audio-cue.js`)**: Zero-asset synthesized woodblock clave, conga open tone, and conga slap synced to the active filter with a `±150ms` offset slider.
- **Dual-engine fallback**: When YouTube rejects embedding (Error 101/150, e.g., VEVO restrictions), one click swaps to a local MP3/MP4 while keeping the same beat map/notes and unlocking `0.85×` playback.
- **Split licensing**: MIT for code, CC0 1.0 Universal for the `v: 1` BeatMap JSON schema so studios and open tools can freely interchange charts.

No AI beat detection yet (preloaded sample tracks are explicitly marked as demo templates), and no build step is needed to understand the app (static assets built via Bun for Cloudflare Workers Static Assets, with strict `Referrer-Policy: strict-origin-when-cross-origin` and CSP headers). Physical iPhone Safari / LINE WebView QA is tracked separately as an open issue.

Happy to answer questions about the YouTube clock smoothing, URL codec trade-offs, or Salsa rhythm modeling!
```

---

## 範本 6：20 秒 Demo GIF 分鏡腳本

> **錄製規範**
> - **唯一建議曲目**：使用已實測可公開嵌入的示範曲 **`HEv0iBz4Xlc`**（*CALLE VAPOR - NOCHECITA*，Calle Vapor）或純「試聽拍型」無聲畫面。
> - **嚴禁內容**：不得錄入私人學員練習影片、教室側拍可辨識人臉、未授權本機音檔或第三方版權音軌檔名。若製作公開 GIF（無聲循環），也可搭配字幕卡強化理解。
> - **建議解析度**：`1280×720`（或裁切主舞台區 `1080×680`），`12–15 fps`，壓縮控制 `< 5 MB` 以便 GitHub README 與 `ruanyf/weekly` 快速載入。
> - **輸出位置**：上傳至 GitHub Release / PR 附件或確認可公開存取後，將真實網址填入各範本的 `[DEMO_GIF_URL]`（勿直接把巨大二進位 GIF 塞進 repo 歷史除非團隊決定）。

| 時間段 | 時長 | 畫面操作 | 建議壓字／字幕 | 展示重點 |
| --- | --- | --- | --- | --- |
| **0:00 – 0:04** | 4 秒 | 開啟 `HEv0iBz4Xlc`（示範範本），播放 `12.0s–28.0s` 區間，畫面先停在 **`只看 1 & 5`**，再一鍵點切 **`Conga`** → **`Son Clave`**（16 格網格清楚跟著高亮）。 | `減法視覺：一次只聽一層（Conga / Son / Rumba Clave）` | 4 秒內讓人看懂它跟一般 YouTube 循環器完全不一樣 |
| **0:04 – 0:10** | 6 秒 | 點擊「**盲聽遮罩**」，16 格立即被霧面毛玻璃蓋住；停 2 秒純播節奏後，按住遮罩按鈕（或 **`P` 鍵**）掀開對答案 1.5 秒，再放開蓋回去。 | `盲聽毛玻璃：先用耳朵踩，按住 P 掀開對答案` | 最具記憶點的招牌互動 |
| **0:10 – 0:15** | 5 秒 | 打開「**分享／匯入共筆**」視窗 → 點「產生分享連結」顯示 `#m=z1....` 字元數徽章 → 切到「匯入／疊加共筆」顯示預覽與「你的個人筆記不會被刪除」勾選框。 | `零後端 #m=z1. 壓縮網址分享 · 疊加不蓋掉自己筆記` | 強調免帳號與非破壞性三層共筆 |
| **0:15 – 0:20** | 5 秒 | 切到預載 `OYtHvS7n7ic`（或顯示 Error 150 錯誤橫幅特寫）→ 游標移到「**選本機音檔繼續套用**」按鈕停 1.5 秒 → 最後收尾淡出顯示 `ClavePad · MIT + CC0 1.0 · [LIVE_URL]`。 | `YouTube 鎖嵌入？一鍵切本機 MP3/MP4 續用同一份共筆` | 解決真實 Salsa 舞者最常踩的 VEVO 限制痛點 |

---

## 附註：發布節奏建議

1. **前置確認**：完成 Cloudflare 部署（取得真實 `[LIVE_URL]`）、確認 Issue #2 手機瀏覽器／LINE WebView 實測結論、錄好並驗證 20 秒無個資 Demo GIF（取得真實 `[DEMO_GIF_URL]`）。
2. **先小圈驗證（台灣 Salsa 舞友／LINE 群組）**：用範本 1 收第一波實際回饋（特別是手機排版、誤差微調是否直覺、YouTube 在台灣 IP 的嵌入狀態）。
3. **再開源社群發布（Threads／`r/Salsa`／`ruanyf/weekly`／`Show HN`）**：視第一波回饋是否需要先補英文介面或手機修復，再把 `[LIVE_URL]` 與 `[DEMO_GIF_URL]` 替換後依序發出。
