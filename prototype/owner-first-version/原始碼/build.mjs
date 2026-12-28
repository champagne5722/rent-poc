// 把原始碼打包成一個雙擊就能開的網頁檔。用法（在專案根目錄，先 npm ci）：node prototype/owner-first-version/原始碼/build.mjs
// 產生的是「兩頁樣本.html」：一打開就在代管中那一棟的主頁。同一層的「第一版屋主流程.html」是改版面以前的（64253caf），留著並排比較，這裡不重新產生。
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from './bundle.mjs';

const html = (await bundle()).replace('<div id="root"></div>', '<div id="root" data-start="managed"></div>');
if (!html.includes('data-start="managed"')) throw new Error('沒有寫進起點');
writeFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../兩頁樣本.html'), html);
console.log(`已產生 兩頁樣本.html，${Math.round(html.length / 1024)} KB`);
