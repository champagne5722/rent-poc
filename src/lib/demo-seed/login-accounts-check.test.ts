import { describe, expect, it } from 'vitest';
import { loginAccountProblems, type LoginIdentityKind } from './login-accounts-check';

// 清單與帳號一致檢查本身的反例（#1132）：用假的登入結果，確認故意寫錯時會失敗。
const fake = (table: Record<string, LoginIdentityKind>) => async (email: string) => table[email] ?? 'none';

describe('loginAccountProblems', () => {
  const accounts = [
    { email: 'org@example.com', operator: false },
    { email: 'ops@example.com', operator: true },
  ];

  it('身分都對時沒有問題', async () => {
    expect(await loginAccountProblems(accounts, fake({ 'org@example.com': 'org', 'ops@example.com': 'operator' }))).toEqual([]);
  });

  it('清單上的帳號登入後沒有身分時失敗（帳號沒有被種子建出來）', async () => {
    expect(await loginAccountProblems(accounts, fake({ 'ops@example.com': 'operator' }))).toEqual(['org@example.com：登入後沒有身分']);
  });

  it('標為平台營運者的帳號登入後不是營運者身分時失敗', async () => {
    const problems = await loginAccountProblems(accounts, fake({ 'org@example.com': 'org', 'ops@example.com': 'org' }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('ops@example.com');
    expect(problems[0]).toContain('標為平台營運者');
  });

  it('不是平台營運者的帳號登入後變成營運者時也失敗', async () => {
    const problems = await loginAccountProblems(accounts, fake({ 'org@example.com': 'operator', 'ops@example.com': 'operator' }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('org@example.com');
  });
});
