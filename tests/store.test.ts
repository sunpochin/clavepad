/* 檔案用途：驗證 src/store.ts 薄狀態 Store 的主題訂閱、循環不變量、songLoadGen 單調遞增防競態與 doc 異動語意。所在層：單元測試。主要關聯：src/store.ts、src/app.js。 */

import { describe, expect, it } from 'bun:test';
import {
  createClaveStore,
  type DocChangeMeta,
  type LoopChangeMeta,
  type SongChangeMeta,
  type SpeedChangeMeta,
  type StoreDocShape,
} from '../src/store.ts';

interface TestDoc extends StoreDocShape {
  notes: string[];
}

function makeDoc(vid: string, title: string, aMs: number | null = null, bMs: number | null = null): TestDoc {
  return {
    vid,
    title,
    loop: { aMs, bMs },
    notes: [],
  };
}

describe('createClaveStore', () => {
  it('initializes with default snapshot values', () => {
    const store = createClaveStore<TestDoc>();
    expect(store.getState()).toEqual({
      videoKey: '',
      doc: null,
      loopEnabled: false,
      requestedRate: 1,
      playbackRate: 1,
      activeSectionId: null,
      songLoadGen: 0,
    });
  });

  it('prevents out-of-order async song loads using monotonic songLoadGen', async () => {
    const store = createClaveStore<TestDoc>();
    const committed: string[] = [];

    store.subscribe('song', (_snap, meta) => {
      const m = meta as SongChangeMeta<TestDoc>;
      committed.push(`${m.gen}:${m.vid}`);
    });

    const genA = store.beginSongLoad();
    const genB = store.beginSongLoad();

    expect(genB).toBeGreaterThan(genA);
    expect(store.isCurrentSongLoad(genA)).toBe(false);
    expect(store.isCurrentSongLoad(genB)).toBe(true);
    expect(store.isCurrentSongLoad(0)).toBe(false);
    expect(store.isCurrentSongLoad(-1)).toBe(false);
    expect(store.isCurrentSongLoad(Number.NaN)).toBe(false);
    expect(store.isCurrentSongLoad(genB + 0.5)).toBe(false);

    // 模擬 B 先完成、A 較晚才回來：過期的 A 不得覆寫 B 或觸發訂閱通知
    const loadB = Promise.resolve().then(() =>
      store.commitSongLoad(genB, 'yt:songB', makeDoc('songB', 'Song B')),
    );
    const loadA = new Promise<boolean>((resolve) => {
      setTimeout(() => {
        resolve(store.commitSongLoad(genA, 'yt:songA', makeDoc('songA', 'Song A')));
      }, 10);
    });

    const [okB, okA] = await Promise.all([loadB, loadA]);
    expect(okB).toBe(true);
    expect(okA).toBe(false);
    expect(store.getState().doc?.vid).toBe('songB');
    expect(store.getState().videoKey).toBe('yt:songB');
    expect(committed).toEqual([`${genB}:songB`]);
  });

  it('allows unsubscribing inside a listener without skipping sibling listeners', () => {
    const store = createClaveStore<TestDoc>();
    const calls: string[] = [];

    const unsubA = store.subscribe('speed', () => {
      calls.push('A');
      unsubA();
    });
    store.subscribe('speed', () => {
      calls.push('B');
    });

    store.setSpeed(0.75, 0.75);
    store.setSpeed(1.25, 1.25);
    expect(calls).toEqual(['A', 'B', 'B']);
  });

  it('enforces loop invariants and clears loopEnabled on incomplete range', () => {
    const store = createClaveStore<TestDoc>();
    const loopEvents: LoopChangeMeta[] = [];
    store.subscribe('loop', (_snap, meta) => {
      loopEvents.push(meta as LoopChangeMeta);
    });

    // 尚未載入文件前，拒絕設循環
    expect(store.setLoop({ aMs: 1000, bMs: 5000 })).toBe(false);

    const gen = store.beginSongLoad();
    store.commitSongLoad(gen, 'yt:test', makeDoc('test', 'Test'));

    // 禁止 aMs >= bMs
    expect(store.setLoop({ aMs: 5000, bMs: 5000 })).toBe(false);
    expect(store.setLoop({ aMs: 6000, bMs: 5000 })).toBe(false);
    expect(store.getState().doc?.loop).toEqual({ aMs: null, bMs: null });

    // 設定合法完整區間並啟用（浮點數會四捨五入，且外部物件異動不會污染內部狀態）
    const externalLoop = { aMs: 1000.4, bMs: 4000.6 };
    expect(store.setLoop(externalLoop, { enabled: true, reason: 'set-b' })).toBe(true);
    externalLoop.aMs = 9999;
    expect(store.getState().doc?.loop).toEqual({ aMs: 1000, bMs: 4001 });
    expect(store.getState().loopEnabled).toBe(true);

    // 清除其中一點會強制關閉 loopEnabled
    expect(store.setLoop({ aMs: 1000, bMs: null }, { reason: 'clear-b' })).toBe(true);
    expect(store.getState().loopEnabled).toBe(false);
    expect(store.setLoopEnabled(true)).toBe(false);
    expect(loopEvents.map((e) => e.reason)).toEqual(['set-b', 'clear-b']);
  });

  it('skips pure no-op loop updates but dispatches lifecycle commit for drag-end', () => {
    const store = createClaveStore<TestDoc>();
    const gen = store.beginSongLoad();
    store.commitSongLoad(gen, 'yt:drag', makeDoc('drag', 'Drag', 1000, 5000));
    store.setActiveSectionId('sec-1');

    const events: LoopChangeMeta[] = [];
    store.subscribe('loop', (_snap, meta) => {
      events.push(meta as LoopChangeMeta);
    });

    // 數值相同且沒有任何副作用旗標 -> 不派發
    expect(
      store.setLoop(
        { aMs: 1000, bMs: 5000 },
        {
          reason: 'noop',
          cancelRest: false,
          persist: false,
          clearActiveSection: false,
        },
      ),
    ).toBe(false);
    expect(events).toHaveLength(0);

    // 模擬拖曳放開（finishDrag）：數值與最後一幀 pointermove 相同，但需要持久化並清除 activeSectionId
    expect(
      store.setLoop(
        { aMs: 1000, bMs: 5000 },
        {
          reason: 'drag-end',
          cancelRest: true,
          persist: true,
          clearActiveSection: true,
        },
      ),
    ).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0].reason).toBe('drag-end');
    expect(events[0].persist).toBe(true);
    expect(events[0].cancelRest).toBe(true);
    expect(store.getState().activeSectionId).toBe(null);
  });

  it('manages speed changes and ignores invalid non-positive rates', () => {
    const store = createClaveStore<TestDoc>();
    const speedEvents: SpeedChangeMeta[] = [];
    store.subscribe('speed', (_snap, meta) => {
      speedEvents.push(meta as SpeedChangeMeta);
    });

    store.setSpeed(0.85, 0.75, { snapped: true, announce: true, reason: 'apply-speed' });
    expect(store.getState().requestedRate).toBe(0.85);
    expect(store.getState().playbackRate).toBe(0.75);
    expect(speedEvents[0]).toMatchObject({
      topic: 'speed',
      prevRequestedRate: 1,
      prevPlaybackRate: 1,
      requestedRate: 0.85,
      playbackRate: 0.75,
      snapped: true,
      announce: true,
    });

    store.setSpeed(Number.NaN, -1, { reason: 'invalid' });
    expect(store.getState().requestedRate).toBe(0.85);
    expect(store.getState().playbackRate).toBe(0.75);
  });

  it('detects loop changes in mutateDoc and disables loopEnabled if merged loop becomes incomplete', () => {
    const store = createClaveStore<TestDoc>();
    const docEvents: DocChangeMeta<TestDoc>[] = [];
    store.subscribe('doc', (_snap, meta) => {
      docEvents.push(meta as DocChangeMeta<TestDoc>);
    });

    expect(store.mutateDoc((d) => ({ ...d, title: 'Nope' }))).toBe(null);

    const gen = store.beginSongLoad();
    store.commitSongLoad(gen, 'yt:merge', makeDoc('merge', 'Merge Song', 1000, 6000));
    store.setLoopEnabled(true);

    // 僅更新筆記 -> loopChanged 為 false，loopEnabled 維持 true
    store.mutateDoc((d) => ({ ...d, notes: ['accent on 4&'] }), { reason: 'note-only' });
    expect(docEvents[0].loopChanged).toBe(false);
    expect(store.getState().loopEnabled).toBe(true);

    // 匯入後 loop 變為不完整 -> loopChanged 為 true，loopEnabled 自動降為 false
    store.mutateDoc((d) => ({ ...d, loop: { aMs: 1000, bMs: null } }), {
      reason: 'merge-import',
      clearSeekGuard: true,
    });
    expect(docEvents[1].loopChanged).toBe(true);
    expect(docEvents[1].clearSeekGuard).toBe(true);
    expect(store.getState().loopEnabled).toBe(false);
  });
});
