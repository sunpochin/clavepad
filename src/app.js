/* 檔案用途：ClavePad 主互動控制器（YouTube／本機雙引擎播放、平滑時鐘、減法視覺、腳步對照、盲聽遮罩、時間軸視覺帶、練習自動化、循環區間書籤、打拍器與三層共筆）。所在層：Web 控制器。主要關聯：beat-engine.js、footwork.js、timeline-bar.js、practice-automation.js、speed-control.js、loop-trim.js、loop-sections.js、share-codec.js、catalog.js、quick-stamp.js、audio-cue.js、storage.js、songs.js。 */

import {
  clampBpm,
  createSmoothClock,
  evaluateBeatPosition,
  formatTimeMs,
  getAccentMap,
  getSegmentBpm,
  normalizeAnchors,
  parseTimeString,
  parseYouTubeId,
} from './beat-engine.js';
import {
  buildTimelineModel,
  computeTimelineDurationMs,
  DEFAULT_CLUSTER_GAP_PCT,
  MAX_MARKER_SPACING_PCT,
  msToTimelinePct,
  pctToTimelineMs,
  resolveNoteLoopRange,
} from './timeline-bar.js';
import {
  DEFAULT_PRACTICE_CONFIG,
  PracticeSessionFSM,
  computeEffectiveLeadInMs,
  computeLoopStartMs,
  formatPracticeBadge,
} from './practice-automation.js';
import {
  decodeSharePayload,
  encodeSharePayload,
  mergeDocuments,
  URL_SAFE_CHAR_LIMIT,
  validateDocument,
} from './share-codec.js';
import { fetchCommunityBeatMap } from './catalog.js';
import { createAudioCueEngine } from './audio-cue.js';
import { FOOTWORK_MODES, getFootworkLegend, getFootworkMap } from './footwork.js';
import {
  expandLoopByOnePhrase,
  formatTimeCentis,
  MIN_LOOP_GAP_MS,
  msToTrackRatio,
  nudgeLoopPoint,
  parseTimecodeMs,
  ratioToTrackMs,
  resolveTrackDurationMs,
  snapPointToNearestAnchor,
} from './loop-trim.js';
import {
  createLoopSection,
  exportLoopSectionsJson,
  importLoopSectionsJson,
  loadLoopSections,
  MAX_LOOP_SECTIONS,
  MAX_SECTION_NAME_LENGTH,
  mergeLoopSections,
  moveLoopSection,
  removeLoopSection,
  renameLoopSection,
  resolveNumberHotkeyAction,
  saveLoopSections,
} from './loop-sections.js';
import { loadDocument, loadProfile, saveDocument, saveProfile } from './storage.js';
import { createClaveStore } from './store.js';
import { createBlankDocument, findPresetByVid, PRESET_SONGS } from './songs.js';
import { getSafeSponsorUrl, SITE_CONFIG } from './site-config.js';
import { buildInstantStampResult, decideTagChipAction } from './quick-stamp.js';
import {
  clampSpeed,
  DEFAULT_YOUTUBE_RATES,
  formatSpeedLabel,
  QUICK_SPEED_PRESETS,
  resolveAppliedSpeed,
  SPEED_MAX,
  SPEED_MIN,
  SPEED_STEP,
  stepSpeed,
} from './speed-control.js';

const TAG_LABELS = { conga: 'Conga', clave: 'Clave', move: '動作', break: '斷拍', tip: '提醒' };
const FILTER_LEGENDS = {
  '1-5': '只看 1 & 5：抓每個 8 拍的重起點（◆ 第 1 拍 / 第 5 拍），適合剛入門建立身體脈動。',
  conga: 'Conga Tumbao：實心圓 ● 是 Open Tone 雙擊（4/4&、8/8& 的 pa-pa），空心圓 ○ 是 Slap（2、6）。',
  'son-clave': 'Son Clave：▌ 標出 5 個木魚擊點（3-2 為 1, 2&, 4, 6, 7；2-3 為 2, 3, 5, 6&, 8）。',
  'rumba-clave': 'Rumba Clave：▌ 第 3 擊延後半拍（4& 或 8&），常見於古巴與經典拉丁樂團。',
  all: '全 8 拍層次：同時呈現 1/5（◆）、Conga（●/○）與目前歌曲類型的 Clave（▌）。',
};

const YT_ERRORS = {
  2: '影片 ID 格式無效（Error 2）。',
  5: '瀏覽器 HTML5 播放器無法解碼這支影片（Error 5）。',
  100: '找不到這支影片，可能已刪除或設為私人（Error 100）。',
  101: '影片擁有者不允許在外部網站嵌入播放（Error 101）。',
  150: '影片擁有者或版權方阻擋外部網站嵌入播放（Error 150）。',
  153: 'YouTube 拒絕了此嵌入環境的身份驗證標頭（Error 153）。',
};

/** @template {HTMLElement} T @param {string} id @returns {T} */
const $ = (id) => /** @type {T} */ (document.getElementById(id));

const cueEngine = createAudioCueEngine();
const smoothClock = createSmoothClock();
const practiceFsm = new PracticeSessionFSM();
const store = createClaveStore({ requestedRate: 1, playbackRate: 1 });
// 僅保留單一瀏覽器 setTimeout handle，其餘休息／守衛狀態皆由 PracticeSessionFSM 互斥管理
let restTimerId = 0;

const state = {
  mode: /** @type {'youtube'|'local'} */ ('youtube'),
  videoKey: '',
  doc: /** @type {any} */ (null),
  profile: loadProfile(),
  filter: /** @type {'1-5'|'conga'|'son-clave'|'rumba-clave'|'all'} */ ('conga'),
  selectedTag: 'conga',
  layerFilter: 'all',
  tagFilter: 'all',
  unlockTeacher: false,
  blindEnabled: false,
  peeking: false,
  loopEnabled: false,
  requestedRate: 1,
  loopSections: /** @type {Array<any>} */ ([]),
  activeSectionId: /** @type {string|null} */ (null),
  renamingSectionId: /** @type {string|null} */ (null),
  playbackRate: 1,
  availableRates: [...DEFAULT_YOUTUBE_RATES],
  audioCueEnabled: false,
  audioCueOffsetMs: 0,
  isPlaying: false,
  lastCueKey: '',
  lastPaintedStep: -2,
  lastPaintedPhraseBeats: 8,
  lastPreviewStep: -1,
  lastActiveNoteIds: '',
  editingNote: /** @type {{layerId:string, noteId:string}|null} */ (null),
  lastInstantStamp: /** @type {{layerId:string, noteId:string}|null} */ (null),
  pulsingNoteId: /** @type {string|null} */ (null),
  pulseTimerId: 0,
  pendingImportDoc: /** @type {any} */ (null),
  localObjectUrl: /** @type {string|null} */ (null),
  ytPlayer: /** @type {any} */ (null),
  ytReady: false,
  ytApiPromise: /** @type {Promise<void>|null} */ (null),
  ytHost: 'https://www.youtube-nocookie.com',
  ytRetriedStandardHost: false,
  activeYtVid: '',
  activeYtLoadGen: 0,
  rafId: 0,
  catalogAbortController: /** @type {AbortController|null} */ (null),
  catalogSuggestion: /** @type {any} */ (null),
  dismissedCatalogVids: new Set(),
  timelineDurationMs: 30_000,
  lastKnownPlayerDurationMs: 0,
  selectedTimelineNote: /** @type {{layerId:string, noteId:string}|null} */ (null),
  lastPlayheadPct: -1,
  lastTimelineSpacingKey: '',
  // 使用 null 作為「尚未繪製／已失效」哨兵值，避免空字串警告（例如清除越界提示為 ''）被快取誤判略過
  lastClockText: /** @type {string|null} */ (null),
  lastClaveBadge: /** @type {string|null} */ (null),
  lastBpmText: /** @type {string|null} */ (null),
  lastPhraseText: /** @type {string|null} */ (null),
  lastRangeHint: /** @type {string|null} */ (null),
  lastBigBeat: /** @type {string|null} */ (null),
  lastBigBeatClass: /** @type {string|null} */ (null),
  lastNoteEvalMs: /** @type {number|null} */ (null),
  lastTrimPlayheadPct: '',
  lastTrimDurationMs: 0,
  lastFlagAPct: '',
  lastFlagBPct: '',
  lastRangeStyleKey: '',
  draggingLoopFlag: /** @type {'a'|'b'|null} */ (null),
  practiceConfig: { ...DEFAULT_PRACTICE_CONFIG },
};

// 單一真相來源訂閱：同步 state 鏡像欄位並集中驅動狀態機、渲染與本機儲存，消除分散手動扇出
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
      dispatchPractice({ type: 'SET_LOOP_ENABLED', enabled: false, cancelRestOnDisable: meta.cancelRest });
      state.loopEnabled = practiceFsm.getState().loopEnabled;
    } else {
      syncPracticeLoopFromDoc({ cancelRest: false, enabled: true });
    }
  } else {
    syncPracticeLoopFromDoc({
      cancelRest: meta.cancelRest,
      resetReps: meta.resetReps,
      enabled: meta.explicitEnabled,
    });
  }

  if (meta.clearSeekGuard) {
    cancelPracticeRest('silent', { clearSeekGuard: true });
  }

  renderLoopReadout();
  renderTimelineBar();
  if (meta.renderPractice) {
    renderPracticeUi();
  }
  if (meta.renderSections) {
    renderLoopSectionsList();
  }
  if (meta.persist) {
    void persistCurrentDoc();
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
    renderSpeedButtons();
  }
});

store.subscribe('doc', (snap, meta) => {
  if (meta.topic !== 'doc') return;
  state.doc = snap.doc;
  if (meta.loopChanged) {
    syncPracticeLoopFromDoc({ cancelRest: true });
    if (meta.clearSeekGuard) {
      cancelPracticeRest('silent', { clearSeekGuard: true });
    }
    renderLoopReadout();
    renderTimelineBar();
    renderPracticeUi();
  }
  if (meta.persist) {
    void persistCurrentDoc();
  }
});

const els = {
  status: $('status-message'),
  undoStampBtn: /** @type {HTMLButtonElement} */ ($('undo-stamp-btn')),
  saveBadge: $('save-badge'),
  roleTeacher: /** @type {HTMLButtonElement} */ ($('role-teacher')),
  roleStudent: /** @type {HTMLButtonElement} */ ($('role-student')),
  authorName: /** @type {HTMLInputElement} */ ($('author-name')),
  openShareBtn: /** @type {HTMLButtonElement} */ ($('open-share-btn')),
  ytLoadForm: /** @type {HTMLFormElement} */ ($('yt-load-form')),
  ytUrlInput: /** @type {HTMLInputElement} */ ($('yt-url-input')),
  localMediaInput: /** @type {HTMLInputElement} */ ($('local-media-input')),
  presetList: $('preset-list'),
  songTitle: $('song-title-heading'),
  songSubtitle: $('song-subtitle'),
  engineBadge: $('engine-badge'),
  errorBanner: $('player-error-banner'),
  errorTitle: $('player-error-title'),
  errorDetail: $('player-error-detail'),
  errorYtLink: /** @type {HTMLAnchorElement} */ ($('player-error-yt-link')),
  errorLocalBtn: /** @type {HTMLButtonElement} */ ($('player-error-local-btn')),
  catalogBanner: $('catalog-banner'),
  catalogBannerText: $('catalog-banner-text'),
  catalogLoadBtn: /** @type {HTMLButtonElement} */ ($('catalog-load-btn')),
  catalogDismissBtn: /** @type {HTMLButtonElement} */ ($('catalog-dismiss-btn')),
  ytMount: $('yt-player-mount'),
  localPlayer: /** @type {HTMLVideoElement} */ ($('local-media-player')),
  miniTimelineWrap: $('mini-timeline-wrap'),
  miniTimelineBar: $('mini-timeline-bar'),
  timelineSegments: $('timeline-segments'),
  timelineLoopSpan: $('timeline-loop-span'),
  timelineNoteRange: $('timeline-note-range'),
  timelinePlayhead: $('timeline-playhead'),
  timelineMarkers: $('timeline-markers'),
  timelineFilterBadge: $('timeline-filter-badge'),
  timelineDurationReadout: $('timeline-duration-readout'),
  timelinePopover: $('timeline-popover'),
  timelinePopoverMeta: $('timeline-popover-meta'),
  timelinePopoverText: $('timeline-popover-text'),
  timelinePopoverLoopBtn: /** @type {HTMLButtonElement} */ ($('timeline-popover-loop-btn')),
  timelinePopoverClose: /** @type {HTMLButtonElement} */ ($('timeline-popover-close')),
  playPauseBtn: /** @type {HTMLButtonElement} */ ($('play-pause-btn')),
  prevPhraseBtn: /** @type {HTMLButtonElement} */ ($('prev-phrase-btn')),
  currentTimeOut: $('current-time-readout'),
  setABtn: /** @type {HTMLButtonElement} */ ($('set-a-btn')),
  setBBtn: /** @type {HTMLButtonElement} */ ($('set-b-btn')),
  toggleLoopBtn: /** @type {HTMLButtonElement} */ ($('toggle-loop-btn')),
  clearLoopBtn: /** @type {HTMLButtonElement} */ ($('clear-loop-btn')),
  loopReadout: $('loop-range-readout'),
  speedSlider: /** @type {HTMLInputElement} */ ($('speed-slider')),
  speedValueOut: /** @type {HTMLOutputElement} */ ($('speed-value-out')),
  speedDownBtn: /** @type {HTMLButtonElement} */ ($('speed-down-btn')),
  speedUpBtn: /** @type {HTMLButtonElement} */ ($('speed-up-btn')),
  speedResetBtn: /** @type {HTMLButtonElement} */ ($('speed-reset-btn')),
  loopTrimPanel: $('loop-trim-panel'),
  loopTrimTrack: $('loop-trim-track'),
  loopTrimRange: $('loop-trim-range'),
  loopTrimPlayhead: $('loop-trim-playhead'),
  loopFlagA: /** @type {HTMLButtonElement} */ ($('loop-flag-a')),
  loopFlagB: /** @type {HTMLButtonElement} */ ($('loop-flag-b')),
  loopAInput: /** @type {HTMLInputElement} */ ($('loop-a-input')),
  loopBInput: /** @type {HTMLInputElement} */ ($('loop-b-input')),
  snapAAnchorBtn: /** @type {HTMLButtonElement} */ ($('snap-a-anchor-btn')),
  snapBAnchorBtn: /** @type {HTMLButtonElement} */ ($('snap-b-anchor-btn')),
  expandBPhraseBtn: /** @type {HTMLButtonElement} */ ($('expand-b-phrase-btn')),
  practiceRepBadge: $('practice-rep-badge'),
  speedButtons: $('speed-buttons'),
  speedNote: $('speed-note'),
  practiceAutoSummaryMeta: $('practice-auto-summary-meta'),
  practiceLeadInSelect: /** @type {HTMLSelectElement} */ ($('practice-leadin-select')),
  practiceRestSelect: /** @type {HTMLSelectElement} */ ($('practice-rest-select')),
  skipRestBtn: /** @type {HTMLButtonElement} */ ($('skip-rest-btn')),
  practiceStopAfter: /** @type {HTMLInputElement} */ ($('practice-stop-after')),
  resetRepsBtn: /** @type {HTMLButtonElement} */ ($('reset-reps-btn')),
  practiceRampToggle: /** @type {HTMLInputElement} */ ($('practice-ramp-toggle')),
  practiceRampEvery: /** @type {HTMLInputElement} */ ($('practice-ramp-every')),
  practiceRampStep: /** @type {HTMLSelectElement} */ ($('practice-ramp-step')),
  practiceRampMax: /** @type {HTMLSelectElement} */ ($('practice-ramp-max')),
  loopSectionsDetails: /** @type {HTMLDetailsElement} */ ($('loop-sections-details')),
  loopSectionsCount: $('loop-sections-count'),
  loopSectionForm: /** @type {HTMLFormElement} */ ($('loop-section-form')),
  loopSectionNameInput: /** @type {HTMLInputElement} */ ($('loop-section-name-input')),
  loopSectionClaveSelect: /** @type {HTMLSelectElement} */ ($('loop-section-clave-select')),
  saveLoopSectionBtn: /** @type {HTMLButtonElement} */ ($('save-loop-section-btn')),
  exportSectionsBtn: /** @type {HTMLButtonElement} */ ($('export-sections-btn')),
  importSectionsInput: /** @type {HTMLInputElement} */ ($('import-sections-input')),
  loopSectionsList: $('loop-sections-list'),
  claveDirBadge: $('clave-dir-badge'),
  bpmReadout: $('bpm-readout'),
  phraseReadout: $('phrase-readout'),
  blindToggleBtn: /** @type {HTMLButtonElement} */ ($('blind-toggle-btn')),
  patternPreviewBtn: /** @type {HTMLButtonElement} */ ($('pattern-preview-btn')),
  bigBeatNumber: $('big-beat-number'),
  beatLegendText: $('beat-legend-text'),
  beatRangeHint: $('beat-range-hint'),
  beatGrid: $('beat-grid'),
  footworkGuide: $('footwork-guide'),
  footworkRow: $('footwork-row'),
  footworkLegendText: $('footwork-legend-text'),
  blindVeil: /** @type {HTMLButtonElement} */ ($('blind-veil')),
  audioCueToggle: /** @type {HTMLInputElement} */ ($('audio-cue-toggle')),
  audioCueVolume: /** @type {HTMLInputElement} */ ($('audio-cue-volume')),
  audioCueOffset: /** @type {HTMLInputElement} */ ($('audio-cue-offset')),
  audioCueOffsetOut: $('audio-cue-offset-out'),
  tapperDetails: /** @type {HTMLDetailsElement} */ ($('tapper-details')),
  anchorCountBadge: $('anchor-count-badge'),
  tapDownbeatBtn: /** @type {HTMLButtonElement} */ ($('tap-downbeat-btn')),
  tapBridgeBtn: /** @type {HTMLButtonElement} */ ($('tap-bridge-btn')),
  quickGridBtn: /** @type {HTMLButtonElement} */ ($('quick-grid-btn')),
  clearAnchorsBtn: /** @type {HTMLButtonElement} */ ($('clear-anchors-btn')),
  claveTypeSelect: /** @type {HTMLSelectElement} */ ($('clave-type-select')),
  fallbackBpmInput: /** @type {HTMLInputElement} */ ($('fallback-bpm-input')),
  anchorList: $('anchor-list'),
  unlockTeacherWrap: $('unlock-teacher-wrap'),
  unlockTeacherCheckbox: /** @type {HTMLInputElement} */ ($('unlock-teacher-checkbox')),
  noteForm: /** @type {HTMLFormElement} */ ($('note-form')),
  noteStartInput: /** @type {HTMLInputElement} */ ($('note-start-input')),
  noteEndInput: /** @type {HTMLInputElement} */ ($('note-end-input')),
  grabTimeBtn: /** @type {HTMLButtonElement} */ ($('grab-time-btn')),
  applyLoopToNoteBtn: /** @type {HTMLButtonElement} */ ($('apply-loop-to-note-btn')),
  noteTagPicker: $('note-tag-picker'),
  noteTextInput: /** @type {HTMLTextAreaElement} */ ($('note-text-input')),
  noteSubmitBtn: /** @type {HTMLButtonElement} */ ($('note-submit-btn')),
  noteTargetHint: $('note-target-hint'),
  layerFilterSelect: /** @type {HTMLSelectElement} */ ($('layer-filter-select')),
  tagFilterSelect: /** @type {HTMLSelectElement} */ ($('tag-filter-select')),
  notesList: $('notes-list'),
  shareDialog: /** @type {HTMLDialogElement} */ ($('share-dialog')),
  shareDialogClose: /** @type {HTMLButtonElement} */ ($('share-dialog-close')),
  tabExport: /** @type {HTMLButtonElement} */ ($('tab-export')),
  tabImport: /** @type {HTMLButtonElement} */ ($('tab-import')),
  panelExport: $('panel-export'),
  panelImport: $('panel-import'),
  shareIncBeatmap: /** @type {HTMLInputElement} */ ($('share-inc-beatmap')),
  shareIncTeacher: /** @type {HTMLInputElement} */ ($('share-inc-teacher')),
  shareStudentCheckboxes: $('share-student-checkboxes'),
  shareCharCount: $('share-char-count'),
  shareFitBadge: $('share-fit-badge'),
  shareUrlOutput: /** @type {HTMLTextAreaElement} */ ($('share-url-output')),
  copyShareUrlBtn: /** @type {HTMLButtonElement} */ ($('copy-share-url-btn')),
  downloadJsonBtn: /** @type {HTMLButtonElement} */ ($('download-json-btn')),
  importUrlInput: /** @type {HTMLTextAreaElement} */ ($('import-url-input')),
  parseImportBtn: /** @type {HTMLButtonElement} */ ($('parse-import-btn')),
  importJsonInput: /** @type {HTMLInputElement} */ ($('import-json-input')),
  importErrorMsg: $('import-error-msg'),
  importPreviewBox: $('import-preview-box'),
  importPreviewTitle: $('import-preview-title'),
  importPreviewMeta: $('import-preview-meta'),
  mergeIncBeatmap: /** @type {HTMLInputElement} */ ($('merge-inc-beatmap')),
  mergeIncTeacher: /** @type {HTMLInputElement} */ ($('merge-inc-teacher')),
  mergeIncPeers: /** @type {HTMLInputElement} */ ($('merge-inc-peers')),
  confirmMergeBtn: /** @type {HTMLButtonElement} */ ($('confirm-merge-btn')),
  openSupportBtn: /** @type {HTMLButtonElement} */ ($('open-support-btn')),
  supportDialog: /** @type {HTMLDialogElement} */ ($('support-dialog')),
  supportSponsorLink: /** @type {HTMLAnchorElement} */ ($('support-sponsor-link')),
  supportSponsorNote: $('support-sponsor-note'),
};

