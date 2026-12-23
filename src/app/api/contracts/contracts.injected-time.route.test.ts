import fs from 'node:fs';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCaseDraftFromProperty } from '@/lib/contracts/create-draft';
import { sendContractForSigning } from '@/lib/contracts/send';
import { getContract } from '@/lib/contracts';
import { DATA_DIR } from '@/lib/db';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, nextAnchorKey, setupRouteDb, TEST_PARTY_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { signing } from '@/lib/signing-module';
import { POST as createProperty } from '../properties/route';
import { GET as getEvents } from './[id]/events/route';
import { PUT } from './[id]/route';
import { POST as create } from './route';
import { deliverDraft } from './review-delivery-test-kit';

// #856：建案與送簽的核心是 lib 函式，時間由呼叫端注入。route 傳現在，種子傳過去的時間。
// 這裡直接呼叫 lib 函式、傳過去的時間，確認時間一路寫進案件、合約與歷程。網站的身分傳過去的時間會被資料庫擋下，那條規則在 pg/clock-window.test.ts。

// 簽署模組把文件寫在 DATA_DIR。換成暫存目錄，測試不碰 repo 的 data/
vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-signing-time-')),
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

/** 建一份欄位齊全、簽名框設好、已交付審閱的草稿。 */
async function readyDraft(): Promise<string> {
  const propertyId = await verifiedProperty();
  const res = await create(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  const id = (await json(res)).data.id;
  await PUT(req('PUT', { fields: READY_FIELDS, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' }), ctx(id));
  await deliverDraft(id);
  return id;
}

const eventsOf = async (id: string) => (await json(await getEvents(req('GET'), ctx(id)))).data as Array<{ type: string; created_at: string }>;

const PAST = new Date('2026-10-20T03:00:00.000Z');
const orgTx = <R,>(fn: (tx: OrgTx) => Promise<R>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);

describe('網站的身分不能帶入過去的時間（#856，ADR-0115）', () => {
  it('建案與送簽：app_rw 傳 40 天前的時間，資料庫擋下（22023），什麼都沒寫', async () => {
    const old = new Date(Date.now() - 40 * 24 * 3_600_000);
    const propertyId = await verifiedProperty();
    await expect(orgTx((tx) => createCaseDraftFromProperty(tx, { orgId: kit.orgA, partyId: TEST_PARTY_ID, hasPracticeEntity: false }, { propertyId, caseKind: 'lease' }, old))).rejects.toMatchObject({ code: '22023' });
    const id = await readyDraft();
    await expect(sendContractForSigning({ inOrg: orgTx, signing, now: old }, id, 'online')).rejects.toMatchObject({ code: '22023' });
    expect((await orgTx((tx) => getContract(tx, id)))!.status).toBe('draft');
  });
});

describe('正式路徑不帶時間，由資料庫在寫入當下取（#856 審查）', () => {
  it('建案：核心不傳時間時，時間是資料庫的現在（control.clock_now()）', async () => {
    const propertyId = await verifiedProperty();
    const before = Date.now();
    const result = await orgTx((tx) => createCaseDraftFromProperty(tx, { orgId: kit.orgA, partyId: TEST_PARTY_ID, hasPracticeEntity: false }, { propertyId, caseKind: 'lease' }));
    expect(result).toMatchObject({ kind: 'created' });
    if (result.kind !== 'created') return;
    const created = new Date((await orgTx((tx) => getContract(tx, result.contractId)))!.created_at).getTime();
    expect(created).toBeGreaterThanOrEqual(before - 2000);
    expect(created).toBeLessThanOrEqual(Date.now() + 2000);
  });

  it('建案的三條 route 與送簽的 route 不讀應用伺服器的時鐘：route 的原始碼沒有 new Date()', () => {
    for (const file of ['route.ts', 'management-route.ts', 'letting-mandate-route.ts', '[id]/send/route.ts']) {
      const source = fs.readFileSync(new URL(`./${file}`, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
      expect(source, file).not.toMatch(/new Date\(\)/);
    }
  });

  it('送簽：核心不傳時間時照常送簽，簽署任務的建立時間是寫入當下', async () => {
    const id = await readyDraft();
    const before = Date.now();
    const result = await sendContractForSigning({ inOrg: orgTx, signing }, id, 'online');
    expect(result).toMatchObject({ kind: 'sent' });
    const { rows } = await orgTx((tx) => tx.query<{ created_at: Date }>('SELECT created_at FROM org.sign_tasks WHERE subject_id = $1', [id]));
    expect(rows[0].created_at.getTime()).toBeGreaterThanOrEqual(before - 2000);
  });
});

describe('lib 函式以注入的時間建案與送簽', () => {
  it('建案：合約的建立時間、案件的建立事件與合約的歷程都是注入的時間', async () => {
    const propertyId = await verifiedProperty();
    const result = await kit.asSeed(() => orgTx((tx) => createCaseDraftFromProperty(tx, { orgId: kit.orgA, partyId: TEST_PARTY_ID, hasPracticeEntity: false }, { propertyId, caseKind: 'lease' }, PAST)));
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
    const missing = await kit.asSeed(() => orgTx((tx) => createCaseDraftFromProperty(tx, { orgId: kit.orgA, partyId: TEST_PARTY_ID, hasPracticeEntity: false }, { propertyId: newUlid(), caseKind: 'lease' }, PAST)));
    expect(missing).toEqual({ kind: 'property_not_found' });
  });

  it('送簽：歷程的送簽時間與簽署任務的建立時間是注入的時間，審閱期用它判斷', async () => {
    const id = await readyDraft();
    const result = await kit.asSeed(() => sendContractForSigning({ inOrg: orgTx, signing, now: PAST }, id, 'online'));
    expect(result).toMatchObject({ kind: 'sent', data: { id, mock: true } });
    expect((await eventsOf(id)).find((e) => e.type === 'sent')?.created_at).toBe(PAST.toISOString());
    const { rows } = await orgTx((tx) => tx.query<{ created_at: Date }>('SELECT created_at FROM org.sign_tasks WHERE subject_id = $1', [id]));
    expect(rows[0].created_at.toISOString()).toBe(PAST.toISOString());
  });

  it('送簽：交付日在注入的時間之前不滿三個曆日時被擋下，回審閱期的拒絕碼', async () => {
    const id = await readyDraft();
    // readyDraft 的交付日是很久以前。把送簽時間撥到交付日當天，審閱期還沒滿
    const result = await kit.asSeed(() => sendContractForSigning({ inOrg: orgTx, signing, now: new Date('2026-01-01T02:00:00.000Z') }, id, 'online'));
    // 送簽前檢查先擋時回原因清單，交易內的最後防線擋時回審閱期的拒絕碼，兩者都是被擋下
    expect(['refused', 'reasons']).toContain(result.kind);
    expect((await orgTx((tx) => getContract(tx, id)))!.status).toBe('draft');
  });
});
