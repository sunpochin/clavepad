/* 檔案用途：多組獨立循環區間書籤的純邏輯驗證、CRUD、防原型污染 JSON 匯出匯入、可注入 localStorage 存取與數字鍵 1–9 衝突裁決。所在層：純邏輯與儲存輔助模組。主要關聯：beat-engine.js、app.js、tests/loop-sections.test.ts。 */

import { formatTimeMs } from './beat-engine.js';

export const LOOP_SECTIONS_STORAGE_PREFIX = 'clavepad-loop-sections-v1:';
export const MAX_LOOP_SECTIONS = 30;
export const MAX_SECTION_NAME_LENGTH = 60;
export const MAX_SECTION_ID_LENGTH = 64;
export const MAX_SECTIONS_JSON_BYTES = 256 * 1024;
export const ALLOWED_CLAVE_HINTS = /** @type {const} */ (['', '3-2', '2-3', 'none']);

const MIN_RATE = 0.25;
const MAX_RATE = 2.0;
const EXPORT_SCHEMA_TYPE = 'clavepad-loop-sections';
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * @typedef {'' | '3-2' | '2-3' | 'none'} ClaveHint
 * @typedef {{
 *   id: string,
 *   name: string,
 *   aMs: number,
 *   bMs: number,
 *   rate: number,
 *   claveHint: ClaveHint,
 *   createdAt?: string,
 * }} LoopSection
 */

/**
 * 檢查物件樹是否包含原型鏈污染危險鍵或循環參照。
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
 * 清理單行區間名稱並截斷至長度上限，避免換行破壞書籤列版面。
 * @param {unknown} value
 * @returns {string}
 */
function cleanSectionName(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_SECTION_NAME_LENGTH);
}

/**
 * 清理或產生安全的識別碼（僅保留英數與常見分隔字元）。
 * @param {unknown} value
 * @returns {string}
 */
function cleanSectionId(value) {
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, MAX_SECTION_ID_LENGTH);
    if (cleaned.length > 0) return cleaned;
  }
  return `sec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 夾緊播放倍率至 [0.25, 2.0] 並四捨五入至小數第 2 位，消除浮點誤差。
 * @param {unknown} value
 * @returns {number}
 */
function clampSectionRate(value) {
  if (value === undefined || value === null || value === '') return 1;
  const num = Number(value);
  if (!Number.isFinite(num)) return 1;
  const clamped = Math.min(MAX_RATE, Math.max(MIN_RATE, num));
  return Math.round(clamped * 100) / 100;
}

/**
 * 嚴格驗證單筆循環區間物件並重建為乾淨的白名單結構。
 * @param {unknown} raw
 * @returns {LoopSection}
 */
export function validateLoopSection(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('循環區間格式無效：必須是物件。');
  }
  if (hasForbiddenKey(raw)) {
    throw new Error('循環區間包含不安全的欄位名稱，已拒絕載入。');
  }

  const input = /** @type {Record<string, unknown>} */ (raw);
  if (input.aMs === undefined || input.aMs === null || input.aMs === '') {
    throw new Error('循環區間起點（aMs）無效。');
  }
  if (input.bMs === undefined || input.bMs === null || input.bMs === '') {
    throw new Error('循環區間終點（bMs）無效。');
  }

  const rawA = Number(input.aMs);
  const rawB = Number(input.bMs);
  if (!Number.isFinite(rawA) || rawA < 0) {
    throw new Error('循環區間起點（aMs）必須為大於或等於 0 的數字。');
  }
  if (!Number.isFinite(rawB) || rawB <= rawA) {
    throw new Error('循環區間終點（bMs）必須大於起點（aMs）。');
  }

  const aMs = Math.round(rawA);
  const bMs = Math.round(rawB);
  // 四捨五入後若相等（例如 1000.1 與 1000.4），視同無效零長度區間
  if (bMs <= aMs) {
    throw new Error('循環區間終點（bMs）必須大於起點（aMs）。');
  }

  const claveRaw = input.claveHint === undefined || input.claveHint === null ? '' : input.claveHint;
  if (typeof claveRaw !== 'string' || !ALLOWED_CLAVE_HINTS.includes(/** @type {ClaveHint} */ (claveRaw))) {
    throw new Error(`無效的 Clave 方向提示：${String(claveRaw)}`);
  }

  const cleanedName = cleanSectionName(input.name);
  const name = cleanedName || `區間 (${formatTimeMs(aMs)}–${formatTimeMs(bMs)})`;
  const rate = clampSectionRate(input.rate);
  const id = cleanSectionId(input.id);

  /** @type {LoopSection} */
  const section = {
    id,
    name,
    aMs,
    bMs,
    rate,
    claveHint: /** @type {ClaveHint} */ (claveRaw),
  };
  if (typeof input.createdAt === 'string' && input.createdAt.length <= 40) {
    section.createdAt = input.createdAt;
  }
  return section;
}

/**
 * 嚴格驗證循環區間陣列（防原型污染、上限檢查與依 id 去重）。
 * @param {unknown} raw
 * @returns {LoopSection[]}
 */
export function validateLoopSectionsList(raw) {
  if (!Array.isArray(raw)) {
    throw new Error('循環區間清單格式無效：必須是陣列。');
  }
  if (hasForbiddenKey(raw)) {
    throw new Error('循環區間清單包含不安全的欄位名稱，已拒絕載入。');
  }
  if (raw.length > MAX_LOOP_SECTIONS) {
    throw new Error(`循環區間超過上限（${MAX_LOOP_SECTIONS} 段）。`);
  }

  /** @type {LoopSection[]} */
  const result = [];
  const seenIds = new Set();
  for (const item of raw) {
    const clean = validateLoopSection(item);
    if (seenIds.has(clean.id)) continue;
    seenIds.add(clean.id);
    result.push(clean);
  }
  return result;
}

/**
 * 建立一筆新的循環區間書籤；若未填名稱則自動填入「區間 #N (m:ss.d–m:ss.d)」。
 * @param {{ name?: string, aMs: number, bMs: number, rate?: number, claveHint?: string }} input
 * @param {number} [existingCount]
 * @returns {LoopSection}
 */
export function createLoopSection(input, existingCount = 0) {
  if (!input || typeof input !== 'object') {
    throw new Error('建立循環區間需要提供有效的區間參數。');
  }
  const validatedBounds = validateLoopSection({
    id: cleanSectionId(''),
    name: 'temp',
    aMs: input.aMs,
    bMs: input.bMs,
    rate: input.rate ?? 1,
    claveHint: input.claveHint ?? '',
  });
  const seq = Number.isFinite(existingCount) && existingCount >= 0 ? Math.floor(existingCount) + 1 : 1;
  const cleanedName = cleanSectionName(input.name);
  const autoName = `區間 #${seq} (${formatTimeMs(validatedBounds.aMs)}–${formatTimeMs(validatedBounds.bMs)})`;

  return {
    ...validatedBounds,
    name: cleanedName || autoName,
    createdAt: new Date().toISOString(),
  };
}

