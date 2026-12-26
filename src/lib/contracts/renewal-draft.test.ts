import { describe, expect, it } from 'vitest';
import { OPTIONAL_CLAUSES } from '../clause-library';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from '../lease-notice/annex-fixtures';
import type { LeaseContractFields } from '../types';
import { addDays, carryOverRenewalFields, renewalDefaultTerm, RENEWAL_START_RULES, renewalSourceContinuesUntil, renewalStartIssue, renewalStartLocked, renewalStartPassedWhileSigning, RENEWAL_KEY_SOURCE, RENEWAL_NOT_CARRIED_KEYS } from './renewal-draft';

// 續約草稿帶入上一份契約（#1474）的純函式。資料庫與 route 的行為在 src/app/api/cases/case-renewal-carry-over.route.test.ts。

describe('renewalDefaultTerm：租期接在上一份之後', () => {
  it.each([
    ['整年', '2026-01-01', '2026-12-31', '2027-01-01', '2027-12-31'],
    ['整月：6 個月', '2026-03-01', '2026-08-31', '2026-09-01', '2027-02-28'],
    ['整月：從月中起算', '2026-01-15', '2026-07-14', '2026-07-15', '2027-01-14'],
    ['整月：1 個月', '2026-02-01', '2026-02-28', '2026-03-01', '2026-03-31'],
    ['整月：跨閏年，上一份含 2 月 29 日', '2027-03-01', '2028-02-29', '2028-03-01', '2029-02-28'],
    ['整月：新約跨閏年', '2027-09-01', '2028-08-31', '2028-09-01', '2029-08-31'],
    // 民法第 121 條第 2 項：最後之月沒有相當日時，以該月月底為末日
    ['整月：8 月 31 日起 6 個月，末日是 2 月月底', '2026-08-31', '2027-02-28', '2027-03-01', '2027-08-31'],
    ['整月：1 月 31 日起 1 個月，末日是 2 月月底', '2026-01-31', '2026-02-28', '2026-03-01', '2026-03-31'],
    ['整月：閏日起算 1 年，末日是隔年 2 月月底', '2028-02-29', '2029-02-28', '2029-03-01', '2030-02-28'],
    ['整月：閏年 2 月底的末日是 2 月 29 日', '2027-08-31', '2028-02-29', '2028-03-01', '2028-08-31'],
    ['非整月：1 月 31 日到 2 月 27 日是 28 天，不是 1 個月', '2026-01-31', '2026-02-27', '2026-02-28', '2026-03-27'],
    ['非整月：45 天', '2026-01-01', '2026-02-14', '2026-02-15', '2026-03-31'],
    ['非整月：跨閏年的天數照算', '2027-12-15', '2028-03-10', '2028-03-11', '2028-06-05'],
    ['非整月：40 天', '2026-06-01', '2026-07-10', '2026-07-11', '2026-08-19'],
    ['一天', '2026-05-05', '2026-05-05', '2026-05-06', '2026-05-06'],
  ])('%s：%s 到 %s，新約 %s 到 %s', (_name, start, end, nextStart, nextEnd) => {
    const term = renewalDefaultTerm({ startDate: start, endDate: end });
    expect(term).toEqual({ startDate: nextStart, endDate: nextEnd });
  });

  it('起迄日不是有效日期、迄日早於起日：不預設，回 null', () => {
    expect(renewalDefaultTerm({ startDate: '', endDate: '2026-12-31' })).toBeNull();
    expect(renewalDefaultTerm({ startDate: '2026-01-01', endDate: 'x' })).toBeNull();
    expect(renewalDefaultTerm({ startDate: '2026-12-31', endDate: '2026-01-01' })).toBeNull();
    expect(renewalDefaultTerm({ startDate: '2026-02-30', endDate: '2026-12-31' })).toBeNull();
  });
});

