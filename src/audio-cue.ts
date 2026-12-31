/* 檔案用途：輕量 Web Audio 打擊提示音（Clave 木魚、Conga Open/Slap、第 1 拍）與免影片節拍試聽器。所在層：音訊輔助模組。主要關聯：beat-engine.ts、app.js。 */

import {
  getAccentMap,
  type AccentFilter,
  type ClaveDirection,
  type ClaveType,
} from './beat-engine.js';

export interface AudioCuePreviewConfig {
  bpm: number;
  getFilter: () => AccentFilter | string;
  getClaveType: () => ClaveType | string;
  getClaveDir: () => ClaveDirection | string;
  onStep: (step: number) => void;
  onStop: () => void;
}

export interface AudioCueEngine {
  unlock(): AudioContext | null;
  triggerStep(
    step: number,
    filter: AccentFilter | string,
    claveType: ClaveType | string,
    claveDir: ClaveDirection | string,
  ): void;
  startPreview(cfg: AudioCuePreviewConfig): () => void;
  stopPreview(): void;
  isPreviewing(): boolean;
  setVolume(next: number): void;
  suspend(): void;
}

export function createAudioCueEngine(): AudioCueEngine {
  let ctx: AudioContext | null = null;
  let volume = 0.45;
  let previewTimer = 0;
  let previewing = false;
  let previewStep = 0;

  function ensureContext(): AudioContext | null {
    if (typeof AudioContext === 'undefined') return null;
    if (!ctx || ctx.state === 'closed') {
      ctx = new AudioContext();
    }
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => { /* 尚未取得使用者手勢前略過 */ });
    }
    return ctx;
  }

  /** 合成木魚 Clave 敲擊聲（帶通雜訊＋高頻正弦共鳴） */
  function playClave(audioCtx: AudioContext, atTime: number, gainScale: number = 1): void {
    const osc = audioCtx.createOscillator();
    const osc2 = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'triangle';
    osc2.type = 'sine';
    osc.frequency.setValueAtTime(2480, atTime);
    osc2.frequency.setValueAtTime(3720, atTime);
    gain.gain.setValueAtTime(0.0001, atTime);
    gain.gain.linearRampToValueAtTime(volume * 0.42 * gainScale, atTime + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, atTime + 0.055);
    osc.connect(gain);
    osc2.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(atTime);
    osc2.start(atTime);
    osc.stop(atTime + 0.06);
    osc2.stop(atTime + 0.06);
  }

  /** 合成 Conga Open Tone（溫暖皮膜低頻滑音，辨識 4/4& 與 8/8&） */
  function playCongaOpen(audioCtx: AudioContext, atTime: number, gainScale: number = 1): void {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(235, atTime);
    osc.frequency.exponentialRampToValueAtTime(176, atTime + 0.09);
    gain.gain.setValueAtTime(0.0001, atTime);
    gain.gain.linearRampToValueAtTime(volume * 0.65 * gainScale, atTime + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, atTime + 0.14);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(atTime);
    osc.stop(atTime + 0.15);
  }

  /** 合成 Conga Slap（2/6 拍清脆短促拍邊聲） */
  function playCongaSlap(audioCtx: AudioContext, atTime: number, gainScale: number = 1): void {
    const len = Math.floor(audioCtx.sampleRate * 0.045);
    const buffer = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.22));
    }
    const noise = audioCtx.createBufferSource();
    noise.buffer = buffer;
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1850;
    filter.Q.value = 1.8;
    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(volume * 0.45 * gainScale, atTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, atTime + 0.045);
    noise.connect(filter).connect(gain).connect(audioCtx.destination);
    noise.start(atTime);
    noise.stop(atTime + 0.05);
  }

  /** 合成第 1 / 5 拍柔和提醒音（區分重起） */
  function playDownbeat(audioCtx: AudioContext, atTime: number, isBeatOne: boolean): void {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isBeatOne ? 740 : 520, atTime);
    gain.gain.setValueAtTime(0.0001, atTime);
    gain.gain.linearRampToValueAtTime(volume * (isBeatOne ? 0.28 : 0.18), atTime + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, atTime + 0.08);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(atTime);
    osc.stop(atTime + 0.09);
  }

  /** 觸發單一格的重音音效，依當前教學濾鏡決定只響哪一層 */
  function triggerStep(
    step: number,
    filter: AccentFilter | string,
    claveType: ClaveType | string,
    claveDir: ClaveDirection | string,
  ): void {
    const audioCtx = ensureContext();
    if (!audioCtx || audioCtx.state !== 'running') return;
    const accents = getAccentMap(filter, claveType, claveDir);
    const cell = accents[step];
    if (!cell || !cell.active) return;

    const now = audioCtx.currentTime;
    if (cell.tags.includes('downbeat')) {
      playDownbeat(audioCtx, now, step === 0);
    }
    if (cell.tags.includes('open')) {
      playCongaOpen(audioCtx, now, 1);
    } else if (cell.tags.includes('slap')) {
      playCongaSlap(audioCtx, now, 0.9);
    }
    if (cell.tags.includes('clave')) {
      playClave(audioCtx, now, filter === 'all' ? 0.72 : 1);
    }
  }

  function stopPreview(): void {
    if (previewTimer) {
      window.clearInterval(previewTimer);
      previewTimer = 0;
    }
    previewing = false;
    previewStep = 0;
  }

  /**
   * 無影片節拍試聽：讓老師或學生直接感受某種濾鏡與 Clave 拍型。
   */
  function startPreview(cfg: AudioCuePreviewConfig): () => void {
    stopPreview();
    ensureContext();
    previewing = true;
    previewStep = 0;
    const halfBeatMs = Math.max(80, Math.round(30_000 / Math.max(60, Math.min(260, cfg.bpm || 180))));

    const tick = () => {
      if (!previewing) return;
      const step = previewStep;
      triggerStep(step, cfg.getFilter(), cfg.getClaveType(), cfg.getClaveDir());
      cfg.onStep(step);
      previewStep = (previewStep + 1) % 16;
    };

    tick();
    previewTimer = window.setInterval(tick, halfBeatMs);
    return () => {
      stopPreview();
      cfg.onStop();
    };
  }

  function suspend(): void {
    stopPreview();
    if (ctx && ctx.state === 'running') {
      void ctx.suspend().catch(() => {});
    }
  }

  function setVolume(next: number): void {
    if (Number.isFinite(next)) volume = Math.max(0, Math.min(1, next));
  }

  return {
    unlock: ensureContext,
    triggerStep,
    startPreview,
    stopPreview,
    isPreviewing: () => previewing,
    setVolume,
    suspend,
  };
}
