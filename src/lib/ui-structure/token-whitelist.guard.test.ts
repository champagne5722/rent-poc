import { describe, expect, it } from 'vitest';
import { designSystemSources, readRepoFile, stripComments } from './source-scan';
import { THEME_FILE, allowedColorNames, findUnknownTokens, parseThemeVars } from './theme-file';

// G2（#1129、#1128 第四節）：語意代號的白名單。主題檔定義的代號就是白名單，
// 版型與組合元件用到白名單外的代號時失敗。檢查兩種寫法：
// 1. CSS 變數：var(--x)、Tailwind 的簡寫 bg-(--x)。
// 2. Tailwind 的顏色類別：bg-brand、text-muted-foreground、border-border。名稱必須對到主題檔的代號。

const theme = readRepoFile(THEME_FILE);
const reuiCss = readRepoFile('src/components/reui/reui.css');
const vars = new Set(Object.keys(parseThemeVars(theme)));
const colors = allowedColorNames(theme, reuiCss);
// 官方範例原始碼（src/components/reui/blocks/，#1222）用到、不在主題檔的變數：Radix 在執行時寫上的選單寬。
// 只給這個目錄用，其他目錄照舊失敗。
const OFFICIAL_BLOCKS = 'src/components/reui/blocks/';
const officialVars = new Set([...vars, '--radix-dropdown-menu-trigger-width']);
const varsFor = (file: string) => (file.startsWith(OFFICIAL_BLOCKS) ? officialVars : vars);

describe('G2 語意代號白名單', () => {
  it('主題檔定義了強調色與三層底色（自我檢查）', () => {
    for (const name of ['--brand', '--brand-hover', '--brand-subtle', '--background', '--card', '--sidebar', '--primary', '--border']) {
      expect(vars.has(name), name).toBe(true);
    }
  });

  it('範圍內的版型與組合元件只用主題檔定義的代號', () => {
    const hits: string[] = [];
    for (const file of designSystemSources()) {
      const source = stripComments(readRepoFile(file));
      for (const name of findUnknownTokens(source, varsFor(file), colors)) hits.push(`${file} ${name}`);
    }
    expect(hits, 'G2：用到主題檔沒有定義的代號。改法：改用主題檔已有的代號，或先把代號加進主題檔並在 ADR 登記。').toEqual([]);
  });

  it('官方範例的變數只在 blocks 放行', () => {
    expect(findUnknownTokens(`<div className="w-(--radix-dropdown-menu-trigger-width)" />`, varsFor(`${OFFICIAL_BLOCKS}a.tsx`), colors)).toEqual([]);
    expect(findUnknownTokens(`<div className="w-(--radix-dropdown-menu-trigger-width)" />`, varsFor('src/components/reui/templates/a.tsx'), colors)).toEqual(['--radix-dropdown-menu-trigger-width']);
    expect(findUnknownTokens(`<div className="h-(--nope)" />`, varsFor(`${OFFICIAL_BLOCKS}a.tsx`), colors)).toEqual(['--nope']);
  });

  describe('判斷：抓得到該抓的，放過不該抓的', () => {
    const find = (source: string) => findUnknownTokens(source, vars, colors);

    it('主題檔有的代號通過', () => {
      expect(find(`<div className="bg-card text-foreground border-border w-(--aside-width) hover:bg-muted/50" />`)).toEqual([]);
      expect(find(`const a = 'var(--brand)'; const b = 'bg-(--brand-hover)';`)).toEqual([]);
      expect(find(`<p className="text-tertiary-foreground text-sm font-medium" />`)).toEqual([]);
    });

    it('沒有定義的 CSS 變數失敗', () => {
      expect(find(`const a = 'var(--brnad)';`)).toEqual(['--brnad']);
      expect(find(`<div className="bg-(--not-a-token)" />`)).toEqual(['--not-a-token']);
      expect(find(`<div className="w-(--aside-widht)" />`)).toEqual(['--aside-widht']);
    });

    it('有備用值的 var() 也檢查第一個代號', () => {
      expect(find(`const a = 'var(--nope, red)';`)).toEqual(['--nope']);
    });

    it('沒有定義的顏色類別失敗', () => {
      expect(find(`<div className="bg-brnad" />`)).toEqual(['bg-brnad']);
      expect(find(`<div className="hover:text-nope border-red-500" />`)).toEqual(['text-nope', 'border-red-500']);
    });

    it('預設色票已被清掉：bg-white、bg-black 也失敗，bg-transparent 通過', () => {
      expect(find(`<div className="bg-white" />`)).toEqual(['bg-white']);
      expect(find(`<div className="bg-black" />`)).toEqual(['bg-black']);
      expect(find(`<div className="bg-transparent text-current border-transparent" />`)).toEqual([]);
    });

    it('同一個字首的非顏色類別放過', () => {
      expect(
        find(`<div className="text-xs text-2xl text-left text-balance border-b border-t-2 border-dashed bg-none bg-cover ring-1 ring-inset outline-none" />`),
      ).toEqual([]);
    });

    it('主題檔沒有定義的字級（text-lg、text-3xl）也失敗', () => {
      expect(find(`<p className="text-lg text-3xl text-xl" />`)).toEqual(['text-lg', 'text-3xl']);
    });

    it('字串裡的一般文字放過', () => {
      expect(find(`const a = '第 1 項的 text 與 bg'; const b = 'border';`)).toEqual([]);
    });
  });
});
