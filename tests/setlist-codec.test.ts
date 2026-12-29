/* 檔案用途：測試週課堂曲目講義（Setlist v1）白名單驗證、防原型污染、HTTPS demoUrl 防護、YouTube ID 與壓縮往返。所在層：單元測試。主要關聯：src/setlist-codec.js。 */

import { describe, expect, test } from 'bun:test';
import {
  MAX_PAYLOAD_BYTES,
  URL_SAFE_CHAR_LIMIT,
  decodeSetlistPayload,
  encodeSetlistPayload,
  isSafeHttpsUrl,
  validateSetlist,
} from '../src/setlist-codec.js';
import { encodeSharePayload } from '../src/share-codec.js';

const sampleFiveSongSetlist = {
  v: 1 as const,
  kind: 'setlist' as const,
  title: 'Week 4 · Conga Tumbao 與 2-3 Clave',
  teacher: '阿明老師',
  dateLabel: '2026-W18',
  summary: '本週五首由慢到快：前兩首只抓 1&5 與 Conga 雙擊，後三首加入盲聽遮罩測試 Son Clave。',
  demoNote: '示範影片 0:45 有 4 拍過門翻拍，記得聽完再踩第 1 拍。',
  demoUrl: 'https://www.youtube.com/watch?v=HEv0iBz4Xlc',
  tracks: [
    {
      id: 'w4-1',
      vid: 'HEv0iBz4Xlc',
      title: 'CALLE VAPOR - NOCHECITA',
      focus: '1-5' as const,
      note: '暖身抓 1 & 5，先不要管銅管。',
      suggestedRate: 0.75,
    },
    {
      id: 'w4-2',
      vid: 'r2-N4hh2DWM',
      title: 'Maite Hontelé - Nochecita',
      focus: 'conga' as const,
      note: '專心聽 4/4& 與 8/8& Open Tone 雙擊。',
      suggestedRate: 0.75,
    },
    {
      id: 'w4-3',
      vid: 'qkoqQUcGH1A',
      title: 'Marc Anthony x Karol G - Donde Muere el Orgullo',
      focus: 'son-clave' as const,
      note: '用減法濾鏡過濾人聲，只看木魚擊點。',
      suggestedRate: 0.85,
    },
    {
      id: 'w4-4',
      vid: 'OYtHvS7n7ic',
      title: 'Como en el Idilio',
      focus: 'rumba-clave' as const,
      note: '注意第 3 擊延後半拍（4& / 8&）。',
      suggestedRate: 1,
    },
    {
      id: 'w4-5',
      vid: 'dQw4w9WgXcQ',
      title: '綜合挑戰曲（示範 ID）',
      focus: 'all' as const,
      note: '嘗試全程開啟盲聽遮罩，快跑拍再按住 P 偷看。',
      suggestedRate: 1.15,
    },
  ],
};

function makeTrack(idx: number) {
  return {
    id: `t-${idx}`,
    vid: 'HEv0iBz4Xlc',
    title: `Song ${idx}`,
    focus: 'conga' as const,
    note: '',
  };
}

