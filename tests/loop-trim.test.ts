/* 檔案用途：測試 A/B 循環點精細微調、時間碼格式解析、曲目長度保底推算、吸附錨點、擴展 1 句與比例換算。所在層：單元測試。主要關聯：src/loop-trim.js。 */

import { describe, expect, test } from 'bun:test';
import {
  expandLoopByOnePhrase,
  formatTimeCentis,
  MIN_LOOP_GAP_MS,
  msToTrackRatio,
  nudgeLoopPoint,
  parseTimecodeMs,
  ratioToTrackMs,
  resolveTrackDurationMs,
  snapPointToNearestAnchor,
} from '../src/loop-trim.js';
import { validateDocument } from '../src/share-codec.js';

/** 驗證回傳的 loop 區間能通過共筆文件白名單檢查，避免重整後被 validateDocument() 拒絕讀檔 */
function expectValidLoop(loop: { aMs: number | null; bMs: number | null }) {
  expect(() =>
    validateDocument({
      v: 1,
      vid: 'HEv0iBz4Xlc',
      title: 'Test Track',
      claveType: 'son',
      fallbackBpm: 168,
      loop,
      anchors: [],
      layers: [],
    }),
  ).not.toThrow();
}

describe('formatTimeCentis', () => {
  test('格式化為 m:ss.cc 並夾緊負數與非有限數', () => {
    expect(formatTimeCentis(64250)).toBe('1:04.25');
    expect(formatTimeCentis(0)).toBe('0:00.00');
    expect(formatTimeCentis(5500)).toBe('0:05.50');
    expect(formatTimeCentis(59999)).toBe('0:59.99');
    expect(formatTimeCentis(60000)).toBe('1:00.00');
    expect(formatTimeCentis(-1234)).toBe('0:00.00');
    expect(formatTimeCentis(Number.NaN)).toBe('0:00.00');
    expect(formatTimeCentis(Number.POSITIVE_INFINITY)).toBe('0:00.00');
  });
});

describe('parseTimecodeMs', () => {
  test('支援常見精細時間碼格式並自動 trim', () => {
    expect(parseTimecodeMs('1:04.25')).toBe(64250);
    expect(parseTimecodeMs('  1:04.25  ')).toBe(64250);
    expect(parseTimecodeMs('64.25')).toBe(64250);
    expect(parseTimecodeMs('1:04')).toBe(64000);
    expect(parseTimecodeMs('0:05.5')).toBe(5500);
    expect(parseTimecodeMs('0')).toBe(0);
    expect(parseTimecodeMs('.5')).toBe(500);
  });

  test('拒絕空字串、負數、非數字、無效冒號與秒數 >= 60', () => {
    expect(parseTimecodeMs('')).toBeNull();
    expect(parseTimecodeMs('   ')).toBeNull();
    expect(parseTimecodeMs('-1')).toBeNull();
    expect(parseTimecodeMs('-0:05')).toBeNull();
    expect(parseTimecodeMs('1:-05')).toBeNull();
    expect(parseTimecodeMs('1:60')).toBeNull();
    expect(parseTimecodeMs('0:65.5')).toBeNull();
    expect(parseTimecodeMs('1:02:03')).toBeNull();
    expect(parseTimecodeMs('1:04.2.3')).toBeNull();
    expect(parseTimecodeMs('abc')).toBeNull();
    expect(parseTimecodeMs('1e3')).toBeNull();
    expect(parseTimecodeMs('0x10')).toBeNull();
    expect(parseTimecodeMs('.')).toBeNull();
  });
});

