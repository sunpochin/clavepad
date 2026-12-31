/* 檔案用途：ClavePad 前端 UI 控制器的共用型別、常數、DOM 參考收集與狀態訊息 API。所在層：UI 基礎層。主要關聯：src/app.ts、src/ui/*.ts。 */

import type { BeatMapDocument, BeatNote, NoteLayer, NoteTag } from '../share-codec.js';
import type { FootworkMode } from '../footwork.js';
import type { LoopSection } from '../loop-sections.js';
import type { PracticeConfig, PracticeSessionNotice } from '../practice-automation.js';
import type { AccentFilter } from '../beat-engine.js';
import { DEFAULT_PRACTICE_CONFIG } from '../practice-automation.js';
import { DEFAULT_YOUTUBE_RATES } from '../speed-control.js';
import { loadProfile, type UserProfile } from '../storage.js';

export type PlaybackEngineMode = 'youtube' | 'local';

export interface YouTubePlayerEventLike {
  data: number;
  target?: YouTubePlayerLike;
}

export interface YouTubePlayerLike {
  getCurrentTime?: () => number;
  getDuration?: () => number;
  getPlayerState?: () => number;
  getPlaybackRate?: () => number;
  getAvailablePlaybackRates?: () => number[];
  setPlaybackRate?: (rate: number) => void;
  seekTo?: (seconds: number, allowSeekAhead: boolean) => void;
  playVideo?: () => void;
  pauseVideo?: () => void;
  loadVideoById?: (vid: string) => void;
  cueVideoById?: (vid: string) => void;
  getIframe?: () => HTMLIFrameElement | null;
  destroy?: () => void;
}

export interface YouTubeConstructorLike {
  Player: new (
    el: HTMLElement | string,
    opts: {
      host?: string;
      videoId: string;
      width?: string | number;
      height?: string | number;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (ev: YouTubePlayerEventLike) => void;
        onStateChange?: (ev: YouTubePlayerEventLike) => void;
        onPlaybackRateChange?: (ev: YouTubePlayerEventLike) => void;
        onError?: (ev: YouTubePlayerEventLike) => void;
      };
    },
  ) => YouTubePlayerLike;
}

export interface AppWindow extends Window {
  YT?: YouTubeConstructorLike;
  onYouTubeIframeAPIReady?: () => void;
}

export const TAG_LABELS: Record<string, string> = {
  conga: 'Conga',
  clave: 'Clave',
  move: '動作',
  break: '斷拍',
  tip: '提醒',
};

export const FILTER_LEGENDS: Record<string, string> = {
  '1-5': '只看 1 & 5：抓每個 8 拍的重起點（◆ 第 1 拍 / 第 5 拍），適合剛入門建立身體脈動。',
  conga: 'Conga Tumbao：實心圓 ● 是 Open Tone 雙擊（4/4&、8/8& 的 pa-pa），空心圓 ○ 是 Slap（2、6）。',
  'son-clave': 'Son Clave：▌ 標出 5 個木魚擊點（3-2 為 1, 2&, 4, 6, 7；2-3 為 2, 3, 5, 6&, 8）。',
  'rumba-clave': 'Rumba Clave：▌ 第 3 擊延後半拍（4& 或 8&），常見於古巴與經典拉丁樂團。',
  all: '全 8 拍層次：同時呈現 1/5（◆）、Conga（●/○）與目前歌曲類型的 Clave（▌）。',
};

export const YT_ERRORS: Record<number, string> = {
  2: '影片 ID 格式無效（Error 2）。',
  5: '瀏覽器 HTML5 播放器無法解碼這支影片（Error 5）。',
  100: '找不到這支影片，可能已刪除或設為私人（Error 100）。',
  101: '影片擁有者不允許在外部網站嵌入播放（Error 101）。',
  150: '影片擁有者或版權方阻擋外部網站嵌入播放（Error 150）。',
  153: 'YouTube 拒絕了此嵌入環境的身份驗證標頭（Error 153）。',
};

