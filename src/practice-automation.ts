/* 檔案用途：A-B 循環練習自動化純邏輯與顯式 PracticeSessionFSM 狀態機（前導拍緩衝、BPM 退拍換算、自動升速、次數計數／自動停止、休息倒數與 post-rest seek 守衛）。所在層：純邏輯引擎（零 DOM 相依）。主要關聯：beat-engine.ts、app.js、tests/practice-automation.test.ts。 */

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

/* ---------------- 顯式有限狀態機 PracticeSessionFSM（零 DOM 相依） ---------------- */

export const REST_PAUSE_GRACE_MS = 400;
export const REST_DRIFT_THRESHOLD_MS = 500;
export const POST_REST_SEEK_GUARD_MS = 2500;
export const POST_REST_SEEK_TOLERANCE_MS = 500;
export const LOCAL_LOOP_COOLDOWN_MS = 120;
export const YOUTUBE_LOOP_COOLDOWN_MS = 650;

export type PracticeSessionPhase = 'idle' | 'playing' | 'resting' | 'settling_seek';

export interface PracticeLoopRange {
  aMs: number | null;
  bMs: number | null;
}

interface PracticeSessionBase {
  completedReps: number;
  lastLoopJumpPerfMs: number;
  loop: PracticeLoopRange;
  loopEnabled: boolean;
}

/** 待機／暫停狀態：結構上不含任何休息計時或 seek 守衛欄位 */
export interface IdlePracticeState extends PracticeSessionBase {
  phase: 'idle';
}

/** 播放中狀態：僅此狀態（或由 tick 提升的播放中狀態）允許判定循環邊界 */
export interface PlayingPracticeState extends PracticeSessionBase {
  phase: 'playing';
}

/** 休息倒數狀態：集中持有休息期間所需的唯一狀態，避免與 seek 守衛混存 */
export interface RestingPracticeState extends PracticeSessionBase {
  phase: 'resting';
  restStartedPerfMs: number;
  restEndPerfMs: number;
  restSeekTargetMs: number;
  restPendingRate: number | null;
  restPausedAtMs: number;
}

/** 休息後回起點緩衝守衛狀態：阻擋 YouTube seekTo 緩衝期間回報的舊 B 點 */
export interface SettlingSeekPracticeState extends PracticeSessionBase {
  phase: 'settling_seek';
  seekTargetMs: number;
  seekUntilPerfMs: number;
}

export type PracticeSessionState =
  | IdlePracticeState
  | PlayingPracticeState
  | RestingPracticeState
  | SettlingSeekPracticeState;

export type PracticeCancelReason = 'manual' | 'seek' | 'drift' | 'silent';

export type PracticeSessionEvent =
  | {
    type: 'PLAY_START';
    nowPerf: number;
    mode: PracticePlaybackMode;
    reportedMs?: number;
    playbackRate?: number;
  }
  | {
    type: 'PLAYER_PAUSE';
    nowPerf: number;
    reportedMs?: number;
  }
  | {
    type: 'MANUAL_PLAY_PRESS';
    nowPerf: number;
    mode: PracticePlaybackMode;
    reportedMs?: number;
    playbackRate?: number;
  }
  | {
    type: 'MANUAL_PAUSE_PRESS';
    nowPerf: number;
  }
  | {
    type: 'MANUAL_SEEK';
    nowPerf: number;
    targetMs: number;
    isPlaying?: boolean;
  }
  | {
    type: 'TICK';
    nowPerf: number;
    mode: PracticePlaybackMode;
    isPlaying: boolean;
    reportedMs?: number;
    timeMs: number;
    playbackRate: number;
    availableRates?: readonly number[];
    config?: Partial<PracticeConfig>;
    localBpm: number;
  }
  | {
    type: 'REST_TIMEOUT';
    nowPerf: number;
    mode: PracticePlaybackMode;
    reportedMs?: number;
    playbackRate?: number;
    skipped?: boolean;
  }
  | {
    type: 'RATE_OVERRIDE';
  }
  | {
    type: 'SET_LOOP';
    loop: PracticeLoopRange;
    enabled?: boolean;
    cancelRest?: boolean;
    resetReps?: boolean;
  }
  | {
    type: 'SET_LOOP_ENABLED';
    enabled: boolean;
    cancelRestOnDisable?: boolean;
  }
  | {
    type: 'RESET_REPS';
    cancelRest?: boolean;
  }
  | {
    type: 'SWITCH_SONG';
  }
  | {
    type: 'PLAYER_ERROR';
  }
  | {
    type: 'CANCEL_REST';
    reason?: PracticeCancelReason;
    clearSeekGuard?: boolean;
  };

