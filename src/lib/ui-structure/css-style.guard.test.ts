import { describe, expect, it } from 'vitest';
import { readRepoFile, stripComments, uiStructureCssSources } from './source-scan';

// K29（CSS 模組的部分）：頁面的 *.module.css 沒有 box-shadow 與寫死的色碼（backoffice-ui 的 references/checklist.md）。
// ESLint 不讀 CSS，所以用守門測試掃。tsx 的部分由 rent/ui-no-hardcoded-style 負責。
// 範圍與 ESLint 的排除清單（eslint.config.mjs 的 uiStructureExempt）一致：排除的 .tsx 對應的 .module.css 也排除。

const SHADOW = /box-shadow\s*:/i;
const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])/;

describe('K29 CSS 模組沒有 box-shadow 與寫死的色碼', () => {
  const files = uiStructureCssSources();

  it('掃得到 CSS 模組（自我檢查）', () => {
    expect(files.length).toBeGreaterThan(20);
    expect(files).toContain('src/components/AppShell.module.css');
  });

  it('範圍內的 *.module.css 沒有違反', () => {
    const hits: string[] = [];
    for (const file of files) {
      const css = stripComments(readRepoFile(file));
      css.split('\n').forEach((line, i) => {
        if (SHADOW.test(line)) hits.push(`${file}:${i + 1} box-shadow`);
        if (HEX.test(line)) hits.push(`${file}:${i + 1} #hex`);
      });
    }
    expect(
      hits,
      'K29：CSS 模組有陰影或寫死的色碼。改法：層級只靠邊線與明暗差，顏色引用 legacy-antd-theme.yaml 的 CSS 變數，見 backoffice-ui 的 references/legacy-look.md。',
    ).toEqual([]);
  });

  it('判斷用的正規表示式：抓得到該抓的，放過不該抓的', () => {
    expect(SHADOW.test('box-shadow: 0 1px 2px rgba(0,0,0,.1);')).toBe(true);
    expect(SHADOW.test('--shadow-none: none;')).toBe(false);
    expect(HEX.test('color: #fff;')).toBe(true);
    expect(HEX.test('border: 1px solid #A1B2C3;')).toBe(true);
    expect(HEX.test('color: var(--color-ink);')).toBe(false);
    // 註解裡的 #249 這類編號不算色碼：先去註解再比對。
    expect(HEX.test('/* 見 #249 */')).toBe(true);
    expect(HEX.test(stripComments('/* 見 #249 */\ncolor: var(--color-ink);'))).toBe(false);
  });
});
