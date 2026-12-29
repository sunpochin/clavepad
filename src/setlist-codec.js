/* 檔案用途：週課堂曲目講義（Setlist v1）白名單驗證、deflate-raw 網址壓縮編解碼與安全 HTTPS 連結檢查。所在層：純邏輯模組（僅引用 beat-engine.js 與 share-codec.js 常數）。主要關聯：src/handout.js、tests/setlist-codec.test.ts。 */

import { parseYouTubeId } from './beat-engine.js';
import { MAX_PAYLOAD_BYTES, URL_SAFE_CHAR_LIMIT } from './share-codec.js';

export { MAX_PAYLOAD_BYTES, URL_SAFE_CHAR_LIMIT };

export const SETLIST_VERSION = 1;
export const SETLIST_KIND = 'setlist';
export const MAX_SETLIST_TRACKS = 12;
export const MAX_SETLIST_TITLE_LENGTH = 160;
export const MAX_TEACHER_LENGTH = 60;
export const MAX_DATE_LABEL_LENGTH = 40;
export const MAX_SUMMARY_LENGTH = 1000;
export const MAX_DEMO_NOTE_LENGTH = 400;
export const MAX_DEMO_URL_LENGTH = 500;
export const MAX_TRACK_ID_LENGTH = 64;
export const MAX_TRACK_TITLE_LENGTH = 200;
export const MAX_TRACK_NOTE_LENGTH = 400;
export const MAX_SHARE_TOKEN_LENGTH = 64 * 1024;
export const MIN_SUGGESTED_RATE = 0.5;
export const MAX_SUGGESTED_RATE = 1.25;

export const ALLOWED_FOCUS = ['1-5', 'conga', 'son-clave', 'rumba-clave', 'all'];
export const DEFAULT_FOCUS = 'conga';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SHARE_TOKEN_RE = /^(?:z1|j1)\.[A-Za-z0-9_-]+$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/**
 * 遞迴檢查物件樹是否包含原型鏈污染危險鍵或循環參照。
 * 必須使用 getOwnPropertyNames，才能攔截不可列舉或經 JSON.parse 產生的自有 __proto__ 屬性。
 * @param {unknown} value
 * @param {Set<object>} [seen]
 * @returns {boolean}
 */
function hasForbiddenKey(value, seen = new Set()) {
  if (!value || typeof value !== 'object') return false;
  if (seen.has(value)) return true;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenKey(item, seen));
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKey(/** @type {Record<string, unknown>} */ (value)[key], seen)) return true;
  }
  return false;
}

/**
 * @param {unknown} value
 * @param {number} maxLen
 * @param {string} [fallback]
 * @returns {string}
 */
function cleanString(value, maxLen, fallback = '') {
  if (typeof value !== 'string') return fallback;
  return value.replace(/\r\n/g, '\n').trim().slice(0, maxLen);
}

/**
 * @param {unknown} value
 * @param {string} fallbackPrefix
 * @returns {string}
 */
