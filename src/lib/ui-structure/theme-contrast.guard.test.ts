import { describe, expect, it } from 'vitest';
import { readRepoFile } from './source-scan';
import { THEME_FILE, parseThemeVars, resolveThemeVar } from './theme-file';

// 主題檔的文字對比（#1132，CI run 50660631082 的 axe color-contrast）：基礎元件用到的「文字色疊在自己的淡底」組合，至少 4.5:1。
// 危險標籤（Badge 的 destructive 變體）是 --destructive 的字疊在 10% 的 --destructive 上，底下是工作區底色或白色。
// 未選的檢視分頁原本是 60% 的主要文字色疊在 --muted 上，只有 4.31:1；主題檔改用 --muted-foreground。

const css = readRepoFile(THEME_FILE);
const vars = parseThemeVars(css);
const hex = (name: string) => resolveThemeVar(vars[name], vars).toLowerCase();

const channel = (h: string, i: number) => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16);
const luminance = (h: string) => {
  const [r, g, b] = [0, 1, 2].map((i) => channel(h, i) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
/** fg 以 alpha 疊在 bg 上的顏色。 */
const over = (fg: string, alpha: number, bg: string) => `#${[0, 1, 2].map((i) => Math.round(channel(fg, i) * alpha + channel(bg, i) * (1 - alpha)).toString(16).padStart(2, '0')).join('')}`;

describe('主題檔的文字對比', () => {
  it('危險標籤：--destructive 在自己 10% 的淡底上至少 4.5:1（工作區底色與白色）', () => {
    for (const surface of ['--background', '--card']) {
      expect(contrast(hex('--destructive'), over(hex('--destructive'), 0.1, hex(surface))), surface).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('未選的檢視分頁改用 --muted-foreground，在 --muted 上至少 4.5:1', () => {
    expect(css).toMatch(/\.cn-tabs-trigger\[data-slot='tabs-trigger'\]\s*\{\s*@apply text-muted-foreground;/);
    expect(contrast(hex('--muted-foreground'), hex('--muted'))).toBeGreaterThanOrEqual(4.5);
  });
});
