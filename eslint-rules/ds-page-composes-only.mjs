// G5（#1130、#1128 第四節）：頁面只組合。已遷移的頁面檔與主元件（範圍來自路由登記表）只選版型並傳資料，不寫外觀。回報四種寫法：
//   1. className 屬性：字級、字重、顏色、間距都由版型與主題決定。
//   2. style 屬性。
//   3. 原生元素（小寫開頭的 JSX 標籤，例如 div、h1、button）：頁面的結構由版型提供。
//   4. 匯入白名單以外的東西：antd、圖示庫、樣式檔、基礎元件（@/components/reui/ui 等），或沒列在 allowImports 的元件。
//      白名單：@/lib/、next、next/navigation、react、版型（@/components/reui/templates/）、組合元件（@/components/reui/patterns/）、
//      官方外框的側欄資料（use-official-sidebar：只回傳資料，不畫東西，官方外觀的頁都要傳給版型，見 docs/agents/ui.md，#1633），
//      加上選項 allowImports 列出的路徑（頁面檔列它的主元件）。
// 修正方式都一樣：把這段畫面做進版型或組合元件，頁面只傳資料。

const ALLOWED_PREFIXES = ['@/lib/', '@/components/reui/templates/', '@/components/reui/patterns/'];
const ALLOWED_EXACT = ['next', 'next/navigation', 'react', '@/components/shell/use-official-sidebar'];

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: '已遷移的頁面檔與主元件只選版型並傳資料，不寫 className、style、原生元素，也只匯入版型與組合元件（G5）' },
    schema: [{ type: 'object', properties: { allowImports: { type: 'array', items: { type: 'string' } } }, additionalProperties: false }],
  },
  create(context) {
    const extra = context.options[0]?.allowImports ?? [];
    return {
      JSXAttribute(node) {
        if (node.name.type !== 'JSXIdentifier') return;
        if (node.name.name === 'className') {
          context.report({ node, message: 'G5：頁面檔不得寫 className。外觀由版型與主題決定：把需要的樣式做進 src/components/reui/templates/ 的版型。' });
        }
        if (node.name.name === 'style') {
          context.report({ node, message: 'G5：頁面檔不得寫 style。外觀由版型與主題決定。' });
        }
      },
      JSXOpeningElement(node) {
        if (node.name.type === 'JSXIdentifier' && /^[a-z]/.test(node.name.name)) {
          context.report({ node, message: `G5：頁面檔不得用原生元素 <${node.name.name}>。頁面的結構由版型提供，頁面檔只選版型並傳資料。` });
        }
      },
      ImportDeclaration(node) {
        const source = String(node.source.value);
        const ok = ALLOWED_EXACT.includes(source) || ALLOWED_PREFIXES.some((p) => source.startsWith(p)) || extra.includes(source);
        if (!ok) context.report({ node, message: `G5：頁面檔只匯入版型、組合元件與 @/lib/，不得匯入「${source}」。` });
      },
    };
  },
};

export default rule;
