import { describe, expect, it } from 'vitest';
import { caseModel } from '../../case-model';
import { statusPresentation } from '../../status-presentation';
import { CASES } from './cases';
import { CONTRACTS } from './contracts';
import type { OrgCode } from './codes';
import { demoCaseRows } from './case-list-rows';
import { DEMO_DETAIL_ACCOUNTS, demoCaseDetail, detailAccountsFor, resolveDemoDetailAccount } from './case-detail';
import { SPEC_BASE_DATE, type SpecDate } from './dates';
import { demoTodoRows } from './my-todo-rows';
import { factsOf, SPEC_NOW } from './case-facts';
import { ACCOUNTS } from './organizations';
import { caseListFor } from './views';

// 新版案件詳情的資料（#874）。看得到哪些案件照示範資料規格 4.5；文件項目、狀態與原因由 case-model 推導。

const ACCOUNT_LIST: readonly { email: string; memberships: readonly { org: OrgCode }[] }[] = ACCOUNTS;
const accountsOf = (code: string) => detailAccountsFor(code).map((a) => a.email);
const detail = (code: string, email = accountsOf(code)[0]) => demoCaseDetail(email as never, code, SPEC_BASE_DATE)!;

describe('五種業務的案件都打得開', () => {
  it('每一件示範案件至少有一個示範帳號打得開', () => {
    for (const c of CASES) expect(accountsOf(c.code).length, c.code).toBeGreaterThan(0);
  });

  it('五種業務各至少打開一件，標題是資產名稱、業務名稱是法定名稱', () => {
    const names = new Set(CASES.map((c) => detail(c.code).caseName));
    expect([...names].sort()).toEqual(['委託租賃案件', '委託管理案件', '包租案件', '租賃案件', '轉租案件'].sort());
    for (const c of CASES) expect(detail(c.code).title, c.code).not.toMatch(/\b[LMPSR]-\d{2}[a-z]?\b/);
  });

  it('帳號看不到的案件打不開：居間的經紀業者看不到租賃案件本身', () => {
    expect(demoCaseDetail('c.admin@example.com', 'L-05c', SPEC_BASE_DATE)).toBeNull();
    expect(demoCaseDetail('a.admin@example.com', 'L-05c', SPEC_BASE_DATE)).not.toBeNull();
    expect(demoCaseDetail('a.admin@example.com', 'nope', SPEC_BASE_DATE)).toBeNull();
  });

  it('列表看得到的案件，詳情都打得開；我的待辦的案件列也一樣', () => {
    for (const a of DEMO_DETAIL_ACCOUNTS) {
      for (const row of demoCaseRows(a.email, SPEC_BASE_DATE)) expect(demoCaseDetail(a.email, row.id, SPEC_BASE_DATE), `${a.email} ${row.id}`).not.toBeNull();
      for (const row of demoTodoRows(a.email, SPEC_BASE_DATE).filter((r) => r.kind === 'case')) {
        expect(row.caseId, `${a.email} ${row.action}`).not.toBeNull();
        expect(demoCaseDetail(a.email, row.caseId!, SPEC_BASE_DATE), `${a.email} ${row.caseId}`).not.toBeNull();
      }
    }
  });
});

describe('文件項目、狀態與原因由案件模型推導', () => {
  it('到簽約的項目與進度，和案件列表的一致；項目的狀態等於 deriveDocumentItems 的結果', () => {
    for (const c of CASES) {
      const d = detail(c.code);
      const items = caseModel.deriveDocumentItems(factsOf(c), SPEC_NOW).filter((i) => i.status !== 'not_applicable');
      expect([...d.signingItems, ...d.otherItems].map((i) => [i.title, i.status]).sort()).toEqual(items.map((i) => [i.title, i.status]).sort());
      const row = demoCaseRows(accountsOf(c.code)[0] as never, SPEC_BASE_DATE).find((r) => r.id === c.code)!;
      expect(d.progress, c.code).toEqual(row.progress);
      expect(d.signingItems.filter((i) => i.status === 'done').length, c.code).toBe(d.progress.done);
      expect(d.signingItems.length, c.code).toBe(d.progress.total);
      expect(d.signingItems.every((i) => i.required), c.code).toBe(true);
    }
  });

  it('每一個沒完成的項目都寫出下一步，已完成的沒有', () => {
    for (const c of CASES) {
      for (const i of [...detail(c.code).signingItems, ...detail(c.code).otherItems]) {
        if (i.status === 'done') expect(i.next, `${c.code} ${i.title}`).toBeNull();
        else expect(i.next, `${c.code} ${i.title}`).toBeTruthy();
      }
    }
  });

  it('步驟是六步中的第幾步，等於資料檔寫的步驟', () => {
    for (const c of CASES) expect(detail(c.code).stepNumber, c.code).toBe(c.step);
  });
});

describe('前提', () => {
  it('前提屬於別家業者時只有生效與否：沒有狀態、主辦與連結', () => {
    // L-05c 是 A 主辦，居間的委託租賃案件 R-05c 是 C 主辦
    const d = detail('L-05c', 'a.admin@example.com');
    const other = d.prerequisites.find((p) => p.caseName === '委託租賃案件')!;
    expect(other).toEqual({ own: false, caseName: '委託租賃案件', effective: true });
    const own = d.prerequisites.find((p) => p.caseName === '委託管理案件')!;
    expect(own).toMatchObject({ own: true, effective: true, stateLabel: '生效中', caseId: 'M-05c' });
    expect(JSON.stringify(d)).not.toContain('大城不動產經紀');
  });

  it('同一家業者的前提，看不到那件案件的帳號沒有連結', () => {
    // L-05c 的前提 M-05c 同為 A 主辦；陳家（屋主）看得到它
    expect(detail('L-05c', 'chen.ming@example.com').prerequisites.find((p) => p.own)).toMatchObject({ caseId: 'M-05c' });
  });
});

