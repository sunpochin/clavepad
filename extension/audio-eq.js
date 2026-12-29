/* 檔案用途：Chrome MV3 外掛的 Web Audio EQ 耳朵顯微鏡模組（24 dB/oct 雙階 Low-Pass / High-Pass 與 20ms 平滑 Bypass 切換），採零相對匯入以便單元測試與 dist-extension/ 共用。所在層：外掛音訊邏輯層。主要關聯：extension/content.js、extension/manifest.json、tests/extension-audio-eq.test.ts。 */

export const LOWPASS_CUTOFF_HZ = 260;
export const HIGHPASS_CUTOFF_HZ = 1800;
// 單階 Butterworth Q=0.7071 串聯兩階可得 4 階 24 dB/oct Linkwitz-Riley (LR4)，通帶平坦且不產生刺耳共振峰
export const FILTER_Q = Math.SQRT1_2;
// 20ms 線性交叉淡化可消除瞬間切斷波形產生的爆音（click/pop）
export const CROSSFADE_SEC = 0.02;

export const EQ_MODES = Object.freeze(['bypass', 'lowpass', 'highpass']);

export const EQ_PRESETS = Object.freeze({
  bypass: Object.freeze({
    id: 'bypass',
    label: '原音',
    badgeSuffix: '',
    readout: '原音對照（Bypass）',
    title: '原音對照（Bypass）：不套用濾鏡，隨時 A/B 比較',
  }),
  lowpass: Object.freeze({
    id: 'lowpass',
    label: '鼓 & Bass',
    badgeSuffix: '低頻EQ',
    readout: 'Low-Pass 260Hz · 找 Conga / Bass',
    title: '只聽鼓與 Bass（Low-Pass 260Hz，24 dB/oct）：濾掉人聲與銅管，凸顯 Conga Open 與 Tumbao Bass',
  }),
  highpass: Object.freeze({
    id: 'highpass',
    label: '高頻打擊',
    badgeSuffix: '高頻EQ',
    readout: 'High-Pass 1800Hz · 找牛鈴 / Slap',
    title: '凸顯高頻打擊（High-Pass 1800Hz，24 dB/oct）：Campana 牛鈴、Güiro 與 Conga Slap 更清楚',
  }),
});

/**
 * 將未知模式值安全退回 bypass，避免外部或異常輸入卡死濾鏡狀態。
 * @param {unknown} mode
 * @returns {'bypass' | 'lowpass' | 'highpass'}
 */
export function normalizeEqMode(mode) {
  return EQ_MODES.includes(mode) ? mode : 'bypass';
}

/**
 * 依序循環切換 EQ 模式（原音 → 鼓 & Bass → 高頻打擊 → 原音）。
 * @param {unknown} mode
 * @returns {'bypass' | 'lowpass' | 'highpass'}
 */
export function getNextEqMode(mode) {
  const normalized = normalizeEqMode(mode);
  const idx = EQ_MODES.indexOf(normalized);
  return EQ_MODES[(idx + 1) % EQ_MODES.length];
}

/**
 * 建立 YouTube `<video>` 專用之懶載入 Web Audio EQ 控制器。
 *
 * 關鍵不變量：
 * 1. 絕不在掛載頁面時主動呼叫 createMediaElementSource()，避免自動播放政策干擾原本聲音。
 * 2. 以 WeakMap 快取每個 `<video>` 的音訊節點鏈；同一個元素若重複建立會拋出 InvalidStateError。
 * 3. 切歌或卸載 UI 時絕不呼叫 audioCtx.close()，因為 Chrome 不允許把已綁定的 `<video>` 改接回新 AudioContext，
 *    關閉舊 context 會讓 YouTube SPA 重用的 `<video>` 在整場分頁生命週期內永久靜音。
 *
 * @param {{ getAudioContextCtor?: () => (new () => any) | null }} [options]
 */
