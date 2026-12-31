/* 檔案用途：週課表講義頁互動控制器（學生清單／本機打勾、老師組表／排序、#m= 與本機共筆匯入、#set= 壓縮分享與 JSON 備援）。所在層：Web 控制器。主要關聯：handout.html、src/setlist-codec.ts、src/share-codec.ts、src/beat-engine.ts、src/storage.ts、src/songs.ts。 */

import { parseYouTubeId } from './beat-engine.js';
import { decodeSharePayload, encodeSharePayload, validateDocument, type BeatMapDocument } from './share-codec.js';
import {
  ALLOWED_FOCUS,
  DEFAULT_FOCUS,
  MAX_SETLIST_TRACKS,
  SETLIST_KIND,
  SETLIST_VERSION,
  URL_SAFE_CHAR_LIMIT,
  decodeSetlistPayload,
  encodeSetlistPayload,
  parseSafeHttpsUrl,
  validateSetlist,
  type SetlistFocus,
  type SetlistTrack,
  type SetlistV1,
} from './setlist-codec.js';
import { listSavedKeys, loadDocument } from './storage.js';
import { PRESET_SONGS } from './songs.js';

const DONE_STORAGE_PREFIX = 'clavepad-handout-done-v1:';
const SHARE_TOKEN_RE = /^(?:z1|j1)\.[A-Za-z0-9_-]+$/;

/** 重音濾鏡標籤：同時搭配形狀符號與文字，避免只靠顏色辨識 */
const FOCUS_META: Readonly<Record<SetlistFocus, { label: string; badgeClass: string }>> = {
  '1-5': { label: '◆ 只看 1 & 5', badgeClass: 'badge-focus-1-5' },
  conga: { label: '● Conga Tumbao', badgeClass: 'badge-focus-conga' },
  'son-clave': { label: '▌ Son Clave', badgeClass: 'badge-focus-son-clave' },
  'rumba-clave': { label: '▌ Rumba Clave', badgeClass: 'badge-focus-rumba-clave' },
  all: { label: '◈ 全 8 拍層次', badgeClass: 'badge-focus-all' },
};

const RATE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: '不指定速度' },
  { value: '0.5', label: '0.5×（極慢拆拍）' },
  { value: '0.65', label: '0.65×' },
  { value: '0.75', label: '0.75×（推薦慢練）' },
  { value: '0.85', label: '0.85×（本機音檔佳）' },
  { value: '1', label: '1.0×（原速）' },
  { value: '1.15', label: '1.15×' },
  { value: '1.25', label: '1.25×（進階）' },
];

type MoveDirection = 'up' | 'down';

