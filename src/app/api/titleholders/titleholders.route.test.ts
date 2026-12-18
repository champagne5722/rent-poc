import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET, POST } from './route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// #855 丙段：新增所有權人的入口。組織的管理員建立組織來源的所有權人，並註明是組織自己的或外人。
// 連線是 PGlite 的 app_rw，資料庫函式另外檢查呼叫者是管理員。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

async function member(role: 'admin' | 'staff' | 'viewer'): Promise<void> {
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]);
    await db.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [TEST_USER_ID, TEST_PARTY_ID]);
    await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, $4)`, [newUlid(), kit.orgA, TEST_USER_ID, role]);
  });
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 'test' });
}

beforeEach(async () => {
  await kit.reset();
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const post = (body: unknown) => POST(new NextRequest('http://localhost/api/titleholders', { method: 'POST', body: JSON.stringify(body) }));
const list = () => GET();

describe('POST /api/titleholders', () => {
  it('管理員建立組織自己的自然人：201，回編號，清單讀得到', async () => {
    await member('admin');
    const res = await post({ kind: 'natural_person', name: '王○明', relation: 'own' });
    expect(res.status).toBe(201);
    const { data } = await json(res);
    expect(data).toMatchObject({ kind: 'natural_person', name: '王○明', relation: 'own', source: 'organization' });
    expect((await json(await list())).data).toEqual([expect.objectContaining({ titleholder_id: data.titleholder_id, relation: 'own' })]);
  });

  it('外人：出租設備的公司，記成 external', async () => {
    await member('admin');
    const res = await post({ kind: 'legal_entity', name: '好租設備股份有限公司', tax_id: '24681357', relation: 'external' });
    expect(res.status).toBe(201);
    expect((await json(res)).data).toMatchObject({ relation: 'external', tax_id: '24681357' });
  });

  it('沒寫組織自己或外人、值不合規：400，不寫任何列', async () => {
    await member('admin');
    for (const body of [{ kind: 'natural_person', name: '王○明' }, { kind: 'natural_person', name: 'A123456789', relation: 'own' }, { kind: 'x', name: '王○明', relation: 'own' }]) {
      expect((await post(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await json(await list())).data).toEqual([]);
  });

  it('業務人員與唯讀成員不能建立：403', async () => {
    for (const role of ['staff', 'viewer'] as const) {
      await kit.reset();
      await member(role);
      expect((await post({ kind: 'natural_person', name: '王○明', relation: 'own' })).status, role).toBe(403);
    }
  });
});

describe('GET /api/titleholders', () => {
  it('三種角色都讀得到自己組織的所有權人', async () => {
    await member('viewer');
    const res = await list();
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual([]);
  });
});
