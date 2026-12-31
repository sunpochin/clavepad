/* 檔案用途：測試 YouTube 外掛 Web Audio EQ 耳朵顯微鏡的濾波參數、懶載入 WeakMap 快取、平滑切換、非同步 resume 競態防護與錯誤退回行為。所在層：單元測試。主要關聯：extension/audio-eq.js。 */

import { describe, expect, test } from 'bun:test';
import {
  createYouTubeAudioEq,
  CROSSFADE_SEC,
  EQ_MODES,
  EQ_PRESETS,
  FILTER_Q,
  getNextEqMode,
  HIGHPASS_CUTOFF_HZ,
  LOWPASS_CUTOFF_HZ,
  normalizeEqMode,
} from '../extension/audio-eq.js';

interface AudioParamEvent {
  type: 'cancel' | 'set' | 'ramp';
  value?: number;
  time: number;
}

interface MockAudioParam {
  value: number;
  events: AudioParamEvent[];
  cancelScheduledValues: (time: number) => void;
  setValueAtTime: (value: number, time: number) => void;
  linearRampToValueAtTime: (value: number, time: number) => void;
}

function createMockAudioParam(initial = 0): MockAudioParam {
  const param: MockAudioParam = {
    value: initial,
    events: [],
    cancelScheduledValues(time: number) {
      param.events.push({ type: 'cancel', time });
    },
    setValueAtTime(value: number, time: number) {
      param.value = value;
      param.events.push({ type: 'set', value, time });
    },
    linearRampToValueAtTime(value: number, time: number) {
      param.value = value;
      param.events.push({ type: 'ramp', value, time });
    },
  };
  return param;
}

interface MockAudioNode {
  kind: 'source' | 'gain' | 'biquad' | 'destination';
  connections: MockAudioNode[];
  connect: (target: MockAudioNode) => MockAudioNode;
}

interface MockGainNode extends MockAudioNode {
  kind: 'gain';
  gain: MockAudioParam;
}

interface MockBiquadNode extends MockAudioNode {
  kind: 'biquad';
  type: string;
  frequency: { value: number };
  Q: { value: number };
}

type MockContextState = 'running' | 'suspended' | 'interrupted' | 'closed';

interface MockAudioContextHandle {
  state: MockContextState;
  currentTime: number;
  closeCalls: number;
  resumeCalls: number;
  sourceCalls: unknown[];
  gainNodes: MockGainNode[];
  biquadNodes: MockBiquadNode[];
}

function makeMockHarness(options: {
  initialState?: MockContextState;
  throwOnCreateSource?: boolean;
  resumeImpl?: (ctx: MockAudioContextHandle) => Promise<void>;
} = {}) {
  const createdContexts: MockAudioContextHandle[] = [];

  class MockAudioContext {
    state: MockContextState = options.initialState ?? 'running';
    currentTime = 1.25;
    closeCalls = 0;
    resumeCalls = 0;
    sourceCalls: unknown[] = [];
    gainNodes: MockGainNode[] = [];
    biquadNodes: MockBiquadNode[] = [];
    destination: MockAudioNode = {
      kind: 'destination',
      connections: [],
      connect(target) {
        this.connections.push(target);
        return target;
      },
    };

    constructor() {
      createdContexts.push(this);
    }

    createMediaElementSource(el: unknown): MockAudioNode {
      this.sourceCalls.push(el);
      if (options.throwOnCreateSource) {
        throw new Error('DRM or already attached');
      }
      const node: MockAudioNode = {
        kind: 'source',
        connections: [],
        connect(target) {
          this.connections.push(target);
          return target;
        },
      };
      return node;
    }

    createGain(): MockGainNode {
      const node: MockGainNode = {
        kind: 'gain',
        gain: createMockAudioParam(1),
        connections: [],
        connect(target) {
          this.connections.push(target);
          return target;
        },
      };
      this.gainNodes.push(node);
      return node;
    }

    createBiquadFilter(): MockBiquadNode {
      const node: MockBiquadNode = {
        kind: 'biquad',
        type: 'lowpass',
        frequency: { value: 350 },
        Q: { value: 1 },
        connections: [],
        connect(target) {
          this.connections.push(target);
          return target;
        },
      };
      this.biquadNodes.push(node);
      return node;
    }

    async resume(): Promise<void> {
      this.resumeCalls += 1;
      if (options.resumeImpl) {
        await options.resumeImpl(this);
        return;
      }
      this.state = 'running';
    }

    async close(): Promise<void> {
      this.closeCalls += 1;
    }
  }

  return {
    createdContexts,
    getAudioContextCtor: () => MockAudioContext,
  };
}

