/* 檔案用途：驗證 catalog/ 內所有 CC0 靜態節拍底圖 JSON、檔名安全性、敏感模式與 index.json 同步一致性。所在層：CI／本地檢查腳本。主要關聯：catalog/*、src/share-codec.js、src/beat-engine.js、package.json。 */

import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseYouTubeId } from '../src/beat-engine.js';
import { MAX_PAYLOAD_BYTES, validateDocument } from '../src/share-codec.js';

const DEFAULT_CATALOG_DIR = path.resolve(import.meta.dir, '..', 'catalog');
const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)?$/;
const FORBIDDEN_FILE_EXT_RE = /\.(mp3|m4a|wav|ogg|flac|aac|mp4|mov|webm|mkv)$/i;

/** 阻擋明顯的敏感資訊、憑證前綴與危險腳本片段（不掃描一般音樂標題） */
const SUSPICIOUS_TEXT_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: 'email address', regex: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { name: 'script tag', regex: /<script\b/i },
  { name: 'javascript URL', regex: /\bjavascript:/i },
  { name: 'private key header', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'API/token prefix', regex: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9]{20,})\b/ },
];

/** 阻擋不該進入 CC0 節拍庫的原始鍵名（例如歌詞與音檔欄位） */
const FORBIDDEN_RAW_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'lyrics',
  'audio',
  'audioUrl',
  'mp3',
  'email',
  'phone',
]);

const EXPECTED_INDEX_KEYS = new Set([
  'vid',
  'title',
  'artist',
  'claveType',
  'anchorCount',
  'updatedAt',
  'license',
]);

interface CatalogValidationResult {
  ok: boolean;
  entryCount: number;
  errors: string[];
}

interface CatalogIndexEntry {
  vid: string;
  title: string;
  artist: string;
  claveType: 'son' | 'rumba';
  anchorCount: number;
  updatedAt: string;
  license: string;
}

function findForbiddenKey(value: unknown, trail = '$', seen = new Set<object>()): string | null {
  if (!value || typeof value !== 'object') return null;
  if (seen.has(value)) return `${trail} (circular)`;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findForbiddenKey(value[i], `${trail}[${i}]`, seen);
      if (hit) return hit;
    }
    return null;
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_RAW_KEYS.has(key)) return `${trail}.${key}`;
    const hit = findForbiddenKey((value as Record<string, unknown>)[key], `${trail}.${key}`, seen);
    if (hit) return hit;
  }
  return null;
}

function findSuspiciousText(rawText: string): string | null {
  for (const rule of SUSPICIOUS_TEXT_PATTERNS) {
    if (rule.regex.test(rawText)) return rule.name;
  }
  return null;
}