interface HandoutState {
  activeMode: 'student' | 'builder';
  isSample: boolean;
  viewSetlist: SetlistV1 | null;
  viewStorageKey: string;
  doneIds: Set<string>;
  draft: SetlistV1;
  nextTrackSeq: number;
  encodeTimer: number;
  encodeSeq: number;
  lastEncodedUrl: string;
  lastEncodedFits: boolean;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const els = {
  status: $('handout-status'),
  modeBadge: $('handout-mode-badge'),
  tabStudent: $<HTMLButtonElement>('tab-student'),
  tabBuilder: $<HTMLButtonElement>('tab-builder'),
  panelStudent: $('panel-student'),
  panelBuilder: $('panel-builder'),

  sampleBanner: $('sample-preview-banner'),
  bannerOpenBuilderBtn: $<HTMLButtonElement>('banner-open-builder-btn'),
  decodeErrorBanner: $('decode-error-banner'),
  decodeErrorText: $('decode-error-text'),
  errorOpenBuilderBtn: $<HTMLButtonElement>('error-open-builder-btn'),

  studentHero: $('student-hero-card'),
  viewDateBadge: $('view-date-badge'),
  viewTeacherBadge: $('view-teacher-badge'),
  viewTrackCountBadge: $('view-track-count-badge'),
  viewTitle: $('view-title'),
  viewSummary: $('view-summary'),
  viewDemoBox: $('view-demo-box'),
  viewDemoNote: $('view-demo-note'),
  viewDemoLinkRow: $('view-demo-link-row'),
  viewDemoLink: $<HTMLAnchorElement>('view-demo-link'),
  viewDemoHost: $('view-demo-host'),
  viewProgress: $<HTMLProgressElement>('view-progress'),
  viewProgressText: $('view-progress-text'),
  studentTrackList: $('student-track-list'),
  studentFooterActions: $('student-footer-actions'),
  cloneToBuilderBtn: $<HTMLButtonElement>('clone-to-builder-btn'),
  resetProgressBtn: $<HTMLButtonElement>('reset-progress-btn'),

  builderErrorBanner: $('builder-error-banner'),
  builderErrorText: $('builder-error-text'),
  bTitle: $<HTMLInputElement>('b-title'),
  bTeacher: $<HTMLInputElement>('b-teacher'),
  bDate: $<HTMLInputElement>('b-date'),
  bSummary: $<HTMLTextAreaElement>('b-summary'),
  bDemoUrl: $<HTMLInputElement>('b-demo-url'),
  bDemoNote: $<HTMLTextAreaElement>('b-demo-note'),

  builderAddForm: $<HTMLFormElement>('builder-add-form'),
  bAddInput: $<HTMLInputElement>('b-add-input'),
  bEmbedToken: $<HTMLInputElement>('b-embed-token'),
  builderCountBadge: $('builder-count-badge'),
  refreshSavedBtn: $<HTMLButtonElement>('refresh-saved-btn'),
  savedSongsList: $('saved-songs-list'),
  builderTrackList: $('builder-track-list'),

  builderCharCount: $('builder-char-count'),
  builderFitBadge: $('builder-fit-badge'),
  builderUrlOutput: $<HTMLTextAreaElement>('builder-url-output'),
  copySetlistUrlBtn: $<HTMLButtonElement>('copy-setlist-url-btn'),
  previewStudentBtn: $<HTMLButtonElement>('preview-student-btn'),
  exportJsonBtn: $<HTMLButtonElement>('export-json-btn'),
  importJsonInput: $<HTMLInputElement>('import-json-input'),
  importHashInput: $<HTMLTextAreaElement>('import-hash-input'),
  importHashBtn: $<HTMLButtonElement>('import-hash-btn'),
};

/** FNV-1a 32-bit 雜湊，用來把不同課表的本機勾選鍵縮短且避免碰撞 */
function hashString(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/** 建立尚未帶 #set= 時顯示的示範週課表，直接沿用 PRESET_SONGS 降低維護成本 */
function buildSampleSetlist(): SetlistV1 {
  const tips = [
    '先開「只看 1 & 5」建立身體脈動，再切到「Conga Tumbao」聽 4/4& 與 8/8& 雙擊。',
    '與上一首同名不同編曲，練習在人聲進來後仍守住 2-3 Son Clave。',
    '流行混音較滿，先降速到 0.75×，配合盲聽遮罩猜第 1 拍。',
    '若所在地區無法嵌入 YouTube，可改點「在 YouTube 觀看」或於 ClavePad 切換本機音檔。',
  ];
  const focuses = ['1-5', 'conga', 'son-clave', 'all'] as const;
  const rates = [0.75, 0.75, 0.85, 1];

  return {
    v: SETLIST_VERSION,
    kind: SETLIST_KIND,
    title: '示範週課表 · Conga Tumbao 與 Son Clave 暖身',
    teacher: '示範範本',
    dateLabel: 'PREVIEW',
    summary: '這是一份可互動的範例週課表。同學可以由上到下練習並打勾紀錄進度（只存在這台裝置）；點「在 ClavePad 開啟練習」就會直接跳到對應歌曲。',
    demoNote: '老師示範小提醒：正式發佈時，這裡可以附上課堂錄製的雲端 https:// 示範連結與重點時間點。',
    tracks: PRESET_SONGS.map((song, idx) => ({
      id: `sample-${idx + 1}`,
      vid: song.vid,
      title: song.title,
      focus: focuses[idx] || DEFAULT_FOCUS,
      note: tips[idx] || '',
      suggestedRate: rates[idx],
    })),
  };
}

/** 狀態集中管理，避免 DOM 成為唯一真相來源 */
const state: HandoutState = {
  activeMode: 'student',
  isSample: false,
  viewSetlist: null,
  // 用於隔離不同課表的 localStorage 打勾鍵
  viewStorageKey: `${DONE_STORAGE_PREFIX}sample`,
  doneIds: new Set<string>(),
  draft: buildSampleSetlist(),
  // 記錄已使用流水號以確保新增曲目 ID 穩定不衝突
  nextTrackSeq: 10,
  encodeTimer: 0,
  encodeSeq: 0,
  lastEncodedUrl: '',
  lastEncodedFits: true,
};

function say(msg: string): void {
  els.status.textContent = msg;
}

function showBuilderError(msg: string): void {
  if (!msg) {
    els.builderErrorBanner.hidden = true;
    els.builderErrorText.textContent = '';
    return;
  }
  els.builderErrorBanner.hidden = false;
  els.builderErrorText.textContent = msg;
}

/** 從本機儲存讀取當前課表的完成勾選集合 */
function loadDoneSet(storageKey: string): Set<string> {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === 'string'));
  } catch {
    return new Set();
  }
}

function saveDoneSet(storageKey: string, doneSet: Set<string>): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(Array.from(doneSet)));
  } catch {
    /* 私人瀏覽模式忽略儲存失敗 */
  }
}

/** 產生回到 ClavePad 主播放器的安全連結 */
function buildClavePadHref(track: SetlistTrack): string {
  if (typeof track.shareToken === 'string' && SHARE_TOKEN_RE.test(track.shareToken)) {
    return `./index.html#m=${track.shareToken}`;
  }
  const safeVid = parseYouTubeId(track.vid);
  return safeVid ? `./index.html?vid=${encodeURIComponent(safeVid)}` : './index.html';
}

/** 產生安全的 YouTube 外部觀看連結（經 HTTPS 白名單檢查） */
function buildSafeYouTubeHref(vid: string): string | null {
  const safeVid = parseYouTubeId(vid);
  if (!safeVid) return null;
  return parseSafeHttpsUrl(`https://www.youtube.com/watch?v=${encodeURIComponent(safeVid)}`);
}

/* ---------------- Tab 切換與鍵盤 roving tabindex ---------------- */

function switchMode(mode: 'student' | 'builder', { moveFocus = false } = {}): void {
  state.activeMode = mode;
  const isStudent = mode === 'student';

  els.tabStudent.setAttribute('aria-selected', String(isStudent));
  els.tabStudent.tabIndex = isStudent ? 0 : -1;
  els.tabBuilder.setAttribute('aria-selected', String(!isStudent));
  els.tabBuilder.tabIndex = isStudent ? -1 : 0;

  els.panelStudent.hidden = !isStudent;
  els.panelBuilder.hidden = isStudent;
  els.modeBadge.textContent = isStudent ? '學生練習檢視' : '老師組表模式';

  if (moveFocus) {
    (isStudent ? els.tabStudent : els.tabBuilder).focus();
  }

  if (!isStudent) {
    syncBuilderInputsFromDraft();
    renderBuilderTracks();
    void refreshSavedSongs();
    scheduleEncodeDraft(0);
  }
}

