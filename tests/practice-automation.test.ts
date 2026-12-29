/* 檔案用途：測試練習自動化純邏輯（固定與 BPM 退拍前導、0 毫秒夾緊、次數計數／自動停止、本機連續／YouTube 離散升速、上限與休息標籤）。所在層：單元測試。主要關聯：src/practice-automation.js。 */

import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_PRACTICE_CONFIG,
  computeEffectiveLeadInMs,
  computeLoopStartMs,
  computeNextRampRate,
  evaluateLoopBoundary,
  formatPracticeBadge,
  resolvePostRestSeekGuard,
  shouldCancelRestOnPausedDrift,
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
