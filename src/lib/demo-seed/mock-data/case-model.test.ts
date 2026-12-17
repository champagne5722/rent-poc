import { describe, expect, it } from 'vitest';
import {
  BUSINESS_DEFINITIONS, caseModel, deriveSubleaseNotice,
  type CaseFacts, type CaseKind, type DocumentFacts, type DocumentSubjectFacts, type ListingCaseFacts, type OwnerCaseFacts, type SpineStep,
} from '../../case-model';
import { getRule } from '../../my-todo/deadline-rules';
import { reviewSignableOn } from '../../review-period';
import type { LicenseKind } from '../../labels';
import type { CaseCode, OrgCode, PropertyCode, UnitCode } from './codes';
import { CASES, CONTRACT_NAMES, type CaseRec } from './cases';
import { CONTRACTS } from './contracts';
import { SPEC_BASE_DATE } from './dates';
import { LISTINGS } from './listings';
import { ORGANIZATIONS, type Capability } from './organizations';
import { PROPERTIES, type PropertyRec } from './properties';
import { REQUESTS } from './requests';
import { RECEIVABLES, COLLECTION_DELIVERY_DAYS } from './ledger';
import { propertyOfUnit } from './views';

// 資料檔的每一件案件，用 case-model（#855 的規則）的純函式推導，和資料檔寫的值比對。
// 不一致時：資料錯就改資料；規則看起來有錯時不改 case-model，列在回報（見檔尾的「已知差異」）。

const NOW = new Date(`${SPEC_BASE_DATE}T04:00:00Z`); // 台北當天中午
const cases: readonly CaseRec[] = CASES;
const properties: readonly PropertyRec[] = PROPERTIES;
const caseOf = (code: CaseCode) => cases.find((c) => c.code === code)!;
const orgOf = (code: OrgCode) => ORGANIZATIONS.find((o) => o.code === code)!;
const propertyOf = (unit: UnitCode) => properties.find((p) => p.code === propertyOfUnit(unit))!;

const SPINE_NUMBER: Record<SpineStep, number> = { create: 1, parties: 2, documents: 3, signing: 4, ongoing: 5, ended: 6 };
const LICENSE_OF: Record<Capability, LicenseKind> = { rental_management: 'management', master_lease_business: 'master_lease', brokerage: 'brokerage' };

function conditionsOf(c: CaseRec) {
  const holders = new Set(c.units.flatMap((u) => propertyOf(u).holding?.holders.map((h) => h.party) ?? []));
  return {
    businessType: c.kind === 'lease' ? c.operatingMode : null,
    brokered: c.kind === 'lease' && c.brokerage !== undefined,
    coOwned: c.kind !== 'sublease' && holders.size > 1,
  };
}

function targetsOf(c: CaseRec) {
  return c.units.map((u) => ({ assetType: 'property' as const, propertyId: propertyOfUnit(u), rentalUnitId: u }));
}

function inForce(c: CaseRec) {
  return caseModel.isCaseInForce({ caseKind: c.kind, state: c.state, termEnd: c.termEnd ?? null }, NOW);
}

/** 資料檔裡有證據的文件才算存在：共有人同意看 consents，說明書看 propertyDisclosure，合約看案件狀態與合約詳情。 */
function documentsOf(c: CaseRec): DocumentFacts[] {
  const out: DocumentFacts[] = [];
  const rec = CONTRACTS.find((k) => k.case === c.code);
  const subject = (state: DocumentSubjectFacts['state'], deliveredOn: string | null = null): DocumentSubjectFacts => ({ state, contentReady: true, deliveredOn });
  const beyondSigning = ['active', 'move_out', 'settling', 'closed', 'terminated', 'expired'].includes(c.state);
  for (const requirement of BUSINESS_DEFINITIONS[c.kind].documents) {
    const key = requirement.key;
    const completionMethod = 'online' as const;
    let s: DocumentSubjectFacts | null = null;
    if (requirement.documentType === 'co_owner_consent') {
      if (c.consents) s = subject(c.consents.every((x) => x.status === 'signed') ? 'completed' : 'draft');
    } else if (requirement.documentType === 'property_disclosure') {
      if (c.kind === 'lease' && c.propertyDisclosure) s = subject('completed');
    } else if (requirement.documentType === 'lessor_notice') {
      if (c.kind === 'sublease' && c.lessorNotice?.notifiedOn) s = subject('completed');
    } else if (requirement.documentType === 'sublease_consent') {
      const item = rec?.checklist.find((i) => i.requirementKey === key);
      if (item?.status === 'done') s = subject('completed');
      else if (beyondSigning) s = subject('completed');
    } else if (c.step >= 3 && c.state !== 'aborted') {
      if (c.state === 'signing') s = subject('signing', c.delivery?.deliveredOn ?? null);
      else if (beyondSigning) s = subject('completed', c.delivery?.deliveredOn ?? null);
      else s = subject('draft', c.delivery?.deliveredOn ?? null);
    }
    out.push({ requirementKey: key, completionMethod, subject: s });
  }
  return out.filter((d) => d.subject !== null || d.requirementKey.endsWith('.contract'));
}

