import { describe, expect, it } from 'vitest';
import { caseModel, type CaseState, type OwnerCaseFacts, type OwnerSubleaseFacts } from './index';

// 屋主依租賃單位看的簽約清單與出租方式（ADR-0104 決議 1、ADR-0112 前言與決議 8）。
// 例子：屋主陳太太，經紀業者 A 公司，代管業者 B 公司，包租業者 C 公司，承租人小林。

const NOW = new Date('2026-12-17T10:00:00+08:00');

function ownerCase(caseId: string, caseKind: string, state: CaseState, over: Partial<OwnerCaseFacts> = {}): OwnerCaseFacts {
  return {
    caseId,
    caseKind,
    state,
    rentalUnitIds: ['3F'],
    hostOrgName: 'B 公司',
    termStart: null,
    termEnd: null,
    conditions: { businessType: caseKind === 'lease' ? 'managed' : null, brokered: false, coOwned: false },
    targetCount: 1,
    filledSeats: [],
    authorityConfirmed: true,
    prerequisites: [],
    documents: [],
    ...over,
  };
}
const completed = (requirementKey: string) => ({ requirementKey, completionMethod: 'online' as const, subject: { state: 'completed' as const, contentReady: true, deliveredOn: null } });
const signing = (requirementKey: string) => ({ ...completed(requirementKey), subject: { state: 'signing' as const, contentReady: true, deliveredOn: null } });

const LETTING = ownerCase('R', 'letting_mandate', 'signing', { hostOrgName: 'A 公司', documents: [signing('letting_mandate.contract')] });
const MANAGEMENT = ownerCase('M', 'management', 'active', { documents: [completed('management.contract')] });
const LEASE = ownerCase('L', 'lease', 'draft', {
  conditions: { businessType: 'managed', brokered: true, coOwned: false },
  prerequisites: [{ link: 'managed_under', effective: true }, { link: 'brokered_under', effective: false }],
});

const view = (cases: OwnerCaseFacts[], subleases: OwnerSubleaseFacts[] = []) => caseModel.deriveOwnerUnitView({ rentalUnitId: '3F', cases, subleases }, NOW);

describe('屋主的簽約清單', () => {
  it('代租代管：委託段 1/2、出租段 0/1，租賃案件被委託租賃擋住', () => {
    const { entrust, rent } = view([LETTING, MANAGEMENT, LEASE]);
    expect([entrust.done, entrust.total, rent.done, rent.total]).toEqual([1, 2, 0, 1]);
    expect(entrust.cases.map((c) => [c.caseName, c.hostOrgName, c.requiredDone, c.requiredTotal])).toEqual([
      ['委託租賃案件', 'A 公司', 0, 1],
      ['委託管理案件', 'B 公司', 1, 1],
    ]);
    expect(rent.cases[0]!.blockers.map((b) => b.caseKind)).toEqual(['letting_mandate']);
    expect(rent.cases[0]!.items.map((i) => [i.title, i.status])).toEqual([['不動產說明書', 'blocked'], ['住宅租賃契約書', 'blocked']]);
  });

  it('包租案件的兩個必要項目都列出，只完成一個時案件還沒生效', () => {
    const master = ownerCase('P', 'master_lease', 'signing', { hostOrgName: 'C 公司', documents: [completed('master_lease.contract'), signing('master_lease.sublease_consent')] });
    const { entrust } = view([master]);
    expect([entrust.done, entrust.total]).toEqual([0, 1]);
    expect([entrust.cases[0]!.requiredDone, entrust.cases[0]!.requiredTotal]).toEqual([1, 2]);
  });

  it('已結束與已放棄的案件另外列，不算進度', () => {
    const { entrust, rent } = view([ownerCase('OLD', 'management', 'expired'), MANAGEMENT, ownerCase('X', 'lease', 'aborted')]);
    expect([entrust.done, entrust.total]).toEqual([1, 1]);
    expect(entrust.past.map((c) => c.caseId)).toEqual(['OLD']);
    expect(rent.past.map((c) => c.caseId)).toEqual(['X']);
  });

  it('只列這個租賃單位的案件', () => {
    expect(view([{ ...MANAGEMENT, rentalUnitIds: ['4F', '5F'] }]).entrust.total).toBe(0);
    expect(view([{ ...MANAGEMENT, rentalUnitIds: ['3F', '4F'] }]).entrust.total).toBe(1);
  });

  it('轉租案件不得當成屋主的案件傳入：屋主不是當事人', () => {
    expect(() => view([ownerCase('S', 'sublease', 'active')])).toThrow(RangeError);
  });
});

describe('出租方式', () => {
  const selfLease = ownerCase('L1', 'lease', 'active', { conditions: { businessType: 'self_managed', brokered: false, coOwned: false } });
  const letting = { ...LETTING, state: 'active' as const };
  const master = ownerCase('P', 'master_lease', 'active', { termEnd: '2029-12-31' });

  it.each([
    ['屋主自己出租', [selfLease], 'self'],
    ['純代租', [letting, selfLease], 'letting_only'],
    ['純代管', [MANAGEMENT, { ...LEASE, state: 'active' as const }], 'management_only'],
    ['代租代管', [letting, MANAGEMENT], 'letting_and_management'],
    ['包租包管', [master], 'master_lease'],
    ['沒有案件', [], null],
    ['委託管理已終止，剩下代管的租約：不當成自己出租', [{ ...MANAGEMENT, state: 'terminated' as const }, { ...LEASE, state: 'active' as const }], null],
    ['委託租賃已到期，剩下自管的租約', [{ ...letting, state: 'expired' as const }, selfLease], 'self'],
  ] as const)('%s', (_name, cases, mode) => {
    expect(view([...cases]).rentalMode).toBe(mode);
  });

  it('還在草稿的案件不影響出租方式', () => {
    expect(view([selfLease, { ...MANAGEMENT, state: 'draft' }]).rentalMode).toBe('self');
  });
});

describe('包租時屋主看得到的轉租資料（ADR-0112 決議 8）', () => {
  const SUBLEASE: OwnerSubleaseFacts = {
    caseId: 'S', rentalUnitId: '3F', operatorName: 'C 公司', state: 'active', termStart: '2027-01-01', termEnd: '2027-12-31', notifiedOn: null, sublesseeName: '小林',
  };

  it('業者完成書面通知之前，不給次承租人的姓名', () => {
    expect(view([], [SUBLEASE]).subleases).toEqual([
      { caseId: 'S', operatorName: 'C 公司', termStart: '2027-01-01', termEnd: '2027-12-31', notifiedOn: null, sublesseeName: null },
    ]);
  });

  it('通知之後給姓名與通知日期，不帶電話、email 與地址', () => {
    const leaky = { ...SUBLEASE, notifiedOn: '2027-01-05', phone: '0900-000-001', email: 't@example.com', address: '示範路 1 號' };
    expect(view([], [leaky]).subleases).toEqual([
      { caseId: 'S', operatorName: 'C 公司', termStart: '2027-01-01', termEnd: '2027-12-31', notifiedOn: '2027-01-05', sublesseeName: '小林' },
    ]);
  });

  it.each(['draft', 'signing', 'aborted'] as const)('還沒生效的轉租（%s）不給屋主看', (state) => {
    expect(view([], [{ ...SUBLEASE, state }]).subleases).toEqual([]);
  });
});
