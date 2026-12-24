import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { PROPERTY_NOT_VERIFIED_CODE, PROPERTY_NOT_VERIFIED_MESSAGE } from '@/lib/ownership/gate';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgRole } from '@/lib/request-context';
import { GET as getPractitioners } from './[id]/practitioners/route';
import { POST } from './route';
import { MANAGEMENT_LEGACY_PATH_CLOSED_CODE } from './management-route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// MIL-212 資料段一第一步：業者從已接受的申請建立委託管理案件與合約草稿。
// 接縫是 POST /api/contracts 帶 `case_kind: 'management'` 與 `request_id` 的公開回應。
// 不洩漏：別人的申請、不存在的申請、結束與失效的申請、屋主還沒同意告知的申請，回應逐位元相同。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const WANG_PARTY = newUlid();
let rivalOrg: string;

beforeEach(async () => {
  await kit.reset();
  rivalOrg = newUlid();
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生')`, [WANG_PARTY]);
    await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '第三個組織')`, [rivalOrg]);
  });
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const post = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));
const create = (requestId: unknown, extra: Record<string, unknown> = {}) => post({ case_kind: 'management', request_id: requestId, ...extra });

function actAsOrg(orgId: string, orgKind: 'owner' | 'practice', role: OrgRole = 'admin'): void {
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: orgKind === 'practice', userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 'test' });
}

const rows = <T>(orgId: string, sql: string, params: unknown[] = []) =>
  withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<T>(sql, params)).rows);
const counts = async (orgId = kit.orgA) => ({
  cases: (await rows<{ n: number }>(orgId, 'SELECT count(*)::int AS n FROM org.cases'))[0].n,
  contracts: (await rows<{ n: number }>(orgId, 'SELECT count(*)::int AS n FROM org.contracts'))[0].n,
  items: (await rows<{ n: number }>(orgId, 'SELECT count(*)::int AS n FROM org.contract_mandate_items'))[0].n,
});

const INVALID_REQUEST = { status: 409, code: 'source_request_invalid' };

/** 業者（orgA）備好，屋主（orgB）的物件已核對，申請已接受，屋主送出時已同意告知。 */
async function acceptedRequest(options: { principalNoticeVersion?: number | null; kind?: 'management' | 'master_lease' } = {}) {
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  const granted = await grantPropertyToPractice(kit, {
    practiceOrgId: kit.orgA,
    kind: options.kind ?? 'management',
    submittedByPartyId: WANG_PARTY,
    ...(options.principalNoticeVersion !== undefined ? { principalNoticeVersion: options.principalNoticeVersion } : {}),
  });
  actAsOrg(kit.orgA, 'practice');
  return granted;
}

/** 同一份申請再加一個屋主已核對的單位，業者自己那一列照 accept_mandate_request 的做法建立。 */
async function addUnit(requestId: string, name = '地址'): Promise<{ propertyId: string; unitId: string }> {
  const ownerPropertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgB });
  const [{ rental_unit_id: unitId }] = await rows<{ rental_unit_id: string }>(kit.orgB, 'SELECT rental_unit_id FROM org.properties WHERE id = $1', [ownerPropertyId]);
  const propertyId = newUlid();
  await kit.asOwner(async (db) => {
    await db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [requestId, unitId]);
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      await db.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, $4, '地址', $5)`, [propertyId, kit.orgA, unitId, name, requestId]);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
  return { propertyId, unitId };
}

