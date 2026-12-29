/* 檔案用途：測試 CC0 靜態曲譜庫載入器、路徑穿越防護、Schema／原型污染阻擋、AbortSignal 取消、非破壞性合併與驗證腳本。所在層：單元測試。主要關聯：src/catalog.js、src/share-codec.js、scripts/validate-catalog.ts。 */

import { describe, expect, test } from 'bun:test';
import { copyFile, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fetchCommunityBeatMap } from '../src/catalog.js';
import { MAX_PAYLOAD_BYTES, mergeDocuments } from '../src/share-codec.js';
import { copyDir, isCatalogRuntimeFile } from '../scripts/build.ts';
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

  test('拒絕符號連結與經 \\uXXXX 跳脫的可疑 script 內容', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'clavepad-cat-sec-'));
    try {
      const targetPath = path.join(tmpDir, 'external.txt');
      await writeFile(targetPath, '{}', 'utf8');
      await symlink(targetPath, path.join(tmpDir, 'r2-N4hh2DWM.json'));
      const escapedDoc = JSON.stringify(validCatalogDoc).replace(
        '聽 4/4& 雙擊',
        '\\u003cscript\\u003ealert(1)\\u003c/script\\u003e',
      );
      expect(escapedDoc.includes('<script')).toBe(false);
      await writeFile(path.join(tmpDir, 'HEv0iBz4Xlc.json'), escapedDoc, 'utf8');
      await writeFile(
        path.join(tmpDir, 'index.json'),
        JSON.stringify([
          {
            vid: 'HEv0iBz4Xlc',
            title: 'CALLE VAPOR - NOCHECITA',
            artist: 'Calle Vapor',
            claveType: 'son',
            anchorCount: 2,
            updatedAt: '2026-12-29',
            license: 'CC0-1.0',
          },
        ]),
        'utf8',
      );

      const res = await validateCatalogDirectory(tmpDir);
      expect(res.ok).toBe(false);
      expect(res.errors.some((e) => e.includes('非一般檔案'))).toBe(true);
      expect(res.errors.some((e) => e.includes('解碼後'))).toBe(true);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('catalog hardening regressions', () => {
  test('拒絕跨網域、協定相對與含查詢參數的 basePath', async () => {
    let fetchCalls = 0;
    const mockFetch = async () => {
      fetchCalls++;
      return new Response(JSON.stringify(validCatalogDoc), { status: 200 });
    };

    const unsafeBases = [
      'https://evil.example/catalog',
      'http://evil.example/catalog',
      '//evil.example/catalog',
      'javascript:alert(1)',
      './catalog?foo=1',
      './catalog#frag',
    ];
    for (const basePath of unsafeBases) {
      expect(await fetchCommunityBeatMap(VALID_VID, { basePath, fetchImpl: mockFetch })).toBeNull();
    }
    expect(fetchCalls).toBe(0);
  });

  test('串流回應超過上限時立即取消，且拒絕損毀 UTF-8 位元組與深層原型污染鍵', async () => {
    let canceled = false;
    let pulled = 0;
    const chunk = new Uint8Array(200 * 1024).fill(0x78); // 'x'
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        pulled++;
        ctrl.enqueue(chunk);
        if (pulled > 10) ctrl.close();
      },
      cancel() {
        canceled = true;
      },
    });
    const oversizedRes = await fetchCommunityBeatMap(VALID_VID, {
      fetchImpl: async () => new Response(oversizedStream, { status: 200 }),
    });
    expect(oversizedRes).toBeNull();
    expect(canceled).toBe(true);
    expect(pulled).toBeLessThan(10);

    const invalidUtf8 = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]);
    const badUtf8Res = await fetchCommunityBeatMap(VALID_VID, {
      fetchImpl: async () => new Response(invalidUtf8, { status: 200 }),
    });
    expect(badUtf8Res).toBeNull();

    const nestedPolluted = `{"v":1,"vid":"${VALID_VID}","title":"ok","claveType":"son","fallbackBpm":168,"loop":{"aMs":null,"bMs":null},"anchors":[],"layers":[{"id":"t","role":"teacher","author":"a","notes":[{"id":"n1","startMs":0,"tag":"tip","text":"ok","constructor":{"prototype":{"x":1}}}]}]}`;
    const pollutedRes = await fetchCommunityBeatMap(VALID_VID, {
      fetchImpl: async () => new Response(nestedPolluted, { status: 200 }),
    });
    expect(pollutedRes).toBeNull();
  });

  test('即使 fetchImpl 忽略 AbortSignal 並晚到回傳，已中止的請求仍回傳 null', async () => {
    const controller = new AbortController();
    let resolveLate!: (res: Response) => void;
    const pending = fetchCommunityBeatMap(VALID_VID, {
      signal: controller.signal,
      fetchImpl: async () =>
        new Promise<Response>((resolve) => {
          resolveLate = resolve;
        }),
    });
    controller.abort();
    resolveLate(new Response(JSON.stringify(validCatalogDoc), { status: 200 }));
    expect(await pending).toBeNull();
  });

  test('copyDir 搭配 isCatalogRuntimeFile 僅複製頂層 .json 並排除 README.md、子目錄與符號連結', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'clavepad-build-cat-'));
    const srcDir = path.join(tmpRoot, 'catalog');
    const destDir = path.join(tmpRoot, 'dist-catalog');
    try {
      await mkdir(path.join(srcDir, 'nested'), { recursive: true });
      await writeFile(path.join(srcDir, 'index.json'), '[]', 'utf8');
      await writeFile(path.join(srcDir, 'HEv0iBz4Xlc.json'), '{}', 'utf8');
      await writeFile(path.join(srcDir, 'README.md'), '# docs', 'utf8');
      await writeFile(path.join(srcDir, 'notes.txt'), 'secret', 'utf8');
      await writeFile(path.join(srcDir, 'nested', 'sub.json'), '{}', 'utf8');
      await symlink(path.join(srcDir, 'index.json'), path.join(srcDir, 'link.json'));

      const stats = await copyDir(srcDir, destDir, {
        fileFilter: isCatalogRuntimeFile,
        recursive: false,
      });
      const copied = (await readdir(destDir)).sort();
      expect(copied).toEqual(['HEv0iBz4Xlc.json', 'index.json']);
      expect(stats.count).toBe(2);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