/* ---------------- 學生講義檢視渲染（全面使用 textContent） ---------------- */

function updateProgressUi(): void {
  const total = state.viewSetlist ? state.viewSetlist.tracks.length : 0;
  let done = 0;
  if (state.viewSetlist) {
    for (const track of state.viewSetlist.tracks) {
      if (state.doneIds.has(track.id)) done++;
    }
  }
  els.viewProgress.max = Math.max(1, total);
  els.viewProgress.value = done;
  els.viewProgressText.textContent = `已完成 ${done} / ${total} 首`;
}

function renderStudentView(): void {
  els.sampleBanner.hidden = !state.isSample;

  if (!state.viewSetlist) {
    els.studentHero.hidden = true;
    els.studentFooterActions.hidden = true;
    els.studentTrackList.replaceChildren();
    return;
  }

  const setlist = state.viewSetlist;
  els.studentHero.hidden = false;
  els.studentFooterActions.hidden = false;

  els.viewTitle.textContent = setlist.title;
  document.title = `${setlist.title} · ClavePad 週課表講義`;

  if (setlist.dateLabel) {
    els.viewDateBadge.hidden = false;
    els.viewDateBadge.textContent = setlist.dateLabel;
  } else {
    els.viewDateBadge.hidden = true;
  }

  if (setlist.teacher) {
    els.viewTeacherBadge.hidden = false;
    els.viewTeacherBadge.textContent = `老師：${setlist.teacher}`;
  } else {
    els.viewTeacherBadge.hidden = true;
  }

  els.viewTrackCountBadge.textContent = `共 ${setlist.tracks.length} 首`;

  if (setlist.summary) {
    els.viewSummary.hidden = false;
    els.viewSummary.textContent = setlist.summary;
  } else {
    els.viewSummary.hidden = true;
  }

  // 示範連結賦值前再次通過 https:// 白名單驗證
  const safeDemoUrl = setlist.demoUrl ? parseSafeHttpsUrl(setlist.demoUrl) : null;
  const hasDemo = Boolean(setlist.demoNote || safeDemoUrl);
  els.viewDemoBox.hidden = !hasDemo;
  if (hasDemo) {
    if (setlist.demoNote) {
      els.viewDemoNote.hidden = false;
      els.viewDemoNote.textContent = setlist.demoNote;
    } else {
      els.viewDemoNote.hidden = true;
    }

    if (safeDemoUrl) {
      els.viewDemoLinkRow.hidden = false;
      els.viewDemoLink.href = safeDemoUrl;
      els.viewDemoLink.rel = 'noopener noreferrer';
      try {
        els.viewDemoHost.textContent = new URL(safeDemoUrl).hostname;
      } catch {
        els.viewDemoHost.textContent = '';
      }
    } else {
      els.viewDemoLinkRow.hidden = true;
      els.viewDemoLink.removeAttribute('href');
    }
  }

  updateProgressUi();

  const items = setlist.tracks.map((track, idx) => {
    const isDone = state.doneIds.has(track.id);
    const li = document.createElement('li');
    li.className = `card track-card${isDone ? ' is-done' : ''}`;
    li.dataset.trackId = track.id;

    const head = document.createElement('div');
    head.className = 'track-card-head';

    const num = document.createElement('span');
    num.className = 'track-index';
    num.textContent = String(idx + 1).padStart(2, '0');
    num.setAttribute('aria-hidden', 'true');

    const main = document.createElement('div');
    main.className = 'track-main';

    const title = document.createElement('h3');
    title.className = 'track-title';
    title.textContent = track.title;

    const badges = document.createElement('div');
    badges.className = 'track-badges';

    const focusMeta = FOCUS_META[track.focus] || FOCUS_META[DEFAULT_FOCUS];
    const focusBadge = document.createElement('span');
    focusBadge.className = `badge ${focusMeta.badgeClass}`;
    focusBadge.textContent = focusMeta.label;
    badges.appendChild(focusBadge);

    if (track.suggestedRate !== undefined) {
      const rateBadge = document.createElement('span');
      rateBadge.className = 'badge badge-yt';
      rateBadge.textContent = `建議速度 ${track.suggestedRate}×`;
      badges.appendChild(rateBadge);
    }

    if (track.shareToken) {
      const mapBadge = document.createElement('span');
      mapBadge.className = 'badge badge-local';
      mapBadge.textContent = '附節拍／筆記共筆';
      badges.appendChild(mapBadge);
    }

    main.append(title, badges);
    head.append(num, main);
    li.appendChild(head);

    if (track.note) {
      const note = document.createElement('p');
      note.className = 'track-note';
      note.textContent = track.note;
      li.appendChild(note);
    }

    const footer = document.createElement('div');
    footer.className = 'track-footer';

    const checkId = `track-done-${idx}-${track.id.replace(/[^A-Za-z0-9_-]/g, '')}`;
    const checkLabel = document.createElement('label');
    checkLabel.className = 'done-check-label';
    checkLabel.htmlFor = checkId;

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = checkId;
    checkbox.checked = isDone;

    const checkText = document.createElement('span');
    checkText.textContent = isDone ? '已完成練習' : '標記為已完成';

    checkbox.addEventListener('change', () => {
      if (checkbox.checked) state.doneIds.add(track.id);
      else state.doneIds.delete(track.id);
      li.classList.toggle('is-done', checkbox.checked);
      checkText.textContent = checkbox.checked ? '已完成練習' : '標記為已完成';
      saveDoneSet(state.viewStorageKey, state.doneIds);
      updateProgressUi();
      say(checkbox.checked ? `已標記完成第 ${idx + 1} 首「${track.title}」。` : `已取消勾選第 ${idx + 1} 首「${track.title}」。`);
    });

    checkLabel.append(checkbox, checkText);

    const actions = document.createElement('div');
    actions.className = 'track-actions';

    const openLink = document.createElement('a');
    openLink.className = 'btn btn-primary';
    openLink.href = buildClavePadHref(track);
    openLink.textContent = '在 ClavePad 開啟練習';
    openLink.setAttribute('aria-label', `在 ClavePad 開啟練習：${track.title}`);
    actions.appendChild(openLink);

    const ytHref = buildSafeYouTubeHref(track.vid);
    if (ytHref) {
      const ytLink = document.createElement('a');
      ytLink.className = 'btn btn-subtle';
      ytLink.href = ytHref;
      ytLink.target = '_blank';
      ytLink.rel = 'noopener noreferrer';
      ytLink.textContent = 'YouTube 觀看';
      ytLink.setAttribute('aria-label', `在 YouTube 觀看（另開分頁）：${track.title}`);
      actions.appendChild(ytLink);
    }

    footer.append(checkLabel, actions);
    li.appendChild(footer);
    return li;
  });

  els.studentTrackList.replaceChildren(...items);
}

