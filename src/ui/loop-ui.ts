/* 檔案用途：A-B 循環微調、時間碼輸入、練習自動化設定與多組循環區間書籤控制器。所在層：UI 控制器層。主要關聯：src/app.ts、src/store.ts、src/loop-trim.ts、src/loop-sections.ts。 */

import { formatTimeMs, normalizeAnchors } from '../beat-engine.js';
import {
  createLoopSection,
  exportLoopSectionsJson,
  importLoopSectionsJson,
  MAX_LOOP_SECTIONS,
  MAX_SECTION_NAME_LENGTH,
  mergeLoopSections,
  moveLoopSection,
  removeLoopSection,
  renameLoopSection,
  saveLoopSections,
} from '../loop-sections.js';
import {
  expandLoopByOnePhrase,
  formatTimeCentis,
  MIN_LOOP_GAP_MS,
  msToTrackRatio,
  nudgeLoopPoint,
  parseTimecodeMs,
  ratioToTrackMs,
  snapPointToNearestAnchor,
} from '../loop-trim.js';
import {
  formatPracticeBadge,
  type LeadInMode,
  type PracticeSessionEvent,
  type PracticeSessionFSM,
} from '../practice-automation.js';
import type { BeatMapDocument } from '../share-codec.js';
import { formatSpeedLabel, resolveAppliedSpeed } from '../speed-control.js';
import type { ClaveStore } from '../store.js';
import type { AppElements, AppState, StatusApi } from './dom.js';

export interface LoopUiDeps {
  els: AppElements;
  state: AppState;
  status: StatusApi;
  store: ClaveStore<BeatMapDocument>;
  practiceFsm: PracticeSessionFSM;
  getCurrentTimeMs: () => number;
  getTrackDurationMs: () => number;
  getLoopStartTargetMs: (aMs: number) => { leadInMs: number; seekTargetMs: number };
  seekToMs: (ms: number, opts?: { internal?: boolean }) => void;
  applySpeed: (requestedRate: number, announce?: boolean) => void;
  dispatchPractice: (event: PracticeSessionEvent, opts?: { render?: boolean }) => { skipSync: boolean; seekedTargetMs: number | null };
  cancelPracticeRest: (reason?: 'manual' | 'seek' | 'drift' | 'silent', opts?: { clearSeekGuard?: boolean }) => void;
  skipRestNow: () => void;
}

