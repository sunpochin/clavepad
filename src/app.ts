/* 檔案用途：ClavePad 主程式薄啟動層（建立 store / FSM / 平滑時鐘、組裝 6 個 DI UI 控制器、註冊 store 訂閱與全域快捷鍵）。所在層：應用啟動層。主要關聯：index.html、src/store.ts、src/ui/*.ts。 */

import { createAudioCueEngine } from './audio-cue.js';
import { createSmoothClock, parseYouTubeId } from './beat-engine.js';
import { resolveNumberHotkeyAction } from './loop-sections.js';
import { PracticeSessionFSM } from './practice-automation.js';
import { decodeSharePayload, type BeatMapDocument } from './share-codec.js';
import { PRESET_SONGS } from './songs.js';
import { stepSpeed } from './speed-control.js';
import { createClaveStore } from './store.js';
import { createDialogsUi } from './ui/dialogs-ui.js';
import { collectElements, createInitialState, createStatusApi } from './ui/dom.js';
import { createLoopUi } from './ui/loop-ui.js';
import { createNotesUi } from './ui/notes-ui.js';
import { createPlayerController } from './ui/player-controller.js';
import { createTimelineUi } from './ui/timeline-ui.js';
import { createVisualizerUi } from './ui/visualizer-ui.js';

const cueEngine = createAudioCueEngine();
const smoothClock = createSmoothClock();
const practiceFsm = new PracticeSessionFSM();
const store = createClaveStore<BeatMapDocument>({ requestedRate: 1, playbackRate: 1 });
const state = createInitialState();
const els = collectElements();
const status = createStatusApi(els);

// 使用 late-bound 參考連接具循環依賴的 6 個 DI 控制器，維持單向清晰建構且避免全域狀態耦合
let player!: ReturnType<typeof createPlayerController>;
let visualizer!: ReturnType<typeof createVisualizerUi>;
let timeline!: ReturnType<typeof createTimelineUi>;
let loopUi!: ReturnType<typeof createLoopUi>;
let notesUi!: ReturnType<typeof createNotesUi>;
let dialogsUi!: ReturnType<typeof createDialogsUi>;

function renderAllUi(): void {
  player.renderSpeedButtons();
  visualizer.renderVisualizerMeta();
  loopUi.renderLoopReadout();
  loopUi.renderPracticeUi();
  loopUi.renderLoopSectionsList();
  notesUi.renderIdentityUi();
  notesUi.renderAnchorList();
  notesUi.renderLayerFilterOptions();
  notesUi.renderTagPicker();
  notesUi.renderNotesList();
  timeline.renderTimelineBar();
  visualizer.invalidateClockDisplayCache();
  visualizer.renderClockFrame(player.getCurrentTimeMs());
}

player = createPlayerController({
  els,
  state,
  status,
  store,
  practiceFsm,
  smoothClock,
  unlockAudioCue: () => cueEngine.unlock(),
  stopPatternPreview: () => visualizer.stopPatternPreview(),
  renderPracticeUi: (perfNow) => loopUi.renderPracticeUi(perfNow),
  renderLoopReadout: () => loopUi.renderLoopReadout(),
  renderTimelineBar: () => timeline.renderTimelineBar(),
  maybeRefreshTimelineForDuration: () => timeline.maybeRefreshTimelineForDuration(),
  renderClockFrame: (timeMs) => visualizer.renderClockFrame(timeMs),
  closeTimelinePopover: (restoreFocus) => timeline.closeTimelinePopover(restoreFocus),
  renderAllUi,
  openImportDialogWithDoc: (doc) => {
    dialogsUi.showImportPreview(doc);
    dialogsUi.openShareDialog('import');
  },
});

visualizer = createVisualizerUi({
  els,
  state,
  status,
  cueEngine,
  practiceFsm,
  smoothClock,
  getCurrentTimeMs: () => player.getCurrentTimeMs(),
  getTrackDurationMs: () => player.getTrackDurationMs(),
  getLocalBpmAtMs: (ms) => player.getLocalBpmAtMs(ms),
  getYouTubeCurrentTimeMs: () => player.getYouTubeCurrentTimeMs(),
  syncTimelinePlayhead: (timeMs) => timeline.syncTimelinePlayhead(timeMs),
  renderLoopReadout: () => loopUi.renderLoopReadout(),
  updateLoopPlayhead: (timeMs, durationMs) => loopUi.updateLoopPlayhead(timeMs, durationMs),
  renderPracticeUi: (perfNow) => loopUi.renderPracticeUi(perfNow),
  dispatchPractice: (event, opts) => player.dispatchPractice(event, opts),
  cancelPracticeRest: (reason, opts) => player.cancelPracticeRest(reason, opts),
  togglePlayPause: () => player.togglePlayPause(),
});