function say(msg) {
  els.status.textContent = msg;
  els.undoStampBtn.hidden = true;
}

function sayWithUndo(msg, label) {
  els.status.textContent = msg;
  els.undoStampBtn.textContent = '復原';
  els.undoStampBtn.setAttribute('aria-label', `復原剛剛新增的${label}`);
  els.undoStampBtn.hidden = false;
}

function getCurrentTimeMs() {
  if (state.mode === 'local') {
    return Math.round((els.localPlayer.currentTime || 0) * 1000);
  }
  return Math.round(smoothClock.read(performance.now()));
}

function getTrackDurationMs() {
  let playerDurationMs = 0;
  if (state.mode === 'local') {
    const dur = els.localPlayer.duration;
    if (Number.isFinite(dur) && dur > 0) playerDurationMs = dur * 1000;
  } else if (state.ytReady && state.ytPlayer?.getDuration) {
    try {
      const dur = state.ytPlayer.getDuration();
      if (Number.isFinite(dur) && dur > 0) playerDurationMs = dur * 1000;
    } catch {
      playerDurationMs = 0;
    }
  }
  const presetDurationSec = findPresetByVid(state.doc?.vid)?.durationSec || 0;
  return resolveTrackDurationMs(state.doc, playerDurationMs, presetDurationSec);
}

function seekToMs(ms, { internal = false } = {}) {
  // 只有外部手動跳轉才通知狀態機取消休息或清除 seek 守衛，避免內部回起點定位把剛武裝的守衛清掉
  if (!internal) {
    dispatchPractice({
      type: 'MANUAL_SEEK',
      nowPerf: performance.now(),
      targetMs: ms,
      isPlaying: state.isPlaying,
    });
  }
  const clamped = Math.max(0, ms);
  if (state.mode === 'local') {
    els.localPlayer.currentTime = clamped / 1000;
  } else if (state.ytReady && state.ytPlayer?.seekTo) {
    state.ytPlayer.seekTo(clamped / 1000, true);
  }
  smoothClock.reset(clamped);
  if (state.isPlaying) {
    smoothClock.setPlaying(true, performance.now(), state.playbackRate);
  }
  state.lastCueKey = '';
  renderClockFrame(clamped);
}

function getLocalBpmAtMs(ms) {
  const pos = evaluateBeatPosition(state.doc, ms);
  return clampBpm(pos.localBpm || state.doc?.fallbackBpm || 180);
}

function getLoopStartTargetMs(aMs) {
  const leadInMs = computeEffectiveLeadInMs(state.practiceConfig.leadInMode, getLocalBpmAtMs(aMs));
  return {
    leadInMs,
    seekTargetMs: computeLoopStartMs(aMs, leadInMs),
  };
}

function pauseActivePlayer() {
  if (state.mode === 'local') {
    els.localPlayer.pause();
  } else if (state.ytReady && state.ytPlayer?.pauseVideo) {
    state.ytPlayer.pauseVideo();
  }
  state.isPlaying = false;
  smoothClock.setPlaying(false, performance.now(), state.playbackRate);
  syncPlayButtonText();
}

function resumeActivePlayer() {
  if (state.mode === 'local') {
    void els.localPlayer.play().catch(() => say('瀏覽器阻擋自動播放，請再點一次播放鍵。'));
  } else if (state.ytReady && state.ytPlayer?.playVideo) {
    state.ytPlayer.playVideo();
  }
}

function clearRestTimerHandle() {
  if (restTimerId) {
    window.clearTimeout(restTimerId);
    restTimerId = 0;
  }
}

function getYouTubeCurrentTimeMs(player = state.ytPlayer) {
  const rawYtSec = player?.getCurrentTime?.();
  return typeof rawYtSec === 'number' && Number.isFinite(rawYtSec) ? rawYtSec * 1000 : NaN;
}

/**
 * 將 PracticeSessionFSM 回傳的語意通知轉換為介面訊息。
 * @param {any} notice
 * @returns {string}
 */
function formatPracticeNotice(notice) {
  switch (notice.kind) {
    case 'rest_cancelled_manual':
      return '已取消休息倒數，恢復手動控制。';
    case 'rest_cancelled_seek':
      return '已手動跳轉，取消休息倒數。';
    case 'rest_cancelled_drift':
      return '偵測到手動拖動進度條，已取消休息倒數。';
    case 'rest_cancelled_drift_timeout':
      return '偵測到手動拖動進度條，已取消休息倒數，不會自動跳回起點或續播。';
    case 'rest_resumed_manual':
      return notice.pendingRate !== null
        ? `已略過剩餘休息，升速至 ${notice.pendingRate}× 並從起點開始第 ${notice.nextRep} 遍。`
        : `已略過剩餘休息，從起點開始第 ${notice.nextRep} 遍。`;
    case 'rest_skipped':
      return `已略過休息，開始第 ${notice.nextRep} 遍。`;
    case 'rest_started': {
      const secLabel = Number((notice.restMs / 1000).toFixed(1));
      return notice.pendingRate !== null
        ? `第 ${notice.reps} 遍完成，休息 ${secLabel} 秒後升速至 ${notice.pendingRate}× 進入第 ${notice.reps + 1} 遍。`
        : `第 ${notice.reps} 遍完成，休息 ${secLabel} 秒後進入第 ${notice.reps + 1} 遍。`;
    }
    case 'loop_stopped_target': {
      const leadNote = notice.leadInMs > 0 ? `（含 ${(notice.leadInMs / 1000).toFixed(1)}s 前導）` : '';
      return `已完成目標 ${notice.reps} 遍，已自動暫停並回到起點${leadNote}。`;
    }
    case 'loop_ramped':
      return `第 ${notice.reps} 遍完成，自動升速至 ${notice.nextRate}×。`;
    default:
      return '';
  }
}

/**
 * 執行 PracticeSessionFSM 轉移所回傳的副作用清單。
 * 狀態機內部零 DOM／零計時器相依，所有實際 I/O 均在此處依序落地。
 * @param {Array<any>} effects
 * @returns {{ skipSync: boolean, seekedTargetMs: number | null }}
 */
function runPracticeEffects(effects) {
  let skipSync = false;
  let seekedTargetMs = null;
  for (const effect of effects) {
    switch (effect.type) {
      case 'CANCEL_REST_TIMER':
        clearRestTimerHandle();
        break;
      case 'SCHEDULE_REST_TIMER':
        clearRestTimerHandle();
        restTimerId = window.setTimeout(() => {
          restTimerId = 0;
          finishPracticeRest();
        }, effect.restMs);
        break;
      case 'PAUSE_PLAYER':
        pauseActivePlayer();
        break;
      case 'PLAY_PLAYER':
        resumeActivePlayer();
        break;
      case 'APPLY_SPEED':
        applySpeed(effect.rate, effect.announce);
        break;
      case 'SEEK_INTERNAL':
        seekedTargetMs = effect.targetMs;
        seekToMs(effect.targetMs, { internal: true });
        break;
      case 'SYNC_CLOCK_POLICY':
        skipSync = effect.skipSync;
        break;
      case 'NOTICE': {
        const msg = formatPracticeNotice(effect.notice);
        if (msg) say(msg);
        break;
      }
      default:
        break;
    }
  }
  return { skipSync, seekedTargetMs };
}

/**
 * @param {any} event
 * @param {{ render?: boolean }} [options]
 */
function dispatchPractice(event, { render = true } = {}) {
  const { effects } = practiceFsm.dispatch(event);
  const outcome = runPracticeEffects(effects);
  if (
    render &&
    effects.some((e) => (
      e.type === 'CANCEL_REST_TIMER' ||
      e.type === 'SCHEDULE_REST_TIMER' ||
      e.type === 'SEEK_INTERNAL' ||
      e.type === 'PAUSE_PLAYER'
    ))
  ) {
    renderPracticeUi();
  }
  return outcome;
}

/**
 * 將 doc.loop 同步進 PracticeSessionFSM，確保合法順序與 loopEnabled 開關單一來源一致。
 * @param {{ cancelRest?: boolean, resetReps?: boolean, enabled?: boolean }} [options]
 */
function syncPracticeLoopFromDoc({ cancelRest = true, resetReps = false, enabled } = {}) {
  const rawLoop = state.doc?.loop || { aMs: null, bMs: null };
  const outcome = dispatchPractice({
    type: 'SET_LOOP',
    loop: rawLoop,
    enabled,
    cancelRest,
    resetReps,
  });
  state.loopEnabled = practiceFsm.getState().loopEnabled;
  return outcome;
}

/**
 * @param {'manual'|'seek'|'drift'|'silent'} [reason]
 * @param {{ clearSeekGuard?: boolean }} [options]
 */
function cancelPracticeRest(reason = 'silent', { clearSeekGuard = false } = {}) {
  dispatchPractice({ type: 'CANCEL_REST', reason, clearSeekGuard });
}

function finishPracticeRest({ skipped = false } = {}) {
  dispatchPractice({
    type: 'REST_TIMEOUT',
    nowPerf: performance.now(),
    mode: state.mode,
    reportedMs: state.mode === 'youtube' && state.ytReady ? getYouTubeCurrentTimeMs() : undefined,
    playbackRate: state.playbackRate,
    skipped,
  });
}

function skipRestNow() {
  finishPracticeRest({ skipped: true });
}

function renderPracticeSummaryMeta() {
  const cfg = state.practiceConfig;
  const parts = [];
  if (cfg.leadInMode === 'beats-2') parts.push('退 2 拍');
  else if (cfg.leadInMode === 'beats-4') parts.push('退 4 拍');
  else if (cfg.leadInMode !== '0') parts.push(`前導 ${Number(cfg.leadInMode) / 1000}s`);
  if (cfg.restSec > 0) parts.push(`休 ${cfg.restSec}s`);
  if (cfg.stopAfterReps > 0) parts.push(`目標 ${cfg.stopAfterReps} 遍`);
  if (cfg.rampEnabled) parts.push(`每 ${cfg.rampEveryReps} 遍升至 ${cfg.rampMaxRate}×`);
  const nextText = parts.length > 0 ? parts.join(' · ') : '預設關閉';
  if (els.practiceAutoSummaryMeta.textContent !== nextText) {
    els.practiceAutoSummaryMeta.textContent = nextText;
  }
}

function renderPracticeUi(perfNow = performance.now()) {
  const resting = practiceFsm.isResting();
  const restingRemainingMs = practiceFsm.getRemainingRestMs(perfNow);
  const badgeText = formatPracticeBadge({
    completedReps: practiceFsm.getCompletedReps(),
    stopAfterReps: state.practiceConfig.stopAfterReps,
    restingRemainingMs,
    loopEnabled: state.loopEnabled,
  });
  if (els.practiceRepBadge.textContent !== badgeText) {
    els.practiceRepBadge.textContent = badgeText;
  }
  els.practiceRepBadge.hidden = !badgeText;
  els.practiceRepBadge.classList.toggle('is-resting', resting);
  els.skipRestBtn.hidden = !resting;
  renderPracticeSummaryMeta();
}

function togglePlayPause() {
  cueEngine.unlock();
  if (state.mode === 'local') {
    if (els.localPlayer.paused) {
      dispatchPractice({
        type: 'MANUAL_PLAY_PRESS',
        nowPerf: performance.now(),
        mode: 'local',
        playbackRate: state.playbackRate,
      });
    } else {
      dispatchPractice({ type: 'MANUAL_PAUSE_PRESS', nowPerf: performance.now() });
    }
    return;
  }
  if (!state.ytReady || !state.ytPlayer) {
    cancelPracticeRest('manual');
    say('YouTube 播放器仍在載入中，或此影片無法嵌入；也可先改用本機音檔。');
    return;
  }
  const ytState = state.ytPlayer.getPlayerState?.();
  if (ytState === 1) {
    dispatchPractice({ type: 'MANUAL_PAUSE_PRESS', nowPerf: performance.now() });
  } else {
    dispatchPractice({
      type: 'MANUAL_PLAY_PRESS',
      nowPerf: performance.now(),
      mode: 'youtube',
      reportedMs: getYouTubeCurrentTimeMs(),
      playbackRate: state.playbackRate,
    });
  }
}

async function persistCurrentDoc() {
  if (!state.videoKey || !state.doc) return;
  els.saveBadge.textContent = '儲存中…';
  const ok = await saveDocument(state.videoKey, state.doc);
  els.saveBadge.textContent = ok ? '本機已儲存' : '無法持久儲存（僅本次）';
}

/* ---------------- YouTube IFrame API 載入 ---------------- */

function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve();
  if (state.ytApiPromise) return state.ytApiPromise;
  state.ytApiPromise = new Promise((resolve, reject) => {
    const existing = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof existing === 'function') existing();
      resolve();
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => {
      state.ytApiPromise = null;
      reject(new Error('無法連線載入 YouTube IFrame API，請檢查網路或改用本機音檔。'));
    };
    document.head.appendChild(script);
  });
  return state.ytApiPromise;
}

function showPlayerError(code, customMsg = '') {
  const vid = state.doc?.vid || '';
  els.errorTitle.textContent = '這支 YouTube 影片目前無法在嵌入框播放';
  els.errorDetail.textContent = customMsg || YT_ERRORS[code] || `YouTube 播放器回報錯誤（Error ${code}）。`;
  if (vid && /^[A-Za-z0-9_-]{11}$/.test(vid)) {
    els.errorYtLink.href = `https://www.youtube.com/watch?v=${vid}`;
    els.errorYtLink.hidden = false;
  } else {
    els.errorYtLink.hidden = true;
  }
  els.errorBanner.hidden = false;
}

function hidePlayerError() {
  els.errorBanner.hidden = true;
}

function applyIframePrivacyAttrs(player) {
  const iframe = player?.getIframe?.();
  if (!iframe) return;
  iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  iframe.setAttribute('title', `YouTube 播放器：${state.doc?.title || state.doc?.vid || ''}`);
}

async function mountYouTubeVideo(vid, useStandardHost = false, loadGen = store.getState().songLoadGen) {
  if (!store.isCurrentSongLoad(loadGen)) return;
  cancelPracticeRest('silent', { clearSeekGuard: true });
  state.mode = 'youtube';
  state.availableRates = [...DEFAULT_YOUTUBE_RATES];
  const initialSpeed = resolveAppliedSpeed(state.requestedRate, 'youtube', state.availableRates);
  store.setSpeed(initialSpeed.requestedRate, initialSpeed.appliedRate, {
    reason: 'mount-yt',
    syncClock: false,
    render: false,
  });
  state.ytReady = false;
  state.isPlaying = false;
  smoothClock.reset(0);
  els.localPlayer.pause();
  els.localPlayer.hidden = true;
  els.ytMount.hidden = false;
  els.engineBadge.textContent = 'YouTube 嵌入';
  els.engineBadge.className = 'badge badge-yt';
  hidePlayerError();
  renderSpeedButtons();

  if (!useStandardHost) {
    state.ytHost = 'https://www.youtube-nocookie.com';
    state.ytRetriedStandardHost = false;
  } else {
    state.ytHost = 'https://www.youtube.com';
  }

  try {
    await loadYouTubeApi();
  } catch (err) {
    if (!store.isCurrentSongLoad(loadGen)) return;
    showPlayerError(0, err instanceof Error ? err.message : String(err));
    renderSpeedButtons();
    return;
  }

  // 等待 YouTube API 期間若已切歌或改用本機音檔，放棄掛載過期影片
  if (!store.isCurrentSongLoad(loadGen) || state.mode !== 'youtube') {
    return;
  }

  // 統一以 state 追蹤當前掛載的影片與世代號，避免重用 YT.Player 時事件閉包殘留第 1 首歌的 vid/loadGen
  state.activeYtVid = vid;
  state.activeYtLoadGen = loadGen;

  // 若切換 host 或重新建立，先清掉舊播放器再掛新 DOM
  if (state.ytPlayer) {
    try {
      if (!useStandardHost && typeof state.ytPlayer.loadVideoById === 'function' && state.ytPlayer.getIframe?.()?.isConnected) {
        state.ytPlayer.cueVideoById(vid);
        state.ytReady = true;
        applyIframePrivacyAttrs(state.ytPlayer);
        updateAvailableYtRates();
        return;
      }
      state.ytPlayer.destroy();
    } catch {
      /* 忽略舊 iframe 銷毀失敗 */
    }
    state.ytPlayer = null;
  }

  const slot = document.createElement('div');
  slot.id = 'yt-player-inner';
  els.ytMount.replaceChildren(slot);

  const isActiveYtEvent = (ev) => (
    (!ev || !ev.target || ev.target === state.ytPlayer) &&
    state.mode === 'youtube' &&
    store.isCurrentSongLoad(state.activeYtLoadGen)
  );

  state.ytPlayer = new window.YT.Player(slot, {
    host: state.ytHost,
    videoId: vid,
    width: '100%',
    height: '100%',
    playerVars: {
      playsinline: 1,
      rel: 0,
      modestbranding: 1,
      origin: window.location.origin,
    },
    events: {
      onReady: (ev) => {
        if (!isActiveYtEvent(ev)) return;
        state.ytReady = true;
        applyIframePrivacyAttrs(ev.target);
        updateAvailableYtRates();
        maybeRefreshTimelineForDuration();
        renderLoopReadout();
        syncPlayButtonText();
      },
      onStateChange: (ev) => {
        if (!isActiveYtEvent(ev)) return;
        // YT.PlayerState: 1=PLAYING, 2=PAUSED, 3=BUFFERING, 0=ENDED
        const nowPerf = performance.now();
        const tMs = getYouTubeCurrentTimeMs(ev.target);
        if (ev.data === 1) {
          const { skipSync } = dispatchPractice({
            type: 'PLAY_START',
            nowPerf,
            mode: 'youtube',
            reportedMs: tMs,
            playbackRate: state.playbackRate,
          });
          state.isPlaying = true;
          if (skipSync) {
            // 剛內部 seek 回起點或仍在 settling_seek 緩衝守衛中，避免舊 B 點覆蓋平滑時鐘
            smoothClock.setPlaying(true, nowPerf, state.playbackRate);
          } else {
            const safeMs = Number.isFinite(tMs) ? tMs : 0;
            smoothClock.sync(safeMs, nowPerf, state.playbackRate);
            smoothClock.setPlaying(true, nowPerf, state.playbackRate);
          }
          stopPatternPreview();
        } else {
          state.isPlaying = false;
          const { skipSync } = dispatchPractice({
            type: 'PLAYER_PAUSE',
            nowPerf,
            reportedMs: tMs,
          });
          smoothClock.setPlaying(false, nowPerf, state.playbackRate);
          if (!skipSync && Number.isFinite(tMs)) {
            smoothClock.reset(tMs);
          }
        }
        maybeRefreshTimelineForDuration();
        syncPlayButtonText();
      },
      onPlaybackRateChange: (ev) => {
        if (!isActiveYtEvent(ev)) return;
        const reported = Number(ev.data);
        const nextRate = Number.isFinite(reported) && reported > 0 ? reported : 1;
        // 若使用者直接從 YouTube 齒輪改速，同步更新 requestedRate 以免殘留舊的貼齊提示
        let nextRequested = state.requestedRate;
        if (Math.abs(state.requestedRate - nextRate) >= 0.01) {
          const currentResolution = resolveAppliedSpeed(state.requestedRate, 'youtube', state.availableRates);
          if (Math.abs(currentResolution.appliedRate - nextRate) >= 0.01) {
            nextRequested = nextRate;
          }
        }
        store.setSpeed(nextRequested, nextRate, { reason: 'yt-ratechange' });
      },
      onError: (ev) => {
        if (!isActiveYtEvent(ev)) return;
        const code = Number(ev.data);
        // nocookie 網域若在特定瀏覽器環境引發 Error 153，自動改用 youtube.com 重試一次
        if (code === 153 && !state.ytRetriedStandardHost) {
          state.ytRetriedStandardHost = true;
          say('nocookie 嵌入觸發 Error 153，自動改試標準 YouTube 嵌入…');
          void mountYouTubeVideo(state.activeYtVid, true, state.activeYtLoadGen);
          return;
        }
        dispatchPractice({ type: 'PLAYER_ERROR' });
        state.isPlaying = false;
        smoothClock.setPlaying(false, performance.now(), state.playbackRate);
        syncPlayButtonText();
        showPlayerError(code);
        say(`YouTube 播放失敗（Error ${code}），可直接點「選本機音檔繼續套用」。`);
      },
    },
  });
}

