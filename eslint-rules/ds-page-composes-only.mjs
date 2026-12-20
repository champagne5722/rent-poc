// 設計系統 v2 的頁面檔只選頁面範本並傳資料，不寫外觀（設計系統草案第七節的前兩條）。
// 套用在已經改用範本的頁面檔（清單在 eslint.config.mjs 的 designSystemPages）。回報四種寫法：
//   1. className 屬性：字級、字重、顏色、間距都由範本與主題決定。
//   2. style 屬性。
//   3. 原生元素（小寫開頭的 JSX 標籤，例如 div、h1、button）：頁面的結構由範本提供。
//   4. 匯入設計系統以外的畫面來源：antd、圖示庫、樣式檔，或繞過範本直接用元件（src/components/reui/ui 等）。
// 修正方式都一樣：把這段畫面做進 src/components/reui/templates/ 的範本，頁面檔只傳資料。

const FORBIDDEN_IMPORTS = [
  { test: (source) => source === 'antd' || source.startsWith('antd/') || source.startsWith('@ant-design/'), why: 'antd 的元件' },
  { test: (source) => source === 'lucide-react', why: '圖示（改傳範本定義的圖示名稱）' },
  { test: (source) => /\.(css|scss)$/.test(source), why: '樣式檔' },
  {
    test: (source) => source.startsWith('@/components/reui/') && !source.startsWith('@/components/reui/templates/'),
    why: '範本以外的設計系統元件（頁面檔只用 @/components/reui/templates/ 的頁面範本）',
  },
];

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: '設計系統 v2 的頁面檔只選頁面範本並傳資料，不寫 className、style、原生元素，也不匯入範本以外的畫面來源' },
    schema: [],
  },
  create(context) {
    return {
      JSXAttribute(node) {
        if (node.name.type !== 'JSXIdentifier') return;
        if (node.name.name === 'className') {
          context.report({ node, message: '頁面檔不得寫 className。外觀由頁面範本與主題決定：把需要的樣式做進 src/components/reui/templates/ 的範本。' });
        }
        if (node.name.name === 'style') {
          context.report({ node, message: '頁面檔不得寫 style。外觀由頁面範本與主題決定。' });
        }
      },
      JSXOpeningElement(node) {
        if (node.name.type === 'JSXIdentifier' && /^[a-z]/.test(node.name.name)) {
          context.report({ node, message: `頁面檔不得用原生元素 <${node.name.name}>。頁面的結構由頁面範本提供，頁面檔只選範本並傳資料。` });
        }
      },
      ImportDeclaration(node) {
        const source = String(node.source.value);
        const hit = FORBIDDEN_IMPORTS.find((entry) => entry.test(source));
        if (hit) context.report({ node, message: `頁面檔不得匯入「${source}」：${hit.why}。` });
      },
    };
  },
};

export default rule;