timeline = createTimelineUi({
  els,
  state,
  getCurrentTimeMs: () => player.getCurrentTimeMs(),
  getPlayerDurationMs: () => player.getPlayerDurationMs(),
  getPresetDurationSec: () => player.getPresetDurationSec(),
  seekToMs: (ms, opts) => player.seekToMs(ms, opts),
  applyLoopRange: (aMs, bMs, message) => loopUi.applyLoopRange(aMs, bMs, message),
});

loopUi = createLoopUi({
  els,
  state,
  status,
  store,
  practiceFsm,
  getCurrentTimeMs: () => player.getCurrentTimeMs(),
  getTrackDurationMs: () => player.getTrackDurationMs(),
  getLoopStartTargetMs: (aMs) => player.getLoopStartTargetMs(aMs),
  seekToMs: (ms, opts) => player.seekToMs(ms, opts),
  applySpeed: (rate, announce) => player.applySpeed(rate, announce),
  dispatchPractice: (event, opts) => player.dispatchPractice(event, opts),
  cancelPracticeRest: (reason, opts) => player.cancelPracticeRest(reason, opts),
  skipRestNow: () => player.skipRestNow(),
});

notesUi = createNotesUi({
  els,
  state,
  status,
  getCurrentTimeMs: () => player.getCurrentTimeMs(),
  seekToMs: (ms, opts) => player.seekToMs(ms, opts),
  applyLoopRange: (aMs, bMs, message) => loopUi.applyLoopRange(aMs, bMs, message),
  renderTimelineBar: () => timeline.renderTimelineBar(),
  renderClockFrame: (timeMs) => visualizer.renderClockFrame(timeMs),
  persistCurrentDoc: () => player.persistCurrentDoc(),
});

dialogsUi = createDialogsUi({
  els,
  state,
  status,
  store,
  loadSongByVid: (vid, opts) => player.loadSongByVid(vid, opts),
  hideCatalogBanner: () => player.hideCatalogBanner(),
  renderAllUi,
  persistCurrentDoc: () => player.persistCurrentDoc(),
});

// 單一真相來源訂閱：同步 state 鏡像欄位並集中驅動狀態機、渲染與本機儲存
store.subscribe('song', (snap) => {
  state.videoKey = snap.videoKey;
  state.doc = snap.doc;
  state.loopEnabled = snap.loopEnabled;
  state.activeSectionId = snap.activeSectionId;
});

store.subscribe('section', (snap) => {
  state.activeSectionId = snap.activeSectionId;
});

store.subscribe('loop', (snap, meta) => {
  if (meta.topic !== 'loop') return;
  state.doc = snap.doc;
  state.activeSectionId = snap.activeSectionId;

  if (meta.op === 'set-enabled') {
    if (!meta.loopEnabled) {
      player.dispatchPractice({ type: 'SET_LOOP_ENABLED', enabled: false, cancelRestOnDisable: meta.cancelRest });
      state.loopEnabled = practiceFsm.getState().loopEnabled;
    } else {
      player.syncPracticeLoopFromDoc({ cancelRest: false, enabled: true });
    }
  } else {
    player.syncPracticeLoopFromDoc({
      cancelRest: meta.cancelRest,
      resetReps: meta.resetReps,
      enabled: meta.explicitEnabled,
    });
  }

  if (meta.clearSeekGuard) {
    player.cancelPracticeRest('silent', { clearSeekGuard: true });
  }

  loopUi.renderLoopReadout();
  timeline.renderTimelineBar();
  if (meta.renderPractice) {
    loopUi.renderPracticeUi();
  }
  if (meta.renderSections) {
    loopUi.renderLoopSectionsList();
  }
  if (meta.persist) {
    void player.persistCurrentDoc();
  }
});

store.subscribe('speed', (snap, meta) => {
  if (meta.topic !== 'speed') return;
  state.requestedRate = snap.requestedRate;
  state.playbackRate = snap.playbackRate;
  if (meta.syncClock) {
    smoothClock.setPlaying(state.isPlaying, performance.now(), meta.playbackRate);
  }
  if (meta.render) {
    player.renderSpeedButtons();
  }
});

store.subscribe('doc', (snap, meta) => {
  if (meta.topic !== 'doc') return;
  state.doc = snap.doc;
  if (meta.loopChanged) {
    player.syncPracticeLoopFromDoc({ cancelRest: true });
    if (meta.clearSeekGuard) {
      player.cancelPracticeRest('silent', { clearSeekGuard: true });
    }
    loopUi.renderLoopReadout();
    timeline.renderTimelineBar();
    loopUi.renderPracticeUi();
  }
  if (meta.persist) {
    void player.persistCurrentDoc();
  }
});

