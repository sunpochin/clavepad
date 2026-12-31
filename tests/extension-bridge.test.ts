/* 檔案用途：測試 Chrome MV3 外掛的網址擷取、#m=z1 分享連結雙向互通、打拍／循環邏輯、manifest 最小權限、XSS 靜態邊界與建置產物完整性。所在層：單元測試。主要關聯：extension/bridge.js、extension/manifest.json、scripts/build-extension.ts、src/share-codec.js。 */

import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { normalizeAnchors } from '../src/beat-engine.js';
import {
  decodeSharePayload,
  encodeSharePayload,
  MAX_ANCHORS,
  mergeDocuments,
  validateDocument,
} from '../src/share-codec.js';
import {
  applyTapBridgeFour,
  applyTapDownbeat,
  buildImportStatus,
  buildShareExport,
  canPersistDoc,
  checkLoopWrap,
  createBlankOverlayDoc,
  DEFAULT_MAX_ANCHORS,
  extractShareToken,
  extractWatchVideoId,
  formatStorageKey,
  formatWebAppUrlInput,
  getActiveNoteSignature,
  isYouTubeWatchUrl,
  normalizePrefs,
  resolveActiveNotes,
  sanitizeVideoTitle,
} from '../extension/bridge.js';
import { buildExtension, validateExtensionManifest } from '../scripts/build-extension.ts';
import { transpileTypeScript } from '../scripts/build.ts';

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
    expect(result.referencedFiles).toContain('audio-eq.js');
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

  test('extension/content.ts 與 audio-eq.ts 禁止使用 innerHTML 與動態執行 API', async () => {
    for (const fileName of ['content.ts', 'audio-eq.ts']) {
      const rawCode = await readFile(path.join(ROOT, 'extension', fileName), 'utf8');
      // 僅移除註解後再檢查實際程式碼，避免解釋安全決策的繁中註解造成誤報
      const code = rawCode.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      expect(code).not.toMatch(/\binnerHTML\b/);
      expect(code).not.toMatch(/\bouterHTML\b/);
      expect(code).not.toMatch(/\binsertAdjacentHTML\b/);
      expect(code).not.toMatch(/\bdocument\.write\b/);
      expect(code).not.toMatch(/\beval\s*\(/);
      expect(code).not.toMatch(/\bnew\s+Function\b/);
    }
  });

  test('buildExtension 產出完整且與 src/ 完全一致的套件目錄', async () => {
    const tmpOut = await mkdtemp(path.join(os.tmpdir(), 'clavepad-ext-test-'));
    try {
      const built = await buildExtension({ outDir: tmpOut, quiet: true });
      expect(built.totalFiles).toBe(8);

      const expectedFiles = [
        'manifest.json',
        'audio-eq.js',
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

      // 確認單一來源轉譯輸出完全一致，無分叉複製漂移
      const srcEngine = transpileTypeScript(await readFile(path.join(ROOT, 'src', 'beat-engine.ts'), 'utf8'));
      const outEngine = await readFile(path.join(tmpOut, 'beat-engine.js'), 'utf8');
      expect(outEngine).toBe(srcEngine);

      const srcCodec = transpileTypeScript(await readFile(path.join(ROOT, 'src', 'share-codec.ts'), 'utf8'));
      const outCodec = await readFile(path.join(tmpOut, 'share-codec.js'), 'utf8');
      expect(outCodec).toBe(srcCodec);

      // 確認輸出資料夾內的 share-codec.js 能直接透過相對路徑匯入同層 beat-engine.js
      const builtCodec = await import(pathToFileURL(path.join(tmpOut, 'share-codec.js')).href);
      const tokenOut = await builtCodec.encodeSharePayload(createBlankOverlayDoc('OYtHvS7n7ic', 'Smoke Test'));
      expect(tokenOut.token.startsWith('z1.') || tokenOut.token.startsWith('j1.')).toBe(true);

      // 確認轉譯後的 content.js 不含頂層 ESM import（MV3 content script 需以經典腳本載入）且未漏出 .ts/.d.ts
      const builtContent = await readFile(path.join(tmpOut, 'content.js'), 'utf8');
      expect(builtContent).not.toMatch(/^\s*import\s/m);
      const outNames = await import('node:fs/promises').then((m) => m.readdir(tmpOut));
      expect(outNames.some((n) => n.endsWith('.ts') || n.endsWith('.d.ts'))).toBe(false);
    } finally {
      await rm(tmpOut, { recursive: true, force: true });
    }
  });
});

