// K14：Form 的標籤在上方，也就是 layout="vertical"（backoffice-ui 的 references/checklist.md）。
// <Form> 沒有 layout="vertical" 就回報。
//
// 略過：
// - component={false}：只拿來分組欄位，不畫表單。
// - 帶 {...props} 展開：看不出 layout 寫了什麼。
// 已知限制：layout 是變數或條件式時，規則看不出值，一律回報，要改成字面量 "vertical"。
// Form.Item、Form.List 等成員寫法不算 Form，改名匯入（import { Form as F }）抓不到。
// 選項 allow：這個檔案容許的違反數量，預設 0，基準法與 no-inline-style 相同。

import { allowSchema, hasSpread, jsxAttr, jsxAttrExpression, jsxName, jsxStringAttr, reportWithAllow } from './ui-structure-support.mjs';

const MESSAGE =
  'K14 表單的標籤不在上方：這個 Form 沒有 layout="vertical"。改法：加上 layout="vertical"。只拿來分組欄位的 Form 改寫 component={false}。見 backoffice-ui 的 references/surfaces-and-details.md。';

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Form 必須設 layout="vertical"（K14）' },
    schema: allowSchema,
  },
  create(context) {
    const found = [];
    return {
      JSXElement(node) {
        if (jsxName(node) !== 'Form') return;
        const opening = node.openingElement;
        if (hasSpread(opening)) return;
        const component = jsxAttrExpression(jsxAttr(opening, 'component'));
        if (component && component.type === 'Literal' && component.value === false) return;
        if (jsxStringAttr(opening, 'layout') === 'vertical') return;
        found.push({ node, message: MESSAGE });
      },
      'Program:exit'(program) {
        reportWithAllow(context, found, 'K14', program);
      },
    };
  },
};

export default rule;
