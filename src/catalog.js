/* 檔案用途：CC0 靜態節拍曲譜庫（Static BeatMap Catalog）同源載入與安全驗證純模組。所在層：純邏輯／資料存取層（零 DOM 依賴）。主要關聯：share-codec.js、app.js、scripts/validate-catalog.ts、tests/catalog.test.ts。 */

import { MAX_PAYLOAD_BYTES, validateDocument } from './share-codec.js';

/** 嚴格 11 碼 YouTube ID 白名單，防止路徑穿越（../）、查詢字串與非預期 URL */
export const CATALOG_VID_RE = /^[A-Za-z0-9_-]{11}$/;

const textEncoder = new TextEncoder();

/**
 * 以同源相對路徑（預設 `./catalog/<vid>.json`）安全讀取社群 CC0 節拍底圖。
 *
 * 設計取捨：
 * - 同源抓取不需放寬 CSP 的 `connect-src 'self'`，同時相容 Cloudflare Workers Static Assets 與 GitHub Pages。
 * - 所有靜態 JSON 一律視為不可信資料，須通過 `validateDocument()` 白名單重建且確認 `doc.vid === vid`。
 * - HTTP 404、非 OK 回應、離線／網路錯誤、格式錯誤與 `AbortError` 取消皆安靜回傳 `null`，避免阻斷播放器載入或產生雜訊例外；
 *   呼叫端應搭配 `AbortSignal` 與自身請求狀態判斷是否丟棄過期結果。
 *
 * @param {string} vid - 11 碼 YouTube 影片 ID
 * @param {{basePath?: string, fetchImpl?: typeof fetch, signal?: AbortSignal}} [options]
 * @returns {Promise<ReturnType<typeof validateDocument> | null>}
 */
export async function fetchCommunityBeatMap(vid, options = {}) {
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

  const normalizedBase = (typeof basePath === 'string' && basePath.trim() ? basePath.trim() : './catalog').replace(/\/+$/, '');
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

    let parsed;
    if (typeof response.text === 'function') {
      const rawText = await response.text();
      if (signal?.aborted) return null;
      if (textEncoder.encode(rawText).byteLength > MAX_PAYLOAD_BYTES) {
        return null;
      }
      parsed = JSON.parse(rawText);
    } else if (typeof response.json === 'function') {
      // 相容極簡測試 mock（未實作 .text() 時仍透過 validateDocument 檢查大小與結構）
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
