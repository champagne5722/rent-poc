import { describe, expect, it } from 'vitest';
import {
  applyManagementNoticeInput,
  applyPlatformManagementData,
  managementNoticeInputIssues,
  managementNoticeSendIssues,
} from './management-notice-fields';
import { mandateScopesForItems } from './management-notice';
import { splitSendMissing } from './management-send-missing';
import { NOTICE_FIELDS, NOTICE_FIELDS_V5, NOTICE_ITEMS, filledManagementAnnex } from './management-notice-fixtures';
import type { ManagementContractFields } from './types';

// 委託管理範本 v3 的欄位檢核與寫入（MIL-238）。

/** 範本 v3 剛建立的草稿：只有舊欄位，沒有公告欄位。 */
const BARE: ManagementContractFields = {
  mandatorName: '陳屋主',
  mandatorEmail: 'owner@example.com',
  mandataryName: '王建國',
  mandataryEmail: 'wang@beichen.example.com',
  termStart: '2027-01-01',
  termEnd: '2027-12-31',
  feeMode: 'monthly_fixed',
  feeValue: 3000,
  extra: '',
  templateId: 'management-agreement',
  templateVersion: 3,
  clauses: [],
};

describe('委託人的電子通知同意（#1321）', () => {
  const legacy = { ...NOTICE_FIELDS, managementTerms: { ...NOTICE_FIELDS.managementTerms, electronicNotice: { mandator: { email: true, platform: true }, mandatary: { email: true, platform: false } } } };

  it('業者代勾的舊勾選不算委託人選過：送簽前列一項，緊接在委託人的聯絡資料之後', () => {
    expect(managementNoticeSendIssues(legacy, NOTICE_ITEMS)).toEqual(['委託人的電子通知同意']);
    const issues = managementNoticeSendIssues(BARE, NOTICE_ITEMS);
    expect(issues.slice(0, 4)).toEqual(['委託人戶籍地址', '委託人通訊地址', '委託人聯絡電話', '委託人的電子通知同意']);
  });

  it('委託人是代辦帳號：不問這一題，不擋送簽', () => {
    expect(managementNoticeSendIssues({ ...legacy, mandatorEmail: 'owner-01jtest@proxy.invalid' }, NOTICE_ITEMS)).toEqual([]);
  });

  it('同一份缺漏清單分組時，這一項歸給委託人處理', () => {
    expect(splitSendMissing(['委託人的電子通知同意', '報酬給付日'])).toEqual({ practice: ['報酬給付日'], mandator: ['委託人的電子通知同意'] });
  });
});