export type PracticeSessionNotice =
  | { kind: 'rest_cancelled_manual' }
  | { kind: 'rest_cancelled_seek' }
  | { kind: 'rest_cancelled_drift' }
  | { kind: 'rest_cancelled_drift_timeout' }
  | { kind: 'rest_resumed_manual'; pendingRate: number | null; nextRep: number }
  | { kind: 'rest_skipped'; nextRep: number }
  | { kind: 'rest_started'; reps: number; restMs: number; pendingRate: number | null }
  | { kind: 'loop_stopped_target'; reps: number; leadInMs: number }
  | { kind: 'loop_ramped'; reps: number; nextRate: number };

export type PracticeSessionEffect =
  | { type: 'CANCEL_REST_TIMER' }
  | { type: 'SCHEDULE_REST_TIMER'; restMs: number }
  | { type: 'PAUSE_PLAYER' }
  | { type: 'PLAY_PLAYER' }
  | { type: 'APPLY_SPEED'; rate: number; announce: boolean }
  | { type: 'SEEK_INTERNAL'; targetMs: number; armPostRestGuard: boolean }
  | { type: 'SYNC_CLOCK_POLICY'; skipSync: boolean }
  | { type: 'NOTICE'; notice: PracticeSessionNotice };

export interface PracticeSessionTransition {
  state: PracticeSessionState;
  effects: PracticeSessionEffect[];
}

/**
 * 正規化 A/B 循環區間，結構上保證當 A 與 B 同時存在時必滿足 0 <= aMs < bMs。
 */
export function sanitizePracticeLoopRange(loop?: Partial<PracticeLoopRange> | null): PracticeLoopRange {
  const rawA = loop?.aMs;
  const rawB = loop?.bMs;
  const aMs = typeof rawA === 'number' && Number.isFinite(rawA) && rawA >= 0 ? rawA : null;
  const bMs = typeof rawB === 'number' && Number.isFinite(rawB) && rawB >= 0 ? rawB : null;
  if (aMs !== null && bMs !== null && aMs >= bMs) {
    return { aMs, bMs: null };
  }
  return { aMs, bMs };
}

/**
 * 建立乾淨的初始練習狀態（預設待機、無任何殘留休息／守衛欄位）。
 */
export function createInitialPracticeSessionState(
  overrides: Partial<PracticeSessionBase> = {},
): IdlePracticeState {
  const loop = sanitizePracticeLoopRange(overrides.loop);
  const canEnable = loop.aMs !== null && loop.bMs !== null;
  const completedReps = Number.isFinite(overrides.completedReps)
    ? Math.max(0, Math.floor(overrides.completedReps as number))
    : 0;
  const lastLoopJumpPerfMs = typeof overrides.lastLoopJumpPerfMs === 'number' && Number.isFinite(overrides.lastLoopJumpPerfMs)
    ? overrides.lastLoopJumpPerfMs
    : Number.NEGATIVE_INFINITY;

  return {
    phase: 'idle',
    completedReps,
    lastLoopJumpPerfMs,
    loop,
    loopEnabled: canEnable && Boolean(overrides.loopEnabled),
  };
}

/**
 * 計算休息暫停期間的 YouTube 偏移取消門檻。
 * 剛呼叫 pauseVideo() 時高倍速可能短暫滑行，緩衝期內放寬門檻避免誤取消休息。
 */
export function getActiveRestDriftThresholdMs(
  restStartedPerfMs: number,
  nowPerf: number,
  playbackRate: number = 1,
): number {
  const safeRate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
  const restElapsedMs = nowPerf - restStartedPerfMs;
  if (restElapsedMs < REST_PAUSE_GRACE_MS) {
    return Math.max(800, Math.round(safeRate * 500));
  }
  return REST_DRIFT_THRESHOLD_MS;
}

