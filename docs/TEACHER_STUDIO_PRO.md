<!--
檔案用途：ClavePad Teacher Studio Pro 的 Open Core 架構設計、合規檢核、D1 資料模型、API 契約與分階段驗證路線圖（Issue #26）。
所在層：架構設計文件（docs/，Phase 1 草案，尚未接線至零後端靜態建置）。
主要關聯：docs/studio-pro-schema.sql、wrangler.jsonc、scripts/build.ts、src/share-codec.js、src/beat-engine.js、src/storage.js、LICENSE。
-->

# ClavePad Teacher Studio Pro — 架構草案（Issue #26）

> 狀態：**Phase 1 設計草案**。目前 repo 維持 `$0` 靜態零後端版本，未修改 `wrangler.jsonc`、`scripts/build.ts`、`index.html` 或 `src/*`。

## 白話說（小朋友也懂）

- **免費開源版（OSS Core）** 就像把「手寫便條紙塞進網址」：不用帳號、不用伺服器、打開就能用，而且永遠免費；你貼給朋友一條 `#m=...` 連結，對方打開就會看到同一份節拍和筆記。
- **Teacher Studio Pro** 則是給舞蹈老師的「教室專屬雲端佈告欄」：老師只要發給全班一條短短的網址（例如 `/p/tue-on1`），不怕 LINE 或 IG 把超長網址切斷；回家發現第 1 拍偏了、想補一句 Conga 提醒，一按儲存全班下次打開就會自動同步。老師還可以掛上教室 Logo 和招生連結；最重要的是，**學生完全不用註冊帳號，自己寫的練習筆記也依然安全留在自己的手機或電腦裡**，老師永遠看不到也不會蓋掉。

---

## 1. Open Core 邊界與不變量

| 維度 | OSS Core（永遠免費） | Teacher Studio Pro（選配 hosted tier） |
| --- | --- | --- |
| 執行架構 | `$0` 靜態零後端（Cloudflare Workers Static Assets） | 同一套前端資產 + 選配 Workers API、D1、KV |
| 授權與資料規格 | 程式碼 **MIT License**；`v: 1` BeatMap JSON Schema 為 **CC0 1.0 Universal**（見 `LICENSE`） | 獨立託管服務條款；產出的 BeatMap JSON 仍沿用 CC0 `v: 1` |
| 分享方式 | `#m=z1.<deflate-raw>` / `#m=j1.<json>` 網址壓縮分享、本機 JSON 匯入匯出 | 額外提供短網址 `/p/:shortCode`、雲端歌單管理、同步更新與白牌外觀 |
| 學生帳號 | 不需要 | 不需要（零學生 PII） |
| 播放引擎 | YouTube IFrame API ＋ 本機 MP3 / MP4 | 完全相同；不因方案限制本機音檔或鎖定 YouTube 影片 |
| 資料鎖定 | 無（存在瀏覽器 `IndexedDB` / `localStorage`） | **零資料鎖定**：老師隨時可匯出完整 `v: 1` JSON 回到純前端版使用；取消訂閱後保留 30 天唯讀寬限期 |

不變量：
1. **靜態主站不得依賴付費 API 運作**：即使 API 離線或退訂，已匯出 JSON、本機快取與 `#m=` 分享連結仍可離線或純靜態使用。
2. **不改動免費核心的權限與資料所有權**：絕不把既有的節拍引擎、教學濾鏡、盲聽毛玻璃、A-B 循環或本機音檔播放搬到付費牆後面。
3. **學生裝置為主權邊界**：Cloudflare D1 只存老師發布的歌單與教學層，不建立學生帳號或回傳學生筆記。

---

## 2. YouTube API Services 與著作權合規檢查

> **免責聲明：本節為產品與工程層面的初步合規檢核清單，非正式法律意見（Not Legal Advice）。** 在正式啟動收費訂閱前，應由熟悉台灣著作權法與平台條款的執業律師複核。

