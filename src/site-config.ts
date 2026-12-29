/* 檔案用途：集中管理 ClavePad 的外部連結、法律頁面路徑與選用贊助連結白名單驗證。所在層：前端設定層。主要關聯：index.html、src/app.js、privacy.html、terms.html。 */

export interface SiteConfig {
  readonly repoUrl: string;
  readonly issuesUrl: string;
  readonly licenseUrl: string;
  readonly privacyUrl: string;
  readonly termsUrl: string;
  readonly sponsorUrl: string;
  readonly sponsorLabel: string;
}

export const SITE_CONFIG: SiteConfig = Object.freeze({
  repoUrl: 'https://github.com/sunpochin/clavepad',
  issuesUrl: 'https://github.com/sunpochin/clavepad/issues',
  licenseUrl: '/LICENSE',
  privacyUrl: '/privacy.html',
  termsUrl: '/terms.html',
  // GitHub Sponsors 目前尚未在 sunpochin 帳號啟用，因此刻意留空而不填假連結；
  // 日後只需貼上任一 https:// 的 Ko-fi、GitHub Sponsors 或 Buy Me a Coffee 網址，贊助按鈕即會自動顯示。
  sponsorUrl: '',
  sponsorLabel: '請作者喝杯咖啡（贊助）',
});

/**
 * 僅允許有效的 HTTPS 贊助連結，防止設定誤填 http:、javascript:、data: 或畸形字串造成安全風險。
 */
export function getSafeSponsorUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}
