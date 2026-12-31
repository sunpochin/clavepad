/* 檔案用途：打包並驗證 ClavePad Chrome MV3 輕量外掛至 dist-extension/，同步並轉譯單一來源 src/beat-engine.ts 與 src/share-codec.ts。所在層：建置腳本。主要關聯：extension/manifest.json、package.json、tests/extension-bridge.test.ts。 */

import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const EXT_SRC = path.join(ROOT, 'extension');
const DEFAULT_OUT = path.join(ROOT, 'dist-extension');
// 支援漸進式 TS 遷移：若來源已改為 .ts 則自動轉譯成 Chrome MV3 可載入的 .js
const tsTranspiler = new Bun.Transpiler({ loader: 'ts', target: 'browser' });

const ALLOWED_MATCH_ORIGIN = 'https://www.youtube.com/*';
const ALLOWED_PERMISSIONS = new Set(['storage']);

const EXTENSION_STATIC_FILES = ['manifest.json', 'audio-eq.js', 'bridge.js', 'content.js', 'overlay.css'];
const SHARED_CORE_FILES = ['beat-engine.js', 'share-codec.js'];

export interface ManifestValidationResult {
  name: string;
  version: string;
  permissions: string[];
  referencedFiles: string[];
}

/**
 * 嚴格驗證 Manifest V3 與最小權限約束，避免誤加 <all_urls>、tabs 或 cookies。
 */
export function validateExtensionManifest(manifest: unknown): ManifestValidationResult {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('extension/manifest.json 格式錯誤：最外層必須是物件。');
  }
  const m = manifest as Record<string, any>;

  if (m.manifest_version !== 3) {
    throw new Error(`manifest_version 必須為 3，實際值：${String(m.manifest_version)}`);
  }

  const permissions: string[] = Array.isArray(m.permissions) ? m.permissions : [];
  for (const perm of permissions) {
    if (!ALLOWED_PERMISSIONS.has(perm)) {
      throw new Error(`不允許的擴充權限：${perm}（僅允許 storage）`);
    }
  }
  if (!permissions.includes('storage')) {
    throw new Error('manifest.json 缺少必要的 storage 權限。');
  }

  if (m.host_permissions !== undefined) {
    if (!Array.isArray(m.host_permissions)) {
      throw new Error('host_permissions 必須為陣列。');
    }
    for (const host of m.host_permissions) {
      if (host !== ALLOWED_MATCH_ORIGIN) {
        throw new Error(`不允許的 host_permissions：${String(host)}（僅允許 ${ALLOWED_MATCH_ORIGIN}）`);
      }
    }
  }

  const referencedFiles = new Set<string>();

  if (!Array.isArray(m.content_scripts) || m.content_scripts.length === 0) {
    throw new Error('manifest.json 缺少 content_scripts 設定。');
  }
  for (const cs of m.content_scripts) {
    const matches = Array.isArray(cs?.matches) ? cs.matches : [];
    if (matches.length === 0 || matches.some((item: string) => item !== ALLOWED_MATCH_ORIGIN)) {
      throw new Error(`content_scripts.matches 必須嚴格限制為 ${ALLOWED_MATCH_ORIGIN}`);
    }
    for (const jsFile of cs.js || []) referencedFiles.add(String(jsFile));
    for (const cssFile of cs.css || []) referencedFiles.add(String(cssFile));
  }

  const war = Array.isArray(m.web_accessible_resources) ? m.web_accessible_resources : [];
  for (const entry of war) {
    const matches = Array.isArray(entry?.matches) ? entry.matches : [];
    if (matches.length === 0 || matches.some((item: string) => item !== ALLOWED_MATCH_ORIGIN)) {
      throw new Error(`web_accessible_resources.matches 必須嚴格限制為 ${ALLOWED_MATCH_ORIGIN}`);
    }
    for (const res of entry.resources || []) referencedFiles.add(String(res));
  }

  if (m.background !== undefined) {
    throw new Error('本輕量外掛不應宣告背景 service worker。');
  }
  if (m.externally_connectable !== undefined) {
    throw new Error('本輕量外掛不應宣告 externally_connectable。');
  }

  return {
    name: String(m.name || ''),
    version: String(m.version || ''),
    permissions,
    referencedFiles: [...referencedFiles],
  };
}

/**
 * 將單一來源核心模組與 extension/ 靜態檔同步輸出至目標資料夾（預設 dist-extension/）。
 */
export async function buildExtension(options: { outDir?: string; quiet?: boolean } = {}) {
  const outDir = options.outDir ? path.resolve(options.outDir) : DEFAULT_OUT;
  const manifestPath = path.join(EXT_SRC, 'manifest.json');
  const manifestRaw = await readFile(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestRaw);
  const validation = validateExtensionManifest(manifest);

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  let totalFiles = 0;
  let totalBytes = 0;

  const emitFile = async (sourceDir: string, outFileName: string) => {
    const destPath = path.join(outDir, outFileName);
    const jsPath = path.join(sourceDir, outFileName);

    if (outFileName.endsWith('.js')) {
      const tsPath = path.join(sourceDir, `${outFileName.slice(0, -3)}.ts`);
      const hasTs = await Bun.file(tsPath).exists();
      const hasJs = await Bun.file(jsPath).exists();
      if (hasTs && hasJs) {
        throw new Error(`重複模組來源：${tsPath} 與 ${jsPath} 不可同時存在。`);
      }
      if (hasTs) {
        const raw = await readFile(tsPath, 'utf8');
        const compiled = tsTranspiler.transformSync(raw);
        await writeFile(destPath, compiled, 'utf8');
        const info = await stat(destPath);
        totalFiles += 1;
        totalBytes += info.size;
        return;
      }
    }

    await copyFile(jsPath, destPath);
    const info = await stat(destPath);
    totalFiles += 1;
    totalBytes += info.size;
  };

  for (const name of EXTENSION_STATIC_FILES) {
    await emitFile(EXT_SRC, name);
  }
  for (const name of SHARED_CORE_FILES) {
    await emitFile(path.join(ROOT, 'src'), name);
  }
  await emitFile(ROOT, 'LICENSE');

  // 確認 manifest 引用的每一個檔案都真實存在於輸出資料夾
  for (const relFile of validation.referencedFiles) {
    const full = path.join(outDir, relFile);
    await stat(full);
  }

  if (!options.quiet) {
    console.log(
      `Built ClavePad MV3 extension -> ${path.relative(ROOT, outDir) || outDir}/ (${totalFiles} files, ${totalBytes} bytes)`,
    );
  }

  return {
    outDir,
    totalFiles,
    totalBytes,
    manifest: validation,
  };
}

if (import.meta.main) {
  await buildExtension();
}