/**
 * 以不可變方式重新命名指定區間；若新名稱清空後為空白則保留原名稱。
 * @param {LoopSection[]} list
 * @param {string} id
 * @param {string} nextName
 * @returns {LoopSection[]}
 */
export function renameLoopSection(list, id, nextName) {
  if (!Array.isArray(list)) return [];
  const cleaned = cleanSectionName(nextName);
  if (!cleaned) return list.map((item) => ({ ...item }));
  return list.map((item) => (item.id === id ? { ...item, name: cleaned } : { ...item }));
}

/**
 * 以不可變方式移除指定 id 的循環區間。
 * @param {LoopSection[]} list
 * @param {string} id
 * @returns {LoopSection[]}
 */
export function removeLoopSection(list, id) {
  if (!Array.isArray(list)) return [];
  return list.filter((item) => item.id !== id).map((item) => ({ ...item }));
}

/**
 * 以不可變方式上下移動指定區間（delta = -1 往上、+1 往下）。
 * @param {LoopSection[]} list
 * @param {string} id
 * @param {number} delta
 * @returns {LoopSection[]}
 */
export function moveLoopSection(list, id, delta) {
  if (!Array.isArray(list)) return [];
  const next = list.map((item) => ({ ...item }));
  if (!Number.isFinite(delta) || delta === 0) return next;
  const idx = next.findIndex((item) => item.id === id);
  if (idx < 0) return next;
  const step = Math.trunc(delta);
  const target = idx + step;
  if (target < 0 || target >= next.length || target === idx) return next;
  const [moved] = next.splice(idx, 1);
  next.splice(target, 0, moved);
  return next;
}

/**
 * 非破壞性合併現有與匯入的循環區間：保留本地既有順序與內容，依 id 去重，並遵守數量上限。
 * @param {LoopSection[]} existing
 * @param {LoopSection[]} incoming
 * @returns {{ sections: LoopSection[], added: number, skippedDuplicates: number, skippedLimit: number }}
 */
export function mergeLoopSections(existing, incoming) {
  const safeExisting = Array.isArray(existing) ? validateLoopSectionsList(existing) : [];
  if (hasForbiddenKey(incoming)) {
    throw new Error('匯入的循環區間包含不安全的欄位名稱，已拒絕合併。');
  }
  const safeIncoming = Array.isArray(incoming) ? incoming : [];

  const merged = safeExisting.map((item) => ({ ...item }));
  const seenIds = new Set(merged.map((item) => item.id));
  let added = 0;
  let skippedDuplicates = 0;
  let skippedLimit = 0;

  for (const rawItem of safeIncoming) {
    const item = validateLoopSection(rawItem);
    if (seenIds.has(item.id)) {
      skippedDuplicates += 1;
      continue;
    }
    if (merged.length >= MAX_LOOP_SECTIONS) {
      skippedLimit += 1;
      continue;
    }
    merged.push(item);
    seenIds.add(item.id);
    added += 1;
  }

  return { sections: merged, added, skippedDuplicates, skippedLimit };
}

/**
 * 從指定儲存物件讀取某首曲目的循環區間；若儲存不可用或資料損毀則安全退回空陣列。
 * @param {string} videoKey
 * @param {Pick<Storage, 'getItem'> | null | undefined} [storage]
 * @returns {LoopSection[]}
 */
