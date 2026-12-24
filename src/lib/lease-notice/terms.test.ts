import { describe, expect, it } from 'vitest';
import { FILLED_LEASE_NOTICE_TERMS } from './fixtures';
import { LEASE_NOTICE_TERM_LABELS, leaseNoticeTermIssues, leaseNoticeTermsInputError } from './terms';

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
