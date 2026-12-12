import { describe, expect, it } from 'vitest';
import rule from './ui-card-needs-title.mjs';
import { lintWith } from './ui-structure-lint';

const lint = (code: string, options: { allow?: number } = {}) => lintWith('ui-card-needs-title', rule, code, options);

describe('rent/ui-card-needs-title（K8）', () => {
  it('同檔只有一張 Card 時，沒有標題也不報（列表容器與單卡頁）', () => {
    expect(lint(`const a = <Card><Table /></Card>;`)).toEqual([]);
  });

  it('同檔多張 Card 都有 title 時沒有訊息', () => {
    expect(lint(`const a = <Flex><Card title="甲" /><Card title={<span>乙</span>} /></Flex>;`)).toEqual([]);
  });

  it('同檔多張 Card，沒有 title 的那張回報，訊息寫出編號與改法', () => {
    const messages = lint(`const a = <Flex><Card title="甲" /><Card><p>x</p></Card></Flex>;`);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain('K8');
    expect(messages[0].message).toContain('title');
    expect(messages[0].message).toContain('backoffice-ui');
  });

  it('多張都沒有 title 時每張各報一次', () => {
    expect(lint(`const a = <Flex><Card /><Card /><Card title="丙" /></Flex>;`)).toHaveLength(2);
  });

  it('Card.Meta 這類成員寫法不算 Card', () => {
    expect(lint(`const a = <Card title="甲"><Card.Meta title="x" /></Card>;`)).toEqual([]);
  });

  it('Card 帶展開屬性時看不出有沒有 title，不報', () => {
    expect(lint(`const a = <Flex><Card {...props} /><Card title="乙" /></Flex>;`)).toEqual([]);
  });

  it('基準法：等於基準通過，超過報錯，少於也報錯並提示改成 N', () => {
    const code = `const a = <Flex><Card title="甲" /><Card /><Card /></Flex>;`;
    expect(lint(code, { allow: 2 })).toEqual([]);
    expect(lint(code, { allow: 1 })).toHaveLength(1);
    const fewer = lint(code, { allow: 5 });
    expect(fewer).toHaveLength(1);
    expect(fewer[0].message).toContain('allow 改成 2');
  });

  it('ReUI 的 Card 用子元素 CardTitle 當標題', () => {
    const imp = `import { Card, CardHeader, CardTitle } from '@/components/reui/ui/card';\n`;
    expect(lint(`${imp}const a = <><Card><CardHeader><CardTitle>甲</CardTitle></CardHeader></Card><Card><CardHeader><CardTitle>乙</CardTitle></CardHeader></Card></>;`)).toEqual([]);
    expect(lint(`${imp}const a = <><Card><CardHeader><CardTitle>甲</CardTitle></CardHeader></Card><Card>沒有標題</Card></>;`)).toHaveLength(1);
  });
});
