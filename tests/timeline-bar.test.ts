/* 檔案用途：測試橫向 8 拍時間軸純計算模組（總長度保底、外推樂句、4 拍過門、比例換算、筆記分道防重疊、A-B 區間與筆記轉循環範圍）。所在層：單元測試。主要關聯：src/timeline-bar.js。 */

import { describe, expect, test } from 'bun:test';
import {
  buildTimelineModel,
  computeTimelineDurationMs,
  MIN_TIMELINE_DURATION_MS,
  msToTimelinePct,
  pctToTimelineMs,
  resolveNoteLoopRange,
} from '../src/timeline-bar.js';

describe('computeTimelineDurationMs', () => {
  test('無播放器長度、無錨點與無筆記時退回安全下限，避免除以 0', () => {
    expect(computeTimelineDurationMs(null, 0, 0)).toBe(MIN_TIMELINE_DURATION_MS);
    expect(computeTimelineDurationMs({ anchors: [], layers: [], loop: { aMs: null, bMs: null } }, NaN, -5)).toBe(
      MIN_TIMELINE_DURATION_MS,
    );
  });

  test('YouTube 阻擋或載入中（playerDurationMs = 0）仍會取預設曲長、外推樂句、筆記與 A-B 終點的最大值', () => {
    // 預設曲長勝出（如 Error 150 影片）
    expect(computeTimelineDurationMs({ anchors: [], layers: [] }, 0, 274)).toBe(274_000);

    // 播放器長度勝出
    expect(computeTimelineDurationMs({ anchors: [], layers: [] }, 120_400, 90)).toBe(120_400);

    // 最後一個錨點往後外推 1 句勝出（120 BPM → 8 拍 = 4000ms → 35000 + 4000 = 39000ms）
    const extrapolatedDoc = {
      fallbackBpm: 120,
      anchors: [{ ms: 35_000, beats: 8, clave: '3-2' }],
      layers: [],
    };
    expect(computeTimelineDurationMs(extrapolatedDoc, 0, 0)).toBe(39_000);

    // 筆記終點勝出
    const noteDoc = {
      anchors: [],
      layers: [
        {
          id: 'teacher-default',
          role: 'teacher',
          author: '老師',
          notes: [{ id: 'n1', startMs: 10_000, endMs: 52_000, tag: 'conga', text: '範例' }],
        },
      ],
    };
    expect(computeTimelineDurationMs(noteDoc, 0, 0)).toBe(52_000);

    // loop.bMs 勝出
    const loopDoc = {
      anchors: [],
      loop: { aMs: 10_000, bMs: 64_500 },
      layers: [],
    };
    expect(computeTimelineDurationMs(loopDoc, 0, 0)).toBe(64_500);
  });
});

describe('msToTimelinePct & pctToTimelineMs', () => {
  test('正常換算並將越界值夾緊於 [0, 1] 與 [0, totalDurationMs]', () => {
    expect(msToTimelinePct(15_000, 60_000)).toBeCloseTo(0.25, 6);
    expect(msToTimelinePct(-500, 60_000)).toBe(0);
    expect(msToTimelinePct(99_000, 60_000)).toBe(1);
    expect(msToTimelinePct(1000, 0)).toBe(0);
    expect(msToTimelinePct(NaN, 60_000)).toBe(0);

    expect(pctToTimelineMs(0.25, 60_000)).toBe(15_000);
    expect(pctToTimelineMs(-0.5, 60_000)).toBe(0);
    expect(pctToTimelineMs(1.8, 60_000)).toBe(60_000);
    expect(pctToTimelineMs(0.5, 0)).toBe(0);
    expect(pctToTimelineMs(NaN, 60_000)).toBe(0);
  });
});

