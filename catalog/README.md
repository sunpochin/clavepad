# ClavePad CC0 Static BeatMap Catalog / CC0 靜態節拍曲譜庫

## 小朋友也懂的介紹（ELI5 — 繁體中文）

這個資料夾就像一個「**$0 伺服器、全世界共用的 Salsa 節拍書櫃**」。

以前每換一位老師教同一首歌，大家都得從頭再點一次第 1 拍跟 Clave 翻拍。現在只要把整理好的純文字節拍檔（`.json`）放進這裡，之後任何老師或學生貼上同一個 YouTube 網址，ClavePad 就會自動問：「**找到社群 CC0 節拍底圖，要載入嗎？**」

而且：
- **不會蓋掉你的筆記**：載入時只會預覽並「疊加」，你原本寫好的學生筆記永遠安全保留。
- **完全免費、公開授權**：這裡只有純文字的「第幾毫秒是第 1 拍、Clave 是 2-3 還是 3-2、簡短教學提示」，採用 **CC0 1.0**（等同公眾領域，誰都能自由使用、教學、修改）。
- **不放音樂、不放歌詞、不放隱私**：絕對不能上傳 MP3/MP4 音檔、版權歌詞、真實 Email／電話或同學私人筆記。

## How It Works (English ELI5)

Think of `catalog/` as a **free, zero-backend community bookshelf** of pure-text Salsa beat maps (`<11-char-YouTube-ID>.json`).

When any teacher or dancer opens a matching YouTube video in ClavePad, the app fetches `./catalog/<ytId>.json` from the **same origin** (no CORS, no CSP weakening, `$0` server cost) and shows a dismissible banner offering to preview and **non-destructively merge** it—never overwriting local student notes.

All files inside `catalog/` are dedicated to the public domain under **CC0 1.0 Universal** (`CC0-1.0`).

## How to Contribute a BeatMap via PR / 如何透過 PR 貢獻節拍底圖

1. **Tap & Export in ClavePad / 打拍並匯出 JSON**
   - Open the YouTube song in ClavePad and tap downbeats (`T`) or 4-beat bridges (`4`).
   - Open **「分享／匯入共筆」 → 「產生分享連結」 → 「下載 .json 備份檔」**.
   - Keep only the beat map (`anchors`, `claveType`, `fallbackBpm`, optional `loop`) and public teacher-level tips if you want to share them. **Remove personal/private student notes before contributing.**
2. **Add the Catalog File / 新增曲譜檔**
   - Save the file as `catalog/<11-char-YouTube-ID>.json` (filename stem must strictly match `doc.vid` and `/^[A-Za-z0-9_-]{11}$/`).
   - File must strictly match ClavePad `v: 1` schema (`validateDocument()`), stay under 512 KiB, and contain no forbidden keys or PII.
   - Do **not** include copyrighted audio/video files, lyrics, emails, phone numbers, or API tokens.
3. **Update `catalog/index.json` / 更新目錄索引**
   - Add the entry with `vid`, `title`, `artist`, `claveType`, `anchorCount`, `updatedAt` (`YYYY-MM-DD`), and `"license": "CC0-1.0"`.
   - Keep the array sorted ascending by `vid` (ASCII/code-unit order).
4. **Validate Locally / 本機驗證**
   ```bash
   bun run check:catalog
   bun test
   bun run build
   ```
5. **Open a Pull Request / 發送 PR**
   - By submitting a PR adding or updating files under `catalog/`, you agree to dedicate those BeatMap JSON contents to the public domain under **CC0 1.0 Universal** (see [https://creativecommons.org/publicdomain/zero/1.0/](https://creativecommons.org/publicdomain/zero/1.0/)).

## Starter Entries / 目前種子範本

The initial entries (`HEv0iBz4Xlc.json` and `r2-N4hh2DWM.json`) are seeded from `src/songs.js` demo template data and are explicitly tagged `[社群範本]` / `[示範範本]`. They demonstrate the catalog workflow and are **not** audio-analyzed ground truth.
