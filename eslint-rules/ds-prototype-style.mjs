// 原型頁不自己改樣式（#1709）。使用者 2026-12-29：「確保都還在 ui 框架中，且有正確使用框架的風格檔，禁止自己改樣式」。
// 範圍清單是 eslint.config.mjs 的 prototypeScope。色碼與任意值由 rent/ds-no-raw-values 管、style 屬性由 rent/no-inline-style 管，這裡管其他繞得過去的寫法：
//   1. 官方元件（official/ui 匯入的）的類別是允許名單（下面的 LAYOUT）：只准排版用的類別，其他一律擋。外觀與高度只用 variant 與 size。
//      算官方元件的還有：asChild 底下接手樣式的子元件、套 xxxVariants() 的原生元素。
//   2. 看不出寫了什麼就擋：動態字串、參數、物件屬性、不認得的函式、展開未知的物件。看得懂的寫法：字串、樣板字串（插值前後有空白）、
//      三元、&&、||、??、cn()／clsx()／twMerge()、同檔的 const 與函式、KNOWN_CLASS_CONSTANTS 登記的匯入常數。
//   3. 官方元件只能直接寫成 JSX 標籤（xxxVariants 這類函式只能直接呼叫），不得換名、當值傳出去或轉手匯出，否則這條規則認不出它。
//   4. 官方元件的 data-slot、data-size、data-variant 被換掉：風格檔用它們認元件與尺寸。子選擇器（[&_button]:、**:）不得帶排版以外的類別。
//   5. 不經 style 屬性的樣式：{...{ style }}、createElement 的 style、el.style.x、setAttribute('style')、<style>、dangerouslySetInnerHTML、匯入 .css。
//      不經 className 的類別：el.className =、el.classList、setAttribute('class')、cloneElement。
//   6. 選項 own: true（這個資料夾只用官方元件拼，沒有自己的外觀）：任何字串都不得有底色、圓角、陰影、邊框、透明度，字級、字重與字色只用 DESIGN.md 列的那幾個。
// 選項 allow：逐個列出放行的類別，理由寫在 eslint.config.mjs。沒用到的由 prototype-style.guard.test.ts 擋。
// 管不到的：原生元素自己的高度與內外距；版型、組合元件與官方範例（designSystemScope）裡面怎麼寫（另有規則）；allow 列出的類別在那個檔不再檢查。
// 違反數必須是 0，沒有筆數基準。

import { walk } from './ui-structure-support.mjs';

const OFFICIAL = /(?:^|\/)reui\/official\/ui\//;
/** 組類別字串的函式：匯入來源對應名稱。引數逐個檢查。 */
const CLASS_FUNCTIONS = { '@/lib/utils': 'cn', clsx: 'clsx', 'tailwind-merge': 'twMerge' };
/** 匯入的類別常數。值要和原檔一致（prototype-style.guard.test.ts 比對）；沒登記的匯入常數一律看不懂、擋下。 */
export const KNOWN_CLASS_CONSTANTS = {
  '@/components/public-confirm/OfficialScreens': { TOUCH_TARGET: 'min-h-11', WRAP: 'min-w-0 break-words' },
};
/** 官方文件自己要求換 data-slot 的兩種寫法（欄位群組裡放核取方塊或單選）。 */
const OFFICIAL_SLOTS = new Set(['checkbox-group', 'radio-group']);
/** 官方元件用它們認元件與尺寸，換掉就離開風格檔。 */
const STYLE_ATTRS = new Set(['data-slot', 'data-size', 'data-variant']);

/**
 * 官方元件上准寫的類別。這些只決定元件放在哪裡、子元素怎麼排、字怎麼換行，不改元件自己長什麼樣。
 * 高度、內距、外距、字級、顏色、邊框、圓角、陰影、透明度、變形都不在名單上；負值、重要標記（!）與任意值（[...]、(...)）對不上任何一條。
 */
