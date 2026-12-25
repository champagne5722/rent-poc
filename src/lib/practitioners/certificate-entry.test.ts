import { describe, expect, it } from 'vitest';
import { certificateEntryMode, certificateNoticeStep, hasLiveEmployment } from './certificate-entry';

// 「我的證書」的登錄條件（ADR-0022 決議 9，P0-24 AC3）。畫面與伺服器用同一份。純函式，沒有 I/O。

describe('證書資料個資告知走到哪一步', () => {
  it('同意目前版本才算同意', () => {
    expect(certificateNoticeStep({ decision: 'agree', isCurrentVersion: true })).toBe('agreed');
  });

  it('同意的是舊版本時要重新表態', () => {
    expect(certificateNoticeStep({ decision: 'agree', isCurrentVersion: false })).toBe('ask');
  });

  it('不同意目前版本是不同意，不同意舊版本要重新表態', () => {
    expect(certificateNoticeStep({ decision: 'object', isCurrentVersion: true })).toBe('objected');
    expect(certificateNoticeStep({ decision: 'object', isCurrentVersion: false })).toBe('ask');
  });

  it('沒有表態過', () => {
    expect(certificateNoticeStep(null)).toBe('ask');
  });
});

describe('這張證書有沒有未失效的任職', () => {
  it('待驗證與已驗證都算，已失效不算', () => {
    expect(hasLiveEmployment([{ practitionerId: 'P1', state: 'pending' }], 'P1')).toBe(true);
    expect(hasLiveEmployment([{ practitionerId: 'P1', state: 'verified' }], 'P1')).toBe(true);
    expect(hasLiveEmployment([{ practitionerId: 'P1', state: 'lapsed' }], 'P1')).toBe(false);
  });

  it('別張證書的任職不算', () => {
    expect(hasLiveEmployment([{ practitionerId: 'P2', state: 'verified' }], 'P1')).toBe(false);
    expect(hasLiveEmployment([], 'P1')).toBe(false);
  });
});

describe('登錄區塊要做的事', () => {
  const verified = { id: 'P1', state: 'verified' as const };

  it('證書已驗證，沒有未失效的任職：只要建立任職', () => {
    expect(certificateEntryMode(verified, [])).toBe('create_employment');
    expect(certificateEntryMode(verified, [{ practitionerId: 'P1', state: 'lapsed' }])).toBe('create_employment');
  });

  it('證書已驗證，也有任職：不需要送件', () => {
    expect(certificateEntryMode(verified, [{ practitionerId: 'P1', state: 'pending' }])).toBe('nothing_to_do');
  });

  it('還沒登錄、待驗證或已失效：送證書', () => {
    expect(certificateEntryMode(undefined, [])).toBe('submit_certificate');
    expect(certificateEntryMode({ id: 'P1', state: 'pending' }, [])).toBe('submit_certificate');
    expect(certificateEntryMode({ id: 'P1', state: 'lapsed' }, [])).toBe('submit_certificate');
  });
});