/**
 * 啟用本機媒體變速不變調（含 WebKit／Gecko 廠商屬性檢查）。
 * 必須在設定 playbackRate 之前套用，確保慢放練習 Salsa 時維持原音高。
 * @param {HTMLMediaElement} mediaEl
 */
function enablePreservesPitch(mediaEl) {
  if ('preservesPitch' in mediaEl) {
    mediaEl.preservesPitch = true;
  }
  const vendorMedia = /** @type {any} */ (mediaEl);
  if ('webkitPreservesPitch' in vendorMedia) {
    vendorMedia.webkitPreservesPitch = true;
  }
  if ('mozPreservesPitch' in vendorMedia) {
    vendorMedia.mozPreservesPitch = true;
  }
}

function updateAvailableYtRates() {
  if (state.mode !== 'youtube' || !state.ytPlayer) {
    renderSpeedButtons();
    return;
  }
  if (state.ytPlayer.getAvailablePlaybackRates) {
    const rates = state.ytPlayer.getAvailablePlaybackRates();
    if (Array.isArray(rates) && rates.length > 0) {
      const valid = rates.filter((r) => typeof r === 'number' && Number.isFinite(r) && r > 0);
      if (valid.length > 0) {
        state.availableRates = valid;
      }
    }
  }
  // 使用者可能在 YouTube 尚未 ready 前就已先選好速度（例如 0.85×），
  // 若直接用 getPlaybackRate() 的預設 1× 覆寫 state.playbackRate，會造成實際播放速度、
  // <output>、滑桿與 #speed-note 彼此不一致；就緒後須依 state.requestedRate 重新貼齊並套用。
  if (state.ytReady && state.ytPlayer.setPlaybackRate) {
    applySpeed(state.requestedRate, false);
    return;
  }
  const current = state.ytPlayer.getPlaybackRate?.();
  if (typeof current === 'number' && Number.isFinite(current) && current > 0) {
    store.setSpeed(state.requestedRate, current, {
      reason: 'yt-rates-update',
      syncClock: false,
      render: true,
    });
    return;
  }
  renderSpeedButtons();
}

function mountLocalMedia(file) {
  // 掛載本機音檔時同步作廢進行中的切歌與社群曲譜抓取，避免晚到的回應把模式翻回 YouTube
  store.beginSongLoad();
  state.catalogAbortController?.abort();
  state.catalogAbortController = null;
  hideCatalogBanner();
  cancelPracticeRest('silent', { clearSeekGuard: true });
  if (state.ytPlayer?.pauseVideo) {
    try { state.ytPlayer.pauseVideo(); } catch { /* 略過 */ }
  }
  if (state.localObjectUrl) {
    URL.revokeObjectURL(state.localObjectUrl);
  }
  state.localObjectUrl = URL.createObjectURL(file);
  state.mode = 'local';
  state.isPlaying = false;
  hidePlayerError();
  els.ytMount.hidden = true;
  els.localPlayer.hidden = false;
  els.localPlayer.src = state.localObjectUrl;
  enablePreservesPitch(els.localPlayer);
  state.availableRates = [...QUICK_SPEED_PRESETS];
  els.engineBadge.textContent = '本機音檔模式';
  els.engineBadge.className = 'badge badge-local';
  els.songSubtitle.textContent = `已掛載本機檔：${file.name}（保留目前共筆、支援 0.25×–2.00× 微調與無縫 A-B 循環）`;
  state.lastKnownPlayerDurationMs = 0;
  applySpeed(state.requestedRate, false);
  renderTimelineBar();
  renderPracticeUi();
  say(`已切換至本機音檔「${file.name}」，可自由使用 0.25×–2.00×（每 0.05× 微調，保留原音高）與無縫 A-B 循環。`);
}

/* ---------------- 社群 CC0 節拍底圖提示 ---------------- */

function hideCatalogBanner() {
  state.catalogSuggestion = null;
  els.catalogBanner.hidden = true;
  els.catalogBannerText.textContent = '';
}

function showCatalogBanner(doc) {
  state.catalogSuggestion = doc;
  els.catalogBannerText.textContent = `找到社群 CC0 節拍底圖（${doc.anchors.length} 個錨點），要載入嗎？`;
  els.catalogBanner.hidden = false;
}

async function probeCommunityCatalog(vid, controller, loadGen = store.getState().songLoadGen) {
  const catalogDoc = await fetchCommunityBeatMap(vid, { signal: controller.signal });
  // 同時比對單調遞增 songLoadGen、active controller 與 vid，確保舊 fetch 即使忽略 AbortSignal 也無法污染新歌曲
  if (
    !store.isCurrentSongLoad(loadGen) ||
    controller.signal.aborted ||
    state.catalogAbortController !== controller ||
    state.doc?.vid !== vid ||
    !catalogDoc ||
    catalogDoc.vid !== vid ||
    state.dismissedCatalogVids.has(vid) ||
    els.shareDialog.open
  ) {
    return;
  }
  showCatalogBanner(catalogDoc);
}

/* ---------------- 歌曲載入與預載切換 ---------------- */

async function loadSongByVid(vid, opts = {}) {
  // 在 await loadDocument 之前先配發新 songLoadGen、重置狀態機與取消舊請求，防止計時器、IndexedDB 與 fetch 三種切歌競態
  const loadGen = store.beginSongLoad();
  dispatchPractice({ type: 'SWITCH_SONG' });
  state.catalogAbortController?.abort();
  const catalogController = new AbortController();
  state.catalogAbortController = catalogController;
  hideCatalogBanner();
  const preset = findPresetByVid(vid);
  const videoKey = `yt:${vid}`;
  const stored = await loadDocument(videoKey);
  if (!store.isCurrentSongLoad(loadGen) || state.catalogAbortController !== catalogController || catalogController.signal.aborted) {
    return;
  }

  let nextDoc;
  if (stored) {
    try {
      nextDoc = validateDocument(stored);
    } catch {
      nextDoc = preset ? structuredClone(preset.doc) : createBlankDocument(vid, opts.title);
    }
  } else if (preset) {
    nextDoc = structuredClone(preset.doc);
  } else {
    nextDoc = createBlankDocument(vid, opts.title);
  }

  if (!store.commitSongLoad(loadGen, videoKey, nextDoc, { reason: 'load-song' })) {
    return;
  }
  state.layerFilter = 'all';
  state.editingNote = null;
  state.lastInstantStamp = null;
  state.pulsingNoteId = null;
  if (state.pulseTimerId) {
    // 切換曲目時取消尚未結束的脈動計時器，避免延遲清除到新曲目的高亮狀態
    clearTimeout(state.pulseTimerId);
    state.pulseTimerId = 0;
  }
  state.lastCueKey = '';
  state.lastPaintedStep = -2;
  state.lastPaintedPhraseBeats = 8;
  syncPracticeLoopFromDoc({ cancelRest: true, resetReps: true, enabled: false });
  state.lastKnownPlayerDurationMs = 0;
  state.lastPlayheadPct = -1;
  closeTimelinePopover();
  state.lastTrimPlayheadPct = '';
  state.lastTrimDurationMs = 0;
  state.lastFlagAPct = '';
  state.lastFlagBPct = '';
  state.lastRangeStyleKey = '';
  state.loopSections = loadLoopSections(videoKey);
  state.renamingSectionId = null;
  els.noteSubmitBtn.textContent = '加入筆記';

  els.songTitle.textContent = nextDoc.title;
  if (preset) {
    els.songSubtitle.textContent = `${preset.channel} · ${preset.durationLabel} · ${preset.embedNote}`;
  } else {
    els.songSubtitle.textContent = `YouTube ID：${vid} · 貼上網址後可自由打拍與共筆`;
  }

  renderPresetButtons();
  renderAllUi();
  void mountYouTubeVideo(vid, false, loadGen);
  say(`已載入「${nextDoc.title}」。`);

  if (!opts.skipCatalogPrompt && !state.dismissedCatalogVids.has(vid) && !els.shareDialog.open) {
    void probeCommunityCatalog(vid, catalogController, loadGen);
  }
}

/* ---------------- 渲染函數（全部使用 textContent，杜絕 XSS） ---------------- */

function renderPresetButtons() {
  const nodes = PRESET_SONGS.map((song) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset-btn';
    btn.setAttribute('aria-pressed', String(state.doc?.vid === song.vid));
    const dot = document.createElement('span');
    dot.className = `preset-dot ${song.embedCheck === 'ok' ? 'preset-dot-ok' : 'preset-dot-warn'}`;
    dot.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.textContent = song.title.length > 26 ? `${song.title.slice(0, 26)}…` : song.title;
    btn.append(dot, text);
    btn.title = `${song.title}（${song.durationLabel}）— ${song.embedNote}`;
    btn.addEventListener('click', () => {
      void loadSongByVid(song.vid);
    });
    return btn;
  });
  els.presetList.replaceChildren(...nodes);
}

/**
 * 集中套用播放速度至目前引擎（local 或 youtube），並同步平滑時鐘與介面讀數。
 * @param {number} requestedRate
 * @param {boolean} [announce]
 */
function applySpeed(requestedRate, announce = false) {
  const resolved = resolveAppliedSpeed(requestedRate, state.mode, state.availableRates);

  if (state.mode === 'local') {
    enablePreservesPitch(els.localPlayer);
    els.localPlayer.playbackRate = resolved.appliedRate;
  } else if (state.ytReady && state.ytPlayer?.setPlaybackRate) {
    const ytCurrent = state.ytPlayer.getPlaybackRate?.();
    if (typeof ytCurrent !== 'number' || Math.abs(ytCurrent - resolved.appliedRate) >= 0.001) {
      state.ytPlayer.setPlaybackRate(resolved.appliedRate);
    }
  }

  store.setSpeed(resolved.requestedRate, resolved.appliedRate, {
    reason: 'apply-speed',
    snapped: resolved.snapped,
    announce,
    syncClock: true,
    render: true,
  });

  if (announce) {
    if (resolved.snapped) {
      say(`已貼齊 YouTube 固定檔位 ${formatSpeedLabel(resolved.appliedRate)}（請求 ${formatSpeedLabel(resolved.requestedRate)}）；需要精準微調可改選本機音檔。`);
    } else {
      say(`播放速度已設為 ${formatSpeedLabel(resolved.appliedRate)}。`);
    }
  }
}

function renderSpeedButtons(resolvedOverride = null) {
  const resolved = resolvedOverride || resolveAppliedSpeed(state.requestedRate, state.mode, state.availableRates);
  const applied = resolvedOverride ? resolved.appliedRate : state.playbackRate;
  const isLocal = state.mode === 'local';

  // 滑桿保留使用者請求值，避免 YouTube 離散貼齊時用鍵盤方向鍵操作被拉回卡死；
  // 實際播放速度由 <output>、aria-valuetext、preset aria-pressed 與 #speed-note 誠實回報
  const sliderVal = resolved.requestedRate;
  els.speedSlider.min = String(SPEED_MIN);
  els.speedSlider.max = String(SPEED_MAX);
  els.speedSlider.step = String(SPEED_STEP);
  els.speedSlider.value = String(sliderVal);
  // 同步給尚未支援 CSS attr() type(<number>) 的瀏覽器（如 Safari）計算軌道填滿比例
  els.speedSlider.style.setProperty('--attr-min', String(SPEED_MIN));
  els.speedSlider.style.setProperty('--attr-max', String(SPEED_MAX));
  els.speedSlider.style.setProperty('--control-value', String(sliderVal));

  const appliedLabel = formatSpeedLabel(applied);
  const valueText = resolved.snapped
    ? `實際 ${applied.toFixed(2)} 倍速（已將 ${resolved.requestedRate.toFixed(2)} 倍速貼齊 YouTube 固定檔位）`
    : `${applied.toFixed(2)} 倍速`;
  els.speedSlider.setAttribute('aria-valuetext', valueText);
  els.speedValueOut.textContent = appliedLabel;

  els.speedDownBtn.textContent = isLocal ? '-0.05×' : '− 降檔';
  els.speedDownBtn.title = isLocal ? '降低播放速度 0.05×（Shift+,）' : '切到較慢的 YouTube 固定檔位（Shift+,）';
  els.speedDownBtn.setAttribute('aria-label', isLocal ? '降低播放速度 0.05 倍' : '降低至較慢的 YouTube 速度檔位');

  els.speedUpBtn.textContent = isLocal ? '+0.05×' : '+ 升檔';
  els.speedUpBtn.title = isLocal ? '提高播放速度 0.05×（Shift+.）' : '切到較快的 YouTube 固定檔位（Shift+.）';
  els.speedUpBtn.setAttribute('aria-label', isLocal ? '提高播放速度 0.05 倍' : '提高至較快的 YouTube 速度檔位');

  const nodes = QUICK_SPEED_PRESETS.map((r) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'speed-btn';
    const isApplied = Math.abs(applied - r) < 0.01;
    const isRequestedSnap = !isLocal && resolved.snapped && Math.abs(resolved.requestedRate - r) < 0.01;
    if (isRequestedSnap) {
      btn.classList.add('is-snapped');
      btn.title = `YouTube 會貼齊至 ${appliedLabel}`;
    }
    btn.textContent = formatSpeedLabel(r);
    btn.setAttribute('aria-pressed', String(isApplied));
    btn.addEventListener('click', () => {
      const cancelledRamp = practiceFsm.getPendingRate() !== null;
      if (cancelledRamp) {
        dispatchPractice({ type: 'RATE_OVERRIDE' }, { render: false });
      }
      applySpeed(r, !cancelledRamp);
      if (cancelledRamp) {
        say(`已手動切換為 ${formatSpeedLabel(r)}，本遍不再自動升速。`);
      }
    });
    return btn;
  });
  els.speedButtons.replaceChildren(...nodes);
  els.speedNote.textContent = resolved.note;
}

function renderBeatGrid(activeStep = -1, claveDir = '3-2') {
  const map = getAccentMap(state.filter, state.doc?.claveType || 'son', claveDir);
  const cells = map.map((cell) => {
    const div = document.createElement('div');
    const classes = ['beat-cell'];
    if (cell.isHalfBeat) classes.push('is-half');
    if (cell.active && cell.primary) classes.push(`primary-${cell.primary}`);
    else classes.push('is-dim');
    if (cell.step === activeStep) classes.push('is-current');
    div.className = classes.join(' ');

    const label = document.createElement('span');
    label.className = 'beat-cell-label';
    label.textContent = cell.label;

    const sym = document.createElement('span');
    sym.className = 'beat-cell-symbol';
    sym.textContent = cell.symbol;

    const dots = document.createElement('span');
    dots.className = 'beat-cell-dots';
    for (const t of cell.tags) {
      const dot = document.createElement('span');
      dot.className = `tag-dot tag-dot-${t}`;
      dots.appendChild(dot);
    }

    div.append(label, sym, dots);
    return div;
  });
  els.beatGrid.replaceChildren(...cells);
}

function renderFootworkRow(activeStep = -1, phraseBeats = 8) {
  const fw = getFootworkMap(state.profile.footworkMode, phraseBeats);
  if (fw.mode === 'off' || fw.beats.length === 0) {
    els.footworkRow.replaceChildren();
    return;
  }

  // 半拍網格 0..15 對應整拍 1..8（0,1 -> 第 1 拍；2,3 -> 第 2 拍）
  const activeBeat = activeStep >= 0 ? Math.floor(activeStep / 2) + 1 : -1;
  const cells = fw.beats.map((b) => {
    const div = document.createElement('div');
    const classes = ['footwork-cell'];
    if (b.inactive) {
      classes.push('is-bridge-off');
    } else if (b.action === 'pause') {
      classes.push('is-pause');
    } else {
      classes.push('is-step');
    }
    if (b.isBreak && !b.inactive) classes.push('is-break');
    if (!b.inactive && b.beat === activeBeat) classes.push('is-current');
    div.className = classes.join(' ');
    div.setAttribute('role', 'listitem');
    if (b.inactive) div.setAttribute('aria-disabled', 'true');

    const labelParts = [`第 ${b.beat} 拍`];
    if (b.inactive) {
      labelParts.push('4 拍過門停用');
    } else {
      labelParts.push(b.stepLabel);
      if (b.isBreak) labelParts.push('Break 轉向');
      if (b.percussionLabel) labelParts.push(`對齊 ${b.percussionLabel}`);
    }
    const ariaSummary = labelParts.join('：');
    div.setAttribute('aria-label', ariaSummary);
    div.title = ariaSummary;

    const beatNum = document.createElement('span');
    beatNum.className = 'footwork-beat';
    beatNum.textContent = String(b.beat);

    const action = document.createElement('span');
    action.className = 'footwork-action';
    action.textContent = b.stepLabel;

    div.append(beatNum, action);

    if (b.percussionCue) {
      const cue = document.createElement('span');
      cue.className = `footwork-cue footwork-cue-${b.percussionCue}`;
      cue.textContent = b.percussionCue === 'slap' ? 'Slap' : 'Open';
      div.appendChild(cue);
    }

    return div;
  });

  els.footworkRow.replaceChildren(...cells);
}

function renderFootworkMeta() {
  const mode = FOOTWORK_MODES.includes(state.profile.footworkMode) ? state.profile.footworkMode : 'off';
  for (const btn of document.querySelectorAll('.footwork-btn')) {
    const m = btn.getAttribute('data-footwork');
    btn.setAttribute('aria-pressed', String(m === mode));
  }
  els.footworkGuide.hidden = mode === 'off';
  els.footworkLegendText.textContent = getFootworkLegend(mode);
}

function renderVisualizerMeta() {
  for (const btn of document.querySelectorAll('.filter-btn')) {
    const f = btn.getAttribute('data-filter');
    btn.setAttribute('aria-pressed', String(f === state.filter));
  }
  els.beatLegendText.textContent = FILTER_LEGENDS[state.filter] || FILTER_LEGENDS.conga;
  els.blindToggleBtn.setAttribute('aria-pressed', String(state.blindEnabled));
  els.blindVeil.hidden = !state.blindEnabled;
  els.blindVeil.classList.toggle('is-peeking', state.peeking);
  renderFootworkMeta();
}

function updateLoopPlayhead(timeMs, durationMs) {
  const pct = `${(msToTrackRatio(timeMs, durationMs) * 100).toFixed(2)}%`;
  if (pct !== state.lastTrimPlayheadPct) {
    state.lastTrimPlayheadPct = pct;
    els.loopTrimPlayhead.style.left = pct;
  }
}

