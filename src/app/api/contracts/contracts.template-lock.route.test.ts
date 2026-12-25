import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { PUT } from './[id]/route';
import { POST } from './route';

// #1492：存草稿不得換掉草稿綁的範本代號與版本，所有合約類型都適用；還沒開放給新草稿的版本只在建立草稿時指定（unopened-template.ts）。
// 接縫：POST /api/contracts、PUT /api/contracts/[id]。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
afterEach(() => vi.unstubAllEnvs());

const OWNER = newUlid();
beforeEach(async () => {
  await kit.reset();
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-tl@example.com', '王大明') ON CONFLICT DO NOTHING`, [OWNER]);
  });
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const req = (method: string, payload: unknown) => new NextRequest('http://localhost/api/x', { method, body: JSON.stringify(payload) });
const put = async (id: string, fields: Record<string, unknown>) => {
  const res = await PUT(req('PUT', { fields }), { params: Promise.resolve({ id }) });
  return { status: res.status, body: await json(res) };
};
const stored = async (id: string) =>
  (await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ fields: Record<string, unknown> }>('SELECT fields FROM org.contracts WHERE id = $1', [id])).rows))[0].fields;
const draft = async (payload: Record<string, unknown>): Promise<string> => {
  const res = await POST(req('POST', payload));
  expect(res.status, await res.clone().text()).toBe(201);
  return (await json(res)).data.id as string;
};

async function asPractice() {
  await seedPracticeOrg(kit, { orgId: kit.orgA, licenses: { brokerage: 'verified' }, broker: { partyId: newUlid(), email: 'broker-tl@example.com', name: '周經紀' } });
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
}
const grant = (kind: 'management' | 'master_lease' | 'letting_mandate') => grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind, submittedByPartyId: OWNER });

const leaseDraft = async () => draft({ property_id: await createVerifiedProperty(kit), case_kind: 'lease' });
async function subleaseDraft(): Promise<string> {
  await asPractice();
  const g = await grant('master_lease');
  const created = await POST(req('POST', { property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId }));
  await activateCase(kit, kit.orgA, (await json(created)).data.case_id, { startDate: '2027-01-01', endDate: '2029-12-31' });
  return draft({ property_id: g.propertyId, case_kind: 'sublease' });
}

/** 每一種合約類型：建立草稿的方法、草稿綁的代號與版本、這次存檔另外改的一欄（證明其他欄位照常存）。 */
const TYPES: [string, () => Promise<string>, { templateId: string; templateVersion: number }, Record<string, unknown>][] = [
  ['住宅租賃', leaseDraft, { templateId: 'residential-lease', templateVersion: 6 }, { extra: '測試約定' }],
  [
    '委託管理',
    async () => {
      await asPractice();
      return draft({ case_kind: 'management', request_id: (await grant('management')).requestId });
    },
    { templateId: 'management-agreement', templateVersion: 6 },
    { termStart: '2026-12-01' },
  ],
  [
    '包租',
    async () => {
      await asPractice();
      const g = await grant('master_lease');
      return draft({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
    },
    { templateId: 'master-lease-agreement', templateVersion: 5 },
    { extra: '測試約定' },
  ],
  ['轉租', subleaseDraft, { templateId: 'sublease-agreement', templateVersion: 3 }, { extra: '測試約定' }],
  [
    '委託租賃',
    async () => {
      await asPractice();
      return draft({ case_kind: 'letting_mandate', request_id: (await grant('letting_mandate')).requestId });
    },
    { templateId: 'letting-mandate-agreement', templateVersion: 1 },
    { rent: 30000 },
  ],
];

const REASON = '存草稿不能更換合約綁的範本，這次帶的範本代號與版本沒有採用。其他欄位已儲存';

describe('存草稿不採用請求帶的範本代號與版本', () => {
  it.each(TYPES)('%s：帶別的版本或別的代號，草稿綁的不變，回應寫明原因，其他欄位照常存', async (_name, create, bound, other) => {
    const id = await create();
    expect(await stored(id)).toMatchObject(bound);
    const ignored = { code: 'template_binding_locked', message: REASON, template_id: bound.templateId, template_version: bound.templateVersion };

    const version = await put(id, { ...other, templateVersion: bound.templateVersion + 1 });
    expect(version.status).toBe(200);
    expect(version.body.data).toMatchObject({ id, template_binding_ignored: ignored });
    expect(await stored(id)).toMatchObject({ ...bound, ...other });

    const template = await put(id, { templateId: 'other-template' });
    expect(template.status).toBe(200);
    expect(template.body.data.template_binding_ignored).toEqual(ignored);
    expect(await stored(id)).toMatchObject(bound);
  });

  it.each(TYPES)('%s：沒帶，或帶的和現在綁的相同，回應沒有這個說明', async (_name, create, bound, other) => {
    const id = await create();
    for (const fields of [other, bound]) {
      const res = await put(id, fields);
      expect(res.status).toBe(200);
      expect(res.body.data).not.toHaveProperty('template_binding_ignored');
    }
    expect(await stored(id)).toMatchObject(bound);
  });

  it('早期沒綁範本的草稿：存檔不會替它綁上版本', async () => {
    const id = await leaseDraft();
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => tx.query(`UPDATE org.contracts SET fields = fields - 'templateId' - 'templateVersion' WHERE id = $1`, [id]));
    const res = await put(id, { templateId: 'residential-lease', templateVersion: 7 });
    expect(res.status).toBe(200);
    expect(res.body.data.template_binding_ignored).toEqual({ code: 'template_binding_locked', message: REASON, template_id: null, template_version: null });
    const fields = await stored(id);
    expect(fields).not.toHaveProperty('templateId');
    expect(fields).not.toHaveProperty('templateVersion');
  });
});

describe('建立草稿時指定還沒開放的版本（NEW_DRAFT_TEMPLATE_VERSIONS）', () => {
  it('沒有設定：住宅租賃綁 v6、轉租綁 v3', async () => {
    expect(await stored(await leaseDraft())).toMatchObject({ templateVersion: 6 });
    expect(await stored(await subleaseDraft())).toMatchObject({ templateVersion: 3 });
  });

  it('測試環境設定後：新草稿綁指定的版本，沒列的類型照舊；之後拿掉設定，已建立的草稿不變', async () => {
    vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', 'lease:7,sublease:4');
    const lease = await leaseDraft();
    expect(await stored(lease)).toMatchObject({ templateId: 'residential-lease', templateVersion: 7 });
    expect(await stored(await subleaseDraft())).toMatchObject({ templateId: 'sublease-agreement', templateVersion: 4 });
    vi.unstubAllEnvs();
    expect((await put(lease, { templateVersion: 6 })).status).toBe(200);
    expect(await stored(lease)).toMatchObject({ templateVersion: 7 });
  });

  it.each([
    ['示範站', { NODE_ENV: 'production', K_SERVICE: 'rent-poc-demo' }],
    ['正式環境', { NODE_ENV: 'production' }],
  ])('%s的環境設定下無效：新草稿仍綁 v6', async (_name, env) => {
    vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', 'lease:7');
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    expect(await stored(await leaseDraft())).toMatchObject({ templateVersion: 6 });
  });
});
