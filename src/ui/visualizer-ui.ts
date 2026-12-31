/* 檔案用途：視覺化控制器（16 格半拍網格、8 拍腳步對照、60fps 時鐘繪製、盲聽毛玻璃、免影片試聽與輕量提示音設定）。所在層：UI 控制器層。主要關聯：src/app.ts、src/beat-engine.ts、src/footwork.ts、src/audio-cue.ts。 */

import {
  clampBpm,
  evaluateBeatPosition,
  formatTimeMs,
  getAccentMap,
  getSegmentBpm,
  normalizeAnchors,
  type AccentFilter,
  type ClaveDirection,
} from '../beat-engine.js';
import type { AudioCueEngine } from '../audio-cue.js';
import { FOOTWORK_MODES, getFootworkLegend, getFootworkMap, type FootworkMode } from '../footwork.js';
import type { PracticeSessionEvent, PracticeSessionFSM } from '../practice-automation.js';
import { QUICK_SPEED_PRESETS } from '../speed-control.js';
import { saveProfile } from '../storage.js';
import { FILTER_LEGENDS, findNoteById, type AppElements, type AppState, type StatusApi } from './dom.js';

export interface VisualizerUiDeps {
  els: AppElements;
  state: AppState;
  status: StatusApi;
  cueEngine: AudioCueEngine;
  practiceFsm: PracticeSessionFSM;
  smoothClock: {
    read: (nowPerf: number) => number;
    sync: (reportedMs: number, nowPerf: number, rate: number) => number;
  };
  getCurrentTimeMs: () => number;
  getTrackDurationMs: () => number;
  getLocalBpmAtMs: (ms: number) => number;
  getYouTubeCurrentTimeMs: () => number;
  syncTimelinePlayhead: (timeMs: number) => void;
  renderLoopReadout: () => void;
  updateLoopPlayhead: (timeMs: number, durationMs: number) => void;
  renderPracticeUi: (perfNow?: number) => void;
  dispatchPractice: (event: PracticeSessionEvent, opts?: { render?: boolean }) => { skipSync: boolean; seekedTargetMs: number | null };
  cancelPracticeRest: (reason?: 'manual' | 'seek' | 'drift' | 'silent', opts?: { clearSeekGuard?: boolean }) => void;
  togglePlayPause: () => void;
}

