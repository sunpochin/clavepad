/* 檔案用途：Chrome MV3 外掛的純邏輯橋接工具（YouTube /watch 影片 ID 解析、#m=z1 分享連結互通、打拍與循環計算），不依賴 Chrome 全域物件以便單元測試直接匯入。所在層：外掛純邏輯層。主要關聯：extension/content.js、src/share-codec.js、tests/extension-bridge.test.ts。 */

export const STORAGE_PREFIX = 'clavepad:v1:doc:';
export const PREFS_STORAGE_KEY = 'clavepad:v1:prefs';

export const VALID_FILTERS = ['1-5', 'conga', 'son-clave', 'rumba-clave', 'all'];
export const VALID_DOCK_POSITIONS = ['bottom-right', 'bottom-left', 'top-right'];

export const DEFAULT_PREFS = Object.freeze({
  filter: 'conga',
  blindEnabled: false,
  collapsed: false,
  dockPosition: 'bottom-right',
  webAppUrl: '',
});

export const TAG_LABELS = Object.freeze({
  conga: 'Conga',
  clave: 'Clave',
  move: '動作',
  break: '斷拍',
  tip: '提醒',
});

export const FILTER_LEGENDS = Object.freeze({
  '1-5': '只看 1 & 5（◆ 第 1 / 5 拍）',
  conga: 'Conga：● Open 雙擊（4/4&、8/8&）· ○ Slap（2、6）',
  'son-clave': 'Son Clave：▌ 5 個木魚擊點',
  'rumba-clave': 'Rumba Clave：▌ 第 3 擊延後半拍（4& / 8&）',
  all: '全 8 拍：◆ 1/5 · ●/○ Conga · ▌ Clave',
});

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const SHARE_TOKEN_RE = /^(?:z1|j1)\.[A-Za-z0-9_-]+$/;
const SAFE_STORAGE_ID_RE = /^[A-Za-z0-9_.:-]{2,128}$/;

/**
 * 嚴格檢查是否為 https://www.youtube.com/watch?v=... 頁面。
 * 外掛僅在 /watch 路由啟動，避免在首頁或 Shorts 浪費資源。
 * @param {string} urlString
 * @returns {boolean}
 */
export function isYouTubeWatchUrl(urlString) {
  return extractWatchVideoId(urlString) !== null;
}

/**
 * 從 YouTube /watch 網址擷取 11 碼影片 ID。
 * 非 www.youtube.com、非 https 或非 /watch 路由皆回傳 null，確保與 manifest 權限範圍一致。
 * @param {string} urlString
 * @returns {string | null}
 */