describe('resolveTrackDurationMs', () => {
  test('全數缺失時保底為 60_000 ms', () => {
    expect(resolveTrackDurationMs(null, 0, 0)).toBe(60_000);
    expect(resolveTrackDurationMs({}, Number.NaN, 0)).toBe(60_000);
  });

  test('已知播放器長度時直接回傳四捨五入值，不被 60_000ms 保底或較長 preset 撐大', () => {
    const docWithLongerData = {
      loop: { aMs: 1000, bMs: 120_000 },
      anchors: [{ ms: 90_000, beats: 8, clave: '3-2' }],
      layers: [{ notes: [{ startMs: 10_000, endMs: 150_000 }] }],
    };
    // 30 秒本機音檔掛在 512 秒 preset 上時，編輯上限必須停在 30_000 ms
    expect(resolveTrackDurationMs(docWithLongerData, 30_000, 512)).toBe(30_000);
    expect(resolveTrackDurationMs({}, 30_000.4, 512)).toBe(30_000);
    expect(resolveTrackDurationMs({}, -500, 210)).toBe(210_000);
    expect(resolveTrackDurationMs({}, Number.POSITIVE_INFINITY, 210)).toBe(210_000);
  });

  test('播放器長度未知時比較預載秒數、loop、錨點外推 1 句與筆記最大時間取最大值', () => {
    expect(resolveTrackDurationMs({}, 120_000, 90)).toBe(120_000);
    expect(resolveTrackDurationMs({}, 0, 210)).toBe(210_000);
    expect(resolveTrackDurationMs({ loop: { aMs: 1000, bMs: 95_000 } }, 0, 0)).toBe(95_000);
    expect(resolveTrackDurationMs({ loop: { aMs: 75_000, bMs: null } }, 0, 0)).toBe(75_000);

    // 2 個以上錨點：最後一段 8 拍 = 4000ms，外推至 66000 + 4000 = 70000
    const anchorDoc = {
      anchors: [
        { ms: 62_000, beats: 8, clave: '3-2' },
        { ms: 66_000, beats: 8, clave: '3-2' },
      ],
    };
    expect(resolveTrackDurationMs(anchorDoc, 0, 0)).toBe(70_000);

    // 單一錨點使用 fallbackBpm = 120（每拍 500ms，8 拍 = 4000ms → 64000）
    const singleAnchorDoc = {
      fallbackBpm: 120,
      anchors: [{ ms: 60_000, beats: 8, clave: '3-2' }],
    };
    expect(resolveTrackDurationMs(singleAnchorDoc, 0, 0)).toBe(64_000);

    // 筆記 endMs / startMs 為最大值
    const noteDoc = {
      layers: [
        {
          notes: [
            { startMs: 10_000, endMs: 88_500 },
            { startMs: 92_000 },
          ],
        },
      ],
    };
    expect(resolveTrackDurationMs(noteDoc, 0, 0)).toBe(92_000);
  });
});

describe('nudgeLoopPoint', () => {
  test('維持 [0, durationMs] 與最小間距 MIN_LOOP_GAP_MS 且不變動原物件', () => {
    const origin = { aMs: 10_000, bMs: 10_500 };
    const nudgedA = nudgeLoopPoint(origin, 'a', 1000, 60_000);
    expect(nudgedA).toEqual({ aMs: 10_500 - MIN_LOOP_GAP_MS, bMs: 10_500 });
    expectValidLoop(nudgedA);
    expect(origin).toEqual({ aMs: 10_000, bMs: 10_500 });

    const nudgedB = nudgeLoopPoint(origin, 'b', -1000, 60_000);
    expect(nudgedB).toEqual({ aMs: 10_000, bMs: 10_000 + MIN_LOOP_GAP_MS });
    expectValidLoop(nudgedB);

    const clampLowA = nudgeLoopPoint({ aMs: 500, bMs: 10_000 }, 'a', -1000, 60_000);
    expect(clampLowA).toEqual({ aMs: 0, bMs: 10_000 });
    expectValidLoop(clampLowA);

    const clampHighB = nudgeLoopPoint({ aMs: 500, bMs: 59_500 }, 'b', 2000, 60_000);
    expect(clampHighB).toEqual({ aMs: 500, bMs: 60_000 });
    expectValidLoop(clampHighB);
  });

  test('目標點為 null 時乾淨初始化（a 從 0，b 從 min(durationMs, (aMs ?? 0) + 8000)）', () => {
    const cases = [
      { res: nudgeLoopPoint({ aMs: null, bMs: null }, 'a', 0, 60_000), expected: { aMs: 0, bMs: null } },
      { res: nudgeLoopPoint({ aMs: null, bMs: null }, 'a', 1000, 60_000), expected: { aMs: 1000, bMs: null } },
      { res: nudgeLoopPoint({ aMs: null, bMs: null }, 'b', 0, 60_000), expected: { aMs: null, bMs: 8000 } },
      { res: nudgeLoopPoint({ aMs: 12_000, bMs: null }, 'b', 100, 60_000), expected: { aMs: 12_000, bMs: 20_100 } },
      { res: nudgeLoopPoint({ aMs: 56_000, bMs: null }, 'b', 0, 60_000), expected: { aMs: 56_000, bMs: 60_000 } },
    ];
    for (const { res, expected } of cases) {
      expect(res).toEqual(expected);
      expectValidLoop(res);
    }
  });

  test('無法滿足最小間距時維持原值，絕不輸出 aMs >= bMs 導致 validateDocument() 拒收', () => {
    const aUnsetBZero = [
      nudgeLoopPoint({ aMs: null, bMs: 0 }, 'a', 0, 60_000),
      nudgeLoopPoint({ aMs: null, bMs: 0 }, 'a', 500, 60_000),
      nudgeLoopPoint({ aMs: null, bMs: 0 }, 'a', -500, 60_000),
    ];
    for (const res of aUnsetBZero) {
      expect(res).toEqual({ aMs: null, bMs: 0 });
      expectValidLoop(res);
    }

    const bBelowGap = nudgeLoopPoint({ aMs: null, bMs: MIN_LOOP_GAP_MS - 1 }, 'a', 500, 60_000);
    expect(bBelowGap).toEqual({ aMs: null, bMs: MIN_LOOP_GAP_MS - 1 });
    expectValidLoop(bBelowGap);

    const bExactGap = nudgeLoopPoint({ aMs: null, bMs: MIN_LOOP_GAP_MS }, 'a', 500, 60_000);
    expect(bExactGap).toEqual({ aMs: 0, bMs: MIN_LOOP_GAP_MS });
    expectValidLoop(bExactGap);

    const narrowValidLoop = nudgeLoopPoint({ aMs: 0, bMs: 100 }, 'a', 50, 60_000);
    expect(narrowValidLoop).toEqual({ aMs: 0, bMs: 100 });
    expectValidLoop(narrowValidLoop);

    const aNearEnd = nudgeLoopPoint({ aMs: 59_900, bMs: null }, 'b', 0, 60_000);
    expect(aNearEnd).toEqual({ aMs: 59_900, bMs: null });
    expectValidLoop(aNearEnd);

    const aAtEnd = nudgeLoopPoint({ aMs: 60_000, bMs: null }, 'b', 100, 60_000);
    expect(aAtEnd).toEqual({ aMs: 60_000, bMs: null });
    expectValidLoop(aAtEnd);

    // 載入較短本機音檔時，不可將 B 夾緊到小於既有 A
    const shorterMediaB = nudgeLoopPoint({ aMs: 35_000, bMs: 40_000 }, 'b', -1000, 30_000);
    expect(shorterMediaB).toEqual({ aMs: 35_000, bMs: 40_000 });
    expectValidLoop(shorterMediaB);
  });
});