/* ---------------- 老師組表模式 ---------------- */

function syncBuilderInputsFromDraft(): void {
  els.bTitle.value = state.draft.title;
  els.bTeacher.value = state.draft.teacher;
  els.bDate.value = state.draft.dateLabel;
  els.bSummary.value = state.draft.summary;
  els.bDemoUrl.value = state.draft.demoUrl || '';
  els.bDemoNote.value = state.draft.demoNote;
  els.bDemoUrl.removeAttribute('aria-invalid');
  els.bTitle.removeAttribute('aria-invalid');
}

function readDraftMetaFromInputs(): void {
  state.draft.title = els.bTitle.value;
  state.draft.teacher = els.bTeacher.value;
  state.draft.dateLabel = els.bDate.value;
  state.draft.summary = els.bSummary.value;
  state.draft.demoNote = els.bDemoNote.value;
  const rawDemoUrl = els.bDemoUrl.value.trim();
  if (rawDemoUrl) state.draft.demoUrl = rawDemoUrl;
  else delete state.draft.demoUrl;
}

function clearValidationMarks(): void {
  els.bTitle.removeAttribute('aria-invalid');
  els.bDemoUrl.removeAttribute('aria-invalid');
  els.bAddInput.removeAttribute('aria-invalid');
}

function renderBuilderTracks(focusTarget: { id: string; dir: MoveDirection } | null = null): void {
  const tracks = state.draft.tracks;
  els.builderCountBadge.textContent = `${tracks.length} / ${MAX_SETLIST_TRACKS} 首`;

  if (tracks.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'handout-empty';
    empty.textContent = '目前還沒有曲目。請在上方貼上 YouTube 網址、#m= 分享連結，或點選本機已儲存的歌曲。';
    els.builderTrackList.replaceChildren(empty);
    return;
  }

  // 記錄各列移動按鈕索引，避免 closure 內賦值導致 TS 窄化失效
  const focusCandidates: Array<{ id: string; upBtn: HTMLButtonElement; downBtn: HTMLButtonElement }> = [];

  const cards = tracks.map((track, idx) => {
    const card = document.createElement('div');
    card.className = 'builder-track-card';
    card.dataset.trackId = track.id;

    const head = document.createElement('div');
    head.className = 'builder-track-head';

    const meta = document.createElement('div');
    meta.className = 'builder-track-meta';

    const num = document.createElement('span');
    num.className = 'track-index';
    num.textContent = String(idx + 1).padStart(2, '0');
    num.setAttribute('aria-hidden', 'true');

    const vidBadge = document.createElement('span');
    vidBadge.className = 'meta-mono';
    vidBadge.textContent = `YT: ${track.vid}`;

    meta.append(num, vidBadge);

    const controls = document.createElement('div');
    controls.className = 'builder-track-controls';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'btn btn-subtle';
    upBtn.textContent = '上移';
    upBtn.disabled = idx === 0;
    upBtn.setAttribute('aria-label', `將第 ${idx + 1} 首「${track.title}」上移`);
    upBtn.addEventListener('click', () => moveTrack(idx, idx - 1, 'up'));

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'btn btn-subtle';
    downBtn.textContent = '下移';
    downBtn.disabled = idx === tracks.length - 1;
    downBtn.setAttribute('aria-label', `將第 ${idx + 1} 首「${track.title}」下移`);
    downBtn.addEventListener('click', () => moveTrack(idx, idx + 1, 'down'));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-ghost';
    delBtn.textContent = '移除';
    delBtn.setAttribute('aria-label', `移除第 ${idx + 1} 首「${track.title}」`);
    delBtn.addEventListener('click', () => {
      tracks.splice(idx, 1);
      renderBuilderTracks();
      scheduleEncodeDraft(0);
      say(`已移除「${track.title}」。`);
    });

    focusCandidates.push({ id: track.id, upBtn, downBtn });

    controls.append(upBtn, downBtn, delBtn);
    head.append(meta, controls);
    card.appendChild(head);

    const titleField = document.createElement('div');
    titleField.className = 'field';
    const titleId = `bt-title-${idx}`;
    const titleLabel = document.createElement('label');
    titleLabel.htmlFor = titleId;
    titleLabel.textContent = '曲目標題';
    const titleInput = document.createElement('input');
    titleInput.id = titleId;
    titleInput.type = 'text';
    titleInput.maxLength = 200;
    titleInput.value = track.title;
    titleInput.addEventListener('input', () => {
      track.title = titleInput.value;
      scheduleEncodeDraft(180);
    });
    titleField.append(titleLabel, titleInput);
    card.appendChild(titleField);

    const row = document.createElement('div');
    row.className = 'builder-grid builder-grid-2';

    const focusField = document.createElement('div');
    focusField.className = 'field';
    const focusId = `bt-focus-${idx}`;
    const focusLabel = document.createElement('label');
    focusLabel.htmlFor = focusId;
    focusLabel.textContent = '練習濾鏡重點';
    const focusSelect = document.createElement('select');
    focusSelect.id = focusId;
    for (const key of ALLOWED_FOCUS) {
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = FOCUS_META[key].label;
      if (key === track.focus) opt.selected = true;
      focusSelect.appendChild(opt);
    }
    focusSelect.addEventListener('change', () => {
      const next = focusSelect.value as SetlistFocus;
      track.focus = ALLOWED_FOCUS.includes(next) ? next : DEFAULT_FOCUS;
      scheduleEncodeDraft(0);
    });
    focusField.append(focusLabel, focusSelect);

    const rateField = document.createElement('div');
    rateField.className = 'field';
    const rateId = `bt-rate-${idx}`;
    const rateLabel = document.createElement('label');
    rateLabel.htmlFor = rateId;
    rateLabel.textContent = '建議練習速度（選填）';
    const rateSelect = document.createElement('select');
    rateSelect.id = rateId;
    const currentRate = track.suggestedRate === undefined ? '' : String(track.suggestedRate);
    for (const optInfo of RATE_OPTIONS) {
      const opt = document.createElement('option');
      opt.value = optInfo.value;
      opt.textContent = optInfo.label;
      if (optInfo.value === currentRate) opt.selected = true;
      rateSelect.appendChild(opt);
    }
    rateSelect.addEventListener('change', () => {
      if (rateSelect.value) track.suggestedRate = Number(rateSelect.value);
      else delete track.suggestedRate;
      scheduleEncodeDraft(0);
    });
    rateField.append(rateLabel, rateSelect);

    row.append(focusField, rateField);
    card.appendChild(row);

    const noteField = document.createElement('div');
    noteField.className = 'field';
    const noteId = `bt-note-${idx}`;
    const noteLabel = document.createElement('label');
    noteLabel.htmlFor = noteId;
    noteLabel.textContent = '單曲練習提示（選填，最多 400 字）';
    const noteInput = document.createElement('textarea');
    noteInput.id = noteId;
    noteInput.rows = 2;
    noteInput.maxLength = 400;
    noteInput.value = track.note || '';
    noteInput.placeholder = '例如：循環 0:18–0:36，專心聽 4/4& open tone。';
    noteInput.addEventListener('input', () => {
      track.note = noteInput.value;
      scheduleEncodeDraft(180);
    });
    noteField.append(noteLabel, noteInput);
    card.appendChild(noteField);

    if (track.shareToken) {
      const tokenRow = document.createElement('div');
      tokenRow.className = 'builder-token-row';
      const tokenInfo = document.createElement('span');
      tokenInfo.textContent = `已內嵌 ClavePad 節拍／筆記共筆（${track.shareToken.length} 字元）`;
      const stripBtn = document.createElement('button');
      stripBtn.type = 'button';
      stripBtn.className = 'btn btn-ghost';
      stripBtn.textContent = '移除內嵌以縮短網址';
      stripBtn.addEventListener('click', () => {
        delete track.shareToken;
        renderBuilderTracks();
        scheduleEncodeDraft(0);
        say(`已移除「${track.title}」的內嵌共筆，保留 YouTube 連結開啟。`);
      });
      tokenRow.append(tokenInfo, stripBtn);
      card.appendChild(tokenRow);
    }

    return card;
  });

  els.builderTrackList.replaceChildren(...cards);
  // 重排後把焦點送回剛移動那首歌的控制按鈕，讓鍵盤使用者不會跳回頁首
  if (focusTarget) {
    const target = focusCandidates.find((item) => item.id === focusTarget.id);
    if (target) {
      const btn = focusTarget.dir === 'up'
        ? (target.upBtn.disabled ? target.downBtn : target.upBtn)
        : (target.downBtn.disabled ? target.upBtn : target.downBtn);
      btn.focus();
    }
  }
}

