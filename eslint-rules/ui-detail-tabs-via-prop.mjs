// K10：詳情頁的頂層頁籤走 tabs 屬性，不放進內容區（backoffice-ui 的 references/checklist.md）。
// <DetailPage> 的 children 或 aside 內任何層級出現 <Tabs>（包在條件式、Card 或其他元素裡也算）就回報。tabs 屬性的型別不接受 children、aside、wide，
// 所以走 tabs 屬性時，型別與這條規則一起保證「用頁籤時沒有 aside，頁籤在『下一步』區之下」。
//
// 已知限制：
// - 只看 children 與 aside，不看 wide（型別在 tabs 屬性下不接受 wide）、nextStep、notices。
// - 頁籤包在別的元件裡（<PropertyTabsPanel> 內部用 Tabs）看不到，那是跨檔案。
// - 改名匯入（import { Tabs as T }）與成員寫法（<Antd.Tabs>）抓不到。
// 選項 allow：這個檔案容許的違反數量，預設 0，基準法與 no-inline-style 相同。

import { allowSchema, jsxAttr, jsxAttrExpression, jsxName, reportWithAllow, walk } from './ui-structure-support.mjs';

const MESSAGE =
  'K10 頂層頁籤沒有走版型：DetailPage 的 children 或 aside 裡直接放了 Tabs。改法：改傳 tabs 屬性（tabs={{ items }}），頁籤列由版型畫在「下一步」區之下，不再用 aside。見 backoffice-ui 的 references/page-types.md 的「詳情」一節。';

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'DetailPage 的頁籤必須走 tabs 屬性，children 與 aside 內任何層級都不得有 Tabs（K10）' },
    schema: allowSchema,
  },
  create(context) {
    const found = [];
    const collect = (root) =>
      walk(root, (inner) => {
        if (inner.type === 'JSXElement' && jsxName(inner) === 'Tabs') found.push({ node: inner, message: MESSAGE });
      });
    return {
      JSXElement(node) {
        if (jsxName(node) !== 'DetailPage') return;
        for (const child of node.children) collect(child);
        collect(jsxAttrExpression(jsxAttr(node.openingElement, 'aside')));
      },
      'Program:exit'(program) {
        reportWithAllow(context, found, 'K10', program);
      },
    };
  },
};

export default rule;