describe('送簽前的必填檢核', () => {
  it('全部欄位填完：沒有問題', () => {
    expect(managementNoticeSendIssues(NOTICE_FIELDS, NOTICE_ITEMS)).toEqual([]);
    expect(managementNoticeInputIssues(NOTICE_FIELDS)).toEqual([]);
  });

  it('v2 以下的合約不檢查公告欄位', () => {
    expect(managementNoticeSendIssues({ ...BARE, templateVersion: 2 }, NOTICE_ITEMS)).toEqual([]);
    expect(managementNoticeInputIssues({ ...BARE, templateVersion: 2, managementTerms: { reviewDays: 1 } })).toEqual([]);
  });

  it('剛建立的草稿：列出委託人、受託人、管理人員、報酬、項目、標示與現況確認書的缺漏', () => {
    const issues = managementNoticeSendIssues(BARE, NOTICE_ITEMS);
    for (const expected of [
      '委託人戶籍地址',
      '委託人通訊地址',
      '委託人聯絡電話',
      '受託人公司名稱',
      '受託人代表人姓名',
      '受託人統一編號',
      '受託人登記證字號',
      '受託人營業地址',
      '受託人聯絡電話',
      '租賃住宅管理人員姓名',
      '租賃住宅管理人員證書字號',
      '租賃住宅管理人員通訊地址',
      '租賃住宅管理人員聯絡電話',
      '租賃住宅管理人員電子郵件信箱',
      '報酬給付週期',
      '報酬給付日',
      '報酬給付方式',
      '催收租金的期限日數',
      '信義小宅的建號（平台核對後帶入）',
      '信義小宅的權利範圍（平台核對後帶入）',
      '信義小宅有無設定他項權利',
      '信義小宅有無查封登記',
      '信義小宅的委託管理範圍（全部或一部）',
      '現況確認書尚有 12 項未填狀態',
    ]) {
      expect(issues, expected).toContain(expected);
    }
    // 沒勾收租與押金管理時，委託標的清單的收租與押金管理範圍與項目不一致
    expect(issues).toContain('信義小宅的委託範圍與委託管理項目不一致');
  });

  it('沒有帶委託標的清單時不檢查租賃單位的標示', () => {
    const issues = managementNoticeSendIssues(BARE);
    expect(issues.some((i) => i.includes('信義小宅'))).toBe(false);
    expect(issues).toContain('委託人戶籍地址');
  });

  it('轉帳要有金融機構、戶名與帳號，其他方式要有說明', () => {
    const terms = { ...NOTICE_FIELDS.managementTerms, feePayMethods: ['transfer' as const, 'other' as const], feeBankName: '', feeAccountName: '', feeAccountNo: '', feeOtherNote: '' };
    const issues = managementNoticeSendIssues({ ...NOTICE_FIELDS, managementTerms: terms }, NOTICE_ITEMS);
    expect(issues).toEqual(['報酬轉帳的金融機構', '報酬轉帳的戶名', '報酬轉帳的帳號', '報酬給付方式（其他）']);
  });

  it('勾收取租金或押金時，要有交付方式與交付日數', () => {
    const terms = { ...NOTICE_FIELDS.managementTerms, rentDeliveryNote: '', depositDeliveryNote: '', deliveryDays: null };
    const issues = managementNoticeSendIssues({ ...NOTICE_FIELDS, managementTerms: terms }, NOTICE_ITEMS);
    expect(issues).toEqual(['收取租金的交付方式', '收取押金的交付方式', '交付代收款項的期限日數']);
    // 都沒勾就不需要
    const none = { ...terms, optionalItems: [] };
    const scopes = NOTICE_ITEMS.map((i) => ({ ...i, scopes: ['repair' as const, 'handover' as const] }));
    expect(managementNoticeSendIssues({ ...NOTICE_FIELDS, managementTerms: none }, scopes)).toEqual([]);
  });

  it('有設他項權利要填種類，一部委託要填說明', () => {
    const units = {
      ...NOTICE_FIELDS.units,
      '7': { ...NOTICE_FIELDS.units?.['7'], hasEncumbrance: true, encumbranceKinds: '', range: 'part' as const, rangeNote: '' },
    };
    expect(managementNoticeSendIssues({ ...NOTICE_FIELDS, units }, NOTICE_ITEMS)).toEqual(['信義小宅的他項權利種類', '信義小宅的委託管理範圍說明']);
  });

  it('現況確認書有瑕疵的項目沒有備註時擋下', () => {
    const annex = NOTICE_FIELDS.statusAnnex!;
    const rows = annex.rows.map((r) => (r.id === 'fire_safety' ? { ...r, status: 'defect' as const } : r));
    expect(managementNoticeSendIssues({ ...NOTICE_FIELDS, statusAnnex: { ...annex, rows } }, NOTICE_ITEMS)).toEqual([
      '現況確認書「住宅用火災警報器與消防設施」選了「未設置」，請填備註說明',
    ]);
  });
});

describe('委託標的清單的委託範圍與委託管理項目', () => {
  it('固定項目的修繕與點交一定在，收租與押金管理依勾選', () => {
    expect(mandateScopesForItems({})).toEqual(['repair', 'handover']);
    expect(mandateScopesForItems(NOTICE_FIELDS)).toEqual(['rent_collection', 'deposit_management', 'repair', 'handover']);
    expect(mandateScopesForItems({ managementTerms: { optionalItems: ['deposit_collection', 'advance_payment'] } })).toEqual(['repair', 'handover']);
  });

  it('清單的委託範圍與勾選不一致時列出租賃單位', () => {
    const items = [{ ...NOTICE_ITEMS[0], scopes: ['repair' as const] }, NOTICE_ITEMS[1]];
    expect(managementNoticeSendIssues(NOTICE_FIELDS, items)).toEqual(['信義小宅的委託範圍與委託管理項目不一致']);
  });
});