export function createYouTubeAudioEq(options = {}) {
  const getAudioContextCtor =
    typeof options.getAudioContextCtor === 'function'
      ? options.getAudioContextCtor
      : () => globalThis.AudioContext || globalThis.webkitAudioContext || null;

  let audioCtx = null;
  const chains = new WeakMap();
  let currentMode = 'bypass';
  let activeVideo = null;
  // 單調遞增序號：防止前一次非同步 audioCtx.resume() 晚到完成時覆蓋使用者較新的切換
  let requestSeq = 0;

  function setGainSmooth(gainParam, target, nowSec) {
    if (!gainParam) return;
    if (
      typeof gainParam.cancelScheduledValues === 'function' &&
      typeof gainParam.setValueAtTime === 'function' &&
      typeof gainParam.linearRampToValueAtTime === 'function'
    ) {
      const currentVal = Number.isFinite(gainParam.value) ? gainParam.value : target;
      gainParam.cancelScheduledValues(nowSec);
      gainParam.setValueAtTime(currentVal, nowSec);
      gainParam.linearRampToValueAtTime(target, nowSec + CROSSFADE_SEC);
      return;
    }
    gainParam.value = target;
  }

  function applyGains(chain, mode) {
    if (!chain) return;
    const now = Number.isFinite(audioCtx?.currentTime) ? audioCtx.currentTime : 0;
    const isLow = mode === 'lowpass';
    const isHigh = mode === 'highpass';
    const isDry = !isLow && !isHigh;
    setGainSmooth(chain.dryGain.gain, isDry ? 1 : 0, now);
    setGainSmooth(chain.lpGain.gain, isLow ? 1 : 0, now);
    setGainSmooth(chain.hpGain.gain, isHigh ? 1 : 0, now);
  }

  function createFilter(ctx, type, frequencyHz) {
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequencyHz;
    filter.Q.value = FILTER_Q;
    return filter;
  }

  function ensureChain(videoEl) {
    const existing = chains.get(videoEl);
    if (existing) return existing;

    if (!audioCtx) {
      const AudioContextCtor = getAudioContextCtor();
      if (typeof AudioContextCtor !== 'function') {
        const err = new Error('Web Audio API unavailable');
        err.name = 'AudioContextUnavailableError';
        throw err;
      }
      audioCtx = new AudioContextCtor();
    }

    const source = audioCtx.createMediaElementSource(videoEl);

    // 三條並聯支路：原音直通、24 dB/oct Low-Pass、24 dB/oct High-Pass，切換時只做增益交叉淡化
    const dryGain = audioCtx.createGain();
    dryGain.gain.value = 1;
    source.connect(dryGain);
    dryGain.connect(audioCtx.destination);

    const lp1 = createFilter(audioCtx, 'lowpass', LOWPASS_CUTOFF_HZ);
    const lp2 = createFilter(audioCtx, 'lowpass', LOWPASS_CUTOFF_HZ);
    const lpGain = audioCtx.createGain();
    lpGain.gain.value = 0;
    source.connect(lp1);
    lp1.connect(lp2);
    lp2.connect(lpGain);
    lpGain.connect(audioCtx.destination);

    const hp1 = createFilter(audioCtx, 'highpass', HIGHPASS_CUTOFF_HZ);
    const hp2 = createFilter(audioCtx, 'highpass', HIGHPASS_CUTOFF_HZ);
    const hpGain = audioCtx.createGain();
    hpGain.gain.value = 0;
    source.connect(hp1);
    hp1.connect(hp2);
    hp2.connect(hpGain);
    hpGain.connect(audioCtx.destination);

    const chain = { source, dryGain, lp1, lp2, lpGain, hp1, hp2, hpGain };
    chains.set(videoEl, chain);
    return chain;
  }

  function bypassVideo(videoEl) {
    requestSeq += 1;
    currentMode = 'bypass';
    if (videoEl && chains.has(videoEl)) {
      applyGains(chains.get(videoEl), 'bypass');
    }
    if (activeVideo && activeVideo !== videoEl && chains.has(activeVideo)) {
      applyGains(chains.get(activeVideo), 'bypass');
    }
  }

  return {
    getMode() {
      return currentMode;
    },

    isAttached(videoEl) {
      return Boolean(videoEl && chains.has(videoEl));
    },

    async setMode(rawMode, videoEl) {
      const nextMode = normalizeEqMode(rawMode);
      const seq = ++requestSeq;

      if (nextMode === 'bypass') {
        if (activeVideo && chains.has(activeVideo)) {
          applyGains(chains.get(activeVideo), 'bypass');
        }
        if (videoEl && videoEl !== activeVideo && chains.has(videoEl)) {
          applyGains(chains.get(videoEl), 'bypass');
        }
        currentMode = 'bypass';
        return {
          ok: true,
          mode: 'bypass',
          attached: Boolean(videoEl && chains.has(videoEl)),
        };
      }

      if (!videoEl) {
        return {
          ok: false,
          mode: currentMode,
          reason: 'no-video',
          message: '尚未偵測到 YouTube 影片播放器，無法啟用 EQ 濾鏡。',
        };
      }

      if (!audioCtx) {
        const AudioContextCtor = getAudioContextCtor();
        if (typeof AudioContextCtor !== 'function') {
          return {
            ok: false,
            mode: currentMode,
            reason: 'unsupported',
            message: '此瀏覽器不支援 Web Audio API，無法使用 EQ 濾鏡。',
          };
        }
      }

      if (activeVideo && activeVideo !== videoEl && chains.has(activeVideo)) {
        applyGains(chains.get(activeVideo), 'bypass');
      }

      let chain;
      try {
        chain = ensureChain(videoEl);
      } catch {
        currentMode = 'bypass';
        return {
          ok: false,
          mode: 'bypass',
          reason: 'media-source-unavailable',
          message: '無法接管此影片音訊（可能已被其他外掛佔用或受 DRM 保護），已維持原音。',
        };
      }

      if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
        try {
          await audioCtx.resume();
        } catch {
          // 交由下方 state 檢查統一退回 bypass 與提示訊息
        }
        if (seq !== requestSeq) {
          return { ok: true, stale: true, mode: currentMode };
        }
        if (audioCtx.state !== 'running') {
          applyGains(chain, 'bypass');
          currentMode = 'bypass';
          return {
            ok: false,
            mode: 'bypass',
            reason: 'context-suspended',
            message: '瀏覽器尚未解鎖音訊處理，請先點擊影片播放後再切換 EQ。',
          };
        }
      }

      if (seq !== requestSeq) {
        return { ok: true, stale: true, mode: currentMode };
      }

      activeVideo = videoEl;
      applyGains(chain, nextMode);
      currentMode = nextMode;
      return { ok: true, mode: nextMode, attached: true };
    },

    bypassVideo,

    resetToBypass() {
      bypassVideo(activeVideo);
      activeVideo = null;
    },

    resumeIfAttached(videoEl) {
      if (!videoEl || !chains.has(videoEl) || !audioCtx) return;
      if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
        // 影片恢復播放時若瀏覽器在背景暫停了 AudioContext，需立即喚醒以免有畫面無聲音
        audioCtx.resume().catch(() => {});
      }
    },
  };
}
