/* 檔案用途：測試 Chrome MV3 外掛的網址擷取、#m=z1 分享連結雙向互通、打拍／循環邏輯、manifest 最小權限、XSS 靜態邊界與建置產物完整性。所在層：單元測試。主要關聯：extension/bridge.js、extension/manifest.json、scripts/build-extension.ts、src/share-codec.js。 */

import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { normalizeAnchors } from '../src/beat-engine.js';
import { decodeSharePayload, encodeSharePayload, mergeDocuments } from '../src/share-codec.js';
import {
  applyTapBridgeFour,
  applyTapDownbeat,
  buildShareExport,
  checkLoopWrap,
  createBlankOverlayDoc,
  extractShareToken,
  extractWatchVideoId,
  formatStorageKey,
  formatWebAppUrlInput,
  isYouTubeWatchUrl,
  normalizePrefs,
  resolveActiveNotes,
  sanitizeVideoTitle,
} from '../extension/bridge.js';
import { buildExtension, validateExtensionManifest } from '../scripts/build-extension.ts';

const ROOT = path.resolve(import.meta.dir, '..');

describe('YouTube /watch 路由與影片 ID 擷取', () => {
  test('接受合法的 https://www.youtube.com/watch 網址', () => {
    expect(isYouTubeWatchUrl('https://www.youtube.com/watch?v=OYtHvS7n7ic')).toBe(true);
    expect(extractWatchVideoId('https://www.youtube.com/watch?v=OYtHvS7n7ic')).toBe('OYtHvS7n7ic');
    expect(extractWatchVideoId('https://www.youtube.com/watch?v=HEv0iBz4Xlc&t=42s')).toBe('HEv0iBz4Xlc');
    expect(extractWatchVideoId('https://www.youtube.com/watch?list=RDqkoqQUcGH1A&v=qkoqQUcGH1A')).toBe('qkoqQUcGH1A');
  });

  test('拒絕首頁、Shorts、非 https、非 www.youtube.com 與無效 ID', () => {
    expect(extractWatchVideoId('https://www.youtube.com/')).toBeNull();
    expect(extractWatchVideoId('https://www.youtube.com/results?search_query=salsa')).toBeNull();
    expect(extractWatchVideoId('https://www.youtube.com/shorts/r2-N4hh2DWM')).toBeNull();
    expect(extractWatchVideoId('http://www.youtube.com/watch?v=OYtHvS7n7ic')).toBeNull();
    expect(extractWatchVideoId('https://youtu.be/OYtHvS7n7ic')).toBeNull();
    expect(extractWatchVideoId('https://example.com/watch?v=OYtHvS7n7ic')).toBeNull();
    expect(extractWatchVideoId('https://www.youtube.com/watch?v=too_short')).toBeNull();
    expect(isYouTubeWatchUrl('not-a-url')).toBe(false);
  });

  test('標題清理與儲存鍵名白名單驗證', () => {
    expect(sanitizeVideoTitle('(3) Marc Anthony - Como en el Idilio - YouTube', 'OYtHvS7n7ic')).toBe(
      'Marc Anthony - Como en el Idilio',
    );
    expect(sanitizeVideoTitle('', 'OYtHvS7n7ic')).toBe('YouTube 影片 OYtHvS7n7ic');
    expect(formatStorageKey('OYtHvS7n7ic')).toBe('clavepad:v1:doc:OYtHvS7n7ic');
    expect(() => formatStorageKey('bad/key?with=chars')).toThrow();
  });

  test('偏好與選填網頁版基底網址白名單過濾危險協定', () => {
    expect(formatWebAppUrlInput('javascript:alert(1)')).toBe('');
    expect(formatWebAppUrlInput('data:text/html,hi')).toBe('');
    expect(formatWebAppUrlInput('https://user:pass@example.com/')).toBe('');
    expect(formatWebAppUrlInput('https://example.com/app/#m=old')).toBe('https://example.com/app/');

    expect(
      normalizePrefs({
        filter: 'invalid-filter',
        blindEnabled: 1,
        collapsed: true,
        dockPosition: 'center',
        webAppUrl: 'javascript:evil()',
      }),
    ).toEqual({
      filter: 'conga',
      blindEnabled: true,
      collapsed: true,
      dockPosition: 'bottom-right',
      webAppUrl: '',
    });
  });
});

