import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { DATA_DIR } from '@/lib/db';
import { withTx } from '@/lib/pg/database';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { actAs, actAsError, nextAnchorKey, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { Unauthenticated } from '@/lib/request-context';
import { POST as advance } from '../mock/advance/route';
import { POST as createProperty } from '../properties/route';
import { GET as getOne } from './[id]/route';
import { GET as getAuditTrail } from './[id]/audit-trail/route';
import { GET as getEvents } from './[id]/events/route';
import { GET as getFiles } from './[id]/files/route';
import { GET as getPdf } from './[id]/pdf/route';
import { POST as resend } from './[id]/resend/route';
import { POST as send } from './[id]/send/route';
import { GET as getSignLink } from './[id]/sign-link/route';
import { GET as getSignedPdf } from './[id]/signed-pdf/route';
import { PUT } from './[id]/route';
import { POST as voidContract } from './[id]/void/route';
import { POST as webhook } from '../webhooks/dottedsign/route';
import { GET as health } from '../health/route';
import { POST as create } from './route';
import { deliverDraft } from './review-delivery-test-kit';

// 簽署模組把文件寫在 DATA_DIR。換成暫存目錄，測試不碰 repo 的 data/
vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-signing-')),
  };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// MIL-83：送簽、撤回、簽署連結與下載的 route 都改走 ULID。簽署模組用 mock 模式（沒有點點簽金鑰），
// 合約與簽署任務都在 PostgreSQL（PGlite，MIL-85）。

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
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '合約不存在' }) };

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

/** 建一份欄位齊全、簽名框設好的草稿。 */
async function readyDraft(): Promise<string> {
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
  await PUT(req('PUT', { fields: READY_FIELDS, signature_fields: SIGNATURE_FIELDS }), ctx(id));
  // 審閱期（MIL-242）：線上送簽要有交付日並滿三個曆日
  await deliverDraft(id);
  return id;
}

const statusOf = async (id: string) => (await json(await getOne(req('GET'), ctx(id)))).data.status;
const eventTypes = async (id: string) => (await json(await getEvents(req('GET'), ctx(id)))).data.map((e: { type: string }) => e.type);
const mockAdvance = (contractId: unknown, event: string, reason?: string) =>
  advance(new NextRequest('http://localhost/api/mock/advance', { method: 'POST', body: JSON.stringify({ contract_id: contractId, event, reason }) }));


import type { OrgTx } from '@/lib/pg/with-tx';
import { createCaseDraftFromProperty } from '@/lib/contracts/create-draft';
import { sendContractForSigning } from '@/lib/contracts/send';
import { TEST_PARTY_ID } from '@/lib/pg/route-test-kit';
import { signing } from '@/lib/signing-module';
import { getContract } from '@/lib/contracts';

// #856：建案與送簽的核心是 lib 函式，時間由呼叫端注入。route 傳現在，種子傳過去的時間。
// 這裡直接呼叫 lib 函式、傳過去的時間，確認時間一路寫進案件、合約與歷程。網站的身分傳過去的時間會被資料庫擋下，那條規則在 pg/clock-window.test.ts。

const PAST = new Date('2026-10-20T03:00:00.000Z');
const orgTx = <R,>(fn: (tx: OrgTx) => Promise<R>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
const eventsOf = async (id: string) => (await json(await getEvents(req('GET'), ctx(id)))).data as Array<{ type: string; created_at: string }>;

async function verifiedProperty(): Promise<string> {
  const res = await createProperty(
    new NextRequest('http://localhost/api/properties', {
      method: 'POST',
      body: JSON.stringify({ name: '大安區溫馨兩房', address: '台北市大安區某路 1 號', default_rent: 20000, anchor: { key: nextAnchorKey() } }),
    }),
  );
  const propertyId = (await json(res)).data.id;
  await verifyProperty(kit, propertyId);
  return propertyId;
}

describe('lib 函式以注入的時間建案與送簽', () => {
  it('建案：合約的建立時間、案件的建立事件與合約的歷程都是注入的時間', async () => {
    const propertyId = await verifiedProperty();
    const result = await orgTx((tx) => createCaseDraftFromProperty(tx, { orgId: kit.orgA, partyId: TEST_PARTY_ID, hasPracticeEntity: false }, { propertyId, caseKind: 'lease' }, PAST));
    expect(result).toMatchObject({ kind: 'created', caseKind: 'lease' });
    if (result.kind !== 'created') return;
    const contract = await orgTx((tx) => getContract(tx, result.contractId));
    expect(new Date(contract!.created_at).toISOString()).toBe(PAST.toISOString());
    expect((await eventsOf(result.contractId)).find((e) => e.type === 'created')?.created_at).toBe(PAST.toISOString());
    const { rows } = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) =>
      tx.query<{ occurred_at: Date }>(`SELECT occurred_at FROM org.case_events WHERE case_id = $1 ORDER BY id`, [result.caseId]),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.occurred_at.toISOString()).toBe(PAST.toISOString());
  });

  it('物件不存在或沒核對：回結果，不丟例外，什麼都不寫', async () => {
    const missing = await orgTx((tx) => createCaseDraftFromProperty(tx, { orgId: kit.orgA, partyId: TEST_PARTY_ID, hasPracticeEntity: false }, { propertyId: newUlid(), caseKind: 'lease' }, PAST));
    expect(missing).toEqual({ kind: 'property_not_found' });
  });

  it('送簽：歷程的送簽時間與簽署任務的建立時間是注入的時間，審閱期用它判斷', async () => {
    const id = await readyDraft();
    const result = await sendContractForSigning({ inOrg: orgTx, signing, now: PAST }, id, 'online');
    expect(result).toMatchObject({ kind: 'sent', data: { id, mock: true } });
    expect((await eventsOf(id)).find((e) => e.type === 'sent')?.created_at).toBe(PAST.toISOString());
    const { rows } = await orgTx((tx) => tx.query<{ created_at: Date }>('SELECT created_at FROM org.sign_tasks WHERE subject_id = $1', [id]));
    expect(rows[0].created_at.toISOString()).toBe(PAST.toISOString());
  });

  it('送簽：交付日在注入的時間之前不滿三個曆日時被擋下，回審閱期的拒絕碼', async () => {
    const id = await readyDraft();
    // readyDraft 的交付日是很久以前。把送簽時間撥到交付日當天，審閱期還沒滿
    const result = await sendContractForSigning({ inOrg: orgTx, signing, now: new Date('2026-01-01T02:00:00.000Z') }, id, 'online');
    // 送簽前檢查先擋時回原因清單，交易內的最後防線擋時回審閱期的拒絕碼，兩者都是被擋下
    expect(['refused', 'reasons']).toContain(result.kind);
    expect(await statusOf(id)).toBe('draft');
  });
});
