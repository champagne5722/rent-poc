import { describe, expect, it } from 'vitest';
import { readRepoFile } from './source-scan';
import { REUI_THEME_FILE } from './reui-theme';
import { LEGACY_THEME_DATA_FILE, THEME_FILE } from './theme-file';
import { DESIGN_THEME_FILES, DESIGN_THEME_FILES_REUI } from './design-sync';
import { KNOWN_DESIGN_DIFFS, activeKnownDiffs, designTypographyDiffs, designTypographyProblems, type KnownDiff } from './design-typography';

// legacy-antd-theme.yaml 手寫的字級、行高與頁首高要和主題檔綁住（#1132）。
// 現行主題下已知的差異逐項登記；沒登記的差異、登記的值過期、差異消失了還留著登記，測試都失敗。
// 換成 ReUI 版（DESIGN_THEME_FILES_REUI）時不接受任何已知差異，測試列出每一個要改的欄位與新值。

const design = readRepoFile(LEGACY_THEME_DATA_FILE);
const linear = readRepoFile(THEME_FILE);
const reui = readRepoFile(REUI_THEME_FILE);
const current = DESIGN_THEME_FILES.map((f) => readRepoFile(f));
const known = activeKnownDiffs(DESIGN_THEME_FILES);

describe('legacy-antd-theme.yaml 的字級、行高、頁首高對照主題檔', () => {
  it('現行主題下，差異都已登記，登記的值沒過期', () => {
    expect(designTypographyProblems(design, current, known)).toEqual([]);
  });

  it('對照表涵蓋 5 組字級（字級與行高）與頁首高', () => {
    const fields = designTypographyDiffs(design, [linear, reui]).map((d) => d.field);
    for (const f of ['typography.caption.fontSize', 'components.Layout.headerHeight']) expect(fields).toContain(f);
    // 不管有沒有差異，每個欄位都量得到值
    expect(designTypographyDiffs(design, current, { includeSame: true }).map((d) => d.field).sort()).toEqual(
      [
        'components.Layout.headerHeight',
        ...['record-title', 'page-title', 'section-title', 'body', 'caption'].flatMap((n) => [`typography.${n}.fontSize`, `typography.${n}.lineHeight`]),
      ].sort(),
    );
  });

  it('每一筆登記都寫了理由', () => {
    for (const k of KNOWN_DESIGN_DIFFS) expect(k.reason.length, k.field).toBeGreaterThan(5);
  });

  describe('故意寫錯時失敗', () => {
    it('legacy-antd-theme.yaml 的字級改掉：未登記的差異', () => {
      const broken = design.replace(/(page-title:\n\s+fontSize: )20px/, '$118px');
      expect(broken).not.toBe(design);
      const problems = designTypographyProblems(broken, current, known);
      expect(problems.some((p) => p.includes('typography.page-title.fontSize') && p.includes('未登記'))).toBe(true);
    });

    it('主題檔的頁首高改掉：登記的值過期', () => {
      const broken = linear.replace('--shell-header-height: 44px;', '--shell-header-height: 40px;');
      expect(broken).not.toBe(linear);
      expect(designTypographyProblems(design, [broken], known).some((p) => p.includes('components.Layout.headerHeight') && p.includes('過期'))).toBe(true);
    });

    it('登記的值過期：主題檔改了、登記沒跟著改', () => {
      const broken = linear.replace('--text-base: 15px;', '--text-base: 17px;');
      expect(broken).not.toBe(linear);
      expect(designTypographyProblems(design, [broken], known).some((p) => p.includes('typography.section-title.fontSize') && p.includes('過期'))).toBe(true);
    });

    it('差異已消失卻還留著登記', () => {
      const fixed = design.replace(/(section-title:\n\s+fontSize: )16px/, '$115px');
      expect(fixed).not.toBe(design);
      expect(designTypographyProblems(fixed, current, known).some((p) => p.includes('typography.section-title.fontSize') && p.includes('已消失'))).toBe(true);
    });

    it('多登記一筆根本沒有的差異', () => {
      const extra: KnownDiff[] = [...known, { field: 'typography.page-title.fontSize', design: '20px', theme: '20px', reason: '測試用的假登記' }];
      expect(designTypographyProblems(design, current, extra).some((p) => p.includes('typography.page-title.fontSize') && p.includes('已消失'))).toBe(true);
    });
  });

  describe('換成 ReUI 版時', () => {
    it('不接受任何已知差異', () => {
      expect(activeKnownDiffs(DESIGN_THEME_FILES_REUI)).toEqual([]);
    });

    it('列出每一個要改的欄位與新值', () => {
      const themes = DESIGN_THEME_FILES_REUI.map((f) => readRepoFile(f));
      const problems = designTypographyProblems(design, themes, activeKnownDiffs(DESIGN_THEME_FILES_REUI));
      const text = problems.join('\n');
      // 主控查證：caption 12 變 13、頁首 48 變 56
      expect(text).toMatch(/typography\.caption\.fontSize[^\n]*13px/);
      expect(text).toMatch(/components\.Layout\.headerHeight[^\n]*56px/);
      // 沒有變的欄位不列
      expect(text).not.toContain('typography.page-title.fontSize');
      expect(text).not.toContain('typography.record-title.fontSize');
      expect(problems.every((p) => p.includes('改成'))).toBe(true);
    });
  });
});
