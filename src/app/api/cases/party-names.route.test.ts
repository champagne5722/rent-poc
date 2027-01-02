import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccount } from '@/lib/auth/account-service';
import { completeLogin, requestLoginCode } from '@/lib/auth/login-flow';
import { createMockMailer } from '@/lib/mailer/mock-mailer';
import { withTx } from '@/lib/pg/test-tx';
import { actAs, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getOne } from './[id]/route';
import { POST as addMember } from './[id]/members/route';
import { PATCH as patchMember } from './[id]/members/[memberId]/route';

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
const memberCtx = (id: string, memberId: string) => ({ params: Promise.resolve({ id, memberId }) });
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

const namesOf = async (orgId: string, caseId: string) => (await membersOf(orgId, caseId)).filter((m) => m.validUntil === null).map((m) => m.displayName);

async function add(orgId: string, caseId: string, email: string, name: string) {
  actAs(orgId);
  const res = await addMember(post({ email, name }), ctx(caseId));
  return { status: res.status, body: (await res.json()) as { data?: Record<string, string>; error?: string } };
}

const partyRow = (email: string) =>
  kit.asOwner(async (db) => (await db.query<{ id: string; display_name: string }>('SELECT id, display_name FROM control.parties WHERE email = $1', [email])).rows[0]);