function bindGlobalEvents(): void {
  document.addEventListener('keydown', (ev) => {
    if (ev.isComposing) return;
    if (ev.key === 'Escape' && !els.shareDialog.open && !els.supportDialog.open && !els.timelinePopover.hidden) {
      timeline.closeTimelinePopover(true);
      return;
    }
    const target = ev.target as HTMLElement | null;
    if (
      target &&
      (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)
    ) {
      return;
    }
    if (els.shareDialog.open || els.supportDialog.open || ev.ctrlKey || ev.metaKey || ev.altKey) return;

    const key = ev.key.toLowerCase();
    if (ev.code === 'Space' && !ev.repeat) {
      ev.preventDefault();
      player.togglePlayPause();
    } else if (key === 'p' && state.blindEnabled) {
      visualizer.startPeek();
    } else if (key === 'a' && !ev.repeat) {
      els.setABtn.click();
    } else if (key === 'b' && !ev.repeat) {
      els.setBBtn.click();
    } else if (key === 'l' && !ev.repeat) {
      els.toggleLoopBtn.click();
    } else if (key === 'n' && !ev.repeat) {
      ev.preventDefault();
      els.grabTimeBtn.click();
    } else if (key === 'c' && !ev.repeat) {
      ev.preventDefault();
      notesUi.stampInstantNote('conga');
    } else if (key === 't' && !ev.repeat) {
      notesUi.tapDownbeat();
    } else if (key === 's' && !ev.repeat) {
      loopUi.saveCurrentLoopSection();
    } else if (/^[1-9]$/.test(ev.key) && !ev.repeat) {
      const decision = resolveNumberHotkeyAction({
        key: ev.key,
        tapperOpen: els.tapperDetails?.open ?? false,
        sectionsCount: state.loopSections.length,
      });
      if (decision.action === 'tap-bridge') {
        notesUi.tapBridgeFour();
      } else if (decision.action === 'select-section') {
        loopUi.activateLoopSection(decision.index);
      }
    } else if (ev.key === '[' && !ev.repeat) {
      els.prevPhraseBtn.click();
    } else if (ev.shiftKey && (ev.key === '<' || ev.code === 'Comma')) {
      ev.preventDefault();
      const next = stepSpeed(state.playbackRate, -1, state.mode, state.availableRates);
      player.applySpeed(next, true);
    } else if (ev.shiftKey && (ev.key === '>' || ev.code === 'Period')) {
      ev.preventDefault();
      const next = stepSpeed(state.playbackRate, 1, state.mode, state.availableRates);
      player.applySpeed(next, true);
    } else if (!ev.shiftKey && ev.key === '0' && !ev.repeat) {
      player.applySpeed(1, true);
    }
  });

  document.addEventListener('keyup', (ev) => {
    if (ev.key.toLowerCase() === 'p') visualizer.endPeek();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    visualizer.handleVisibilityHidden();
  });

  window.addEventListener('pagehide', () => {
    player.cancelPracticeRest();
    cueEngine.suspend();
    state.catalogAbortController?.abort();
    if (state.localObjectUrl) URL.revokeObjectURL(state.localObjectUrl);
  });
}

async function init(): Promise<void> {
  player.bindPlayerEvents();
  timeline.bindTimelineEvents();
  loopUi.bindLoopEvents();
  visualizer.bindVisualizerEvents();
  notesUi.bindNotesEvents();
  dialogsUi.bindDialogsEvents();
  bindGlobalEvents();
  visualizer.startLoop();

  const rawHash = window.location.hash;
  const hasShareHash = Boolean(rawHash && rawHash.includes('m='));
  if (hasShareHash) {
    try {
      const incoming = await decodeSharePayload(rawHash);
      await player.loadSongByVid(incoming.vid, { title: incoming.title, skipCatalogPrompt: true });
      els.importUrlInput.value = window.location.href;
      dialogsUi.showImportPreview(incoming);
      dialogsUi.openShareDialog('import');
      status.say(`已偵測到分享共筆「${incoming.title}」，請確認要疊加的圖層（不會覆蓋原有筆記）。`);
      return;
    } catch (err) {
      status.say(`網址分享內容無法讀取：${err instanceof Error ? err.message : '格式無效'}`);
    }
  } else {
    const vidParam = new URLSearchParams(window.location.search).get('vid');
    const parsedVid = vidParam ? parseYouTubeId(vidParam) : null;
    if (parsedVid) {
      await player.loadSongByVid(parsedVid);
      return;
    }
  }

  await player.loadSongByVid(PRESET_SONGS[0].vid);
}

void init();
