/* 檔案用途：測試 LA On1 / NY On2 腳步對照映射、4 拍過門停用後半段與非法模式安全回退。所在層：單元測試。主要關聯：src/footwork.js。 */

import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { FOOTWORK_MODES, getFootworkLegend, getFootworkMap } from '../src/footwork.js';

describe('FOOTWORK_MODES & safe fallback', () => {
  test('匯出固定三種模式且未知模式安全退回 off', () => {
    expect(FOOTWORK_MODES).toEqual(['off', 'on1', 'on2']);

    for (const invalid of ['on3', '', null, undefined, 123, '__proto__']) {
      const res = getFootworkMap(invalid as any);
      expect(res.mode).toBe('off');
      expect(res.beats).toEqual([]);
      expect(getFootworkLegend(invalid as any)).toBe(getFootworkLegend('off'));
    }
  });

  test('off 模式不啟用任何腳步', () => {
    const off8 = getFootworkMap('off');
    expect(off8).toEqual({ mode: 'off', phraseBeats: 8, beats: [] });

    const off4 = getFootworkMap('off', 4);
    expect(off4).toEqual({ mode: 'off', phraseBeats: 4, beats: [] });
  });
});

describe('LA On1 (getFootworkMap)', () => {
  test('1,2,3 與 5,6,7 踩步，4,8 暫停，1 前踩 / 5 後踩為 Break 拍並對齊 16 格偶數步', () => {
    const map = getFootworkMap('on1');
    expect(map.mode).toBe('on1');
    expect(map.phraseBeats).toBe(8);
    expect(map.beats).toHaveLength(8);
    expect(map.beats.map((b) => b.step)).toEqual([0, 2, 4, 6, 8, 10, 12, 14]);

    const activeBeats = map.beats.filter((b) => b.active).map((b) => b.beat);
    const pauseBeats = map.beats.filter((b) => b.action === 'pause').map((b) => b.beat);
    const breakBeats = map.beats.filter((b) => b.isBreak).map((b) => b.beat);

    expect(activeBeats).toEqual([1, 2, 3, 5, 6, 7]);
    expect(pauseBeats).toEqual([4, 8]);
    expect(breakBeats).toEqual([1, 5]);

    expect(map.beats[0].breakDir).toBe('forward');
    expect(map.beats[0].stepLabel).toBe('前踩');
    expect(map.beats[4].breakDir).toBe('back');
    expect(map.beats[4].stepLabel).toBe('後踩');
  });
});

describe('NY On2 (getFootworkMap)', () => {
  test('2,3,4 與 6,7,8 踩步，1,5 預備暫停，2/6 對齊 Conga Slap、4/8 對齊 Conga Open', () => {
    const map = getFootworkMap('on2');
    expect(map.mode).toBe('on2');
    expect(map.phraseBeats).toBe(8);
    expect(map.beats).toHaveLength(8);
    expect(map.beats.map((b) => b.step)).toEqual([0, 2, 4, 6, 8, 10, 12, 14]);

    const activeBeats = map.beats.filter((b) => b.active).map((b) => b.beat);
    const pauseBeats = map.beats.filter((b) => b.action === 'pause').map((b) => b.beat);
    const breakBeats = map.beats.filter((b) => b.isBreak).map((b) => b.beat);
    const slapBeats = map.beats.filter((b) => b.percussionCue === 'slap').map((b) => b.beat);
    const openBeats = map.beats.filter((b) => b.percussionCue === 'open').map((b) => b.beat);

    expect(activeBeats).toEqual([2, 3, 4, 6, 7, 8]);
    expect(pauseBeats).toEqual([1, 5]);
    expect(breakBeats).toEqual([2, 6]);
    expect(slapBeats).toEqual([2, 6]);
    expect(openBeats).toEqual([4, 8]);

    expect(map.beats[1].breakDir).toBe('forward');
    expect(map.beats[5].breakDir).toBe('back');
    expect(map.beats[3].percussionLabel).toContain('Open');
    expect(map.beats[1].percussionLabel).toContain('Slap');
  });
});

describe('4 拍過門（phraseBeats === 4）停用第 5–8 拍', () => {
  test('On1 與 On2 在 4 拍過門時都停用 5–8 拍，避免幽靈拍數', () => {
    for (const mode of ['on1', 'on2'] as const) {
      const map = getFootworkMap(mode, 4);
      expect(map.phraseBeats).toBe(4);
      expect(map.beats).toHaveLength(8);

      const firstHalf = map.beats.slice(0, 4);
      const secondHalf = map.beats.slice(4, 8);

      expect(firstHalf.every((b) => !b.inactive)).toBe(true);
      expect(secondHalf.map((b) => b.beat)).toEqual([5, 6, 7, 8]);
      for (const b of secondHalf) {
        expect(b.inactive).toBe(true);
        expect(b.active).toBe(false);
        expect(b.action).toBe('bridge-off');
        expect(b.isBreak).toBe(false);
        expect(b.percussionCue).toBeNull();
      }
    }
  });
});

describe('getFootworkLegend', () => {
  test('回傳繁體中文教學與打擊樂對照說明', () => {
    expect(getFootworkLegend('off')).toContain('關閉');
    expect(getFootworkLegend('on1')).toContain('1-2-3');
    expect(getFootworkLegend('on1')).toContain('Break');
    expect(getFootworkLegend('on2')).toContain('Conga Slap');
    expect(getFootworkLegend('on2')).toContain('Conga Open');
  });
});

describe('UI 結構與 XSS 安全回歸檢查', () => {
  test('index.html 將 #footwork-guide 放在 #beat-stage-wrap 內且位於 #blind-veil 之前', () => {
    const html = readFileSync(path.resolve(import.meta.dir, '../index.html'), 'utf8');
    const stageIdx = html.indexOf('id="beat-stage-wrap"');
    const guideIdx = html.indexOf('id="footwork-guide"');
    const veilIdx = html.indexOf('id="blind-veil"');
    expect(stageIdx).toBeGreaterThan(-1);
    expect(guideIdx).toBeGreaterThan(stageIdx);
    expect(veilIdx).toBeGreaterThan(guideIdx);
  });

  test('src/ 全部程式碼不使用 innerHTML / outerHTML / insertAdjacentHTML', () => {
    const srcDir = path.resolve(import.meta.dir, '../src');
    const files = readdirSync(srcDir).filter((f) => f.endsWith('.js') || f.endsWith('.ts'));
    for (const file of files) {
      const code = readFileSync(path.join(srcDir, file), 'utf8');
      expect(code).not.toMatch(/\b(innerHTML|outerHTML|insertAdjacentHTML)\b/);
    }
  });
});
