import { describe, expect, it } from 'vitest';
import { initialFieldsFor } from '../contract-types';
import { blankLettingMandate } from '../letting-mandate';
import type { Contract } from '../types';
import { blockerAnchor, buildDraftSpec, PRACTITIONER_ANCHOR } from './spec';

// 由執業人員簽章區的「當事人簽署人」帶入的當事人（#1282）：唯讀區的說明要和實際一致，Email 不顯示，缺項連到簽章區。

const PROPERTY = { name: '大安區兩房', address: '台北市大安區某路 1 號', type: 'apartment', size: 20, default_rent: null } as never;
const ROUTING = {
  sublease: { brokerMediated: false, caseKind: 'sublease' },
  master_lease: { brokerMediated: false, caseKind: 'master_lease' },
  lease: { brokerMediated: false, caseKind: 'lease', businessType: 'self_managed' },
} as const;

function contract(type: 'lease' | 'master_lease' | 'sublease', fields: Record<string, unknown> = {}, status = 'draft'): Contract {
  const base = initialFieldsFor(type, { property: PROPERTY, routing: ROUTING[type] as never });
  return { id: '01HZ0000000000000000ABCDEF', contract_type: type, status, fields: { ...base, ...fields }, review_delivered_on: null, signature_fields: [] } as unknown as Contract;
}
const readout = (c: Contract) => buildDraftSpec(c, null).readouts.find((r) => r.id === 'parties')!;

describe('當事人唯讀區的來源說明（#1282）', () => {
  it('轉租：轉租人（甲方）由執業人員簽章區選的當事人簽署人帶入，不說建立案件時帶入', () => {
    const note = readout(contract('sublease')).note ?? '';
    expect(note).toContain('包租業由執業人員簽章區選的當事人簽署人帶入');
    expect(note).not.toContain('包租業由建立案件時帶入');
    expect(note).toContain('請在下方填寫');
  });

  it('租賃自管：沒有執業人員席位，說明照舊', () => {
    expect(readout(contract('lease')).note).toContain('出租人由建立案件時帶入，草稿不能修改');
  });

  it('包租：乙方由簽章區帶入', () => {
    expect(readout(contract('master_lease')).note).toContain('由執業人員簽章區選的當事人簽署人帶入');
  });

  it('帶入的當事人 Email 不顯示內容，只說已由系統帶入', () => {
    const c = contract('sublease', { landlordName: '王包租', landlordEmail: 'secret@example.com' });
    const rows = readout(c).rows;
    expect(JSON.stringify(rows)).not.toContain('secret@example.com');
    expect(rows.find((r) => r.id === 'r-a-email')?.value).toBe('已由系統帶入');
    expect(rows.find((r) => r.id === 'r-a-name')?.value).toBe('王包租');
  });

  it('還沒選當事人簽署人：姓名與 Email 都寫尚未填寫', () => {
    const rows = readout(contract('sublease')).rows;
    expect(rows.find((r) => r.id === 'r-a-email')?.value).toBe('尚未填寫');
  });

  it('不是帶入的當事人，Email 照舊顯示', () => {
    const c = contract('lease', { landlordName: '王', landlordEmail: 'a@example.com' });
    expect(readout(c).rows.find((r) => r.id === 'r-a-email')?.value).toBe('a@example.com');
  });

  it('缺項連到執業人員簽章區', () => {
    expect(blockerAnchor(contract('sublease'), null, '包租業姓名還沒填')).toBe(PRACTITIONER_ANCHOR);
    expect(blockerAnchor(contract('sublease'), null, '包租業 Email還沒填')).toBe(PRACTITIONER_ANCHOR);
  });
});

describe('委託管理與委託租賃：受託人由簽章區帶入（#1282）', () => {
  const make = (type: 'management' | 'letting_mandate'): Contract =>
    ({ id: '01HZ0000000000000000ABCDEF', contract_type: type, status: 'draft', fields: type === 'management' ? initialFieldsFor('management', {}) : { ...blankLettingMandate(), extra: '' }, review_delivered_on: null, signature_fields: [] }) as unknown as Contract;

  it.each(['management', 'letting_mandate'] as const)('%s：說明寫出受託人由簽章區帶入，缺項連到簽章區', (type) => {
    const c = make(type);
    expect(readout(c).note).toContain('由執業人員簽章區選的當事人簽署人帶入');
    expect(readout(c).rows.some((r) => r.anchor === PRACTITIONER_ANCHOR)).toBe(true);
  });

  it('委託租賃：受託人名稱取自公司登錄，只有 Email 由簽署人帶入', () => {
    const note = readout(make('letting_mandate')).note ?? '';
    expect(note).toContain('受託人的名稱取自公司登錄');
    expect(note).toContain('Email 由執業人員簽章區選的當事人簽署人帶入');
  });

  it('委託管理：租賃住宅管理人員的 Email 不顯示內容', () => {
    const c = { ...make('management'), fields: { ...initialFieldsFor('management', {}), manager: { name: '陳管理', certificateNo: 'C-1', email: 'mgr@secret.tw' } } } as unknown as Contract;
    const platform = buildDraftSpec(c, []).readouts.find((r) => r.id === 'platform')!;
    expect(JSON.stringify(platform.rows)).not.toContain('mgr@secret.tw');
    expect(platform.rows.find((r) => r.id === 'r-p-memail')?.value).toBe('已由系統帶入');
    expect(platform.rows.find((r) => r.id === 'r-p-mname')?.value).toBe('陳管理');
  });

  it('經紀人席位（仲介成交的租賃）：經紀業者自己指派，當事人說明照舊', () => {
    const c = contract('lease', { routing: { brokerMediated: true, caseKind: 'lease', businessType: 'self_managed' } });
    expect(readout(c).note).toContain('出租人由建立案件時帶入');
  });
});
