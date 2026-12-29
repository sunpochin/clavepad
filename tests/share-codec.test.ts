/* 檔案用途：測試共筆白名單驗證、deflate-raw 網址壓縮往返、防原型污染與非破壞性圖層合併。所在層：單元測試。主要關聯：src/share-codec.js。 */

import { describe, expect, test } from 'bun:test';
import {
  decodeSharePayload,
  encodeSharePayload,
  mergeDocuments,
  validateDocument,
} from '../src/share-codec.js';

const baseDoc = {
  v: 1,
  vid: 'HEv0iBz4Xlc',
  title: 'CALLE VAPOR - NOCHECITA',
  claveType: 'son' as const,
  fallbackBpm: 168,
  loop: { aMs: 12000, bMs: 28000 },
  anchors: [
    { ms: 12000, beats: 8 as const, clave: '2-3' as const },
    { ms: 14857, beats: 8 as const, clave: '2-3' as const },
  ],
  layers: [
    {
      id: 'teacher-default',
      role: 'teacher' as const,
      author: '老師',
      notes: [
        { id: 't-1', startMs: 12000, endMs: 18000, tag: 'conga', text: '聽 4/4& 雙擊' },
      ],
    },
    {
      id: 'student-local',
      role: 'student' as const,
      author: '小明',
      notes: [
        { id: 's-1', startMs: 14857, tag: 'tip', text: '這裡先降速 0.75x' },
      ],
    },
  ],
};

describe('encodeSharePayload / decodeSharePayload', () => {
  test('deflate-raw 壓縮往返並符合短網址上限', async () => {
    const encoded = await encodeSharePayload(baseDoc, {
      includeBeatMap: true,
      includeTeacher: true,
      includeStudentIds: ['student-local'],
    });
    expect(encoded.token.startsWith('z1.') || encoded.token.startsWith('j1.')).toBe(true);
    expect(encoded.fitsUrl).toBe(true);

    const decoded = await decodeSharePayload(`https://example.com/${encoded.fullHash}`);
    expect(decoded.vid).toBe(baseDoc.vid);
    expect(decoded.anchors).toEqual(baseDoc.anchors);
    expect(decoded.layers.length).toBe(2);
    expect(decoded.layers[0].notes[0].text).toBe('聽 4/4& 雙擊');
  });

  test('可只分享老師層與底圖而不夾帶學生筆記', async () => {
    const encoded = await encodeSharePayload(baseDoc, {
      includeBeatMap: true,
      includeTeacher: true,
      includeStudentIds: [],
    });
    const decoded = await decodeSharePayload(encoded.fullHash);
    expect(decoded.layers.length).toBe(1);
    expect(decoded.layers[0].role).toBe('teacher');
  });
});

describe('validateDocument 安全護欄', () => {
  test('拒絕原型污染鍵、非法標籤與倒置區間', () => {
    const protoObj = JSON.parse('{"v":1,"vid":"HEv0iBz4Xlc","__proto__":{"polluted":true}}');
    expect(() => validateDocument(protoObj)).toThrow();

    expect(() =>
      validateDocument({
        ...baseDoc,
        layers: [{ id: 'bad', role: 'student', author: 'A', notes: [{ id: 'n1', startMs: 1000, tag: 'evil', text: 'hi' }] }],
      }),
    ).toThrow();

    expect(() =>
      validateDocument({
        ...baseDoc,
        layers: [{ id: 'bad', role: 'student', author: 'A', notes: [{ id: 'n1', startMs: 5000, endMs: 3000, tag: 'tip', text: 'hi' }] }],
      }),
    ).toThrow();

    expect(() => validateDocument({ ...baseDoc, loop: { aMs: 5000, bMs: 2000 } })).toThrow();
  });

  test('拒絕超過 1000 字元以外的長文截斷以外的超大 payload 與超多錨點', () => {
    const tooManyAnchors = Array.from({ length: 205 }, (_, i) => ({ ms: i * 1000, beats: 8, clave: '3-2' }));
    expect(() => validateDocument({ ...baseDoc, anchors: tooManyAnchors })).toThrow();
  });
});

describe('mergeDocuments 非破壞性分層合併', () => {
  test('匯入同學連結（同樣叫 student-local）會獨立成同學層且不覆蓋本地筆記，重匯冪等', () => {
    const peerIncoming = {
      ...baseDoc,
      layers: [
        {
          id: 'teacher-default',
          role: 'teacher' as const,
          author: '老師',
          notes: [
            { id: 't-1', startMs: 12000, endMs: 18000, tag: 'conga', text: '聽 4/4& 雙擊' },
            { id: 't-2', startMs: 20000, tag: 'clave', text: '老師補充：注意第 6 拍' },
          ],
        },
        {
          id: 'student-local',
          role: 'student' as const,
          author: '小華',
          notes: [{ id: 'hua-1', startMs: 16000, tag: 'move', text: '右轉重心留前腳' }],
        },
      ],
    };

    const first = mergeDocuments(baseDoc, peerIncoming, {
      importBeatMap: true,
      importTeacher: true,
      importPeerLayers: true,
    });

    expect(first.summary.addedNotes).toBe(2); // t-2 + hua-1
    expect(first.summary.addedLayers).toBe(1); // 小華獨立圖層
    expect(first.document.layers.find((l) => l.id === 'student-local')?.notes[0].text).toBe('這裡先降速 0.75x');
    expect(first.document.layers.some((l) => l.author === '小華' && l.id !== 'student-local')).toBe(true);

    // 再次合併同一份資料必須完全冪等
    const second = mergeDocuments(first.document, peerIncoming, {
      importBeatMap: true,
      importTeacher: true,
      importPeerLayers: true,
    });
    expect(second.summary.addedNotes).toBe(0);
    expect(second.summary.addedLayers).toBe(0);
  });
});
