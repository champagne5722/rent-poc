import { describe, expect, it } from 'vitest';
import rule from './ui-empty-action-default.mjs';
import { lintWith } from './ui-structure-lint';

const lint = (code: string, options: { allow?: number } = {}) => lintWith('ui-empty-action-default', rule, code, options);

describe('rent/ui-empty-action-default（K33）', () => {
  it('空狀態的動作是 default 或沒有動作時沒有訊息', () => {
    expect(lint(`const a = <EmptyState description="沒有資料" action={<Button>前往物件</Button>} />;`)).toEqual([]);
    expect(lint(`const a = <EmptyState description="沒有資料" />;`)).toEqual([]);
    expect(lint(`const a = <ListPage empty={{ description: '沒有資料', action: <Button>前往物件</Button> }} />;`)).toEqual([]);
  });

  it('EmptyState 的 action 是 primary 時回報，訊息寫出編號與改法', () => {
    const messages = lint(`const a = <EmptyState description="沒有資料" action={<Button type="primary">建立</Button>} />;`);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain('K33');
    expect(messages[0].message).toContain('default');
    expect(messages[0].message).toContain('backoffice-ui');
  });

  it('ListPage 的 empty 內是 primary 時回報，{"primary"} 的寫法也算', () => {
    expect(lint(`const a = <ListPage empty={{ action: <Button type={'primary'}>建立</Button> }} />;`)).toHaveLength(1);
  });

  it('action 裡有多顆按鈕時只報 primary 的', () => {
    const code = `const a = <EmptyState action={<Space><Button type="primary">甲</Button><Button>乙</Button></Space>} />;`;
    expect(lint(code)).toHaveLength(1);
  });

  it('EmptyState 其他屬性裡的 primary 不管', () => {
    expect(lint(`const a = <EmptyState description={<Button type="primary" />} />;`)).toEqual([]);
  });

  it('不是空狀態的元件不管', () => {
    expect(lint(`const a = <Card action={<Button type="primary">建立</Button>} />;`)).toEqual([]);
    expect(lint(`const a = <Other empty={{ action: <Button type="primary" /> }} />;`)).toEqual([]);
  });

  it('基準法：等於基準通過，超過報錯，少於也報錯並提示改成 N', () => {
    const code = `const a = <><EmptyState action={<Button type="primary">甲</Button>} /><EmptyState action={<Button type="primary">乙</Button>} /></>;`;
    expect(lint(code, { allow: 2 })).toEqual([]);
    expect(lint(code, { allow: 1 })).toHaveLength(1);
    const fewer = lint(code, { allow: 5 });
    expect(fewer).toHaveLength(1);
    expect(fewer[0].message).toContain('allow 改成 2');
  });

  it('ReUI 的主要按鈕（沒寫 variant）放在空狀態也回報', () => {
    const code = `import { Button } from '@/components/reui/ui/button';\nconst a = <EmptyState action={<Button>建立</Button>} />;`;
    expect(lint(code)).toHaveLength(1);
    const ok = `import { Button } from '@/components/reui/ui/button';\nconst a = <EmptyState action={<Button variant="outline">前往物件</Button>} />;`;
    expect(lint(ok)).toEqual([]);
  });
});
