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

function makeMockHarness(options: {
  initialState?: 'running' | 'suspended';
  throwOnCreateSource?: boolean;
  resumeImpl?: (ctx: MockAudioContext) => Promise<void>;
} = {}) {
  const createdContexts: MockAudioContext[] = [];

  class MockAudioContext {
    state: 'running' | 'suspended' = options.initialState ?? 'running';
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
    expect(FILTER_Q).toBeCloseTo(Math.SQRT1_2, 10);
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
      expect(node.Q.value).toBeCloseTo(Math.SQRT1_2, 10);
    }
    for (const node of hpNodes) {
      expect(node.frequency.value).toBe(1800);
      expect(node.Q.value).toBeCloseTo(Math.SQRT1_2, 10);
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

  test('AudioContext 為 suspended 時自動 resume，失敗或仍暫停時誠實退回 bypass', async () => {
    const okHarness = makeMockHarness({ initialState: 'suspended' });
    const okEq = createYouTubeAudioEq({ getAudioContextCtor: okHarness.getAudioContextCtor });
    const videoA = { id: 'a' };

    const okRes = await okEq.setMode('lowpass', videoA);
    expect(okRes).toEqual({ ok: true, mode: 'lowpass', attached: true });
    expect(okHarness.createdContexts[0].resumeCalls).toBe(1);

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
    const [dryGain, lpGain, hpGain] = failHarness.createdContexts[0].gainNodes;
    expect(dryGain.gain.value).toBe(1);
    expect(lpGain.gain.value).toBe(0);
    expect(hpGain.gain.value).toBe(0);
  });

  test('非同步 resume 期間若使用者切回 bypass，晚到的結果不得覆蓋新模式', async () => {
    let resolveResume: (() => void) | null = null;
    const harness = makeMockHarness({
      initialState: 'suspended',
      resumeImpl: (ctx) =>
        new Promise<void>((resolve) => {
          resolveResume = () => {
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

    expect(resolveResume).not.toBeNull();
    resolveResume?.();
    const settled = await pendingLowpass;
    expect(settled.stale).toBe(true);
    expect(eq.getMode()).toBe('bypass');

    const [dryGain, lpGain, hpGain] = harness.createdContexts[0].gainNodes;
    expect(dryGain.gain.value).toBe(1);
    expect(lpGain.gain.value).toBe(0);
    expect(hpGain.gain.value).toBe(0);
  });

  test('缺少播放器、不支援 Web Audio 或 createMediaElementSource 拋錯時安全退回', async () => {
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

    const drmHarness = makeMockHarness({ throwOnCreateSource: true });
    const eqDrm = createYouTubeAudioEq({ getAudioContextCtor: drmHarness.getAudioContextCtor });
    const drmRes = await eqDrm.setMode('lowpass', { id: 'drm' });
    expect(drmRes.ok).toBe(false);
    expect(drmRes.mode).toBe('bypass');
    expect(drmRes.reason).toBe('media-source-unavailable');
    expect(eqDrm.getMode()).toBe('bypass');
  });

  test('bypassVideo 與 resetToBypass 切回原音但不關閉 AudioContext，resumeIfAttached 僅喚醒已綁定影片', async () => {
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

    // 暫停後再次播放時僅對已綁定影片呼叫 resume()
    ctx.state = 'suspended';
    eq.resumeIfAttached(detachedVideo);
    expect(ctx.resumeCalls).toBe(0);
    eq.resumeIfAttached(attachedVideo);
    expect(ctx.resumeCalls).toBe(1);

    // bypassVideo 遇到未綁定元素時不應建立新的 AudioContext
    eq.bypassVideo(detachedVideo);
    expect(harness.createdContexts).toHaveLength(1);
    expect(ctx.closeCalls).toBe(0);
  });
});
