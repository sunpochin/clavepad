/* 檔案用途：驗證贊助連結 HTTPS 白名單、法律頁面必要條款、主頁原生 dialog 與建置打包清單。所在層：單元測試。主要關聯：src/site-config.js、privacy.html、terms.html、index.html、scripts/build.ts。 */

import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getSafeSponsorUrl, SITE_CONFIG } from '../src/site-config.js';

// 以測試檔所在位置反推 repo 根目錄，確保在獨立 worktree 內也能正確讀檔
const ROOT = path.resolve(import.meta.dir, '..');

describe('SITE_CONFIG 與 getSafeSponsorUrl', () => {
  test('預設不偽造未啟用的 GitHub Sponsors 連結', () => {
    expect(SITE_CONFIG.sponsorUrl).toBe('');
    expect(getSafeSponsorUrl(SITE_CONFIG.sponsorUrl)).toBeNull();
  });

  test('允許有效 HTTPS 網址並自動修剪前後空白', () => {
    expect(getSafeSponsorUrl('https://ko-fi.com/clavepad')).toBe('https://ko-fi.com/clavepad');
    expect(getSafeSponsorUrl('  https://github.com/sponsors/example  ')).toBe(
      'https://github.com/sponsors/example',
    );
    expect(getSafeSponsorUrl('https://buymeacoffee.com/example?ref=app')).toBe(
      'https://buymeacoffee.com/example?ref=app',
    );
  });

  test('拒絕 http、javascript、data、空字串、畸形網址與非字串輸入', () => {
    expect(getSafeSponsorUrl('http://ko-fi.com/clavepad')).toBeNull();
    expect(getSafeSponsorUrl('javascript:alert(1)')).toBeNull();
    expect(getSafeSponsorUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(getSafeSponsorUrl('')).toBeNull();
    expect(getSafeSponsorUrl('   ')).toBeNull();
    expect(getSafeSponsorUrl('not-a-valid-url')).toBeNull();
    expect(getSafeSponsorUrl(null)).toBeNull();
    expect(getSafeSponsorUrl(undefined)).toBeNull();
    expect(getSafeSponsorUrl(12345)).toBeNull();
  });
});

describe('法律合規頁面與主頁連結', () => {
  test('privacy.html 包含 YouTube API Services、啟動自動載入預設示範曲揭露、Google 隱私權政策連結與本機儲存清單', async () => {
    const html = await readFile(path.join(ROOT, 'privacy.html'), 'utf8');
    expect(html).toContain('YouTube API Services');
    expect(html).toContain('https://policies.google.com/privacy');
    expect(html).toContain('clavepad-v1');
    expect(html).toContain('documents');
    expect(html).toContain('clavepad-doc:');
    expect(html).toContain('clavepad-profile-v1');
    expect(html).toContain('PRESET_SONGS[0]');
    expect(html).toContain('https://www.youtube.com/iframe_api');
    expect(html).toContain('automatically loads the default preloaded YouTube demo video');
    expect(html).toContain('before user interaction');
    expect(html).not.toContain('only when the user explicitly loads a YouTube player');
    expect(html).not.toContain('唯一會與外部平台建立連線的時機，是你主動在主工具頁面載入 YouTube 嵌入播放器');
    expect(html).not.toContain('External requests only occur when loading YouTube embeds');
    expect(html).not.toMatch(/<script\b/i);
  });

  test('terms.html 包含 YouTube 服務條款連結、非隸屬免責聲明與 MIT / CC0 說明', async () => {
    const html = await readFile(path.join(ROOT, 'terms.html'), 'utf8');
    expect(html).toContain('https://www.youtube.com/t/terms');
    expect(html).toMatch(/not affiliated with.*YouTube|無任何隸屬/i);
    expect(html).toContain('MIT License');
    expect(html).toContain('CC0 1.0');
    expect(html).not.toMatch(/<script\b/i);
  });

  test('index.html 連結法律頁面與 GitHub，並正確使用原生 <dialog>（無冗餘 role/aria-modal）', async () => {
    const html = await readFile(path.join(ROOT, 'index.html'), 'utf8');
    expect(html).toContain('href="/privacy.html"');
    expect(html).toContain('href="/terms.html"');
    expect(html).toContain('href="https://github.com/sunpochin/clavepad"');
    expect(html).toContain('href="https://www.youtube.com/t/terms"');
    expect(html).toContain('href="https://policies.google.com/privacy"');
    expect(html).toContain('id="support-dialog"');
    expect(html).toContain('id="share-dialog"');

    const dialogTags = html.match(/<dialog\b[^>]*>/gi) || [];
    expect(dialogTags.length).toBe(2);
    for (const tag of dialogTags) {
      expect(tag).not.toMatch(/\brole\s*=\s*["']dialog["']/i);
      expect(tag).not.toMatch(/\baria-modal\s*=/i);
    }
  });

  test('scripts/build.ts 打包 privacy.html、terms.html、handout.html 與 catalog/ 並維持嚴格 CSP', async () => {
    const buildScript = await readFile(path.join(ROOT, 'scripts/build.ts'), 'utf8');
    expect(buildScript).toContain("'privacy.html'");
    expect(buildScript).toContain("'terms.html'");
    expect(buildScript).toContain("'handout.html'");
    expect(buildScript).toContain("'catalog'");
    expect(buildScript).toContain("script-src 'self' https://www.youtube.com https://s.ytimg.com");
  });
});
