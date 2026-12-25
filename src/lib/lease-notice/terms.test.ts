import { describe, expect, it } from 'vitest';
import { FILLED_LEASE_NOTICE_TERMS } from './fixtures';
import type { LeaseNoticeTerms } from '../types';
import { usesAgreedTerms } from './agreed-terms';
import {
  LEASE_NOTICE_TERM_LABELS,
  MASTER_LEASE_NOTICE_TERMS_PROFILE as MASTER,
  SUBLEASE_NOTICE_TERMS_PROFILE as SUBLEASE,
  leaseNoticeTermIssues,
  leaseNoticeTermsInputError,
  noticeTermsProfileOf,
} from './terms';

// 公告要雙方選擇的項目（#1335）：沒有預設值，沒選的列為送簽前的缺漏。

const L = LEASE_NOTICE_TERM_LABELS;

describe('住宅租賃契約 v7 的選擇項目', () => {
  it('一項都沒選時，列出室內裝修、任意終止、電子通知與公證', () => {
    expect(leaseNoticeTermIssues(undefined)).toEqual([L.restoreOnReturn, L.earlyTermination, L.electronicNotice, L.notarization]);
    expect(leaseNoticeTermIssues({})).toEqual([L.restoreOnReturn, L.earlyTermination, L.electronicNotice, L.notarization]);
  });

  it('全部選好時沒有缺漏', () => {
    expect(leaseNoticeTermIssues(FILLED_LEASE_NOTICE_TERMS)).toEqual([]);
  });

  it('室內裝修選「其他」要寫說明', () => {
    expect(leaseNoticeTermIssues({ ...FILLED_LEASE_NOTICE_TERMS, restoreOnReturn: 'other' })).toEqual([L.restoreOtherNote]);
    expect(leaseNoticeTermIssues({ ...FILLED_LEASE_NOTICE_TERMS, restoreOnReturn: 'other', restoreOtherNote: '  ' })).toEqual([L.restoreOtherNote]);
    expect(leaseNoticeTermIssues({ ...FILLED_LEASE_NOTICE_TERMS, restoreOnReturn: 'other', restoreOtherNote: '拆除層板' })).toEqual([]);
  });

  it('約定電子通知要至少選一種方式；不約定時不問方式', () => {
    expect(leaseNoticeTermIssues({ ...FILLED_LEASE_NOTICE_TERMS, electronicNotice: 'agreed', electronicNoticeWays: [] })).toEqual([L.electronicNoticeWays]);
    expect(leaseNoticeTermIssues({ ...FILLED_LEASE_NOTICE_TERMS, electronicNotice: 'not_agreed', electronicNoticeWays: [] })).toEqual([]);
  });

  it('辦理公證時要選是否逕受強制執行；同意時至少選一款。不辦理公證時兩項都不問', () => {
    const notarized = { ...FILLED_LEASE_NOTICE_TERMS, notarization: 'agreed' as const, enforcement: undefined, enforcementItems: undefined };
    expect(leaseNoticeTermIssues(notarized)).toEqual([L.enforcement]);
    expect(leaseNoticeTermIssues({ ...notarized, enforcement: 'agreed' })).toEqual([L.enforcementItems]);
    expect(leaseNoticeTermIssues({ ...notarized, enforcement: 'agreed', enforcementItems: ['arrears'] })).toEqual([]);
    expect(leaseNoticeTermIssues({ ...notarized, enforcement: 'not_agreed' })).toEqual([]);
    expect(leaseNoticeTermIssues({ ...FILLED_LEASE_NOTICE_TERMS, notarization: 'not_agreed', enforcement: undefined })).toEqual([]);
  });
});

describe('草稿存檔時的形狀檢查', () => {
  it('沒帶、選好的值與清空（null）都接受', () => {
    expect(leaseNoticeTermsInputError(undefined)).toBeNull();
    expect(leaseNoticeTermsInputError(FILLED_LEASE_NOTICE_TERMS)).toBeNull();
    expect(leaseNoticeTermsInputError({ restoreOnReturn: null, electronicNoticeWays: [] })).toBeNull();
    expect(leaseNoticeTermsInputError({ restoreOnReturn: 'other', restoreOtherNote: '拆除層板' })).toBeNull();
  });

  it('不認得的鍵、選項與型別都擋下', () => {
    expect(leaseNoticeTermsInputError('x')).not.toBeNull();
    expect(leaseNoticeTermsInputError({ restoreOnReturn: 'burn' })).not.toBeNull();
    expect(leaseNoticeTermsInputError({ electronicNoticeWays: ['fax'] })).not.toBeNull();
    expect(leaseNoticeTermsInputError({ enforcementItems: 'vacate' })).not.toBeNull();
    expect(leaseNoticeTermsInputError({ restoreOtherNote: 3 })).not.toBeNull();
    expect(leaseNoticeTermsInputError({ restoreOtherNote: 'x'.repeat(201) })).not.toBeNull();
    expect(leaseNoticeTermsInputError({ unknown: 1 })).not.toBeNull();
    // 物件原型上的鍵當成不認得的欄位，不拋出例外（存檔回 400，不是 500）
    expect(leaseNoticeTermsInputError({ constructor: 'x' })).not.toBeNull();
    expect(leaseNoticeTermsInputError(JSON.parse('{"__proto__":"x"}'))).not.toBeNull();
    expect(leaseNoticeTermsInputError({ toString: 'x' })).not.toBeNull();
  });
});

