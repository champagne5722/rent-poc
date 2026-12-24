import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '@/lib/db';
import { attachContract } from '@/lib/case-store';
import { copyContractAsDraft, getContractCaseId, setDraftSigningMethod, setReviewDelivery } from '@/lib/contracts';
import { DELIVERED_LONG_AGO } from '@/lib/contracts/review-delivery-test-kit';
import { DEMO_TRANSCRIPT_BYTES } from '@/lib/demo-seed/mock-data/seed/properties';
import { sha256Hex } from '@/lib/file-store';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { createPropertyAt, createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getOne, PUT } from './[id]/route';
import { GET as sendCheck } from './[id]/send-check/route';
import { POST as send } from './[id]/send/route';
import { POST as create } from './route';
import { deliverDraft } from './review-delivery-test-kit';

// #1286：契約上屋主那一方（委託人或出租人）印平台核對過的姓名，不印帳號的顯示名稱，也不印組織名稱。
// 來源是屋主送件裡主張的姓名，送件已通過平台核對（test-kit 的 claimedOwner）。
// 帳號的顯示名稱刻意設成 Email 前段（lin），組織名稱刻意設成暱稱（林小姐），兩者都不得出現在契約上。
// 接縫：POST /api/contracts、PUT 與 GET /api/contracts/[id]、GET send-check、POST send。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'owner-name-')),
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

const OWNER = newUlid();
const VERIFIED = '林雅華';

beforeEach(async () => {
  await kit.reset();
  await kit.asOwner(async (db) => {
    await db.query(`UPDATE control.orgs SET name = '林小姐' WHERE id = $1`, [kit.orgA]);
    await db.query(`UPDATE control.parties SET display_name = 'lin', email = 'lin@example.com' WHERE id = $1`, [TEST_PARTY_ID]);
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'lin2@example.com', 'lin2') ON CONFLICT DO NOTHING`, [OWNER]);
  });
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const fieldsOf = async (id: string) => (await json(await getOne(req('GET'), ctx(id)))).data.fields as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const storedFieldsOf = (orgId: string, id: string) =>
  withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ fields: Record<string, unknown> }>('SELECT fields FROM org.contracts WHERE id = $1', [id])).rows[0].fields);
const reasonsOf = async (id: string, method?: 'online' | 'paper') =>
  (await json(await sendCheck(new NextRequest(`http://localhost/api/x${method ? `?method=${method}` : ''}`), ctx(id)))).data.reasons as { code: string; message: string }[];
const asPractice = () => actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });

async function selfManagedDraft(claimedOwner = VERIFIED): Promise<string> {
  const propertyId = await createVerifiedProperty(kit, { claimedOwner });
  const res = await create(req('POST', { property_id: propertyId, case_kind: 'lease' }));
  expect(res.status).toBe(201);
  return (await json(res)).data.id;
}

const READY_LEASE = {
  fields: { tenantName: '王租客', tenantEmail: 'tenant@example.com', startDate: '2026-09-01', endDate: '2027-08-31', rent: 20000 },
  signing_method: 'online',
  signature_fields: [
    { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
    { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
  ],
};

describe('自營租賃：出租人是核對過的姓名', () => {
  it('建立草稿時帶入核對過的姓名，不是帳號顯示名稱，也不是組織名稱', async () => {
    expect(await fieldsOf(await selfManagedDraft())).toMatchObject({ landlordName: VERIFIED, landlordEmail: 'lin@example.com' });
  });

  it('屋主是法人時印公司名稱', async () => {
    expect(await fieldsOf(await selfManagedDraft('大安資產管理股份有限公司'))).toMatchObject({ landlordName: '大安資產管理股份有限公司' });
  });

  it('儲存草稿的 API 不接受改這個姓名', async () => {
    const id = await selfManagedDraft();
    expect((await PUT(req('PUT', { fields: { landlordName: '林房東', tenantName: '王租客' } }), ctx(id))).status).toBe(200);
    expect(await storedFieldsOf(kit.orgA, id)).toMatchObject({ landlordName: VERIFIED, tenantName: '王租客' });
  });

  it('既有草稿的姓名不是核對過的：讀取時顯示核對過的姓名，送簽前重新帶入，點點簽的簽署人也是這個姓名', async () => {
    const id = await selfManagedDraft();
    expect((await PUT(req('PUT', READY_LEASE), ctx(id))).status).toBe(200);
    // 模擬 #1286 之前建立的草稿：出租人是帳號的顯示名稱
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => tx.query(`UPDATE org.contracts SET fields = fields || '{"landlordName":"lin"}'::jsonb WHERE id = $1`, [id]));
    expect(await fieldsOf(id)).toMatchObject({ landlordName: VERIFIED });
    await deliverDraft(id);
    expect(await reasonsOf(id)).toEqual([]);
    const res = await send(req('POST'), ctx(id));
    expect(res.status).toBe(200);
    expect(await storedFieldsOf(kit.orgA, id)).toMatchObject({ landlordName: VERIFIED });
    const one = await json(await getOne(req('GET'), ctx(id)));
    expect(one.signing_progress.signers.find((s: { role: string }) => s.role === 'party_a')).toMatchObject({ name: VERIFIED });
  });

  it('唯讀範圍外的成員讀不到姓名：別的組織的成員讀這份契約與送簽前檢查都是 404，回應不含姓名', async () => {
    const id = await selfManagedDraft();
    actAs(kit.orgB);
    for (const res of [await getOne(req('GET'), ctx(id)), await sendCheck(new NextRequest('http://localhost/api/x'), ctx(id))]) {
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain(VERIFIED);
    }
  });

  it('核對過的姓名含遮罩字元時擋下送簽，線上與紙本相同', async () => {
    const id = await selfManagedDraft('林○華');
    expect((await PUT(req('PUT', READY_LEASE), ctx(id))).status).toBe(200);
    await deliverDraft(id);
    const message = '「測試物件」核對過的屋主姓名「林○華」含遮罩字元，不能印在契約上。已核對的物件目前不收新的送件，請洽平台營運人員處理';
    for (const method of ['online', 'paper'] as const) {
      expect(await reasonsOf(id, method)).toContainEqual({ code: 'owner_name_masked', message });
    }
    const res = await send(req('POST'), ctx(id));
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ error: message, code: 'owner_name_masked' });
  });
});