export function extractWatchVideoId(urlString) {
  if (typeof urlString !== 'string' || !urlString.trim()) return null;
  let url;
  try {
    url = new URL(urlString.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.hostname.toLowerCase() !== 'www.youtube.com') return null;
  if (url.pathname !== '/watch') return null;

  const vid = url.searchParams.get('v');
  if (!vid || !YOUTUBE_VIDEO_ID_RE.test(vid)) return null;
  return vid;
}

/**
 * 清理 YouTube document.title（移除通知計數前綴與 " - YouTube" 後綴）。
 * 所有輸出仍須以 textContent 顯示，不可視為安全 HTML。
 * @param {string} rawTitle
 * @param {string} vid
 * @returns {string}
 */
export function sanitizeVideoTitle(rawTitle, vid) {
  const fallback = `YouTube 影片 ${vid}`;
  if (typeof rawTitle !== 'string') return fallback;
  const cleaned = rawTitle
    .replace(/^\(\d+\)\s+/, '')
    .replace(/\s*-\s*YouTube\s*$/i, '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 200);
  return cleaned || fallback;
}

/**
 * 產生每支影片獨立的 chrome.storage.local 鍵名。
 * @param {string} vid
 * @returns {string}
 */
export function formatStorageKey(vid) {
  if (typeof vid !== 'string' || !SAFE_STORAGE_ID_RE.test(vid)) {
    throw new Error('無效的影片識別碼，無法產生本機儲存鍵名。');
  }
  return `${STORAGE_PREFIX}${vid}`;
}

/**
 * 建立與網頁版 v1 schema 完全相容的空白共筆文件。
 * @param {string} vid
 * @param {string} [title]
 */
export function createBlankOverlayDoc(vid, title = '') {
  return {
    v: 1,
    vid,
    title: sanitizeVideoTitle(title, vid),
    claveType: 'son',
    fallbackBpm: 180,
    loop: { aMs: null, bMs: null },
    anchors: [],
    layers: [],
  };
}

/**
 * 驗證使用者選填的 ClavePad 網頁版基底網址（僅允許 http/https 且禁止內嵌帳密）。
 * 未設定時回傳空字串，匯出端會直接提供純 `#m=z1...` token。
 * @param {unknown} raw
 * @returns {string}
 */
export function formatWebAppUrlInput(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return '';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
  if (url.username || url.password) return '';
  url.hash = '';
  url.search = '';
  return url.toString();
}

/**
 * 白名單正規化外掛介面偏好設定，避免損毀儲存資料導致 UI 例外。
 * @param {unknown} raw
 */
export function normalizePrefs(raw) {
  const input = raw && typeof raw === 'object' ? /** @type {Record<string, any>} */ (raw) : {};
  const filter = VALID_FILTERS.includes(input.filter) ? input.filter : DEFAULT_PREFS.filter;
  const dockPosition = VALID_DOCK_POSITIONS.includes(input.dockPosition)
    ? input.dockPosition
    : DEFAULT_PREFS.dockPosition;
  return {
    filter,
    blindEnabled: Boolean(input.blindEnabled),
    collapsed: Boolean(input.collapsed),
    dockPosition,
    webAppUrl: formatWebAppUrlInput(input.webAppUrl),
  };
}

/**
 * 從完整 ClavePad 分享網址、`#m=...` hash 或裸 token 擷取 `z1.` / `j1.` token。
 * 先做格式白名單檢查，再交給 `share-codec.js` 解壓與驗證。
 * @param {string} input
 * @returns {string | null}
 */
export function extractShareToken(input) {
  if (typeof input !== 'string') return null;
  let candidate = input.trim();
  if (!candidate) return null;

  const hashIdx = candidate.indexOf('#');
  if (hashIdx >= 0) {
    candidate = candidate.slice(hashIdx + 1);
  }

  if (candidate.startsWith('m=')) {
    candidate = candidate.slice(2).split('&')[0];
  } else if (candidate.includes('&m=')) {
    const params = new URLSearchParams(candidate);
    candidate = params.get('m') || '';
  }

  candidate = candidate.trim();
  return SHARE_TOKEN_RE.test(candidate) ? candidate : null;
}

/**
 * 組合匯出文字：若使用者已填寫 ClavePad 網頁版網址則回傳完整可點擊連結，否則回傳純 `#m=...` 片段。
 * 不寫死未確認的正式網域，避免產生失效或誤導連結。
 * @param {{token:string, fullHash:string, webAppUrl?:string}} params
 * @returns {{text:string, isFullUrl:boolean}}
 */
export function buildShareExport({ token, fullHash, webAppUrl = '' }) {
  const safeBase = formatWebAppUrlInput(webAppUrl);
  const hash = fullHash && fullHash.startsWith('#m=') ? fullHash : `#m=${token}`;
  if (!safeBase) {
    return { text: hash, isFullUrl: false };
  }
  return { text: `${safeBase}${hash}`, isFullUrl: true };
}

/**
 * 純函式版「點第 1 拍 (T)」：沿用前一個錨點的 Clave 方向新增 8 拍區段。
 * @param {Array<{ms:number, beats:4|8, clave:'3-2'|'2-3'|'none'}>} anchors
 * @param {number} timeMs
 * @param {(list:Array<any>)=>Array<any>} normalizeFn
 */
export function applyTapDownbeat(anchors, timeMs, normalizeFn) {
  const next = normalizeFn(anchors || []);
  const ms = Math.max(0, Math.round(timeMs));
  const prevClave = next.length > 0 ? next[next.length - 1].clave : '3-2';
  next.push({ ms, beats: 8, clave: prevClave });
  const normalized = normalizeFn(next);
  return { anchors: normalized, ms, clave: prevClave };
}

/**
 * 純函式版「4 拍過門翻拍 (4)」：將前一段改為 4 拍並翻轉 3-2 ↔ 2-3。
 * @param {Array<{ms:number, beats:4|8, clave:'3-2'|'2-3'|'none'}>} anchors
 * @param {number} timeMs
 * @param {(list:Array<any>)=>Array<any>} normalizeFn
 */
export function applyTapBridgeFour(anchors, timeMs, normalizeFn) {
  const next = normalizeFn(anchors || []);
  const ms = Math.max(0, Math.round(timeMs));
  if (next.length > 0 && next[next.length - 1].ms < ms) {
    const prev = next[next.length - 1];
    prev.beats = 4;
    const flipped = prev.clave === '2-3' ? '3-2' : '2-3';
    next.push({ ms, beats: 8, clave: flipped });
    return { anchors: normalizeFn(next), ms, clave: flipped, flippedPrev: true };
  }
  next.push({ ms, beats: 4, clave: '2-3' });
  return { anchors: normalizeFn(next), ms, clave: '2-3', flippedPrev: false };
}

/**
 * 判斷目前時間是否應觸發 A–B 循環跳回起點 A。
 * @param {{aMs:number|null, bMs:number|null}|null|undefined} loop
 * @param {boolean} loopEnabled
 * @param {number} currentMs
 * @returns {number | null}
 */
export function checkLoopWrap(loop, loopEnabled, currentMs) {
  if (!loopEnabled || !loop) return null;
  const { aMs, bMs } = loop;
  if (aMs === null || bMs === null) return null;
  if (!Number.isFinite(aMs) || !Number.isFinite(bMs) || bMs <= aMs) return null;
  if (!Number.isFinite(currentMs) || currentMs < bMs) return null;
  return aMs;
}

/**
 * 找出目前播放時間對應的共筆筆記（區間筆記比對 startMs <= t < endMs，單點筆記顯示 6 秒方便舞者掃讀）。
 * @param {any} doc
 * @param {number} currentMs
 * @param {number} [pointWindowMs]
 */
export function resolveActiveNotes(doc, currentMs, pointWindowMs = 6000) {
  if (!doc || !Array.isArray(doc.layers) || !Number.isFinite(currentMs)) return [];
  const active = [];
  for (const layer of doc.layers) {
    if (!layer || !Array.isArray(layer.notes)) continue;
    for (const note of layer.notes) {
      if (!note || !Number.isFinite(note.startMs)) continue;
      const endMs = Number.isFinite(note.endMs) ? note.endMs : note.startMs + pointWindowMs;
      if (currentMs >= note.startMs && currentMs < endMs) {
        active.push({
          id: note.id,
          layerId: layer.id,
          role: layer.role === 'teacher' ? 'teacher' : 'student',
          author: layer.author || (layer.role === 'teacher' ? '老師' : '同學'),
          tag: note.tag || 'tip',
          text: note.text || '',
          startMs: note.startMs,
          endMs: Number.isFinite(note.endMs) ? note.endMs : null,
        });
      }
    }
  }
  active.sort((a, b) => {
    if (a.role !== b.role) return a.role === 'teacher' ? -1 : 1;
    return b.startMs - a.startMs;
  });
  return active;
}
