import { describe, expect, it } from 'vitest';
import { findManualAccountViolations, formatManualAccountViolation } from './manual-account-check';

// 手冊示範帳號檢查本身的測試（#1089）。用假的帳號定義與頁面，不碰真實手冊。
const ACCOUNTS = [
  { email: 'ok@example.com', canLogin: true },
  { email: 'proxy@example.com', canLogin: false },
];
const TENANTS = [{ email: 't.ok@example.com' }];

const check = (text: string) => findManualAccountViolations([{ path: 'docs/manual/x.md', text }], ACCOUNTS, TENANTS);

describe('findManualAccountViolations', () => {
  it('帳號存在且能登入時通過', () => {
    expect(check('登入 `ok@example.com`')).toEqual([]);
  });

  it('帳號不在帳號定義裡時失敗，並回報檔名、行號與帳號', () => {
    const v = check('第一行\n登入 `demo-owner@example.com` 與 `ok@example.com`');
    expect(v).toEqual([{ path: 'docs/manual/x.md', line: 2, email: 'demo-owner@example.com', reason: 'unknown' }]);
    expect(formatManualAccountViolation(v[0])).toBe(
      'docs/manual/x.md:2：demo-owner@example.com 不在示範資料的帳號定義裡（src/lib/demo-seed/mock-data/organizations.ts）',
    );
  });

  it('帳號的 canLogin 是 false 時失敗', () => {
    const v = check('代辦帳號 `proxy@example.com`');
    expect(v).toEqual([{ path: 'docs/manual/x.md', line: 1, email: 'proxy@example.com', reason: 'cannot_login' }]);
    expect(formatManualAccountViolation(v[0])).toContain('canLogin 是 false');
  });

  it('承租人定義裡的 email 是填表用的承租人，通過', () => {
    expect(check('承租人 Email 填 `t.ok@example.com`')).toEqual([]);
  });

  it('其他網域不檢查', () => {
    expect(check('寄到 someone@gmail.com')).toEqual([]);
  });

  it('同一行出現多個帳號時逐一檢查', () => {
    expect(check('`a@example.com` `b@example.com`').map((x) => x.email)).toEqual(['a@example.com', 'b@example.com']);
  });
});