describe('renewalStartLocked：存檔當天不晚於來源案件迄日才鎖起日', () => {
  it('存檔當天在迄日當天或之前（到期前簽）：鎖住，起日是迄日的次日', () => {
    expect(renewalStartLocked('2026-12-30', '2026-12-31')).toBe('2027-01-01');
    expect(renewalStartLocked('2026-12-31', '2026-12-31')).toBe('2027-01-01');
  });
  it('存檔當天在迄日之後（到期後才補簽）：不鎖', () => {
    expect(renewalStartLocked('2027-01-01', '2026-12-31')).toBeNull();
  });
  it('來源案件沒有迄日、迄日不是有效日期：不鎖', () => {
    expect(renewalStartLocked('2026-12-30', null)).toBeNull();
    expect(renewalStartLocked('2026-12-30', '2026-02-30')).toBeNull();
  });
});

const previous: LeaseContractFields = {
  routing: { caseKind: 'lease', businessType: 'self_managed', brokerMediated: false },
  landlordName: '舊的出租人名稱',
  landlordEmail: 'old-landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  propertyName: '舊物件名',
  propertyAddress: '舊地址',
  propertyType: '舊類型',
  propertySize: 11,
  rent: 25000,
  deposit: 60000,
  startDate: '2026-01-01',
  endDate: '2026-12-31',
  payDay: 10,
  extra: '禁止養寵物',
  templateId: 'lease',
  templateVersion: 1,
  clauses: [],
  equipmentAnnex: [{ id: 'old' } as never],
  rightsScope: { kind: 'share', num: 1, den: 2 },
  partyB: { phone: '0912', mailingAddress: '台北市' },
  reviewDeliveredOn: '2026-01-02',
  reviewDeliveredAt: '2026-01-02T00:00:00Z',
  review_delivered_on: '2026-01-02',
  review_delivered_at: '2026-01-02T00:00:00Z',
  futureField: '日後新增的欄位',
} as unknown as LeaseContractFields;

const base: LeaseContractFields = {
  routing: { caseKind: 'lease', businessType: 'self_managed', brokerMediated: false },
  landlordName: '核對過的姓名',
  landlordEmail: 'lessor@example.com',
  tenantName: '',
  tenantEmail: '',
  propertyName: '新物件名',
  propertyAddress: '新地址',
  propertyType: '新類型',
  propertySize: 22,
  rent: 20000,
  deposit: 40000,
  startDate: '',
  endDate: '',
  payDay: 5,
  extra: '',
  templateId: 'lease',
  templateVersion: 9,
  clauses: [],
  equipmentAnnex: [{ id: 'new' } as never],
  rightsScope: { kind: 'whole' },
  newOnlyField: '新範本才有',
} as unknown as LeaseContractFields;

