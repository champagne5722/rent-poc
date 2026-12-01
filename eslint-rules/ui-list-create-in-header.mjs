// K6：列表頁的建立動作在頁首（backoffice-ui 的 references/checklist.md）。
// 只抓 ListPage 的 table、empty 屬性內直接寫的 type="primary" 的 Button，那是建立動作放錯地方。
//
// 已知限制：
// - header.extra 常是變數，規則抓不到「沒放」。頁首該不該放建立動作，仍然靠人看。
// - 只看 table、empty 屬性裡直接的 JSX。遇到函式（欄位 render）與 columns 屬性就停，列內的 primary 是 K27 的事。
// - type={條件 ? 'primary' : 'default'} 抓不到。
// 選項 allow：這個檔案容許的違反數量，預設 0，基準法與 no-inline-style 相同。

import { allowSchema, jsxName, jsxStringAttr, reportWithAllow } from './ui-structure-support.mjs';

const STOP_TYPES = new Set(['ArrowFunctionExpression', 'FunctionExpression']);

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
          walkDirect(attr.value, (inner) => {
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

/** 與一般的走訪相同，但遇到函式或 columns 屬性就不往下走。 */
function walkDirect(node, visit) {
  if (!node || typeof node.type !== 'string' || STOP_TYPES.has(node.type)) return;
  visit(node);
  for (const key of Object.keys(node)) {
    if (key === 'parent') continue;
    const value = node[key];
    const children = Array.isArray(value) ? value : [value];
    for (const child of children) {
      if (!child || typeof child !== 'object') continue;
      if (child.type === 'Property' && !child.computed && (child.key.name === 'columns' || child.key.value === 'columns')) continue;
      walkDirect(child, visit);
    }
  }
}
