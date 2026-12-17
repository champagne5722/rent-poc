import { describe, expect, it } from 'vitest';
import { routingFactsOf } from './index';

// 合約的分流條件快照換成分流事實（ADR-0030，MIL-203）。期望值寫成字面值。

describe('routingFactsOf：快照', () => {
  it('租賃合約的快照換成分流事實', () => {
    expect(routingFactsOf('lease', { caseKind: 'lease', businessType: 'managed', brokerMediated: true })).toEqual({
      ok: true,
      facts: { documentType: 'lease', caseKind: 'lease', businessType: 'managed', brokerMediated: true },
    });
    expect(routingFactsOf('lease', { caseKind: 'master_lease', brokerMediated: false })).toEqual({
      ok: true,
      facts: { documentType: 'lease', caseKind: 'master_lease', brokerMediated: false },
    });
  });

  it('形狀不對回 invalid_shape：租賃案件沒有業務類型、其他案件帶業務類型、不認得的案件種類', () => {
    for (const stored of [
      { caseKind: 'lease', brokerMediated: false },
      { caseKind: 'sublease', businessType: 'managed', brokerMediated: false },
      { caseKind: 'rental', brokerMediated: false },
      { caseKind: 'lease', businessType: 'master_lease', brokerMediated: false },
    ]) {
      expect(routingFactsOf('lease', stored)).toMatchObject({ ok: false, code: 'invalid_shape' });
    }
  });

  it('矛盾的快照回 undefined_combination：委託管理合約配租賃案件，租賃合約配委託管理案件', () => {
    expect(routingFactsOf('management', { caseKind: 'lease', businessType: 'self_managed', brokerMediated: false })).toMatchObject({
      ok: false,
      code: 'undefined_combination',
    });
    expect(routingFactsOf('lease', { caseKind: 'management', brokerMediated: false })).toMatchObject({
      ok: false,
      code: 'undefined_combination',
    });
  });

  it('包租合約與轉租合約：案件種類由合約類型決定，快照只提供居間', () => {
    expect(routingFactsOf('master_lease', { caseKind: 'lease', businessType: 'managed', brokerMediated: true })).toEqual({
      ok: true,
      facts: { documentType: 'lease', caseKind: 'master_lease', brokerMediated: true },
    });
  });
});
