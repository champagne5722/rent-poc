// K29：頁面程式碼沒有 boxShadow 與寫死的色碼（backoffice-ui 的 references/checklist.md）。
// 抓三種：boxShadow 屬性、整個字串就是 #hex（3、4、6、8 位）的字面量、字串含 rgb(、rgba(、hsl(、hsla(。
// 已知限制：寫在字串中間的 #hex（例如 "1px solid #fff"）不抓，換來不誤報 "#anchor" 與 "第 #278 項"。
// 註解不在語法樹裡，所以不會被抓。src/lib/design-theme.ts 是 token 的出處，直接略過。
// *.module.css 不歸 ESLint 讀，由 src/lib/ui-structure/css-style.guard.test.ts 掃。
// 選項 allow：這個檔案容許的違反數量，預設 0。

import { allowSchema, reportWithAllow } from './ui-structure-support.mjs';

// 色碼只在整個字串就是 # 加 3、4、6 或 8 個十六進位字元時才報，避免 "第 #278 項" 這類誤報。
const HEX = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const COLOR_FN = /\b(?:rgba?|hsla?)\s*\(/i;

const SHADOW_FIX = '拿掉陰影。需要層次時用官方元件自帶的外觀，見 DESIGN.md 的「Elevation & Depth」。';
const COLOR_FIX = '改法：用 DESIGN.md「Colors」列的語意類別（例如 text-muted-foreground），不寫色碼。還沒刪的舊頁引用既有的 CSS 變數。';

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: '頁面程式碼不得有 boxShadow 與寫死的色碼（K29）' },
    schema: allowSchema,
  },
  create(context) {
    if (/(^|[\\/])design-theme\.ts$/.test(context.filename ?? '')) return {};
    const found = [];
    const checkText = (node, text) => {
      if (HEX.test(text.trim()) || COLOR_FN.test(text)) {
        found.push({ node, message: `K29 寫死的色碼：字串是 #hex，或含 rgb(、rgba(、hsl(、hsla(。${COLOR_FIX}` });
      }
    };
    return {
      Property(node) {
        const key = node.key;
        const name = key.type === 'Identifier' ? key.name : key.type === 'Literal' ? String(key.value) : null;
        if (name === 'boxShadow' || name === 'box-shadow') {
          found.push({ node, message: `K29 陰影：頁面程式碼有 ${name}。改法：${SHADOW_FIX}` });
        }
      },
      JSXAttribute(node) {
        if (node.name.type === 'JSXIdentifier' && node.name.name === 'boxShadow') {
          found.push({ node, message: `K29 陰影：頁面程式碼有 boxShadow。改法：${SHADOW_FIX}` });
        }
      },
      Literal(node) {
        if (typeof node.value === 'string') checkText(node, node.value);
      },
      TemplateElement(node) {
        checkText(node, node.value.cooked ?? node.value.raw);
      },
      'Program:exit'(program) {
        reportWithAllow(context, found, 'K29', program);
      },
    };
  },
};

export default rule;
