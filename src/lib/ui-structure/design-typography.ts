// legacy-antd-theme.yaml 手寫的字級、行高與頁首高對照主題檔（#1132）。只給測試用，不被頁面匯入。
// colors 與 rounded.lg 由 design-sync.ts 產生；typography 與 Layout.headerHeight 仍是手寫，因為 legacy-antd-theme.yaml 的字級
// 是 antd 頁面的值，使用者確認 ReUI 版之前不得改。所以這裡不產生，只做「綁住」：
// - 對照表：legacy-antd-theme.yaml 的欄位對主題檔的代號。
// - 現行主題下的已知差異逐項登記（KNOWN_DESIGN_DIFFS）。沒登記的差異、登記的值過期、差異消失了還留著登記，都算問題。
// - 換成 ReUI 版時（activeKnownDiffs 回傳空陣列）不接受任何差異，問題訊息列出每一個要改的欄位與新值。

import { REUI_THEME_FILE } from './reui-theme';
import { mergeThemeVars } from './design-sync';
import { resolveThemeVar } from './theme-file';

type Entry = { name: string; size: string; line: string };

/** typography 各級對主題檔的字級與行高代號。body 對 --ui-font-size（元件預設字級）。 */
export const DESIGN_TYPOGRAPHY_MAP: readonly Entry[] = [
  { name: 'record-title', size: '--text-2xl', line: '--text-2xl--line-height' },
  { name: 'page-title', size: '--text-xl', line: '--text-xl--line-height' },
  { name: 'section-title', size: '--text-base', line: '--text-base--line-height' },
  { name: 'body', size: '--ui-font-size', line: '--ui-line-height' },
  { name: 'caption', size: '--text-xs', line: '--text-xs--line-height' },
];

/** components.Layout.headerHeight 對主題檔的代號。 */
export const DESIGN_HEADER_HEIGHT_VAR = '--shell-header-height';

export type Diff = { field: string; design: string; theme: string };
export type KnownDiff = Diff & { reason: string };

/**
 * 現行主題（theme-linear.css）下 legacy-antd-theme.yaml 與主題檔不同的欄位。legacy-antd-theme.yaml 驅動 antd 頁面，值維持現狀；
 * 行高比的比較用「行高 px 除以字級 px」四捨五入到小數兩位。使用者確認 ReUI 版後，這張表必須清空（見 activeKnownDiffs）。
 */
export const KNOWN_DESIGN_DIFFS: readonly KnownDiff[] = [
  { field: 'typography.record-title.lineHeight', design: '1.35', theme: '1.33', reason: 'legacy-antd-theme.yaml 手寫 1.35；主題檔 24px 字級配 32px 行高，比值 1.33' },
  { field: 'typography.section-title.fontSize', design: '16px', theme: '15px', reason: 'antd 卡片標題用 16px；新版頁面的區塊標題是 --text-base 15px' },
  { field: 'typography.section-title.lineHeight', design: '1.5', theme: '1.6', reason: '字級不同（16px 對 15px），主題檔 15px 配 24px 行高，比值 1.6' },
  { field: 'typography.body.fontSize', design: '14px', theme: '13px', reason: 'antd 內文 14px；新版頁面的預設字級是 --ui-font-size 13px' },
  { field: 'typography.body.lineHeight', design: '1.5', theme: '1.54', reason: '主題檔 13px 配 20px 行高，比值 1.54' },
  { field: 'typography.caption.lineHeight', design: '1.5', theme: '1.33', reason: '主題檔 12px 配 16px 行高，比值 1.33' },
  { field: 'components.Layout.headerHeight', design: '48px', theme: '44px', reason: 'antd 頂部列 48px；新版頁面頁首 --shell-header-height 44px' },
];

/** 現行主題清單有 ReUI 主題檔時不接受任何已知差異：切換時每一個差異都要改 legacy-antd-theme.yaml。 */
export function activeKnownDiffs(themeFiles: readonly string[]): readonly KnownDiff[] {
  return themeFiles.includes(REUI_THEME_FILE) ? [] : KNOWN_DESIGN_DIFFS;
}

const num = (value: string): number => parseFloat(value);
const ratio = (line: string, size: string): string => String(Math.round((num(line) / num(size)) * 100) / 100);
const unitless = (value: string): string => String(Math.round(num(value) * 100) / 100);

function frontMatter(design: string): string {
  const m = design.match(/^---\n([\s\S]*?)\n---/);
  if (!m) throw new Error('legacy-antd-theme.yaml 沒有 front matter');
  return m[1];
}

