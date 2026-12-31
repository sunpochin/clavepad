/* 檔案用途：播放器與歌曲載入控制器（YouTube IFrame / 本機媒體雙引擎、PracticeSessionFSM 副作用執行器、速度控制、切歌與社群 CC0 曲譜偵測）。所在層：UI 控制器層。主要關聯：src/app.ts、src/store.ts、src/practice-automation.ts、src/speed-control.ts。 */

import {
  clampBpm,
  evaluateBeatPosition,
  normalizeAnchors,
  parseYouTubeId,
} from '../beat-engine.js';
import { fetchCommunityBeatMap } from '../catalog.js';
import { loadLoopSections } from '../loop-sections.js';
import { resolveTrackDurationMs } from '../loop-trim.js';
import {
  computeEffectiveLeadInMs,
  computeLoopStartMs,
  type PracticeSessionEvent,
  type PracticeSessionEffect,
  type PracticeSessionFSM,
} from '../practice-automation.js';
import { validateDocument, type BeatMapDocument } from '../share-codec.js';
import { createBlankDocument, findPresetByVid, PRESET_SONGS } from '../songs.js';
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
  type AppliedSpeedResult,
} from '../speed-control.js';
import { loadDocument, saveDocument } from '../storage.js';
import type { ClaveStore } from '../store.js';
import {
  formatPracticeNotice,
  YT_ERRORS,
  type AppElements,
  type AppState,
  type AppWindow,
  type StatusApi,
  type YouTubePlayerEventLike,
  type YouTubePlayerLike,
} from './dom.js';

export interface PlayerControllerDeps {
  els: AppElements;
  state: AppState;
  status: StatusApi;
  store: ClaveStore<BeatMapDocument>;
  practiceFsm: PracticeSessionFSM;
  smoothClock: {
    read: (nowPerf: number) => number;
    reset: (ms: number) => void;
    sync: (reportedMs: number, nowPerf: number, rate: number) => number;
    setPlaying: (playing: boolean, nowPerf: number, rate: number) => void;
  };
  unlockAudioCue: () => void;
  stopPatternPreview: () => void;
  renderPracticeUi: (perfNow?: number) => void;
  renderLoopReadout: () => void;
  renderTimelineBar: () => void;
  maybeRefreshTimelineForDuration: () => void;
  renderClockFrame: (timeMs: number) => void;
  closeTimelinePopover: (restoreFocus?: boolean) => void;
  renderAllUi: () => void;
  openImportDialogWithDoc: (doc: BeatMapDocument) => void;
}

