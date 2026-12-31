/* 檔案用途：預載使用者指定的 4 首真實 Salsa YouTube 歌曲與明確標示為 [示範範本] 的三層共筆初始結構。所在層：資料種子層。主要關聯：app.js、share-codec.ts。 */

import type { ClaveType } from './beat-engine.js';
import type { BeatMapDocument } from './share-codec.js';

export interface PresetSong {
  vid: string;
  title: string;
  channel: string;
  durationSec: number;
  durationLabel: string;
  embedCheck: 'ok' | 'blocked';
  embedNote: string;
  defaultClaveType: ClaveType;
  defaultBpm: number;
  doc: BeatMapDocument;
}

export const PRESET_SONGS: readonly PresetSong[] = [
  {
    vid: 'HEv0iBz4Xlc',
    title: 'CALLE VAPOR - NOCHECITA',
    channel: 'Calle Vapor',
    durationSec: 512,
    durationLabel: '8:32',
    embedCheck: 'ok',
    embedNote: '實測可嵌入播放（playableInEmbed: true）',
    defaultClaveType: 'son',
    defaultBpm: 168,
    doc: {
      v: 1,
      vid: 'HEv0iBz4Xlc',
      title: 'CALLE VAPOR - NOCHECITA',
      claveType: 'son',
      fallbackBpm: 168,
      loop: { aMs: 12000, bMs: 28000 },
      // 這裡的錨點為方便介面試玩的示範起點，實際上課請用「點第 1 拍 (T)」依耳朵微調
      anchors: [
        { ms: 12000, beats: 8, clave: '2-3' },
        { ms: 14857, beats: 8, clave: '2-3' },
        { ms: 17714, beats: 8, clave: '2-3' },
        { ms: 20571, beats: 8, clave: '2-3' },
      ],
      layers: [
        {
          id: 'teacher-default',
          role: 'teacher',
          author: '老師範本',
          notes: [
            {
              id: 'cv-t1',
              startMs: 12000,
              endMs: 20571,
              tag: 'conga',
              text: '[示範範本] 先開「Conga」濾鏡只聽 4/4& 與 8/8& 的 pa-pa 雙擊，不要管主唱跟銅管。',
            },
            {
              id: 'cv-t2',
              startMs: 17714,
              endMs: 23428,
              tag: 'clave',
              text: '[示範範本] 切換「Son Clave」並開啟盲聽毛玻璃，試著聽出 2-3 的第 5 擊再掀開對答案。',
            },
            {
              id: 'cv-t3',
              startMs: 23428,
              endMs: 28000,
              tag: 'move',
              text: '[示範範本] 這段 8 拍適合練 basic + crossbody lead，先點右下角「循環這段」慢慢聽。',
            },
          ],
        },
        {
          id: 'student-peer-demo',
          role: 'student',
          author: '示範同學',
          notes: [
            {
              id: 'cv-s1',
              startMs: 14857,
              tag: 'tip',
              text: '[示範範本] 老師這段 20 秒我開 0.75× 聽起來最清楚，建議先按「設 A-B 循環」。',
            },
          ],
        },
      ],
    },
  },
  {
    vid: 'r2-N4hh2DWM',
    title: 'Maite Hontelé - Nochecita ft. Herencia de Timbiquí',
    channel: 'Maite Hontelé',
    durationSec: 356,
    durationLabel: '5:56',
    embedCheck: 'ok',
    embedNote: '實測可嵌入播放（playableInEmbed: true）',
    defaultClaveType: 'son',
    defaultBpm: 162,
    doc: {
      v: 1,
      vid: 'r2-N4hh2DWM',
      title: 'Maite Hontelé - Nochecita ft. Herencia de Timbiquí',
      claveType: 'son',
      fallbackBpm: 162,
      loop: { aMs: 16000, bMs: 32000 },
      anchors: [
        { ms: 16000, beats: 8, clave: '2-3' },
        { ms: 18963, beats: 8, clave: '2-3' },
        { ms: 21926, beats: 8, clave: '2-3' },
      ],
      layers: [
        {
          id: 'teacher-default',
          role: 'teacher',
          author: '老師範本',
          notes: [
            {
              id: 'mh-t1',
              startMs: 16000,
              endMs: 24889,
              tag: 'tip',
              text: '[示範範本] 同名曲《Nochecita》不同編曲！可對照前首 Calle Vapor 感受節奏氛圍差異。',
            },
            {
              id: 'mh-t2',
              startMs: 21926,
              tag: 'clave',
              text: '[示範範本] 實際標記時請用下方「點第 1 拍 (T)」跟著歌曲真正的第一拍重設錨點。',
            },
          ],
        },
      ],
    },
  },
  {
    vid: 'qkoqQUcGH1A',
    title: 'Marc Anthony x Karol G - Donde Muere el Orgullo (2026)',
    channel: 'Eldorado Música',
    durationSec: 227,
    durationLabel: '3:47',
    embedCheck: 'ok',
    embedNote: '實測可嵌入播放（playableInEmbed: true）',
    defaultClaveType: 'son',
    defaultBpm: 182,
    doc: {
      v: 1,
      vid: 'qkoqQUcGH1A',
      title: 'Marc Anthony x Karol G - Donde Muere el Orgullo (2026)',
      claveType: 'son',
      fallbackBpm: 182,
      loop: { aMs: 10000, bMs: 26000 },
      anchors: [
        { ms: 10000, beats: 8, clave: '3-2' },
        { ms: 12637, beats: 8, clave: '3-2' },
        { ms: 15275, beats: 8, clave: '3-2' },
      ],
      layers: [
        {
          id: 'teacher-default',
          role: 'teacher',
          author: '老師範本',
          notes: [
            {
              id: 'ma-t1',
              startMs: 10000,
              endMs: 15275,
              tag: 'break',
              text: '[示範範本] 現代流行混音常有人聲／銅管較大聲，這裡非常適合測試「減法濾鏡」而不是做音量跳動。',
            },
          ],
        },
      ],
    },
  },
  {
    vid: 'OYtHvS7n7ic',
    title: 'Marc Anthony, NATHY PELUSO - Como en el Idilio',
    channel: 'marcanthonyVEVO',
    durationSec: 274,
    durationLabel: '4:34',
    embedCheck: 'blocked',
    embedNote: '此主機區域實測 UNPLAYABLE（台灣 IP 可能不同，恰好測試本機音檔備援）',
    defaultClaveType: 'son',
    defaultBpm: 176,
    doc: {
      v: 1,
      vid: 'OYtHvS7n7ic',
      title: 'Marc Anthony, NATHY PELUSO - Como en el Idilio',
      claveType: 'son',
      fallbackBpm: 176,
      loop: { aMs: 8000, bMs: 24000 },
      anchors: [
        { ms: 8000, beats: 8, clave: '3-2' },
        { ms: 10727, beats: 8, clave: '3-2' },
        { ms: 13455, beats: 8, clave: '3-2' },
      ],
      layers: [
        {
          id: 'teacher-default',
          role: 'teacher',
          author: '老師範本',
          notes: [
            {
              id: 'id-t1',
              startMs: 8000,
              endMs: 16182,
              tag: 'tip',
              text: '[示範範本] VEVO 官方片在部分地區或環境會阻擋嵌入；若跳錯誤，可點上方「改用本機音檔」無縫接續同一份共筆。',
            },
          ],
        },
      ],
    },
  },
];

/** 建立任意新 YouTube 影片或本機檔案的空白共筆骨架 */
export function createBlankDocument(vid: string, title: string = ''): BeatMapDocument {
  return {
    v: 1,
    vid,
    title: title || `YouTube 影片 ${vid}`,
    claveType: 'son',
    fallbackBpm: 180,
    loop: { aMs: null, bMs: null },
    anchors: [],
    layers: [],
  };
}

export function findPresetByVid(vid: string): PresetSong | null {
  return PRESET_SONGS.find((song) => song.vid === vid) || null;
}
