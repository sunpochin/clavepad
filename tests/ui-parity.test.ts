/* 檔案用途：針對垂直切片後的 UI 控制器（visualizer-ui / player-controller / timeline-ui）驗證 PR #38 審查修復的關鍵行為與邊界防護不退化。所在層：單元測試。主要關聯：src/ui/visualizer-ui.ts、src/ui/player-controller.ts、src/ui/timeline-ui.ts。 */

import { describe, expect, it } from 'bun:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');

async function readUi(rel: string): Promise<string> {
  return readFile(path.join(ROOT, rel), 'utf8');
}

describe('PR #38 垂直切片 UI 行為一致性回歸測試', () => {
  it('visualizer-ui 維持提示音音量正規化（/ 100）、正值偏移 + 號、切換狀態播報與 preview step -1', async () => {
    const src = await readUi('src/ui/visualizer-ui.ts');
    expect(src).toContain('cueEngine.setVolume(Number(els.audioCueVolume.value) / 100);');
    expect(src).toContain("`${state.audioCueOffsetMs > 0 ? '+' : ''}${state.audioCueOffsetMs} ms`");
    expect(src).toContain("say(state.audioCueEnabled ? '已開啟輕量提示音（會配合目前濾鏡敲響）。' : '已關閉提示音。');");
    expect(src).toContain('renderFootworkRow(state.lastPreviewStep, 8);');
    expect(src).not.toContain('renderFootworkRow(Math.max(0, state.lastPreviewStep), 8);');
  });

  it('player-controller 維持 prevPhrase 正規化排序 + 400ms 門檻，以及 YouTube 11 碼 ID 驗證與 hidden 切換', async () => {
    const src = await readUi('src/ui/player-controller.ts');
    expect(src).toContain('const anchors = normalizeAnchors(state.doc?.anchors || []);');
    expect(src).toContain('const prev = [...anchors].reverse().find((a) => a.ms < t - 400);');
    expect(src).toContain('if (vid && /^[A-Za-z0-9_-]{11}$/.test(vid))');
    expect(src).toContain('els.errorYtLink.href = `https://www.youtube.com/watch?v=${encodeURIComponent(vid)}`;');
    expect(src).toContain('els.errorYtLink.hidden = false;');
    expect(src).toContain('els.errorYtLink.hidden = true;');
  });

  it('timeline-ui 維持 state.doc 空值防護、焦點還原順序與重繪後同步播放頭', async () => {
    const src = await readUi('src/ui/timeline-ui.ts');
    expect(src).toContain('if (!state.doc) return;');
    expect(src).not.toContain('state.doc!');
    expect(src).toContain('const focusTargetBtn = focusTargetIndex >= 0 ? markerNodes[focusTargetIndex] : null;');
    expect(src).toContain('syncTimelinePlayhead(deps.getCurrentTimeMs());');
    expect(src.indexOf('focusTargetBtn.focus();')).toBeLessThan(src.indexOf('openTimelinePopover(selectedMarker);'));
  });
});