function hasPausedRestDrift(
  state: RestingPracticeState,
  reportedMs: number | undefined,
  nowPerf: number,
  playbackRate: number = 1,
): boolean {
  if (typeof reportedMs !== 'number' || !Number.isFinite(reportedMs)) return false;
  return shouldCancelRestOnPausedDrift(
    state.restPausedAtMs,
    reportedMs,
    getActiveRestDriftThresholdMs(state.restStartedPerfMs, nowPerf, playbackRate),
  );
}

function pickBase(state: PracticeSessionState): PracticeSessionBase {
  return {
    completedReps: state.completedReps,
    lastLoopJumpPerfMs: state.lastLoopJumpPerfMs,
    loop: state.loop,
    loopEnabled: state.loopEnabled,
  };
}

function makeIdle(base: PracticeSessionBase): IdlePracticeState {
  return { phase: 'idle', ...base };
}

function makePlaying(base: PracticeSessionBase): PlayingPracticeState {
  return { phase: 'playing', ...base };
}

function makeSettlingSeek(
  base: PracticeSessionBase,
  seekTargetMs: number,
  nowPerf: number,
): SettlingSeekPracticeState {
  return {
    phase: 'settling_seek',
    ...base,
    seekTargetMs: Math.max(0, seekTargetMs),
    seekUntilPerfMs: nowPerf + POST_REST_SEEK_GUARD_MS,
  };
}

function resumeFromRest(
  state: RestingPracticeState,
  nowPerf: number,
  mode: PracticePlaybackMode,
  triggerPlay: boolean,
  noticeKind: 'rest_resumed_manual' | 'rest_skipped' | 'none',
  emitClockPolicy: boolean,
): PracticeSessionTransition {
  const effects: PracticeSessionEffect[] = [{ type: 'CANCEL_REST_TIMER' }];
  const base = pickBase(state);

  if (!state.loopEnabled || state.loop.aMs === null || state.loop.bMs === null) {
    if (triggerPlay) {
      effects.push({ type: 'PLAY_PLAYER' });
    }
    if (emitClockPolicy) effects.push({ type: 'SYNC_CLOCK_POLICY', skipSync: false });
    if (noticeKind === 'rest_resumed_manual') {
      effects.push({
        type: 'NOTICE',
        notice: { kind: 'rest_resumed_manual', pendingRate: state.restPendingRate, nextRep: state.completedReps + 1 },
      });
    } else if (noticeKind === 'rest_skipped') {
      effects.push({ type: 'NOTICE', notice: { kind: 'rest_skipped', nextRep: state.completedReps + 1 } });
    }
    return { state: triggerPlay ? makeIdle(base) : makePlaying(base), effects };
  }

  if (state.restPendingRate !== null) {
    effects.push({ type: 'APPLY_SPEED', rate: state.restPendingRate, announce: false });
  }

  const nextBase: PracticeSessionBase = {
    ...base,
    lastLoopJumpPerfMs: nowPerf,
  };
  const targetMs = Math.max(0, state.restSeekTargetMs);
  const armPostRestGuard = mode === 'youtube';
  effects.push({ type: 'SEEK_INTERNAL', targetMs, armPostRestGuard });
  if (triggerPlay) {
    effects.push({ type: 'PLAY_PLAYER' });
  }
  if (emitClockPolicy) {
    // 已內部 seek 回起點，通知外部不要把播放器尚未更新的舊 B 點覆蓋進平滑時鐘
    effects.push({ type: 'SYNC_CLOCK_POLICY', skipSync: true });
  }
  if (noticeKind === 'rest_resumed_manual') {
    effects.push({
      type: 'NOTICE',
      notice: { kind: 'rest_resumed_manual', pendingRate: state.restPendingRate, nextRep: state.completedReps + 1 },
    });
  } else if (noticeKind === 'rest_skipped') {
    effects.push({ type: 'NOTICE', notice: { kind: 'rest_skipped', nextRep: state.completedReps + 1 } });
  }

  // YouTube 須先進入 settling_seek 擋住舊 B 點；local 則可直接回到 playing 或待 play 事件落地
  const nextState = armPostRestGuard
    ? makeSettlingSeek(nextBase, targetMs, nowPerf)
    : makePlaying(nextBase);
  return { state: nextState, effects };
}

function noticeForCancelReason(reason: PracticeCancelReason | undefined): PracticeSessionNotice | null {
  if (reason === 'manual') return { kind: 'rest_cancelled_manual' };
  if (reason === 'seek') return { kind: 'rest_cancelled_seek' };
  if (reason === 'drift') return { kind: 'rest_cancelled_drift' };
  return null;
}

