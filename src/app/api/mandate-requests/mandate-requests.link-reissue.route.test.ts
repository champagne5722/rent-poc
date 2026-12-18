import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { actAsContext, actAsError } from '@/lib/pg/route-test-kit';
import { withTx } from '@/lib/pg/database';
import { Unauthenticated } from '@/lib/request-context';
import {
  actAsAccount,
  expectSameResponse,
  json,
  jsonRequest,
  ownerAccount,
  sampleDraft,
  setupPracticeKit,
  snapshot,
  verifiedPractice,
  type Account,
  type OwnerAccount,
  type PracticeKit,
} from '@/lib/mandate-requests/test-kit';
import { createProxy } from '@/lib/proxy-requests/test-kit';
import { GET as getLink } from './link/[code]/route';
import { POST as postReissue } from './[id]/link/route';
import { GET as getOne } from './[id]/route';
import { GET as getList, POST as postCreate } from './route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let pk: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => pk.store,
}));

// 一般申請的連結重新產生（GitHub #253，手冊稽核的「不順 9」）。
// 做法照代辦申請的重發（MIL-258）：舊碼立刻無效，新碼 7 天有效，明碼只在這次回應出現。
// 與代辦申請不同的一點：屋主打開連結並綁定之後，業者讀到的內容必須與沒人打開時逐位元相同（MIL-206 驗收 13），
// 所以「已被屋主使用」只看申請有沒有送出，不看有沒有綁定。綁定的屋主組織保留，新連結只有它能用。

beforeAll(async () => {
  pk = await setupPracticeKit();
}, 60_000);
afterAll(() => pk.close());

let practice: Account;
let owner: OwnerAccount;
beforeEach(async () => {
  await pk.reset();
  practice = await verifiedPractice(pk, 'practice-a@example.com');
  owner = await ownerAccount(pk, 'wang@example.com');
  actAsAccount(practice, 'practice');
});

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const linkCtx = (code: string) => ({ params: Promise.resolve({ code }) });
const codeOf = (linkPath: string) => linkPath.replace('/request/', '');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const reissue = (id: string) => postReissue(jsonRequest('/x', 'POST'), ctx(id));
const publicLink = async (code: string) => {
  actAsError(new Unauthenticated());
  const res = await snapshot(await getLink(jsonRequest('/x', 'GET'), linkCtx(code)));
  actAsAccount(practice, 'practice');
  return res;
};
const rowOf = async (id: string) => (await pk.registry<Record<string, any>>('SELECT * FROM registry.mandate_requests WHERE id = $1', [id]))[0]; // eslint-disable-line @typescript-eslint/no-explicit-any
const auditOf = async (orgId: string) =>
  (await withTx({ kind: 'org', orgId }, (tx) => tx.query<{ action: string; object_id: string; payload: unknown }>('SELECT * FROM audit.events ORDER BY seq'))).rows;

async function createOk(body: Record<string, unknown> = { kind: 'management' }) {
  const res = await postCreate(jsonRequest('/api/mandate-requests', 'POST', body));
  expect(res.status).toBe(201);
  const data = (await json(res)).data;
  return { ...data, code: codeOf(data.link_path) as string };
}

async function sql(text: string, params: unknown[] = []) {
  await pk.kit.asOwner((db) => db.query(text, params));
}