describe('buildTimelineModel', () => {
  test('無錨點時 segments 為空，loop 缺值時為 null', () => {
    const model = buildTimelineModel(
      { anchors: [], loop: { aMs: null, bMs: null }, layers: [] },
      60_000,
    );
    expect(model.segments).toEqual([]);
    expect(model.loop).toBeNull();
    expect(model.markers).toEqual([]);
    expect(model.laneCount).toBe(1);
  });

  test('單一錨點時依 fallbackBpm 外推 1 個樂句', () => {
    const doc = {
      fallbackBpm: 120,
      anchors: [{ ms: 10_000, beats: 8, clave: '2-3' }],
      layers: [],
    };
    // 120 BPM → 8 拍 = 4000ms → 10000..14000ms（占 40000ms 的 0.25..0.35）
    const model = buildTimelineModel(doc, 40_000);
    expect(model.segments).toHaveLength(1);
    expect(model.segments[0]).toMatchObject({
      anchorIndex: 0,
      startMs: 10_000,
      endMs: 14_000,
      beats: 8,
      clave: '2-3',
      extrapolated: true,
    });
    expect(model.segments[0].startPct).toBeCloseTo(0.25, 6);
    expect(model.segments[0].widthPct).toBeCloseTo(0.1, 6);
  });

  test('支援 8 拍與 4 拍過門翻拍區段，並依前段每拍速度外推最後 1 句', () => {
    const doc = {
      fallbackBpm: 160,
      anchors: [
        { ms: 0, beats: 8, clave: '3-2' },     // 0..4000ms（每拍 500ms）
        { ms: 4000, beats: 4, clave: '2-3' },  // 4000..6000ms（每拍 500ms，4 拍過門）
        { ms: 6000, beats: 8, clave: '2-3' },  // 外推 6000..10000ms（沿用每拍 500ms）
      ],
      loop: { aMs: 2000, bMs: 8000 },
      layers: [],
    };
    const model = buildTimelineModel(doc, 20_000);
    expect(model.segments).toHaveLength(3);
    expect(model.segments[0]).toMatchObject({ startMs: 0, endMs: 4000, beats: 8, clave: '3-2', extrapolated: false });
    expect(model.segments[1]).toMatchObject({ startMs: 4000, endMs: 6000, beats: 4, clave: '2-3', extrapolated: false });
    expect(model.segments[2]).toMatchObject({ startMs: 6000, endMs: 10_000, beats: 8, clave: '2-3', extrapolated: true });
    expect(model.segments[1].startPct).toBeCloseTo(0.2, 6);
    expect(model.segments[1].widthPct).toBeCloseTo(0.1, 6);

    expect(model.loop).toEqual({
      aMs: 2000,
      bMs: 8000,
      aPct: 0.1,
      bPct: 0.4,
    });
  });

  test('無效或倒置的 A-B loop 回傳 null', () => {
    expect(buildTimelineModel({ loop: { aMs: 10_000, bMs: 10_000 } }, 30_000).loop).toBeNull();
    expect(buildTimelineModel({ loop: { aMs: 12_000, bMs: 8_000 } }, 30_000).loop).toBeNull();
    expect(buildTimelineModel({ loop: { aMs: 5_000, bMs: null } }, 30_000).loop).toBeNull();
  });

  test('小數毫秒四捨五入後若相等則視為無效區間，且越界 A-B loop 比例夾緊於 [0, 1]', () => {
    expect(buildTimelineModel({ loop: { aMs: 1000.4, bMs: 1000.45 } }, 30_000).loop).toBeNull();

    const model = buildTimelineModel(
      {
        loop: { aMs: 20_000, bMs: 50_000 },
        layers: [
          {
            id: 'teacher-default',
            role: 'teacher',
            author: '老師',
            notes: [{ id: 'f1', startMs: 1000.4, endMs: 1000.45, tag: 'conga', text: '極短小數區間' }],
          },
        ],
      },
      30_000,
    );
    expect(model.loop).toEqual({
      aMs: 20_000,
      bMs: 50_000,
      aPct: 20_000 / 30_000,
      bPct: 1,
    });
    expect(model.markers[0].startMs).toBe(1000);
    expect(model.markers[0].endMs).toBeNull();
    expect(model.markers[0].endPct).toBeNull();
  });

  test('單一錨點遇到異常 fallbackBpm 或空／異常陣列時不產生 NaN 或除以 0', () => {
    const singleInvalid = buildTimelineModel(
      { fallbackBpm: 0, anchors: [{ ms: 5_000, beats: 8, clave: '3-2' }], layers: [] },
      40_000,
    );
    expect(singleInvalid.segments).toHaveLength(1);
    expect(Number.isFinite(singleInvalid.segments[0].endMs)).toBe(true);
    expect(singleInvalid.segments[0].endMs).toBeGreaterThan(5_000);
    expect(singleInvalid.segments[0].widthPct).toBeGreaterThan(0);

    const malformed = buildTimelineModel(
      { anchors: /** @type {any} */ ([null, { ms: -1 }, { ms: NaN }]), layers: /** @type {any} */ ([null, { id: 'x', notes: 'bad' }]) },
      0,
    );
    expect(malformed.totalDurationMs).toBe(MIN_TIMELINE_DURATION_MS);
    expect(malformed.segments).toEqual([]);
    expect(malformed.markers).toEqual([]);
  });

  test('不同圖層出現相同 note.id 時仍保留各自 layerId 並穩定排序', () => {
    const doc = {
      anchors: [],
      layers: [
        {
          id: 'student-b',
          role: 'student',
          author: '小華',
          notes: [{ id: 'dup', startMs: 10_000, tag: 'tip', text: 'B' }],
        },
        {
          id: 'student-a',
          role: 'student',
          author: '小明',
          notes: [{ id: 'dup', startMs: 10_000, tag: 'tip', text: 'A' }],
        },
        {
          id: 'teacher-default',
          role: 'teacher',
          author: '老師',
          notes: [{ id: 'dup', startMs: 10_000, tag: 'conga', text: 'T' }],
        },
      ],
    };
    const model = buildTimelineModel(doc, 60_000);
    expect(model.markers.map((m) => `${m.layerId}:${m.id}`)).toEqual([
      'teacher-default:dup',
      'student-a:dup',
      'student-b:dup',
    ]);
  });

  test('正確區分老師與學生筆記、套用圖層與標籤篩選，並確定性地堆疊近距離圓點', () => {
    const doc = {
      anchors: [],
      layers: [
        {
          id: 'student-local',
          role: 'student',
          author: '小明',
          notes: [
            { id: 's1', startMs: 10_000, tag: 'tip', text: '開 0.75x' },
            { id: 's2', startMs: 10_500, tag: 'conga', text: '這裡沒聽清楚' },
            { id: 's3', startMs: 25_000, tag: 'conga', text: '後段很穩' },
          ],
        },
        {
          id: 'teacher-default',
          role: 'teacher',
          author: '老師',
          notes: [
            { id: 't1', startMs: 10_000, endMs: 16_000, tag: 'conga', text: '聽 4/4& 雙擊' },
          ],
        },
      ],
    };

    const allModel = buildTimelineModel(doc, 100_000, { clusterGapPct: 0.025, maxLanes: 3 });
    expect(allModel.markers).toHaveLength(4);
    // 同時刻（10s）老師排在學生前，且三個密集圓點依序分配到軌道 0、1、2
    expect(allModel.markers.map((m) => m.id)).toEqual(['t1', 's1', 's2', 's3']);
    expect(allModel.markers.map((m) => m.lane)).toEqual([0, 1, 2, 0]);
    expect(allModel.laneCount).toBe(3);
    expect(allModel.markers[0]).toMatchObject({
      role: 'teacher',
      author: '老師',
      layerId: 'teacher-default',
      tag: 'conga',
      endMs: 16_000,
      endPct: 0.16,
    });
    expect(allModel.markers[0].label).toContain('老師筆記');
    expect(allModel.markers[1]).toMatchObject({
      role: 'student',
      author: '小明',
      layerId: 'student-local',
      endMs: null,
      endPct: null,
    });

    // 套用圖層篩選
    const teacherOnly = buildTimelineModel(doc, 100_000, { layerFilter: 'teacher-default' });
    expect(teacherOnly.markers.map((m) => m.id)).toEqual(['t1']);
    expect(teacherOnly.laneCount).toBe(1);

    // 套用標籤篩選
    const congaOnly = buildTimelineModel(doc, 100_000, { tagFilter: 'conga' });
    expect(congaOnly.markers.map((m) => m.id)).toEqual(['t1', 's2', 's3']);

    // 同時套用圖層與標籤篩選
    const studentConga = buildTimelineModel(doc, 100_000, {
      layerFilter: 'student-local',
      tagFilter: 'conga',
    });
    expect(studentConga.markers.map((m) => m.id)).toEqual(['s2', 's3']);
  });

  test('依動態 minSpacingPct 決定是否分道，並對異常與越界值做夾緊保護', () => {
    const doc = {
      anchors: [],
      layers: [
        {
          id: 'teacher-default',
          role: 'teacher',
          author: '老師',
          notes: [
            { id: 'n1', startMs: 10_000, tag: 'conga', text: '第一點' },
            { id: 'n2', startMs: 13_000, tag: 'clave', text: '第二點（距離 3%）' },
          ],
        },
      ],
    };

    // 預設 0.025（2.5%）：10_000 與 13_000 相距 3% >= 2.5%，留在同一軌 lane 0
    const defaultModel = buildTimelineModel(doc, 100_000);
    expect(defaultModel.markers.map((m) => m.lane)).toEqual([0, 0]);
    expect(defaultModel.laneCount).toBe(1);

    // 窄螢幕觸控熱區 44 / 320 ≈ 0.1375：3% < 13.75%，拆到 lane 0 與 lane 1
    const narrowTouchModel = buildTimelineModel(doc, 100_000, { minSpacingPct: 44 / 320 });
    expect(narrowTouchModel.markers.map((m) => m.lane)).toEqual([0, 1]);
    expect(narrowTouchModel.laneCount).toBe(2);

    // 極小／極大與無效值保護（夾緊於 [0.005, 0.5]；無效值退回 0.025）
    const clampedHighDoc = {
      anchors: [],
      layers: [
        {
          id: 'teacher-default',
          role: 'teacher',
          author: '老師',
          notes: [
            { id: 'h1', startMs: 10_000, tag: 'conga', text: 'A' },
            { id: 'h2', startMs: 65_000, tag: 'clave', text: 'B（距離 55%）' },
          ],
        },
      ],
    };
    // 傳入 0.9 會被夾緊至 0.5，55% >= 50% 因此維持在 lane 0
    expect(buildTimelineModel(clampedHighDoc, 100_000, { minSpacingPct: 0.9 }).markers.map((m) => m.lane)).toEqual([0, 0]);
    // 傳入 0.001 會被夾緊至 0.005；兩點相距 0.4% < 0.5% 仍須分道
    const clampedLowDoc = {
      anchors: [],
      layers: [
        {
          id: 'teacher-default',
          role: 'teacher',
          author: '老師',
          notes: [
            { id: 'l1', startMs: 10_000, tag: 'conga', text: 'A' },
            { id: 'l2', startMs: 10_400, tag: 'clave', text: 'B（距離 0.4%）' },
          ],
        },
      ],
    };
    expect(buildTimelineModel(clampedLowDoc, 100_000, { minSpacingPct: 0.001 }).markers.map((m) => m.lane)).toEqual([0, 1]);
    // 非法值（NaN / 0 / 負數）退回預設 0.025
    expect(buildTimelineModel(doc, 100_000, { minSpacingPct: NaN }).markers.map((m) => m.lane)).toEqual([0, 0]);
    expect(buildTimelineModel(doc, 100_000, { minSpacingPct: 0 }).markers.map((m) => m.lane)).toEqual([0, 0]);
    expect(buildTimelineModel(doc, 100_000, { minSpacingPct: -0.5 }).markers.map((m) => m.lane)).toEqual([0, 0]);
  });
});

