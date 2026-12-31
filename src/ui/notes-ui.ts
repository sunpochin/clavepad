/* 檔案用途：身份署名、老師打拍錨點工作區、三層共筆清單與一鍵即點即標控制器。所在層：UI 控制器層。主要關聯：src/app.ts、src/beat-engine.ts、src/quick-stamp.ts、src/storage.ts。 */

import {
  clampBpm,
  formatTimeMs,
  getSegmentBpm,
  normalizeAnchors,
  parseTimeString,
  type BeatAnchor,
  type ClaveDirection,
} from '../beat-engine.js';
import { buildInstantStampResult, decideTagChipAction } from '../quick-stamp.js';
import type { BeatNote, NoteLayer, NoteTag } from '../share-codec.js';
import { saveProfile } from '../storage.js';
import { TAG_LABELS, type AppElements, type AppState, type StatusApi } from './dom.js';

export interface NotesUiDeps {
  els: AppElements;
  state: AppState;
  status: StatusApi;
  getCurrentTimeMs: () => number;
  seekToMs: (ms: number, opts?: { internal?: boolean }) => void;
  applyLoopRange: (aMs: number, bMs: number, message?: string) => void;
  renderTimelineBar: () => void;
  renderClockFrame: (timeMs: number) => void;
  persistCurrentDoc: () => Promise<void>;
}

