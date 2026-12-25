import { describe, expect, it } from 'vitest';
import type { LeaseFamilyTerms, SubleaseContractFields } from '../types';
import { FILLED_LESSEE_CONTACT, FILLED_MASTER_LEASE_CONTACTS, FILLED_SUBLEASE_CONTACTS } from './fixtures';
import {
  assignedManagerContact,
  carriedContact,
  leaseFamilyContactInputError,
  leaseFamilyContactIssues,
  normalizeLeaseFamilyContacts,
  settleSublesseeContact,
} from './lease-family';

// 包租契約書 v6 與轉租契約書 v5 的當事人與管理人員的聯絡資料（#1317）：缺漏、形狀檢查、帶入的規則與更換承租人。

const MANAGER = ['租賃住宅管理人員通訊地址', '租賃住宅管理人員聯絡電話', '租賃住宅管理人員電子郵件信箱'];
const OPERATOR = ['包租業營業地址', '包租業聯絡電話'];

describe('送簽前的缺漏', () => {
  it('包租：出租人三項、包租業兩項、管理人員三項，順序照公告', () => {
    expect(leaseFamilyContactIssues('master_lease', undefined)).toEqual(['出租人戶籍地址', '出租人通訊地址', '出租人聯絡電話', ...OPERATOR, ...MANAGER]);
    expect(leaseFamilyContactIssues('master_lease', FILLED_MASTER_LEASE_CONTACTS)).toEqual([]);
  });

  it('轉租：承租人的通訊地址已經有檢查（次承租人通訊地址），這裡不列', () => {
    expect(leaseFamilyContactIssues('sublease', undefined)).toEqual(['承租人戶籍地址', '承租人聯絡電話', ...OPERATOR, ...MANAGER]);
    expect(leaseFamilyContactIssues('sublease', FILLED_SUBLEASE_CONTACTS)).toEqual([]);
  });

  it('個人那一方是公司時，名稱換成營業登記地址；只有空白算沒填', () => {
    expect(leaseFamilyContactIssues('master_lease', { ...FILLED_MASTER_LEASE_CONTACTS, partyA: { kind: 'company', mailingAddress: 'x', phone: ' ' } })).toEqual(['出租人營業登記地址', '出租人聯絡電話']);
    expect(leaseFamilyContactIssues('sublease', { ...FILLED_SUBLEASE_CONTACTS, partyB: { ...FILLED_LESSEE_CONTACT, kind: 'company', registeredAddress: '' } })).toEqual(['承租人營業登記地址']);
  });
});

describe('存草稿的形狀檢查', () => {
  it.each([
    ['terms 不是物件', [], '合約的約定事項格式有誤'],
    ['個人那一方不認得的欄位', { partyA: { hacked: 'x' } }, '出租人的聯絡資料有不認得的欄位'],
    ['個人那一方的電話', { partyA: { phone: 'abc' } }, '出租人的聯絡電話格式有誤'],
    ['包租業不是物件', { partyB: 'x' }, '包租業的聯絡資料格式有誤'],
    ['包租業不認得的欄位', { partyB: { hacked: 'x' } }, '包租業的聯絡資料有不認得的欄位'],
    ['包租業的營業地址太長', { partyB: { registeredAddress: '字'.repeat(201) } }, '包租業的營業地址最多 200 字'],
    ['包租業的電話', { partyB: { phone: '12' } }, '包租業的聯絡電話格式有誤'],
    ['包租業的代表人不是文字', { partyB: { representative: 5 } }, '包租業的代表人姓名必須是文字'],
    ['管理人員的通訊地址太長', { manager: { mailingAddress: '字'.repeat(201) } }, '租賃住宅管理人員的通訊地址最多 200 字'],
    ['管理人員的電話', { manager: { phone: 'abc' } }, '租賃住宅管理人員的聯絡電話格式有誤'],
    ['管理人員的信箱', { manager: { email: 'not-an-email' } }, '租賃住宅管理人員的電子郵件信箱格式有誤'],
    ['管理人員不認得的欄位', { manager: { constructor: 'x' } }, '租賃住宅管理人員的聯絡資料有不認得的欄位'],
  ])('%s：回說明', (_name, terms, error) => {
    expect(leaseFamilyContactInputError('master_lease', terms)).toBe(error);
  });

  it('轉租換邊：甲方是包租業，乙方是承租人', () => {
    expect(leaseFamilyContactInputError('sublease', { partyA: { phone: 'abc' } })).toBe('包租業的聯絡電話格式有誤');
    expect(leaseFamilyContactInputError('sublease', { partyB: { phone: 'abc' } })).toBe('承租人的聯絡電話格式有誤');
  });

  it('沒有值、清成 null 或空字串、填好、平台帶入的鍵原樣帶回來都通過', () => {
    const platform = { entityName: '測試公司', taxId: '12345678', licenseNo: '測試字第 1 號', signatoryName: '李代表' };
    for (const terms of [undefined, null, {}, { partyA: null, partyB: null, manager: null }, { partyA: { phone: null }, partyB: { phone: '' }, manager: { email: ' ' } }, FILLED_MASTER_LEASE_CONTACTS]) {
      expect(leaseFamilyContactInputError('master_lease', terms)).toBeNull();
    }
    expect(leaseFamilyContactInputError('master_lease', { partyB: platform, manager: { name: '張經理', certificateNo: '測試證 1' } })).toBeNull();
  });
});

