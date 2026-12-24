import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BRAND_NAME } from './brand-name';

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
});
