import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { completeLogin, requestLoginCode } from '@/lib/auth/login-flow';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getOne } from './[id]/route';
import { POST as addMember } from './[id]/members/route';
import { PATCH as replaceMember } from './[id]/members/[memberId]/route';

// 用 Email 加案件成員：各組織只看得到自己填的姓名，帳號名稱不由別人決定，回應推不出 Email 在不在平台（migration 0611）。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(() => kit.reset());

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (payload: unknown) => new NextRequest('http://localhost/api/cases', { method: 'POST', body: JSON.stringify(payload) });
const patch = (payload: unknown) => new NextRequest('http://localhost/api/cases', { method: 'PATCH', body: JSON.stringify(payload) });

async function insertCase(orgId: string): Promise<string> {
  const caseId = newUlid();
  await withTx({ kind: 'org', orgId }, (tx) =>
    tx.query(
      `INSERT INTO org.cases (id, org_id, state, business_type, title, term_start, term_end, monthly_rent, case_kind)
       VALUES ($1, $2, 'active', 'self_managed', '案件', '2026-01-01', '2026-12-31', 20000, 'lease')`,
      [caseId, orgId],
    ),
  );
  return caseId;
}

interface Member {
  id: string;
  partyId: string;
  displayName: string;
  relation: string;
  validUntil: string | null;
}

async function membersOf(orgId: string, caseId: string): Promise<Member[]> {
  actAs(orgId);
  const res = await getOne(new NextRequest('http://localhost/api/cases'), ctx(caseId));
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: { members: Member[] } }).data.members;
}

async function add(orgId: string, caseId: string, email: string, name: string) {
  actAs(orgId);
  const res = await addMember(post({ email, name }), ctx(caseId));
  return { status: res.status, body: (await res.json()) as { data?: { partyId: string }; error?: string } };
}

/** ULID 前 10 碼是毫秒時間。 */
function timeOf(id: string): number {
  let ms = 0;
  for (const ch of id.slice(0, 10)) ms = ms * 32 + '0123456789ABCDEFGHJKMNPQRSTVWXYZ'.indexOf(ch);
  return ms;
}

const partyRow = (email: string) =>
  kit.asOwner(async (db) => (await db.query<{ id: string; display_name: string }>('SELECT id, display_name FROM control.parties WHERE email = $1', [email])).rows[0]);

describe('各組織只看得到自己填的姓名', () => {
  it('兩個組織用同一個 Email 加成員、填不同的姓名：各自看到自己填的', async () => {
    const caseA = await insertCase(kit.orgA);
    const caseB = await insertCase(kit.orgB);
    expect((await add(kit.orgA, caseA, 'person@example.com', '王小明')).status).toBe(201);
    expect((await add(kit.orgB, caseB, 'person@example.com', '陳大文')).status).toBe(201);
    expect((await membersOf(kit.orgB, caseB)).map((m) => m.displayName)).toEqual(['陳大文']);
    expect((await membersOf(kit.orgA, caseA)).map((m) => m.displayName)).toEqual(['王小明']);
  });

  it('更正成別的組織加過的 Email：看到的是自己原本填的姓名，不是別的組織填的', async () => {
    const caseA = await insertCase(kit.orgA);
    const caseB = await insertCase(kit.orgB);
    await add(kit.orgA, caseA, 'known@example.com', '王小明');
    await add(kit.orgB, caseB, 'typo@example.com', '陳大文');
    const [before] = await membersOf(kit.orgB, caseB);
    actAs(kit.orgB);
    const res = await replaceMember(patch({ email: 'known@example.com' }), { params: Promise.resolve({ id: caseB, memberId: before.id }) });
    expect(res.status).toBe(200);
    const active = (await membersOf(kit.orgB, caseB)).filter((m) => m.validUntil === null);
    expect(active.map((m) => m.displayName)).toEqual(['陳大文']);
  });
});

describe('帳號名稱只能本人設定', () => {
  it('還沒註冊的 Email 被組織加成成員：當事人的名稱不是組織填的那個', async () => {
    const caseA = await insertCase(kit.orgA);
    await add(kit.orgA, caseA, 'newcomer@example.com', '別人取的名字');
    expect((await partyRow('newcomer@example.com')).display_name).toBe('newcomer');
  });

  it('之後本人第一次登入：帳號名稱仍然不是組織填的那個；組織照常看到自己填的姓名', async () => {
    const caseA = await insertCase(kit.orgA);
    await add(kit.orgA, caseA, 'newcomer@example.com', '別人取的名字');
    const mailer = createMockMailer();
    const deps = { now: new Date(), secret: 'test-secret', mailer, env: {} };
    expect(await requestLoginCode('newcomer@example.com', deps)).toEqual({ status: 'sent' });
    const code = mailer.sent.at(-1)!.text.match(/\d{6}/)![0];
    expect((await completeLogin('newcomer@example.com', code, deps)).status).toBe('ok');
    expect((await partyRow('newcomer@example.com')).display_name).toBe('newcomer');
    expect((await membersOf(kit.orgA, caseA)).map((m) => m.displayName)).toEqual(['別人取的名字']);
  });
});

describe('回應推不出 Email 在不在平台', () => {
  it('全新的 Email 與已經在平台上的 Email，回應的形狀相同，編號不帶建立時間', async () => {
    const caseA = await insertCase(kit.orgA);
    const caseB = await insertCase(kit.orgB);
    await add(kit.orgA, caseA, 'existing@example.com', '王小明');
    const existing = await add(kit.orgB, caseB, 'existing@example.com', '陳大文');
    const fresh = await add(kit.orgB, caseB, 'fresh@example.com', '林新人');
    expect(existing.status).toBe(201);
    expect(fresh.status).toBe(201);
    expect(Object.keys(fresh.body.data!)).toEqual(Object.keys(existing.body.data!));
    // 剛建立的當事人，編號的時間部分不是現在（隨機取自過去；落在最近一分鐘內的機率約百萬分之一）
    expect(Math.abs(Date.now() - timeOf(fresh.body.data!.partyId))).toBeGreaterThan(60_000);
  });
});

describe('已簽的契約內容不變', () => {
  it('成員的姓名來源改了，合約欄位裡的姓名不受影響', async () => {
    const caseA = await insertCase(kit.orgA);
    const contractId = newUlid();
    await withTx({ kind: 'org', orgId: kit.orgA }, (tx) =>
      tx.query(`INSERT INTO org.contracts (id, org_id, case_id, status, fields) VALUES ($1, $2, $3, 'completed', $4)`, [
        contractId,
        kit.orgA,
        caseA,
        JSON.stringify({ tenantName: '合約上的姓名', tenantEmail: 'signed@example.com' }),
      ]),
    );
    await add(kit.orgA, caseA, 'signed@example.com', '後來填的姓名');
    const fields = await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => (await tx.query<{ fields: { tenantName: string } }>('SELECT fields FROM org.contracts WHERE id = $1', [contractId])).rows[0].fields);
    expect(fields.tenantName).toBe('合約上的姓名');
  });
});
