import { describe, expect, it } from 'vitest';
import { SPEC_BASE_DATE } from './dates';
import { DEMO_TODO_ACCOUNTS, demoTodoRows, resolveDemoTodoAccount } from './my-todo-rows';

// 「我的待辦」的列（#871）。期望值取自示範資料規格 4.1 與第 3 節的案件表，不由程式推回。

const rowsOf = (email: Parameters<typeof demoTodoRows>[0]) => demoTodoRows(email, SPEC_BASE_DATE);
const brief = (email: Parameters<typeof demoTodoRows>[0], group: string) =>
  rowsOf(email).filter((r) => r.group === group).map((r) => `${r.subject}｜${r.action}`);

describe('demoTodoRows', () => {
  it('a.pm1 已逾期：L-05e 的租金逾期 7 天，代收租金還沒交付', () => {
    const overdue = rowsOf('a.pm1@example.com').filter((r) => r.group === 'overdue');
    expect(overdue.map((r) => r.action).sort()).toEqual(['交付代收的租金給委託人', '處理未入帳的租金']);
    const rent = overdue.find((r) => r.action === '處理未入帳的租金')!;
    // 付款日 12-05 加寬限 5 天是 12-10，基準日 12-17
    expect(rent).toMatchObject({ subject: '租賃案件', dueDate: '2026-12-10', dueText: '逾期 7 天' });
    expect(rent.place).toContain('成功路四段');
  });

  it('可簽日寫成「可簽」，不寫成到期；依據附條文', () => {
    const m03 = rowsOf('a.pm1@example.com').find((r) => r.group === 'dueSoon')!;
    expect(m03).toMatchObject({ subject: '委託管理案件', action: '送簽租賃住宅委託管理契約書', dueDate: '2026-12-20', dueText: '3 天後可簽' });
    expect(m03.basis?.originLabel).toBe('依法規');
    expect(m03.basis?.legalBasis.length).toBeGreaterThan(0);
  });

  it('等別人的每一列都寫出等誰；其他分組不寫', () => {
    for (const { email } of DEMO_TODO_ACCOUNTS) {
      for (const row of rowsOf(email)) {
        if (row.group === 'waiting') expect(row.waitingFor, `${email} ${row.id}`).toBeTruthy();
        else expect(row.waitingFor, `${email} ${row.id}`).toBeNull();
      }
    }
  });

  it('d.pm 等許志偉簽；chen.ming 等平台核對；lin 等安家回覆申請', () => {
    const waiting = (email: Parameters<typeof demoTodoRows>[0]) => rowsOf(email).filter((r) => r.group === 'waiting').map((r) => r.waitingFor);
    expect(waiting('d.pm@example.com')).toEqual(['許志偉']);
    expect(waiting('chen.ming@example.com')).toEqual(['平台營運端']);
    expect(waiting('lin@example.com')).toEqual(['安家租賃管理股份有限公司']);
  });

  it('haoju.admin 輪到我：簽包租案件的住宅包租契約書', () => {
    expect(brief('haoju.admin@example.com', 'myTurn')).toEqual(['包租案件｜簽署住宅包租契約書']);
  });

  it('沒有對應規則的待辦不寫依據，也沒有期限文字', () => {
    const inquiry = rowsOf('lin@example.com').find((r) => r.kind === 'inquiry')!;
    expect(inquiry).toMatchObject({ subject: '詢問', action: '回覆詢問', dueText: null, basis: null });
  });

  it('畫面文字不出現示範資料的內部代號', () => {
    for (const { email } of DEMO_TODO_ACCOUNTS) {
      for (const r of rowsOf(email)) expect([r.action, r.subject, r.place, r.waitingFor, ...r.facts.flatMap((f) => [f.label, f.value])].join(' ')).not.toMatch(/\b(L|M|P|S|R|RE|RQ|RP|IQ|T|PT|OW)-?\d/);
    }
  });

  it('租約到期前 60 天內才提醒決定續約，更早的不進清單', () => {
    const renewals = DEMO_TODO_ACCOUNTS.flatMap(({ email }) => rowsOf(email).filter((r) => r.action === '決定續約或退租').map((r) => [email, r.dueText]));
    expect(renewals).toEqual([['d.pm@example.com', '剩 45 天']]);
  });

  it('過了審閱期、還沒送簽的列寫「已可簽」，不算逾期', () => {
    const row = rowsOf('b.pm@example.com').find((r) => r.action === '送簽住宅轉租契約書')!;
    expect(row).toMatchObject({ group: 'myTurn', dueText: '已可簽' });
  });

  it('組織預設的期限不附條文，也不寫成法定', () => {
    const bases = DEMO_TODO_ACCOUNTS.flatMap(({ email }) => rowsOf(email).flatMap((r) => (r.basis?.origin === 'org-default' ? [r.basis] : [])));
    expect(bases.length).toBeGreaterThan(0);
    for (const b of bases) {
      expect(b.originLabel).toBe('組織預設');
      expect(b.legalBasis).toEqual([]);
    }
  });

  it('唯讀帳號沒有待辦', () => {
    expect(rowsOf('accountant@example.com')).toEqual([]);
  });

  it('換一天打開，日期跟著平移，天數不變', () => {
    const later = demoTodoRows('a.pm1@example.com', '2027-01-16');
    expect(later.map((r) => r.dueText)).toEqual(rowsOf('a.pm1@example.com').map((r) => r.dueText));
    expect(later.find((r) => r.action === '處理未入帳的租金')!.dueDate).toBe('2027-01-09');
  });

  it('每一列的 id 不重複', () => {
    for (const { email } of DEMO_TODO_ACCOUNTS) {
      const ids = rowsOf(email).map((r) => r.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});

describe('resolveDemoTodoAccount', () => {
  it('認得清單裡的帳號；不認得時用第一個', () => {
    expect(resolveDemoTodoAccount('lin@example.com')).toBe('lin@example.com');
    expect(resolveDemoTodoAccount('nobody@example.com')).toBe(DEMO_TODO_ACCOUNTS[0].email);
    expect(resolveDemoTodoAccount(undefined)).toBe(DEMO_TODO_ACCOUNTS[0].email);
  });
});