describe('包租案件的結束狀態', () => {
  it('包租案件的狀態用退租中、結算中、已結案；沒有已終止與已到期', () => {
    const states = caseModel.statesOf('master_lease');
    expect(states).toEqual(expect.arrayContaining(['move_out', 'settling', 'closed']));
    expect(states).not.toContain('terminated');
    expect(states).not.toContain('expired');
    expect(['move_out', 'settling', 'closed'].map((s) => statusPresentation('case', s as never).label)).toEqual(['退租中', '結算中', '已結案']);
  });

  it('示範的包租案件 P-06 已結案，詳情的狀態寫已結案', () => {
    const d = detail('P-06');
    expect(d.kind).toBe('master_lease');
    expect(d.stateLabel).toBe('已結案');
    expect(d.step).toBe('ended');
  });
});

describe('其他欄位', () => {
  it('標題下的負責人：等主辦組織時寫組織名稱；已放棄的案件寫已放棄', () => {
    expect(detail('L-01').nextStep.headline).toBe('準備住宅租賃契約書');
    expect(detail('L-90').nextStep.headline).toBe('案件已放棄');
    expect(detail('L-05a').nextStep.headline).toBe('生效中，沒有待處理的項目');
  });

  it('屬性欄有狀態、步驟、案件種類、物件、主辦、到簽約的進度與建立時間', () => {
    const labels = detail('L-04').facts.map((f) => f.label);
    for (const label of ['狀態', '步驟', '案件種類', '物件', '主辦', '到簽約的進度', '建立時間']) expect(labels).toContain(label);
    expect(detail('L-04').facts.find((f) => f.label === '步驟')!.value).toBe('簽署（第 4／6 步）');
  });

  it('日期平移到今天，步驟與進度不變', () => {
    const later = '2027-03-01' as SpecDate;
    const base = detail('L-04', 'd.admin@example.com');
    const moved = demoCaseDetail('d.admin@example.com', 'L-04', later)!;
    expect([moved.step, moved.progress]).toEqual([base.step, base.progress]);
    expect(moved.facts.find((f) => f.label === '期間')!.value).not.toBe(base.facts.find((f) => f.label === '期間')!.value);
  });

  it('文字不出現示範資料的內部代號', () => {
    for (const c of CASES) {
      const d = detail(c.code);
      expect(JSON.stringify({ ...d, id: '', prerequisites: d.prerequisites.map((p) => ({ ...p, caseId: '' })), signingItems: d.signingItems.map((i) => ({ ...i, documentId: null })), otherItems: d.otherItems.map((i) => ({ ...i, documentId: null })) }), c.code).not.toMatch(/\b(?:[LMPSR]-\d{2}[a-z]?|RE-\d{2}|OW-[A-Z]+)\b/);
    }
  });
});

describe('文件頁的連結（#875）', () => {
  it('示範資料有合約詳情的案件，合約那一項連到文件頁；其他項目與其他案件沒有連結', () => {
    for (const c of CASES) {
      const items = [...detail(c.code).signingItems, ...detail(c.code).otherItems];
      const linked = items.filter((i) => i.documentId !== null);
      if (CONTRACTS.some((r) => r.case === c.code)) {
        expect(linked.map((i) => i.requirementKey), c.code).toEqual([expect.stringMatching(/\.contract$/)]);
        expect(linked[0].documentId).toBe(c.code);
      } else {
        expect(linked, c.code).toEqual([]);
      }
    }
  });
});

describe('帳號', () => {
  it('能選的帳號只有看得到這件案件的', () => {
    for (const c of CASES) {
      for (const email of accountsOf(c.code)) {
        const org = ACCOUNT_LIST.find((a) => a.email === email)!.memberships[0].org;
        expect(caseListFor(org, { includeEnded: true }), `${c.code} ${email}`).toContain(c.code);
      }
    }
  });

  it('不認得的帳號用第一個，認得的照用', () => {
    expect(resolveDemoDetailAccount('nobody')).toBe(DEMO_DETAIL_ACCOUNTS[0].email);
    expect(resolveDemoDetailAccount('a.pm1@example.com')).toBe('a.pm1@example.com');
    expect(resolveDemoDetailAccount('lin@example.com')).toBe('lin@example.com');
  });
});

describe('期限的依據（#900）', () => {
  it('我的待辦有期限依據的案件，詳情寫出同一份依據；沒有期限的案件沒有', () => {
    let withBasis = 0;
    for (const c of CASES) {
      const rows = demoTodoRows(c.assignee, SPEC_BASE_DATE).filter((r) => r.caseId === c.code && r.basis);
      const d = detail(c.code, accountsOf(c.code)[0]);
      expect(d.deadlines.map((x) => x.basis.label).sort(), c.code).toEqual([...new Set(rows.map((r) => r.basis!.label))].sort());
      for (const x of d.deadlines) {
        const row = rows.find((r) => r.basis!.label === x.basis.label)!;
        expect(x.basis).toEqual(row.basis);
        expect(x.dueText).toBe(row.dueText);
        withBasis += 1;
      }
    }
    expect(withBasis).toBeGreaterThan(0);
  });
});
