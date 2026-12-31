/* 檔案用途：測試練習自動化純邏輯與 PracticeSessionFSM 狀態機（前導、升速、守衛、互斥狀態與固定 seed Fuzz 不變量）。所在層：單元測試。主要關聯：src/practice-automation.ts。 */

import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_PRACTICE_CONFIG,
  LOCAL_LOOP_COOLDOWN_MS,
  POST_REST_SEEK_GUARD_MS,
  POST_REST_SEEK_TOLERANCE_MS,
  PracticeSessionFSM,
  REST_DRIFT_THRESHOLD_MS,
  REST_PAUSE_GRACE_MS,
  YOUTUBE_LOOP_COOLDOWN_MS,
  computeEffectiveLeadInMs,
  computeLoopStartMs,
  computeNextRampRate,
  createInitialPracticeSessionState,
  evaluateLoopBoundary,
  formatPracticeBadge,
  getActiveRestDriftThresholdMs,
  resolvePostRestSeekGuard,
  sanitizePracticeLoopRange,
  shouldCancelRestOnPausedDrift,
  transitionPracticeSession,
  type PracticeSessionEvent,
  type PracticeSessionState,
} from '../src/practice-automation.js';

describe('DEFAULT_PRACTICE_CONFIG', () => {
  test('維持預期預設值且不被直接竄改', () => {
    expect(DEFAULT_PRACTICE_CONFIG).toEqual({
      leadInMode: '0',
      restSec: 0,
      stopAfterReps: 0,
      rampEnabled: false,
      rampEveryReps: 2,
      rampStep: 0.05,
      rampMaxRate: 1.0,
    });
    expect(Object.isFrozen(DEFAULT_PRACTICE_CONFIG)).toBe(true);
  });
});

describe('computeEffectiveLeadInMs & computeLoopStartMs', () => {
  test('支援固定秒數與未知模式退回 0', () => {
    expect(computeEffectiveLeadInMs('0', 180)).toBe(0);
    expect(computeEffectiveLeadInMs('500', 180)).toBe(500);
    expect(computeEffectiveLeadInMs('1000', 168)).toBe(1000);
    expect(computeEffectiveLeadInMs('2000', 168)).toBe(2000);
    expect(computeEffectiveLeadInMs('unknown', 180)).toBe(0);
  });

  test('依當地 BPM 換算 Salsa 2 拍與 4 拍預備緩衝（180 與 168 BPM）', () => {
    expect(computeEffectiveLeadInMs('beats-2', 180)).toBe(667);
    expect(computeEffectiveLeadInMs('beats-4', 180)).toBe(1333);
    expect(computeEffectiveLeadInMs('beats-2', 168)).toBe(714);
    expect(computeEffectiveLeadInMs('beats-4', 168)).toBe(1429);
  });

  test('BPM 超出範圍或非數值時安全夾緊／退回 180 BPM', () => {
    expect(computeEffectiveLeadInMs('beats-2', 30)).toBe(2000); // clamped to 60 BPM
    expect(computeEffectiveLeadInMs('beats-2', 400)).toBe(462); // clamped to 260 BPM
    expect(computeEffectiveLeadInMs('beats-4', Number.NaN)).toBe(1333);
  });

  test('computeLoopStartMs 在 aMs 小於 leadInMs 時夾緊為 0', () => {
    expect(computeLoopStartMs(10_000, 1333)).toBe(8667);
    expect(computeLoopStartMs(500, 2000)).toBe(0);
    expect(computeLoopStartMs(0, 1000)).toBe(0);
    expect(computeLoopStartMs(4000, -500)).toBe(4000);
  });
});

describe('computeNextRampRate', () => {
  test('未啟用、次數為 0 或未達間隔時不升速', () => {
    expect(computeNextRampRate({
      currentRate: 0.75,
      completedReps: 2,
      config: { rampEnabled: false, rampEveryReps: 2, rampStep: 0.05, rampMaxRate: 1.0 },
      mode: 'local',
    })).toEqual({ nextRate: 0.75, changed: false });

    expect(computeNextRampRate({
      currentRate: 0.75,
      completedReps: 0,
      config: { rampEnabled: true, rampEveryReps: 1, rampStep: 0.05, rampMaxRate: 1.0 },
      mode: 'local',
    })).toEqual({ nextRate: 0.75, changed: false });

    expect(computeNextRampRate({
      currentRate: 0.75,
      completedReps: 3,
      config: { rampEnabled: true, rampEveryReps: 2, rampStep: 0.05, rampMaxRate: 1.0 },
      mode: 'local',
    })).toEqual({ nextRate: 0.75, changed: false });
  });

  test('local 模式連續升速並四捨五入至小數點兩位與夾緊上限', () => {
    expect(computeNextRampRate({
      currentRate: 0.75,
      completedReps: 2,
      config: { rampEnabled: true, rampEveryReps: 2, rampStep: 0.05, rampMaxRate: 1.0 },
      mode: 'local',
    })).toEqual({ nextRate: 0.8, changed: true });

    expect(computeNextRampRate({
      currentRate: 0.85,
      completedReps: 4,
      config: { rampEnabled: true, rampEveryReps: 2, rampStep: 0.1, rampMaxRate: 1.0 },
      mode: 'local',
    })).toEqual({ nextRate: 0.95, changed: true });

    // 接近上限時精準停在 rampMaxRate
    expect(computeNextRampRate({
      currentRate: 0.9,
      completedReps: 2,
      config: { rampEnabled: true, rampEveryReps: 2, rampStep: 0.25, rampMaxRate: 0.95 },
      mode: 'local',
    })).toEqual({ nextRate: 0.95, changed: true });

    // 已達上限不再升速
    expect(computeNextRampRate({
      currentRate: 1.0,
      completedReps: 2,
      config: { rampEnabled: true, rampEveryReps: 2, rampStep: 0.05, rampMaxRate: 1.0 },
      mode: 'local',
    })).toEqual({ nextRate: 1.0, changed: false });

    // 硬上限不超過 2.0×
    expect(computeNextRampRate({
      currentRate: 1.9,
      completedReps: 1,
      config: { rampEnabled: true, rampEveryReps: 1, rampStep: 0.25, rampMaxRate: 2.5 },
      mode: 'local',
    })).toEqual({ nextRate: 2.0, changed: true });
  });

  test('youtube 模式跳至下一個離散可用倍速，避免被 +0.05× 卡住', () => {
    const ytRates = [1.5, 0.5, 1, 0.75, 1.25, 0.75];

    expect(computeNextRampRate({
      currentRate: 0.75,
      completedReps: 2,
      config: { rampEnabled: true, rampEveryReps: 2, rampStep: 0.05, rampMaxRate: 1.0 },
      mode: 'youtube',
      availableRates: ytRates,
    })).toEqual({ nextRate: 1, changed: true });

    // 上限 0.90 時沒有可用離散檔位大於 0.75 且 <= 0.90
    expect(computeNextRampRate({
      currentRate: 0.75,
      completedReps: 2,
      config: { rampEnabled: true, rampEveryReps: 2, rampStep: 0.05, rampMaxRate: 0.9 },
      mode: 'youtube',
      availableRates: ytRates,
    })).toEqual({ nextRate: 0.75, changed: false });

    // 上限 1.25 時從 1.0 升到 1.25
    expect(computeNextRampRate({
      currentRate: 1,
      completedReps: 4,
      config: { rampEnabled: true, rampEveryReps: 2, rampStep: 0.05, rampMaxRate: 1.25 },
      mode: 'youtube',
      availableRates: ytRates,
    })).toEqual({ nextRate: 1.25, changed: true });
  });
});