describe('有填的值的格式檢核', () => {
  it('審閱日數至少三日（不得拋棄審閱期間）', () => {
    expect(managementNoticeInputIssues({ ...NOTICE_FIELDS, managementTerms: { reviewDays: 2 } })).toEqual(['審閱日數（至少 3 日）']);
    expect(managementNoticeInputIssues({ ...NOTICE_FIELDS, managementTerms: { reviewDays: 3 } })).toEqual([]);
    expect(managementNoticeInputIssues({ ...NOTICE_FIELDS, managementTerms: { reviewDays: 3.5 } })).toEqual(['審閱日數（至少 3 日）']);
  });

  it('交付日數不得超過三十日，給付日在 1 到 31', () => {
    expect(managementNoticeInputIssues({ ...NOTICE_FIELDS, managementTerms: { deliveryDays: 31 } })).toEqual(['交付代收款項的期限日數（1 到 30 日）']);
    expect(managementNoticeInputIssues({ ...NOTICE_FIELDS, managementTerms: { deliveryDays: 30, feePayDay: 32 } })).toEqual(['報酬給付日（1 到 31）']);
    expect(managementNoticeInputIssues({ ...NOTICE_FIELDS, managementTerms: { feePeriodMonths: 0 } })).toEqual(['報酬給付週期（至少 1 個月）']);
  });

  it('自由填寫的欄位含不得記載的內容時擋下，並說明是哪一點', () => {
    expect(managementNoticeInputIssues({ ...NOTICE_FIELDS, extra: '受託人之廣告僅供參考。' })).toEqual(['其他約定事項（不得記載廣告僅供參考）']);
    expect(managementNoticeInputIssues({ ...NOTICE_FIELDS, extra: '委託人拋棄契約審閱期間，且須繳回契約書。' })).toEqual([
      '其他約定事項（不得記載拋棄契約審閱期間）',
      '其他約定事項（不得記載委託人須繳回契約書）',
    ]);
    const terms = { ...NOTICE_FIELDS.managementTerms, rentDeliveryNote: '本契約之通知僅以電話為之' };
    expect(managementNoticeInputIssues({ ...NOTICE_FIELDS, managementTerms: terms })).toEqual(['收取租金的交付方式（不得記載本契約之通知僅以電話方式為之）']);
    const units = { '7': { ...NOTICE_FIELDS.units?.['7'], rangeNote: '得違反強制規定' } };
    expect(managementNoticeInputIssues({ ...NOTICE_FIELDS, units })).toEqual(['租賃單位 7 的委託管理範圍說明（不得記載違反強制或禁止規定）']);
  });

  it('正常的特別約定不被攔下', () => {
    expect(managementNoticeInputIssues({ ...NOTICE_FIELDS, extra: '受託人應每季提供收支報告，並於期末返還鑰匙。' })).toEqual([]);
  });
});