依據 [YouTube API Services Developer Policies](https://developers.google.com/youtube/terms/developer-policies)（特別是 **Section III.G.1** 與 **Section III.G.2**）與一般 YouTube 服務條款，設計邊界如下：

| 條款重點 | ClavePad Studio Pro 的設計對策 | 風險狀態 |
| --- | --- | --- |
| **III.G.1（禁止轉售 API Services / API Data 或以廣告鎖定存取）** | 禁止對 YouTube 影片本身、嵌入播放器或任何 YouTube API 回傳資料收費；費用僅針對「雲端短網址、多曲目歌單同步、老師白牌 Logo/CTA 與管理後台」。 | 低（須持續維持文案與計費說明一致） |
| **III.G.2（獨立價值原則 `independent value`）** | 允許開發者在提供明確獨立價值的應用上收取 SaaS 訂閱費。ClavePad 的核心價值是 **Salsa 16 格半拍錨點內插（Piecewise Linear Anchors）、Clave/Conga 視覺層與教學筆記協作**——即使**完全不連 YouTube，只載入本機 MP3 / MP4** 仍可完整使用所有 Pro 功能。 | 低 |
| **禁止抽音、託管、轉檔與快取影音** | Studio Pro 絕不下載、轉碼、重託管、分離音軌或代理串流任何 YouTube 音訊/影片，伺服器端（D1 / KV / R2）僅存 JSON 節拍時間戳、文字筆記與 YouTube 影片 ID（`vid`）。 | 無違規設計 |
| **不遮蓋原廠播放器與廣告** | 維持標準 `youtube-nocookie.com` / `youtube.com` IFrame 嵌入與 `strict-origin-when-cross-origin` Referrer-Policy；不覆蓋透明點擊劫持層、不隱藏品牌標示、不介入或攔截原廠廣告。 | 低（須於前端 UI review 守住） |
| **III.E.4（API 資料 30 日更新/刪除上限）** | 目前版本不呼叫 YouTube Data API 抓標題/縮圖入庫；歌單標題與筆記由老師自行輸入。未來若新增透過 YouTube Data API 自動帶入中繼資料，必須標記來源時間並實作 30 個日曆日刷新或刪除機制。 | 預留規範 |
| **音樂著作權與公開播送** | 平台僅提供節拍標記與文字共筆索引，不散布有版權音檔；教室使用 YouTube 或自有音檔上課仍由教室自行遵守當地公開演出／播送授權。 | 條款載明 |
| **品牌與命名** | 不在產品名稱或付費方案中使用「YouTube」或變體字樣，且明確區分哪些節拍/筆記資料來自 ClavePad 老師而非 YouTube 官方。 | 低 |

---

## 3. 系統架構圖

```mermaid
flowchart LR
  Student["Student Browser (No Login, IndexedDB Local Notes)"]
  Teacher["Teacher Browser (HttpOnly Session Cookie)"]

  subgraph CF["Cloudflare Edge (Workers + Static Assets)"]
    Worker["Cloudflare Worker (run_worker_first: /api/*, /p/*)"]
    Assets["Static Assets (./dist: index.html, src/*, _headers)"]
    D1["Cloudflare D1 (SQLite: 6 tables)"]
    KV["Cloudflare KV (Rate Limit Counters)"]
  end

  Email["Transactional Email (Magic Link Sender)"]
  Billing["Billing Provider (Lemon Squeezy / Paddle / Stripe)"]
  YT["YouTube IFrame API (Direct from Client)"]

  Student -- "GET /p/:shortCode & GET /api/p/:shortCode (ETag)" --> Worker
  Teacher -- "Auth + CRUD API (/api/auth/*, /api/studio/*)" --> Worker
  Worker -- "Static Fallback" --> Assets
  Worker -- "Parameterized SQL (.bind)" --> D1
  Worker -- "Rate Limit Check" --> KV
  Worker -- "Send 15m Magic Link" --> Email
  Billing -- "POST /api/webhooks/billing (HMAC)" --> Worker
  Student -. "Direct Embed (Never Proxied)" .-> YT
  Teacher -. "Direct Embed (Never Proxied)" .-> YT
```

架構關鍵取捨：
- **不代理影音流量**：YouTube 播放與本機 MP3 / MP4 皆完全在瀏覽器端處理，Worker 只處理輕量 JSON 與短網址頁面，大幅壓低 CPU 與頻寬成本並符合 YouTube 條款。
- **`run_worker_first: ["/api/*", "/p/*"]`**：只有 API 與短網址進入 Worker 執行，其餘靜態檔案（`/`、`index.html`、`src/*`）繼續直走 Cloudflare 免費靜態資產層，維持零延遲與高免費額度。

---

## 4. Cloudflare D1 資料模型

完整可驗證 SQL DDL 見 [`docs/studio-pro-schema.sql`](studio-pro-schema.sql)。以下摘要 6 張表職責與不變量：

| 資料表 | 核心用途 | 關鍵約束 / 欄位 | 外鍵與刪除策略 |
| --- | --- | --- | --- |
| `studios` | 老師 / 教室租戶主檔與白牌設定 | `owner_email UNIQUE COLLATE NOCASE`、`slug UNIQUE`、`logo_url`（HTTPS 非 SVG 防禦）、`cta_url`、`brand_color`、`plan`（方案層級 `free`/`solo`/`studio`）、`subscription_status`（訂閱狀態，含 `grace_readonly`）、`grace_until`、`version`（樂觀鎖）與 `updated_at`（白牌或訂閱變更時原子遞增／更新以失效公開 ETag） | 主租戶根節點 |
| `magic_links` | 免密碼 Email 登入權杖 | `token_hash UNIQUE`（僅存 64 碼小寫 SHA-256 雜湊）、`expires_at > created_at`（15 分鐘）、`consumed_at`（單次原子消耗）、`request_ip_hash`（選填加鹽雜湊） | `studio_id -> studios.id ON DELETE CASCADE` |
| `studio_sessions` | 老師登入 Session | `session_token_hash UNIQUE`（SHA-256 雜湊）、`expires_at`、`revoked_at`（登出即失效） | `studio_id -> studios.id ON DELETE CASCADE` |
| `playlists` | 班級 / 主題歌單與短網址 | `short_code UNIQUE`（3–48 碼小寫英數與 `-`）、`visibility`（`unlisted`/`private`）、`is_archived`、`etag`（歌單內容摘要）、`version`（子曲目或教室訂閱異動時同步遞增以失效 ETag） | `studio_id -> studios.id ON DELETE CASCADE` |
| `playlist_tracks` | 歌單曲目與 `v: 1` JSON 共筆 | `vid`（`[A-Za-z0-9_.:-]{2,128}`）、`title`（<= 200）、`clave_type`（`son`/`rumba`）、`fallback_bpm`（60–260）、`schema_version = 1`、`doc_json`（`json_valid` 且 UTF-8 BLOB <= 524,288 bytes）、`doc_byte_size`、`doc_sha256`、`version` | `playlist_id -> playlists.id ON DELETE CASCADE` |
| `billing_events` | 金流 Webhook 冪等帳本 | `UNIQUE(provider, external_event_id)`、`status`（`received`/`processed`/`ignored`/`failed`；僅於與 `studios` 同批交易成功後標為 `processed`）、`payload_sha256`（不存原始付款個資）、`error_message`、`processed_at` | `studio_id -> studios.id ON DELETE SET NULL`（刪帳仍保留防重放與對帳紀錄） |

### 零學生 PII 設計
- 資料庫中**不存在 `students` 表、學生 Email、姓名清單或閱讀紀錄**。
- `GET /api/p/:shortCode` 不設識別 Cookie，也不將學生的練習進度回傳至後端。
- `playlist_tracks.doc_json` 僅用於保存老師教學圖層與節拍地圖；UI 須提醒老師勿在公開/未列出的教室筆記中填入學生真實姓名或聯絡資訊。

### Cloudflare D1 平台限制對策
- **單列 / 字串上限 2 MB**：ClavePad `MAX_PAYLOAD_BYTES` 為 `512 KiB`（524,288 bytes），僅佔上限約 26%，可直接存入 `playlist_tracks.doc_json` 而不需拆 R2。
- **單一 SQL 語句上限 100 KB**：寫入 `doc_json` 時**嚴禁拼接 SQL 字串**，必須一律使用 `.bind(...)` 參數綁定。
- **交易處理**：D1 不支援在 SQL 中寫 `BEGIN TRANSACTION` / `COMMIT`；新增/更新曲目同時遞增 `playlists.version` 與重算 `etag` 時，以及 `POST /api/webhooks/billing` 同步寫入 `billing_events`（`status = 'processed'`）、更新 `studios` 並失效受影響 `playlists` 版本時，皆須使用 Workers `db.batch([...])` 保證單一交易原子性。
- **備份與還原**：D1 內建 Time Travel（Free 7 天、Paid 30 天），並建議 Phase 1 每週排程執行 `wrangler d1 export --remote` 匯出加密離線備份。

---

## 5. REST API 契約、前端非破壞性整合與 `wrangler.jsonc` 升級範例

### 5.1 公開讀取 API（學生免登入）

| Method / Path | 說明 | 快取與狀態碼 |
| --- | --- | --- |
| `GET /p/:shortCode` | 由 Worker 回傳同一份靜態 `index.html`，可注入基本公開 metadata 或由前端依 URL 路徑呼叫 API 載入歌單（絕不把未信任字串以 raw HTML 注入）。 | 找不到或 `private` 回 `404` 並顯示友善返回免費版連結。 |
| `GET /api/p/:shortCode` | 回傳公開教室品牌（`displayName`, `logoUrl`, `ctaLabel`, `ctaUrl`, `brandColor`）、歌單資訊、曲目列表（含 `doc_json` 或曲目版本）與 `version`。依據 `studios.subscription_status` 衍生 `readonly` 布林旗標（`grace_readonly` 時為 `true`，仍可正常讀取與匯出）。 | **防過期複合 `ETag`**：不得僅依 `playlists.version` 產生（否則更改教室白牌 `logo_url`/`brand_color`/`display_name` 或切換 `readonly` 狀態時無法突破 `304`）。必帶 `ETag: W/"pl-<playlist.id>-v<playlist.version>-sv<studio.version>-su<studio.updated_at>-<studio.subscription_status>-ro<0|1>-tu<max_track_updated_at>"`（或對正規化序列化 JSON 回應計算之 `SHA-256`，其中 `max_track_updated_at` 為 `COALESCE(MAX(playlist_tracks.updated_at), 0)`），搭配 `Cache-Control: public, max-age=60, stale-while-revalidate=300`；請求含相符 `If-None-Match` 時可先查輕量欄位確認後直接回 **`304 Not Modified`**（節省頻寬與 D1 `doc_json` 傳輸）。所有白牌與計費異動皆須原子更新 `studios.updated_at` 與 `studios.version`。 |

### 5.2 老師身分驗證 API（Magic Link）

| Method / Path | Request / 行為 | 安全細節 |
| --- | --- | --- |
| `POST /api/auth/magic-link` | `{ email }` → 寫入 `magic_links`（僅存 `token_hash` = SHA-256），透過 Email 服務寄出 15 分鐘單次連結。 | 一律回傳一致的 `202 Accepted`（防止探測帳號是否存在）；搭配 KV 速率限制。 |
| `POST /api/auth/verify` | `{ token }`（避免 GET 預覽爬蟲誤耗單次權杖，改由前端頁面讀取 token 後按鈕或 JS 送出 `POST`！）→ 原子執行 `UPDATE magic_links SET consumed_at = ? WHERE token_hash = ? AND consumed_at IS NULL AND expires_at > ?`。成功時建立 `studio_sessions` 並設定 Cookie。 | Cookie 屬性：`HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=1209600`（14 天）；若尚未建立 `studios` 則自動建立 `free` 狀態帳號。 |
| `POST /api/auth/logout` | 撤銷目前 session（更新 `revoked_at`）並清除 Cookie。 | 檢查 `Origin` 標頭防 CSRF。 |

### 5.3 歌單、曲目與白牌設定 CRUD（需有效老師 Session）

| Method / Path | 說明 | 樂觀鎖與授權檢查 |
| --- | --- | --- |
| `GET /api/studio/playlists` | 列出該 `studio_id` 所有歌單（不含已硬刪項目）。 | 僅回傳 `session.studio_id` 擁有的資料。 |
| `POST /api/studio/playlists` | 建立新歌單並配發或驗證 `shortCode`（擋除保留字如 `api`, `app`, `assets`, `p`, `src`, `admin`, `login`）。 | 檢查方案配額與訂閱狀態（`grace_readonly` / `canceled` 拒絕寫入，回 `402`/`403` 但仍允許匯出與刪除）。 |
| `PATCH /api/studio/playlists/:id` | 更新 `title`, `description`, `visibility`, `shortCode`, `isArchived`。 | Request 須帶 `expectedVersion`；`WHERE id = ? AND studio_id = ? AND version = ?`，不符回 `409 Conflict`。 |
| `DELETE /api/studio/playlists/:id` | 刪除歌單（級聯刪除 `playlist_tracks`）。 | 須確認 `studio_id` 歸屬，支援先封存再刪除防誤觸。 |
| `PUT /api/studio/playlists/:id/tracks/:trackId` | Upsert 單首曲目：Worker 端重跑 `validateDocument()`、強制大小 <= 512 KiB、計算 `doc_sha256` 與 `doc_byte_size`，並於同一 `db.batch()` 更新 `playlists.version`、`playlists.updated_at` 與 `playlists.etag`。 | 更新既有曲目時須驗 `expectedVersion`（`409 Conflict`）；建議只接收 `role === 'teacher'` 的教學層避免誤上傳學生資料。 |
| `PATCH /api/studio/branding` | 更新 `displayName`, `logoUrl`, `ctaLabel`, `ctaUrl`, `brandColor`。 | `expectedVersion` 樂觀鎖（`WHERE id = ? AND version = ?`）；須於同一語句原子遞增 `studios.version = version + 1` 並更新 `studios.updated_at = ?`，使 `/api/p/:shortCode` ETag 立即失效；嚴格驗證 `logoUrl`、`ctaUrl`、`brandColor`（見第 6 節）。 |

### 5.4 金流 Webhook（Merchant of Record 優先）

| Method / Path | 處理流程 |
| --- | --- |
| `POST /api/webhooks/billing` | 1. **驗簽與摘要**：讀取原始 Request Body（未經 JSON re-stringify）驗證 HMAC 簽章（如 Lemon Squeezy `X-Signature`、Paddle `Paddle-Signature`、Stripe `Stripe-Signature` 並檢查時間戳防重放），再計算 `payload_sha256`。<br>2. **精準冪等與可重試檢查**：先查詢 `(provider, external_event_id)` 既有紀錄——**僅當 `status IN ('processed', 'ignored')` 時才短路回 `200 OK`（no-op）**。若紀錄不存在，或既有 `status` 為 `'received'` / `'failed'`（代表先前嘗試尚未完成提交），**不得短路**，須安全重試後續狀態異動。（未實作狀態異動的無關事件類型可標為 `'ignored'` 並回 `200 OK`。）<br>3. **D1 `db.batch([...])` 單一交易原子提交**：禁止先寫入完成狀態再改 `studios`；須將下列三組寫入放進同一個 `db.batch([...])` 原子交易：<br>   (a) 更新 `studios` 訂閱欄位（`plan`、`subscription_status`、`current_period_end`、`grace_until`、`version = version + 1`、`updated_at = ?`），並附上 `AND NOT EXISTS (SELECT 1 FROM billing_events WHERE provider = ? AND external_event_id = ? AND status IN ('processed', 'ignored'))` 防併發重複套用。<br>   (b) 同步遞增該教室受影響歌單版本並更新其摘要（`UPDATE playlists SET version = version + 1, etag = printf('pl-%s-v%d', id, version + 1), updated_at = ? WHERE studio_id = ? AND NOT EXISTS (...)`），確保公開 `/api/p/:shortCode` ETag 立即失效。<br>   (c) `INSERT INTO billing_events (...) VALUES (..., 'processed', ..., processed_at) ON CONFLICT(provider, external_event_id) DO UPDATE SET status = 'processed', studio_id = excluded.studio_id, payload_sha256 = excluded.payload_sha256, error_message = NULL, processed_at = excluded.processed_at WHERE billing_events.status IN ('received', 'failed')`。<br>4. **失敗回退與重試語意**：若 `db.batch([...])` 拋出例外，D1 會整批回滾（`studios`、`playlists` 保持原狀且 `billing_events` 不會變成 `'processed'`）；此時應回傳 **`500 Internal Server Error`** 促使金流商依退避策略重試（可選在 catch 中帶外寫入或更新 `billing_events` 為 `status = 'failed'` 並記錄去個資之 `error_message` 錯誤碼／摘要，且須加 `WHERE billing_events.status IN ('received', 'failed')` 避免併發覆蓋已完成事件，嚴禁改為 `'processed'`）。<br>5. **30 天唯讀寬限期**：收到取消或最終扣款失敗事件時，將 `subscription_status` 轉為 `'grace_readonly'`，設定 `grace_until = max(now, current_period_end) + 30 * 86400`；期間歌單短網址維持可讀（`readonly: true`）且老師隨時可一鍵匯出所有 `v: 1` JSON，絕不綁架資料。 |

金流選項取捨：優先評估 **Merchant of Record（Lemon Squeezy / Paddle）** 代為處理跨境 VAT/GST 稅務與發票，減少個人/小團隊的跨國稅務合規負擔；若未來集中單一市場或需要更細緻企業開票流程，再保留 `stripe` 介面相容性。

### 5.5 前端非破壞性整合

當學生開啟 `/p/:shortCode` 時：
1. 前端呼叫 `GET /api/p/:shortCode` 取得歌單 JSON 與各曲目的 `doc_json`。
2. **先驗證**：每首曲目一律經過既有 `src/share-codec.js` 的 `validateDocument()` 白名單驗證，任何不符合 `v: 1` 或超限的資料立即拒收並回報友善錯誤。
3. **非破壞性合併**：讀取本機 `src/storage.js`（`clavepad-v1` IndexedDB / `clavepad-doc:` localStorage 備援）中該 `vid` 的現有文件，呼叫 `mergeDocuments()`：
   - **永不覆蓋或刪除本地學生圖層**（預設 `localStudentLayerId = 'student-local'`；若匯入層撞名，會自動改名成 `peer-...`）。
   - **⚠️ 關鍵實作差異提醒（源自現行 `src/share-codec.js`）**：目前的 `mergeDocuments()` 在第 377–383 行是以 `existingIds.has(note.id)` **只增不改（冪等去重）**。因此若老師修正了一則既有筆記的文字或秒數且沿用原本 `note.id`，直接呼叫現行 `mergeDocuments()` 會跳過該筆更新！
   - **Phase 1 建議做法**：在 `src/share-codec.js` 新增顯式選項（例如 `syncRemoteTeacherLayerId` 或依據 `note.updatedAt` 比較「僅限指定遠端老師圖層」），只更新老師發布的那一層，同時保留學生的 `student-local` 與其他同學的 `peer-*` 圖層完全不動。
4. **CSP 與白牌 Logo 注意事項（對應現行 `scripts/build.ts`）**：目前 `scripts/build.ts` 第 13 行鎖定 `img-src 'self' data: https://i.ytimg.com https://*.ytimg.com;` 與 `connect-src 'self' https://www.youtube.com;`。Phase 1 啟用 API 時：
   - API 與短網址因同源（`self`），不需放寬 `connect-src`。
   - 白牌 Logo 建議於上傳/設定時抓回驗證並存入 Cloudflare R2，透過同源端點 `/api/branding/logo/:studioId` 供應，避免為了第三方圖床放寬全域 `img-src https:`。

### 5.6 `wrangler.jsonc` 升級範例（僅供 Phase 1 參考）

> 以下為未來 Phase 1 的升級範例；**目前 repo 的 `wrangler.jsonc` 維持純靜態設定不變**。

```jsonc
{
  "name": "clavepad",
  "main": "worker/index.ts",
  "compatibility_date": "2026-12-29",
  "build": { "command": "bun run build" },
  "assets": {
    "directory": "./dist",
    "binding": "ASSETS",
    "run_worker_first": ["/api/*", "/p/*"]
  },
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "clavepad-studio-pro",
      "database_id": "<PHASE_1_PROVISIONED_UUID>"
    }
  ],
  "kv_namespaces": [
    {
      "binding": "RATE_LIMIT_KV",
      "id": "<PHASE_1_PROVISIONED_KV_ID>"
    }
  ],
  "vars": {
    "APP_ORIGIN": "https://clavepad.example",
    "BILLING_PROVIDER": "lemon_squeezy"
  },
  "triggers": {
    "crons": ["0 3 * * *"]
  }
}
```

*(Secrets 如 `EMAIL_API_KEY`、`BILLING_WEBHOOK_SECRET`、`IP_HASH_SALT` 一律以 `wrangler secret put` 管理，嚴禁寫入 Git 或 `wrangler.jsonc`。)*

---

## 6. 安全與防濫用護欄

1. **`logo_url` 嚴格圖片驗證（防止 SVG XSS 與 SSRF）**：
   - 只接受 `https://` 協定，拒絕 `http://`、`data:`、`javascript:`、`vbscript:`、`blob:`。
   - 僅允許 **PNG / JPEG / WebP**；明確禁止 **SVG**（可夾帶 `<script>` / event handler）、HTML 或可執行格式。
   - 資料庫 `CHECK` 僅阻擋明顯非 `https://` 與 `.svg` 尾綴；Worker 層須做完整 `new URL()` 解析、擋內網 IP（防 SSRF）、檢查 `Content-Type` 與檔案開頭 Magic Bytes，並建議轉存 R2 同源輸出且加 `X-Content-Type-Options: nosniff`。
2. **動態內容一律安全渲染**：
   - 所有老師自訂文字（`displayName`、`ctaLabel`、`title`、`description`、`note.text`、`author`）在前端一律使用 `textContent` 渲染，絕不使用 `innerHTML`。
   - `cta_url` 僅允許 `https://`，並一律加上 `rel="noopener noreferrer nofollow"` 與 `target="_blank"`。
3. **Magic Link 與 Session 保護**：
   - Token 使用 CSPRNG 產生至少 32 bytes（256-bit）隨機值，資料庫只存 SHA-256 雜湊（`token_hash` / `session_token_hash`）。
   - Magic Link **15 分鐘失效、單次原子消耗**；改用 `POST /api/auth/verify` 避免郵件掃描器預取 GET 連結誤消耗。
   - Session Cookie 強制 `HttpOnly; Secure; SameSite=Lax`，並搭配 `Origin` / `Sec-Fetch-Site` 檢查防範 CSRF。
4. **KV 速率限制與防濫用**：
   - `POST /api/auth/magic-link`：每 Email 每 15 分鐘最多 3 次、每來源 IP 每 15 分鐘最多 10 次（防郵件轟炸與配額耗盡）。
   - `GET /api/p/:shortCode`：搭配 Cloudflare Cache / `ETag` `304` 與寬鬆 IP 限流（例如每分鐘 120 次/IP）。
   - 老師寫入 API（`PUT/POST/PATCH/DELETE`）：每 Studio 每分鐘最多 60 次。
   - 若出現異常垃圾請求，Phase 1 可選接免費 Cloudflare Turnstile（不追蹤個人且符合隱私原則）。
5. **沿用 `src/share-codec.js` 與 `src/beat-engine.js` 既有驗證上限**（Worker 端直接 import 共用零相依模組，前後端單一真相來源）：

| 常數 / 規則 | 實際數值 | 來源檔案 |
| --- | --- | --- |
| `v`（Schema 版本） | `1` | `src/share-codec.js` |
| `MAX_PAYLOAD_BYTES` | `524,288` bytes（`512 * 1024`，512 KiB） | `src/share-codec.js` |
| `MAX_ANCHORS` | `200` 個節拍錨點 | `src/share-codec.js` |
| `MAX_LAYERS` | `20` 層 | `src/share-codec.js` |
| `MAX_NOTES_PER_LAYER` | `500` 則筆記 / 層 | `src/share-codec.js` |
| `MAX_TEXT_LENGTH` | `1,000` 字元 / 則筆記 | `src/share-codec.js` |
| `MAX_TITLE_LENGTH` | `200` 字元 | `src/share-codec.js` |
| `MAX_AUTHOR_LENGTH` | `60` 字元 | `src/share-codec.js` |
| `MAX_ID_LENGTH` | `64` 字元 | `src/share-codec.js` |
| `ALLOWED_TAGS` | `['conga', 'clave', 'move', 'break', 'tip']` | `src/share-codec.js` |
| `FORBIDDEN_KEYS` | `['__proto__', 'constructor', 'prototype']` | `src/share-codec.js` |
| `vid` 格式 | `/^[A-Za-z0-9_.:-]{2,128}$/` | `src/share-codec.js` |
| `URL_SAFE_CHAR_LIMIT` | `3,500` 字元（OSS `#m=` 分享連結安全參考線） | `src/share-codec.js` |
| `MIN_BPM` / `MAX_BPM` / `DEFAULT_FALLBACK_BPM` | `60` / `260` / `180` | `src/beat-engine.js` |

*(另：`updatedAt` 欄位若存在，長度上限為 `40` 字元；`loop` 若起終點皆存在，須滿足 `bMs > aMs`；解壓防炸彈 `inflateRawBounded()` 預設同樣受 `MAX_PAYLOAD_BYTES` 限制。)*

---

## 7. 成本與定價試算

### 7.1 Cloudflare 基礎設施容量（2026 參考費率，以官方最新定價為準）

| 項目 | Workers Free（`$0`/月） | Workers Paid（`$5`/月基底） | 超額參考費率 |
| --- | --- | --- | --- |
| Workers 請求數 | 100,000 次 / 日 | 含 1,000 萬次 / 月 ＋ 3,000 萬 CPU-ms | `$0.30` / 百萬次、`$0.02` / 百萬 CPU-ms |
| D1 Rows Read | 500 萬列 / 日 | 含 **250 億列 / 月** | `$0.001` / 百萬列 |
| D1 Rows Written | 10 萬列 / 日 | 含 **5,000 萬列 / 月** | `$1.00` / 百萬列 |
| D1 Storage | 5 GB 總量（單庫 500 MB，最多 10 庫） | 含 5 GB（單庫 10 GB，免額外計費讀副本） | `$0.75` / GB-月 |
| Static Assets Egress | 免費 | 免費 | `$0` |
| 其他變動成本 | KV、Email 發信（如 Resend/Postmark 免費額度內）、域名 | KV 讀寫依方案獨立計費；Email 依寄信量 | 建議上線前設帳務告警 |

容量試算舉例（假設 50 間付費教室、每間 60 位學生、每週上課開啟短網址 3 次、每首歌 JSON 平均 15 KB、每週老師更新 4 次）：
- **每月學生讀取**：50 × 60 × 12 ≈ 36,000 次 API 請求（加上 `ETag` `304`，實際傳輸與 D1 讀取更低），遠低於 1,000 萬次含額。
- **每月老師寫入**：50 × 16 ≈ 800 次寫入（連同 session/index 約 < 1 萬列寫入），幾乎接近 0 邊際成本。
- **總儲存量**：假設每間教室存 40 首曲目 → 50 × 40 × 15 KB ≈ 30 MB（佔 5 GB 的 0.6%）。
- 結論：早期 **0–500 間付費教室** 均可穩定停留在 Cloudflare `$5`/月 Paid tier（另加 Email 發信與網域固定小額成本）；Paid tier 的價值在於避免 Free tier 每日配額在爆紅時突然歸零停機。

### 7.2 建議定價（未含稅與金流手續費）

| 方案 | 建議月費（USD） | 目標對象 | 差異化價值 |
| --- | --- | --- | --- |
| OSS Core | **`$0`** | 所有舞者、自由老師、社群 | 永久免費、免登入、`#m=` 分享連結、本機 MP3/MP4、JSON 匯出匯入 |
| **Solo Teacher** | **`$9–15 / 月`** | 單一固定開班老師 | 無限短網址歌單 `/p/:shortCode`、雲端同步修訂、自訂老師品牌名/Logo/招生 CTA、30 天唯讀寬限期 |
| **Studio Team**（Phase 2） | **`$29 / 月`** | 多師舞蹈教室 | 多位老師共同維護同一教室品牌與歌單庫、教室專屬網域或子路徑、教室級別權限管理 |

> **備註**：以上定價**未含稅金（營業稅 / VAT / GST）、金流／Merchant of Record 手續費**（通常約 3%–5% ＋ 單筆固定費，視平台與地區而定）及匯率換算成本；年繳折扣建議待月繳留存率穩定後再推出。

---

## 8. 驗證驅動的分階段路線圖（Phase 0 → Phase 2）

原則：**沒有看到真實需求訊號前，不投入後端開發與維運負擔**。

| 階段 | 範圍與交付物 | 基礎設施成本 | 進入下一階段的 Go / No-Go 訊號 |
| --- | --- | --- | --- |
| **Phase 0：零後端需求驗證（現在）** | 維持現有 `$0` 靜態 ClavePad；觀察老師實際使用 `#m=` 分享連結的痛點；在 README 或網站底部放置選配「教室雲端歌單候補名單（Waitlist）」連結（不內建追蹤）。 | `$0 / 月` | 1. 至少 **5–10 位活躍教學老師** 主動回報痛點（例如 `#m=` 超過 3,500 字元被 LINE / IG 截斷、或回家改拍需重發整串網址）。<br>2. 至少 **20 位候補登記**，且其中 >= 5 位願意對 `$9–15/月` 表態試用或預訂。 |
| **Phase 1：Solo Teacher MVP** | 接入 `wrangler.jsonc` 升級設定、`docs/studio-pro-schema.sql` 遷移至 D1、Magic Link 登入、短網址 `/p/:shortCode`＋`ETag` 304、曲目 CRUD、`mergeDocuments()` 老師圖層同步選項、白牌 Logo（R2 同源代理）與 Merchant of Record 單師訂閱。 | Cloudflare `$5 / 月` ＋ 域名/Email | 1. 連續 60 天零資料遺失與零嚴重安全漏洞。<br>2. 至少 **10 位付費老師** 續訂超過 2 個計費週期。<br>3. 多師協作 / 權限管理成為最常被提出的前 3 大需求。 |
| **Phase 2：Studio Team 擴充** | 多師成員邀請（新增 `studio_members` 表與角色權限）、教室專屬自訂子網域、年繳方案、稽核紀錄與排程匯出。 | 依付費規模彈性擴充 | 單位經濟效益健康（基礎設施＋金流＋客服 < 營收 20%），且合規流程經執業律師完成正式複核。 |

**停損條件（No-Go）**：若 Phase 0 觀察期間，老師大多滿意免費 `#m=` 網址或本機 JSON 匯出，且付費意願低於門檻，則保留本文件作為架構備存，持續專注打磨 `$0` 靜態開源版，不強推 SaaS。