export function createNotesUi(deps: NotesUiDeps) {
  const { els, state, status: { say, sayWithUndo } } = deps;

  function renderIdentityUi(): void {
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
      const editingLayer = state.doc?.layers?.find((l) => l.id === state.editingNote?.layerId);
      if (editingLayer?.role === 'teacher') {
        // 切換為學生或鎖回老師層時中止老師筆記編輯，避免繞過唯讀保護
        state.editingNote = null;
        els.noteSubmitBtn.textContent = '加入筆記';
      }
    }
    if (!writingTeacher && state.lastInstantStamp) {
      const stampedLayer = state.doc?.layers?.find((l) => l.id === state.lastInstantStamp?.layerId);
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

  function updateAnchors(nextAnchors: BeatAnchor[], msg?: string): void {
    if (!state.doc) return;
    state.doc.anchors = normalizeAnchors(nextAnchors);
    state.lastCueKey = '';
    renderAnchorList();
    deps.renderTimelineBar();
    deps.renderClockFrame(deps.getCurrentTimeMs());
    void deps.persistCurrentDoc();
    if (msg) say(msg);
  }

  function tapDownbeat(): void {
    if (!state.doc) return;
    const ms = deps.getCurrentTimeMs();
    const anchors = normalizeAnchors(state.doc.anchors || []);
    const prevClave: ClaveDirection = anchors.at(-1)?.clave || '3-2';
    anchors.push({ ms, beats: 8, clave: prevClave });
    updateAnchors(anchors, `已在 ${formatTimeMs(ms, true)} 記下第 1 拍（8 拍區段，Clave ${prevClave}）。`);
  }

  function tapBridgeFour(): void {
    if (!state.doc) return;
    const ms = deps.getCurrentTimeMs();
    const anchors = normalizeAnchors(state.doc.anchors || []);
    if (anchors.length > 0 && anchors[anchors.length - 1].ms < ms) {
      const prev = anchors[anchors.length - 1];
      prev.beats = 4;
      const flipped: ClaveDirection = prev.clave === '2-3' ? '3-2' : '2-3';
      anchors.push({ ms, beats: 8, clave: flipped });
      updateAnchors(anchors, `已將前段標為 4 拍過門，並於 ${formatTimeMs(ms, true)} 翻轉 Clave 為 ${flipped}。`);
    } else {
      anchors.push({ ms, beats: 4, clave: '2-3' });
      updateAnchors(anchors, `已在 ${formatTimeMs(ms, true)} 記下 4 拍過門起點。`);
    }
  }

  function nudgeAnchor(idx: number, deltaMs: number): void {
    if (!state.doc) return;
    const anchors = normalizeAnchors(state.doc.anchors || []);
    if (!anchors[idx]) return;
    anchors[idx].ms = Math.max(0, anchors[idx].ms + deltaMs);
    updateAnchors(anchors, `已微調錨點 #${idx + 1} 至 ${formatTimeMs(anchors[idx].ms, true)}。`);
  }

  function toggleAnchorBeats(idx: number): void {
    if (!state.doc) return;
    const anchors = normalizeAnchors(state.doc.anchors || []);
    if (!anchors[idx]) return;
    anchors[idx].beats = anchors[idx].beats === 8 ? 4 : 8;
    updateAnchors(anchors, `錨點 #${idx + 1} 已改為 ${anchors[idx].beats} 拍。`);
  }

  function cycleAnchorClave(idx: number): void {
    if (!state.doc) return;
    const anchors = normalizeAnchors(state.doc.anchors || []);
    if (!anchors[idx]) return;
    const order: ClaveDirection[] = ['3-2', '2-3', 'none'];
    const next = order[(order.indexOf(anchors[idx].clave) + 1) % order.length];
    anchors[idx].clave = next;
    updateAnchors(anchors, `錨點 #${idx + 1} Clave 已設為 ${next}。`);
  }

  function removeAnchor(idx: number): void {
    if (!state.doc) return;
    const anchors = normalizeAnchors(state.doc.anchors || []);
    anchors.splice(idx, 1);
    updateAnchors(anchors, '已刪除錨點。');
  }

  function renderAnchorList(): void {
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
      jump.addEventListener('click', () => deps.seekToMs(anchor.ms));

      const bpm = getSegmentBpm(anchors, idx);
      const meta = document.createElement('span');
      meta.className = 'meta-mono';
      meta.textContent = `  #${idx + 1} · ${anchor.beats} 拍 · ${anchor.clave}${bpm ? ` · ~${bpm} BPM` : ''}`;
      left.append(jump, meta);

      const actions = document.createElement('div');
      actions.className = 'anchor-row-actions';

      const makeMini = (label: string, onClick: () => void) => {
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

  function renderLayerFilterOptions(): void {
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

  function getFlattenedFilteredNotes(): Array<{ layer: NoteLayer; note: BeatNote }> {
    const layers = state.doc?.layers || [];
    const items: Array<{ layer: NoteLayer; note: BeatNote }> = [];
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

  function renderTagPicker(): void {
    for (const btn of els.noteTagPicker.querySelectorAll('.tag-chip')) {
      btn.setAttribute('aria-pressed', String(btn.getAttribute('data-tag') === state.selectedTag));
    }
  }

  function renderNotesList(activeTimeMs = deps.getCurrentTimeMs()): void {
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
      jump.addEventListener('click', () => deps.seekToMs(note.startMs));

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
        const endMs = note.endMs;
        const loopBtn = document.createElement('button');
        loopBtn.type = 'button';
        loopBtn.className = 'mini-btn';
        loopBtn.textContent = '循環這段';
        loopBtn.addEventListener('click', () => {
          deps.applyLoopRange(note.startMs, endMs, `已設定 A-B 循環：${formatTimeMs(note.startMs)} → ${formatTimeMs(endMs)}`);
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
          deps.renderTimelineBar();
          void deps.persistCurrentDoc();
          say('已刪除該則筆記。');
        });
        actions.append(editBtn, delBtn);
      }

      li.append(head, body, actions);
      return li;
    });

    els.notesList.replaceChildren(...cards);
  }

  function getOrCreateWritableLayer(): NoteLayer {
    const doc = state.doc!;
    const writeTeacher = state.profile.role === 'teacher' && state.unlockTeacher;
    const targetId = writeTeacher ? 'teacher-default' : 'student-local';
    let targetLayer = doc.layers.find((l) => l.id === targetId);
    if (!targetLayer) {
      targetLayer = {
        id: targetId,
        role: writeTeacher ? 'teacher' : 'student',
        author: writeTeacher ? (state.profile.author || '老師') : (state.profile.author || '我'),
        notes: [],
      };
      doc.layers.push(targetLayer);
    } else if (!writeTeacher) {
      targetLayer.author = state.profile.author || '我';
    }
    return targetLayer;
  }

  function triggerStampPulse(noteId: string): void {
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
  }

  function stampInstantNote(tag: NoteTag): void {
    if (!state.doc) return;
    const startMs = deps.getCurrentTimeMs();
    // 刻意與表單的 state.selectedTag 分離且不重繪 tag picker，避免覆寫草稿分類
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
    deps.renderTimelineBar();
    triggerStampPulse(newNote.id);
    void deps.persistCurrentDoc();

    const layerHint = targetLayer.role === 'teacher' ? '老師層' : '我的筆記';
    sayWithUndo(`已秒標「${newNote.text}」於 ${formatTimeMs(startMs)}（${layerHint}）。`, newNote.text);
  }

  function undoLastInstantStamp(): void {
    const last = state.lastInstantStamp;
    state.lastInstantStamp = null;
    if (!last || !state.doc) {
      say('目前沒有可復原的秒標。');
      return;
    }
    const layer = state.doc.layers.find((l) => l.id === last.layerId);
    if (layer && layer.role === 'teacher' && !(state.profile.role === 'teacher' && state.unlockTeacher)) {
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
    deps.renderTimelineBar();
    if (layer && layer.notes.length < beforeCount) {
      void deps.persistCurrentDoc();
      say('已復原剛剛的秒標。');
    } else {
      say('找不到該筆秒標（可能已被刪除）。');
    }
  }

  function bindNotesEvents(): void {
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
        deps.renderTimelineBar();
        void deps.persistCurrentDoc();
      }
      renderIdentityUi();
    });
    els.unlockTeacherCheckbox.addEventListener('change', () => {
      state.unlockTeacher = els.unlockTeacherCheckbox.checked;
      renderIdentityUi();
      renderNotesList();
    });

    els.tapDownbeatBtn.addEventListener('click', tapDownbeat);
    els.tapBridgeBtn.addEventListener('click', tapBridgeFour);
    els.quickGridBtn.addEventListener('click', () => {
      if (!state.doc) return;
      const startMs = deps.getCurrentTimeMs();
      const bpm = clampBpm(Number(els.fallbackBpmInput.value) || state.doc.fallbackBpm || 180);
      const phraseMs = (8 * 60_000) / bpm;
      const anchors = normalizeAnchors(state.doc.anchors || []);
      const dir: ClaveDirection = anchors.at(-1)?.clave || '3-2';
      for (let i = 0; i < 4; i++) {
        anchors.push({ ms: Math.round(startMs + i * phraseMs), beats: 8, clave: dir });
      }
      state.doc.fallbackBpm = bpm;
      updateAnchors(anchors, `已從 ${formatTimeMs(startMs)} 依 ${bpm} BPM 鋪設 4 句起點，可再用 ±50ms 微調。`);
    });
    els.clearAnchorsBtn.addEventListener('click', () => updateAnchors([], '已清空所有節拍錨點。'));
    els.claveTypeSelect.addEventListener('change', () => {
      if (!state.doc) return;
      state.doc.claveType = els.claveTypeSelect.value === 'rumba' ? 'rumba' : 'son';
      state.lastPaintedStep = -2;
      deps.renderClockFrame(deps.getCurrentTimeMs());
      void deps.persistCurrentDoc();
    });
    els.fallbackBpmInput.addEventListener('change', () => {
      if (!state.doc) return;
      state.doc.fallbackBpm = clampBpm(Number(els.fallbackBpmInput.value));
      els.fallbackBpmInput.value = String(state.doc.fallbackBpm);
      deps.renderTimelineBar();
      deps.renderClockFrame(deps.getCurrentTimeMs());
      void deps.persistCurrentDoc();
    });

    els.undoStampBtn.addEventListener('click', undoLastInstantStamp);
    els.grabTimeBtn.addEventListener('click', () => {
      els.noteStartInput.value = formatTimeMs(deps.getCurrentTimeMs());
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
        const tag = (chip.getAttribute('data-tag') || 'tip') as NoteTag;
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
      if (!state.doc) return;
      const startMs = els.noteStartInput.value.trim()
        ? parseTimeString(els.noteStartInput.value)
        : deps.getCurrentTimeMs();
      if (startMs === null) {
        say('起點時間格式無效，請輸入如 0:12.5 或 12.5。');
        return;
      }
      const endRaw = els.noteEndInput.value.trim();
      let endMs: number | undefined;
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
        const targetLayer = state.doc.layers.find((l) => l.id === state.editingNote?.layerId);
        const targetNote = targetLayer?.notes.find((n) => n.id === state.editingNote?.noteId);
        if (targetLayer && targetNote) {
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
        const newNote: BeatNote = {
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
      deps.renderTimelineBar();
      void deps.persistCurrentDoc();
    });

    els.layerFilterSelect.addEventListener('change', () => {
      state.layerFilter = els.layerFilterSelect.value;
      renderNotesList();
      deps.renderTimelineBar();
    });
    els.tagFilterSelect.addEventListener('change', () => {
      state.tagFilter = els.tagFilterSelect.value;
      renderNotesList();
      deps.renderTimelineBar();
    });
  }

  return {
    renderIdentityUi,
    renderAnchorList,
    renderLayerFilterOptions,
    renderTagPicker,
    renderNotesList,
    tapDownbeat,
    tapBridgeFour,
    stampInstantNote,
    bindNotesEvents,
  };
}
