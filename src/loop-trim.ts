/* 檔案用途：A/B 循環點精細微調、時間碼格式化／解析、吸附最近第 1 拍錨點與擴展 1 句（8 拍）之純運算工具。所在層：純邏輯層（零 DOM 依賴）。主要關聯：src/beat-engine.ts、src/app.js、tests/loop-trim.test.ts。 */

import {
  clampBpm,
  getSegmentBpm,
  normalizeAnchors,
  type BeatAnchor,
  type RawAnchor,
} from './beat-engine.js';

export type LoopBoundWhich = 'a' | 'b';

export interface LoopBoundsInput {
  aMs?: number | null;
  bMs?: number | null;
}

export interface LoopBounds {
  aMs: number | null;
  bMs: number | null;
}

export interface DurationDocInput {
  loop?: LoopBoundsInput | null;
  anchors?: readonly (RawAnchor | BeatAnchor)[] | null;
  fallbackBpm?: number;
  layers?: readonly { notes?: readonly { startMs?: number; endMs?: number }[] }[] | null;
}

export interface SnapAnchorResult {
  ms: number;
  anchorIndex: number;
  snapped: boolean;
}

/** A 與 B 之間的最小合法間距（毫秒），避免 0ms 迴圈造成播放器瘋狂 seek */
export const MIN_LOOP_GAP_MS = 200;

/** 曲目長度未知時的安全下限（毫秒），確保進度條百分比不會除以 0 */
const MIN_DURATION_FLOOR_MS = 60_000;

/** B 點尚未設定而直接微調時的預設樂句跨距（約 8 秒） */
const DEFAULT_INIT_SPAN_MS = 8_000;

/**
 * 將毫秒格式化為百分之一秒時間碼 `m:ss.cc`（例如 64250 → '1:04.25'）。
 * 採用無條件捨去（floor）與 `beat-engine.ts` 的 `formatTimeMs` 保持一致，避免跨秒邊界提前進位。
 */
export function formatTimeCentis(ms: number): string {
  const safe = typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : 0;
  const totalCentis = Math.floor(safe / 10);
  const centis = totalCentis % 100;
  const totalSeconds = Math.floor(totalCentis / 100);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

/**
 * 解析精細時間碼字串為毫秒。
 * 支援 `'1:04.25'`、`'64.25'`、`'1:04'`、`'0:05.5'`；自動去除前後空白。
 * 拒絕空字串、負數、非數字、多餘冒號、`m:ss` 秒數 `>= 60` 與科學記號／十六進位等模糊輸入。
 */
export function parseTimecodeMs(str: unknown): number | null {
  if (typeof str !== 'string') return null;
  const trimmed = str.trim();
  if (!trimmed) return null;

  if (trimmed.includes(':')) {
    const match = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(trimmed);
    if (!match) return null;
    const minutes = Number(match[1]);
    const seconds = Number(match[2]);
    if (!Number.isFinite(minutes) || !Number.isFinite(seconds) || seconds < 0 || seconds >= 60) {
      return null;
    }
    const result = (minutes * 60 + seconds) * 1000;
    return Number.isFinite(result) && result >= 0 ? Math.round(result) : null;
  }

  // 只接受純十進位秒數（含 `.5`），避免 Number('0x10') 或 Number('1e5') 誤通過
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) return null;
  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.round(seconds * 1000);
}

/**
 * 依播放器實際長度或預備估計值推算安全的時間軸總長。
 * - 若 `playerDurationMs` 為有限正數（已取得實際媒體長度），直接回傳 `Math.round(playerDurationMs)`。
 * - 僅當播放器長度未知／未載入／無效／`<= 0` 時，才比較 `presetDurationSec`、`loop`、最後錨點外推 1 句與筆記最大時間，
 *   並以 `60_000` ms 保底。
 */