function renderLoopReadout() {
  const loop = state.doc?.loop || { aMs: null, bMs: null };
  const aTxt = loop.aMs !== null ? formatTimeMs(loop.aMs) : '—';
  const bTxt = loop.bMs !== null ? formatTimeMs(loop.bMs) : '—';
  els.loopReadout.textContent = loop.aMs !== null || loop.bMs !== null ? `${aTxt} → ${bTxt}` : '未設區間';
  els.toggleLoopBtn.setAttribute('aria-pressed', String(state.loopEnabled));
  els.toggleLoopBtn.textContent = state.loopEnabled ? '循環開' : '循環關';

  const durationMs = getTrackDurationMs();
  state.lastTrimDurationMs = durationMs;

  // 使用者正在輸入時間碼時絕不覆寫欄位，避免打斷輸入或游標跳回結尾；
  // 程式同步欄位時一併清除 dirty，避免聚焦後未修改直接失焦就把截斷顯示（如 64255ms → 1:04.25）寫回覆蓋原值
  if (document.activeElement !== els.loopAInput) {
    const nextAVal = loop.aMs !== null ? formatTimeCentis(loop.aMs) : '';
    if (els.loopAInput.value !== nextAVal) els.loopAInput.value = nextAVal;
    els.loopAInput.dataset.dirty = '';
  }
  if (document.activeElement !== els.loopBInput) {
    const nextBVal = loop.bMs !== null ? formatTimeCentis(loop.bMs) : '';
    if (els.loopBInput.value !== nextBVal) els.loopBInput.value = nextBVal;
    els.loopBInput.dataset.dirty = '';
  }

  const aUnset = loop.aMs === null;
  const bUnset = loop.bMs === null;
  els.loopFlagA.classList.toggle('is-unset', aUnset);
  els.loopFlagB.classList.toggle('is-unset', bUnset);

  const aRatio = aUnset ? 0 : msToTrackRatio(loop.aMs, durationMs);
  const bRatio = bUnset ? 1 : msToTrackRatio(loop.bMs, durationMs);
  const aPct = `${(aRatio * 100).toFixed(3)}%`;
  const bPct = `${(bRatio * 100).toFixed(3)}%`;
  if (aPct !== state.lastFlagAPct) {
    state.lastFlagAPct = aPct;
    els.loopFlagA.style.left = aPct;
  }
  if (bPct !== state.lastFlagBPct) {
    state.lastFlagBPct = bPct;
    els.loopFlagB.style.left = bPct;
  }

  const maxStr = String(durationMs);
  els.loopFlagA.setAttribute('aria-valuemax', maxStr);
  els.loopFlagA.setAttribute('aria-valuenow', String(aUnset ? 0 : loop.aMs));
  els.loopFlagA.setAttribute('aria-valuetext', aUnset ? '未設定' : formatTimeCentis(loop.aMs));
  els.loopFlagB.setAttribute('aria-valuemax', maxStr);
  els.loopFlagB.setAttribute('aria-valuenow', String(bUnset ? durationMs : loop.bMs));
  els.loopFlagB.setAttribute('aria-valuetext', bUnset ? '未設定' : formatTimeCentis(loop.bMs));

  const hasValidRange = !aUnset && !bUnset && loop.bMs > loop.aMs;
  if (hasValidRange) {
    const leftPct = (aRatio * 100).toFixed(3);
    const widthPct = (Math.max(0, bRatio - aRatio) * 100).toFixed(3);
    const rangeKey = `${leftPct}:${widthPct}`;
    if (rangeKey !== state.lastRangeStyleKey) {
      state.lastRangeStyleKey = rangeKey;
      els.loopTrimRange.style.left = `${leftPct}%`;
      els.loopTrimRange.style.width = `${widthPct}%`;
    }
    els.loopTrimRange.hidden = false;
    els.loopTrimRange.classList.toggle('is-loop-active', state.loopEnabled);
  } else {
    els.loopTrimRange.hidden = true;
    state.lastRangeStyleKey = '';
  }

  updateLoopPlayhead(getCurrentTimeMs(), durationMs);
}

/**
 * 精細微調循環起點 A 或終點 B，並寫回本機儲存。
 * @param {'a'|'b'} which
 * @param {number} deltaMs
 */
function applyLoopNudge(which, deltaMs) {
  if (!state.doc) return;
  const durationMs = getTrackDurationMs();
  const next = nudgeLoopPoint(state.doc.loop, which, deltaMs, durationMs);
  const field = which === 'a' ? 'aMs' : 'bMs';
  const label = which === 'a' ? 'A' : 'B';
  if (next.aMs === state.doc.loop.aMs && next.bMs === state.doc.loop.bMs) {
    say(`已達循環 ${label} 點邊界（A/B 最小間距 ${MIN_LOOP_GAP_MS} ms）。`);
    return;
  }
  if (!store.setLoop(next, {
    reason: 'nudge',
    cancelRest: true,
    clearActiveSection: true,
    renderSections: true,
    persist: true,
  })) {
    return;
  }
  say(`已微調循環 ${label} 點至 ${formatTimeCentis(next[field])}。`);
}

/**
 * 將循環起點 A 或終點 B 吸附至最近且不破壞順序的第 1 拍錨點。
 * @param {'a'|'b'} which
 */
function snapLoopPointToAnchor(which) {
  if (!state.doc) return;
  const anchors = normalizeAnchors(state.doc.anchors || []);
  if (anchors.length === 0) {
    say('目前沒有第 1 拍錨點，請先展開「老師打拍工作區」點幾個第 1 拍。');
    return;
  }
  const field = which === 'a' ? 'aMs' : 'bMs';
  const otherField = which === 'a' ? 'bMs' : 'aMs';
  const label = which === 'a' ? 'A' : 'B';
  const durationMs = getTrackDurationMs();
  const baseMs = state.doc.loop[field] ?? getCurrentTimeMs();
  // 先將實際曲目長度上限傳給吸附運算，避免選出片尾外錨點後再被夾緊到非錨點位置
  const res = snapPointToNearestAnchor(
    baseMs,
    anchors,
    state.doc.loop[otherField],
    which,
    MIN_LOOP_GAP_MS,
    durationMs,
  );
  if (!res.snapped) {
    say(`找不到位於曲目長度內且可讓 ${label} 點保持合法順序與間距（>= ${MIN_LOOP_GAP_MS} ms）的第 1 拍錨點。`);
    return;
  }
  const clampedMs = Math.min(durationMs, res.ms);
  if (which === 'a' && state.doc.loop.bMs !== null && clampedMs > state.doc.loop.bMs - MIN_LOOP_GAP_MS) {
    say(`找不到可讓 A 點保持合法順序與間距（>= ${MIN_LOOP_GAP_MS} ms）的第 1 拍錨點。`);
    return;
  }
  if (which === 'b' && state.doc.loop.aMs !== null && clampedMs < state.doc.loop.aMs + MIN_LOOP_GAP_MS) {
    say(`找不到可讓 B 點保持合法順序與間距（>= ${MIN_LOOP_GAP_MS} ms）的第 1 拍錨點。`);
    return;
  }
  if (!store.setLoop({ ...state.doc.loop, [field]: clampedMs }, {
    reason: 'snap-anchor',
    cancelRest: true,
    clearActiveSection: true,
    renderSections: true,
    persist: true,
  })) {
    return;
  }
  say(`已將循環 ${label} 點吸附至第 #${res.anchorIndex + 1} 錨點（${formatTimeCentis(clampedMs)}）。`);
}

/**
 * 提交精細時間碼輸入框內容；驗證格式與 A/B 最小間距，不合法時以 polite 狀態列提示。
 * @param {'a'|'b'} which
 * @param {HTMLInputElement} inputEl
 * @param {{restoreOnInvalid?:boolean}} [opts]
 */
function commitLoopInput(which, inputEl, { restoreOnInvalid = false } = {}) {
  if (!state.doc) return;
  const field = which === 'a' ? 'aMs' : 'bMs';
  const label = which === 'a' ? 'A' : 'B';
  const raw = inputEl.value.trim();
  const currentMs = state.doc.loop[field];

  if (!raw) {
    inputEl.dataset.dirty = '';
    if (currentMs === null) return;
    store.setLoop({ ...state.doc.loop, [field]: null }, {
      reason: 'clear-bound',
      enabled: false,
      cancelRest: true,
      clearActiveSection: true,
      renderPractice: true,
      renderSections: true,
      persist: true,
    });
    say(`已清除循環${which === 'a' ? '起點 A' : '終點 B'}。`);
    return;
  }

  const parsed = parseTimecodeMs(raw);
  if (parsed === null) {
    say(`${label} 點時間碼格式無效，請輸入如 1:04.25、64.25 或 1:04。`);
    if (restoreOnInvalid) {
      inputEl.value = currentMs !== null ? formatTimeCentis(currentMs) : '';
      inputEl.dataset.dirty = '';
    }
    return;
  }

  const durationMs = getTrackDurationMs();
  const clampedMs = Math.min(durationMs, Math.max(0, parsed));
  if (which === 'a' && state.doc.loop.bMs !== null && clampedMs > state.doc.loop.bMs - MIN_LOOP_GAP_MS) {
    say(`A 點必須早於 B 點至少 ${MIN_LOOP_GAP_MS} ms。`);
    if (restoreOnInvalid) {
      inputEl.value = currentMs !== null ? formatTimeCentis(currentMs) : '';
      inputEl.dataset.dirty = '';
    }
    return;
  }
  if (which === 'b' && state.doc.loop.aMs !== null && clampedMs < state.doc.loop.aMs + MIN_LOOP_GAP_MS) {
    say(`B 點必須晚於 A 點至少 ${MIN_LOOP_GAP_MS} ms。`);
    if (restoreOnInvalid) {
      inputEl.value = currentMs !== null ? formatTimeCentis(currentMs) : '';
      inputEl.dataset.dirty = '';
    }
    return;
  }

  const formatted = formatTimeCentis(clampedMs);
  inputEl.value = formatted;
  inputEl.dataset.dirty = '';
  if (clampedMs === currentMs) {
    return;
  }

  if (!store.setLoop({ ...state.doc.loop, [field]: clampedMs }, {
    reason: 'input-commit',
    cancelRest: true,
    clearActiveSection: true,
    renderSections: true,
    persist: true,
  })) {
    return;
  }
  say(`已將循環${which === 'a' ? '起點 A' : '終點 B'} 設為 ${formatted}${clampedMs !== parsed ? '（已夾緊至曲目長度）' : ''}。`);
}

/* ---------------- 橫向 8 拍時間軸視覺帶 ---------------- */

function getPlayerDurationMs() {
  if (state.mode === 'local') {
    const dur = els.localPlayer.duration;
    return typeof dur === 'number' && Number.isFinite(dur) && dur > 0 ? Math.round(dur * 1000) : 0;
  }
  if (state.mode === 'youtube' && state.ytReady && typeof state.ytPlayer?.getDuration === 'function') {
    const dur = state.ytPlayer.getDuration();
    return typeof dur === 'number' && Number.isFinite(dur) && dur > 0 ? Math.round(dur * 1000) : 0;
  }
  return 0;
}

function getPresetDurationSec() {
  return findPresetByVid(state.doc?.vid)?.durationSec || 0;
}

function maybeRefreshTimelineForDuration() {
  const nextDur = getPlayerDurationMs();
  if (nextDur !== state.lastKnownPlayerDurationMs) {
    state.lastKnownPlayerDurationMs = nextDur;
    renderTimelineBar();
  }
}

function applyLoopRange(aMs, bMs, message) {
  const { leadInMs, seekTargetMs } = getLoopStartTargetMs(aMs);
  // 使用者主動套用新循環範圍時清除舊的休息後 seek 守衛，避免卡在舊 B 點忽略新範圍
  if (!store.setLoop({ aMs, bMs }, {
    reason: 'apply-range',
    enabled: true,
    cancelRest: true,
    clearSeekGuard: true,
    clearActiveSection: true,
    renderPractice: true,
    renderSections: true,
    persist: true,
  })) {
    return;
  }
  seekToMs(seekTargetMs, { internal: true });
  if (message) {
    const leadNote = leadInMs > 0 ? `（含 ${(leadInMs / 1000).toFixed(1)}s 前導）` : '';
    say(`${message}${leadNote}`);
  }
}

function invalidateClockDisplayCache() {
  // 重置為 null（而非 ''）才能保證像「清除越界提示為 ''」這類狀態變化在下一幀一定會重寫 DOM
  state.lastClockText = null;
  state.lastClaveBadge = null;
  state.lastBpmText = null;
  state.lastPhraseText = null;
  state.lastRangeHint = null;
  state.lastBigBeat = null;
  state.lastBigBeatClass = null;
  state.lastNoteEvalMs = null;
  // 試聽拍型會直接重繪 beatGrid 與 footworkRow，失效時同步歸位才能確保切回分頁後立即畫回真實媒體拍點與樂句拍數
  state.lastPaintedStep = -2;
  state.lastPaintedPhraseBeats = -1;
}

function getTimelineHitTargetPx() {
  return window.matchMedia?.('(pointer: coarse)').matches ? 44 : 24;
}

function getTimelineSpacingInfo() {
  const trackWidth = els.miniTimelineBar?.clientWidth || 0;
  const hitPx = getTimelineHitTargetPx();
  const minSpacingPct = trackWidth > 0
    ? Math.max(DEFAULT_CLUSTER_GAP_PCT, hitPx / trackWidth)
    : DEFAULT_CLUSTER_GAP_PCT;
  // 以夾緊後的 0.1% 精度搭配熱區尺寸分桶，避免 1px 抖動或軌道高度（data-lanes）變化引發多餘重繪與 ResizeObserver 迴圈
  const clampedForKey = Math.min(MAX_MARKER_SPACING_PCT, minSpacingPct);
  const key = `${hitPx}:${Math.round(clampedForKey * 1000)}`;
  return { minSpacingPct, key };
}

function matchesSelectedTimelineNote(layerId, noteId) {
  const sel = state.selectedTimelineNote;
  return Boolean(sel && sel.layerId === layerId && sel.noteId === noteId);
}

function findNoteInLayer(layerId, noteId) {
  const layer = (state.doc?.layers || []).find((l) => l.id === layerId);
  if (!layer) return null;
  const note = layer.notes.find((n) => n.id === noteId);
  return note ? { layer, note } : null;
}

function syncTimelinePlayhead(timeMs) {
  const pct = msToTimelinePct(timeMs, state.timelineDurationMs);
  // 暫停或極小變化時略過寫入，減少每幀無意義的樣式更新
  if (Math.abs(pct - state.lastPlayheadPct) < 0.0002) return;
  state.lastPlayheadPct = pct;
  // 直接寫入 transform 留在 GPU 合成層，避免自訂變數觸發子層連鎖樣式重算
  els.timelinePlayhead.style.transform = `translateX(${(pct * 100).toFixed(4)}%)`;
}

function laneTopPct(lane, laneCount) {
  if (laneCount <= 1) return 50;
  if (laneCount === 2) return lane === 0 ? 28 : 72;
  if (laneCount === 3) return lane === 0 ? 18 : lane === 1 ? 50 : 82;
  return ((lane + 0.5) / laneCount) * 100;
}

function syncTimelineMarkerSelectionUi() {
  for (const btn of els.timelineMarkers.querySelectorAll('.timeline-marker')) {
    const selected = matchesSelectedTimelineNote(
      btn.getAttribute('data-layer-id') || '',
      btn.getAttribute('data-note-id') || '',
    );
    btn.classList.toggle('is-selected', selected);
    btn.setAttribute('aria-pressed', String(selected));
  }
}

function renderTimelineNoteRange(marker) {
  if (!marker || marker.endPct === null || marker.endPct <= marker.startPct) {
    els.timelineNoteRange.hidden = true;
    return;
  }
  els.timelineNoteRange.hidden = false;
  els.timelineNoteRange.dataset.role = marker.role;
  els.timelineNoteRange.style.left = `${marker.startPct * 100}%`;
  els.timelineNoteRange.style.width = `${(marker.endPct - marker.startPct) * 100}%`;
}

function openTimelinePopover(marker) {
  state.selectedTimelineNote = { layerId: marker.layerId, noteId: marker.id };
  const roleLabel = marker.role === 'teacher' ? '老師' : '學生';
  const tagLabel = TAG_LABELS[marker.tag] || marker.tag;
  const rangeText = marker.endMs !== null
    ? `${formatTimeMs(marker.startMs)}–${formatTimeMs(marker.endMs)}`
    : formatTimeMs(marker.startMs);

  els.timelinePopoverMeta.textContent = `${rangeText} · ${roleLabel}（${marker.author}）· ${tagLabel}`;
  els.timelinePopoverText.textContent = marker.text;
  els.timelinePopover.hidden = false;
  renderTimelineNoteRange(marker);
  syncTimelineMarkerSelectionUi();
}

function closeTimelinePopover(restoreFocus = false) {
  const prevSel = state.selectedTimelineNote;
  const focusWasInside = els.timelinePopover.contains(document.activeElement);
  state.selectedTimelineNote = null;
  els.timelinePopover.hidden = true;
  els.timelineNoteRange.hidden = true;
  syncTimelineMarkerSelectionUi();
  if (restoreFocus && focusWasInside && prevSel) {
    const targetBtn = [...els.timelineMarkers.querySelectorAll('.timeline-marker')]
      .find((el) => (
        (el.getAttribute('data-layer-id') || '') === prevSel.layerId &&
        (el.getAttribute('data-note-id') || '') === prevSel.noteId
      ));
    if (targetBtn instanceof HTMLElement) targetBtn.focus();
  }
}

function formatNoteLoopMessage(note, range) {
  const isRanged = typeof note?.endMs === 'number' && Number.isFinite(note.endMs) && Math.round(note.endMs) > Math.round(note.startMs);
  const sourceLabel = isRanged ? '筆記區間' : '所屬樂句／預設 8 秒';
  return `已依${sourceLabel}設定 A-B 循環：${formatTimeMs(range.aMs)} → ${formatTimeMs(range.bMs)}`;
}

function renderTimelineBar() {
  if (!state.doc) return;
  const playerDur = getPlayerDurationMs();
  state.lastKnownPlayerDurationMs = playerDur;
  const totalDurationMs = computeTimelineDurationMs(state.doc, playerDur, getPresetDurationSec());
  state.timelineDurationMs = totalDurationMs;
  // 總長度可能改變，重置快取確保播放針重新對齊
  state.lastPlayheadPct = -1;

  // 若重新繪製時鍵盤焦點正停在某顆時間軸圓點（例如 Shift+Enter），重建後需還原焦點
  const activeEl = document.activeElement;
  const focusedMarker = activeEl instanceof HTMLElement && els.timelineMarkers.contains(activeEl)
    ? {
      layerId: activeEl.dataset.layerId || '',
      noteId: activeEl.dataset.noteId || '',
    }
    : null;

  const { minSpacingPct, key: spacingKey } = getTimelineSpacingInfo();
  state.lastTimelineSpacingKey = spacingKey;
  const model = buildTimelineModel(state.doc, totalDurationMs, {
    layerFilter: state.layerFilter,
    tagFilter: state.tagFilter,
    minSpacingPct,
  });

  els.miniTimelineBar.dataset.lanes = String(model.laneCount);
  els.timelineDurationReadout.textContent = formatTimeMs(totalDurationMs);
  els.timelineFilterBadge.hidden = state.layerFilter === 'all' && state.tagFilter === 'all';

  const segNodes = model.segments.map((seg) => {
    const div = document.createElement('div');
    div.className = `timeline-seg timeline-seg-${seg.beats}${seg.extrapolated ? ' is-extrapolated' : ''}`;
    div.style.left = `${seg.startPct * 100}%`;
    div.style.width = `${seg.widthPct * 100}%`;
    if (seg.beats === 4 && seg.widthPct >= 0.035) {
      const label = document.createElement('span');
      label.className = 'timeline-seg-label';
      label.textContent = '4';
      div.append(label);
    }
    return div;
  });
  els.timelineSegments.replaceChildren(...segNodes);

  if (model.loop && model.loop.bPct > model.loop.aPct) {
    els.timelineLoopSpan.hidden = false;
    els.timelineLoopSpan.dataset.enabled = String(state.loopEnabled);
    els.timelineLoopSpan.style.left = `${model.loop.aPct * 100}%`;
    els.timelineLoopSpan.style.width = `${(model.loop.bPct - model.loop.aPct) * 100}%`;
  } else {
    els.timelineLoopSpan.hidden = true;
  }

  let selectedMarker = null;
  let focusTargetBtn = null;
  const markerNodes = model.markers.map((marker) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isSelected = matchesSelectedTimelineNote(marker.layerId, marker.id);
    if (isSelected) selectedMarker = marker;
    if (focusedMarker && focusedMarker.layerId === marker.layerId && focusedMarker.noteId === marker.id) {
      focusTargetBtn = btn;
    }
    btn.className = `timeline-marker timeline-marker-${marker.role}${isSelected ? ' is-selected' : ''}`;
    btn.dataset.layerId = marker.layerId;
    btn.dataset.noteId = marker.id;
    btn.dataset.tag = marker.tag;
    btn.setAttribute('aria-label', marker.label);
    btn.setAttribute('aria-pressed', String(isSelected));
    btn.title = marker.label;
    btn.style.left = `${marker.startPct * 100}%`;
    btn.style.top = `${laneTopPct(marker.lane, model.laneCount)}%`;
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (ev.shiftKey) {
        const range = resolveNoteLoopRange(marker, state.doc, state.timelineDurationMs);
        // 先記錄選取鍵，交給 applyLoopRange 內的 renderTimelineBar 統一重開預覽泡泡，避免重複更新 DOM
        state.selectedTimelineNote = { layerId: marker.layerId, noteId: marker.id };
        applyLoopRange(range.aMs, range.bMs, formatNoteLoopMessage(marker, range));
        return;
      }
      seekToMs(marker.startMs);
      openTimelinePopover(marker);
    });
    return btn;
  });
  els.timelineMarkers.replaceChildren(...markerNodes);

  if (focusTargetBtn instanceof HTMLElement) {
    focusTargetBtn.focus();
  }

  if (state.selectedTimelineNote) {
    if (selectedMarker) {
      openTimelinePopover(selectedMarker);
    } else {
      closeTimelinePopover();
    }
  } else {
    els.timelineNoteRange.hidden = true;
  }

  syncTimelinePlayhead(getCurrentTimeMs());
}