const LAYOUT = [
  // 顯示與隱藏：窄螢幕要藏、要換排法。
  /^(?:block|inline-block|inline|flex|inline-flex|grid|inline-grid|contents|hidden|sr-only|not-sr-only)$/,
  // 彈性排版：方向、換行、子項怎麼分配剩下的空間。
  /^(?:flex-(?:row|col)(?:-reverse)?|flex-(?:wrap|wrap-reverse|nowrap|1|auto|initial|none)|grow(?:-0)?|shrink(?:-0)?|basis-auto|order-(?:\d+|first|last|none))$/,
  // 格線。
  /^(?:grid-(?:cols|rows)-(?:\d+|none|subgrid)|(?:col|row)-(?:span-(?:\d+|full)|start-\d+|end-\d+)|grid-flow-(?:row|col|dense|row-dense|col-dense))$/,
  // 對齊。
  /^(?:(?:items|self)-(?:auto|start|end|center|baseline|stretch)|(?:justify|content)-(?:start|end|center|between|around|evenly|stretch|normal|baseline)|justify-(?:items|self)-(?:auto|start|end|center|stretch)|place-(?:content|items|self)-(?:auto|start|end|center|stretch|between|around|evenly|baseline))$/,
  // 容器裡子元素之間的距離。元件自己的內外距不准。
  /^gap(?:-[xy])?-(?:\d+(?:\.5)?|px)$/,
  // 寬度：撐滿、貼內容、比例、讓長字能縮、限制最寬。固定寬度（w-40）與任意寬度不准。
  /^(?:w-(?:full|auto|fit|\d+\/\d+)|min-w-(?:0|full|fit)|max-w-(?:full|none|fit|[23]xs|xs|sm|md|lg|xl|[2-7]xl))$/,
  // 捲動：長對話框與寬表格不超出畫面。高度只准這一個「不超過畫面高」，其他高度由 size 決定。
  /^(?:max-h-svh|overflow(?:-[xy])?-(?:auto|hidden|visible|scroll|clip))$/,
  // 字的對齊與換行。tabular-nums 讓金額逐位對齊（DESIGN.md）。
  /^(?:text-(?:left|right|center|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip)|whitespace-(?:normal|nowrap|pre|pre-line|pre-wrap|break-spaces)|break-(?:words|all|normal|keep)|truncate|line-clamp-(?:none|\d+)|tabular-nums)$/,
];
/** basis 在直向排版裡就是高度，所以給值的 basis 只准寫在裝內容的 ItemContent（清單裡當寬度，讓放不下的動作換行）。 */
const CONTENT_BASIS = /^basis-(?:\d+|\d+\/\d+|full)$/;
/** 骨架（Skeleton）沒有 size，寬高由使用處給；只准整數階與比例。 */
const SKELETON_SIZE = /^(?:h|w|size)-(?:\d+(?:\.5)?|px|full|\d+\/\d+)$/;

/** own 模式（原生元素的外觀）用：任何地方都是外觀的類別。 */
const LOOK = /^(?:bg|shadow|inset-shadow|drop-shadow|rounded|ring|inset-ring|from|via|to|fill|stroke|blur|backdrop|opacity|outline|accent|caret|mix|brightness|contrast|saturate)-|^(?:shadow|rounded|ring|blur|border|divide-[xy])$|^(?:border|divide)-/;
const TYPE = /^(?:font|leading|tracking)-/;
/** text- 後面接這些是排版，不是字級或字色。 */
const TEXT_LAYOUT = /^text-(?:left|right|center|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip)$/;
/** DESIGN.md 列的字級、字重與字色。 */
const DESIGN_TYPE = new Set(['text-xs', 'text-sm', 'text-base', 'text-2xl', 'text-foreground', 'text-muted-foreground', 'text-destructive', 'font-medium', 'font-semibold', 'tracking-tight']);

const split = (text) => text.split(/\s+/).filter(Boolean);

