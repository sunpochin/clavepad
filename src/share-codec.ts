/* 檔案用途：共筆文件白名單驗證、deflate-raw 網址壓縮分享編解碼與非破壞性圖層合併。所在層：純邏輯模組（零外部依賴）。主要關聯：beat-engine.ts、storage.js、app.js。 */

import {
  clampBpm,
  normalizeAnchors,
  DEFAULT_FALLBACK_BPM,
  type BeatAnchor,
  type ClaveType,
} from './beat-engine.js';

export const ALLOWED_TAGS = ['conga', 'clave', 'move', 'break', 'tip'] as const;
export type NoteTag = (typeof ALLOWED_TAGS)[number];
export type LayerRole = 'teacher' | 'student';

export interface BeatMapLoop {
  aMs: number | null;
  bMs: number | null;
}

export interface BeatNote {
  id: string;
  startMs: number;
  endMs?: number;
  tag: NoteTag;
  text: string;
  updatedAt?: string;
}

export interface NoteLayer {
  id: string;
  role: LayerRole;
  author: string;
  notes: BeatNote[];
}

export interface BeatMapDocument {
  v: 1;
  vid: string;
  title: string;
  claveType: ClaveType;
  fallbackBpm: number;
  loop: BeatMapLoop;
  anchors: BeatAnchor[];
  layers: NoteLayer[];
}

export interface ShareEncodeOptions {
  includeBeatMap?: boolean;
  includeTeacher?: boolean;
  includeStudentIds?: string[] | boolean;
}

export interface ShareEncodeResult {
  token: string;
  fullHash: string;
  charLength: number;
  fitsUrl: boolean;
  payload: BeatMapDocument;
}

export interface MergeDocumentsOptions {
  importBeatMap?: boolean;
  importTeacher?: boolean;
  importPeerLayers?: boolean;
  localStudentLayerId?: string;
}

export interface MergeDocumentsSummary {
  addedNotes: number;
  addedLayers: number;
  updatedBeatMap: boolean;
}

export interface MergeDocumentsResult {
  document: BeatMapDocument;
  summary: MergeDocumentsSummary;
}

export const MAX_PAYLOAD_BYTES = 512 * 1024;
export const MAX_ANCHORS = 200;
export const MAX_LAYERS = 20;
export const MAX_NOTES_PER_LAYER = 500;
export const MAX_TEXT_LENGTH = 1000;
export const MAX_TITLE_LENGTH = 200;
export const MAX_AUTHOR_LENGTH = 60;
export const MAX_ID_LENGTH = 64;
export const URL_SAFE_CHAR_LIMIT = 3500;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNoteTag(value: string): value is NoteTag {
  return ALLOWED_TAGS.some((tag) => tag === value);
}

/** 檢查原始物件樹是否包含原型鏈污染危險鍵 */
function hasForbiddenKey(value: unknown, seen: Set<unknown> = new Set()): boolean {
  if (!value || typeof value !== 'object') return false;
  if (seen.has(value)) return true;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenKey(item, seen));
  }
  const obj = Object(value);
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKey(obj[key], seen)) return true;
  }
  return false;
}

function cleanString(value: unknown, maxLen: number, fallback: string = ''): string {
  if (typeof value !== 'string') return fallback;
  return value.replace(/\r\n/g, '\n').trim().slice(0, maxLen);
}

