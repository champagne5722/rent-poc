import { describe, expect, it } from 'vitest';
import { lockedPartyRolesOf } from './contract-locked-parties';
import type { RoutingFacts } from './signature-routing/types';

// 草稿合約中業者不能改的當事人（MIL-212 畫面段甲，補丁二）。

const lease = (businessType: 'self_managed' | 'managed'): RoutingFacts => ({ documentType: 'lease', brokerMediated: false, caseKind: 'lease', businessType });

describe('lockedPartyRolesOf', () => {
  it('委託管理合約：委託人（甲方）一律鎖住', () => {
    expect(lockedPartyRolesOf({ contractType: 'management', routing: { documentType: 'management', caseKind: 'management' }, hasSourceRequest: true })).toEqual(['party_a']);
    expect(lockedPartyRolesOf({ contractType: 'management', routing: null, hasSourceRequest: false })).toEqual(['party_a']);
  });

  it('包租合約：只有來自申請的才鎖出租人', () => {
    const routing: RoutingFacts = { documentType: 'lease', brokerMediated: false, caseKind: 'master_lease' };
    expect(lockedPartyRolesOf({ contractType: 'master_lease', routing, hasSourceRequest: true })).toEqual(['party_a']);
    expect(lockedPartyRolesOf({ contractType: 'master_lease', routing, hasSourceRequest: false })).toEqual([]);
  });

  it('租賃合約：代管與自管都鎖出租人（自管的姓名是核對過的姓名，#1286）', () => {
    expect(lockedPartyRolesOf({ contractType: 'lease', routing: lease('managed'), hasSourceRequest: false })).toEqual(['party_a']);
    expect(lockedPartyRolesOf({ contractType: 'lease', routing: lease('self_managed'), hasSourceRequest: false })).toEqual(['party_a']);
    expect(lockedPartyRolesOf({ contractType: 'lease', routing: null, hasSourceRequest: false })).toEqual([]);
  });

  it('轉租合約：不鎖當事人', () => {
    const routing: RoutingFacts = { documentType: 'lease', brokerMediated: false, caseKind: 'sublease' };
    expect(lockedPartyRolesOf({ contractType: 'sublease', routing, hasSourceRequest: true })).toEqual([]);
  });
});
