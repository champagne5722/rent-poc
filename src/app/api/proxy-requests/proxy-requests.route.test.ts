import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { advanceOwnership, createPropertyAt } from '@/lib/ownership/test-kit';
import { submitMandateRequest } from '@/lib/mandate-requests/owner-repository';
import { withTx } from '@/lib/pg/database';
import { PROXY_CHECK_FAILED_NEXT_STEP } from '@/lib/proxy-requests/stage';
import { auditActionsOf, codeCtx, confirmBody, codeHashOf, createProxy, idCtx, ownerSideCounts, requestRow, shape, uploadTranscript } from '@/lib/proxy-requests/test-kit';
import {
  actAsAccount,
  jsonRequest,
  json,
  ownerAccount,
  sampleDraft,
  setupPracticeKit,
  verifiedPractice,
  type Account,
  type PracticeKit,
} from '@/lib/mandate-requests/test-kit';
import { nextAnchorKey } from '@/lib/pg/route-test-kit';
import { POST as postNormalCreate } from '../mandate-requests/route';
import { POST as postConfirm } from '../proxy-confirm/[code]/confirm/route';
import { GET as getView } from '../proxy-confirm/[code]/route';
import { GET as getOne } from './[id]/route';
import { DELETE as deleteLink, POST as postReissue } from './[id]/link/route';
import { GET as getList, POST as postCreate } from './route';

// 代辦申請的業者端（MIL-258）：建立、連結的作廢與重發、四個階段、別的業者讀不到、權限。
// 屋主端的公開入口在 src/app/api/proxy-confirm 的測試。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let pk: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => pk.store,
}));

beforeAll(async () => {
  pk = await setupPracticeKit();
}, 60_000);
afterAll(() => pk.close());