function moveTrack(fromIdx: number, toIdx: number, dir: MoveDirection): void {
  const tracks = state.draft.tracks;
  if (toIdx < 0 || toIdx >= tracks.length || fromIdx === toIdx) return;
  const [moved] = tracks.splice(fromIdx, 1);
  tracks.splice(toIdx, 0, moved);
  renderBuilderTracks({ id: moved.id, dir });
  scheduleEncodeDraft(0);
  say(`已將「${moved.title}」移至第 ${toIdx + 1} 首。`);
}

function buildShareBaseUrl(): string {
  return `${window.location.origin}${window.location.pathname}`;
}

function cancelScheduledEncode(): void {
  clearTimeout(state.encodeTimer);
  state.encodeTimer = 0;
}

function scheduleEncodeDraft(delayMs = 180): void {
  cancelScheduledEncode();
  state.encodeTimer = window.setTimeout(() => {
    state.encodeTimer = 0;
    void refreshEncodedUrl();
  }, delayMs);
}

/**
 * 立即驗證並重新編碼目前草稿網址。
 * 本次編碼完成且仍為最新 seq 時回傳完整網址；失敗或被新編碼取代則回傳 null。
 */
async function refreshEncodedUrl(): Promise<string | null> {
  const seq = ++state.encodeSeq;
  clearValidationMarks();
  readDraftMetaFromInputs();

  try {
    const encoded = await encodeSetlistPayload(state.draft);
    if (seq !== state.encodeSeq) return null;
    showBuilderError('');
    const fullUrl = `${buildShareBaseUrl()}${encoded.fullHash}`;
    state.lastEncodedUrl = fullUrl;
    state.lastEncodedFits = encoded.fitsUrl;

    els.builderUrlOutput.value = fullUrl;
    els.builderCharCount.textContent = `${encoded.charLength} 字元`;
    els.builderFitBadge.className = `badge ${encoded.fitsUrl ? 'badge-ok' : 'badge-warn'}`;
    els.builderFitBadge.textContent = encoded.fitsUrl
      ? `適合 LINE／WhatsApp 分享（上限 ${URL_SAFE_CHAR_LIMIT}）`
      : '超過建議長度，建議移除內嵌共筆或下載 .json';
    return fullUrl;
  } catch (err) {
    if (seq !== state.encodeSeq) return null;
    const message = err instanceof Error ? err.message : '週課表欄位格式無效。';
    state.lastEncodedUrl = '';
    state.lastEncodedFits = false;
    els.builderUrlOutput.value = '';
    els.builderCharCount.textContent = '尚未產生';
    els.builderFitBadge.className = 'badge badge-warn';
    els.builderFitBadge.textContent = '需要修正欄位';
    if (message.includes('demoUrl')) els.bDemoUrl.setAttribute('aria-invalid', 'true');
    if (message.includes('標題')) els.bTitle.setAttribute('aria-invalid', 'true');
    showBuilderError(message);
    return null;
  }
}

