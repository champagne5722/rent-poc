import { describe, expect, it } from 'vitest';
import rule from './ds-no-raw-values.mjs';
import { lintWith } from './ui-structure-lint';

const lint = (code: string) => lintWith('ds-no-raw-values', rule, code);

describe('rent/ds-no-raw-values（G1）', () => {
  it('只用語意類別與代號時沒有訊息', () => {
    const code = `
      const a = <div className="bg-card text-foreground border-border h-(--row-height) w-[var(--aside-width)] p-4 hover:bg-muted" />;
      const b = cn('flex items-center gap-2', open && 'bg-brand-subtle');
    `;
    expect(lint(code)).toEqual([]);
  });

  it('一般文字、網址、井字號編號不誤報', () => {
    const code = `const a = '案件 #123'; const b = '/cases/#top'; const c = 'text [1]'; const d = <a href="#overview">第 12px 的說明不是樣式</a>;`;
    // 「12px」寫在 JSX 文字節點，不是字串字面量，所以不抓
    expect(lint(code)).toEqual([]);
  });

  describe('故意寫錯時失敗', () => {
    it('className 的任意值：h-[44px]', () => {
      const messages = lint(`const a = <div className="flex h-[44px]" />;`);
      expect(messages).toHaveLength(1);
      expect(messages[0].message).toContain('G1');
      expect(messages[0].message).toContain('h-[44px]');
    });

    it('className 的任意色：bg-[#fff]', () => {
      expect(lint(`const a = <div className="bg-[#fff]" />;`)).toHaveLength(1);
    });

    it('帶變體前綴的任意值：md:w-[320px]', () => {
      expect(lint(`const a = <div className="md:w-[320px]" />;`)).toHaveLength(1);
    });

    it('任意變體：[&>svg]:size-4', () => {
      expect(lint(`const a = <div className="[&>svg]:size-4" />;`)).toHaveLength(1);
    });

    it('data 任意變體：data-[state=open]:bg-card', () => {
      expect(lint(`const a = <div className="data-[state=open]:bg-card" />;`)).toHaveLength(1);
    });

    it('透明度的任意值：bg-card/[0.5]', () => {
      expect(lint(`const a = <div className="bg-card/[0.5]" />;`)).toHaveLength(1);
    });

    it('cn() 的引數：條件式與樣板字串都看', () => {
      expect(lint(`const a = cn('flex', open && 'w-[200px]');`)).toHaveLength(1);
      expect(lint('const a = cn(`flex ${gap} h-[10px]`);')).toHaveLength(1);
    });

    it('字串含色碼 # 加 6 位與色彩函式', () => {
      expect(lint(`const a = '#A1B2C3'; const b = 'rgb(0, 0, 0)'; const c = 'oklch(0.5 0 0)';`)).toHaveLength(3);
    });

    it('字串含 px 數值', () => {
      expect(lint(`const a = '12px'; const b = 'w-4 border-[1px]';`)).toHaveLength(2);
    });

    it('style 屬性裡的數字（px）', () => {
      expect(lint(`const a = <div style={{ width: 320 }} />;`)).toHaveLength(1);
      expect(lint(`const a = <div style={{ width: 0 }} />;`)).toEqual([]);
    });

    it('訊息寫出編號與改法', () => {
      const [message] = lint(`const a = <div className="h-[44px]" />;`);
      expect(message.message).toContain('主題檔');
      expect(message.message).toContain('var(--');
    });
  });

  it('w-[var(--x)] 與 bg-(--x) 這類引用代號的寫法通過；非 var 的 calc 不通過', () => {
    expect(lint(`const a = <div className="w-[var(--aside-width)] bg-(--brand)" />;`)).toEqual([]);
    expect(lint(`const a = <div className="w-[calc(100%-var(--aside-width))]" />;`)).toHaveLength(1);
  });

  describe('選項 official：官方範例原始碼的類別逐個放行', () => {
    const official = (code: string) => lintWith('ds-no-raw-values', rule, code, { official: ['max-w-[500px]'] });
    it('列出的類別放行', () => {
      expect(official(`const a = <span className="max-w-[500px] truncate" />;`)).toEqual([]);
    });
    it('沒列的任意值、px 與色碼照樣擋', () => {
      expect(official(`const a = <span className="max-w-[500px] w-[288px]" />;`)).toHaveLength(1);
      expect(official(`const a = <span className="bg-[#fff]" />;`)).toHaveLength(1);
      expect(official(`const a = { width: '288px' };`)).toHaveLength(1);
    });
  });
});
