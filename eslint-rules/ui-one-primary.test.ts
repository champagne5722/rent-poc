import { describe, expect, it } from 'vitest';
import rule from './ui-one-primary.mjs';
import { lintWith } from './ui-structure-lint';

const lint = (code: string, options: { allow?: number } = {}) => lintWith('ui-one-primary', rule, code, options);
const REUI = `import { Button } from '@/components/reui/ui/button';\n`;

describe('rent/ui-one-primary（K3）', () => {
  it('只有一顆主要按鈕時沒有訊息', () => {
    expect(lint(`const a = <><Button type="primary">送出</Button><Button>取消</Button></>;`)).toEqual([]);
    expect(lint(`${REUI}const a = <><Button>送出</Button><Button variant="outline">取消</Button></>;`)).toEqual([]);
  });

  it('antd 兩顆 type="primary" 時報第二顆，訊息寫出編號與改法', () => {
    const messages = lint(`const a = <><Button type="primary">甲</Button><Button type="primary">乙</Button></>;`);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain('K3');
    expect(messages[0].message).toContain('variant="outline"');
    expect(messages[0].message).toContain('backoffice-ui');
  });

  it('ReUI 的 Button 沒寫 variant 或 variant="default" 都算主要按鈕', () => {
    expect(lint(`${REUI}const a = <><Button>甲</Button><Button variant="default">乙</Button></>;`)).toHaveLength(1);
  });

  it('ReUI 改名匯入也認得', () => {
    const code = `import { Button as Btn } from '@/components/reui/ui/button';\nconst a = <><Btn>甲</Btn><Btn>乙</Btn></>;`;
    expect(lint(code)).toHaveLength(1);
  });

  it('不是從 ReUI 匯入的 Button，沒寫 type 不算主要按鈕', () => {
    expect(lint(`import { Button } from 'antd';\nconst a = <><Button>甲</Button><Button>乙</Button></>;`)).toEqual([]);
  });

  it('ReUI 帶展開屬性時看不出樣式，不算', () => {
    expect(lint(`${REUI}const a = <><Button>甲</Button><Button {...p}>乙</Button></>;`)).toEqual([]);
  });

  it('基準法：等於基準通過，少於也報錯並提示改成 N', () => {
    const code = `const a = <><Button type="primary" /><Button type="primary" /><Button type="primary" /></>;`;
    expect(lint(code, { allow: 2 })).toEqual([]);
    expect(lint(code, { allow: 1 })).toHaveLength(1);
    expect(lint(code, { allow: 4 })[0].message).toContain('allow 改成 2');
  });
});
