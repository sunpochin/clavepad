/* 檔案用途：A-B 循環練習自動化純邏輯（前導拍緩衝、BPM 退拍換算、自動升速、次數計數／自動停止與休息倒數文字）。所在層：純邏輯引擎（零 DOM 相依）。主要關聯：beat-engine.ts、app.js、tests/practice-automation.test.ts。 */

import { clampBpm } from './beat-engine.js';

export type LeadInMode = '0' | '500' | '1000' | '2000' | 'beats-2' | 'beats-4';
export type PracticePlaybackMode = 'local' | 'youtube';

export interface PracticeConfig {
  leadInMode: LeadInMode;
  restSec: number;
  stopAfterReps: number;
  rampEnabled: boolean;
  rampEveryReps: number;
  rampStep: number;
  rampMaxRate: number;
}

export interface ComputeNextRampRateParams {
  currentRate: number;
  completedReps: number;
  config?: Partial<PracticeConfig>;
  mode?: PracticePlaybackMode;
  availableRates?: readonly number[];
}

export interface RampRateResult {
  nextRate: number;
  changed: boolean;
}

export interface EvaluateLoopBoundaryParams {
  completedReps: number;
  config?: Partial<PracticeConfig>;
  currentRate: number;
  mode?: PracticePlaybackMode;
  availableRates?: readonly number[];
  aMs: number;
  localBpm: number;
}

export interface LoopBoundaryResult {
  nextReps: number;
  shouldStop: boolean;
  restMs: number;
  nextRate: number;
  rateChanged: boolean;
  seekTargetMs: number;
  leadInMs: number;
}

export interface FormatPracticeBadgeParams {
  completedReps: number;
  stopAfterReps: number;
  restingRemainingMs: number;
  loopEnabled: boolean;
}

export interface PostRestSeekGuardParams {
  targetMs: number;
  untilPerfMs: number;
  reportedMs: number;
  nowPerf: number;
  toleranceMs?: number;
}

export interface PostRestSeekGuardResult {
  skipSync: boolean;
  clearGuard: boolean;
}

/**
 * 練習自動化預設設定。
 * 使用 Object.freeze 防止 UI 狀態直接修改共用預設參考。
 */
export const DEFAULT_PRACTICE_CONFIG: Readonly<PracticeConfig> = Object.freeze({
  leadInMode: '0',
  restSec: 0,
  stopAfterReps: 0,
  rampEnabled: false,
  rampEveryReps: 2,
  rampStep: 0.05,
  rampMaxRate: 1.0,
});

/**
 * 依據前導模式與 A 點附近 BPM，計算實際要往前退的毫秒數。
 * Salsa 原曲常在 160–200 BPM 間漂移，因此退 2/4 拍須用當地 BPM 動態換算，
 * 讓舞者能先聽到 5-6-7-8 與 Conga 雙擊再穩穩接進第 1 拍。
 */
export function computeEffectiveLeadInMs(leadInMode: string, localBpm: number): number {
  if (leadInMode === '500' || leadInMode === '1000' || leadInMode === '2000') {
    return Number(leadInMode);
  }
  if (leadInMode === 'beats-2' || leadInMode === 'beats-4') {
    const beats = leadInMode === 'beats-2' ? 2 : 4;
    const safeBpm = clampBpm(localBpm);
    return Math.round((beats * 60_000) / safeBpm);
  }
  return 0;
}

/**
 * 計算包含前導緩衝後的實際跳轉起點毫秒數，並夾緊於 >= 0。
 */
export function computeLoopStartMs(aMs: number, leadInMs: number): number {
  const safeA = Number.isFinite(aMs) ? aMs : 0;
  const safeLead = Number.isFinite(leadInMs) ? Math.max(0, leadInMs) : 0;
  return Math.max(0, Math.round(safeA - safeLead));
}

