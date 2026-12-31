/* 檔案用途：CC0 靜態節拍曲譜庫（Static BeatMap Catalog）同源載入與安全驗證純模組。所在層：純邏輯／資料存取層（零 DOM 依賴）。主要關聯：share-codec.ts、app.js、scripts/validate-catalog.ts、tests/catalog.test.ts。 */

import { MAX_PAYLOAD_BYTES, validateDocument, type BeatMapDocument } from './share-codec.js';

/** 嚴格 11 碼 YouTube ID 白名單，防止路徑穿越（../）、查詢字串與非預期 URL */
export const CATALOG_VID_RE = /^[A-Za-z0-9_-]{11}$/;

export type CatalogFetchLike = (
  input: string,
  init?: { signal?: AbortSignal },
) => Promise<Pick<Response, 'ok' | 'headers' | 'body' | 'text' | 'json'>>;

export interface FetchCommunityBeatMapOptions {
  basePath?: string;
  fetchImpl?: CatalogFetchLike;
  signal?: AbortSignal;
}

const textEncoder = new TextEncoder();
const UNSAFE_BASE_PATH_RE = /^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)|[?#]/;

/**
 * 串流限額讀取 UTF-8 文字回應，避免伺服器省略或偽造 Content-Length 時整包緩衝進記憶體。
 */
async function readResponseTextBounded(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        return null;
      }
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        // 超過上限立即取消串流，不繼續下載多餘位元組
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (signal?.aborted) return null;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  // fatal: true 可拒絕損毀的 UTF-8 位元組序列，交由外層 catch 安靜回傳 null
  return new TextDecoder('utf-8', { fatal: true }).decode(merged);
}

/**
 * 以同源相對路徑（預設 `./catalog/<vid>.json`）安全讀取社群 CC0 節拍底圖。
 *
 * 設計取捨：
 * - 同源抓取不需放寬 CSP 的 `connect-src 'self'`，同時相容 Cloudflare Workers Static Assets 與 GitHub Pages。
 * - 所有靜態 JSON 一律視為不可信資料，須通過 `validateDocument()` 白名單重建且確認 `doc.vid === vid`。
 * - HTTP 404、非 OK 回應、離線／網路錯誤、格式錯誤與 `AbortError` 取消皆安靜回傳 `null`，避免阻斷播放器載入或產生雜訊例外；
 *   呼叫端應搭配 `AbortSignal` 與自身請求狀態判斷是否丟棄過期結果。
 */
export async function fetchCommunityBeatMap(
  vid: string,
  options: FetchCommunityBeatMapOptions = {},
): Promise<BeatMapDocument | null> {
  const {
    basePath = './catalog',
    fetchImpl = globalThis.fetch,
    signal,
  } = options;

  // 必須在組裝 URL 與呼叫 fetchImpl 前先做嚴格白名單檢查，完全杜絕 ../ 等路徑穿越
  if (typeof vid !== 'string' || !CATALOG_VID_RE.test(vid)) {
    return null;
  }
  if (typeof fetchImpl !== 'function' || signal?.aborted) {
    return null;
  }

  const trimmedBase = typeof basePath === 'string' && basePath.trim() ? basePath.trim() : './catalog';
  // 防禦性鎖定同源路徑：拒絕跨網域協定、// 協定相對路徑與 ? / # 注入
  if (UNSAFE_BASE_PATH_RE.test(trimmedBase)) {
    return null;
  }
  const normalizedBase = trimmedBase.replace(/\/+$/, '');
  const url = `${normalizedBase}/${vid}.json`;

  try {
    const response = await fetchImpl(url, signal ? { signal } : undefined);
    if (signal?.aborted || !response || !response.ok) {
      return null;
    }

    // 先檢查標頭宣告大小，避免下載超大異常回應（實際仍以位元組長度複查，不單信標頭）
    const contentLengthHeader = response.headers?.get?.('content-length');
    if (contentLengthHeader !== null && contentLengthHeader !== undefined && contentLengthHeader !== '') {
      const declaredBytes = Number(contentLengthHeader);
      if (Number.isFinite(declaredBytes) && declaredBytes > MAX_PAYLOAD_BYTES) {
        return null;
      }
    }

    let parsed: unknown;
    if (response.body && typeof response.body.getReader === 'function') {
      const rawText = await readResponseTextBounded(response.body, MAX_PAYLOAD_BYTES, signal);
      if (rawText === null || signal?.aborted) return null;
      parsed = JSON.parse(rawText);
    } else if (typeof response.text === 'function') {
      const rawText = await response.text();
      if (signal?.aborted) return null;
      if (textEncoder.encode(rawText).byteLength > MAX_PAYLOAD_BYTES) {
        return null;
      }
      parsed = JSON.parse(rawText);
    } else if (typeof response.json === 'function') {
      // 相容極簡測試 mock（未實作 body/.text() 時仍透過 validateDocument 檢查大小與結構）
      parsed = await response.json();
      if (signal?.aborted) return null;
    } else {
      return null;
    }

    const doc = validateDocument(parsed);
    // 防止檔案內容的 vid 與請求檔名不一致（例如靜態快取或誤置檔案）
    if (doc.vid !== vid) {
      return null;
    }
    return doc;
  } catch {
    // 含離線 TypeError、JSON.parse 失敗、validateDocument 拒絕與 AbortError 取消皆安靜降級回傳 null
    return null;
  }
}