describe('POST /api/mandate-requests/[id]/link：重新產生連結', () => {
  it('重新產生：201 回新連結，舊連結立即失效，新連結有效，明碼只在這次回應出現', async () => {
    const created = await createOk({ kind: 'management', draft: sampleDraft() });
    expect((await publicLink(created.code)).status).toBe(200);

    const res = await reissue(created.id);
    expect(res.status).toBe(201);
    const data = (await json(res)).data;
    expect(Object.keys(data).sort()).toEqual(['id', 'link_expires_at', 'link_path']);
    const newCode = codeOf(data.link_path);
    expect(newCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newCode).not.toBe(created.code);

    expect((await publicLink(created.code)).status).toBe(404);
    expect((await publicLink(newCode)).status).toBe(200);
  });

  it('舊連結的回應與查無此碼逐位元相同，不洩漏連結存在過', async () => {
    const created = await createOk();
    await reissue(created.id);
    const unknown = await publicLink('A'.repeat(43));
    expect(unknown.status).toBe(404);
    expectSameResponse(await publicLink(created.code), unknown);
  });

  it('資料庫只存新碼的 SHA-256，整列、列表與詳情都找不到明碼，代填資料保留，期限重算成 7 天', async () => {
    const created = await createOk({ kind: 'management', draft: sampleDraft() });
    const before = Date.now();
    const data = (await json(await reissue(created.id))).data;
    const newCode = codeOf(data.link_path);
    const row = await rowOf(created.id);
    expect(row.code_hash).toBe(sha256(newCode));
    expect(JSON.stringify(row)).not.toContain(newCode);
    expect(row.draft).not.toBeNull();
    const until = new Date(row.link_expires_at).getTime();
    expect(until - before).toBeGreaterThan(7 * 24 * 60 * 60 * 1000 - 60_000);
    expect(until - before).toBeLessThan(7 * 24 * 60 * 60 * 1000 + 60_000);
    expect(new Date(data.link_expires_at).getTime()).toBe(until);
    expect(JSON.stringify(await json(await getOne(jsonRequest('/x', 'GET'), ctx(created.id))))).not.toContain(newCode);
    expect(JSON.stringify(await json(await getList()))).not.toContain(newCode);
  });

  it('再重新產生一次：上一個新連結也立即失效', async () => {
    const created = await createOk();
    const first = codeOf((await json(await reissue(created.id))).data.link_path);
    const second = codeOf((await json(await reissue(created.id))).data.link_path);
    expect((await publicLink(created.code)).status).toBe(404);
    expect((await publicLink(first)).status).toBe(404);
    expect((await publicLink(second)).status).toBe(200);
  });

  it('留下稽核紀錄 request.link_reissue，payload 不含舊碼與新碼', async () => {
    const created = await createOk();
    const newCode = codeOf((await json(await reissue(created.id))).data.link_path);
    const events = (await auditOf(practice.orgId)).filter((e) => e.action === 'request.link_reissue');
    expect(events).toHaveLength(1);
    expect(events[0].object_id).toBe(created.id);
    const all = JSON.stringify(await auditOf(practice.orgId));
    expect(all).not.toContain(created.code);
    expect(all).not.toContain(newCode);
  });

  it('不寄任何 email', async () => {
    const created = await createOk();
    const before = pk.mailer.sent.length;
    await reissue(created.id);
    expect(pk.mailer.sent.length).toBe(before);
  });

  it('已送出的申請不能重新產生：409 not_open，申請沒有被改', async () => {
    const created = await createOk();
    await sql(`UPDATE registry.mandate_requests SET status = 'pending_practice', owner_org_id = $2, claimed_at = now(), submitted_at = now() WHERE id = $1`, [created.id, owner.orgId]);
    const before = await rowOf(created.id);
    const res = await reissue(created.id);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('not_open');
    expect((await rowOf(created.id)).code_hash).toBe(before.code_hash);
    expect((await auditOf(practice.orgId)).some((e) => e.action === 'request.link_reissue')).toBe(false);
  });

  it('已收回、未接受的申請也不能重新產生', async () => {
    for (const status of ['withdrawn', 'declined']) {
      const created = await createOk();
      await sql(
        `UPDATE registry.mandate_requests
            SET status = $2, owner_org_id = $3, claimed_at = now(), submitted_at = now(),
                withdrawn_at = CASE WHEN $2 = 'withdrawn' THEN now() END,
                closed_at = CASE WHEN $2 = 'declined' THEN now() END,
                closed_by = CASE WHEN $2 = 'declined' THEN 'practice' END
          WHERE id = $1`,
        [created.id, status, owner.orgId],
      );
      expect((await reissue(created.id)).status).toBe(409);
    }
  });

  it('已過期的申請不能重新產生', async () => {
    const created = await createOk({ kind: 'management', draft: sampleDraft() });
    await sql(`UPDATE registry.mandate_requests SET created_at = now() - interval '10 days', link_expires_at = now() - interval '3 days' WHERE id = $1`, [created.id]);
    const res = await reissue(created.id);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('not_open');
    expect((await rowOf(created.id)).code_hash).toBe(sha256(created.code));
  });

  it('對應的業別已不是已驗證時不能重新產生（與新連結對屋主無效的條件一致）', async () => {
    const created = await createOk({ kind: 'master_lease' });
    await sql(`UPDATE registry.practice_licenses SET state = 'lapsed' WHERE kind = 'master_lease'`);
    expect((await reissue(created.id)).status).toBe(409);
  });

  it('屋主已綁定連結但還沒送出：業者得到的回應與沒人打開時相同，不洩漏屋主有沒有開過', async () => {
    const untouched = await createOk({ kind: 'management', draft: sampleDraft() });
    const claimed = await createOk({ kind: 'management', draft: sampleDraft() });
    await sql('UPDATE registry.mandate_requests SET owner_org_id = $2, claimed_at = now() WHERE id = $1', [claimed.id, owner.orgId]);
    const a = await snapshot(await reissue(untouched.id));
    const b = await snapshot(await reissue(claimed.id));
    const shapeOf = (s: { status: number; text: string }) => {
      const body = JSON.parse(s.text).data;
      return { status: s.status, keys: Object.keys(body).sort(), pathLength: body.link_path.length };
    };
    expect(shapeOf(b)).toEqual(shapeOf(a));
  });

  it('屋主已綁定時，綁定保留：新連結只有已綁定的屋主組織能用，舊連結失效', async () => {
    const created = await createOk();
    await sql('UPDATE registry.mandate_requests SET owner_org_id = $2, claimed_at = now() WHERE id = $1', [created.id, owner.orgId]);
    const newCode = codeOf((await json(await reissue(created.id))).data.link_path);
    expect((await rowOf(created.id)).owner_org_id).toBe(owner.orgId);
    actAsAccount(owner, 'owner');
    const asOwner = await snapshot(await getLink(jsonRequest('/x', 'GET'), linkCtx(newCode)));
    const oldAsOwner = await snapshot(await getLink(jsonRequest('/x', 'GET'), linkCtx(created.code)));
    expect(asOwner.status).toBe(200);
    expect(oldAsOwner.status).toBe(404);
    // 另一個屋主組織拿到新連結也用不了
    actAsContext({ kind: 'org', orgId: pk.kit.orgB, hasPracticeEntity: false, userId: owner.userId, partyId: owner.partyId, role: 'admin', requestId: 't' });
    expect((await snapshot(await getLink(jsonRequest('/x', 'GET'), linkCtx(newCode)))).status).toBe(404);
  });

  it('住宅包租申請同樣能重新產生', async () => {
    const created = await createOk({ kind: 'master_lease' });
    const res = await reissue(created.id);
    expect(res.status).toBe(201);
    expect((await publicLink(codeOf((await json(res)).data.link_path))).status).toBe(200);
  });
});

