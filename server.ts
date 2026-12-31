/* 檔案用途：ClavePad 本地靜態開發伺服器（提供正確 MIME、Referrer-Policy 與允許 YouTube 嵌入之 CSP）。所在層：開發伺服器。主要關聯：index.html、src/*。 */

import path from 'node:path';
import { concatenateStylesDir } from './scripts/build.ts';

const PORT = Number(process.env.PORT || 4173);
const ROOT = path.resolve(import.meta.dir);
// 本地開發即時轉譯 src/*.ts -> .js，讓瀏覽器維持原生 <script type="module" src="/src/*.js"> 載入
const tsTranspiler = new Bun.Transpiler({ loader: 'ts', target: 'browser' });

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  // YouTube 嵌入必須帶有 referrer，否則部分環境會回傳 Error 153
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' https://www.youtube.com https://s.ytimg.com",
    "frame-src https://www.youtube-nocookie.com https://www.youtube.com",
    "img-src 'self' data: https://i.ytimg.com https://*.ytimg.com",
    "style-src 'self' 'unsafe-inline'",
    "media-src 'self' blob:",
    "connect-src 'self' https://www.youtube.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; '),
};

const CLEAN_ROUTES: Record<string, string> = {
  '/': '/index.html',
  '/privacy': '/privacy.html',
  '/terms': '/terms.html',
};

function resolveSafePath(pathname: string) {
  const clean = CLEAN_ROUTES[pathname] || pathname;
  const full = path.resolve(ROOT, `.${clean}`);
  if (!full.startsWith(ROOT + path.sep) && full !== path.join(ROOT, 'index.html')) {
    return null;
  }
  return full;
}

const server = Bun.serve({
  port: PORT,
  hostname: '0.0.0.0',
  async fetch(req) {
    const url = new URL(req.url);
    const filePath = resolveSafePath(decodeURIComponent(url.pathname));
    if (!filePath) {
      return new Response('Forbidden', { status: 403, headers: HEADERS });
    }
    const ext = path.extname(filePath).toLowerCase();
    const file = Bun.file(filePath);
    if (!(await file.exists())) {
      // 請求 /src/style.css 時即時串接 src/styles/*.css，讓本地開發與 dist/ 建置結果完全一致
      if (filePath === path.join(ROOT, 'src', 'style.css')) {
        const bundledCss = await concatenateStylesDir(path.join(ROOT, 'src', 'styles'));
        return new Response(bundledCss, {
          status: 200,
          headers: {
            ...HEADERS,
            'Content-Type': MIME['.css'],
          },
        });
      }
      // 請求 /src/*.js 但磁碟上已遷移為 .ts 時，即時轉譯為瀏覽器 ES Module
      if (ext === '.js') {
        const tsPath = `${filePath.slice(0, -3)}.ts`;
        if (tsPath.startsWith(ROOT + path.sep) && (await Bun.file(tsPath).exists())) {
          const compiled = tsTranspiler.transformSync(await Bun.file(tsPath).text());
          return new Response(compiled, {
            status: 200,
            headers: {
              ...HEADERS,
              'Content-Type': 'text/javascript; charset=utf-8',
            },
          });
        }
      }
      return new Response('Not found', { status: 404, headers: HEADERS });
    }
    const contentType = path.basename(filePath) === 'LICENSE'
      ? 'text/plain; charset=utf-8'
      : MIME[ext] || 'application/octet-stream';
    return new Response(file, {
      status: 200,
      headers: {
        ...HEADERS,
        'Content-Type': contentType,
      },
    });
  },
});

console.log(`ClavePad listening on http://localhost:${server.port}`);
