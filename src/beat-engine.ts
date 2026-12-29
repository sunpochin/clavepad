/* 檔案用途：Salsa 節拍錨點內插、16 格半拍重音對映與 YouTube 鎖相平滑時鐘。所在層：純邏輯引擎（零外部依賴，可與 Dance Stamp 共用）。主要關聯：app.js、share-codec.ts、audio-cue.js。 */

export type ClaveType = 'son' | 'rumba';
export type ClaveDirection = '3-2' | '2-3' | 'none';
export type AccentFilter = '1-5' | 'conga' | 'son-clave' | 'rumba-clave' | 'all';
export type AccentPrimary = 'downbeat' | 'open' | 'slap' | 'clave' | null;

export interface RawAnchor {
  ms: number;
  beats?: number;
  clave?: string;
}

export interface BeatAnchor {
  ms: number;
  beats: 4 | 8;
  clave: ClaveDirection;
}

export interface BeatMapInput {
  anchors?: readonly RawAnchor[] | readonly BeatAnchor[] | null;
  fallbackBpm?: number;
  claveType?: ClaveType | string;
}

export interface BeatPosition {
  outOfRange: boolean;
  hasAnchors: boolean;
  subStep: number;
  beatNumber: number;
  isHalfBeat: boolean;
  stepLabel: string;
  phaseInStep: number;
  phraseIndex: number;
  phraseBeats: 4 | 8;
  localBpm: number;
  clave: ClaveDirection;
  claveType: ClaveType;
  anchorIndex: number;
}

export interface AccentCell {
  step: number;
  label: string;
  isHalfBeat: boolean;
  active: boolean;
  primary: AccentPrimary;
  tags: string[];
  symbol: string;
}

export interface SmoothClockOptions {
  softThresholdMs?: number;
  correctionGain?: number;
}

export interface SmoothClockState {
  estimatedMs: number;
  playing: boolean;
  rate: number;
  initialized: boolean;
}

export interface SmoothClock {
  reset(timeMs?: number): void;
  setPlaying(isPlaying: boolean, perfNowMs?: number, currentRate?: number): void;
  sync(reportedMs: number, perfNowMs?: number, currentRate?: number): number;
  read(perfNowMs?: number): number;
  getState(): SmoothClockState;
}

export const DEFAULT_FALLBACK_BPM = 180;
export const MIN_BPM = 60;
export const MAX_BPM = 260;

/** 16 格半拍顯示標籤（對應舞者數的 1–8 拍與每個反拍 &） */
export const STEP_LABELS: readonly string[] = [
  '1', '1&', '2', '2&', '3', '3&', '4', '4&',
  '5', '5&', '6', '6&', '7', '7&', '8', '8&',
];

/** Clave 擊點索引表（以 0..15 的 16 格半拍計算） */
const CLAVE_HITS: Record<ClaveType, Record<'3-2' | '2-3', readonly number[]>> = {
  son: {
    '3-2': [0, 3, 6, 10, 12],   // 1, 2&, 4, 6, 7
    '2-3': [2, 4, 8, 11, 14],   // 2, 3, 5, 6&, 8
  },
  rumba: {
    '3-2': [0, 3, 7, 10, 12],   // 1, 2&, 4&, 6, 7（第 3 擊延後半拍是 Rumba Clave 的靈魂）
    '2-3': [2, 4, 8, 11, 15],   // 2, 3, 5, 6&, 8&
  },
};

/** Conga Tumbao 經典擊點：2/6 為清脆 Slap，4/4& 與 8/8& 為標誌性雙擊 Open Tone（pa-pa） */
const CONGA_SLAP_STEPS: readonly number[] = [2, 10];
const CONGA_OPEN_STEPS: readonly number[] = [6, 7, 14, 15];

/**
 * 解析各種 YouTube 網址格式或裸 11 碼影片 ID。
 * 支援 watch?v=...&list=...、youtu.be/...、embed/...、shorts/...、music.youtube.com。
 */
