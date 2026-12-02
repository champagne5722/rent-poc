// 頁面結構規則（#277）共用的小工具：基準法的回報，與語法樹的走訪。
// 基準法沿用 no-inline-style 的 allow：等於基準通過，超過報錯，少於也報錯並要求改成實際筆數。

/**
 * 在 Program:exit 回報累積的命中。
 * @param {import('eslint').Rule.RuleContext} context
 * @param {{ node: import('estree').Node, message: string }[]} found
 * @param {string} ruleLabel 條目編號，例如 K7。回報「降到 N 處」時引用。
 * @param {import('estree').Node} program
 */
export function reportWithAllow(context, found, ruleLabel, program) {
  const allow = context.options[0]?.allow ?? 0;
  for (const hit of found.slice(allow)) context.report({ node: hit.node, message: hit.message });
  if (found.length < allow) {
    context.report({
      node: program,
      message: `${ruleLabel}：這個檔案的違反從 ${allow} 處降到 ${found.length} 處。改法：把 allow 改成 ${found.length}，降到 0 就刪除該選項。見 backoffice-ui 的「核心規則」。`,
    });
  }
}

/** 規則的選項綱要：只有 allow。 */
export const allowSchema = [
  {
    type: 'object',
    properties: { allow: { type: 'integer', minimum: 0 } },
    additionalProperties: false,
  },
];

/** 走訪節點與它所有子孫（略過 parent 避免繞回）。 */
export function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const key of Object.keys(node)) {
    if (key === 'parent') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) walk(child, visit);
    } else if (value && typeof value === 'object') {
      walk(value, visit);
    }
  }
}

/** JSX 元素的名稱。只認單一識別字（Card、Button），不認 Card.Meta 這類成員寫法。 */
export function jsxName(element) {
  const name = element.openingElement?.name ?? element.name;
  return name?.type === 'JSXIdentifier' ? name.name : null;
}

/** JSX 屬性的字串值。{'primary'} 與 "primary" 都算，其他情況回傳 null。 */
export function jsxStringAttr(opening, attrName) {
  const attr = opening.attributes.find((a) => a.type === 'JSXAttribute' && a.name.type === 'JSXIdentifier' && a.name.name === attrName);
  if (!attr || !attr.value) return null;
  if (attr.value.type === 'Literal' && typeof attr.value.value === 'string') return attr.value.value;
  if (attr.value.type === 'JSXExpressionContainer') {
    const expr = attr.value.expression;
    if (expr.type === 'Literal' && typeof expr.value === 'string') return expr.value;
  }
  return null;
}

/** JSX 屬性節點（JSXAttribute）。找不到回傳 undefined。 */
export function jsxAttr(opening, attrName) {
  return opening.attributes.find((a) => a.type === 'JSXAttribute' && a.name.type === 'JSXIdentifier' && a.name.name === attrName);
}

/** 屬性的值：{...} 取出裡面的運算式，字串字面量直接回傳。沒有值（<A foo />）回傳 null。 */
export function jsxAttrExpression(attr) {
  if (!attr || !attr.value) return null;
  return attr.value.type === 'JSXExpressionContainer' ? attr.value.expression : attr.value;
}

/** 開頭標籤是否有 {...props} 展開。有展開時，屬性有沒有寫、寫了什麼都看不出來。 */
export function hasSpread(opening) {
  return opening.attributes.some((a) => a.type === 'JSXSpreadAttribute');
}

/** 物件屬性的名稱（識別字或字串鍵）。展開、方法以外的計算鍵回傳 null。 */
export function propName(prop) {
  if (prop.type !== 'Property' || prop.computed) return null;
  return prop.key.type === 'Identifier' ? prop.key.name : prop.key.value;
}

/** 節點是不是 type="primary" 的 Button。 */
export function isPrimaryButton(node) {
  return node.type === 'JSXElement' && jsxName(node) === 'Button' && jsxStringAttr(node.openingElement, 'type') === 'primary';
}