export interface AppState {
  mode: PlaybackEngineMode;
  videoKey: string;
  doc: BeatMapDocument | null;
  profile: UserProfile & { footworkMode?: FootworkMode };
  filter: AccentFilter;
  selectedTag: NoteTag;
  layerFilter: string;
  tagFilter: string;
  unlockTeacher: boolean;
  blindEnabled: boolean;
  peeking: boolean;
  loopEnabled: boolean;
  requestedRate: number;
  loopSections: LoopSection[];
  activeSectionId: string | null;
  renamingSectionId: string | null;
  playbackRate: number;
  availableRates: number[];
  audioCueEnabled: boolean;
  audioCueOffsetMs: number;
  isPlaying: boolean;
  lastCueKey: string;
  lastPaintedStep: number;
  lastPaintedPhraseBeats: number;
  lastPreviewStep: number;
  lastActiveNoteIds: string;
  editingNote: { layerId: string; noteId: string } | null;
  lastInstantStamp: { layerId: string; noteId: string } | null;
  pulsingNoteId: string | null;
  pulseTimerId: number;
  pendingImportDoc: BeatMapDocument | null;
  localObjectUrl: string | null;
  ytPlayer: YouTubePlayerLike | null;
  ytReady: boolean;
  ytApiPromise: Promise<void> | null;
  ytHost: string;
  ytRetriedStandardHost: boolean;
  activeYtVid: string;
  activeYtLoadGen: number;
  rafId: number;
  catalogAbortController: AbortController | null;
  catalogSuggestion: BeatMapDocument | null;
  dismissedCatalogVids: Set<string>;
  timelineDurationMs: number;
  lastKnownPlayerDurationMs: number;
  selectedTimelineNote: { layerId: string; noteId: string } | null;
  lastPlayheadPct: number;
  lastTimelineSpacingKey: string;
  // 使用 null 作為「尚未繪製／已失效」哨兵值，避免空字串警告被快取誤判略過
  lastClockText: string | null;
  lastClaveBadge: string | null;
  lastBpmText: string | null;
  lastPhraseText: string | null;
  lastRangeHint: string | null;
  lastBigBeat: string | null;
  lastBigBeatClass: string | null;
  lastNoteEvalMs: number | null;
  lastTrimPlayheadPct: string;
  lastTrimDurationMs: number;
  lastFlagAPct: string;
  lastFlagBPct: string;
  lastRangeStyleKey: string;
  draggingLoopFlag: 'a' | 'b' | null;
  practiceConfig: PracticeConfig;
}

export function createInitialState(): AppState {
  return {
    mode: 'youtube',
    videoKey: '',
    doc: null,
    profile: loadProfile(),
    filter: 'conga',
    selectedTag: 'conga',
    layerFilter: 'all',
    tagFilter: 'all',
    unlockTeacher: false,
    blindEnabled: false,
    peeking: false,
    loopEnabled: false,
    requestedRate: 1,
    loopSections: [],
    activeSectionId: null,
    renamingSectionId: null,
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
    editingNote: null,
    lastInstantStamp: null,
    pulsingNoteId: null,
    pulseTimerId: 0,
    pendingImportDoc: null,
    localObjectUrl: null,
    ytPlayer: null,
    ytReady: false,
    ytApiPromise: null,
    ytHost: 'https://www.youtube-nocookie.com',
    ytRetriedStandardHost: false,
    activeYtVid: '',
    activeYtLoadGen: 0,
    rafId: 0,
    catalogAbortController: null,
    catalogSuggestion: null,
    dismissedCatalogVids: new Set(),
    timelineDurationMs: 30_000,
    lastKnownPlayerDurationMs: 0,
    selectedTimelineNote: null,
    lastPlayheadPct: -1,
    lastTimelineSpacingKey: '',
    lastClockText: null,
    lastClaveBadge: null,
    lastBpmText: null,
    lastPhraseText: null,
    lastRangeHint: null,
    lastBigBeat: null,
    lastBigBeatClass: null,
    lastNoteEvalMs: null,
    lastTrimPlayheadPct: '',
    lastTrimDurationMs: 0,
    lastFlagAPct: '',
    lastFlagBPct: '',
    lastRangeStyleKey: '',
    draggingLoopFlag: null,
    practiceConfig: { ...DEFAULT_PRACTICE_CONFIG },
  };
}

