// K27：表格操作欄的按鈕是 type="link"、size="small"（backoffice-ui 的 references/checklist.md）。
// 欄位物件（有 title 或 dataIndex，而且有 render 函式）的 render 內，每顆 Button 都要同時是 type="link" 與 size="small"。
// 欄位物件不限於 Table 的 columns 屬性：columns 常先放進變數再傳入，所以看物件的形狀。
//
// 已知限制：
// - 欄位物件必須有 title 或 dataIndex，兩者都沒有的 render 不看。表單欄位的設定物件通常沒有這兩個鍵。
// - render 只看函式寫在物件裡的情況。render: renderActions（引用別處的函式）看不到。
// - 按鈕包在別的元件裡（<RowActions />）看不到，那是跨檔案。
// - type 或 size 是變數或條件式時，規則看不出值，一律回報，要改成字面量。
// - 帶 {...props} 展開的 Button 看不出屬性，不報。
// 選項 allow：這個檔案容許的違反數量，預設 0，基準法與 no-inline-style 相同。

import { allowSchema, hasSpread, jsxName, jsxStringAttr, reportWithAllow, walk } from './ui-structure-support.mjs';

const FUNCTIONS = new Set(['ArrowFunctionExpression', 'FunctionExpression']);

const MESSAGE =
  'K27 表格操作欄的按鈕不是小的連結樣式：欄位 render 裡的 Button 沒有同時設 type="link" 與 size="small"。改法：改成 type="link" size="small"。危險動作再加 danger。見 backoffice-ui 的 references/surfaces-and-details.md。';

const propName = (prop) => (prop.type === 'Property' && !prop.computed ? (prop.key.type === 'Identifier' ? prop.key.name : prop.key.value) : null);

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: '表格欄位 render 內的 Button 必須是 type="link" size="small"（K27）' },
    schema: allowSchema,
  },
  create(context) {
    const found = [];
    return {
      ObjectExpression(node) {
        const names = node.properties.map(propName);
        if (!names.includes('title') && !names.includes('dataIndex')) return;
        const render = node.properties.find((prop) => propName(prop) === 'render');
        if (!render || !FUNCTIONS.has(render.value.type)) return;
        walk(render.value.body, (inner) => {
          if (inner.type !== 'JSXElement' || jsxName(inner) !== 'Button') return;
          const opening = inner.openingElement;
          if (hasSpread(opening)) return;
          if (jsxStringAttr(opening, 'type') === 'link' && jsxStringAttr(opening, 'size') === 'small') return;
          found.push({ node: inner, message: MESSAGE });
        });
      },
      'Program:exit'(program) {
        reportWithAllow(context, found, 'K27', program);
      },
    };
  },
};

export default rule;
