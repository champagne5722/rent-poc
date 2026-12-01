import { describe, expect, it } from 'vitest';
import rule from './ui-no-nested-card.mjs';
import { lintWith } from './ui-structure-lint';

const lint = (code: string, options: { allow?: number } = {}) => lintWith('ui-no-nested-card', rule, code, options);

describe('rent/ui-no-nested-card（K7）', () => {
  it('卡片並列、卡片內只有一般元素時沒有訊息', () => {
    expect(lint(`const a = <Flex><Card title="甲"><Descriptions /><Table /></Card><Card title="乙" /></Flex>;`)).toEqual([]);
  });

  it('Card 裡面又放 Card 時回報，訊息寫出編號、違反的地方與改法', () => {
    const messages = lint(`const a = <Card title="外"><div><Card title="內" /></div></Card>;`);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain('K7');
    expect(messages[0].message).toContain('Card 裡面又放了 Card');
    expect(messages[0].message).toContain('backoffice-ui');
  });

  it('Card 裡面放 SettingsSection 或 NextStep 也回報', () => {
    const messages = lint(`const a = <Card><SettingsSection title="甲" /><NextStep title="乙" /></Card>;`);
    expect(messages).toHaveLength(2);
  });

  it('條件式與 map 裡的內層 Card 也算', () => {
    const messages = lint(`const a = <Card>{ok && <Card />}{rows.map((r) => <Card key={r} />)}</Card>;`);
    expect(messages).toHaveLength(2);
  });

  it('Card.Meta 這類成員寫法不算 Card', () => {
    expect(lint(`const a = <Card><Card.Meta title="x" /></Card>;`)).toEqual([]);
  });

  it('SettingsSection 本身沒有被 Card 包住時不回報', () => {
    expect(lint(`const a = <div><SettingsSection title="甲" /></div>;`)).toEqual([]);
  });

  it('基準法：等於基準通過，超過報錯，少於也報錯並提示改成 N', () => {
    const code = `const a = <Card><Card /><Card /></Card>;`;
    expect(lint(code, { allow: 2 })).toEqual([]);
    expect(lint(code, { allow: 1 })).toHaveLength(1);
    const fewer = lint(code, { allow: 5 });
    expect(fewer).toHaveLength(1);
    expect(fewer[0].message).toContain('allow 改成 2');
  });
});