/** 上線前就有的成員列：沒有填的姓名。 */
async function insertLegacyMember(orgId: string, caseId: string, email: string, relation: 'lessee' | 'co_lessee' | 'lessor'): Promise<string> {
  const id = newUlid();
  await withTx({ kind: 'org', orgId }, async (tx) => {
    await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, 'x') ON CONFLICT (email) DO NOTHING`, [newUlid(), email]);
    await tx.query(
      `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) SELECT $1, $2, $3, p.id, $5 FROM control.parties p WHERE p.email = $4`,
      [id, orgId, caseId, email, relation],
    );
  });
  return id;
}

const insertContract = (orgId: string, caseId: string, fields: Record<string, string>) =>
  withTx({ kind: 'org', orgId }, (tx) =>
    tx.query(`INSERT INTO org.contracts (id, org_id, case_id, status, fields) VALUES ($1, $2, $3, 'completed', $4)`, [newUlid(), orgId, caseId, JSON.stringify(fields)]),
  );

describe('各組織只看得到自己填的姓名', () => {
  it('兩個組織用同一個 Email 加成員、填不同的姓名：各自看到自己填的', async () => {
    const caseA = await insertCase(kit.orgA);
    const caseB = await insertCase(kit.orgB);
    expect((await add(kit.orgA, caseA, 'person@example.com', '王小明')).status).toBe(201);
    expect((await add(kit.orgB, caseB, 'person@example.com', '陳大文')).status).toBe(201);
    expect(await namesOf(kit.orgB, caseB)).toEqual(['陳大文']);
    expect(await namesOf(kit.orgA, caseA)).toEqual(['王小明']);
  });

  it('更正成別的組織加過的 Email：看到的是自己原本填的姓名，不是別的組織填的', async () => {
    const caseA = await insertCase(kit.orgA);
    const caseB = await insertCase(kit.orgB);
    await add(kit.orgA, caseA, 'known@example.com', '王小明');
    await add(kit.orgB, caseB, 'typo@example.com', '陳大文');
    const [before] = await membersOf(kit.orgB, caseB);
    actAs(kit.orgB);
    const res = await patchMember(patch({ email: 'known@example.com' }), memberCtx(caseB, before.id));
    expect(res.status).toBe(200);
    expect(await namesOf(kit.orgB, caseB)).toEqual(['陳大文']);
  });

  it('成員列沒有姓名的共同承租人顯示空白：別的組織替同一個人填的姓名不會出現，對方有沒有帳號也看不出來', async () => {
    const caseA = await insertCase(kit.orgA);
    const caseB = await insertCase(kit.orgB);
    await add(kit.orgA, caseA, 'shared@example.com', '王小明');
    await insertLegacyMember(kit.orgB, caseB, 'shared@example.com', 'co_lessee');
    await insertLegacyMember(kit.orgB, caseB, 'nobody@example.com', 'co_lessee');
    expect(await namesOf(kit.orgB, caseB)).toEqual(['', '']);
    const before = await membersOf(kit.orgB, caseB);
    // 兩列除了編號、Email 與加入時間，其他欄位都相同（編號是另一張票 #1818）
    const same = before.map((m) => ({ ...m, id: '', partyId: '', email: '', validFrom: '' }));
    expect(same[0]).toEqual(same[1]);
    // 其中一位之後自己註冊：主辦組織看到的每一個欄位都和註冊之前一樣
    await withTx({ kind: 'control' }, (tx) => createAccount(tx, { email: 'shared@example.com', now: new Date() }));
    expect(await membersOf(kit.orgB, caseB)).toEqual(before);
  });

  it('成員列沒有姓名的承租人：顯示主辦組織自己在這件案件的合約填的乙方姓名；別的組織的合約不算', async () => {
    const caseA = await insertCase(kit.orgA);
    const caseB = await insertCase(kit.orgB);
    await insertContract(kit.orgA, caseA, { tenantName: '甲填的姓名', tenantEmail: 'Tenant@Example.com ' });
    await insertLegacyMember(kit.orgA, caseA, 'tenant@example.com', 'lessee');
    await insertLegacyMember(kit.orgB, caseB, 'tenant@example.com', 'lessee');
    expect(await namesOf(kit.orgA, caseA)).toEqual(['甲填的姓名']);
    expect(await namesOf(kit.orgB, caseB)).toEqual(['']);
  });
});

describe('主辦組織自己重新填姓名', () => {
  it('只送姓名：改的是這一列成員上的姓名，Email 與成員列不換；別的組織看到的不變', async () => {
    const caseA = await insertCase(kit.orgA);
    const caseB = await insertCase(kit.orgB);
    await add(kit.orgA, caseA, 'refill@example.com', '王小明');
    const legacyId = await insertLegacyMember(kit.orgB, caseB, 'refill@example.com', 'co_lessee');
    actAs(kit.orgB);
    const res = await patchMember(patch({ name: ' 乙重新填的 ' }), memberCtx(caseB, legacyId));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { memberId: legacyId } });
    const after = await membersOf(kit.orgB, caseB);
    expect(after.map((m) => [m.id, m.displayName, m.validUntil])).toEqual([[legacyId, '乙重新填的', null]]);
    expect(await namesOf(kit.orgA, caseA)).toEqual(['王小明']);
    expect((await partyRow('refill@example.com')).display_name).toBe('refill');
  });

  it('姓名空白回 400；別的組織的成員列回 404；不是承租人或共同承租人回 409', async () => {
    const caseA = await insertCase(kit.orgA);
    const caseB = await insertCase(kit.orgB);
    await add(kit.orgA, caseA, 'refill@example.com', '王小明');
    const [memberA] = await membersOf(kit.orgA, caseA);
    actAs(kit.orgA);
    expect((await patchMember(patch({ name: '  ' }), memberCtx(caseA, memberA.id))).status).toBe(400);
    actAs(kit.orgB);
    expect((await patchMember(patch({ name: '乙想改甲的' }), memberCtx(caseB, memberA.id))).status).toBe(404);
    expect(await namesOf(kit.orgA, caseA)).toEqual(['王小明']);
    // 出租人不是承租人或共同承租人：不能改，姓名原樣
    const lessorId = await insertLegacyMember(kit.orgA, caseA, 'lessor@example.com', 'lessor');
    actAs(kit.orgA);
    const refused = await patchMember(patch({ name: '改出租人的姓名' }), memberCtx(caseA, lessorId));
    expect(refused.status).toBe(409);
    const refusedEmail = await patchMember(patch({ email: 'other@example.com' }), memberCtx(caseA, lessorId));
    expect(refusedEmail.status).toBe(409);
    expect((await membersOf(kit.orgA, caseA)).filter((m) => m.relation === 'lessor')).toEqual([expect.objectContaining({ id: lessorId, email: 'lessor@example.com', displayName: 'lessor', validUntil: null })]);
  });
});

describe('帳號名稱不由別人決定', () => {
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
    expect(await requestLoginCode('newcomer@example.com', deps)).toEqual({ status: 'sent', codeLength: 6 });
    const code = mailer.sent.at(-1)!.text.match(/\d{6}/)![0];
    expect((await completeLogin('newcomer@example.com', code, deps)).status).toBe('ok');
    expect((await partyRow('newcomer@example.com')).display_name).toBe('newcomer');
    expect(await namesOf(kit.orgA, caseA)).toEqual(['別人取的名字']);
  });

  it('資料庫也擋：網站的連線直接把姓名寫進當事人，存下來的仍是 Email 的 @ 前段', async () => {
    await withTx({ kind: 'org', orgId: kit.orgA }, (tx) =>
      tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'direct@example.com', '直接寫入的姓名')`, [newUlid()]),
    );
    expect((await partyRow('direct@example.com')).display_name).toBe('direct');
  });
});

