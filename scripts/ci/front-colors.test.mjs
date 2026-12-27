// 前台顏色的守門測試（#1701）：識別色 C 的色值只有一份定義，rent.css 必須和它相同。
// 為什麼：顏色被指令整批覆蓋時，原本只有地圖用到的 4 個色會被測試發現（src/lib/map/base-style.test.ts）。
// 只讀檔，不開瀏覽器，不依賴任何 AI 工具，在 CI 的 static 執行。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** 表格沒列、但樣式檔需要的一個：實心主要按鈕上的文字。 */
const NOT_IN_TABLE = [['primary-foreground', '#ffffff']];

/** 「識別色 C 的 token」表格的 [語意名, 色值]，照名稱排序。 */
function documented() {
  const section = read('.claude/skills/front-site-ui/SKILL.md').split('## 識別色 C 的 token')[1].split('\n## ')[0];
  const rows = [...section.matchAll(/^\| `([a-z-]+)` \| `(#[0-9A-F]{6})` \|/gim)].map((m) => [m[1], m[2].toLowerCase()]);
  return [...rows, ...NOT_IN_TABLE].sort();
}
/** 樣式檔裡某個開頭的所有宣告（含重複的），照名稱排序。 */
const declared = (css, prefix) => [...noComments(css).matchAll(new RegExp(`(?<![\\w-])--${prefix}-([a-z-]+)\\s*:\\s*([^;}]+)`, 'g'))].map((m) => [m[1], m[2].trim().toLowerCase()]).sort();

/** 顏色和定義不同時丟出錯誤。重複宣告也算，因為後面的會蓋掉前面的。 */
function checkColors(css) {
  const expected = documented();
  assert.equal(expected.length, 12, '讀不到識別色 C 的表格，或顏色數量變了');
  assert.deepEqual(declared(css, 'front'), expected, 'rent.css 的 --front-* 和 front-site-ui/SKILL.md 的「識別色 C 的 token」不同');
  assert.deepEqual(declared(css, 'color'), expected.map(([name]) => [name, `var(--front-${name})`]), 'rent.css 的 --color-* 沒有對到同名的 --front-*');
}

const css = read('src/app/rent/rent.css');

test('前台的顏色和識別色 C 的定義相同', () => checkColors(css));

test('自我檢查：任何一個顏色被換掉、刪掉或在後面被蓋掉，都會失敗', () => {
  for (const [name, value] of documented()) {
    assert.throws(() => checkColors(css.replace(`--front-${name}: ${value};`, `--front-${name}: #171717;`)), `換掉 ${name}`);
    assert.throws(() => checkColors(css.replace(`--front-${name}: ${value};`, '')), `刪掉 ${name}`);
    assert.throws(() => checkColors(`${css}\n:where(.front-site) { --front-${name}: #171717; }`), `蓋掉 ${name}`);
    assert.throws(() => checkColors(css.replace(`--color-${name}: var(--front-${name});`, `--color-${name}: #171717;`)), `改掉類別 ${name}`);
  }
});
