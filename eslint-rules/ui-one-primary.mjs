// K3：同一個畫面同時可見的主要按鈕至多一顆（backoffice-ui 的 references/checklist.md）。
// 以檔案為單位數主要按鈕：antd 的 type="primary"，與 ReUI 沒寫 variant 或 variant="default" 的 Button。
// 一個檔案寫了兩顆以上就回報第二顆起的每一顆。
//
// 已知限制：
// - 只看同一個檔案。主要按鈕分在兩個元件、同時出現在畫面上時抓不到，要人工或渲染測試。
// - 條件互斥的兩顆（{a ? <Button type="primary"/> : <Button type="primary"/>}）同一時間只顯示一顆，規則仍算兩顆。
//   這種寫法改成一顆按鈕、條件放在文字與 onClick；改不了時用 allow 記基準。
// - 對話框與 Popconfirm 的確認按鈕由元件自己產生，不在 JSX 裡，不會被算到。
// 選項 allow：這個檔案容許的違反數量，預設 0，基準法與 no-inline-style 相同。

import { allowSchema, isPrimaryButton, reportWithAllow, reuiImports } from './ui-structure-support.mjs';

const MESSAGE =
  'K3 同一個畫面有第二顆主要按鈕：這個檔案已經有一顆主要按鈕（antd 的 type="primary"，或 ReUI 沒寫 variant 的 Button）。改法：只留下一步的那顆，其他改成 default（antd）或 variant="outline"、"ghost"（ReUI）。見 backoffice-ui 的「核心規則」主要動作。';

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: '一個檔案至多一顆主要按鈕（K3）' },
    schema: allowSchema,
  },
  create(context) {
    const reui = reuiImports(context.sourceCode.ast);
    const primaries = [];
    return {
      JSXElement(node) {
        if (isPrimaryButton(node, reui)) primaries.push(node);
      },
      'Program:exit'(program) {
        const found = primaries.slice(1).map((node) => ({ node, message: MESSAGE }));
        reportWithAllow(context, found, 'K3', program);
      },
    };
  },
};

export default rule;