/**
 * 計算本次循環完成後是否要升速與目標倍率。
 * - local 模式：連續加 `rampStep`（四捨五入至小數點 2 位），夾在 `min(2.0, rampMaxRate)`。
 * - youtube 模式：IFrame API 只吃離散檔位，若直接 +0.05× 會被播放器彈回原檔位而卡住，
 *   因此改取排序後嚴格大於目前速度且不超過上限的最小可用檔位。
 */
export function computeNextRampRate({
  currentRate,
  completedReps,
  config,
  mode = 'youtube',
  availableRates = [],
}: ComputeNextRampRateParams): RampRateResult {
  const safeCurrent = Number.isFinite(currentRate) && currentRate > 0 ? currentRate : 1;
  const safeReps = Number.isFinite(completedReps) ? Math.max(0, Math.floor(completedReps)) : 0;
  const cfg = { ...DEFAULT_PRACTICE_CONFIG, ...(config || {}) };
  const rampEveryReps = Number.isFinite(cfg.rampEveryReps) ? Math.max(1, Math.floor(cfg.rampEveryReps)) : 2;
  const rampStep = Number.isFinite(cfg.rampStep) && cfg.rampStep > 0 ? cfg.rampStep : 0.05;
  const rampMaxRate = Number.isFinite(cfg.rampMaxRate) && cfg.rampMaxRate > 0
    ? Math.min(2.0, cfg.rampMaxRate)
    : 1.0;

  // 使用極小 epsilon 避免 IEEE-754 浮點誤差導致抵達上限時多跳或漏跳
  if (
    !cfg.rampEnabled ||
    safeReps <= 0 ||
    safeReps % rampEveryReps !== 0 ||
    safeCurrent >= rampMaxRate - 1e-6
  ) {
    return { nextRate: safeCurrent, changed: false };
  }

  if (mode === 'local') {
    const rawNext = Math.min(2.0, rampMaxRate, safeCurrent + rampStep);
    const rounded = Math.round(rawNext * 100) / 100;
    const clamped = Math.min(2.0, rampMaxRate, rounded);
    if (clamped <= safeCurrent + 1e-6) {
      return { nextRate: safeCurrent, changed: false };
    }
    return { nextRate: clamped, changed: true };
  }

  const sorted = Array.isArray(availableRates)
    ? [...new Set(availableRates.filter((r) => typeof r === 'number' && Number.isFinite(r) && r > 0))]
      .sort((a, b) => a - b)
    : [];
  const candidate = sorted.find((r) => r > safeCurrent + 1e-6 && r <= rampMaxRate + 1e-6);
  if (candidate === undefined) {
    return { nextRate: safeCurrent, changed: false };
  }
  return { nextRate: candidate, changed: true };
}

/**
 * 在播放頭抵達 B 點時，一次算清下一遍計數、是否自動停止、休息長度、升速結果與前導起點。
 */
export function evaluateLoopBoundary({
  completedReps,
  config,
  currentRate,
  mode = 'youtube',
  availableRates = [],
  aMs,
  localBpm,
}: EvaluateLoopBoundaryParams): LoopBoundaryResult {
  const cfg = { ...DEFAULT_PRACTICE_CONFIG, ...(config || {}) };
  const safeRate = Number.isFinite(currentRate) && currentRate > 0 ? currentRate : 1;
  const nextReps = (Number.isFinite(completedReps) ? Math.max(0, Math.floor(completedReps)) : 0) + 1;
  const stopAfter = Number.isFinite(cfg.stopAfterReps) ? Math.max(0, Math.floor(cfg.stopAfterReps)) : 0;
  const shouldStop = stopAfter > 0 && nextReps >= stopAfter;
  const restSec = Number.isFinite(cfg.restSec) && cfg.restSec > 0 ? cfg.restSec : 0;

  // 最後一遍達成停止條件時不再進入休息倒數，也不預先升速，避免停在下一遍的狀態
  const restMs = shouldStop ? 0 : Math.round(restSec * 1000);
  const rampResult = shouldStop
    ? { nextRate: safeRate, changed: false }
    : computeNextRampRate({
      currentRate: safeRate,
      completedReps: nextReps,
      config: cfg,
      mode,
      availableRates,
    });

  const leadInMs = computeEffectiveLeadInMs(cfg.leadInMode, localBpm);
  const seekTargetMs = computeLoopStartMs(aMs, leadInMs);

  return {
    nextReps,
    shouldStop,
    restMs,
    nextRate: rampResult.nextRate,
    rateChanged: rampResult.changed,
    seekTargetMs,
    leadInMs,
  };
}

