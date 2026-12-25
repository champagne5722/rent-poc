import { describe, expect, it } from 'vitest';
import rule from './ds-page-composes-only.mjs';
import { lintWith } from './ui-structure-lint';

const lint = (code: string, allowImports: string[] = []) => lintWith('ds-page-composes-only', rule, code, { allowImports } as never);

describe('rent/ds-page-composes-only（G5）', () => {
  it('只選版型、傳資料時沒有訊息', () => {
    const code = `
      import { redirect } from 'next/navigation';
      import ListTemplate from '@/components/reui/templates/ListTemplate';
      import { loadDeskQueue } from '@/lib/practice-entities/desk-load';
      import DeskQueue from '@/components/DeskQueue';
      export default function Page() { return <ListTemplate title="審核台" views={[]} />; }
    `;
    expect(lint(code, ['@/components/DeskQueue'])).toEqual([]);
  });

  it('官方外框的側欄資料可以匯入；同一個資料夾的其他檔不行', () => {
    expect(lint(`import { useOfficialSidebar } from '@/components/shell/use-official-sidebar';`)).toEqual([]);
    expect(lint(`import AdminSidebar from '@/components/shell/AdminSidebar';`)).toHaveLength(1);
  });

  describe('故意寫錯時失敗', () => {
    it('className', () => {
      expect(lint(`const a = <ListTemplate className="p-4" />;`)).toHaveLength(1);
    });
    it('style', () => {
      expect(lint(`const a = <ListTemplate style={{ margin: 0 }} />;`)).toHaveLength(1);
    });
    it('原生元素', () => {
      const messages = lint(`const a = <div><h1>標題</h1></div>;`);
      expect(messages).toHaveLength(2);
      expect(messages[0].message).toContain('<div>');
    });
    it('antd、圖示、樣式檔', () => {
      expect(lint(`import { Flex } from 'antd';`)).toHaveLength(1);
      expect(lint(`import { Plus } from 'lucide-react';`)).toHaveLength(1);
      expect(lint(`import './page.css';`)).toHaveLength(1);
    });
    it('基礎元件與沒列入的元件', () => {
      expect(lint(`import { Button } from '@/components/reui/ui/button';`)).toHaveLength(1);
      expect(lint(`import ListPage from '@/components/page/ListPage';`)).toHaveLength(1);
      expect(lint(`import DeskQueue from '@/components/DeskQueue';`)).toHaveLength(1);
    });
  });
});
