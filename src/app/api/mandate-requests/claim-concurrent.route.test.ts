import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cookieOf, json, jsonRequest, loginNow, setupPracticeKit, verifiedPractice, actAsAccount, type PracticeKit } from '@/lib/mandate-requests/test-kit';
import { asAnotherRequest } from '@/lib/pg/half-write-test-kit';
import { POST as postClaim } from './link/[code]/claim/route';
import { POST as postCreate } from './route';

// 兩個請求同時替同一個工作階段建屋主組織（#1720 失敗卻留下一半 6，PR #1740 事前驗屍審查要求的證據）。
//
// 領取連結分兩步：先備好（prepareClaim，還沒有身分時回「要建組織」的計畫），再開交易建組織並綁定。
// 兩步之間別的請求（另一個分頁）先替同一個工作階段建好了組織時，這個交易的建組織丟 IdentityTaken、整個回滾，
// route 重新備好一次：這時帳號已經有身分，直接用那個組織綁定。
//
// PGlite 只有一條連線，真的並行排不出來。這裡在「備好之後、開交易之前」插入另一個請求的建組織（已提交），
// 之後的每一步都是真的程式：計畫是過期的，交易裡真的丟 IdentityTaken，真的重試。

const between = vi.hoisted(() => ({ run: null as (() => Promise<void>) | null, calls: 0 }));

vi.mock('@/lib/mandate-requests/claim', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/mandate-requests/claim')>();
  return {
    ...real,
    prepareClaim: async (...args: Parameters<typeof real.prepareClaim>) => {
      between.calls += 1;
      const prepared = await real.prepareClaim(...args);
      const run = between.run;
      between.run = null;
      if (run) await run();
      return prepared;
    },
  };
});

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
beforeEach(async () => {
  await pk.reset();
  between.run = null;
  between.calls = 0;
});

const linkCtx = (code: string) => ({ params: Promise.resolve({ code }) });
const claim = (code: string, token: string, body: unknown = {}) =>
  postClaim(jsonRequest(`/api/mandate-requests/link/${code}/claim`, 'POST', body, cookieOf(token)), linkCtx(code));

async function requestCode(): Promise<{ id: string; code: string }> {
  actAsAccount(await verifiedPractice(pk, 'practice-a@example.com'), 'practice');
  const res = await postCreate(jsonRequest('/api/mandate-requests', 'POST', { kind: 'management' }));
  expect(res.status).toBe(201);
  const data = (await json(res)).data as { id: string; link_path: string };
  return { id: data.id, code: data.link_path.replace('/request/', '') };
}

const orgsOf = (email: string) =>
  pk.registry<{ name: string }>(
    `SELECT o.name FROM control.orgs o JOIN control.org_memberships m ON m.org_id = o.id JOIN control.users u ON u.id = m.user_id JOIN control.parties p ON p.id = u.party_id WHERE p.email = $1 ORDER BY o.name`,
    [email],
  );

describe('領取連結時，另一個請求先替同一個工作階段建好了組織', () => {
  it('這個請求的建組織回滾，改用已經建好的那個組織綁定：200，帳號只有一個組織，沒有多出空的組織', async () => {
    const { id, code } = await requestCode();
    const { token } = await loginNow(pk, 'new-owner@example.com');
    const { createOwnerOrg } = await import('@/lib/orgs/onboarding');
    // 另一個分頁在這個請求備好之後、開交易之前，替同一個工作階段建好了屋主組織
    between.run = () =>
      asAnotherRequest(async () => {
        expect(await createOwnerOrg(token, { name: '另一個分頁建的' }, { now: new Date() })).toMatchObject({ status: 'ok' });
      });

    const res = await claim(code, token, { owner_name: '這個請求想建的' });
    expect(res.status).toBe(200);
    const body = (await json(res)).data;
    // 沒有建新的組織：用的是另一個請求建好的
    expect(body.created_owner_org).toBe(false);
    expect(body.request.id).toBe(id);
    // 備好兩次：第一次的計畫過期，回滾之後重新備好
    expect(between.calls).toBe(2);
    expect(await orgsOf('new-owner@example.com')).toEqual([{ name: '另一個分頁建的' }]);
    expect(await pk.registry(`SELECT 1 FROM control.orgs WHERE name = '這個請求想建的'`)).toEqual([]);
  });

  it('沒有別的請求時只備好一次，照常建組織並綁定', async () => {
    const { code } = await requestCode();
    const { token } = await loginNow(pk, 'new-owner@example.com');
    const res = await claim(code, token, { owner_name: '李小姐' });
    expect(res.status).toBe(200);
    expect((await json(res)).data.created_owner_org).toBe(true);
    expect(between.calls).toBe(1);
    expect(await orgsOf('new-owner@example.com')).toEqual([{ name: '李小姐' }]);
  });
});
