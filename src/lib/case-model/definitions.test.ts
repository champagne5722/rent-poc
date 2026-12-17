import { describe, expect, it } from 'vitest';
import { BUSINESS_DEFINITIONS, caseModel, RESERVED_CASE_KINDS, type CaseConditions } from './index';

// 五種業務的定義（ADR-0030、0094、0104、0106、0112）。預期值抄自決策紀錄的表，不從定義推。

const PLAIN: CaseConditions = { businessType: null, brokered: false, coOwned: false };
const SELF: CaseConditions = { ...PLAIN, businessType: 'self_managed' };
const MANAGED: CaseConditions = { ...PLAIN, businessType: 'managed' };

const requiredKeys = (kind: string, conditions: CaseConditions) =>
  caseModel.requirementsOf(kind, conditions).documents.filter((d) => d.required).map((d) => d.key);

describe('業務清單', () => {
  it('會簽約的業務有五種（ADR-0112 決議 1）', () => {
    expect(Object.keys(BUSINESS_DEFINITIONS).sort()).toEqual(['lease', 'letting_mandate', 'management', 'master_lease', 'sublease']);
  });

  it('裝修只留位置，沒有定義', () => {
    expect(RESERVED_CASE_KINDS).toEqual(['renovation']);
    expect(() => caseModel.definitionOf('renovation')).toThrow(RangeError);
  });

  it.each([
    ['lease', '住宅租賃契約書'],
    ['management', '租賃住宅委託管理契約書'],
    ['master_lease', '住宅包租契約書'],
    ['sublease', '住宅轉租契約書'],
    ['letting_mandate', '房屋委託租賃契約書'],
  ])('%s 的契約用內政部範本的名稱（#586）', (kind, title) => {
    expect(caseModel.requirementsOf(kind, conditionsFor(kind)).documents.find((d) => d.documentType === 'contract')?.title).toBe(title);
  });
});

function conditionsFor(kind: string): CaseConditions {
  return kind === 'lease' ? SELF : PLAIN;
}

describe('必要文件項目（ADR-0112 決議 5、6、7、11）', () => {
  it.each([
    ['自管的租賃', 'lease', SELF, ['lease.contract']],
    ['代管的租賃', 'lease', MANAGED, ['lease.contract']],
    ['仲介成交的租賃', 'lease', { ...SELF, brokered: true }, ['lease.property_disclosure', 'lease.contract']],
    ['共有物件的租賃', 'lease', { ...SELF, coOwned: true }, ['lease.co_owner_consent', 'lease.contract']],
    ['委託管理', 'management', PLAIN, ['management.contract']],
    ['包租', 'master_lease', PLAIN, ['master_lease.contract', 'master_lease.sublease_consent']],
    ['轉租', 'sublease', PLAIN, ['sublease.contract']],
    ['委託租賃', 'letting_mandate', PLAIN, ['letting_mandate.contract']],
  ] as const)('%s', (_name, kind, conditions, keys) => {
    expect(requiredKeys(kind, conditions)).toEqual(keys);
  });

  it('轉租的「通知出租人」是非必要項目，在進行中那一步', () => {
    const notice = caseModel.requirementsOf('sublease', PLAIN).documents.find((d) => d.key === 'sublease.lessor_notice');
    expect(notice).toMatchObject({ required: false, step: 'ongoing' });
  });

  it('不動產說明書依序由經紀人、出租人、承租人簽章', () => {
    const doc = caseModel.requirementsOf('lease', { ...SELF, brokered: true }).documents.find((d) => d.key === 'lease.property_disclosure');
    expect(doc?.signers).toEqual(['real_estate_broker', 'lessor', 'lessee']);
  });

  it('轉租同意的確認書只有出租人簽，轉租契約要附它的副本給次承租人（條例第 29 條第 2 項）', () => {
    const consent = caseModel.requirementsOf('master_lease', PLAIN).documents.find((d) => d.key === 'master_lease.sublease_consent');
    expect(consent?.signers).toEqual(['lessor']);
    const contract = caseModel.requirementsOf('sublease', PLAIN).documents.find((d) => d.key === 'sublease.contract');
    expect(contract?.enclosedCopies).toEqual(['master_lease.sublease_consent']);
  });
});

describe('前提關係（ADR-0112 決議 3）', () => {
  it.each([
    ['自管的租賃沒有前提', 'lease', SELF, []],
    ['代管的租賃', 'lease', MANAGED, [['managed_under', 'management']]],
    ['仲介成交的租賃', 'lease', { ...SELF, brokered: true }, [['brokered_under', 'letting_mandate']]],
    ['代管而且仲介成交', 'lease', { ...MANAGED, brokered: true }, [['managed_under', 'management'], ['brokered_under', 'letting_mandate']]],
    ['轉租', 'sublease', PLAIN, [['sublet_under', 'master_lease']]],
    ['委託管理', 'management', PLAIN, []],
    ['包租', 'master_lease', PLAIN, []],
    ['委託租賃', 'letting_mandate', PLAIN, []],
  ] as const)('%s', (_name, kind, conditions, expected) => {
    expect(caseModel.requirementsOf(kind, conditions).prerequisites.map((p) => [p.link, p.caseKind])).toEqual(expected);
  });
});

