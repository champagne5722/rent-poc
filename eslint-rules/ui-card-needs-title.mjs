// K8：多卡片頁的每張 Card 有 title（backoffice-ui 的 references/checklist.md）。
// 同一個檔案內的 Card 多於一張時，每張沒有 title 的 Card 都回報。只有一張時不報，那是單卡頁或列表容器。
//
// 「列表容器」與「下一步」區本來就沒有標題，它們的 Card 在 ListPage、NextStep 的檔案裡，
// 頁面檔只用 <ListPage>、<NextStep> 不直接寫 Card，所以同檔判斷不會誤抓。
//
// 已知限制：
// - 跨檔案的元件各畫一張 Card，同檔看不到「多張」。
// - 同檔的多張 Card 在互斥的條件分支裡（同一時間只出現一張）時，仍然算多張。
// - Card 帶 {...props} 展開時看不出有沒有 title，不報。
// - 改名匯入（import { Card as C }）與成員寫法（<Antd.Card>、<Card.Meta>）不算 Card。
// - ReUI 的 Card 沒有 title 屬性，標題寫成子元素 <CardTitle>。從 ReUI 匯入的 Card，內含 CardTitle 就算有標題。
// 選項 allow：這個檔案容許的違反數量，預設 0，基準法與 no-inline-style 相同。

import { allowSchema, hasSpread, jsxAttr, jsxName, reportWithAllow, reuiImports, walk } from './ui-structure-support.mjs';

const MESSAGE =
  'K8 卡片沒有標題：同一個檔案有多張 Card，這張沒有 title。改法：加上 title，寫出這張卡片的主題。內容與別張卡片同一個主題時，合併成一張。見 backoffice-ui 的 references/surfaces-and-details.md 的「容器規則」。';

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: '同一個檔案有多張 Card 時，每張都要有 title（K8）' },
    schema: allowSchema,
  },
  create(context) {
    const cards = [];
    const reui = reuiImports(context.sourceCode.ast);
    /** 卡片有沒有標題：antd 看 title 屬性，ReUI 看子孫有沒有 CardTitle。 */
    const hasTitle = (card) => {
      if (jsxAttr(card.openingElement, 'title')) return true;
      if (reui.get(jsxName(card)) !== 'Card') return false;
      let found = false;
      for (const child of card.children) walk(child, (n) => { if (n.type === 'JSXElement' && reui.get(jsxName(n)) === 'CardTitle') found = true; });
      return found;
    };
    return {
      JSXElement(node) {
        if (jsxName(node) === 'Card' || reui.get(jsxName(node)) === 'Card') cards.push(node);
      },
      'Program:exit'(program) {
        const found =
          cards.length > 1
            ? cards
                .filter((card) => !hasSpread(card.openingElement) && !hasTitle(card))
                .map((card) => ({ node: card, message: MESSAGE }))
            : [];
        reportWithAllow(context, found, 'K8', program);
      },
    };
  },
};

export default rule;
