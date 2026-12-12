// K9：頁面層沒有用 Collapse 當結構（backoffice-ui 的 references/checklist.md）。
// 頁面檔與元件檔出現 antd 的 <Collapse>，或從 ReUI 匯入的 <Accordion>，就回報。
// ReUI 的 Collapsible 不抓：新版列表用它收合分組標題（像 Linear 的分組），那是列表的功能，不是頁面結構。
//
// 已知限制：
// - 改名匯入（import { Collapse as C }）與成員寫法（<Antd.Collapse>）抓不到。
// - 規則不分「頁面主結構」與「卡片內的摺疊內容」，只要用了 Collapse 就報。
//   skill 允許的例外（長且互不相關的次要唯讀內容）用 allow 基準記下來，由人決定修或留。
// 選項 allow：這個檔案容許的違反數量，預設 0，基準法與 no-inline-style 相同。

import { allowSchema, jsxName, reportWithAllow, reuiImports } from './ui-structure-support.mjs';

const MESSAGE =
  'K9 頁面層用了摺疊面板：這裡有 Collapse 或 Accordion。改法：複雜度低時把內容平鋪成卡片。內容之間是弱關聯時，改成頂層頁籤。見 backoffice-ui 的 references/surfaces-and-details.md 的「容器規則」摺疊面板。';

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: '頁面層不得用 Collapse 或 Accordion 當結構（K9）' },
    schema: allowSchema,
  },
  create(context) {
    const found = [];
    const reui = reuiImports(context.sourceCode.ast);
    return {
      JSXElement(node) {
        const name = jsxName(node);
        if (name === 'Collapse' || reui.get(name) === 'Accordion') found.push({ node, message: MESSAGE });
      },
      'Program:exit'(program) {
        reportWithAllow(context, found, 'K9', program);
      },
    };
  },
};

export default rule;