function renderIdentityUi() {
  const isTeacher = state.profile.role === 'teacher';
  els.roleTeacher.setAttribute('aria-pressed', String(isTeacher));
  els.roleStudent.setAttribute('aria-pressed', String(!isTeacher));
  if (els.authorName.value !== state.profile.author) {
    els.authorName.value = state.profile.author;
  }
  els.unlockTeacherWrap.hidden = !isTeacher;
  if (!isTeacher) {
    state.unlockTeacher = false;
    els.unlockTeacherCheckbox.checked = false;
  }
  const writingTeacher = isTeacher && state.unlockTeacher;
  if (!writingTeacher && state.editingNote) {
    const editingLayer = state.doc?.layers?.find((l) => l.id === state.editingNote.layerId);
    if (editingLayer?.role === 'teacher') {
      // 切換為學生或鎖回老師層時中止老師筆記編輯，避免繞過唯讀保護
      state.editingNote = null;
      els.noteSubmitBtn.textContent = '加入筆記';
    }
  }
  if (!writingTeacher && state.lastInstantStamp) {
    const stampedLayer = state.doc?.layers?.find((l) => l.id === state.lastInstantStamp.layerId);
    if (stampedLayer?.role === 'teacher') {
      // 老師層鎖回唯讀時一併清除復原狀態，避免透過「復原」繞過唯讀保護刪除老師筆記
      state.lastInstantStamp = null;
      els.undoStampBtn.hidden = true;
    }
  }
  els.noteTargetHint.textContent = writingTeacher
    ? `將寫入：老師教學層（${state.profile.author || '老師'}）`
    : `將寫入：我的筆記層（學生：${state.profile.author || '我'}）`;
}

function renderAnchorList() {
  const anchors = normalizeAnchors(state.doc?.anchors || []);
  els.anchorCountBadge.textContent = `${anchors.length} 個錨點`;
  els.claveTypeSelect.value = state.doc?.claveType || 'son';
  els.fallbackBpmInput.value = String(state.doc?.fallbackBpm ?? 180);

  if (anchors.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'notes-empty';
    empty.textContent = '尚未建立錨點。播放到第 1 拍時按「點第 1 拍 (T)」，或按「依 BPM 鋪 4 句起點」。';
    els.anchorList.replaceChildren(empty);
    return;
  }

  const rows = anchors.map((anchor, idx) => {
    const li = document.createElement('li');
    li.className = 'anchor-row';

    const left = document.createElement('div');
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'time-jump-btn';
    jump.textContent = formatTimeMs(anchor.ms, true);
    jump.addEventListener('click', () => seekToMs(anchor.ms));

    const bpm = getSegmentBpm(anchors, idx);
    const meta = document.createElement('span');
    meta.className = 'meta-mono';
    meta.textContent = `  #${idx + 1} · ${anchor.beats} 拍 · ${anchor.clave}${bpm ? ` · ~${bpm} BPM` : ''}`;
    left.append(jump, meta);

    const actions = document.createElement('div');
    actions.className = 'anchor-row-actions';

    const makeMini = (label, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'mini-btn';
      b.textContent = label;
      b.addEventListener('click', onClick);
      return b;
    };

    actions.append(
      makeMini('-50ms', () => nudgeAnchor(idx, -50)),
      makeMini('+50ms', () => nudgeAnchor(idx, 50)),
      makeMini(anchor.beats === 8 ? '改4拍' : '改8拍', () => toggleAnchorBeats(idx)),
      makeMini(anchor.clave === '3-2' ? '改2-3' : anchor.clave === '2-3' ? '改無' : '改3-2', () => cycleAnchorClave(idx)),
      makeMini('刪除', () => removeAnchor(idx)),
    );

    li.append(left, actions);
    return li;
  });

  els.anchorList.replaceChildren(...rows);
}

function renderLayerFilterOptions() {
  const layers = state.doc?.layers || [];
  const prev = state.layerFilter;
  const opts = [{ value: 'all', label: '全部圖層' }];
  for (const layer of layers) {
    const roleLabel = layer.role === 'teacher' ? '老師' : '學生';
    opts.push({ value: layer.id, label: `${roleLabel}：${layer.author}（${layer.notes.length}）` });
  }
  const nodes = opts.map((o) => {
    const option = document.createElement('option');
    option.value = o.value;
    option.textContent = o.label;
    return option;
  });
  els.layerFilterSelect.replaceChildren(...nodes);
  state.layerFilter = opts.some((o) => o.value === prev) ? prev : 'all';
  els.layerFilterSelect.value = state.layerFilter;
}

function getFlattenedFilteredNotes() {
  const layers = state.doc?.layers || [];
  const items = [];
  for (const layer of layers) {
    if (state.layerFilter !== 'all' && layer.id !== state.layerFilter) continue;
    for (const note of layer.notes) {
      if (state.tagFilter !== 'all' && note.tag !== state.tagFilter) continue;
      items.push({ layer, note });
    }
  }
  items.sort((a, b) => a.note.startMs - b.note.startMs);
  return items;
}

function renderNotesList(activeTimeMs = getCurrentTimeMs()) {
  // 清單重建後需重新評估筆記亮起狀態
  state.lastNoteEvalMs = -1;
  const items = getFlattenedFilteredNotes();
  if (items.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'notes-empty';
    empty.textContent = '目前篩選條件沒有筆記。播放時按「抓目前時間 (N)」即可新增！';
    els.notesList.replaceChildren(empty);
    return;
  }

  const cards = items.map(({ layer, note }) => {
    const li = document.createElement('li');
    const isHit = activeTimeMs >= note.startMs && activeTimeMs <= (note.endMs ?? note.startMs + 2500);
    const isJustStamped = note.id === state.pulsingNoteId;
    li.className = `note-card${isHit ? ' is-active' : ''}${isJustStamped ? ' is-just-stamped' : ''}`;
    li.dataset.noteId = note.id;

    const head = document.createElement('div');
    head.className = 'note-card-head';

    const meta = document.createElement('div');
    meta.className = 'note-card-meta';

    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'time-jump-btn';
    jump.textContent = note.endMs
      ? `${formatTimeMs(note.startMs)}–${formatTimeMs(note.endMs)}`
      : formatTimeMs(note.startMs);
    jump.addEventListener('click', () => seekToMs(note.startMs));

    const layerBadge = document.createElement('span');
    layerBadge.className = `layer-pill ${layer.role === 'teacher' ? 'layer-pill-teacher' : 'layer-pill-student'}`;
    layerBadge.textContent = `${layer.role === 'teacher' ? '老師' : '學生'} · ${layer.author}`;

    const tagBadge = document.createElement('span');
    tagBadge.className = `note-tag-pill note-tag-${note.tag}`;
    tagBadge.textContent = TAG_LABELS[note.tag] || note.tag;

    meta.append(jump, layerBadge, tagBadge);
    head.append(meta);

    const body = document.createElement('p');
    body.className = 'note-text';
    body.textContent = note.text;

    const actions = document.createElement('div');
    actions.className = 'note-card-actions';

    if (note.endMs) {
      const loopBtn = document.createElement('button');
      loopBtn.type = 'button';
      loopBtn.className = 'mini-btn';
      loopBtn.textContent = '循環這段';
      loopBtn.addEventListener('click', () => {
        applyLoopRange(note.startMs, note.endMs, `已設定 A-B 循環：${formatTimeMs(note.startMs)} → ${formatTimeMs(note.endMs)}`);
      });
      actions.append(loopBtn);
    }

    const canEdit = layer.id === 'student-local' || (layer.role === 'teacher' && state.profile.role === 'teacher' && state.unlockTeacher);
    if (canEdit) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'mini-btn';
      editBtn.textContent = '編輯';
      editBtn.addEventListener('click', () => {
        state.editingNote = { layerId: layer.id, noteId: note.id };
        els.noteStartInput.value = formatTimeMs(note.startMs);
        els.noteEndInput.value = note.endMs ? formatTimeMs(note.endMs) : '';
        state.selectedTag = note.tag;
        renderTagPicker();
        els.noteTextInput.value = note.text;
        els.noteSubmitBtn.textContent = '更新筆記';
        els.noteTextInput.focus();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mini-btn';
      delBtn.textContent = '刪除';
      delBtn.addEventListener('click', () => {
        layer.notes = layer.notes.filter((n) => n.id !== note.id);
        if (state.lastInstantStamp?.noteId === note.id) {
          state.lastInstantStamp = null;
        }
        if (state.editingNote && state.editingNote.layerId === layer.id && state.editingNote.noteId === note.id) {
          // 刪除正在編輯的筆記時必須退出編輯模式，避免表單按鈕與標籤膠囊仍誤判為編輯中
          state.editingNote = null;
          els.noteSubmitBtn.textContent = '加入筆記';
        }
        if (state.pulsingNoteId === note.id) {
          state.pulsingNoteId = null;
        }
        renderLayerFilterOptions();
        renderNotesList();
        renderTimelineBar();
        void persistCurrentDoc();
        say('已刪除該則筆記。');
      });
      actions.append(editBtn, delBtn);
    }

    li.append(head, body, actions);
    return li;
  });

  els.notesList.replaceChildren(...cards);
}

function renderTagPicker() {
  for (const btn of els.noteTagPicker.querySelectorAll('.tag-chip')) {
    btn.setAttribute('aria-pressed', String(btn.getAttribute('data-tag') === state.selectedTag));
  }
}

function syncPlayButtonText() {
  els.playPauseBtn.textContent = state.isPlaying ? '暫停' : '播放';
}

function renderAllUi() {
  renderSpeedButtons();
  renderVisualizerMeta();
  renderLoopReadout();
  renderPracticeUi();
  renderLoopSectionsList();
  renderIdentityUi();
  renderAnchorList();
  renderLayerFilterOptions();
  renderTagPicker();
  renderNotesList();
  renderTimelineBar();
  invalidateClockDisplayCache();
  renderClockFrame(getCurrentTimeMs());
}

/* ---------------- 多組獨立循環區間書籤 ---------------- */

function persistLoopSections() {
  return saveLoopSections(state.videoKey, state.loopSections);
}

function formatClaveHintLabel(hint) {
  if (hint === '3-2') return '3-2 Clave';
  if (hint === '2-3') return '2-3 Clave';
  if (hint === 'none') return '無 Clave';
  return '';
}

function commitRenameSection(sectionId, rawNextName) {
  const trimmed = rawNextName.replace(/[\r\n]+/g, ' ').trim();
  if (!trimmed) {
    say('區間名稱不可為空白。');
    const activeInput = els.loopSectionsList.querySelector('.loop-section-rename-input');
    if (activeInput instanceof HTMLInputElement) activeInput.focus();
    return;
  }
  state.loopSections = renameLoopSection(state.loopSections, sectionId, trimmed);
  state.renamingSectionId = null;
  const saved = persistLoopSections();
  renderLoopSectionsList();
  const updated = state.loopSections.find((s) => s.id === sectionId);
  const suffix = saved ? '' : '（儲存空間受限，僅本次保留）';
  say(`已將區間改名為「${updated?.name || trimmed}」${suffix}。`);
}

function renderLoopSectionsList() {
  const sections = state.loopSections;
  els.loopSectionsCount.textContent = `${sections.length} 段`;

  if (sections.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'notes-empty';
    empty.textContent = '尚未儲存循環區間。先用 A／B 設好區間，再按「存為區間 (S)」就能用數字鍵 1–9 快切！';
    els.loopSectionsList.replaceChildren(empty);
    return;
  }

  /** @type {HTMLInputElement | null} */
  let renameInputToFocus = null;

  const rows = sections.map((section, idx) => {
    const li = document.createElement('li');
    const isActive = state.activeSectionId === section.id;
    li.className = `loop-section-row${isActive ? ' is-active' : ''}`;
    li.dataset.sectionId = section.id;

    const head = document.createElement('div');
    head.className = 'loop-section-head';

    const slot = document.createElement('span');
    const hasHotkey = idx < 9;
    slot.className = `section-slot-badge${hasHotkey ? '' : ' is-overflow'}`;
    slot.textContent = hasHotkey ? String(idx + 1) : '—';
    if (hasHotkey) {
      slot.title = idx === 3 ? '快捷鍵 4（打拍區展開或少於 4 段時優先標過門）' : `快捷鍵 ${idx + 1}`;
    }

    head.append(slot);

    if (state.renamingSectionId === section.id) {
      const renameRow = document.createElement('div');
      renameRow.className = 'loop-section-rename-row';

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'loop-section-rename-input';
      input.maxLength = MAX_SECTION_NAME_LENGTH;
      input.value = section.name;
      input.setAttribute('aria-label', '輸入新的區間名稱');
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          // 防止中文輸入法（含 Safari keyCode 229 順序差異）選字 Enter 誤送出改名
          if (ev.isComposing || ev.keyCode === 229) return;
          commitRenameSection(section.id, input.value);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          ev.stopPropagation();
          state.renamingSectionId = null;
          renderLoopSectionsList();
        }
      });

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'mini-btn mini-btn-primary';
      saveBtn.textContent = '儲存';
      saveBtn.addEventListener('click', () => commitRenameSection(section.id, input.value));

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'mini-btn';
      cancelBtn.textContent = '取消';
      cancelBtn.addEventListener('click', () => {
        state.renamingSectionId = null;
        renderLoopSectionsList();
      });

      renameRow.append(input, saveBtn, cancelBtn);
      head.append(renameRow);
      renameInputToFocus = input;
    } else {
      const nameEl = document.createElement('span');
      nameEl.className = 'loop-section-name';
      nameEl.textContent = section.name;
      head.append(nameEl);
    }

    const meta = document.createElement('div');
    meta.className = 'loop-section-meta';

    const rangeEl = document.createElement('span');
    rangeEl.className = 'meta-mono';
    rangeEl.textContent = `${formatTimeMs(section.aMs)} → ${formatTimeMs(section.bMs)}`;

    const speedEl = document.createElement('span');
    speedEl.className = 'section-speed-pill';
    speedEl.textContent = `${section.rate}×`;

    meta.append(rangeEl, speedEl);

    const claveLabel = formatClaveHintLabel(section.claveHint);
    if (claveLabel) {
      const claveEl = document.createElement('span');
      const claveMod = section.claveHint === '3-2' ? '32' : section.claveHint === '2-3' ? '23' : 'none';
      claveEl.className = `section-clave-pill section-clave-${claveMod}`;
      claveEl.textContent = claveLabel;
      meta.append(claveEl);
    }

    const actions = document.createElement('div');
    actions.className = 'loop-section-actions';

    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'mini-btn mini-btn-primary';
    applyBtn.textContent = '套用循環';
    applyBtn.addEventListener('click', () => activateLoopSection(idx));

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'mini-btn';
    upBtn.textContent = '↑';
    upBtn.disabled = idx === 0;
    upBtn.setAttribute('aria-label', `上移「${section.name}」`);
    upBtn.addEventListener('click', () => {
      state.loopSections = moveLoopSection(state.loopSections, section.id, -1);
      persistLoopSections();
      renderLoopSectionsList();
    });

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'mini-btn';
    downBtn.textContent = '↓';
    downBtn.disabled = idx === sections.length - 1;
    downBtn.setAttribute('aria-label', `下移「${section.name}」`);
    downBtn.addEventListener('click', () => {
      state.loopSections = moveLoopSection(state.loopSections, section.id, 1);
      persistLoopSections();
      renderLoopSectionsList();
    });

    const renameBtn = document.createElement('button');
    renameBtn.type = 'button';
    renameBtn.className = 'mini-btn';
    renameBtn.textContent = '改名';
    renameBtn.addEventListener('click', () => {
      state.renamingSectionId = section.id;
      renderLoopSectionsList();
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'mini-btn';
    delBtn.textContent = '刪除';
    delBtn.addEventListener('click', () => {
      state.loopSections = removeLoopSection(state.loopSections, section.id);
      if (state.activeSectionId === section.id) store.setActiveSectionId(null);
      if (state.renamingSectionId === section.id) state.renamingSectionId = null;
      const saved = persistLoopSections();
      renderLoopSectionsList();
      say(`已刪除循環區間「${section.name}」${saved ? '' : '（儲存空間受限，僅本次生效）'}。`);
    });

    actions.append(applyBtn, upBtn, downBtn, renameBtn, delBtn);
    li.append(head, meta, actions);
    return li;
  });

  els.loopSectionsList.replaceChildren(...rows);
  if (renameInputToFocus) {
    renameInputToFocus.focus();
    renameInputToFocus.select();
  }
}

function activateLoopSection(index) {
  const section = state.loopSections[index];
  if (!section || !state.doc) return;
  const { leadInMs, seekTargetMs } = getLoopStartTargetMs(section.aMs);
  // 切換已儲存區間屬於使用者主動跳轉，交由 Store 同步重設次數並解除殘留的 settling_seek 守衛
  if (!store.setLoop({ aMs: section.aMs, bMs: section.bMs }, {
    reason: 'activate-section',
    enabled: true,
    cancelRest: true,
    resetReps: true,
    clearSeekGuard: true,
    activeSectionId: section.id,
    renderPractice: true,
    renderSections: true,
    persist: true,
  })) {
    return;
  }

  applySpeed(section.rate, false);
  seekToMs(seekTargetMs, { internal: true });

  const resolved = resolveAppliedSpeed(section.rate, state.mode, state.availableRates);
  const snappedNote = resolved.snapped
    ? `（YouTube 已對齊至 ${formatSpeedLabel(state.playbackRate)}，原存 ${section.rate}×）`
    : (Math.abs(state.playbackRate - section.rate) >= 0.01
      ? `（已對齊至 ${formatSpeedLabel(state.playbackRate)}，原存 ${section.rate}×）`
      : '');
  const leadNote = leadInMs > 0 ? `（含 ${(leadInMs / 1000).toFixed(1)}s 前導）` : '';
  const claveText = formatClaveHintLabel(section.claveHint);
  const claveNote = claveText ? ` · ${claveText}` : '';
  say(`已切換至區間「${section.name}」：${formatTimeMs(section.aMs)} → ${formatTimeMs(section.bMs)}（${formatSpeedLabel(state.playbackRate)}${claveNote}）${leadNote}${snappedNote}`);
}

function saveCurrentLoopSection() {
  const loop = state.doc?.loop;
  if (!loop || loop.aMs === null || loop.bMs === null || loop.bMs <= loop.aMs) {
    say('請先設定有效的 A-B 循環區間（終點 B 必須晚於起點 A），再存為書籤。');
    return;
  }
  if (state.loopSections.length >= MAX_LOOP_SECTIONS) {
    say(`每首曲目最多可存 ${MAX_LOOP_SECTIONS} 段循環區間，請先刪除不需要的區間。`);
    return;
  }
  try {
    const created = createLoopSection(
      {
        name: els.loopSectionNameInput.value,
        aMs: loop.aMs,
        bMs: loop.bMs,
        rate: state.playbackRate,
        claveHint: els.loopSectionClaveSelect.value,
      },
      state.loopSections.length,
    );
    state.loopSections = [...state.loopSections, created];
    store.setActiveSectionId(created.id);
    const saved = persistLoopSections();
    els.loopSectionNameInput.value = '';
    els.loopSectionsDetails.open = true;
    renderLoopSectionsList();
    const slotNum = state.loopSections.length;
    const slotHint = slotNum <= 9 ? `（快捷鍵 ${slotNum}）` : '';
    const storageHint = saved ? '' : '（瀏覽器儲存受限，僅本次保留）';
    say(`已儲存區間「${created.name}」${slotHint}${storageHint}。`);
  } catch (err) {
    say(err instanceof Error ? err.message : '儲存循環區間失敗。');
  }
}

