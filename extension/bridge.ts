/* 檔案用途：Chrome MV3 外掛的純邏輯橋接工具（YouTube /watch 影片 ID 解析、#m=z1 分享連結互通、打拍與循環計算），不依賴 Chrome 全域物件以便單元測試直接匯入。所在層：外掛純邏輯層。主要關聯：extension/content.ts、src/share-codec.ts、tests/extension-bridge.test.ts。 */

export type FilterMode = '1-5' | 'conga' | 'son-clave' | 'rumba-clave' | 'all';
export type DockPosition = 'bottom-right' | 'bottom-left' | 'top-right';
export type NoteTag = 'conga' | 'clave' | 'move' | 'break' | 'tip';
export type ClaveDirection = '3-2' | '2-3' | 'none';

export interface AnchorItem {
  ms: number;
  beats: 4 | 8;
  clave: ClaveDirection;
}

export interface OverlayPrefs {
  filter: FilterMode;
  blindEnabled: boolean;
  collapsed: boolean;
  dockPosition: DockPosition;
  webAppUrl: string;
}

export interface OverlayDoc {
  v: 1;
  vid: string;
  title: string;
  claveType: 'son' | 'rumba';
  fallbackBpm: number;
  loop: { aMs: number | null; bMs: number | null };
  anchors: AnchorItem[];
  layers: Array<{
    id: string;
    role: 'teacher' | 'student';
    author?: string;
    notes: Array<{
      id: string;
      startMs: number;
      endMs?: number | null;
      tag?: NoteTag;
      text?: string;
    }>;
  }>;
}

export interface ActiveNoteMatch {
  id: string;
  layerId: string;
  role: 'teacher' | 'student';
  author: string;
  tag: NoteTag;
  text: string;
  startMs: number;
  endMs: number | null;
}

export const STORAGE_PREFIX = 'clavepad:v1:doc:';
export const PREFS_STORAGE_KEY = 'clavepad:v1:prefs';

export const VALID_FILTERS: readonly FilterMode[] = ['1-5', 'conga', 'son-clave', 'rumba-clave', 'all'];
export const VALID_DOCK_POSITIONS: readonly DockPosition[] = ['bottom-right', 'bottom-left', 'top-right'];

export const DEFAULT_PREFS: Readonly<OverlayPrefs> = Object.freeze({
  filter: 'conga',
  blindEnabled: false,
  collapsed: false,
  dockPosition: 'bottom-right',
  webAppUrl: '',
});

export const TAG_LABELS: Readonly<Record<NoteTag, string>> = Object.freeze({
  conga: 'Conga',
  clave: 'Clave',
  move: '動作',
  break: '斷拍',
  tip: '提醒',
});