let practice: Account;
beforeEach(async () => {
  await pk.reset();
  practice = await verifiedPractice(pk, 'practice-a@example.com');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const asPractice = (a: Account = practice, role: 'admin' | 'staff' | 'viewer' = 'admin') => actAsAccount(a, 'practice', role);
const createBody = (body: Record<string, unknown>) => postCreate(jsonRequest('/api/proxy-requests', 'POST', body));
const one = async (id: string, a: Account = practice): Promise<Row> => {
  asPractice(a);
  return (await json(await getOne(jsonRequest('/x', 'GET') as never, idCtx(id)))).data;
};
const publicGet = (code: string) => getView(new Request(`http://localhost/api/proxy-confirm/${code}`) as never, codeCtx(code));
const publicConfirm = (code: string) =>
  postConfirm(
    new Request(`http://localhost/api/proxy-confirm/${code}/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'practice-side-test' },
      body: JSON.stringify(confirmBody()),
    }) as never,
    codeCtx(code),
  );
const reissue = (id: string) => postReissue(jsonRequest('/x', 'POST') as never, idCtx(id));
const revoke = (id: string) => deleteLink(jsonRequest('/x', 'DELETE') as never, idCtx(id));
const codeOf = (linkPath: string) => linkPath.replace('/proxy-confirm/', '');

const VIEW_KEYS = ['created_at', 'has_transcript', 'id', 'kind', 'kind_label', 'link_expires_at', 'link_revoked', 'next_step', 'owner_contact', 'owner_name', 'stage', 'stage_label', 'status'];

describe('建立代辦申請', () => {
  it('建立：201 回申請與確認連結，屋主姓名必填，連結 7 天，階段是待屋主確認', async () => {
    asPractice();
    const res = await createBody({ kind: 'management', owner_name: ' 王小明 ', draft: sampleDraft() });
    expect(res.status).toBe(201);
    const data = (await json(res)).data;
    expect(Object.keys(data).sort()).toEqual([...VIEW_KEYS, 'link_path'].sort());
    expect(data.link_path).toMatch(/^\/proxy-confirm\/[A-Za-z0-9_-]{43}$/);
    expect(data).toMatchObject({ kind: 'management', kind_label: '委託管理申請', stage: 'awaiting_owner', stage_label: '待屋主確認', status: 'pending_owner', owner_name: '王小明', link_revoked: false, has_transcript: false, next_step: null });
    expect(new Date(data.link_expires_at).getTime() - new Date(data.created_at).getTime()).toBe(7 * 24 * 60 * 60 * 1000);
    expect(await auditActionsOf(practice.orgId)).toContain('request.proxy_create');
  });

  it('碼是 256 位元的隨機值：資料庫只存雜湊，明碼不在任何欄位，之後讀不回', async () => {
    const p = await createProxy(practice);
    expect(p.code).toHaveLength(43);
    const row = await requestRow(pk, p.id);
    expect(row.code_hash).toBe(codeHashOf(p.code));
    expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(p.code);
    const stored = await pk.registry<{ hit: boolean }>(`SELECT (m::text LIKE '%' || $1 || '%') AS hit FROM registry.mandate_requests m WHERE id = $2`, [p.code, p.id]);
    expect(stored[0].hit).toBe(false);
    const listed = JSON.stringify(await (async () => { asPractice(); return (await json(await getList())).data; })());
    expect(listed).not.toContain(p.code);
    expect(listed).not.toContain('link_path');
    expect(JSON.stringify(await one(p.id))).not.toContain(p.code);
    expect(await auditActionsOf(practice.orgId)).toContain('request.proxy_create');
    const events = await withTx({ kind: 'org', orgId: practice.orgId }, (tx) => tx.query<{ payload: unknown }>('SELECT payload FROM audit.events'));
    expect(JSON.stringify(events.rows)).not.toContain(p.code);
  });

  it('只收屋主姓名：email 與電話不收，也不存。代填資料只存業者填的物件資料', async () => {
    asPractice();
    const res = await createBody({ kind: 'management', owner_name: '王小明', owner_email: 'x@example.com', owner_phone: '0912', draft: sampleDraft() });
    expect(res.status).toBe(201);
    const data = (await json(res)).data;
    const row = await requestRow(pk, data.id);
    expect(row.proxy_owner).toEqual({ name: '王小明' });
    expect(JSON.stringify(row)).not.toContain('x@example.com');
    expect(JSON.stringify(row)).not.toContain('0912');
  });

  it('建立當下不建任何屋主的組織、使用者或 party，也不寄信', async () => {
    const sentBefore = pk.mailer.sent.length;
    await createProxy(practice);
    expect(await ownerSideCounts(pk)).toEqual({ owner_orgs: 0, proxy_parties: 0, proxy_users: 0, proxy_owners: 0, proxy_memberships: 0 });
    expect(pk.mailer.sent).toHaveLength(sentBefore);
  });

  it.each<[string, Record<string, unknown>, number, string]>([
    ['沒有屋主姓名', { kind: 'management', draft: 'D' }, 400, 'owner_name'],
    ['屋主姓名是空白', { kind: 'management', owner_name: '   ', draft: 'D' }, 400, 'owner_name'],
    ['屋主姓名太長', { kind: 'management', owner_name: '王'.repeat(101), draft: 'D' }, 400, 'owner_name'],
    ['沒有代填資料', { kind: 'management', owner_name: '王小明' }, 400, 'draft'],
    ['代填資料沒有建號', { kind: 'management', owner_name: '王小明', draft: { name: 'x', address: 'y' } }, 400, 'draft'],
    ['種類不對', { kind: 'lease', owner_name: '王小明', draft: 'D' }, 400, 'kind'],
  ])('%s：回 %i，沒有建立任何申請', async (_name, body, status, field) => {
    asPractice();
    const real = { ...body, ...(body.draft === 'D' ? { draft: sampleDraft() } : {}) };
    const res = await createBody(real);
    expect(res.status).toBe(status);
    expect((await json(res)).field).toBe(field);
    expect(await pk.registry('SELECT 1 FROM registry.mandate_requests')).toHaveLength(0);
  });

  it('只有對應業別已驗證的業者能建立：業別沒驗證回 403；屋主組織回 403', async () => {
    const onlyManagement = await verifiedPractice(pk, 'practice-b@example.com', { verified: ['management'] });
    asPractice(onlyManagement);
    const res = await createBody({ kind: 'master_lease', owner_name: '王小明', draft: sampleDraft() });
    expect(res.status).toBe(403);
    expect((await json(res)).code).toBe('license_not_verified');
    const owner = await ownerAccount(pk, 'wang@example.com');
    actAsAccount(owner, 'owner');
    expect((await createBody({ kind: 'management', owner_name: '王小明', draft: sampleDraft() })).status).toBe(403);
    expect(await pk.registry('SELECT 1 FROM registry.mandate_requests')).toHaveLength(0);
  });

  it('權限：viewer 不能建立與管理連結，能讀進度；staff 能建立', async () => {
    const p = await createProxy(practice);
    asPractice(practice, 'viewer');
    expect((await createBody({ kind: 'management', owner_name: '王小明', draft: sampleDraft() })).status).toBe(403);
    expect((await reissue(p.id)).status).toBe(403);
    expect((await revoke(p.id)).status).toBe(403);
    expect((await getList()).status).toBe(200);
    expect((await getOne(jsonRequest('/x', 'GET') as never, idCtx(p.id))).status).toBe(200);
    asPractice(practice, 'staff');
    expect((await createBody({ kind: 'management', owner_name: '王小明', draft: sampleDraft() })).status).toBe(201);
  });

  it('資料庫函式再查一次角色：viewer 直接呼叫建立函式被拒（42501）', async () => {
    const viewer = await pk.kit.asOwner(async (db) => {
      const party = '01ARZ3NDEKTSV4RRFFQ69G5FA0';
      const user = '01ARZ3NDEKTSV4RRFFQ69G5FA1';
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'viewer@example.com', 'v')`, [party]);
      await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [user, party]);
      await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FA2', $1, $2, 'viewer')`, [practice.orgId, user]);
      return party;
    });
    await expect(
      withTx({ kind: 'org', orgId: practice.orgId, partyId: viewer }, (tx) =>
        tx.query(`SELECT * FROM registry.create_proxy_request('01ARZ3NDEKTSV4RRFFQ69G5FA3', 'management', repeat('a', 64), $1::jsonb, '王', now())`, [JSON.stringify(sampleDraft())]),
      ),
    ).rejects.toThrow(/admin 或 staff/);
  });
});

