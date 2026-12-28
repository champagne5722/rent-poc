// 把原始碼打包成一個雙擊就能開的網頁檔。用法（在專案根目錄，先 npm ci）：node prototype/owner-first-version/原始碼/build.mjs
// 規則從 asset-lifecycle 取出來用，見 rules-source.mjs。起始假資料在 seeds.ts。
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { rulesSource } from './rules-source.mjs';

const here = dirname(fileURLToPath(import.meta.url));
// 沒有改的小件（側欄、麵包屑、欄位、換頁）直接用上一份的，不複製
const before = resolve(here, '../../asset-screens/原始碼');
const root = resolve(here, '../../..');

const result = await build({
  root,
  configFile: false,
  logLevel: 'warn',
  define: { 'process.env.NODE_ENV': '"production"' },
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: {
    alias: [
      { find: 'next/link', replacement: resolve(before, 'next-shim.tsx') },
      { find: 'next/navigation', replacement: resolve(before, 'next-shim.tsx') },
      { find: '@', replacement: resolve(root, 'src') },
    ],
  },
  plugins: [
    {
      name: 'prototype',
      enforce: 'pre',
      resolveId(source, importer) {
        if (source === 'virtual:rules') return '\0rules';
        // 側欄換成這一份：選單取自真實的 adminMenuFor，這次不能按的項目用官方元件的停用樣子
        if (source === './app-sidebar' && importer?.endsWith('page-shell.tsx')) return resolve(before, 'sidebar.tsx');
        // 麵包屑多一層上層，理由在 breadcrumb.tsx
        if (source.endsWith('/reui/official/ui/breadcrumb') && importer?.endsWith('page-shell.tsx')) return resolve(before, 'breadcrumb.tsx');
      },
      load(id) {
        if (id === '\0rules') return rulesSource();
      },
      // 官方側欄元件寫死的英文說明換成中文，只在打包時換，不改正式程式
      transform(code, id) {
        if (id.endsWith('/reui/official/ui/sidebar.tsx')) return code.replaceAll('Toggle Sidebar', '收合或展開側欄').replace('>Sidebar</SheetTitle>', '>側欄</SheetTitle>').replace('Displays the mobile sidebar.', '窄螢幕的側欄。');
      },
    },
  ],
  build: { write: false, assetsInlineLimit: 1e8, cssCodeSplit: false, modulePreload: false, rollupOptions: { input: resolve(here, 'main.tsx'), output: { format: 'iife' } } },
});

const files = (Array.isArray(result) ? result : [result]).flatMap((r) => r.output);
const js = files.find((f) => f.type === 'chunk').code.replaceAll('</script', '<\\/script');
const css = files.filter((f) => f.fileName.endsWith('.css')).map((f) => String(f.source)).join('\n');
const html = `<!DOCTYPE html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>不動產｜不動產資產管理平台</title>
<link rel="icon" href="data:,">
<style>${css}</style>
</head>
<body>
<div id="root"></div>
<script>${js}</script>
</body>
</html>
`;
const out = resolve(here, '../第一版屋主流程.html');
writeFileSync(out, html);
console.log(`已產生 第一版屋主流程.html，${Math.round(html.length / 1024)} KB`);
