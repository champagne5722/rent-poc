import { describe, expect, it } from 'vitest';
import { CONDITION_ANNEX_ITEMS } from './definition';
import { annexTokens } from './form-tokens';

describe('附件一的填寫畫面（#855）', () => {
  it('勾選框帶後面的文字當標籤，填寫處帶前面的文字當名稱', () => {
    expect(annexTokens('[leak=yes]有[leak=no]無滲漏水之情形，滲漏水處：{leakPlace}。')).toEqual([
      { type: 'choice', key: 'leak', value: 'yes', label: '有', single: true },
      { type: 'choice', key: 'leak', value: 'no', label: '無滲漏水之情形，滲漏水處：', single: true },
      { type: 'input', key: 'leakPlace', label: '滲漏水處' },
      { type: 'text', text: '。' },
    ]);
  });

  it('12 項的每一個標記都畫得出來，拼回去是官方的文字', () => {
    for (const { no, content } of CONDITION_ANNEX_ITEMS) {
      const tokens = annexTokens(content);
      const text = tokens.map((t) => (t.type === 'break' ? '\n' : t.type === 'text' ? t.text : t.type === 'choice' ? t.label : '')).join('');
      expect(text, `第 ${no} 項`).toBe(content.replace(/\[[^\]]+\]|\{[^}]+\}/g, ''));
      for (const token of tokens) if (token.type === 'input') expect(token.label, `第 ${no} 項 ${token.key}`).not.toBe('');
    }
  });
});
