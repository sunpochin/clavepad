/* 檔案用途：Salsa LA On1 / NY On2 腳步對照純邏輯模組（與 16 格半拍網格對齊，並處理 4 拍過門停用後半段）。所在層：純邏輯層（零外部依賴，可與擴充套件共用）。主要關聯：app.js、beat-engine.js。 */

/**
 * 支援的腳步對照模式。
 * @type {readonly ['off', 'on1', 'on2']}
 */
export const FOOTWORK_MODES = Object.freeze(['off', 'on1', 'on2']);

/**
 * @typedef {'off' | 'on1' | 'on2'} FootworkMode
 * @typedef {'step' | 'pause' | 'bridge-off'} FootworkAction
 * @typedef {'forward' | 'back' | null} BreakDirection
 * @typedef {'slap' | 'open' | null} PercussionCue
 *
 * @typedef {object} FootworkBeat
 * @property {number} beat - 拍號（1..8）
 * @property {number} step - 對應 16 格半拍網格的整拍索引（0, 2, 4, 6, 8, 10, 12, 14）
 * @property {boolean} active - 該拍是否實際踩步（暫停拍與 4 拍過門停用拍為 false）
 * @property {boolean} inactive - 是否因 4 拍過門（phraseBeats === 4）而停用
 * @property {FootworkAction} action - 動作類型：'step' 踩步、'pause' 暫停／預備、'bridge-off' 過門停用
 * @property {boolean} isBreak - 是否為前後轉向的 Break step（On1 為 1/5；On2 為 2/6）
 * @property {BreakDirection} breakDir - Break 方向（'forward' 前踩 / 'back' 後踩 / null）
 * @property {string} stepLabel - 簡短繁體中文動作標籤
 * @property {PercussionCue} percussionCue - 與打擊樂對齊的提示（On2 的 2/6 為 'slap'、4/8 為 'open'）
 * @property {string} percussionLabel - 打擊樂對照文字（空字串表示無特定對照）
 *
 * @typedef {object} FootworkMap
 * @property {FootworkMode} mode
 * @property {4 | 8} phraseBeats
 * @property {FootworkBeat[]} beats
 */

const FOOTWORK_LEGENDS = Object.freeze({
  off: '腳步對照已關閉；需要對照雙腳節奏時可切換 LA On1 或 NY On2。',
  on1: 'LA On1：1-2-3 前踩、5-6-7 後踩，第 4 與 8 拍暫停換重心；第 1 拍（前）與第 5 拍（後）為 Break 轉向拍。',
  on2: 'NY On2：1 與 5 拍預備暫停，2-3-4 / 6-7-8 踩步；2 & 6 拍對齊 Conga Slap（Break 轉向），4 & 8 拍踩在 Conga Open（pa-pa 錨點）。',
});

/**
 * 將外部輸入正規化為合法的 FootworkMode；未知值一律安全退回 'off'，避免 UI 出現未定義狀態。
 * @param {unknown} mode
 * @returns {FootworkMode}
 */
function normalizeFootworkMode(mode) {
  if (mode === 'on1' || mode === 'on2' || mode === 'off') return mode;
  return 'off';
}

/**
 * 產生與 16 格半拍網格（steps 0..15）整拍位置對齊的 8 拍腳步對照表。
 * - 獨立於 `beat-engine.js` 之外，確保純邏輯可單測且不更動 v1 共筆檔案結構。
 * - 當樂句為 4 拍過門（phraseBeats === 4）時，第 5–8 拍會明確標記 `inactive: true` 與 `action: 'bridge-off'`，
 *   防止畫面在翻拍過門時誤亮不存在的後半句拍點。
 *
 * @param {FootworkMode | string} mode
 * @param {number} [phraseBeats=8]
 * @returns {FootworkMap}
 */
export function getFootworkMap(mode, phraseBeats = 8) {
  const safeMode = normalizeFootworkMode(mode);
  const safePhraseBeats = phraseBeats === 4 ? 4 : 8;

  if (safeMode === 'off') {
    return {
      mode: 'off',
      phraseBeats: safePhraseBeats,
      beats: [],
    };
  }

  /** @type {FootworkBeat[]} */
  const beats = [];

  for (let beat = 1; beat <= 8; beat++) {
    const step = (beat - 1) * 2;
    const isBridgeOff = safePhraseBeats === 4 && beat > 4;

    if (isBridgeOff) {
      beats.push({
        beat,
        step,
        active: false,
        inactive: true,
        action: 'bridge-off',
        isBreak: false,
        breakDir: null,
        stepLabel: '—',
        percussionCue: null,
        percussionLabel: '',
      });
      continue;
    }

    if (safeMode === 'on1') {
      const isPause = beat === 4 || beat === 8;
      const isForwardBreak = beat === 1;
      const isBackBreak = beat === 5;
      const isBreak = isForwardBreak || isBackBreak;

      beats.push({
        beat,
        step,
        active: !isPause,
        inactive: false,
        action: isPause ? 'pause' : 'step',
        isBreak,
        breakDir: isForwardBreak ? 'forward' : isBackBreak ? 'back' : null,
        stepLabel: isPause ? '停' : isForwardBreak ? '前踩' : isBackBreak ? '後踩' : '踩',
        percussionCue: null,
        percussionLabel: '',
      });
      continue;
    }

    // NY On2：1 與 5 拍為預備／暫停，2/6 拍對齊 Conga Slap（Break 轉向），4/8 拍對齊 Conga Open（pa-pa 錨點）
    const isPause = beat === 1 || beat === 5;
    const isForwardBreak = beat === 2;
    const isBackBreak = beat === 6;
    const isBreak = isForwardBreak || isBackBreak;
    const isOpen = beat === 4 || beat === 8;
    const percussionCue = isBreak ? 'slap' : isOpen ? 'open' : null;
    const percussionLabel = isBreak ? 'Conga Slap' : isOpen ? 'Conga Open (pa-pa)' : '';

    beats.push({
      beat,
      step,
      active: !isPause,
      inactive: false,
      action: isPause ? 'pause' : 'step',
      isBreak,
      breakDir: isForwardBreak ? 'forward' : isBackBreak ? 'back' : null,
      stepLabel: isPause ? '預備' : isForwardBreak ? '前踩' : isBackBreak ? '後踩' : '踩',
      percussionCue,
      percussionLabel,
    });
  }

  return {
    mode: safeMode,
    phraseBeats: safePhraseBeats,
    beats,
  };
}

/**
 * 取得簡明繁體中文腳步與打擊樂對照說明；未知模式安全退回 'off' 說明。
 * @param {FootworkMode | string} mode
 * @returns {string}
 */
export function getFootworkLegend(mode) {
  const safeMode = normalizeFootworkMode(mode);
  return FOOTWORK_LEGENDS[safeMode];
}