/**
 * PracticeSessionFSM 純狀態轉移函式：
 * 所有副作用（timer、seek、play/pause、調速、通知、時鐘同步策略）皆以資料形式回傳，
 * 使非法狀態組合在型別層即不可表達，並支援決定性隨機序列 Fuzz 測試。
 */
export function transitionPracticeSession(
  state: PracticeSessionState,
  event: PracticeSessionEvent,
): PracticeSessionTransition {
  switch (event.type) {
    case 'SWITCH_SONG': {
      const effects: PracticeSessionEffect[] = state.phase === 'resting' ? [{ type: 'CANCEL_REST_TIMER' }] : [];
      return { state: createInitialPracticeSessionState(), effects };
    }

    case 'PLAYER_ERROR': {
      if (state.phase === 'resting') {
        return { state: makeIdle(pickBase(state)), effects: [{ type: 'CANCEL_REST_TIMER' }] };
      }
      if (state.phase === 'settling_seek' || state.phase === 'playing') {
        return { state: makeIdle(pickBase(state)), effects: [] };
      }
      return { state, effects: [] };
    }

    case 'CANCEL_REST': {
      if (state.phase === 'resting') {
        const effects: PracticeSessionEffect[] = [{ type: 'CANCEL_REST_TIMER' }];
        const notice = noticeForCancelReason(event.reason);
        if (notice) effects.push({ type: 'NOTICE', notice });
        return { state: makeIdle(pickBase(state)), effects };
      }
      if (event.clearSeekGuard && state.phase === 'settling_seek') {
        return { state: makeIdle(pickBase(state)), effects: [] };
      }
      return { state, effects: [] };
    }

    case 'RATE_OVERRIDE': {
      if (state.phase === 'resting' && state.restPendingRate !== null) {
        return { state: { ...state, restPendingRate: null }, effects: [] };
      }
      return { state, effects: [] };
    }

    case 'RESET_REPS': {
      const base = { ...pickBase(state), completedReps: 0 };
      if (state.phase === 'resting' && event.cancelRest !== false) {
        return { state: makeIdle(base), effects: [{ type: 'CANCEL_REST_TIMER' }] };
      }
      return { state: { ...state, completedReps: 0 }, effects: [] };
    }

    case 'SET_LOOP': {
      const loop = sanitizePracticeLoopRange(event.loop);
      const canEnable = loop.aMs !== null && loop.bMs !== null;
      const requestedEnabled = event.enabled !== undefined ? event.enabled : state.loopEnabled;
      const loopEnabled = canEnable && requestedEnabled;
      const completedReps = event.resetReps ? 0 : state.completedReps;
      const base: PracticeSessionBase = {
        completedReps,
        lastLoopJumpPerfMs: state.lastLoopJumpPerfMs,
        loop,
        loopEnabled,
      };
      const loopChanged = loop.aMs !== state.loop.aMs || loop.bMs !== state.loop.bMs;
      const shouldCancelRest = event.cancelRest !== false || !loopEnabled;
      if (state.phase === 'resting' && shouldCancelRest) {
        return { state: makeIdle(base), effects: [{ type: 'CANCEL_REST_TIMER' }] };
      }
      // 區間改變或關閉循環時清除舊的 settling_seek 守衛，避免等待舊起點而忽略新的 B 點
      if (state.phase === 'settling_seek' && (loopChanged || !loopEnabled)) {
        return { state: makeIdle(base), effects: [{ type: 'SYNC_CLOCK_POLICY', skipSync: false }] };
      }
      return { state: { ...state, ...base }, effects: [] };
    }

    case 'SET_LOOP_ENABLED': {
      const canEnable = state.loop.aMs !== null && state.loop.bMs !== null;
      const loopEnabled = canEnable && event.enabled;
      const base = { ...pickBase(state), loopEnabled };
      if (!loopEnabled && state.phase === 'resting' && event.cancelRestOnDisable !== false) {
        return { state: makeIdle(base), effects: [{ type: 'CANCEL_REST_TIMER' }] };
      }
      if (!loopEnabled && state.phase === 'settling_seek') {
        return { state: makeIdle(base), effects: [{ type: 'SYNC_CLOCK_POLICY', skipSync: false }] };
      }
      return { state: { ...state, loopEnabled }, effects: [] };
    }

    case 'MANUAL_SEEK': {
      const nextPhase = event.isPlaying ? 'playing' : 'idle';
      const base = pickBase(state);
      if (state.phase === 'resting') {
        return {
          state: nextPhase === 'playing' ? makePlaying(base) : makeIdle(base),
          effects: [{ type: 'CANCEL_REST_TIMER' }, { type: 'NOTICE', notice: { kind: 'rest_cancelled_seek' } }],
        };
      }
      if (state.phase === 'settling_seek') {
        return {
          state: nextPhase === 'playing' ? makePlaying(base) : makeIdle(base),
          effects: [],
        };
      }
      return { state, effects: [] };
    }

    case 'MANUAL_PAUSE_PRESS': {
      if (state.phase === 'resting') {
        return {
          state: makeIdle(pickBase(state)),
          effects: [
            { type: 'CANCEL_REST_TIMER' },
            { type: 'PAUSE_PLAYER' },
            { type: 'NOTICE', notice: { kind: 'rest_cancelled_manual' } },
          ],
        };
      }
      if (state.phase === 'playing') {
        return { state: makeIdle(pickBase(state)), effects: [{ type: 'PAUSE_PLAYER' }] };
      }
      // settling_seek 期間保留守衛，避免後續 PAUSED/BUFFERING 事件把舊 B 點寫進平滑時鐘
      return { state, effects: [{ type: 'PAUSE_PLAYER' }] };
    }

    case 'MANUAL_PLAY_PRESS': {
      if (state.phase === 'resting') {
        if (event.mode === 'youtube' && hasPausedRestDrift(state, event.reportedMs, event.nowPerf, event.playbackRate)) {
          return {
            state: makeIdle(pickBase(state)),
            effects: [
              { type: 'CANCEL_REST_TIMER' },
              { type: 'PLAY_PLAYER' },
              { type: 'NOTICE', notice: { kind: 'rest_cancelled_drift' } },
            ],
          };
        }
        return resumeFromRest(state, event.nowPerf, event.mode, true, 'rest_resumed_manual', false);
      }
      return { state, effects: [{ type: 'PLAY_PLAYER' }] };
    }

    case 'PLAY_START': {
      if (state.phase === 'resting') {
        if (event.mode === 'youtube' && hasPausedRestDrift(state, event.reportedMs, event.nowPerf, event.playbackRate)) {
          return {
            state: makePlaying(pickBase(state)),
            effects: [
              { type: 'CANCEL_REST_TIMER' },
              { type: 'SYNC_CLOCK_POLICY', skipSync: false },
              { type: 'NOTICE', notice: { kind: 'rest_cancelled_drift' } },
            ],
          };
        }
        return resumeFromRest(state, event.nowPerf, event.mode, false, 'rest_resumed_manual', true);
      }
      if (state.phase === 'settling_seek') {
        const guard = resolvePostRestSeekGuard({
          targetMs: state.seekTargetMs,
          untilPerfMs: state.seekUntilPerfMs,
          reportedMs: event.reportedMs ?? Number.NaN,
          nowPerf: event.nowPerf,
          toleranceMs: POST_REST_SEEK_TOLERANCE_MS,
        });
        if (guard.clearGuard) {
          return {
            state: makePlaying(pickBase(state)),
            effects: [{ type: 'SYNC_CLOCK_POLICY', skipSync: false }],
          };
        }
        return { state, effects: [{ type: 'SYNC_CLOCK_POLICY', skipSync: true }] };
      }
      if (state.phase === 'idle') {
        return {
          state: makePlaying(pickBase(state)),
          effects: [{ type: 'SYNC_CLOCK_POLICY', skipSync: false }],
        };
      }
      return { state, effects: [{ type: 'SYNC_CLOCK_POLICY', skipSync: false }] };
    }

    case 'PLAYER_PAUSE': {
      if (state.phase === 'settling_seek') {
        const guard = resolvePostRestSeekGuard({
          targetMs: state.seekTargetMs,
          untilPerfMs: state.seekUntilPerfMs,
          reportedMs: event.reportedMs ?? Number.NaN,
          nowPerf: event.nowPerf,
          toleranceMs: POST_REST_SEEK_TOLERANCE_MS,
        });
        if (guard.clearGuard) {
          return {
            state: makeIdle(pickBase(state)),
            effects: [{ type: 'SYNC_CLOCK_POLICY', skipSync: false }],
          };
        }
        return { state, effects: [{ type: 'SYNC_CLOCK_POLICY', skipSync: true }] };
      }
      if (state.phase === 'playing') {
        return {
          state: makeIdle(pickBase(state)),
          effects: [{ type: 'SYNC_CLOCK_POLICY', skipSync: false }],
        };
      }
      // resting 期間本就會收到 pauseVideo() / local.pause() 的通知，不可誤取消休息
      return { state, effects: [{ type: 'SYNC_CLOCK_POLICY', skipSync: false }] };
    }

    case 'REST_TIMEOUT': {
      if (state.phase !== 'resting') {
        return { state, effects: [] };
      }
      if (event.mode === 'youtube' && hasPausedRestDrift(state, event.reportedMs, event.nowPerf, event.playbackRate)) {
        return {
          state: makeIdle(pickBase(state)),
          effects: [
            { type: 'CANCEL_REST_TIMER' },
            { type: 'NOTICE', notice: { kind: 'rest_cancelled_drift_timeout' } },
          ],
        };
      }
      return resumeFromRest(
        state,
        event.nowPerf,
        event.mode,
        true,
        event.skipped ? 'rest_skipped' : 'none',
        false,
      );
    }

    case 'TICK': {
      if (state.phase === 'resting') {
        if (
          event.mode === 'youtube' &&
          !event.isPlaying &&
          typeof event.reportedMs === 'number' &&
          Number.isFinite(event.reportedMs)
        ) {
          if (hasPausedRestDrift(state, event.reportedMs, event.nowPerf, event.playbackRate)) {
            return {
              state: makeIdle(pickBase(state)),
              effects: [
                { type: 'CANCEL_REST_TIMER' },
                { type: 'SYNC_CLOCK_POLICY', skipSync: false },
                { type: 'NOTICE', notice: { kind: 'rest_cancelled_drift' } },
              ],
            };
          }
          // pauseVideo() 剛停下時的滑行緩衝期內更新暫停基準點，避免誤判成手動拖曳
          if (event.nowPerf - state.restStartedPerfMs < REST_PAUSE_GRACE_MS && event.reportedMs !== state.restPausedAtMs) {
            return {
              state: { ...state, restPausedAtMs: event.reportedMs },
              effects: [{ type: 'SYNC_CLOCK_POLICY', skipSync: false }],
            };
          }
        }
        return { state, effects: [{ type: 'SYNC_CLOCK_POLICY', skipSync: false }] };
      }

      if (state.phase === 'settling_seek') {
        const guard = resolvePostRestSeekGuard({
          targetMs: state.seekTargetMs,
          untilPerfMs: state.seekUntilPerfMs,
          reportedMs: event.reportedMs ?? Number.NaN,
          nowPerf: event.nowPerf,
          toleranceMs: POST_REST_SEEK_TOLERANCE_MS,
        });
        if (guard.clearGuard) {
          // 守衛剛解除的同一幀不立即判定 B 點，避免超短循環或逾期放行瞬間重複計數
          const base = pickBase(state);
          return {
            state: event.isPlaying ? makePlaying(base) : makeIdle(base),
            effects: [{ type: 'SYNC_CLOCK_POLICY', skipSync: false }],
          };
        }
        return { state, effects: [{ type: 'SYNC_CLOCK_POLICY', skipSync: true }] };
      }

      const base = pickBase(state);
      const syncedState: IdlePracticeState | PlayingPracticeState = event.isPlaying
        ? (state.phase === 'playing' ? state : makePlaying(base))
        : (state.phase === 'idle' ? state : makeIdle(base));

      const cooldownMs = event.mode === 'local' ? LOCAL_LOOP_COOLDOWN_MS : YOUTUBE_LOOP_COOLDOWN_MS;
      const { aMs, bMs } = state.loop;
      if (
        !event.isPlaying ||
        !state.loopEnabled ||
        aMs === null ||
        bMs === null ||
        bMs <= aMs ||
        !Number.isFinite(event.timeMs) ||
        event.timeMs < bMs ||
        event.nowPerf - state.lastLoopJumpPerfMs <= cooldownMs
      ) {
        return { state: syncedState, effects: [{ type: 'SYNC_CLOCK_POLICY', skipSync: false }] };
      }

      const decision = evaluateLoopBoundary({
        completedReps: state.completedReps,
        config: event.config,
        currentRate: event.playbackRate,
        mode: event.mode,
        availableRates: event.availableRates,
        aMs,
        localBpm: event.localBpm,
      });
      const updatedBase: PracticeSessionBase = {
        ...base,
        completedReps: decision.nextReps,
        lastLoopJumpPerfMs: event.nowPerf,
      };

      if (decision.shouldStop) {
        return {
          state: makeIdle(updatedBase),
          effects: [
            { type: 'SYNC_CLOCK_POLICY', skipSync: false },
            { type: 'PAUSE_PLAYER' },
            { type: 'SEEK_INTERNAL', targetMs: decision.seekTargetMs, armPostRestGuard: false },
            { type: 'NOTICE', notice: { kind: 'loop_stopped_target', reps: decision.nextReps, leadInMs: decision.leadInMs } },
          ],
        };
      }

      if (decision.restMs > 0) {
        const pendingRate = decision.rateChanged ? decision.nextRate : null;
        const pausedAtMs = event.mode === 'youtube' && typeof event.reportedMs === 'number' && Number.isFinite(event.reportedMs)
          ? event.reportedMs
          : bMs;
        return {
          state: {
            phase: 'resting',
            ...updatedBase,
            restStartedPerfMs: event.nowPerf,
            restEndPerfMs: event.nowPerf + decision.restMs,
            restSeekTargetMs: decision.seekTargetMs,
            restPendingRate: pendingRate,
            restPausedAtMs: pausedAtMs,
          },
          effects: [
            { type: 'SYNC_CLOCK_POLICY', skipSync: false },
            { type: 'PAUSE_PLAYER' },
            { type: 'SCHEDULE_REST_TIMER', restMs: decision.restMs },
            { type: 'NOTICE', notice: { kind: 'rest_started', reps: decision.nextReps, restMs: decision.restMs, pendingRate } },
          ],
        };
      }

      const effects: PracticeSessionEffect[] = [{ type: 'SYNC_CLOCK_POLICY', skipSync: false }];
      if (decision.rateChanged) {
        effects.push({ type: 'APPLY_SPEED', rate: decision.nextRate, announce: false });
        effects.push({ type: 'NOTICE', notice: { kind: 'loop_ramped', reps: decision.nextReps, nextRate: decision.nextRate } });
      }
      effects.push({ type: 'SEEK_INTERNAL', targetMs: decision.seekTargetMs, armPostRestGuard: false });
      return { state: makePlaying(updatedBase), effects };
    }
  }
}