export function parseYouTubeId(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  const bareIdRe = /^[A-Za-z0-9_-]{11}$/;
  if (bareIdRe.test(trimmed)) return trimmed;

  let url: URL;
  try {
    // 允許使用者貼上省略通訊協定的網址，例如 youtube.com/watch?v=...
    url = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  let candidate: string | null = null;

  if (host === 'youtu.be') {
    candidate = url.pathname.split('/').filter(Boolean)[0] || null;
  } else if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'music.youtube.com') {
    if (url.pathname === '/watch') {
      candidate = url.searchParams.get('v');
    } else {
      const segments = url.pathname.split('/').filter(Boolean);
      if (['embed', 'shorts', 'live', 'v'].includes(segments[0])) {
        candidate = segments[1] || null;
      }
    }
  }

  return candidate && bareIdRe.test(candidate) ? candidate : null;
}

/**
 * 夾緊 BPM 至合理 Salsa 舞者計數範圍（60–260 拍/分）。
 */
export function clampBpm(bpm: unknown): number {
  if (typeof bpm !== 'number' || !Number.isFinite(bpm)) return DEFAULT_FALLBACK_BPM;
  return Math.min(MAX_BPM, Math.max(MIN_BPM, Math.round(bpm * 10) / 10));
}

/**
 * 清理、驗證並依時間排序節拍錨點陣列，同時去除重複毫秒點。
 */
export function normalizeAnchors(anchors: unknown): BeatAnchor[] {
  if (!Array.isArray(anchors)) return [];
  const valid: BeatAnchor[] = [];
  for (const raw of anchors) {
    if (!raw || typeof raw !== 'object') continue;
    const ms = Number(raw.ms);
    if (!Number.isFinite(ms) || ms < 0) continue;
    const roundedMs = Math.round(ms);
    const beats: 4 | 8 = raw.beats === 4 ? 4 : 8;
    const clave: ClaveDirection = raw.clave === '2-3' || raw.clave === 'none' ? raw.clave : '3-2';
    valid.push({ ms: roundedMs, beats, clave });
  }
  valid.sort((a, b) => a.ms - b.ms);

  // 同一個時間戳只保留後一筆，避免分段內插除以 0
  const deduped: BeatAnchor[] = [];
  for (const item of valid) {
    if (deduped.length > 0 && deduped[deduped.length - 1].ms === item.ms) {
      deduped[deduped.length - 1] = item;
    } else {
      deduped.push(item);
    }
  }
  return deduped;
}

/**
 * 依目前播放毫秒數，透過分段線性內插算出拍點、半拍與 Clave 方向。
 * - 真人樂團會慢慢漂拍，或遇到 4 拍過門翻拍，因此不在整首歌共用單一 BPM。
 * - 有 2 筆以上錨點時，首尾外最多只外推 1 個樂句，超出則誠實回報 outOfRange。
 */
