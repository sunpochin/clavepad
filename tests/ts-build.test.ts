/* 檔案用途：測試 TypeScript 轉譯與 dist/src 建置管線（.ts -> .js 轉譯、排除 .d.ts、阻擋重複 .ts/.js 來源）。所在層：單元測試。主要關聯：scripts/build.ts。 */

import { describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSrcDir, transpileTypeScript } from '../scripts/build.ts';

describe('TypeScript 靜態建置管線 (buildSrcDir)', () => {
  test('將 .ts 轉譯為瀏覽器可執行的 .js 並自動略過 .d.ts', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'clavepad-ts-build-'));
    const srcDir = path.join(tmpRoot, 'src');
    const distDir = path.join(tmpRoot, 'dist-src');

    try {
      await Bun.write(
        path.join(srcDir, 'math.ts'),
        'export interface Pair { a: number; b: number }\nexport function add(p: Pair): number { return p.a + p.b; }\n',
      );
      await Bun.write(
        path.join(srcDir, 'types.d.ts'),
        'export interface ShouldNotShip { secret: string }\n',
      );
      await Bun.write(path.join(srcDir, 'style.css'), 'body { color: #fff; }\n');

      const stats = await buildSrcDir(srcDir, distDir);
      expect(stats.count).toBe(2);

      const emitted = (await readdir(distDir)).sort();
      expect(emitted).toEqual(['math.js', 'style.css']);

      const compiledJs = await readFile(path.join(distDir, 'math.js'), 'utf8');
      expect(compiledJs).not.toContain('interface Pair');

      const mod = await import(pathToFileURL(path.join(distDir, 'math.js')).href);
      expect(mod.add({ a: 2, b: 3 })).toBe(5);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  test('同目錄同時存在同名 .ts 與 .js 時立即報錯，防止單一來源分叉', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'clavepad-ts-dup-'));
    const srcDir = path.join(tmpRoot, 'src');
    const distDir = path.join(tmpRoot, 'dist-src');

    try {
      await Bun.write(path.join(srcDir, 'dup.ts'), 'export const x: number = 1;\n');
      await writeFile(path.join(srcDir, 'dup.js'), 'export const x = 2;\n', 'utf8');

      await expect(buildSrcDir(srcDir, distDir)).rejects.toThrow('重複模組來源');
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  test('transpileTypeScript 保留原生 ESM .js 匯入路徑供瀏覽器直接載入', () => {
    const output = transpileTypeScript(
      "import { clampBpm, type ClaveType } from './beat-engine.js';\nexport const fn = (c: ClaveType): number => clampBpm(c === 'son' ? 180 : 170);\n",
    );
    expect(output).toContain('./beat-engine.js');
    expect(output).not.toContain('ClaveType');
  });
});