describe('extension/audio-eq 常數與純函式', () => {
  test('濾鏡預設常數與模式循環正確', () => {
    expect(EQ_MODES).toEqual(['bypass', 'lowpass', 'highpass']);
    expect(LOWPASS_CUTOFF_HZ).toBe(260);
    expect(HIGHPASS_CUTOFF_HZ).toBe(1800);
    expect(FILTER_Q).toBeCloseTo(20 * Math.log10(Math.SQRT1_2), 10);
    expect(FILTER_Q).toBeCloseTo(-3.0103, 4);
    expect(CROSSFADE_SEC).toBeCloseTo(0.02, 10);

    expect(EQ_PRESETS.lowpass.badgeSuffix).toBe('低頻EQ');
    expect(EQ_PRESETS.highpass.badgeSuffix).toBe('高頻EQ');
    expect(EQ_PRESETS.bypass.badgeSuffix).toBe('');

    expect(normalizeEqMode('lowpass')).toBe('lowpass');
    expect(normalizeEqMode('highpass')).toBe('highpass');
    expect(normalizeEqMode('unknown')).toBe('bypass');

    expect(getNextEqMode('bypass')).toBe('lowpass');
    expect(getNextEqMode('lowpass')).toBe('highpass');
    expect(getNextEqMode('highpass')).toBe('bypass');
    expect(getNextEqMode('invalid')).toBe('lowpass');
  });
});

