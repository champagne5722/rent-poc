import { describe, expect, it } from 'vitest';
import { normalizePartyEmail as fromCaseStore } from './case-store/repository';
import { normalizePartyEmail } from './party-email';

// 當事人 Email 的格式規則只有一份（#1281）：案件成員與草稿的承租人欄位共用。

describe('normalizePartyEmail', () => {
  it('去前後空白、轉小寫', () => {
    expect(normalizePartyEmail('  Chen@Example.com ')).toBe('chen@example.com');
  });
  it.each(['chen a@example.com', 'chen', 'a@@b.com', '@example.com', 'a@', ''])('格式不對回 null：%s', (bad) => {
    expect(normalizePartyEmail(bad)).toBeNull();
  });
  it('案件成員那邊轉出的是同一個函式', () => {
    expect(fromCaseStore).toBe(normalizePartyEmail);
  });
});