describe('主辦組織的資格與成立前的條件', () => {
  it.each([
    ['lease', SELF, null],
    ['lease', MANAGED, 'management'],
    ['management', PLAIN, 'management'],
    ['master_lease', PLAIN, 'master_lease'],
    ['sublease', PLAIN, 'master_lease'],
    ['letting_mandate', PLAIN, 'brokerage'],
  ] as const)('%s（%o）的主辦組織要通過核對的業別是 %s', (kind, conditions, license) => {
    expect(caseModel.requirementsOf(kind, conditions).hostLicense).toBe(license);
  });

  it.each([
    ['lease', SELF, null],
    ['management', PLAIN, 'management'],
    ['master_lease', PLAIN, 'master_lease'],
    ['letting_mandate', PLAIN, 'letting_mandate'],
    ['sublease', PLAIN, null],
  ] as const)('%s（%o）從哪一種申請開始：%s', (kind, conditions, request) => {
    expect(caseModel.requirementsOf(kind, conditions).request).toBe(request);
  });

  it('租賃案件一定要有經營方式，其他業務不得有（ADR-0030 決議 3）', () => {
    expect(() => caseModel.requirementsOf('lease', PLAIN)).toThrow(RangeError);
    expect(() => caseModel.requirementsOf('master_lease', SELF)).toThrow(RangeError);
  });
});

describe('標的規則', () => {
  const unit = (rentalUnitId: string, propertyId = 'P1') => ({ assetType: 'property' as const, propertyId, rentalUnitId });

  it.each(['lease', 'management', 'master_lease', 'sublease', 'letting_mandate'])('%s 至少要一個標的', (kind) => {
    expect(caseModel.checkTargets(kind, [])).toBe('no_target');
  });

  it('包租涵蓋同一物件的多個租賃單位，不得跨物件（ADR-0104 決議 3）', () => {
    expect(caseModel.checkTargets('master_lease', [unit('U1'), unit('U2')])).toBeNull();
    expect(caseModel.checkTargets('master_lease', [unit('U1'), unit('U3', 'P2')])).toBe('different_properties');
  });

  it('委託管理涵蓋多個租賃單位', () => {
    expect(caseModel.checkTargets('management', [unit('U1'), unit('U2'), unit('U3'), unit('U4')])).toBeNull();
  });

  it.each(['lease', 'sublease', 'letting_mandate'])('%s 一件只有一個租賃單位', (kind) => {
    expect(caseModel.checkTargets(kind, [unit('U1')])).toBeNull();
    expect(caseModel.checkTargets(kind, [unit('U1'), unit('U2')])).toBe('too_many_targets');
  });

  it('委託管理、包租、委託租賃在同一個租賃單位上期間不得重疊，租賃與轉租由前提與刊登管（ADR-0106 決議 4、5）', () => {
    const exclusive = Object.keys(BUSINESS_DEFINITIONS).filter((kind) => caseModel.definitionOf(kind).targets.exclusiveTerm);
    expect(exclusive.sort()).toEqual(['letting_mandate', 'management', 'master_lease']);
  });

  it('五種業務都不得建在動產上', () => {
    expect(caseModel.checkTargets('lease', [{ assetType: 'movable', movableId: 'M1' }])).toBe('asset_type_not_allowed');
  });
});

describe('案件狀態與轉移（ADR-0016 決議 3、9）', () => {
  const STATES = ['draft', 'signing', 'active', 'move_out', 'settling', 'closed', 'terminated', 'expired', 'aborted'] as const;
  const TENANCY = ['draft>signing', 'draft>aborted', 'signing>active', 'signing>draft', 'active>move_out', 'active>closed', 'move_out>active', 'move_out>settling', 'move_out>closed', 'settling>closed'];
  const ENTRUSTMENT = ['draft>signing', 'draft>aborted', 'signing>active', 'signing>draft', 'active>terminated', 'active>expired'];

  it.each([
    ['lease', TENANCY],
    ['sublease', TENANCY],
    ['management', ENTRUSTMENT],
    ['letting_mandate', ENTRUSTMENT],
    ['master_lease', TENANCY],
  ])('%s 的全部轉移', (kind, expected) => {
    const allowed = STATES.flatMap((from) => STATES.filter((to) => caseModel.canTransition(kind, from, to)).map((to) => `${from}>${to}`));
    expect(allowed.sort()).toEqual([...expected].sort());
  });

  it('資料庫的 (case_kind, state) 限制由定義取得', () => {
    expect(caseModel.statesOf('lease')).toEqual(['draft', 'signing', 'active', 'move_out', 'settling', 'closed', 'aborted']);
    expect(caseModel.statesOf('master_lease')).toEqual(['draft', 'signing', 'active', 'move_out', 'settling', 'closed', 'aborted']);
    expect(caseModel.statesOf('letting_mandate')).toEqual(['draft', 'signing', 'active', 'terminated', 'expired', 'aborted']);
  });
});

describe('結束時寫回資產的內容（ADR-0094 決議 3）', () => {
  it.each([
    ['lease', ['case_history', 'movable_condition']],
    ['sublease', ['case_history', 'movable_condition']],
    ['management', ['case_history']],
    ['master_lease', ['case_history', 'movable_condition', 'sublease_authority_lapsed', 'listing_unlisted']],
    ['letting_mandate', ['case_history', 'listing_unlisted']],
  ])('%s', (kind, writeBacks) => {
    expect(caseModel.definitionOf(kind).writeBacks).toEqual(writeBacks);
  });
});
