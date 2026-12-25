// legacy-antd-theme.yaml 的數值由主題檔產生（#1132，ADR-0009）。數值唯一正本是主題檔，legacy-antd-theme.yaml 的 colors 與 rounded.lg 兩個區塊用
// 標記圈起來，由 scripts/docs/sync-design-md.mjs（npm run design:sync）重新產生。G13 的測試確認 legacy-antd-theme.yaml 與產生結果沒有差異。
// 只給測試與腳本用，不被頁面匯入。

import { REUI_THEME_FILE } from './reui-theme';
import { DESIGN_THEME_COLOR_MAP, DESIGN_THEME_ROUNDED_MAP, THEME_FILE, parseThemeVars, resolveThemeVar } from './theme-file';

/**
 * 現行主題：legacy-antd-theme.yaml 的數值取自這一份清單的檔案，後面的檔案疊在前面的檔案之上。
 * 現在是 linear 一份。使用者確認 ReUI 版之後，改成 [THEME_FILE, REUI_THEME_FILE]，再執行 npm run design:sync（步驟在 docs/agents/ui.md）。
 */
export const DESIGN_THEME_FILES: readonly string[] = [THEME_FILE];
// 切換到 ReUI 時用的清單，測試與說明引用。
export const DESIGN_THEME_FILES_REUI: readonly string[] = [THEME_FILE, REUI_THEME_FILE];

export const DESIGN_SYNC_COMMAND = 'npm run design:sync';

/** 文字說明裡允許的色碼：不是色票的值（對比計算的比較底色、antd 預設的 placeholder 色）。 */
export const PROSE_HEX_ALLOWED: readonly string[] = ['#f5f5f5', '#bfbfbf'];

const BLOCK_NAMES = ['colors', 'rounded.lg'] as const;
type BlockName = (typeof BLOCK_NAMES)[number];

const norm = (value: string) => value.trim().toLowerCase();

/** 疊加主題檔：後面的檔案的代號蓋過前面的。 */
export function mergeThemeVars(themeCssList: readonly string[]): Record<string, string> {
  return Object.assign({}, ...themeCssList.map((css) => parseThemeVars(css)));
}

function lookup(label: string, themeVar: string, vars: Record<string, string>): string {
  if (!(themeVar in vars)) throw new Error(`${label} 對的 ${themeVar} 在主題檔沒有定義`);
  return norm(resolveThemeVar(vars[themeVar], vars));
}

/** 產生每個區塊的內容（不含標記行）。 */
export function generateBlocks(themeCssList: readonly string[]): Record<BlockName, string> {
  const vars = mergeThemeVars(themeCssList);
  const colors = Object.entries(DESIGN_THEME_COLOR_MAP)
    .map(([key, themeVar]) => `  ${key}: "${lookup(`colors.${key}`, themeVar, vars)}"\n`)
    .join('');
  const lg = `  lg: ${lookup('rounded.lg', DESIGN_THEME_ROUNDED_MAP.lg, vars)}\n`;
  return { colors: `colors:\n${colors}`, 'rounded.lg': lg };
}

const markerRe = (name: string) =>
  new RegExp(`(^[ \\t]*# design-sync:begin ${name.replace('.', '\\.')}[^\\n]*\\n)([\\s\\S]*?)(^[ \\t]*# design-sync:end ${name.replace('.', '\\.')}\\n)`, 'm');

/** 把 legacy-antd-theme.yaml 的標記區塊換成由主題檔產生的內容。標記不存在時拋出例外。 */
export function withGeneratedDesign(content: string, themeCssList: readonly string[]): string {
  const blocks = generateBlocks(themeCssList);
  let out = content;
  for (const name of BLOCK_NAMES) {
    const re = markerRe(name);
    if (!re.test(out)) throw new Error(`legacy-antd-theme.yaml 缺少 ${name} 的產生標記（# design-sync:begin ${name} 與 # design-sync:end ${name}）`);
    out = out.replace(re, (_m, begin: string, _body: string, end: string) => `${begin}${blocks[name]}${end}`);
  }
  return out;
}

/** 回傳 legacy-antd-theme.yaml 與產生結果的每一處不同，全部相同時回傳空陣列。 */
export function designSyncProblems(content: string, themeCssList: readonly string[]): string[] {
  let expected: string;
  try {
    expected = withGeneratedDesign(content, themeCssList);
  } catch (error) {
    return [`${(error as Error).message}。補上標記或主題檔的代號後，執行 ${DESIGN_SYNC_COMMAND}`];
  }
  const problems: string[] = [];
  if (expected !== content) {
    const actual = content.split('\n');
    const want = expected.split('\n');
    const wantSet = new Set(want);
    const actualSet = new Set(actual);
    for (const line of actual) if (!wantSet.has(line) && isGeneratedLine(content, line)) problems.push(`legacy-antd-theme.yaml 多出或不同的一行：${line.trim()}`);
    for (const line of want) if (!actualSet.has(line)) problems.push(`主題檔產生的這一行 legacy-antd-theme.yaml 沒有：${line.trim()}`);
    problems.push(`legacy-antd-theme.yaml 與主題檔不一致。執行 ${DESIGN_SYNC_COMMAND} 重新產生，再提交 legacy-antd-theme.yaml；不要手改標記之間的值，值的正本是主題檔`);
  }
  const outside = stripGenerated(content);
  const hex = new Set((outside.match(/#[0-9a-fA-F]{6}\b/g) ?? []).map((h) => h.toLowerCase()));
  for (const h of hex) if (!PROSE_HEX_ALLOWED.includes(h)) problems.push(`legacy-antd-theme.yaml 的文字說明寫了色碼 ${h}：改寫成色票名稱（例如 primary），色碼只放在產生區塊`);
  return problems;
}

function stripGenerated(content: string): string {
  let out = content;
  for (const name of BLOCK_NAMES) out = out.replace(markerRe(name), '');
  return out;
}

function isGeneratedLine(content: string, line: string): boolean {
  let inside = false;
  for (const l of content.split('\n')) {
    if (l.includes('# design-sync:begin')) inside = true;
    else if (l.includes('# design-sync:end')) inside = false;
    else if (inside && l === line) return true;
  }
  return false;
}