describe('evaluateLoopBoundary', () => {
  test('無限循環模式會累計遍數、計算休息毫秒與 BPM 退拍起點並升速', () => {
    const res = evaluateLoopBoundary({
      completedReps: 1,
      config: {
        leadInMode: 'beats-4',
        restSec: 2,
        stopAfterReps: 0,
        rampEnabled: true,
        rampEveryReps: 2,
        rampStep: 0.05,
        rampMaxRate: 1.0,
      },
      currentRate: 0.85,
      mode: 'local',
      aMs: 12_000,
      localBpm: 168,
    });

    expect(res).toEqual({
      nextReps: 2,
      shouldStop: false,
      restMs: 2000,
      nextRate: 0.9,
      rateChanged: true,
      leadInMs: 1429,
      seekTargetMs: 10_571,
    });
  });

  test('達成 stopAfterReps 時精準停止，不休息且不再升速', () => {
    const res = evaluateLoopBoundary({
      completedReps: 3,
      config: {
        leadInMode: 'beats-2',
        restSec: 3,
        stopAfterReps: 4,
        rampEnabled: true,
        rampEveryReps: 2,
        rampStep: 0.05,
        rampMaxRate: 1.0,
      },
      currentRate: 0.8,
      mode: 'local',
      aMs: 500,
      localBpm: 180,
    });

    expect(res).toEqual({
      nextReps: 4,
      shouldStop: true,
      restMs: 0,
      nextRate: 0.8,
      rateChanged: false,
      leadInMs: 667,
      seekTargetMs: 0,
    });
  });
});

describe('formatPracticeBadge', () => {
  test('依閒置、休息倒數、目標次數與無限練習輸出精簡文字', () => {
    expect(formatPracticeBadge({
      completedReps: 0,
      stopAfterReps: 0,
      restingRemainingMs: 0,
      loopEnabled: false,
    })).toBe('');

    expect(formatPracticeBadge({
      completedReps: 0,
      stopAfterReps: 0,
      restingRemainingMs: 0,
      loopEnabled: true,
    })).toBe('');

    expect(formatPracticeBadge({
      completedReps: 0,
      stopAfterReps: 10,
      restingRemainingMs: 0,
      loopEnabled: false,
    })).toBe('');

    expect(formatPracticeBadge({
      completedReps: 0,
      stopAfterReps: 10,
      restingRemainingMs: 0,
      loopEnabled: true,
    })).toBe('第 0/10 遍');

    expect(formatPracticeBadge({
      completedReps: 3,
      stopAfterReps: 10,
      restingRemainingMs: 0,
      loopEnabled: true,
    })).toBe('第 3/10 遍');

    expect(formatPracticeBadge({
      completedReps: 4,
      stopAfterReps: 0,
      restingRemainingMs: 0,
      loopEnabled: true,
    })).toBe('已練 4 遍');

    expect(formatPracticeBadge({
      completedReps: 4,
      stopAfterReps: 0,
      restingRemainingMs: 0,
      loopEnabled: false,
    })).toBe('已練 4 遍');

    expect(formatPracticeBadge({
      completedReps: 4,
      stopAfterReps: 10,
      restingRemainingMs: 1800,
      loopEnabled: true,
    })).toBe('休息 1.8s → 第 5 遍');
  });
});

describe('shouldCancelRestOnPausedDrift', () => {
  test('前後偏移未達門檻時不取消，達門檻（含等於）時回傳 true', () => {
    expect(shouldCancelRestOnPausedDrift(10_000, 10_000)).toBe(false);
    expect(shouldCancelRestOnPausedDrift(10_000, 10_499)).toBe(false);
    expect(shouldCancelRestOnPausedDrift(10_000, 9_501)).toBe(false);
    expect(shouldCancelRestOnPausedDrift(10_000, 10_500)).toBe(true);
    expect(shouldCancelRestOnPausedDrift(10_000, 9_500)).toBe(true);
    expect(shouldCancelRestOnPausedDrift(10_000, 14_000)).toBe(true);
    expect(shouldCancelRestOnPausedDrift(10_000, 2_000)).toBe(true);
  });

  test('支援自訂門檻且非有限數值時安全回傳 false', () => {
    expect(shouldCancelRestOnPausedDrift(10_000, 10_250, 250)).toBe(true);
    expect(shouldCancelRestOnPausedDrift(10_000, 10_249, 250)).toBe(false);
    expect(shouldCancelRestOnPausedDrift(10_000, 10_600, 800)).toBe(false);
    expect(shouldCancelRestOnPausedDrift(10_000, 10_000, 0)).toBe(true);
    // 無效門檻退回預設 500ms
    expect(shouldCancelRestOnPausedDrift(10_000, 10_499, -10)).toBe(false);
    expect(shouldCancelRestOnPausedDrift(10_000, 10_500, Number.NaN)).toBe(true);
    // 非有限時間值不可誤觸發取消
    expect(shouldCancelRestOnPausedDrift(Number.NaN, 10_000)).toBe(false);
    expect(shouldCancelRestOnPausedDrift(10_000, Number.NaN)).toBe(false);
    expect(shouldCancelRestOnPausedDrift(10_000, Number.POSITIVE_INFINITY)).toBe(false);
    expect(shouldCancelRestOnPausedDrift(Number.NEGATIVE_INFINITY, 10_000)).toBe(false);
    expect(shouldCancelRestOnPausedDrift(undefined as unknown as number, 10_000)).toBe(false);
  });
});