describe('平台帶入與使用者輸入的分界', () => {
  it('平台資料只寫平台帶入的鍵，使用者填的鍵原樣留著；管理人員換了人時例外', () => {
    const next = applyPlatformManagementData(NOTICE_FIELDS, {
      entity: { name: '新名稱股份有限公司', taxId: '87654321' },
      manager: { name: '李管理', certificateNo: 'ABC-1' },
      units: { '7': { buildingNo: '新建號', rightsScope: { kind: 'share', num: 1, den: 3 }, platformVerified: false } },
    });
    expect(next.mandatary).toMatchObject({ entityName: '新名稱股份有限公司', taxId: '87654321', representative: '林代表', licenseNo: '北市租管字第 0001 號' });
    // 管理人員換成另一位：前一位的地址、電話與 Email 不留（#1665）
    expect(next.manager).toEqual({ name: '李管理', certificateNo: 'ABC-1' });
    expect(next.units?.['7']).toMatchObject({ buildingNo: '新建號', rightsScope: { kind: 'share', num: 1, den: 3 }, platformVerified: false, lotNo: '信義段一小段 45 地號' });
    expect(NOTICE_FIELDS.mandatary?.entityName).toBe('北辰租賃住宅管理股份有限公司');
  });

  it('管理人員是同一位（證書字號相同）：使用者填的地址與電話留著，姓名與 Email 用平台的', () => {
    const stored = NOTICE_FIELDS.manager!;
    const next = applyPlatformManagementData(NOTICE_FIELDS, { manager: { name: '改名後', certificateNo: stored.certificateNo!, email: 'renamed@example.com' } });
    expect(next.manager).toEqual({ ...stored, name: '改名後', email: 'renamed@example.com' });
  });

  it('使用者輸入丟掉平台帶入的鍵與審閱時間', () => {
    const next = applyManagementNoticeInput(NOTICE_FIELDS, {
      mandatorContact: { phone: '0988-000-111' },
      mandatary: { representative: '新代表', taxId: '00000000', entityName: '偽造公司', licenseNo: 'x' } as never,
      manager: { phone: '02-0000-0000', certificateNo: '偽造證號', name: '偽造' } as never,
      units: {
        '7': { hasSeizure: true, buildingNo: '偽造建號', rightsScope: { kind: 'whole' }, platformVerified: false } as never,
        '11': { range: 'whole' },
      },
      managementTerms: { feePayDay: 20, reviewProvidedAt: '2000-01-01T00:00:00.000Z', reviewDeliveredOn: '2000-01-01', optionalItems: ['repair', 'rent_collection'] as never } as never,
      extra: '新的其他約定',
    });
    expect(next.mandatorContact).toEqual({ ...NOTICE_FIELDS.mandatorContact, phone: '0988-000-111' });
    expect(next.mandatary).toMatchObject({ representative: '新代表', taxId: '12345678', entityName: '北辰租賃住宅管理股份有限公司', licenseNo: '北市租管字第 0001 號' });
    expect(next.manager).toMatchObject({ phone: '02-0000-0000', certificateNo: '(110)租管證字第 000123 號', name: '陳怡君' });
    expect(next.units?.['7']).toMatchObject({ hasSeizure: true, buildingNo: '信義段一小段 123 建號', rightsScope: { kind: 'whole' }, platformVerified: true });
    expect(next.units?.['11']).toEqual({ range: 'whole' });
    expect(next.managementTerms?.feePayDay).toBe(20);
    // 舊版的審閱時間與交付日的鍵都丟掉（MIL-242）。交付日在合約欄位，不在 fields
    expect(next.managementTerms).not.toHaveProperty('reviewProvidedAt');
    expect(next.managementTerms).not.toHaveProperty('reviewDeliveredOn');
    // 勾選的項目依公告順序，不認得的代碼（固定項目）丟掉
    expect(next.managementTerms?.optionalItems).toEqual(['rent_collection']);
    expect(next.extra).toBe('新的其他約定');
  });

  it('委託人的地址與電話只來自委託人的輸入：平台資料不碰它', () => {
    const next = applyPlatformManagementData(BARE, { entity: { name: 'X' }, manager: { name: 'Y', certificateNo: 'Z' } });
    expect(next.mandatorContact).toBeUndefined();
  });

});