export function resolveTrackDurationMs(
  doc: DurationDocInput | null | undefined,
  playerDurationMs: number = 0,
  presetDurationSec: number = 0,
): number {
  if (typeof playerDurationMs === 'number' && Number.isFinite(playerDurationMs) && playerDurationMs > 0) {
    return Math.round(playerDurationMs);
  }

  let maxMs = MIN_DURATION_FLOOR_MS;

  const consider = (candidate: number | null | undefined) => {
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > maxMs) {
      maxMs = candidate;
    }
  };

  consider((Number.isFinite(presetDurationSec) && presetDurationSec > 0 ? presetDurationSec : 0) * 1000);
  consider(doc?.loop?.aMs);
  consider(doc?.loop?.bMs);

  const anchors = normalizeAnchors(doc?.anchors || []);
  if (anchors.length > 0) {
    const last = anchors[anchors.length - 1];
    let phraseDurMs = 0;
    if (anchors.length >= 2) {
      const prev = anchors[anchors.length - 2];
      const prevBeatDur = (last.ms - prev.ms) / prev.beats;
      if (Number.isFinite(prevBeatDur) && prevBeatDur > 0) {
        phraseDurMs = last.beats * prevBeatDur;
      }
    } else {
      const bpm = clampBpm(doc?.fallbackBpm);
      phraseDurMs = (last.beats * 60_000) / bpm;
    }
    consider(last.ms + phraseDurMs);
  }

  for (const layer of doc?.layers || []) {
    for (const note of layer?.notes || []) {
      consider(note?.startMs);
      consider(note?.endMs);
    }
  }

  return Math.round(maxMs);
}