function cleanId(value: unknown, fallbackPrefix: string = 'id'): string {
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, MAX_ID_LENGTH);
    if (cleaned.length > 0) return cleaned;
  }
  return `${fallbackPrefix}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 嚴格白名單驗證並重建共筆文件，阻擋非法結構、原型污染與超大輸入。
 */
export function validateDocument(raw: unknown): BeatMapDocument {
  if (!isRecord(raw)) {
    throw new Error('共筆格式無效：最外層必須是物件。');
  }
  if (hasForbiddenKey(raw)) {
    throw new Error('共筆內容包含不安全的欄位名稱，已拒絕匯入。');
  }

  const serializedLen = new TextEncoder().encode(JSON.stringify(raw)).byteLength;
  if (serializedLen > MAX_PAYLOAD_BYTES) {
    throw new Error('共筆檔案超過 512 KiB 上限，已拒絕匯入。');
  }

  if (raw.v !== 1) {
    throw new Error(`不支援的共筆版本：${String(raw.v)}（目前支援 v1）。`);
  }

  const vid = cleanString(raw.vid, 128);
  if (!vid || !/^[A-Za-z0-9_.:-]{2,128}$/.test(vid)) {
    throw new Error('共筆缺少有效的影片識別碼（vid）。');
  }

  const title = cleanString(raw.title, MAX_TITLE_LENGTH, '未命名 Salsa 歌曲');
  const claveType: ClaveType = raw.claveType === 'rumba' ? 'rumba' : 'son';
  const fallbackBpm = clampBpm(raw.fallbackBpm ?? DEFAULT_FALLBACK_BPM);

  // 驗證 A-B 循環區間（選填，但若同時存在必須 bMs > aMs）
  let loop: BeatMapLoop = { aMs: null, bMs: null };
  if (isRecord(raw.loop)) {
    const a = raw.loop.aMs == null ? null : Number(raw.loop.aMs);
    const b = raw.loop.bMs == null ? null : Number(raw.loop.bMs);
    if (a !== null && (!Number.isFinite(a) || a < 0)) throw new Error('循環起點 A 無效。');
    if (b !== null && (!Number.isFinite(b) || b < 0)) throw new Error('循環終點 B 無效。');
    if (a !== null && b !== null && b <= a) throw new Error('循環終點 B 必須大於起點 A。');
    loop = {
      aMs: a === null ? null : Math.round(a),
      bMs: b === null ? null : Math.round(b),
    };
  }

  if (Array.isArray(raw.anchors) && raw.anchors.length > MAX_ANCHORS) {
    throw new Error(`節拍錨點超過上限（${MAX_ANCHORS} 個）。`);
  }
  const anchors = normalizeAnchors(raw.anchors || []);

  if (raw.layers !== undefined && !Array.isArray(raw.layers)) {
    throw new Error('圖層欄位（layers）格式無效。');
  }
  const rawLayers = raw.layers || [];
  if (rawLayers.length > MAX_LAYERS) {
    throw new Error(`共筆圖層超過上限（${MAX_LAYERS} 層）。`);
  }

  const layers: NoteLayer[] = [];
  const seenLayerIds = new Set<string>();
  for (const rawLayer of rawLayers) {
    if (!isRecord(rawLayer)) continue;
    const role: LayerRole = rawLayer.role === 'teacher' ? 'teacher' : 'student';
    const id = cleanId(rawLayer.id, role);
    if (seenLayerIds.has(id)) continue;
    seenLayerIds.add(id);

    const author = cleanString(rawLayer.author, MAX_AUTHOR_LENGTH, role === 'teacher' ? '老師' : '同學');
    const rawNotes = Array.isArray(rawLayer.notes) ? rawLayer.notes : [];
    if (rawNotes.length > MAX_NOTES_PER_LAYER) {
      throw new Error(`圖層「${author}」的筆記超過上限（${MAX_NOTES_PER_LAYER} 則）。`);
    }

    const notes: BeatNote[] = [];
    const seenNoteIds = new Set<string>();
    for (const rawNote of rawNotes) {
      if (!isRecord(rawNote)) continue;
      const startMs = Number(rawNote.startMs);
      if (!Number.isFinite(startMs) || startMs < 0) {
        throw new Error('筆記的開始時間（startMs）無效。');
      }
      let endMs: number | undefined;
      if (rawNote.endMs !== undefined && rawNote.endMs !== null && rawNote.endMs !== '') {
        const parsedEnd = Number(rawNote.endMs);
        if (!Number.isFinite(parsedEnd) || parsedEnd <= startMs) {
          throw new Error('筆記的結束時間（endMs）必須大於開始時間。');
        }
        endMs = Math.round(parsedEnd);
      }

      const tag = String(rawNote.tag || '').trim();
      if (!isNoteTag(tag)) {
        throw new Error(`不允許的筆記標籤：${tag}`);
      }

      const text = cleanString(rawNote.text, MAX_TEXT_LENGTH);
      if (!text) {
        throw new Error('筆記內容不可為空白。');
      }

      const noteId = cleanId(rawNote.id, 'note');
      if (seenNoteIds.has(noteId)) continue;
      seenNoteIds.add(noteId);

      const note: BeatNote = {
        id: noteId,
        startMs: Math.round(startMs),
        tag,
        text,
      };
      if (endMs !== undefined) note.endMs = endMs;
      if (typeof rawNote.updatedAt === 'string' && rawNote.updatedAt.length <= 40) {
        note.updatedAt = rawNote.updatedAt;
      }
      notes.push(note);
    }

    notes.sort((a, b) => a.startMs - b.startMs);
    layers.push({ id, role, author, notes });
  }

  return { v: 1, vid, title, claveType, fallbackBpm, loop, anchors, layers };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str: string): Uint8Array<ArrayBuffer> {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** 透過瀏覽器原生 CompressionStream('deflate-raw') 壓縮位元組 */
async function deflateRaw(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

/** 透過瀏覽器原生 DecompressionStream('deflate-raw') 解壓位元組，並防止解壓炸彈超過上限 */
async function inflateRawBounded(
  bytes: Uint8Array<ArrayBuffer>,
  maxBytes: number = MAX_PAYLOAD_BYTES,
): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('解壓後的共筆資料超過安全上限，已中止匯入。');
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
 * 篩選要打包分享的圖層後壓縮成網址安全 token（優先使用 z1. deflate-raw）。
 */
export async function encodeSharePayload(
  doc: unknown,
  options: ShareEncodeOptions = {},
): Promise<ShareEncodeResult> {
  const valid = validateDocument(doc);
  const includeBeatMap = options.includeBeatMap !== false;
  const includeTeacher = options.includeTeacher !== false;
  const includeStudent = options.includeStudentIds ?? true;

  const selectedLayers = valid.layers.filter((layer) => {
    if (layer.role === 'teacher') return includeTeacher;
    if (includeStudent === true) return true;
    if (Array.isArray(includeStudent)) return includeStudent.includes(layer.id);
    return false;
  });

  const payload: BeatMapDocument = {
    v: 1,
    vid: valid.vid,
    title: valid.title,
    claveType: valid.claveType,
    fallbackBpm: valid.fallbackBpm,
    loop: includeBeatMap ? valid.loop : { aMs: null, bMs: null },
    anchors: includeBeatMap ? valid.anchors : [],
    layers: selectedLayers,
  };

  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const jsonBytes = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  jsonBytes.set(encoded);
  let token: string;
  if (typeof CompressionStream === 'function') {
    const compressed = await deflateRaw(jsonBytes);
    token = `z1.${bytesToBase64Url(compressed)}`;
  } else {
    token = `j1.${bytesToBase64Url(jsonBytes)}`;
  }

  const fullHash = `#m=${token}`;
  return {
    token,
    fullHash,
    charLength: fullHash.length,
    fitsUrl: fullHash.length <= URL_SAFE_CHAR_LIMIT,
    payload,
  };
}

