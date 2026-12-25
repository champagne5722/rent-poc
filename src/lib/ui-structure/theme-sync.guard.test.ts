import { describe, expect, it } from 'vitest';
import { readRepoFile } from './source-scan';
import { REUI_THEME_FILE } from './reui-theme';
import { LEGACY_THEME_DATA_FILE, DESIGN_THEME_COLOR_MAP, THEME_FILE } from './theme-file';
import { DESIGN_SYNC_COMMAND, DESIGN_THEME_FILES, PROSE_HEX_ALLOWED, designSyncProblems, withGeneratedDesign } from './design-sync';

// G13（#1129、#1132）：legacy-antd-theme.yaml 的 colors 與 rounded.lg 由主題檔產生，這個檢查確認兩者沒有差異。
// legacy-antd-theme.yaml 驅動還沒刪的 antd 頁，主題檔驅動同一批頁的其他元件。數值唯一正本是主題檔，legacy-antd-theme.yaml 的對應區塊用腳本產生。
// 失敗時：執行 npm run design:sync，再提交 legacy-antd-theme.yaml。

const design = readRepoFile(LEGACY_THEME_DATA_FILE);
const themes = DESIGN_THEME_FILES.map((file) => readRepoFile(file));
const linear = readRepoFile(THEME_FILE);
const reui = readRepoFile(REUI_THEME_FILE);

describe('G13 legacy-antd-theme.yaml 與主題檔的值一致', () => {
  it('legacy-antd-theme.yaml 與產生結果沒有差異', () => {
    expect(designSyncProblems(design, themes), `失敗時執行 ${DESIGN_SYNC_COMMAND}`).toEqual([]);
  });

  it('現行主題是 theme-linear.css（使用者還沒確認 ReUI 版）', () => {
    expect([...DESIGN_THEME_FILES]).toEqual([THEME_FILE]);
  });

  it('產生區塊涵蓋對照表的每一個色票', () => {
    const generated = withGeneratedDesign(design, themes);
    for (const key of Object.keys(DESIGN_THEME_COLOR_MAP)) expect(generated).toContain(`\n  ${key}: "#`);
  });

  it('強調色是 #5e6ad2', () => {
    expect(design).toContain('  primary: "#5e6ad2"');
  });

  it('文字說明裡沒有會過期的色碼：用色票名稱', () => {
    const outside = design.replace(/# design-sync:begin[\s\S]*?# design-sync:end [a-z.-]+\n/g, '');
    const hex = (outside.match(/#[0-9a-fA-F]{6}\b/g) ?? []).map((h) => h.toLowerCase());
    expect([...new Set(hex)].filter((h) => !PROSE_HEX_ALLOWED.includes(h))).toEqual([]);
  });

  describe('故意寫錯時失敗', () => {
    it('legacy-antd-theme.yaml 的強調色改掉', () => {
      const broken = design.replace(/primary: "#5e6ad2"/, 'primary: "#1c1917"');
      expect(broken).not.toBe(design);
      const problems = designSyncProblems(broken, themes);
      expect(problems.some((p) => p.includes('primary') && p.includes('#1c1917'))).toBe(true);
      expect(problems.join('\n')).toContain(DESIGN_SYNC_COMMAND);
    });

    it('主題檔的強調色改掉', () => {
      const broken = linear.replace('--brand: #5e6ad2;', '--brand: #123456;');
      expect(broken).not.toBe(linear);
      expect(designSyncProblems(design, [broken]).some((p) => p.includes('#123456'))).toBe(true);
    });

    it('十六進位的大小寫不算不同', () => {
      const upper = linear.replace('--brand: #5e6ad2;', '--brand: #5E6AD2;');
      expect(upper).not.toBe(linear);
      expect(designSyncProblems(design, [upper])).toEqual([]);
    });

    it('主題檔缺一個代號', () => {
      const broken = linear.replace(/^\s*--tertiary-foreground:.*$/m, '');
      expect(broken).not.toBe(linear);
      const problems = designSyncProblems(design, [broken]);
      expect(problems.some((p) => p.includes('--tertiary-foreground') && p.includes('沒有定義'))).toBe(true);
    });

    it('legacy-antd-theme.yaml 多一個色票而主題檔沒有', () => {
      const broken = design.replace('colors:\n', 'colors:\n  brand-new: "#abcdef"\n');
      expect(broken).not.toBe(design);
      expect(designSyncProblems(broken, themes).some((p) => p.includes('brand-new'))).toBe(true);
    });

    it('圓角不同', () => {
      const broken = design.replace(/lg: 8px/, 'lg: 10px');
      expect(broken).not.toBe(design);
      expect(designSyncProblems(broken, themes).some((p) => p.includes('rounded.lg') || p.includes('lg: 10px'))).toBe(true);
    });

    it('標記被刪掉', () => {
      const broken = design.replace(/# design-sync:begin colors.*\n/, '');
      expect(designSyncProblems(broken, themes).some((p) => p.includes('標記'))).toBe(true);
    });

    it('文字說明寫了一個不在白名單的色碼', () => {
      const outside = `${design}\n- 範例 #abcdef\n`;
      const hex = (outside.replace(/# design-sync:begin[\s\S]*?# design-sync:end [a-z.-]+\n/g, '').match(/#[0-9a-fA-F]{6}\b/g) ?? []);
      expect(hex).toContain('#abcdef');
      expect(designSyncProblems(outside, themes).some((p) => p.includes('#abcdef'))).toBe(true);
    });

    it('現行主題指到 theme-reui.css 時，產生的內容會變（不寫檔）', () => {
      const generated = withGeneratedDesign(design, [linear, reui]);
      expect(generated).not.toBe(design);
      expect(generated).toContain('  lg: 10px');
      expect(generated).toContain('  ink: "#1d1d1f"');
      expect(designSyncProblems(design, [linear, reui]).length).toBeGreaterThan(0);
    });
  });
});