describe('resolvePostRestSeekGuard', () => {
  test('守衛未啟用時直接放行且不需清除', () => {
    expect(resolvePostRestSeekGuard({
      targetMs: Number.NaN,
      untilPerfMs: 0,
      reportedMs: 20_000,
      nowPerf: 1_000,
    })).toEqual({ skipSync: false, clearGuard: false });

    expect(resolvePostRestSeekGuard({
      targetMs: 10_000,
      untilPerfMs: 0,
      reportedMs: 20_000,
      nowPerf: 1_000,
    })).toEqual({ skipSync: false, clearGuard: false });
  });

  test('守衛期間忽略遠離起點的舊 B 點與非有限時間戳，抵達目標（含 target=0）後立即放行並清除', () => {
    expect(resolvePostRestSeekGuard({
      targetMs: 10_000,
      untilPerfMs: 3_500,
      reportedMs: 20_000,
      nowPerf: 1_800,
    })).toEqual({ skipSync: true, clearGuard: false });

    // 短循環（例如 10000 -> 10800）在預設 500ms 容差內仍能擋住舊 B 點
    expect(resolvePostRestSeekGuard({
      targetMs: 10_000,
      untilPerfMs: 3_500,
      reportedMs: 10_800,
      nowPerf: 1_800,
    })).toEqual({ skipSync: true, clearGuard: false });

    expect(resolvePostRestSeekGuard({
      targetMs: 10_000,
      untilPerfMs: 3_500,
      reportedMs: 10_501,
      nowPerf: 1_800,
    })).toEqual({ skipSync: true, clearGuard: false });

    // 非有限時間戳在期限內不可誤當作 0 覆蓋時鐘
    expect(resolvePostRestSeekGuard({
      targetMs: 10_000,
      untilPerfMs: 3_500,
      reportedMs: Number.NaN,
      nowPerf: 1_800,
    })).toEqual({ skipSync: true, clearGuard: false });

    expect(resolvePostRestSeekGuard({
      targetMs: 10_000,
      untilPerfMs: 3_500,
      reportedMs: Number.POSITIVE_INFINITY,
      nowPerf: 1_800,
    })).toEqual({ skipSync: true, clearGuard: false });

    // 抵達目標容差範圍（含等於邊界）即清除並允許同步
    expect(resolvePostRestSeekGuard({
      targetMs: 10_000,
      untilPerfMs: 3_500,
      reportedMs: 10_500,
      nowPerf: 1_800,
    })).toEqual({ skipSync: false, clearGuard: true });

    expect(resolvePostRestSeekGuard({
      targetMs: 10_000,
      untilPerfMs: 3_500,
      reportedMs: 9_500,
      nowPerf: 1_800,
    })).toEqual({ skipSync: false, clearGuard: true });

    // 前導夾緊到 0ms 時仍正常生效
    expect(resolvePostRestSeekGuard({
      targetMs: 0,
      untilPerfMs: 3_500,
      reportedMs: 8_000,
      nowPerf: 1_200,
    })).toEqual({ skipSync: true, clearGuard: false });

    expect(resolvePostRestSeekGuard({
      targetMs: 0,
      untilPerfMs: 3_500,
      reportedMs: 120,
      nowPerf: 1_200,
    })).toEqual({ skipSync: false, clearGuard: true });
  });

  test('超過守衛期限、nowPerf 無效或自訂／無效容差時安全放行', () => {
    expect(resolvePostRestSeekGuard({
      targetMs: 10_000,
      untilPerfMs: 3_500,
      reportedMs: 20_000,
      nowPerf: 3_500,
    })).toEqual({ skipSync: false, clearGuard: true });

    expect(resolvePostRestSeekGuard({
      targetMs: 10_000,
      untilPerfMs: 3_500,
      reportedMs: 20_000,
      nowPerf: 4_000,
    })).toEqual({ skipSync: false, clearGuard: true });

    expect(resolvePostRestSeekGuard({
      targetMs: 10_000,
      untilPerfMs: 3_500,
      reportedMs: 20_000,
      nowPerf: Number.NaN,
    })).toEqual({ skipSync: false, clearGuard: true });

    expect(resolvePostRestSeekGuard({
      targetMs: 10_000,
      untilPerfMs: 3_500,
      reportedMs: 10_250,
      nowPerf: 1_800,
      toleranceMs: 200,
    })).toEqual({ skipSync: true, clearGuard: false });

    expect(resolvePostRestSeekGuard({
      targetMs: 10_000,
      untilPerfMs: 3_500,
      reportedMs: 10_499,
      nowPerf: 1_800,
      toleranceMs: -1,
    })).toEqual({ skipSync: false, clearGuard: true });
  });
});

/* ---------------- PracticeSessionFSM 狀態機與固定 seed Fuzz 測試 ---------------- */

const BASE_KEYS = ['completedReps', 'lastLoopJumpPerfMs', 'loop', 'loopEnabled', 'phase'];
const REST_KEYS = [
  ...BASE_KEYS,
  'restEndPerfMs',
  'restPausedAtMs',
  'restPendingRate',
  'restSeekTargetMs',
  'restStartedPerfMs',
];
const SEEK_KEYS = [...BASE_KEYS, 'seekTargetMs', 'seekUntilPerfMs'];

