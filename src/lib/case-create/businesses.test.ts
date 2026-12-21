// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { businessOptions, MANDATE_BLOCKED_MESSAGE, masterLeaseSources, mandateSources, OWNER_MANDATE_BLOCKED_MESSAGE, SUBLEASE_BLOCKED_MESSAGE, type RequestLite } from './businesses';

// 新版建立案件的業務選項與來源申請（#947，ADR-0116、MIL-211；#948 加委託管理與委託租賃）。
const req = (id: string, units: string[], over: Partial<RequestLite> = {}): RequestLite => ({
  id,
  kind: 'master_lease',
  status: 'accepted',
  accepted_at: '2026-12-01T00:00:00Z',
  units: units.map((property_id) => ({ property_id, rental_unit_id: `RU-${property_id}`, name: `名稱 ${property_id}` })),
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

describe('mandateSources：已接受的委託管理與委託租賃申請（#948）', () => {
  it('委託管理：一份申請一個來源，propertyId 是被涵蓋的第一個單位，沒有租賃單位欄', () => {
    const requests = [req('R1', ['U1', 'U2', 'X'], { kind: 'management' }), req('R2', ['U1'], { kind: 'management', status: 'pending_owner' }), req('R3', ['U1'], { kind: 'letting_mandate' })];
    expect(mandateSources('management', requests, ['U1', 'U2'])).toEqual([{ requestId: 'R1', propertyId: 'U1', unitCount: 2 }]);
  });

  it('委託租賃：被涵蓋的每個租賃單位各一個來源，帶租賃單位編號與名稱', () => {
    const requests = [req('R1', ['U1', 'U2', 'X'], { kind: 'letting_mandate' })];
    expect(mandateSources('letting_mandate', requests, ['U1', 'U2'])).toEqual([
      { requestId: 'R1', propertyId: 'U1', unitCount: 1, rentalUnitId: 'RU-U1', unitName: '名稱 U1' },
      { requestId: 'R1', propertyId: 'U2', unitCount: 1, rentalUnitId: 'RU-U2', unitName: '名稱 U2' },
    ]);
  });

  it('委託租賃：沒有租賃單位編號的單位不列', () => {
    const r = req('R1', ['U1', 'U2'], { kind: 'letting_mandate' });
    r.units = [{ property_id: 'U1' }, { property_id: 'U2', rental_unit_id: 'RU2' }];
    expect(mandateSources('letting_mandate', [r], ['U1', 'U2']).map((x) => x.rentalUnitId)).toEqual(['RU2']);
  });

  it('依接受時間由早到晚', () => {
    const requests = [req('R2', ['U1'], { kind: 'management' }), req('R1', ['U1'], { kind: 'management', accepted_at: '2026-11-01T00:00:00Z' })];
    expect(mandateSources('management', requests, ['U1']).map((s) => s.requestId)).toEqual(['R1', 'R2']);
  });
});

describe('businessOptions', () => {
  const base = { assetId: 'U1', unitIds: ['U1'], availableKinds: ['lease'] as string[] | null };

  it('沒有已接受的申請時不列包租；租賃、委託管理、委託租賃與轉租照列', () => {
    expect(kinds(businessOptions({ ...base, requests: [] }))).toEqual(['lease', 'management', 'letting_mandate', 'sublease']);
    expect(kinds(businessOptions({ ...base, requests: [req('R1', ['U1'], { status: 'pending_practice' })] }))).toEqual(['lease', 'management', 'letting_mandate', 'sublease']);
  });

  it('有已接受的申請涵蓋這件資產時列包租', () => {
    expect(kinds(businessOptions({ ...base, requests: [req('R1', ['U1'])] }))).toEqual(['lease', 'management', 'letting_mandate', 'master_lease', 'sublease']);
    expect(kinds(businessOptions({ ...base, requests: [req('R1', ['OTHER'])] }))).toEqual(['lease', 'management', 'letting_mandate', 'sublease']);
  });

  it('屋主：委託管理與委託租賃由受託業者建立，屋主不能自己建；文字不寫有沒有已接受的申請，去處是申請頁（#1216，ADR-0112 決議 10）', () => {
    const of = (requests: RequestLite[], kind: string) => businessOptions({ ...base, hostRole: 'owner', requests }).find((o) => o.kind === kind)!;
    for (const kind of ['management', 'letting_mandate'] as const) {
      // 屋主端的申請資料沒有 units，有沒有已接受的申請都一樣
      for (const requests of [[], [req('R1', [], { kind, status: 'accepted' })]]) {
        const blocked = of(requests, kind).blocked!;
        expect(blocked.message).toBe(OWNER_MANDATE_BLOCKED_MESSAGE[kind]);
        expect(blocked.message).not.toMatch(/沒有已接受/);
        expect(blocked.message).toContain('受託');
        expect(blocked.next).toEqual({ href: '/requests', label: '前往申請' });
      }
    }
  });

  it('業者端與還不知道身分時，文字不變', () => {
    const op = businessOptions({ ...base, hostRole: 'practice', requests: [] }).find((o) => o.kind === 'management')!;
    expect(op.blocked?.message).toBe(MANDATE_BLOCKED_MESSAGE.management);
    expect(businessOptions({ ...base, requests: [] }).find((o) => o.kind === 'management')!.blocked?.message).toBe(MANDATE_BLOCKED_MESSAGE.management);
  });

  it('委託管理與委託租賃：沒有已接受的對應申請涵蓋這件資產時列出並寫明原因與去處；有申請時不擋', () => {
    const of = (requests: RequestLite[], kind: string) => businessOptions({ ...base, requests }).find((o) => o.kind === kind)!;
    expect(of([], 'management').blocked).toEqual({ message: MANDATE_BLOCKED_MESSAGE.management, next: { href: '/requests', label: '前往申請' } });
    expect(of([], 'letting_mandate').blocked).toEqual({ message: MANDATE_BLOCKED_MESSAGE.letting_mandate, next: { href: '/requests', label: '前往申請' } });
    expect(of([req('R1', ['U1'], { kind: 'master_lease' })], 'management').blocked).not.toBeNull();
    expect(of([req('R1', ['U1'], { kind: 'management' })], 'management').blocked).toBeNull();
    expect(of([req('R1', ['U1'], { kind: 'management' })], 'letting_mandate').blocked).not.toBeNull();
    expect(of([req('R2', ['U1'], { kind: 'letting_mandate' })], 'letting_mandate').blocked).toBeNull();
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
    expect(kinds(businessOptions({ ...none, requests: [] }))).toEqual(['lease', 'management', 'letting_mandate', 'sublease']);
    expect(kinds(businessOptions({ ...none, requests: [req('R1', ['U1'])] }))).toEqual(['lease', 'management', 'letting_mandate', 'master_lease', 'sublease']);
    expect(businessOptions({ ...none, requests: [] }).every((o) => o.blocked === null)).toBe(true);
  });

  it('選項的名稱是案件種類名稱', () => {
    expect(businessOptions({ ...base, requests: [req('R1', ['U1'])] }).map((o) => o.label)).toEqual(['租賃案件', '委託管理案件', '委託租賃案件', '包租案件', '轉租案件']);
  });
});