describe('createYouTubeAudioEq Web Audio 控制器', () => {
  test('預設原音模式採懶載入，未啟用 EQ 前不建立 AudioContext', async () => {
    const harness = makeMockHarness();
    const eq = createYouTubeAudioEq({ getAudioContextCtor: harness.getAudioContextCtor });
    const video = { id: 'video-1' };

    const res = await eq.setMode('bypass', video);
    expect(res).toEqual({ ok: true, mode: 'bypass', attached: false });
    expect(harness.createdContexts).toHaveLength(0);
    expect(eq.isAttached(video)).toBe(false);
    expect(eq.getMode()).toBe('bypass');
  });

  test('lowpass 建立雙階 24 dB/oct 濾鏡並平滑交叉淡化，切換時重用 WeakMap 節點鏈', async () => {
    const harness = makeMockHarness();
    const eq = createYouTubeAudioEq({ getAudioContextCtor: harness.getAudioContextCtor });
    const video = { id: 'video-1' };

    const lowRes = await eq.setMode('lowpass', video);
    expect(lowRes).toEqual({ ok: true, mode: 'lowpass', attached: true });
    expect(eq.isAttached(video)).toBe(true);
    expect(harness.createdContexts).toHaveLength(1);

    const ctx = harness.createdContexts[0];
    expect(ctx.sourceCalls).toHaveLength(1);
    expect(ctx.biquadNodes).toHaveLength(4);

    const lpNodes = ctx.biquadNodes.filter((n) => n.type === 'lowpass');
    const hpNodes = ctx.biquadNodes.filter((n) => n.type === 'highpass');
    expect(lpNodes).toHaveLength(2);
    expect(hpNodes).toHaveLength(2);
    for (const node of lpNodes) {
      expect(node.frequency.value).toBe(260);
      expect(node.Q.value).toBeCloseTo(20 * Math.log10(Math.SQRT1_2), 10);
    }
    for (const node of hpNodes) {
      expect(node.frequency.value).toBe(1800);
      expect(node.Q.value).toBeCloseTo(20 * Math.log10(Math.SQRT1_2), 10);
    }

    // gainNodes 建立順序：[dryGain, lpGain, hpGain]
    const [dryGain, lpGain, hpGain] = ctx.gainNodes;
    expect(dryGain.gain.value).toBe(0);
    expect(lpGain.gain.value).toBe(1);
    expect(hpGain.gain.value).toBe(0);
    expect(lpGain.gain.events).toContainEqual({
      type: 'ramp',
      value: 1,
      time: ctx.currentTime + CROSSFADE_SEC,
    });

    // 切到 highpass 與 bypass 均不得重複呼叫 createMediaElementSource
    const highRes = await eq.setMode('highpass', video);
    expect(highRes).toEqual({ ok: true, mode: 'highpass', attached: true });
    expect(ctx.sourceCalls).toHaveLength(1);
    expect(dryGain.gain.value).toBe(0);
    expect(lpGain.gain.value).toBe(0);
    expect(hpGain.gain.value).toBe(1);

    const bypassRes = await eq.setMode('bypass', video);
    expect(bypassRes).toEqual({ ok: true, mode: 'bypass', attached: true });
    expect(ctx.sourceCalls).toHaveLength(1);
    expect(dryGain.gain.value).toBe(1);
    expect(lpGain.gain.value).toBe(0);
    expect(hpGain.gain.value).toBe(0);
  });

  test('AudioContext 為 suspended 時自動 resume，失敗時不得接管新影片；已接管影片則退回 bypass', async () => {
    const okHarness = makeMockHarness({ initialState: 'suspended' });
    const okEq = createYouTubeAudioEq({ getAudioContextCtor: okHarness.getAudioContextCtor });
    const videoA = { id: 'a' };

    const okRes = await okEq.setMode('lowpass', videoA);
    expect(okRes).toEqual({ ok: true, mode: 'lowpass', attached: true });
    expect(okHarness.createdContexts[0].resumeCalls).toBe(1);

    // 首次啟用即 resume 失敗：不得呼叫 createMediaElementSource，避免把原生聲音永久靜音
    const failHarness = makeMockHarness({
      initialState: 'suspended',
      resumeImpl: async () => {
        throw new Error('NotAllowedError');
      },
    });
    const failEq = createYouTubeAudioEq({ getAudioContextCtor: failHarness.getAudioContextCtor });
    const videoB = { id: 'b' };

    const failRes = await failEq.setMode('highpass', videoB);
    expect(failRes.ok).toBe(false);
    expect(failRes.mode).toBe('bypass');
    expect(failRes.reason).toBe('context-suspended');
    expect(failEq.getMode()).toBe('bypass');
    expect(failEq.isAttached(videoB)).toBe(false);
    expect(failHarness.createdContexts[0].sourceCalls).toHaveLength(0);

    // 已接管的影片若後續 context 變為 interrupted / suspended 且 resume 失敗，須將增益退回 dry bypass
    let allowResume = true;
    const attachedHarness = makeMockHarness({
      initialState: 'running',
      resumeImpl: async (ctx) => {
        if (allowResume) ctx.state = 'running';
      },
    });
    const attachedEq = createYouTubeAudioEq({ getAudioContextCtor: attachedHarness.getAudioContextCtor });
    const videoC = { id: 'c' };
    await attachedEq.setMode('lowpass', videoC);
    const attachedCtx = attachedHarness.createdContexts[0];
    allowResume = false;
    attachedCtx.state = 'interrupted';
    const failAttachedRes = await attachedEq.setMode('highpass', videoC);
    expect(failAttachedRes.ok).toBe(false);
    expect(failAttachedRes.reason).toBe('context-suspended');
    const [dryGain, lpGain, hpGain] = attachedCtx.gainNodes;
    expect(dryGain.gain.value).toBe(1);
    expect(lpGain.gain.value).toBe(0);
    expect(hpGain.gain.value).toBe(0);

    // 已接管影片在 suspended 時切回原音須嘗試 resume，失敗仍誠實回報錯誤；成功後回報 ok: true
    const bypassFailRes = await attachedEq.setMode('bypass', videoC);
    expect(bypassFailRes.ok).toBe(false);
    expect(bypassFailRes.mode).toBe('bypass');
    expect(bypassFailRes.attached).toBe(true);
    expect(bypassFailRes.reason).toBe('context-suspended');

    allowResume = true;
    const bypassOkRes = await attachedEq.setMode('bypass', videoC);
    expect(bypassOkRes).toEqual({ ok: true, mode: 'bypass', attached: true });

    // closed 狀態下對已接管影片切回原音亦須誠實回報 context-closed
    attachedCtx.state = 'closed';
    const bypassClosedRes = await attachedEq.setMode('bypass', videoC);
    expect(bypassClosedRes.ok).toBe(false);
    expect(bypassClosedRes.reason).toBe('context-closed');
  });

  test('非同步 resume 期間若使用者切回 bypass，晚到的結果不得覆蓋新模式也不接管影片', async () => {
    const resumeHolder: { fn: (() => void) | null } = { fn: null };
    const harness = makeMockHarness({
      initialState: 'suspended',
      resumeImpl: (ctx) =>
        new Promise<void>((resolve) => {
          resumeHolder.fn = () => {
            ctx.state = 'running';
            resolve();
          };
        }),
    });

    const eq = createYouTubeAudioEq({ getAudioContextCtor: harness.getAudioContextCtor });
    const video = { id: 'race' };

    const pendingLowpass = eq.setMode('lowpass', video);
    const bypassNow = await eq.setMode('bypass', video);
    expect(bypassNow.mode).toBe('bypass');

    expect(resumeHolder.fn).not.toBeNull();
    resumeHolder.fn?.();
    const settled = await pendingLowpass;
    expect(settled.stale).toBe(true);
    expect(eq.getMode()).toBe('bypass');
    expect(eq.isAttached(video)).toBe(false);
    expect(harness.createdContexts[0].sourceCalls).toHaveLength(0);
  });

  test('缺少播放器、不支援 Web Audio、closed、DRM/跨來源與拋錯時安全退回，且不誤擋同源 blob', async () => {
    const eqNoVideo = createYouTubeAudioEq({
      getAudioContextCtor: makeMockHarness().getAudioContextCtor,
    });
    const noVideoRes = await eqNoVideo.setMode('lowpass', null);
    expect(noVideoRes.ok).toBe(false);
    expect(noVideoRes.reason).toBe('no-video');

    const eqUnsupported = createYouTubeAudioEq({ getAudioContextCtor: () => null });
    const unsupRes = await eqUnsupported.setMode('lowpass', { id: 'v' });
    expect(unsupRes.ok).toBe(false);
    expect(unsupRes.reason).toBe('unsupported');

    // AudioContext 建構子拋錯（例如數量達上限或權限受阻）時須安全退回而非未捕捉拒絕
    const eqCtorThrow = createYouTubeAudioEq({
      getAudioContextCtor: () =>
        (class ThrowingAudioContext {
          constructor() {
            throw new Error('NotSupportedError');
          }
        }) as unknown as new () => never,
    });
    const ctorThrowRes = await eqCtorThrow.setMode('lowpass', { id: 'ctor-throw' });
    expect(ctorThrowRes.ok).toBe(false);
    expect(ctorThrowRes.mode).toBe('bypass');
    expect(ctorThrowRes.reason).toBe('unsupported');
    expect(eqCtorThrow.getMode()).toBe('bypass');

    const closedHarness = makeMockHarness({ initialState: 'closed' });
    const eqClosed = createYouTubeAudioEq({ getAudioContextCtor: closedHarness.getAudioContextCtor });
    const closedRes = await eqClosed.setMode('lowpass', { id: 'closed' });
    expect(closedRes.ok).toBe(false);
    expect(closedRes.reason).toBe('context-closed');
    expect(closedHarness.createdContexts[0].sourceCalls).toHaveLength(0);

    // mediaKeys（Widevine/EME）須於呼叫 createMediaElementSource 前攔截
    const emeHarness = makeMockHarness();
    const eqEme = createYouTubeAudioEq({ getAudioContextCtor: emeHarness.getAudioContextCtor });
    const emeRes = await eqEme.setMode('lowpass', { id: 'eme', mediaKeys: {} });
    expect(emeRes.ok).toBe(false);
    expect(emeRes.reason).toBe('media-source-unavailable');
    expect(emeHarness.createdContexts).toHaveLength(0);

    // 跨來源且未設 crossOrigin 須攔截；同源 blob:https://www.youtube.com/... 須允許
    const prevLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
    Object.defineProperty(globalThis, 'location', {
      value: { origin: 'https://www.youtube.com', href: 'https://www.youtube.com/watch?v=abc12345678' },
      configurable: true,
      writable: true,
    });
    try {
      const corsHarness = makeMockHarness();
      const eqCors = createYouTubeAudioEq({ getAudioContextCtor: corsHarness.getAudioContextCtor });
      const crossRes = await eqCors.setMode('lowpass', {
        id: 'cross',
        currentSrc: 'https://cdn.example.com/audio.mp4',
        crossOrigin: null,
      });
      expect(crossRes.ok).toBe(false);
      expect(crossRes.reason).toBe('media-source-unavailable');
      expect(corsHarness.createdContexts).toHaveLength(0);

      // HTML5 中 crossorigin="" 代表 anonymous CORS 模式，不得誤擋
      const anonCorsRes = await eqCors.setMode('lowpass', {
        id: 'anon-cors',
        currentSrc: 'https://cdn.example.com/audio.mp4',
        crossOrigin: '',
      });
      expect(anonCorsRes.ok).toBe(true);
      expect(anonCorsRes.mode).toBe('lowpass');

      const blobRes = await eqCors.setMode('lowpass', {
        id: 'blob',
        currentSrc: 'blob:https://www.youtube.com/11111111-2222-3333-4444-555555555555',
        crossOrigin: null,
      });
      expect(blobRes.ok).toBe(true);
      expect(blobRes.mode).toBe('lowpass');
    } finally {
      if (prevLocation === undefined) Reflect.deleteProperty(globalThis, 'location');
      else Object.defineProperty(globalThis, 'location', prevLocation);
    }

    const drmHarness = makeMockHarness({ throwOnCreateSource: true });
    const eqDrm = createYouTubeAudioEq({ getAudioContextCtor: drmHarness.getAudioContextCtor });
    const drmRes = await eqDrm.setMode('lowpass', { id: 'drm' });
    expect(drmRes.ok).toBe(false);
    expect(drmRes.mode).toBe('bypass');
    expect(drmRes.reason).toBe('media-source-unavailable');
    expect(eqDrm.getMode()).toBe('bypass');
  });

  test('中段交叉淡化重新排程時以當下增益值錨定，且切換至第二支影片會將前一支退回 bypass', async () => {
    const harness = makeMockHarness();
    const eq = createYouTubeAudioEq({ getAudioContextCtor: harness.getAudioContextCtor });
    const video1 = { id: 'v1' };
    const video2 = { id: 'v2' };

    await eq.setMode('lowpass', video1);
    const ctx = harness.createdContexts[0];
    const [dry1, lp1, hp1] = ctx.gainNodes;

    // 模擬淡化進行中（currentTime = 1.26、數值停在中間值 0.4）突然改切 highpass
    ctx.currentTime = 1.26;
    lp1.gain.value = 0.4;
    dry1.gain.events = [];
    lp1.gain.events = [];
    hp1.gain.events = [];

    await eq.setMode('highpass', video1);
    expect(lp1.gain.events).toEqual([
      { type: 'cancel', time: 1.26 },
      { type: 'set', value: 0.4, time: 1.26 },
      { type: 'ramp', value: 0, time: 1.26 + CROSSFADE_SEC },
    ]);
    expect(hp1.gain.events).toContainEqual({
      type: 'ramp',
      value: 1,
      time: 1.26 + CROSSFADE_SEC,
    });

    // 切換至另一支 <video> 時，前一支影片的節點鏈必須退回 dry bypass
    await eq.setMode('lowpass', video2);
    expect(dry1.gain.value).toBe(1);
    expect(lp1.gain.value).toBe(0);
    expect(hp1.gain.value).toBe(0);
    const [, lp2] = ctx.gainNodes.slice(3);
    expect(lp2.gain.value).toBe(1);
  });

  test('bypassVideo 與 resetToBypass 切回原音但不關閉 AudioContext，resumeIfAttached 僅喚醒已綁定影片（含 interrupted）', async () => {
    const harness = makeMockHarness();
    const eq = createYouTubeAudioEq({ getAudioContextCtor: harness.getAudioContextCtor });
    const attachedVideo = { id: 'attached' };
    const detachedVideo = { id: 'detached' };

    await eq.setMode('lowpass', attachedVideo);
    const ctx = harness.createdContexts[0];
    const [dryGain, lpGain, hpGain] = ctx.gainNodes;
    expect(lpGain.gain.value).toBe(1);

    eq.resetToBypass();
    expect(eq.getMode()).toBe('bypass');
    expect(dryGain.gain.value).toBe(1);
    expect(lpGain.gain.value).toBe(0);
    expect(hpGain.gain.value).toBe(0);
    expect(ctx.closeCalls).toBe(0);

    // 暫停或 interrupted 後再次播放時僅對已綁定影片呼叫 resume()
    ctx.state = 'suspended';
    eq.resumeIfAttached(detachedVideo);
    expect(ctx.resumeCalls).toBe(0);
    eq.resumeIfAttached(attachedVideo);
    expect(ctx.resumeCalls).toBe(1);
    ctx.state = 'interrupted';
    eq.resumeIfAttached(attachedVideo);
    expect(ctx.resumeCalls).toBe(2);

    // bypassVideo 遇到未綁定元素時不應建立新的 AudioContext
    eq.bypassVideo(detachedVideo);
    expect(harness.createdContexts).toHaveLength(1);
    expect(ctx.closeCalls).toBe(0);
  });
});
