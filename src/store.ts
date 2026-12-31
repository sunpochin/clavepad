/* 檔案用途：ClavePad 薄狀態 Store（統一收口 loop / speed / song / doc 狀態異動、單調遞增 songLoadGen 防非同步競態，並透過主題訂閱消除分散的手動 render 扇出）。所在層：純狀態層（零 DOM 相依）。主要關聯：app.js、practice-automation.ts、share-codec.ts、tests/store.test.ts。 */

import type { BeatMapLoop } from './share-codec.js';

export type StoreTopic = 'loop' | 'speed' | 'song' | 'doc' | 'section';

export interface StoreDocShape {
  vid: string;
  title: string;
  loop: BeatMapLoop;
}

export interface StoreSnapshot<TDoc extends StoreDocShape = StoreDocShape> {
  videoKey: string;
  doc: TDoc | null;
  loopEnabled: boolean;
  requestedRate: number;
  playbackRate: number;
  activeSectionId: string | null;
  songLoadGen: number;
}

export interface LoopChangeMeta {
  topic: 'loop';
  op: 'set-loop' | 'set-enabled';
  reason: string;
  prevLoop: BeatMapLoop;
  nextLoop: BeatMapLoop;
  loopEnabled: boolean;
  explicitEnabled?: boolean;
  cancelRest: boolean;
  resetReps: boolean;
  clearSeekGuard: boolean;
  persist: boolean;
  clearActiveSection: boolean;
  activeSectionId: string | null;
  renderPractice: boolean;
  renderSections: boolean;
}

export interface SpeedChangeMeta {
  topic: 'speed';
  reason: string;
  prevRequestedRate: number;
  prevPlaybackRate: number;
  requestedRate: number;
  playbackRate: number;
  snapped: boolean;
  announce: boolean;
  syncClock: boolean;
  render: boolean;
}

export interface SongChangeMeta<TDoc extends StoreDocShape = StoreDocShape> {
  topic: 'song';
  reason: string;
  gen: number;
  videoKey: string;
  vid: string;
  doc: TDoc;
}

export interface DocChangeMeta<TDoc extends StoreDocShape = StoreDocShape> {
  topic: 'doc';
  reason: string;
  doc: TDoc;
  prevLoop: BeatMapLoop | null;
  loopChanged: boolean;
  persist: boolean;
  clearSeekGuard: boolean;
}

export interface SectionChangeMeta {
  topic: 'section';
  activeSectionId: string | null;
}

export type StoreChangeMeta<TDoc extends StoreDocShape = StoreDocShape> =
  | LoopChangeMeta
  | SpeedChangeMeta
  | SongChangeMeta<TDoc>
  | DocChangeMeta<TDoc>
  | SectionChangeMeta;

export type StoreListener<TDoc extends StoreDocShape = StoreDocShape> = (
  snapshot: StoreSnapshot<TDoc>,
  meta: StoreChangeMeta<TDoc>,
) => void;

export interface SetLoopOptions {
  reason?: string;
  enabled?: boolean;
  cancelRest?: boolean;
  resetReps?: boolean;
  clearSeekGuard?: boolean;
  persist?: boolean;
  clearActiveSection?: boolean;
  activeSectionId?: string | null;
  renderPractice?: boolean;
  renderSections?: boolean;
}

export interface SetLoopEnabledOptions {
  reason?: string;
  cancelRestOnDisable?: boolean;
  renderPractice?: boolean;
}

export interface SetSpeedOptions {
  reason?: string;
  snapped?: boolean;
  announce?: boolean;
  syncClock?: boolean;
  render?: boolean;
}

export interface MutateDocOptions {
  reason?: string;
  persist?: boolean;
  clearSeekGuard?: boolean;
}

export interface ClaveStore<TDoc extends StoreDocShape = StoreDocShape> {
  getState: () => StoreSnapshot<TDoc>;
  subscribe: (topic: StoreTopic, listener: StoreListener<TDoc>) => () => void;
  beginSongLoad: () => number;
  isCurrentSongLoad: (gen: number) => boolean;
  commitSongLoad: (gen: number, videoKey: string, doc: TDoc, opts?: { reason?: string }) => boolean;
  setLoop: (nextLoop: BeatMapLoop, opts?: SetLoopOptions) => boolean;
  setLoopEnabled: (enabled: boolean, opts?: SetLoopEnabledOptions) => boolean;
  setSpeed: (requestedRate: number, playbackRate: number, opts?: SetSpeedOptions) => void;
  setActiveSectionId: (sectionId: string | null) => void;
  mutateDoc: (updater: (doc: TDoc) => TDoc, opts?: MutateDocOptions) => TDoc | null;
}

function parseLoopBound(value: number | null | undefined): { valid: boolean; value: number | null } {
  if (value === null || value === undefined) return { valid: true, value: null };
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return { valid: true, value: Math.round(value) };
  }
  return { valid: false, value: null };
}

