// 把原始碼打包成一個雙擊就能開的網頁檔。用法（在專案根目錄，先 npm ci）：node prototype/owner-first-version/原始碼/build.mjs
// 產生的是「兩頁樣本.html」：一打開就在代管中那一棟的主頁，配色是青藍。同一層的「第一版屋主流程.html」是改版面以前的（64253caf），留著並排比較，這裡不重新產生。
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from './bundle.mjs';

// 一打開的配色是做的人建議的那一套（青藍）。沒有定案：黑白是現行的，換不換、換哪一套由使用者選，最下面那一條可以切換
const html = (await bundle()).replace('<div id="root"></div>', '<div id="root" data-start="managed" data-scheme="teal"></div>');
if (!html.includes('data-start="managed"')) throw new Error('沒有寫進起點');
writeFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../兩頁樣本.html'), html);
console.log(`已產生 兩頁樣本.html，${Math.round(html.length / 1024)} KB`);