function cleanId(value, fallbackPrefix) {
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, MAX_TRACK_ID_LENGTH);
    if (cleaned.length > 0) return cleaned;
  }
  return `${fallbackPrefix}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 嚴格驗證外部示範連結：只允許含主機名稱的 https:// 網址，並阻擋內嵌帳密與控制字元。
 * @param {unknown} rawUrl
 * @returns {string | null} 正規化後的 https:// 網址；未通過則回傳 null
 */
export function parseSafeHttpsUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_DEMO_URL_LENGTH || CONTROL_CHAR_RE.test(trimmed)) {
    return null;
  }
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !url.hostname) return null;
  if (url.username || url.password) return null;
  return url.href;
}

/**
 * 判斷網址是否為可安全賦值給外部 <a href> 的 https:// 連結。
 * @param {unknown} rawUrl
 * @returns {boolean}
 */
export function isSafeHttpsUrl(rawUrl) {
  return parseSafeHttpsUrl(rawUrl) !== null;
}

/**
 * @typedef {Object} SetlistTrack
 * @property {string} id
 * @property {string} vid
 * @property {string} title
 * @property {'1-5'|'conga'|'son-clave'|'rumba-clave'|'all'} focus
 * @property {string} note
 * @property {string} [shareToken]
 * @property {number} [suggestedRate]
 */

/**
 * @typedef {Object} SetlistV1
 * @property {1} v
 * @property {'setlist'} kind
 * @property {string} title
 * @property {string} teacher
 * @property {string} dateLabel
 * @property {string} summary
 * @property {string} demoNote
 * @property {string} [demoUrl]
 * @property {SetlistTrack[]} tracks
 */

/**
 * 嚴格白名單驗證並重建週課表資料物件，防禦原型污染、惡意 URL scheme 與超限輸入。
 * @param {unknown} raw
 * @returns {SetlistV1}
 */
export function validateSetlist(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('週課表格式無效：最外層必須是物件。');
  }
  if (hasForbiddenKey(raw)) {
    throw new Error('週課表內容包含不安全的欄位名稱，已拒絕匯入。');
  }

  let serialized;
  try {
    serialized = JSON.stringify(raw);
  } catch {
    throw new Error('週課表內容無法序列化為 JSON。');
  }
  const serializedLen = new TextEncoder().encode(serialized).byteLength;
  if (serializedLen > MAX_PAYLOAD_BYTES) {
    throw new Error('週課表資料超過 512 KiB 上限，已拒絕匯入。');
  }

  const input = /** @type {Record<string, any>} */ (raw);
  if (input.v !== SETLIST_VERSION) {
    throw new Error(`不支援的週課表版本：${String(input.v)}（目前支援 v1）。`);
  }
  if (input.kind !== SETLIST_KIND) {
    throw new Error(`不支援的資料類型：${String(input.kind)}（必須為 setlist）。`);
  }

  const title = cleanString(input.title, MAX_SETLIST_TITLE_LENGTH);
  if (!title) {
    throw new Error('請填寫週課表標題（title）。');
  }

  const teacher = cleanString(input.teacher, MAX_TEACHER_LENGTH);
  const dateLabel = cleanString(input.dateLabel, MAX_DATE_LABEL_LENGTH);
  const summary = cleanString(input.summary, MAX_SUMMARY_LENGTH);
  const demoNote = cleanString(input.demoNote, MAX_DEMO_NOTE_LENGTH);

  /** @type {string | undefined} */
  let demoUrl;
  if (input.demoUrl !== undefined && input.demoUrl !== null && input.demoUrl !== '') {
    if (typeof input.demoUrl !== 'string') {
      throw new Error('示範連結（demoUrl）必須是文字網址。');
    }
    const trimmedDemo = input.demoUrl.trim();
    if (trimmedDemo) {
      const safeUrl = parseSafeHttpsUrl(trimmedDemo);
      if (!safeUrl) {
        throw new Error('示範連結（demoUrl）只接受有效的 https:// 網址。');
      }
      demoUrl = safeUrl;
    }
  }

  if (!Array.isArray(input.tracks)) {
    throw new Error('曲目清單（tracks）必須是陣列。');
  }
  if (input.tracks.length < 1 || input.tracks.length > MAX_SETLIST_TRACKS) {
    throw new Error(`曲目數量必須介於 1 到 ${MAX_SETLIST_TRACKS} 首之間（目前 ${input.tracks.length} 首）。`);
  }

  /** @type {SetlistTrack[]} */
  const tracks = [];
  const seenIds = new Set();

  for (let i = 0; i < input.tracks.length; i++) {
    const rawTrack = input.tracks[i];
    if (!rawTrack || typeof rawTrack !== 'object' || Array.isArray(rawTrack)) {
      throw new Error(`第 ${i + 1} 首曲目格式無效。`);
    }

    const parsedVid = typeof rawTrack.vid === 'string' ? parseYouTubeId(rawTrack.vid) : null;
    if (!parsedVid) {
      throw new Error(`第 ${i + 1} 首曲目缺少有效的 11 碼 YouTube 影片 ID（vid）。`);
    }

    const trackTitle = cleanString(rawTrack.title, MAX_TRACK_TITLE_LENGTH);
    if (!trackTitle) {
      throw new Error(`第 ${i + 1} 首曲目缺少歌名標題（title）。`);
    }

    /** @type {'1-5'|'conga'|'son-clave'|'rumba-clave'|'all'} */
    let focus = DEFAULT_FOCUS;
    if (rawTrack.focus !== undefined && rawTrack.focus !== null && rawTrack.focus !== '') {
      const candidate = String(rawTrack.focus).trim();
      if (!ALLOWED_FOCUS.includes(candidate)) {
        throw new Error(`第 ${i + 1} 首曲目的練習濾鏡無效：${candidate}`);
      }
      focus = /** @type {'1-5'|'conga'|'son-clave'|'rumba-clave'|'all'} */ (candidate);
    }

    const note = cleanString(rawTrack.note, MAX_TRACK_NOTE_LENGTH);

    let trackId = cleanId(rawTrack.id, `t${i + 1}`);
    if (seenIds.has(trackId)) {
      // 先預留尾碼（例如 -2、-10）的字元長度再截斷，並用同一個候選 ID 檢查唯一性；
      // 否則 64 字元滿長重複 ID 在 while 內被 slice 掉尾碼後會永遠撞名並陷入無窮迴圈。
      const baseId = trackId;
      let suffix = 2;
      let candidate = '';
      do {
        const suffixText = `-${suffix}`;
        candidate = `${baseId.slice(0, MAX_TRACK_ID_LENGTH - suffixText.length)}${suffixText}`;
        suffix++;
      } while (seenIds.has(candidate));
      trackId = candidate;
    }
    seenIds.add(trackId);

    /** @type {SetlistTrack} */
    const track = {
      id: trackId,
      vid: parsedVid,
      title: trackTitle,
      focus,
      note,
    };

    if (rawTrack.shareToken !== undefined && rawTrack.shareToken !== null && rawTrack.shareToken !== '') {
      if (typeof rawTrack.shareToken !== 'string') {
        throw new Error(`第 ${i + 1} 首曲目的共筆 token 格式無效。`);
      }
      const token = rawTrack.shareToken.trim();
      if (token) {
        if (
          token.length > MAX_SHARE_TOKEN_LENGTH ||
          !SHARE_TOKEN_RE.test(token) ||
          token.slice(3).length % 4 === 1
        ) {
          throw new Error(`第 ${i + 1} 首曲目的共筆 token 格式無效（需要 z1. 或 j1. Base64URL）。`);
        }
        track.shareToken = token;
      }
    }

    if (rawTrack.suggestedRate !== undefined && rawTrack.suggestedRate !== null && rawTrack.suggestedRate !== '') {
      if (typeof rawTrack.suggestedRate === 'boolean') {
        throw new Error(`第 ${i + 1} 首曲目的建議速度（suggestedRate）無效。`);
      }
      const rate = Number(rawTrack.suggestedRate);
      if (!Number.isFinite(rate) || rate < MIN_SUGGESTED_RATE || rate > MAX_SUGGESTED_RATE) {
        throw new Error(`第 ${i + 1} 首曲目的建議速度必須介於 ${MIN_SUGGESTED_RATE} 到 ${MAX_SUGGESTED_RATE} 之間。`);
      }
      track.suggestedRate = Math.round(rate * 100) / 100;
    }

    tracks.push(track);
  }

  /** @type {SetlistV1} */
  const result = {
    v: SETLIST_VERSION,
    kind: SETLIST_KIND,
    title,
    teacher,
    dateLabel,
    summary,
    demoNote,
    tracks,
  };
  if (demoUrl !== undefined) {
    result.demoUrl = demoUrl;
  }
  return result;
}

/** @param {Uint8Array} bytes */
function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** @param {string} str */
function base64UrlToBytes(str) {
  if (!str || !BASE64URL_RE.test(str) || str.length % 4 === 1) {
    throw new Error('連結編碼內容不是有效的 Base64URL。');
  }
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** @param {Uint8Array} bytes */
async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

/**
 * 以串流邊解壓邊計算位元組數，遇到壓縮炸彈超過上限時立即中止。
 * @param {Uint8Array} bytes
 * @param {number} [maxBytes]
 */
async function inflateRawBounded(bytes, maxBytes = MAX_PAYLOAD_BYTES) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('解壓後的週課表資料超過安全上限，已中止匯入。');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * 將驗證過的週課表裁掉空字串選填欄位後再壓縮，替 4–6 首歌省下珍貴網址字元預算。
 * @param {SetlistV1} valid
 */
function compactForWire(valid) {
  /** @type {Record<string, unknown>} */
  const wire = {
    v: valid.v,
    kind: valid.kind,
    title: valid.title,
  };
  if (valid.teacher) wire.teacher = valid.teacher;
  if (valid.dateLabel) wire.dateLabel = valid.dateLabel;
  if (valid.summary) wire.summary = valid.summary;
  if (valid.demoNote) wire.demoNote = valid.demoNote;
  if (valid.demoUrl) wire.demoUrl = valid.demoUrl;
  wire.tracks = valid.tracks.map((track) => {
    /** @type {Record<string, unknown>} */
    const item = {
      id: track.id,
      vid: track.vid,
      title: track.title,
      focus: track.focus,
    };
    if (track.note) item.note = track.note;
    if (track.shareToken) item.shareToken = track.shareToken;
    if (track.suggestedRate !== undefined) item.suggestedRate = track.suggestedRate;
    return item;
  });
  return wire;
}

/**
 * 編碼週課表為 `#set=z1...`（不支援 CompressionStream 時自動退回 `j1.`）。
 * @param {unknown} setlist
 * @returns {Promise<{token:string, fullHash:string, charLength:number, fitsUrl:boolean, payload:SetlistV1}>}
 */
