// 把原始碼打包成一個雙擊就能開的網頁檔。用法（在專案根目錄，先 npm ci）：node prototype/owner-first-version/原始碼/build.mjs
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from './bundle.mjs';

const html = await bundle();
writeFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../第一版屋主流程.html'), html);
console.log(`已產生 第一版屋主流程.html，${Math.round(html.length / 1024)} KB`);