function sanitizeLoopStrict(loop: BeatMapLoop): BeatMapLoop | null {
  const a = parseLoopBound(loop.aMs);
  const b = parseLoopBound(loop.bMs);
  if (!a.valid || !b.valid) return null;
  // 守住核心不變量：A 與 B 同時存在時絕不允許 aMs >= bMs
  if (a.value !== null && b.value !== null && a.value >= b.value) return null;
  return { aMs: a.value, bMs: b.value };
}

function cloneLoop(loop: BeatMapLoop): BeatMapLoop {
  const a = parseLoopBound(loop.aMs);
  const b = parseLoopBound(loop.bMs);
  const aMs = a.valid ? a.value : null;
  // 與 sanitizePracticeLoopRange 保持一致：倒置區間時僅保留起點 A 並清掉無效 B
  const bMs = b.valid && (aMs === null || b.value === null || b.value > aMs) ? b.value : null;
  return { aMs, bMs };
}

function isSameLoop(a: BeatMapLoop, b: BeatMapLoop): boolean {
  return a.aMs === b.aMs && a.bMs === b.bMs;
}

function isCompleteLoop(loop: BeatMapLoop): boolean {
  return loop.aMs !== null && loop.bMs !== null && loop.aMs < loop.bMs;
}

/**
 * 建立 ClavePad 單一真相來源薄 Store。
 * - 不直接觸碰 DOM、計時器或 YouTube API，所有副作用透過主題訂閱由外層執行。
 * - 內建單調遞增 `songLoadGen`，確保舊的 IndexedDB / fetch / API 載入回應絕不覆寫新曲目。
 */
