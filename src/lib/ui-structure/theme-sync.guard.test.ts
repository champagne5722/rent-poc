import { describe, expect, it } from 'vitest';
import { readRepoFile } from './source-scan';
import { DESIGN_FILE, DESIGN_THEME_COLOR_MAP, THEME_FILE, compareDesignToTheme } from './theme-file';

// G13（#1129、#1128 第四節）：DESIGN.md 與主題檔的值一致。
// ADR-0009 要求 DESIGN.md 是外觀的來源，主題檔是執行時的來源。兩者用這個測試綁成一個事實：
// DESIGN.md 驅動 antd 頁面，主題檔驅動新版頁面，值不同時這裡失敗。

const design = readRepoFile(DESIGN_FILE);
const theme = readRepoFile(THEME_FILE);

describe('G13 DESIGN.md 與主題檔的值一致', () => {
  it('兩份檔案的值相同', () => {
    expect(
      compareDesignToTheme(design, theme),
      `G13：DESIGN.md 與 ${THEME_FILE} 的值不同。改法：兩邊改成同一個值（強調色是 #5e6ad2）。`,
    ).toEqual([]);
  });

  it('對照表涵蓋 DESIGN.md 的每一個色票', () => {
    expect(Object.keys(DESIGN_THEME_COLOR_MAP).sort()).toEqual(Object.keys(parseColors(design)).sort());
  });

  it('強調色是 #5e6ad2', () => {
    expect(parseColors(design).primary.toLowerCase()).toBe('#5e6ad2');
  });

  describe('故意寫錯時失敗', () => {
    it('DESIGN.md 的強調色改掉', () => {
      const broken = design.replace(/primary: "#5e6ad2"/, 'primary: "#1c1917"');
      expect(broken).not.toBe(design);
      const diffs = compareDesignToTheme(broken, theme);
      expect(diffs).toHaveLength(1);
      expect(diffs[0]).toContain('primary');
      expect(diffs[0]).toContain('--brand');
    });

    it('主題檔的強調色改掉', () => {
      const broken = theme.replace('--brand: #5e6ad2;', '--brand: #123456;');
      expect(broken).not.toBe(theme);
      const diffs = compareDesignToTheme(design, broken);
      expect(diffs.some((d) => d.includes('--brand') && d.includes('#123456'))).toBe(true);
    });

    it('十六進位的大小寫不算不同', () => {
      const upper = theme.replace('--brand: #5e6ad2;', '--brand: #5E6AD2;');
      expect(upper).not.toBe(theme);
      expect(compareDesignToTheme(design, upper)).toEqual([]);
    });

    it('主題檔缺一個代號', () => {
      const broken = theme.replace(/^\s*--tertiary-foreground:.*$/m, '');
      expect(broken).not.toBe(theme);
      const diffs = compareDesignToTheme(design, broken);
      expect(diffs.some((d) => d.includes('--tertiary-foreground') && d.includes('沒有定義'))).toBe(true);
    });

    it('DESIGN.md 多一個色票而對照表沒有', () => {
      const broken = design.replace('colors:\n', 'colors:\n  brand-new: "#abcdef"\n');
      expect(broken).not.toBe(design);
      const diffs = compareDesignToTheme(broken, theme);
      expect(diffs.some((d) => d.includes('brand-new') && d.includes('對照表'))).toBe(true);
    });

    it('圓角不同', () => {
      const broken = design.replace(/lg: 8px/, 'lg: 10px');
      expect(broken).not.toBe(design);
      expect(compareDesignToTheme(broken, theme).some((d) => d.includes('rounded.lg'))).toBe(true);
    });
  });
});

function parseColors(content: string): Record<string, string> {
  const block = content.match(/\ncolors:\n((?:  .+\n)+)/)?.[1] ?? '';
  const out: Record<string, string> = {};
  for (const line of block.split('\n')) {
    const m = line.match(/^ {2}([a-z0-9-]+): "(#[0-9a-fA-F]{6})"/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}