describe('確認連結：作廢與重發', () => {
  it('重發：舊碼立刻無效，新碼 7 天有效，新碼的明碼只在這次回應出現', async () => {
    const p = await createProxy(practice);
    asPractice();
    const res = await reissue(p.id);
    expect(res.status).toBe(201);
    const data = (await json(res)).data;
    expect(Object.keys(data).sort()).toEqual(['id', 'link_expires_at', 'link_path']);
    const newCode = codeOf(data.link_path);
    expect(newCode).not.toBe(p.code);
    expect((await publicGet(p.code)).status).toBe(404);
    expect((await publicGet(newCode)).status).toBe(200);
    const row = await requestRow(pk, p.id);
    expect(row.code_hash).toBe(codeHashOf(newCode));
    expect(JSON.stringify(row)).not.toContain(newCode);
    expect(await auditActionsOf(practice.orgId)).toContain('request.proxy_link_issue');
    expect(JSON.stringify(await one(p.id))).not.toContain(newCode);
  });

  it('作廢：連結立刻無效，業者看得到自己作廢了；已作廢的不能再作廢（409）；重發後恢復', async () => {
    const p = await createProxy(practice);
    asPractice();
    expect((await revoke(p.id)).status).toBe(200);
    // #1521 第 4 項：已作廢的連結不能再作廢
    const again = await revoke(p.id);
    expect(again.status).toBe(409);
    expect((await json(again)).code).toBe('link_already_revoked');
    expect((await publicGet(p.code)).status).toBe(404);
    expect((await publicConfirm(p.code)).status).toBe(404);
    expect((await one(p.id)).link_revoked).toBe(true);
    expect((await one(p.id)).stage).toBe('awaiting_owner');
    expect((await auditActionsOf(practice.orgId)).filter((a) => a === 'request.proxy_link_revoke')).toHaveLength(1);
    asPractice();
    const data = (await json(await reissue(p.id))).data;
    expect((await one(p.id)).link_revoked).toBe(false);
    expect((await publicGet(codeOf(data.link_path))).status).toBe(200);
  });

  // #1521 第 4 項：還沒代傳謄本的申請，連結本來就打不開，重發與作廢都沒有意義
  it('還沒代傳謄本：不能重發也不能作廢（409，no_transcript），什麼都不改；傳了謄本就可以', async () => {
    const p = await createProxy(practice, { transcript: false });
    asPractice();
    const before = await requestRow(pk, p.id);
    const r1 = await reissue(p.id);
    const r2 = await revoke(p.id);
    expect([r1.status, r2.status]).toEqual([409, 409]);
    expect([(await json(r1)).code, (await json(r2)).code]).toEqual(['no_transcript', 'no_transcript']);
    const after = await requestRow(pk, p.id);
    expect({ code_hash: after.code_hash, link_revoked_at: after.link_revoked_at }).toEqual({ code_hash: before.code_hash, link_revoked_at: before.link_revoked_at });
    expect(await auditActionsOf(practice.orgId)).not.toContain('request.proxy_link_revoke');
    expect((await uploadTranscript(practice, p.id)).status).toBe(201);
    asPractice();
    expect((await revoke(p.id)).status).toBe(200);
    expect((await reissue(p.id)).status).toBe(201);
  });

  it('屋主確認之後不能作廢也不能重發（409）：確認的連結已用掉', async () => {
    const p = await createProxy(practice);
    expect((await publicConfirm(p.code)).status).toBe(200);
    asPractice();
    const r1 = await reissue(p.id);
    const r2 = await revoke(p.id);
    expect([r1.status, r2.status]).toEqual([409, 409]);
    expect((await json(r1)).code).toBe('not_open');
    expect((await requestRow(pk, p.id)).link_revoked_at).toBeNull();
  });

  it('連結失效的申請不能重發，列表順手清掉代填資料與謄本檔', async () => {
    const p = await createProxy(practice);
    expect(pk.storeFiles().some((f) => f.includes(p.id))).toBe(true);
    await pk.kit.asOwner((db) =>
      db.query(`UPDATE registry.mandate_requests SET created_at = now() - interval '10 days', link_expires_at = now() - interval '3 days' WHERE id = $1`, [p.id]),
    );
    asPractice();
    expect((await reissue(p.id)).status).toBe(409);
    const list = (await json(await getList())).data as Row[];
    expect(list[0]).toMatchObject({ id: p.id, status: 'expired' });
    const row = await requestRow(pk, p.id);
    expect(row.draft).toBeNull();
    expect(row.draft_transcript).toBeNull();
    expect(pk.storeFiles().some((f) => f.includes(p.id))).toBe(false);
  });

  it('別的業者、一般申請與不存在的申請：重發、作廢、讀取都回同一個 404', async () => {
    const mine = await createProxy(practice);
    const other = await verifiedPractice(pk, 'practice-b@example.com');
    asPractice();
    const normal = await postNormalCreate(jsonRequest('/api/mandate-requests', 'POST', { kind: 'management', draft: sampleDraft() }));
    const normalId = (await json(normal)).data.id as string;
    const missing = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
    const shapes: Awaited<ReturnType<typeof shape>>[] = [];
    for (const [account, id] of [
      [other, mine.id],
      [practice, normalId],
      [practice, missing],
    ] as const) {
      asPractice(account);
      shapes.push(await shape(await reissue(id)), await shape(await revoke(id)), await shape(await getOne(jsonRequest('/x', 'GET') as never, idCtx(id))));
    }
    expect(shapes[0].status).toBe(404);
    for (const s of shapes) expect(s).toEqual(shapes[0]);
    // 別的業者的列表看不到
    asPractice(other);
    expect((await json(await getList())).data).toEqual([]);
    // 沒被動到
    expect((await requestRow(pk, mine.id)).code_hash).toBe(codeHashOf(mine.code));
  });
});