/* ---------------- 錨點編輯操作 ---------------- */

function updateAnchors(nextAnchors, msg) {
  state.doc.anchors = normalizeAnchors(nextAnchors);
  state.lastCueKey = '';
  renderAnchorList();
  renderTimelineBar();
  renderClockFrame(getCurrentTimeMs());
  void persistCurrentDoc();
  if (msg) say(msg);
}

function tapDownbeat() {
  const ms = getCurrentTimeMs();
  const anchors = normalizeAnchors(state.doc.anchors || []);
  const prevClave = anchors.at(-1)?.clave || '3-2';
  anchors.push({ ms, beats: 8, clave: prevClave });
  updateAnchors(anchors, `已在 ${formatTimeMs(ms, true)} 記下第 1 拍（8 拍區段，Clave ${prevClave}）。`);
}

function tapBridgeFour() {
  const ms = getCurrentTimeMs();
  const anchors = normalizeAnchors(state.doc.anchors || []);
  if (anchors.length > 0 && anchors[anchors.length - 1].ms < ms) {
    const prev = anchors[anchors.length - 1];
    prev.beats = 4;
    const flipped = prev.clave === '2-3' ? '3-2' : '2-3';
    anchors.push({ ms, beats: 8, clave: flipped });
    updateAnchors(anchors, `已將前段標為 4 拍過門，並於 ${formatTimeMs(ms, true)} 翻轉 Clave 為 ${flipped}。`);
  } else {
    anchors.push({ ms, beats: 4, clave: '2-3' });
    updateAnchors(anchors, `已在 ${formatTimeMs(ms, true)} 記下 4 拍過門起點。`);
  }
}

function nudgeAnchor(idx, deltaMs) {
  const anchors = normalizeAnchors(state.doc.anchors || []);
  if (!anchors[idx]) return;
  anchors[idx].ms = Math.max(0, anchors[idx].ms + deltaMs);
  updateAnchors(anchors, `已微調錨點 #${idx + 1} 至 ${formatTimeMs(anchors[idx].ms, true)}。`);
}

function toggleAnchorBeats(idx) {
  const anchors = normalizeAnchors(state.doc.anchors || []);
  if (!anchors[idx]) return;
  anchors[idx].beats = anchors[idx].beats === 8 ? 4 : 8;
  updateAnchors(anchors, `錨點 #${idx + 1} 已改為 ${anchors[idx].beats} 拍。`);
}

function cycleAnchorClave(idx) {
  const anchors = normalizeAnchors(state.doc.anchors || []);
  if (!anchors[idx]) return;
  const order = ['3-2', '2-3', 'none'];
  const next = order[(order.indexOf(anchors[idx].clave) + 1) % order.length];
  anchors[idx].clave = next;
  updateAnchors(anchors, `錨點 #${idx + 1} Clave 已設為 ${next}。`);
}

function removeAnchor(idx) {
  const anchors = normalizeAnchors(state.doc.anchors || []);
  anchors.splice(idx, 1);
  updateAnchors(anchors, '已刪除錨點。');
}

/* ---------------- 即時動畫迴圈（60fps 補間與 A-B 循環） ---------------- */

function renderClockFrame(timeMs) {
  const timeText = formatTimeMs(timeMs);
  if (timeText !== state.lastClockText) {
    state.lastClockText = timeText;
    els.currentTimeOut.textContent = timeText;
  }
  if (!state.doc) return;
  syncTimelinePlayhead(timeMs);

  const durationMs = getTrackDurationMs();
  if (durationMs !== state.lastTrimDurationMs) {
    renderLoopReadout();
  } else {
    updateLoopPlayhead(timeMs, durationMs);
  }

  const beatTimeMs = timeMs + state.audioCueOffsetMs;
  const pos = evaluateBeatPosition(state.doc, beatTimeMs);
  const claveTypeLabel = pos.claveType === 'rumba' ? 'Rumba' : 'Son';
  const claveBadgeText = pos.clave === 'none' ? '無 Clave' : `${claveTypeLabel} · ${pos.clave}`;
  const bpmText = `${pos.localBpm} BPM`;
  const phraseText = pos.hasAnchors && !pos.outOfRange ? `第 ${pos.phraseIndex} 句（${pos.phraseBeats} 拍）` : '超出標記區';

  if (claveBadgeText !== state.lastClaveBadge) {
    state.lastClaveBadge = claveBadgeText;
    els.claveDirBadge.textContent = claveBadgeText;
  }
  if (bpmText !== state.lastBpmText) {
    state.lastBpmText = bpmText;
    els.bpmReadout.textContent = bpmText;
  }
  if (phraseText !== state.lastPhraseText) {
    state.lastPhraseText = phraseText;
    els.phraseReadout.textContent = phraseText;
  }

  let nextRangeHint = '';
  let nextBigBeat = '—';
  let nextBigBeatClass = 'big-count';

  if (!pos.hasAnchors) {
    nextRangeHint = '尚未設定節拍錨點。展開下方「老師打拍工作區」點幾下第 1 拍吧。';
    if (state.lastPaintedStep !== -1 || state.lastPaintedPhraseBeats !== 8) {
      state.lastPaintedStep = -1;
      state.lastPaintedPhraseBeats = 8;
      renderBeatGrid(-1, '3-2');
      renderFootworkRow(-1, 8);
    }
  } else if (pos.outOfRange) {
    nextRangeHint = '目前不在已標記的 20–40 秒樂句範圍內（可按「上 8 拍」或「設循環」回到精華段）。';
    if (state.lastPaintedStep !== -1 || state.lastPaintedPhraseBeats !== pos.phraseBeats) {
      state.lastPaintedStep = -1;
      state.lastPaintedPhraseBeats = pos.phraseBeats;
      renderBeatGrid(-1, pos.clave);
      renderFootworkRow(-1, pos.phraseBeats);
    }
  } else {
    nextBigBeat = pos.stepLabel;
    const accents = getAccentMap(state.filter, pos.claveType, pos.clave);
    const activeCell = accents[pos.subStep];
    nextBigBeatClass = `big-count${activeCell?.primary ? ` accent-${activeCell.primary}` : ''}`;

    if (
      state.lastPaintedStep !== pos.subStep ||
      state.lastPaintedPhraseBeats !== pos.phraseBeats ||
      !els.beatGrid.children.length
    ) {
      state.lastPaintedStep = pos.subStep;
      state.lastPaintedPhraseBeats = pos.phraseBeats;
      renderBeatGrid(pos.subStep, pos.clave);
      renderFootworkRow(pos.subStep, pos.phraseBeats);
    }

    if (state.isPlaying && state.audioCueEnabled) {
      const cueKey = `${pos.phraseIndex}-${pos.subStep}`;
      if (cueKey !== state.lastCueKey) {
        state.lastCueKey = cueKey;
        cueEngine.triggerStep(pos.subStep, state.filter, pos.claveType, pos.clave);
      }
    }
  }

  if (nextRangeHint !== state.lastRangeHint) {
    state.lastRangeHint = nextRangeHint;
    els.beatRangeHint.textContent = nextRangeHint;
  }
  if (nextBigBeat !== state.lastBigBeat) {
    state.lastBigBeat = nextBigBeat;
    els.bigBeatNumber.textContent = nextBigBeat;
  }
  if (nextBigBeatClass !== state.lastBigBeatClass) {
    state.lastBigBeatClass = nextBigBeatClass;
    els.bigBeatNumber.className = nextBigBeatClass;
  }

  // 時間未變（例如暫停待機）時略過整份筆記掃描，減少 60fps 無意義的 DOM 查詢與樣式切換
  if (timeMs !== state.lastNoteEvalMs) {
    state.lastNoteEvalMs = timeMs;
    const activeIds = [];
    for (const card of els.notesList.querySelectorAll('.note-card')) {
      const id = card.getAttribute('data-note-id');
      const found = findNoteById(id);
      if (!found) continue;
      const hit = timeMs >= found.note.startMs && timeMs <= (found.note.endMs ?? found.note.startMs + 2500);
      if (card.classList.contains('is-active') !== hit) {
        card.classList.toggle('is-active', hit);
      }
      if (hit) activeIds.push(id);
    }
    state.lastActiveNoteIds = activeIds.join(',');
  }
}

function findNoteById(id) {
  for (const layer of state.doc?.layers || []) {
    const note = layer.notes.find((n) => n.id === id);
    if (note) return { layer, note };
  }
  return null;
}

function startLoop() {
  if (state.rafId) return;
  const tick = (perfNow) => {
    let timeMs = 0;
    let ytReportedMs = NaN;
    if (state.mode === 'local') {
      timeMs = Math.round((els.localPlayer.currentTime || 0) * 1000);
    } else if (state.ytReady && state.ytPlayer?.getCurrentTime) {
      ytReportedMs = getYouTubeCurrentTimeMs();
      if (practiceFsm.isSettlingSeek()) {
        // 休息後 seekTo 尚未完成時維持 smoothClock 估計值，待 FSM 在 TICK 中判定守衛是否解除
        timeMs = Math.round(smoothClock.read(perfNow));
      } else if (Number.isFinite(ytReportedMs)) {
        if (state.isPlaying) {
          timeMs = Math.round(smoothClock.sync(ytReportedMs, perfNow, state.playbackRate));
        } else {
          timeMs = Math.round(ytReportedMs);
        }
      }
    }

    // 所有 A-B 循環邊界、冷卻、休息倒數、暫停拖曳偵測與 settling_seek 守衛統一由 PracticeSessionFSM 決定
    const loop = state.doc?.loop;
    const localBpm = loop && loop.aMs !== null ? getLocalBpmAtMs(loop.aMs) : clampBpm(state.doc?.fallbackBpm || 180);
    const wasResting = practiceFsm.isResting();
    const { seekedTargetMs } = dispatchPractice({
      type: 'TICK',
      nowPerf: perfNow,
      mode: state.mode,
      isPlaying: state.isPlaying,
      reportedMs: ytReportedMs,
      timeMs,
      playbackRate: state.playbackRate,
      availableRates: state.mode === 'local' ? QUICK_SPEED_PRESETS : state.availableRates,
      config: state.practiceConfig,
      localBpm,
    }, { render: false });
    if (seekedTargetMs !== null) {
      timeMs = seekedTargetMs;
    }
    if (wasResting || practiceFsm.isResting() || seekedTargetMs !== null) {
      renderPracticeUi(perfNow);
    }

    if (!cueEngine.isPreviewing()) {
      renderClockFrame(timeMs);
    }
    state.rafId = requestAnimationFrame(tick);
  };
  state.rafId = requestAnimationFrame(tick);
}

/* ---------------- 免影片節拍試聽 ---------------- */

let stopPreviewFn = null;
function stopPatternPreview() {
  if (stopPreviewFn) {
    const stop = stopPreviewFn;
    stopPreviewFn = null;
    stop();
    return;
  }
  cueEngine.stopPreview();
  state.lastPreviewStep = -1;
  els.patternPreviewBtn.setAttribute('aria-pressed', 'false');
  els.patternPreviewBtn.textContent = '試聽拍型';
  invalidateClockDisplayCache();
  if (state.doc) {
    renderClockFrame(getCurrentTimeMs());
  }
}

function togglePatternPreview() {
  cancelPracticeRest();
  if (cueEngine.isPreviewing()) {
    stopPatternPreview();
    return;
  }
  if (state.isPlaying) {
    togglePlayPause();
  }
  const anchors = normalizeAnchors(state.doc?.anchors || []);
  const previewBpm = getSegmentBpm(anchors, 0) || state.doc?.fallbackBpm || 180;
  const previewClave = anchors[0]?.clave && anchors[0].clave !== 'none' ? anchors[0].clave : '3-2';

  els.patternPreviewBtn.setAttribute('aria-pressed', 'true');
  els.patternPreviewBtn.textContent = '停止試聽';
  stopPreviewFn = cueEngine.startPreview({
    bpm: previewBpm,
    getFilter: () => state.filter,
    getClaveType: () => state.doc?.claveType || 'son',
    getClaveDir: () => previewClave,
    onStep: (step) => {
      state.lastPreviewStep = step;
      const accents = getAccentMap(state.filter, state.doc?.claveType || 'son', previewClave);
      const cell = accents[step];
      els.bigBeatNumber.textContent = cell?.label || '—';
      els.bigBeatNumber.className = `big-count${cell?.primary ? ` accent-${cell.primary}` : ''}`;
      renderBeatGrid(step, previewClave);
      renderFootworkRow(step, 8);
    },
    onStop: () => {
      stopPreviewFn = null;
      state.lastPreviewStep = -1;
      els.patternPreviewBtn.setAttribute('aria-pressed', 'false');
      els.patternPreviewBtn.textContent = '試聽拍型';
      invalidateClockDisplayCache();
      renderClockFrame(getCurrentTimeMs());
    },
  });
}

/* ---------------- 分享 & 非破壞性合併視窗 ---------------- */

function openShareDialog(tab = 'export') {
  switchDialogTab(tab);
  renderShareStudentCheckboxes();
  void refreshShareUrl();
  if (typeof els.shareDialog.showModal === 'function') {
    els.shareDialog.showModal();
  }
}

function switchDialogTab(tab) {
  const isExport = tab === 'export';
  els.tabExport.setAttribute('aria-selected', String(isExport));
  els.tabImport.setAttribute('aria-selected', String(!isExport));
  els.panelExport.hidden = !isExport;
  els.panelImport.hidden = isExport;
}

function renderShareStudentCheckboxes() {
  const studentLayers = (state.doc?.layers || []).filter((l) => l.role === 'student');
  if (studentLayers.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'hint-inline';
    empty.textContent = '目前沒有學生筆記圖層。';
    els.shareStudentCheckboxes.replaceChildren(empty);
    return;
  }
  const labels = studentLayers.map((layer) => {
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    cb.value = layer.id;
    cb.addEventListener('change', () => void refreshShareUrl());
    const text = document.createElement('span');
    text.textContent = `學生圖層：${layer.author}（${layer.notes.length} 則）`;
    label.append(cb, text);
    return label;
  });
  els.shareStudentCheckboxes.replaceChildren(...labels);
}

async function refreshShareUrl() {
  if (!state.doc) return;
  const studentIds = [...els.shareStudentCheckboxes.querySelectorAll('input[type="checkbox"]')]
    .filter((cb) => /** @type {HTMLInputElement} */ (cb).checked)
    .map((cb) => /** @type {HTMLInputElement} */ (cb).value);

  try {
    const res = await encodeSharePayload(state.doc, {
      includeBeatMap: els.shareIncBeatmap.checked,
      includeTeacher: els.shareIncTeacher.checked,
      includeStudentIds: studentIds,
    });
    const baseUrl = `${window.location.origin}${window.location.pathname}`;
    const fullUrl = `${baseUrl}${res.fullHash}`;
    els.shareUrlOutput.value = fullUrl;
    els.shareCharCount.textContent = `Hash 長度 ${res.charLength} 字元（上限建議 ${URL_SAFE_CHAR_LIMIT}）`;
    els.shareFitBadge.textContent = res.fitsUrl ? '適合 LINE 連結分享' : '內容偏長，建議改用 JSON 檔';
    els.shareFitBadge.className = `badge ${res.fitsUrl ? 'badge-ok' : 'badge-warn'}`;
  } catch (err) {
    els.shareUrlOutput.value = '';
    els.shareCharCount.textContent = err instanceof Error ? err.message : '產生連結失敗';
  }
}

function showImportPreview(doc) {
  state.pendingImportDoc = doc;
  els.importErrorMsg.hidden = true;
  els.importPreviewBox.hidden = false;
  els.importPreviewTitle.textContent = `曲目：${doc.title}（${doc.vid}）`;
  const teacherNotes = doc.layers.filter((l) => l.role === 'teacher').reduce((s, l) => s + l.notes.length, 0);
  const peerLayers = doc.layers.filter((l) => l.role === 'student');
  const peerNotes = peerLayers.reduce((s, l) => s + l.notes.length, 0);
  els.importPreviewMeta.textContent = `含 ${doc.anchors.length} 個節拍錨點、老師筆記 ${teacherNotes} 則、學生筆記 ${peerLayers.length} 層共 ${peerNotes} 則。`;
}

/* ---------------- 事件綁定 ---------------- */