export const FILTER_LEGENDS: Readonly<Record<FilterMode, string>> = Object.freeze({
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
 */
export function isYouTubeWatchUrl(urlString: string): boolean {
  return extractWatchVideoId(urlString) !== null;
}

/**
 * 從 YouTube /watch 網址擷取 11 碼影片 ID。
 * 非 www.youtube.com、非 https 或非 /watch 路由皆回傳 null，確保與 manifest 權限範圍一致。
 */
export function extractWatchVideoId(urlString: string): string | null {
  if (typeof urlString !== 'string' || !urlString.trim()) return null;
  let url: URL;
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
 */
export function sanitizeVideoTitle(rawTitle: string, vid: string): string {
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
 */
export function formatStorageKey(vid: string): string {
  if (typeof vid !== 'string' || !SAFE_STORAGE_ID_RE.test(vid)) {
    throw new Error('無效的影片識別碼，無法產生本機儲存鍵名。');
  }
  return `${STORAGE_PREFIX}${vid}`;
}

/**
 * 建立與網頁版 v1 schema 完全相容的空白共筆文件。
 */
export function createBlankOverlayDoc(vid: string, title = ''): OverlayDoc {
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
 */
export function formatWebAppUrlInput(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  let url: URL;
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
 */
export function normalizePrefs(raw: unknown): OverlayPrefs {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const filter = VALID_FILTERS.includes(input.filter as FilterMode)
    ? (input.filter as FilterMode)
    : DEFAULT_PREFS.filter;
  const dockPosition = VALID_DOCK_POSITIONS.includes(input.dockPosition as DockPosition)
    ? (input.dockPosition as DockPosition)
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
 */
export function extractShareToken(input: string): string | null {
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
 */
export function buildShareExport({
  token,
  fullHash,
  webAppUrl = '',
}: {
  token: string;
  fullHash: string;
  webAppUrl?: string;
}): { text: string; isFullUrl: boolean } {
  const safeBase = formatWebAppUrlInput(webAppUrl);
  const hash = fullHash && fullHash.startsWith('#m=') ? fullHash : `#m=${token}`;
  if (!safeBase) {
    return { text: hash, isFullUrl: false };
  }
  return { text: `${safeBase}${hash}`, isFullUrl: true };
}

/**
 * 與 src/share-codec.ts 的 MAX_ANCHORS 保持一致；bridge.ts 維持零相對匯入，
 * 以同時相容 repo 內的單元測試與扁平化後的 dist-extension/ 目錄。
 */
export const DEFAULT_MAX_ANCHORS = 200;

/**
 * 純函式版「點第 1 拍 (T)」：沿用前一個錨點的 Clave 方向新增 8 拍區段。
 * 會在正規化去重後檢查錨點數量上限，以保留「同毫秒覆蓋」並擋下無法匯入的 >200 筆文件。
 */
export function applyTapDownbeat(
  anchors: AnchorItem[],
  timeMs: number,
  normalizeFn: (list: AnchorItem[]) => AnchorItem[],
  maxAnchors = DEFAULT_MAX_ANCHORS,
): { anchors: AnchorItem[]; ms: number; clave: ClaveDirection; limitExceeded: boolean } {
  const base = normalizeFn(anchors || []);
  const ms = Math.max(0, Math.round(timeMs));
  const prevClave: ClaveDirection = base.length > 0 ? base[base.length - 1].clave : '3-2';
  const normalized = normalizeFn([...base, { ms, beats: 8, clave: prevClave }]);
  if (Number.isFinite(maxAnchors) && normalized.length > maxAnchors) {
    return { anchors: base, ms, clave: prevClave, limitExceeded: true };
  }
  return { anchors: normalized, ms, clave: prevClave, limitExceeded: false };
}

/**
 * 純函式版「4 拍過門翻拍 (4)」：將前一段改為 4 拍並翻轉 3-2 ↔ 2-3。
 * 超出上限時回傳原本未修改的 base 陣列，避免誤把最後一個錨點改寫成 4 拍。
 */
export function applyTapBridgeFour(
  anchors: AnchorItem[],
  timeMs: number,
  normalizeFn: (list: AnchorItem[]) => AnchorItem[],
  maxAnchors = DEFAULT_MAX_ANCHORS,
): { anchors: AnchorItem[]; ms: number; clave: ClaveDirection; flippedPrev: boolean; limitExceeded: boolean } {
  const base = normalizeFn(anchors || []);
  const ms = Math.max(0, Math.round(timeMs));
  const willFlipPrev = base.length > 0 && base[base.length - 1].ms < ms;
  let candidate: AnchorItem[];
  let clave: ClaveDirection;
  if (willFlipPrev) {
    // 拷貝錨點物件而非原地修改，確保超限退回時不汙染前一段的 beats
    const next = base.map((item) => ({ ...item }));
    const prev = next[next.length - 1];
    prev.beats = 4;
    clave = prev.clave === '2-3' ? '3-2' : '2-3';
    next.push({ ms, beats: 8, clave });
    candidate = normalizeFn(next);
  } else {
    clave = '2-3';
    candidate = normalizeFn([...base, { ms, beats: 4, clave }]);
  }
  if (Number.isFinite(maxAnchors) && candidate.length > maxAnchors) {
    const fallbackClave: ClaveDirection = base.length > 0 ? base[base.length - 1].clave : '3-2';
    return { anchors: base, ms, clave: fallbackClave, flippedPrev: false, limitExceeded: true };
  }
  return { anchors: candidate, ms, clave, flippedPrev: willFlipPrev, limitExceeded: false };
}

/**
 * 判斷目前時間是否應觸發 A–B 循環跳回起點 A。
 */
export function checkLoopWrap(
  loop: { aMs: number | null; bMs: number | null } | null | undefined,
  loopEnabled: boolean,
  currentMs: number,
): number | null {
  if (!loopEnabled || !loop) return null;
  const { aMs, bMs } = loop;
  if (aMs === null || bMs === null) return null;
  if (!Number.isFinite(aMs) || !Number.isFinite(bMs) || bMs <= aMs) return null;
  if (!Number.isFinite(currentMs) || currentMs < bMs) return null;
  return aMs;
}

export interface ActiveNotesDocLike {
  layers?: Array<{
    id: string;
    role?: string;
    author?: string;
    notes?: Array<{
      id: string;
      startMs: number;
      endMs?: number | null;
      tag?: string;
      text?: string;
    }>;
  }>;
}

/**
 * 找出目前播放時間對應的共筆筆記（區間筆記比對 startMs <= t < endMs，單點筆記顯示 6 秒方便舞者掃讀）。
 */
export function resolveActiveNotes(
  doc: ActiveNotesDocLike | null | undefined,
  currentMs: number,
  pointWindowMs = 6000,
): ActiveNoteMatch[] {
  if (!doc || !Array.isArray(doc.layers) || !Number.isFinite(currentMs)) return [];
  const active: ActiveNoteMatch[] = [];
  for (const layer of doc.layers) {
    if (!layer || !Array.isArray(layer.notes)) continue;
    for (const note of layer.notes) {
      if (!note || !Number.isFinite(note.startMs)) continue;
      const endMs = Number.isFinite(note.endMs) ? (note.endMs as number) : note.startMs + pointWindowMs;
      if (currentMs >= note.startMs && currentMs < endMs) {
        active.push({
          id: note.id,
          layerId: layer.id,
          role: layer.role === 'teacher' ? 'teacher' : 'student',
          author: layer.author || (layer.role === 'teacher' ? '老師' : '同學'),
          tag: (note.tag || 'tip') as NoteTag,
          text: note.text || '',
          startMs: note.startMs,
          endMs: Number.isFinite(note.endMs) ? (note.endMs as number) : null,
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

/**
 * 產生作用中筆記橫幅的快取簽章，必須同時納入 layerId 與 note id。
 * 不同圖層（例如老師層與同學層）允許共用相同 note.id（如 n1），只比對 id 會漏掉切換重繪；
 * 改以 JSON.stringify 序列化二元組，也能避免合法 ID 含冒號或逗號時發生碰撞。
 */
export function getActiveNoteSignature(matches: Array<{ layerId?: string; id?: string }>): string {
  if (!Array.isArray(matches) || matches.length === 0) return '';
  return JSON.stringify(matches.map((n) => [n?.layerId || '', n?.id || '']));
}

/**
 * 確認當前影片識別碼與已載入文件成對相符，避免切歌非同步讀取期間把舊文件寫進新影片鍵名。
 */
export function canPersistDoc(
  currentVid: string | null | undefined,
  currentDoc: { vid?: string } | null | undefined,
): boolean {
  return Boolean(currentVid && currentDoc && currentDoc.vid === currentVid);
}

/**
 * 依 chrome.storage.local 寫入結果產生匯入後狀態訊息。
 * 只有在確定持久化成功時才顯示成功綠字，否則明確保留僅暫存記憶體的警告以免誤導使用者。
 */
export function buildImportStatus(
  summary: { addedNotes?: number; addedLayers?: number; updatedBeatMap?: boolean } | null | undefined,
  persisted: boolean,
): { message: string; tone: 'ok' | 'error' } {
  const beatMapText = summary?.updatedBeatMap ? '，並更新節拍底圖' : '';
  const countsText = `新增 ${summary?.addedNotes ?? 0} 則筆記、${summary?.addedLayers ?? 0} 個圖層${beatMapText}`;
  if (persisted) {
    return {
      message: `已非破壞性合併：${countsText}。`,
      tone: 'ok',
    };
  }
  return {
    message: `已於記憶體合併（${countsText}），但本機儲存空間寫入失敗，改動目前僅暫存於本分頁。`,
    tone: 'error',
  };
}