/** 依最外層的冒號切開：['md', '[&_svg]', 'size-4']。最後一段是類別本身。 */
function segments(token) {
  const out = [''];
  let depth = 0;
  for (const char of token) {
    if (char === '[' || char === '(') depth += 1;
    if (char === ']' || char === ')') depth -= 1;
    if (char === ':' && depth === 0) out.push('');
    else out[out.length - 1] += char;
  }
  return out;
}
/** 變體把樣式套到別的元素上（子元素、兄弟元素），不是自己。 */
const reaches = (variant) => variant === '*' || variant === '**' || (variant.startsWith('[') && /[_>+~]/.test(variant));
const isLayout = (name, component) =>
  LAYOUT.some((pattern) => pattern.test(name)) || (component === 'Skeleton' && SKELETON_SIZE.test(name)) || (component === 'ItemContent' && CONTENT_BASIS.test(name));
const bare = (token) => segments(token).at(-1).replace(/^!|!$/g, '').replace(/^-/, '');
const isLook = (name) => LOOK.test(name) || TYPE.test(name) || (name.startsWith('text-') && !TEXT_LAYOUT.test(name));

const WRAPPERS = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion', 'ChainExpression']);
const unwrap = (node) => (node && WRAPPERS.has(node.type) ? unwrap(node.expression) : node);
const keyName = (prop) => (prop.computed ? null : prop.key.type === 'Identifier' ? prop.key.name : String(prop.key.value));
const isFunction = (node) => node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression' || node?.type === 'FunctionDeclaration';

/** 函式所有的回傳值（不含巢狀函式的）。 */
function returnsOf(fn) {
  if (fn.body.type !== 'BlockStatement') return [fn.body];
  const out = [];
  const nested = new Set();
  walk(fn.body, (node) => {
    if (isFunction(node)) walk(node, (child) => nested.add(child));
    if (node.type === 'ReturnStatement' && !nested.has(node) && node.argument) out.push(node.argument);
  });
  return out;
}

