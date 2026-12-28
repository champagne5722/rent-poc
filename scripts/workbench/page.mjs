// 把看板的畫面（board/，用後台的官方元件）和資料包成一個 HTML 檔：程式、樣式、字型都在裡面，不連網能開。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIAGRAM_CSS } from './diagrams.mjs';
import { redact } from './text.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '../..');

/** 成功與警示的顏色取自後台的主題檔，少一個就停，不用自己猜的值。 */
function statusColors() {
  const css = readFileSync(path.join(ROOT, 'src/components/reui/theme-linear.css'), 'utf8');
  const names = ['success', 'success-subtle', 'success-border', 'warning', 'warning-subtle', 'warning-border'];
  return `:root{${names.map((n) => {
    const value = css.match(new RegExp(`--${n}:\\s*(#[0-9a-f]{3,8})`, 'i'))?.[1];
    if (!value) throw new Error(`後台主題檔找不到 --${n}`);
    return `--${n}:${value}`;
  }).join(';')}}`;
}

// Tailwind 的外掛在同一個程序裡第二次處理同一個檔會輸出空的樣式，所以一個程序只打包一次。
let bundled;
const bundle = () => (bundled ??= pack());
/** 先開始打包，和讀資料同時做。這裡不管失敗：畫頁面時會再等同一次的結果，那時才丟出來。 */
export const warmUp = () => { bundle().catch(() => {}); };

async function pack() {
  // 用到才載入：只算資料、不畫頁面的地方不需要裝套件
  const [{ build }, { default: tailwind }] = await Promise.all([import('vite'), import('@tailwindcss/postcss')]);
  const out = await build({
    configFile: false, root: path.join(HERE, 'board'), logLevel: 'error',
    resolve: { alias: { '@': path.join(ROOT, 'src') } },
    css: { postcss: { plugins: [tailwind({ base: ROOT })] } },
    oxc: { jsx: { runtime: 'automatic' } },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: { write: false, assetsInlineLimit: Number.MAX_SAFE_INTEGER, cssCodeSplit: false, rollupOptions: { input: path.join(HERE, 'board/main.tsx'), output: { format: 'iife' } } },
  });
  const files = [out].flat().flatMap((o) => o.output);
  const js = files.filter((f) => f.type === 'chunk').map((f) => f.code).join('\n');
  const css = files.filter((f) => f.fileName.endsWith('.css')).map((f) => f.source).join('\n');
  if (!js.includes('board-data') || !css.includes('--background') || !css.includes('.bg-background')) throw new Error('畫面打包不完整，少了程式或樣式');
  return { js, css };
}

export async function renderBoard(board) {
  const { js, css } = await bundle();
  const { text, found } = redact(JSON.stringify(board));
  const html = `<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>資產管理系統進度</title>
<style>${statusColors()}${css}${DIAGRAM_CSS}</style></head>
<body><div id="root"></div><noscript>這一頁要打開 JavaScript 才看得到。</noscript>
<script type="application/json" id="board-data">${text.replace(/</g, '\\u003c')}</script>
<script>${js.replace(/<\/script/gi, '<\\/script')}</script></body></html>
`;
  return { html, found };
}
