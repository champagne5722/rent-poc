import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postCreateNormal } from '@/app/api/mandate-requests/route';
import { POST as postConfirm } from '@/app/api/proxy-confirm/[code]/confirm/route';
import { advanceOwnership } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAsError } from '@/lib/pg/route-test-kit';
import { codeCtx, confirmBody, createProxy } from '@/lib/proxy-requests/test-kit';
import { Unauthenticated } from '@/lib/request-context';
import { submitMandateRequest } from './owner-repository';
import { loadLinkPage, loadRequestDetail } from './page-load';
import { actAsAccount, jsonRequest, json, sampleDraft, setupPracticeKit, verifiedPractice, type Account, type PracticeKit } from './test-kit';

// MIL-263 段一：舊的申請詳情頁 /requests/[id] 遇到代辦申請時的導向，與連結頁對壞碼的載入結果。
// 連線是 PGlite 的 app_rw，RLS 生效。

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

const publicConfirm = (code: string) =>
  postConfirm(
    new Request(`http://localhost/api/proxy-confirm/${code}/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'page-load-proxy-test' },
      body: JSON.stringify(confirmBody()),
    }) as never,
    codeCtx(code),
  );

async function detailAs(account: Account, id: string) {
  actAsAccount(account, 'practice');
  return loadRequestDetail(id);
}

/** 代辦申請的屋主端（代辦帳號）脈絡與物件。屋主確認之後才有。 */
async function ownerSideOf(requestId: string) {
  const side = (await pk.registry<{ org_id: string; party_id: string }>('SELECT org_id, party_id FROM registry.proxy_owners WHERE request_id = $1', [requestId]))[0];
  const ctx = { orgId: side.org_id, partyId: side.party_id };
  const propertyId = (await withTx({ kind: 'org', ...ctx }, (tx) => tx.query<{ id: string }>('SELECT id FROM org.properties'))).rows[0].id;
  return { ctx, propertyId };
}

describe('loadRequestDetail：業者開代辦申請的舊詳情頁', () => {
  it('待屋主確認、核對中、核對未通過：導向進度頁（kind 是 proxy，帶申請 ID）', async () => {
    const p = await createProxy(practice);
    expect(await detailAs(practice, p.id)).toEqual({ kind: 'proxy', id: p.id });

    expect((await publicConfirm(p.code)).status).toBe(200);
    expect(await detailAs(practice, p.id)).toEqual({ kind: 'proxy', id: p.id });

    const { ctx, propertyId } = await ownerSideOf(p.id);
    await advanceOwnership(pk.kit, propertyId, 'failed', ctx);
    expect(await detailAs(practice, p.id)).toEqual({ kind: 'proxy', id: p.id });
  });

  it('已送出之後：留在舊頁（kind 是 practice）', async () => {
    const p = await createProxy(practice);
    expect((await publicConfirm(p.code)).status).toBe(200);
    const { ctx, propertyId } = await ownerSideOf(p.id);
    await advanceOwnership(pk.kit, propertyId, 'verified', ctx);
    const unit = (await pk.registry<{ confirmed_unit_id: string }>('SELECT confirmed_unit_id FROM registry.mandate_requests WHERE id = $1', [p.id]))[0].confirmed_unit_id;
    const submitted = await withTx({ kind: 'org', ...ctx }, (tx) => submitMandateRequest(tx, p.id, [unit], new Date(), 1));
    expect(submitted.outcome).toBe('submitted');
    expect((await detailAs(practice, p.id)).kind).toBe('practice');
  });

  it('一般申請：留在舊頁，不導向', async () => {
    actAsAccount(practice, 'practice');
    const res = await postCreateNormal(jsonRequest('/api/mandate-requests', 'POST', { kind: 'management', draft: sampleDraft() }));
    expect(res.status).toBe(201);
    const id = (await json(res)).data.id as string;
    expect((await detailAs(practice, id)).kind).toBe('practice');
  });

  it('別的業者的代辦申請與不存在的申請：都是 not_found，不導向，也看不出申請存在', async () => {
    const p = await createProxy(practice);
    const other = await verifiedPractice(pk, 'practice-b@example.com');
    expect(await detailAs(other, p.id)).toEqual({ kind: 'not_found' });
    expect(await detailAs(practice, '01HZZZZZZZZZZZZZZZZZZZZZZZ')).toEqual({ kind: 'not_found' });
    expect(await detailAs(practice, 'not-an-id')).toEqual({ kind: 'not_found' });
  });
});

describe('loadLinkPage：連結頁的資料載入', () => {
  it('格式不合的碼與查無此碼：載入結果相同（invalid），登入前與登入後都一樣', async () => {
    const unknown = 'A'.repeat(43);
    for (const login of [false, true]) {
      if (login) actAsAccount(practice, 'practice');
      else actAsError(new Unauthenticated());
      const expected = await loadLinkPage(unknown);
      expect(expected).toEqual({ kind: 'invalid' });
      for (const code of ['a', 'short', 'A'.repeat(42), 'A'.repeat(44), `${'A'.repeat(42)}!`, '中文的碼', 'A'.repeat(300), '%', '..']) {
        expect(await loadLinkPage(code), code).toEqual(expected);
      }
    }
  });
});
