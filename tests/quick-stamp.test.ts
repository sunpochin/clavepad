/* 檔案用途：測試一鍵即點即標決策邏輯、5 種標籤秒標建構與 validateDocument() 相容性。所在層：單元測試。主要關聯：src/quick-stamp.js、src/share-codec.js。 */

import { describe, expect, test } from 'bun:test';
import {
  buildInstantStampNote,
  buildInstantStampResult,
  decideTagChipAction,
  DEFAULT_STAMP_LABELS,
} from '../src/quick-stamp.js';
import { ALLOWED_TAGS, validateDocument } from '../src/share-codec.js';

const wrapNoteInValidDoc = (note: ReturnType<typeof buildInstantStampNote>) => ({
  v: 1,
  vid: 'HEv0iBz4Xlc',
  title: 'CALLE VAPOR - NOCHECITA',
  claveType: 'son',
  fallbackBpm: 168,
  loop: { aMs: null, bMs: null },
  anchors: [{ ms: 12000, beats: 8, clave: '2-3' }],
  layers: [
    {
      id: 'student-local',
      role: 'student',
      author: '我',
      notes: [note],
    },
  ],
});

describe('decideTagChipAction', () => {
  test('非編輯模式且文字為空或純空白時回傳 stamp', () => {
    expect(decideTagChipAction({ isEditing: false, draftText: '' })).toBe('stamp');
    expect(decideTagChipAction({ isEditing: false, draftText: '   \t\n  ' })).toBe('stamp');
    expect(decideTagChipAction({ isEditing: false, draftText: null })).toBe('stamp');
    expect(decideTagChipAction({ isEditing: false, draftText: undefined })).toBe('stamp');
    expect(decideTagChipAction({})).toBe('stamp');
  });

  test('草稿框有實際文字時僅切換標籤分類（select）', () => {
    expect(decideTagChipAction({ isEditing: false, draftText: '第 4 拍重音雙擊' })).toBe('select');
    expect(decideTagChipAction({ isEditing: false, draftText: '  a  ' })).toBe('select');
  });

  test('編輯既有筆記模式即使文字暫時清空也僅切換標籤（select）', () => {
    expect(decideTagChipAction({ isEditing: true, draftText: '' })).toBe('select');
    expect(decideTagChipAction({ isEditing: true, draftText: '   ' })).toBe('select');
    expect(decideTagChipAction({ isEditing: true, draftText: '修改中的說明' })).toBe('select');
  });
});

describe('buildInstantStampNote', () => {
  test('涵蓋全部 5 個允許標籤並嚴格通過 v: 1 validateDocument()', () => {
    expect(Object.keys(DEFAULT_STAMP_LABELS)).toEqual([...ALLOWED_TAGS]);

    for (const tag of ALLOWED_TAGS) {
      const note = buildInstantStampNote({
        tag,
        startMs: 12345.6,
        id: `test-${tag}`,
        nowIso: '2026-12-29T15:00:00.000Z',
      });

      expect(note).toEqual({
        id: `test-${tag}`,
        startMs: 12346,
        tag,
        text: DEFAULT_STAMP_LABELS[tag as keyof typeof DEFAULT_STAMP_LABELS],
        updatedAt: '2026-12-29T15:00:00.000Z',
      });

      const validated = validateDocument(wrapNoteInValidDoc(note));
      expect(validated.layers[0].notes).toHaveLength(1);
      expect(validated.layers[0].notes[0]).toEqual(note);
    }
  });

  test('接受 startMs = 0 並自動產生有效 id 與 updatedAt', () => {
    const note = buildInstantStampNote({ tag: 'conga', startMs: 0 });
    expect(note.startMs).toBe(0);
    expect(note.id.length).toBeGreaterThan(0);
    expect(note.updatedAt.length).toBeLessThanOrEqual(40);
    expect(() => validateDocument(wrapNoteInValidDoc(note))).not.toThrow();
  });

  test('拒絕不支援或原型鏈危險標籤', () => {
    expect(() => buildInstantStampNote({ tag: 'evil', startMs: 1000 })).toThrow();
    expect(() => buildInstantStampNote({ tag: '', startMs: 1000 })).toThrow();
    expect(() => buildInstantStampNote({ tag: '__proto__', startMs: 1000 })).toThrow();
    expect(() => buildInstantStampNote({ tag: 'toString', startMs: 1000 })).toThrow();
    expect(() => buildInstantStampNote({ tag: null as any, startMs: 1000 })).toThrow();
  });

  test('拒絕負值或非有限數 startMs', () => {
    expect(() => buildInstantStampNote({ tag: 'conga', startMs: -1 })).toThrow();
    expect(() => buildInstantStampNote({ tag: 'conga', startMs: -0.1 })).toThrow();
    expect(() => buildInstantStampNote({ tag: 'conga', startMs: Number.NaN })).toThrow();
    expect(() => buildInstantStampNote({ tag: 'conga', startMs: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => buildInstantStampNote({ tag: 'conga', startMs: Number.NEGATIVE_INFINITY })).toThrow();
    expect(() => buildInstantStampNote({ tag: 'conga', startMs: '1000' as any })).toThrow();
    expect(() => buildInstantStampNote({ tag: 'conga', startMs: null as any })).toThrow();
  });
});

describe('buildInstantStampResult', () => {
  test('以 C 快捷鍵秒標 conga 或其他標籤時，完全保留進行中的草稿／編輯標籤', () => {
    for (const draftTag of ALLOWED_TAGS) {
      const formState = { selectedTag: draftTag };
      const result = buildInstantStampResult({
        stampTag: 'conga',
        draftTag: formState.selectedTag,
        startMs: 24500,
        id: `stamp-${draftTag}`,
        nowIso: '2026-12-29T15:10:00.000Z',
      });

      expect(result.note.tag).toBe('conga');
      expect(result.note.text).toBe(DEFAULT_STAMP_LABELS.conga);
      expect(result.draftTag).toBe(draftTag);
      expect(formState.selectedTag).toBe(draftTag);
    }

    const crossOverride = buildInstantStampResult({
      stampTag: 'break',
      draftTag: 'move',
      startMs: 8000,
    });
    expect(crossOverride.note.tag).toBe('break');
    expect(crossOverride.draftTag).toBe('move');
  });

  test('draftTag 缺失或不在白名單內時安全回退為 conga，且不污染原型鏈', () => {
    expect(buildInstantStampResult({ stampTag: 'clave', draftTag: undefined, startMs: 1000 }).draftTag).toBe('conga');
    expect(buildInstantStampResult({ stampTag: 'clave', draftTag: '__proto__', startMs: 1000 }).draftTag).toBe('conga');
    expect(buildInstantStampResult({ stampTag: 'clave', draftTag: 'invalid', startMs: 1000 }).draftTag).toBe('conga');
  });
});
