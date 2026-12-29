/* 檔案用途：橫向 8 拍時間軸（Mini Timeline Bar）的純計算投影層，負責安全總長度推算、百分比換算、樂句色塊、A-B 區間、筆記圓點與分道防重疊。所在層：純邏輯模組（零 DOM 依賴、零網路相依）。主要關聯：src/beat-engine.js、src/app.js、tests/timeline-bar.test.ts。 */

import { clampBpm, formatTimeMs, normalizeAnchors } from './beat-engine.js';

/** 最小時間軸長度下限（30 秒），避免未知影片長度時除以 0 或讓單句過度壓縮 */
export const MIN_TIMELINE_DURATION_MS = 30_000;

/** 單點筆記在沒有所屬樂句時，設為 A-B 循環的預設往後長度（8 秒） */
export const DEFAULT_POINT_NOTE_LOOP_MS = 8_000;

/** 兩個筆記圓點水平距離小於此比例時，自動分配到不同垂直軌道避免互疊 */
export const DEFAULT_CLUSTER_GAP_PCT = 0.025;

/** 動態圓點最小間距比例下限與上限（避免過小導致無感分道，或過大導致整條時間軸擠爆） */
export const MIN_MARKER_SPACING_PCT = 0.005;
export const MAX_MARKER_SPACING_PCT = 0.5;

/** 預設垂直軌道上限，兼顧精簡條高與多則筆記同時標註的可讀性 */
export const DEFAULT_MAX_LANES = 3;

const TAG_LABELS = {
  conga: 'Conga',
  clave: 'Clave',
  move: '動作',
  break: '斷拍',
  tip: '提醒',
};

/**
 * @typedef {'3-2' | '2-3' | 'none'} ClaveDirection
 */

/**
 * @typedef {Object} TimelineSegment
 * @property {number} anchorIndex
 * @property {number} startMs
 * @property {number} endMs
 * @property {number} startPct
 * @property {number} widthPct
 * @property {8 | 4} beats
 * @property {ClaveDirection} clave
 * @property {boolean} extrapolated
 */

/**
 * @typedef {Object} TimelineLoopSpan
 * @property {number} aMs
 * @property {number} bMs
 * @property {number} aPct
 * @property {number} bPct
 */

/**
 * @typedef {Object} TimelineMarker
 * @property {string} id
 * @property {string} layerId
 * @property {'teacher' | 'student'} role
 * @property {string} author
 * @property {string} tag
 * @property {string} text
 * @property {number} startMs
 * @property {number | null} endMs
 * @property {number} startPct
 * @property {number | null} endPct
 * @property {number} lane
 * @property {string} label
 */

/**
 * @typedef {Object} TimelineModelOptions
 * @property {string} [layerFilter]
 * @property {string} [tagFilter]
 * @property {number} [minSpacingPct]
 * @property {number} [clusterGapPct]
 * @property {number} [maxLanes]
 */

/**
 * @typedef {Object} TimelineModel
 * @property {number} totalDurationMs
 * @property {TimelineSegment[]} segments
 * @property {TimelineLoopSpan | null} loop
 * @property {TimelineMarker[]} markers
 * @property {number} laneCount
 */

/**
 * 依據節拍錨點建立毫秒樂句區段；與 beat-engine.js 的外推規則保持一致：
 * - 無錨點：不產生樂句色塊
 * - 單一錨點：以 fallbackBpm 往後外推 1 個樂句
 * - 多個錨點：相鄰錨點構成區段，並於最後一個錨點依前段速度往後外推 1 個樂句
 * @param {any} doc
 * @returns {Array<{anchorIndex:number, startMs:number, endMs:number, beats:8|4, clave:ClaveDirection, extrapolated:boolean}>}
 */