describe('回應推不出 Email 在不在平台', () => {
  it('全新的 Email 與已經在平台上的 Email：回應的形狀相同，只有這件案件裡的成員編號，沒有當事人編號', async () => {
    const caseA = await insertCase(kit.orgA);
    const caseB = await insertCase(kit.orgB);
    await add(kit.orgA, caseA, 'existing@example.com', '王小明');
    await withTx({ kind: 'control' }, (tx) => createAccount(tx, { email: 'existing@example.com', now: new Date() }));
    const existing = await add(kit.orgB, caseB, 'existing@example.com', '陳大文');
    const fresh = await add(kit.orgB, caseB, 'fresh@example.com', '林新人');
    expect([existing.status, fresh.status]).toEqual([201, 201]);
    expect(Object.keys(existing.body.data!)).toEqual(['memberId']);
    expect(Object.keys(fresh.body.data!)).toEqual(['memberId']);
    const rows = await membersOf(kit.orgB, caseB);
    expect(rows.map((m) => m.id).sort()).toEqual([existing.body.data!.memberId, fresh.body.data!.memberId].sort());
    // 每個編號對到的是自己加的那一列，不是對調或共用
    expect(rows.find((m) => m.id === existing.body.data!.memberId)).toMatchObject({ displayName: '陳大文', relation: 'co_lessee' });
    expect(rows.find((m) => m.id === fresh.body.data!.memberId)).toMatchObject({ displayName: '林新人', relation: 'co_lessee' });
    const partyIds = [(await partyRow('existing@example.com')).id, (await partyRow('fresh@example.com')).id];
    expect(JSON.stringify([existing.body, fresh.body])).not.toContain(partyIds[0]);
    expect(JSON.stringify([existing.body, fresh.body])).not.toContain(partyIds[1]);
  });

  it('更正 Email 的回應也只有成員編號', async () => {
    const caseB = await insertCase(kit.orgB);
    await add(kit.orgB, caseB, 'typo@example.com', '陳大文');
    const [before] = await membersOf(kit.orgB, caseB);
    actAs(kit.orgB);
    const res = await patchMember(patch({ email: 'right@example.com' }), memberCtx(caseB, before.id));
    const body = (await res.json()) as { data: Record<string, string> };
    expect(Object.keys(body.data)).toEqual(['memberId']);
    const active = (await membersOf(kit.orgB, caseB)).filter((m) => m.validUntil === null);
    expect(active.map((m) => m.id)).toEqual([body.data.memberId]);
    expect(body.data.memberId).not.toBe((await partyRow('right@example.com')).id);
  });
});

describe('已簽的契約內容不變', () => {
  it('成員的姓名改了，合約欄位裡的姓名不受影響', async () => {
    const caseA = await insertCase(kit.orgA);
    await insertContract(kit.orgA, caseA, { tenantName: '合約上的姓名', tenantEmail: 'signed@example.com' });
    await add(kit.orgA, caseA, 'signed@example.com', '後來填的姓名');
    const [member] = await membersOf(kit.orgA, caseA);
    actAs(kit.orgA);
    expect((await patchMember(patch({ name: '再改一次' }), memberCtx(caseA, member.id))).status).toBe(200);
    const fields = await withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => (await tx.query<{ fields: { tenantName: string } }>('SELECT fields FROM org.contracts WHERE case_id = $1', [caseA])).rows[0].fields);
    expect(fields.tenantName).toBe('合約上的姓名');
  });
});