export async function encodeSetlistPayload(setlist) {
  const payload = validateSetlist(setlist);
  const jsonBytes = new TextEncoder().encode(JSON.stringify(compactForWire(payload)));

  let token;
  if (typeof CompressionStream === 'function') {
    const compressed = await deflateRaw(jsonBytes);
    token = `z1.${bytesToBase64Url(compressed)}`;
  } else {
    token = `j1.${bytesToBase64Url(jsonBytes)}`;
  }

  const fullHash = `#set=${token}`;
  return {
    token,
    fullHash,
    charLength: fullHash.length,
    fitsUrl: fullHash.length <= URL_SAFE_CHAR_LIMIT,
    payload,
  };
}

/**
 * 從完整網址、`#set=...` hash 或裸 token 解壓並嚴格驗證週課表。
 * @param {string} hashOrUrl
 * @returns {Promise<SetlistV1>}
 */
export async function decodeSetlistPayload(hashOrUrl) {
  if (typeof hashOrUrl !== 'string' || !hashOrUrl.trim()) {
    throw new Error('請提供包含 #set= 的週課表連結或 token。');
  }

  let token = hashOrUrl.trim();
  const hashIdx = token.indexOf('#');
  if (hashIdx >= 0) token = token.slice(hashIdx + 1);
  if (token.startsWith('set=')) token = token.slice(4);
  else if (token.includes('&set=')) {
    const params = new URLSearchParams(token);
    token = params.get('set') || '';
  }

  let jsonText;
  if (token.startsWith('z1.')) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('目前瀏覽器不支援 deflate-raw 解壓，請改用 JSON 檔案匯入。');
    }
    const compressedBytes = base64UrlToBytes(token.slice(3));
    let rawBytes;
    try {
      rawBytes = await inflateRawBounded(compressedBytes);
    } catch (err) {
      if (err instanceof Error && err.message.includes('安全上限')) {
        throw err;
      }
      throw new Error('週課表壓縮資料損毀，無法解壓縮。');
    }
    jsonText = new TextDecoder().decode(rawBytes);
  } else if (token.startsWith('j1.')) {
    const rawBytes = base64UrlToBytes(token.slice(3));
    if (rawBytes.byteLength > MAX_PAYLOAD_BYTES) {
      throw new Error('週課表資料超過安全上限，已拒絕匯入。');
    }
    jsonText = new TextDecoder().decode(rawBytes);
  } else {
    throw new Error('無法辨識的週課表連結格式（需要 z1. 或 j1. 開頭）。');
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('週課表連結內容損毀，無法解析 JSON。');
  }
  return validateSetlist(parsed);
}