function buildPhraseSegmentsMs(doc) {
  const anchors = normalizeAnchors(doc?.anchors || []);
  if (anchors.length === 0) return [];

  if (anchors.length === 1) {
    const first = anchors[0];
    const fallbackBpm = clampBpm(doc?.fallbackBpm);
    const beatMs = 60_000 / fallbackBpm;
    const endMs = Math.round(first.ms + first.beats * beatMs);
    return [{
      anchorIndex: 0,
      startMs: first.ms,
      endMs: Math.max(first.ms + 1, endMs),
      beats: first.beats,
      clave: first.clave,
      extrapolated: true,
    }];
  }

  /** @type {Array<{anchorIndex:number, startMs:number, endMs:number, beats:8|4, clave:ClaveDirection, extrapolated:boolean}>} */
  const segments = [];
  for (let i = 0; i < anchors.length - 1; i++) {
    const curr = anchors[i];
    const next = anchors[i + 1];
    // normalizeAnchors 已去重並排序，這裡仍保留 > 0 保護避免異常輸入造成零寬區段
    if (next.ms <= curr.ms) continue;
    segments.push({
      anchorIndex: i,
      startMs: curr.ms,
      endMs: next.ms,
      beats: curr.beats,
      clave: curr.clave,
      extrapolated: false,
    });
  }

  const prev = anchors[anchors.length - 2];
  const last = anchors[anchors.length - 1];
  const prevDur = last.ms - prev.ms;
  if (prevDur > 0) {
    // 沿用前一段每拍長度來外推最後 1 句，避免真人樂團漂拍時突然跳回 fallbackBpm
    const prevBeatDur = prevDur / prev.beats;
    const postDur = Math.max(1, Math.round(last.beats * prevBeatDur));
    segments.push({
      anchorIndex: anchors.length - 1,
      startMs: last.ms,
      endMs: last.ms + postDur,
      beats: last.beats,
      clave: last.clave,
      extrapolated: true,
    });
  }

  return segments;
}

/**
 * 計算安全的時間軸總長度（毫秒）。
 * 當 YouTube 尚未載入完成或觸發 Error 150 無法嵌入時，仍可退回預設曲長、外推樂句、筆記或 A-B 終點，
 * 並以 MIN_TIMELINE_DURATION_MS 保底，確保永遠不會出現除以 0。
 * @param {any} doc
 * @param {number} [playerDurationMs]
 * @param {number} [presetDurationSec]
 * @returns {number}
 */
export function computeTimelineDurationMs(doc, playerDurationMs = 0, presetDurationSec = 0) {
  let maxMs = MIN_TIMELINE_DURATION_MS;

  if (typeof playerDurationMs === 'number' && Number.isFinite(playerDurationMs) && playerDurationMs > 0) {
    maxMs = Math.max(maxMs, Math.round(playerDurationMs));
  }

  if (typeof presetDurationSec === 'number' && Number.isFinite(presetDurationSec) && presetDurationSec > 0) {
    maxMs = Math.max(maxMs, Math.round(presetDurationSec * 1000));
  }

  const loop = doc?.loop;
  if (loop && typeof loop === 'object') {
    if (typeof loop.aMs === 'number' && Number.isFinite(loop.aMs) && loop.aMs > 0) {
      maxMs = Math.max(maxMs, Math.round(loop.aMs));
    }
    if (typeof loop.bMs === 'number' && Number.isFinite(loop.bMs) && loop.bMs > 0) {
      maxMs = Math.max(maxMs, Math.round(loop.bMs));
    }
  }

  const segments = buildPhraseSegmentsMs(doc);
  if (segments.length > 0) {
    maxMs = Math.max(maxMs, segments[segments.length - 1].endMs);
  }

  if (Array.isArray(doc?.layers)) {
    for (const layer of doc.layers) {
      if (!layer || !Array.isArray(layer.notes)) continue;
      for (const note of layer.notes) {
        if (!note || typeof note !== 'object') continue;
        const startMs = Number(note.startMs);
        if (Number.isFinite(startMs) && startMs > 0) {
          maxMs = Math.max(maxMs, Math.round(startMs));
        }
        const endMs = Number(note.endMs);
        if (Number.isFinite(endMs) && endMs > 0) {
          maxMs = Math.max(maxMs, Math.round(endMs));
        }
      }
    }
  }

  return maxMs;
}

/**
 * 將毫秒時間換算為 [0, 1] 比例；無效總長度或非有限數值皆安全歸零。
 * @param {number} ms
 * @param {number} totalDurationMs
 * @returns {number}
 */
export function msToTimelinePct(ms, totalDurationMs) {
  if (typeof totalDurationMs !== 'number' || !Number.isFinite(totalDurationMs) || totalDurationMs <= 0) {
    return 0;
  }
  if (typeof ms !== 'number' || !Number.isFinite(ms)) {
    return 0;
  }
  return Math.min(1, Math.max(0, ms / totalDurationMs));
}

/**
 * 將 [0, 1] 比例換算回整數毫秒時間；超出範圍時夾緊在 [0, totalDurationMs]。
 * @param {number} pct
 * @param {number} totalDurationMs
 * @returns {number}
 */
export function pctToTimelineMs(pct, totalDurationMs) {
  if (typeof totalDurationMs !== 'number' || !Number.isFinite(totalDurationMs) || totalDurationMs <= 0) {
    return 0;
  }
  if (typeof pct !== 'number' || !Number.isFinite(pct)) {
    return 0;
  }
  const clamped = Math.min(1, Math.max(0, pct));
  return Math.round(clamped * totalDurationMs);
}

