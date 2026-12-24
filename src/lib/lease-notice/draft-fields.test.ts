import { describe, expect, it } from 'vitest';
import { DEFAULT_TEMPLATE_V6, bindTemplate } from '../clause-library';
import { initialFieldsFor, missingFieldsForSendOf } from '../contract-types';
import { blockerAnchor, buildDraftSpec, specFields } from '../contract-draft/spec';
import type { Contract, LeaseContractFields } from '../types';
import { LEASE_NOTICE_TERM_LABELS } from './terms';

// 草稿頁的欄位（#1335）：公告要雙方選擇的項目，送簽前還差的每一項連到它的欄位。押金與租期的限制連到押金與租期。

const PROPERTY = { name: '信義小宅', address: '臺北市（示範）信義區測試路 1 號', type: '整層住家', size: 25, default_rent: 30000 } as never;

function draft(over: Partial<LeaseContractFields> = {}): Contract {
  const fields = { ...(initialFieldsFor('lease', { property: PROPERTY }) as LeaseContractFields), ...over };
  return { id: '01HZ0000000000000000ABCDEF', contract_type: 'lease', status: 'draft', signing_method: 'online', fields, review_delivered_on: null, signature_fields: [] } as unknown as Contract;
}

const fieldAt = (c: Contract, path: string) => specFields(buildDraftSpec(c, null)).find((f) => f.path.join('.') === path);
const shown = (c: Contract, path: string) => {
  const f = fieldAt(c, path);
  return !!f && (f.visible?.(c.fields as unknown as Record<string, unknown>) ?? true);
};

describe('住宅租賃契約 v7 的草稿欄位', () => {
  it('四個選擇項目都有欄位，都是必填', () => {
    const c = draft();
    for (const key of ['restoreOnReturn', 'earlyTermination', 'electronicNotice', 'notarization']) {
      const f = fieldAt(c, `leaseTerms.${key}`);
      expect(f?.kind, key).toBe('select');
      expect(f?.optional, key).toBeFalsy();
      expect(f?.label).toBe(LEASE_NOTICE_TERM_LABELS[key as keyof typeof LEASE_NOTICE_TERM_LABELS]);
    }
  });

  it('跟著選擇出現的欄位：其他的說明、電子通知的方式、逕受強制執行', () => {
    expect(shown(draft(), 'leaseTerms.restoreOtherNote')).toBe(false);
    expect(shown(draft({ leaseTerms: { restoreOnReturn: 'other' } }), 'leaseTerms.restoreOtherNote')).toBe(true);
    expect(shown(draft(), 'leaseTerms.electronicNoticeWays')).toBe(false);
    expect(shown(draft({ leaseTerms: { electronicNotice: 'agreed' } }), 'leaseTerms.electronicNoticeWays')).toBe(true);
    expect(fieldAt(draft(), 'leaseTerms.electronicNoticeWays')?.kind).toBe('checks');
    expect(shown(draft(), 'leaseTerms.enforcement')).toBe(false);
    expect(shown(draft({ leaseTerms: { notarization: 'agreed' } }), 'leaseTerms.enforcement')).toBe(true);
    expect(shown(draft({ leaseTerms: { notarization: 'agreed' } }), 'leaseTerms.enforcementItems')).toBe(false);
    expect(shown(draft({ leaseTerms: { notarization: 'agreed', enforcement: 'agreed' } }), 'leaseTerms.enforcementItems')).toBe(true);
  });

  it('送簽前還差的每一項都連得到欄位', () => {
    const cases: Partial<LeaseContractFields>[] = [
      {},
      { leaseTerms: { restoreOnReturn: 'other', electronicNotice: 'agreed', notarization: 'agreed' } },
      { leaseTerms: { notarization: 'agreed', enforcement: 'agreed' } },
      { rent: 30000, deposit: 90000, startDate: '2027-02-01', endDate: '2027-02-20' },
    ];
    for (const over of cases) {
      const c = draft(over);
      const missing = missingFieldsForSendOf(c);
      expect(missing.length).toBeGreaterThan(0);
      for (const label of missing) expect(blockerAnchor(c, null, `${label}還沒填`), label).not.toBeNull();
    }
    const c = draft({ rent: 30000, deposit: 90000, startDate: '2027-02-01', endDate: '2027-02-20' });
    expect(blockerAnchor(c, null, '押金（最高不得超過二個月租金）還沒填')).toBe('f-deposit');
    expect(blockerAnchor(c, null, '租期（不得少於三十日）還沒填')).toBe('f-endDate');
    expect(blockerAnchor(c, null, `${LEASE_NOTICE_TERM_LABELS.notarization}還沒填`)).toBe('f-leaseTerms-notarization');
  });

  it('v6 的草稿沒有這些欄位', () => {
    expect(fieldAt(draft(bindTemplate([], { template: DEFAULT_TEMPLATE_V6 })), 'leaseTerms.notarization')).toBeUndefined();
  });
});