describe('包租與轉租的雙方約定事項（#1316）', () => {
  const M = MASTER.labels;
  const S = SUBLEASE.labels;
  const MASTER_FILLED: LeaseNoticeTerms = { ...FILLED_LEASE_NOTICE_TERMS, otherUse: 'not_allowed', renovation: 'not_allowed', restoreOnReturn: undefined };

  it('一項都沒選時，照各自公告的點次列出；包租多了供他人居住與是否同意室內裝修', () => {
    expect(leaseNoticeTermIssues(undefined, MASTER)).toEqual([M.otherUse, M.renovation, M.earlyTermination, M.electronicNotice, M.notarization]);
    expect(leaseNoticeTermIssues(undefined, SUBLEASE)).toEqual([S.restoreOnReturn, S.earlyTermination, S.electronicNotice, S.notarization]);
  });

  it('缺漏的名稱：期限屆滿前得否終止照公告的寫法，和住宅租賃的「任意終止」不同；同一份契約的名稱不重複', () => {
    expect(M.earlyTermination).toBe('期限屆滿前得否終止租約');
    expect(S.earlyTermination).toBe('期限屆滿前得否終止租約');
    expect(L.earlyTermination).toBe('得否任意終止租約');
    for (const labels of [L, M, S]) expect(new Set(Object.values(labels)).size).toBe(Object.values(labels).length);
  });

  it('包租同意室內裝修：要選費用由誰負擔與返還方式，選其他要寫說明', () => {
    const agreed: LeaseNoticeTerms = { ...MASTER_FILLED, renovation: 'allowed' };
    expect(leaseNoticeTermIssues(agreed, MASTER)).toEqual([M.renovationCostPayer, M.restoreOnReturn]);
    expect(leaseNoticeTermIssues({ ...agreed, renovationCostPayer: 'other', restoreOnReturn: 'other' }, MASTER)).toEqual([M.renovationCostOtherNote, M.restoreOtherNote]);
    expect(leaseNoticeTermIssues({ ...agreed, renovationCostPayer: 'party_b', restoreOnReturn: 'as_is' }, MASTER)).toEqual([]);
  });

  it('包租不同意室內裝修：費用與返還方式都不列', () => {
    expect(leaseNoticeTermIssues(MASTER_FILLED, MASTER)).toEqual([]);
    expect(leaseNoticeTermIssues({ ...MASTER_FILLED, restoreOnReturn: 'other' }, MASTER)).toEqual([]);
  });

  it('電子通知、公證與逕受強制執行的規則和住宅租賃相同', () => {
    for (const [profile, base] of [[MASTER, MASTER_FILLED], [SUBLEASE, FILLED_LEASE_NOTICE_TERMS]] as const) {
      const labels = profile.labels;
      expect(leaseNoticeTermIssues({ ...base, electronicNoticeWays: [] }, profile)).toEqual([labels.electronicNoticeWays]);
      expect(leaseNoticeTermIssues({ ...base, notarization: 'agreed' }, profile)).toEqual([labels.enforcement]);
      expect(leaseNoticeTermIssues({ ...base, notarization: 'agreed', enforcement: 'agreed' }, profile)).toEqual([labels.enforcementItems]);
    }
  });

  it('存草稿：供他人居住與室內裝修的同意、費用只有包租收，選項與長度照檢查', () => {
    const own = { otherUse: 'allowed', renovation: 'allowed', renovationCostPayer: 'other', renovationCostOtherNote: '各半' };
    expect(leaseNoticeTermsInputError(own, MASTER)).toBeNull();
    for (const [key, value] of Object.entries(own)) {
      expect(leaseNoticeTermsInputError({ [key]: value }, SUBLEASE), key).toBe('雙方約定事項有不認得的欄位');
      expect(leaseNoticeTermsInputError({ [key]: value }), key).toBe('雙方約定事項有不認得的欄位');
    }
    expect(leaseNoticeTermsInputError({ renovation: 'maybe' }, MASTER)).toBe(`${M.renovation}的選項有誤`);
    expect(leaseNoticeTermsInputError({ renovationCostPayer: 'split' }, MASTER)).toBe(`${M.renovationCostPayer}的選項有誤`);
    expect(leaseNoticeTermsInputError({ renovationCostOtherNote: '字'.repeat(201) }, MASTER)).toBe(`${M.renovationCostOtherNote}最多 200 字`);
    expect(leaseNoticeTermsInputError({ earlyTermination: 'x' }, SUBLEASE)).toBe('期限屆滿前得否終止租約的選項有誤');
  });

  it('依合約類型取差異；從哪個範本版本起由雙方選：租賃 v7、包租 v6、轉租 v5', () => {
    expect(noticeTermsProfileOf('master_lease')).toBe(MASTER);
    expect(noticeTermsProfileOf('sublease')).toBe(SUBLEASE);
    expect(noticeTermsProfileOf('management')).toBeNull();
    const since = { lease: 7, master_lease: 6, sublease: 5 } as const;
    for (const [type, version] of Object.entries(since) as [keyof typeof since, number][]) {
      expect(usesAgreedTerms(type, { templateVersion: version }), type).toBe(true);
      expect(usesAgreedTerms(type, { templateVersion: version - 1 }), type).toBe(false);
      expect(usesAgreedTerms(type, {}), type).toBe(false);
    }
    expect(usesAgreedTerms('management', { templateVersion: 99 })).toBe(false);
  });
});