describe('encodeSetlistPayload / decodeSetlistPayload', () => {
  test('5 首歌週課表壓縮往返且符合 URL_SAFE_CHAR_LIMIT', async () => {
    const encoded = await encodeSetlistPayload(sampleFiveSongSetlist);
    expect(encoded.token.startsWith('z1.') || encoded.token.startsWith('j1.')).toBe(true);
    expect(encoded.fullHash.startsWith('#set=')).toBe(true);
    expect(encoded.charLength).toBe(encoded.fullHash.length);
    expect(encoded.fitsUrl).toBe(true);
    expect(encoded.charLength).toBeLessThanOrEqual(URL_SAFE_CHAR_LIMIT);

    // 支援完整網址、#set=... 與裸 token 三種解碼入口
    const fromFullUrl = await decodeSetlistPayload(`https://clavepad.example/handout.html${encoded.fullHash}`);
    const fromHash = await decodeSetlistPayload(encoded.fullHash);
    const fromBareToken = await decodeSetlistPayload(encoded.token);

    expect(fromFullUrl).toEqual(encoded.payload);
    expect(fromHash).toEqual(encoded.payload);
    expect(fromBareToken).toEqual(encoded.payload);
    expect(fromFullUrl.tracks.length).toBe(5);
    expect(fromFullUrl.demoUrl).toBe('https://www.youtube.com/watch?v=HEv0iBz4Xlc');
    expect(fromFullUrl.tracks[2].suggestedRate).toBe(0.85);
  });

  test('支援 6 首歌且可攜帶真實 ClavePad shareToken 往返', async () => {
    const encodedSong = await encodeSharePayload({
      v: 1,
      vid: 'HEv0iBz4Xlc',
      title: '加碼複習曲',
      claveType: 'son',
      fallbackBpm: 168,
      loop: { aMs: 12000, bMs: 24000 },
      anchors: [{ ms: 12000, beats: 8, clave: '2-3' }],
      layers: [],
    });
    const sixSongs = {
      ...sampleFiveSongSetlist,
      tracks: [
        ...sampleFiveSongSetlist.tracks,
        {
          id: 'w4-6',
          vid: 'HEv0iBz4Xlc',
          title: '加碼複習曲',
          focus: 'conga' as const,
          note: '附精簡共筆 token。',
          shareToken: encodedSong.token,
          suggestedRate: 0.5,
        },
      ],
    };
    const encoded = await encodeSetlistPayload(sixSongs);
    expect(encoded.fitsUrl).toBe(true);

    const decoded = await decodeSetlistPayload(encoded.fullHash);
    expect(decoded.tracks.length).toBe(6);
    expect(decoded.tracks[5].shareToken).toBe(encodedSong.token);
    expect(decoded.tracks[5].suggestedRate).toBe(0.5);

    // Base64URL 長度 % 4 === 1 為非法編碼，必須拒絕
    expect(() =>
      validateSetlist({
        ...sampleFiveSongSetlist,
        tracks: [{ ...makeTrack(1), shareToken: 'z1.abcdEFGH_0123-xyz' }],
      }),
    ).toThrow();
  });

  test('支援 j1. Base64URL 備援解碼並阻擋損毀或過大的 token', async () => {
    const minimal = {
      v: 1,
      kind: 'setlist',
      title: 'Fallback Test',
      tracks: [makeTrack(1)],
    };
    const jsonBytes = new TextEncoder().encode(JSON.stringify(minimal));
    let bin = '';
    for (let i = 0; i < jsonBytes.length; i++) bin += String.fromCharCode(jsonBytes[i]);
    const b64url = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const decoded = await decodeSetlistPayload(`#set=j1.${b64url}`);
    expect(decoded.title).toBe('Fallback Test');
    expect(decoded.tracks.length).toBe(1);

    await expect(decodeSetlistPayload('#set=x9.abc')).rejects.toThrow();
    await expect(decodeSetlistPayload('#set=z1.!!!')).rejects.toThrow();
    await expect(decodeSetlistPayload('#set=z1.AAAA')).rejects.toThrow();
    await expect(decodeSetlistPayload('')).rejects.toThrow();

    // 超過 MAX_PAYLOAD_BYTES 的 j1. 應在 JSON.parse 前被擋下
    const huge = 'a'.repeat(Math.ceil((MAX_PAYLOAD_BYTES + 100) * 4 / 3));
    await expect(decodeSetlistPayload(`#set=j1.${huge}`)).rejects.toThrow();
  });
});

