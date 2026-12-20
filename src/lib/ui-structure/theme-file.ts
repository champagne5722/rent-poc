// 設計系統主題檔（src/components/reui/theme-linear.css）的守門測試共用工具（#1129）。只給測試用，不被頁面匯入。
// G1 的 CSS 部分、G2（代號白名單）、G13（DESIGN.md 與主題檔一致）都從這裡讀主題檔。

import { parse as parseYaml } from 'yaml';

export const THEME_FILE = 'src/components/reui/theme-linear.css';
export const DESIGN_FILE = 'DESIGN.md';

/** 去掉 CSS 的 /* *\/ 註解。 */
function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * 讀主題檔第一個區塊（:root:has([data-ds='linear']) { ... }）裡定義的變數。
 * 回傳 { '--brand': '#5e6ad2' }，值原樣（小寫化與解析 var() 由 resolveThemeVar 做）。
 * 區塊以外（元件變體 .cn-*）不算代號。
 */
export function parseThemeVars(css: string): Record<string, string> {
  const clean = stripCssComments(css);
  const open = clean.indexOf('{');
  if (open < 0) return {};
  const close = clean.indexOf('}', open);
  const block = clean.slice(open + 1, close < 0 ? undefined : close);
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

/** 把值裡的 var(--x) 換成主題檔裡 --x 的值，最多展開 8 層。找不到時原樣留著。 */
export function resolveThemeVar(value: string, vars: Record<string, string>): string {
  let current = value;
  for (let i = 0; i < 8; i += 1) {
    const next = current.replace(/var\(\s*(--[a-zA-Z0-9-]+)\s*\)/g, (whole, name: string) => vars[name] ?? whole);
    if (next === current) break;
    current = next;
  }
  return current;
}

/**
 * DESIGN.md 的 colors 對主題檔的代號。DESIGN.md 驅動 antd，主題檔驅動新版頁面，兩邊的值必須一樣（G13）。
 * semantic-info 對 --brand-hover：antd 的連結色跟著資訊色，強調色在畫布底只有 4.47:1，hover 色有 5.2:1。
 */
export const DESIGN_THEME_COLOR_MAP: Record<string, string> = {
  primary: '--brand',
  'on-primary': '--primary-foreground',
  'primary-hover': '--brand-hover',
  'primary-subtle': '--brand-subtle',
  'primary-border': '--brand-border',
  ink: '--foreground',
  'ink-muted': '--muted-foreground',
  'ink-subtle': '--tertiary-foreground',
  canvas: '--background',
  'surface-1': '--card',
  'surface-2': '--popover',
  hairline: '--border',
  'hairline-strong': '--border-strong',
  'semantic-success': '--success',
  'semantic-success-subtle': '--success-subtle',
  'semantic-success-border': '--success-border',
  'semantic-error': '--destructive',
  'semantic-warning': '--warning',
  'semantic-warning-subtle': '--warning-subtle',
  'semantic-warning-border': '--warning-border',
  'semantic-info': '--brand-hover',
  'semantic-info-subtle': '--brand-subtle',
  'semantic-info-border': '--brand-border',
};

/** DESIGN.md 的 rounded 對主題檔的代號。 */
export const DESIGN_THEME_ROUNDED_MAP: Record<string, string> = {
  lg: '--radius-control',
};

interface DesignValues {
  colors?: Record<string, string>;
  rounded?: Record<string, string>;
}

function readDesign(content: string): DesignValues {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  return match ? (parseYaml(match[1]) as DesignValues) : {};
}

const norm = (value: string) => value.trim().toLowerCase();

/** 比對 DESIGN.md 與主題檔。回傳每一處不同的說明，全部相同時回傳空陣列。 */
export function compareDesignToTheme(designContent: string, themeCss: string): string[] {
  const design = readDesign(designContent);
  const vars = parseThemeVars(themeCss);
  const diffs: string[] = [];

  const check = (label: string, themeVar: string, designValue: string) => {
    if (!(themeVar in vars)) {
      diffs.push(`${label} 對的 ${themeVar} 在主題檔沒有定義`);
      return;
    }
    const themeValue = resolveThemeVar(vars[themeVar], vars);
    if (norm(themeValue) !== norm(designValue)) {
      diffs.push(`${label}（DESIGN.md：${designValue}）與主題檔的 ${themeVar}（${themeValue}）不同`);
    }
  };

  const colors = design.colors ?? {};
  for (const [key, value] of Object.entries(colors)) {
    const themeVar = DESIGN_THEME_COLOR_MAP[key];
    if (!themeVar) {
      diffs.push(`DESIGN.md 的 colors.${key} 不在對照表（src/lib/ui-structure/theme-file.ts 的 DESIGN_THEME_COLOR_MAP）：先在主題檔加代號，再加進對照表`);
      continue;
    }
    check(`colors.${key}`, themeVar, value);
  }
  for (const key of Object.keys(DESIGN_THEME_COLOR_MAP)) {
    if (!(key in colors)) diffs.push(`對照表有 colors.${key}，DESIGN.md 沒有`);
  }

  const rounded = design.rounded ?? {};
  for (const [key, themeVar] of Object.entries(DESIGN_THEME_ROUNDED_MAP)) {
    if (!(key in rounded)) diffs.push(`對照表有 rounded.${key}，DESIGN.md 沒有`);
    else check(`rounded.${key}`, themeVar, rounded[key]);
  }
  return diffs;
}

const HEX_VALUE = /^#[0-9a-fA-F]{3,8}$/;

/**
 * 可以接在 bg-、text-、border- 等字首後面的顏色名稱：
 * 主題檔裡值是顏色的代號（brand、card、muted-foreground），加上 reui.css 的 @theme inline 把它們接成 Tailwind 名稱的別名
 * （例如 --color-success: var(--success, …) 的 success）。透明、currentColor、inherit 不是原始值，也放行。
 * 預設色票已被清掉（--color-*: initial），所以 white、black、red-500 不在名單內。
 */
export function allowedColorNames(themeCss: string, reuiCss: string): Set<string> {
  const vars = parseThemeVars(themeCss);
  const names = new Set<string>(['transparent', 'current', 'inherit']);
  const isColor = (name: string) => name in vars && HEX_VALUE.test(resolveThemeVar(vars[name], vars));
  for (const name of Object.keys(vars)) if (isColor(name)) names.add(name.slice(2));
  const theme = stripCssComments(reuiCss).match(/@theme inline\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
  for (const m of theme.matchAll(/--color-([a-zA-Z0-9-]+)\s*:\s*var\(\s*(--[a-zA-Z0-9-]+)/g)) {
    if (isColor(m[2])) names.add(m[1]);
  }
  return names;
}

const COLOR_PREFIXES = ['bg', 'text', 'border', 'ring', 'fill', 'stroke', 'outline', 'divide', 'decoration', 'caret', 'accent', 'from', 'via', 'to'] as const;

/** 同一個字首下，不是顏色的寫法（字級、對齊、邊框寬度、線型等）。 */
const NON_COLOR: Record<(typeof COLOR_PREFIXES)[number], RegExp> = {
  bg: /^(?:none|auto|cover|contain|center|top|bottom|left|right|fixed|local|scroll|repeat|no-repeat|(?:linear|radial|conic|gradient).*|clip-.+|origin-.+|blend-.+|position-.+|size-.+|repeat-.+)$/,
  text: /^(?:xs|sm|base|lg|[1-9]xl|left|center|right|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip)$/,
  border: /^(?:\d+|[xytblrse](?:-\d+)?|solid|dashed|dotted|double|none|hidden|collapse|separate|spacing-.+)$/,
  ring: /^(?:\d+|inset|offset-.+)$/,
  fill: /^none$/,
  stroke: /^(?:\d+|none)$/,
  outline: /^(?:\d+|none|dashed|dotted|double|hidden|offset-.+)$/,
  divide: /^(?:[xy](?:-\d+)?|reverse|solid|dashed|dotted|double|none)$/,
  decoration: /^(?:solid|double|dotted|dashed|wavy|auto|from-font|\d+)$/,
  caret: /^$/,
  accent: /^auto$/,
  from: /^\d+%?$/,
  via: /^\d+%?$/,
  to: /^\d+%?$/,
};

const STRING_LITERAL = /(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;

/**
 * 找出原始碼的字串裡，用到主題檔沒有定義的代號。回傳依出現順序、去掉重複的清單。
 * - CSS 變數：var(--x) 與 Tailwind 的簡寫 w-(--x)，--x 必須在 vars。
 * - 顏色類別：bg-brand、hover:text-muted-foreground/50，名稱必須在 colorNames。
 * 只看字串字面量的內容，註解要先用 stripComments 去掉。
 */
export function findUnknownTokens(source: string, vars: Set<string>, colorNames: Set<string>): string[] {
  const found: string[] = [];
  const add = (name: string) => {
    if (!found.includes(name)) found.push(name);
  };
  for (const literal of source.matchAll(STRING_LITERAL)) {
    const text = literal[2];
    for (const m of text.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) if (!vars.has(m[1])) add(m[1]);
    for (const m of text.matchAll(/-\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g)) if (!vars.has(m[1])) add(m[1]);
    for (const word of text.split(/[\s'"`{}(),;<>=]+/)) {
      const bare = word.slice(word.lastIndexOf(':') + 1).replace(/^[!-]/, '');
      const m = bare.match(new RegExp(`^(${COLOR_PREFIXES.join('|')})-([a-z][a-z0-9-]*)(?:/\\d+)?$`));
      if (!m) continue;
      const prefix = m[1] as (typeof COLOR_PREFIXES)[number];
      const name = m[2];
      if (NON_COLOR[prefix].test(name)) continue;
      if (!colorNames.has(name)) add(`${prefix}-${name}`);
    }
  }
  return found;
}

const CSS_HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])/g;
const CSS_COLOR_FN = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix)\s*\(/g;
const CSS_PX = /(?<![\w.#-])-?(?:\d+\.\d+|\d*[1-9]\d*|\.\d+)px\b/g;
const CSS_ARBITRARY = /[a-z0-9]-\[(?!var\(--[a-zA-Z0-9-]+\)\])[^\]]*\]/g;

/** 找出 CSS 裡的原始值：色碼、色彩函式、px 數值、Tailwind 任意值。每一處回傳「行號 種類 片段」。 */
export function findRawValuesInCss(css: string): string[] {
  const hits: string[] = [];
  css.split('\n').forEach((line, i) => {
    const kinds: Array<[string, RegExp]> = [
      ['色碼', CSS_HEX],
      ['色彩函式', CSS_COLOR_FN],
      ['px 數值', CSS_PX],
      ['任意值', CSS_ARBITRARY],
    ];
    for (const [kind, re] of kinds) for (const m of line.matchAll(re)) hits.push(`${i + 1} ${kind} ${m[0].trim()}`);
  });
  return hits;
}