function factsOf(c: CaseRec): CaseFacts {
  const conditions = conditionsOf(c);
  const need = caseModel.requirementsOf(c.kind, conditions);
  const action = c.awaiting?.kind === 'host' ? c.awaiting.action : undefined;
  const partySeats = need.seats.filter((s) => s.step === 'parties').map((s) => s.relation);
  // 資料寫「確認當事人」「補次承租人資料」時，對應的席位還沒填好。
  const unfilled = action === 'confirm_parties' ? partySeats.slice(0, 1) : action === 'complete_party_info' ? ['lessee'] : [];
  const lesseeKnown = c.kind === 'lease' ? c.lessee !== null : c.kind === 'sublease' ? c.sublessee !== null : true;
  return {
    caseKind: c.kind,
    state: c.state,
    conditions,
    targetCount: c.units.length,
    filledSeats: partySeats.filter((r) => !unfilled.includes(r) && (r !== 'lessee' || lesseeKnown)),
    authorityConfirmed: !(c.awaiting?.kind === 'org' && c.awaiting.action === 'provide_authorization'),
    prerequisites: c.links.map((l) => {
      const pre = caseOf(l.prerequisite);
      return { link: l.kind, effective: inForce(pre) && c.units.every((u) => pre.units.includes(u)) };
    }),
    documents: documentsOf(c),
  };
}

