<!-- 檔案用途：ClavePad 專案 AI 協作憲法與工程規範。所在層：專案根目錄。主要關聯：README.md、CONTRIBUTING.md、LICENSE、scripts/build.ts。 -->
# ClavePad AGENTS.md

> **白話說（小朋友也懂）**：這份文件是給幫忙寫程式的 AI 跟人類夥伴看的「遊戲規則」。它確保大家不會把私人影片傳上網、不會破壞原本免費又免後端的設計，而且改完一定先測過再交卷。

## 1. 授權與產品核心不變量（Core Invariants）

- **雙軌授權（Dual-Scope Licensing）**：
  - 軟體程式碼採 **MIT License**。
  - `v: 1` BeatMap JSON 格式規格（`anchors` / `layers` 結構）採 **CC0 1.0 Universal**（見 [LICENSE](LICENSE)），以利舞蹈老師、DJ 與各類教室工具互通。
- **$0 零後端原則（Zero-Backend）**：
  - 靜態資產透過 Cloudflare Workers Static Assets 發布（見 [wrangler.jsonc](wrangler.jsonc)）；資料存於瀏覽器 IndexedDB / `localStorage`，分享透過 `#m=z1.` / `j1.` 網址雜湊。
  - 禁止新增付費 API、後端資料庫、帳號登入、廣告或追蹤遙測。
- **減法教學介面與非破壞性合併**：
  - 維持減法濾鏡（`1-5`、`conga`、`son-clave`、`rumba-clave`、`all`）與盲聽毛玻璃（Peek-to-Check）。
  - `mergeDocuments()` 必須保持冪等且永不覆蓋或刪除本地學生筆記。

## 2. 安全與隱私邊界（Security & Privacy）

- **杜絕 XSS**：所有外部匯入或使用者輸入文字（曲名、作者、筆記、ID、錯誤訊息）一律以 `textContent` 或安全 DOM 屬性渲染；禁止對不可信字串使用 `innerHTML`、`outerHTML` 或 `insertAdjacentHTML`。
- **原型污染與輸入驗證**：外部 JSON 與 `#m=` 分享負載必須經過 [src/share-codec.js](src/share-codec.js) 的白名單驗證（拒絕 `__proto__`、`constructor`、`prototype`、循環參考及超過上限的位元組／數量；字串欄位如 `text`/`title`/`author`/`id` 由 `cleanString` 截斷至長度上限）。
- **CSP 與 YouTube Referrer**：維持 [scripts/build.ts](scripts/build.ts) 與 [server.ts](server.ts) 的 `Referrer-Policy: strict-origin-when-cross-origin`（避免 YouTube Error 153）及嚴格 `Content-Security-Policy` 白名單；不得任意放寬 `script-src` 或移除限制。
- **隱私守則**：禁止將私人課程影片、學生錄影、真實個資、本機路徑或密鑰放進 Git、issue、PR、測試或公開附件；測試一律使用合成資料或公開 YouTube ID。

## 3. 文件與註解規範（ELI5 + Technical + Why-Comments）

- **檔案導覽標頭**：新增人類維護的文件或程式檔，開頭須含簡潔繁體中文導覽註解（說明 `檔案用途`、`所在層`、`主要關聯`；JSON 與 `LICENSE` 除外）。
- **雙軌說明（ELI5 + 技術）**：新功能、架構調整或操作文件必須同時包含 **白話說（小朋友也懂的繁體中文）** 與 **技術原理／取捨**，並寫入 repo 文件（不只是停在聊天回覆）。
- **解釋原因的註解（Why-Comments）**：修改程式時以繁體中文註解交代非直覺決策、時序陷阱、安全邊界與重要順序，而不只是重述程式碼在做什麼。

## 4. 驗證、分支與 PR 工作流程（Workflow）

- **分支與合併邊界**：
  - 一律從最新的 `main` 建新分支（共用 checkout 時使用獨立 worktree），**嚴禁直接推到 `main`**。
  - 未經使用者明確授權，禁止合併 PR、發布正式環境或執行破壞性 Git 指令（如 `git reset --hard`、`rm -rf`、`git clean -fd`）。
  - 禁止將 `dist/`、`.wrangler/` 或未追蹤暫存檔加入 Git commit。