const FIX = '改法：官方元件的外觀與高度只用 variant 與 size，className 只寫排版（名單在 eslint-rules/ds-prototype-style.mjs），類別寫成看得出內容的字串；值只在風格檔（src/components/reui/theme-official.css）。框架做不到的樣子就用框架的樣子，並在 PR 寫出差在哪裡。';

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
    /** asChild 底下接手樣式的子元素。走訪時父層一定先到。 */
    const slotted = new WeakSet();
    const report = (node, problem) => context.report({ node, message: `原型不改樣式：${problem}。${FIX}` });

    const variableOf = (at, name) => {
      for (let scope = context.sourceCode.getScope(at); scope; scope = scope.upper) {
        const found = scope.set.get(name);
        if (found) return found;
      }
      return null;
    };
    /** 匯入的綁定：來源與原名。不是匯入時回傳 null。 */
    const importOf = (at, name) => {
      const def = variableOf(at, name)?.defs[0];
      if (def?.type !== 'ImportBinding' || !def.parent.source) return null;
      return { from: String(def.parent.source.value), imported: def.node.imported?.name ?? def.node.imported?.value ?? null };
    };
    const isOfficialName = (at, name) => OFFICIAL.test(importOf(at, name)?.from ?? '');
    /** const x = <init> 的 init；其他宣告回傳 null。 */
    const constInit = (variable) => {
      const def = variable?.defs[0];
      return def?.type === 'Variable' && def.parent.kind === 'const' && def.node.id.type === 'Identifier' ? unwrap(def.node.init) : null;
    };

    /**
     * 這個運算式會給出哪些類別。unknown 是看不出內容的節點；variant 表示套了官方的 xxxVariants()。
     * @returns {{ tokens: { token: string, node: object }[], unknown: object[], variant: boolean }}
     */
    function classesOf(expression) {
      const out = { tokens: [], unknown: [], variant: false };
      const seen = new Set();
      const add = (text, node) => out.tokens.push(...split(text).map((token) => ({ token, node })));
      const visit = (raw, inCall = false) => {
        const node = unwrap(raw);
        if (!node || node.type === 'JSXEmptyExpression') return;
        switch (node.type) {
          case 'JSXExpressionContainer':
            visit(node.expression);
            return;
          case 'Literal':
            if (typeof node.value === 'string') add(node.value, node);
            return;
          case 'TemplateLiteral': {
            const texts = node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw);
            const last = texts.length - 1;
            // 插值前後要有空白，類別才不會被拼出來
            const glued = node.expressions.some((_, i) => !(/\s$/.test(texts[i]) || (i === 0 && texts[i] === '')) || !(/^\s/.test(texts[i + 1]) || (i + 1 === last && texts[i + 1] === '')));
            if (glued) out.unknown.push(node);
            texts.forEach((text, i) => add(text, node.quasis[i]));
            node.expressions.forEach((part) => visit(part));
            return;
          }
          case 'ConditionalExpression':
            visit(node.consequent, inCall);
            visit(node.alternate, inCall);
            return;
          case 'LogicalExpression':
            if (node.operator !== '&&') visit(node.left, inCall);
            visit(node.right, inCall);
            return;
          case 'UnaryExpression':
            if (node.operator === 'void' || node.operator === '!') return;
            break;
          case 'ArrayExpression':
            if (!inCall) break;
            for (const element of node.elements) if (element) visit(element.type === 'SpreadElement' ? element.argument : element, true);
            return;
          case 'ObjectExpression':
            if (!inCall) break;
            for (const prop of node.properties) {
              if (prop.type !== 'Property') out.unknown.push(prop);
              else if (prop.computed) visit(prop.key);
              else add(keyName(prop), prop.key);
            }
            return;
          case 'Identifier': {
            if (node.name === 'undefined') return;
            const from = importOf(node, node.name);
            const known = from && KNOWN_CLASS_CONSTANTS[from.from]?.[from.imported];
            if (typeof known === 'string') {
              add(known, node);
              return;
            }
            const init = constInit(variableOf(node, node.name));
            // 陣列與物件可以事後改內容，看宣告不準
            if (!init || isFunction(init) || init.type === 'ArrayExpression' || init.type === 'ObjectExpression' || seen.has(init)) break;
            seen.add(init);
            visit(init, inCall);
            seen.delete(init);
            return;
          }
          case 'CallExpression': {
            if (node.callee.type !== 'Identifier') break;
            const { name } = node.callee;
            const from = importOf(node.callee, name);
            if (from && CLASS_FUNCTIONS[from.from] === from.imported) {
              for (const arg of node.arguments) visit(arg.type === 'SpreadElement' ? arg.argument : arg, true);
              return;
            }
            if (from && OFFICIAL.test(from.from) && name.endsWith('Variants')) {
              out.variant = true;
              const [arg] = node.arguments;
              if (!arg) return;
              if (arg.type !== 'ObjectExpression') {
                out.unknown.push(arg);
                return;
              }
              for (const prop of arg.properties) {
                if (prop.type !== 'Property' || prop.computed) out.unknown.push(prop);
                else if (keyName(prop) === 'className' || keyName(prop) === 'class') visit(prop.value);
              }
              return;
            }
            const def = variableOf(node.callee, name)?.defs[0];
            const fn = def?.type === 'FunctionName' ? def.node : constInit(variableOf(node.callee, name));
            if (!isFunction(fn) || seen.has(fn)) break;
            seen.add(fn);
            for (const value of returnsOf(fn)) visit(value);
            seen.delete(fn);
            return;
          }
        }
        out.unknown.push(node);
      };
      visit(expression);
      return out;
    }

    function checkClasses({ tokens, unknown }, label, component) {
      for (const { token, node } of tokens) {
        const parts = segments(token);
        if (!allowed.has(token) && (parts.slice(0, -1).some(reaches) || !isLayout(parts.at(-1), component))) report(node, `官方元件 ${label} 只准寫排版類別，「${token}」不在名單`);
      }
      for (const node of unknown) report(node, `看不出官方元件 ${label} 的類別寫了什麼（動態字串）`);
    }

    function checkStyleAttr(node, key, value, label) {
      if (key === 'data-slot') {
        const { tokens, unknown } = classesOf(value);
        if (unknown.length || !tokens.length || !tokens.every(({ token }) => OFFICIAL_SLOTS.has(token))) report(node, `官方元件 ${label} 的 data-slot 被換掉，風格檔認不得它`);
      } else report(node, `官方元件 ${label} 的 ${key} 被換掉，尺寸與外觀只用 size 與 variant`);
    }

    /** 展開到官方元件上的物件：看得到內容才放行，內容照同一套檢查。 */
    function checkSpread(raw, label, component, seen = new Set()) {
      const node = unwrap(raw);
      const again = (next) => checkSpread(next, label, component, seen);
      if (node.type === 'Literal' || (node.type === 'Identifier' && node.name === 'undefined')) return;
      if (node.type === 'ConditionalExpression') {
        again(node.consequent);
        again(node.alternate);
        return;
      }
      if (node.type === 'LogicalExpression') {
        if (node.operator !== '&&') again(node.left);
        again(node.right);
        return;
      }
      if (node.type === 'ObjectExpression') {
        for (const prop of node.properties) {
          if (prop.type === 'SpreadElement') {
            again(prop.argument);
            continue;
          }
          if (prop.computed) {
            report(prop, `看不出展開到官方元件 ${label} 的屬性名稱`);
            continue;
          }
          const key = keyName(prop);
          if (key === 'className') checkClasses(classesOf(prop.value), label, component);
          else if (STYLE_ATTRS.has(key)) checkStyleAttr(prop, key, prop.value, label);
          else if (key === 'asChild' || /classNames?$/i.test(key)) report(prop, `官方元件 ${label} 的 ${key} 要直接寫在標籤上，展開裡看不到它的效果`);
        }
        return;
      }
      if (node.type === 'Identifier') {
        const variable = variableOf(node, node.name);
        const init = constInit(variable);
        // 只拿來展開的常數物件，內容才不會事後被改
        const onlySpread = variable?.references.every((ref) => ref.init || ref.identifier.parent?.type === 'JSXSpreadAttribute' || ref.identifier.parent?.type === 'SpreadElement');
        if (init?.type === 'ObjectExpression' && onlySpread && !seen.has(init)) {
          seen.add(init);
          again(init);
          seen.delete(init);
          return;
        }
      }
      report(node, `看不出展開到官方元件 ${label} 的內容`);
    }

    /** asChild 的子元件會接手官方元件的樣式，一起檢查。 */
    function markSlotted(element) {
      const visit = (raw) => {
        const node = unwrap(raw);
        if (!node) return;
        switch (node.type) {
          case 'JSXElement':
            slotted.add(node);
            return;
          case 'JSXText':
          case 'JSXEmptyExpression':
          case 'Literal':
            return;
          case 'JSXFragment':
            node.children.forEach(visit);
            return;
          case 'JSXExpressionContainer':
            visit(node.expression);
            return;
          case 'ConditionalExpression':
            visit(node.consequent);
            visit(node.alternate);
            return;
          case 'LogicalExpression':
            if (node.operator !== '&&') visit(node.left);
            visit(node.right);
            return;
          default:
            report(node, '看不出 asChild 的子元件寫了什麼類別');
        }
      };
      element.children.forEach(visit);
    }

    function checkElement(node) {
      let root = node.name;
      while (root.type === 'JSXMemberExpression') root = root.object;
      const tag = node.name.type === 'JSXIdentifier' ? node.name.name : null;
      if (tag === 'style') report(node, '<style> 標籤');
      const host = tag !== null && /^[a-z]/.test(tag);
      const source = host ? null : importOf(node, root.name);
      const official = OFFICIAL.test(source?.from ?? '');
      const passed = slotted.has(node.parent);
      const label = context.sourceCode.getText(node.name);
      const attrs = node.attributes.filter((attr) => attr.type === 'JSXAttribute' && attr.name.type === 'JSXIdentifier');
      const className = attrs.find((attr) => attr.name.name === 'className');
      const classes = className ? classesOf(className.value) : null;
      if (passed && !official && !host && source?.from !== 'next/link') report(node, `看不出 asChild 的子元件 ${label} 寫了什麼類別`);
      if (!official && !passed && !classes?.variant) return;

      const component = official ? source.imported : undefined;
      if (classes) checkClasses(classes, label, component);
      for (const attr of node.attributes) {
        if (attr.type === 'JSXSpreadAttribute') checkSpread(attr.argument, label, component);
      }
      for (const attr of attrs) {
        const key = attr.name.name;
        if (key !== 'className' && /classNames?$/i.test(key)) report(attr, `官方元件 ${label} 的 ${key} 改到元件裡面的樣式`);
        if (STYLE_ATTRS.has(key)) checkStyleAttr(attr, key, attr.value, label);
        if (key === 'asChild') {
          markSlotted(node.parent);
          if (attrs.some((other) => other.name.name === 'children')) report(attr, '看不出 asChild 的子元件寫了什麼類別（用 children 屬性傳）');
        }
      }
    }

    /** 官方匯入的綁定只能寫成 JSX 標籤，小寫的函式只能直接呼叫。 */
    function checkReference(node) {
      const { parent } = node;
      if (parent.type.startsWith('Import') || (parent.type.startsWith('TS') && !WRAPPERS.has(parent.type) && parent.type !== 'TSExportAssignment')) return;
      if (parent.type === 'MemberExpression' && parent.property === node && !parent.computed) return;
      if (parent.type === 'Property' && parent.key === node && !parent.shorthand && !parent.computed) return;
      if (parent.type === 'ExportSpecifier' && (parent.parent.source || parent.local !== node)) return;
      if (!isOfficialName(node, node.name)) return;
      if (parent.type === 'CallExpression' && parent.callee === node && /^[a-z]/.test(node.name)) return;
      report(node, `官方元件 ${node.name} 要直接寫成標籤或直接呼叫，換名或當值傳出去後檢查認不出它`);
    }

    const checkText = (node, text) => {
      for (const token of split(text)) {
        if (allowed.has(token)) continue;
        const parts = segments(token);
        if (parts.at(-1) && parts.slice(0, -1).some(reaches) && !isLayout(parts.at(-1))) report(node, `用子選擇器蓋別的元件的外觀「${token}」`);
        else if (own && isLook(bare(token)) && !DESIGN_TYPE.has(bare(token))) report(node, `自己寫的外觀「${token}」`);
      }
    };
    const checkReExport = (node) => {
      if (node.source && OFFICIAL.test(String(node.source.value))) report(node, '轉手匯出官方元件，別的檔匯入後檢查認不出它');
    };
    return {
      ImportDeclaration(node) {
        if (/\.(?:css|scss|sass|less)$/.test(String(node.source.value))) report(node, `匯入樣式檔「${node.source.value}」`);
      },
      ImportExpression(node) {
        if (node.source.type === 'Literal' && OFFICIAL.test(String(node.source.value))) report(node, '動態匯入官方元件，檢查認不出它');
      },
      ExportAllDeclaration: checkReExport,
      ExportNamedDeclaration: checkReExport,
      JSXOpeningElement: checkElement,
      Identifier: checkReference,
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
        if (key === 'classList' || (key === 'className' && node.parent.type === 'AssignmentExpression' && node.parent.left === node)) report(node, `直接改元素的 ${key}`);
      },
      CallExpression(node) {
        const key = node.callee.type === 'MemberExpression' && node.callee.property.type === 'Identifier' ? node.callee.property.name : null;
        const first = node.arguments[0];
        if (key === 'setAttribute' && first?.type === 'Literal' && (first.value === 'style' || first.value === 'class')) report(node, `setAttribute('${first.value}')`);
        if (key === 'cloneElement' || (node.callee.type === 'Identifier' && node.callee.name === 'cloneElement')) report(node, 'cloneElement 可以蓋掉元件的類別，檢查看不到');
        // xxxVariants() 寫在 className 以外的地方時，夾帶的 className 一樣檢查
        if (node.callee.type === 'Identifier' && node.callee.name.endsWith('Variants') && isOfficialName(node.callee, node.callee.name)) checkClasses(classesOf(node), node.callee.name);
      },
      Literal(node) {
        if (typeof node.value === 'string') checkText(node, node.value);
      },
      TemplateElement(node) {
        checkText(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
};

export default rule;
