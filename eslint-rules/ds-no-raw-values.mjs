// G1（#1129、#1128 第四節）：原始值只在主題檔（src/components/reui/theme-linear.css）。
// 設計系統範圍內的檔案（版型與組合元件，範圍清單是 eslint.config.mjs 的 designSystemScope）不得寫：
//   1. 色碼（整個字串是 #hex）與色彩函式（rgb(、rgba(、hsl(、hsla(、oklch( 等）。
//   2. px 數值（12px）。
//   3. Tailwind 的任意值：h-[44px]、bg-[#fff]、bg-card/[0.5]、[&>svg]:size-4、data-[state=open]:bg-card。
//      例外：w-[var(--aside-width)] 這種整個括號只是 var(--代號) 的寫法，代號是否存在由 G2 檢查。
//   4. style 屬性裡非 0 的數字（等同 px）。
// 只看字串字面量與樣板字串的片段，所以註解、JSX 文字與網址不誤報。
// 選項 official：官方範例原始碼（src/components/reui/blocks/，#1222）原本就有的類別，逐個列出才放行；沒列的照樣擋。清單在 eslint.config.mjs。
// CSS 檔不歸 ESLint 讀，由 src/lib/ui-structure/ds-raw-value.guard.test.ts 掃。
// 違反數必須是 0，沒有 allow 基準。

import { walk } from './ui-structure-support.mjs';

const HEX = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const COLOR_FN = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix)\s*\(/i;
const PX = /(?<![\w.#-])-?(?:\d+\.\d+|\d*[1-9]\d*|\.\d+)px\b/;
const VAR_ONLY = /^var\(\s*--[a-zA-Z0-9-]+\s*\)$/;
const ARBITRARY_VALUE = /[a-z0-9]-\[([^\]]*)\]/g;
const ARBITRARY_OPACITY = /\/\[[^\]]*\]/;
const ARBITRARY_VARIANT = /(?:^|:)\[[^\]]*\]:/;
const ARBITRARY_PROPERTY = /^\[[a-z-]+:[^\]]+\]$/;

const FIX = '原始值只放在主題檔（src/components/reui/theme-linear.css）。改法：用語意類別（bg-card）或 var(--語意代號)，代號不夠時先加進主題檔。見 docs/ui/backoffice-framework.md 的「分層」。';

/** 這段字串有沒有原始值。有的話回傳說明，沒有回傳 null。 */
function problemOf(text) {
  if (HEX.test(text.trim())) return `色碼「${text.trim()}」`;
  const fn = text.match(COLOR_FN);
  if (fn) return `色彩函式「${fn[0].trim()}」`;
  for (const token of text.split(/\s+/)) {
    if (!token) continue;
    for (const m of token.matchAll(ARBITRARY_VALUE)) {
      if (!VAR_ONLY.test(m[1])) return `Tailwind 任意值「${token}」`;
    }
    if (ARBITRARY_OPACITY.test(token) || ARBITRARY_VARIANT.test(token) || ARBITRARY_PROPERTY.test(token)) {
      return `Tailwind 任意值「${token}」`;
    }
  }
  const px = text.match(PX);
  if (px) return `px 數值「${px[0]}」`;
  return null;
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: '版型與組合元件不得寫色碼、px 與 Tailwind 任意值（G1）' },
    schema: [{ type: 'object', properties: { allow: { type: 'integer', minimum: 0 }, official: { type: 'array', items: { type: 'string' } } }, additionalProperties: false }], // allow 沒有作用（沒有基準功能），只讓共用的測試工具能傳選項
  },
  create(context) {
    const report = (node, problem) => context.report({ node, message: `G1 原始值：${problem}。${FIX}` });
    const official = new Set(context.options[0]?.official ?? []);
    const check = (node, text) => {
      const problem = problemOf(official.size ? text.split(/\s+/).filter((token) => !official.has(token)).join(' ') : text);
      if (problem) report(node, problem);
    };
    return {
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
      JSXAttribute(node) {
        if (node.name.type !== 'JSXIdentifier' || node.name.name !== 'style' || !node.value) return;
        walk(node.value, (child) => {
          if (child.type === 'Property' && child.value.type === 'Literal' && typeof child.value.value === 'number' && child.value.value !== 0) {
            report(child, `style 的數字「${child.value.value}」（等於 px）`);
          }
        });
      },
    };
  },
};

export default rule;
