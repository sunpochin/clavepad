/* 檔案用途：打包 ClavePad 靜態資產至 dist/ 並產生 Cloudflare _headers 安全標頭（含 YouTube 所需 Referrer-Policy 與 CSP）。所在層：建置腳本。主要關聯：wrangler.jsonc、package.json、index.html、src/*。 */

import { mkdir, readdir, readFile, rm, stat, copyFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const DIST = path.join(ROOT, 'dist');
// 使用 Bun 原生轉譯器將 src/*.ts 轉為瀏覽器原生 ES Modules，維持零執行期依賴與原 CSP
const tsTranspiler = new Bun.Transpiler({ loader: 'ts', target: 'browser' });

const HEADERS_CONTENT = `/*
  Referrer-Policy: strict-origin-when-cross-origin
  X-Content-Type-Options: nosniff
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Content-Security-Policy: default-src 'self'; script-src 'self' https://www.youtube.com https://s.ytimg.com; frame-src https://www.youtube-nocookie.com https://www.youtube.com; img-src 'self' data: https://i.ytimg.com https://*.ytimg.com; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; connect-src 'self' https://www.youtube.com; object-src 'none'; base-uri 'self'; form-action 'self'
`;

export interface CopyDirOptions {
  /** 選用檔名白名單過濾器；未提供時複製所有一般檔案 */
  fileFilter?: (name: string) => boolean;
  /** 是否遞迴複製子目錄；catalog/ 等扁平靜態目錄應關閉以避免夾帶非預期子資料夾 */
  recursive?: boolean;
}

/** runtime dist/catalog/ 僅允許頂層 .json 檔，避免把 README.md 或文件一起發佈至靜態網站 */
export function isCatalogRuntimeFile(name: string): boolean {
  return name.endsWith('.json');
}

export async function copyDir(
  srcDir: string,
  destDir: string,
  options: CopyDirOptions = {},
): Promise<{ count: number; bytes: number }> {
  const { fileFilter, recursive = true } = options;
  await mkdir(destDir, { recursive: true });
  let count = 0;
  let bytes = 0;
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      if (!recursive) continue;
      const sub = await copyDir(srcPath, destPath, options);
      count += sub.count;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      // entry.isFile() 會天然排除符號連結，搭配 fileFilter 確保 runtime 目錄只含允許的靜態檔
      if (fileFilter && !fileFilter(entry.name)) continue;
      await copyFile(srcPath, destPath);
      const info = await stat(destPath);
      count += 1;
      bytes += info.size;
    }
  }
  return { count, bytes };
}

/** 將 TypeScript 原始碼轉譯為瀏覽器可直接載入的 ES Module JavaScript */
export function transpileTypeScript(source: string): string {
  return tsTranspiler.transformSync(source);
}

/**
 * 依檔名排序串接 src/styles/*.css 為單一 dist/src/style.css。
 * - 固定使用 Unicode 字典序排序，確保 @layer reset/tokens/base/layout/components/utilities 層級與規則順序在各作業系統一致。
 * - 不將原始 src/styles/ 目錄輸出至 dist/，維持 HTML 入口與嚴格 CSP 完全不變。
 */
export async function concatenateStylesDir(stylesDir: string): Promise<string> {
  const entries = await readdir(stylesDir, { withFileTypes: true });
  const cssFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.css'))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  if (cssFiles.length === 0) {
    throw new Error(`找不到任何 CSS 分檔：${stylesDir}`);
  }

  const chunks: string[] = [];
  for (const name of cssFiles) {
    const content = await readFile(path.join(stylesDir, name), 'utf8');
    chunks.push(content.trimEnd());
  }
  return `${chunks.join('\n\n')}\n`;
}

/**
 * 複製並轉譯 src/ 目錄至 dist/src/：
 * - .ts 檔（排除 .d.ts）會轉譯為同名 .js，確保 dist/ 僅含瀏覽器可執行資產
 * - 若同目錄同時存在同名 .ts 與 .js 則立即報錯，避免單一來源衝突
 * - 若 src/styles/ 存在，會合併輸出為單一 style.css 而不將原始分檔目錄複製到 dist/
 */
export async function buildSrcDir(
  srcDir: string,
  destDir: string,
  isRoot = true,
): Promise<{ count: number; bytes: number }> {
  await mkdir(destDir, { recursive: true });
  let count = 0;
  let bytes = 0;
  const entries = await readdir(srcDir, { withFileTypes: true });
  const fileNames = new Set(entries.filter((e) => e.isFile()).map((e) => e.name));

  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    if (entry.isDirectory()) {
      // 僅將頂層 src/styles/ 合併為 dist/src/style.css，避免子目錄同名 styles/ 被誤合併
      if (isRoot && entry.name === 'styles') {
        if (fileNames.has('style.css')) {
          throw new Error(`重複樣式來源：${srcPath} 與 style.css 不可同時存在。`);
        }
        const bundledCss = await concatenateStylesDir(srcPath);
        const destPath = path.join(destDir, 'style.css');
        await writeFile(destPath, bundledCss, 'utf8');
        const info = await stat(destPath);
        count += 1;
        bytes += info.size;
        continue;
      }
      const sub = await buildSrcDir(srcPath, path.join(destDir, entry.name), false);
      count += sub.count;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      // 型別宣告檔僅供開發期檢查，不得發佈至靜態 runtime 目錄
      if (entry.name.endsWith('.d.ts')) continue;

      if (entry.name.endsWith('.ts')) {
        const jsName = `${entry.name.slice(0, -3)}.js`;
        if (fileNames.has(jsName)) {
          throw new Error(`重複模組來源：${srcPath} 與 ${jsName} 不可同時存在。`);
        }
        const raw = await readFile(srcPath, 'utf8');
        const compiled = transpileTypeScript(raw);
        const destPath = path.join(destDir, jsName);
        await writeFile(destPath, compiled, 'utf8');
        const info = await stat(destPath);
        count += 1;
        bytes += info.size;
      } else {
        const destPath = path.join(destDir, entry.name);
        await copyFile(srcPath, destPath);
        const info = await stat(destPath);
        count += 1;
        bytes += info.size;
      }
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

  for (const name of ['index.html', 'privacy.html', 'terms.html', 'handout.html', 'LICENSE']) {
    const src = path.join(ROOT, name);
    const dest = path.join(DIST, name);
    await copyFile(src, dest);
    const info = await stat(dest);
    totalFiles += 1;
    totalBytes += info.size;
  }

  const srcStats = await buildSrcDir(path.join(ROOT, 'src'), path.join(DIST, 'src'));
  totalFiles += srcStats.count;
  totalBytes += srcStats.bytes;

  // 同源打包 CC0 靜態曲譜庫（僅限頂層 .json，排除 README.md 與子目錄），維持 connect-src 'self' CSP 不必放寬
  const catalogStats = await copyDir(path.join(ROOT, 'catalog'), path.join(DIST, 'catalog'), {
    fileFilter: isCatalogRuntimeFile,
    recursive: false,
  });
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

if (import.meta.main) {
  await build();
}
