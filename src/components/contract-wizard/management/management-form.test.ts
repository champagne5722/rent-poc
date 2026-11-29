import dayjs from 'dayjs';
import { describe, expect, it } from 'vitest';
import { missingFieldsForSendOf } from '@/lib/contract-types';
import { NOTICE_FIELDS, NOTICE_ITEMS } from '@/lib/management-notice-fixtures';
import type { ManagementContractFields } from '@/lib/types';
import { mandatorContactFilled, splitSendMissing } from '@/lib/management-send-missing';
import { managementFormValuesOf, mandateItemsForFields, mergeManagementFormValues, type ManagementFormValues } from './management-form';

// 建約精靈第 ② 步的委託管理表單值轉換（MIL-212 畫面段甲）。

const emptyDraft = (): ManagementContractFields => ({
  mandatorName: '陳屋主',
  mandatorEmail: 'owner@example.com',
  mandataryName: '王建國',
  mandataryEmail: 'wang@beichen.example.com',
  termStart: '',
  termEnd: '',
  feeMode: null,
  feeValue: null,
  extra: '',
  templateId: 'management-agreement',
  templateVersion: 3,
  clauses: [],
  mandatorContact: { registeredAddress: '新北市板橋區文化路 3 號', mailingAddress: '台北市中山區南京東路 4 號', phone: '0912-345-678' },
  mandatary: { entityName: '北辰租賃住宅管理股份有限公司', taxId: '12345678', licenseNo: '北市租管字第 0001 號' },
  manager: { name: '陳怡君', certificateNo: '(110)租管證字第 000123 號', email: 'manager@beichen.example.com' },
  units: { '7': { buildingNo: '信義段一小段 123 建號', rightsScope: { kind: 'whole' }, platformVerified: true } },
});

describe('表單值與欄位快照互轉', () => {
  it('已填完的合約：轉成表單值再併回，欄位不變', () => {
    const values = managementFormValuesOf(NOTICE_FIELDS);
    expect(values.termStart?.format('YYYY-MM-DD')).toBe(NOTICE_FIELDS.termStart);
    const merged = mergeManagementFormValues(NOTICE_FIELDS, values);
    expect(merged.managementTerms).toMatchObject({ feePeriodMonths: NOTICE_FIELDS.managementTerms?.feePeriodMonths, dunningDays: NOTICE_FIELDS.managementTerms?.dunningDays });
    expect(merged.units?.['7']).toMatchObject({ hasEncumbrance: false, hasSeizure: false, range: 'whole' });
    expect(merged.mandatary).toMatchObject({ representative: NOTICE_FIELDS.mandatary?.representative, registeredAddress: NOTICE_FIELDS.mandatary?.registeredAddress });
    expect(merged.manager).toMatchObject({ mailingAddress: NOTICE_FIELDS.manager?.mailingAddress, phone: NOTICE_FIELDS.manager?.phone });
  });

  it('平台帶入的鍵與委託人填的資料不被表單覆蓋', () => {
    const values: ManagementFormValues = {
      ...managementFormValuesOf(emptyDraft()),
      mandatary: { representative: '林代表', registeredAddress: '台北市大安區復興南路 5 號', phone: '02-2345-6789' },
    };
    const merged = mergeManagementFormValues(emptyDraft(), values);
    expect(merged.mandatary).toMatchObject({ entityName: '北辰租賃住宅管理股份有限公司', taxId: '12345678', licenseNo: '北市租管字第 0001 號', representative: '林代表' });
    expect(merged.manager).toMatchObject({ name: '陳怡君', certificateNo: '(110)租管證字第 000123 號' });
    expect(merged.units?.['7']).toMatchObject({ buildingNo: '信義段一小段 123 建號', platformVerified: true });
    expect(merged.mandatorContact).toEqual(emptyDraft().mandatorContact);
  });

  it('日期轉成 YYYY-MM-DD，沒選的日期是空字串', () => {
    const values: ManagementFormValues = { ...managementFormValuesOf(emptyDraft()), termStart: dayjs('2027-03-01'), termEnd: null };
    const merged = mergeManagementFormValues(emptyDraft(), values);
    expect(merged.termStart).toBe('2027-03-01');
    expect(merged.termEnd).toBe('');
  });

  it('他項權利、查封與範圍沒有選時維持未填，不用預設值代填', () => {
    const values = managementFormValuesOf(emptyDraft());
    expect(values.units?.['7']).toMatchObject({ hasEncumbrance: null, hasSeizure: null });
    expect(values.units?.['7'].range).toBeUndefined();
    const merged = mergeManagementFormValues(emptyDraft(), { ...values, units: { '7': { hasEncumbrance: null, hasSeizure: null } } });
    expect(merged.units?.['7'].hasEncumbrance).toBeNull();
    expect(merged.units?.['7'].hasSeizure).toBeNull();
    expect(merged.units?.['7'].range).toBeUndefined();
    const missing = missingFieldsForSendOf({ contract_type: 'management', fields: merged }, { mandateItems: [{ ...NOTICE_ITEMS[0], propertyId: '7' }] });
    expect(missing).toContain('信義小宅有無設定他項權利');
    expect(missing).toContain('信義小宅有無查封登記');
    expect(missing).toContain('信義小宅的委託管理範圍（全部或一部）');
  });

  it('沒有他項權利時清掉種類，不是一部時清掉範圍說明', () => {
    const merged = mergeManagementFormValues(emptyDraft(), {
      ...managementFormValuesOf(emptyDraft()),
      units: { '7': { hasEncumbrance: false, encumbranceKinds: '抵押權', hasSeizure: false, range: 'whole', rangeNote: '一樓' } },
    });
    expect(merged.units?.['7']).toMatchObject({ encumbranceKinds: '', rangeNote: '' });
  });

  it('電子通知兩個勾選不預先勾，勾選時雙方寫同一個值', () => {
    expect(managementFormValuesOf(emptyDraft()).terms).toMatchObject({ noticeEmail: false, noticePlatform: false });
    const off = mergeManagementFormValues(emptyDraft(), managementFormValuesOf(emptyDraft()));
    expect(off.managementTerms?.electronicNotice).toEqual({ mandator: { email: false, platform: false }, mandatary: { email: false, platform: false } });
    const on = mergeManagementFormValues(emptyDraft(), { ...managementFormValuesOf(emptyDraft()), terms: { noticeEmail: true, noticePlatform: false } });
    expect(on.managementTerms?.electronicNotice).toEqual({ mandator: { email: true, platform: false }, mandatary: { email: true, platform: false } });
    expect(managementFormValuesOf(on).terms).toMatchObject({ noticeEmail: true, noticePlatform: false });
  });

  it('只有一方同意的舊資料顯示成沒勾，使用者必須明選', () => {
    const fields: ManagementContractFields = {
      ...emptyDraft(),
      managementTerms: { electronicNotice: { mandator: { email: true, platform: true }, mandatary: { email: false, platform: true } } },
    };
    expect(managementFormValuesOf(fields).terms).toMatchObject({ noticeEmail: false, noticePlatform: true });
  });

  it('報酬給付方式與選配項目依公告順序，去掉不認得的值', () => {
    const merged = mergeManagementFormValues(emptyDraft(), {
      ...managementFormValuesOf(emptyDraft()),
      terms: { feePayMethods: ['other', 'cash'], optionalItems: ['repair' as never, 'deposit_management', 'rent_collection'] },
    });
    expect(merged.managementTerms?.feePayMethods).toEqual(['cash', 'other']);
    expect(merged.managementTerms?.optionalItems).toEqual(['rent_collection', 'deposit_management']);
  });

  it('範本 v2 的草稿只併基本欄位，不寫 v3 的鍵', () => {
    const v2 = { ...emptyDraft(), templateVersion: 2 };
    const merged = mergeManagementFormValues(v2, { ...managementFormValuesOf(v2), terms: { feePeriodMonths: 1 } });
    expect(merged.managementTerms).toBeUndefined();
  });
});