/** 取 front matter 裡某個縮排區塊的欄位值。block 例如 'typography' 底下的 'page-title'。 */
function field(fm: string, path: string[]): string {
  let scope = fm;
  for (const key of path.slice(0, -1)) {
    const m = scope.match(new RegExp(`^( *)${key.replace(/\./g, '\\.')}:[^\\n]*\\n((?:\\1 +[^\\n]*\\n|\\s*\\n)*)`, 'm'));
    if (!m) throw new Error(`legacy-antd-theme.yaml 找不到 ${path.join('.')}（缺 ${key}）`);
    scope = m[2];
  }
  const last = path[path.length - 1];
  const m = scope.match(new RegExp(`^ *${last}:\\s*([^\\n#]+)`, 'm'));
  if (!m) throw new Error(`legacy-antd-theme.yaml 找不到 ${path.join('.')}`);
  return m[1].trim().replace(/^"|"$/g, '');
}

function themeValue(label: string, themeVar: string, vars: Record<string, string>): string {
  if (!(themeVar in vars)) throw new Error(`${label} 對的 ${themeVar} 在主題檔沒有定義`);
  return resolveThemeVar(vars[themeVar], vars).trim().toLowerCase();
}

/** 對照表每個欄位的 legacy-antd-theme.yaml 值與主題檔值。includeSame 為真時，值相同的也列出。 */
export function designTypographyDiffs(design: string, themeCssList: readonly string[], options: { includeSame?: boolean } = {}): Diff[] {
  const fm = frontMatter(design);
  const vars = mergeThemeVars(themeCssList);
  const all: Diff[] = [];
  for (const e of DESIGN_TYPOGRAPHY_MAP) {
    const size = themeValue(`typography.${e.name}.fontSize`, e.size, vars);
    const line = themeValue(`typography.${e.name}.lineHeight`, e.line, vars);
    all.push({ field: `typography.${e.name}.fontSize`, design: field(fm, ['typography', e.name, 'fontSize']), theme: size });
    all.push({ field: `typography.${e.name}.lineHeight`, design: unitless(field(fm, ['typography', e.name, 'lineHeight'])), theme: ratio(line, size) });
  }
  all.push({ field: 'components.Layout.headerHeight', design: field(fm, ['components', 'Layout', 'headerHeight']), theme: themeValue('Layout.headerHeight', DESIGN_HEADER_HEIGHT_VAR, vars) });
  return options.includeSame ? all : all.filter((d) => d.design !== d.theme);
}

/**
 * 問題清單，空陣列代表沒問題。
 * - 有差異而且沒登記：未登記的差異。
 * - 登記了，但值（legacy-antd-theme.yaml 或主題檔）與現在不同：登記的值過期。
 * - 登記了，但已經沒有差異：差異已消失，刪掉登記。
 * known 是空陣列（換成 ReUI 版）時，每個差異都寫成「要改」的指示：把 legacy-antd-theme.yaml 的欄位改成主題檔的值。
 */
export function designTypographyProblems(design: string, themeCssList: readonly string[], known: readonly KnownDiff[]): string[] {
  const diffs = designTypographyDiffs(design, themeCssList);
  const out: string[] = [];
  if (known.length === 0) {
    for (const d of diffs) out.push(`${d.field}：legacy-antd-theme.yaml 是 ${d.design}，主題檔是 ${d.theme}。把 legacy-antd-theme.yaml 的 ${d.field} 改成 ${d.theme}`);
    return out;
  }
  const byField = new Map(known.map((k) => [k.field, k]));
  for (const d of diffs) {
    const k = byField.get(d.field);
    if (!k) out.push(`${d.field}：未登記的差異（legacy-antd-theme.yaml 是 ${d.design}，主題檔是 ${d.theme}）。改成一致，或在 KNOWN_DESIGN_DIFFS 登記並寫理由`);
    else if (k.design !== d.design || k.theme !== d.theme) out.push(`${d.field}：登記的值過期（登記 ${k.design} 對 ${k.theme}，現在是 ${d.design} 對 ${d.theme}）。更新 KNOWN_DESIGN_DIFFS`);
  }
  const live = new Set(diffs.map((d) => d.field));
  for (const k of known) if (!live.has(k.field)) out.push(`${k.field}：差異已消失，刪掉 KNOWN_DESIGN_DIFFS 的這一筆`);
  return out;
}
