/* 檔案用途：測試多組獨立循環區間書籤的驗證、防原型污染、自動命名、CRUD、JSON 匯出匯入合併、模擬 localStorage 與數字鍵 1–9 裁決。所在層：單元測試。主要關聯：src/loop-sections.js。 */

import { describe, expect, test } from 'bun:test';
import {
  ALLOWED_CLAVE_HINTS,
  createLoopSection,
  exportLoopSectionsJson,
  importLoopSectionsJson,
  loadLoopSections,
  LOOP_SECTIONS_STORAGE_PREFIX,
  MAX_LOOP_SECTIONS,
  MAX_SECTION_NAME_LENGTH,
  mergeLoopSections,
  moveLoopSection,
  removeLoopSection,
  renameLoopSection,
  resolveNumberHotkeyAction,
  saveLoopSections,
  validateLoopSection,
  validateLoopSectionsList,
} from '../src/loop-sections.js';

function createMockStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
    snapshot() {
      return Object.fromEntries(map.entries());
    },
  };
}

describe('loop-sections 常數與驗證安全護欄', () => {
  test('公開常數符合規格', () => {
    expect(LOOP_SECTIONS_STORAGE_PREFIX).toBe('clavepad-loop-sections-v1:');
    expect(MAX_LOOP_SECTIONS).toBe(30);
    expect(MAX_SECTION_NAME_LENGTH).toBe(60);
    expect([...ALLOWED_CLAVE_HINTS]).toEqual(['', '3-2', '2-3', 'none']);
  });

  test('正規化倍率、修剪換行名稱與清理不安全 ID 字元', () => {
    const longName = `  前奏\n過門 ${'A'.repeat(80)}  `;
    const validated = validateLoopSection({
      id: 'sec<script>alert(1)</script>_1',
      name: longName,
      aMs: 1200.4,
      bMs: 9800.6,
      rate: 0.854,
      claveHint: '2-3',
    });
    expect(validated.id).toBe('secscriptalert1script_1');
    expect(validated.name.length).toBe(60);
    expect(validated.name.includes('\n')).toBe(false);
    expect(validated.aMs).toBe(1200);
    expect(validated.bMs).toBe(9801);
    expect(validated.rate).toBe(0.85);
    expect(validated.claveHint).toBe('2-3');

    expect(validateLoopSection({ id: 'lo', name: '低速', aMs: 0, bMs: 2000, rate: 0.1 }).rate).toBe(0.25);
    expect(validateLoopSection({ id: 'hi', name: '高速', aMs: 0, bMs: 2000, rate: 5 }).rate).toBe(2);
    expect(validateLoopSection({ id: 'nan', name: '預設', aMs: 0, bMs: 2000, rate: Number.NaN }).rate).toBe(1);
  });

  test('拒絕無效時間區間、非法 Clave 標記、原型污染鍵與循環參照', () => {
    expect(() => validateLoopSection(null)).toThrow();
    expect(() => validateLoopSection([])).toThrow();
    expect(() => validateLoopSection({ aMs: -1, bMs: 1000 })).toThrow();
    expect(() => validateLoopSection({ aMs: 5000, bMs: 5000 })).toThrow();
    expect(() => validateLoopSection({ aMs: 5000, bMs: 3000 })).toThrow();
    // 四捨五入後相等的極短區間亦應拒絕
    expect(() => validateLoopSection({ aMs: 1000.1, bMs: 1000.4 })).toThrow();
    expect(() => validateLoopSection({ aMs: 0, bMs: 1000, claveHint: '4-4' })).toThrow();

    const protoObj = JSON.parse('{"id":"x","name":"bad","aMs":0,"bMs":1000,"__proto__":{"polluted":true}}');
    expect(() => validateLoopSection(protoObj)).toThrow();

    const ctorObj = JSON.parse('{"id":"x","name":"bad","aMs":0,"bMs":1000,"constructor":{}}');
    expect(() => validateLoopSection(ctorObj)).toThrow();

    const prototypeObj = JSON.parse('{"id":"x","name":"bad","aMs":0,"bMs":1000,"prototype":{}}');
    expect(() => validateLoopSection(prototypeObj)).toThrow();

    const cyclic: Record<string, unknown> = { id: 'c', name: 'loop', aMs: 0, bMs: 1000 };
    cyclic.self = cyclic;
    expect(() => validateLoopSection(cyclic)).toThrow();
  });

  test('清單驗證依 id 去重並阻擋超過上限', () => {
    const deduped = validateLoopSectionsList([
      { id: 'dup', name: '第一筆', aMs: 0, bMs: 2000 },
      { id: 'dup', name: '重複筆', aMs: 1000, bMs: 3000 },
      { id: 'two', name: '第二筆', aMs: 4000, bMs: 8000 },
    ]);
    expect(deduped.length).toBe(2);
    expect(deduped[0].name).toBe('第一筆');

    const overflow = Array.from({ length: MAX_LOOP_SECTIONS + 1 }, (_, i) => ({
      id: `s-${i}`,
      name: `區間 ${i}`,
      aMs: i * 1000,
      bMs: i * 1000 + 500,
    }));
    expect(() => validateLoopSectionsList(overflow)).toThrow();
  });
});

