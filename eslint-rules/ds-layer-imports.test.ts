import { describe, expect, it } from 'vitest';
import rule from './ds-layer-imports.mjs';
import { lintWith } from './ui-structure-lint';

const PATTERN_ALLOW = ['react', 'next/link', 'lucide-react', '@/lib/utils', '@/components/reui/ui/'];
const lint = (code: string, allow = PATTERN_ALLOW) => lintWith('ds-layer-imports', rule, code, { allow } as never);

describe('rent/ds-layer-imports（G4）', () => {
  it('只匯入基礎元件與語意類別時沒有訊息', () => {
    const code = `
      import { useState } from 'react';
      import Link from 'next/link';
      import { cn } from '@/lib/utils';
      import { Item } from '@/components/reui/ui/item';
    `;
    expect(lint(code)).toEqual([]);
  });

  describe('故意寫錯時失敗', () => {
    it('antd', () => expect(lint(`import { Table } from 'antd';`)).toHaveLength(1));
    it('業務模組與資料讀取', () => {
      expect(lint(`import { loadDeskQueue } from '@/lib/practice-entities/desk-load';`)).toHaveLength(1);
      expect(lint(`import StatusTag from '@/components/StatusTag';`)).toHaveLength(1);
    });
    it('別的組合元件與相對路徑', () => {
      expect(lint(`import Row from '@/components/reui/patterns/ListRow';`)).toHaveLength(1);
      expect(lint(`import Row from './ListRow';`)).toHaveLength(1);
    });
    it('re-export 與動態匯入', () => {
      expect(lint(`export { Table } from 'antd';`)).toHaveLength(1);
      expect(lint(`const m = import('antd');`)).toHaveLength(1);
    });
  });

  it('版型多允許組合元件的路徑前綴', () => {
    const allow = [...PATTERN_ALLOW, '@/components/reui/patterns/', './'];
    expect(lint(`import Row from '@/components/reui/patterns/ListRow'; import F from './PageFrame';`, allow)).toEqual([]);
  });
});
