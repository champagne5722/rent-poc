// 把原始碼打包成一個雙擊就能開的網頁檔。用法（在專案根目錄，先 npm ci）：node prototype/asset-screens/原始碼/build.mjs
// 規則與起始假資料不在這裡重寫：直接從上一份原型 asset-lifecycle 的 rules、scenarios 段落取出來用。
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const previous = readFileSync(resolve(root, 'prototype/asset-lifecycle/資產走一輪-原型.html'), 'utf8');
const script = (id) => {
  const hit = previous.match(new RegExp(`<script id="${id}">\\n([\\s\\S]*?)</script>`));
  if (!hit) throw new Error(`上一份原型找不到 ${id} 段落`);
  return hit[1].replace(/if \(typeof module !== 'undefined'\).*\n/, '');
};

const result = await build({
  root,
  configFile: false,
  logLevel: 'warn',
  define: { 'process.env.NODE_ENV': '"production"' },
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: {
    alias: [
      { find: 'next/link', replacement: resolve(here, 'next-shim.tsx') },
      { find: 'next/navigation', replacement: resolve(here, 'next-shim.tsx') },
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
        if (source === './app-sidebar' && importer?.endsWith('page-shell.tsx')) return resolve(here, 'sidebar.tsx');
        // 麵包屑多一層上層，理由在 breadcrumb.tsx
        if (source.endsWith('/reui/official/ui/breadcrumb') && importer?.endsWith('page-shell.tsx')) return resolve(here, 'breadcrumb.tsx');
      },
      load(id) {
        if (id === '\0rules') return `${script('rules')}\n${script('scenarios')}\nexport { AssetRules, Demo };`;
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
<title>四層透天｜不動產資產管理平台</title>
<link rel="icon" href="data:,">
<style>${css}</style>
</head>
<body>
<div id="root"></div>
<script>${js}</script>
</body>
</html>
`;
const out = resolve(here, '../2樓找房客到入住.html');
writeFileSync(out, html);
console.log(`已產生 2樓找房客到入住.html，${Math.round(html.length / 1024)} KB`);
