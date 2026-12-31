/* 檔案用途：ClavePad 薄狀態 Store（統一收口 loop / speed / song / doc 狀態異動、單調遞增 songLoadGen 防非同步競態，並透過主題訂閱消除分散的手動 render 扇出）。所在層：純狀態層（零 DOM 相依）。主要關聯：app.js、practice-automation.ts、share-codec.ts、tests/store.test.ts。 */

import type { BeatMapLoop } from './share-codec.js';

export type StoreTopic = 'loop' | 'speed' | 'song' | 'doc';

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

export type StoreChangeMeta<TDoc extends StoreDocShape = StoreDocShape> =
  | LoopChangeMeta
  | SpeedChangeMeta
  | SongChangeMeta<TDoc>
  | DocChangeMeta<TDoc>;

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

function isValidBound(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function cloneLoop(loop: BeatMapLoop): BeatMapLoop {
  const aMs = isValidBound(loop.aMs) ? Math.round(loop.aMs) : null;
  const bMs = isValidBound(loop.bMs) ? Math.round(loop.bMs) : null;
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
    const cleanLoop = cloneLoop(nextLoop);
    // 守住核心不變量：A 與 B 同時存在時絕不允許 aMs >= bMs
    if (cleanLoop.aMs !== null && cleanLoop.bMs !== null && cleanLoop.aMs >= cleanLoop.bMs) {
      return false;
    }

    const prevLoop = cloneLoop(doc.loop);
    const complete = isCompleteLoop(cleanLoop);
    const nextEnabled = opts.enabled !== undefined
      ? Boolean(opts.enabled && complete)
      : Boolean(loopEnabled && complete);

    const hasLifecycleEffect = Boolean(
      opts.cancelRest ||
      opts.resetReps ||
      opts.clearSeekGuard ||
      opts.persist ||
      opts.clearActiveSection ||
      opts.activeSectionId !== undefined,
    );
    // 若區間數值、啟用狀態與副作用旗標皆未改變，略過重複寫入與重繪；
    // 拖曳放開（finishDrag）等情境會帶入 persist/cancelRest，仍會正常派發一次提交。
    if (isSameLoop(prevLoop, cleanLoop) && nextEnabled === loopEnabled && !hasLifecycleEffect) {
      return false;
    }

    doc = { ...doc, loop: cleanLoop };
    loopEnabled = nextEnabled;

    const clearActiveSection = opts.clearActiveSection ?? false;
    if (opts.activeSectionId !== undefined) {
      activeSectionId = opts.activeSectionId;
    } else if (clearActiveSection) {
      activeSectionId = null;
    }

    emit('loop', {
      topic: 'loop',
      reason: opts.reason ?? 'set-loop',
      prevLoop,
      nextLoop: cleanLoop,
      loopEnabled,
      explicitEnabled: opts.enabled,
      cancelRest: opts.cancelRest ?? true,
      resetReps: opts.resetReps ?? false,
      clearSeekGuard: opts.clearSeekGuard ?? false,
      persist: opts.persist ?? true,
      clearActiveSection,
      activeSectionId,
      renderPractice: opts.renderPractice ?? false,
      renderSections: opts.renderSections ?? true,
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
    activeSectionId = sectionId;
  }

  function mutateDoc(updater: (current: TDoc) => TDoc, opts: MutateDocOptions = {}): TDoc | null {
    if (!doc) return null;
    const prevLoop = cloneLoop(doc.loop);
    const updated = updater(doc);
    const nextLoop = cloneLoop(updated.loop);
    const loopChanged = !isSameLoop(prevLoop, nextLoop);
    doc = { ...updated, loop: nextLoop };
    if (loopChanged && !isCompleteLoop(nextLoop)) {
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