export function loadLoopSections(videoKey, storage) {
  if (!videoKey || typeof videoKey !== 'string') return [];
  try {
    // 不可將 globalThis.localStorage 寫在預設參數中，否則隱私設定阻擋存取時會在進入 try 前直接拋出 SecurityError
    if (storage === null) return [];
    const store = storage ?? globalThis.localStorage;
    if (!store || typeof store.getItem !== 'function') return [];
    const raw = store.getItem(LOOP_SECTIONS_STORAGE_PREFIX + videoKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return validateLoopSectionsList(parsed);
  } catch {
    return [];
  }
}

/**
 * 將某首曲目的循環區間寫入指定儲存物件；失敗時不拋例外並回傳 false。
 * @param {string} videoKey
 * @param {LoopSection[]} sections
 * @param {Pick<Storage, 'setItem'> | null | undefined} [storage]
 * @returns {boolean}
 */
export function saveLoopSections(videoKey, sections, storage) {
  if (!videoKey || typeof videoKey !== 'string') return false;
  try {
    // 同 loadLoopSections：延後至 try 內讀取 globalThis.localStorage，避免預設參數在 SecurityError 時逃出例外處理
    if (storage === null) return false;
    const store = storage ?? globalThis.localStorage;
    if (!store || typeof store.setItem !== 'function') return false;
    const clean = validateLoopSectionsList(sections);
    store.setItem(LOOP_SECTIONS_STORAGE_PREFIX + videoKey, JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

/**
 * 將循環區間書籤序列化為獨立 JSON 文字（不改動 share-codec.js v1 主格式）。
 * @param {string} videoKey
 * @param {string} title
 * @param {LoopSection[]} sections
 * @returns {string}
 */
export function exportLoopSectionsJson(videoKey, title, sections) {
  const cleanSections = validateLoopSectionsList(sections);
  const payload = {
    type: EXPORT_SCHEMA_TYPE,
    v: 1,
    videoKey: typeof videoKey === 'string' ? videoKey.trim().slice(0, 140) : '',
    title: typeof title === 'string' ? title.replace(/[\r\n]+/g, ' ').trim().slice(0, 200) : '',
    exportedAt: new Date().toISOString(),
    sections: cleanSections,
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * 解析並嚴格驗證匯入的循環區間 JSON（檢查大小上限、原型污染、版本與欄位白名單）。
 * @param {string} jsonText
 * @returns {{ v: 1, videoKey: string, title: string, sections: LoopSection[] }}
 */
export function importLoopSectionsJson(jsonText) {
  if (typeof jsonText !== 'string' || !jsonText.trim()) {
    throw new Error('匯入的循環區間檔案內容為空。');
  }
  const byteLen = new TextEncoder().encode(jsonText).byteLength;
  if (byteLen > MAX_SECTIONS_JSON_BYTES) {
    throw new Error('循環區間檔案超過 256 KiB 上限，已拒絕匯入。');
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('循環區間檔案不是有效的 JSON 格式。');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('循環區間檔案最外層必須是物件。');
  }
  if (hasForbiddenKey(parsed)) {
    throw new Error('循環區間檔案包含不安全的欄位名稱，已拒絕匯入。');
  }
  if (parsed.type !== EXPORT_SCHEMA_TYPE) {
    throw new Error('檔案類型不符：請選擇 ClavePad 匯出的循環區間 .json 檔。');
  }
  if (parsed.v !== 1) {
    throw new Error(`不支援的循環區間格式版本：${String(parsed.v)}（目前支援 v1）。`);
  }

  const sections = validateLoopSectionsList(parsed.sections);
  const videoKey = typeof parsed.videoKey === 'string' ? parsed.videoKey.trim().slice(0, 140) : '';
  const title = typeof parsed.title === 'string' ? parsed.title.replace(/[\r\n]+/g, ' ').trim().slice(0, 200) : '';
  return { v: 1, videoKey, title, sections };
}

/**
 * 裁決數字鍵 1–9 的快捷鍵行為：
 * - 為保留老師邊打拍邊標 4 拍過門翻邊的手感，打拍區展開或區間少於 4 段時，按「4」優先執行 tap-bridge。
 * - 其餘 1–9 若有對應區間則切換至該索引（0-based）。
 * @param {{ key: string, tapperOpen?: boolean, sectionsCount?: number }} ctx
 * @returns {{ action: 'tap-bridge' } | { action: 'select-section', index: number } | { action: 'none' }}
 */
export function resolveNumberHotkeyAction({ key, tapperOpen = false, sectionsCount = 0 }) {
  if (typeof key !== 'string' || !/^[1-9]$/.test(key)) {
    return { action: 'none' };
  }
  const safeCount = Number.isFinite(sectionsCount) && sectionsCount > 0 ? Math.floor(sectionsCount) : 0;
  if (key === '4' && (tapperOpen || safeCount < 4)) {
    return { action: 'tap-bridge' };
  }
  const index = Number(key) - 1;
  if (index < safeCount) {
    return { action: 'select-section', index };
  }
  return { action: 'none' };
}