export function evaluateBeatPosition(beatMap: BeatMapInput | null | undefined, timeMs: number): BeatPosition {
  const anchors = normalizeAnchors(beatMap?.anchors || []);
  const claveType: ClaveType = beatMap?.claveType === 'rumba' ? 'rumba' : 'son';
  const fallbackBpm = clampBpm(beatMap?.fallbackBpm);

  if (anchors.length === 0 || !Number.isFinite(timeMs)) {
    return {
      outOfRange: true,
      hasAnchors: false,
      subStep: -1,
      beatNumber: 0,
      isHalfBeat: false,
      stepLabel: '—',
      phaseInStep: 0,
      phraseIndex: 0,
      phraseBeats: 8,
      localBpm: fallbackBpm,
      clave: '3-2',
      claveType,
      anchorIndex: -1,
    };
  }

  // 單一錨點只能用預設 BPM 外推，方便老師剛點下第一個「1」就能先試聽感受
  if (anchors.length === 1) {
    const first = anchors[0];
    const beatMs = 60_000 / fallbackBpm;
    const deltaBeats = (timeMs - first.ms) / beatMs;
    const phraseBeats = first.beats;
    const phraseIndex = Math.floor(deltaBeats / phraseBeats) + 1;
    const wrappedBeats = ((deltaBeats % phraseBeats) + phraseBeats) % phraseBeats;
    const totalSteps = phraseBeats * 2;
    const stepFloat = wrappedBeats * 2;
    // 加極小 epsilon 處理 IEEE-754 浮點誤差，讓整拍邊界穩定落在對應格子
    const subStep = Math.floor(stepFloat + 1e-6) % totalSteps;
    return {
      outOfRange: false,
      hasAnchors: true,
      subStep,
      beatNumber: Math.floor(subStep / 2) + 1,
      isHalfBeat: subStep % 2 === 1,
      stepLabel: STEP_LABELS[subStep] || '1',
      phaseInStep: Math.max(0, Math.min(1, stepFloat - Math.floor(stepFloat + 1e-6))),
      phraseIndex,
      phraseBeats,
      localBpm: fallbackBpm,
      clave: first.clave,
      claveType,
      anchorIndex: 0,
    };
  }

  const first = anchors[0];
  const last = anchors[anchors.length - 1];
  let segIndex = -1;
  let segStartMs = 0;
  let segEndMs = 0;
  let segBeats: 4 | 8 = 8;
  let clave: ClaveDirection = '3-2';
  let phraseOffset = 0;

  if (timeMs < first.ms) {
    // 第一個錨點之前：最多往前外推一個樂句，沿用第一段速度
    const firstSegDur = anchors[1].ms - first.ms;
    const firstBeatDur = firstSegDur / first.beats;
    const preDur = first.beats * firstBeatDur;
    if (timeMs < first.ms - preDur) {
      return {
        outOfRange: true,
        hasAnchors: true,
        subStep: -1,
        beatNumber: 0,
        isHalfBeat: false,
        stepLabel: '—',
        phaseInStep: 0,
        phraseIndex: 0,
        phraseBeats: first.beats,
        localBpm: clampBpm(60_000 / firstBeatDur),
        clave: first.clave,
        claveType,
        anchorIndex: -1,
      };
    }
    segIndex = 0;
    segStartMs = first.ms - preDur;
    segEndMs = first.ms;
    segBeats = first.beats;
    clave = first.clave;
    phraseOffset = 0;
  } else if (timeMs >= last.ms) {
    // 最後一個錨點之後：最多往後外推一個樂句，沿用最後一段速度
    const prev = anchors[anchors.length - 2];
    const prevBeatDur = (last.ms - prev.ms) / prev.beats;
    const postDur = last.beats * prevBeatDur;
    if (timeMs >= last.ms + postDur) {
      return {
        outOfRange: true,
        hasAnchors: true,
        subStep: -1,
        beatNumber: 0,
        isHalfBeat: false,
        stepLabel: '—',
        phaseInStep: 0,
        phraseIndex: anchors.length,
        phraseBeats: last.beats,
        localBpm: clampBpm(60_000 / prevBeatDur),
        clave: last.clave,
        claveType,
        anchorIndex: anchors.length - 1,
      };
    }
    segIndex = anchors.length - 1;
    segStartMs = last.ms;
    segEndMs = last.ms + postDur;
    segBeats = last.beats;
    clave = last.clave;
    phraseOffset = anchors.length;
  } else {
    for (let i = 0; i < anchors.length - 1; i++) {
      if (timeMs >= anchors[i].ms && timeMs < anchors[i + 1].ms) {
        segIndex = i;
        segStartMs = anchors[i].ms;
        segEndMs = anchors[i + 1].ms;
        segBeats = anchors[i].beats;
        clave = anchors[i].clave;
        phraseOffset = i + 1;
        break;
      }
    }
  }

  const segDur = Math.max(1, segEndMs - segStartMs);
  const progress = Math.max(0, Math.min(1, (timeMs - segStartMs) / segDur));
  const totalSteps = segBeats * 2;
  const stepFloat = progress * totalSteps;
  const subStep = Math.min(totalSteps - 1, Math.floor(stepFloat + 1e-6));
  const beatDur = segDur / segBeats;

  return {
    outOfRange: false,
    hasAnchors: true,
    subStep,
    beatNumber: Math.floor(subStep / 2) + 1,
    isHalfBeat: subStep % 2 === 1,
    stepLabel: STEP_LABELS[subStep] || '1',
    phaseInStep: Math.max(0, Math.min(1, stepFloat - Math.floor(stepFloat + 1e-6))),
    phraseIndex: phraseOffset,
    phraseBeats: segBeats,
    localBpm: clampBpm(60_000 / beatDur),
    clave,
    claveType,
    anchorIndex: segIndex,
  };
}

