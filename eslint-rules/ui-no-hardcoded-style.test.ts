import { describe, expect, it } from 'vitest';
import rule from './ui-no-hardcoded-style.mjs';
import { lintWith } from './ui-structure-lint';

const lint = (code: string, options: { allow?: number } = {}, filename?: string) =>
  lintWith('ui-no-hardcoded-style', rule, code, options, filename);

describe('rent/ui-no-hardcoded-style（K29）', () => {
  it('用 CSS 變數、token 與一般字串時沒有訊息', () => {
    const code = `const a = <div className={styles.box} data-id="#1" href="#overview" title={\`合約 #\${id}\`}>{'#'}</div>; const b = { color: 'var(--color-text)' };`;
    expect(lint(code)).toEqual([]);
  });

  it('字串中間的 #、像色碼的字都不誤報', () => {
    expect(lint(`const a = '#anchor'; const b = '第 #278 項'; const c = '#12345'; const d = 'see #fff here';`)).toEqual([]);
  });

  it('hsl( 與 hsla( 回報', () => {
    expect(lint(`const a = 'hsl(0, 0%, 0%)'; const b = 'hsla(0, 0%, 0%, .5)';`)).toHaveLength(2);
  });

  it('boxShadow 屬性回報，訊息寫出編號與改法', () => {
    const messages = lint(`const s = { boxShadow: '0 1px 2px var(--shadow)' };`);
    expect(messages).toHaveLength(1);
    expect(messages[0].message).toContain('K29');
    expect(messages[0].message).toContain('陰影');
    expect(messages[0].message).toContain('backoffice-ui');
  });

  it('整個字串就是 #hex（3、4、6、8 位）時回報', () => {
    expect(lint(`const a = '#fff'; const b = '#A1B2C3'; const c = '#a1b2c3d4'; const d = '#fff8';`)).toHaveLength(4);
  });

  it('字串與樣板字串裡的 rgb( 與 rgba( 回報', () => {
    expect(lint(`const a = 'rgb(0, 0, 0)'; const b = \`rgba(0, 0, 0, \${alpha})\`;`)).toHaveLength(2);
  });

  it('註解裡的色碼不算', () => {
    expect(lint(`// 例如 #A1B2C3\n/* rgb(1, 2, 3) */\nconst a = 1;`)).toEqual([]);
  });

  it('src/lib/design-theme.ts 是 token 的出處，直接略過', () => {
    expect(lint(`const a = '#1677ff'; const s = { boxShadow: 'none' };`, {}, 'src/lib/design-theme.ts')).toEqual([]);
  });

  it('基準法：等於基準通過，超過報錯，少於也報錯並提示改成 N', () => {
    const code = `const a = '#fff'; const b = '#000';`;
    expect(lint(code, { allow: 2 })).toEqual([]);
    expect(lint(code, { allow: 1 })).toHaveLength(1);
    const fewer = lint(code, { allow: 4 });
    expect(fewer).toHaveLength(1);
    expect(fewer[0].message).toContain('allow 改成 2');
  });
});
