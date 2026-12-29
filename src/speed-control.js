/* 檔案用途：純播放速度控制模組（夾限、0.05× 四捨五入、YouTube 固定檔位貼齊與步進）。所在層：純邏輯工具（零 DOM 相依）。主要關聯：src/app.js、tests/speed-control.test.ts。 */

export const SPEED_MIN = 0.25;
export const SPEED_MAX = 2.0;
export const SPEED_STEP = 0.05;

/** Salsa 常用速度快捷鍵（特別納入 0.85×／0.90× 黃金練耳區間） */
export const QUICK_SPEED_PRESETS = Object.freeze([0.5, 0.75, 0.85, 0.9, 1, 1.25]);

/** YouTube IFrame API 尚未回報可用檔位時的標準預設清單 */
export const DEFAULT_YOUTUBE_RATES = Object.freeze([0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);

/**
 * 清理並排序可用倍速陣列；無有效項目時回退預設 YouTube 檔位。
 * @param {readonly number[] | null | undefined} availableRates
 * @returns {number[]}
 */
function normalizeAvailableRates(availableRates) {
  if (!Array.isArray(availableRates)) {
    return [...DEFAULT_YOUTUBE_RATES];
  }
  const unique = new Set();
  for (const rate of availableRates) {
    if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) {
      unique.add(rate);
    }
  }
  if (unique.size === 0) {
    return [...DEFAULT_YOUTUBE_RATES];
  }
  return [...unique].sort((a, b) => a - b);
}

/**
 * 將播放速度夾限於 [0.25, 2.0] 並對齊最近的 0.05×。
 * 先乘以步進倒數（20）再取整，避開二進位浮點數（例如 0.8500000000000001）誤差。
 * @param {unknown} rate
 * @returns {number}
 */
export function clampSpeed(rate) {
  const num = typeof rate === 'number'
    ? rate
    : (typeof rate === 'string' && rate.trim() !== '' ? Number(rate) : NaN);
  if (!Number.isFinite(num)) {
    return 1;
  }
  const clamped = Math.min(SPEED_MAX, Math.max(SPEED_MIN, num));
  const invStep = Math.round(1 / SPEED_STEP);
  const rounded = Math.round(clamped * invStep) / invStep;
  return Number(rounded.toFixed(2));
}

/**
 * 格式化速度標籤（固定兩位小數＋乘號，例如 '0.85×'、'1.00×'）。
 * @param {unknown} rate
 * @returns {string}
 */
export function formatSpeedLabel(rate) {
  return `${clampSpeed(rate).toFixed(2)}×`;
}

/**
 * 依播放模式解析實際套用的速度與誠實提示訊息。
 * - local：保留連續 0.05× 微調並啟用原音高保護（preservesPitch）
 * - youtube：貼齊播放器回報的離散檔位；若與請求值相差 >= 0.01，明確告知已貼齊
 * @param {unknown} requestedRate
 * @param {'local' | 'youtube'} mode
 * @param {readonly number[] | null | undefined} [availableRates]
 * @returns {{ requestedRate: number, appliedRate: number, snapped: boolean, note: string }}
 */
export function resolveAppliedSpeed(requestedRate, mode, availableRates) {
  const clamped = clampSpeed(requestedRate);
  if (mode === 'local') {
    return {
      requestedRate: clamped,
      appliedRate: clamped,
      snapped: false,
      note: '本機模式支援 0.25×–2.00×（每 0.05× 微調，保留原音高）',
    };
  }

  const rates = normalizeAvailableRates(availableRates);
  let appliedRate = rates[0];
  let minDiff = Math.abs(appliedRate - clamped);
  for (let i = 1; i < rates.length; i += 1) {
    const diff = Math.abs(rates[i] - clamped);
    // 同距離時偏好較慢檔位（以嚴格小於比較），較利於 Salsa 聽拍練習
    if (diff < minDiff) {
      appliedRate = rates[i];
      minDiff = diff;
    }
  }

  const snapped = Math.abs(appliedRate - clamped) >= 0.01;
  const note = snapped
    ? `YouTube 僅提供固定檔位，已將 ${formatSpeedLabel(clamped)} 貼齊至 ${formatSpeedLabel(appliedRate)}；想練 0.85×／0.90× 黃金區間可改選本機音檔`
    : `YouTube 實際播放 ${formatSpeedLabel(appliedRate)}（固定檔位）；想微調 0.85×／0.90× 黃金區間可改選本機音檔`;

  return {
    requestedRate: clamped,
    appliedRate,
    snapped,
    note,
  };
}

/**
 * 依方向步進播放速度（direction: -1 降速、+1 加速）。
 * YouTube 模式直接跳至嚴格較高／較低的下一個離散檔位，避免卡在同一檔位。
 * @param {unknown} currentRate
 * @param {number} direction
 * @param {'local' | 'youtube'} mode
 * @param {readonly number[] | null | undefined} [availableRates]
 * @returns {number}
 */
export function stepSpeed(currentRate, direction, mode, availableRates) {
  const dir = direction < 0 ? -1 : direction > 0 ? 1 : 0;
  if (dir === 0) {
    return mode === 'local'
      ? clampSpeed(currentRate)
      : resolveAppliedSpeed(currentRate, mode, availableRates).appliedRate;
  }

  if (mode === 'local') {
    const base = clampSpeed(currentRate);
    return clampSpeed(base + dir * SPEED_STEP);
  }

  const rates = normalizeAvailableRates(availableRates);
  const rawCurrent = typeof currentRate === 'number' && Number.isFinite(currentRate) ? currentRate : 1;
  const eps = 0.001;

  if (dir > 0) {
    for (let i = 0; i < rates.length; i += 1) {
      if (rates[i] > rawCurrent + eps) {
        return rates[i];
      }
    }
    return rates[rates.length - 1];
  }

  for (let i = rates.length - 1; i >= 0; i -= 1) {
    if (rates[i] < rawCurrent - eps) {
      return rates[i];
    }
  }
  return rates[0];
}
