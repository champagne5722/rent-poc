import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
import dsPageComposesOnly from './ds-page-composes-only.mjs';

// 規則的外部行為：給一段頁面檔的程式，回報哪些訊息。測試走 ESLint 的 Linter，不碰規則內部。

function lint(code: string) {
  const linter = new Linter();
  return linter.verify(
    code,
    [
      {
        files: ['**/*.jsx'],
        languageOptions: { sourceType: 'module', parserOptions: { ecmaFeatures: { jsx: true } } },
        plugins: { rent: { rules: { 'ds-page-composes-only': dsPageComposesOnly } } },
        rules: { 'rent/ds-page-composes-only': 'error' },
      },
    ],
    { filename: 'page.jsx' },
  );
}

describe('rent/ds-page-composes-only', () => {
  it('只選範本並傳資料時沒有訊息', () => {
    const code = `
      import OverviewTemplate from '@/components/reui/templates/OverviewTemplate';
      import { assetOverviewView } from '@/lib/asset-overview/view';
      export default function Page({ overview }) {
        return <OverviewTemplate {...assetOverviewView(overview)} />;
      }`;
    expect(lint(code)).toEqual([]);
  });

  it('className 與 style 都回報，寫在範本元件上也算', () => {
    const messages = lint(`
      import OverviewTemplate from '@/components/reui/templates/OverviewTemplate';
      const a = <OverviewTemplate className="text-sm font-medium" style={{ color: 'red' }} />;`);
    expect(messages.map((m) => m.message)).toEqual([expect.stringContaining('className'), expect.stringContaining('style')]);
    expect(messages.every((m) => m.severity === 2)).toBe(true);
  });

  it('原生元素回報，元件不回報', () => {
    const messages = lint('const a = <Template><header><h1>資產總覽</h1></header></Template>;');
    expect(messages).toHaveLength(2);
    expect(messages[0].message).toContain('<header>');
    expect(messages[1].message).toContain('<h1>');
  });

  it('匯入 antd、圖示庫、樣式檔與範本以外的設計系統元件都回報', () => {
    const messages = lint(`
      import { Button } from 'antd';
      import { Plus } from 'lucide-react';
      import styles from './page.module.css';
      import { Badge } from '@/components/reui/badge';
      import { Button as B } from '@/components/reui/ui/button';
      import { cn } from '@/lib/utils';
      import Link from 'next/link';`);
    expect(messages.map((m) => m.message.match(/「(.+?)」/)?.[1])).toEqual(['antd', 'lucide-react', './page.module.css', '@/components/reui/badge', '@/components/reui/ui/button']);
  });
});