describe('snapPointToNearestAnchor', () => {
  const anchors = [
    { ms: 16_000, beats: 8, clave: '2-3' },
    { ms: 10_000, beats: 8, clave: '2-3' },
    { ms: 13_000, beats: 8, clave: '2-3' },
  ];

  test('吸附至最近且排序後的第 1 拍錨點', () => {
    // normalizeAnchors 會排序成 [10000, 13000, 16000]
    expect(snapPointToNearestAnchor(12_850, anchors, 20_000, 'a')).toEqual({
      ms: 13_000,
      anchorIndex: 1,
      snapped: true,
    });
    expect(snapPointToNearestAnchor(15_900, anchors, 10_000, 'b')).toEqual({
      ms: 16_000,
      anchorIndex: 2,
      snapped: true,
    });
    // otherBoundMs 為 null 時不受間距限制
    expect(snapPointToNearestAnchor(10_200, anchors, null, 'a')).toEqual({
      ms: 10_000,
      anchorIndex: 0,
      snapped: true,
    });
  });

  test('排除破壞順序或小於最小間距的錨點，無合法錨點時回傳 snapped: false', () => {
    // 若 B 在 13100，則 13000（差 100 < 200）與 16000 都不合法，只剩 10000
    expect(snapPointToNearestAnchor(12_950, anchors, 13_100, 'a')).toEqual({
      ms: 10_000,
      anchorIndex: 0,
      snapped: true,
    });
    // 若 B 在 10_100，完全沒有合法 A 錨點
    expect(snapPointToNearestAnchor(10_000, anchors, 10_100, 'a')).toEqual({
      ms: 10_000,
      anchorIndex: -1,
      snapped: false,
    });
    // 無任何錨點
    expect(snapPointToNearestAnchor(5000, [], null, 'a')).toEqual({
      ms: 5000,
      anchorIndex: -1,
      snapped: false,
    });
  });

  test('先過濾超過 maxDurationMs 的錨點再選最近目標，並保留 normalizeAnchors 原索引', () => {
    const clipAnchors = [
      { ms: 32_000, beats: 8, clave: '2-3' },
      { ms: 10_000, beats: 8, clave: '2-3' },
      { ms: 20_000, beats: 8, clave: '2-3' },
    ];
    // 30s 音檔下 B 在 29_000：若未先過濾，32_000（距離 3_000）會勝過 20_000（距離 9_000）並被夾緊成非錨點 30_000
    expect(snapPointToNearestAnchor(29_000, clipAnchors, 10_000, 'b', MIN_LOOP_GAP_MS, 30_000)).toEqual({
      ms: 20_000,
      anchorIndex: 1,
      snapped: true,
    });
    expect(snapPointToNearestAnchor(29_000, clipAnchors, null, 'b', MIN_LOOP_GAP_MS, 30_000)).toEqual({
      ms: 20_000,
      anchorIndex: 1,
      snapped: true,
    });

    // 所有錨點皆超過 30_000 時不可硬選，必須回傳 snapped: false 與 anchorIndex: -1
    const allBeyondAnchors = [
      { ms: 32_000, beats: 8, clave: '2-3' },
      { ms: 40_000, beats: 8, clave: '2-3' },
    ];
    expect(snapPointToNearestAnchor(29_000, allBeyondAnchors, null, 'b', MIN_LOOP_GAP_MS, 30_000)).toEqual({
      ms: 29_000,
      anchorIndex: -1,
      snapped: false,
    });

    // maxDurationMs 會四捨五入比較（30_000.4 → 30_000），非正數或非有限數則不設上限
    const boundaryAnchors = [
      { ms: 30_000, beats: 8, clave: '2-3' },
      { ms: 30_001, beats: 8, clave: '2-3' },
    ];
    expect(snapPointToNearestAnchor(30_001, boundaryAnchors, null, 'b', MIN_LOOP_GAP_MS, 30_000.4)).toEqual({
      ms: 30_000,
      anchorIndex: 0,
      snapped: true,
    });
    expect(snapPointToNearestAnchor(29_000, clipAnchors, null, 'b', MIN_LOOP_GAP_MS, 0)).toEqual({
      ms: 32_000,
      anchorIndex: 2,
      snapped: true,
    });
    expect(snapPointToNearestAnchor(29_000, clipAnchors, null, 'b', MIN_LOOP_GAP_MS, Number.NaN)).toEqual({
      ms: 32_000,
      anchorIndex: 2,
      snapped: true,
    });
  });
});

