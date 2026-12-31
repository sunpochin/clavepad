/* 檔案用途：分享／匯入／非破壞性合併對話框與支持開源對話框控制器。所在層：UI 控制器層。主要關聯：src/app.ts、src/share-codec.ts、src/site-config.ts。 */

import {
  decodeSharePayload,
  encodeSharePayload,
  mergeDocuments,
  URL_SAFE_CHAR_LIMIT,
  validateDocument,
  type BeatMapDocument,
} from '../share-codec.js';
import { getSafeSponsorUrl, SITE_CONFIG } from '../site-config.js';
import type { ClaveStore } from '../store.js';
import type { AppElements, AppState, StatusApi } from './dom.js';

export interface DialogsUiDeps {
  els: AppElements;
  state: AppState;
  status: StatusApi;
  store: ClaveStore<BeatMapDocument>;
  loadSongByVid: (vid: string, opts?: { title?: string; skipCatalogPrompt?: boolean }) => Promise<void>;
  hideCatalogBanner: () => void;
  renderAllUi: () => void;
  persistCurrentDoc: () => Promise<void>;
}

export function createDialogsUi(deps: DialogsUiDeps) {
  const { els, state, status: { say }, store } = deps;

  function switchDialogTab(tab: 'export' | 'import'): void {
    const isExport = tab === 'export';
    els.tabExport.setAttribute('aria-selected', String(isExport));
    els.tabImport.setAttribute('aria-selected', String(!isExport));
    els.panelExport.hidden = !isExport;
    els.panelImport.hidden = isExport;
  }

  function renderShareStudentCheckboxes(): void {
    const studentLayers = (state.doc?.layers || []).filter((l) => l.role === 'student');
    if (studentLayers.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'hint-inline';
      empty.textContent = '目前沒有學生筆記圖層。';
      els.shareStudentCheckboxes.replaceChildren(empty);
      return;
    }
    const labels = studentLayers.map((layer) => {
      const label = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = true;
      cb.value = layer.id;
      cb.addEventListener('change', () => void refreshShareUrl());
      const text = document.createElement('span');
      text.textContent = `學生圖層：${layer.author}（${layer.notes.length} 則）`;
      label.append(cb, text);
      return label;
    });
    els.shareStudentCheckboxes.replaceChildren(...labels);
  }

  async function refreshShareUrl(): Promise<void> {
    if (!state.doc) return;
    const studentIds = [...els.shareStudentCheckboxes.querySelectorAll('input[type="checkbox"]')]
      .filter((cb) => (cb as HTMLInputElement).checked)
      .map((cb) => (cb as HTMLInputElement).value);

    try {
      const res = await encodeSharePayload(state.doc, {
        includeBeatMap: els.shareIncBeatmap.checked,
        includeTeacher: els.shareIncTeacher.checked,
        includeStudentIds: studentIds,
      });
      const baseUrl = `${window.location.origin}${window.location.pathname}`;
      els.shareUrlOutput.value = `${baseUrl}${res.fullHash}`;
      els.shareCharCount.textContent = `Hash 長度 ${res.charLength} 字元（上限建議 ${URL_SAFE_CHAR_LIMIT}）`;
      els.shareFitBadge.textContent = res.fitsUrl ? '適合 LINE 連結分享' : '內容偏長，建議改用 JSON 檔';
      els.shareFitBadge.className = `badge ${res.fitsUrl ? 'badge-ok' : 'badge-warn'}`;
    } catch (err) {
      els.shareUrlOutput.value = '';
      els.shareCharCount.textContent = err instanceof Error ? err.message : '產生連結失敗';
    }
  }

  function showImportPreview(doc: BeatMapDocument): void {
    state.pendingImportDoc = doc;
    els.importErrorMsg.hidden = true;
    els.importPreviewBox.hidden = false;
    els.importPreviewTitle.textContent = `曲目：${doc.title}（${doc.vid}）`;
    const teacherNotes = doc.layers.filter((l) => l.role === 'teacher').reduce((s, l) => s + l.notes.length, 0);
    const peerLayers = doc.layers.filter((l) => l.role === 'student');
    const peerNotes = peerLayers.reduce((s, l) => s + l.notes.length, 0);
    els.importPreviewMeta.textContent = `含 ${doc.anchors.length} 個節拍錨點、老師筆記 ${teacherNotes} 則、學生筆記 ${peerLayers.length} 層共 ${peerNotes} 則。`;
  }

  function openShareDialog(tab: 'export' | 'import' = 'export'): void {
    switchDialogTab(tab);
    renderShareStudentCheckboxes();
    void refreshShareUrl();
    if (typeof els.shareDialog.showModal === 'function') {
      els.shareDialog.showModal();
    }
  }

  function bindDialogsEvents(): void {
    els.openShareBtn.addEventListener('click', () => openShareDialog('export'));
    els.shareDialogClose.addEventListener('click', () => els.shareDialog.close());

    const safeSponsorUrl = getSafeSponsorUrl(SITE_CONFIG.sponsorUrl);
    if (safeSponsorUrl) {
      els.supportSponsorLink.href = safeSponsorUrl;
      els.supportSponsorLink.textContent = SITE_CONFIG.sponsorLabel;
      els.supportSponsorLink.hidden = false;
      els.supportSponsorNote.hidden = true;
    } else {
      els.supportSponsorLink.hidden = true;
      els.supportSponsorNote.hidden = false;
    }
    els.openSupportBtn.addEventListener('click', () => {
      if (typeof els.supportDialog.showModal === 'function') {
        els.supportDialog.showModal();
      }
    });

    // Safari 等尚未支援 closedby="any" 之瀏覽器輕量點擊背景關閉回退。
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const isOutsideDialog = (ev: PointerEvent, dialog: Element) => {
        const rect = dialog.getBoundingClientRect();
        return ev.clientX < rect.left || ev.clientX > rect.right || ev.clientY < rect.top || ev.clientY > rect.bottom;
      };
      for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
        let pressedOutside = false;
        dialog.addEventListener('pointerdown', (ev) => {
          pressedOutside = isOutsideDialog(ev as PointerEvent, dialog);
        });
        dialog.addEventListener('pointerup', (ev) => {
          if (pressedOutside && isOutsideDialog(ev as PointerEvent, dialog)) {
            (dialog as HTMLDialogElement).close();
          }
          pressedOutside = false;
        });
      }
    }

    els.tabExport.addEventListener('click', () => switchDialogTab('export'));
    els.tabImport.addEventListener('click', () => switchDialogTab('import'));
    els.shareIncBeatmap.addEventListener('change', () => void refreshShareUrl());
    els.shareIncTeacher.addEventListener('change', () => void refreshShareUrl());

    els.copyShareUrlBtn.addEventListener('click', async () => {
      const val = els.shareUrlOutput.value;
      if (!val) return;
      try {
        await navigator.clipboard.writeText(val);
        say('已複製分享連結！直接貼到 LINE 群組即可開啟。');
      } catch {
        els.shareUrlOutput.select();
        say('已全選連結，請手動複製（Ctrl/Cmd + C）。');
      }
    });

    els.downloadJsonBtn.addEventListener('click', () => {
      if (!state.doc) return;
      const blob = new Blob([JSON.stringify(state.doc, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `clavepad-${state.doc.vid}.json`;
      a.click();
      URL.revokeObjectURL(url);
      say('已下載 JSON 共筆檔。');
    });

    els.parseImportBtn.addEventListener('click', async () => {
      try {
        const decoded = await decodeSharePayload(els.importUrlInput.value);
        showImportPreview(decoded);
      } catch (err) {
        els.importPreviewBox.hidden = true;
        els.importErrorMsg.hidden = false;
        els.importErrorMsg.textContent = err instanceof Error ? err.message : '解析失敗。';
      }
    });

    els.importJsonInput.addEventListener('change', async () => {
      const file = els.importJsonInput.files?.[0];
      els.importJsonInput.value = '';
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        showImportPreview(validateDocument(parsed));
      } catch (err) {
        els.importPreviewBox.hidden = true;
        els.importErrorMsg.hidden = false;
        els.importErrorMsg.textContent = err instanceof Error ? err.message : 'JSON 格式無效。';
      }
    });

    els.confirmMergeBtn.addEventListener('click', async () => {
      if (!state.pendingImportDoc || !state.doc) return;
      const inc = state.pendingImportDoc;
      if (inc.vid !== state.doc.vid) {
        await deps.loadSongByVid(inc.vid, { title: inc.title, skipCatalogPrompt: true });
        if (!state.doc || state.doc.vid !== inc.vid) return;
      }
      const { document: merged, summary } = mergeDocuments(state.doc, inc, {
        importBeatMap: els.mergeIncBeatmap.checked,
        importTeacher: els.mergeIncTeacher.checked,
        importPeerLayers: els.mergeIncPeers.checked,
      });
      store.mutateDoc(() => merged, {
        reason: 'merge-import',
        persist: false,
        clearSeekGuard: true,
      });
      state.pendingImportDoc = null;
      if (state.catalogSuggestion?.vid === inc.vid) {
        state.dismissedCatalogVids.add(inc.vid);
        deps.hideCatalogBanner();
      }
      els.importPreviewBox.hidden = true;
      els.importUrlInput.value = '';
      deps.renderAllUi();
      await deps.persistCurrentDoc();
      els.shareDialog.close();
      say(`已安全疊加：新增 ${summary.addedNotes} 則筆記、${summary.addedLayers} 個圖層${summary.updatedBeatMap ? '、已更新節拍底圖' : ''}。`);
    });
  }

  return {
    openShareDialog,
    showImportPreview,
    bindDialogsEvents,
  };
}
