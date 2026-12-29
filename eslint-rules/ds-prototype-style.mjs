// 原型頁不自己改樣式（#1709）。使用者 2026-12-29：「確保都還在 ui 框架中，且有正確使用框架的風格檔，禁止自己改樣式」。
// 範圍清單是 eslint.config.mjs 的 prototypeScope。色碼與任意值由 rent/ds-no-raw-values 管、style 屬性由 rent/no-inline-style 管，這裡管其他繞得過去的寫法：
//   1. 官方元件（從 official/ui 匯入）的 className 改了外觀：顏色、字級、字重、圓角、陰影、邊框、內距、高度。外觀只用 variant 與 size，className 只管排版。
//   2. 官方元件的 data-slot 被換掉：風格檔用它認元件，換掉之後元件就離開風格檔。
//   3. 不經 style 屬性的樣式：{...{ style }}、createElement 的 style、el.style.x、setAttribute('style')、<style>、dangerouslySetInnerHTML、匯入 .css。
//   4. 選項 own: true（這個資料夾只用官方元件拼，沒有自己的外觀）：任何字串都不得有底色、圓角、陰影、邊框、透明度，字級、字重與字色只用 DESIGN.md 列的那幾個。
// 選項 allow：逐個列出放行的類別，理由寫在 eslint.config.mjs。沒用到的由 prototype-style.guard.test.ts 擋。
// 違反數必須是 0，沒有筆數基準。

import { jsxName, walk } from './ui-structure-support.mjs';

const OFFICIAL = '@/components/reui/official/ui/';
/** 官方文件自己要求換 data-slot 的兩種寫法（欄位群組裡放核取方塊或單選）。 */
const OFFICIAL_SLOTS = new Set(['checkbox-group', 'radio-group']);
/** 任何地方都是外觀的類別。 */
const LOOK = /^(?:bg|shadow|inset-shadow|drop-shadow|rounded|ring|inset-ring|from|via|to|fill|stroke|blur|backdrop|opacity|outline|accent|caret|mix|brightness|contrast|saturate)-|^(?:shadow|rounded|ring|blur|border|divide-[xy])$|^(?:border|divide)-/;
const TYPE = /^(?:font|leading|tracking)-/;
/** text- 後面接這些是排版，不是字級或字色。 */
const TEXT_LAYOUT = /^text-(?:left|right|center|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip)$/;
/** 官方元件的尺寸由 size 決定。骨架（Skeleton）沒有 size，高度由使用處給。 */
const SIZE = /^(?:p[xytrblse]?|h|size)-/;
/** DESIGN.md 列的字級、字重與字色。 */
const DESIGN_TYPE = new Set(['text-xs', 'text-sm', 'text-base', 'text-2xl', 'text-foreground', 'text-muted-foreground', 'text-destructive', 'font-medium', 'font-semibold', 'tracking-tight']);

/** 拿掉 hover:、sm:、! 與負號，留下類別本身。 */
const bare = (token) => token.replace(/^(?:[a-z0-9@*/_()[\]=.-]+:)+/i, '').replace(/^!|!$/g, '').replace(/^-/, '');
const isLook = (name) => LOOK.test(name) || TYPE.test(name) || (name.startsWith('text-') && !TEXT_LAYOUT.test(name));

/** 節點裡所有字串的類別。 */
function tokensIn(node) {
  const out = [];
  walk(node, (child) => {
    const text = child.type === 'Literal' && typeof child.value === 'string' ? child.value : child.type === 'TemplateElement' ? (child.value.cooked ?? child.value.raw) : null;
    if (text) for (const token of text.split(/\s+/).filter(Boolean)) out.push({ node: child, token });
  });
  return out;
}

const FIX = '改法：外觀只用官方元件的 variant 與 size，值只在風格檔（src/components/reui/theme-official.css）。框架做不到的樣子就用框架的樣子，並在 PR 寫出差在哪裡。';

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: '原型頁不自己改官方元件的外觀，也不用別的方式寫樣式（#1709）' },
    schema: [{ type: 'object', properties: { own: { type: 'boolean' }, allow: { type: 'array', items: { type: 'string' } } }, additionalProperties: false }],
  },
  create(context) {
    const { own = false, allow = [] } = context.options[0] ?? {};
    const allowed = new Set(allow);
    const official = new Set();
    const report = (node, problem) => context.report({ node, message: `原型不改樣式：${problem}。${FIX}` });
    const checkOwn = (node, text) => {
      if (!own) return;
      for (const token of text.split(/\s+/).filter(Boolean)) {
        const name = bare(token);
        if (isLook(name) && !DESIGN_TYPE.has(name) && !allowed.has(token)) report(node, `自己寫的外觀「${token}」`);
      }
    };
    return {
      ImportDeclaration(node) {
        const from = String(node.source.value);
        if (from.startsWith(OFFICIAL)) for (const s of node.specifiers) official.add(s.local.name);
        if (/\.(?:css|scss|sass|less)$/.test(from)) report(node, `匯入樣式檔「${from}」`);
      },
      JSXOpeningElement(node) {
        const name = jsxName(node);
        if (name === 'style') report(node, '<style> 標籤');
        if (!name || !official.has(name)) return;
        for (const attr of node.attributes) {
          if (attr.type !== 'JSXAttribute' || attr.name.type !== 'JSXIdentifier' || !attr.value) continue;
          if (attr.name.name === 'className') {
            for (const { node: at, token } of tokensIn(attr.value)) {
              const cls = bare(token);
              if (!allowed.has(token) && (isLook(cls) || (SIZE.test(cls) && name !== 'Skeleton'))) report(at, `官方元件 ${name} 的外觀被改成「${token}」`);
            }
          }
          if (attr.name.name === 'data-slot' && !tokensIn(attr.value).every(({ token }) => OFFICIAL_SLOTS.has(token))) report(attr, `官方元件 ${name} 的 data-slot 被換掉，風格檔認不得它`);
        }
      },
      JSXAttribute(node) {
        if (node.name.type === 'JSXIdentifier' && node.name.name === 'dangerouslySetInnerHTML') report(node, 'dangerouslySetInnerHTML');
      },
      Property(node) {
        const key = node.key.type === 'Identifier' && !node.computed ? node.key.name : node.key.type === 'Literal' ? node.key.value : null;
        if (key === 'style' && node.parent.type === 'ObjectExpression') report(node, '物件裡的 style');
        if (key === 'dangerouslySetInnerHTML') report(node, 'dangerouslySetInnerHTML');
      },
      MemberExpression(node) {
        const key = node.property.type === 'Identifier' && !node.computed ? node.property.name : node.property.type === 'Literal' ? node.property.value : null;
        if (key === 'style' && !allowed.has('el.style')) report(node, '直接改元素的 style');
      },
      CallExpression(node) {
        const key = node.callee.type === 'MemberExpression' && node.callee.property.type === 'Identifier' ? node.callee.property.name : null;
        const first = node.arguments[0];
        if (key === 'setAttribute' && first?.type === 'Literal' && first.value === 'style') report(node, "setAttribute('style')");
      },
      Literal(node) {
        if (typeof node.value === 'string') checkOwn(node, node.value);
      },
      TemplateElement(node) {
        checkOwn(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
};

export default rule;
