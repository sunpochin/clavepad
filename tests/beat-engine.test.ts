/* 檔案用途：測試 YouTube ID 解析、分段錨點內插（漂拍與 4 拍過門翻拍）、16 格半拍重音與平滑時鐘。所在層：單元測試。主要關聯：src/beat-engine.js。 */

import { describe, expect, test } from 'bun:test';
import {
  createSmoothClock,
  evaluateBeatPosition,
  formatTimeMs,
  getAccentMap,
  normalizeAnchors,
  parseTimeString,
  parseYouTubeId,
} from '../src/beat-engine.js';

describe('parseYouTubeId', () => {
  test('支援使用者提供的 4 種真實 YouTube 網址與常見格式', () => {
    expect(parseYouTubeId('https://www.youtube.com/watch?v=OYtHvS7n7ic')).toBe('OYtHvS7n7ic');
    expect(parseYouTubeId('https://www.youtube.com/watch?v=HEv0iBz4Xlc')).toBe('HEv0iBz4Xlc');
    expect(parseYouTubeId('https://www.youtube.com/watch?v=r2-N4hh2DWM')).toBe('r2-N4hh2DWM');
    expect(parseYouTubeId('https://www.youtube.com/watch?v=qkoqQUcGH1A&list=RDqkoqQUcGH1A&start_radio=1')).toBe('qkoqQUcGH1A');
    expect(parseYouTubeId('https://youtu.be/HEv0iBz4Xlc?t=12')).toBe('HEv0iBz4Xlc');
    expect(parseYouTubeId('https://www.youtube.com/shorts/r2-N4hh2DWM')).toBe('r2-N4hh2DWM');
    expect(parseYouTubeId('https://music.youtube.com/watch?v=OYtHvS7n7ic&feature=share')).toBe('OYtHvS7n7ic');
    expect(parseYouTubeId('HEv0iBz4Xlc')).toBe('HEv0iBz4Xlc');
  });

  test('拒絕無效字串與非 YouTube 網域', () => {
    expect(parseYouTubeId('')).toBeNull();
    expect(parseYouTubeId('https://example.com/watch?v=HEv0iBz4Xlc')).toBeNull();
    expect(parseYouTubeId('short')).toBeNull();
    expect(parseYouTubeId('https://www.youtube.com/watch?v=too_short')).toBeNull();
  });
});

describe('normalizeAnchors & evaluateBeatPosition', () => {
  test('排序並移除重複毫秒錨點', () => {
    const out = normalizeAnchors([
      { ms: 5000, beats: 8, clave: '2-3' },
      { ms: 2000, beats: 4, clave: '3-2' },
      { ms: 5000, beats: 8, clave: '3-2' },
    ]);
    expect(out).toEqual([
      { ms: 2000, beats: 4, clave: '3-2' },
      { ms: 5000, beats: 8, clave: '3-2' },
    ]);
  });

  test('處理真人樂團漂拍與 4 拍過門翻拍（3-2 → 2-3）', () => {
    const beatMap = {
      claveType: 'son' as const,
      fallbackBpm: 160,
      anchors: [
        // 0–3200ms：8 拍（每拍 400ms → 150 BPM），3-2
        { ms: 0, beats: 8, clave: '3-2' as const },
        // 3200–4600ms：4 拍過門（每拍 350ms → ~171.4 BPM），翻邊後仍由該錨點控制
        { ms: 3200, beats: 4, clave: '2-3' as const },
        // 4600–7400ms：8 拍（每拍 350ms），2-3
        { ms: 4600, beats: 8, clave: '2-3' as const },
      ],
    };

    // 第 1 句的 4&（index 7）位於 3.5 拍 = 1400ms
    const p1 = evaluateBeatPosition(beatMap, 1400);
    expect(p1.outOfRange).toBe(false);
    expect(p1.subStep).toBe(7);
    expect(p1.stepLabel).toBe('4&');
    expect(p1.isHalfBeat).toBe(true);
    expect(p1.clave).toBe('3-2');
    expect(p1.localBpm).toBe(150);

    // 4 拍過門的 2&（index 3）位於 3200 + 1.5*350 = 3725ms
    const bridge = evaluateBeatPosition(beatMap, 3725);
    expect(bridge.phraseBeats).toBe(4);
    expect(bridge.subStep).toBe(3);
    expect(bridge.stepLabel).toBe('2&');
    expect(bridge.clave).toBe('2-3');

    // 遠超出標記區（> 7400 + 2800 = 10200ms）時誠實回報 outOfRange
    const far = evaluateBeatPosition(beatMap, 12000);
    expect(far.outOfRange).toBe(true);
    expect(far.subStep).toBe(-1);
  });

  test('單一錨點時使用 fallbackBpm 外推，並能顯示半拍邊界', () => {
    const pos = evaluateBeatPosition(
      { claveType: 'rumba', fallbackBpm: 120, anchors: [{ ms: 1000, beats: 8, clave: '3-2' }] },
      1750, // 750ms = 1.5 beats → index 3 (2&)
    );
    expect(pos.outOfRange).toBe(false);
    expect(pos.subStep).toBe(3);
    expect(pos.stepLabel).toBe('2&');
    expect(pos.claveType).toBe('rumba');
  });
});

