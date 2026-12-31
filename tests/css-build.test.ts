/* 檔案用途：驗證 src/styles/*.css 有序串接建置管線、大括號平衡與禁止重複 style.css / styles/ 來源。所在層：單元測試。主要關聯：scripts/build.ts、server.ts、src/styles/*。 */

import { describe, expect, it } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildSrcDir, concatenateStylesDir } from '../scripts/build.ts';

function countBraces(css: string): { open: number; close: number } {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return {
    open: (withoutComments.match(/\{/g) || []).length,
    close: (withoutComments.match(/\}/g) || []).length,
  };
}

describe('CSS 分檔串接建置管線', () => {
  it('repo 內建 src/styles/*.css 可按序串接且每個分檔大括號平衡', async () => {
    const stylesDir = path.resolve(import.meta.dir, '../src/styles');
    const files = (await readdir(stylesDir)).filter((f) => f.endsWith('.css')).sort();
    expect(files.length).toBeGreaterThanOrEqual(9);

    for (const name of files) {
      const text = await readFile(path.join(stylesDir, name), 'utf8');
      const { open, close } = countBraces(text);
      expect(open).toBe(close);
    }

    const bundled = await concatenateStylesDir(stylesDir);
    expect(bundled).toContain('@layer reset, tokens, base, layout, components, utilities;');
    expect(bundled).toContain('@layer reset {');
    expect(bundled).toContain('@layer tokens {');
    expect(bundled).toContain('@layer base {');
    expect(bundled).toContain('@layer layout {');
    expect(bundled).toContain('@layer components {');
    expect(bundled).toContain('@layer utilities {');
    const total = countBraces(bundled);
    expect(total.open).toBe(total.close);
    expect(total.open).toBeGreaterThan(200);
  });

  it('buildSrcDir 會將 styles/ 合併輸出為單一 style.css 且不複製 styles/ 目錄', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'clavepad-css-'));
    try {
      const srcDir = path.join(tmpRoot, 'src');
      const destDir = path.join(tmpRoot, 'dist/src');
      await mkdir(path.join(srcDir, 'styles'), { recursive: true });
      await writeFile(path.join(srcDir, 'styles/01-b.css'), '.b { color: blue; }\n');
      await writeFile(path.join(srcDir, 'styles/00-a.css'), '.a { color: red; }\n');

      await buildSrcDir(srcDir, destDir);
      const emitted = (await readdir(destDir)).sort();
      expect(emitted).toEqual(['style.css']);

      const css = await readFile(path.join(destDir, 'style.css'), 'utf8');
      expect(css.indexOf('.a')).toBeLessThan(css.indexOf('.b'));
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('同時存在 style.css 與 styles/ 目錄時立即報錯', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'clavepad-css-dup-'));
    try {
      const srcDir = path.join(tmpRoot, 'src');
      const destDir = path.join(tmpRoot, 'dist/src');
      await mkdir(path.join(srcDir, 'styles'), { recursive: true });
      await writeFile(path.join(srcDir, 'style.css'), 'body {}\n');
      await writeFile(path.join(srcDir, 'styles/00-a.css'), 'body {}\n');

      await expect(buildSrcDir(srcDir, destDir)).rejects.toThrow('重複樣式來源');
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('僅合併頂層 src/styles/，子目錄同名 styles/ 仍維持原目錄結構', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'clavepad-css-nested-'));
    try {
      const srcDir = path.join(tmpRoot, 'src');
      const destDir = path.join(tmpRoot, 'dist/src');
      await mkdir(path.join(srcDir, 'sub/styles'), { recursive: true });
      await writeFile(path.join(srcDir, 'sub/styles/widget.css'), '.w { color: green; }\n');

      await buildSrcDir(srcDir, destDir);
      const emitted = await readdir(path.join(destDir, 'sub/styles'));
      expect(emitted).toEqual(['widget.css']);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
