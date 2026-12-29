/* 檔案用途：打包 ClavePad 靜態資產至 dist/ 並產生 Cloudflare _headers 安全標頭（含 YouTube 所需 Referrer-Policy 與 CSP）。所在層：建置腳本。主要關聯：wrangler.jsonc、package.json、index.html、src/*。 */

import { mkdir, readdir, rm, stat, copyFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const DIST = path.join(ROOT, 'dist');

const HEADERS_CONTENT = `/*
  Referrer-Policy: strict-origin-when-cross-origin
  X-Content-Type-Options: nosniff
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Content-Security-Policy: default-src 'self'; script-src 'self' https://www.youtube.com https://s.ytimg.com; frame-src https://www.youtube-nocookie.com https://www.youtube.com; img-src 'self' data: https://i.ytimg.com https://*.ytimg.com; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; connect-src 'self' https://www.youtube.com; object-src 'none'; base-uri 'self'; form-action 'self'
`;

async function copyDir(srcDir: string, destDir: string): Promise<{ count: number; bytes: number }> {
  await mkdir(destDir, { recursive: true });
  let count = 0;
  let bytes = 0;
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      const sub = await copyDir(srcPath, destPath);
      count += sub.count;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      await copyFile(srcPath, destPath);
      const info = await stat(destPath);
      count += 1;
      bytes += info.size;
    }
  }
  return { count, bytes };
}

async function build() {
  // 清空重建 dist，確保不包含測試檔、server.ts 或暫存檔
  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });

  let totalFiles = 0;
  let totalBytes = 0;

  for (const name of ['index.html', 'handout.html', 'LICENSE']) {
    const src = path.join(ROOT, name);
    const dest = path.join(DIST, name);
    await copyFile(src, dest);
    const info = await stat(dest);
    totalFiles += 1;
    totalBytes += info.size;
  }

  const srcStats = await copyDir(path.join(ROOT, 'src'), path.join(DIST, 'src'));
  totalFiles += srcStats.count;
  totalBytes += srcStats.bytes;

  // 同源打包 CC0 靜態曲譜庫，維持既有 connect-src 'self' CSP 不必放寬
  const catalogStats = await copyDir(path.join(ROOT, 'catalog'), path.join(DIST, 'catalog'));
  totalFiles += catalogStats.count;
  totalBytes += catalogStats.bytes;

  // _headers 由 Cloudflare Workers Static Assets / Pages 自動解析套用至靜態回應
  const headersPath = path.join(DIST, '_headers');
  await writeFile(headersPath, HEADERS_CONTENT, 'utf8');
  const headersInfo = await stat(headersPath);
  totalFiles += 1;
  totalBytes += headersInfo.size;

  console.log(`Built ClavePad static bundle -> dist/ (${totalFiles} files, ${totalBytes} bytes)`);
}

await build();