describe('createLoopSection 與不可變 CRUD', () => {
  test('留白名稱會自動填入序號與時間範圍，非法區間會拋錯', () => {
    const sec = createLoopSection({ name: '   ', aMs: 12000, bMs: 28500, rate: 0.75, claveHint: '3-2' }, 2);
    expect(sec.name).toBe('區間 #3 (0:12.0–0:28.5)');
    expect(sec.rate).toBe(0.75);
    expect(sec.claveHint).toBe('3-2');

    const custom = createLoopSection({ name: '  Montuno 加速  ', aMs: 0, bMs: 4000 }, 0);
    expect(custom.name).toBe('Montuno 加速');

    expect(() => createLoopSection({ name: 'bad', aMs: 5000, bMs: 2000 }, 0)).toThrow();
    expect(() => createLoopSection({ name: 'bad', aMs: -10, bMs: 2000 }, 0)).toThrow();
  });

  test('rename / remove / move 皆為純函式且邊界安全', () => {
    const s1 = validateLoopSection({ id: 'a', name: '前奏', aMs: 0, bMs: 4000 });
    const s2 = validateLoopSection({ id: 'b', name: '主歌', aMs: 4000, bMs: 8000 });
    const s3 = validateLoopSection({ id: 'c', name: '過門', aMs: 8000, bMs: 12000 });
    const original = [s1, s2, s3];

    const renamed = renameLoopSection(original, 'b', '  主歌 Conga 雙擊  ');
    expect(renamed[1].name).toBe('主歌 Conga 雙擊');
    expect(original[1].name).toBe('主歌');

    // 空白新名稱不清空原本書籤名稱
    expect(renameLoopSection(original, 'b', '   ')[1].name).toBe('主歌');

    const movedUp = moveLoopSection(original, 'b', -1);
    expect(movedUp.map((s) => s.id)).toEqual(['b', 'a', 'c']);
    expect(original.map((s) => s.id)).toEqual(['a', 'b', 'c']);

    const movedDown = moveLoopSection(original, 'b', 1);
    expect(movedDown.map((s) => s.id)).toEqual(['a', 'c', 'b']);

    // 邊界與不存在 ID 皆維持原順序
    expect(moveLoopSection(original, 'a', -1).map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(moveLoopSection(original, 'c', 1).map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(moveLoopSection(original, 'missing', 1).map((s) => s.id)).toEqual(['a', 'b', 'c']);

    const removed = removeLoopSection(original, 'b');
    expect(removed.map((s) => s.id)).toEqual(['a', 'c']);
    expect(original.length).toBe(3);
  });
});

describe('mergeLoopSections 與 JSON 匯出／匯入往返', () => {
  test('非破壞性合併依 id 去重並尊重上限', () => {
    const existing = Array.from({ length: MAX_LOOP_SECTIONS - 1 }, (_, i) =>
      validateLoopSection({ id: `ex-${i}`, name: `既有 ${i}`, aMs: i * 1000, bMs: i * 1000 + 500 }),
    );
    const incoming = [
      validateLoopSection({ id: 'ex-0', name: '覆蓋嘗試', aMs: 100, bMs: 200 }),
      validateLoopSection({ id: 'new-1', name: '新增 1', aMs: 500, bMs: 1500 }),
      validateLoopSection({ id: 'new-2', name: '超出上限', aMs: 1500, bMs: 2500 }),
    ];

    const res = mergeLoopSections(existing, incoming);
    expect(res.sections.length).toBe(MAX_LOOP_SECTIONS);
    expect(res.sections[0].name).toBe('既有 0');
    expect(res.added).toBe(1);
    expect(res.skippedDuplicates).toBe(1);
    expect(res.skippedLimit).toBe(1);

    const poisoned = JSON.parse('[{"id":"p","name":"x","aMs":0,"bMs":1000,"__proto__":{"a":1}}]');
    expect(() => mergeLoopSections(existing.slice(0, 1), poisoned)).toThrow();
  });

  test('匯出與匯入 JSON 完整往返並阻擋惡意／錯誤格式檔案', () => {
    const list = [
      validateLoopSection({ id: 's1', name: '前奏 2-3', aMs: 0, bMs: 8000, rate: 0.85, claveHint: '2-3' }),
      validateLoopSection({ id: 's2', name: '過門翻邊變 3-2', aMs: 8000, bMs: 14500, rate: 0.75, claveHint: '3-2' }),
    ];
    const json = exportLoopSectionsJson('yt:HEv0iBz4Xlc', 'CALLE VAPOR - NOCHECITA', list);
    const parsed = importLoopSectionsJson(json);

    expect(parsed.v).toBe(1);
    expect(parsed.videoKey).toBe('yt:HEv0iBz4Xlc');
    expect(parsed.title).toBe('CALLE VAPOR - NOCHECITA');
    expect(parsed.sections).toEqual(list);

    // 錯誤類型、版本、空字串、損毀 JSON、超大檔案與原型污染皆須拒絕
    expect(() => importLoopSectionsJson('')).toThrow();
    expect(() => importLoopSectionsJson('{bad json')).toThrow();
    expect(() => importLoopSectionsJson(JSON.stringify({ v: 1, vid: 'HEv0iBz4Xlc', layers: [] }))).toThrow();
    expect(() => importLoopSectionsJson(JSON.stringify({ type: 'clavepad-loop-sections', v: 2, sections: [] }))).toThrow();
    expect(() => importLoopSectionsJson('{"type":"clavepad-loop-sections","v":1,"__proto__":{"polluted":true},"sections":[]}')).toThrow();
    const oversized = JSON.stringify({ type: 'clavepad-loop-sections', v: 1, title: 'x'.repeat(270 * 1024), sections: [] });
    expect(() => importLoopSectionsJson(oversized)).toThrow();
  });
});

describe('loadLoopSections / saveLoopSections 模擬 localStorage', () => {
  test('正常讀寫並使用指定鍵名前綴', () => {
    const storage = createMockStorage();
    const items = [
      validateLoopSection({ id: 's1', name: 'Montuno', aMs: 10000, bMs: 22000, rate: 1, claveHint: '3-2' }),
    ];
    expect(saveLoopSections('yt:HEv0iBz4Xlc', items, storage)).toBe(true);
    expect(Object.keys(storage.snapshot())).toEqual(['clavepad-loop-sections-v1:yt:HEv0iBz4Xlc']);
    expect(loadLoopSections('yt:HEv0iBz4Xlc', storage)).toEqual(items);
  });

  test('儲存不可用、拋出例外或資料損毀時安全退回空陣列／false', () => {
    expect(loadLoopSections('yt:HEv0iBz4Xlc', null)).toEqual([]);
    expect(saveLoopSections('yt:HEv0iBz4Xlc', [], null)).toBe(false);

    const corrupt = createMockStorage({
      'clavepad-loop-sections-v1:yt:bad': '{not valid json',
      'clavepad-loop-sections-v1:yt:proto': '[{"id":"x","name":"a","aMs":0,"bMs":1000,"__proto__":{"ok":true}}]',
      'clavepad-loop-sections-v1:yt:inv': '[{"id":"x","name":"a","aMs":5000,"bMs":2000}]',
    });
    expect(loadLoopSections('yt:bad', corrupt)).toEqual([]);
    expect(loadLoopSections('yt:proto', corrupt)).toEqual([]);
    expect(loadLoopSections('yt:inv', corrupt)).toEqual([]);

    const throwingStorage = {
      getItem() { throw new Error('denied'); },
      setItem() { throw new Error('quota exceeded'); },
    };
    expect(loadLoopSections('yt:HEv0iBz4Xlc', throwingStorage)).toEqual([]);
    expect(saveLoopSections('yt:HEv0iBz4Xlc', [], throwingStorage)).toBe(false);
  });

  test('globalThis.localStorage getter 拋出 SecurityError 時仍安全退回空陣列／false', () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Storage access denied', 'SecurityError');
      },
    });
    try {
      // 未傳入 storage 時不得在預設參數求值階段直接拋出例外
      const sample = [
        validateLoopSection({ id: 'sec-1', name: '前奏', aMs: 0, bMs: 4000 }),
      ];
      expect(loadLoopSections('yt:HEv0iBz4Xlc')).toEqual([]);
      expect(saveLoopSections('yt:HEv0iBz4Xlc', sample)).toBe(false);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, 'localStorage', originalDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    }
  });
});