export function createVisualizerUi(deps: VisualizerUiDeps) {
  const { els, state, status: { say }, cueEngine, practiceFsm, smoothClock } = deps;
  let stopPreviewFn: (() => void) | null = null;

  function renderBeatGrid(activeStep = -1, claveDir: ClaveDirection = '3-2'): void {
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

  function renderFootworkRow(activeStep = -1, phraseBeats = 8): void {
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

  function renderFootworkMeta(): void {
    const rawMode = state.profile.footworkMode || 'off';
    const mode: FootworkMode = FOOTWORK_MODES.includes(rawMode) ? rawMode : 'off';
    for (const btn of document.querySelectorAll('.footwork-btn')) {
      const m = btn.getAttribute('data-footwork');
      btn.setAttribute('aria-pressed', String(m === mode));
    }
    els.footworkGuide.hidden = mode === 'off';
    els.footworkLegendText.textContent = getFootworkLegend(mode);
  }

  function renderVisualizerMeta(): void {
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

  function invalidateClockDisplayCache(): void {
    // 重置為 null（而非 ''）才能保證像「清除越界提示為 ''」這類狀態變化在下一幀一定會重寫 DOM
    state.lastClockText = null;
    state.lastClaveBadge = null;
    state.lastBpmText = null;
    state.lastPhraseText = null;
    state.lastRangeHint = null;
    state.lastBigBeat = null;
    state.lastBigBeatClass = null;
    state.lastNoteEvalMs = null;
    state.lastPaintedStep = -2;
    state.lastPaintedPhraseBeats = -1;
  }

  function renderClockFrame(timeMs: number): void {
    const timeText = formatTimeMs(timeMs);
    if (timeText !== state.lastClockText) {
      state.lastClockText = timeText;
      els.currentTimeOut.textContent = timeText;
    }
    if (!state.doc) return;
    deps.syncTimelinePlayhead(timeMs);

    const durationMs = deps.getTrackDurationMs();
    if (durationMs !== state.lastTrimDurationMs) {
      deps.renderLoopReadout();
    } else {
      deps.updateLoopPlayhead(timeMs, durationMs);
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
      const activeIds: string[] = [];
      for (const card of els.notesList.querySelectorAll('.note-card')) {
        const id = card.getAttribute('data-note-id');
        const found = findNoteById(state.doc, id);
        if (!found || !id) continue;
        const hit = timeMs >= found.note.startMs && timeMs <= (found.note.endMs ?? found.note.startMs + 2500);
        if (card.classList.contains('is-active') !== hit) {
          card.classList.toggle('is-active', hit);
        }
        if (hit) activeIds.push(id);
      }
      state.lastActiveNoteIds = activeIds.join(',');
    }
  }

  function startLoop(): void {
    if (state.rafId) return;
    const tick = (perfNow: number) => {
      let timeMs = 0;
      let ytReportedMs = NaN;
      if (state.mode === 'local') {
        timeMs = Math.round((els.localPlayer.currentTime || 0) * 1000);
      } else if (state.ytReady && state.ytPlayer?.getCurrentTime) {
        ytReportedMs = deps.getYouTubeCurrentTimeMs();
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

      const loop = state.doc?.loop;
      const localBpm = loop && loop.aMs !== null ? deps.getLocalBpmAtMs(loop.aMs) : clampBpm(state.doc?.fallbackBpm || 180);
      const wasResting = practiceFsm.isResting();
      const { seekedTargetMs } = deps.dispatchPractice({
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
        deps.renderPracticeUi(perfNow);
      }

      if (!cueEngine.isPreviewing()) {
        renderClockFrame(timeMs);
      }
      state.rafId = requestAnimationFrame(tick);
    };
    state.rafId = requestAnimationFrame(tick);
  }

  function stopPatternPreview(): void {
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
      renderClockFrame(deps.getCurrentTimeMs());
    }
  }

  function togglePatternPreview(): void {
    deps.cancelPracticeRest();
    if (cueEngine.isPreviewing()) {
      stopPatternPreview();
      return;
    }
    if (state.isPlaying) {
      deps.togglePlayPause();
    }
    const anchors = normalizeAnchors(state.doc?.anchors || []);
    const previewBpm = getSegmentBpm(anchors, 0) || state.doc?.fallbackBpm || 180;
    const previewClave: ClaveDirection = anchors[0]?.clave && anchors[0].clave !== 'none' ? anchors[0].clave : '3-2';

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
        renderClockFrame(deps.getCurrentTimeMs());
      },
    });
  }

  function startPeek(): void {
    if (!state.blindEnabled) return;
    state.peeking = true;
    els.blindVeil.classList.add('is-peeking');
  }

  function endPeek(): void {
    state.peeking = false;
    els.blindVeil.classList.remove('is-peeking');
  }

  function handleVisibilityHidden(): void {
    const wasPreviewing = Boolean(stopPreviewFn || cueEngine.isPreviewing());
    cueEngine.suspend();
    if (wasPreviewing) {
      // suspend() 只停止計時器而不會觸發 onStop，因此必須手動重設試聽按鈕狀態並清空 stopPreviewFn
      stopPreviewFn = null;
      els.patternPreviewBtn.setAttribute('aria-pressed', 'false');
      els.patternPreviewBtn.textContent = '試聽拍型';
    }
    invalidateClockDisplayCache();
  }

  function bindVisualizerEvents(): void {
    for (const btn of document.querySelectorAll('.filter-btn')) {
      btn.addEventListener('click', () => {
        const f = (btn.getAttribute('data-filter') || 'conga') as AccentFilter;
        state.filter = f;
        state.lastPaintedStep = -2;
        renderVisualizerMeta();
        renderClockFrame(deps.getCurrentTimeMs());
      });
    }

    for (const btn of document.querySelectorAll('.footwork-btn')) {
      btn.addEventListener('click', () => {
        const m = (btn.getAttribute('data-footwork') || 'off') as FootworkMode;
        state.profile.footworkMode = FOOTWORK_MODES.includes(m) ? m : 'off';
        saveProfile(state.profile);
        state.lastPaintedStep = -2;
        renderFootworkMeta();
        if (!cueEngine.isPreviewing()) {
          renderClockFrame(deps.getCurrentTimeMs());
        } else {
          renderFootworkRow(state.lastPreviewStep, 8);
        }
        const label = state.profile.footworkMode === 'on1'
          ? 'LA On1'
          : state.profile.footworkMode === 'on2'
            ? 'NY On2'
            : '關閉';
        say(`已切換腳步對照：${label}。`);
      });
    }

    els.blindToggleBtn.addEventListener('click', () => {
      state.blindEnabled = !state.blindEnabled;
      state.peeking = false;
      renderVisualizerMeta();
      say(state.blindEnabled ? '盲聽練習已開啟：按住毛玻璃或 P 鍵可偷看答案。' : '已恢復顯示節拍視覺化。');
    });

    els.blindVeil.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      startPeek();
    });
    els.blindVeil.addEventListener('pointerup', endPeek);
    els.blindVeil.addEventListener('pointercancel', endPeek);
    els.blindVeil.addEventListener('pointerleave', endPeek);
    els.blindVeil.addEventListener('keydown', (ev) => {
      if (ev.code === 'Space' || ev.key === 'Enter') {
        ev.preventDefault();
        startPeek();
      }
    });
    els.blindVeil.addEventListener('keyup', (ev) => {
      if (ev.code === 'Space' || ev.key === 'Enter') endPeek();
    });

    els.patternPreviewBtn.addEventListener('click', togglePatternPreview);
    els.audioCueToggle.addEventListener('change', () => {
      state.audioCueEnabled = els.audioCueToggle.checked;
      if (state.audioCueEnabled) cueEngine.unlock();
      state.lastCueKey = '';
      say(state.audioCueEnabled ? '已開啟輕量提示音（會配合目前濾鏡敲響）。' : '已關閉提示音。');
    });
    els.audioCueVolume.addEventListener('input', () => {
      // 滑桿範圍為 0–100，但 AudioCueEngine 期望 0–1 線性音量
      cueEngine.setVolume(Number(els.audioCueVolume.value) / 100);
    });
    els.audioCueOffset.addEventListener('input', () => {
      state.audioCueOffsetMs = Number(els.audioCueOffset.value) || 0;
      els.audioCueOffsetOut.textContent = `${state.audioCueOffsetMs > 0 ? '+' : ''}${state.audioCueOffsetMs} ms`;
    });
  }

  return {
    renderBeatGrid,
    renderFootworkRow,
    renderFootworkMeta,
    renderVisualizerMeta,
    invalidateClockDisplayCache,
    renderClockFrame,
    startLoop,
    stopPatternPreview,
    startPeek,
    endPeek,
    handleVisibilityHidden,
    bindVisualizerEvents,
  };
}