describe('resolveNoteLoopRange', () => {
  const doc = {
    fallbackBpm: 160,
    anchors: [
      { ms: 10_000, beats: 8, clave: '3-2' },
      { ms: 14_000, beats: 4, clave: '2-3' },
      { ms: 16_000, beats: 8, clave: '2-3' },
    ],
    layers: [],
  };

  test('區間筆記直接使用 [startMs, endMs]', () => {
    expect(resolveNoteLoopRange({ startMs: 12_000, endMs: 19_500 }, doc, 60_000)).toEqual({
      aMs: 12_000,
      bMs: 19_500,
    });
  });

  test('小數 endMs 四捨五入後若等於 startMs，退回單點規則保證 bMs > aMs', () => {
    const res = resolveNoteLoopRange({ startMs: 1000.4, endMs: 1000.45 }, doc, 60_000);
    expect(res).toEqual({ aMs: 1000, bMs: 9000 });
    expect(res.bMs).toBeGreaterThan(res.aMs);
  });

  test('單點筆記落在樂句內時採用所屬樂句起迄', () => {
    expect(resolveNoteLoopRange({ startMs: 14_800 }, doc, 60_000)).toEqual({
      aMs: 14_000,
      bMs: 16_000,
    });
    // 也涵蓋最後一個錨點外推 1 句（16000..20000ms）
    expect(resolveNoteLoopRange({ startMs: 17_500 }, doc, 60_000)).toEqual({
      aMs: 16_000,
      bMs: 20_000,
    });
  });

  test('單點筆記不在任何樂句內時退回 [startMs, min(duration, startMs + 8000)] 且保證 bMs > aMs', () => {
    expect(resolveNoteLoopRange({ startMs: 25_000 }, doc, 60_000)).toEqual({
      aMs: 25_000,
      bMs: 33_000,
    });
    expect(resolveNoteLoopRange({ startMs: 56_000 }, doc, 60_000)).toEqual({
      aMs: 56_000,
      bMs: 60_000,
    });
    // 若 startMs 已達或超過總長度，仍保證 bMs > aMs
    const edge = resolveNoteLoopRange({ startMs: 60_000 }, doc, 60_000);
    expect(edge.aMs).toBe(60_000);
    expect(edge.bMs).toBeGreaterThan(edge.aMs);
  });
});