/** 從輸入文字擷取裸 token（供 #m= 連結與裸 z1./j1. 支援） */
function extractRawShareToken(input: string): string {
  let token = input.trim();
  const hashIdx = token.indexOf('#');
  if (hashIdx >= 0) token = token.slice(hashIdx + 1);
  if (token.startsWith('m=')) token = token.slice(2);
  else if (token.includes('&m=')) {
    const params = new URLSearchParams(token);
    token = params.get('m') || '';
  }
  return token;
}

async function addTrackFromSourceInput(rawInput: string): Promise<void> {
  if (state.draft.tracks.length >= MAX_SETLIST_TRACKS) {
    els.bAddInput.setAttribute('aria-invalid', 'true');
    showBuilderError(`每份週課表最多 ${MAX_SETLIST_TRACKS} 首曲目，請先移除舊曲目再新增。`);
    return;
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    els.bAddInput.setAttribute('aria-invalid', 'true');
    showBuilderError('請貼上 YouTube 網址、11 碼影片 ID 或 ClavePad #m=... 分享連結。');
    els.bAddInput.focus();
    return;
  }

  const looksLikeShare =
    trimmed.includes('#m=') ||
    trimmed.includes('&m=') ||
    trimmed.startsWith('m=') ||
    trimmed.startsWith('z1.') ||
    trimmed.startsWith('j1.');

  if (looksLikeShare) {
    try {
      const doc = await decodeSharePayload(trimmed);
      const vid = parseYouTubeId(doc.vid);
      if (!vid) {
        throw new Error('這份 #m= 共筆連結對應的是本機檔案或無效 YouTube ID，無法加入週課表。');
      }
      const rawToken = extractRawShareToken(trimmed);
      const newTrack: SetlistTrack = {
        id: `tr-${++state.nextTrackSeq}-${Date.now().toString(36).slice(-3)}`,
        vid,
        title: doc.title || `YouTube 影片 ${vid}`,
        focus: doc.claveType === 'rumba' ? 'rumba-clave' : DEFAULT_FOCUS,
        note: '',
      };
      if (els.bEmbedToken.checked && SHARE_TOKEN_RE.test(rawToken)) {
        newTrack.shareToken = rawToken;
      }
      // 非同步解碼期間若使用者連續送出，需再次檢查上限以免超過 12 首
      if (state.draft.tracks.length >= MAX_SETLIST_TRACKS) {
        els.bAddInput.setAttribute('aria-invalid', 'true');
        showBuilderError(`每份週課表最多 ${MAX_SETLIST_TRACKS} 首曲目，請先移除舊曲目再新增。`);
        return;
      }
      state.draft.tracks.push(newTrack);
      els.bAddInput.value = '';
      clearValidationMarks();
      showBuilderError('');
      renderBuilderTracks();
      scheduleEncodeDraft(0);
      say(`已從分享連結加入「${newTrack.title}」。`);
      return;
    } catch (err) {
      els.bAddInput.setAttribute('aria-invalid', 'true');
      showBuilderError(err instanceof Error ? err.message : '無法解析 #m= 分享連結。');
      return;
    }
  }

  const vid = parseYouTubeId(trimmed);
  if (!vid) {
    els.bAddInput.setAttribute('aria-invalid', 'true');
    showBuilderError('無法辨識 YouTube 網址或 11 碼影片 ID，請確認貼上的連結。');
    els.bAddInput.focus();
    return;
  }

  const preset = PRESET_SONGS.find((song) => song.vid === vid);
  const newTrack: SetlistTrack = {
    id: `tr-${++state.nextTrackSeq}-${Date.now().toString(36).slice(-3)}`,
    vid,
    title: preset ? preset.title : `YouTube 影片 ${vid}`,
    focus: DEFAULT_FOCUS,
    note: '',
  };
  state.draft.tracks.push(newTrack);
  els.bAddInput.value = '';
  clearValidationMarks();
  showBuilderError('');
  renderBuilderTracks();
  scheduleEncodeDraft(0);
  say(`已加入「${newTrack.title}」，可直接在下方調整標題與練習提示。`);
}