describe('renewalStartIssue：送簽前檢查續約的起日（#1475）', () => {
  const termEnd = '2026-12-31';
  /** 上限的天數只讀設定（RENEWAL_START_RULES），測試不另寫一次。使用者改上限時只改一處。 */
  const MAX = RENEWAL_START_RULES.lateStartMaxDaysAfterSend;
  const plus = (date: string, days: number) => addDays(date, days);
  const issue = (startDate: string, sendDay: string, rules?: { lateStartMaxDaysAfterSend: number }) => renewalStartIssue({ startDate, sourceTermEnd: termEnd, sendDay }, rules)?.code ?? null;

  it.each([
    ['起日早於迄日', '2026-12-01', '2026-12-10', 'renewal_term_overlaps'],
    ['起日等於迄日', '2026-12-31', '2026-12-10', 'renewal_term_overlaps'],
    ['到期後送簽，起日仍等於迄日', '2026-12-31', '2027-01-05', 'renewal_term_overlaps'],
    ['到期前送簽，起日是迄日的次日', '2027-01-01', '2026-12-10', null],
    ['迄日當天送簽算到期前，起日是次日', '2027-01-01', '2026-12-31', null],
    ['到期前送簽，起日晚於迄日的次日', '2027-01-02', '2026-12-10', 'renewal_term_gap'],
    ['迄日當天送簽，起日晚於次日', '2027-02-01', '2026-12-31', 'renewal_term_gap'],
    ['到期後送簽，起日是迄日的次日', '2027-01-01', '2027-03-10', null],
    [`到期後送簽，起日是送簽後第 ${MAX} 日（上限當天）`, plus('2027-01-10', MAX), '2027-01-10', null],
    [`到期後送簽，起日是送簽後第 ${MAX + 1} 日`, plus('2027-01-10', MAX + 1), '2027-01-10', 'renewal_start_too_late'],
  ])('%s：起日 %s、送簽 %s → %s', (_name, startDate, sendDay, code) => {
    expect(issue(startDate, sendDay)).toBe(code);
  });

  it('上限只寫在 RENEWAL_START_RULES 一處：改設定值，檢查的結果跟著變', () => {
    const start = plus('2027-01-10', MAX);
    expect(issue(start, '2027-01-10')).toBeNull();
    expect(issue(start, '2027-01-10', { lateStartMaxDaysAfterSend: MAX - 1 })).toBe('renewal_start_too_late');
    expect(issue(plus(start, 10), '2027-01-10')).toBe('renewal_start_too_late');
    expect(issue(plus(start, 10), '2027-01-10', { lateStartMaxDaysAfterSend: MAX + 10 })).toBeNull();
  });

  it('擋下時帶允許的範圍，畫面用來說明', () => {
    expect(renewalStartIssue({ startDate: plus('2027-01-10', MAX + 1), sourceTermEnd: termEnd, sendDay: '2027-01-10' })).toEqual({ code: 'renewal_start_too_late', earliest: '2027-01-01', latest: plus('2027-01-10', MAX) });
    expect(renewalStartIssue({ startDate: '2027-01-02', sourceTermEnd: termEnd, sendDay: '2026-12-10' })).toEqual({ code: 'renewal_term_gap', earliest: '2027-01-01', latest: '2027-01-01' });
    expect(renewalStartIssue({ startDate: '2026-12-31', sourceTermEnd: termEnd, sendDay: '2026-12-10' })).toEqual({ code: 'renewal_term_overlaps', earliest: '2027-01-01', latest: '2027-01-01' });
  });

  // 日期的邊界：跨月底與 2 月 29 日。這幾案驗日期的加減，上限固定帶 31 日，數字才寫得出來
  const fixed = { lateStartMaxDaysAfterSend: 31 };
  it.each([
    ['迄日 2028-01-31：次日是 2 月 1 日', '2028-01-31', '2028-02-01', '2028-01-20', null, '2028-02-01', '2028-02-01'],
    ['迄日 2028-02-28（閏年）：次日是 2 月 29 日，到期前起日不是 29 日就擋', '2028-02-28', '2028-03-01', '2028-02-20', 'renewal_term_gap', '2028-02-29', '2028-02-29'],
    ['迄日 2027-02-28（平年）：次日是 3 月 1 日', '2027-02-28', '2027-03-01', '2027-02-20', null, '2027-03-01', '2027-03-01'],
    ['迄日 2028-01-31、送簽 2028-02-10：送簽加 31 日跨過 2 月 29 日到 3 月 12 日', '2028-01-31', '2028-03-12', '2028-02-10', null, '2028-02-01', '2028-03-12'],
    ['同上，起日 3 月 13 日超過上限', '2028-01-31', '2028-03-13', '2028-02-10', 'renewal_start_too_late', '2028-02-01', '2028-03-12'],
  ])('%s', (_name, sourceTermEnd, startDate, sendDay, code, earliest, latest) => {
    const result = renewalStartIssue({ startDate, sourceTermEnd, sendDay }, fixed);
    expect(result?.code ?? null).toBe(code);
    if (result) expect([result.earliest, result.latest]).toEqual([earliest, latest]);
    // 不擋的情況，另用一個一定過頭的起日確認允許範圍的兩端
    if (!result) expect(renewalStartIssue({ startDate: '2099-01-01', sourceTermEnd, sendDay }, fixed)).toMatchObject({ earliest, latest });
  });

  it('起日沒填或格式不對、來源案件沒有迄日：不判（缺漏由必填檢查擋下）', () => {
    expect(issue('', '2026-12-10')).toBeNull();
    expect(issue('2027-13-01', '2026-12-10')).toBeNull();
    expect(renewalStartIssue({ startDate: '2027-01-01', sourceTermEnd: null, sendDay: '2026-12-10' })).toBeNull();
  });
});

