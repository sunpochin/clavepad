/* 檔案用途：測試 CC0 靜態曲譜庫載入器、路徑穿越防護、Schema／原型污染阻擋、AbortSignal 取消、非破壞性合併與驗證腳本。所在層：單元測試。主要關聯：src/catalog.js、src/share-codec.js、scripts/validate-catalog.ts。 */

import { describe, expect, test } from 'bun:test';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fetchCommunityBeatMap } from '../src/catalog.js';
import { MAX_PAYLOAD_BYTES, mergeDocuments } from '../src/share-codec.js';
import { validateCatalogDirectory } from '../scripts/validate-catalog.ts';

const VALID_VID = 'HEv0iBz4Xlc';

const validCatalogDoc = {
  v: 1,
  vid: VALID_VID,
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
      author: '社群範本',
      notes: [
        { id: 'cat-1', startMs: 12000, tag: 'conga', text: '[社群範本] 聽 4/4& 雙擊' },
      ],
    },
  ],
};

describe('fetchCommunityBeatMap', () => {
  test('成功抓取並通過 v1 schema 驗證與正規化', async () => {
    let seenUrl = '';
    let seenSignal: AbortSignal | undefined;
    const controller = new AbortController();

    const doc = await fetchCommunityBeatMap(VALID_VID, {
      basePath: './catalog/',
      signal: controller.signal,
      fetchImpl: async (url, init) => {
        seenUrl = String(url);
        seenSignal = init?.signal ?? undefined;
        return new Response(JSON.stringify(validCatalogDoc), {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
      },
    });

    expect(seenUrl).toBe(`./catalog/${VALID_VID}.json`);
    expect(seenSignal).toBe(controller.signal);
    expect(doc).not.toBeNull();
    expect(doc?.vid).toBe(VALID_VID);
    expect(doc?.anchors.length).toBe(2);
    expect(doc?.layers[0].notes[0].id).toBe('cat-1');
  });

  test('非法 vid 與路徑穿越字串會在呼叫 fetchImpl 前立即被擋下', async () => {
    let fetchCalls = 0;
    const mockFetch = async () => {
      fetchCalls++;
      return new Response('{}', { status: 200 });
    };

    const badInputs: unknown[] = [
      '',
      'short',
      'tooLongVideoId123',
      '../HEv0iBz4Xlc',
      'HEv0iBz4Xlc/..',
      'HEv0iBz4Xlc?foo=bar',
      'HEv0iBz4Xlc.json',
      'HEv0iBz4Xl!',
      'https://youtube.com/watch?v=HEv0iBz4Xlc',
      null,
      undefined,
      12345678901,
    ];

    for (const bad of badInputs) {
      const res = await fetchCommunityBeatMap(bad as string, { fetchImpl: mockFetch });
      expect(res).toBeNull();
    }
    expect(fetchCalls).toBe(0);
  });

  test('HTTP 404、500 與網路離線例外皆安靜回傳 null', async () => {
    const res404 = await fetchCommunityBeatMap(VALID_VID, {
      fetchImpl: async () => new Response('Not Found', { status: 404 }),
    });
    expect(res404).toBeNull();

    const res500 = await fetchCommunityBeatMap(VALID_VID, {
      fetchImpl: async () => new Response('Server Error', { status: 500 }),
    });
    expect(res500).toBeNull();

    const resOffline = await fetchCommunityBeatMap(VALID_VID, {
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    expect(resOffline).toBeNull();
  });

  test('拒絕損毀 JSON、原型污染鍵、非法 schema 與超大回應', async () => {
    const malformed = await fetchCommunityBeatMap(VALID_VID, {
      fetchImpl: async () => new Response('{not-json', { status: 200 }),
    });
    expect(malformed).toBeNull();

    const polluted = await fetchCommunityBeatMap(VALID_VID, {
      fetchImpl: async () =>
        new Response(`{"v":1,"vid":"${VALID_VID}","__proto__":{"polluted":true}}`, { status: 200 }),
    });
    expect(polluted).toBeNull();

    const invalidSchema = await fetchCommunityBeatMap(VALID_VID, {
      fetchImpl: async () =>
        new Response(JSON.stringify({ ...validCatalogDoc, v: 99 }), { status: 200 }),
    });
    expect(invalidSchema).toBeNull();

    const declaredTooBig = await fetchCommunityBeatMap(VALID_VID, {
      fetchImpl: async () =>
        new Response(JSON.stringify(validCatalogDoc), {
          status: 200,
          headers: { 'content-length': String(MAX_PAYLOAD_BYTES + 1) },
        }),
    });
    expect(declaredTooBig).toBeNull();

    const bodyTooBig = await fetchCommunityBeatMap(VALID_VID, {
      fetchImpl: async () =>
        new Response('x'.repeat(MAX_PAYLOAD_BYTES + 16), { status: 200 }),
    });
    expect(bodyTooBig).toBeNull();
  });

  test('拒絕 doc.vid 與請求檔名不一致的回應', async () => {
    const mismatched = await fetchCommunityBeatMap(VALID_VID, {
      fetchImpl: async () =>
        new Response(JSON.stringify({ ...validCatalogDoc, vid: 'r2-N4hh2DWM' }), { status: 200 }),
    });
    expect(mismatched).toBeNull();
  });

  test('支援 AbortSignal：已中止會跳過抓取，進行中取消會安靜回傳 null', async () => {
    let called = false;
    const preAborted = new AbortController();
    preAborted.abort();
    const skipped = await fetchCommunityBeatMap(VALID_VID, {
      signal: preAborted.signal,
      fetchImpl: async () => {
        called = true;
        return new Response(JSON.stringify(validCatalogDoc), { status: 200 });
      },
    });
    expect(skipped).toBeNull();
    expect(called).toBe(false);

    const inflight = new AbortController();
    const promise = fetchCommunityBeatMap(VALID_VID, {
      signal: inflight.signal,
      fetchImpl: async (_url, init) =>
        new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
          setTimeout(() => resolve(new Response(JSON.stringify(validCatalogDoc), { status: 200 })), 5000);
        }),
    });
    inflight.abort();
    expect(await promise).toBeNull();
  });

  test('與本地文件 mergeDocuments 疊加時絕不覆蓋本機學生筆記', async () => {
    const incoming = await fetchCommunityBeatMap(VALID_VID, {
      fetchImpl: async () => new Response(JSON.stringify(validCatalogDoc), { status: 200 }),
    });
    expect(incoming).not.toBeNull();

    const localDoc = {
      v: 1,
      vid: VALID_VID,
      title: 'My local session',
      claveType: 'son' as const,
      fallbackBpm: 168,
      loop: { aMs: null, bMs: null },
      anchors: [],
      layers: [
        {
          id: 'student-local',
          role: 'student' as const,
          author: '我',
          notes: [{ id: 'my-1', startMs: 13000, tag: 'move', text: '自己記下的轉圈重點' }],
        },
      ],
    };

    const { document: merged, summary } = mergeDocuments(localDoc, incoming!, {
      importBeatMap: true,
      importTeacher: true,
      importPeerLayers: true,
    });
    expect(summary.updatedBeatMap).toBe(true);
    expect(merged.layers.find((l) => l.id === 'student-local')?.notes[0].text).toBe('自己記下的轉圈重點');
    expect(merged.layers.find((l) => l.id === 'teacher-default')?.notes[0].id).toBe('cat-1');
  });
});

describe('validateCatalogDirectory', () => {
  test('repo 內建 catalog/ 通過完整驗證', async () => {
    const result = await validateCatalogDirectory();
    expect(result.ok).toBe(true);
    expect(result.entryCount).toBe(2);
    expect(result.errors).toEqual([]);
  });

  test('偵測檔名與 doc.vid 不符、index.json 漏列／孤立與 anchorCount 失準', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'clavepad-cat-'));
    try {
      await copyFile(path.resolve(import.meta.dir, '../catalog/HEv0iBz4Xlc.json'), path.join(tmpDir, 'HEv0iBz4Xlc.json'));
      await writeFile(
        path.join(tmpDir, 'r2-N4hh2DWM.json'),
        JSON.stringify({ ...validCatalogDoc, vid: 'WRONG123456' }),
        'utf8',
      );
      await writeFile(
        path.join(tmpDir, 'index.json'),
        JSON.stringify([
          {
            vid: 'HEv0iBz4Xlc',
            title: 'CALLE VAPOR - NOCHECITA',
            artist: 'Calle Vapor',
            claveType: 'son',
            anchorCount: 99,
            updatedAt: '2026-12-29',
            license: 'CC0-1.0',
          },
          {
            vid: 'orphanVid01',
            title: 'Orphan',
            artist: 'Unknown',
            claveType: 'son',
            anchorCount: 1,
            updatedAt: '2026-12-29',
            license: 'MIT',
          },
        ]),
        'utf8',
      );

      const res = await validateCatalogDirectory(tmpDir);
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('doc.vid'))).toBe(true);
      expect(res.errors.some((e) => e.includes('anchorCount'))).toBe(true);
      expect(res.errors.some((e) => e.includes('CC0-1.0'))).toBe(true);
      expect(res.errors.some((e) => e.includes('孤立項目'))).toBe(true);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