export function createClaveStore<TDoc extends StoreDocShape = StoreDocShape>(
  initial?: Partial<Pick<StoreSnapshot<TDoc>, 'videoKey' | 'doc' | 'requestedRate' | 'playbackRate'>>,
): ClaveStore<TDoc> {
  let videoKey = initial?.videoKey ?? '';
  let doc: TDoc | null = initial?.doc ?? null;
  let loopEnabled = false;
  let requestedRate = initial?.requestedRate ?? 1;
  let playbackRate = initial?.playbackRate ?? 1;
  let activeSectionId: string | null = null;
  let songLoadGen = 0;

  const listeners: Record<StoreTopic, Set<StoreListener<TDoc>>> = {
    loop: new Set(),
    speed: new Set(),
    song: new Set(),
    doc: new Set(),
    section: new Set(),
  };

  function getState(): StoreSnapshot<TDoc> {
    return {
      videoKey,
      doc,
      loopEnabled,
      requestedRate,
      playbackRate,
      activeSectionId,
      songLoadGen,
    };
  }

  function emit(topic: StoreTopic, meta: StoreChangeMeta<TDoc>): void {
    const bucket = listeners[topic];
    if (bucket.size === 0) return;
    const snap = getState();
    // 複製訂閱者陣列再遍歷，避免回呼內執行 unsubscribe 時影響當輪通知順序
    for (const listener of [...bucket]) {
      listener(snap, meta);
    }
  }

  function subscribe(topic: StoreTopic, listener: StoreListener<TDoc>): () => void {
    listeners[topic].add(listener);
    return () => {
      listeners[topic].delete(listener);
    };
  }

  function beginSongLoad(): number {
    songLoadGen += 1;
    return songLoadGen;
  }

  function isCurrentSongLoad(gen: number): boolean {
    return Number.isInteger(gen) && gen > 0 && gen === songLoadGen;
  }

  function commitSongLoad(
    gen: number,
    nextVideoKey: string,
    nextDoc: TDoc,
    opts: { reason?: string } = {},
  ): boolean {
    if (!isCurrentSongLoad(gen)) return false;
    videoKey = nextVideoKey;
    doc = { ...nextDoc, loop: cloneLoop(nextDoc.loop) };
    loopEnabled = false;
    activeSectionId = null;

    emit('song', {
      topic: 'song',
      reason: opts.reason ?? 'load-song',
      gen,
      videoKey,
      vid: doc.vid,
      doc,
    });
    return true;
  }

  function setLoop(nextLoop: BeatMapLoop, opts: SetLoopOptions = {}): boolean {
    if (!doc) return false;
    const cleanLoop = sanitizeLoopStrict(nextLoop);
    if (!cleanLoop) return false;

    const prevLoop = cloneLoop(doc.loop);
    const complete = isCompleteLoop(cleanLoop);
    const nextEnabled = opts.enabled !== undefined
      ? Boolean(opts.enabled && complete)
      : Boolean(loopEnabled && complete);

    const sameValues = isSameLoop(prevLoop, cleanLoop) && nextEnabled === loopEnabled;
    // 預設值與無動作略過邏輯一致：數值改變時預設 cancelRest/persist/renderSections 為 true；
    // 數值未變時僅在呼叫端明確要求副作用（如拖曳放開 finishDrag）才派發一次提交。
    const cancelRest = opts.cancelRest ?? !sameValues;
    const resetReps = opts.resetReps ?? false;
    const clearSeekGuard = opts.clearSeekGuard ?? false;
    const persist = opts.persist ?? !sameValues;
    const clearActiveSection = opts.clearActiveSection ?? false;
    const renderPractice = opts.renderPractice ?? false;
    const renderSections = opts.renderSections ?? !sameValues;

    const hasLifecycleEffect =
      cancelRest ||
      resetReps ||
      clearSeekGuard ||
      persist ||
      clearActiveSection ||
      opts.activeSectionId !== undefined;

    if (sameValues && !hasLifecycleEffect) {
      return false;
    }

    doc = { ...doc, loop: cleanLoop };
    loopEnabled = nextEnabled;

    if (opts.activeSectionId !== undefined) {
      activeSectionId = opts.activeSectionId;
    } else if (clearActiveSection) {
      activeSectionId = null;
    }

    emit('loop', {
      topic: 'loop',
      op: 'set-loop',
      reason: opts.reason ?? 'set-loop',
      prevLoop,
      nextLoop: cleanLoop,
      loopEnabled,
      explicitEnabled: opts.enabled,
      cancelRest,
      resetReps,
      clearSeekGuard,
      persist,
      clearActiveSection,
      activeSectionId,
      renderPractice,
      renderSections,
    });
    return true;
  }

  function setLoopEnabled(enabled: boolean, opts: SetLoopEnabledOptions = {}): boolean {
    if (!doc) return false;
    const currentLoop = cloneLoop(doc.loop);
    if (enabled && !isCompleteLoop(currentLoop)) {
      return false;
    }
    const nextEnabled = Boolean(enabled);
    const cancelRest = !nextEnabled && Boolean(opts.cancelRestOnDisable ?? true);
    loopEnabled = nextEnabled;

    emit('loop', {
      topic: 'loop',
      op: 'set-enabled',
      reason: opts.reason ?? (nextEnabled ? 'enable-loop' : 'disable-loop'),
      prevLoop: currentLoop,
      nextLoop: currentLoop,
      loopEnabled,
      explicitEnabled: nextEnabled,
      cancelRest,
      resetReps: false,
      clearSeekGuard: false,
      persist: false,
      clearActiveSection: false,
      activeSectionId,
      renderPractice: opts.renderPractice ?? true,
      renderSections: false,
    });
    return true;
  }

  function setSpeed(nextRequested: number, nextPlayback: number, opts: SetSpeedOptions = {}): void {
    const safeReq = Number.isFinite(nextRequested) && nextRequested > 0 ? nextRequested : requestedRate;
    const safePlay = Number.isFinite(nextPlayback) && nextPlayback > 0 ? nextPlayback : playbackRate;
    const prevRequestedRate = requestedRate;
    const prevPlaybackRate = playbackRate;
    requestedRate = safeReq;
    playbackRate = safePlay;

    emit('speed', {
      topic: 'speed',
      reason: opts.reason ?? 'set-speed',
      prevRequestedRate,
      prevPlaybackRate,
      requestedRate,
      playbackRate,
      snapped: Boolean(opts.snapped),
      announce: Boolean(opts.announce),
      syncClock: opts.syncClock ?? true,
      render: opts.render ?? true,
    });
  }

  function setActiveSectionId(sectionId: string | null): void {
    if (activeSectionId === sectionId) return;
    activeSectionId = sectionId;
    emit('section', {
      topic: 'section',
      activeSectionId,
    });
  }

  function mutateDoc(updater: (current: TDoc) => TDoc, opts: MutateDocOptions = {}): TDoc | null {
    if (!doc) return null;
    const prevLoop = cloneLoop(doc.loop);
    const updated = updater(doc);
    const nextLoop = cloneLoop(updated.loop);
    const loopChanged = !isSameLoop(prevLoop, nextLoop);
    doc = { ...updated, loop: nextLoop };
    if (!isCompleteLoop(nextLoop)) {
      loopEnabled = false;
    }

    emit('doc', {
      topic: 'doc',
      reason: opts.reason ?? 'mutate-doc',
      doc,
      prevLoop,
      loopChanged,
      persist: opts.persist ?? false,
      clearSeekGuard: opts.clearSeekGuard ?? false,
    });
    return doc;
  }

  return {
    getState,
    subscribe,
    beginSongLoad,
    isCurrentSongLoad,
    commitSongLoad,
    setLoop,
    setLoopEnabled,
    setSpeed,
    setActiveSectionId,
    mutateDoc,
  };
}