describe('PR #19 審查問題回歸測試', () => {
  test('DEFAULT_MAX_ANCHORS 與 share-codec.js 一致，打點超出 200 個時拒絕且不改動原錨點', () => {
    expect(DEFAULT_MAX_ANCHORS).toBe(MAX_ANCHORS);

    const anchors199 = Array.from({ length: MAX_ANCHORS - 1 }, (_, i) => ({
      ms: (i + 1) * 1000,
      beats: 8 as const,
      clave: '3-2' as const,
    }));

    // 199 -> 200 應允許並能通過 validateDocument
    const downbeat200 = applyTapDownbeat(anchors199, MAX_ANCHORS * 1000, normalizeAnchors, MAX_ANCHORS);
    expect(downbeat200.limitExceeded).toBe(false);
    expect(downbeat200.anchors).toHaveLength(MAX_ANCHORS);
    const doc200 = { ...createBlankOverlayDoc('OYtHvS7n7ic', 'Limit Test'), anchors: downbeat200.anchors };
    expect(() => validateDocument(doc200)).not.toThrow();

    // 200 個時於新時間點打 T 應攔截
    const downbeat201 = applyTapDownbeat(downbeat200.anchors, (MAX_ANCHORS + 1) * 1000, normalizeAnchors, MAX_ANCHORS);
    expect(downbeat201.limitExceeded).toBe(true);
    expect(downbeat201.anchors).toHaveLength(MAX_ANCHORS);

    // 200 個時於新時間點打 4 拍過門應攔截，且最後一個錨點的 beats 必須維持 8
    const bridge201 = applyTapBridgeFour(downbeat200.anchors, (MAX_ANCHORS + 1) * 1000, normalizeAnchors, MAX_ANCHORS);
    expect(bridge201.limitExceeded).toBe(true);
    expect(bridge201.flippedPrev).toBe(false);
    expect(bridge201.anchors).toHaveLength(MAX_ANCHORS);
    expect(bridge201.anchors[MAX_ANCHORS - 1]).toEqual({
      ms: MAX_ANCHORS * 1000,
      beats: 8,
      clave: '3-2',
    });

    // 同毫秒覆蓋仍維持 200 個，不應誤擋
    const overwriteDownbeat = applyTapDownbeat(downbeat200.anchors, MAX_ANCHORS * 1000, normalizeAnchors, MAX_ANCHORS);
    expect(overwriteDownbeat.limitExceeded).toBe(false);
    expect(overwriteDownbeat.anchors).toHaveLength(MAX_ANCHORS);

    const overwriteBridge = applyTapBridgeFour(downbeat200.anchors, MAX_ANCHORS * 1000, normalizeAnchors, MAX_ANCHORS);
    expect(overwriteBridge.limitExceeded).toBe(false);
    expect(overwriteBridge.anchors).toHaveLength(MAX_ANCHORS);
    expect(overwriteBridge.anchors[MAX_ANCHORS - 1].beats).toBe(4);
  });

  test('getActiveNoteSignature 納入 layerId 並避免分隔符碰撞', () => {
    const teacherSig = getActiveNoteSignature([{ layerId: 'teacher-default', id: 'n1' }]);
    const studentSig = getActiveNoteSignature([{ layerId: 'student-local', id: 'n1' }]);
    expect(teacherSig).not.toBe(studentSig);

    // 合法 ID 允許冒號，不可因單純字串拼接而碰撞
    const colonA = getActiveNoteSignature([{ layerId: 'a:b', id: 'c' }]);
    const colonB = getActiveNoteSignature([{ layerId: 'a', id: 'b:c' }]);
    expect(colonA).not.toBe(colonB);

    expect(getActiveNoteSignature([])).toBe('');
  });

  test('canPersistDoc 與 buildImportStatus 防護跨影片誤存並保留寫入失敗警告', () => {
    expect(canPersistDoc(null, createBlankOverlayDoc('OYtHvS7n7ic'))).toBe(false);
    expect(canPersistDoc('HEv0iBz4Xlc', null)).toBe(false);
    expect(canPersistDoc('HEv0iBz4Xlc', createBlankOverlayDoc('OYtHvS7n7ic'))).toBe(false);
    expect(canPersistDoc('OYtHvS7n7ic', createBlankOverlayDoc('OYtHvS7n7ic'))).toBe(true);

    const okStatus = buildImportStatus({ addedNotes: 2, addedLayers: 1, updatedBeatMap: true }, true);
    expect(okStatus.tone).toBe('ok');
    expect(okStatus.message).toContain('已非破壞性合併');
    expect(okStatus.message).toContain('並更新節拍底圖');

    const failStatus = buildImportStatus({ addedNotes: 2, addedLayers: 1, updatedBeatMap: false }, false);
    expect(failStatus.tone).toBe('error');
    expect(failStatus.message).toContain('本機儲存空間寫入失敗');
    expect(failStatus.message).toContain('暫存於本分頁');
  });

  test('content.js 實機行為回歸：切歌競態、200 錨點上限、跨層同 id 重繪、匯入寫入失敗', async () => {
    const flush = async (ticks = 12) => {
      for (let i = 0; i < ticks; i++) {
        await Promise.resolve();
      }
    };

    class FakeNode {}
    class FakeClassList {
      set = new Set<string>();
      add(...names: string[]) {
        names.forEach((n) => this.set.add(n));
      }
      remove(...names: string[]) {
        names.forEach((n) => this.set.delete(n));
      }
      toggle(name: string, force?: boolean) {
        const shouldHave = force === undefined ? !this.set.has(name) : Boolean(force);
        if (shouldHave) this.set.add(name);
        else this.set.delete(name);
        return shouldHave;
      }
      contains(name: string) {
        return this.set.has(name);
      }
    }

    class FakeElement extends FakeNode {
      tagName: string;
      id = '';
      hidden = false;
      disabled = false;
      value = '';
      textContent = '';
      title = '';
      placeholder = '';
      readOnly = false;
      isConnected = true;
      isContentEditable = false;
      dataset: Record<string, string> = {};
      attrs: Record<string, string> = {};
      children: FakeNode[] = [];
      listeners = new Map<string, Array<(ev: any) => void>>();
      classList = new FakeClassList();
      shadowRoot: FakeShadowRoot | null = null;
      currentTime = 0;
      duration = 600;
      playbackRate = 1;
      paused = true;
      ended = false;
      label: any;
      symbol: any;

      constructor(tag: string) {
        super();
        this.tagName = tag.toUpperCase();
      }

      get className() {
        return [...this.classList.set].join(' ');
      }
      set className(val: string) {
        this.classList.set.clear();
        for (const token of String(val || '').split(/\s+/)) {
          if (token) this.classList.set.add(token);
        }
      }
      setAttribute(name: string, val: string) {
        this.attrs[name] = String(val);
      }
      append(...nodes: FakeNode[]) {
        this.children.push(...nodes);
      }
      remove() {
        this.isConnected = false;
      }
      addEventListener(type: string, fn: (ev: any) => void) {
        const arr = this.listeners.get(type) || [];
        arr.push(fn);
        this.listeners.set(type, arr);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        const arr = this.listeners.get(type) || [];
        this.listeners.set(
          type,
          arr.filter((item) => item !== fn),
        );
      }
      dispatchEvent(ev: any) {
        const arr = this.listeners.get(ev.type) || [];
        for (const fn of arr) fn(ev);
      }
      click() {
        this.dispatchEvent({ type: 'click', target: this, preventDefault() {}, stopPropagation() {} });
      }
      focus() {}
      select() {}
      attachShadow() {
        this.shadowRoot = new FakeShadowRoot();
        return this.shadowRoot;
      }
      findAll(predicate: (el: FakeElement) => boolean, out: FakeElement[] = []) {
        if (predicate(this)) out.push(this);
        for (const child of this.children) {
          if (child instanceof FakeElement) child.findAll(predicate, out);
        }
        return out;
      }
    }

    class FakeShadowRoot extends FakeElement {
      activeElement: FakeElement | null = null;
      adoptedStyleSheets: any[] = [];
      constructor() {
        super('#shadow-root');
      }
    }

    const fakeVideo = new FakeElement('video');
    const docListeners = new Map<string, Array<(ev: any) => void>>();
    const winListeners = new Map<string, Array<(ev: any) => void>>();
    const addMapListener = (map: Map<string, Array<(ev: any) => void>>, type: string, fn: (ev: any) => void) => {
      const arr = map.get(type) || [];
      arr.push(fn);
      map.set(type, arr);
    };
    const emitMap = (map: Map<string, Array<(ev: any) => void>>, type: string, ev: any = {}) => {
      for (const fn of map.get(type) || []) fn({ type, preventDefault() {}, stopPropagation() {}, composedPath: () => [], ...ev });
    };

    const storageData: Record<string, any> = {};
    const setCalls: Array<{ key: string; value: any }> = [];
    let failNextSet = false;
    // 用容器物件承載非同步 callback 寫入的 deferred handle，避免 TS 控制流誤判恆為 null
    const deferredGet: { current: { key: string; resolve: (val: Record<string, any>) => void } | null } = {
      current: null,
    };
    let deferNextKey: string | null = null;

    const vidA = 'OYtHvS7n7ic';
    const vidB = 'HEv0iBz4Xlc';
    const vidC = 'qkoqQUcGH1A';
    storageData[formatStorageKey(vidA)] = {
      ...createBlankOverlayDoc(vidA, 'Track A'),
      anchors: Array.from({ length: MAX_ANCHORS }, (_, i) => ({
        ms: (i + 1) * 1000,
        beats: 8 as const,
        clave: '3-2' as const,
      })),
    };
    storageData[formatStorageKey(vidB)] = {
      ...createBlankOverlayDoc(vidB, 'Track B'),
      layers: [
        {
          id: 'teacher-default',
          role: 'teacher',
          author: '老師',
          notes: [{ id: 'n1', startMs: 0, endMs: 1000, tag: 'clave', text: '老師第一句' }],
        },
        {
          id: 'student-local',
          role: 'student',
          author: '小明',
          notes: [{ id: 'n1', startMs: 1000, endMs: 2000, tag: 'tip', text: '同學第一句' }],
        },
      ],
    };

    const fakeDocEl = new FakeElement('html');
    const fakeBody = new FakeElement('body');
    const fakeDocument = {
      title: 'Track A - YouTube',
      hidden: false,
      documentElement: fakeDocEl,
      body: fakeBody,
      createElement: (tag: string) => new FakeElement(tag),
      createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
      createTextNode: (text: string) => Object.assign(new FakeNode(), { textContent: text }),
      querySelector: (sel: string) => (sel === 'video.html5-main-video' ? fakeVideo : null),
      addEventListener: (type: string, fn: (ev: any) => void) => addMapListener(docListeners, type, fn),
    };
    const fakeWindow = {
      location: { href: `https://www.youtube.com/watch?v=${vidA}` },
      addEventListener: (type: string, fn: (ev: any) => void) => addMapListener(winListeners, type, fn),
      setTimeout: () => 1,
    };

    const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
    const setGlobal = (name: string, val: any) => {
      savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, { value: val, configurable: true, writable: true });
    };

    interface RecordedGain {
      gain: {
        value: number;
        cancelScheduledValues: () => void;
        setValueAtTime: (val: number) => void;
        linearRampToValueAtTime: (val: number) => void;
      };
      connect: () => void;
    }

    class FakeAudioContext {
      static instances: FakeAudioContext[] = [];
      state = 'running';
      currentTime = 0.5;
      closeCalls = 0;
      sourceCalls = 0;
      gainNodes: RecordedGain[] = [];
      destination = { connect() {} };

      constructor() {
        FakeAudioContext.instances.push(this);
      }
      createMediaElementSource() {
        this.sourceCalls += 1;
        return { connect() {} };
      }
      createBiquadFilter() {
        return { type: 'lowpass', frequency: { value: 0 }, Q: { value: 0 }, connect() {} };
      }
      createGain(): RecordedGain {
        const node: RecordedGain = {
          gain: {
            value: 1,
            cancelScheduledValues() {},
            setValueAtTime(val: number) {
              node.gain.value = val;
            },
            linearRampToValueAtTime(val: number) {
              node.gain.value = val;
            },
          },
          connect() {},
        };
        this.gainNodes.push(node);
        return node;
      }
      async resume() {
        this.state = 'running';
      }
      async close() {
        this.closeCalls += 1;
      }
    }

    try {
      setGlobal('__clavepadOverlayBooted', undefined);
      setGlobal('AudioContext', FakeAudioContext);
      setGlobal('Node', FakeNode);
      setGlobal('document', fakeDocument);
      setGlobal('window', fakeWindow);
      setGlobal('fetch', async () => ({ ok: true, text: async () => '' }));
      setGlobal('MutationObserver', class { observe() {} disconnect() {} });
      setGlobal('CSSStyleSheet', class { replaceSync() {} });
      setGlobal('requestAnimationFrame', () => 1);
      setGlobal('cancelAnimationFrame', () => {});
      setGlobal('chrome', {
        runtime: {
          getURL: (rel: string) => {
            const dir = rel === 'beat-engine.js' || rel === 'share-codec.js' ? 'src' : 'extension';
            return pathToFileURL(path.join(ROOT, dir, rel)).href;
          },
        },
        storage: {
          local: {
            get: async (key: string) => {
              if (deferNextKey === key) {
                deferNextKey = null;
                return new Promise<Record<string, any>>((resolve) => {
                  deferredGet.current = { key, resolve };
                });
              }
              return { [key]: storageData[key] };
            },
            set: async (obj: Record<string, any>) => {
              const [key, value] = Object.entries(obj)[0];
              setCalls.push({ key, value: JSON.parse(JSON.stringify(value)) });
              if (failNextSet) {
                failNextSet = false;
                throw new Error('QuotaExceededError');
              }
              storageData[key] = JSON.parse(JSON.stringify(value));
            },
          },
        },
      });

      const contentUrl = `${pathToFileURL(path.join(ROOT, 'extension', 'content.ts')).href}?case=${Date.now()}`;
      await import(contentUrl);
      // 動態載入多個 ESM 模組會跨 macrotask，等待 host 實際掛載後再斷言，避免微任務未完就進入 finally
      for (let i = 0; i < 40 && fakeDocEl.children.length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await flush(30);

      const host = fakeDocEl.children[0];
      if (!(host instanceof FakeElement)) throw new Error('expected host FakeElement');
      const root = host.shadowRoot!;
      const findBtn = (match: string) => root.findAll((el) => el.tagName === 'BUTTON' && el.textContent.includes(match))[0];
      const findEl = (cls: string) => root.findAll((el) => el.classList.contains(cls))[0];

      // 0) EQ 預設為原音對照且採懶載入，未點擊前不建立 AudioContext
      expect(findBtn('原音').attrs['aria-pressed']).toBe('true');
      expect(findBtn('鼓 & Bass').attrs['aria-pressed']).toBe('false');
      expect(FakeAudioContext.instances).toHaveLength(0);

      // 點擊 Low-Pass 後才接管 <video>（不觸發 chrome.storage.local.set）
      findBtn('鼓 & Bass').click();
      await flush(15);
      expect(FakeAudioContext.instances).toHaveLength(1);
      const audioCtx = FakeAudioContext.instances[0];
      expect(audioCtx.sourceCalls).toBe(1);
      expect(findBtn('鼓 & Bass').attrs['aria-pressed']).toBe('true');
      expect(findEl('cp-eq-readout').textContent).toContain('260Hz');
      expect(findEl('cp-status').textContent).toContain('鼓 & Bass');
      expect(audioCtx.gainNodes[0].gain.value).toBe(0);
      expect(audioCtx.gainNodes[1].gain.value).toBe(1);
      expect(audioCtx.gainNodes[2].gain.value).toBe(0);
      expect(setCalls).toHaveLength(0);

      // 2) MAX_ANCHORS 上限：影片 A 已有 200 個錨點，於新時間點打 T 與 4 都不得寫入
      fakeVideo.currentTime = 250;
      emitMap(winListeners, 'keydown', { key: 't', ctrlKey: false, metaKey: false, altKey: false, repeat: false });
      expect(setCalls).toHaveLength(0);
      expect(findEl('cp-status').textContent).toContain('200');
      expect(findEl('cp-status').classList.contains('is-error')).toBe(true);

      emitMap(winListeners, 'keydown', { key: '4', ctrlKey: false, metaKey: false, altKey: false, repeat: false });
      expect(setCalls).toHaveLength(0);
      expect(findEl('cp-status').textContent).toContain('200');
      expect(storageData[formatStorageKey(vidA)].anchors).toHaveLength(MAX_ANCHORS);
      expect(storageData[formatStorageKey(vidA)].anchors[MAX_ANCHORS - 1].beats).toBe(8);
      expect(findEl('cp-substatus').textContent).toContain('200 個錨點');

      // 1) 切歌非同步載入期間先清掉舊 doc/vid，點 Son/Rumba 與打點都不得寫進影片 B 鍵名
      deferNextKey = formatStorageKey(vidB);
      fakeWindow.location.href = `https://www.youtube.com/watch?v=${vidB}`;
      emitMap(docListeners, 'yt-navigate-finish');
      await flush(10);
      expect(deferredGet.current?.key).toBe(formatStorageKey(vidB));

      const claveTypeBtn = root.findAll((el) => el.tagName === 'BUTTON' && (el.textContent === 'Son' || el.textContent === 'Rumba'))[0];
      claveTypeBtn.click();
      emitMap(winListeners, 'keydown', { key: 't', ctrlKey: false, metaKey: false, altKey: false, repeat: false });
      await flush(10);
      expect(setCalls).toHaveLength(0);

      // 完成影片 B 讀取後，確認切歌已將 EQ 退回原音且未關閉 AudioContext
      deferredGet.current!.resolve({ [formatStorageKey(vidB)]: storageData[formatStorageKey(vidB)] });
      await flush(20);
      expect(findBtn('原音').attrs['aria-pressed']).toBe('true');
      expect(audioCtx.gainNodes[0].gain.value).toBe(1);
      expect(audioCtx.gainNodes[1].gain.value).toBe(0);
      expect(audioCtx.gainNodes[2].gain.value).toBe(0);
      expect(audioCtx.closeCalls).toBe(0);
      claveTypeBtn.click();
      await flush(10);
      expect(setCalls).toHaveLength(1);
      expect(setCalls[0].key).toBe(formatStorageKey(vidB));
      expect(setCalls[0].value.vid).toBe(vidB);
      expect(setCalls[0].value.claveType).toBe('rumba');

      // 3) 跨層同 id（老師 n1 -> 同學 n1）時橫幅必須正確重繪
      fakeVideo.currentTime = 0.5;
      fakeVideo.dispatchEvent({ type: 'seeked', target: fakeVideo });
      expect(findEl('cp-note-text').textContent).toContain('老師第一句');
      fakeVideo.currentTime = 1.5;
      fakeVideo.dispatchEvent({ type: 'seeked', target: fakeVideo });
      expect(findEl('cp-note-text').textContent).toContain('同學第一句');

      // 4) 匯入合併遇到 chrome.storage.local.set 失敗時，狀態列必須保留失敗警告而非成功綠字
      const incomingPayload = await encodeSharePayload({
        ...createBlankOverlayDoc(vidB, 'Track B'),
        layers: [
          {
            id: 'peer-1',
            role: 'student',
            author: '小華',
            notes: [{ id: 'p1', startMs: 3000, tag: 'move', text: '轉身收腳' }],
          },
        ],
      });
      const importInput = root.findAll((el) => el.tagName === 'TEXTAREA')[0];
      importInput.value = incomingPayload.fullHash;
      failNextSet = true;
      const importBtn = findBtn('匯入合併');
      importBtn.click();
      // 等待 DecompressionStream 非同步解壓完成，避免慢速環境提早斷言
      for (let i = 0; i < 40 && setCalls.length < 2; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await flush(15);
      expect(setCalls).toHaveLength(2);
      expect(setCalls[1].key).toBe(formatStorageKey(vidB));
      expect(importInput.value).toBe('');
      expect(findEl('cp-status').classList.contains('is-error')).toBe(true);
      expect(findEl('cp-status').textContent).toContain('已於記憶體合併');
      expect(findEl('cp-status').textContent).toContain('新增 1 則筆記');
      expect(findEl('cp-status').textContent).toContain('本機儲存空間寫入失敗');

      // 儲存成功時，匯入應顯示一般成功狀態（is-ok）
      const incomingOkPayload = await encodeSharePayload({
        ...createBlankOverlayDoc(vidB, 'Track B'),
        layers: [
          {
            id: 'peer-2',
            role: 'student',
            author: '阿美',
            notes: [{ id: 'p2', startMs: 4000, tag: 'tip', text: '注意第 5 拍' }],
          },
        ],
      });
      importInput.value = incomingOkPayload.fullHash;
      importBtn.click();
      for (let i = 0; i < 40 && setCalls.length < 3; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await flush(15);
      expect(setCalls).toHaveLength(3);
      expect(findEl('cp-status').classList.contains('is-ok')).toBe(true);
      expect(findEl('cp-status').textContent).toContain('已非破壞性合併');

      // 確認切到空影片 C 後不會殘留上一支影片的狀態列、筆記或分享欄
      fakeWindow.location.href = `https://www.youtube.com/watch?v=${vidC}`;
      emitMap(docListeners, 'yt-navigate-finish');
      await flush(20);
      expect(findEl('cp-status').hidden).toBe(true);
      expect(findEl('cp-notes-list').hidden).toBe(true);
      expect(findEl('cp-note-banner').hidden).toBe(true);
      expect(importInput.value).toBe('');

      // 5) 收合徽章 EQ 顯示、E 鍵隔離與離開 /watch 時切回原音（不呼叫 audioCtx.close()）
      findBtn('鼓 & Bass').click();
      await flush(15);
      expect(audioCtx.gainNodes[1].gain.value).toBe(1);

      findBtn('收合').click();
      const badge = findEl('cp-badge-toggle');
      expect(badge.classList.contains('is-eq-active')).toBe(true);
      expect(badge.children[1] instanceof FakeElement ? badge.children[1].textContent : '').toContain('低頻EQ');

      emitMap(winListeners, 'keydown', { key: 'e', ctrlKey: false, metaKey: false, altKey: false, repeat: false });
      await flush(10);
      expect(findBtn('鼓 & Bass').attrs['aria-pressed']).toBe('true');

      badge.click();
      emitMap(winListeners, 'keydown', { key: 'e', ctrlKey: false, metaKey: false, altKey: false, repeat: false });
      await flush(10);
      expect(findBtn('高頻打擊').attrs['aria-pressed']).toBe('true');
      expect(findEl('cp-eq-readout').textContent).toContain('1800Hz');

      const fakeInput = new FakeElement('input');
      emitMap(winListeners, 'keydown', {
        key: 'e',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        composedPath: () => [fakeInput],
      });
      await flush(10);
      expect(findBtn('高頻打擊').attrs['aria-pressed']).toBe('true');

      emitMap(winListeners, 'keydown', { key: 'e', ctrlKey: false, metaKey: false, altKey: false, repeat: false });
      await flush(10);
      expect(findBtn('原音').attrs['aria-pressed']).toBe('true');

      findBtn('高頻打擊').click();
      await flush(10);
      expect(audioCtx.gainNodes[2].gain.value).toBe(1);

      fakeWindow.location.href = 'https://www.youtube.com/';
      emitMap(docListeners, 'yt-navigate-finish');
      await flush(15);
      expect(audioCtx.gainNodes[0].gain.value).toBe(1);
      expect(audioCtx.gainNodes[1].gain.value).toBe(0);
      expect(audioCtx.gainNodes[2].gain.value).toBe(0);
      expect(audioCtx.closeCalls).toBe(0);
    } finally {
      for (const [name, desc] of savedGlobals.entries()) {
        if (desc === undefined) Reflect.deleteProperty(globalThis, name);
        else Object.defineProperty(globalThis, name, desc);
      }
    }
  });

  test('PR #32 審查回歸測試：跨路由 stale resume 競態、預載 EQ 清空、video 離樹同步、喚醒與鍵盤防呆', async () => {
    const flush = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

    class FakeNode {
      textContent = '';
    }
    class FakeClassList {
      private set = new Set<string>();
      add(...names: string[]) {
        for (const n of names) if (n) this.set.add(n);
      }
      remove(...names: string[]) {
        for (const n of names) this.set.delete(n);
      }
      toggle(name: string, force?: boolean) {
        if (force === undefined) {
          if (this.set.has(name)) {
            this.set.delete(name);
            return false;
          }
          this.set.add(name);
          return true;
        }
        if (force) this.set.add(name);
        else this.set.delete(name);
        return force;
      }
      contains(name: string) {
        return this.set.has(name);
      }
    }
    class FakeElement extends FakeNode {
      tagName: string;
      id = '';
      hidden = false;
      disabled = false;
      value = '';
      title = '';
      placeholder = '';
      readOnly = false;
      isConnected = true;
      isContentEditable = false;
      dataset: Record<string, string> = {};
      style = { setProperty() {} };
      attrs: Record<string, string> = {};
      children: FakeNode[] = [];
      currentTime = 0;
      duration = 600;
      playbackRate = 1;
      paused = false;
      ended = false;
      label: unknown;
      symbol: unknown;
      shadowRoot: FakeShadowRoot | null = null;
      private listeners = new Map<string, Array<(ev: any) => void>>();
      classList = new FakeClassList();
      constructor(tag: string) {
        super();
        this.tagName = tag.toUpperCase();
      }
      get className() {
        return '';
      }
      set className(val: string) {
        this.classList = new FakeClassList();
        for (const token of String(val || '').split(/\s+/)) {
          if (token) this.classList.add(token);
        }
      }
      setAttribute(name: string, val: string) {
        this.attrs[name] = String(val);
      }
      append(...nodes: FakeNode[]) {
        this.children.push(...nodes);
      }
      remove() {
        this.isConnected = false;
      }
      addEventListener(type: string, fn: (ev: any) => void) {
        const arr = this.listeners.get(type) || [];
        arr.push(fn);
        this.listeners.set(type, arr);
      }
      removeEventListener(type: string, fn: (ev: any) => void) {
        const arr = this.listeners.get(type) || [];
        this.listeners.set(
          type,
          arr.filter((item) => item !== fn),
        );
      }
      dispatchEvent(ev: any) {
        const arr = this.listeners.get(ev.type) || [];
        for (const fn of arr) fn(ev);
      }
      click() {
        this.dispatchEvent({ type: 'click', target: this, preventDefault() {}, stopPropagation() {} });
      }
      focus() {}
      select() {}
      attachShadow() {
        this.shadowRoot = new FakeShadowRoot();
        return this.shadowRoot;
      }
      findAll(predicate: (el: FakeElement) => boolean, out: FakeElement[] = []) {
        if (predicate(this)) out.push(this);
        for (const child of this.children) {
          if (child instanceof FakeElement) child.findAll(predicate, out);
        }
        return out;
      }
    }
    class FakeShadowRoot extends FakeElement {
      activeElement: FakeElement | null = null;
      adoptedStyleSheets: unknown[] = [];
      constructor() {
        super('#shadow-root');
      }
    }

    const fakeVideo = new FakeElement('video');
    let queryVideo: FakeElement | null = fakeVideo;
    const docListeners = new Map<string, Array<(ev: any) => void>>();
    const winListeners = new Map<string, Array<(ev: any) => void>>();
    const addMapListener = (map: Map<string, Array<(ev: any) => void>>, type: string, fn: (ev: any) => void) => {
      const arr = map.get(type) || [];
      arr.push(fn);
      map.set(type, arr);
    };
    const emitMap = (map: Map<string, Array<(ev: any) => void>>, type: string, ev: any = {}) => {
      for (const fn of map.get(type) || []) {
        fn({ type, preventDefault() {}, stopPropagation() {}, composedPath: () => [], ...ev });
      }
    };

    const vidA = 'OYtHvS7n7ic';
    const vidB = 'HEv0iBz4Xlc';
    const storageData: Record<string, any> = {
      [formatStorageKey(vidA)]: createBlankOverlayDoc(vidA, 'Track A'),
      [formatStorageKey(vidB)]: createBlankOverlayDoc(vidB, 'Track B'),
    };
    let deferNextKey: string | null = null;
    let deferredGet: { key: string; resolve: (val: Record<string, any>) => void } | null = null;

    const rafState: { cb: (() => void) | null } = { cb: null };
    const fakeDocEl = new FakeElement('html');
    const fakeDocument = {
      title: 'Track A - YouTube',
      hidden: false,
      documentElement: fakeDocEl,
      body: new FakeElement('body'),
      createElement: (tag: string) => new FakeElement(tag),
      createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
      createTextNode: (text: string) => Object.assign(new FakeNode(), { textContent: text }),
      querySelector: (sel: string) => (sel === 'video.html5-main-video' ? queryVideo : null),
      addEventListener: (type: string, fn: (ev: any) => void) => addMapListener(docListeners, type, fn),
    };
    const fakeWindow = {
      location: { href: `https://www.youtube.com/watch?v=${vidA}`, origin: 'https://www.youtube.com' },
      addEventListener: (type: string, fn: (ev: any) => void) => addMapListener(winListeners, type, fn),
      setTimeout: () => 1,
    };

    const pendingResumes: Array<() => void> = [];
    let holdResume = true;
    class RaceAudioContext {
      static instances: RaceAudioContext[] = [];
      state = 'suspended';
      currentTime = 0.5;
      resumeCalls = 0;
      sourceCalls = 0;
      gainNodes: Array<{
        gain: {
          value: number;
          cancelScheduledValues: () => void;
          setValueAtTime: (val: number) => void;
          linearRampToValueAtTime: (val: number) => void;
        };
        connect: () => void;
      }> = [];
      destination = { connect() {} };
      constructor() {
        RaceAudioContext.instances.push(this);
      }
      createMediaElementSource() {
        this.sourceCalls += 1;
        return { connect() {} };
      }
      createBiquadFilter() {
        return { type: 'lowpass', frequency: { value: 0 }, Q: { value: 0 }, connect() {} };
      }
      createGain() {
        const node = {
          gain: {
            value: 1,
            cancelScheduledValues() {},
            setValueAtTime(val: number) {
              node.gain.value = val;
            },
            linearRampToValueAtTime(val: number) {
              node.gain.value = val;
            },
          },
          connect() {},
        };
        this.gainNodes.push(node);
        return node;
      }
      async resume() {
        this.resumeCalls += 1;
        if (holdResume) {
          await new Promise<void>((resolve) => {
            pendingResumes.push(() => {
              this.state = 'running';
              resolve();
            });
          });
          return;
        }
        this.state = 'running';
      }
      async close() {}
    }

    const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
    const setGlobal = (name: string, val: unknown) => {
      savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, { value: val, configurable: true, writable: true });
    };

    try {
      setGlobal('__clavepadOverlayBooted', undefined);
      setGlobal('AudioContext', RaceAudioContext);
      setGlobal('Node', FakeNode);
      setGlobal('document', fakeDocument);
      setGlobal('window', fakeWindow);
      setGlobal('location', fakeWindow.location);
      setGlobal('fetch', async () => ({ ok: true, text: async () => '' }));
      const observers: Array<{ cb: () => void; disconnected: boolean }> = [];
      let rafStarts = 0;
      setGlobal(
        'MutationObserver',
        class {
          private entry: { cb: () => void; disconnected: boolean };
          constructor(cb: () => void) {
            this.entry = { cb, disconnected: false };
            observers.push(this.entry);
          }
          observe() {}
          disconnect() {
            this.entry.disconnected = true;
          }
        },
      );
      setGlobal('CSSStyleSheet', class { replaceSync() {} });
      setGlobal('requestAnimationFrame', (cb: () => void) => {
        rafStarts += 1;
        rafState.cb = cb;
        return 1;
      });
      setGlobal('cancelAnimationFrame', () => {
        rafState.cb = null;
      });
      setGlobal('chrome', {
        runtime: {
          getURL: (rel: string) => {
            const dir = rel === 'beat-engine.js' || rel === 'share-codec.js' ? 'src' : 'extension';
            return pathToFileURL(path.join(ROOT, dir, rel)).href;
          },
        },
        storage: {
          local: {
            get: async (key: string) => {
              if (deferNextKey === key) {
                deferNextKey = null;
                return new Promise<Record<string, any>>((resolve) => {
                  deferredGet = { key, resolve };
                });
              }
              return { [key]: storageData[key] };
            },
            set: async () => {},
          },
        },
      });

      const origWarn = console.warn;
      const warnings: unknown[][] = [];
      console.warn = (...args: unknown[]) => {
        warnings.push(args);
      };
      // Bun 可能快取同路徑不同 query string 的 file:// ESM，改用暫存檔確保同一測試行程內重新執行 content.js
      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'clavepad-ext-race-'));
      const tmpContentPath = path.join(tmpDir, 'content.js');
      try {
        const compiled = transpileTypeScript(await readFile(path.join(ROOT, 'extension', 'content.ts'), 'utf8'));
        await writeFile(tmpContentPath, compiled);
        await import(pathToFileURL(tmpContentPath).href);
        for (let i = 0; i < 40 && fakeDocEl.children.length === 0; i++) {
          await flush(5);
        }
        await flush(30);
        expect(warnings).toEqual([]);
      } finally {
        console.warn = origWarn;
        await rm(tmpDir, { recursive: true, force: true });
      }

      const host = fakeDocEl.children[0];
      if (!(host instanceof FakeElement)) throw new Error('expected host FakeElement');
      const root = host.shadowRoot!;
      const findBtn = (match: string) => root.findAll((el) => el.tagName === 'BUTTON' && el.textContent.includes(match))[0];
      const findEl = (cls: string) => root.findAll((el) => el.classList.contains(cls))[0];

      // 1) 影片 A 點「鼓 & Bass」觸發 suspended resume()，在尚未完成前切到影片 B
      findBtn('鼓 & Bass').click();
      await flush(10);
      expect(pendingResumes).toHaveLength(1);
      const audioCtx = RaceAudioContext.instances[0];
      expect(audioCtx.sourceCalls).toBe(0);

      fakeWindow.location.href = `https://www.youtube.com/watch?v=${vidB}`;
      emitMap(docListeners, 'yt-navigate-finish');
      await flush(20);

      // 影片 B 點「高頻打擊」並立即讓 resume() 完成
      holdResume = false;
      findBtn('高頻打擊').click();
      await flush(15);
      expect(findBtn('高頻打擊').attrs['aria-pressed']).toBe('true');
      expect(audioCtx.gainNodes[2].gain.value).toBe(1);

      // 影片 A 舊的 resume() 晚到完成時，必須被 stale 守衛忽略，不得洗掉影片 B 的高頻 EQ
      pendingResumes[0]();
      await flush(15);
      expect(findBtn('高頻打擊').attrs['aria-pressed']).toBe('true');
      expect(audioCtx.gainNodes[0].gain.value).toBe(0);
      expect(audioCtx.gainNodes[1].gain.value).toBe(0);
      expect(audioCtx.gainNodes[2].gain.value).toBe(1);

      // 2) Shift+E、IME 組字與 undefined ev.key 不得切換 EQ 或拋例外
      emitMap(winListeners, 'keydown', { key: 'E', shiftKey: true, ctrlKey: false, metaKey: false, altKey: false, repeat: false });
      emitMap(winListeners, 'keydown', { key: 'e', isComposing: true, ctrlKey: false, metaKey: false, altKey: false, repeat: false });
      emitMap(winListeners, 'keydown', { key: undefined, ctrlKey: false, metaKey: false, altKey: false, repeat: false });
      emitMap(winListeners, 'keyup', { key: undefined });
      await flush(10);
      expect(findBtn('高頻打擊').attrs['aria-pressed']).toBe('true');

      // 3) 切歌非同步讀取期間，EQ 按鈕、讀數與收合徽章須立即清空為原音
      deferNextKey = formatStorageKey(vidA);
      fakeWindow.location.href = `https://www.youtube.com/watch?v=${vidA}`;
      emitMap(docListeners, 'yt-navigate-finish');
      await flush(10);
      expect(findBtn('原音').attrs['aria-pressed']).toBe('true');
      expect(findEl('cp-eq-readout').classList.contains('is-active')).toBe(false);
      expect(findEl('cp-badge-toggle').classList.contains('is-eq-active')).toBe(false);
      expect(findEl('cp-badge-toggle').children[1] instanceof FakeElement ? findEl('cp-badge-toggle').children[1].textContent : '').toBe('ClavePad');

      deferredGet!.resolve({ [formatStorageKey(vidA)]: storageData[formatStorageKey(vidA)] });
      await flush(20);

      // 4) 若已綁定之 <video> 在播放中且 context 為 suspended，visibilitychange 與切歌後的 bindVideoElement 須主動喚醒
      audioCtx.state = 'suspended';
      const resumeBeforeVisibility = audioCtx.resumeCalls;
      fakeDocument.hidden = false;
      emitMap(docListeners, 'visibilitychange');
      await flush(10);
      expect(audioCtx.resumeCalls).toBe(resumeBeforeVisibility + 1);

      audioCtx.state = 'suspended';
      const resumeBeforeRebind = audioCtx.resumeCalls;
      fakeVideo.paused = false;
      fakeVideo.ended = false;
      fakeWindow.location.href = `https://www.youtube.com/watch?v=${vidB}`;
      emitMap(docListeners, 'yt-navigate-finish');
      await flush(20);
      expect(audioCtx.resumeCalls).toBe(resumeBeforeRebind + 1);

      // 5) 同一影片期間若 <video> 離樹，tick() 呼叫 unbindVideo() 必須同步把 UI 退回原音
      findBtn('鼓 & Bass').click();
      await flush(15);
      expect(findBtn('鼓 & Bass').attrs['aria-pressed']).toBe('true');
      expect(findEl('cp-badge-toggle').classList.contains('is-eq-active')).toBe(true);

      fakeVideo.isConnected = false;
      queryVideo = null;
      expect(rafState.cb).not.toBeNull();
      rafState.cb?.();
      await flush(10);
      expect(findBtn('原音').attrs['aria-pressed']).toBe('true');
      expect(findEl('cp-eq-readout').classList.contains('is-active')).toBe(false);
      expect(findEl('cp-badge-toggle').classList.contains('is-eq-active')).toBe(false);
      expect(audioCtx.gainNodes[0].gain.value).toBe(1);
      expect(audioCtx.gainNodes[1].gain.value).toBe(0);
      expect(audioCtx.gainNodes[2].gain.value).toBe(0);

      // 6) 面板收合（停止 rAF）期間若 EQ 啟用且 <video> 被替換，獨立 eqVideoObserver 須清除過期徽章與增益且不重啟 rAF
      fakeVideo.isConnected = true;
      queryVideo = fakeVideo;
      fakeWindow.location.href = `https://www.youtube.com/watch?v=${vidA}`;
      emitMap(docListeners, 'yt-navigate-finish');
      await flush(20);
      findBtn('鼓 & Bass').click();
      await flush(15);
      expect(findEl('cp-badge-toggle').classList.contains('is-eq-active')).toBe(true);
      expect(audioCtx.gainNodes[1].gain.value).toBe(1);

      findBtn('收合').click();
      const rafBeforeSwap = rafStarts;
      const replacementVideo = new FakeElement('video');
      queryVideo = replacementVideo;
      const activeObservers = observers.filter((o) => !o.disconnected);
      expect(activeObservers.length).toBeGreaterThan(0);
      for (const obs of activeObservers) obs.cb();
      await flush(10);

      expect(findBtn('原音').attrs['aria-pressed']).toBe('true');
      expect(findEl('cp-badge-toggle').classList.contains('is-eq-active')).toBe(false);
      expect(audioCtx.gainNodes[0].gain.value).toBe(1);
      expect(audioCtx.gainNodes[1].gain.value).toBe(0);
      expect(audioCtx.gainNodes[2].gain.value).toBe(0);
      expect(rafStarts).toBe(rafBeforeSwap);
    } finally {
      for (const [name, desc] of savedGlobals.entries()) {
        if (desc === undefined) Reflect.deleteProperty(globalThis, name);
        else Object.defineProperty(globalThis, name, desc);
      }
    }
  });
});