// #1313：範本 v5 起，標示的地號、專有部分面積、車位送簽前必填；現況確認書選「已記載」必須寫內容。
describe('範本 v5：標示與現況確認書的送簽前檢核（#1313）', () => {
  const unit = (patch: Record<string, unknown>) => ({
    ...NOTICE_FIELDS_V5,
    units: { ...NOTICE_FIELDS_V5.units, '7': { ...NOTICE_FIELDS_V5.units?.['7'], ...patch } },
  });

  it('全部欄位填完：沒有問題，大安套房沒有附屬建物與共有部分也不擋', () => {
    expect(managementNoticeSendIssues(NOTICE_FIELDS_V5, NOTICE_ITEMS)).toEqual([]);
    expect(managementNoticeInputIssues(NOTICE_FIELDS_V5)).toEqual([]);
    expect(NOTICE_FIELDS_V5.units?.['9']?.accessoryBuilding).toBeUndefined();
    expect(NOTICE_FIELDS_V5.units?.['9']?.commonPart).toBeUndefined();
  });

  it('地號沒填（空白字元也算）：列出是哪個租賃單位', () => {
    expect(managementNoticeSendIssues(unit({ lotNo: undefined }), NOTICE_ITEMS)).toEqual(['信義小宅的基地坐落地號']);
    expect(managementNoticeSendIssues(unit({ lotNo: '  ' }), NOTICE_ITEMS)).toEqual(['信義小宅的基地坐落地號']);
  });

  it('專有部分面積共計與主建物沒填：各列一項', () => {
    expect(managementNoticeSendIssues(unit({ totalArea: null, mainBuilding: '' }), NOTICE_ITEMS)).toEqual([
      '信義小宅的專有部分面積共計',
      '信義小宅的主建物面積與用途',
    ]);
  });

  it('有無車位沒選：列出一項', () => {
    expect(managementNoticeSendIssues(unit({ hasParking: null }), NOTICE_ITEMS)).toEqual(['信義小宅有無車位']);
  });

  it('選有車位：汽車與機車車位數都必須填，不可都是 0', () => {
    expect(managementNoticeSendIssues(unit({ hasParking: true, parkingCars: null, parkingMotorcycles: null }), NOTICE_ITEMS)).toEqual([
      '信義小宅的汽車停車位數',
      '信義小宅的機車停車位數',
    ]);
    expect(managementNoticeSendIssues(unit({ hasParking: true, parkingCars: 0, parkingMotorcycles: 0 }), NOTICE_ITEMS)).toEqual([
      '信義小宅選了有車位，汽車與機車車位數不可都是 0',
    ]);
    expect(managementNoticeSendIssues(unit({ hasParking: true, parkingCars: 0, parkingMotorcycles: 2 }), NOTICE_ITEMS)).toEqual([]);
  });

  it('選無車位：不要求數量', () => {
    expect(managementNoticeSendIssues(unit({ hasParking: false, parkingCars: undefined, parkingMotorcycles: undefined }), NOTICE_ITEMS)).toEqual([]);
  });

  it('附屬建物與共有部分沒填：不擋送簽', () => {
    expect(managementNoticeSendIssues(unit({ accessoryBuilding: '', commonPart: undefined }), NOTICE_ITEMS)).toEqual([]);
  });

  it('現況確認書選「已記載」而備註空白：不能送簽，指出是哪一項', () => {
    const issues = managementNoticeSendIssues({ ...NOTICE_FIELDS_V5, statusAnnex: filledManagementAnnex() }, NOTICE_ITEMS);
    expect(issues).toContain('現況確認書「建物型態與現況格局」選了「已記載」，請填寫內容');
    expect(issues).toContain('現況確認書「附屬設備項目」選了「已記載」，請填寫內容');
    expect(issues).toHaveLength(5);
  });

  it('格式：面積須大於 0、車位數須是 0 以上的整數', () => {
    expect(managementNoticeSendIssues(unit({ totalArea: 0, hasParking: true, parkingCars: -1, parkingMotorcycles: 1.5 }), NOTICE_ITEMS)).toEqual([
      '信義小宅的專有部分面積共計（須大於 0）',
      '信義小宅的汽車停車位數（0 以上的整數）',
      '信義小宅的機車停車位數（0 以上的整數）',
    ]);
  });

  it('v4 以下維持原樣：標示沒填、備註空白都不擋', () => {
    const v4 = { ...NOTICE_FIELDS, templateVersion: 4, units: { '7': { ...NOTICE_FIELDS.units?.['7'], lotNo: undefined, totalArea: null }, '9': { ...NOTICE_FIELDS.units?.['9'], hasParking: undefined } } };
    expect(managementNoticeSendIssues(v4, NOTICE_ITEMS)).toEqual([]);
    expect(managementNoticeSendIssues({ ...v4, units: { ...v4.units, '7': { ...v4.units['7'], totalArea: 0 } } }, NOTICE_ITEMS)).toEqual([]);
  });
});