/**
 * 從完整網址、#m=... hash 或裸 token 解壓並嚴格驗證共筆文件。
 */
export async function decodeSharePayload(hashOrUrl: string): Promise<BeatMapDocument> {
  if (typeof hashOrUrl !== 'string' || !hashOrUrl.trim()) {
    throw new Error('請貼上包含 #m= 的分享連結或 token。');
  }

  let token = hashOrUrl.trim();
  const hashIdx = token.indexOf('#');
  if (hashIdx >= 0) token = token.slice(hashIdx + 1);
  if (token.startsWith('m=')) token = token.slice(2);
  else if (token.includes('&m=')) {
    const params = new URLSearchParams(token);
    token = params.get('m') || '';
  }

  let jsonText: string;
  if (token.startsWith('z1.')) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('目前瀏覽器不支援 deflate-raw 解壓，請改用 JSON 檔案匯入。');
    }
    const compressedBytes = base64UrlToBytes(token.slice(3));
    const rawBytes = await inflateRawBounded(compressedBytes);
    jsonText = new TextDecoder().decode(rawBytes);
  } else if (token.startsWith('j1.')) {
    const rawBytes = base64UrlToBytes(token.slice(3));
    if (rawBytes.byteLength > MAX_PAYLOAD_BYTES) {
      throw new Error('共筆資料超過安全上限。');
    }
    jsonText = new TextDecoder().decode(rawBytes);
  } else {
    throw new Error('無法辨識的分享連結格式（需要 z1. 或 j1. 開頭）。');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('分享連結內容損毀，無法解析 JSON。');
  }
  return validateDocument(parsed);
}

