import { describe, expect, it } from 'vitest';
import rule from './ui-no-collapse.mjs';
import { lintWith } from './ui-structure-lint';

const lint = (code: string, options: { allow?: number } = {}) => lintWith('ui-no-collapse', rule, code, options);

describe('rent/ui-no-collapse（K9）', () => {
  it('沒有 Collapse 時沒有訊息', () => {
    expect(lint(`const a = <Card title="甲"><Descriptions /></Card>;`)).toEqual([]);
  });

  it('頁面層用 Collapse 時回報，訊息寫出編號與改法', () => {
    const messages = lint(`const a = <DetailPage wide={<Collapse items={items} />} />;`);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain('K9');
    expect(messages[0].message).toContain('Collapse');
    expect(messages[0].message).toContain('backoffice-ui');
  });

  it('每個 Collapse 各報一次', () => {
    expect(lint(`const a = <><Collapse /><Collapse /></>;`)).toHaveLength(2);
  });

  it('名稱相近的元件不算', () => {
    expect(lint(`const a = <><CollapseHint /><Collapsible /></>;`)).toEqual([]);
  });

  it('基準法：等於基準通過，超過報錯，少於也報錯並提示改成 N', () => {
    const code = `const a = <><Collapse /><Collapse /></>;`;
    expect(lint(code, { allow: 2 })).toEqual([]);
    expect(lint(code, { allow: 1 })).toHaveLength(1);
    const fewer = lint(code, { allow: 3 });
    expect(fewer).toHaveLength(1);
    expect(fewer[0].message).toContain('allow 改成 2');
  });

  it('從 ReUI 匯入的 Accordion 回報，Collapsible 不報', () => {
    expect(lint(`import { Accordion } from '@/components/reui/ui/accordion';\nconst a = <Accordion />;`)).toHaveLength(1);
    expect(lint(`import { Collapsible } from '@/components/reui/ui/collapsible';\nconst a = <Collapsible />;`)).toEqual([]);
  });
});
