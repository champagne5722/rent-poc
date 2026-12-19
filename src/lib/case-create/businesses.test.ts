// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { businessOptions, masterLeaseSources, SUBLEASE_BLOCKED_MESSAGE, type RequestLite } from './businesses';

// 新版建立案件的業務選項與來源申請（#947，ADR-0116、MIL-211）。
const req = (id: string, units: string[], over: Partial<RequestLite> = {}): RequestLite => ({
  id,
  kind: 'master_lease',
  status: 'accepted',
  accepted_at: '2026-12-01T00:00:00Z',
  units: units.map((property_id) => ({ property_id })),
  ...over,
});
const kinds = (o: ReturnType<typeof businessOptions>) => o.map((x) => x.kind);

describe('masterLeaseSources：已接受的住宅包租申請', () => {
  it('只取已接受、種類是包租、涵蓋這件資產任一租賃單位的申請；propertyId 是被涵蓋的單位', () => {
    const requests = [
      req('R1', ['U2', 'U9']),
      req('R2', ['X1']),
      req('R3', ['U1'], { status: 'completed' }),
      req('R4', ['U1'], { kind: 'management' }),
      req('R5', ['U1'], { accepted_at: '2026-11-01T00:00:00Z' }),
    ];
    expect(masterLeaseSources(requests, ['U1', 'U2'])).toEqual([
      { requestId: 'R5', propertyId: 'U1', unitCount: 1 },
      { requestId: 'R1', propertyId: 'U2', unitCount: 1 },
    ]);
  });

  it('unitCount 是申請在這件資產涵蓋的租賃單位數', () => {
    expect(masterLeaseSources([req('R1', ['U1', 'U2', 'U3'])], ['U1', 'U2'])[0]).toMatchObject({ unitCount: 2 });
  });
});

describe('businessOptions', () => {
  const base = { assetId: 'U1', unitIds: ['U1'], availableKinds: ['lease'] as string[] | null };

  it('沒有已接受的申請時不列包租；轉租與租賃照列', () => {
    expect(kinds(businessOptions({ ...base, requests: [] }))).toEqual(['lease', 'sublease']);
    expect(kinds(businessOptions({ ...base, requests: [req('R1', ['U1'], { status: 'pending_practice' })] }))).toEqual(['lease', 'sublease']);
  });

  it('有已接受的申請涵蓋這件資產時列包租', () => {
    expect(kinds(businessOptions({ ...base, requests: [req('R1', ['U1'])] }))).toEqual(['lease', 'master_lease', 'sublease']);
    expect(kinds(businessOptions({ ...base, requests: [req('R1', ['OTHER'])] }))).toEqual(['lease', 'sublease']);
  });

  it('沒有生效的包租案件時，轉租列出並寫明原因與去處', () => {
    const sub = businessOptions({ ...base, requests: [] }).find((o) => o.kind === 'sublease')!;
    expect(sub.blocked).toEqual({ message: SUBLEASE_BLOCKED_MESSAGE, next: { href: '/properties/U1?tab=cases', label: '查看這件資產的案件' } });
  });

  it('伺服端說這件資產能建轉租時不擋；還在查時不擋', () => {
    expect(businessOptions({ ...base, requests: [], availableKinds: ['lease', 'sublease'] }).find((o) => o.kind === 'sublease')!.blocked).toBeNull();
    expect(businessOptions({ ...base, requests: [], availableKinds: null }).find((o) => o.kind === 'sublease')!.blocked).toBeNull();
  });

  it('資產還沒選：任一已接受申請就列包租，轉租照列且不擋', () => {
    const none = { assetId: null, unitIds: null, availableKinds: null };
    expect(kinds(businessOptions({ ...none, requests: [] }))).toEqual(['lease', 'sublease']);
    expect(kinds(businessOptions({ ...none, requests: [req('R1', ['U1'])] }))).toEqual(['lease', 'master_lease', 'sublease']);
    expect(businessOptions({ ...none, requests: [] }).every((o) => o.blocked === null)).toBe(true);
  });

  it('選項的名稱是案件種類名稱', () => {
    expect(businessOptions({ ...base, requests: [req('R1', ['U1'])] }).map((o) => o.label)).toEqual(['租賃案件', '包租案件', '轉租案件']);
  });
});
