/* 檔案用途：一鍵即點即標（Quick Stamp）純邏輯決策與筆記物件建構器。所在層：純邏輯模組（零外部依賴）。主要關聯：app.js、share-codec.ts。 */

export type StampTag = 'conga' | 'clave' | 'move' | 'break' | 'tip';
export type TagChipAction = 'stamp' | 'select';

export interface InstantStampNote {
  id: string;
  startMs: number;
  tag: StampTag;
  text: string;
  updatedAt: string;
}

export interface TagChipActionParams {
  isEditing?: boolean;
  draftText?: string | null;
}

export interface BuildInstantStampNoteParams {
  tag: string;
  startMs: number;
  id?: string;
  nowIso?: string;
}

export interface BuildInstantStampResultParams {
  stampTag: string;
  draftTag?: string;
  startMs: number;
  id?: string;
  nowIso?: string;
}

export interface InstantStampResult {
  note: InstantStampNote;
  draftTag: StampTag;
}

/** 允許秒標的 5 種標籤對應預設精簡文案（與 share-codec ALLOWED_TAGS 對齊，不額外引入相依性） */
export const DEFAULT_STAMP_LABELS: Readonly<Record<StampTag, string>> = Object.freeze({
  conga: 'Conga 標記',
  clave: 'Clave 標記',
  move: '動作標記',
  break: '斷拍標記',
  tip: '提醒標記',
});

function isStampTag(value: string): value is StampTag {
  return Object.hasOwn(DEFAULT_STAMP_LABELS, value);
}

/**
 * 決定點擊標籤膠囊時的行為。
 * 僅在「非編輯既有筆記」且「草稿文字為空白（含純空白）」時回傳 'stamp'，
 * 其餘情況一律回傳 'select'，避免使用者輸入說明到一半或編輯舊筆記時誤送出。
 */
export function decideTagChipAction(params: TagChipActionParams = {}): TagChipAction {
  const isEditing = Boolean(params?.isEditing);
  const trimmedDraft = String(params?.draftText ?? '').trim();
  return !isEditing && trimmedDraft.length === 0 ? 'stamp' : 'select';
}

/**
 * 建構符合 v: 1 共筆格式（可通過 validateDocument()）的秒標筆記物件。
 * 對無效標籤或負值／非有限數的 startMs 直接拋出明確錯誤，避免靜默寫入髒資料。
 */
export function buildInstantStampNote(params: BuildInstantStampNoteParams): InstantStampNote {
  const rawTag = params?.tag;
  const normalizedTag = typeof rawTag === 'string' ? rawTag.trim() : '';
  if (!isStampTag(normalizedTag)) {
    throw new Error(`不支援的秒標標籤：${String(rawTag)}`);
  }

  const rawStartMs = params?.startMs;
  if (typeof rawStartMs !== 'number' || !Number.isFinite(rawStartMs) || rawStartMs < 0) {
    throw new Error('秒標起點時間（startMs）必須為大於或等於 0 的有限數字。');
  }

  // 維持與 share-codec cleanId 相同的字元白名單與 64 字元上限，確保匯出與合併不出錯
  let noteId = '';
  if (typeof params?.id === 'string') {
    noteId = params.id.trim().replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 64);
  }
  if (!noteId) {
    noteId = `stamp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  }

  const rawIso = typeof params?.nowIso === 'string' ? params.nowIso.trim() : '';
  const updatedAt = rawIso.length > 0 && rawIso.length <= 40 ? rawIso : new Date().toISOString();

  return {
    id: noteId,
    startMs: Math.round(rawStartMs),
    tag: normalizedTag,
    text: DEFAULT_STAMP_LABELS[normalizedTag],
    updatedAt,
  };
}

/**
 * 建構一鍵秒標結果，並確保秒標標籤（stampTag）與表單草稿／編輯中的標籤（draftTag）彼此獨立。
 * 避免使用者透過 C 快捷鍵或一鍵秒標時，覆寫正在撰寫或編輯筆記的表單標籤而造成送出時分類靜默切換。
 */
export function buildInstantStampResult(params: BuildInstantStampResultParams): InstantStampResult {
  const note = buildInstantStampNote({
    tag: params?.stampTag,
    startMs: params?.startMs,
    id: params?.id,
    nowIso: params?.nowIso,
  });
  const preservedDraftTag: StampTag =
    typeof params?.draftTag === 'string' && isStampTag(params.draftTag)
      ? params.draftTag
      : 'conga';
  return {
    note,
    draftTag: preservedDraftTag,
  };
}
