// K6：列表頁的建立動作在頁首（backoffice-ui 的 references/checklist.md）。
// 只抓 ListPage 的 table、empty 屬性內直接寫的 type="primary" 的 Button，那是建立動作放錯地方。
//
// 已知限制（調查 2.2）：header.extra 常是變數，規則抓不到「沒放」。頁首該不該放建立動作，仍然靠人看。
// 選項 allow：這個檔案容許的違反數量，預設 0，基準法與 no-inline-style 相同。

import { allowSchema, jsxName, jsxStringAttr, reportWithAllow, walk } from './ui-structure-support.mjs';

const MESSAGE =
  'K6 列表頁的建立動作不在頁首：ListPage 的 table 或 empty 裡有 type="primary" 的 Button。改法：把建立動作移到 header.extra，空狀態的動作改用 default。見 backoffice-ui 的「核心規則」主要動作第 6 點。';

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'ListPage 的 table 與 empty 裡不得有 primary Button（K6）' },
    schema: allowSchema,
  },
  create(context) {
    const found = [];
    return {
      JSXElement(node) {
        if (jsxName(node) !== 'ListPage') return;
        for (const attr of node.openingElement.attributes) {
          if (attr.type !== 'JSXAttribute' || attr.name.type !== 'JSXIdentifier') continue;
          if (attr.name.name !== 'table' && attr.name.name !== 'empty') continue;
          walk(attr.value, (inner) => {
            if (inner.type === 'JSXElement' && jsxName(inner) === 'Button' && jsxStringAttr(inner.openingElement, 'type') === 'primary') {
              found.push({ node: inner, message: MESSAGE });
            }
          });
        }
      },
      'Program:exit'(program) {
        reportWithAllow(context, found, 'K6', program);
      },
    };
  },
};

export default rule;
