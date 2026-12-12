// K33：空狀態的動作一律用 default，沒有例外（backoffice-ui 的 references/checklist.md）。
// 抓兩個地方的 type="primary" 的 Button：
// 1. <EmptyState action={...}> 的 action 屬性。
// 2. <ListPage empty={...}> 的 empty 屬性（K6 也會報同一顆按鈕，兩條規則各報一次）。
//
// 已知限制：
// - 「沒有權限時空狀態不放動作」要看語意，不抓。
// - action 是變數（action={retryButton}）抓不到。
// - type={條件 ? 'primary' : 'default'} 抓不到。
// - antd 的 <Empty> 與其他空狀態寫法不抓，只認 EmptyState 與 ListPage 的 empty。
// 選項 allow：這個檔案容許的違反數量，預設 0，基準法與 no-inline-style 相同。

import { allowSchema, isPrimaryButton, reuiImports, jsxAttr, jsxAttrExpression, jsxName, reportWithAllow, walk } from './ui-structure-support.mjs';

const WATCHED = { EmptyState: 'action', ListPage: 'empty' };

const MESSAGE =
  'K33 空狀態的動作是 primary：空狀態裡有 type="primary" 的 Button。改法：改成 default，名稱寫目的地，例如「前往物件」。見 backoffice-ui 的「核心規則」主要動作。';

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: '空狀態的動作不得是 primary Button（K33）' },
    schema: allowSchema,
  },
  create(context) {
    const found = [];
    const reui = reuiImports(context.sourceCode.ast);
    return {
      JSXElement(node) {
        const attrName = WATCHED[jsxName(node)];
        if (!attrName) return;
        walk(jsxAttrExpression(jsxAttr(node.openingElement, attrName)), (inner) => {
          if (isPrimaryButton(inner, reui)) found.push({ node: inner, message: MESSAGE });
        });
      },
      'Program:exit'(program) {
        reportWithAllow(context, found, 'K33', program);
      },
    };
  },
};

export default rule;