/**
 * 建立純資料時間軸投影模型，包含樂句色塊、A-B 循環區間與依軌道排開的筆記圓點。
 * @param {any} doc
 * @param {number} totalDurationMs
 * @param {TimelineModelOptions} [options]
 * @returns {TimelineModel}
 */
export function buildTimelineModel(doc, totalDurationMs, options = {}) {
  const safeDuration = typeof totalDurationMs === 'number' && Number.isFinite(totalDurationMs) && totalDurationMs > 0
    ? Math.round(totalDurationMs)
    : computeTimelineDurationMs(doc, 0, 0);

  const layerFilter = options.layerFilter || 'all';
  const tagFilter = options.tagFilter || 'all';
  // 優先採用動態熱區計算出的 minSpacingPct；未傳入時相容既有 clusterGapPct，再退回預設值 0.025
  const rawSpacingPct = options.minSpacingPct !== undefined ? options.minSpacingPct : options.clusterGapPct;
  const minSpacingPct = typeof rawSpacingPct === 'number' && Number.isFinite(rawSpacingPct) && rawSpacingPct > 0
    ? Math.min(MAX_MARKER_SPACING_PCT, Math.max(MIN_MARKER_SPACING_PCT, rawSpacingPct))
    : DEFAULT_CLUSTER_GAP_PCT;
  const maxLanes = typeof options.maxLanes === 'number' && Number.isInteger(options.maxLanes) && options.maxLanes >= 1
    ? options.maxLanes
    : DEFAULT_MAX_LANES;

  /** @type {TimelineSegment[]} */
  const segments = [];
  for (const seg of buildPhraseSegmentsMs(doc)) {
    const startPct = msToTimelinePct(seg.startMs, safeDuration);
    const endPct = msToTimelinePct(seg.endMs, safeDuration);
    const widthPct = Math.max(0, endPct - startPct);
    if (widthPct <= 0) continue;
    segments.push({
      anchorIndex: seg.anchorIndex,
      startMs: seg.startMs,
      endMs: seg.endMs,
      startPct,
      widthPct,
      beats: seg.beats,
      clave: seg.clave,
      extrapolated: seg.extrapolated,
    });
  }

  /** @type {TimelineLoopSpan | null} */
  let loop = null;
  const rawLoop = doc?.loop;
  if (
    rawLoop &&
    typeof rawLoop === 'object' &&
    typeof rawLoop.aMs === 'number' &&
    Number.isFinite(rawLoop.aMs) &&
    typeof rawLoop.bMs === 'number' &&
    Number.isFinite(rawLoop.bMs) &&
    rawLoop.aMs >= 0
  ) {
    const aMs = Math.round(rawLoop.aMs);
    const bMs = Math.round(rawLoop.bMs);
    // 必須在四捨五入成整數毫秒後再驗證 bMs > aMs，避免如 1000.4 / 1000.45 產生零寬循環區間
    if (bMs > aMs) {
      loop = {
        aMs,
        bMs,
        aPct: msToTimelinePct(aMs, safeDuration),
        bPct: msToTimelinePct(bMs, safeDuration),
      };
    }
  }

  /** @type {Array<Omit<TimelineMarker, 'lane'>>} */
  const rawMarkers = [];
  if (Array.isArray(doc?.layers)) {
    for (const layer of doc.layers) {
      if (!layer || typeof layer !== 'object') continue;
      const layerId = typeof layer.id === 'string' ? layer.id : '';
      if (layerFilter !== 'all' && layerId !== layerFilter) continue;
      const role = layer.role === 'teacher' ? 'teacher' : 'student';
      const roleLabel = role === 'teacher' ? '老師' : '學生';
      const author = typeof layer.author === 'string' && layer.author.trim() ? layer.author.trim() : roleLabel;

      if (!Array.isArray(layer.notes)) continue;
      for (const note of layer.notes) {
        if (!note || typeof note !== 'object') continue;
        const startRaw = Number(note.startMs);
        if (!Number.isFinite(startRaw) || startRaw < 0) continue;
        const tag = typeof note.tag === 'string' && note.tag ? note.tag : 'tip';
        if (tagFilter !== 'all' && tag !== tagFilter) continue;

        const startMs = Math.round(startRaw);
        const endRaw = Number(note.endMs);
        // 同理先取整再檢查 endMs > startMs，防止小數毫秒被捨入成單點區間
        const roundedEnd = Number.isFinite(endRaw) ? Math.round(endRaw) : NaN;
        const endMs = Number.isFinite(roundedEnd) && roundedEnd > startMs ? roundedEnd : null;
        const tagLabel = TAG_LABELS[tag] || tag;
        const rangeSuffix = endMs !== null ? ` 至 ${formatTimeMs(endMs)}` : '';

        rawMarkers.push({
          id: typeof note.id === 'string' ? note.id : '',
          layerId,
          role,
          author,
          tag,
          text: typeof note.text === 'string' ? note.text : '',
          startMs,
          endMs,
          startPct: msToTimelinePct(startMs, safeDuration),
          endPct: endMs !== null ? msToTimelinePct(endMs, safeDuration) : null,
          label: `${roleLabel}筆記 ${formatTimeMs(startMs)}${rangeSuffix} ${tagLabel}`,
        });
      }
    }
  }

  // 固定排序（時間 → 老師優先於學生 → ID → 圖層 ID），確保重新繪製與跨圖層撞號時軌道配置穩定不跳動
  rawMarkers.sort((a, b) => {
    if (a.startMs !== b.startMs) return a.startMs - b.startMs;
    if (a.role !== b.role) return a.role === 'teacher' ? -1 : 1;
    return a.id.localeCompare(b.id) || a.layerId.localeCompare(b.layerId);
  });

  const laneLastPct = new Array(maxLanes).fill(-Infinity);
  let maxUsedLane = 0;

  /** @type {TimelineMarker[]} */
  const markers = rawMarkers.map((item) => {
    let chosenLane = -1;
    for (let lane = 0; lane < maxLanes; lane++) {
      if (item.startPct - laneLastPct[lane] >= minSpacingPct) {
        chosenLane = lane;
        break;
      }
    }
    if (chosenLane === -1) {
      // 擁擠超過 maxLanes 時，挑距離目前圓點最遠（最早上次使用）的軌道，平均分散視覺
      let oldestLane = 0;
      for (let lane = 1; lane < maxLanes; lane++) {
        if (laneLastPct[lane] < laneLastPct[oldestLane]) {
          oldestLane = lane;
        }
      }
      chosenLane = oldestLane;
    }
    laneLastPct[chosenLane] = item.startPct;
    if (chosenLane > maxUsedLane) maxUsedLane = chosenLane;
    return { ...item, lane: chosenLane };
  });

  return {
    totalDurationMs: safeDuration,
    segments,
    loop,
    markers,
    laneCount: markers.length > 0 ? maxUsedLane + 1 : 1,
  };
}

