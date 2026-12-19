// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { assetChoices, submitNewCase } from './submit';

const ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('submitNewCase（#946）', () => {
  it('租賃案件：送物件與案件種類到 POST /api/contracts，成功時回文件頁的網址', async () => {
    const fetcher = vi.fn(async () => json(201, { data: { id: 'C1', case_id: 'K1', case_kind: 'lease' } }));
    const result = await submitNewCase({ propertyId: ID, kind: 'lease' }, fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/contracts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ property_id: ID, case_kind: 'lease' }) });
    expect(result).toEqual({ ok: true, href: '/contracts/C1' });
  });

  it('物件未核對（409 property_not_verified）：顯示原因與「查看物件的核對狀態」連結', async () => {
    const result = await submitNewCase({ propertyId: ID, kind: 'lease' }, async () => json(409, { error: '物件尚未通過平台的文件核對', code: 'property_not_verified' }));
    expect(result).toEqual({ ok: false, message: '物件尚未通過平台的文件核對', code: 'property_not_verified', next: { href: `/properties/${ID}`, label: '查看物件的核對狀態' } });
  });

  it('其他被擋下的原因帶各自的去處；沒有碼時回到物件詳情', async () => {
    const practice = await submitNewCase({ propertyId: ID, kind: 'lease' }, async () => json(409, { error: '執業主體還沒核對', code: 'practice_entity_not_verified' }));
    expect(practice).toMatchObject({ ok: false, next: { href: '/practice' } });
    const plain = await submitNewCase({ propertyId: ID, kind: 'lease' }, async () => json(409, { error: '物件已封存，不能建立合約' }));
    expect(plain).toMatchObject({ ok: false, message: '物件已封存，不能建立合約', next: { href: `/properties/${ID}` } });
  });

  it('找不到物件、沒有原文、網路中斷', async () => {
    expect(await submitNewCase({ propertyId: ID, kind: 'lease' }, async () => json(404, { error: '找不到' }))).toMatchObject({ ok: false, next: { href: '/properties' } });
    expect(await submitNewCase({ propertyId: ID, kind: 'lease' }, async () => new Response('x', { status: 500 }))).toEqual({ ok: false, message: '建立失敗，請再試一次' });
    expect(await submitNewCase({ propertyId: ID, kind: 'lease' }, async () => { throw new TypeError('x'); })).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });

  it('成功但沒有合約編號時不當成成功', async () => {
    expect(await submitNewCase({ propertyId: ID, kind: 'lease' }, async () => json(201, { data: {} }))).toEqual({ ok: false, message: '建立失敗，請再試一次' });
  });
});