describe('由委託管理項目推導委託範圍', () => {
  const items = NOTICE_ITEMS.map((item) => ({ ...item, scopes: [] }));
  const withOptional = (optionalItems: ManagementContractFields['managementTerms'] extends infer T ? NonNullable<T>['optionalItems'] : never): ManagementContractFields => ({
    ...emptyDraft(),
    managementTerms: { optionalItems },
  });

  it('沒有選配項目：只有固定的修繕與點交', () => {
    const next = mandateItemsForFields(withOptional([]), items);
    expect(next.map((i) => i.scopes)).toEqual([['repair', 'handover'], ['repair', 'handover']]);
  });

  it('勾收取租金與管理押金：兩項列入，順序固定', () => {
    const next = mandateItemsForFields(withOptional(['deposit_management', 'rent_collection']), items);
    expect(next[0].scopes).toEqual(['rent_collection', 'deposit_management', 'repair', 'handover']);
  });

  it('只勾收取押金或墊付：不影響委託範圍', () => {
    const next = mandateItemsForFields(withOptional(['deposit_collection', 'advance_payment']), items);
    expect(next[0].scopes).toEqual(['repair', 'handover']);
  });

  it('名稱與地址的快照不變', () => {
    const next = mandateItemsForFields(withOptional([]), items);
    expect(next[0]).toMatchObject({ propertyId: items[0].propertyId, propertyName: items[0].propertyName, propertyAddress: items[0].propertyAddress });
  });

  it('範本 v2 的草稿：清單原樣不動', () => {
    const v2 = { ...withOptional(['rent_collection']), templateVersion: 2 };
    expect(mandateItemsForFields(v2, [{ ...items[0], scopes: ['rent_collection'] }])[0].scopes).toEqual(['rent_collection']);
  });

  it('推導的範圍通過送簽前檢核', () => {
    const fields = { ...NOTICE_FIELDS, managementTerms: { ...NOTICE_FIELDS.managementTerms, optionalItems: ['rent_collection' as const] } };
    const missing = missingFieldsForSendOf({ contract_type: 'management', fields }, { mandateItems: mandateItemsForFields(fields, items) });
    expect(missing.filter((m) => m.includes('委託範圍'))).toEqual([]);
  });
});

describe('送簽前缺漏的分組', () => {
  it('委託人填的三項分開，請委託人處理', () => {
    const missing = ['委託人戶籍地址', '受託人營業地址', '委託人聯絡電話', '報酬給付日'];
    expect(splitSendMissing(missing)).toEqual({ practice: ['受託人營業地址', '報酬給付日'], mandator: ['委託人戶籍地址', '委託人聯絡電話'] });
  });

  it('草稿缺很多欄位時，委託人填的三項在缺漏清單裡', () => {
    const missing = missingFieldsForSendOf({ contract_type: 'management', fields: { ...emptyDraft(), mandatorContact: undefined } }, { mandateItems: [] });
    expect(splitSendMissing(missing).mandator).toEqual(['委託人戶籍地址', '委託人通訊地址', '委託人聯絡電話']);
  });

  it('委託人填的三項都有值才算已填', () => {
    expect(mandatorContactFilled(emptyDraft())).toBe(true);
    expect(mandatorContactFilled({ mandatorContact: { registeredAddress: '地址', mailingAddress: ' ', phone: '0912' } })).toBe(false);
    expect(mandatorContactFilled({})).toBe(false);
  });
});
