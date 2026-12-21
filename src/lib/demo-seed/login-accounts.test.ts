import { describe, expect, it } from 'vitest';
import { ACCOUNTS } from './mock-data/organizations';
import { DEMO_SERVICE_NAME, demoAccountsEnabled, demoLoginAccounts, demoLoginAccountsFor, manualAccountsTable } from './login-accounts';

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

  it('營運者的角色名稱照術語表：審核人員、審核主管、客服人員、系統管理員（#1231）', () => {
    expect(['reviewer', 'lead', 'support', 'admin'].map((who) => identityOf(`ops.${who}@example.com`))).toEqual([
      '平台營運者（審核部，審核人員）',
      '平台營運者（審核部，審核主管）',
      '平台營運者（客服部，客服人員）',
      '平台營運者（資訊部，系統管理員）',
    ]);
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
  });

  it('手冊用的表每個帳號一列，不含代辦帳號', () => {
    const table = manualAccountsTable();
    for (const a of ACCOUNTS.filter((x) => x.canLogin)) expect(table).toContain(`\`${a.email}\``);
    expect(table).not.toContain('lee.proxy@example.com');
  });
});

describe('demoAccountsEnabled（#955）：示範帳號只在示範或測試環境出現', () => {
  it('開發與測試（NODE_ENV 不是 production）啟用', () => {
    expect(demoAccountsEnabled({ NODE_ENV: 'development' })).toBe(true);
    expect(demoAccountsEnabled({ NODE_ENV: 'test' })).toBe(true);
    expect(demoAccountsEnabled({})).toBe(true);
  });

  it('示範站（Cloud Run 服務 rent-poc-demo）啟用', () => {
    expect(demoAccountsEnabled({ NODE_ENV: 'production', K_SERVICE: DEMO_SERVICE_NAME })).toBe(true);
  });

  it('其他正式環境不啟用：production 建置、不是示範站的服務', () => {
    expect(demoAccountsEnabled({ NODE_ENV: 'production' })).toBe(false);
    expect(demoAccountsEnabled({ NODE_ENV: 'production', K_SERVICE: 'rent-poc' })).toBe(false);
  });

  // E2E 在正式建置上跑（#1131，scripts/e2e/run-e2e.sh）：NODE_ENV 一定是 production，靠外殼設定 E2E_DEMO_DATA 宣告自己是測試環境。
  // 只在不是 Cloud Run 時有效：部署的環境一定有 K_SERVICE，設錯這個變數也不會讓正式站出現示範帳號。
  it('正式建置的 E2E（E2E_DEMO_DATA=1、不在 Cloud Run）啟用', () => {
    expect(demoAccountsEnabled({ NODE_ENV: 'production', E2E_DEMO_DATA: '1' })).toBe(true);
  });

  it('在 Cloud Run 上 E2E_DEMO_DATA 無效；值不是 1 也無效', () => {
    expect(demoAccountsEnabled({ NODE_ENV: 'production', K_SERVICE: 'rent-poc', E2E_DEMO_DATA: '1' })).toBe(false);
    expect(demoAccountsEnabled({ NODE_ENV: 'production', E2E_DEMO_DATA: 'true' })).toBe(false);
  });
});
