-- 檔案用途：ClavePad Teacher Studio Pro 的 Cloudflare D1 / SQLite Phase 1 資料表結構草案（尚未接線至零後端靜態建置）。
-- 所在層：架構設計文件 / 資料庫 DDL 草案（docs/）。
-- 主要關聯：docs/TEACHER_STUDIO_PRO.md、src/share-codec.js、src/beat-engine.js、src/storage.js。
--
-- 注意事項：
-- 1. 本檔僅為 Phase 1 設計草案，不影響目前 $0 靜態零後端版本（wrangler.jsonc、scripts/build.ts、src/* 均未修改）。
-- 2. Cloudflare D1 不接受在單一 SQL 批次中使用 BEGIN TRANSACTION / COMMIT，正式遷移請透過 wrangler d1 migrations 與 db.batch() 執行。
-- 3. 嚴守「零學生 PII」原則：不建立學生帳號表、學生名單表或個人行為追蹤表；學生筆記預設留在學生裝置 IndexedDB / localStorage。
-- 4. doc_json 上限 524288 bytes (512 KiB) 與 src/share-codec.js 的 MAX_PAYLOAD_BYTES 對齊；D1 單列上限為 2 MB，但單一 SQL 語句上限為 100 KB，寫入時必須使用參數綁定 (.bind)。

PRAGMA foreign_keys = ON;

-- 1. 教室 / 老師租戶主檔（僅存公開品牌資訊、老師聯絡信箱與訂閱狀態，無任何學生個資）
CREATE TABLE IF NOT EXISTS studios (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) BETWEEN 1 AND 64),
  owner_email TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (
    length(trim(owner_email)) BETWEEN 3 AND 254
    AND owner_email LIKE '%_@_%._%'
  ),
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 80),
  slug TEXT NOT NULL UNIQUE CHECK (
    length(slug) BETWEEN 3 AND 40
    AND slug NOT GLOB '*[^a-z0-9-]*'
    AND slug NOT LIKE '-%'
    AND slug NOT LIKE '%-'
  ),
  -- 白牌 Logo 網址：DB CHECK 僅為縱深防禦，Worker 層仍須做完整 URL 解析、MIME / Magic Bytes 驗證與禁止重定向至 SVG
  logo_url TEXT CHECK (
    logo_url IS NULL
    OR (
      logo_url LIKE 'https://%'
      AND length(logo_url) <= 512
      AND lower(logo_url) NOT LIKE '%.svg'
      AND lower(logo_url) NOT LIKE '%.svg?%'
      AND lower(logo_url) NOT LIKE '%.svg#%'
    )
  ),
  cta_label TEXT CHECK (cta_label IS NULL OR length(trim(cta_label)) BETWEEN 1 AND 40),
  cta_url TEXT CHECK (
    cta_url IS NULL
    OR (cta_url LIKE 'https://%' AND length(cta_url) <= 512)
  ),
  brand_color TEXT CHECK (
    brand_color IS NULL
    OR (
      length(brand_color) = 7
      AND substr(brand_color, 1, 1) = '#'
      AND substr(brand_color, 2) NOT GLOB '*[^0-9A-Fa-f]*'
    )
  ),
  plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'solo', 'studio')),
  subscription_status TEXT NOT NULL DEFAULT 'inactive' CHECK (
    subscription_status IN ('inactive', 'trialing', 'active', 'past_due', 'grace_readonly', 'canceled')
  ),
  billing_provider TEXT CHECK (
    billing_provider IS NULL
    OR billing_provider IN ('lemon_squeezy', 'paddle', 'stripe')
  ),
  billing_customer_id TEXT CHECK (billing_customer_id IS NULL OR length(trim(billing_customer_id)) BETWEEN 1 AND 128),
  billing_subscription_id TEXT CHECK (billing_subscription_id IS NULL OR length(trim(billing_subscription_id)) BETWEEN 1 AND 128),
  current_period_end INTEGER CHECK (current_period_end IS NULL OR current_period_end >= 0),
  -- 取消訂閱後設定 30 天唯讀寬限期，期間仍可檢視與匯出 JSON，不綁架老師資料
  grace_until INTEGER CHECK (grace_until IS NULL OR grace_until >= 0),
  -- 每次白牌設定 (PATCH /api/studio/branding) 或訂閱 Webhook 更新皆須原子遞增 version 並更新 updated_at，以失效 /api/p/:shortCode ETag
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER)),
  updated_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_studios_billing_customer
  ON studios (billing_provider, billing_customer_id)
  WHERE billing_customer_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_studios_billing_subscription
  ON studios (billing_provider, billing_subscription_id)
  WHERE billing_subscription_id IS NOT NULL;

-- 2. Email Magic Link 登入權杖（只存 SHA-256 雜湊、15 分鐘 TTL、單次原子消耗）
CREATE TABLE IF NOT EXISTS magic_links (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) BETWEEN 1 AND 64),
  email TEXT NOT NULL COLLATE NOCASE CHECK (
    length(trim(email)) BETWEEN 3 AND 254
    AND email LIKE '%_@_%._%'
  ),
  studio_id TEXT REFERENCES studios(id) ON DELETE CASCADE,
  -- 強制 64 字元小寫十六進位 SHA-256 雜湊，絕不儲存明文 token
  token_hash TEXT NOT NULL UNIQUE CHECK (
    length(token_hash) = 64
    AND token_hash NOT GLOB '*[^0-9a-f]*'
  ),
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  -- 可選存加鹽雜湊後的請求來源 IP（僅供短期防濫用排查，過期排程清理）
  request_ip_hash TEXT CHECK (
    request_ip_hash IS NULL
    OR (length(request_ip_hash) = 64 AND request_ip_hash NOT GLOB '*[^0-9a-f]*')
  ),
  created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER)),
  CHECK (expires_at > created_at),
  CHECK (consumed_at IS NULL OR consumed_at >= created_at)
);

CREATE INDEX IF NOT EXISTS idx_magic_links_email_created
  ON magic_links (email, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_magic_links_expires
  ON magic_links (expires_at);

-- 3. 老師登入 Session（搭配 HttpOnly; Secure; SameSite=Lax Cookie，登出即撤銷）
CREATE TABLE IF NOT EXISTS studio_sessions (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) BETWEEN 1 AND 64),
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  session_token_hash TEXT NOT NULL UNIQUE CHECK (
    length(session_token_hash) = 64
    AND session_token_hash NOT GLOB '*[^0-9a-f]*'
  ),
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  last_seen_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER)),
  CHECK (expires_at > created_at),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

CREATE INDEX IF NOT EXISTS idx_studio_sessions_studio
  ON studio_sessions (studio_id);

CREATE INDEX IF NOT EXISTS idx_studio_sessions_expires
  ON studio_sessions (expires_at);

-- 4. 班級 / 主題歌單（對應短網址 /p/:shortCode 與公開 API GET /api/p/:shortCode）
CREATE TABLE IF NOT EXISTS playlists (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) BETWEEN 1 AND 64),
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE CASCADE,
  short_code TEXT NOT NULL UNIQUE CHECK (
    length(short_code) BETWEEN 3 AND 48
    AND short_code NOT GLOB '*[^a-z0-9-]*'
    AND short_code NOT LIKE '-%'
    AND short_code NOT LIKE '%-'
  ),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  visibility TEXT NOT NULL DEFAULT 'unlisted' CHECK (visibility IN ('unlisted', 'private')),
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0, 1)),
  -- 歌單自身與旗下曲目異動時須遞增 version 並重算 etag；注意公開 API /api/p/:shortCode 的 HTTP ETag 必須再併入 studios.version、studios.updated_at、studios.subscription_status、衍生 readonly 旗標與 MAX(playlist_tracks.updated_at)（或正規化 JSON SHA-256），避免白牌或訂閱變更時回傳過期 304
  etag TEXT NOT NULL CHECK (length(trim(etag)) BETWEEN 1 AND 128),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER)),
  updated_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER))
);

CREATE INDEX IF NOT EXISTS idx_playlists_studio_active
  ON playlists (studio_id, is_archived, updated_at DESC);

-- 5. 歌單曲目與 v:1 BeatMap 共筆 JSON（對應 ClavePad CC0 schema，嚴格沿用 share-codec.js 上限）
CREATE TABLE IF NOT EXISTS playlist_tracks (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) BETWEEN 1 AND 64),
  playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  -- 對齊 src/share-codec.js：cleanString(input.vid, 128) 與 /^[A-Za-z0-9_.:-]{2,128}$/
  vid TEXT NOT NULL CHECK (
    length(vid) BETWEEN 2 AND 128
    AND vid NOT GLOB '*[^A-Za-z0-9_.:-]*'
  ),
  -- 對齊 MAX_TITLE_LENGTH = 200
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  clave_type TEXT NOT NULL DEFAULT 'son' CHECK (clave_type IN ('son', 'rumba')),
  -- 對齊 src/beat-engine.js：MIN_BPM = 60、MAX_BPM = 260、DEFAULT_FALLBACK_BPM = 180
  fallback_bpm REAL NOT NULL DEFAULT 180 CHECK (fallback_bpm >= 60 AND fallback_bpm <= 260),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version = 1),
  -- 對齊 MAX_PAYLOAD_BYTES = 512 * 1024 (524288 bytes)；使用 BLOB 長度精確計算 UTF-8 位元組數
  doc_json TEXT NOT NULL CHECK (
    json_valid(doc_json) = 1
    AND length(CAST(doc_json AS BLOB)) <= 524288
  ),
  doc_byte_size INTEGER NOT NULL CHECK (doc_byte_size > 0 AND doc_byte_size <= 524288),
  doc_sha256 TEXT NOT NULL CHECK (
    length(doc_sha256) = 64
    AND doc_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER)),
  updated_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER))
);

CREATE INDEX IF NOT EXISTS idx_playlist_tracks_order
  ON playlist_tracks (playlist_id, sort_order ASC, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_playlist_tracks_playlist_vid
  ON playlist_tracks (playlist_id, vid);

-- 6. 金流 Webhook 冪等紀錄（刪除教室時設為 SET NULL 以保留帳務對帳與防重放證據）
CREATE TABLE IF NOT EXISTS billing_events (
  id TEXT PRIMARY KEY CHECK (length(trim(id)) BETWEEN 1 AND 64),
  provider TEXT NOT NULL CHECK (provider IN ('lemon_squeezy', 'paddle', 'stripe')),
  external_event_id TEXT NOT NULL CHECK (length(trim(external_event_id)) BETWEEN 1 AND 128),
  event_type TEXT NOT NULL CHECK (length(trim(event_type)) BETWEEN 1 AND 100),
  studio_id TEXT REFERENCES studios(id) ON DELETE SET NULL,
  -- 冪等語意：僅 status = 'processed' 短路回 200；'received' / 'failed' 須允許重試，且 'processed' 只能與 studios / playlists 更新同批 db.batch() 原子寫入
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processed', 'ignored', 'failed')),
  -- 僅存原始 webhook body 的 SHA-256 雜湊，避免保存不必要的付款個資
  payload_sha256 TEXT NOT NULL CHECK (
    length(payload_sha256) = 64
    AND payload_sha256 NOT GLOB '*[^0-9a-f]*'
  ),
  -- 若 db.batch() 失敗，可帶外寫入去個資錯誤碼／摘要並維持 'failed' 後回傳 HTTP 500 觸發重試
  error_message TEXT CHECK (error_message IS NULL OR length(error_message) <= 300),
  received_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER)),
  processed_at INTEGER,
  CHECK (processed_at IS NULL OR processed_at >= received_at),
  UNIQUE (provider, external_event_id)
);

CREATE INDEX IF NOT EXISTS idx_billing_events_studio
  ON billing_events (studio_id, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_billing_events_status
  ON billing_events (status, received_at ASC);
