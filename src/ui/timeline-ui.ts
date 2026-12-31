/* 檔案用途：橫向 8 拍時間軸視覺帶控制器（樂句色塊、多軌筆記圓點、動作氣泡、Shift+Click 設循環與播放頭同步）。所在層：UI 控制器層。主要關聯：src/app.ts、src/timeline-bar.ts。 */

import { formatTimeMs } from '../beat-engine.js';
import type { BeatNote, NoteLayer } from '../share-codec.js';
import {
  buildTimelineModel,
  computeTimelineDurationMs,
  DEFAULT_CLUSTER_GAP_PCT,
  MAX_MARKER_SPACING_PCT,
  msToTimelinePct,
  pctToTimelineMs,
  resolveNoteLoopRange,
  type TimelineMarker,
} from '../timeline-bar.js';
import { TAG_LABELS, type AppElements, type AppState } from './dom.js';

export interface TimelineUiDeps {
  els: AppElements;
  state: AppState;
  getCurrentTimeMs: () => number;
  getPlayerDurationMs: () => number;
  getPresetDurationSec: () => number;
  seekToMs: (ms: number, opts?: { internal?: boolean }) => void;
  applyLoopRange: (aMs: number, bMs: number, message?: string) => void;
}

export function createTimelineUi(deps: TimelineUiDeps) {
  const { els, state } = deps;

  function getTimelineHitTargetPx(): number {
    return window.matchMedia?.('(pointer: coarse)').matches ? 44 : 24;
  }

  function getTimelineSpacingInfo(): { minSpacingPct: number; key: string } {
    const trackWidth = els.miniTimelineBar?.clientWidth || 0;
    const hitPx = getTimelineHitTargetPx();
    const minSpacingPct = trackWidth > 0
      ? Math.max(DEFAULT_CLUSTER_GAP_PCT, hitPx / trackWidth)
      : DEFAULT_CLUSTER_GAP_PCT;
    // 以夾緊後的 0.1% 精度搭配熱區尺寸分桶，避免 1px 抖動或軌道高度變化引發多餘重繪與 ResizeObserver 迴圈
    const clampedForKey = Math.min(MAX_MARKER_SPACING_PCT, minSpacingPct);
    const key = `${hitPx}:${Math.round(clampedForKey * 1000)}`;
    return { minSpacingPct, key };
  }

  function matchesSelectedTimelineNote(layerId: string, noteId: string): boolean {
    const sel = state.selectedTimelineNote;
    return Boolean(sel && sel.layerId === layerId && sel.noteId === noteId);
  }

  function findNoteInLayer(layerId: string, noteId: string): { layer: NoteLayer; note: BeatNote } | null {
    const layer = (state.doc?.layers || []).find((l) => l.id === layerId);
    if (!layer) return null;
    const note = layer.notes.find((n) => n.id === noteId);
    return note ? { layer, note } : null;
  }

  function syncTimelinePlayhead(timeMs: number): void {
    const pct = msToTimelinePct(timeMs, state.timelineDurationMs);
    if (Math.abs(pct - state.lastPlayheadPct) < 0.0002) return;
    state.lastPlayheadPct = pct;
    // 直接寫入 transform 留在 GPU 合成層，避免自訂變數觸發子層連鎖樣式重算
    els.timelinePlayhead.style.transform = `translateX(${(pct * 100).toFixed(4)}%)`;
  }

  function laneTopPct(lane: number, laneCount: number): number {
    if (laneCount <= 1) return 50;
    if (laneCount === 2) return lane === 0 ? 28 : 72;
    if (laneCount === 3) return lane === 0 ? 18 : lane === 1 ? 50 : 82;
    return ((lane + 0.5) / laneCount) * 100;
  }

  function syncTimelineMarkerSelectionUi(): void {
    for (const btn of els.timelineMarkers.querySelectorAll('.timeline-marker')) {
      const selected = matchesSelectedTimelineNote(
        btn.getAttribute('data-layer-id') || '',
        btn.getAttribute('data-note-id') || '',
      );
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-pressed', String(selected));
    }
  }

  function renderTimelineNoteRange(marker: TimelineMarker | null): void {
    if (!marker || marker.endPct === null || marker.endPct <= marker.startPct) {
      els.timelineNoteRange.hidden = true;
      return;
    }
    els.timelineNoteRange.hidden = false;
    els.timelineNoteRange.dataset.role = marker.role;
    els.timelineNoteRange.style.left = `${marker.startPct * 100}%`;
    els.timelineNoteRange.style.width = `${(marker.endPct - marker.startPct) * 100}%`;
  }

  function openTimelinePopover(marker: TimelineMarker): void {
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

  function closeTimelinePopover(restoreFocus = false): void {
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

  function formatNoteLoopMessage(note: { startMs: number; endMs?: number | null }, range: { aMs: number; bMs: number }): string {
    const isRanged = typeof note?.endMs === 'number' && Number.isFinite(note.endMs) && Math.round(note.endMs) > Math.round(note.startMs);
    const sourceLabel = isRanged ? '筆記區間' : '所屬樂句／預設 8 秒';
    return `已依${sourceLabel}設定 A-B 循環：${formatTimeMs(range.aMs)} → ${formatTimeMs(range.bMs)}`;
  }

  function renderTimelineBar(): void {
    if (!state.doc) return;
    const playerDur = deps.getPlayerDurationMs();
    state.lastKnownPlayerDurationMs = playerDur;
    const totalDurationMs = computeTimelineDurationMs(state.doc, playerDur, deps.getPresetDurationSec());
    state.timelineDurationMs = totalDurationMs;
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

    let selectedMarker: TimelineMarker | null = null;
    let focusTargetIndex = -1;
    const markerNodes = model.markers.map((marker, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isSelected = matchesSelectedTimelineNote(marker.layerId, marker.id);
      if (isSelected) selectedMarker = marker;
      if (focusedMarker && focusedMarker.layerId === marker.layerId && focusedMarker.noteId === marker.id) {
        focusTargetIndex = idx;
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
          if (!state.doc) return;
          const range = resolveNoteLoopRange(marker, state.doc, state.timelineDurationMs);
          state.selectedTimelineNote = { layerId: marker.layerId, noteId: marker.id };
          deps.applyLoopRange(range.aMs, range.bMs, formatNoteLoopMessage(marker, range));
          return;
        }
        deps.seekToMs(marker.startMs);
        openTimelinePopover(marker);
      });
      return btn;
    });
    els.timelineMarkers.replaceChildren(...markerNodes);

    // 先還原焦點再同步 popover 與播放頭，避免切歌或載入中繼資料後播放頭停在舊比例
    const focusTargetBtn = focusTargetIndex >= 0 ? markerNodes[focusTargetIndex] : null;
    if (focusTargetBtn) {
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

    syncTimelinePlayhead(deps.getCurrentTimeMs());
  }

  function maybeRefreshTimelineForDuration(): void {
    const nextDur = deps.getPlayerDurationMs();
    if (nextDur !== state.lastKnownPlayerDurationMs) {
      state.lastKnownPlayerDurationMs = nextDur;
      renderTimelineBar();
    }
  }

  function bindTimelineEvents(): void {
    els.miniTimelineBar.addEventListener('click', (ev) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest('.timeline-marker')) return;
      const rect = els.miniTimelineBar.getBoundingClientRect();
      const pct = (ev.clientX - rect.left) / Math.max(1, rect.width);
      const ms = pctToTimelineMs(pct, state.timelineDurationMs);
      closeTimelinePopover();
      deps.seekToMs(ms);
    });
    els.timelinePopoverClose.addEventListener('click', () => closeTimelinePopover(true));
    els.timelinePopoverLoopBtn.addEventListener('click', () => {
      if (!state.selectedTimelineNote || !state.doc) return;
      const found = findNoteInLayer(
        state.selectedTimelineNote.layerId,
        state.selectedTimelineNote.noteId,
      );
      if (!found) {
        closeTimelinePopover();
        return;
      }
      const range = resolveNoteLoopRange(found.note, state.doc, state.timelineDurationMs);
      deps.applyLoopRange(range.aMs, range.bMs, formatNoteLoopMessage(found.note, range));
    });
    document.addEventListener('click', (ev) => {
      if (els.timelinePopover.hidden) return;
      const target = ev.target as Node | null;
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
  }

  return {
    syncTimelinePlayhead,
    closeTimelinePopover,
    renderTimelineBar,
    maybeRefreshTimelineForDuration,
    bindTimelineEvents,
  };
}
