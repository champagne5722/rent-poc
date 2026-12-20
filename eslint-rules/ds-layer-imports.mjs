// G4（#1130、#1128 第四節）：組合元件只匯入基礎元件。檔案只能匯入選項 allow 列出的來源。
// allow 的每一項是完整的模組名稱，或以 / 結尾的路徑前綴。
//   組合元件（src/components/reui/patterns/）：react、next/link、lucide-react、class-variance-authority、@/lib/utils、
//     基礎元件（@/components/reui/ui/、filters/、cascader/）。不得匯入 antd、業務模組、資料讀取，也不得匯入別的組合元件。
//   版型（src/components/reui/templates/）：再加組合元件與同目錄的版型。
// 設定在 eslint.config.mjs。

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: '組合元件與版型只匯入下一層的東西（G4）' },
    schema: [{ type: 'object', properties: { allow: { type: 'array', items: { type: 'string' } } }, required: ['allow'], additionalProperties: false }],
  },
  create(context) {
    const allow = context.options[0]?.allow ?? [];
    const permitted = (source) => allow.some((a) => (a.endsWith('/') ? source.startsWith(a) : source === a));
    const check = (node, source) => {
      if (!permitted(source)) {
        context.report({ node, message: `G4：這一層不得匯入「${source}」。只能匯入基礎元件與語意類別（允許：${allow.join('、')}）。` });
      }
    };
    return {
      ImportDeclaration(node) {
        check(node, String(node.source.value));
      },
      ExportAllDeclaration(node) {
        check(node, String(node.source.value));
      },
      ExportNamedDeclaration(node) {
        if (node.source) check(node, String(node.source.value));
      },
      ImportExpression(node) {
        if (node.source.type === 'Literal') check(node, String(node.source.value));
      },
    };
  },
};

export default rule;
