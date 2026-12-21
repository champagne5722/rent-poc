import { describe, expect, it } from 'vitest';
import { blankLettingMandate } from '../letting-mandate';
import { initialFieldsFor } from '../contract-types';
import type { Contract } from '../types';
import { buildDraftSpec } from './spec';
import { draftPayload, initialDraftFields, parseInput, setAt } from './values';

// 草稿表單的值：路徑寫入、輸入轉值、送出的內容（#949）。

const lease = (over: Record<string, unknown> = {}): Contract =>
  ({ id: 'C1', contract_type: 'lease', status: 'draft', fields: { landlordName: 'A', landlordEmail: 'a@x.com', tenantName: 'B', tenantEmail: 'b@x.com', rent: null, deposit: null, startDate: '', endDate: '', payDay: 5, extra: '', templateVersion: 6, ...over }, review_delivered_on: null, signature_fields: [] }) as unknown as Contract;

describe('setAt', () => {
  it('不改原物件，路徑上缺的層自動補', () => {
    const base = { a: { b: 1 } };
    const next = setAt(base, ['a', 'c', 'd'], 2);
    expect(next).toEqual({ a: { b: 1, c: { d: 2 } } });
    expect(base).toEqual({ a: { b: 1 } });
  });
});

describe('parseInput', () => {
  it('數字：空字串是 null，其餘轉數字', () => {
    expect(parseInput('number', '')).toBeNull();
    expect(parseInput('number', '25000')).toBe(25000);
  });
  it('是否：true、false、空', () => {
    expect(parseInput('bool', 'true')).toBe(true);
    expect(parseInput('bool', 'false')).toBe(false);
    expect(parseInput('bool', '')).toBeNull();
  });
});

describe('draftPayload', () => {
  it('租賃只送可填的欄位（含承租人姓名與 Email），不送出租人與物件快照', () => {
    const contract = lease({ rent: 25000 });
    const payload = draftPayload(buildDraftSpec(contract, null), contract.fields as never);
    expect(Object.keys(payload).sort()).toEqual(['deposit', 'endDate', 'extra', 'payDay', 'rent', 'startDate', 'tenantEmail', 'tenantName']);
    expect(payload.rent).toBe(25000);
    expect(payload).toMatchObject({ tenantName: 'B', tenantEmail: 'b@x.com' });
    expect(payload).not.toHaveProperty('landlordName');
    expect(payload).not.toHaveProperty('landlordEmail');
  });

  it('委託租賃的押租金沒有金額也沒有選項時送 null，不留空物件', () => {
    const fields = { ...blankLettingMandate(), keyMoney: { amount: null, extraRent: null } };
    const contract = { id: 'C', contract_type: 'letting_mandate', status: 'draft', fields, review_delivered_on: null, signature_fields: [] } as unknown as Contract;
    const payload = draftPayload(buildDraftSpec(contract, null), fields as never);
    expect(payload.keyMoney).toBeNull();
  });

  it('合約沒有的鍵（例如還沒填過的 terms）不送，不寫成 null', () => {
    const contract = lease();
    const sub = { ...contract, contract_type: 'sublease' } as Contract;
    const payload = draftPayload(buildDraftSpec(sub, null), sub.fields as never);
    expect(payload).not.toHaveProperty('terms');
  });
});

describe('initialDraftFields', () => {
  it('必附現況確認附件但還沒有內容時，帶入預設清單讓使用者逐項填', () => {
    const contract = { id: 'C', contract_type: 'management', status: 'draft', fields: initialFieldsFor('management', {}), review_delivered_on: null, signature_fields: [] } as unknown as Contract;
    const fields = initialDraftFields(contract) as { statusAnnex?: { rows: unknown[] } };
    expect(fields.statusAnnex?.rows.length).toBe(12);
  });
});