async function refreshSavedSongs(): Promise<void> {
  const keys = await listSavedKeys();
  const ytKeys = keys.filter((key) => key.startsWith('yt:'));

  if (ytKeys.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'field-hint';
    empty.textContent = '目前本機還沒有儲存過的 ClavePad YouTube 歌曲。可以先到主播放器編輯筆記，或直接貼上網址加入。';
    els.savedSongsList.replaceChildren(empty);
    return;
  }

  const buttons: HTMLButtonElement[] = [];
  for (const key of ytKeys.slice(0, 20)) {
    const rawDoc = await loadDocument(key);
    if (!rawDoc) continue;
    let validDoc: BeatMapDocument;
    try {
      validDoc = validateDocument(rawDoc);
    } catch {
      continue;
    }
    const vid = parseYouTubeId(validDoc.vid);
    if (!vid) continue;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-subtle';
    btn.textContent = `+ ${validDoc.title}`;
    btn.addEventListener('click', async () => {
      if (state.draft.tracks.length >= MAX_SETLIST_TRACKS) {
        showBuilderError(`每份週課表最多 ${MAX_SETLIST_TRACKS} 首曲目。`);
        return;
      }
      const track: SetlistTrack = {
        id: `tr-${++state.nextTrackSeq}-${Date.now().toString(36).slice(-3)}`,
        vid,
        title: validDoc.title,
        focus: validDoc.claveType === 'rumba' ? 'rumba-clave' : DEFAULT_FOCUS,
        note: '',
      };
      if (els.bEmbedToken.checked) {
        try {
          const encoded = await encodeSharePayload(validDoc, {
            includeBeatMap: true,
            includeTeacher: true,
            includeStudentIds: false,
          });
          track.shareToken = encoded.token;
        } catch {
          /* 若編碼失敗則僅帶入 YouTube vid */
        }
      }
      // 編碼共筆 token 為非同步，再次檢查上限以免連點超過 12 首
      if (state.draft.tracks.length >= MAX_SETLIST_TRACKS) {
        showBuilderError(`每份週課表最多 ${MAX_SETLIST_TRACKS} 首曲目。`);
        return;
      }
      state.draft.tracks.push(track);
      showBuilderError('');
      renderBuilderTracks();
      scheduleEncodeDraft(0);
      say(`已從本機儲存匯入「${track.title}」。`);
    });
    buttons.push(btn);
  }

  if (buttons.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'field-hint';
    empty.textContent = '找不到可匯入的有效 YouTube 共筆歌曲。';
    els.savedSongsList.replaceChildren(empty);
    return;
  }

  els.savedSongsList.replaceChildren(...buttons);
}

/* ---------------- 事件綁定 ---------------- */