describe('整理存檔的值', () => {
  it('去掉 null、空字串與前後空白，空的那一組拿掉；其他鍵不動', () => {
    const terms = { titleNote: ' 舊的 ', partyA: { phone: ' 0912-000-111 ', mailingAddress: '' }, partyB: { phone: null }, manager: null } as unknown as LeaseFamilyTerms;
    expect(normalizeLeaseFamilyContacts(terms)).toEqual({ titleNote: ' 舊的 ', partyA: { phone: '0912-000-111' } });
    expect(normalizeLeaseFamilyContacts(null)).toBeUndefined();
  });
});

describe('從別份契約帶入', () => {
  it('只帶指定的項目；沒有值、不是文字、太長或格式不對的那一項不帶', () => {
    const source = { representative: ' 王代表 ', registeredAddress: '字'.repeat(201), phone: 'abc', taxId: '12345678' };
    expect(carriedContact(source, ['representative', 'registeredAddress', 'phone'])).toEqual({ representative: '王代表' });
    expect(carriedContact({ phone: 5 }, ['phone'])).toBeUndefined();
    expect(carriedContact(undefined, ['phone'])).toBeUndefined();
  });
});

describe('指派管理人員之後的聯絡資料', () => {
  const NEW = { name: '新經理', certificateNo: 'B' };
  const FROM = { mailingAddress: '帶入的地址', phone: '02-0000-1111', email: 'new@example.com' };

  it('換成另一位：前一位的地址、電話與信箱不留，改用帶入的值；帶不到就是空的', () => {
    const stored = { name: '舊經理', certificateNo: 'A', mailingAddress: '舊地址', phone: '0900-000-000', email: 'old@example.com' };
    expect(assignedManagerContact(stored, NEW, FROM)).toEqual({ ...NEW, ...FROM });
    expect(assignedManagerContact(stored, NEW, {})).toEqual(NEW);
  });

  it('第一次指派：已經填的保留，空的帶入', () => {
    expect(assignedManagerContact({ phone: '0900-000-000', mailingAddress: ' ' }, NEW, FROM)).toEqual({ ...NEW, ...FROM, phone: '0900-000-000' });
    expect(assignedManagerContact(undefined, NEW, FROM)).toEqual({ ...NEW, ...FROM });
  });
});

describe('更換轉租的承租人（terms.partyB）', () => {
  const fields = (over: Partial<SubleaseContractFields>): SubleaseContractFields => ({ tenantEmail: 'a@example.com', terms: FILLED_SUBLEASE_CONTACTS, ...over }) as SubleaseContractFields;

  it('換成另一位：前一位的聯絡資料清掉，包租業與管理人員的留著', () => {
    const { fields: next, cleared } = settleSublesseeContact(fields({}), fields({ tenantEmail: 'c@example.com' }));
    expect(cleared).toBe(true);
    expect(next.terms).toEqual({ partyA: FILLED_SUBLEASE_CONTACTS.partyA, manager: FILLED_SUBLEASE_CONTACTS.manager });
  });

  it('換人時新填的項目留下，和前一位相同的清掉', () => {
    const terms = { ...FILLED_SUBLEASE_CONTACTS, partyB: { ...FILLED_LESSEE_CONTACT, phone: '0955-000-555' } };
    const { fields: next, cleared } = settleSublesseeContact(fields({}), fields({ tenantEmail: 'c@example.com', terms }));
    expect([cleared, next.terms?.partyB]).toEqual([true, { phone: '0955-000-555' }]);
  });

  it('Email 變空白不算換人，記下原本的 Email；填回同一個就拿掉記錄，資料保留', () => {
    const blank = settleSublesseeContact(fields({}), fields({ tenantEmail: '' }));
    expect(blank).toMatchObject({ cleared: false, fields: { partyBEmail: 'a@example.com', terms: FILLED_SUBLEASE_CONTACTS } });
    const back = settleSublesseeContact(blank.fields, fields({ tenantEmail: 'A@example.com' }));
    expect(back.cleared).toBe(false);
    expect(back.fields).not.toHaveProperty('partyBEmail');
    expect(back.fields.terms).toEqual(FILLED_SUBLEASE_CONTACTS);
  });

  it('空白期間新填的電話屬於新的人：之後填另一個 Email 時留下，前一位的地址清掉（#1492）', () => {
    const partyB = { ...FILLED_SUBLEASE_CONTACTS.partyB, phone: '0900111222' };
    const of = (tenantEmail: string, extra: object = {}) => ({ tenantEmail, terms: { ...FILLED_SUBLEASE_CONTACTS, partyB }, ...extra }) as SubleaseContractFields;
    const start = { tenantEmail: 'a@example.com', terms: FILLED_SUBLEASE_CONTACTS } as SubleaseContractFields;
    const blank = settleSublesseeContact(start, of(''));
    expect(blank.fields).toMatchObject({ partyBEmail: 'a@example.com', partyBNewItems: ['phone'] });
    const next = settleSublesseeContact(blank.fields, of('c@example.com', { partyBNewItems: ['mailingAddress'] }));
    expect(next.cleared).toBe(true);
    expect(next.fields.terms?.partyB).toEqual({ phone: '0900111222' });
    expect(next.fields).not.toHaveProperty('partyBNewItems');
  });

  it('沒有改承租人時內容完全相同', () => {
    expect(settleSublesseeContact(fields({}), fields({}))).toEqual({ fields: fields({}), cleared: false });
    expect(settleSublesseeContact(fields({ terms: undefined }), fields({ terms: undefined })).fields.terms).toBeUndefined();
  });
});