function assertSessionInvariants(state: PracticeSessionState): void {
  const { aMs, bMs } = state.loop;
  if (aMs !== null) {
    expect(Number.isFinite(aMs) && aMs >= 0).toBe(true);
  }
  if (bMs !== null) {
    expect(Number.isFinite(bMs) && bMs >= 0).toBe(true);
  }
  if (aMs !== null && bMs !== null) {
    expect(aMs).toBeLessThan(bMs);
  } else {
    expect(state.loopEnabled).toBe(false);
  }
  expect(Number.isInteger(state.completedReps) && state.completedReps >= 0).toBe(true);

  const keys = Object.keys(state).sort();
  if (state.phase === 'idle' || state.phase === 'playing') {
    expect(keys).toEqual(BASE_KEYS);
  } else if (state.phase === 'resting') {
    expect(keys).toEqual(REST_KEYS.slice().sort());
    expect(Number.isFinite(state.restStartedPerfMs)).toBe(true);
    expect(Number.isFinite(state.restEndPerfMs)).toBe(true);
    expect(state.restEndPerfMs).toBeGreaterThan(state.restStartedPerfMs);
    expect(Number.isFinite(state.restSeekTargetMs) && state.restSeekTargetMs >= 0).toBe(true);
    expect(
      state.restPendingRate === null ||
      (Number.isFinite(state.restPendingRate) && state.restPendingRate > 0),
    ).toBe(true);
  } else {
    expect(state.phase).toBe('settling_seek');
    expect(keys).toEqual(SEEK_KEYS.slice().sort());
    expect(Number.isFinite(state.seekTargetMs) && state.seekTargetMs >= 0).toBe(true);
    expect(Number.isFinite(state.seekUntilPerfMs) && state.seekUntilPerfMs > 0).toBe(true);
  }
}

