// 只給伺服器端用（#1132）：讀後台設計系統的主題檔（src/components/reui/theme-linear.css），取出主題變數的值。
// 設計系統設定頁顯示的值、品牌色的預設值、對比檢查用的底色都從這裡來，不另抄一份。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isHex, type BrandSurfaces, type Hex } from './brand';

/** 主題檔的位置。寫成字面值，正式建置的檔案追蹤才會把它帶進映像（next.config.ts 的 outputFileTracingIncludes 另外明列）。 */
const THEME_PATH = () => join(process.cwd(), 'src/components/reui/theme-linear.css');
const REUI_THEME_PATH = () => join(process.cwd(), 'src/components/reui/theme-reui.css');

export type ThemeVars = Readonly<Record<string, string>>;

/**
 * 取出主題檔第一個區塊（:root:has([data-ds='linear'])）裡的變數。值是 var(--x) 時換成它指到的值。
 * 主題檔的第二個區塊是元件變體，沒有變數。
 */
export function parseThemeVars(css: string, reuiCss?: string): ThemeVars {
  const start = css.indexOf(":root:has([data-ds='linear'])");
  const open = css.indexOf('{', start);
  const close = css.indexOf('\n}', open);
  if (start < 0 || open < 0 || close < 0) throw new Error('主題檔沒有 :root:has([data-ds=\'linear\']) 區塊');
  const block = css.slice(open + 1, close).replace(/\/\*[\s\S]*?\*\//g, '');
  const raw: Record<string, string> = {};
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) raw[m[1]] = m[2].trim();
  // ReUI 預設尺寸：覆寫區塊的值蓋過 linear 的值，顏色不在覆寫區塊，所以不變（#1132）
  if (reuiCss) Object.assign(raw, parseReuiOverrides(reuiCss), parseReuiCompact(reuiCss));
  const resolve = (value: string, depth = 0): string => {
    const ref = /^var\((--[a-z0-9-]+)\)$/.exec(value)?.[1];
    if (!ref || depth > 5) return value;
    if (!(ref in raw)) throw new Error(`主題檔的變數指到沒有定義的 ${ref}`);
    return resolve(raw[ref], depth + 1);
  };
  return Object.fromEntries(Object.entries(raw).map(([name, value]) => [name, resolve(value)]));
}

/** ReUI 預設尺寸的主題檔（theme-reui.css）第一個區塊（:root:has([data-theme='reui'])）裡的變數。 */
export function parseReuiOverrides(css: string): Record<string, string> {
  const start = css.indexOf(":root:has([data-theme='reui'])");
  const open = css.indexOf('{', start);
  const close = css.indexOf('\n}', open);
  if (start < 0 || open < 0 || close < 0) throw new Error('主題檔沒有 :root:has([data-theme=\'reui\']) 區塊');
  const block = css.slice(open + 1, close).replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

/** 緊密密度的值（:root:has([data-theme='reui']) [data-density='compact'] 區塊）：名稱後面加 --compact，例如 --density-row-height--compact。 */
export function parseReuiCompact(css: string): Record<string, string> {
  const start = css.indexOf("[data-density='compact'] {");
  if (start < 0) return {};
  const open = css.indexOf('{', start);
  const close = css.indexOf('\n}', open);
  const block = css.slice(open + 1, close).replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[`${m[1]}--compact`] = m[2].trim();
  return out;
}

const cache: Partial<Record<'linear' | 'reui', ThemeVars>> = {};

/** 主題變數。正式環境讀一次就留著；開發時每次重讀，改主題檔不必重啟。theme 是 reui 時，尺寸換成 ReUI 預設的值。 */
export function loadThemeVars(theme: 'linear' | 'reui' = 'linear'): ThemeVars {
  const hit = cache[theme];
  if (hit && process.env.NODE_ENV === 'production') return hit;
  const vars = parseThemeVars(readFileSync(THEME_PATH(), 'utf8'), theme === 'reui' ? readFileSync(REUI_THEME_PATH(), 'utf8') : undefined);
  cache[theme] = vars;
  return vars;
}

/** 取一個色碼變數。主題檔少了它或值不是 #rrggbb 時丟錯：寧可頁面失敗，也不用猜的值做對比檢查。 */
export function themeColor(vars: ThemeVars, name: string): Hex {
  const value = vars[name]?.toLowerCase();
  if (!isHex(value)) throw new Error(`主題檔的 ${name} 不是 #rrggbb：${String(vars[name])}`);
  return value;
}

/** 品牌色的預設值：主題檔的 --brand。 */
export const defaultBrandOf = (vars: ThemeVars): Hex => themeColor(vars, '--brand');

/** 品牌色會放上去的三層底色與品牌色上的文字色。 */
export const brandSurfacesOf = (vars: ThemeVars): BrandSurfaces => ({
  onBrand: themeColor(vars, '--primary-foreground'),
  window: themeColor(vars, '--sidebar'),
  workspace: themeColor(vars, '--background'),
  raised: themeColor(vars, '--card'),
});