function bindEvents(): void {
  const tabs = [els.tabStudent, els.tabBuilder];
  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      switchMode(tab === els.tabStudent ? 'student' : 'builder');
    });
    tab.addEventListener('keydown', (ev) => {
      let targetIdx = -1;
      const curIdx = tabs.indexOf(tab);
      if (ev.key === 'ArrowRight') targetIdx = (curIdx + 1) % tabs.length;
      else if (ev.key === 'ArrowLeft') targetIdx = (curIdx - 1 + tabs.length) % tabs.length;
      else if (ev.key === 'Home') targetIdx = 0;
      else if (ev.key === 'End') targetIdx = tabs.length - 1;
      if (targetIdx >= 0) {
        ev.preventDefault();
        switchMode(targetIdx === 0 ? 'student' : 'builder', { moveFocus: true });
      }
    });
  }

  els.bannerOpenBuilderBtn.addEventListener('click', () => switchMode('builder', { moveFocus: true }));
  els.errorOpenBuilderBtn.addEventListener('click', () => switchMode('builder', { moveFocus: true }));

  els.cloneToBuilderBtn.addEventListener('click', () => {
    if (!state.viewSetlist) return;
    state.draft = structuredClone(state.viewSetlist);
    switchMode('builder', { moveFocus: true });
    say('已將這份週課表載入編輯器，修改後即可產生新連結。');
  });

  els.resetProgressBtn.addEventListener('click', () => {
    state.doneIds.clear();
    saveDoneSet(state.viewStorageKey, state.doneIds);
    renderStudentView();
    say('已重設這份週課表的本機勾選紀錄。');
  });

  for (const input of [els.bTitle, els.bTeacher, els.bDate, els.bSummary, els.bDemoUrl, els.bDemoNote]) {
    input.addEventListener('input', () => {
      input.removeAttribute('aria-invalid');
      scheduleEncodeDraft(200);
    });
    input.addEventListener('blur', () => {
      scheduleEncodeDraft(0);
    });
  }

  els.builderAddForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    void addTrackFromSourceInput(els.bAddInput.value);
  });

  els.refreshSavedBtn.addEventListener('click', () => {
    void refreshSavedSongs();
    say('已重新讀取本機已儲存歌曲。');
  });

  els.copySetlistUrlBtn.addEventListener('click', async () => {
    // 複製前先取消尚未觸發的防抖編碼計時器，避免舊排程插隊使 seq 過期；
    // 並直接複製 refreshEncodedUrl() 回傳的新鮮網址，避免讀取過期或失效的 state.lastEncodedUrl。
    cancelScheduledEncode();
    const freshUrl = await refreshEncodedUrl();
    if (!freshUrl) return;
    try {
      await navigator.clipboard.writeText(freshUrl);
      say('已複製週課表分享連結！貼到 LINE 或 WhatsApp 即可直接點開。');
    } catch {
      els.builderUrlOutput.select();
      say('已全選連結，請手動複製（Ctrl/Cmd + C）。');
    }
  });

  els.previewStudentBtn.addEventListener('click', async () => {
    readDraftMetaFromInputs();
    try {
      const validated = validateSetlist(state.draft);
      const encoded = await encodeSetlistPayload(validated);
      state.isSample = false;
      state.viewSetlist = validated;
      state.viewStorageKey = `${DONE_STORAGE_PREFIX}${hashString(encoded.token)}`;
      state.doneIds = loadDoneSet(state.viewStorageKey);
      els.decodeErrorBanner.hidden = true;
      renderStudentView();
      switchMode('student', { moveFocus: true });
      say('正在預覽目前的週課表（已驗證）。');
    } catch (err) {
      showBuilderError(err instanceof Error ? err.message : '週課表欄位有誤，無法預覽。');
      say('請先修正編輯器中的錯誤欄位再預覽。');
    }
  });

  els.exportJsonBtn.addEventListener('click', () => {
    readDraftMetaFromInputs();
    try {
      const validated = validateSetlist(state.draft);
      const slug = (validated.dateLabel || 'weekly').replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 32) || 'weekly';
      const blob = new Blob([JSON.stringify(validated, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `clavepad-setlist-${slug}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showBuilderError('');
      say('已下載週課表 .json 備份檔。');
    } catch (err) {
      showBuilderError(err instanceof Error ? err.message : '週課表內容有誤，無法匯出 JSON。');
    }
  });

  els.importJsonInput.addEventListener('change', async () => {
    const file = els.importJsonInput.files?.[0];
    els.importJsonInput.value = '';
    if (!file) return;
    try {
      const parsed: unknown = JSON.parse(await file.text());
      const validated = validateSetlist(parsed);
      state.draft = structuredClone(validated);
      syncBuilderInputsFromDraft();
      renderBuilderTracks();
      scheduleEncodeDraft(0);
      showBuilderError('');
      say(`已匯入 JSON 週課表「${validated.title}」（${validated.tracks.length} 首）。`);
    } catch (err) {
      showBuilderError(err instanceof Error ? err.message : 'JSON 格式無效，無法匯入。');
    }
  });

  els.importHashBtn.addEventListener('click', async () => {
    try {
      const validated = await decodeSetlistPayload(els.importHashInput.value);
      state.draft = structuredClone(validated);
      els.importHashInput.value = '';
      syncBuilderInputsFromDraft();
      renderBuilderTracks();
      scheduleEncodeDraft(0);
      showBuilderError('');
      say(`已載入週課表「${validated.title}」至編輯器。`);
    } catch (err) {
      showBuilderError(err instanceof Error ? err.message : '無法解析 #set= 週課表連結。');
    }
  });
}

/* ---------------- 啟動入口 ---------------- */

async function init(): Promise<void> {
  bindEvents();

  const rawHash = window.location.hash;
  const hashParams = rawHash.replace(/^#/, '');
  // 僅在明確存在 set= 參數時解碼，避免 #reset=1 等子字串誤判成損毀的週課表連結
  if (hashParams.startsWith('set=') || hashParams.includes('&set=')) {
    try {
      const decoded = await decodeSetlistPayload(rawHash);
      const encodedToken = hashParams.split('&').find((p) => p.startsWith('set='))?.slice(4) || '';
      state.isSample = false;
      state.viewSetlist = decoded;
      state.draft = structuredClone(decoded);
      state.viewStorageKey = `${DONE_STORAGE_PREFIX}${hashString(encodedToken || JSON.stringify(decoded))}`;
      state.doneIds = loadDoneSet(state.viewStorageKey);
      els.decodeErrorBanner.hidden = true;
      renderStudentView();
      say(`已載入週課表「${decoded.title}」（共 ${decoded.tracks.length} 首）。`);
      return;
    } catch (err) {
      state.isSample = false;
      state.viewSetlist = null;
      els.decodeErrorBanner.hidden = false;
      els.decodeErrorText.textContent = `週課表連結無法讀取：${err instanceof Error ? err.message : '格式無效'}`;
      renderStudentView();
      say('週課表連結內容無效，請確認是否貼上完整網址。');
      return;
    }
  }

  // 無 #set= 參數時展示示範課表，讓學生／老師一眼看懂版型與用法
  const sample = buildSampleSetlist();
  state.isSample = true;
  state.viewSetlist = sample;
  state.draft = structuredClone(sample);
  state.viewStorageKey = `${DONE_STORAGE_PREFIX}sample-preview`;
  state.doneIds = loadDoneSet(state.viewStorageKey);
  renderStudentView();
  say('已載入示範週課表預覽。可點「老師組表模式」建立自己的週課表網址。');
}

void init();