describe('送簽前重新帶入的姓名和記錄交付日時不同（#1312 的交付日規則）', () => {
  it('記錄交付日之後核對過的姓名變了：送簽前帶入改了內容，交付日清空，要重新記錄才送得出去', async () => {
    // 示範站的情境：核對過的姓名是舊示範種子的遮罩姓名，草稿記錄過交付日；部署 0461 後核對過的姓名換成完整的假姓名
    const propertyId = await createVerifiedProperty(kit, { claimedOwner: '林○萱', transcriptSha256: sha256Hex(DEMO_TRANSCRIPT_BYTES) });
    const created = await create(req('POST', { property_id: propertyId, case_kind: 'lease' }));
    const id = (await json(created)).data.id as string;
    expect((await PUT(req('PUT', READY_LEASE), ctx(id))).status).toBe(200);
    await deliverDraft(id);
    // 遮罩姓名不能用，草稿的出租人先空著
    expect(await storedFieldsOf(kit.orgA, id)).toMatchObject({ landlordName: '' });

    await kit.asOwner((db) => db.exec(fs.readFileSync(path.join(process.cwd(), 'db/migrations/0461_demo_owner_full_names.sql'), 'utf8')));
    expect((await reasonsOf(id)).map((r) => r.code)).toContain('review_not_delivered');
    const blocked = await send(req('POST'), ctx(id));
    expect(blocked.status).toBe(400);
    expect((await json(blocked)).reasons).toContainEqual(expect.objectContaining({ code: 'review_not_delivered' }));
    // 送簽前的帶入已寫入：草稿是新的姓名，交付日已清空
    const [row] = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) =>
      (await tx.query<{ fields: Record<string, unknown>; review_delivered_on: string | null }>('SELECT fields, review_delivered_on FROM org.contracts WHERE id = $1', [id])).rows,
    );
    expect(row).toMatchObject({ fields: { landlordName: '林雅萱' }, review_delivered_on: null });

    await deliverDraft(id, new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' }));
    expect((await reasonsOf(id)).map((r) => r.code)).not.toContain('review_not_delivered');
  });

  it('複製為新草稿時沒有可用的核對姓名：新草稿的屋主姓名空著，不沿用來源契約的舊名稱', async () => {
    const id = await selfManagedDraft('林○華');
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => tx.query(`UPDATE org.contracts SET fields = fields || '{"landlordName":"lin"}'::jsonb WHERE id = $1`, [id]));
    const copyId = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await copyContractAsDraft(tx, id))!);
    expect(await storedFieldsOf(kit.orgA, copyId)).toMatchObject({ landlordName: '' });
  });

  it('複製為新草稿時帶入核對過的姓名：補示範資料的「撤回、複製、沿用交付日、重新送簽」不被交付日擋下', async () => {
    const id = await selfManagedDraft();
    expect((await PUT(req('PUT', READY_LEASE), ctx(id))).status).toBe(200);
    // 舊示範站的合約：出租人是帳號的顯示名稱
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => tx.query(`UPDATE org.contracts SET fields = fields || '{"landlordName":"lin"}'::jsonb WHERE id = $1`, [id]));
    // 同 src/lib/demo-seed/backfill/run.ts 的 voidAndCopy：複製、接到案件、選線上、沿用舊的交付日
    const copyId = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => {
      const newId = (await copyContractAsDraft(tx, id))!;
      const caseId = (await getContractCaseId(tx, id))!;
      await attachContract(tx, caseId, newId, { now: new Date(), actor: { partyId: TEST_PARTY_ID }, derivedFrom: null });
      await setDraftSigningMethod(tx, newId, 'online');
      await setReviewDelivery(tx, newId, DELIVERED_LONG_AGO);
      return newId;
    });
    expect(await storedFieldsOf(kit.orgA, copyId)).toMatchObject({ landlordName: VERIFIED });
    const res = await send(req('POST'), ctx(copyId));
    expect(res.status).toBe(200);
  });
});