describe('renewalSourceContinuesUntil 與 renewalStartPassedWhileSigning（#1475）', () => {
  it('來源契約照舊條件延續到新契約起日的前一日；起日沒填或不晚於迄日時是 null', () => {
    expect(renewalSourceContinuesUntil('2027-01-01', '2026-12-31')).toBe('2026-12-31');
    expect(renewalSourceContinuesUntil('2027-02-15', '2026-12-31')).toBe('2027-02-14');
    expect(renewalSourceContinuesUntil('', '2026-12-31')).toBeNull();
    expect(renewalSourceContinuesUntil('2026-12-31', '2026-12-31')).toBeNull();
    expect(renewalSourceContinuesUntil('2027-01-01', null)).toBeNull();
  });

  it('簽署中而起租日已經過了才提醒：起租日當天還不算過', () => {
    expect(renewalStartPassedWhileSigning({ signing: true, startDate: '2027-01-01', today: '2027-01-02' })).toBe(true);
    expect(renewalStartPassedWhileSigning({ signing: true, startDate: '2027-01-01', today: '2027-01-01' })).toBe(false);
    expect(renewalStartPassedWhileSigning({ signing: false, startDate: '2027-01-01', today: '2027-01-02' })).toBe(false);
    expect(renewalStartPassedWhileSigning({ signing: true, startDate: '', today: '2027-01-02' })).toBe(false);
  });
});

describe('carryOverRenewalFields：以新草稿為底，蓋上上一份的值', () => {
  it('上一份的起迄日算不出來時，租期留新草稿的值', () => {
    const bad = { ...previous, startDate: '', endDate: '' };
    expect(carryOverRenewalFields({ ...base, startDate: 'X', endDate: 'Y' }, bad)).toMatchObject({ startDate: 'X', endDate: 'Y' });
  });

  const result = carryOverRenewalFields(base, previous) as unknown as Record<string, unknown>;

  it('當事人與條件用上一份的值', () => {
    expect(result).toMatchObject({ tenantName: '王租客', tenantEmail: 'tenant@example.com', rent: 25000, deposit: 60000, payDay: 10, extra: '禁止養寵物', partyB: { phone: '0912', mailingAddress: '台北市' } });
  });

  it('平台帶入的欄位留新草稿的值：出租人、房子的標示、權利範圍、設備附件、範本版本、分流條件', () => {
    expect(result).toMatchObject({
      landlordName: '核對過的姓名',
      landlordEmail: 'lessor@example.com',
      propertyName: '新物件名',
      propertyAddress: '新地址',
      propertyType: '新類型',
      propertySize: 22,
      rightsScope: { kind: 'whole' },
      equipmentAnnex: [{ id: 'new' }],
      templateVersion: 9,
    });
  });

  it('租期、審閱交付日不帶入：租期是接在上一份之後的預設值，不是上一份的起迄日；交付日四個鍵都沒有', () => {
    expect(result.startDate).toBe('2027-01-01');
    expect(result.endDate).toBe('2027-12-31');
    for (const key of ['reviewDeliveredOn', 'reviewDeliveredAt', 'review_delivered_on', 'review_delivered_at']) expect(key in result).toBe(false);
  });

  it('上一份沒有的新欄位維持新草稿的預設值；上一份有、新草稿沒有的欄位照帶（不逐欄列舉，新增欄位不漏）', () => {
    expect(result.newOnlyField).toBe('新範本才有');
    expect(result.futureField).toBe('日後新增的欄位');
  });

  it('不改傳入的物件', () => {
    expect(previous.rent).toBe(25000);
    expect(base.tenantName).toBe('');
  });

  it('不帶入的鍵清單包含平台帶入與審閱交付日', () => {
    for (const key of ['premises', 'landlordName', 'landlordEmail', 'propertyName', 'propertyAddress', 'propertyType', 'propertySize', 'rightsScope', 'equipmentAnnex', 'startDate', 'endDate', 'reviewDeliveredOn']) {
      expect(RENEWAL_NOT_CARRIED_KEYS).toContain(key);
    }
  });
});