describe('POST /api/mandate-requests/[id]/link：權限', () => {
  it('唯讀成員 403，什麼都沒改', async () => {
    const created = await createOk();
    actAsAccount(practice, 'practice', 'viewer');
    expect((await reissue(created.id)).status).toBe(403);
    expect((await rowOf(created.id)).code_hash).toBe(sha256(created.code));
  });

  it('staff 能重新產生', async () => {
    const created = await createOk();
    actAsAccount(practice, 'practice', 'staff');
    expect((await reissue(created.id)).status).toBe(201);
  });

  it('屋主的組織 403', async () => {
    const created = await createOk();
    actAsAccount(owner, 'owner');
    expect((await reissue(created.id)).status).toBe(403);
    expect((await rowOf(created.id)).code_hash).toBe(sha256(created.code));
  });

  it('沒有登入回 401', async () => {
    const created = await createOk();
    actAsError(new Unauthenticated());
    expect((await reissue(created.id)).status).toBe(401);
  });

  it('別的業者的申請、不存在的申請、格式錯誤的 ID、代辦申請，回應逐位元相同（404）', async () => {
    const mine = await createOk({ kind: 'management', draft: sampleDraft() });
    const proxy = await createProxy(practice);
    const other = await verifiedPractice(pk, 'practice-b@example.com');
    actAsAccount(other, 'practice');
    const foreign = await snapshot(await reissue(mine.id));
    expect(foreign.status).toBe(404);
    expectSameResponse(await snapshot(await reissue('01ARZ3NDEKTSV4RRFFQ69G5FAV')), foreign);
    expectSameResponse(await snapshot(await reissue('not-an-id')), foreign);
    // 自己的代辦申請走代辦的重發，這個入口不處理
    actAsAccount(practice, 'practice');
    expectSameResponse(await snapshot(await reissue(proxy.id)), foreign);
    expect((await rowOf(proxy.id)).code_hash).toBe(sha256(proxy.code));
    expect((await rowOf(mine.id)).code_hash).toBe(sha256(mine.code));
  });
});