function compareVid(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function validateCatalogDirectory(catalogDir = DEFAULT_CATALOG_DIR): Promise<CatalogValidationResult> {
  const errors: string[] = [];

  let entries;
  try {
    entries = await readdir(catalogDir, { withFileTypes: true });
  } catch (err) {
    return {
      ok: false,
      entryCount: 0,
      errors: [`無法讀取目錄 ${catalogDir}：${err instanceof Error ? err.message : String(err)}`],
    };
  }

  const docsByVid = new Map<string, ReturnType<typeof validateDocument>>();
  let hasIndex = false;

  for (const entry of entries) {
    if (entry.isDirectory()) {
      errors.push(`不允許在 catalog/ 內建立子目錄：${entry.name}`);
      continue;
    }
    if (!entry.isFile()) {
      // 拒絕符號連結等非一般檔案，避免驗證器誤放行指向外部路徑的檔案
      errors.push(`不允許在 catalog/ 放置非一般檔案（例如符號連結）：${entry.name}`);
      continue;
    }

    if (FORBIDDEN_FILE_EXT_RE.test(entry.name)) {
      errors.push(`禁止在 catalog/ 存放影音檔：${entry.name}`);
      continue;
    }
    if (entry.name === 'index.json') {
      hasIndex = true;
      continue;
    }
    if (!entry.name.endsWith('.json')) {
      if (entry.name !== 'README.md') {
        errors.push(`catalog/ 發現未預期檔案：${entry.name}（僅允許 README.md、index.json 與 <ytId>.json）`);
      }
      continue;
    }

    const filePath = path.join(catalogDir, entry.name);
    const stem = entry.name.slice(0, -'.json'.length);
    if (!YT_ID_RE.test(stem) || parseYouTubeId(stem) !== stem) {
      errors.push(`檔名無效（須為 11 碼 YouTube ID）：${entry.name}`);
      continue;
    }

    const info = await stat(filePath);
    if (info.size > MAX_PAYLOAD_BYTES) {
      errors.push(`檔案超過 512 KiB 上限（${info.size} bytes）：${entry.name}`);
      continue;
    }

    const rawText = await readFile(filePath, 'utf8');
    const suspicious = findSuspiciousText(rawText);
    if (suspicious) {
      errors.push(`${entry.name} 包含可疑內容模式：${suspicious}`);
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      errors.push(`JSON 語法無效：${entry.name}`);
      continue;
    }

    // 還原 JSON 跳脫字元後再掃一次，避免以 \u003cscript\u003e 之類的編碼繞過文字掃描
    const decodedSuspicious = findSuspiciousText(JSON.stringify(parsed));
    if (decodedSuspicious) {
      errors.push(`${entry.name} 包含可疑內容模式（解碼後）：${decodedSuspicious}`);
      continue;
    }

    const forbiddenKey = findForbiddenKey(parsed);
    if (forbiddenKey) {
      errors.push(`${entry.name} 包含禁止欄位：${forbiddenKey}`);
      continue;
    }

    try {
      const doc = validateDocument(parsed);
      if (doc.vid !== stem || parseYouTubeId(doc.vid) !== stem) {
        errors.push(`檔名與 doc.vid 不一致：${entry.name} vs doc.vid="${doc.vid}"`);
        continue;
      }
      docsByVid.set(stem, doc);
    } catch (err) {
      errors.push(`${entry.name} schema 驗證失敗：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (!hasIndex) {
    errors.push('缺少必要的 catalog/index.json。');
    return { ok: false, entryCount: docsByVid.size, errors };
  }

  const indexPath = path.join(catalogDir, 'index.json');
  const indexInfo = await stat(indexPath);
  if (indexInfo.size > MAX_PAYLOAD_BYTES) {
    errors.push(`index.json 超過 512 KiB 上限（${indexInfo.size} bytes）。`);
    return { ok: false, entryCount: docsByVid.size, errors };
  }

  const indexRaw = await readFile(indexPath, 'utf8');
  const indexSuspicious = findSuspiciousText(indexRaw);
  if (indexSuspicious) {
    errors.push(`index.json 包含可疑內容模式：${indexSuspicious}`);
    return { ok: false, entryCount: docsByVid.size, errors };
  }

  let indexParsed: unknown;
  try {
    indexParsed = JSON.parse(indexRaw);
  } catch {
    errors.push('index.json 語法無效。');
    return { ok: false, entryCount: docsByVid.size, errors };
  }

  const indexDecodedSuspicious = findSuspiciousText(JSON.stringify(indexParsed));
  if (indexDecodedSuspicious) {
    errors.push(`index.json 包含可疑內容模式（解碼後）：${indexDecodedSuspicious}`);
    return { ok: false, entryCount: docsByVid.size, errors };
  }

  const indexForbiddenKey = findForbiddenKey(indexParsed);
  if (indexForbiddenKey) {
    errors.push(`index.json 包含禁止欄位：${indexForbiddenKey}`);
    return { ok: false, entryCount: docsByVid.size, errors };
  }

  if (!Array.isArray(indexParsed)) {
    errors.push('index.json 最外層必須是陣列。');
    return { ok: false, entryCount: docsByVid.size, errors };
  }

  const seenIndexVids = new Set<string>();
  let prevVid: string | null = null;

  for (let i = 0; i < indexParsed.length; i++) {
    const rawItem = indexParsed[i];
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      errors.push(`index.json[${i}] 必須是物件。`);
      continue;
    }

    const keys = Object.getOwnPropertyNames(rawItem);
    for (const key of keys) {
      if (!EXPECTED_INDEX_KEYS.has(key)) {
        errors.push(`index.json[${i}] 包含未定義欄位：${key}`);
      }
    }

    const item = rawItem as Partial<CatalogIndexEntry>;
    if (typeof item.vid !== 'string' || !YT_ID_RE.test(item.vid) || parseYouTubeId(item.vid) !== item.vid) {
      errors.push(`index.json[${i}].vid 無效：${String(item.vid)}`);
      continue;
    }
    if (seenIndexVids.has(item.vid)) {
      errors.push(`index.json 出現重複 vid：${item.vid}`);
      continue;
    }
    seenIndexVids.add(item.vid);

    if (prevVid !== null && compareVid(prevVid, item.vid) >= 0) {
      errors.push(`index.json 必須依 vid 升冪排序（${prevVid} 排在 ${item.vid} 之前）。`);
    }
    prevVid = item.vid;

    if (typeof item.title !== 'string' || !item.title.trim()) {
      errors.push(`index.json[${item.vid}].title 不可為空。`);
    }
    if (typeof item.artist !== 'string' || !item.artist.trim() || item.artist.length > 120) {
      errors.push(`index.json[${item.vid}].artist 無效。`);
    }
    if (item.claveType !== 'son' && item.claveType !== 'rumba') {
      errors.push(`index.json[${item.vid}].claveType 必須是 son 或 rumba。`);
    }
    if (typeof item.anchorCount !== 'number' || !Number.isInteger(item.anchorCount) || item.anchorCount < 0) {
      errors.push(`index.json[${item.vid}].anchorCount 必須是非負整數。`);
    }
    if (typeof item.updatedAt !== 'string' || !ISO_DATE_RE.test(item.updatedAt)) {
      errors.push(`index.json[${item.vid}].updatedAt 須為 YYYY-MM-DD 或 ISO UTC 時間。`);
    }
    if (item.license !== 'CC0-1.0') {
      errors.push(`index.json[${item.vid}].license 必須是 "CC0-1.0"。`);
    }

    const doc = docsByVid.get(item.vid);
    if (!doc) {
      errors.push(`index.json 存在孤立項目（找不到對應檔案）：${item.vid}.json`);
      continue;
    }
    if (item.title !== doc.title) {
      errors.push(`index.json[${item.vid}].title 與 ${item.vid}.json 不一致。`);
    }
    if (item.claveType !== doc.claveType) {
      errors.push(`index.json[${item.vid}].claveType 與 ${item.vid}.json 不一致（${item.claveType} vs ${doc.claveType}）。`);
    }
    if (item.anchorCount !== doc.anchors.length) {
      errors.push(`index.json[${item.vid}].anchorCount 與 ${item.vid}.json 不一致（${item.anchorCount} vs ${doc.anchors.length}）。`);
    }
  }

  for (const vid of docsByVid.keys()) {
    if (!seenIndexVids.has(vid)) {
      errors.push(`index.json 漏列現有檔案：${vid}.json`);
    }
  }

  return {
    ok: errors.length === 0,
    entryCount: docsByVid.size,
    errors,
  };
}

if (import.meta.main) {
  const result = await validateCatalogDirectory();
  if (!result.ok) {
    console.error(`Catalog validation FAILED (${result.errors.length} error(s)):`);
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(`Catalog validation passed (${result.entryCount} CC0 entries synced with index.json).`);
}
