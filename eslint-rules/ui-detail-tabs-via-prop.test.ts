import { describe, expect, it } from 'vitest';
import rule from './ui-detail-tabs-via-prop.mjs';
import { lintWith } from './ui-structure-lint';

const lint = (code: string, options: { allow?: number } = {}) => lintWith('ui-detail-tabs-via-prop', rule, code, options);

describe('rent/ui-detail-tabs-via-prop（K10）', () => {
  it('頁籤走 tabs 屬性時沒有訊息', () => {
    expect(lint(`const a = <DetailPage header={{ title: '物件' }} nextStep={null} tabs={{ items }} />;`)).toEqual([]);
  });

  it('children 直接放 Tabs 時回報，訊息寫出編號與改法', () => {
    const messages = lint(`const a = <DetailPage header={{ title: '物件' }} nextStep={null} aside={null}><Tabs items={items} /></DetailPage>;`);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain('K10');
    expect(messages[0].message).toContain('tabs');
    expect(messages[0].message).toContain('backoffice-ui');
  });

  it('aside 內放 Tabs 時回報', () => {
    expect(lint(`const a = <DetailPage aside={<Card><Tabs items={items} /></Card>}>內容</DetailPage>;`)).toHaveLength(1);
  });

  it('Tabs 在條件式或外層元素裡也算，訊息不寫「直接放了」', () => {
    const messages = lint(`const a = <DetailPage>{ok && <div><Tabs /></div>}</DetailPage>;`);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain('裡放了 Tabs');
    expect(messages[0].message).not.toContain('直接放了');
  });

  it('DetailPage 以外的頁面放 Tabs 不管', () => {
    expect(lint(`const a = <SettingsPage><Tabs items={items} /></SettingsPage>;`)).toEqual([]);
    expect(lint(`const a = <div><Tabs items={items} /></div>;`)).toEqual([]);
  });

  it('nextStep 與 notices 裡的 Tabs 不看', () => {
    expect(lint(`const a = <DetailPage nextStep={<Tabs />} notices={<Tabs />} />;`)).toEqual([]);
  });

  it('基準法：等於基準通過，超過報錯，少於也報錯並提示改成 N', () => {
    const code = `const a = <DetailPage><Tabs /></DetailPage>;`;
    expect(lint(code, { allow: 1 })).toEqual([]);
    expect(lint(code, { allow: 0 })).toHaveLength(1);
    const fewer = lint(code, { allow: 3 });
    expect(fewer).toHaveLength(1);
    expect(fewer[0].message).toContain('allow 改成 1');
  });
});