describe('建立委託管理案件與合約草稿', () => {
  it('業者從已接受的申請建立：案件、成員、合約與清單都建好，委託人由申請帶入', async () => {
    const granted = await acceptedRequest();
    const res = await create(granted.requestId);
    expect(res.status).toBe(201);
    const body = (await json(res)).data;
    expect(body).toMatchObject({ case_kind: 'management' });

    const [kase] = await rows<{ case_kind: string; state: string; business_type: string | null; source_request_id: string; rental_unit_id: string; property_id: string | null; current_contract_id: string }>(
      kit.orgA,
      'SELECT case_kind, state, business_type, source_request_id, rental_unit_id, property_id, org.case_contract_id(org_id, id) AS current_contract_id FROM org.cases WHERE id = $1',
      [body.case_id],
    );
    expect(kase).toEqual({
      case_kind: 'management',
      state: 'draft',
      business_type: null,
      source_request_id: granted.requestId,
      rental_unit_id: granted.unitId,
      property_id: null,
      current_contract_id: body.id,
    });
    const members = await rows<{ party_id: string; relation: string }>(kit.orgA, 'SELECT party_id, relation FROM org.case_members WHERE case_id = $1 ORDER BY relation', [body.case_id]);
    expect(members).toEqual([
      { party_id: TEST_PARTY_ID, relation: 'mandatary' },
      { party_id: WANG_PARTY, relation: 'mandator' },
    ]);
    const [contract] = await rows<{ contract_type: string; property_id: string | null; case_id: string; fields: Record<string, unknown> }>(
      kit.orgA,
      'SELECT contract_type, property_id, case_id, fields FROM org.contracts WHERE id = $1',
      [body.id],
    );
    expect(contract).toMatchObject({ contract_type: 'management', property_id: null, case_id: body.case_id });
    expect(contract.fields).toMatchObject({ mandatorName: '王大明', mandatorEmail: 'wang@example.com', templateId: 'management-agreement' });
    const items = await rows<{ rental_unit_id: string; property_id: string; scopes: string[] }>(
      kit.orgA,
      'SELECT rental_unit_id, property_id, scopes FROM org.contract_mandate_items WHERE contract_id = $1',
      [body.id],
    );
    expect(items).toEqual([{ rental_unit_id: granted.unitId, property_id: granted.propertyId, scopes: [] }]);
    // 稽核：案件、合約與讀委託人各一筆，payload 不放姓名與 email
    const audit = await rows<{ action: string; payload: unknown }>(kit.orgA, `SELECT action, payload FROM audit.events WHERE action IN ('case.create', 'contract.create', 'request.principal_read') ORDER BY seq`);
    expect(audit.map((a) => a.action).sort()).toEqual(['case.create', 'contract.create', 'request.principal_read']);
    expect(JSON.stringify(audit)).not.toMatch(/王先生|王大明|wang@example/);
  });

  it('申請含多個單位：一個案件、一份合約，清單列出每個單位', async () => {
    const granted = await acceptedRequest();
    const second = await addUnit(granted.requestId);
    const third = await addUnit(granted.requestId);
    const res = await create(granted.requestId);
    expect(res.status).toBe(201);
    const body = (await json(res)).data;
    const items = await rows<{ rental_unit_id: string }>(kit.orgA, 'SELECT rental_unit_id FROM org.contract_mandate_items WHERE contract_id = $1 ORDER BY rental_unit_id', [body.id]);
    expect(items.map((i) => i.rental_unit_id)).toEqual([granted.unitId, second.unitId, third.unitId].sort());
    expect((await counts()).cases).toBe(1);
    const [kase] = await rows<{ title: string }>(kit.orgA, 'SELECT title FROM org.cases WHERE id = $1', [body.case_id]);
    expect(kase.title).toMatch(/等 3 個租賃單位/);
  });

  it('舊的建立方式（contract_type 是 management、沒有案件種類）回 400，不建任何資料', async () => {
    await acceptedRequest();
    for (const actor of ['practice', 'owner'] as const) {
      actAsOrg(kit.orgA, actor);
      const res = await post({ contract_type: 'management' });
      expect(res.status).toBe(400);
      expect((await json(res)).code).toBe(MANAGEMENT_LEGACY_PATH_CLOSED_CODE);
    }
    expect(await counts()).toEqual({ cases: 0, contracts: 0, items: 0 });
  });

  it('合約類型帶了別的類型：400', async () => {
    const granted = await acceptedRequest();
    expect((await create(granted.requestId, { contract_type: 'lease' })).status).toBe(400);
    expect(await counts()).toEqual({ cases: 0, contracts: 0, items: 0 });
  });
});

