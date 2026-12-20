import { describe, expect, it } from 'vitest';
import { demoDataEnabled } from './enabled';
import { ACCOUNTS } from './mock-data/organizations';
import { demoLoginAccounts, demoLoginAccountsFor, manualAccountsTable } from './login-accounts';

// 登入頁與無組織畫面的示範帳號清單（#1088）。清單只由示範資料的帳號定義產生，示範站以外不產生。

describe('示範帳號清單', () => {
  const rows = demoLoginAccounts();
  const identityOf = (email: string) => rows.find((r) => r.email === email)?.identity ?? '';

  it('列出所有能登入的帳號，不列代辦帳號', () => {
    const expected = ACCOUNTS.filter((a) => a.canLogin).map((a) => a.email).sort();
    expect(rows.map((r) => r.email).sort()).toEqual(expected);
    expect(rows.map((r) => r.email)).not.toContain('lee.proxy@example.com');
  });

  it('身分寫出屋主、代管業者、包租業者、經紀業者與平台營運者', () => {
    expect(identityOf('lin@example.com')).toContain('屋主');
    expect(identityOf('a.admin@example.com')).toContain('代管業者');
    expect(identityOf('b.admin@example.com')).toContain('包租業者');
    expect(identityOf('c.admin@example.com')).toContain('經紀業者');
    expect(identityOf('ops.reviewer@example.com')).toContain('平台營運者');
  });

  it('身分帶組織名稱', () => {
    expect(identityOf('lin@example.com')).toContain('林小姐');
    expect(identityOf('a.admin@example.com')).toContain('安家租賃管理股份有限公司');
  });

  it('只在示範站與測試環境產生，其他正式環境是 null', () => {
    expect(demoLoginAccountsFor({ NODE_ENV: 'development' })).not.toBeNull();
    expect(demoLoginAccountsFor({ NODE_ENV: 'production', K_SERVICE: 'rent-poc-demo' })).not.toBeNull();
    expect(demoLoginAccountsFor({ NODE_ENV: 'production' })).toBeNull();
    expect(demoLoginAccountsFor({ NODE_ENV: 'production', K_SERVICE: 'rent-poc' })).toBeNull();
    expect(demoDataEnabled({ NODE_ENV: 'production' })).toBe(false);
  });

  it('手冊用的表每個帳號一列，不含代辦帳號', () => {
    const table = manualAccountsTable();
    for (const a of ACCOUNTS.filter((x) => x.canLogin)) expect(table).toContain(`\`${a.email}\``);
    expect(table).not.toContain('lee.proxy@example.com');
  });
});
