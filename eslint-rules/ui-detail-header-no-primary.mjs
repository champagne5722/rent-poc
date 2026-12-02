// K4：詳情頁的 header.extra 沒有 primary（backoffice-ui 的 references/checklist.md）。
// 只抓 <DetailPage header={{ extra: ... }}> 的 header 屬性裡，extra 直接寫的 type="primary" 的 Button。
//
// 已知限制：
// - header 不是物件字面量（例如 header={headerProps}），或 extra 是變數（extra: addButton），抓不到。
// - type={條件 ? 'primary' : 'default'} 抓不到。
// - 只認名稱是 DetailPage 的元件，改名匯入抓不到。
// 選項 allow：這個檔案容許的違反數量，預設 0，基準法與 no-inline-style 相同。

import { allowSchema, isPrimaryButton, jsxAttr, jsxAttrExpression, jsxName, reportWithAllow, walk } from './ui-structure-support.mjs';

const MESSAGE =
  'K4 詳情頁的頁首放了 primary：DetailPage 的 header.extra 裡有 type="primary" 的 Button。改法：頁首右側只放次要動作，把 Button 改成 default。主要動作放在「下一步」區。見 backoffice-ui 的「核心規則」主要動作第 4 點。';

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'DetailPage 的 header.extra 裡不得有 primary Button（K4）' },
    schema: allowSchema,
  },
  create(context) {
    const found = [];
    return {
      JSXElement(node) {
        if (jsxName(node) !== 'DetailPage') return;
        const header = jsxAttrExpression(jsxAttr(node.openingElement, 'header'));
        if (!header || header.type !== 'ObjectExpression') return;
        for (const prop of header.properties) {
          if (prop.type !== 'Property' || prop.computed) continue;
          const key = prop.key.type === 'Identifier' ? prop.key.name : prop.key.value;
          if (key !== 'extra') continue;
          walk(prop.value, (inner) => {
            if (isPrimaryButton(inner)) found.push({ node: inner, message: MESSAGE });
          });
        }
      },
      'Program:exit'(program) {
        reportWithAllow(context, found, 'K4', program);
      },
    };
  },
};

export default rule;