/** 將毫秒座標正規化為可安全運算的數值或 null */
function normalizeBound(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

/**
 * 微調 A 或 B 循環點，夾緊至 `[0, durationMs]` 並維持 `bMs - aMs >= MIN_LOOP_GAP_MS`。
 */
export function nudgeLoopPoint(
  loop: LoopBoundsInput | null | undefined,
  which: LoopBoundWhich,
  deltaMs: number,
  durationMs: number,
): LoopBounds {
  const safeDuration =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0
      ? Math.round(durationMs)
      : MIN_DURATION_FLOOR_MS;
  const delta = typeof deltaMs === 'number' && Number.isFinite(deltaMs) ? deltaMs : 0;

  let aMs = normalizeBound(loop?.aMs);
  let bMs = normalizeBound(loop?.bMs);

  if (which === 'a') {
    // 若 B 點小於最小間距，不存在任何非負 A 點能滿足 bMs - aMs >= MIN_LOOP_GAP_MS；維持原值避免產生非法檔案
    if (bMs !== null && bMs < MIN_LOOP_GAP_MS) {
      return { aMs, bMs };
    }
    const baseA = aMs ?? 0;
    const maxA = bMs !== null ? bMs - MIN_LOOP_GAP_MS : safeDuration;
    const clampedMaxA = Math.min(safeDuration, maxA);
    const nextA = Math.round(Math.min(clampedMaxA, Math.max(0, baseA + delta)));
    if (bMs !== null && nextA >= bMs) {
      return { aMs, bMs };
    }
    aMs = nextA;
  } else {
    // 若曲目總長已無法容納 bMs >= aMs + MIN_LOOP_GAP_MS，維持原值而不輸出 bMs <= aMs
    if (aMs !== null && aMs + MIN_LOOP_GAP_MS > safeDuration) {
      return { aMs, bMs };
    }
    const baseB = bMs ?? Math.min(safeDuration, (aMs ?? 0) + DEFAULT_INIT_SPAN_MS);
    const minB = aMs !== null ? aMs + MIN_LOOP_GAP_MS : 0;
    const nextB = Math.round(Math.min(safeDuration, Math.max(minB, baseB + delta)));
    if (aMs !== null && nextB <= aMs) {
      return { aMs, bMs };
    }
    bMs = nextB;
  }

  return { aMs, bMs };
}

/**
 * 尋找距離 `ms` 最近且不破壞 A/B 順序、最小間距與曲目長度上限的第 1 拍錨點。
 */
export function snapPointToNearestAnchor(
  ms: number,
  anchors: readonly (RawAnchor | BeatAnchor)[] | null | undefined,
  otherBoundMs: number | null | undefined,
  which: LoopBoundWhich,
  minGapMs: number = MIN_LOOP_GAP_MS,
  maxDurationMs: number = Infinity,
): SnapAnchorResult {
  const normalized = normalizeAnchors(anchors);
  const safeMs = typeof ms === 'number' && Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : 0;
  const gap = typeof minGapMs === 'number' && Number.isFinite(minGapMs) && minGapMs >= 0 ? minGapMs : MIN_LOOP_GAP_MS;
  const hasOther = typeof otherBoundMs === 'number' && Number.isFinite(otherBoundMs);
  const hasMaxDuration = typeof maxDurationMs === 'number' && Number.isFinite(maxDurationMs) && maxDurationMs > 0;
  const maxMs = hasMaxDuration ? Math.round(maxDurationMs) : Infinity;

  let bestIndex = -1;
  let bestDist = Infinity;

  for (let i = 0; i < normalized.length; i++) {
    const candidateMs = normalized[i].ms;
    if (candidateMs < 0 || candidateMs > maxMs) continue;
    const validOrder =
      !hasOther ||
      (which === 'a' ? candidateMs <= (otherBoundMs ?? 0) - gap : candidateMs >= (otherBoundMs ?? 0) + gap);
    if (!validOrder) continue;

    const dist = Math.abs(candidateMs - safeMs);
    if (dist < bestDist) {
      bestDist = dist;
      bestIndex = i;
    }
  }

  if (bestIndex === -1) {
    return { ms: safeMs, anchorIndex: -1, snapped: false };
  }

  return { ms: normalized[bestIndex].ms, anchorIndex: bestIndex, snapped: true };
}

/** 依時間位置找出最適合的區段 BPM，否則退回 `fallbackBpm` */
function resolveLocalBpm(
  normalizedAnchors: readonly BeatAnchor[],
  timeMs: number,
  fallbackBpm: number,
): number {
  const safeFallback = clampBpm(fallbackBpm);
  if (normalizedAnchors.length < 2) return safeFallback;

  let segIndex = 0;
  const lastSeg = normalizedAnchors.length - 2;
  if (timeMs < normalizedAnchors[0].ms) {
    segIndex = 0;
  } else if (timeMs >= normalizedAnchors[normalizedAnchors.length - 1].ms) {
    segIndex = lastSeg;
  } else {
    for (let i = 0; i < normalizedAnchors.length - 1; i++) {
      if (timeMs >= normalizedAnchors[i].ms && timeMs < normalizedAnchors[i + 1].ms) {
        segIndex = i;
        break;
      }
    }
  }

  return getSegmentBpm(normalizedAnchors, segIndex) ?? safeFallback;
}

/**
 * 將循環終點 B 往後擴展 1 句（8 拍），依所在錨點區段 BPM（或 `fallbackBpm`）計算並夾緊至 `durationMs`。
 */
export function expandLoopByOnePhrase(
  loop: LoopBoundsInput | null | undefined,
  anchors: readonly (RawAnchor | BeatAnchor)[] | null | undefined,
  fallbackBpm: number,
  durationMs: number,
): LoopBounds {
  const safeDuration =
    typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0
      ? Math.round(durationMs)
      : MIN_DURATION_FLOOR_MS;
  const aMs = normalizeBound(loop?.aMs);
  const currentB = normalizeBound(loop?.bMs);
  if (aMs !== null && aMs + MIN_LOOP_GAP_MS > safeDuration) {
    return { aMs, bMs: currentB };
  }
  const baseMs = currentB ?? aMs ?? 0;

  const normalized = normalizeAnchors(anchors);
  const localBpm = resolveLocalBpm(normalized, baseMs, fallbackBpm);
  const phraseMs = Math.round((8 * 60_000) / localBpm);

  const minB = aMs !== null ? aMs + MIN_LOOP_GAP_MS : 0;
  const nextB = Math.min(safeDuration, Math.max(minB, baseMs + phraseMs));
  if (aMs !== null && nextB <= aMs) {
    return { aMs, bMs: currentB };
  }

  return { aMs, bMs: nextB };
}

/** 將毫秒轉換為 `[0, 1]` 時間軸比例，無效輸入或總長 `<= 0` 時安全回傳 `0` */
export function msToTrackRatio(ms: number, durationMs: number): number {
  if (typeof ms !== 'number' || typeof durationMs !== 'number') return 0;
  if (!Number.isFinite(ms) || !Number.isFinite(durationMs) || durationMs <= 0) return 0;
  return Math.min(1, Math.max(0, ms / durationMs));
}

/** 將 `[0, 1]` 時間軸比例轉換為毫秒整數，無效輸入或總長 `<= 0` 時安全回傳 `0` */
export function ratioToTrackMs(ratio: number, durationMs: number): number {
  if (typeof ratio !== 'number' || typeof durationMs !== 'number') return 0;
  if (!Number.isFinite(ratio) || !Number.isFinite(durationMs) || durationMs <= 0) return 0;
  return Math.round(Math.min(1, Math.max(0, ratio)) * durationMs);
}