describe('#m=z1 / j1 分享連結雙向互通', () => {
  test('extractShareToken 與 buildShareExport 支援完整網址與純 token', () => {
    expect(extractShareToken('https://example.com/#m=z1.abc_123-XYZ')).toBe('z1.abc_123-XYZ');
    expect(extractShareToken('#m=j1.eyJ2IjoxfQ')).toBe('j1.eyJ2IjoxfQ');
    expect(extractShareToken('z1.bareToken9')).toBe('z1.bareToken9');
    expect(extractShareToken('#m=bad.prefix')).toBeNull();
    expect(extractShareToken('')).toBeNull();

    expect(buildShareExport({ token: 'z1.abc', fullHash: '#m=z1.abc', webAppUrl: '' })).toEqual({
      text: '#m=z1.abc',
      isFullUrl: false,
    });
    expect(
      buildShareExport({ token: 'z1.abc', fullHash: '#m=z1.abc', webAppUrl: 'https://example.com/clavepad/' }),
    ).toEqual({
      text: 'https://example.com/clavepad/#m=z1.abc',
      isFullUrl: true,
    });
  });

  test('與 src/share-codec.js 完成 z1 壓縮往返及非破壞性合併', async () => {
    const webDoc = {
      v: 1,
      vid: 'OYtHvS7n7ic',
      title: 'Marc Anthony, NATHY PELUSO - Como en el Idilio',
      claveType: 'rumba' as const,
      fallbackBpm: 176,
      loop: { aMs: 8000, bMs: 24000 },
      anchors: [
        { ms: 8000, beats: 8 as const, clave: '3-2' as const },
        { ms: 10727, beats: 8 as const, clave: '3-2' as const },
      ],
      layers: [
        {
          id: 'teacher-default',
          role: 'teacher' as const,
          author: '老師',
          notes: [{ id: 'n-1', startMs: 8000, endMs: 16000, tag: 'clave', text: 'Rumba 4& 延後半拍' }],
        },
      ],
    };

    const webEncoded = await encodeSharePayload(webDoc);
    const extractedToken = extractShareToken(`https://example.com/${webEncoded.fullHash}`);
    expect(extractedToken).toBe(webEncoded.token);

    const decodedForExt = await decodeSharePayload(extractedToken!);
    const extBlank = createBlankOverlayDoc('OYtHvS7n7ic', 'Initial YT Title');
    const mergedIntoExt = mergeDocuments(extBlank, decodedForExt, {
      importBeatMap: true,
      importTeacher: true,
      importPeerLayers: true,
    });

    expect(mergedIntoExt.summary.updatedBeatMap).toBe(true);
    expect(mergedIntoExt.summary.addedNotes).toBe(1);
    expect(mergedIntoExt.document.claveType).toBe('rumba');
    expect(mergedIntoExt.document.anchors).toEqual(webDoc.anchors);

    // 再從外掛文件匯出回網頁版解碼
    const extEncoded = await encodeSharePayload(mergedIntoExt.document);
    const exported = buildShareExport({ token: extEncoded.token, fullHash: extEncoded.fullHash });
    const decodedBackOnWeb = await decodeSharePayload(exported.text);
    expect(decodedBackOnWeb.vid).toBe('OYtHvS7n7ic');
    expect(decodedBackOnWeb.layers[0].notes[0].text).toBe('Rumba 4& 延後半拍');
  });
});

describe('打拍、A-B 循環與即時筆記計算', () => {
  test('applyTapDownbeat 與 applyTapBridgeFour 可完成 4 拍過門翻拍 3-2 → 2-3', () => {
    const t1 = applyTapDownbeat([], 1000, normalizeAnchors);
    expect(t1.anchors).toEqual([{ ms: 1000, beats: 8, clave: '3-2' }]);

    const bridge = applyTapBridgeFour(t1.anchors, 2400, normalizeAnchors);
    expect(bridge.flippedPrev).toBe(true);
    expect(bridge.clave).toBe('2-3');
    expect(bridge.anchors).toEqual([
      { ms: 1000, beats: 4, clave: '3-2' },
      { ms: 2400, beats: 8, clave: '2-3' },
    ]);
  });

  test('checkLoopWrap 與 resolveActiveNotes', () => {
    expect(checkLoopWrap({ aMs: 2000, bMs: 6000 }, false, 6100)).toBeNull();
    expect(checkLoopWrap({ aMs: 2000, bMs: 6000 }, true, 5999)).toBeNull();
    expect(checkLoopWrap({ aMs: 2000, bMs: 6000 }, true, 6000)).toBe(2000);

    const doc = {
      layers: [
        {
          id: 'student-local',
          role: 'student',
          author: '小明',
          notes: [{ id: 's1', startMs: 1000, tag: 'tip', text: '注意重心' }],
        },
        {
          id: 'teacher-default',
          role: 'teacher',
          author: '老師',
          notes: [{ id: 't1', startMs: 1000, endMs: 4000, tag: 'conga', text: '4/4& 雙擊' }],
        },
      ],
    };
    const active = resolveActiveNotes(doc, 2500);
    expect(active.map((n) => n.id)).toEqual(['t1', 's1']); // 老師提示優先排序
    expect(resolveActiveNotes(doc, 8000)).toEqual([]);
  });
});

