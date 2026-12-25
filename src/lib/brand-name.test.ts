import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BRAND_NAME } from './brand-name';
import { listFiles } from './ui-structure/source-scan';

// 產品名稱的單一來源（#1354）：官方外框與後台側欄從同一個中性模組取字，官方區塊不必匯入後台側欄元件。
const read = (file: string) => fs.readFileSync(file, 'utf8');

describe('產品名稱', () => {
  it('官方外框與後台側欄都從 lib/brand-name 匯入，沒有另寫字面值', () => {
    for (const file of ['src/components/reui/blocks/sidebar-07/page-shell.tsx', 'src/components/shell/AdminSidebar.tsx']) {
      const source = read(file);
      expect(source, file).toMatch(/from ["']@\/lib\/brand-name["']/);
      expect(source, file).not.toContain(BRAND_NAME);
    }
  });

  it('官方區塊不匯入後台側欄元件，eslint 也沒有為它開例外', () => {
    expect(read('src/components/reui/blocks/sidebar-07/page-shell.tsx')).not.toContain('components/shell/AdminSidebar');
    expect(read('eslint.config.mjs')).not.toContain('@/components/shell/AdminSidebar');
  });

  it('名稱是「不動產資產管理平台」（#1644，#617 使用者 2026-12-08 定）', () => {
    expect(BRAND_NAME).toBe('不動產資產管理平台');
  });

  // 新名稱與舊名稱都只寫在 brand-name.ts。例外要有原因：個資告知與共有人同意書範本綁版本與雜湊，改字就要升版（#1645 處理）。
  const OLD_NAME = '租房雲端管理平台';
  const NAME_EXCEPTIONS: Record<string, string> = {
    'src/lib/brand-name.ts': '名稱的單一來源',
    'src/lib/consent/notice-constants.ts': 'PLATFORM_OPERATOR_NAME 綁告知版本與雜湊，由 #1645 處理，一個字都不能改',
    'src/lib/ui-copy/terms.json': '文案登記：登記畫面上出現的字與它的來源，不是產生畫面字的程式',
  };
  const isTest = (p: string) => /\.(test|fixture)\.[cm]?[jt]sx?$/.test(p);

  it('src 的程式不再寫死系統名稱，要引用 lib/brand-name 的 BRAND_NAME（測試檔與登記的例外除外）', () => {
    const files = listFiles('src', (p) => /\.(tsx?|mjs|json)$/.test(p) && !isTest(p) && !(p in NAME_EXCEPTIONS));
    expect(files.length, '沒有掃到檔案').toBeGreaterThan(100);
    const hits = files.flatMap((file) =>
      read(file)
        .split('\n')
        .flatMap((line, i) => [OLD_NAME, '不動產資產管理平台'].filter((name) => line.includes(name)).map((name) => `${file}:${i + 1} 寫死了「${name}」，改成引用 src/lib/brand-name.ts 的 BRAND_NAME（頁面標題用 src/lib/nav/labels.ts 的 documentTitle）`)),
    );
    expect(hits).toEqual([]);
  });

  it('登記的例外還用得到，而且舊名稱只留在告知範本的營運者名稱', () => {
    for (const file of Object.keys(NAME_EXCEPTIONS)) expect(fs.existsSync(file), `${file} 不存在，從例外清單移除`).toBe(true);
    expect(read('src/lib/consent/notice-constants.ts')).toContain(`'${OLD_NAME}的營運者'`);
    expect(read('src/lib/brand-name.ts')).not.toContain(OLD_NAME);
  });
});