/** 固定 seed 的決定性偽隨機數產生器（Mulberry32） */
function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('PracticeSessionFSM 確定性轉移契約', () => {
  test('sanitizePracticeLoopRange 與初始狀態會攔截非法區間與未完整開關', () => {
    expect(sanitizePracticeLoopRange({ aMs: 10_000, bMs: 10_000 })).toEqual({ aMs: 10_000, bMs: null });
    expect(sanitizePracticeLoopRange({ aMs: 12_000, bMs: 8_000 })).toEqual({ aMs: 12_000, bMs: null });
    expect(sanitizePracticeLoopRange({ aMs: -500, bMs: Number.NaN })).toEqual({ aMs: null, bMs: null });
    expect(sanitizePracticeLoopRange({ aMs: 4_000, bMs: 9_000 })).toEqual({ aMs: 4_000, bMs: 9_000 });

    const init = createInitialPracticeSessionState({
      loop: { aMs: 10_000, bMs: 5_000 },
      loopEnabled: true,
      completedReps: -3,
    });
    expect(init.phase).toBe('idle');
    expect(init.loop).toEqual({ aMs: 10_000, bMs: null });
    expect(init.loopEnabled).toBe(false);
    expect(init.completedReps).toBe(0);
    assertSessionInvariants(init);
  });

  test('YouTube 完整流程：播放抵達 B → 休息（忽略 pause 回音）→ 逾時進入 settling_seek → 擋舊 B → 抵達起點清除', () => {
    const fsm = new PracticeSessionFSM({
      loop: { aMs: 10_000, bMs: 18_000 },
      loopEnabled: true,
    });
    expect(fsm.dispatch({ type: 'PLAY_START', nowPerf: 100, mode: 'youtube', reportedMs: 10_000 }).state.phase).toBe('playing');

    const hitB = fsm.dispatch({
      type: 'TICK',
      nowPerf: 1_000,
      mode: 'youtube',
      isPlaying: true,
      reportedMs: 18_050,
      timeMs: 18_050,
      playbackRate: 0.75,
      availableRates: [0.5, 0.75, 1],
      config: { restSec: 2, rampEnabled: true, rampEveryReps: 1, rampMaxRate: 1, leadInMode: '0' },
      localBpm: 180,
    });
    expect(hitB.state.phase).toBe('resting');
    expect(hitB.state.completedReps).toBe(1);
    expect(fsm.getPendingRate()).toBe(1);
    expect(fsm.getRemainingRestMs(1_500)).toBe(1_500);
    expect(hitB.effects).toEqual([
      { type: 'SYNC_CLOCK_POLICY', skipSync: false },
      { type: 'PAUSE_PLAYER' },
      { type: 'SCHEDULE_REST_TIMER', restMs: 2_000 },
      { type: 'NOTICE', notice: { kind: 'rest_started', reps: 1, restMs: 2_000, pendingRate: 1 } },
    ]);
    assertSessionInvariants(hitB.state);

    // pauseVideo() 引發的 PAUSED 事件不可取消休息
    expect(fsm.dispatch({ type: 'PLAYER_PAUSE', nowPerf: 1_020, reportedMs: 18_060 }).state.phase).toBe('resting');

    // 休息結束 → 套速、內部 seek 回起點、進入 settling_seek
    const timeout = fsm.dispatch({ type: 'REST_TIMEOUT', nowPerf: 3_000, mode: 'youtube', reportedMs: 18_060 });
    expect(timeout.state.phase).toBe('settling_seek');
    expect(timeout.state.completedReps).toBe(1);
    expect(timeout.effects).toEqual([
      { type: 'CANCEL_REST_TIMER' },
      { type: 'APPLY_SPEED', rate: 1, announce: false },
      { type: 'SEEK_INTERNAL', targetMs: 10_000, armPostRestGuard: true },
      { type: 'PLAY_PLAYER' },
    ]);
    assertSessionInvariants(timeout.state);

    // 緩衝期間 YouTube 回報 BUFFERING(PAUSE) 與舊 B 點時，仍維持 settling_seek 並要求略過 sync
    const buf = fsm.dispatch({ type: 'PLAYER_PAUSE', nowPerf: 3_150, reportedMs: 18_060 });
    expect(buf.state.phase).toBe('settling_seek');
    expect(buf.effects).toEqual([{ type: 'SYNC_CLOCK_POLICY', skipSync: true }]);

    // 緩衝超過冷卻時間仍回報舊 B 點 → 不可重複計數
    const staleTick = fsm.dispatch({
      type: 'TICK',
      nowPerf: 3_000 + YOUTUBE_LOOP_COOLDOWN_MS + 200,
      mode: 'youtube',
      isPlaying: true,
      reportedMs: 18_060,
      timeMs: 18_060,
      playbackRate: 1,
      availableRates: [0.5, 0.75, 1],
      config: { restSec: 2 },
      localBpm: 180,
    });
    expect(staleTick.state.phase).toBe('settling_seek');
    expect(staleTick.state.completedReps).toBe(1);
    expect(staleTick.effects).toEqual([{ type: 'SYNC_CLOCK_POLICY', skipSync: true }]);

    // 抵達起點容差內 → 解除守衛並回到 playing
    const arrived = fsm.dispatch({
      type: 'PLAY_START',
      nowPerf: 3_900,
      mode: 'youtube',
      reportedMs: 10_120,
    });
    expect(arrived.state.phase).toBe('playing');
    expect(arrived.state.completedReps).toBe(1);
    expect(arrived.effects).toEqual([{ type: 'SYNC_CLOCK_POLICY', skipSync: false }]);
    assertSessionInvariants(arrived.state);
  });

  test('手動按 Play 與重複 onStateChange(1) 不重複計數，且 RATE_OVERRIDE 僅取消待升速不取消休息', () => {
    const fsm = new PracticeSessionFSM({ loop: { aMs: 5_000, bMs: 12_000 }, loopEnabled: true });
    fsm.dispatch({
      type: 'TICK',
      nowPerf: 100,
      mode: 'youtube',
      isPlaying: true,
      reportedMs: 12_000,
      timeMs: 12_000,
      playbackRate: 0.75,
      availableRates: [0.5, 0.75, 1],
      config: { restSec: 3, rampEnabled: true, rampEveryReps: 1, rampMaxRate: 1 },
      localBpm: 180,
    });
    expect(fsm.isResting()).toBe(true);
    expect(fsm.getPendingRate()).toBe(1);

    fsm.dispatch({ type: 'RATE_OVERRIDE' });
    expect(fsm.isResting()).toBe(true);
    expect(fsm.getPendingRate()).toBeNull();

    const press = fsm.dispatch({ type: 'MANUAL_PLAY_PRESS', nowPerf: 1_000, mode: 'youtube', reportedMs: 12_000 });
    expect(press.state.phase).toBe('settling_seek');
    expect(press.state.completedReps).toBe(1);
    expect(press.effects.some((e) => e.type === 'APPLY_SPEED')).toBe(false);
    expect(press.effects.some((e) => e.type === 'SEEK_INTERNAL')).toBe(true);

    // 緊接著來的 onStateChange(1) 帶舊 B 點不可重複跳轉或累計遍數
    const echo = fsm.dispatch({ type: 'PLAY_START', nowPerf: 1_050, mode: 'youtube', reportedMs: 12_000 });
    expect(echo.state.phase).toBe('settling_seek');
    expect(echo.state.completedReps).toBe(1);
    expect(echo.effects).toEqual([{ type: 'SYNC_CLOCK_POLICY', skipSync: true }]);
  });

  test('暫停休息期間 YouTube 滑行緩衝內更新基準，逾時／拖曳達門檻必取消休息不續播', () => {
    const fsm = new PracticeSessionFSM({ loop: { aMs: 4_000, bMs: 10_000 }, loopEnabled: true });
    fsm.dispatch({
      type: 'TICK',
      nowPerf: 1_000,
      mode: 'youtube',
      isPlaying: true,
      reportedMs: 10_000,
      timeMs: 10_000,
      playbackRate: 2.0,
      config: { restSec: 4 },
      localBpm: 180,
    });

    // 2.0x 在 400ms 緩衝期內門檻為 max(800, 1000)=1000，滑行 600ms 應更新基準而不取消
    const coast = fsm.dispatch({
      type: 'TICK',
      nowPerf: 1_000 + REST_PAUSE_GRACE_MS - 100,
      mode: 'youtube',
      isPlaying: false,
      reportedMs: 10_600,
      timeMs: 10_600,
      playbackRate: 2.0,
      config: { restSec: 4 },
      localBpm: 180,
    });
    expect(coast.state.phase).toBe('resting');
    if (coast.state.phase === 'resting') {
      expect(coast.state.restPausedAtMs).toBe(10_600);
    }

    // 過緩衝期後手動拖曳 500ms → 立即取消休息，不得 seek 回 A 或續播
    const drift = fsm.dispatch({
      type: 'TICK',
      nowPerf: 1_000 + REST_PAUSE_GRACE_MS + 100,
      mode: 'youtube',
      isPlaying: false,
      reportedMs: 10_600 + REST_DRIFT_THRESHOLD_MS,
      timeMs: 10_600 + REST_DRIFT_THRESHOLD_MS,
      playbackRate: 2.0,
      config: { restSec: 4 },
      localBpm: 180,
    });
    expect(drift.state.phase).toBe('idle');
    expect(drift.effects).toEqual([
      { type: 'CANCEL_REST_TIMER' },
      { type: 'SYNC_CLOCK_POLICY', skipSync: false },
      { type: 'NOTICE', notice: { kind: 'rest_cancelled_drift' } },
    ]);

    // 背景分頁節流導致直到 REST_TIMEOUT 才偵測到拖曳
    fsm.dispatch({ type: 'SET_LOOP', loop: { aMs: 4_000, bMs: 10_000 }, enabled: true });
    fsm.dispatch({
      type: 'TICK',
      nowPerf: 2_000,
      mode: 'youtube',
      isPlaying: true,
      reportedMs: 10_000,
      timeMs: 10_000,
      playbackRate: 1,
      config: { restSec: 2 },
      localBpm: 180,
    });
    const timeoutDrift = fsm.dispatch({
      type: 'REST_TIMEOUT',
      nowPerf: 4_000,
      mode: 'youtube',
      reportedMs: 15_000,
      playbackRate: 1,
    });
    expect(timeoutDrift.state.phase).toBe('idle');
    expect(timeoutDrift.effects).toEqual([
      { type: 'CANCEL_REST_TIMER' },
      { type: 'NOTICE', notice: { kind: 'rest_cancelled_drift_timeout' } },
    ]);
  });

  test('guard 逾期放行的同一幀不觸發邊界；SWITCH_SONG 與 PLAYER_ERROR 清空殘留狀態', () => {
    const fsm = new PracticeSessionFSM({ loop: { aMs: 5_000, bMs: 10_000 }, loopEnabled: true });
    fsm.dispatch({
      type: 'TICK',
      nowPerf: 500,
      mode: 'youtube',
      isPlaying: true,
      reportedMs: 10_000,
      timeMs: 10_000,
      playbackRate: 1,
      config: { restSec: 1 },
      localBpm: 180,
    });
    fsm.dispatch({ type: 'REST_TIMEOUT', nowPerf: 1_500, mode: 'youtube', reportedMs: 10_000 });
    expect(fsm.isSettlingSeek()).toBe(true);

    // 守衛剛好到期時即使 timeMs >= bMs 也不在這一幀重複計數
    const expireTick = fsm.dispatch({
      type: 'TICK',
      nowPerf: 1_500 + POST_REST_SEEK_GUARD_MS,
      mode: 'youtube',
      isPlaying: true,
      reportedMs: 10_000,
      timeMs: 10_000,
      playbackRate: 1,
      config: { restSec: 1 },
      localBpm: 180,
    });
    expect(expireTick.state.phase).toBe('playing');
    expect(expireTick.state.completedReps).toBe(1);
    expect(expireTick.effects).toEqual([{ type: 'SYNC_CLOCK_POLICY', skipSync: false }]);

    // local 模式無 restMs 的冷卻驗證
    const local = new PracticeSessionFSM({ loop: { aMs: 2_000, bMs: 6_000 }, loopEnabled: true });
    expect(local.dispatch({
      type: 'TICK',
      nowPerf: 50, // 驗證初始 lastLoopJumpPerfMs 為 -Infinity，不會因啟動時間小而漏跳第一次
      mode: 'local',
      isPlaying: true,
      timeMs: 6_100,
      playbackRate: 1,
      config: { restSec: 0 },
      localBpm: 180,
    }).state.completedReps).toBe(1);
    expect(local.dispatch({
      type: 'TICK',
      nowPerf: 50 + LOCAL_LOOP_COOLDOWN_MS,
      mode: 'local',
      isPlaying: true,
      timeMs: 6_100,
      playbackRate: 1,
      config: { restSec: 0 },
      localBpm: 180,
    }).state.completedReps).toBe(1);

    // PLAYER_ERROR 取消休息；SWITCH_SONG 重置所有欄位
    fsm.dispatch({ type: 'SET_LOOP', loop: { aMs: 5_000, bMs: 10_000 }, enabled: true });
    fsm.dispatch({
      type: 'TICK',
      nowPerf: 6_000,
      mode: 'youtube',
      isPlaying: true,
      reportedMs: 10_000,
      timeMs: 10_000,
      playbackRate: 1,
      config: { restSec: 3 },
      localBpm: 180,
    });
    expect(fsm.dispatch({ type: 'PLAYER_ERROR' }).effects).toEqual([{ type: 'CANCEL_REST_TIMER' }]);
    expect(fsm.phase).toBe('idle');

    const switched = fsm.dispatch({ type: 'SWITCH_SONG' });
    expect(switched.state.phase).toBe('idle');
    expect(switched.state.completedReps).toBe(0);
    expect(switched.state.loop).toEqual({ aMs: null, bMs: null });
    expect(switched.state.loopEnabled).toBe(false);
    assertSessionInvariants(switched.state);
  });

  test('固定 seed 隨機動作序列 Fuzz 測試：全步驟滿足五大關鍵不變量且涵蓋所有狀態', () => {
    const seeds = [0x1a2b3c4d, 0xdeadbeef, 0x20270101];
    const seenPhases = new Set<string>();
    let driftCancels = 0;
    let seekGuardBlocks = 0;
    let repIncrements = 0;

    for (const seed of seeds) {
      const rand = createSeededRng(seed);
      let state: PracticeSessionState = createInitialPracticeSessionState({
        loop: { aMs: 4_000, bMs: 10_000 },
        loopEnabled: true,
      });
      let nowPerf = 1_000;
      let isPlaying = false;

      for (let step = 0; step < 600; step += 1) {
        nowPerf += Math.floor(rand() * 900);
        const mode = rand() < 0.7 ? 'youtube' : 'local';
        const playbackRate = [0.5, 0.75, 1, 1.25, 1.5, 2][Math.floor(rand() * 6)];
        const prevState = state;
        const roll = rand();

        let event: PracticeSessionEvent;
        let reportedMs: number | undefined;

        if (roll < 0.08) {
          const baseMs = prevState.phase === 'settling_seek'
            ? prevState.seekTargetMs
            : (prevState.loop.bMs ?? 8_000);
          reportedMs = rand() < 0.4 ? baseMs + 2_500 : (rand() < 0.5 ? Number.NaN : baseMs + 80);
          event = { type: 'PLAY_START', nowPerf, mode, reportedMs, playbackRate };
          isPlaying = true;
        } else if (roll < 0.14) {
          reportedMs = rand() < 0.5 ? (prevState.loop.bMs ?? 8_000) + 1_000 : Number.NaN;
          event = { type: 'PLAYER_PAUSE', nowPerf, reportedMs };
          isPlaying = false;
        } else if (roll < 0.20) {
          reportedMs = prevState.phase === 'resting' && rand() < 0.35
            ? (Number.isFinite(prevState.restPausedAtMs) ? prevState.restPausedAtMs : 10_000) + 1_800
            : (prevState.loop.bMs ?? 8_000);
          event = { type: 'MANUAL_PLAY_PRESS', nowPerf, mode, reportedMs, playbackRate };
        } else if (roll < 0.24) {
          event = { type: 'MANUAL_PAUSE_PRESS', nowPerf };
          isPlaying = false;
        } else if (roll < 0.30) {
          event = { type: 'MANUAL_SEEK', nowPerf, targetMs: Math.floor(rand() * 20_000), isPlaying };
        } else if (roll < 0.62) {
          // TICK：刻意製造到達 B 點、暫停拖曳、延遲舊 B 點與 NaN 時間戳
          let timeMs = Math.floor(rand() * 14_000);
          if (prevState.loop.bMs !== null && rand() < 0.55) {
            timeMs = prevState.loop.bMs + Math.floor(rand() * 800);
          }
          if (prevState.phase === 'resting' && mode === 'youtube' && rand() < 0.5) {
            isPlaying = false;
            const anchor = Number.isFinite(prevState.restPausedAtMs) ? prevState.restPausedAtMs : 10_000;
            reportedMs = rand() < 0.55 ? anchor + 1_500 : anchor + 120;
          } else if (prevState.phase === 'settling_seek' && rand() < 0.65) {
            reportedMs = rand() < 0.5 ? prevState.seekTargetMs + 3_000 : Number.NaN;
          } else if (rand() < 0.1) {
            reportedMs = Number.NaN;
          } else {
            reportedMs = timeMs;
          }
          event = {
            type: 'TICK',
            nowPerf,
            mode,
            isPlaying,
            reportedMs,
            timeMs,
            playbackRate,
            availableRates: [0.5, 0.75, 1, 1.25, 1.5, 2],
            config: {
              leadInMode: rand() < 0.3 ? 'beats-2' : '0',
              restSec: rand() < 0.55 ? 2 : 0,
              stopAfterReps: rand() < 0.15 ? 4 : 0,
              rampEnabled: rand() < 0.5,
              rampEveryReps: 1 + Math.floor(rand() * 3),
              rampStep: 0.05,
              rampMaxRate: 1.5,
            },
            localBpm: 168 + Math.floor(rand() * 32),
          };
        } else if (roll < 0.70) {
          const anchor = prevState.phase === 'resting' && Number.isFinite(prevState.restPausedAtMs)
            ? prevState.restPausedAtMs
            : 10_000;
          reportedMs = rand() < 0.35 ? anchor + 2_000 : anchor + 100;
          event = { type: 'REST_TIMEOUT', nowPerf, mode, reportedMs, playbackRate, skipped: rand() < 0.5 };
        } else if (roll < 0.74) {
          event = { type: 'RATE_OVERRIDE' };
        } else if (roll < 0.84) {
          // 刻意塞入合法、反序（aMs >= bMs）、負數、NaN 與 null 區間測試防禦
          const adv = rand();
          const loop = adv < 0.12
            ? { aMs: 10_000, bMs: 10_000 }
            : adv < 0.22
              ? { aMs: 12_000, bMs: 6_000 }
              : adv < 0.27
                ? { aMs: -100, bMs: Number.NaN }
                : adv < 0.32
                  ? { aMs: null, bMs: 8_000 }
                  : { aMs: 3_000 + Math.floor(rand() * 2_000), bMs: 8_000 + Math.floor(rand() * 4_000) };
          event = {
            type: 'SET_LOOP',
            loop,
            enabled: rand() < 0.85,
            cancelRest: rand() < 0.8,
            resetReps: rand() < 0.15,
          };
        } else if (roll < 0.88) {
          event = { type: 'SET_LOOP_ENABLED', enabled: rand() < 0.6 };
        } else if (roll < 0.91) {
          event = { type: 'RESET_REPS', cancelRest: rand() < 0.8 };
        } else if (roll < 0.94) {
          event = { type: 'SWITCH_SONG' };
          isPlaying = false;
        } else if (roll < 0.97) {
          event = { type: 'PLAYER_ERROR' };
          isPlaying = false;
        } else {
          event = { type: 'CANCEL_REST', reason: 'silent', clearSeekGuard: rand() < 0.5 };
        }

        const { state: nextState, effects } = transitionPracticeSession(prevState, event);
        assertSessionInvariants(nextState);
        seenPhases.add(nextState.phase);
        if (effects.some((e) => e.type === 'PAUSE_PLAYER')) {
          isPlaying = false;
        } else if (effects.some((e) => e.type === 'PLAY_PLAYER') && rand() < 0.7) {
          isPlaying = true;
        }

        // 不變量：非 TICK 事件絕不可增加 completedReps
        if (event.type !== 'TICK') {
          expect(nextState.completedReps).toBeLessThanOrEqual(prevState.completedReps);
        } else if (nextState.completedReps > prevState.completedReps) {
          expect(nextState.completedReps).toBe(prevState.completedReps + 1);
          repIncrements += 1;
        }

        // 不變量：暫停期間 YouTube 偏移達門檻必取消休息，絕不續播或跳回 A
        if (
          prevState.phase === 'resting' &&
          event.type === 'TICK' &&
          event.mode === 'youtube' &&
          !event.isPlaying &&
          typeof event.reportedMs === 'number' &&
          Number.isFinite(event.reportedMs) &&
          Number.isFinite(prevState.restPausedAtMs) &&
          Math.abs(event.reportedMs - prevState.restPausedAtMs) >=
            getActiveRestDriftThresholdMs(prevState.restStartedPerfMs, event.nowPerf, event.playbackRate)
        ) {
          expect(nextState.phase).not.toBe('resting');
          expect(effects.some((e) => e.type === 'CANCEL_REST_TIMER')).toBe(true);
          expect(effects.some((e) => e.type === 'SEEK_INTERNAL')).toBe(false);
          expect(effects.some((e) => e.type === 'PLAY_PLAYER')).toBe(false);
          driftCancels += 1;
        }

        // 不變量：settling_seek 守衛期間回報舊時間／NaN 時不重複觸發邊界
        if (
          prevState.phase === 'settling_seek' &&
          event.type === 'TICK' &&
          event.nowPerf < prevState.seekUntilPerfMs &&
          (
            typeof event.reportedMs !== 'number' ||
            !Number.isFinite(event.reportedMs) ||
            Math.abs(event.reportedMs - prevState.seekTargetMs) > POST_REST_SEEK_TOLERANCE_MS
          )
        ) {
          expect(nextState.phase).toBe('settling_seek');
          expect(nextState.completedReps).toBe(prevState.completedReps);
          expect(effects).toEqual([{ type: 'SYNC_CLOCK_POLICY', skipSync: true }]);
          seekGuardBlocks += 1;
        }

        state = nextState;
      }
    }

    // 確認 Fuzz 確實踩過所有狀態與關鍵保護分支，防止空轉假綠燈
    expect(seenPhases).toEqual(new Set(['idle', 'playing', 'resting', 'settling_seek']));
    expect(driftCancels).toBeGreaterThan(0);
    expect(seekGuardBlocks).toBeGreaterThan(0);
    expect(repIncrements).toBeGreaterThan(0);
  });

  test('PR #35 回歸：SET_LOOP 變更區間或關閉循環會清除過期 settling_seek 守衛；CANCEL_REST 支援 clearSeekGuard', () => {
    const fsm = new PracticeSessionFSM({
      loop: { aMs: 10_000, bMs: 18_000 },
      loopEnabled: true,
    });
    fsm.dispatch({ type: 'PLAY_START', nowPerf: 0, mode: 'youtube', reportedMs: 10_000 });
    fsm.dispatch({
      type: 'TICK',
      nowPerf: 1_000,
      mode: 'youtube',
      isPlaying: true,
      reportedMs: 18_100,
      timeMs: 18_100,
      playbackRate: 1,
      availableRates: [0.5, 0.75, 1],
      config: { restSec: 1, leadInMode: '0' },
      localBpm: 180,
    });
    const settling = fsm.dispatch({ type: 'REST_TIMEOUT', nowPerf: 2_000, mode: 'youtube', reportedMs: 18_100 });
    expect(settling.state.phase).toBe('settling_seek');

    // 變更循環區間 → 立即解除舊的 settling_seek 守衛並恢復同步
    const updated = fsm.dispatch({
      type: 'SET_LOOP',
      loop: { aMs: 30_000, bMs: 31_000 },
      enabled: true,
      cancelRest: true,
    });
    expect(updated.state.phase).toBe('idle');
    expect(updated.state.loop).toEqual({ aMs: 30_000, bMs: 31_000 });
    expect(updated.effects).toEqual([{ type: 'SYNC_CLOCK_POLICY', skipSync: false }]);
    assertSessionInvariants(updated.state);

    // 即使區間未變，CANCEL_REST({ clearSeekGuard: true }) 也會解除守衛
    fsm.dispatch({ type: 'PLAY_START', nowPerf: 3_000, mode: 'youtube', reportedMs: 30_000 });
    fsm.dispatch({
      type: 'TICK',
      nowPerf: 4_000,
      mode: 'youtube',
      isPlaying: true,
      reportedMs: 31_100,
      timeMs: 31_100,
      playbackRate: 1,
      availableRates: [0.5, 0.75, 1],
      config: { restSec: 1, leadInMode: '0' },
      localBpm: 180,
    });
    expect(fsm.dispatch({ type: 'REST_TIMEOUT', nowPerf: 5_000, mode: 'youtube', reportedMs: 31_100 }).state.phase).toBe('settling_seek');
    const cleared = fsm.dispatch({ type: 'CANCEL_REST', reason: 'silent', clearSeekGuard: true });
    expect(cleared.state.phase).toBe('idle');
    assertSessionInvariants(cleared.state);

    // Helium P2 回歸：透過 SET_LOOP_ENABLED 關閉循環也必須清除 settling_seek 守衛
    fsm.dispatch({ type: 'PLAY_START', nowPerf: 6_000, mode: 'youtube', reportedMs: 30_000 });
    fsm.dispatch({
      type: 'TICK',
      nowPerf: 7_000,
      mode: 'youtube',
      isPlaying: true,
      reportedMs: 31_100,
      timeMs: 31_100,
      playbackRate: 1,
      availableRates: [0.5, 0.75, 1],
      config: { restSec: 1, leadInMode: '0' },
      localBpm: 180,
    });
    expect(fsm.dispatch({ type: 'REST_TIMEOUT', nowPerf: 8_000, mode: 'youtube', reportedMs: 31_100 }).state.phase).toBe('settling_seek');
    const disabled = fsm.dispatch({ type: 'SET_LOOP_ENABLED', enabled: false, cancelRestOnDisable: true });
    expect(disabled.state.phase).toBe('idle');
    expect(disabled.state.loopEnabled).toBe(false);
    expect(disabled.effects).toEqual([{ type: 'SYNC_CLOCK_POLICY', skipSync: false }]);
    assertSessionInvariants(disabled.state);
  });

  test('PR #35 回歸：src/app.ts 與 src/ui/* 不得殘留已刪除的 clearPostRestSeekGuard 呼叫，且匯入合併須透過 store 同步 FSM', async () => {
    const appSource = await Bun.file(new URL('../src/app.ts', import.meta.url)).text();
    const dialogsSource = await Bun.file(new URL('../src/ui/dialogs-ui.ts', import.meta.url)).text();
    const playerSource = await Bun.file(new URL('../src/ui/player-controller.ts', import.meta.url)).text();
    expect(appSource).not.toContain('clearPostRestSeekGuard');
    expect(playerSource).not.toContain('clearPostRestSeekGuard');
    expect(dialogsSource).toContain('store.mutateDoc(() => merged');
    expect(dialogsSource).toContain('clearSeekGuard: true');
    expect(appSource).toContain("store.subscribe('doc'");
    expect(appSource).toContain('if (meta.loopChanged)');
  });
});