export function createLoopUi(deps: LoopUiDeps) {
  const { els, state, status: { say }, store, practiceFsm } = deps;

  function renderPracticeSummaryMeta(): void {
    const cfg = state.practiceConfig;
    const parts: string[] = [];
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

  function renderPracticeUi(perfNow = performance.now()): void {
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

  function updateLoopPlayhead(timeMs: number, durationMs: number): void {
    const pct = `${(msToTrackRatio(timeMs, durationMs) * 100).toFixed(2)}%`;
    if (pct !== state.lastTrimPlayheadPct) {
      state.lastTrimPlayheadPct = pct;
      els.loopTrimPlayhead.style.left = pct;
    }
  }

  function renderLoopReadout(): void {
    const loop = state.doc?.loop || { aMs: null, bMs: null };
    const aTxt = loop.aMs !== null ? formatTimeMs(loop.aMs) : '—';
    const bTxt = loop.bMs !== null ? formatTimeMs(loop.bMs) : '—';
    els.loopReadout.textContent = loop.aMs !== null || loop.bMs !== null ? `${aTxt} → ${bTxt}` : '未設區間';
    els.toggleLoopBtn.setAttribute('aria-pressed', String(state.loopEnabled));
    els.toggleLoopBtn.textContent = state.loopEnabled ? '循環開' : '循環關';

    const durationMs = deps.getTrackDurationMs();
    state.lastTrimDurationMs = durationMs;

    // 使用者正在輸入時間碼時絕不覆寫欄位，避免打斷輸入或游標跳回結尾；
    // 程式同步欄位時一併清除 dirty，避免聚焦後未修改直接失焦就把截斷顯示寫回覆蓋原值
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

    const aRatio = aUnset ? 0 : msToTrackRatio(loop.aMs!, durationMs);
    const bRatio = bUnset ? 1 : msToTrackRatio(loop.bMs!, durationMs);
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
    els.loopFlagA.setAttribute('aria-valuetext', aUnset ? '未設定' : formatTimeCentis(loop.aMs!));
    els.loopFlagB.setAttribute('aria-valuemax', maxStr);
    els.loopFlagB.setAttribute('aria-valuenow', String(bUnset ? durationMs : loop.bMs));
    els.loopFlagB.setAttribute('aria-valuetext', bUnset ? '未設定' : formatTimeCentis(loop.bMs!));

    const hasValidRange = !aUnset && !bUnset && loop.bMs! > loop.aMs!;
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

    updateLoopPlayhead(deps.getCurrentTimeMs(), durationMs);
  }

  function applyLoopNudge(which: 'a' | 'b', deltaMs: number): void {
    if (!state.doc) return;
    const durationMs = deps.getTrackDurationMs();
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
    const val = next[field];
    say(`已微調循環 ${label} 點至 ${val !== null ? formatTimeCentis(val) : '未設定'}。`);
  }

  function snapLoopPointToAnchor(which: 'a' | 'b'): void {
    if (!state.doc) return;
    const anchors = normalizeAnchors(state.doc.anchors || []);
    if (anchors.length === 0) {
      say('目前沒有第 1 拍錨點，請先展開「老師打拍工作區」點幾個第 1 拍。');
      return;
    }
    const field = which === 'a' ? 'aMs' : 'bMs';
    const otherField = which === 'a' ? 'bMs' : 'aMs';
    const label = which === 'a' ? 'A' : 'B';
    const durationMs = deps.getTrackDurationMs();
    const baseMs = state.doc.loop[field] ?? deps.getCurrentTimeMs();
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

  function commitLoopInput(
    which: 'a' | 'b',
    inputEl: HTMLInputElement,
    { restoreOnInvalid = false }: { restoreOnInvalid?: boolean } = {},
  ): void {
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

    const durationMs = deps.getTrackDurationMs();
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
    if (clampedMs === currentMs) return;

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

  function applyLoopRange(aMs: number, bMs: number, message?: string): void {
    const { leadInMs, seekTargetMs } = deps.getLoopStartTargetMs(aMs);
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
    deps.seekToMs(seekTargetMs, { internal: true });
    if (message) {
      const leadNote = leadInMs > 0 ? `（含 ${(leadInMs / 1000).toFixed(1)}s 前導）` : '';
      say(`${message}${leadNote}`);
    }
  }

  function persistLoopSections(): boolean {
    return saveLoopSections(state.videoKey, state.loopSections);
  }

  function formatClaveHintLabel(hint: string): string {
    if (hint === '3-2') return '3-2 Clave';
    if (hint === '2-3') return '2-3 Clave';
    if (hint === 'none') return '無 Clave';
    return '';
  }

  function commitRenameSection(sectionId: string, rawNextName: string): void {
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

  function renderLoopSectionsList(): void {
    const sections = state.loopSections;
    els.loopSectionsCount.textContent = `${sections.length} 段`;

    if (sections.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'notes-empty';
      empty.textContent = '尚未儲存循環區間。先用 A／B 設好區間，再按「存為區間 (S)」就能用數字鍵 1–9 快切！';
      els.loopSectionsList.replaceChildren(empty);
      return;
    }

    let renameInputToFocus: HTMLInputElement | null = null;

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
    if (renameInputToFocus !== null) {
      (renameInputToFocus as HTMLInputElement).focus();
      (renameInputToFocus as HTMLInputElement).select();
    }
  }

  function activateLoopSection(index: number): void {
    const section = state.loopSections[index];
    if (!section || !state.doc) return;
    const { leadInMs, seekTargetMs } = deps.getLoopStartTargetMs(section.aMs);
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

    deps.applySpeed(section.rate, false);
    deps.seekToMs(seekTargetMs, { internal: true });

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

  function saveCurrentLoopSection(): void {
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
          claveHint: els.loopSectionClaveSelect.value as '' | '3-2' | '2-3' | 'none',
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

  function bindLoopEvents(): void {
    els.setABtn.addEventListener('click', () => {
      if (!state.doc) return;
      const ms = deps.getCurrentTimeMs();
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
      if (!state.doc) return;
      deps.cancelPracticeRest();
      const ms = deps.getCurrentTimeMs();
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
      if (!state.doc) return;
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
      if (aMs === null || bMs === null) return;
      const { leadInMs, seekTargetMs } = deps.getLoopStartTargetMs(aMs);
      const currentMs = deps.getCurrentTimeMs();
      if (currentMs < seekTargetMs || currentMs >= bMs) {
        deps.cancelPracticeRest('silent', { clearSeekGuard: true });
        deps.seekToMs(seekTargetMs, { internal: true });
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

    els.practiceLeadInSelect.addEventListener('change', () => {
      state.practiceConfig.leadInMode = (els.practiceLeadInSelect.value || '0') as LeadInMode;
      renderPracticeUi();
    });
    els.practiceRestSelect.addEventListener('change', () => {
      state.practiceConfig.restSec = Math.max(0, Number(els.practiceRestSelect.value) || 0);
      renderPracticeUi();
    });
    els.skipRestBtn.addEventListener('click', deps.skipRestNow);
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
      deps.dispatchPractice({ type: 'RESET_REPS', cancelRest: true });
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

    els.loopTrimTrack.addEventListener('click', (ev) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest('.loop-flag')) return;
      const rect = els.loopTrimTrack.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = (ev.clientX - rect.left) / rect.width;
      deps.seekToMs(ratioToTrackMs(ratio, deps.getTrackDurationMs()));
    });

    const bindLoopFlag = (flagEl: HTMLButtonElement, which: 'a' | 'b') => {
      let trackRect: DOMRect | null = null;
      let dragDurationMs = 0;
      let didMove = false;
      let activePointerId: number | null = null;

      const field = which === 'a' ? 'aMs' : 'bMs';
      const label = which === 'a' ? 'A' : 'B';

      const finishDrag = () => {
        if (activePointerId === null) return;
        activePointerId = null;
        trackRect = null;
        state.draggingLoopFlag = null;
        flagEl.classList.remove('is-dragging');
        const committedVal = state.doc?.loop?.[field];
        if (didMove && state.doc && committedVal !== null && committedVal !== undefined) {
          didMove = false;
          const hadActiveSection = state.activeSectionId !== null;
          store.setLoop(state.doc.loop, {
            reason: 'drag-end',
            cancelRest: true,
            clearActiveSection: true,
            renderSections: hadActiveSection,
            persist: true,
          });
          say(`已拖曳循環 ${label} 點至 ${formatTimeCentis(committedVal)}。`);
        } else {
          didMove = false;
        }
      };

      flagEl.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 || !state.doc) return;
        ev.preventDefault();
        ev.stopPropagation();
        deps.cancelPracticeRest();
        flagEl.focus({ preventScroll: true });
        trackRect = els.loopTrimTrack.getBoundingClientRect();
        dragDurationMs = deps.getTrackDurationMs();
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
        const step = ev.shiftKey ? 50 : ev.altKey ? 5000 : 1000;
        const deltaMs = ev.key === 'ArrowLeft' ? -step : step;
        applyLoopNudge(which, deltaMs);
      });
    };

    bindLoopFlag(els.loopFlagA, 'a');
    bindLoopFlag(els.loopFlagB, 'b');

    const bindLoopInput = (inputEl: HTMLInputElement, which: 'a' | 'b') => {
      inputEl.dataset.dirty = '';
      inputEl.addEventListener('input', () => {
        inputEl.dataset.dirty = '1';
      });
      inputEl.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Enter') return;
        ev.preventDefault();
        if (ev.isComposing || ev.keyCode === 229) return;
        commitLoopInput(which, inputEl, { restoreOnInvalid: false });
        inputEl.dataset.dirty = '';
      });
      inputEl.addEventListener('blur', () => {
        if (inputEl.dataset.dirty !== '1') return;
        commitLoopInput(which, inputEl, { restoreOnInvalid: true });
      });
    };

    bindLoopInput(els.loopAInput, 'a');
    bindLoopInput(els.loopBInput, 'b');

    for (const btn of els.loopTrimPanel.querySelectorAll('[data-loop-target][data-delta-ms]')) {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-loop-target') === 'b' ? 'b' : 'a';
        const deltaMs = Number(btn.getAttribute('data-delta-ms')) || 0;
        applyLoopNudge(target, deltaMs);
      });
    }

    els.snapAAnchorBtn.addEventListener('click', () => snapLoopPointToAnchor('a'));
    els.snapBAnchorBtn.addEventListener('click', () => snapLoopPointToAnchor('b'));
    els.expandBPhraseBtn.addEventListener('click', () => {
      if (!state.doc) return;
      const durationMs = deps.getTrackDurationMs();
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

    els.loopSectionNameInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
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
        const notes: string[] = [];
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
  }

  return {
    renderPracticeUi,
    updateLoopPlayhead,
    renderLoopReadout,
    applyLoopRange,
    renderLoopSectionsList,
    activateLoopSection,
    saveCurrentLoopSection,
    bindLoopEvents,
  };
}