describe('資料檔對照 case-model（#855）', () => {
  it('合約名稱：業務定義的標題就是 586 定案的法定文件名', () => {
    expect(CONTRACT_NAMES).toEqual({
      lease: '住宅租賃契約書',
      master_lease: '住宅包租契約書',
      sublease: '住宅轉租契約書',
      management: '租賃住宅委託管理契約書',
      letting_mandate: '房屋委託租賃契約書',
    });
  });

  it('每件案件的狀態是它的業務允許的狀態；標的符合業務的標的規則', () => {
    for (const c of cases) {
      expect(caseModel.statesOf(c.kind), c.code).toContain(c.state);
      expect(caseModel.checkTargets(c.kind, targetsOf(c)), c.code).toBeNull();
    }
  });

  it('骨幹步驟：資料寫的 step 等於 deriveSpineStep 推導的步驟', () => {
    for (const c of cases) expect(SPINE_NUMBER[caseModel.deriveSpineStep(factsOf(c))], c.code).toBe(c.step);
  });

  it('簽署中或草稿：deriveContractingState 的結果等於資料寫的狀態', () => {
    for (const c of cases.filter((x) => x.state === 'draft' || x.state === 'signing')) expect(caseModel.deriveContractingState(factsOf(c)), c.code).toBe(c.state);
  });

  it('被擋住：沒有案件被前提擋住；資料有每一條必要的前提關係，也沒有多的', () => {
    for (const c of cases) {
      expect(caseModel.deriveBlockers(factsOf(c)), c.code).toEqual([]);
      const required = caseModel.requirementsOf(c.kind, conditionsOf(c)).prerequisites.map((p) => p.link).sort();
      expect(c.links.map((l) => l.kind).sort(), c.code).toEqual(required);
    }
  });

  it('能否生效：簽署中與草稿都不能；進行中以後的案件，必要項目都有證據', () => {
    for (const c of cases) {
      const facts = factsOf(c);
      if (c.state === 'aborted') continue;
      const check = caseModel.checkActivation({ ...facts, state: 'signing' });
      if (c.state === 'draft' || c.state === 'signing') {
        expect(check.canActivate, c.code).toBe(false);
        expect(check.outstanding.length, c.code).toBeGreaterThan(0);
      } else expect(check, c.code).toEqual({ canActivate: true, outstanding: [] });
    }
  });

  it('條件：共有人同意與不動產說明書的有無，和業務要求的文件項目一致', () => {
    for (const c of cases) {
      const keys = caseModel.requirementsOf(c.kind, conditionsOf(c)).documents.map((d) => d.key);
      expect(keys.includes(`${c.kind}.co_owner_consent`), c.code).toBe((c.consents?.length ?? 0) > 0);
      if (c.kind === 'lease') expect(keys.includes('lease.property_disclosure'), c.code).toBe(c.propertyDisclosure !== undefined);
    }
  });

  it('申請：有申請的業務才有 fromRequest，申請種類與業務定義一致', () => {
    for (const c of cases) {
      const need = caseModel.requirementsOf(c.kind, conditionsOf(c)).request;
      if (need === null) expect(c.fromRequest, c.code).toBeUndefined();
      else expect(REQUESTS.find((r) => r.code === c.fromRequest)?.kind, c.code).toBe(need);
    }
  });

  it('主辦組織的業別：通過核對的業別包含業務要求的業別', () => {
    for (const c of cases) {
      const license = caseModel.requirementsOf(c.kind, conditionsOf(c)).hostLicense;
      if (license !== null) expect(orgOf(c.host).capabilities.map((x) => LICENSE_OF[x]), c.code).toContain(license);
    }
  });

  it('合約詳情的文件項目：key、必要與否、步驟與狀態都等於推導的結果', () => {
    for (const k of CONTRACTS) {
      const c = caseOf(k.case);
      const items = caseModel.deriveDocumentItems(factsOf(c), NOW);
      for (const row of k.checklist) {
        const item = items.find((i) => i.requirementKey === row.requirementKey);
        expect(item, `${k.case} 沒有推導出 ${row.requirementKey}`).toBeDefined();
        expect({ status: item!.status, required: item!.required, step: item!.step, documentType: item!.documentType }, `${k.case} ${row.requirementKey}`).toEqual({
          status: row.status, required: row.required, step: row.step, documentType: row.documentType,
        });
      }
    }
  });

  it('審閱期：交付日加可簽日符合 my-todo 的規則；準備中的合約狀態符合規格', () => {
    expect(getRule('review-period').deadline).toMatchObject({ value: 3, unit: 'day', bound: 'min' });
    for (const c of cases) if (c.delivery) expect(reviewSignableOn(c.delivery.deliveredOn!), c.code).toBe(c.delivery.signableOn);
    const statusOf = (code: CaseCode, key: string) => caseModel.deriveDocumentItems(factsOf(caseOf(code)), NOW).find((i) => i.requirementKey === key)!;
    expect(statusOf('M-03', 'management.contract')).toMatchObject({ status: 'in_review', reason: { type: 'signable_on', date: '2026-12-20' } });
    expect(statusOf('L-03', 'lease.contract')).toMatchObject({ status: 'todo', reason: { type: 'not_delivered' } });
    expect(statusOf('S-03', 'sublease.contract').status).toBe('ready');
    expect(statusOf('L-04', 'lease.contract').status).toBe('signing');
    expect(statusOf('P-04', 'master_lease.contract').status).toBe('signing');
  });

  it('出租方式：每個租賃單位的出租方式等於屋主清單的推導', () => {
    // RE-03 依租賃單位：只有 0004 房有生效的委託租賃（R-05b），0001 的 R-06b 已到期。
    const expected: Partial<Record<PropertyCode | UnitCode, string | null>> = {
      'RE-03/0001': 'management_only', 'RE-03/0002': 'management_only', 'RE-03/0003': 'management_only', 'RE-03/0004': 'letting_and_management',
      'RE-01': 'self', 'RE-02': null, 'RE-04': null, 'RE-05': 'letting_and_management',
      'RE-06': 'letting_only', 'RE-07': 'management_only', 'RE-08': 'self', 'RE-09': null, 'RE-10': 'master_lease',
      'RE-11': 'master_lease', 'RE-12': null, 'RE-13': null, 'RE-14': null, 'RE-15': null, 'RE-16': 'management_only', 'RE-17': 'letting_only',
    };
    for (const p of properties) {
      for (const unit of p.units) {
        const ownerCases: OwnerCaseFacts[] = cases
          .filter((c) => c.kind !== 'sublease' && c.units.includes(unit.code))
          .map((c) => ({ ...factsOf(c), caseId: c.code, rentalUnitIds: c.units, hostOrgName: orgOf(c.host).name, termStart: c.termStart ?? null, termEnd: c.termEnd ?? null }));
        const view = caseModel.deriveOwnerUnitView({ rentalUnitId: unit.code, cases: ownerCases, subleases: [] }, NOW);
        const want = unit.code in expected ? expected[unit.code] : expected[p.code];
        if (unit.code in expected || p.code in expected) expect(view.rentalMode, unit.code).toBe(want);
      }
    }
  });

  it('刊登資格：公開中的刊登都有資格；已下架的刊登現在沒有資格；經紀人的指定與規則一致', () => {
    for (const l of LISTINGS) {
      const unitCases: ListingCaseFacts[] = cases
        .filter((c) => c.units.includes(l.unit))
        .map((c) => ({ caseId: c.code, caseKind: c.kind, state: c.state, termEnd: c.termEnd ?? null, hostOrgId: c.host, rentalUnitIds: c.units }));
      const result = caseModel.deriveListingEligibility(
        {
          orgId: l.lister,
          rentalUnitId: l.unit,
          propertyVerified: true,
          archived: false,
          ownedByOrg: propertyOf(l.unit).org === l.lister,
          verifiedLicenses: orgOf(l.lister).capabilities.map((x) => LICENSE_OF[x]),
          cases: unitCases,
        },
        NOW,
      );
      if (l.status === 'public') {
        expect(result, l.code).toMatchObject({ eligible: true });
        if (result.eligible) expect(result.requiresDesignatedBroker, l.code).toBe('designatedBroker' in l);
      } else {
        expect(result.eligible, l.code).toBe(false);
      }
    }
  });

  it('已下架刊登的原因：租賃案件生效後是「租賃單位已出租」，委託租賃到期後是「沒有刊登權」', () => {
    const reasonOf = (code: string) => {
      const l = LISTINGS.find((x) => x.code === code)!;
      const unitCases: ListingCaseFacts[] = cases.filter((c) => c.units.includes(l.unit)).map((c) => ({ caseId: c.code, caseKind: c.kind, state: c.state, termEnd: c.termEnd ?? null, hostOrgId: c.host, rentalUnitIds: c.units }));
      const r = caseModel.deriveListingEligibility({ orgId: l.lister, rentalUnitId: l.unit, propertyVerified: true, archived: false, ownedByOrg: false, verifiedLicenses: orgOf(l.lister).capabilities.map((x) => LICENSE_OF[x]), cases: unitCases }, NOW);
      return r.eligible ? null : r.reason;
    };
    expect([reasonOf('LS-06'), reasonOf('LS-07'), reasonOf('LS-08')]).toEqual(['unit_leased', 'unit_leased', 'no_listing_right']);
  });

  it('轉租通知期限：S-05 生效 30 日內要書面通知出租人；沒有記錄時用紙本', () => {
    const s05 = caseOf('S-05');
    expect(s05.kind === 'sublease' && s05.lessorNotice).toBeTruthy();
    if (s05.kind !== 'sublease' || !s05.lessorNotice) return;
    const notice = deriveSubleaseNotice({ effectiveOn: s05.lessorNotice.effectiveOn, notifiedOn: s05.lessorNotice.notifiedOn ?? null, lessorAcceptsElectronic: s05.lessorNotice.lessorAcceptsElectronic ?? null }, NOW);
    expect(notice).toEqual({ state: 'pending', dueOn: '2026-12-31', channel: 'paper' });
    expect(getRule('sublease-notify-lessor').deadline).toMatchObject({ value: 30, unit: 'day' });
    // 生效中的轉租案件都有通知紀錄欄位，結束的案件不需要
    for (const c of cases) if (c.kind === 'sublease') expect(c.lessorNotice !== undefined, c.code).toBe(c.state === 'active');
  });

  it('帳務的天數和 my-todo 的規則相容：代收交付天數不超過 30 日', () => {
    const rule = getRule('collected-funds-handover');
    expect(rule.deadline).toMatchObject({ value: 30, bound: 'max' });
    expect(COLLECTION_DELIVERY_DAYS).toBeLessThanOrEqual(30);
    expect(RECEIVABLES.length).toBeGreaterThan(0);
  });

  it('資料用到的案件種類都有業務定義', () => {
    for (const kind of new Set(cases.map((c) => c.kind))) expect(Object.keys(BUSINESS_DEFINITIONS)).toContain(kind satisfies CaseKind);
  });
});

// 已知差異（規則和規格 4 的驗收不一致，資料沒有為此改動）：
// 1. 押金結算：my-todo 的預設是點交後 7 日，規格 4.1 把 L-06d 放進「期限將到」（結算期限 30 日）。
//    組織得覆寫天數與窗口，資料用覆寫（views.ts 的 SOON_WINDOW_OVERRIDES），沒有改規則。
// 2. 租金寬限：my-todo 的預設是 3 日，規格是 5 日。寬限天數由組織設定，資料寫 5 日。
// 3. 修繕：my-todo 預設 7 日排定，規格 4.1 要 RP-05 開了 14 天仍在「輪到我」。修繕待辦不帶截止日，沿用規格。