export function createPlayerController(deps: PlayerControllerDeps) {
  const {
    els,
    state,
    status: { say },
    store,
    practiceFsm,
    smoothClock,
  } = deps;
  const win = window as AppWindow;
  // 僅保留單一瀏覽器 setTimeout handle，其餘休息／守衛狀態皆由 PracticeSessionFSM 互斥管理
  let restTimerId = 0;

  function clearRestTimerHandle(): void {
    if (restTimerId) {
      window.clearTimeout(restTimerId);
      restTimerId = 0;
    }
  }

  function getYouTubeCurrentTimeMs(player: YouTubePlayerLike | null = state.ytPlayer): number {
    const rawYtSec = player?.getCurrentTime?.();
    return typeof rawYtSec === 'number' && Number.isFinite(rawYtSec) ? rawYtSec * 1000 : NaN;
  }

  function getCurrentTimeMs(): number {
    if (state.mode === 'local') {
      return Math.round((els.localPlayer.currentTime || 0) * 1000);
    }
    return Math.round(smoothClock.read(performance.now()));
  }

  function getPlayerDurationMs(): number {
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

  function getPresetDurationSec(): number {
    return state.doc?.vid ? findPresetByVid(state.doc.vid)?.durationSec || 0 : 0;
  }

  function getTrackDurationMs(): number {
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
    const presetDurationSec = getPresetDurationSec();
    return resolveTrackDurationMs(state.doc, playerDurationMs, presetDurationSec);
  }

  function getLocalBpmAtMs(ms: number): number {
    const pos = evaluateBeatPosition(state.doc, ms);
    return clampBpm(pos.localBpm || state.doc?.fallbackBpm || 180);
  }

  function getLoopStartTargetMs(aMs: number): { leadInMs: number; seekTargetMs: number } {
    const leadInMs = computeEffectiveLeadInMs(state.practiceConfig.leadInMode, getLocalBpmAtMs(aMs));
    return {
      leadInMs,
      seekTargetMs: computeLoopStartMs(aMs, leadInMs),
    };
  }

  function syncPlayButtonText(): void {
    els.playPauseBtn.textContent = state.isPlaying ? '暫停' : '播放';
  }

  function pauseActivePlayer(): void {
    if (state.mode === 'local') {
      els.localPlayer.pause();
    } else if (state.ytReady && state.ytPlayer?.pauseVideo) {
      state.ytPlayer.pauseVideo();
    }
    state.isPlaying = false;
    smoothClock.setPlaying(false, performance.now(), state.playbackRate);
    syncPlayButtonText();
  }

  function resumeActivePlayer(): void {
    if (state.mode === 'local') {
      void els.localPlayer.play().catch(() => say('瀏覽器阻擋自動播放，請再點一次播放鍵。'));
    } else if (state.ytReady && state.ytPlayer?.playVideo) {
      state.ytPlayer.playVideo();
    }
  }

  function runPracticeEffects(effects: PracticeSessionEffect[]): { skipSync: boolean; seekedTargetMs: number | null } {
    let skipSync = false;
    let seekedTargetMs: number | null = null;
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

  function dispatchPractice(
    event: PracticeSessionEvent,
    { render = true }: { render?: boolean } = {},
  ): { skipSync: boolean; seekedTargetMs: number | null } {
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
      deps.renderPracticeUi();
    }
    return outcome;
  }

  function seekToMs(ms: number, { internal = false }: { internal?: boolean } = {}): void {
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
    deps.renderClockFrame(clamped);
  }

  function syncPracticeLoopFromDoc(
    { cancelRest = true, resetReps = false, enabled }: { cancelRest?: boolean; resetReps?: boolean; enabled?: boolean } = {},
  ) {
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

  function cancelPracticeRest(
    reason: 'manual' | 'seek' | 'drift' | 'silent' = 'silent',
    { clearSeekGuard = false }: { clearSeekGuard?: boolean } = {},
  ): void {
    dispatchPractice({ type: 'CANCEL_REST', reason, clearSeekGuard });
  }

  function finishPracticeRest({ skipped = false }: { skipped?: boolean } = {}): void {
    dispatchPractice({
      type: 'REST_TIMEOUT',
      nowPerf: performance.now(),
      mode: state.mode,
      reportedMs: state.mode === 'youtube' && state.ytReady ? getYouTubeCurrentTimeMs() : undefined,
      playbackRate: state.playbackRate,
      skipped,
    });
  }

  function skipRestNow(): void {
    finishPracticeRest({ skipped: true });
  }

  function togglePlayPause(): void {
    deps.unlockAudioCue();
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

  async function persistCurrentDoc(): Promise<void> {
    if (!state.videoKey || !state.doc) return;
    els.saveBadge.textContent = '儲存中…';
    const ok = await saveDocument(state.videoKey, state.doc);
    els.saveBadge.textContent = ok ? '本機已儲存' : '無法持久儲存（僅本次）';
  }

  function enablePreservesPitch(mediaEl: HTMLMediaElement): void {
    if ('preservesPitch' in mediaEl) {
      mediaEl.preservesPitch = true;
    }
    const vendorMedia = mediaEl as HTMLMediaElement & {
      webkitPreservesPitch?: boolean;
      mozPreservesPitch?: boolean;
    };
    if ('webkitPreservesPitch' in vendorMedia) {
      vendorMedia.webkitPreservesPitch = true;
    }
    if ('mozPreservesPitch' in vendorMedia) {
      vendorMedia.mozPreservesPitch = true;
    }
  }

  function renderSpeedButtons(resolvedOverride: AppliedSpeedResult | null = null): void {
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

  function applySpeed(requestedRate: number, announce = false): void {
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

  function loadYouTubeApi(): Promise<void> {
    if (win.YT?.Player) return Promise.resolve();
    if (state.ytApiPromise) return state.ytApiPromise;
    state.ytApiPromise = new Promise<void>((resolve, reject) => {
      const existing = win.onYouTubeIframeAPIReady;
      win.onYouTubeIframeAPIReady = () => {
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

  function showPlayerError(code: number, customMsg = ''): void {
    const vid = state.doc?.vid || '';
    els.errorTitle.textContent = '這支 YouTube 影片目前無法在嵌入框播放';
    els.errorDetail.textContent = customMsg || YT_ERRORS[code] || `YouTube 播放器回報錯誤（Error ${code}）。`;
    // 僅對合法 11 碼 YouTube ID 顯示外部開啟連結，避免空值或異常字串導向無效網址
    if (vid && /^[A-Za-z0-9_-]{11}$/.test(vid)) {
      els.errorYtLink.href = `https://www.youtube.com/watch?v=${encodeURIComponent(vid)}`;
      els.errorYtLink.hidden = false;
    } else {
      els.errorYtLink.hidden = true;
    }
    els.errorBanner.hidden = false;
  }

  function hidePlayerError(): void {
    els.errorBanner.hidden = true;
  }

  function applyIframePrivacyAttrs(player: YouTubePlayerLike | undefined): void {
    const iframe = player?.getIframe?.();
    if (!iframe) return;
    iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    iframe.setAttribute('title', `YouTube 播放器：${state.doc?.title || state.doc?.vid || ''}`);
  }

  function updateAvailableYtRates(): void {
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
    // 使用者可能在 YouTube 尚未 ready 前就已先選好速度（例如 0.85×），就緒後須依 requestedRate 重新貼齊並套用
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

  async function mountYouTubeVideo(
    vid: string,
    useStandardHost = false,
    loadGen = store.getState().songLoadGen,
  ): Promise<void> {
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

    if (state.ytPlayer) {
      try {
        if (
          !useStandardHost &&
          typeof state.ytPlayer.loadVideoById === 'function' &&
          typeof state.ytPlayer.cueVideoById === 'function' &&
          state.ytPlayer.getIframe?.()?.isConnected
        ) {
          state.ytPlayer.cueVideoById(vid);
          state.ytReady = true;
          applyIframePrivacyAttrs(state.ytPlayer);
          updateAvailableYtRates();
          return;
        }
        state.ytPlayer.destroy?.();
      } catch {
        /* 忽略舊 iframe 銷毀失敗 */
      }
      state.ytPlayer = null;
    }

    const slot = document.createElement('div');
    slot.id = 'yt-player-inner';
    els.ytMount.replaceChildren(slot);

    const isActiveYtEvent = (ev?: YouTubePlayerEventLike) => (
      (!ev || !ev.target || ev.target === state.ytPlayer) &&
      state.mode === 'youtube' &&
      store.isCurrentSongLoad(state.activeYtLoadGen)
    );

    if (!win.YT?.Player) {
      showPlayerError(0, 'YouTube IFrame API 尚未就緒，請改用本機音檔。');
      return;
    }

    state.ytPlayer = new win.YT.Player(slot, {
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
          deps.maybeRefreshTimelineForDuration();
          deps.renderLoopReadout();
          syncPlayButtonText();
        },
        onStateChange: (ev) => {
          if (!isActiveYtEvent(ev)) return;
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
            deps.stopPatternPreview();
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
          deps.maybeRefreshTimelineForDuration();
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

  function hideCatalogBanner(): void {
    state.catalogSuggestion = null;
    els.catalogBanner.hidden = true;
    els.catalogBannerText.textContent = '';
  }

  function showCatalogBanner(doc: BeatMapDocument): void {
    state.catalogSuggestion = doc;
    els.catalogBannerText.textContent = `找到社群 CC0 節拍底圖（${doc.anchors.length} 個錨點），要載入嗎？`;
    els.catalogBanner.hidden = false;
  }

  async function probeCommunityCatalog(
    vid: string,
    controller: AbortController,
    loadGen = store.getState().songLoadGen,
  ): Promise<void> {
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

  function mountLocalMedia(file: File): void {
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
    deps.renderTimelineBar();
    deps.renderPracticeUi();
    say(`已切換至本機音檔「${file.name}」，可自由使用 0.25×–2.00×（每 0.05× 微調，保留原音高）與無縫 A-B 循環。`);
  }

  function renderPresetButtons(): void {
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

  async function loadSongByVid(
    vid: string,
    opts: { title?: string; skipCatalogPrompt?: boolean } = {},
  ): Promise<void> {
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

    let nextDoc: BeatMapDocument;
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
    deps.closeTimelinePopover();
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
    deps.renderAllUi();
    void mountYouTubeVideo(vid, false, loadGen);
    say(`已載入「${nextDoc.title}」。`);

    if (!opts.skipCatalogPrompt && !state.dismissedCatalogVids.has(vid) && !els.shareDialog.open) {
      void probeCommunityCatalog(vid, catalogController, loadGen);
    }
  }

  function bindPlayerEvents(): void {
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

    els.localMediaInput.addEventListener('change', () => {
      const file = els.localMediaInput.files?.[0];
      if (file) mountLocalMedia(file);
      els.localMediaInput.value = '';
    });
    els.errorLocalBtn.addEventListener('click', () => els.localMediaInput.click());

    els.catalogLoadBtn.addEventListener('click', () => {
      if (!state.catalogSuggestion || state.catalogSuggestion.vid !== state.doc?.vid) return;
      els.importUrlInput.value = '';
      deps.openImportDialogWithDoc(state.catalogSuggestion);
    });
    els.catalogDismissBtn.addEventListener('click', () => {
      if (state.doc?.vid) state.dismissedCatalogVids.add(state.doc.vid);
      hideCatalogBanner();
      say('已略過此曲的社群節拍底圖提示（本機筆記不受影響）。');
    });

    els.localPlayer.addEventListener('loadedmetadata', () => {
      if (state.mode !== 'local') return;
      deps.maybeRefreshTimelineForDuration();
      deps.renderLoopReadout();
    });
    els.localPlayer.addEventListener('play', () => {
      if (state.mode !== 'local') return;
      dispatchPractice({
        type: 'PLAY_START',
        nowPerf: performance.now(),
        mode: 'local',
        playbackRate: state.playbackRate,
      });
      deps.stopPatternPreview();
      state.isPlaying = true;
      syncPlayButtonText();
    });
    els.localPlayer.addEventListener('seeking', () => {
      if (state.mode !== 'local') return;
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

    els.playPauseBtn.addEventListener('click', togglePlayPause);
    els.prevPhraseBtn.addEventListener('click', () => {
      const t = getCurrentTimeMs();
      // 先正規化排序，避免未排序 anchors 導致倒退至錯誤樂句；保留 400ms 連按防抖門檻
      const anchors = normalizeAnchors(state.doc?.anchors || []);
      const prev = [...anchors].reverse().find((a) => a.ms < t - 400);
      if (prev) {
        seekToMs(prev.ms);
      } else {
        seekToMs(Math.max(0, t - 2800));
      }
    });
  }

  return {
    getCurrentTimeMs,
    getTrackDurationMs,
    getPlayerDurationMs,
    getPresetDurationSec,
    getLocalBpmAtMs,
    getLoopStartTargetMs,
    getYouTubeCurrentTimeMs,
    seekToMs,
    syncPlayButtonText,
    dispatchPractice,
    syncPracticeLoopFromDoc,
    cancelPracticeRest,
    skipRestNow,
    togglePlayPause,
    persistCurrentDoc,
    applySpeed,
    renderSpeedButtons,
    hideCatalogBanner,
    loadSongByVid,
    renderPresetButtons,
    bindPlayerEvents,
  };
}