describe('業者主辦的契約：屋主那一方是屋主組織核對過的姓名', () => {
  beforeEach(async () => {
    await seedPracticeOrg(kit, { orgId: kit.orgA, licenses: { brokerage: 'verified' }, broker: { partyId: newUlid(), email: 'broker@example.com', name: '周經紀' } });
    asPractice();
  });

  const grant = (kind: 'management' | 'master_lease' | 'letting_mandate') =>
    grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind, submittedByPartyId: OWNER, ownerName: VERIFIED });
  const draft = async (payload: Record<string, unknown>) => {
    const res = await create(req('POST', payload));
    expect(res.status).toBe(201);
    return (await json(res)).data.id as string;
  };

  it('委託管理：委託人是核對過的姓名，存檔改不動', async () => {
    const g = await grant('management');
    const id = await draft({ case_kind: 'management', request_id: g.requestId });
    expect(await fieldsOf(id)).toMatchObject({ mandatorName: VERIFIED });
    expect((await PUT(req('PUT', { fields: { mandatorName: '偽造的委託人' } }), ctx(id))).status).toBe(200);
    expect(await storedFieldsOf(kit.orgA, id)).toMatchObject({ mandatorName: VERIFIED });
  });

  /** 同一份申請再加一個屋主已核對的單位，送件姓名是 claimedOwner。業者自己那一列照 accept_mandate_request 的做法建立。 */
  async function addUnit(requestId: string, name: string, claimedOwner: string): Promise<void> {
    const ownerPropertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgB, claimedOwner });
    const [{ rental_unit_id: unitId }] = await withTx({ kind: 'org', orgId: kit.orgB, partyId: TEST_PARTY_ID }, async (tx) =>
      (await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [ownerPropertyId])).rows,
    );
    await kit.asOwner(async (db) => {
      await db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [requestId, unitId]);
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      try {
        await db.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, $4, '地址', $5)`, [newUlid(), kit.orgA, unitId, name, requestId]);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
  }

  it('委託管理含多個租賃單位而核對的姓名不同：擋下送簽並列出各單位的姓名，線上與紙本相同', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: OWNER, ownerName: VERIFIED });
    await addUnit(g.requestId, '大安二號', '林美華');
    const id = await draft({ case_kind: 'management', request_id: g.requestId });
    // 委託人只能有一位：姓名不同時草稿的委託人先空著，不挑其中一個
    expect(await fieldsOf(id)).toMatchObject({ mandatorName: '' });
    const message = '委託標的的屋主姓名不同：「地址」是林雅華，「大安二號」是林美華。一份契約只能有一位委託人，請分開建立案件';
    for (const method of ['online', 'paper'] as const) {
      expect(await reasonsOf(id, method)).toContainEqual({ code: 'owner_name_mismatch', message });
    }
    expect((await PUT(req('PUT', { signing_method: 'online' }), ctx(id))).status).toBe(200);
    const res = await send(req('POST'), ctx(id));
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ error: message, code: 'owner_name_mismatch' });
  });

  it('委託管理含多個租賃單位而核對的姓名相同：委託人是這個姓名，不因姓名擋下', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: OWNER, ownerName: VERIFIED });
    await addUnit(g.requestId, '大安二號', VERIFIED);
    const id = await draft({ case_kind: 'management', request_id: g.requestId });
    expect(await fieldsOf(id)).toMatchObject({ mandatorName: VERIFIED });
    expect((await reasonsOf(id, 'online')).map((r) => r.code)).not.toContain('owner_name_mismatch');
  });

  it('包租：出租人是核對過的姓名，存檔改不動', async () => {
    const g = await grant('master_lease');
    const id = await draft({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
    expect(await fieldsOf(id)).toMatchObject({ landlordName: VERIFIED });
    expect((await PUT(req('PUT', { fields: { landlordName: '偽造的出租人' } }), ctx(id))).status).toBe(200);
    expect(await storedFieldsOf(kit.orgA, id)).toMatchObject({ landlordName: VERIFIED });
  });

  it('委託租賃：委託人與標的的所有權人都是核對過的姓名', async () => {
    const g = await grant('letting_mandate');
    const id = await draft({ case_kind: 'letting_mandate', request_id: g.requestId });
    const fields = await fieldsOf(id);
    expect({ mandator: fields.mandatorName, owners: fields.property.owners }).toEqual({ mandator: VERIFIED, owners: VERIFIED });
    expect((await PUT(req('PUT', { fields: { mandatorName: '偽造的委託人', property: { ...fields.property, owners: '偽造的所有權人' } } }), ctx(id))).status).toBe(200);
    const stored = (await storedFieldsOf(kit.orgA, id)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect({ mandator: stored.mandatorName, owners: stored.property.owners }).toEqual({ mandator: VERIFIED, owners: VERIFIED });
  });

  it('代管租賃：出租人是核對過的姓名', async () => {
    const g = await grant('management');
    await activateMandate(kit, { practiceOrgId: kit.orgA, granted: g, mandatorPartyId: OWNER, scopes: ['repair'] });
    const id = await draft({ property_id: g.propertyId, case_kind: 'lease' });
    expect(await fieldsOf(id)).toMatchObject({ landlordName: VERIFIED });
    expect((await PUT(req('PUT', { fields: { landlordName: '偽造的出租人' } }), ctx(id))).status).toBe(200);
    expect(await storedFieldsOf(kit.orgA, id)).toMatchObject({ landlordName: VERIFIED });
  });
});
