import { describe, expect, it } from 'vitest';
import { mergeManagementDraft } from './management-draft';
import { consentNoticeOfFacts } from './ownership/consent-notice';
import { checkLeasingAuthorityPreconditions, leasingAuthorityFactsList } from './leasing-authority/preconditions';
import type { ManagementContractFields } from './types';

// MIL-212：委託管理合約草稿存檔的白名單，與逐個受託單位的事實清單。

const BASE: ManagementContractFields = {
  mandatorName: '王先生',
  mandatorEmail: 'wang@example.com',
  mandataryName: '簽約代表',
  mandataryEmail: 'rep@example.com',
  termStart: '',
  termEnd: '',
  feeMode: null,
  feeValue: null,
  extra: '',
  templateId: 'management-agreement',
  templateVersion: 3,
  mandatary: { entityName: '甲公司', taxId: '12345678' },
  manager: { name: '管理人員', certificateNo: '112內授營100001' },
  units: { p1: { buildingNo: '10001', platformVerified: true, rightsScope: { kind: 'whole' } } },
};

describe('mergeManagementDraft', () => {
  it('委託人、受託人、範本綁定與平台帶入的鍵丟掉，使用者填的鍵收進來', () => {
    const next = mergeManagementDraft(
      BASE,
      {
        mandatorName: '偽造',
        mandatorEmail: 'evil@example.com',
        mandataryName: '偽造的受託人',
        templateVersion: 1,
        termStart: '2026-12-01',
        feeMode: 'rent_percentage',
        feeValue: 8,
        mandatary: { entityName: '偽造公司', taxId: '0', representative: '陳代表' },
        manager: { name: '偽造', phone: '02' },
        units: { p1: { buildingNo: '99999', platformVerified: false, hasSeizure: false }, outside: { hasSeizure: true } },
        managementTerms: { feePayDay: 5, reviewProvidedAt: '2000-01-01' },
      },
      ['p1'],
    );
    expect(next).toMatchObject({ mandatorName: '王先生', mandatorEmail: 'wang@example.com', mandataryName: '簽約代表', templateVersion: 3, termStart: '2026-12-01', feeMode: 'rent_percentage', feeValue: 8 });
    expect(next.mandatary).toMatchObject({ entityName: '甲公司', taxId: '12345678', representative: '陳代表' });
    expect(next.manager).toMatchObject({ name: '管理人員', certificateNo: '112內授營100001', phone: '02' });
    expect(Object.keys(next.units ?? {})).toEqual(['p1']);
    expect(next.units?.p1).toMatchObject({ buildingNo: '10001', platformVerified: true, hasSeizure: false });
    expect((next.managementTerms as Record<string, unknown> | undefined)?.reviewProvidedAt).toBeUndefined();
  });

  it('請求帶的管理人員證書字號和存著的不同：是改派之前的舊內容，地址與電話也不收；相同時照收（#1665）', () => {
    const stored = { ...BASE, manager: { ...BASE.manager, phone: '0900-000-000' } } as ManagementContractFields;
    const sent = { mailingAddress: '前一位的地址', phone: '0988-000-888' };
    expect(mergeManagementDraft(stored, { manager: { name: '前一位', certificateNo: 'X', ...sent } }, []).manager).toEqual(stored.manager);
    expect(mergeManagementDraft(stored, { manager: { ...stored.manager, ...sent } }, []).manager).toEqual({ ...stored.manager, ...sent });
  });

  describe('電子通知的同意：業者只寫受託人的部分（#1321）', () => {
    const RECORDED = { email: true, platform: false, textVersion: 1, partyId: '01JTESTMANDATOR00000000000', chosenAt: '2026-12-24T01:00:00.000Z' };
    const withMandator = (mandator: unknown): ManagementContractFields => ({ ...BASE, managementTerms: { electronicNotice: { mandator: mandator as never } } });

    it('業者帶了委託人的選擇也丟掉，委託人本人選的原樣保留', () => {
      const forged = { electronicNotice: { mandator: { ...RECORDED, email: false, platform: true }, mandatary: { email: true, platform: true } } };
      const next = mergeManagementDraft(withMandator(RECORDED), { managementTerms: forged }, []);
      expect(next.managementTerms?.electronicNotice).toEqual({ mandator: RECORDED, mandatary: { email: true, platform: true } });
    });

    it('委託人還沒選時，業者帶的勾選不會寫成委託人的選擇', () => {
      const next = mergeManagementDraft(BASE, { managementTerms: { electronicNotice: { mandator: RECORDED } } }, []);
      expect(next.managementTerms?.electronicNotice?.mandator).toBeUndefined();
    });

    it('舊草稿裡業者代勾的，存檔時拿掉，要請委託人選', () => {
      const next = mergeManagementDraft(withMandator({ email: true, platform: true }), { termStart: '2027-01-01' }, []);
      expect(next.managementTerms?.electronicNotice).toEqual({});
    });
  });

  it('不認得的報酬形式變成空值', () => {
    expect(mergeManagementDraft(BASE, { feeMode: 'free' }, []).feeMode).toBeNull();
  });
});

describe('逐個受託單位的事實清單', () => {
  it('單一事實與陣列都統一成陣列', () => {
    const one = { rentalUnitId: 'u1', primaryAuthority: null, propertyNotVerified: true, hasPendingSuspectedDuplicate: false };
    expect(leasingAuthorityFactsList(one)).toEqual([one]);
    expect(leasingAuthorityFactsList([one, one])).toHaveLength(2);
    expect(leasingAuthorityFactsList(undefined)).toEqual([]);
    expect(checkLeasingAuthorityPreconditions(one).blocked).toBe(true);
  });

  it('委託管理合約的詳情說明只顯示第一個沒達標的單位', () => {
    const notice = consentNoticeOfFacts([{ status: 'practice', met: true, unitLabel: 'A' }, { status: 'practice', met: false, unitLabel: 'B' }], 'management');
    expect(notice?.gaps.length).toBeGreaterThan(0);
    expect(consentNoticeOfFacts([{ status: 'practice', met: true }], 'management')).toBeNull();
  });
});
