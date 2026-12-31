/* 檔案用途：YouTube 原生 /watch 頁面的 Chrome MV3 Shadow DOM 浮動控制條，直讀 <video.html5-main-video> 避開 Error 150 與 IFrame 延遲，並共用 beat-engine.ts 與 share-codec.ts。所在層：外掛內容腳本。主要關聯：extension/manifest.json、extension/bridge.ts、extension/overlay.css。 */

import type * as AudioEqModule from './audio-eq.js';
import type * as BeatEngineModule from '../src/beat-engine.js';
import type * as ShareCodecModule from '../src/share-codec.js';
import type * as BridgeModule from './bridge.js';
import type { EqMode } from './audio-eq.js';
import type { BeatAnchor, ClaveDirection, ClaveType } from '../src/beat-engine.js';
import type { BeatMapDocument, NoteTag } from '../src/share-codec.js';
import type { DockPosition, FilterMode, OverlayPrefs } from './bridge.js';

interface BeatCellEl extends HTMLDivElement {
  label: HTMLSpanElement;
  symbol: HTMLSpanElement;
}

interface OverlayUiRefs {
  badgeBtn: HTMLButtonElement;
  badgeLabel: HTMLSpanElement;
  panel: HTMLElement;
  clavePill: HTMLSpanElement;
  metaTime: HTMLSpanElement;
  claveTypeBtn: HTMLButtonElement;
  shareToggleBtn: HTMLButtonElement;
  filterButtons: HTMLButtonElement[];
  eqButtons: HTMLButtonElement[];
  eqReadout: HTMLSpanElement;
  blindBtn: HTMLButtonElement;
  blindVeil: HTMLButtonElement;
  countBox: HTMLDivElement;
  legend: HTMLDivElement;
  substatus: HTMLDivElement;
  cells: BeatCellEl[];
  loopReadout: HTMLSpanElement;
  loopToggleBtn: HTMLButtonElement;
  undoBtn: HTMLButtonElement;
  clearAnchorsBtn: HTMLButtonElement;
  noteBanner: HTMLDivElement;
  noteRole: HTMLSpanElement;
  noteText: HTMLSpanElement;
  shareDrawer: HTMLDivElement;
  shareImportInput: HTMLTextAreaElement;
  shareExportOutput: HTMLTextAreaElement;
  webAppInput: HTMLInputElement;
  notesList: HTMLDivElement;
  status: HTMLDivElement;
}

type HAttrValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | Record<string, string | number | boolean>
  | ((ev: Event) => unknown);

type HChild = Node | string | number | boolean | null | undefined | HChild[];

type OverlayGlobal = typeof globalThis & { __clavepadOverlayBooted?: boolean };