/**
 * 產生循環控制列上的精簡即時狀態標籤。
 */
export function formatPracticeBadge({
  completedReps,
  stopAfterReps,
  restingRemainingMs,
  loopEnabled,
}: FormatPracticeBadgeParams): string {
  const reps = Number.isFinite(completedReps) ? Math.max(0, Math.floor(completedReps)) : 0;
  const stopAfter = Number.isFinite(stopAfterReps) ? Math.max(0, Math.floor(stopAfterReps)) : 0;
  const restingMs = Number.isFinite(restingRemainingMs) ? Math.max(0, restingRemainingMs) : 0;

  if (restingMs > 0) {
    return `休息 ${(restingMs / 1000).toFixed(1)}s → 第 ${reps + 1} 遍`;
  }
  if (!loopEnabled && reps === 0) {
    return '';
  }
  if (stopAfter > 0) {
    return `第 ${reps}/${stopAfter} 遍`;
  }
  if (reps > 0) {
    return `已練 ${reps} 遍`;
  }
  return '';
}

/**
 * 判斷休息暫停期間的播放器時間偏移是否已達手動拖動門檻。
 * YouTube IFrame API 在暫停拖曳進度條時不會發出 seeking 事件，
 * 因此需比對暫停基準時間與目前回報時間；若任一值非有限數值則安全回傳 false，避免誤取消休息。
 */
export function shouldCancelRestOnPausedDrift(
  pausedAtMs: number,
  currentMs: number,
  thresholdMs: number = 500,
): boolean {
  if (!Number.isFinite(pausedAtMs) || !Number.isFinite(currentMs)) {
    return false;
  }
  const safeThreshold = Number.isFinite(thresholdMs) && thresholdMs >= 0 ? thresholdMs : 500;
  return Math.abs(currentMs - pausedAtMs) >= safeThreshold;
}

/**
 * 判斷休息恢復後（YouTube 內部 seek 回循環起點）的播放器回報時間是否仍為 seek 完成前的舊位置。
 * YouTube IFrame API 在 seekTo 緩衝期間常回報原本的 B 點或非有限值；
 * 若立即餵給 smoothClock.sync()，會在緩衝超過冷卻時間後重複觸發同一個循環邊界。
 */
export function resolvePostRestSeekGuard({
  targetMs,
  untilPerfMs,
  reportedMs,
  nowPerf,
  toleranceMs = 500,
}: PostRestSeekGuardParams): PostRestSeekGuardResult {
  if (!Number.isFinite(targetMs) || !Number.isFinite(untilPerfMs) || untilPerfMs <= 0) {
    return { skipSync: false, clearGuard: false };
  }
  // 超過守衛期限或時鐘值異常時一律放行並清除，避免播放時鐘永遠卡在起點
  if (!Number.isFinite(nowPerf) || nowPerf >= untilPerfMs) {
    return { skipSync: false, clearGuard: true };
  }
  const safeTolerance = Number.isFinite(toleranceMs) && toleranceMs >= 0 ? toleranceMs : 500;
  if (Number.isFinite(reportedMs) && Math.abs(reportedMs - targetMs) <= safeTolerance) {
    return { skipSync: false, clearGuard: true };
  }
  return { skipSync: true, clearGuard: false };
}