describe('expandLoopByOnePhrase', () => {
  test('依所在區段 BPM 擴展 8 拍，並夾緊至 durationMs', () => {
    // 10000–14000ms = 8 拍（每拍 500ms → 120 BPM，一句 = 4000ms）
    // 14000–17200ms = 8 拍（每拍 400ms → 150 BPM，一句 = 3200ms）
    const anchors = [
      { ms: 10_000, beats: 8, clave: '3-2' },
      { ms: 14_000, beats: 8, clave: '3-2' },
      { ms: 17_200, beats: 8, clave: '3-2' },
    ];
    expect(expandLoopByOnePhrase({ aMs: 10_000, bMs: 14_000 }, anchors, 180, 60_000)).toEqual({
      aMs: 10_000,
      bMs: 17_200,
    });

    // bMs 為 null 時以 aMs 為基準往後加 1 句（10000ms 落在第一段 120 BPM → +4000ms）
    expect(expandLoopByOnePhrase({ aMs: 10_000, bMs: null }, anchors, 180, 60_000)).toEqual({
      aMs: 10_000,
      bMs: 14_000,
    });

    // 無錨點時使用 fallbackBpm（160 BPM → 8 拍 = 3000ms），aMs 與 bMs 皆 null 則由 0 起算
    expect(expandLoopByOnePhrase({ aMs: null, bMs: null }, [], 160, 60_000)).toEqual({
      aMs: null,
      bMs: 3000,
    });

    // 超出 durationMs 時夾緊
    const clamped = expandLoopByOnePhrase({ aMs: 10_000, bMs: 17_000 }, anchors, 180, 18_500);
    expect(clamped).toEqual({ aMs: 10_000, bMs: 18_500 });
    expectValidLoop(clamped);

    // 曲目總長無法容納 bMs >= aMs + MIN_LOOP_GAP_MS 時維持原值，不產生 bMs <= aMs
    const aAtEnd = expandLoopByOnePhrase({ aMs: 30_000, bMs: null }, anchors, 160, 30_000);
    expect(aAtEnd).toEqual({ aMs: 30_000, bMs: null });
    expectValidLoop(aAtEnd);

    const shorterMedia = expandLoopByOnePhrase({ aMs: 35_000, bMs: 40_000 }, anchors, 160, 30_000);
    expect(shorterMedia).toEqual({ aMs: 35_000, bMs: 40_000 });
    expectValidLoop(shorterMedia);
  });
});

describe('msToTrackRatio & ratioToTrackMs', () => {
  test('比例與毫秒雙向轉換並夾緊至 [0, 1] 與安全處理異常輸入', () => {
    expect(msToTrackRatio(30_000, 120_000)).toBe(0.25);
    expect(msToTrackRatio(-500, 120_000)).toBe(0);
    expect(msToTrackRatio(200_000, 120_000)).toBe(1);
    expect(msToTrackRatio(1000, 0)).toBe(0);
    expect(msToTrackRatio(Number.NaN, 120_000)).toBe(0);

    expect(ratioToTrackMs(0.25, 120_000)).toBe(30_000);
    expect(ratioToTrackMs(-0.2, 120_000)).toBe(0);
    expect(ratioToTrackMs(1.5, 120_000)).toBe(120_000);
    expect(ratioToTrackMs(0.5, 0)).toBe(0);
    expect(ratioToTrackMs(Number.NaN, 120_000)).toBe(0);
  });
});