describe('Manifest V3 安全邊界與建置產物驗證', () => {
  test('extension/manifest.json 符合 MV3 最小權限規範', async () => {
    const raw = await readFile(path.join(ROOT, 'extension', 'manifest.json'), 'utf8');
    const manifest = JSON.parse(raw);
    const result = validateExtensionManifest(manifest);

    expect(manifest.manifest_version).toBe(3);
    expect(result.permissions).toEqual(['storage']);
    expect(manifest.host_permissions).toBeUndefined();
    expect(JSON.stringify(manifest)).not.toContain('<all_urls>');
    expect(result.referencedFiles).toContain('content.js');
    expect(result.referencedFiles).toContain('beat-engine.js');
    expect(result.referencedFiles).toContain('share-codec.js');
    expect(result.referencedFiles).toContain('bridge.js');
    expect(result.referencedFiles).toContain('overlay.css');

    // 驗證無效權限會被建置腳本拒絕
    expect(() =>
      validateExtensionManifest({ ...manifest, permissions: ['storage', 'tabs'] }),
    ).toThrow();
    expect(() =>
      validateExtensionManifest({ ...manifest, host_permissions: ['<all_urls>'] }),
    ).toThrow();
  });

  test('extension/content.js 禁止使用 innerHTML 與動態執行 API', async () => {
    const rawCode = await readFile(path.join(ROOT, 'extension', 'content.js'), 'utf8');
    // 僅移除註解後再檢查實際程式碼，避免解釋安全決策的繁中註解造成誤報
    const code = rawCode.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    expect(code).not.toMatch(/\binnerHTML\b/);
    expect(code).not.toMatch(/\bouterHTML\b/);
    expect(code).not.toMatch(/\binsertAdjacentHTML\b/);
    expect(code).not.toMatch(/\bdocument\.write\b/);
    expect(code).not.toMatch(/\beval\s*\(/);
    expect(code).not.toMatch(/\bnew\s+Function\b/);
  });

  test('buildExtension 產出完整且與 src/ 完全一致的套件目錄', async () => {
    const tmpOut = await mkdtemp(path.join(os.tmpdir(), 'clavepad-ext-test-'));
    try {
      const built = await buildExtension({ outDir: tmpOut, quiet: true });
      expect(built.totalFiles).toBe(7);

      const expectedFiles = [
        'manifest.json',
        'bridge.js',
        'content.js',
        'overlay.css',
        'beat-engine.js',
        'share-codec.js',
        'LICENSE',
      ];
      for (const file of expectedFiles) {
        const info = await stat(path.join(tmpOut, file));
        expect(info.isFile()).toBe(true);
      }

      // 確認單一來源完全一致，無分叉複製漂移
      const srcEngine = await readFile(path.join(ROOT, 'src', 'beat-engine.js'), 'utf8');
      const outEngine = await readFile(path.join(tmpOut, 'beat-engine.js'), 'utf8');
      expect(outEngine).toBe(srcEngine);

      const srcCodec = await readFile(path.join(ROOT, 'src', 'share-codec.js'), 'utf8');
      const outCodec = await readFile(path.join(tmpOut, 'share-codec.js'), 'utf8');
      expect(outCodec).toBe(srcCodec);

      // 確認輸出資料夾內的 share-codec.js 能直接透過相對路徑匯入同層 beat-engine.js
      const builtCodec = await import(pathToFileURL(path.join(tmpOut, 'share-codec.js')).href);
      const tokenOut = await builtCodec.encodeSharePayload(createBlankOverlayDoc('OYtHvS7n7ic', 'Smoke Test'));
      expect(tokenOut.token.startsWith('z1.') || tokenOut.token.startsWith('j1.')).toBe(true);
    } finally {
      await rm(tmpOut, { recursive: true, force: true });
    }
  });
});
