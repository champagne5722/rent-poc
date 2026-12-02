import { describe, expect, it } from 'vitest';
import rule from './ui-form-no-columns.mjs';
import { lintWith } from './ui-structure-lint';

const lint = (code: string, options: { allow?: number } = {}) => lintWith('ui-form-no-columns', rule, code, options);

const wrap = (...lines: string[]) => ['const a = (', '  <Form>', ...lines.map((line) => `    ${line}`), '  </Form>', ');'].join('\n');

describe('rent/ui-form-no-columns（K15）', () => {
  it('Form 內沒有 Col 時沒有訊息', () => {
    expect(lint(`const a = <Form layout="vertical"><Form.Item label="甲" /></Form>;`)).toEqual([]);
  });

  it('Form 內用 Col 排多欄時，每個 Col 回報，訊息寫出編號、豁免寫法與改法', () => {
    const messages = lint(`const a = <Form><Row><Col span={12}><Form.Item /></Col><Col span={12}><Form.Item /></Col></Row></Form>;`);
    expect(messages).toHaveLength(2);
    expect(messages[0].message).toContain('K15');
    expect(messages[0].message).toContain('ui-exempt K15');
    expect(messages[0].message).toContain('backoffice-ui');
  });

  it('Form 以外的 Col 不管', () => {
    expect(lint(`const a = <Row><Col span={12} /><Col span={12} /></Row>;`)).toEqual([]);
  });

  it('Form 內的 Card 之類容器裡的 Col 也算', () => {
    expect(lint(`const a = <Form><Card><Row><Col /></Row></Card></Form>;`)).toHaveLength(1);
  });

  it('Row 前一行有寫原因的豁免註解時，那個 Row 內的 Col 都不報', () => {
    expect(lint(wrap('{/* ui-exempt K15: 起迄日短而相關 */}', '<Row><Col span={12} /><Col span={12} /></Row>'))).toEqual([]);
  });

  it('JSX 屬性位置的單行註解（//）也能豁免，寫在 Col 前一行時只管那個 Col', () => {
    const code = [
      'const a = (',
      '  <Form>',
      '    <Row>',
      '      <Col',
      '        // ui-exempt K15: 縣市與鄉鎮市區成對',
      '        span={12}',
      '      />',
      '      <Col span={12} />',
      '    </Row>',
      '  </Form>',
      ');',
    ].join('\n');
    expect(lint(code)).toHaveLength(1);
  });

  it('註解與元素同一行時也算', () => {
    expect(lint(wrap('<Row><Col span={12} /></Row> {/* ui-exempt K15: 起迄日短而相關 */}'))).toEqual([]);
  });

  it('註解沒有原因，或原因少於 4 個字時不算豁免', () => {
    expect(lint(wrap('{/* ui-exempt K15: */}', '<Row><Col /></Row>'))).toHaveLength(1);
    expect(lint(wrap('{/* ui-exempt K15: 短 */}', '<Row><Col /></Row>'))).toHaveLength(1);
  });

  it('編號不是 K15 的註解不算豁免', () => {
    expect(lint(wrap('{/* ui-exempt K14: 起迄日短而相關 */}', '<Row><Col /></Row>'))).toHaveLength(1);
  });

  it('豁免的 Col 不計入基準，其餘的照基準法', () => {
    const code = wrap('{/* ui-exempt K15: 起迄日短而相關 */}', '<Row><Col /><Col /></Row>', '<Row><Col /></Row>');
    expect(lint(code, { allow: 1 })).toEqual([]);
    expect(lint(code, { allow: 0 })).toHaveLength(1);
    const fewer = lint(code, { allow: 3 });
    expect(fewer).toHaveLength(1);
    expect(fewer[0].message).toContain('allow 改成 1');
  });
});
