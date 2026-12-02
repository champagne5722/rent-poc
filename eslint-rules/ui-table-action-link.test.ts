import { describe, expect, it } from 'vitest';
import rule from './ui-table-action-link.mjs';
import { lintWith } from './ui-structure-lint';

const lint = (code: string, options: { allow?: number } = {}) => lintWith('ui-table-action-link', rule, code, options);

describe('rent/ui-table-action-link（K27）', () => {
  it('欄位的 render 內是 type="link" 加 size="small" 時沒有訊息', () => {
    const code = `const a = <Table columns={[{ title: '操作', render: (_, r) => <Button type="link" size="small">檢視</Button> }]} />;`;
    expect(lint(code)).toEqual([]);
  });

  it('沒寫 type 時回報，訊息寫出編號與改法', () => {
    const messages = lint(`const cols = [{ title: '操作', render: (_, r) => <Button size="small">處理</Button> }];`);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain('K27');
    expect(messages[0].message).toContain('type="link"');
    expect(messages[0].message).toContain('backoffice-ui');
  });

  it('type 是 text 或 primary 時回報', () => {
    expect(lint(`const cols = [{ title: '', render: () => <Button type="text" size="small" /> }];`)).toHaveLength(1);
    expect(lint(`const cols = [{ title: '', render: () => <Button type="primary" size="small" /> }];`)).toHaveLength(1);
  });

  it('沒寫 size 或 size 不是 small 時回報', () => {
    expect(lint(`const cols = [{ title: '', render: () => <Button type="link" /> }];`)).toHaveLength(1);
    expect(lint(`const cols = [{ title: '', render: () => <Button type="link" size="middle" /> }];`)).toHaveLength(1);
  });

  it('render 內有多顆按鈕時各自判斷，包含條件式裡的', () => {
    const code = `const cols = [{ title: '操作', render: (_, r) => <Space>{r.ok && <Button type="link" size="small">甲</Button>}<Button>乙</Button><Button type="primary">丙</Button></Space> }];`;
    expect(lint(code)).toHaveLength(2);
  });

  it('不是欄位的 render 不管，例如沒有 title 與 dataIndex 的設定物件', () => {
    expect(lint(`const field = { name: 'x', render: () => <Button type="primary">送出</Button> };`)).toEqual([]);
  });

  it('render 以外的地方不看', () => {
    expect(lint(`const a = <Table columns={cols} footer={() => <Button type="primary">新增</Button>} />;`)).toEqual([]);
    expect(lint(`const cols = [{ title: '甲', dataIndex: 'x', onCell: () => <Button /> }];`)).toEqual([]);
  });

  it('按鈕帶展開屬性時看不出屬性，不報', () => {
    expect(lint(`const cols = [{ title: '', render: () => <Button {...props} /> }];`)).toEqual([]);
  });

  it('基準法：等於基準通過，超過報錯，少於也報錯並提示改成 N', () => {
    const code = `const cols = [{ title: '', render: () => <Button>甲</Button> }, { dataIndex: 'x', render: () => <Button>乙</Button> }];`;
    expect(lint(code, { allow: 2 })).toEqual([]);
    expect(lint(code, { allow: 1 })).toHaveLength(1);
    const fewer = lint(code, { allow: 5 });
    expect(fewer).toHaveLength(1);
    expect(fewer[0].message).toContain('allow 改成 2');
  });
});
