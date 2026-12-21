// ReUI 主題檔（src/components/reui/theme-reui.css）的檢查工具（#1132）。只給測試用，不被頁面匯入。
// 主題檔有兩種規則：只有自訂屬性（--x: 值）的規則是「代號的值」，可以寫原始值；其他規則是「元件的外觀」，只能引用代號。

import { findRawValuesInCss } from './theme-file';

export const REUI_THEME_FILE = 'src/components/reui/theme-reui.css';

export interface CssRule {
  selector: string;
  declarations: Array<{ name: string; value: string }>;
}

/** 讀出 CSS 的頂層規則。檔案沒有巢狀規則與 @ 規則，遇到 @ 規則時略過它的整個區塊。 */
export function parseCssRules(css: string): CssRule[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: CssRule[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (const m of clean.matchAll(re)) {
    const selector = m[1].trim();
    if (selector.startsWith('@')) continue;
    const declarations = m[2]
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const colon = part.indexOf(':');
        return { name: part.slice(0, colon).trim(), value: part.slice(colon + 1).trim() };
      });
    rules.push({ selector, declarations });
  }
  return rules;
}

/** 代號的規則：每一條宣告都是自訂屬性。 */
export const isTokenRule = (rule: CssRule) => rule.declarations.length > 0 && rule.declarations.every((d) => d.name.startsWith('--'));

/** 代號名稱到值：所有代號規則的自訂屬性，後面的蓋過前面的。 */
export function tokenValues(rules: readonly CssRule[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rule of rules.filter(isTokenRule)) for (const d of rule.declarations) out[d.name] = d.value;
  return out;
}

/**
 * 元件規則的違規：宣告的值有原始值（色碼、色彩函式、px、任意值），或 var() 指到沒有定義的代號。
 * extraTokens 是主題檔以外已定義的代號（theme-linear.css 的值、Tailwind 的字級）。
 */
export function findComponentRuleViolations(rules: readonly CssRule[], extraTokens: ReadonlySet<string>): string[] {
  const defined = new Set([...Object.keys(tokenValues(rules)), ...extraTokens]);
  const hits: string[] = [];
  for (const rule of rules.filter((r) => !isTokenRule(r))) {
    for (const d of rule.declarations) {
      for (const raw of findRawValuesInCss(`${d.name}: ${d.value};`)) hits.push(`${rule.selector} { ${d.name} } 有原始值（${raw.split(' ').slice(1).join(' ')}）`);
      for (const ref of d.value.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) {
        if (!defined.has(ref[1])) hits.push(`${rule.selector} { ${d.name} } 用到沒有定義的代號 ${ref[1]}`);
      }
    }
  }
  return hits;
}