/**
 * 輕量 PracticeSessionFSM 包裝器（零 DOM、零計時器副作用）。
 * 呼叫端只需執行 dispatch() 回傳的 effects 並管理單一 setTimeout handle。
 */
export class PracticeSessionFSM {
  private current: PracticeSessionState;

  constructor(initialOverrides: Partial<PracticeSessionBase> = {}) {
    this.current = createInitialPracticeSessionState(initialOverrides);
  }

  getState(): Readonly<PracticeSessionState> {
    return this.current;
  }

  get phase(): PracticeSessionPhase {
    return this.current.phase;
  }

  isResting(): boolean {
    return this.current.phase === 'resting';
  }

  isSettlingSeek(): boolean {
    return this.current.phase === 'settling_seek';
  }

  getPendingRate(): number | null {
    return this.current.phase === 'resting' ? this.current.restPendingRate : null;
  }

  getCompletedReps(): number {
    return this.current.completedReps;
  }

  getRemainingRestMs(nowPerf: number): number {
    if (this.current.phase !== 'resting' || !Number.isFinite(nowPerf)) return 0;
    return Math.max(0, this.current.restEndPerfMs - nowPerf);
  }

  dispatch(event: PracticeSessionEvent): PracticeSessionTransition {
    const result = transitionPracticeSession(this.current, event);
    this.current = result.state;
    return result;
  }

  reset(initialOverrides: Partial<PracticeSessionBase> = {}): void {
    this.current = createInitialPracticeSessionState(initialOverrides);
  }
}