- **本地必要檢查**：
  ```bash
  bun test
  bun run build
  ls -la dist
  git diff --check
  ```
  - 不得弱化測試斷言或跳過檢查換取綠燈。
  - `dist/` 僅能包含靜態執行資產（`index.html`、`src/`、`LICENSE`、`_headers`），不得漏入 `README*.md`、`CONTRIBUTING.md`、`AGENTS.md`、`tests/`、`server.ts` 或 `.github/`。
- **誠實記錄驗證**：單元測試／建置檢查與實體裝置（如台灣 IP 下的 iPhone Safari、LINE 內建瀏覽器）驗收分開記錄；未在真機測過的項目必須誠實標註「未驗證」。

## 5. 強制 AI Issue 標題規範（Mandatory AI Issue Title Rule）

建立或整理由 AI 協作處理的 GitHub Issue 時，標題**必須**採用以下格式，讓團隊與接手工具一眼辨識來源與建議算力等級：

```text
[AI: <廠商 / 模型>] [建議: <模型層級> / <推理強度>] <原有優先級與摘要>
```

各層級定義如下：

- `flash / low` — docs, templates, small rule updates（純文件、範本、小型規則更新）
- `flash / medium` — self-contained pure logic or small UI tweaks with clear unit tests（獨立純邏輯模組或有明確單元測試的小幅 UI 調整）
- `pro / medium` — cross-module UI/state sync, browser extensions, static data pipelines & security boundaries（跨模組 UI/狀態同步、瀏覽器擴充套件、靜態資料管線與安全邊界）
- `pro / high` — high-risk A/V sync, architecture refactors, race conditions or data recovery（高風險影音同步、架構重構、競態條件或資料救援）
- `人工 / 真機` — physical devices, iOS Safari, or residential network QA that remote VMs cannot replace（實體手機、iOS Safari 或住宅網路環境實測，遠端 VM 無法取代）

## 6. 跨模型互相審查與合入規則（Cross-Model Review & Merge Protocol）

> **白話說（小朋友也懂）**：寫程式的 AI 不能自己改完就自己蓋通過章！每一張 Open PR 都要找「另一個模型」像另一個同學幫忙挑錯（例如 Codex 或不同層級的 Gemini `pro`／`flash` 互相檢查），把挑出的問題都修好、重跑全部測試都亮綠燈；在人類明確授權可以一路合入時，就可以照順序排隊合進 `main`，不用卡在半路空等。

- **獨立跨模型審查**：每張 Open PR 合併前須經不同於實作模型的審查者檢查（優先外部審查如 Codex；若遇 quota 不足或無外部審查，改由不同 Gemini 模型層級如 `pro` ↔ `flash` 互相獨立審查，並在 PR 留言註明實際審查模型、審查 commit SHA、發現項目與驗證證據）。
- **零未解 Findings 原則**：所有 P0／P1／P2 有效 findings 必須先重現確認並修復（程式／邏輯修改須補回歸測試；純文件／CI 設定修正改以對應檢查與人工核對代替；若判定誤報須留具體驗證理由），再由獨立審查者對最新 commit 覆核通過。
- **授權合入閘門**：預設仍停在可審查 PR，未經明確授權不得合併；**當使用者於該次任務明確授權自動審查至合入**，應依「文件／CI → 獨立模組 → 共用介面」順序逐一 rebase 至最新 `main`、重跑 `bun test`、`bun run build`、`dist/` 隔離檢查與 `git diff --check`；若 rebase 過程涉及衝突解碼或實質 diff 變更，須對新的 rebased SHA 重新完成獨立覆核後，再以 squash 合併至 `main` 並刪除已合入分支。
- **規則隨 Repo 保存**：上述規範固定寫入本檔並納入 Git，不依賴特定開發機（例如本機 Mac）的私人全域設定，確保遠端 VM 與所有環境行為一致。