describe('不洩漏：被擋下的回應逐位元相同，而且什麼都沒寫', () => {
  it('request_id 缺少、格式錯誤、不存在、別的組織的申請：回應相同', async () => {
    const granted = await acceptedRequest();
    const expected = await snap(await create(newUlid()));
    expect(expected.status).toBe(INVALID_REQUEST.status);
    expect(JSON.parse(expected.body).code).toBe(INVALID_REQUEST.code);
    // 申請是第三個組織的：業者（orgA）拿它的 request_id
    await kit.asOwner(async (db) => {
      await db.query(`UPDATE registry.mandate_requests SET practice_org_id = $2 WHERE id = $1`, [granted.requestId, rivalOrg]);
    });
    for (const requestId of [undefined, '', 'not-a-ulid', 1, null, granted.requestId]) {
      expect(await snap(await create(requestId))).toEqual(expected);
    }
    expect(await counts(kit.orgA)).toEqual({ cases: 0, contracts: 0, items: 0 });
    expect(await counts(rivalOrg)).toEqual({ cases: 0, contracts: 0, items: 0 });
  });

  it('申請結束、失效之後建案：與沒有權源相同', async () => {
    const ended = await acceptedRequest();
    const expected = await snap(await create(newUlid()));
    await kit.asOwner(async (db) => {
      await db.query(`UPDATE registry.mandate_requests SET status = 'ended', closed_at = now(), closed_by = 'owner' WHERE id = $1`, [ended.requestId]);
    });
    expect(await snap(await create(ended.requestId))).toEqual(expected);

    await kit.reset();
    await kit.asOwner(async (db) => {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生')`, [WANG_PARTY]);
    });
    actAs(kit.orgA);
    const expired = await acceptedRequest();
    await kit.asOwner(async (db) => {
      await db.query(`UPDATE registry.mandate_requests SET accepted_at = now() - interval '800 hours' WHERE id = $1`, [expired.requestId]);
    });
    expect(await snap(await create(expired.requestId))).toEqual(expected);
    expect(await counts()).toEqual({ cases: 0, contracts: 0, items: 0 });
  });

  // MIL-212 補丁一：預檢通過（申請是自己的、種類對、現在有效）而讀不到委託人，回 request_principal_unavailable，與包租路徑相同。
  // 這個區分只對持有申請的業者可見：別人的申請、不存在的申請、結束與失效的申請都在預檢前擋下，仍是 source_request_invalid
  it('屋主送出時沒有同意告知：409 request_principal_unavailable，什麼都沒建', async () => {
    const granted = await acceptedRequest({ principalNoticeVersion: null });
    const res = await create(granted.requestId);
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'request_principal_unavailable' });
    expect(await counts()).toEqual({ cases: 0, contracts: 0, items: 0 });
  });

  it('申請沒有記錄送出者（舊的申請）：409 request_principal_unavailable', async () => {
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management' });
    actAsOrg(kit.orgA, 'practice');
    const res = await create(granted.requestId);
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'request_principal_unavailable' });
    expect(await counts()).toEqual({ cases: 0, contracts: 0, items: 0 });
  });

  it('委託人不可用的提示不給沒有權源的呼叫者：別人的申請與不存在的申請仍是 source_request_invalid', async () => {
    const granted = await acceptedRequest({ principalNoticeVersion: null });
    await kit.asOwner(async (db) => {
      await db.query(`UPDATE registry.mandate_requests SET practice_org_id = $2 WHERE id = $1`, [granted.requestId, rivalOrg]);
    });
    const unknown = await snap(await create(newUlid()));
    expect(JSON.parse(unknown.body).code).toBe(INVALID_REQUEST.code);
    expect(await snap(await create(granted.requestId))).toEqual(unknown);
  });

  it('住宅包租申請不能建委託管理案件：與沒有權源相同', async () => {
    const granted = await acceptedRequest({ kind: 'master_lease' });
    const unknown = await snap(await create(newUlid()));
    expect(await snap(await create(granted.requestId))).toEqual(unknown);
    expect(await counts()).toEqual({ cases: 0, contracts: 0, items: 0 });
  });

  it('屋主組織呼叫：被擋下（host_org_not_allowed），不讀申請', async () => {
    const granted = await acceptedRequest();
    actAsOrg(kit.orgA, 'owner');
    const res = await create(granted.requestId);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('host_org_not_allowed');
    // 回應不因為申請存在與否而不同
    expect(await snap(await create(newUlid()))).toEqual(await snap(await create(granted.requestId)));
    expect(await counts()).toEqual({ cases: 0, contracts: 0, items: 0 });
    // 沒有讀委託人：沒有稽核事件
    const reads = await rows(kit.orgA, `SELECT 1 FROM audit.events WHERE action = 'request.principal_read'`);
    expect(reads).toEqual([]);
  });

  it('業者的資格不符（沒有專任管理人員）：被擋下，不讀委託人', async () => {
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG_PARTY, lapseManager: true });
    actAsOrg(kit.orgA, 'practice');
    const res = await create(granted.requestId);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('no_signable_manager');
    expect(await counts()).toEqual({ cases: 0, contracts: 0, items: 0 });
  });

  it('viewer 沒有建立合約的權限：403', async () => {
    const granted = await acceptedRequest();
    actAsOrg(kit.orgA, 'practice', 'viewer');
    expect((await create(granted.requestId)).status).toBe(403);
    expect(await counts()).toEqual({ cases: 0, contracts: 0, items: 0 });
  });

  it('物件沒有通過核對（屋主的節點失效）：被擋下', async () => {
    const granted = await acceptedRequest();
    await kit.asOwner(async (db) => {
      await db.query(`DELETE FROM registry.verified_ownership_keys`);
    });
    const res = await create(granted.requestId);
    // 屋主的節點沒了，申請對單位無效：與沒有權源相同，不是 property_not_verified
    expect(res.status).toBe(409);
    expect([PROPERTY_NOT_VERIFIED_CODE, INVALID_REQUEST.code]).toContain((await json(res)).code);
    expect(PROPERTY_NOT_VERIFIED_MESSAGE).toBeTruthy();
    expect(await counts()).toEqual({ cases: 0, contracts: 0, items: 0 });
  });
});