describe('carryOverRenewalFields：登記標示（premises）取新草稿的，不取上一份的（#1474、#1481）', () => {
  const oldMark = { landSection: '舊段', landLotNos: '1' };
  const newMark = { landSection: '新段', landLotNos: '2' };
  const run = (b: Record<string, unknown>, p: Record<string, unknown>) =>
    carryOverRenewalFields({ ...base, ...b } as unknown as LeaseContractFields, { ...previous, ...p } as unknown as LeaseContractFields) as unknown as Record<string, unknown>;

  it('上一份與新草稿都有：結果是新草稿的', () => {
    expect(run({ premises: newMark }, { premises: oldMark }).premises).toEqual(newMark);
  });

  it('上一份有、新草稿沒有（物件現在沒有登記標示）：結果沒有 premises 鍵', () => {
    expect('premises' in run({}, { premises: oldMark })).toBe(false);
  });

  it('上一份沒有（改版前簽的）、新草稿有：結果是新草稿的', () => {
    expect(run({ premises: newMark }, {}).premises).toEqual(newMark);
  });
});

describe('carryOverRenewalFields：租賃標的與當事人聯絡資料的新鍵逐一分類（#1337）', () => {
  const premisesTerms = { scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20, parkingUse: 'night', otherNote: '另有儲藏室', encumbrance: 'yes', encumbranceKind: '抵押權', seizure: 'yes' };
  const lessor = { kind: 'person', registeredAddress: '舊的出租人戶籍地址', mailingAddress: '舊的出租人通訊地址', phone: '0911000111' };
  const result = carryOverRenewalFields(
    { ...base, propertyBuildingNo: '新建號-000' } as unknown as LeaseContractFields,
    { ...previous, propertyBuildingNo: '舊建號-000', premisesTerms, partyA: lessor, partyB: { kind: 'company', registeredAddress: '承租人地址', mailingAddress: '承租人通訊', phone: '0922000222' } } as unknown as LeaseContractFields,
  ) as unknown as Record<string, unknown>;

  it('專有部分建號取新草稿的：記在不動產上，契約從不動產帶入，同門牌地址的規則', () => {
    expect(result.propertyBuildingNo).toBe('新建號-000');
    expect(RENEWAL_KEY_SOURCE.propertyBuildingNo).toBe('new_draft');
  });

  it('有無他項權利與查封每次重新確認，不帶入；租賃範圍、車位使用時間、其他是雙方約定的條件，帶上一份的值', () => {
    expect(result.premisesTerms).toEqual({ scope: 'part', partFloor: '3', partRoomKind: 'rooms', partRooms: 2, partArea: 20, parkingUse: 'night', otherNote: '另有儲藏室' });
    expect(RENEWAL_KEY_SOURCE.premisesTerms).toBe('previous');
  });

  it('位置格局示意圖跟著租賃範圍走：續約沿用上一份的同一張圖，新草稿沒有圖時也帶入', () => {
    const withDiagram = carryOverRenewalFields(base, { ...previous, premisesTerms, layoutDiagramId: '01KDIAGRAM000000000000000A' } as unknown as LeaseContractFields) as unknown as Record<string, unknown>;
    expect(withDiagram.layoutDiagramId).toBe('01KDIAGRAM000000000000000A');
    expect(RENEWAL_KEY_SOURCE.layoutDiagramId).toBe('previous');
    const without = carryOverRenewalFields(base, { ...previous, premisesTerms } as unknown as LeaseContractFields) as unknown as Record<string, unknown>;
    expect('layoutDiagramId' in without).toBe(false);
  });

  it('承租人 Email 空白期間記下的原本 Email（partyBEmail）是存檔的暫存記錄，續約不帶，聯絡資料照舊帶', () => {
    const carried = carryOverRenewalFields(base, { ...previous, partyB: { kind: 'company', registeredAddress: '承租人地址' }, partyBEmail: 'old@example.com', partyBNewItems: ['phone'] } as unknown as LeaseContractFields) as unknown as Record<string, unknown>;
    expect('partyBEmail' in carried).toBe(false);
    expect('partyBNewItems' in carried).toBe(false);
    expect(RENEWAL_KEY_SOURCE.partyBEmail).toBe('new_draft');
    expect(carried.partyB).toMatchObject({ kind: 'company', registeredAddress: '承租人地址' });
  });

  it('附件一與附件三帶上一份的內容，填表日期不帶入，等業者填（#1492）', () => {
    const annexes = { conditionAnnex: FILLED_LEASE_CONDITION_ANNEX, tenantRepairAnnex: { ...FILLED_TENANT_REPAIR_ANNEX, filledOn: '2026-12-24' } };
    const carried = carryOverRenewalFields(base, { ...previous, ...annexes } as unknown as LeaseContractFields);
    expect(FILLED_LEASE_CONDITION_ANNEX.filledOn).not.toBe('');
    expect(carried.conditionAnnex).toEqual({ ...FILLED_LEASE_CONDITION_ANNEX, filledOn: '' });
    expect(carried.tenantRepairAnnex).toEqual({ ...FILLED_TENANT_REPAIR_ANNEX, filledOn: '' });
    expect([RENEWAL_KEY_SOURCE.conditionAnnex, RENEWAL_KEY_SOURCE.tenantRepairAnnex]).toEqual(['previous', 'previous']);
    // 上一份的內容不被就地改寫
    expect(annexes.tenantRepairAnnex.filledOn).toBe('2026-12-24');
    const without = carryOverRenewalFields(base, previous);
    for (const key of ['conditionAnnex', 'tenantRepairAnnex']) expect(without).not.toHaveProperty(key);
  });

  it('上一份的 premisesTerms 只有要重新確認的項目時，草稿沒有這個鍵', () => {
    const only = carryOverRenewalFields(base, { ...previous, premisesTerms: { encumbrance: 'no', seizure: 'no' } } as unknown as LeaseContractFields) as unknown as Record<string, unknown>;
    expect('premisesTerms' in only).toBe(false);
  });

  it('出租人與承租人的聯絡資料都帶上一份的：續約的出租人是同一位屋主，承租人必須和來源案件相同（不同時送簽被擋下）', () => {
    expect(result.partyA).toEqual(lessor);
    expect(RENEWAL_KEY_SOURCE.partyA).toBe('previous');
    expect(RENEWAL_KEY_SOURCE.partyB).toBe('previous');
    expect(result.partyB).toMatchObject({ kind: 'company', registeredAddress: '承租人地址' });
  });
});