(() => {
  const g = globalThis as OverlayGlobal;
  // 防止重複注入（例如重載擴充套件或 SPA 多次觸發）
  if (g.__clavepadOverlayBooted) return;
  g.__clavepadOverlayBooted = true;

  const HOST_TAG_ID = 'clavepad-mv3-overlay-host';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const SEEK_COOLDOWN_MS = 180;
  const VIDEO_BIND_TIMEOUT_MS = 12000;

  /**
   * 建構安全 DOM 節點：一律以 textContent 與 setAttribute 填入資料，完全不使用 innerHTML，
   * 杜絕筆記、標題或作者字串造成 XSS。
   */
  function h<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attrs: Record<string, HAttrValue> = {},
    ...children: HChild[]
  ): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'className') {
        node.className = String(value);
      } else if (key === 'textContent') {
        node.textContent = String(value);
      } else if (key === 'dataset' && typeof value === 'object') {
        for (const [dk, dv] of Object.entries(value)) {
          node.dataset[dk] = String(dv);
        }
      } else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
      } else if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    }
    const appendFlat = (items: HChild[]) => {
      for (const child of items) {
        if (Array.isArray(child)) {
          appendFlat(child);
        } else if (child === null || child === undefined || child === false) {
          continue;
        } else {
          node.append(child instanceof Node ? child : document.createTextNode(String(child)));
        }
      }
    };
    appendFlat(children);
    return node;
  }

  /** 建立 ClavePad 雙木棒幾何標誌 SVG（純靜態座標，不含任何外部資料） */
  function createBrandSvg(size = 18): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 32 32');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('aria-hidden', 'true');

    const bg = document.createElementNS(SVG_NS, 'rect');
    bg.setAttribute('width', '32');
    bg.setAttribute('height', '32');
    bg.setAttribute('rx', '8');
    bg.setAttribute('fill', '#1E1814');

    const stickA = document.createElementNS(SVG_NS, 'path');
    stickA.setAttribute('d', 'M9 22L23 10');
    stickA.setAttribute('stroke', '#E3B34C');
    stickA.setAttribute('stroke-width', '3.5');
    stickA.setAttribute('stroke-linecap', 'round');

    const stickB = document.createElementNS(SVG_NS, 'path');
    stickB.setAttribute('d', 'M9 14L20 23');
    stickB.setAttribute('stroke', '#C84326');
    stickB.setAttribute('stroke-width', '3.5');
    stickB.setAttribute('stroke-linecap', 'round');

    svg.append(bg, stickA, stickB);
    return svg;
  }

  /** 封裝 chrome.storage.local 讀取（async/await + 錯誤隔離） */
  async function storageGet(key: string): Promise<unknown> {
    try {
      const result = await chrome.storage.local.get(key);
      return result?.[key];
    } catch {
      return undefined;
    }
  }

  /** 封裝 chrome.storage.local 寫入（async/await + 錯誤隔離） */
  async function storageSet(key: string, value: unknown): Promise<boolean> {
    try {
      await chrome.storage.local.set({ [key]: value });
      return true;
    } catch {
      return false;
    }
  }

  /** 判斷鍵盤事件實際目標是否為可輸入元件（使用 composedPath 穿透 Shadow DOM 邊界） */
  function isEditableEvent(ev: Event): boolean {
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
    for (const node of path) {
      if (!node || typeof node !== 'object') continue;
      const el = node as { tagName?: string; isContentEditable?: boolean };
      const tag = el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (el.isContentEditable) return true;
    }
    return false;
  }

  async function boot(): Promise<void> {
    // 透過 web_accessible_resources 動態載入單一來源純模組（不重複拷貝進 content.js）
    const [audioEq, beatEngine, shareCodec, bridge, cssText] = await (Promise.all([
      import(chrome.runtime.getURL('audio-eq.js')),
      import(chrome.runtime.getURL('beat-engine.js')),
      import(chrome.runtime.getURL('share-codec.js')),
      import(chrome.runtime.getURL('bridge.js')),
      fetch(chrome.runtime.getURL('overlay.css')).then((res) => {
        if (!res.ok) throw new Error('無法載入 overlay.css');
        return res.text();
      }),
    ]) as Promise<[
      typeof AudioEqModule,
      typeof BeatEngineModule,
      typeof ShareCodecModule,
      typeof BridgeModule,
      string,
    ]>);

    const {
      createYouTubeAudioEq,
      EQ_MODES,
      EQ_PRESETS,
      getNextEqMode,
    } = audioEq;

    const {
      evaluateBeatPosition,
      formatTimeMs,
      getAccentMap,
      normalizeAnchors,
      STEP_LABELS,
    } = beatEngine;

    const {
      decodeSharePayload,
      encodeSharePayload,
      MAX_ANCHORS,
      mergeDocuments,
      URL_SAFE_CHAR_LIMIT,
      validateDocument,
    } = shareCodec;

    const {
      applyTapBridgeFour,
      applyTapDownbeat,
      buildImportStatus,
      buildShareExport,
      canPersistDoc,
      checkLoopWrap,
      createBlankOverlayDoc,
      extractShareToken,
      extractWatchVideoId,
      FILTER_LEGENDS,
      formatStorageKey,
      formatWebAppUrlInput,
      getActiveNoteSignature,
      normalizePrefs,
      PREFS_STORAGE_KEY,
      resolveActiveNotes,
      sanitizeVideoTitle,
      TAG_LABELS,
    } = bridge;

    // 偏好與當前歌曲執行狀態（eqMode 故意不持久化，避免下次看非 Salsa 影片時預設悶音或觸發自動播放限制）
    const audioEqCtrl = createYouTubeAudioEq();
    let prefs: OverlayPrefs = normalizePrefs(await storageGet(PREFS_STORAGE_KEY));
    let pendingVid: string | null = null;
    let currentVid: string | null = null;
    let currentDoc: BeatMapDocument | null = null;
    let docCorruptWarning = '';
    let eqMode: EqMode = 'bypass';
    let loopEnabled = false;
    let peeking = false;
    let shareDrawerOpen = false;
    let clearArmed = false;
    let clearArmTimer: number | null = null;
    let lastLoopSeekAt = 0;
    let lastActiveStep = -2;
    let lastGridSignature = '';
    let lastActiveNoteSignature = '';

    // 資源生命週期追蹤，確保切換影片或收合時完全停用 rAF 與監聽器
    let hostEl: HTMLDivElement | null = null;
    let shadowRoot: ShadowRoot | null = null;
    let ui: OverlayUiRefs | null = null;
    let videoEl: HTMLVideoElement | null = null;
    let rafId: number | null = null;
    let videoObserver: MutationObserver | null = null;
    let videoObserverTimer: number | null = null;
    // 僅在 EQ 啟用期間獨立監測 <video> 替換／離樹，確保面板收合停止 rAF 後仍能即時清除過期 EQ 徽章與增益
    let eqVideoObserver: MutationObserver | null = null;
    let statusMessage = '';
    let routeGeneration = 0;

    let cachedSheet: CSSStyleSheet | null = null;
    function applyStyles(root: ShadowRoot): void {
      try {
        if (!cachedSheet) {
          cachedSheet = new CSSStyleSheet();
          cachedSheet.replaceSync(cssText);
        }
        root.adoptedStyleSheets = [cachedSheet];
      } catch {
        // Fallback：部分環境不支援 constructed stylesheet 時改插 <style>
        root.append(h('style', { textContent: cssText }));
      }
    }

    function setStatus(message: string, tone: 'neutral' | 'ok' | 'error' = 'neutral'): void {
      statusMessage = message || '';
      if (!ui) return;
      ui.status.hidden = !statusMessage;
      ui.status.textContent = statusMessage;
      ui.status.className = 'cp-status';
      if (tone === 'error') ui.status.classList.add('is-error');
      else if (tone === 'ok') ui.status.classList.add('is-ok');
    }

    async function persistPrefs(): Promise<void> {
      await storageSet(PREFS_STORAGE_KEY, prefs);
    }

    async function persistDoc(): Promise<boolean> {
      // 雙重確認影片識別碼與文件相符，避免任何非同步競態將舊影片資料寫入新影片鍵名
      if (!canPersistDoc(currentVid, currentDoc) || !currentVid) return false;
      const startGen = routeGeneration;
      const ok = await storageSet(formatStorageKey(currentVid), currentDoc);
      if (!ok && routeGeneration === startGen) {
        setStatus('本機儲存空間寫入失敗，改動目前僅暫存於本分頁。', 'error');
      }
      return ok;
    }

    function getVideoTimeMs(): number {
      if (!videoEl || !Number.isFinite(videoEl.currentTime)) return 0;
      return Math.max(0, Math.round(videoEl.currentTime * 1000));
    }

    function seekVideoMs(ms: number): void {
      if (!videoEl || !Number.isFinite(ms)) return;
      const targetSec = Math.max(0, ms / 1000);
      const maxSec = Number.isFinite(videoEl.duration) ? videoEl.duration : targetSec;
      videoEl.currentTime = Math.min(targetSec, maxSec);
    }

    function stopRaf(): void {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    function startRafIfNeeded(): void {
      stopRaf();
      if (!currentVid || !currentDoc || !ui || prefs.collapsed || !videoEl) return;
      if (videoEl.paused || videoEl.ended) return;

      const tick = () => {
        rafId = null;
        if (!currentVid || !currentDoc || !ui || prefs.collapsed) return;
        // YouTube SPA 切換時有時會替換 <video> 節點；偵測離樹就重新綁定
        if (!videoEl || !videoEl.isConnected) {
          unbindVideo();
          watchForVideo();
          renderFrame(0);
          return;
        }
        const timeMs = getVideoTimeMs();
        const wrapTarget = checkLoopWrap(currentDoc?.loop, loopEnabled, timeMs);
        const now = performance.now();
        if (wrapTarget !== null && now - lastLoopSeekAt > SEEK_COOLDOWN_MS) {
          lastLoopSeekAt = now;
          seekVideoMs(wrapTarget);
          renderFrame(wrapTarget);
        } else {
          renderFrame(timeMs);
        }
        if (!videoEl.paused && !videoEl.ended) {
          rafId = requestAnimationFrame(tick);
        }
      };
      rafId = requestAnimationFrame(tick);
    }

    const onVideoPlay = () => {
      audioEqCtrl.resumeIfAttached(videoEl);
      startRafIfNeeded();
    };
    const onVideoPauseOrEnd = () => {
      stopRaf();
      renderFrame(getVideoTimeMs());
    };
    const onVideoSeeked = () => {
      renderFrame(getVideoTimeMs());
      if (videoEl && !videoEl.paused && !videoEl.ended) startRafIfNeeded();
    };
    const onVideoRateChange = () => renderFrame(getVideoTimeMs());

    function stopEqVideoObserver(): void {
      if (eqVideoObserver) {
        eqVideoObserver.disconnect();
        eqVideoObserver = null;
      }
    }

    function syncEqVideoObserver(): void {
      if (eqMode === 'bypass' || !videoEl || !currentVid || !currentDoc || !document.body) {
        stopEqVideoObserver();
        return;
      }
      if (eqVideoObserver || typeof MutationObserver !== 'function') return;
      eqVideoObserver = new MutationObserver(() => {
        if (!videoEl || eqMode === 'bypass') {
          stopEqVideoObserver();
          return;
        }
        const candidate = document.querySelector<HTMLVideoElement>('video.html5-main-video');
        if (!videoEl.isConnected || (candidate && candidate !== videoEl)) {
          unbindVideo();
          watchForVideo();
        }
      });
      eqVideoObserver.observe(document.body, { childList: true, subtree: true });
    }

    function unbindVideo(): void {
      stopRaf();
      stopEqVideoObserver();
      if (videoObserver) {
        videoObserver.disconnect();
        videoObserver = null;
      }
      if (videoObserverTimer !== null) {
        clearTimeout(videoObserverTimer);
        videoObserverTimer = null;
      }
      if (videoEl) {
        const hadEq = eqMode !== 'bypass';
        audioEqCtrl.bypassVideo(videoEl);
        eqMode = 'bypass';
        videoEl.removeEventListener('play', onVideoPlay);
        videoEl.removeEventListener('pause', onVideoPauseOrEnd);
        videoEl.removeEventListener('ended', onVideoPauseOrEnd);
        videoEl.removeEventListener('seeked', onVideoSeeked);
        videoEl.removeEventListener('ratechange', onVideoRateChange);
        videoEl = null;
        // 若同一支影片期間 <video> 被抽換重建，立即同步按鈕、讀數與收合徽章避免顯示假 EQ 狀態
        if (hadEq && currentDoc && ui) {
          renderControls();
        }
      }
    }

    function bindVideoElement(el: HTMLVideoElement | null): void {
      if (!el || el === videoEl) return;
      unbindVideo();
      videoEl = el;
      videoEl.addEventListener('play', onVideoPlay);
      videoEl.addEventListener('pause', onVideoPauseOrEnd);
      videoEl.addEventListener('ended', onVideoPauseOrEnd);
      videoEl.addEventListener('seeked', onVideoSeeked);
      videoEl.addEventListener('ratechange', onVideoRateChange);
      // 切歌後若 YouTube 重用已綁定元素且已提前自動播放，play 事件不會重發，須主動喚醒 AudioContext
      if (!videoEl.paused && !videoEl.ended) {
        audioEqCtrl.resumeIfAttached(videoEl);
      }
      renderFrame(getVideoTimeMs());
      startRafIfNeeded();
    }

    function watchForVideo(): void {
      const existing = document.querySelector<HTMLVideoElement>('video.html5-main-video');
      if (existing) {
        bindVideoElement(existing);
        return;
      }
      if (videoObserver || !document.body) return;
      // 僅在尚未找到原生播放器時短暫觀察 DOM，找到或逾時即中斷避免常駐耗電
      videoObserver = new MutationObserver(() => {
        const candidate = document.querySelector<HTMLVideoElement>('video.html5-main-video');
        if (candidate) {
          if (videoObserver) {
            videoObserver.disconnect();
            videoObserver = null;
          }
          if (videoObserverTimer !== null) {
            clearTimeout(videoObserverTimer);
            videoObserverTimer = null;
          }
          bindVideoElement(candidate);
        }
      });
      videoObserver.observe(document.body, { childList: true, subtree: true });
      videoObserverTimer = window.setTimeout(() => {
        if (videoObserver) {
          videoObserver.disconnect();
          videoObserver = null;
        }
        videoObserverTimer = null;
        if (!videoEl && ui && currentVid) {
          renderFrame(0);
        }
      }, VIDEO_BIND_TIMEOUT_MS);
    }

    function startPeek(): void {
      if (!prefs.blindEnabled || !ui) return;
      peeking = true;
      ui.blindVeil.classList.add('is-peeking');
    }

    function endPeek(): void {
      peeking = false;
      if (ui) ui.blindVeil.classList.remove('is-peeking');
    }

    function renderGrid(
      claveDir: ClaveDirection,
      claveType: ClaveType,
      phraseBeats: 4 | 8,
      activeStep: number,
    ): void {
      if (!ui) return;
      const sig = `${prefs.filter}|${claveType}|${claveDir}|${phraseBeats}`;
      if (sig !== lastGridSignature) {
        lastGridSignature = sig;
        const map = getAccentMap(prefs.filter, claveType, claveDir);
        for (let i = 0; i < 16; i++) {
          const item = map[i];
          const cell = ui.cells[i];
          cell.className = 'cp-cell';
          if (item.isHalfBeat) cell.classList.add('is-half');
          if (phraseBeats === 4 && i >= 8) cell.classList.add('is-unused');
          if (item.active && item.primary) {
            cell.classList.add(`primary-${item.primary}`);
          } else {
            cell.classList.add('is-dim');
          }
          cell.symbol.textContent = item.symbol || '';
          cell.label.textContent = STEP_LABELS[i];
        }
        lastActiveStep = -2;
      }

      if (activeStep !== lastActiveStep) {
        if (lastActiveStep >= 0 && lastActiveStep < 16) {
          ui.cells[lastActiveStep].classList.remove('is-current');
        }
        if (activeStep >= 0 && activeStep < 16) {
          ui.cells[activeStep].classList.add('is-current');
        }
        lastActiveStep = activeStep;
      }
    }

    function renderActiveNotes(timeMs: number): void {
      if (!ui) return;
      const matches = resolveActiveNotes(currentDoc, timeMs);
      // 不同圖層允許重複的 note.id，改用含 layerId 的簽章以免跨層切換時跳過重繪
      const sig = getActiveNoteSignature(matches);
      if (sig === lastActiveNoteSignature) return;
      lastActiveNoteSignature = sig;

      if (matches.length === 0) {
        ui.noteBanner.hidden = true;
        return;
      }
      const top = matches[0];
      ui.noteBanner.hidden = false;
      ui.noteRole.textContent = top.role === 'teacher' ? `老師 · ${top.author}` : `同學 · ${top.author}`;
      ui.noteRole.className = `cp-note-role ${top.role === 'teacher' ? 'is-teacher' : 'is-student'}`;
      ui.noteText.textContent = `[${TAG_LABELS[top.tag] || top.tag}] ${top.text}`;
    }

    function renderNotesList(): void {
      if (!ui || !currentDoc) return;
      ui.notesList.textContent = '';
      const allNotes: Array<{
        startMs: number;
        tag: NoteTag;
        text: string;
        author: string;
        role: 'teacher' | 'student';
      }> = [];
      for (const layer of currentDoc.layers || []) {
        for (const note of layer.notes || []) {
          allNotes.push({
            startMs: note.startMs,
            tag: note.tag,
            text: note.text,
            author: layer.author || (layer.role === 'teacher' ? '老師' : '同學'),
            role: layer.role,
          });
        }
      }
      allNotes.sort((a, b) => a.startMs - b.startMs);
      if (allNotes.length === 0) {
        ui.notesList.hidden = true;
        return;
      }
      ui.notesList.hidden = false;
      for (const note of allNotes.slice(0, 60)) {
        const jumpBtn = h('button', {
          type: 'button',
          className: 'cp-note-item-time',
          title: '跳至這則筆記時間點',
          textContent: formatTimeMs(note.startMs),
          onClick: () => seekVideoMs(note.startMs),
        });
        const body = h('span', {
          className: 'cp-note-text',
          textContent: `${note.author}｜[${TAG_LABELS[note.tag] || note.tag}] ${note.text}`,
        });
        ui.notesList.append(h('div', { className: 'cp-note-item' }, jumpBtn, body));
      }
    }

    function renderControls(): void {
      if (!ui || !currentDoc || !hostEl || !shadowRoot) return;
      hostEl.dataset.dock = prefs.dockPosition;

      ui.badgeBtn.hidden = !prefs.collapsed;
      ui.panel.hidden = prefs.collapsed;

      const anchorCount = (currentDoc.anchors || []).length;
      const noteCount = (currentDoc.layers || []).reduce((sum, l) => sum + (l.notes?.length || 0), 0);
      const eqPreset = EQ_PRESETS[eqMode] || EQ_PRESETS.bypass;
      ui.badgeLabel.textContent = ['ClavePad', anchorCount > 0 ? `${anchorCount}錨` : '', eqPreset.badgeSuffix]
        .filter(Boolean)
        .join(' · ');
      ui.badgeBtn.classList.toggle('is-eq-active', eqMode !== 'bypass');

      for (const btn of ui.eqButtons) {
        btn.setAttribute('aria-pressed', String(btn.dataset.eq === eqMode));
      }
      ui.eqReadout.textContent = eqPreset.readout;
      ui.eqReadout.classList.toggle('is-active', eqMode !== 'bypass');

      for (const btn of ui.filterButtons) {
        btn.setAttribute('aria-pressed', String(btn.dataset.filter === prefs.filter));
      }
      ui.legend.textContent = FILTER_LEGENDS[prefs.filter] || FILTER_LEGENDS.conga;

      const claveType = currentDoc.claveType === 'rumba' ? 'rumba' : 'son';
      ui.claveTypeBtn.textContent = claveType === 'rumba' ? 'Rumba' : 'Son';
      ui.claveTypeBtn.title = '切換歌曲預設 Clave 類型（Son / Rumba）';

      ui.blindBtn.setAttribute('aria-pressed', String(prefs.blindEnabled));
      ui.blindVeil.hidden = !prefs.blindEnabled;
      ui.blindVeil.classList.toggle('is-peeking', peeking && prefs.blindEnabled);

      const loop = currentDoc.loop || { aMs: null, bMs: null };
      const aTxt = loop.aMs !== null ? formatTimeMs(loop.aMs) : '—';
      const bTxt = loop.bMs !== null ? formatTimeMs(loop.bMs) : '—';
      ui.loopReadout.textContent = loop.aMs !== null || loop.bMs !== null ? `${aTxt}→${bTxt}` : '未設 A-B';
      ui.loopToggleBtn.setAttribute('aria-pressed', String(loopEnabled));
      ui.loopToggleBtn.textContent = loopEnabled ? '循環開' : '循環關';

      ui.undoBtn.disabled = anchorCount === 0;
      ui.clearAnchorsBtn.disabled = anchorCount === 0;
      ui.clearAnchorsBtn.textContent = clearArmed ? '再點確認清空' : '清空錨';

      ui.shareDrawer.hidden = !shareDrawerOpen;
      ui.shareToggleBtn.setAttribute('aria-pressed', String(shareDrawerOpen));
      ui.shareToggleBtn.textContent = noteCount > 0 ? `分享/匯入 (${noteCount})` : '分享/匯入';

      if (ui.webAppInput.value !== prefs.webAppUrl && shadowRoot.activeElement !== ui.webAppInput) {
        ui.webAppInput.value = prefs.webAppUrl;
      }
      renderNotesList();
    }

    function renderFrame(timeMs: number): void {
      if (!ui || !currentDoc) return;
      const rate = videoEl && Number.isFinite(videoEl.playbackRate) ? videoEl.playbackRate : 1;
      const pos = evaluateBeatPosition(currentDoc, timeMs);
      const claveTypeLabel = pos.claveType === 'rumba' ? 'Rumba' : 'Son';

      ui.metaTime.textContent = `${formatTimeMs(timeMs)} · ${rate.toFixed(rate === 1 ? 0 : 2)}×`;
      ui.clavePill.textContent = pos.clave === 'none' ? '無 Clave' : `${claveTypeLabel} ${pos.clave}`;

      const map = getAccentMap(prefs.filter, pos.claveType, pos.clave);
      const activeCell = !pos.outOfRange && pos.subStep >= 0 ? map[pos.subStep] : null;
      ui.countBox.textContent = pos.outOfRange ? '—' : pos.stepLabel;
      ui.countBox.className = 'cp-count-box';
      if (activeCell?.primary) {
        ui.countBox.classList.add(`accent-${activeCell.primary}`);
      }

      const anchorCount = (currentDoc.anchors || []).length;
      if (docCorruptWarning) {
        ui.substatus.textContent = docCorruptWarning;
        ui.substatus.classList.add('is-warn');
      } else if (!videoEl) {
        ui.substatus.textContent = '偵測不到 YouTube 原生播放器（等待影片載入中）';
        ui.substatus.classList.add('is-warn');
      } else if (!pos.hasAnchors) {
        ui.substatus.textContent = '尚無節拍錨點：展開時按 T 記第 1 拍、按 4 標過門，或匯入 #m=z1...';
        ui.substatus.classList.remove('is-warn');
      } else if (pos.outOfRange) {
        ui.substatus.textContent = `超出已標記範圍（${anchorCount} 個錨點）· 約 ${pos.localBpm} BPM`;
        ui.substatus.classList.add('is-warn');
      } else {
        ui.substatus.textContent = `第 ${pos.phraseIndex} 句（${pos.phraseBeats} 拍）· ${pos.localBpm} BPM · ${anchorCount} 個錨點`;
        ui.substatus.classList.remove('is-warn');
      }

      renderGrid(pos.clave, pos.claveType, pos.phraseBeats, pos.outOfRange ? -1 : pos.subStep);
      renderActiveNotes(timeMs);
    }

    function handleTapDownbeat(): void {
      if (!currentDoc || !currentVid) return;
      if (!videoEl) {
        setStatus('尚未偵測到影片播放器，無法打點。', 'error');
        return;
      }
      const result = applyTapDownbeat(currentDoc.anchors, getVideoTimeMs(), normalizeAnchors, MAX_ANCHORS);
      if (result.limitExceeded) {
        // 先攔截超過 MAX_ANCHORS 的結果，避免寫入一份無法通過 validateDocument() 的損毀文件
        setStatus(`節拍錨點已達上限（${MAX_ANCHORS} 個），請先撤銷或清空部分錨點再新增。`, 'error');
        return;
      }
      currentDoc.anchors = result.anchors as BeatAnchor[];
      docCorruptWarning = '';
      lastGridSignature = '';
      renderControls();
      renderFrame(getVideoTimeMs());
      void persistDoc();
      setStatus(`已在 ${formatTimeMs(result.ms, true)} 記下第 1 拍（Clave ${result.clave}）。`, 'ok');
    }

    function handleTapBridgeFour(): void {
      if (!currentDoc || !currentVid) return;
      if (!videoEl) {
        setStatus('尚未偵測到影片播放器，無法打點。', 'error');
        return;
      }
      const result = applyTapBridgeFour(currentDoc.anchors, getVideoTimeMs(), normalizeAnchors, MAX_ANCHORS);
      if (result.limitExceeded) {
        setStatus(`節拍錨點已達上限（${MAX_ANCHORS} 個），請先撤銷或清空部分錨點再新增。`, 'error');
        return;
      }
      currentDoc.anchors = result.anchors as BeatAnchor[];
      docCorruptWarning = '';
      lastGridSignature = '';
      renderControls();
      renderFrame(getVideoTimeMs());
      void persistDoc();
      setStatus(
        result.flippedPrev
          ? `前段改為 4 拍過門，並於 ${formatTimeMs(result.ms, true)} 翻轉 Clave 為 ${result.clave}。`
          : `已在 ${formatTimeMs(result.ms, true)} 記下 4 拍過門起點。`,
        'ok',
      );
    }

    function handleUndoAnchor(): void {
      if (!currentDoc || !currentVid || !currentDoc.anchors.length) return;
      currentDoc.anchors = currentDoc.anchors.slice(0, -1);
      lastGridSignature = '';
      renderControls();
      renderFrame(getVideoTimeMs());
      void persistDoc();
      setStatus('已撤銷最後一個錨點。');
    }

    function handleClearAnchors(): void {
      if (!currentDoc || !currentVid || !currentDoc.anchors.length) return;
      if (!clearArmed) {
        clearArmed = true;
        renderControls();
        clearArmTimer = window.setTimeout(() => {
          clearArmed = false;
          renderControls();
        }, 3500);
        return;
      }
      if (clearArmTimer !== null) {
        clearTimeout(clearArmTimer);
        clearArmTimer = null;
      }
      clearArmed = false;
      currentDoc.anchors = [];
      lastGridSignature = '';
      renderControls();
      renderFrame(getVideoTimeMs());
      void persistDoc();
      setStatus('已清空本曲節拍錨點（筆記圖層仍完整保留）。');
    }

    async function handleImportShare(): Promise<void> {
      if (!currentDoc || !currentVid || !ui) return;
      const startGen = routeGeneration;
      const startVid = currentVid;
      const raw = ui.shareImportInput.value;
      const token = extractShareToken(raw);
      if (!token) {
        setStatus('找不到有效的 #m=z1... 或 j1... 分享代碼，請確認貼上內容。', 'error');
        return;
      }
      try {
        const incoming = await decodeSharePayload(token);
        // 解碼是非同步操作，若期間已切換影片則直接中止，避免覆蓋新影片文件或狀態列
        if (routeGeneration !== startGen || currentVid !== startVid || !currentDoc) return;
        if (incoming.vid !== startVid) {
          setStatus(
            `此分享連結屬於影片 ${incoming.vid}，與目前播放的 ${startVid} 不同，已中止匯入以免蓋錯歌。`,
            'error',
          );
          return;
        }
        const { document: merged, summary } = mergeDocuments(currentDoc, incoming, {
          importBeatMap: true,
          importTeacher: true,
          importPeerLayers: true,
        });
        currentDoc = merged;
        if (incoming.title) currentDoc.title = incoming.title;
        docCorruptWarning = '';
        lastGridSignature = '';
        lastActiveNoteSignature = '';
        ui.shareImportInput.value = '';
        renderControls();
        renderFrame(getVideoTimeMs());
        const saved = await persistDoc();
        if (routeGeneration !== startGen || currentVid !== startVid) return;
        // 僅在寫入成功時才顯示成功綠字；失敗時保留記憶體暫存與寫入失敗警告
        const statusInfo = buildImportStatus(summary, saved);
        setStatus(statusInfo.message, statusInfo.tone);
      } catch (err) {
        if (routeGeneration !== startGen || currentVid !== startVid) return;
        setStatus(err instanceof Error ? err.message : '匯入失敗，請檢查分享連結。', 'error');
      }
    }

    async function handleExportShare(): Promise<void> {
      if (!currentDoc || !currentVid || !ui) return;
      const startGen = routeGeneration;
      const startVid = currentVid;
      try {
        const safeWebUrl = formatWebAppUrlInput(ui.webAppInput.value);
        prefs.webAppUrl = safeWebUrl;
        void persistPrefs();

        const encoded = await encodeSharePayload(currentDoc, {
          includeBeatMap: true,
          includeTeacher: true,
          includeStudentIds: true,
        });
        if (routeGeneration !== startGen || currentVid !== startVid || !ui) return;
        const exported = buildShareExport({
          token: encoded.token,
          fullHash: encoded.fullHash,
          webAppUrl: prefs.webAppUrl,
        });
        ui.shareExportOutput.value = exported.text;

        let copied = false;
        try {
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(exported.text);
            copied = true;
          }
        } catch {
          copied = false;
        }
        if (routeGeneration !== startGen || currentVid !== startVid || !ui) return;
        const sizeNote = encoded.charLength > URL_SAFE_CHAR_LIMIT ? '（連結較長，建議改用網頁版分段分享）' : '';
        setStatus(
          `${copied ? '已複製' : '已產生'}${exported.isFullUrl ? '網頁版共筆連結' : ' #m= 分享代碼'}（${encoded.charLength} 字元）${sizeNote}。`,
          encoded.charLength > URL_SAFE_CHAR_LIMIT ? 'error' : 'ok',
        );
        if (!copied) {
          ui.shareExportOutput.focus();
          ui.shareExportOutput.select();
        }
      } catch (err) {
        if (routeGeneration !== startGen || currentVid !== startVid) return;
        setStatus(err instanceof Error ? err.message : '產生分享連結失敗。', 'error');
      }
    }

    async function handleSelectEqMode(nextMode: EqMode): Promise<void> {
      if (!currentDoc || !currentVid) return;
      const startGen = routeGeneration;
      const startVid = currentVid;
      const targetVideo = videoEl;
      const res = await audioEqCtrl.setMode(nextMode, targetVideo);
      // 必須先判斷 stale：切歌或卸載時已先呼叫 resetToBypass() 遞增 requestSeq，
      // 若先跑世代檢查會把舊影片晚到的 resume() 誤判成需要再次 resetToBypass()，反而洗掉新影片剛開啟的 EQ
      if (res.stale) return;
      if (routeGeneration !== startGen || currentVid !== startVid || !currentDoc || targetVideo !== videoEl) {
        audioEqCtrl.bypassVideo(targetVideo);
        eqMode = audioEqCtrl.getMode();
        if (currentDoc && ui) renderControls();
        return;
      }
      eqMode = res.mode;
      syncEqVideoObserver();
      renderControls();
      if (!res.ok) {
        setStatus(res.message || '無法切換 EQ 濾鏡，已維持原音。', 'error');
        return;
      }
      const preset = EQ_PRESETS[res.mode] || EQ_PRESETS.bypass;
      if (res.mode === 'bypass') {
        setStatus('已切回原音對照（Bypass）。');
      } else {
        setStatus(`已切換耳朵 EQ：${preset.label}（${preset.readout}）。`, 'ok');
      }
    }

    function setCollapsed(nextCollapsed: boolean): void {
      prefs.collapsed = Boolean(nextCollapsed);
      endPeek();
      if (prefs.collapsed) {
        stopRaf();
      } else {
        renderFrame(getVideoTimeMs());
        startRafIfNeeded();
      }
      renderControls();
      void persistPrefs();
    }

    function cycleDock(): void {
      const order: DockPosition[] = ['bottom-right', 'bottom-left', 'top-right'];
      const idx = order.indexOf(prefs.dockPosition);
      prefs.dockPosition = order[(idx + 1) % order.length];
      renderControls();
      void persistPrefs();
    }

    function mountUi(): void {
      if (hostEl) return;
      hostEl = document.createElement('div');
      hostEl.id = HOST_TAG_ID;
      shadowRoot = hostEl.attachShadow({ mode: 'open', delegatesFocus: true });
      applyStyles(shadowRoot);

      // 防止 Shadow DOM 內輸入框按空白/t/f 等鍵時外洩觸發 YouTube 全域快捷鍵
      shadowRoot.addEventListener('keydown', (ev) => {
        if (isEditableEvent(ev)) ev.stopPropagation();
      });
      shadowRoot.addEventListener('keyup', (ev) => {
        if (isEditableEvent(ev)) ev.stopPropagation();
      });
      shadowRoot.addEventListener('keypress', (ev) => {
        if (isEditableEvent(ev)) ev.stopPropagation();
      });

      const badgeLabel = h('span', { textContent: 'ClavePad' });
      const badgeBtn = h(
        'button',
        {
          type: 'button',
          className: 'cp-badge-toggle',
          'aria-label': '展開 ClavePad 節拍重音條',
          onClick: () => setCollapsed(false),
        },
        createBrandSvg(18),
        badgeLabel,
      );

      const clavePill = h('span', { className: 'cp-clave-pill', textContent: 'Son 3-2' });
      const metaTime = h('span', { className: 'cp-meta-time', textContent: '0:00.0 · 1×' });

      const claveTypeBtn = h('button', {
        type: 'button',
        className: 'cp-btn cp-btn-ghost',
        textContent: 'Son',
        onClick: () => {
          if (!currentDoc || !currentVid) return;
          currentDoc.claveType = currentDoc.claveType === 'rumba' ? 'son' : 'rumba';
          lastGridSignature = '';
          renderControls();
          renderFrame(getVideoTimeMs());
          void persistDoc();
        },
      });

      const dockBtn = h('button', {
        type: 'button',
        className: 'cp-btn cp-btn-ghost',
        title: '切換停靠角落（右下 / 左下 / 右上）',
        textContent: '移位',
        onClick: cycleDock,
      });

      const shareToggleBtn = h('button', {
        type: 'button',
        className: 'cp-btn',
        'aria-pressed': 'false',
        textContent: '分享/匯入',
        onClick: () => {
          shareDrawerOpen = !shareDrawerOpen;
          renderControls();
        },
      });

      const collapseBtn = h('button', {
        type: 'button',
        className: 'cp-btn cp-btn-ghost',
        title: '收合為角落徽章（暫停動畫與鍵盤攔截）',
        textContent: '收合',
        onClick: () => setCollapsed(true),
      });

      const filterDefs: Array<[FilterMode, string]> = [
        ['1-5', '1 & 5'],
        ['conga', 'Conga'],
        ['son-clave', 'Son'],
        ['rumba-clave', 'Rumba'],
        ['all', '全 8 拍'],
      ];
      const filterButtons = filterDefs.map(([value, label]) =>
        h('button', {
          type: 'button',
          className: 'cp-chip',
          dataset: { filter: value },
          'aria-pressed': 'false',
          textContent: label,
          onClick: () => {
            prefs.filter = value;
            lastGridSignature = '';
            renderControls();
            renderFrame(getVideoTimeMs());
            void persistPrefs();
          },
        }),
      );

      const blindBtn = h('button', {
        type: 'button',
        className: 'cp-btn cp-btn-blind',
        'aria-pressed': 'false',
        title: '蓋上毛玻璃盲聽，按住 P 鍵或遮罩掀開對答案',
        textContent: '盲聽 (P)',
        onClick: () => {
          prefs.blindEnabled = !prefs.blindEnabled;
          endPeek();
          renderControls();
          void persistPrefs();
        },
      });

      const eqButtons = EQ_MODES.map((mode) => {
        const preset = EQ_PRESETS[mode];
        return h('button', {
          type: 'button',
          className: 'cp-chip cp-eq-chip',
          dataset: { eq: mode },
          'aria-pressed': String(mode === 'bypass'),
          title: preset.title,
          textContent: preset.label,
          onClick: () => {
            void handleSelectEqMode(mode);
          },
        });
      });
      const eqReadout = h('span', { className: 'cp-eq-readout', textContent: EQ_PRESETS.bypass.readout });
      const eqRow = h(
        'div',
        { className: 'cp-eq-row' },
        h(
          'div',
          { className: 'cp-eq-controls' },
          h('span', { className: 'cp-eq-label' }, '耳朵 EQ ', h('kbd', { className: 'cp-hint-kbd', textContent: 'E' })),
          h('div', { className: 'cp-filter-group', role: 'group', 'aria-label': '耳朵顯微鏡 EQ 濾鏡' }, eqButtons),
        ),
        eqReadout,
      );

      const countBox = h('div', { className: 'cp-count-box', textContent: '—' });
      const legend = h('div', { className: 'cp-legend', textContent: '' });
      const substatus = h('div', { className: 'cp-substatus', textContent: '' });

      const beatGrid = h('div', { className: 'cp-beat-grid', role: 'list', 'aria-label': '16 格半拍重音' });
      const cells: BeatCellEl[] = [];
      for (let i = 0; i < 16; i++) {
        const label = h('span', { className: 'cp-cell-label', textContent: STEP_LABELS[i] });
        const symbol = h('span', { className: 'cp-cell-symbol', textContent: '' });
        const cell = h('div', { className: 'cp-cell', role: 'listitem' }, label, symbol) as BeatCellEl;
        cell.label = label;
        cell.symbol = symbol;
        cells.push(cell);
        beatGrid.append(cell);
      }

      const blindVeil = h(
        'button',
        {
          type: 'button',
          className: 'cp-blind-veil',
          hidden: true,
          'aria-label': '盲聽遮罩已啟用，按住暫時掀開對答案',
          onPointerdown: (ev) => {
            if (!prefs.blindEnabled) return;
            ev.preventDefault();
            startPeek();
          },
          onPointerup: endPeek,
          onPointercancel: endPeek,
          onPointerleave: endPeek,
          onKeydown: (ev) => {
            const kev = ev as KeyboardEvent;
            if (kev.key === ' ' || kev.key === 'Enter') {
              kev.preventDefault();
              startPeek();
            }
          },
          onKeyup: (ev) => {
            const kev = ev as KeyboardEvent;
            if (kev.key === ' ' || kev.key === 'Enter') endPeek();
          },
        },
        h('span', { className: 'cp-blind-title', textContent: '盲聽模式進行中' }),
        h('span', { className: 'cp-blind-sub', textContent: '按住這裡（或按住 P 鍵）暫時掀開對答案' }),
      );

      const tapDownbeatBtn = h(
        'button',
        {
          type: 'button',
          className: 'cp-btn cp-btn-primary',
          title: '快捷鍵 T（僅展開時生效）',
          onClick: handleTapDownbeat,
        },
        h('kbd', { className: 'cp-hint-kbd', textContent: 'T' }),
        '第 1 拍',
      );

      const tapBridgeBtn = h(
        'button',
        {
          type: 'button',
          className: 'cp-btn cp-btn-accent',
          title: '快捷鍵 4：將前段改為 4 拍並翻轉 3-2 / 2-3',
          onClick: handleTapBridgeFour,
        },
        h('kbd', { className: 'cp-hint-kbd', textContent: '4' }),
        '過門翻拍',
      );

      const undoBtn = h('button', {
        type: 'button',
        className: 'cp-btn cp-btn-ghost',
        title: '撤銷最後一個錨點',
        textContent: '↩',
        onClick: handleUndoAnchor,
      });

      const clearAnchorsBtn = h('button', {
        type: 'button',
        className: 'cp-btn cp-btn-ghost',
        textContent: '清空錨',
        onClick: handleClearAnchors,
      });

      const loopReadout = h('span', { className: 'cp-loop-readout', textContent: '未設 A-B' });

      const setABtn = h('button', {
        type: 'button',
        className: 'cp-btn',
        textContent: '設 A',
        onClick: () => {
          if (!currentDoc || !currentVid) return;
          const ms = getVideoTimeMs();
          const bMs = currentDoc.loop?.bMs != null && currentDoc.loop.bMs > ms ? currentDoc.loop.bMs : null;
          currentDoc.loop = { aMs: ms, bMs };
          renderControls();
          void persistDoc();
          setStatus(`已設定循環起點 A：${formatTimeMs(ms)}。`);
        },
      });

      const setBBtn = h('button', {
        type: 'button',
        className: 'cp-btn',
        textContent: '設 B',
        onClick: () => {
          if (!currentDoc || !currentVid) return;
          const ms = getVideoTimeMs();
          const aMs = currentDoc.loop?.aMs ?? Math.max(0, ms - 8000);
          if (ms <= aMs) {
            setStatus('終點 B 必須晚於起點 A。', 'error');
            return;
          }
          currentDoc.loop = { aMs, bMs: ms };
          loopEnabled = true;
          renderControls();
          void persistDoc();
          setStatus(`已開啟 A-B 循環：${formatTimeMs(aMs)} → ${formatTimeMs(ms)}。`, 'ok');
        },
      });

      const loopToggleBtn = h('button', {
        type: 'button',
        className: 'cp-btn cp-btn-loop',
        'aria-pressed': 'false',
        textContent: '循環關',
        onClick: () => {
          if (!currentDoc || !currentVid) return;
          if (!loopEnabled && (currentDoc.loop?.aMs == null || currentDoc.loop?.bMs == null)) {
            setStatus('請先設定起點 A 與終點 B。', 'error');
            return;
          }
          loopEnabled = !loopEnabled;
          renderControls();
          setStatus(loopEnabled ? 'A-B 循環已開啟。' : 'A-B 循環已關閉。');
        },
      });

      const loopClearBtn = h('button', {
        type: 'button',
        className: 'cp-btn cp-btn-ghost',
        textContent: '清 A-B',
        onClick: () => {
          if (!currentDoc || !currentVid) return;
          currentDoc.loop = { aMs: null, bMs: null };
          loopEnabled = false;
          renderControls();
          void persistDoc();
          setStatus('已清除 A-B 循環區間。');
        },
      });

      const noteRole = h('span', { className: 'cp-note-role is-teacher', textContent: '' });
      const noteText = h('span', { className: 'cp-note-text', textContent: '' });
      const noteBanner = h('div', { className: 'cp-note-banner', hidden: true }, noteRole, noteText);

      const webAppInput = h('input', {
        type: 'url',
        className: 'cp-input',
        placeholder: '選填：ClavePad 網頁版網址（留空只匯出 #m=z1... 代碼）',
        onChange: () => {
          prefs.webAppUrl = formatWebAppUrlInput(webAppInput.value);
          void persistPrefs();
        },
      });

      const shareImportInput = h('textarea', {
        className: 'cp-textarea',
        placeholder: '貼上 ClavePad 分享網址或 #m=z1... / j1... 代碼',
      });

      const shareExportOutput = h('textarea', {
        className: 'cp-textarea',
        readOnly: true,
        placeholder: '按下「產生並複製」後，這裡會出現可與網頁版互通的 #m=z1... 連結',
      });

      const notesList = h('div', { className: 'cp-notes-list', hidden: true });

      const shareDrawer = h(
        'div',
        { className: 'cp-share-drawer', hidden: true },
        h(
          'label',
          { className: 'cp-field-label' },
          '匯入網頁版共筆（非破壞性合併，不覆蓋本機筆記）',
          shareImportInput,
        ),
        h(
          'div',
          { className: 'cp-group' },
          h('button', { type: 'button', className: 'cp-btn cp-btn-accent', textContent: '匯入合併', onClick: handleImportShare }),
          h('button', { type: 'button', className: 'cp-btn', textContent: '產生並複製 #m=z1...', onClick: handleExportShare }),
        ),
        h(
          'label',
          { className: 'cp-field-label' },
          '匯出結果（可供手機網頁版貼上開啟）',
          shareExportOutput,
        ),
        h(
          'label',
          { className: 'cp-field-label' },
          '選填：自訂 ClavePad 網頁版基底網址',
          webAppInput,
        ),
        notesList,
      );

      const status = h('div', { className: 'cp-status', role: 'status', 'aria-live': 'polite', hidden: true });

      const panel = h(
        'section',
        { className: 'cp-panel', 'aria-label': 'ClavePad 浮動重音與共筆面板' },
        h(
          'div',
          { className: 'cp-topbar' },
          h('div', { className: 'cp-brand' }, createBrandSvg(18), h('span', { className: 'cp-brand-name', textContent: 'ClavePad' }), clavePill, metaTime),
          h('div', { className: 'cp-topbar-actions' }, claveTypeBtn, shareToggleBtn, dockBtn, collapseBtn),
        ),
        h(
          'div',
          { className: 'cp-filter-row' },
          h('div', { className: 'cp-filter-group', role: 'group', 'aria-label': '教學重音濾鏡' }, filterButtons),
          blindBtn,
        ),
        eqRow,
        h(
          'div',
          { className: 'cp-stage' },
          h('div', { className: 'cp-stage-head' }, countBox, h('div', { className: 'cp-stage-meta' }, legend, substatus)),
          beatGrid,
          blindVeil,
        ),
        noteBanner,
        h(
          'div',
          { className: 'cp-controls-row' },
          h('div', { className: 'cp-group', role: 'group', 'aria-label': '節拍打點' }, tapDownbeatBtn, tapBridgeBtn, undoBtn, clearAnchorsBtn),
          h('div', { className: 'cp-group', role: 'group', 'aria-label': 'A-B 循環' }, setABtn, setBBtn, loopToggleBtn, loopClearBtn, loopReadout),
        ),
        shareDrawer,
        status,
      );

      // 掛載當下即套用停靠位置與收合狀態，避免非同步讀取文件期間同時閃現徽章與面板
      hostEl.dataset.dock = prefs.dockPosition;
      badgeBtn.hidden = !prefs.collapsed;
      panel.hidden = prefs.collapsed;
      shadowRoot.append(badgeBtn, panel);
      document.documentElement.append(hostEl);

      ui = {
        badgeBtn,
        badgeLabel,
        panel,
        clavePill,
        metaTime,
        claveTypeBtn,
        shareToggleBtn,
        filterButtons,
        eqButtons,
        eqReadout,
        blindBtn,
        blindVeil,
        countBox,
        legend,
        substatus,
        cells,
        loopReadout,
        loopToggleBtn,
        undoBtn,
        clearAnchorsBtn,
        noteBanner,
        noteRole,
        noteText,
        shareDrawer,
        shareImportInput,
        shareExportOutput,
        webAppInput,
        notesList,
        status,
      };
    }

    function unmountUi(): void {
      // 遞增世代以中止 pagehide 等直接卸載時仍在飛行中的 loadDocForVideo()
      routeGeneration += 1;
      pendingVid = null;
      audioEqCtrl.resetToBypass();
      eqMode = 'bypass';
      unbindVideo();
      endPeek();
      if (clearArmTimer !== null) {
        clearTimeout(clearArmTimer);
        clearArmTimer = null;
      }
      clearArmed = false;
      if (hostEl) {
        hostEl.remove();
        hostEl = null;
        shadowRoot = null;
        ui = null;
      }
      currentVid = null;
      currentDoc = null;
      docCorruptWarning = '';
      loopEnabled = false;
      lastGridSignature = '';
      lastActiveStep = -2;
      lastActiveNoteSignature = '';
    }

    async function loadDocForVideo(vid: string): Promise<{ doc: BeatMapDocument; warning: string }> {
      const stored = await storageGet(formatStorageKey(vid));
      if (!stored) {
        return {
          doc: createBlankOverlayDoc(vid, sanitizeVideoTitle(document.title, vid)) as BeatMapDocument,
          warning: '',
        };
      }
      try {
        return { doc: validateDocument(stored), warning: '' };
      } catch {
        // 不刪除損毀資料，只提醒使用者並改用記憶體空白文件避免崩潰
        return {
          doc: createBlankOverlayDoc(vid, sanitizeVideoTitle(document.title, vid)) as BeatMapDocument,
          warning: '本機儲存資料格式異常，已保留原資料並暫時使用空白底圖。',
        };
      }
    }

    async function handleRouteChange(): Promise<void> {
      const nextVid = extractWatchVideoId(window.location.href);
      if (!nextVid) {
        unmountUi();
        return;
      }
      if (hostEl && (nextVid === currentVid || nextVid === pendingVid)) {
        if (currentVid === nextVid && (!videoEl || !videoEl.isConnected)) watchForVideo();
        return;
      }

      const myGen = ++routeGeneration;
      pendingVid = nextVid;
      audioEqCtrl.resetToBypass();
      eqMode = 'bypass';
      unbindVideo();
      endPeek();
      if (clearArmTimer !== null) {
        clearTimeout(clearArmTimer);
        clearArmTimer = null;
      }
      loopEnabled = false;
      clearArmed = false;
      // 非同步讀取新影片前先清空舊影片狀態，防止編輯按鈕把上一支影片的文件誤存到新影片鍵名
      currentVid = null;
      currentDoc = null;
      docCorruptWarning = '';
      lastGridSignature = '';
      lastActiveStep = -2;
      lastActiveNoteSignature = '';
      setStatus('');

      mountUi();
      if (ui) {
        // 同步清掉上一支影片的殘留筆記、EQ 顯示與分享輸入／輸出欄，避免切歌途中誤複製舊連結或顯示假 EQ
        for (const btn of ui.eqButtons) {
          btn.setAttribute('aria-pressed', String(btn.dataset.eq === 'bypass'));
        }
        ui.eqReadout.textContent = EQ_PRESETS.bypass.readout;
        ui.eqReadout.classList.remove('is-active');
        ui.badgeLabel.textContent = 'ClavePad';
        ui.badgeBtn.classList.remove('is-eq-active');
        ui.noteBanner.hidden = true;
        ui.notesList.textContent = '';
        ui.notesList.hidden = true;
        ui.shareImportInput.value = '';
        ui.shareExportOutput.value = '';
        ui.undoBtn.disabled = true;
        ui.clearAnchorsBtn.disabled = true;
        ui.clearAnchorsBtn.textContent = '清空錨';
        ui.substatus.textContent = '正在讀取本曲資料…';
        ui.substatus.classList.remove('is-warn');
      }

      const loaded = await loadDocForVideo(nextVid);
      // 避免快速切換影片時，上一支影片的非同步讀取結果覆蓋目前影片
      if (myGen !== routeGeneration) return;

      // 通過世代檢查後才一併寫入 currentVid 與 currentDoc，確保兩者永遠成對一致
      pendingVid = null;
      currentVid = nextVid;
      currentDoc = loaded.doc;
      docCorruptWarning = loaded.warning;
      renderControls();
      watchForVideo();
      renderFrame(getVideoTimeMs());
    }

    // 鍵盤快捷鍵：只在面板展開、未聚焦輸入框時攔截 T / 4 / P / E，收合時完全還給 YouTube 原生操作
    const onGlobalKeyDown = (ev: KeyboardEvent): void => {
      if (!currentVid || !currentDoc || !ui || prefs.collapsed) return;
      if (typeof ev.key !== 'string') return;
      // 忽略 Shift+按鍵（避免搶走 YouTube 的 Shift+P 等組合鍵）與輸入法組字中按鍵；Caps Lock 不影響 shiftKey
      if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey || ev.isComposing || ev.keyCode === 229) return;
      if (isEditableEvent(ev)) return;

      const key = ev.key.toLowerCase();
      if (key === 'p' && prefs.blindEnabled) {
        ev.preventDefault();
        ev.stopPropagation();
        startPeek();
      } else if (key === 't' && !ev.repeat) {
        ev.preventDefault();
        ev.stopPropagation();
        handleTapDownbeat();
      } else if (key === '4' && !ev.repeat) {
        ev.preventDefault();
        ev.stopPropagation();
        handleTapBridgeFour();
      } else if (key === 'e' && !ev.repeat) {
        ev.preventDefault();
        ev.stopPropagation();
        void handleSelectEqMode(getNextEqMode(eqMode));
      }
    };

    const onGlobalKeyUp = (ev: KeyboardEvent): void => {
      if (typeof ev.key !== 'string') return;
      if (ev.key.toLowerCase() === 'p') endPeek();
    };

    // 使用 capture 階段提前處理，避免展開打拍時 YouTube 同時觸發劇院模式(T)或跳轉 40%(4)
    window.addEventListener('keydown', onGlobalKeyDown, true);
    window.addEventListener('keyup', onGlobalKeyUp, true);
    window.addEventListener('blur', endPeek);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        endPeek();
        stopRaf();
      } else if (videoEl && !videoEl.paused && !videoEl.ended) {
        audioEqCtrl.resumeIfAttached(videoEl);
        startRafIfNeeded();
      }
    });

    // YouTube 為 SPA：只在切進 /watch 時掛載，離開 /watch 時完整卸載與清掉 rAF
    document.addEventListener('yt-navigate-finish', () => {
      void handleRouteChange();
    });
    window.addEventListener('popstate', () => {
      void handleRouteChange();
    });
    window.addEventListener('pagehide', unmountUi);

    await handleRouteChange();
  }

  void boot().catch((err) => {
    console.warn('[ClavePad] 無法啟動 YouTube 浮動覆蓋層：', err);
  });
})();