function bindEvents() {
  // 角色與署名
  els.roleTeacher.addEventListener('click', () => {
    state.profile.role = 'teacher';
    saveProfile(state.profile);
    renderIdentityUi();
    renderNotesList();
  });
  els.roleStudent.addEventListener('click', () => {
    state.profile.role = 'student';
    saveProfile(state.profile);
    renderIdentityUi();
    renderNotesList();
  });
  els.authorName.addEventListener('change', () => {
    state.profile.author = els.authorName.value.trim().slice(0, 60) || '我';
    saveProfile(state.profile);
    const localLayer = state.doc?.layers?.find((l) => l.id === 'student-local');
    if (localLayer) {
      localLayer.author = state.profile.author;
      renderLayerFilterOptions();
      renderNotesList();
      renderTimelineBar();
      void persistCurrentDoc();
    }
    renderIdentityUi();
  });
  els.unlockTeacherCheckbox.addEventListener('change', () => {
    state.unlockTeacher = els.unlockTeacherCheckbox.checked;
    renderIdentityUi();
    renderNotesList();
  });

  // 載入 YouTube 網址
  els.ytLoadForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const vid = parseYouTubeId(els.ytUrlInput.value);
    if (!vid) {
      say('看不出有效的 YouTube 影片 ID，請貼上完整 watch?v=... 或 youtu.be/... 網址。');
      return;
    }
    els.ytUrlInput.value = '';
    void loadSongByVid(vid);
  });

  // 本機音檔／影片
  els.localMediaInput.addEventListener('change', () => {
    const file = els.localMediaInput.files?.[0];
    if (file) mountLocalMedia(file);
    els.localMediaInput.value = '';
  });
  els.errorLocalBtn.addEventListener('click', () => els.localMediaInput.click());

  // 社群 CC0 節拍底圖提示列：一律透過預覽視窗進行非破壞性合併，絕不覆蓋本機筆記
  els.catalogLoadBtn.addEventListener('click', () => {
    if (!state.catalogSuggestion || state.catalogSuggestion.vid !== state.doc?.vid) return;
    els.importUrlInput.value = '';
    showImportPreview(state.catalogSuggestion);
    openShareDialog('import');
  });
  els.catalogDismissBtn.addEventListener('click', () => {
    if (state.doc?.vid) state.dismissedCatalogVids.add(state.doc.vid);
    hideCatalogBanner();
    say('已略過此曲的社群節拍底圖提示（本機筆記不受影響）。');
  });

  els.localPlayer.addEventListener('loadedmetadata', () => {
    if (state.mode !== 'local') return;
    maybeRefreshTimelineForDuration();
    renderLoopReadout();
  });
  els.localPlayer.addEventListener('play', () => {
    if (state.mode !== 'local') return;
    dispatchPractice({
      type: 'PLAY_START',
      nowPerf: performance.now(),
      mode: 'local',
      playbackRate: state.playbackRate,
    });
    stopPatternPreview();
    state.isPlaying = true;
    syncPlayButtonText();
  });
  els.localPlayer.addEventListener('seeking', () => {
    if (state.mode !== 'local') return;
    // 休息期間程式本身不會 seek，因此這時觸發的 seeking 必定來自使用者拖拉進度條
    if (practiceFsm.isResting()) {
      cancelPracticeRest('seek');
    }
  });
  els.localPlayer.addEventListener('pause', () => {
    if (state.mode !== 'local') return;
    dispatchPractice({ type: 'PLAYER_PAUSE', nowPerf: performance.now() });
    state.isPlaying = false;
    syncPlayButtonText();
  });
  els.localPlayer.addEventListener('ended', () => {
    if (state.mode !== 'local') return;
    dispatchPractice({ type: 'PLAYER_PAUSE', nowPerf: performance.now() });
    state.isPlaying = false;
    syncPlayButtonText();
  });
  els.localPlayer.addEventListener('ratechange', () => {
    if (state.mode !== 'local') return;
    const reported = clampSpeed(els.localPlayer.playbackRate);
    if (Math.abs(state.playbackRate - reported) >= 0.005) {
      store.setSpeed(reported, reported, { reason: 'local-ratechange' });
    }
  });

  // 細緻播放速度滑桿與微調按鈕
  els.speedSlider.addEventListener('input', () => {
    applySpeed(Number(els.speedSlider.value), false);
  });
  els.speedDownBtn.addEventListener('click', () => {
    const next = stepSpeed(state.playbackRate, -1, state.mode, state.availableRates);
    applySpeed(next, true);
  });
  els.speedUpBtn.addEventListener('click', () => {
    const next = stepSpeed(state.playbackRate, 1, state.mode, state.availableRates);
    applySpeed(next, true);
  });
  els.speedResetBtn.addEventListener('click', () => {
    applySpeed(1, true);
  });

  // 橫向時間軸視覺帶：點空白處跳轉，點圓點後的動作泡泡支援單手設 A-B 循環
  els.miniTimelineBar.addEventListener('click', (ev) => {
    const target = /** @type {HTMLElement | null} */ (ev.target);
    if (target?.closest('.timeline-marker')) return;
    const rect = els.miniTimelineBar.getBoundingClientRect();
    const pct = (ev.clientX - rect.left) / Math.max(1, rect.width);
    const ms = pctToTimelineMs(pct, state.timelineDurationMs);
    closeTimelinePopover();
    seekToMs(ms);
  });
  els.timelinePopoverClose.addEventListener('click', () => closeTimelinePopover(true));
  els.timelinePopoverLoopBtn.addEventListener('click', () => {
    if (!state.selectedTimelineNote) return;
    const found = findNoteInLayer(
      state.selectedTimelineNote.layerId,
      state.selectedTimelineNote.noteId,
    );
    if (!found) {
      closeTimelinePopover();
      return;
    }
    const range = resolveNoteLoopRange(found.note, state.doc, state.timelineDurationMs);
    applyLoopRange(range.aMs, range.bMs, formatNoteLoopMessage(found.note, range));
  });
  document.addEventListener('click', (ev) => {
    if (els.timelinePopover.hidden) return;
    const target = /** @type {Node | null} */ (ev.target);
    if (target && !els.miniTimelineWrap.contains(target)) {
      closeTimelinePopover();
    }
  });
  const maybeRefreshTimelineForWidth = () => {
    if (!state.doc) return;
    const { key } = getTimelineSpacingInfo();
    if (key === state.lastTimelineSpacingKey) return;
    renderTimelineBar();
  };
  if (typeof ResizeObserver === 'function') {
    const timelineResizeObserver = new ResizeObserver(maybeRefreshTimelineForWidth);
    timelineResizeObserver.observe(els.miniTimelineBar);
  } else {
    window.addEventListener('resize', maybeRefreshTimelineForWidth);
  }

  // 播停與 A-B 循環
  els.playPauseBtn.addEventListener('click', togglePlayPause);
  els.prevPhraseBtn.addEventListener('click', () => {
    const t = getCurrentTimeMs();
    const anchors = normalizeAnchors(state.doc?.anchors || []);
    const prev = [...anchors].reverse().find((a) => a.ms < t - 400);
    if (prev) {
      seekToMs(prev.ms);
    } else {
      seekToMs(Math.max(0, t - 2800));
    }
  });

  els.setABtn.addEventListener('click', () => {
    const ms = getCurrentTimeMs();
    const bMs = state.doc.loop.bMs !== null && state.doc.loop.bMs > ms ? state.doc.loop.bMs : null;
    if (!store.setLoop({ aMs: ms, bMs }, {
      reason: 'set-a',
      cancelRest: true,
      clearActiveSection: true,
      renderPractice: true,
      renderSections: true,
      persist: true,
    })) {
      return;
    }
    say(`已設循環起點 A：${formatTimeMs(ms)}`);
  });
  els.setBBtn.addEventListener('click', () => {
    cancelPracticeRest();
    const ms = getCurrentTimeMs();
    const aMs = state.doc.loop.aMs ?? Math.max(0, ms - 8000);
    if (ms <= aMs) {
      say('終點 B 必須晚於起點 A。');
      return;
    }
    if (!store.setLoop({ aMs, bMs: ms }, {
      reason: 'set-b',
      enabled: true,
      cancelRest: true,
      clearActiveSection: true,
      renderPractice: true,
      renderSections: true,
      persist: true,
    })) {
      say('終點 B 必須晚於起點 A。');
      return;
    }
    say(`已設循環區間：${formatTimeMs(aMs)} → ${formatTimeMs(ms)}（循環已開啟）`);
  });
  els.toggleLoopBtn.addEventListener('click', () => {
    if (!state.loopEnabled && (state.doc.loop.aMs === null || state.doc.loop.bMs === null)) {
      say('請先設定 A 點與 B 點，才能開啟循環。');
      return;
    }
    const nextEnabled = !state.loopEnabled;
    if (!nextEnabled) {
      store.setLoopEnabled(false, {
        reason: 'disable-loop',
        cancelRestOnDisable: true,
        renderPractice: true,
      });
      say('A-B 循環已關閉。');
      return;
    }
    if (!store.setLoopEnabled(true, { reason: 'enable-loop', renderPractice: true })) {
      say('請先設定有效的 A 點與 B 點，才能開啟循環。');
      return;
    }
    const { aMs, bMs } = state.doc.loop;
    const { leadInMs, seekTargetMs } = getLoopStartTargetMs(aMs);
    const currentMs = getCurrentTimeMs();
    // 啟用循環時若播放頭在區間前（含前導起點前）或已超過 B 點，直接帶前導跳回起點
    if (currentMs < seekTargetMs || currentMs >= bMs) {
      cancelPracticeRest('silent', { clearSeekGuard: true });
      seekToMs(seekTargetMs, { internal: true });
    }
    const leadNote = leadInMs > 0 ? `（含 ${(leadInMs / 1000).toFixed(1)}s 前導）` : '';
    say(`A-B 循環已開啟${leadNote}。`);
  });
  els.clearLoopBtn.addEventListener('click', () => {
    store.setLoop({ aMs: null, bMs: null }, {
      reason: 'clear-loop',
      enabled: false,
      cancelRest: true,
      resetReps: true,
      clearActiveSection: true,
      renderPractice: true,
      renderSections: true,
      persist: true,
    });
    say('已清除 A-B 區間並重設練習計數。');
  });

  // 自動練習設定（僅保存在本次執行階段，不更動 share-codec v1 文件格式）
  els.practiceLeadInSelect.addEventListener('change', () => {
    state.practiceConfig.leadInMode = /** @type {any} */ (els.practiceLeadInSelect.value || '0');
    renderPracticeUi();
  });
  els.practiceRestSelect.addEventListener('change', () => {
    state.practiceConfig.restSec = Math.max(0, Number(els.practiceRestSelect.value) || 0);
    renderPracticeUi();
  });
  els.skipRestBtn.addEventListener('click', skipRestNow);
  els.practiceStopAfter.addEventListener('input', () => {
    state.practiceConfig.stopAfterReps = Math.min(999, Math.max(0, Math.floor(Number(els.practiceStopAfter.value) || 0)));
    renderPracticeUi();
  });
  els.practiceStopAfter.addEventListener('change', () => {
    const clamped = Math.min(999, Math.max(0, Math.floor(Number(els.practiceStopAfter.value) || 0)));
    state.practiceConfig.stopAfterReps = clamped;
    els.practiceStopAfter.value = String(clamped);
    renderPracticeUi();
  });
  els.resetRepsBtn.addEventListener('click', () => {
    dispatchPractice({ type: 'RESET_REPS', cancelRest: true });
    renderPracticeUi();
    say('已重設練習次數計數。');
  });
  els.practiceRampToggle.addEventListener('change', () => {
    state.practiceConfig.rampEnabled = els.practiceRampToggle.checked;
    renderPracticeUi();
  });
  els.practiceRampEvery.addEventListener('change', () => {
    const clamped = Math.min(20, Math.max(1, Math.floor(Number(els.practiceRampEvery.value) || 2)));
    state.practiceConfig.rampEveryReps = clamped;
    els.practiceRampEvery.value = String(clamped);
    renderPracticeUi();
  });
  els.practiceRampStep.addEventListener('change', () => {
    state.practiceConfig.rampStep = Number(els.practiceRampStep.value) || 0.05;
    renderPracticeUi();
  });
  els.practiceRampMax.addEventListener('change', () => {
    state.practiceConfig.rampMaxRate = Number(els.practiceRampMax.value) || 1.0;
    renderPracticeUi();
  });

  // A-B 精細微調面板：軌道點擊跳轉、旗子 Pointer Capture 拖曳與方向鍵微調
  els.loopTrimTrack.addEventListener('click', (ev) => {
    const target = /** @type {HTMLElement | null} */ (ev.target);
    if (target?.closest('.loop-flag')) return;
    const rect = els.loopTrimTrack.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (ev.clientX - rect.left) / rect.width;
    seekToMs(ratioToTrackMs(ratio, getTrackDurationMs()));
  });

  /**
   * 綁定單支 A/B 旗子的指標拖曳（支援滑鼠與觸控）與方向鍵微調。
   * @param {HTMLButtonElement} flagEl
   * @param {'a'|'b'} which
   */
  const bindLoopFlag = (flagEl, which) => {
    let trackRect = /** @type {DOMRect|null} */ (null);
    let dragDurationMs = 0;
    let didMove = false;
    let activePointerId = /** @type {number|null} */ (null);

    const field = which === 'a' ? 'aMs' : 'bMs';
    const label = which === 'a' ? 'A' : 'B';

    const finishDrag = () => {
      if (activePointerId === null) return;
      activePointerId = null;
      trackRect = null;
      state.draggingLoopFlag = null;
      flagEl.classList.remove('is-dragging');
      if (didMove && state.doc?.loop?.[field] !== null) {
        didMove = false;
        const hadActiveSection = state.activeSectionId !== null;
        store.setLoop(state.doc.loop, {
          reason: 'drag-end',
          cancelRest: true,
          clearActiveSection: true,
          renderSections: hadActiveSection,
          persist: true,
        });
        say(`已拖曳循環 ${label} 點至 ${formatTimeCentis(state.doc.loop[field])}。`);
      } else {
        didMove = false;
      }
    };

    flagEl.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || !state.doc) return;
      ev.preventDefault();
      ev.stopPropagation();
      cancelPracticeRest();
      flagEl.focus({ preventScroll: true });
      trackRect = els.loopTrimTrack.getBoundingClientRect();
      dragDurationMs = getTrackDurationMs();
      activePointerId = ev.pointerId;
      didMove = false;
      state.draggingLoopFlag = which;
      flagEl.classList.add('is-dragging');
      try {
        flagEl.setPointerCapture(ev.pointerId);
      } catch {
        /* 忽略不支援 setPointerCapture 的模擬環境 */
      }
    });

    flagEl.addEventListener('pointermove', (ev) => {
      if (activePointerId !== ev.pointerId || !trackRect || !state.doc) return;
      if (trackRect.width <= 0) return;
      const ratio = (ev.clientX - trackRect.left) / trackRect.width;
      const targetMs = ratioToTrackMs(ratio, dragDurationMs);
      // 不先組出未驗證的 draft（避免 { aMs: targetMs, bMs: 0 } 被 nudgeLoopPoint 原樣退回），
      // 改以目前合法 loop 為基準套用 delta 或直接夾緊未設定的 B 點。
      const current = state.doc.loop;
      let next;
      if (which === 'a') {
        next = nudgeLoopPoint(current, 'a', targetMs - (current.aMs ?? 0), dragDurationMs);
      } else if (current.bMs !== null) {
        next = nudgeLoopPoint(current, 'b', targetMs - current.bMs, dragDurationMs);
      } else if (current.aMs === null) {
        next = { aMs: null, bMs: Math.min(dragDurationMs, Math.max(0, targetMs)) };
      } else if (current.aMs + MIN_LOOP_GAP_MS > dragDurationMs) {
        next = current;
      } else {
        const clampedB = Math.min(dragDurationMs, Math.max(current.aMs + MIN_LOOP_GAP_MS, targetMs));
        next = { aMs: current.aMs, bMs: clampedB };
      }
      if (next.aMs !== current.aMs || next.bMs !== current.bMs) {
        didMove = true;
        store.setLoop(next, {
          reason: 'drag-move',
          cancelRest: false,
          clearActiveSection: false,
          renderPractice: false,
          renderSections: false,
          persist: false,
        });
      }
    });

    flagEl.addEventListener('pointerup', finishDrag);
    flagEl.addEventListener('pointercancel', finishDrag);
    flagEl.addEventListener('lostpointercapture', finishDrag);

    flagEl.addEventListener('keydown', (ev) => {
      if (ev.ctrlKey || ev.metaKey) return;
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
      ev.preventDefault();
      // 方向鍵步進：預設 ±1s、Shift ±50ms 細聽起音、Alt ±5s 快速跨段
      const step = ev.shiftKey ? 50 : ev.altKey ? 5000 : 1000;
      const deltaMs = ev.key === 'ArrowLeft' ? -step : step;
      applyLoopNudge(which, deltaMs);
    });
  };

  bindLoopFlag(els.loopFlagA, 'a');
  bindLoopFlag(els.loopFlagB, 'b');

  // 時間碼輸入框：IME 安全 Enter 與 blur 提交
  /**
   * @param {HTMLInputElement} inputEl
   * @param {'a'|'b'} which
   */
  const bindLoopInput = (inputEl, which) => {
    inputEl.dataset.dirty = '';
    inputEl.addEventListener('input', () => {
      inputEl.dataset.dirty = '1';
    });
    inputEl.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      // 阻擋中文／日文組字確認 Enter 誤觸（含 Safari keyCode 229 回退）
      if (ev.isComposing || ev.keyCode === 229) return;
      commitLoopInput(which, inputEl, { restoreOnInvalid: false });
      // Enter 已完成本次提交；清除 dirty 避免緊接的 blur 重複提交而截斷毫秒精度（例如 64255ms → 64250ms）
      inputEl.dataset.dirty = '';
    });
    inputEl.addEventListener('blur', () => {
      // 僅在使用者實際編輯過欄位時才提交，避免純聚焦再失焦把截斷後的時間碼寫回覆蓋原本的毫秒值
      if (inputEl.dataset.dirty !== '1') return;
      commitLoopInput(which, inputEl, { restoreOnInvalid: true });
    });
  };

  bindLoopInput(els.loopAInput, 'a');
  bindLoopInput(els.loopBInput, 'b');

  // 微調按鈕（±1s、±0.1s）
  for (const btn of els.loopTrimPanel.querySelectorAll('[data-loop-target][data-delta-ms]')) {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-loop-target') === 'b' ? 'b' : 'a';
      const deltaMs = Number(btn.getAttribute('data-delta-ms')) || 0;
      applyLoopNudge(target, deltaMs);
    });
  }

  // 吸附最近第 1 拍錨點與 +1 句（8 拍）
  els.snapAAnchorBtn.addEventListener('click', () => snapLoopPointToAnchor('a'));
  els.snapBAnchorBtn.addEventListener('click', () => snapLoopPointToAnchor('b'));
  els.expandBPhraseBtn.addEventListener('click', () => {
    if (!state.doc) return;
    const durationMs = getTrackDurationMs();
    const next = expandLoopByOnePhrase(
      state.doc.loop,
      state.doc.anchors || [],
      state.doc.fallbackBpm,
      durationMs,
    );
    const nextA = next.aMs ?? 0;
    if (next.bMs === null || next.bMs <= nextA || (next.bMs === state.doc.loop.bMs && nextA === state.doc.loop.aMs)) {
      say('B 點已達曲目結尾，無法再往後擴展 1 句。');
      return;
    }
    if (!store.setLoop({ aMs: nextA, bMs: next.bMs }, {
      reason: 'expand-phrase',
      cancelRest: true,
      clearActiveSection: true,
      renderSections: true,
      persist: true,
    })) {
      return;
    }
    say(`已將循環終點 B 往後擴展 1 句（8 拍）至 ${formatTimeCentis(next.bMs)}。`);
  });

  // 多組獨立循環區間書籤：儲存、JSON 匯出與非破壞性匯入
  els.loopSectionNameInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      // 中文／日文輸入法選字時（含 Safari keyCode 229）不觸發送出
      if (ev.isComposing || ev.keyCode === 229) return;
      els.loopSectionForm.requestSubmit();
    }
  });
  els.loopSectionForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    saveCurrentLoopSection();
  });
  els.exportSectionsBtn.addEventListener('click', () => {
    if (state.loopSections.length === 0) {
      say('目前沒有可匯出的循環區間。');
      return;
    }
    const safeVid = (state.doc?.vid || 'track').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'track';
    const json = exportLoopSectionsJson(state.videoKey, state.doc?.title || '', state.loopSections);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `clavepad-sections-${safeVid}.json`;
    a.click();
    URL.revokeObjectURL(url);
    say(`已匯出 ${state.loopSections.length} 段循環區間 JSON。`);
  });
  els.importSectionsInput.addEventListener('change', async () => {
    const file = els.importSectionsInput.files?.[0];
    els.importSectionsInput.value = '';
    if (!file) return;
    // 在 await file.text() 前先鎖定目標曲目，避免讀檔期間使用者切歌後把書籤誤合併並儲存進新曲目
    const targetVideoKey = state.videoKey;
    try {
      const text = await file.text();
      if (state.videoKey !== targetVideoKey) {
        say('讀取檔案期間已切換曲目，已取消匯入循環區間。請在目標曲目重新匯入。');
        return;
      }
      const parsed = importLoopSectionsJson(text);
      const merged = mergeLoopSections(state.loopSections, parsed.sections);
      state.loopSections = merged.sections;
      const saved = persistLoopSections();
      els.loopSectionsDetails.open = true;
      renderLoopSectionsList();
      const notes = [];
      if (merged.skippedDuplicates > 0) notes.push(`略過重複 ${merged.skippedDuplicates} 段`);
      if (merged.skippedLimit > 0) notes.push(`達上限略過 ${merged.skippedLimit} 段`);
      if (parsed.videoKey && parsed.videoKey !== state.videoKey) notes.push('來源為不同曲目，已保留並合併');
      if (!saved) notes.push('儲存空間受限，僅本次保留');
      const tail = notes.length > 0 ? `（${notes.join('、')}）` : '';
      say(`已匯入並合併 ${merged.added} 段循環區間${tail}。`);
    } catch (err) {
      say(err instanceof Error ? err.message : '匯入循環區間失敗。');
    }
  });

  // 教學濾鏡
  for (const btn of document.querySelectorAll('.filter-btn')) {
    btn.addEventListener('click', () => {
      state.filter = /** @type {any} */ (btn.getAttribute('data-filter'));
      state.lastPaintedStep = -2;
      renderVisualizerMeta();
      renderClockFrame(getCurrentTimeMs());
    });
  }

  // 腳步對照切換（LA On1 / NY On2 / 關閉）
  const FOOTWORK_SAY = {
    off: '已關閉腳步對照。',
    on1: '已開啟 LA On1 腳步對照（1-2-3 前踩、5-6-7 後踩，4 與 8 暫停）。',
    on2: '已開啟 NY On2 腳步對照（2-3-4 / 6-7-8，2/6 對齊 Conga Slap、4/8 對齊 Open）。',
  };
  for (const btn of document.querySelectorAll('.footwork-btn')) {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-footwork') || 'off';
      const safeMode = FOOTWORK_MODES.includes(/** @type {any} */ (next)) ? /** @type {'off'|'on1'|'on2'} */ (next) : 'off';
      state.profile.footworkMode = safeMode;
      saveProfile(state.profile);
      state.lastPaintedStep = -2;
      renderFootworkMeta();
      if (cueEngine.isPreviewing()) {
        renderFootworkRow(state.lastPreviewStep, 8);
      } else {
        renderClockFrame(getCurrentTimeMs());
      }
      say(FOOTWORK_SAY[safeMode]);
    });
  }

  // 盲聽毛玻璃（Peek to Check）
  els.blindToggleBtn.addEventListener('click', () => {
    state.blindEnabled = !state.blindEnabled;
    state.peeking = false;
    renderVisualizerMeta();
    say(state.blindEnabled ? '盲聽遮罩已蓋上。按住遮罩（或按住 P 鍵）可暫時掀開對答案。' : '已關閉盲聽遮罩。');
  });
  const startPeek = () => {
    if (!state.blindEnabled) return;
    state.peeking = true;
    els.blindVeil.classList.add('is-peeking');
  };
  const endPeek = () => {
    state.peeking = false;
    els.blindVeil.classList.remove('is-peeking');
  };
  els.blindVeil.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    startPeek();
  });
  els.blindVeil.addEventListener('pointerup', endPeek);
  els.blindVeil.addEventListener('pointercancel', endPeek);
  els.blindVeil.addEventListener('pointerleave', endPeek);
  els.blindVeil.addEventListener('keydown', (ev) => {
    if (ev.key === ' ' || ev.key === 'Enter') {
      ev.preventDefault();
      startPeek();
    }
  });
  els.blindVeil.addEventListener('keyup', (ev) => {
    if (ev.key === ' ' || ev.key === 'Enter') endPeek();
  });

  // 免影片試聽與輕量提示音
  els.patternPreviewBtn.addEventListener('click', togglePatternPreview);
  els.audioCueToggle.addEventListener('change', () => {
    state.audioCueEnabled = els.audioCueToggle.checked;
    if (state.audioCueEnabled) cueEngine.unlock();
    say(state.audioCueEnabled ? '已開啟輕量提示音（會配合目前濾鏡敲響）。' : '已關閉提示音。');
  });
  els.audioCueVolume.addEventListener('input', () => {
    cueEngine.setVolume(Number(els.audioCueVolume.value) / 100);
  });
  els.audioCueOffset.addEventListener('input', () => {
    state.audioCueOffsetMs = Number(els.audioCueOffset.value) || 0;
    els.audioCueOffsetOut.textContent = `${state.audioCueOffsetMs > 0 ? '+' : ''}${state.audioCueOffsetMs} ms`;
  });

  // 打拍工作區
  els.tapDownbeatBtn.addEventListener('click', tapDownbeat);
  els.tapBridgeBtn.addEventListener('click', tapBridgeFour);
  els.quickGridBtn.addEventListener('click', () => {
    const startMs = getCurrentTimeMs();
    const bpm = clampBpm(Number(els.fallbackBpmInput.value) || state.doc.fallbackBpm || 180);
    const phraseMs = (8 * 60_000) / bpm;
    const anchors = normalizeAnchors(state.doc.anchors || []);
    const dir = anchors.at(-1)?.clave || '3-2';
    for (let i = 0; i < 4; i++) {
      anchors.push({ ms: Math.round(startMs + i * phraseMs), beats: 8, clave: dir });
    }
    state.doc.fallbackBpm = bpm;
    updateAnchors(anchors, `已從 ${formatTimeMs(startMs)} 依 ${bpm} BPM 鋪設 4 句起點，可再用 ±50ms 微調。`);
  });
  els.clearAnchorsBtn.addEventListener('click', () => updateAnchors([], '已清空所有節拍錨點。'));
  els.claveTypeSelect.addEventListener('change', () => {
    state.doc.claveType = els.claveTypeSelect.value === 'rumba' ? 'rumba' : 'son';
    state.lastPaintedStep = -2;
    renderClockFrame(getCurrentTimeMs());
    void persistCurrentDoc();
  });
  els.fallbackBpmInput.addEventListener('change', () => {
    state.doc.fallbackBpm = clampBpm(Number(els.fallbackBpmInput.value));
    els.fallbackBpmInput.value = String(state.doc.fallbackBpm);
    renderTimelineBar();
    renderClockFrame(getCurrentTimeMs());
    void persistCurrentDoc();
  });

  // 新增／編輯筆記與一鍵即點即標
  /** 取得目前可寫入圖層（預設學生層；僅在老師明確勾選解鎖時寫入老師層） */
  const getOrCreateWritableLayer = () => {
    const writeTeacher = state.profile.role === 'teacher' && state.unlockTeacher;
    const targetId = writeTeacher ? 'teacher-default' : 'student-local';
    let targetLayer = state.doc.layers.find((l) => l.id === targetId);
    if (!targetLayer) {
      targetLayer = {
        id: targetId,
        role: writeTeacher ? 'teacher' : 'student',
        author: writeTeacher ? (state.profile.author || '老師') : (state.profile.author || '我'),
        notes: [],
      };
      state.doc.layers.push(targetLayer);
    } else if (!writeTeacher) {
      targetLayer.author = state.profile.author || '我';
    }
    return targetLayer;
  };

  const triggerStampPulse = (noteId) => {
    if (state.pulseTimerId) {
      clearTimeout(state.pulseTimerId);
      state.pulseTimerId = 0;
    }
    state.pulsingNoteId = noteId;
    const card = [...els.notesList.querySelectorAll('.note-card')].find(
      (node) => node.getAttribute('data-note-id') === noteId,
    );
    if (card) {
      card.classList.add('is-just-stamped');
      if (typeof card.scrollIntoView === 'function') {
        card.scrollIntoView({ block: 'nearest' });
      }
    }
    state.pulseTimerId = window.setTimeout(() => {
      state.pulsingNoteId = null;
      state.pulseTimerId = 0;
      for (const node of els.notesList.querySelectorAll('.note-card.is-just-stamped')) {
        node.classList.remove('is-just-stamped');
      }
    }, 900);
  };

  const stampInstantNote = (tag) => {
    if (!state.doc) return;
    const startMs = getCurrentTimeMs();
    // 刻意與表單的 state.selectedTag 分離且不重繪 tag picker：
    // 按 C 快捷鍵或一鍵秒標時不可覆寫使用者正在編輯／草稿中的標籤，避免送出表單時分類靜默切回 'conga'
    const { note: newNote, draftTag } = buildInstantStampResult({
      stampTag: tag,
      draftTag: state.selectedTag,
      startMs,
    });
    state.selectedTag = draftTag;
    const targetLayer = getOrCreateWritableLayer();
    targetLayer.notes.push(newNote);
    targetLayer.notes.sort((a, b) => a.startMs - b.startMs);

    state.lastInstantStamp = { layerId: targetLayer.id, noteId: newNote.id };
    renderLayerFilterOptions();
    renderNotesList(startMs);
    renderTimelineBar();
    triggerStampPulse(newNote.id);
    void persistCurrentDoc();

    const layerHint = targetLayer.role === 'teacher' ? '老師層' : '我的筆記';
    sayWithUndo(`已秒標「${newNote.text}」於 ${formatTimeMs(startMs)}（${layerHint}）。`, newNote.text);
  };

  const undoLastInstantStamp = () => {
    const last = state.lastInstantStamp;
    state.lastInstantStamp = null;
    if (!last || !state.doc) {
      say('目前沒有可復原的秒標。');
      return;
    }
    const layer = state.doc.layers.find((l) => l.id === last.layerId);
    if (layer && layer.role === 'teacher' && !(state.profile.role === 'teacher' && state.unlockTeacher)) {
      // 雙重檢查老師層寫入權限，確保不會繞過唯讀鎖刪除老師筆記
      say('老師教學層目前已鎖定為唯讀，無法復原該筆老師秒標。');
      return;
    }
    const beforeCount = layer ? layer.notes.length : 0;
    if (layer) {
      layer.notes = layer.notes.filter((n) => n.id !== last.noteId);
    }
    if (state.editingNote && state.editingNote.layerId === last.layerId && state.editingNote.noteId === last.noteId) {
      state.editingNote = null;
      els.noteSubmitBtn.textContent = '加入筆記';
    }
    if (state.pulsingNoteId === last.noteId) {
      state.pulsingNoteId = null;
    }
    renderLayerFilterOptions();
    renderNotesList();
    renderTimelineBar();
    if (layer && layer.notes.length < beforeCount) {
      void persistCurrentDoc();
      say('已復原剛剛的秒標。');
    } else {
      say('找不到該筆秒標（可能已被刪除）。');
    }
  };

  els.undoStampBtn.addEventListener('click', undoLastInstantStamp);

  els.grabTimeBtn.addEventListener('click', () => {
    els.noteStartInput.value = formatTimeMs(getCurrentTimeMs());
    els.noteTextInput.focus();
  });
  els.applyLoopToNoteBtn.addEventListener('click', () => {
    const loop = state.doc?.loop;
    if (!loop || loop.aMs === null || loop.bMs === null) {
      say('尚未設定完整 A-B 區間。');
      return;
    }
    els.noteStartInput.value = formatTimeMs(loop.aMs);
    els.noteEndInput.value = formatTimeMs(loop.bMs);
  });
  for (const chip of els.noteTagPicker.querySelectorAll('.tag-chip')) {
    chip.addEventListener('click', () => {
      const tag = chip.getAttribute('data-tag') || 'tip';
      const action = decideTagChipAction({
        isEditing: Boolean(state.editingNote),
        draftText: els.noteTextInput.value,
      });
      if (action === 'stamp') {
        stampInstantNote(tag);
        return;
      }
      state.selectedTag = tag;
      renderTagPicker();
    });
  }
  els.noteTextInput.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter' && !ev.isComposing) {
      ev.preventDefault();
      els.noteForm.requestSubmit();
    }
  });
  els.noteForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const startMs = els.noteStartInput.value.trim()
      ? parseTimeString(els.noteStartInput.value)
      : getCurrentTimeMs();
    if (startMs === null) {
      say('起點時間格式無效，請輸入如 0:12.5 或 12.5。');
      return;
    }
    const endRaw = els.noteEndInput.value.trim();
    let endMs;
    if (endRaw) {
      const parsed = parseTimeString(endRaw);
      if (parsed === null || parsed <= startMs) {
        say('終點時間必須大於起點時間。');
        return;
      }
      endMs = parsed;
    }
    const text = els.noteTextInput.value.trim().slice(0, 1000);
    if (!text) {
      say('請輸入筆記內容再儲存。');
      return;
    }

    if (state.editingNote) {
      const targetLayer = state.doc.layers.find((l) => l.id === state.editingNote.layerId);
      const targetNote = targetLayer?.notes.find((n) => n.id === state.editingNote.noteId);
      if (targetNote) {
        targetNote.startMs = startMs;
        if (endMs !== undefined) targetNote.endMs = endMs;
        else delete targetNote.endMs;
        targetNote.tag = state.selectedTag;
        targetNote.text = text;
        targetNote.updatedAt = new Date().toISOString();
        targetLayer.notes.sort((a, b) => a.startMs - b.startMs);
      }
      state.editingNote = null;
      els.noteSubmitBtn.textContent = '加入筆記';
      say('已更新筆記。');
    } else {
      const targetLayer = getOrCreateWritableLayer();
      const newNote = {
        id: `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        startMs,
        tag: state.selectedTag,
        text,
        updatedAt: new Date().toISOString(),
      };
      if (endMs !== undefined) newNote.endMs = endMs;
      targetLayer.notes.push(newNote);
      targetLayer.notes.sort((a, b) => a.startMs - b.startMs);
      say(`已新增一則 ${TAG_LABELS[state.selectedTag]} 筆記於 ${formatTimeMs(startMs)}。`);
    }

    els.noteTextInput.value = '';
    els.noteEndInput.value = '';
    renderLayerFilterOptions();
    renderNotesList();
    renderTimelineBar();
    void persistCurrentDoc();
  });

  els.layerFilterSelect.addEventListener('change', () => {
    state.layerFilter = els.layerFilterSelect.value;
    renderNotesList();
    renderTimelineBar();
  });
  els.tagFilterSelect.addEventListener('change', () => {
    state.tagFilter = els.tagFilterSelect.value;
    renderNotesList();
    renderTimelineBar();
  });

  // 分享與匯入 Modal / 支持開源 Modal
  els.openShareBtn.addEventListener('click', () => openShareDialog('export'));
  els.shareDialogClose.addEventListener('click', () => els.shareDialog.close());

  const safeSponsorUrl = getSafeSponsorUrl(SITE_CONFIG.sponsorUrl);
  if (safeSponsorUrl) {
    els.supportSponsorLink.href = safeSponsorUrl;
    els.supportSponsorLink.textContent = SITE_CONFIG.sponsorLabel;
    els.supportSponsorLink.hidden = false;
    els.supportSponsorNote.hidden = true;
  } else {
    els.supportSponsorLink.hidden = true;
    els.supportSponsorNote.hidden = false;
  }
  els.openSupportBtn.addEventListener('click', () => {
    if (typeof els.supportDialog.showModal === 'function') {
      els.supportDialog.showModal();
    }
  });

  // Safari 等尚未支援 closedby="any" 之瀏覽器輕量點擊背景關閉回退。
  // 同時檢查 pointerdown 與 pointerup 都落在對話框外，避免在框內選字拖曳至遮罩放開時誤關；
  // 改以座標範圍判斷而非 event.target，避免點擊對話框自身 padding 或子元素間隙時誤關。
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const isOutsideDialog = (ev, dialog) => {
      const rect = dialog.getBoundingClientRect();
      return ev.clientX < rect.left || ev.clientX > rect.right || ev.clientY < rect.top || ev.clientY > rect.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (ev) => {
        pressedOutside = isOutsideDialog(ev, dialog);
      });
      dialog.addEventListener('pointerup', (ev) => {
        if (pressedOutside && isOutsideDialog(ev, dialog)) dialog.close();
        pressedOutside = false;
      });
    }
  }
  els.tabExport.addEventListener('click', () => switchDialogTab('export'));
  els.tabImport.addEventListener('click', () => switchDialogTab('import'));
  els.shareIncBeatmap.addEventListener('change', () => void refreshShareUrl());
  els.shareIncTeacher.addEventListener('change', () => void refreshShareUrl());

  els.copyShareUrlBtn.addEventListener('click', async () => {
    const val = els.shareUrlOutput.value;
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      say('已複製分享連結！直接貼到 LINE 群組即可開啟。');
    } catch {
      els.shareUrlOutput.select();
      say('已全選連結，請手動複製（Ctrl/Cmd + C）。');
    }
  });

  els.downloadJsonBtn.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.doc, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `clavepad-${state.doc.vid}.json`;
    a.click();
    URL.revokeObjectURL(url);
    say('已下載 JSON 共筆檔。');
  });

  els.parseImportBtn.addEventListener('click', async () => {
    try {
      const decoded = await decodeSharePayload(els.importUrlInput.value);
      showImportPreview(decoded);
    } catch (err) {
      els.importPreviewBox.hidden = true;
      els.importErrorMsg.hidden = false;
      els.importErrorMsg.textContent = err instanceof Error ? err.message : '解析失敗。';
    }
  });

  els.importJsonInput.addEventListener('change', async () => {
    const file = els.importJsonInput.files?.[0];
    els.importJsonInput.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      showImportPreview(validateDocument(parsed));
    } catch (err) {
      els.importPreviewBox.hidden = true;
      els.importErrorMsg.hidden = false;
      els.importErrorMsg.textContent = err instanceof Error ? err.message : 'JSON 格式無效。';
    }
  });

  els.confirmMergeBtn.addEventListener('click', async () => {
    if (!state.pendingImportDoc) return;
    const inc = state.pendingImportDoc;
    // 若匯入歌曲與目前歌曲不同，先載入目標歌曲再合併，避免混在一起
    if (inc.vid !== state.doc?.vid) {
      await loadSongByVid(inc.vid, { title: inc.title, skipCatalogPrompt: true });
      // 若切換期間又被其他載入中止，絕不把舊匯入文件併入別首歌
      if (state.doc?.vid !== inc.vid) return;
    }
    const { document: merged, summary } = mergeDocuments(state.doc, inc, {
      importBeatMap: els.mergeIncBeatmap.checked,
      importTeacher: els.mergeIncTeacher.checked,
      importPeerLayers: els.mergeIncPeers.checked,
    });
    store.mutateDoc(() => merged, {
      reason: 'merge-import',
      persist: false,
      clearSeekGuard: true,
    });
    state.pendingImportDoc = null;
    if (state.catalogSuggestion?.vid === inc.vid) {
      state.dismissedCatalogVids.add(inc.vid);
      hideCatalogBanner();
    }
    els.importPreviewBox.hidden = true;
    els.importUrlInput.value = '';
    renderAllUi();
    await persistCurrentDoc();
    els.shareDialog.close();
    say(`已安全疊加：新增 ${summary.addedNotes} 則筆記、${summary.addedLayers} 個圖層${summary.updatedBeatMap ? '、已更新節拍底圖' : ''}。`);
  });

  // 全域快捷鍵（輸入框內停用）
  document.addEventListener('keydown', (ev) => {
    if (ev.isComposing) return;
    if (ev.key === 'Escape' && !els.shareDialog.open && !els.supportDialog.open && !els.timelinePopover.hidden) {
      closeTimelinePopover(true);
      return;
    }
    const target = /** @type {HTMLElement | null} */ (ev.target);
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
      togglePlayPause();
    } else if (key === 'p' && state.blindEnabled) {
      startPeek();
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
      stampInstantNote('conga');
    } else if (key === 't' && !ev.repeat) {
      tapDownbeat();
    } else if (key === 's' && !ev.repeat) {
      saveCurrentLoopSection();
    } else if (/^[1-9]$/.test(ev.key) && !ev.repeat) {
      // 打拍區展開或區間少於 4 段時保留鍵 4 標記過門，其餘數字鍵快切循環區間
      const decision = resolveNumberHotkeyAction({
        key: ev.key,
        tapperOpen: els.tapperDetails?.open ?? false,
        sectionsCount: state.loopSections.length,
      });
      if (decision.action === 'tap-bridge') {
        tapBridgeFour();
      } else if (decision.action === 'select-section') {
        activateLoopSection(decision.index);
      }
    } else if (ev.key === '[' && !ev.repeat) {
      els.prevPhraseBtn.click();
    } else if (ev.shiftKey && (ev.key === '<' || ev.code === 'Comma')) {
      ev.preventDefault();
      const next = stepSpeed(state.playbackRate, -1, state.mode, state.availableRates);
      applySpeed(next, true);
    } else if (ev.shiftKey && (ev.key === '>' || ev.code === 'Period')) {
      ev.preventDefault();
      const next = stepSpeed(state.playbackRate, 1, state.mode, state.availableRates);
      applySpeed(next, true);
    } else if (!ev.shiftKey && ev.key === '0' && !ev.repeat) {
      applySpeed(1, true);
    }
  });

  document.addEventListener('keyup', (ev) => {
    if (ev.key.toLowerCase() === 'p') endPeek();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    const wasPreviewing = Boolean(stopPreviewFn || cueEngine.isPreviewing());
    cueEngine.suspend();
    if (wasPreviewing) {
      // suspend() 只停止計時器而不會觸發 onStop，因此必須手動重設試聽按鈕狀態並清空 stopPreviewFn
      stopPreviewFn = null;
      els.patternPreviewBtn.setAttribute('aria-pressed', 'false');
      els.patternPreviewBtn.textContent = '試聽拍型';
    }
    invalidateClockDisplayCache();
  });
  window.addEventListener('pagehide', () => {
    cancelPracticeRest();
    cueEngine.suspend();
    state.catalogAbortController?.abort();
    if (state.localObjectUrl) URL.revokeObjectURL(state.localObjectUrl);
  });
}

/* ---------------- 啟動入口 ---------------- */

async function init() {
  bindEvents();
  startLoop();

  // 檢查網址是否帶有 #m=... 分享共筆連結
  const rawHash = window.location.hash;
  const hasShareHash = Boolean(rawHash && rawHash.includes('m='));
  if (hasShareHash) {
    try {
      const incoming = await decodeSharePayload(rawHash);
      await loadSongByVid(incoming.vid, { title: incoming.title, skipCatalogPrompt: true });
      els.importUrlInput.value = window.location.href;
      showImportPreview(incoming);
      openShareDialog('import');
      say(`已偵測到分享共筆「${incoming.title}」，請確認要疊加的圖層（不會覆蓋原有筆記）。`);
      return;
    } catch (err) {
      say(`網址分享內容無法讀取：${err instanceof Error ? err.message : '格式無效'}`);
    }
  } else {
    // 週課表講義若未內嵌 #m= token，會以 ?vid=<ytId> 直接指定要練習的歌曲
    const vidParam = new URLSearchParams(window.location.search).get('vid');
    const parsedVid = vidParam ? parseYouTubeId(vidParam) : null;
    if (parsedVid) {
      await loadSongByVid(parsedVid);
      return;
    }
  }

  await loadSongByVid(PRESET_SONGS[0].vid);
}

void init();
