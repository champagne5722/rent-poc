import { describe, expect, it } from 'vitest';
import rule from './ui-list-create-in-header.mjs';
import { lintWith } from './ui-structure-lint';

const lint = (code: string, options: { allow?: number } = {}) => lintWith('ui-list-create-in-header', rule, code, options);

describe('rent/ui-list-create-in-header（K6）', () => {
  it('建立動作在 header.extra 時沒有訊息', () => {
    const code = `const a = <ListPage header={{ title: '合約', extra: <Button type="primary">建立合約</Button> }} empty={{ action: <Button>前往物件</Button> }} table={{ rowKey: 'id' }} />;`;
    expect(lint(code)).toEqual([]);
  });

  it('頁首的 extra 是變數時沒有訊息（抓不到「沒放」是已知限制）', () => {
    expect(lint(`const a = <ListPage header={{ title: '合約', extra: createButton }} table={{ rowKey: 'id' }} />;`)).toEqual([]);
  });

  it('empty 的動作是 primary 時回報，訊息寫出編號與改法', () => {
    const messages = lint(`const a = <ListPage empty={{ action: <Button type="primary">建立合約</Button> }} table={{ rowKey: 'id' }} />;`);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain('K6');
    expect(messages[0].message).toContain('header.extra');
    expect(messages[0].message).toContain('backoffice-ui');
  });

  it('table 直接寫的 primary 回報，{"primary"} 的寫法也算', () => {
    const messages = lint(`const a = <ListPage table={{ footer: <Button type={'primary'}>建立</Button> }} />;`);
    expect(messages).toHaveLength(1);
  });

  it('欄位 render 裡的列內 primary 不報（那是 K27）', () => {
    expect(lint(`const a = <ListPage table={{ columns: [{ render: () => <Button type="primary">處理</Button> }] }} />;`)).toEqual([]);
    expect(lint(`const a = <ListPage table={{ columns }} empty={{ action: () => <Button type="primary">x</Button> }} />;`)).toEqual([]);
  });

  it('不是 ListPage 的元件不管', () => {
    expect(lint(`const a = <Other empty={{ action: <Button type="primary">建立</Button> }} />;`)).toEqual([]);
  });

  it('基準法：等於基準通過，超過報錯，少於也報錯並提示改成 N', () => {
    const one = `const a = <ListPage empty={{ action: <Button type="primary">建立</Button> }} />;`;
    const two = `const a = <ListPage empty={{ action: <Button type="primary">建立</Button> }} table={{ footer: <Button type="primary">新增</Button> }} />;`;
    expect(lint(one, { allow: 1 })).toEqual([]);
    expect(lint(two, { allow: 1 })).toHaveLength(1);
    const fewer = lint(one, { allow: 3 });
    expect(fewer).toHaveLength(1);
    expect(fewer[0].message).toContain('allow 改成 1');
  });
});
