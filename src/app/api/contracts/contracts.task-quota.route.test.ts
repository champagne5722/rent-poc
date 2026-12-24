import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATA_DIR } from '@/lib/db';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { actAs, nextAnchorKey, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { signing } from '@/lib/signing-module';
import { createDottedSignProvider, type DottedSignRequest } from '@/lib/signing-module/dottedsign-adapter';
import { POST as createProperty } from '../properties/route';
import { POST as send } from './[id]/send/route';
import { GET, PUT } from './[id]/route';
import { POST as create } from './route';
import { deliverDraft } from './review-delivery-test-kit';

// #1445：點點簽沙盒往回 24 小時已有 20 個任務時，人在示範站按送簽：送簽不成功，合約留在草稿，已記錄的交付日不清空，
// 回應是說明原因與最早可再送簽的時間，不是 502 加點點簽的原始回應。
// 簽署模組的送簽換成「點點簽 adapter 接假的沙盒」：建立任務回 403 over_task_usage，任務清單回往回 24 小時的 20 個任務。不呼叫真的沙盒。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-task-quota-')),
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
afterEach(() => {
  vi.restoreAllMocks();
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/contracts/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });

const SIGNATURE_FIELDS = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];
const READY_FIELDS = {
  landlordName: '林房東',
  landlordEmail: 'landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  startDate: '2026-09-01',
  endDate: '2027-08-31',
};

async function readyDraft(): Promise<string> {
  const property = await createProperty(
    new NextRequest('http://localhost/api/properties', {
      method: 'POST',
      body: JSON.stringify({ name: '大安區溫馨兩房', address: '台北市大安區某路 1 號', default_rent: 20000, anchor: { key: nextAnchorKey() } }),
    }),
  );
  const propertyId = (await json(property)).data.id;
  await verifyProperty(kit, propertyId);
  const res = await create(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  const id = (await json(res)).data.id;
  await PUT(req('PUT', { fields: READY_FIELDS, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(id));
  await deliverDraft(id);
  return id;
}

const NOW = new Date('2026-12-24T12:47:00Z');
// 最舊的一份在 2026-12-24 12:00Z 建立，2026-12-25 12:00Z（台北 20:00）釋出
const CREATED = [Math.floor(Date.parse('2026-12-24T12:00:00Z') / 1000), ...Array.from({ length: 19 }, (_, i) => Math.floor(NOW.getTime() / 1000) - (i + 1) * 60)];

/** 假的點點簽沙盒：建立任務回 403 over_task_usage，任務清單回 CREATED。environment 決定是沙盒還是正式環境。 */
function overUsageProvider(environment: 'sandbox' | 'production') {
  const request: DottedSignRequest = async (path, init) => {
    if (path === '/v1/sign_tasks' && init?.method === 'POST') {
      throw new Error('點點簽 API /v1/sign_tasks 失敗（403）：{"error_code":403032,"error_message":"over task usage","error_key":"over_task_usage"}');
    }
    if (path.startsWith('/v1/sign_tasks/list')) return { data: { total_pages: 1, current_page: 1, tasks: CREATED.map((created_at, i) => ({ task_id: i + 1, file_name: 'x.pdf', created_at })) } };
    throw new Error(`沒有預期的請求：${path}`);
  };
  return createDottedSignProvider({ request, clientSecret: 's', environment, now: () => NOW });
}

/** 送簽時改走假的點點簽：建任務失敗的錯誤照原樣從簽署模組丟出。 */
function sendThrough(environment: 'sandbox' | 'production') {
  const provider = overUsageProvider(environment);
  vi.spyOn(signing, 'send').mockImplementation(async (subject, document, signers) => {
    await provider.createTask({ subject, document, signers });
    throw new Error('不應該走到這裡');
  });
}

describe('點點簽任務額度用完時的送簽（#1445）', () => {
  it('沙盒：回 429 與說明的訊息（含最早可再送簽的台北時間），不是 502 加原始回應；合約仍是草稿，交付日沒有被清空', async () => {
    const id = await readyDraft();
    const before = (await json(await GET(req('GET'), ctx(id)))).data;
    expect(before.review_delivered_on).toBeTruthy();
    sendThrough('sandbox');

    const res = await send(req('POST', { method: 'online' }), ctx(id));
    const body = await json(res);
    expect(res.status).toBe(429);
    expect(body.error).toBe('點點簽測試環境每 24 小時最多送出 20 份，目前已用完，最早可在 2026/12/25 20:00（台北時間）之後再送簽');
    expect(body.code).toBe('task_quota_exceeded');
    expect(JSON.stringify(body)).not.toContain('403032');
    expect(JSON.stringify(body)).not.toContain('over_task_usage');

    const after = (await json(await GET(req('GET'), ctx(id)))).data;
    expect(after.status).toBe('draft');
    expect(after.review_delivered_on).toBe(before.review_delivered_on);
  });

  it('正式環境：訊息是「電子簽署服務的任務額度已用完，請聯絡平台營運者」，不寫沙盒的數字', async () => {
    const id = await readyDraft();
    sendThrough('production');
    const res = await send(req('POST', { method: 'online' }), ctx(id));
    expect(res.status).toBe(429);
    expect((await json(res)).error).toBe('電子簽署服務的任務額度已用完，請聯絡平台營運者');
  });
});