/**
 * 計算每個錨點區段對應的預估 BPM（供老師編輯列表核對）。
 */
export function getSegmentBpm(anchors: readonly BeatAnchor[], index: number): number | null {
  if (index < 0 || index >= anchors.length - 1) return null;
  const curr = anchors[index];
  const next = anchors[index + 1];
  const dur = next.ms - curr.ms;
  if (dur <= 0) return null;
  return clampBpm((curr.beats * 60_000) / dur);
}

/**
 * 產生 16 格半拍的重音濾鏡表，讓視覺區「做減法」精準配合老師當下講解的那一層。
 */
export function getAccentMap(
  filter: AccentFilter | string,
  claveType: ClaveType | string = 'son',
  claveDir: ClaveDirection | string = '3-2',
): AccentCell[] {
  const safeClaveType: ClaveType = claveType === 'rumba' ? 'rumba' : 'son';
  const effectiveDir: '3-2' | '2-3' = claveDir === '2-3' ? '2-3' : '3-2';
  const showClave = claveDir !== 'none';

  const sonHits = new Set(showClave ? CLAVE_HITS.son[effectiveDir] : []);
  const rumbaHits = new Set(showClave ? CLAVE_HITS.rumba[effectiveDir] : []);
  const activeClaveHits = safeClaveType === 'rumba' ? rumbaHits : sonHits;
  const congaSlaps = new Set(CONGA_SLAP_STEPS);
  const congaOpens = new Set(CONGA_OPEN_STEPS);

  const map: AccentCell[] = [];

  for (let step = 0; step < 16; step++) {
    const tags: string[] = [];
    let primary: AccentPrimary = null;
    let symbol = '';

    const isDownbeat = step === 0 || step === 8;
    const isSlap = congaSlaps.has(step);
    const isOpen = congaOpens.has(step);
    const isSon = sonHits.has(step);
    const isRumba = rumbaHits.has(step);
    const isActiveClave = activeClaveHits.has(step);

    if (filter === '1-5') {
      if (isDownbeat) {
        tags.push('downbeat');
        primary = 'downbeat';
        symbol = '◆';
      }
    } else if (filter === 'conga') {
      if (isOpen) {
        tags.push('open');
        primary = 'open';
        symbol = '●';
      } else if (isSlap) {
        tags.push('slap');
        primary = 'slap';
        symbol = '○';
      }
    } else if (filter === 'son-clave') {
      if (isSon) {
        tags.push('clave');
        primary = 'clave';
        symbol = '▌';
      }
    } else if (filter === 'rumba-clave') {
      if (isRumba) {
        tags.push('clave');
        primary = 'clave';
        symbol = '▌';
      }
    } else {
      // 全 8 拍模式：保留層次而非全部一樣亮，避免變成花花綠綠的節奏遊戲
      if (isDownbeat) {
        tags.push('downbeat');
        primary = 'downbeat';
        symbol = '◆';
      }
      if (isOpen) {
        tags.push('open');
        if (!primary) { primary = 'open'; symbol = '●'; }
      } else if (isSlap) {
        tags.push('slap');
        if (!primary) { primary = 'slap'; symbol = '○'; }
      }
      if (isActiveClave) {
        tags.push('clave');
        if (!primary) { primary = 'clave'; symbol = '▌'; }
      }
    }

    map.push({
      step,
      label: STEP_LABELS[step],
      isHalfBeat: step % 2 === 1,
      active: tags.length > 0,
      primary,
      tags,
      symbol,
    });
  }

  return map;
}