/**
 * 依筆記類型推算最適合的 A-B 循環區間：
 * 1. 若筆記本身有有效範圍（endMs > startMs），直接使用 [startMs, endMs]
 * 2. 否則找尋包住 startMs 的樂句錨點區段
 * 3. 再找不到就退回 [startMs, Math.min(totalDurationMs, startMs + 8000)]，並保證 bMs > aMs
 * @param {{startMs:number, endMs?:number|null}} note
 * @param {any} doc
 * @param {number} [totalDurationMs]
 * @returns {{aMs:number, bMs:number}}
 */
export function resolveNoteLoopRange(note, doc, totalDurationMs) {
  const rawStart = Number(note?.startMs);
  const startMs = Number.isFinite(rawStart) && rawStart >= 0 ? Math.round(rawStart) : 0;

  const rawEnd = Number(note?.endMs);
  // 必須在取整後檢查 endMs > startMs，避免小數輸入（如 1000.4 與 1000.45）回傳無效的零長循環
  const roundedEnd = Number.isFinite(rawEnd) ? Math.round(rawEnd) : NaN;
  if (Number.isFinite(roundedEnd) && roundedEnd > startMs) {
    return { aMs: startMs, bMs: roundedEnd };
  }

  const safeDuration = typeof totalDurationMs === 'number' && Number.isFinite(totalDurationMs) && totalDurationMs > 0
    ? Math.round(totalDurationMs)
    : computeTimelineDurationMs(doc, 0, 0);

  const segments = buildPhraseSegmentsMs(doc);
  const enclosing = segments.find((seg) => startMs >= seg.startMs && startMs < seg.endMs);
  if (enclosing && enclosing.endMs > enclosing.startMs) {
    return { aMs: enclosing.startMs, bMs: enclosing.endMs };
  }

  const clampedEnd = Math.min(safeDuration, startMs + DEFAULT_POINT_NOTE_LOOP_MS);
  // 確保即使筆記時間恰好等於或超過總長度，回傳仍滿足 bMs > aMs
  const bMs = clampedEnd > startMs ? clampedEnd : startMs + DEFAULT_POINT_NOTE_LOOP_MS;
  return { aMs: startMs, bMs };
}