describe('getAccentMap', () => {
  const activeSteps = (filter: any, type: 'son' | 'rumba', dir: '3-2' | '2-3') =>
    getAccentMap(filter, type, dir).filter((c) => c.active).map((c) => c.step);

  test('1-5 濾鏡只亮 1 (0) 與 5 (8)', () => {
    expect(activeSteps('1-5', 'son', '3-2')).toEqual([0, 8]);
  });

  test('Conga 濾鏡含 Slap (2,6) 與 Open 雙擊 (4,4&,8,8&)', () => {
    const map = getAccentMap('conga', 'son', '3-2');
    expect(map.filter((c) => c.primary === 'slap').map((c) => c.step)).toEqual([2, 10]);
    expect(map.filter((c) => c.primary === 'open').map((c) => c.step)).toEqual([6, 7, 14, 15]);
  });

  test('Son Clave 3-2 與 2-3 擊點精確', () => {
    expect(activeSteps('son-clave', 'son', '3-2')).toEqual([0, 3, 6, 10, 12]);
    expect(activeSteps('son-clave', 'son', '2-3')).toEqual([2, 4, 8, 11, 14]);
  });

  test('Rumba Clave 第 3 擊延後半拍（4& 與 8&）', () => {
    expect(activeSteps('rumba-clave', 'rumba', '3-2')).toEqual([0, 3, 7, 10, 12]);
    expect(activeSteps('rumba-clave', 'rumba', '2-3')).toEqual([2, 4, 8, 11, 15]);
  });
});

describe('createSmoothClock & 時間格式化', () => {
  test('小誤差柔和修正、大誤差（seek）硬貼齊、暫停立即凍結', () => {
    const clock = createSmoothClock({ softThresholdMs: 280, correctionGain: 0.25 });
    clock.reset(1000);
    clock.setPlaying(true, 0, 1);

    // 過 100ms 預期在 1100ms，YouTube 回報 1200ms（誤差 +100ms < 280ms）→ 柔和修正 +25ms = 1125ms
    expect(clock.sync(1200, 100, 1)).toBe(1125);

    // 使用者拖進度條跳到 5000ms（誤差 >= 280ms）→ 硬貼齊
    expect(clock.sync(5000, 150, 1)).toBe(5000);

    // 暫停後時間不再往前跑
    clock.setPlaying(false, 200, 1);
    const frozen = clock.read(200);
    expect(clock.read(2000)).toBe(frozen);
  });

  test('時間格式化與解析往返正確', () => {
    expect(formatTimeMs(83450)).toBe('1:23.4');
    expect(formatTimeMs(83450, true)).toBe('1:23.450');
    expect(parseTimeString('1:23.4')).toBe(83400);
    expect(parseTimeString('12.5')).toBe(12500);
    expect(parseTimeString('bad')).toBeNull();
  });
});