describe('submitNewCase：包租與轉租（#947）', () => {
  const RID = '01JABCDEFGHJKMNPQRSTVWXYZ1';
  it('包租案件：送來源申請，成功時回文件頁', async () => {
    const fetcher = vi.fn(async () => json(201, { data: { id: 'C2' } }));
    const result = await submitNewCase({ propertyId: ID, kind: 'master_lease', requestId: RID }, fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/contracts', expect.objectContaining({ body: JSON.stringify({ property_id: ID, case_kind: 'master_lease', request_id: RID }) }));
    expect(result).toEqual({ ok: true, href: '/contracts/C2' });
  });

  it('轉租案件：不送申請，只送物件與案件種類', async () => {
    const fetcher = vi.fn(async () => json(201, { data: { id: 'C3' } }));
    await submitNewCase({ propertyId: ID, kind: 'sublease', requestId: RID }, fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/contracts', expect.objectContaining({ body: JSON.stringify({ property_id: ID, case_kind: 'sublease' }) }));
  });

  it('申請不能用來擬約：顯示原因，去處是回到申請', async () => {
    const result = await submitNewCase({ propertyId: ID, kind: 'master_lease', requestId: RID }, async () => json(409, { error: '這份申請不能用來擬約', code: 'source_request_invalid' }));
    expect(result).toEqual({ ok: false, message: '這份申請不能用來擬約', code: 'source_request_invalid', next: { href: `/requests/${RID}`, label: '回到申請' } });
  });

  it('轉租沒有有效的包租案件：去處是這件資產的案件分頁', async () => {
    const result = await submitNewCase({ propertyId: ID, kind: 'sublease' }, async () => json(409, { error: '轉租案件必須連到有效的包租案件', code: 'no_valid_master_lease' }));
    expect(result).toMatchObject({ ok: false, next: { href: `/properties/${ID}?tab=cases`, label: '查看這件資產的案件' } });
  });
});

describe('submitNewCase：委託管理與委託租賃（#948）', () => {
  const RID = '01JABCDEFGHJKMNPQRSTVWXYZ1';
  const UID = '01JABCDEFGHJKMNPQRSTVWXYZ2';
  it('委託管理：只送案件種類與申請，成功時回文件頁', async () => {
    const fetcher = vi.fn(async () => json(201, { data: { id: 'C4' } }));
    const result = await submitNewCase({ kind: 'management', requestId: RID }, fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/contracts', expect.objectContaining({ body: JSON.stringify({ case_kind: 'management', request_id: RID }) }));
    expect(result).toEqual({ ok: true, href: '/contracts/C4' });
  });

  it('委託租賃：送申請與租賃單位', async () => {
    const fetcher = vi.fn(async () => json(201, { data: { id: 'C5' } }));
    await submitNewCase({ kind: 'letting_mandate', requestId: RID, rentalUnitId: UID }, fetcher);
    expect(fetcher).toHaveBeenCalledWith('/api/contracts', expect.objectContaining({ body: JSON.stringify({ case_kind: 'letting_mandate', request_id: RID, rental_unit_id: UID }) }));
  });

  it('申請失效或屋主還沒同意告知：顯示伺服端的原因，去處是回到申請，並帶回錯誤碼供畫面重新載入', async () => {
    for (const code of ['source_request_invalid', 'request_principal_unavailable']) {
      const result = await submitNewCase({ kind: 'management', requestId: RID }, async () => json(409, { error: '原因', code }));
      expect(result).toEqual({ ok: false, message: '原因', code, next: { href: `/requests/${RID}`, label: '回到申請' } });
    }
  });

  it('執業主體或人員的原因去執業頁；沒有碼時回到申請，不指向物件', async () => {
    const practice = await submitNewCase({ kind: 'letting_mandate', requestId: RID }, async () => json(409, { error: '經紀人不足', code: 'no_signable_broker' }));
    expect(practice).toMatchObject({ ok: false, next: { href: '/practice' } });
    const plain = await submitNewCase({ kind: 'management', requestId: RID }, async () => json(409, { error: '不能建立' }));
    expect(plain).toMatchObject({ ok: false, next: { href: `/requests/${RID}`, label: '回到申請' } });
  });

  it('找不到申請（404）：不說找不到資產，去處是回到申請；屋主組織被擋下去資產列表', async () => {
    expect(await submitNewCase({ kind: 'management', requestId: RID }, async () => json(404, {}))).toEqual({ ok: false, message: '找不到這份申請', next: { href: `/requests/${RID}`, label: '回到申請' } });
    const host = await submitNewCase({ kind: 'management', requestId: RID }, async () => json(409, { error: '屋主組織不能建立', code: 'host_org_not_allowed' }));
    expect(host).toMatchObject({ ok: false, next: { href: '/properties' } });
  });

  it('網路中斷：沒有去處', async () => {
    expect(await submitNewCase({ kind: 'management', requestId: RID }, async () => { throw new TypeError('x'); })).toEqual({ ok: false, message: '網路連線失敗，請檢查連線後再試' });
  });
});

describe('assetChoices：案件列表的選資產', () => {
  const group = (id: string, address: string, verification_status: string, stage = 'property', units?: { id: string }[]) => ({ id, address, verification_status, stage, units });
  it('已核對的可選；未核對的列出但標明擋下原因與去處', () => {
    const choices = assetChoices([group('A', '信義路 1 號', 'verified'), group('B', '中山路 2 號', 'pending_verification'), group('C', '和平路 3 號', 'failed')]);
    const by = (id: string) => choices.find((c) => c.id === id);
    expect(by('A')).toEqual({ id: 'A', title: '信義路 1 號', unitIds: ['A'], blocked: null });
    expect(by('B')).toEqual({ id: 'B', title: '中山路 2 號', unitIds: ['B'], blocked: { message: '物件尚未通過平台的文件核對', next: { href: '/properties/B', label: '查看物件的核對狀態' } } });
    expect(by('C')!.blocked).not.toBeNull();
  });
  it('租賃單位編號取自分組裡的單位，沒有單位資料時用資產編號', () => {
    expect(assetChoices([group('A', 'x', 'verified', 'property', [{ id: 'A' }, { id: 'A2' }])])[0]!.unitIds).toEqual(['A', 'A2']);
  });
  it('依地址排序', () => {
    expect(assetChoices([group('B', 'B Rd 2', 'verified'), group('A', 'A Rd 1', 'verified')]).map((c) => c.id)).toEqual(['A', 'B']);
  });
});