export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

export function collectElements() {
  return {
    status: $('status-message'),
    undoStampBtn: $<HTMLButtonElement>('undo-stamp-btn'),
    saveBadge: $('save-badge'),
    roleTeacher: $<HTMLButtonElement>('role-teacher'),
    roleStudent: $<HTMLButtonElement>('role-student'),
    authorName: $<HTMLInputElement>('author-name'),
    openShareBtn: $<HTMLButtonElement>('open-share-btn'),
    ytLoadForm: $<HTMLFormElement>('yt-load-form'),
    ytUrlInput: $<HTMLInputElement>('yt-url-input'),
    localMediaInput: $<HTMLInputElement>('local-media-input'),
    presetList: $('preset-list'),
    songTitle: $('song-title-heading'),
    songSubtitle: $('song-subtitle'),
    engineBadge: $('engine-badge'),
    errorBanner: $('player-error-banner'),
    errorTitle: $('player-error-title'),
    errorDetail: $('player-error-detail'),
    errorYtLink: $<HTMLAnchorElement>('player-error-yt-link'),
    errorLocalBtn: $<HTMLButtonElement>('player-error-local-btn'),
    catalogBanner: $('catalog-banner'),
    catalogBannerText: $('catalog-banner-text'),
    catalogLoadBtn: $<HTMLButtonElement>('catalog-load-btn'),
    catalogDismissBtn: $<HTMLButtonElement>('catalog-dismiss-btn'),
    ytMount: $('yt-player-mount'),
    localPlayer: $<HTMLVideoElement>('local-media-player'),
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
    timelinePopoverLoopBtn: $<HTMLButtonElement>('timeline-popover-loop-btn'),
    timelinePopoverClose: $<HTMLButtonElement>('timeline-popover-close'),
    playPauseBtn: $<HTMLButtonElement>('play-pause-btn'),
    prevPhraseBtn: $<HTMLButtonElement>('prev-phrase-btn'),
    currentTimeOut: $('current-time-readout'),
    setABtn: $<HTMLButtonElement>('set-a-btn'),
    setBBtn: $<HTMLButtonElement>('set-b-btn'),
    toggleLoopBtn: $<HTMLButtonElement>('toggle-loop-btn'),
    clearLoopBtn: $<HTMLButtonElement>('clear-loop-btn'),
    loopReadout: $('loop-range-readout'),
    speedSlider: $<HTMLInputElement>('speed-slider'),
    speedValueOut: $<HTMLOutputElement>('speed-value-out'),
    speedDownBtn: $<HTMLButtonElement>('speed-down-btn'),
    speedUpBtn: $<HTMLButtonElement>('speed-up-btn'),
    speedResetBtn: $<HTMLButtonElement>('speed-reset-btn'),
    loopTrimPanel: $('loop-trim-panel'),
    loopTrimTrack: $('loop-trim-track'),
    loopTrimRange: $('loop-trim-range'),
    loopTrimPlayhead: $('loop-trim-playhead'),
    loopFlagA: $<HTMLButtonElement>('loop-flag-a'),
    loopFlagB: $<HTMLButtonElement>('loop-flag-b'),
    loopAInput: $<HTMLInputElement>('loop-a-input'),
    loopBInput: $<HTMLInputElement>('loop-b-input'),
    snapAAnchorBtn: $<HTMLButtonElement>('snap-a-anchor-btn'),
    snapBAnchorBtn: $<HTMLButtonElement>('snap-b-anchor-btn'),
    expandBPhraseBtn: $<HTMLButtonElement>('expand-b-phrase-btn'),
    practiceRepBadge: $('practice-rep-badge'),
    speedButtons: $('speed-buttons'),
    speedNote: $('speed-note'),
    practiceAutoSummaryMeta: $('practice-auto-summary-meta'),
    practiceLeadInSelect: $<HTMLSelectElement>('practice-leadin-select'),
    practiceRestSelect: $<HTMLSelectElement>('practice-rest-select'),
    skipRestBtn: $<HTMLButtonElement>('skip-rest-btn'),
    practiceStopAfter: $<HTMLInputElement>('practice-stop-after'),
    resetRepsBtn: $<HTMLButtonElement>('reset-reps-btn'),
    practiceRampToggle: $<HTMLInputElement>('practice-ramp-toggle'),
    practiceRampEvery: $<HTMLInputElement>('practice-ramp-every'),
    practiceRampStep: $<HTMLSelectElement>('practice-ramp-step'),
    practiceRampMax: $<HTMLSelectElement>('practice-ramp-max'),
    loopSectionsDetails: $<HTMLDetailsElement>('loop-sections-details'),
    loopSectionsCount: $('loop-sections-count'),
    loopSectionForm: $<HTMLFormElement>('loop-section-form'),
    loopSectionNameInput: $<HTMLInputElement>('loop-section-name-input'),
    loopSectionClaveSelect: $<HTMLSelectElement>('loop-section-clave-select'),
    saveLoopSectionBtn: $<HTMLButtonElement>('save-loop-section-btn'),
    exportSectionsBtn: $<HTMLButtonElement>('export-sections-btn'),
    importSectionsInput: $<HTMLInputElement>('import-sections-input'),
    loopSectionsList: $('loop-sections-list'),
    claveDirBadge: $('clave-dir-badge'),
    bpmReadout: $('bpm-readout'),
    phraseReadout: $('phrase-readout'),
    blindToggleBtn: $<HTMLButtonElement>('blind-toggle-btn'),
    patternPreviewBtn: $<HTMLButtonElement>('pattern-preview-btn'),
    bigBeatNumber: $('big-beat-number'),
    beatLegendText: $('beat-legend-text'),
    beatRangeHint: $('beat-range-hint'),
    beatGrid: $('beat-grid'),
    footworkGuide: $('footwork-guide'),
    footworkRow: $('footwork-row'),
    footworkLegendText: $('footwork-legend-text'),
    blindVeil: $<HTMLButtonElement>('blind-veil'),
    audioCueToggle: $<HTMLInputElement>('audio-cue-toggle'),
    audioCueVolume: $<HTMLInputElement>('audio-cue-volume'),
    audioCueOffset: $<HTMLInputElement>('audio-cue-offset'),
    audioCueOffsetOut: $('audio-cue-offset-out'),
    tapperDetails: $<HTMLDetailsElement>('tapper-details'),
    anchorCountBadge: $('anchor-count-badge'),
    tapDownbeatBtn: $<HTMLButtonElement>('tap-downbeat-btn'),
    tapBridgeBtn: $<HTMLButtonElement>('tap-bridge-btn'),
    quickGridBtn: $<HTMLButtonElement>('quick-grid-btn'),
    clearAnchorsBtn: $<HTMLButtonElement>('clear-anchors-btn'),
    claveTypeSelect: $<HTMLSelectElement>('clave-type-select'),
    fallbackBpmInput: $<HTMLInputElement>('fallback-bpm-input'),
    anchorList: $('anchor-list'),
    unlockTeacherWrap: $('unlock-teacher-wrap'),
    unlockTeacherCheckbox: $<HTMLInputElement>('unlock-teacher-checkbox'),
    noteForm: $<HTMLFormElement>('note-form'),
    noteStartInput: $<HTMLInputElement>('note-start-input'),
    noteEndInput: $<HTMLInputElement>('note-end-input'),
    grabTimeBtn: $<HTMLButtonElement>('grab-time-btn'),
    applyLoopToNoteBtn: $<HTMLButtonElement>('apply-loop-to-note-btn'),
    noteTagPicker: $('note-tag-picker'),
    noteTextInput: $<HTMLTextAreaElement>('note-text-input'),
    noteSubmitBtn: $<HTMLButtonElement>('note-submit-btn'),
    noteTargetHint: $('note-target-hint'),
    layerFilterSelect: $<HTMLSelectElement>('layer-filter-select'),
    tagFilterSelect: $<HTMLSelectElement>('tag-filter-select'),
    notesList: $('notes-list'),
    shareDialog: $<HTMLDialogElement>('share-dialog'),
    shareDialogClose: $<HTMLButtonElement>('share-dialog-close'),
    tabExport: $<HTMLButtonElement>('tab-export'),
    tabImport: $<HTMLButtonElement>('tab-import'),
    panelExport: $('panel-export'),
    panelImport: $('panel-import'),
    shareIncBeatmap: $<HTMLInputElement>('share-inc-beatmap'),
    shareIncTeacher: $<HTMLInputElement>('share-inc-teacher'),
    shareStudentCheckboxes: $('share-student-checkboxes'),
    shareCharCount: $('share-char-count'),
    shareFitBadge: $('share-fit-badge'),
    shareUrlOutput: $<HTMLTextAreaElement>('share-url-output'),
    copyShareUrlBtn: $<HTMLButtonElement>('copy-share-url-btn'),
    downloadJsonBtn: $<HTMLButtonElement>('download-json-btn'),
    importUrlInput: $<HTMLTextAreaElement>('import-url-input'),
    parseImportBtn: $<HTMLButtonElement>('parse-import-btn'),
    importJsonInput: $<HTMLInputElement>('import-json-input'),
    importErrorMsg: $('import-error-msg'),
    importPreviewBox: $('import-preview-box'),
    importPreviewTitle: $('import-preview-title'),
    importPreviewMeta: $('import-preview-meta'),
    mergeIncBeatmap: $<HTMLInputElement>('merge-inc-beatmap'),
    mergeIncTeacher: $<HTMLInputElement>('merge-inc-teacher'),
    mergeIncPeers: $<HTMLInputElement>('merge-inc-peers'),
    confirmMergeBtn: $<HTMLButtonElement>('confirm-merge-btn'),
    openSupportBtn: $<HTMLButtonElement>('open-support-btn'),
    supportDialog: $<HTMLDialogElement>('support-dialog'),
    supportSponsorLink: $<HTMLAnchorElement>('support-sponsor-link'),
    supportSponsorNote: $('support-sponsor-note'),
  };
}

export type AppElements = ReturnType<typeof collectElements>;

export interface StatusApi {
  say: (msg: string) => void;
  sayWithUndo: (msg: string, label: string) => void;
}

export function createStatusApi(els: AppElements): StatusApi {
  return {
    say(msg: string) {
      els.status.textContent = msg;
      els.undoStampBtn.hidden = true;
    },
    sayWithUndo(msg: string, label: string) {
      els.status.textContent = msg;
      els.undoStampBtn.textContent = '復原';
      els.undoStampBtn.setAttribute('aria-label', `復原剛剛新增的${label}`);
      els.undoStampBtn.hidden = false;
    },
  };
}

export function formatPracticeNotice(notice: PracticeSessionNotice): string {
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

export function findNoteById(
  doc: BeatMapDocument | null,
  id: string | null,
): { layer: NoteLayer; note: BeatNote } | null {
  if (!doc || !id) return null;
  for (const layer of doc.layers || []) {
    const note = layer.notes.find((n) => n.id === id);
    if (note) return { layer, note };
  }
  return null;
}