/**
 * 鎖相平滑時鐘（PLL-like）：補償 YouTube IFrame API `getCurrentTime()` 僅 4–10 Hz 更新的跳格問題。
 * - 小誤差（< 280ms）採柔和修正 25%，讓畫面節奏流暢滑行。
 * - 大誤差（>= 280ms，例如手動拖進度條或 A-B 跳轉）立即硬貼齊。
 * - 暫停或緩衝時立即凍結，絕不讓本地時鐘空轉跑掉。
 */
export function createSmoothClock(options: SmoothClockOptions = {}): SmoothClock {
  const softThresholdMs = options.softThresholdMs ?? 280;
  const correctionGain = options.correctionGain ?? 0.25;

  let estimatedMs = 0;
  let lastPerfMs: number | null = null;
  let playing = false;
  let rate = 1;
  let initialized = false;

  return {
    reset(timeMs = 0) {
      estimatedMs = Math.max(0, Number.isFinite(timeMs) ? timeMs : 0);
      lastPerfMs = null;
      playing = false;
      initialized = true;
    },
    setPlaying(isPlaying, perfNowMs = performance.now(), currentRate = rate) {
      const nextRate = Number.isFinite(currentRate) && currentRate > 0 ? currentRate : 1;
      if (playing && lastPerfMs !== null) {
        estimatedMs += Math.max(0, perfNowMs - lastPerfMs) * rate;
      }
      playing = Boolean(isPlaying);
      rate = nextRate;
      lastPerfMs = perfNowMs;
    },
    sync(reportedMs, perfNowMs = performance.now(), currentRate = rate) {
      const safeReported = Math.max(0, Number.isFinite(reportedMs) ? reportedMs : 0);
      const nextRate = Number.isFinite(currentRate) && currentRate > 0 ? currentRate : 1;
      rate = nextRate;

      if (!initialized || !playing) {
        estimatedMs = safeReported;
        lastPerfMs = perfNowMs;
        initialized = true;
        return estimatedMs;
      }

      if (lastPerfMs !== null) {
        estimatedMs += Math.max(0, perfNowMs - lastPerfMs) * rate;
      }
      lastPerfMs = perfNowMs;

      const error = safeReported - estimatedMs;
      if (Math.abs(error) >= softThresholdMs) {
        estimatedMs = safeReported;
      } else {
        estimatedMs += error * correctionGain;
      }
      return estimatedMs;
    },
    read(perfNowMs = performance.now()) {
      if (!playing || lastPerfMs === null) return estimatedMs;
      const elapsed = Math.max(0, perfNowMs - lastPerfMs);
      return estimatedMs + elapsed * rate;
    },
    getState() {
      return { estimatedMs, playing, rate, initialized };
    },
  };
}

/**
 * 格式化毫秒為 mm:ss.d（預設）或 mm:ss.mmm。
 */
export function formatTimeMs(ms: number, showMillis: boolean = false): string {
  const safe = Math.max(0, Number.isFinite(ms) ? ms : 0);
  const totalSeconds = Math.floor(safe / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const rem = Math.floor(safe % 1000);
  const base = `${minutes}:${String(seconds).padStart(2, '0')}`;
  if (showMillis) return `${base}.${String(rem).padStart(3, '0')}`;
  return `${base}.${Math.floor(rem / 100)}`;
}

/**
 * 解析使用者輸入的時間字串（支援 "1:23.4"、"83.4"、"01:23"）。
 */
export function parseTimeString(str: unknown): number | null {
  if (typeof str !== 'string') return null;
  const trimmed = str.trim();
  if (!trimmed) return null;

  if (trimmed.includes(':')) {
    const parts = trimmed.split(':').map((p) => Number(p));
    if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
    return Math.round((parts[0] * 60 + parts[1]) * 1000);
  }

  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.round(seconds * 1000);
}
