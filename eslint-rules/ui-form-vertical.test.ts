import { describe, expect, it } from 'vitest';
import rule from './ui-form-vertical.mjs';
import { lintWith } from './ui-structure-lint';

const lint = (code: string, options: { allow?: number } = {}) => lintWith('ui-form-vertical', rule, code, options);

describe('rent/ui-form-vertical（K14）', () => {
  it('layout="vertical" 時沒有訊息，{"vertical"} 的寫法也算', () => {
    expect(lint(`const a = <Form layout="vertical"><Form.Item label="甲" /></Form>;`)).toEqual([]);
    expect(lint(`const a = <Form layout={'vertical'} />;`)).toEqual([]);
  });

  it('沒寫 layout 時回報，訊息寫出編號與改法', () => {
    const messages = lint(`const a = <Form form={form} />;`);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain('K14');
    expect(messages[0].message).toContain('layout="vertical"');
    expect(messages[0].message).toContain('backoffice-ui');
  });

  it('layout 是 inline 或 horizontal 時回報', () => {
    expect(lint(`const a = <Form layout="inline" />;`)).toHaveLength(1);
    expect(lint(`const a = <Form layout="horizontal" />;`)).toHaveLength(1);
  });

  it('layout 是變數或條件式時回報（看不出是 vertical）', () => {
    expect(lint(`const a = <Form layout={layout} />;`)).toHaveLength(1);
  });

  it('component={false} 的分組容器略過', () => {
    expect(lint(`const a = <Form component={false}><Form.Item /></Form>;`)).toEqual([]);
  });

  it('帶展開屬性時看不出 layout，不報', () => {
    expect(lint(`const a = <Form {...formProps} />;`)).toEqual([]);
  });

  it('Form.Item 與 Form.List 這類成員寫法不算 Form', () => {
    expect(lint(`const a = <Form layout="vertical"><Form.Item /><Form.List name="x" /></Form>;`)).toEqual([]);
  });

  it('基準法：等於基準通過，超過報錯，少於也報錯並提示改成 N', () => {
    const code = `const a = <><Form /><Form /></>;`;
    expect(lint(code, { allow: 2 })).toEqual([]);
    expect(lint(code, { allow: 1 })).toHaveLength(1);
    const fewer = lint(code, { allow: 4 });
    expect(fewer).toHaveLength(1);
    expect(fewer[0].message).toContain('allow 改成 2');
  });
});
