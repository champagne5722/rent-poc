// K7：Card 內沒有 Card（backoffice-ui 的 references/checklist.md）。
// 同一個檔內，Card 的後代含 Card、SettingsSection、NextStep 時回報，指在內層元素。
// 跨檔案的情況（元件 A 的 Card 內渲染元件 B 的 Card）看不到，靠 review 與渲染測試。
// 已知限制：改名匯入（import { Card as C }）與成員表示式（<Antd.Card>）抓不到。
// <Card title={<Card />}> 這種寫在屬性裡的內層也抓不到，只看 children。
// 選項 allow：這個檔案容許的違反數量，預設 0。

import { allowSchema, jsxName, reportWithAllow, walk } from './ui-structure-support.mjs';

const INNER = new Set(['Card', 'SettingsSection', 'NextStep']);

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Card 裡面不得再放 Card、SettingsSection 或 NextStep（K7）' },
    schema: allowSchema,
  },
  create(context) {
    const found = [];
    return {
      JSXElement(node) {
        if (jsxName(node) !== 'Card') return;
        for (const child of node.children) {
          walk(child, (inner) => {
            const name = inner.type === 'JSXElement' ? jsxName(inner) : null;
            if (name && INNER.has(name)) {
              found.push({
                node: inner,
                message: `K7 卡片巢狀：Card 裡面又放了 ${name}。改法：內層改成小標題加不通欄的分隔線，或把內層搬到外層旁邊並列。見 backoffice-ui 的「核心規則」表面分層與「關聯度與容器」。`,
              });
            }
          });
        }
      },
      'Program:exit'(program) {
        reportWithAllow(context, found, 'K7', program);
      },
    };
  },
};

export default rule;