describe('carryOverRenewalFields：選用條款', () => {
  const pet = OPTIONAL_CLAUSES.find((c) => c.id === 'pet')!;
  const utilities = OPTIONAL_CLAUSES.find((c) => c.id === 'utilities')!;
  // 上一份勾了平台的兩條：寵物（快照是舊版）、費用（快照是最新版），另有一條平台已經下架的條款
  const oldPet = { ...pet, version: pet.version - 1, body: '舊版的寵物條文（甲方、乙方）' };
  const retired = { id: 'retired-by-platform', title: '已下架的條款', body: '平台已經沒有這一條', version: 1 };
  const result = carryOverRenewalFields({ ...base, clauses: [] }, { ...previous, clauses: [oldPet, { ...utilities }, retired] } as LeaseContractFields);

  it('草稿的條款編號和上一份相同，順序也相同', () => {
    expect(result.clauses?.map((c) => c.id)).toEqual(['pet', 'utilities', 'retired-by-platform']);
  });

  it('條文取平台最新版，不是上一份存的舊快照', () => {
    const clauses = result.clauses!;
    expect(clauses[0]).toEqual({ ...pet });
    expect(clauses[0].body).not.toContain('舊版');
    expect(clauses[0].version).toBe(pet.version);
    expect(clauses[1]).toEqual({ ...utilities });
  });

  it('平台已下架的條款原樣保留', () => {
    expect(result.clauses![2]).toEqual(retired);
  });

  it('上一份沒有條款快照（舊合約）時，草稿的條款維持新草稿的值', () => {
    const noClauses = { ...previous } as Record<string, unknown>;
    delete noClauses.clauses;
    expect(carryOverRenewalFields({ ...base, clauses: [] }, noClauses as unknown as LeaseContractFields).clauses).toEqual([]);
  });
});
