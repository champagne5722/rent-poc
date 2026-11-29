// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { masterLeaseDownloadAvailable, masterLeaseDownloadUrl, showMasterLeaseDownloadColumn } from './master-lease-download-view';

// 屋主讀已簽包租合約的入口條件（MIL-211 畫面段甲）。

describe('合約卡的欄位', () => {
  it('只有包租案件的非主辦組織（屋主這一側）看得到', () => {
    expect(showMasterLeaseDownloadColumn({ caseKind: 'master_lease', isHost: false })).toBe(true);
    expect(showMasterLeaseDownloadColumn({ caseKind: 'master_lease', isHost: true })).toBe(false);
    for (const caseKind of ['lease', 'sublease', 'management']) {
      expect(showMasterLeaseDownloadColumn({ caseKind, isHost: false })).toBe(false);
    }
  });
});

describe('每一列的連結', () => {
  it('目前的合約而且已簽署完成才有', () => {
    expect(masterLeaseDownloadAvailable({ isCurrent: true, status: 'completed' })).toBe(true);
    expect(masterLeaseDownloadAvailable({ isCurrent: false, status: 'completed' })).toBe(false);
    for (const status of ['draft', 'signing', 'rejected', 'withdrawn', 'expired']) {
      expect(masterLeaseDownloadAvailable({ isCurrent: true, status })).toBe(false);
    }
  });

  it('連到包租合約的 route，路徑的 ID 是案件 ID', () => {
    expect(masterLeaseDownloadUrl('01HZ0000000000000000000001')).toBe('/api/cases/01HZ0000000000000000000001/master-lease-contract');
  });
});
