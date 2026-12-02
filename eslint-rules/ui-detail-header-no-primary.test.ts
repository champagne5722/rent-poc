import { describe, expect, it } from 'vitest';
import rule from './ui-detail-header-no-primary.mjs';
import { lintWith } from './ui-structure-lint';

const lint = (code: string, options: { allow?: number } = {}) => lintWith('ui-detail-header-no-primary', rule, code, options);

describe('rent/ui-detail-header-no-primary（K4）', () => {
  it('header.extra 沒有 primary 時沒有訊息', () => {
    expect(lint(`const a = <DetailPage header={{ title: '合約', extra: <Button>編輯</Button> }} nextStep={null} />;`)).toEqual([]);
  });

  it('header.extra 直接寫 primary Button 時回報，訊息寫出編號與改法', () => {
    const messages = lint(`const a = <DetailPage header={{ title: '物件', extra: <Space><Button type="primary">新增分租</Button></Space> }} />;`);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain('K4');
    expect(messages[0].message).toContain('header.extra');
    expect(messages[0].message).toContain('backoffice-ui');
  });

  it('{"primary"} 的寫法也算', () => {
    expect(lint(`const a = <DetailPage header={{ extra: <Button type={'primary'}>新增</Button> }} />;`)).toHaveLength(1);
  });

  it('header.extra 是變數時抓不到（已知限制）', () => {
    expect(lint(`const a = <DetailPage header={{ title: '物件', extra: addButton }} />;`)).toEqual([]);
  });

  it('header 以外的 primary 不報（那是 K3 與 K5 的事）', () => {
    expect(lint(`const a = <DetailPage header={{ title: '物件' }} nextStep={<Button type="primary">下一步</Button>} />;`)).toEqual([]);
  });

  it('header 內 extra 以外的屬性不看', () => {
    expect(lint(`const a = <DetailPage header={{ title: <Button type="primary" /> }} />;`)).toEqual([]);
  });

  it('不是 DetailPage 的元件不管', () => {
    expect(lint(`const a = <ListPage header={{ extra: <Button type="primary">建立</Button> }} />;`)).toEqual([]);
  });

  it('基準法：等於基準通過，超過報錯，少於也報錯並提示改成 N', () => {
    const code = `const a = <DetailPage header={{ extra: <Button type="primary">甲</Button> }} />;`;
    expect(lint(code, { allow: 1 })).toEqual([]);
    expect(lint(code, { allow: 0 })).toHaveLength(1);
    const fewer = lint(code, { allow: 4 });
    expect(fewer).toHaveLength(1);
    expect(fewer[0].message).toContain('allow 改成 1');
  });
});
