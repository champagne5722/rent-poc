// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { businessOptions, chooseSource, creationPermissionNotice, READ_ONLY_CREATE_MESSAGE, sourceKeyOf, MANDATE_BLOCKED_MESSAGE, masterLeaseSources, mandateSources, OWNER_MANDATE_BLOCKED_MESSAGE, SUBLEASE_BLOCKED_MESSAGE, type RequestLite } from './businesses';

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
    expect(mandateSources('management', requests, ['U1', 'U2'])).toEqual([{ requestId: 'R1', propertyId: 'U1', unitCount: 2, rentalUnitIds: ['RU-U1', 'RU-U2'] }]);
  });

  it('委託租賃：被涵蓋的每個租賃單位各一個來源，帶租賃單位編號與名稱', () => {
    const requests = [req('R1', ['U1', 'U2', 'X'], { kind: 'letting_mandate' })];
    expect(mandateSources('letting_mandate', requests, ['U1', 'U2'])).toEqual([
      { requestId: 'R1', propertyId: 'U1', unitCount: 1, rentalUnitIds: ['RU-U1'], rentalUnitId: 'RU-U1', unitName: '名稱 U1' },
      { requestId: 'R1', propertyId: 'U2', unitCount: 1, rentalUnitIds: ['RU-U2'], rentalUnitId: 'RU-U2', unitName: '名稱 U2' },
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

// 一件資產有好幾份已接受的申請，或申請涵蓋好幾個租賃單位時，選單選了之後帶入哪一份（#1249）。
describe('chooseSource：帶入哪一份來源申請', () => {
  const mgmt = (id: string, at: string, units: string[]) => req(id, units, { kind: 'management', accepted_at: at });
  const requests = [mgmt('R-LATE', '2026-12-10T00:00:00Z', ['U1']), mgmt('R-EARLY', '2026-12-01T00:00:00Z', ['U1', 'U2'])];

  it('沒有指定時，帶入最早接受的那一份', () => {
    const sources = mandateSources('management', requests, ['U1', 'U2']);
    expect(chooseSource(sources, '', undefined)?.requestId).toBe('R-EARLY');
  });

  it('入口帶了申請編號（申請詳情的擬約連結）時，用那一份；使用者在對話框改選的值優先', () => {
    const sources = mandateSources('management', requests, ['U1', 'U2']);
    expect(chooseSource(sources, '', 'R-LATE')?.requestId).toBe('R-LATE');
    expect(chooseSource(sources, 'R-EARLY', 'R-LATE')?.requestId).toBe('R-EARLY');
  });

  it('入口帶的申請不涵蓋這件資產時，退回最早的一份，不帶入別人的申請', () => {
    const sources = mandateSources('management', requests, ['U1', 'U2']);
    expect(chooseSource(sources, '', 'R-NOT-MINE')?.requestId).toBe('R-EARLY');
  });

  it('委託租賃一個租賃單位一個來源：預設是最早接受的申請的第一個單位，改選用「申請編號/租賃單位編號」', () => {
    const lettings = [
      req('L1', ['U1', 'U2'], { kind: 'letting_mandate', accepted_at: '2026-12-01T00:00:00Z' }),
      req('L2', ['U3'], { kind: 'letting_mandate', accepted_at: '2026-12-05T00:00:00Z' }),
    ];
    const sources = mandateSources('letting_mandate', lettings, ['U1', 'U2', 'U3']);
    expect(sources.map(sourceKeyOf)).toEqual(['L1/RU-U1', 'L1/RU-U2', 'L2/RU-U3']);
    expect(chooseSource(sources, '', undefined)).toMatchObject({ requestId: 'L1', rentalUnitId: 'RU-U1' });
    expect(chooseSource(sources, 'L1/RU-U2', undefined)).toMatchObject({ requestId: 'L1', rentalUnitId: 'RU-U2' });
    expect(chooseSource(sources, '', 'L2')).toMatchObject({ requestId: 'L2', rentalUnitId: 'RU-U3' });
  });

  // 預設帶入跳過已經有進行中同種案件的來源；使用者改選或入口指定時照指定（#1249 必改 1）
  it('預設跳過單位已有進行中同種案件的來源，帶入第一個還空著的', () => {
    const lettings = [req('L1', ['U1', 'U2'], { kind: 'letting_mandate' })];
    const sources = mandateSources('letting_mandate', lettings, ['U1', 'U2']);
    expect(chooseSource(sources, '', undefined, new Set(['RU-U1']))).toMatchObject({ rentalUnitId: 'RU-U2' });
    const managements = [mgmt('M-EARLY', '2026-12-01T00:00:00Z', ['U1']), mgmt('M-LATE', '2026-12-10T00:00:00Z', ['U2'])];
    expect(chooseSource(mandateSources('management', managements, ['U1', 'U2']), '', undefined, new Set(['RU-U1']))?.requestId).toBe('M-LATE');
  });

  it('委託管理一份申請涵蓋好幾個單位：只要還有一個單位空著就算空著', () => {
    const sources = mandateSources('management', [mgmt('M1', '2026-12-01T00:00:00Z', ['U1', 'U2'])], ['U1', 'U2']);
    expect(chooseSource(sources, '', undefined, new Set(['RU-U1']))?.requestId).toBe('M1');
  });

  it('使用者明確改選時，即使單位已有案件也照指定的帶入；入口帶了申請編號時，申請照指定', () => {
    const sources = mandateSources('letting_mandate', [req('L1', ['U1', 'U2'], { kind: 'letting_mandate' })], ['U1', 'U2']);
    const busy = new Set(['RU-U1']);
    expect(chooseSource(sources, 'L1/RU-U1', undefined, busy)).toMatchObject({ rentalUnitId: 'RU-U1' });
    // 入口帶的申請：申請照指定，申請裡的租賃單位仍先取空著的
    expect(chooseSource(sources, '', 'L1', busy)).toMatchObject({ requestId: 'L1', rentalUnitId: 'RU-U2' });
  });

  it('全部都有案件時退回第一個，由伺服端說明原因', () => {
    const sources = mandateSources('letting_mandate', [req('L1', ['U1'], { kind: 'letting_mandate' })], ['U1']);
    expect(chooseSource(sources, '', undefined, new Set(['RU-U1']))).toMatchObject({ rentalUnitId: 'RU-U1' });
  });

  it('沒有來源時是 null', () => {
    expect(chooseSource([], '', 'R1')).toBeNull();
  });
});

describe('creationPermissionNotice：唯讀成員（#1249）', () => {
  it('不能建立案件時，寫出權限不足與去處，不寫「不存在」', () => {
    const notice = creationPermissionNotice(false);
    expect(notice?.message).toBe(READ_ONLY_CREATE_MESSAGE);
    expect(READ_ONLY_CREATE_MESSAGE).toContain('唯讀');
    expect(READ_ONLY_CREATE_MESSAGE).not.toContain('不存在');
  });

  it('可以建立，或還不知道時沒有提示', () => {
    expect(creationPermissionNotice(true)).toBeNull();
    expect(creationPermissionNotice(undefined)).toBeNull();
  });
});

describe('業者自己新增的分租單位不是來源（#1255）', () => {
  // 伺服端只接受申請原本涵蓋的單位：包租與委託租賃帶分租單位會回 source_request_invalid
  const withSublet = (kind: string) =>
    req('R1', ['W', 'S'], { kind, units: [{ property_id: 'W', rental_unit_id: 'RU-W', name: '整戶' }, { property_id: 'S', rental_unit_id: 'RU-S', name: '301', added_by_practice: true }] });

  it('包租：來源只帶整戶，涵蓋數不算分租單位', () => {
    expect(masterLeaseSources([withSublet('master_lease')], ['W', 'S'])).toEqual([{ requestId: 'R1', propertyId: 'W', unitCount: 1 }]);
  });

  it('包租：申請只剩分租單位在這件資產上時，沒有來源', () => {
    expect(masterLeaseSources([withSublet('master_lease')], ['S'])).toEqual([]);
  });

  it('委託管理：帶入與進行中判斷只用原本涵蓋的單位，涵蓋數照伺服端算（含分租單位）', () => {
    expect(mandateSources('management', [withSublet('management')], ['W', 'S']).map((s) => [s.propertyId, s.unitCount, s.rentalUnitIds])).toEqual([['W', 2, ['RU-W']]]);
  });

  it('委託租賃：選單與預設都沒有分租單位', () => {
    const sources = mandateSources('letting_mandate', [withSublet('letting_mandate')], ['W', 'S']);
    expect(sources.map((s) => s.rentalUnitId)).toEqual(['RU-W']);
    expect(chooseSource(sources, '', undefined, new Set())?.rentalUnitId).toBe('RU-W');
  });

  it('沒有 added_by_practice 的舊資料照舊當作申請涵蓋的單位', () => {
    expect(mandateSources('letting_mandate', [req('R2', ['A'], { kind: 'letting_mandate' })], ['A']).map((s) => s.rentalUnitId)).toEqual(['RU-A']);
  });
});

describe('使用者自己能排除的原因，送出前寫在選項上（#1255）', () => {
  const ctx = { requests: [], assetId: 'A1', unitIds: ['A1'], availableKinds: ['lease', 'sublease'], hostRole: 'practice' as const };
  const block = (code: string) => ({ code, message: `原因 ${code}` });

  it('沒有可簽章的人員：每種案件寫原因，去處是執業人員頁', () => {
    const options = businessOptions({ ...ctx, requests: [req('R1', ['A1'], { kind: 'master_lease' })], caseBlocks: { lease: block('no_signable_manager'), master_lease: block('no_signable_manager'), management: block('no_signable_manager') } });
    for (const kind of ['lease', 'master_lease']) expect(options.find((o) => o.kind === kind)?.blocked).toEqual({ message: '原因 no_signable_manager', next: { href: '/practice', label: '前往執業人員頁' } });
  });

  it('代管租賃沒有生效的委託管理案件：去處是申請', () => {
    const lease = businessOptions({ ...ctx, caseBlocks: { lease: block('no_valid_mandate') } }).find((o) => o.kind === 'lease');
    expect(lease?.blocked).toEqual({ message: '原因 no_valid_mandate', next: { href: '/requests', label: '前往申請' } });
  });

  it('沒有原因，或還不知道資產時：不寫（反例）', () => {
    expect(businessOptions({ ...ctx }).every((o) => o.kind === 'management' || o.kind === 'letting_mandate' || o.blocked === null)).toBe(true);
    expect(businessOptions({ ...ctx, assetId: null, unitIds: null, availableKinds: null, caseBlocks: { lease: block('no_valid_mandate') } }).find((o) => o.kind === 'lease')?.blocked).toBeNull();
  });
});