/**
 * 非破壞性分層合併：
 * - 絕不刪除或覆蓋本地學生自己的筆記（若傳入圖層 ID 撞到 student-local，會自動改名成獨立同學層）。
 * - 依 note.id 去重，重複匯入同一份連結完全冪等。
 */
export function mergeDocuments(
  existingDoc: unknown,
  incomingDoc: unknown,
  opts: MergeDocumentsOptions = {},
): MergeDocumentsResult {
  const base = validateDocument(existingDoc);
  const inc = validateDocument(incomingDoc);
  const importBeatMap = opts.importBeatMap !== false;
  const importTeacher = opts.importTeacher !== false;
  const importPeerLayers = opts.importPeerLayers !== false;
  const localStudentId = opts.localStudentLayerId || 'student-local';

  // 深拷貝避免直接改動呼叫端的狀態物件
  const result: BeatMapDocument = {
    ...base,
    loop: { ...base.loop },
    anchors: base.anchors.map((a) => ({ ...a })),
    layers: base.layers.map((l) => ({
      ...l,
      notes: l.notes.map((n) => ({ ...n })),
    })),
  };
  let addedNotes = 0;
  let addedLayers = 0;
  let updatedBeatMap = false;

  if (importBeatMap && inc.anchors.length > 0) {
    result.anchors = inc.anchors;
    result.claveType = inc.claveType;
    result.fallbackBpm = inc.fallbackBpm;
    if (inc.loop.aMs !== null || inc.loop.bMs !== null) {
      result.loop = inc.loop;
    }
    updatedBeatMap = true;
  }

  for (const incLayer of inc.layers) {
    if (incLayer.role === 'teacher' && !importTeacher) continue;
    if (incLayer.role === 'student' && !importPeerLayers) continue;

    // 學生分享回來的圖層若剛好也叫 student-local，必須換成獨立 ID，避免覆蓋本機使用者自己的筆記
    let targetId = incLayer.id;
    let targetAuthor = incLayer.author;
    if (incLayer.role === 'student' && targetId === localStudentId) {
      targetId = `peer-${incLayer.author.replace(/[^A-Za-z0-9]/g, '').toLowerCase() || 'friend'}-${Math.abs(hashString(incLayer.author)) % 997}`;
      if (!targetAuthor.includes('同學') && targetAuthor === '我') {
        targetAuthor = '同學';
      }
    }

    let existingLayer = result.layers.find((l) => l.id === targetId);
    if (!existingLayer) {
      existingLayer = {
        id: targetId,
        role: incLayer.role,
        author: targetAuthor,
        notes: [],
      };
      result.layers.push(existingLayer);
      addedLayers++;
    }

    const existingIds = new Set(existingLayer.notes.map((n) => n.id));
    for (const note of incLayer.notes) {
      if (existingIds.has(note.id)) continue;
      existingLayer.notes.push({ ...note });
      existingIds.add(note.id);
      addedNotes++;
    }
    existingLayer.notes.sort((a, b) => a.startMs - b.startMs);
  }

  return {
    document: validateDocument(result),
    summary: { addedNotes, addedLayers, updatedBeatMap },
  };
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h;
}