describe('validateSetlist 安全護欄與邊界', () => {
  test('拒絕頂層與巢狀原型鏈污染鍵（__proto__ / constructor / prototype）', () => {
    const topProto = JSON.parse(
      '{"v":1,"kind":"setlist","title":"T","__proto__":{"polluted":true},"tracks":[{"id":"1","vid":"HEv0iBz4Xlc","title":"S"}]}',
    );
    expect(() => validateSetlist(topProto)).toThrow();

    const nestedCtor = JSON.parse(
      '{"v":1,"kind":"setlist","title":"T","tracks":[{"id":"1","vid":"HEv0iBz4Xlc","title":"S","constructor":{"x":1}}]}',
    );
    expect(() => validateSetlist(nestedCtor)).toThrow();

    const nestedProto = JSON.parse(
      '{"v":1,"kind":"setlist","title":"T","tracks":[{"id":"1","vid":"HEv0iBz4Xlc","title":"S","prototype":{}}]}',
    );
    expect(() => validateSetlist(nestedProto)).toThrow();
  });

  test('demoUrl 只接受 https:// 並拒絕 javascript:、data:、http: 等不安全協定', () => {
    expect(isSafeHttpsUrl('https://youtu.be/HEv0iBz4Xlc')).toBe(true);
    expect(isSafeHttpsUrl('http://example.com/demo')).toBe(false);
    expect(isSafeHttpsUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpsUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeHttpsUrl('https://user:pass@example.com/demo')).toBe(false);

    for (const badUrl of [
      'javascript:alert(1)',
      'data:text/html;base64,PHNjcmlwdD4=',
      'http://example.com/video',
      'vbscript:msgbox(1)',
      'ftp://example.com/file',
      'not a url',
      'https://user:pass@example.com/demo',
    ]) {
      expect(() =>
        validateSetlist({
          ...sampleFiveSongSetlist,
          demoUrl: badUrl,
        }),
      ).toThrow();
    }
  });

  test('拒絕無效 YouTube ID（vid）', () => {
    for (const badVid of ['', 'short', 'waytoolongid123', 'HEv0iBz4Xl!', 'https://evil.example/watch?v=HEv0iBz4Xlc', 'local:song.mp3']) {
      expect(() =>
        validateSetlist({
          ...sampleFiveSongSetlist,
          tracks: [{ ...makeTrack(1), vid: badVid }],
        }),
      ).toThrow();
    }

    // 貼上完整合法 YouTube 網址應正規化為 11 碼 vid
    const normalized = validateSetlist({
      ...sampleFiveSongSetlist,
      tracks: [{ ...makeTrack(1), vid: 'https://youtu.be/r2-N4hh2DWM' }],
    });
    expect(normalized.tracks[0].vid).toBe('r2-N4hh2DWM');
  });

  test('拒絕 0 首與超過 12 首曲目', () => {
    expect(() =>
      validateSetlist({
        ...sampleFiveSongSetlist,
        tracks: [],
      }),
    ).toThrow();

    const thirteen = Array.from({ length: 13 }, (_, i) => makeTrack(i + 1));
    expect(() =>
      validateSetlist({
        ...sampleFiveSongSetlist,
        tracks: thirteen,
      }),
    ).toThrow();

    const twelve = Array.from({ length: 12 }, (_, i) => makeTrack(i + 1));
    expect(
      validateSetlist({
        ...sampleFiveSongSetlist,
        tracks: twelve,
      }).tracks.length,
    ).toBe(12);
  });

  test('選填欄位預設值與 suggestedRate / focus / shareToken 安全驗證', () => {
    const minimal = validateSetlist({
      v: 1,
      kind: 'setlist',
      title: '  最小週課表  ',
      tracks: [
        {
          vid: 'HEv0iBz4Xlc',
          title: '  Nochecita  ',
        },
      ],
    });

    expect(minimal.title).toBe('最小週課表');
    expect(minimal.teacher).toBe('');
    expect(minimal.dateLabel).toBe('');
    expect(minimal.summary).toBe('');
    expect(minimal.demoNote).toBe('');
    expect('demoUrl' in minimal).toBe(false);
    expect(minimal.tracks[0].title).toBe('Nochecita');
    expect(minimal.tracks[0].focus).toBe('conga');
    expect(minimal.tracks[0].note).toBe('');
    expect(minimal.tracks[0].id.length).toBeGreaterThan(0);
    expect('shareToken' in minimal.tracks[0]).toBe(false);
    expect('suggestedRate' in minimal.tracks[0]).toBe(false);

    // 非法 suggestedRate
    for (const badRate of [0.49, 1.26, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, 'fast', true]) {
      expect(() =>
        validateSetlist({
          ...minimal,
          tracks: [{ ...minimal.tracks[0], suggestedRate: badRate }],
        }),
      ).toThrow();
    }

    // 非法 focus 與 shareToken
    expect(() =>
      validateSetlist({
        ...minimal,
        tracks: [{ ...minimal.tracks[0], focus: 'invalid-focus' }],
      }),
    ).toThrow();

    expect(() =>
      validateSetlist({
        ...minimal,
        tracks: [{ ...minimal.tracks[0], shareToken: 'javascript:alert(1)' }],
      }),
    ).toThrow();

    // 錯誤版本與 kind
    expect(() => validateSetlist({ ...minimal, v: 2 })).toThrow();
    expect(() => validateSetlist({ ...minimal, kind: 'document' })).toThrow();
  });

  test('重複的 64 字元滿長曲目 ID 會保留尾碼空間去重且不陷入無窮迴圈', () => {
    const fullId = 'a'.repeat(64);
    const collidedSuffixId = `${'a'.repeat(62)}-2`;

    // 12 首全部使用同一個 64 字元 ID（涵蓋 1 位數 -2..-9 與 2 位數 -10..-12 尾碼）
    const twelveSame = validateSetlist({
      ...sampleFiveSongSetlist,
      tracks: Array.from({ length: 12 }, (_, idx) => ({
        ...makeTrack(idx + 1),
        id: fullId,
      })),
    });
    const twelveIds = twelveSame.tracks.map((track) => track.id);
    expect(new Set(twelveIds).size).toBe(12);
    for (const id of twelveIds) {
      expect(id.length).toBeLessThanOrEqual(64);
    }
    expect(twelveIds[0]).toBe(fullId);
    expect(twelveIds[1]).toBe(`${'a'.repeat(62)}-2`);
    expect(twelveIds[9]).toBe(`${'a'.repeat(61)}-10`);

    // 若 -2 候選 ID 已先被前一首佔用，必須繼續遞增到 -3 且維持長度 <= 64
    const withPreexistingSuffix = validateSetlist({
      ...sampleFiveSongSetlist,
      tracks: [
        { ...makeTrack(1), id: collidedSuffixId },
        { ...makeTrack(2), id: fullId },
        { ...makeTrack(3), id: fullId },
      ],
    });
    const suffixIds = withPreexistingSuffix.tracks.map((track) => track.id);
    expect(suffixIds).toEqual([collidedSuffixId, fullId, `${'a'.repeat(62)}-3`]);
    expect(new Set(suffixIds).size).toBe(3);
  });
});