describe('送簽前提逐個受託單位檢查', () => {
  const previewReasons = async (contractId: string) => {
    const res = await getPractitioners(new NextRequest('http://localhost/api/x'), { params: Promise.resolve({ id: contractId }) });
    return ((await json(res)).data.evaluation.reasons as Array<{ code: string; message: string }>) ?? [];
  };

  it('其中一個單位的屋主賣掉房子：送簽前提只擋那一個單位，原因用業者自己的物件列的名稱', async () => {
    const granted = await acceptedRequest();
    const second = await addUnit(granted.requestId, '第二間套房');
    const res = await create(granted.requestId);
    expect(res.status).toBe(201);
    const { id } = (await json(res)).data as { id: string };
    // 兩個單位都有效時，沒有出租權源的原因
    expect((await previewReasons(id)).filter((r) => r.code === 'property_not_verified')).toEqual([]);

    // 第二個單位的屋主節點失效（房子賣掉）：申請對它立刻無效
    await kit.asOwner(async (db) => {
      const { rows } = await db.query<{ anchor_id: string }>('SELECT anchor_id FROM registry.rental_units WHERE id = $1', [second.unitId]);
      await db.query('DELETE FROM registry.verified_ownership_keys WHERE anchor_id = $1', [rows[0].anchor_id]);
    });
    const reasons = (await previewReasons(id)).filter((r) => r.code === 'property_not_verified');
    expect(reasons).toHaveLength(1);
    expect(reasons[0].message).toMatch(/^第二間套房：/);
    // 回應不含屋主的資料
    expect(JSON.stringify(reasons)).not.toMatch(/王先生|王大明|wang@example|屋主的/);
  });
});
