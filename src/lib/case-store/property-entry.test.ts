import { describe, expect, it } from 'vitest';
import { routingSnapshotFor } from '../contract-types';
import { contractTypeForNewCase, leaseOutCaseKind, routingForNewCase } from './property-entry';

// MIL-199 與 MIL-209 的接點：新建案件入口由案件種類決定合約類型與分流條件。純函式，不連資料庫。

describe('contractTypeForNewCase', () => {
  it('租賃案件建租賃合約，包租案件建包租合約，轉租案件建轉租合約', () => {
    expect(contractTypeForNewCase('lease')).toBe('lease');
    expect(contractTypeForNewCase('master_lease')).toBe('master_lease');
    expect(contractTypeForNewCase('sublease')).toBe('sublease');
  });
});

describe('案件的分流條件與合約的分流快照一致', () => {
  it.each([
    ['practice', 'master_lease'],
    ['practice', 'sublease'],
  ] as const)('%s 組織建 %s 案件：兩邊的分流條件相同', (hostRole, caseKind) => {
    for (const brokerMediated of [false, true]) {
      expect(routingForNewCase(hostRole, caseKind, brokerMediated)).toEqual(
        routingSnapshotFor(contractTypeForNewCase(caseKind), brokerMediated),
      );
    }
  });

  it('租賃案件沒有合約的分流快照，案件端的條件由組織種類決定', () => {
    expect(routingSnapshotFor(contractTypeForNewCase('lease'), false)).toBeUndefined();
    expect(routingForNewCase('owner', 'lease', false)).toEqual({ caseKind: 'lease', businessType: 'self_managed', brokerMediated: false });
    expect(routingForNewCase('practice', 'lease', false)).toEqual({ caseKind: 'lease', businessType: 'managed', brokerMediated: false });
  });

  it('組織種類不能建這種案件：案件端回 null', () => {
    expect(routingForNewCase('owner', 'master_lease', false)).toBeNull();
    expect(routingForNewCase('owner', 'sublease', false)).toBeNull();
  });
});

describe('從詢問擬約要建哪一種案件（leaseOutCaseKind，#1454）', () => {
  const both = ['management', 'master_lease'] as const;
  it.each([
    ['屋主（不是經由申請持有）', { viaRequest: false, requestKinds: [], masterLeaseActive: false, mandateActive: false }, 'lease'],
    ['屋主，即使傳入包租生效中也不看', { viaRequest: false, requestKinds: [], masterLeaseActive: true, mandateActive: false }, 'lease'],
    ['只有委託管理申請（代管業者）', { viaRequest: true, requestKinds: ['management'], masterLeaseActive: false, mandateActive: true }, 'lease'],
    ['只有委託管理申請，委託管理沒生效', { viaRequest: true, requestKinds: ['management'], masterLeaseActive: false, mandateActive: false }, 'lease'],
    ['只有住宅包租申請（包租業者）', { viaRequest: true, requestKinds: ['master_lease'], masterLeaseActive: true, mandateActive: false }, 'sublease'],
    ['只有住宅包租申請，包租沒生效', { viaRequest: true, requestKinds: ['master_lease'], masterLeaseActive: false, mandateActive: false }, 'sublease'],
    ['兩種申請都有，兩件案件都生效', { viaRequest: true, requestKinds: both, masterLeaseActive: true, mandateActive: true }, 'sublease'],
    ['兩種申請都有，只有包租生效', { viaRequest: true, requestKinds: both, masterLeaseActive: true, mandateActive: false }, 'sublease'],
    ['兩種申請都有，只有委託管理生效', { viaRequest: true, requestKinds: both, masterLeaseActive: false, mandateActive: true }, 'lease'],
    ['兩種申請都有，兩件都沒生效（建立時回 no_valid_master_lease）', { viaRequest: true, requestKinds: both, masterLeaseActive: false, mandateActive: false }, 'sublease'],
  ] as const)('%s', (_label, facts, expected) => {
    expect(leaseOutCaseKind({ ...facts, requestKinds: [...facts.requestKinds] })).toBe(expected);
  });
});