describe('resolveNumberHotkeyAction 數字鍵 1–9 與鍵 4 相容裁決', () => {
  test('打拍區展開或區間少於 4 段時，按 4 優先標記 4 拍過門', () => {
    expect(resolveNumberHotkeyAction({ key: '4', tapperOpen: true, sectionsCount: 6 })).toEqual({ action: 'tap-bridge' });
    expect(resolveNumberHotkeyAction({ key: '4', tapperOpen: false, sectionsCount: 0 })).toEqual({ action: 'tap-bridge' });
    expect(resolveNumberHotkeyAction({ key: '4', tapperOpen: false, sectionsCount: 3 })).toEqual({ action: 'tap-bridge' });
  });

  test('打拍區收合且至少有 4 段時，按 4 切換至第 4 段（index 3）', () => {
    expect(resolveNumberHotkeyAction({ key: '4', tapperOpen: false, sectionsCount: 4 })).toEqual({ action: 'select-section', index: 3 });
    expect(resolveNumberHotkeyAction({ key: '4', tapperOpen: false, sectionsCount: 9 })).toEqual({ action: 'select-section', index: 3 });
  });

  test('其餘 1–9 依區間數量切換或忽略無效輸入', () => {
    expect(resolveNumberHotkeyAction({ key: '1', tapperOpen: true, sectionsCount: 2 })).toEqual({ action: 'select-section', index: 0 });
    expect(resolveNumberHotkeyAction({ key: '2', tapperOpen: false, sectionsCount: 2 })).toEqual({ action: 'select-section', index: 1 });
    expect(resolveNumberHotkeyAction({ key: '3', tapperOpen: false, sectionsCount: 2 })).toEqual({ action: 'none' });
    expect(resolveNumberHotkeyAction({ key: '9', tapperOpen: false, sectionsCount: 12 })).toEqual({ action: 'select-section', index: 8 });
    expect(resolveNumberHotkeyAction({ key: '9', tapperOpen: false, sectionsCount: 5 })).toEqual({ action: 'none' });
    expect(resolveNumberHotkeyAction({ key: '0', tapperOpen: false, sectionsCount: 10 })).toEqual({ action: 'none' });
    expect(resolveNumberHotkeyAction({ key: '10', tapperOpen: false, sectionsCount: 15 })).toEqual({ action: 'none' });
    expect(resolveNumberHotkeyAction({ key: 's', tapperOpen: false, sectionsCount: 10 })).toEqual({ action: 'none' });
  });
});
