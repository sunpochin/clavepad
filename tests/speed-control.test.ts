/* 檔案用途：測試播放速度夾限、0.05× 四捨五入、YouTube 檔位貼齊、雙模式步進與標籤格式化。所在層：單元測試。主要關聯：src/speed-control.js。 */

import { describe, expect, test } from 'bun:test';
import {
  clampSpeed,
  DEFAULT_YOUTUBE_RATES,
  formatSpeedLabel,
  QUICK_SPEED_PRESETS,
  resolveAppliedSpeed,
  SPEED_MAX,
  SPEED_MIN,
  SPEED_STEP,
  stepSpeed,
} from '../src/speed-control.js';

describe('constants & clampSpeed', () => {
  test('常數範圍與 Salsa 快捷預設正確', () => {
    expect(SPEED_MIN).toBe(0.25);
    expect(SPEED_MAX).toBe(2.0);
    expect(SPEED_STEP).toBe(0.05);
    expect(QUICK_SPEED_PRESETS).toEqual([0.5, 0.75, 0.85, 0.9, 1, 1.25]);
    expect(DEFAULT_YOUTUBE_RATES).toEqual([0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
  });

  test('非有限數值與空值回退至 1.00×', () => {
    expect(clampSpeed(NaN)).toBe(1);
    expect(clampSpeed(Infinity)).toBe(1);
    expect(clampSpeed(-Infinity)).toBe(1);
    expect(clampSpeed(undefined)).toBe(1);
    expect(clampSpeed(null)).toBe(1);
    expect(clampSpeed('')).toBe(1);
    expect(clampSpeed('abc')).toBe(1);
  });

  test('夾限於 [0.25, 2.0] 並消除 0.05 浮點誤差', () => {
    expect(clampSpeed(0.1)).toBe(0.25);
    expect(clampSpeed(-2)).toBe(0.25);
    expect(clampSpeed(2.5)).toBe(2);
    expect(clampSpeed(0.8500000000000001)).toBe(0.85);
    expect(clampSpeed(0.824)).toBe(0.8);
    expect(clampSpeed(0.826)).toBe(0.85);
    expect(clampSpeed(0.9 + 0.05)).toBe(0.95);
    expect(clampSpeed('0.9')).toBe(0.9);
  });
});

describe('formatSpeedLabel', () => {
  test('固定輸出兩位小數與乘號', () => {
    expect(formatSpeedLabel(0.85)).toBe('0.85×');
    expect(formatSpeedLabel(1)).toBe('1.00×');
    expect(formatSpeedLabel(0.5)).toBe('0.50×');
    expect(formatSpeedLabel(2)).toBe('2.00×');
    expect(formatSpeedLabel(0.8500000000000001)).toBe('0.85×');
    expect(formatSpeedLabel(NaN)).toBe('1.00×');
  });
});

describe('resolveAppliedSpeed', () => {
  test('local 模式保留連續 0.05× 微調並標示原音高保護', () => {
    const res = resolveAppliedSpeed(0.85, 'local', [0.5, 1]);
    expect(res.requestedRate).toBe(0.85);
    expect(res.appliedRate).toBe(0.85);
    expect(res.snapped).toBe(false);
    expect(res.note).toContain('0.25×–2.00×');
    expect(res.note).toContain('保留原音高');
  });

  test('youtube 模式命中可用檔位時不標示貼齊', () => {
    const res = resolveAppliedSpeed(0.75, 'youtube', [0.5, 0.75, 1, 1.25]);
    expect(res.requestedRate).toBe(0.75);
    expect(res.appliedRate).toBe(0.75);
    expect(res.snapped).toBe(false);
    expect(res.note).toContain('0.75×');
    expect(res.note).toContain('0.85×');
  });

  test('youtube 模式請求 0.85× 時貼齊至 0.75× 並誠實提示；0.90× 貼齊至 1.00×', () => {
    const slow = resolveAppliedSpeed(0.85, 'youtube', [0.25, 0.5, 0.75, 1, 1.25]);
    expect(slow.requestedRate).toBe(0.85);
    expect(slow.appliedRate).toBe(0.75);
    expect(slow.snapped).toBe(true);
    expect(slow.note).toContain('0.85×');
    expect(slow.note).toContain('0.75×');
    expect(slow.note).toContain('本機音檔');

    const fast = resolveAppliedSpeed(0.9, 'youtube', [0.25, 0.5, 0.75, 1, 1.25]);
    expect(fast.requestedRate).toBe(0.9);
    expect(fast.appliedRate).toBe(1);
    expect(fast.snapped).toBe(true);
    expect(fast.note).toContain('0.90×');
    expect(fast.note).toContain('1.00×');
  });

  test('youtube 模式遇到空陣列、亂序或無效值時自動排序與回退預設檔位', () => {
    const fallback = resolveAppliedSpeed(0.85, 'youtube', []);
    expect(fallback.appliedRate).toBe(0.75);
    expect(fallback.snapped).toBe(true);

    const messy = resolveAppliedSpeed(1.4, 'youtube', [2, NaN, -1, 1.5, 0, 1, 1.5]);
    expect(messy.appliedRate).toBe(1.5);
    expect(messy.snapped).toBe(true);

    const custom = resolveAppliedSpeed(0.85, 'youtube', [0.5, 0.85, 1]);
    expect(custom.appliedRate).toBe(0.85);
    expect(custom.snapped).toBe(false);
  });
});

describe('stepSpeed', () => {
  test('local 模式每次固定 ±0.05× 並夾限在上下界', () => {
    expect(stepSpeed(1, -1, 'local')).toBe(0.95);
    expect(stepSpeed(0.85, -1, 'local')).toBe(0.8);
    expect(stepSpeed(0.85, 1, 'local')).toBe(0.9);
    expect(stepSpeed(0.25, -1, 'local')).toBe(0.25);
    expect(stepSpeed(2, 1, 'local')).toBe(2);
    expect(stepSpeed(0.85, 0, 'local')).toBe(0.85);
  });

  test('youtube 模式跳至嚴格較高或較低的下一個可用檔位並在兩端夾限', () => {
    const rates = [1.5, 0.5, 1, 0.75, 1.25];
    expect(stepSpeed(0.75, 1, 'youtube', rates)).toBe(1);
    expect(stepSpeed(0.75, -1, 'youtube', rates)).toBe(0.5);
    expect(stepSpeed(0.85, 1, 'youtube', rates)).toBe(1);
    expect(stepSpeed(0.85, -1, 'youtube', rates)).toBe(0.75);
    expect(stepSpeed(0.5, -1, 'youtube', rates)).toBe(0.5);
    expect(stepSpeed(1.5, 1, 'youtube', rates)).toBe(1.5);
    expect(stepSpeed(0.25, 1, 'youtube', rates)).toBe(0.5);
    expect(stepSpeed(2, -1, 'youtube', rates)).toBe(1.5);
    expect(stepSpeed(0.75, 1, 'youtube', [])).toBe(1);
    expect(stepSpeed(1, 0, 'youtube', rates)).toBe(1);
  });
});
