import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createContractSubscriber, ReviewPeriodRefusal } from '@/lib/contract-signing';
import { proxyAccountEmail } from '@/lib/auth/reserved-email';
import { DATA_DIR } from '@/lib/db';
import { withTx } from '@/lib/pg/database';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { actAs, nextAnchorKey, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { PROXY_OWNER_ONLINE_SIGN_CODE, PROXY_OWNER_ONLINE_SIGN_MESSAGE, ProxyOwnerSignRefusal } from '@/lib/send-preconditions/proxy-owner';
import { GET as getPractitioners } from './[id]/practitioners/route';
import { PUT } from './[id]/route';
import { POST as send } from './[id]/send/route';
import { POST as createProperty } from '../properties/route';
import { POST as create } from './route';
import { deliverDraft } from './review-delivery-test-kit';
import { checkThenSend } from './send-check-test-kit';

// 代辦帳號的線上簽署擋（MIL-258 資料段二，第 20 條）。簽署人的 email 是保留網域（代辦帳號）時，線上簽署送不出去，要改用紙本簽署。
// 閘門：送簽前的檢查（prepareContractSend，預覽共用）與合約訂閱者的 beforeSend（最後防線）。紙本不受影響。
// 這個檔用租賃合約驗證 route 與 beforeSend。四種契約的欄位判斷在 src/lib/send-preconditions/proxy-owner.test.ts。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-proxy-owner-')),
  };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/contracts/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const asA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);

const SIGNATURE_FIELDS = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];
const readyFields = (landlordEmail: string) => ({
  landlordName: '林房東',
  landlordEmail,
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  startDate: '2026-09-01',
  endDate: '2027-08-31',
});

/** 欄位齊全、簽名框設好、已記錄交付日（審閱期已過）的租賃草稿。出租人的 email 由參數決定。 */
async function readyDraft(landlordEmail: string): Promise<string> {
  // 自營租賃的出租人 Email 是屋主帳號的 Email，存檔 API 不收（#1286 鎖住出租人）。代辦帳號的情境由帳號的 Email 表示
  await kit.asOwner((db) => db.query('UPDATE control.parties SET email = $2 WHERE id = $1', [TEST_PARTY_ID, landlordEmail]));
  const propertyRes = await createProperty(
    new NextRequest('http://localhost/api/properties', {
      method: 'POST',
      body: JSON.stringify({ name: '大安區溫馨兩房', address: '台北市大安區某路 1 號', default_rent: 20000, anchor: { key: nextAnchorKey() } }),
    }),
  );
  const propertyId = (await json(propertyRes)).data.id;
  await verifyProperty(kit, propertyId);
  const res = await create(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  const id = (await json(res)).data.id;
  expect((await PUT(req('PUT', { fields: readyFields(landlordEmail), signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(id))).status).toBe(200);
  await deliverDraft(id);
  return id;
}

const PROXY_EMAIL = proxyAccountEmail(newUlid());
const previewReasons = async (id: string) => (await json(await getPractitioners(req('GET'), ctx(id)))).data.evaluation as { ok: boolean; reasons: Array<{ code: string; message: string }> };

describe('送簽前的檢查：簽署人是代辦帳號時列出固定的原因', () => {
  it('送簽 route 回 400，原因是固定的碼與訊息，合約維持草稿', async () => {
    const id = await readyDraft(PROXY_EMAIL);
    // 送簽前檢查 API 與送簽一致（#1116）
    const { res } = await checkThenSend(id);
    expect(res.status).toBe(400);
    const body = await json(res);
    expect(body.reasons).toEqual([{ code: PROXY_OWNER_ONLINE_SIGN_CODE, message: PROXY_OWNER_ONLINE_SIGN_MESSAGE }]);
    expect(body.error).toContain('這位屋主沒有帳號，請改用紙本簽署');
    const status = await asA(async (tx) => (await tx.query<{ status: string }>('SELECT status FROM org.contracts WHERE id = $1', [id])).rows[0].status);
    expect(status).toBe('draft');
  });

  it('建約精靈的預覽帶同一個原因，與送簽的原因逐位元相同', async () => {
    const id = await readyDraft(PROXY_EMAIL);
    const preview = await previewReasons(id);
    expect(preview.ok).toBe(false);
    expect(preview.reasons).toEqual([{ code: PROXY_OWNER_ONLINE_SIGN_CODE, message: PROXY_OWNER_ONLINE_SIGN_MESSAGE }]);
    const sent = await json(await send(req('POST'), ctx(id)));
    expect(JSON.stringify(sent.reasons)).toBe(JSON.stringify(preview.reasons));
  });

  it('對照：簽署人都是真的 email，沒有這個原因，線上送簽成功', async () => {
    const id = await readyDraft('landlord@example.com');
    const preview = await previewReasons(id);
    expect(preview.reasons.map((r) => r.code)).not.toContain(PROXY_OWNER_ONLINE_SIGN_CODE);
    expect(preview.ok).toBe(true);
    expect((await send(req('POST'), ctx(id))).status).toBe(200);
  });
});

describe('合約訂閱者的 beforeSend 是最後防線', () => {
  it('線上與沒指定方式：409 加固定的碼，不是審閱期的拒絕', async () => {
    const id = await readyDraft(PROXY_EMAIL);
    const subject = { type: 'contract', id } as const;
    const subscriber = createContractSubscriber({ now: () => new Date() });
    for (const info of [{ method: 'online' as const }, undefined]) {
      const refused = asA((tx) => subscriber.beforeSend!(tx, subject, info));
      await expect(refused).rejects.toMatchObject({ status: 409, code: PROXY_OWNER_ONLINE_SIGN_CODE, message: PROXY_OWNER_ONLINE_SIGN_MESSAGE });
      await expect(asA((tx) => subscriber.beforeSend!(tx, subject, info))).rejects.toBeInstanceOf(ProxyOwnerSignRefusal);
      await expect(asA((tx) => subscriber.beforeSend!(tx, subject, info))).rejects.not.toBeInstanceOf(ReviewPeriodRefusal);
    }
  });

  it('紙本不受影響：同一份合約 beforeSend 放行', async () => {
    const id = await readyDraft(PROXY_EMAIL);
    const subscriber = createContractSubscriber({ now: () => new Date() });
    await expect(asA((tx) => subscriber.beforeSend!(tx, { type: 'contract', id }, { method: 'paper' }))).resolves.toBeUndefined();
  });

  it('簽署人是真的 email：放行', async () => {
    const id = await readyDraft('landlord@example.com');
    const subscriber = createContractSubscriber({ now: () => new Date() });
    await expect(asA((tx) => subscriber.beforeSend!(tx, { type: 'contract', id }, { method: 'online' }))).resolves.toBeUndefined();
  });
});