describe('業者讀到的階段', () => {
  async function confirmed() {
    const p = await createProxy(practice);
    expect((await publicConfirm(p.code)).status).toBe(200);
    const side = (await pk.registry<{ org_id: string; party_id: string }>('SELECT org_id, party_id FROM registry.proxy_owners WHERE request_id = $1', [p.id]))[0];
    const propertyId = (await withTx({ kind: 'org', orgId: side.org_id, partyId: side.party_id }, (tx) => tx.query<{ id: string }>('SELECT id FROM org.properties'))).rows[0].id;
    return { p, side, propertyId };
  }

  it('四個階段依序：待屋主確認、屋主已確認且平台核對中、核對未通過、已送出；鍵的集合固定', async () => {
    const p = await createProxy(practice);
    let view = await one(p.id);
    expect(Object.keys(view).sort()).toEqual(VIEW_KEYS);
    expect(view).toMatchObject({ stage: 'awaiting_owner', stage_label: '待屋主確認', next_step: null });

    expect((await publicConfirm(p.code)).status).toBe(200);
    view = await one(p.id);
    expect(view).toMatchObject({ stage: 'checking', stage_label: '屋主已確認，平台核對中', status: 'pending_owner', next_step: null });
    expect(Object.keys(view).sort()).toEqual(VIEW_KEYS);

    const side = (await pk.registry<{ org_id: string; party_id: string }>('SELECT org_id, party_id FROM registry.proxy_owners'))[0];
    const propertyId = (await withTx({ kind: 'org', orgId: side.org_id, partyId: side.party_id }, (tx) => tx.query<{ id: string }>('SELECT id FROM org.properties'))).rows[0].id;
    await advanceOwnership(pk.kit, propertyId, 'failed', { orgId: side.org_id, partyId: side.party_id });
    view = await one(p.id);
    expect(view).toMatchObject({ stage: 'check_failed', stage_label: '核對未通過', next_step: PROXY_CHECK_FAILED_NEXT_STEP });
    expect(Object.keys(view).sort()).toEqual(VIEW_KEYS);
  });

  it('確認後期限改成 30 日：第 8 日仍是待屋主確認而且補送能做，第 31 日失效', async () => {
    const shift = (id: string, days: number) =>
      pk.kit.asOwner((db) =>
        db.query(
          `UPDATE registry.mandate_requests SET created_at = created_at - make_interval(days => $2), link_expires_at = link_expires_at - make_interval(days => $2),
                  claimed_at = claimed_at - make_interval(days => $2), proxy_confirmed_at = proxy_confirmed_at - make_interval(days => $2) WHERE id = $1`,
          [id, days],
        ),
      );
    const a = await confirmed();
    const seconds = (
      await pk.registry<{ s: string }>(
        `SELECT EXTRACT(EPOCH FROM link_expires_at - proxy_confirmed_at)::text AS s FROM registry.mandate_requests WHERE id = $1`,
        [a.p.id],
      )
    )[0].s;
    expect(Number(seconds)).toBe(30 * 24 * 60 * 60);
    await advanceOwnership(pk.kit, a.propertyId, 'verified', { orgId: a.side.org_id, partyId: a.side.party_id });
    await shift(a.p.id, 8);
    expect(await one(a.p.id)).toMatchObject({ status: 'pending_owner', stage: 'checking' });
    const unit = (await pk.registry<{ confirmed_unit_id: string }>('SELECT confirmed_unit_id FROM registry.mandate_requests WHERE id = $1', [a.p.id]))[0].confirmed_unit_id;
    const submitted = await withTx({ kind: 'org', orgId: a.side.org_id, partyId: a.side.party_id }, (tx) => submitMandateRequest(tx, a.p.id, [unit], new Date(), 1));
    expect(submitted.outcome).toBe('submitted');

    const b = await confirmed();
    await shift(b.p.id, 31);
    expect(await one(b.p.id)).toMatchObject({ status: 'expired' });
  });

  it('核對通過、物件成立但還沒補送：仍是「屋主已確認且平台核對中」；送出之後是「已送出」。下游的送出函式不用改', async () => {
    const { p, side, propertyId } = await confirmed();
    await advanceOwnership(pk.kit, propertyId, 'verified', { orgId: side.org_id, partyId: side.party_id });
    expect((await one(p.id)).stage).toBe('checking');
    // 平台不寄信：物件成立的通知 email 寄給代辦帳號（保留網域），派送時被略過，沒有任何信寄到保留網域
    expect(pk.mailer.sent.some((m) => m.to.endsWith('.invalid'))).toBe(false);
    const skipped = await withTx({ kind: 'org', orgId: side.org_id }, (tx) => tx.query<{ status: string }>(`SELECT status FROM org.outbox WHERE action = 'send_email'`));
    expect(skipped.rows.length).toBeGreaterThan(0);
    expect(skipped.rows.every((r) => r.status === 'skipped')).toBe(true);
    // 代辦帳號脈絡內，用既有的送出函式送出（資料段二的補送排程就是做這件事）
    const unit = (await pk.registry<{ confirmed_unit_id: string }>('SELECT confirmed_unit_id FROM registry.mandate_requests WHERE id = $1', [p.id]))[0].confirmed_unit_id;
    const submitted = await withTx({ kind: 'org', orgId: side.org_id, partyId: side.party_id }, (tx) => submitMandateRequest(tx, p.id, [unit], new Date(), 1));
    expect(submitted.outcome).toBe('submitted');
    expect((await one(p.id)).stage).toBe('submitted');
    expect((await one(p.id)).status).toBe('pending_practice');
  });

  it('同一個物件別人已經成立時，代辦帳號通過核對會進個案：業者讀到的內容與核對中逐位元相同，不透露個案的存在', async () => {
    const key = nextAnchorKey();
    const p = await createProxy(practice, { body: { draft: sampleDraft({ anchor: { key } }) } });
    // 別的屋主先把同一個建號核對成立
    await createPropertyAt(pk.kit, 'verified', { orgId: pk.kit.orgA, anchorKey: key });
    expect((await publicConfirm(p.code)).status).toBe(200);
    const side = (await pk.registry<{ org_id: string; party_id: string }>('SELECT org_id, party_id FROM registry.proxy_owners'))[0];
    const propertyId = (await withTx({ kind: 'org', orgId: side.org_id, partyId: side.party_id }, (tx) => tx.query<{ id: string }>('SELECT id FROM org.properties'))).rows[0].id;
    const pending = JSON.stringify(await one(p.id));
    // 營運者通過核對時，判定函式發現別人已經成立，改為保留（held）並開個案。測試工具把 held 當成錯誤丟出
    await expect(advanceOwnership(pk.kit, propertyId, 'verified', { orgId: side.org_id, partyId: side.party_id })).rejects.toThrow('held');
    const conflicts = await pk.registry('SELECT 1 FROM registry.ownership_conflicts');
    expect(conflicts.length).toBeGreaterThan(0);
    expect(JSON.stringify(await one(p.id))).toBe(pending);
  });

  it('屋主有沒有開過連結、有沒有否認，業者讀到的內容逐位元相同', async () => {
    const p = await createProxy(practice);
    const untouched = JSON.stringify(await one(p.id));
    await publicGet(p.code);
    expect(JSON.stringify(await one(p.id))).toBe(untouched);
    const decline = await import('../proxy-confirm/[code]/decline/route');
    const res = await decline.POST(new Request('http://localhost/x', { method: 'POST', body: '{}' }) as never, codeCtx(p.code));
    expect(res.status).toBe(200);
    expect(JSON.stringify(await one(p.id))).toBe(untouched);
  });

  it('別的業者讀不到這個代辦申請與它的進度', async () => {
    const { p } = await confirmed();
    const other = await verifiedPractice(pk, 'practice-b@example.com');
    asPractice(other);
    expect((await json(await getList())).data).toEqual([]);
    expect((await getOne(jsonRequest('/x', 'GET') as never, idCtx(p.id))).status).toBe(404);
  });

  it('核對未通過的出口：業者重新建立一個代辦申請，兩份申請互不影響', async () => {
    const { p, side, propertyId } = await confirmed();
    await advanceOwnership(pk.kit, propertyId, 'failed', { orgId: side.org_id, partyId: side.party_id });
    const again = await createProxy(practice);
    expect((await one(p.id)).stage).toBe('check_failed');
    expect((await one(again.id)).stage).toBe('awaiting_owner');
    expect((await publicConfirm(again.code)).status).toBe(200);
    expect(await ownerSideCounts(pk)).toMatchObject({ proxy_owners: 2 });
  });

  it('GET 回傳的所有欄位都在固定集合內，不含屋主組織、代辦帳號與核對的任何編號', async () => {
    const { p } = await confirmed();
    asPractice();
    const text = JSON.stringify((await json(await getList())).data);
    for (const forbidden of ['owner_org_id', 'org_id', 'party_id', 'user_id', 'confirmed_unit_id', 'proxy_confirmed_at', 'proxy_declined_at', 'node', 'case']) {
      expect(text).not.toContain(forbidden);
    }
    expect(JSON.parse(text)[0].id).toBe(p.id);
  });

  it('代傳謄本沿用既有的 route：確認之前的申請能傳，傳了才有 has_transcript', async () => {
    const p = await createProxy(practice, { transcript: false });
    expect((await one(p.id)).has_transcript).toBe(false);
    expect((await uploadTranscript(practice, p.id)).status).toBe(201);
    expect((await one(p.id)).has_transcript).toBe(true);
  });
});

// 讓 NextRequest 型別被使用（route 的簽名）
void NextRequest;
