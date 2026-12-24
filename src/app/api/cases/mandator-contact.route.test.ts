import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { roster, row } from '@/lib/ownership/outcome-cases';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as createContract } from '../contracts/route';
import { GET as getMandatorContact, PUT as putMandatorContact } from './[id]/mandator-contact/route';

// 委託人自己填戶籍地址、通訊地址與聯絡電話（MIL-212 資料段二，公告應記載事項第 15 點）。
// 連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。委託人（屋主，另一個組織）透過 withCaseMemberTx 寫業者組織的合約草稿。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const WANG = newUlid();
const LIN = newUlid();
const STRANGER = newUlid();

beforeEach(async () => {
  await kit.reset();
  await kit.asOwner(async (db) => {
    await db.query(
      `INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生'), ($2, 'lin@example.com', '林小姐'), ($3, 'stranger@example.com', '路人')`,
      [WANG, LIN, STRANGER],
    );
  });
});

const ids = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };

const asPractice = () =>
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
const asOwner = (partyId: string) => actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId, role: 'admin', requestId: 't' });
const asParty = (partyId: string) => actAsContext({ kind: 'party', userId: newUlid(), partyId, requestId: 't' });

const CONTACT = { registeredAddress: '台北市中正區某路 1 號', mailingAddress: '台北市中正區某路 2 號', phone: '0912-345-678' };

/** 業者從已接受的申請建立委託管理案件與草稿合約，委託人是 `mandator`。 */
async function draftFor(mandator: string, name = '王○明') {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: mandator, roster: roster('sole', [row(name, '0001', null, true)]) });
  asPractice();
  const res = await createContract(jsonReq('POST', { case_kind: 'management', request_id: granted.requestId }));
  expect(res.status).toBe(201);
  const { id: contractId, case_id: caseId } = (await json(res)).data as { id: string; case_id: string };
  return { caseId, contractId, granted };
}

const contractFields = async (contractId: string) =>
  withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ fields: Record<string, unknown> }>('SELECT fields FROM org.contracts WHERE id = $1', [contractId])).rows[0].fields);

async function setupBoth() {
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  const mine = await draftFor(WANG);
  const others = await draftFor(LIN, '林○美');
  return { mine, others };
}

describe('委託人寫自己的三個欄位', () => {
  it('寫入成功：只動 mandatorContact，合約的其他欄位逐位元不變，稽核事件不含地址與電話', async () => {
    const { mine } = await setupBoth();
    const before = await contractFields(mine.contractId);
    asOwner(WANG);
    const res = await putMandatorContact(jsonReq('PUT', CONTACT), ids(mine.caseId));
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ contactFilled: true, editable: true, contact: CONTACT });
    const after = await contractFields(mine.contractId);
    const { mandatorContact, ...restAfter } = after;
    const { mandatorContact: previous, ...restBefore } = before;
    expect(mandatorContact).toMatchObject(CONTACT);
    expect(restAfter).toEqual(restBefore);
    expect(previous ?? {}).toEqual({});

    asPractice();
    const events = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) =>
      (await tx.query<{ payload: Record<string, unknown>; object_id: string }>(`SELECT payload, object_id FROM audit.events WHERE action = 'contract.mandator_contact_fill'`)).rows,
    );
    expect(events).toEqual([{ payload: { caseId: mine.caseId, fields: ['registeredAddress', 'mailingAddress', 'phone'] }, object_id: mine.contractId }]);
    expect(JSON.stringify(events)).not.toContain('某路');
    expect(JSON.stringify(events)).not.toContain('0912');
  });

  it('只收三個欄位：多帶的鍵（委託人姓名、整份欄位、其他合約的欄位）一律不寫', async () => {
    const { mine } = await setupBoth();
    const before = await contractFields(mine.contractId);
    asOwner(WANG);
    const res = await putMandatorContact(
      jsonReq('PUT', { ...CONTACT, mandatorName: '偽造', mandatorEmail: 'evil@example.com', termStart: '1999-01-01', fields: { feeValue: 99 }, status: 'completed', mandatary: { entityName: 'x' } }),
      ids(mine.caseId),
    );
    expect(res.status).toBe(200);
    const after = await contractFields(mine.contractId);
    expect(after).toEqual({ ...before, mandatorContact: expect.objectContaining(CONTACT) });
    // 委託人姓名是屋主送件核對過的姓名（#1286，test-kit 預設），請求裡的「偽造」不收
    expect(after.mandatorName).toBe('王大明');
    const status = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ status: string }>('SELECT status FROM org.contracts WHERE id = $1', [mine.contractId])).rows[0].status);
    expect(status).toBe('draft');
  });

  it('再寫一次會取代舊值；前後空白去掉', async () => {
    const { mine } = await setupBoth();
    asOwner(WANG);
    expect((await putMandatorContact(jsonReq('PUT', CONTACT), ids(mine.caseId))).status).toBe(200);
    const next = { registeredAddress: '  新北市板橋區某路 3 號  ', mailingAddress: '新北市板橋區某路 3 號', phone: '02-2345-6789' };
    const res = await putMandatorContact(jsonReq('PUT', next), ids(mine.caseId));
    expect((await json(res)).data.contact).toEqual({ ...next, registeredAddress: '新北市板橋區某路 3 號' });
  });

  it('GET 讀回自己填的值與是否還能改；還沒填時三個欄位是空字串', async () => {
    const { mine } = await setupBoth();
    asOwner(WANG);
    const empty = await getMandatorContact(jsonReq('GET'), ids(mine.caseId));
    expect((await json(empty)).data).toEqual({ contactFilled: false, editable: true, contact: { registeredAddress: '', mailingAddress: '', phone: '' } });
    await putMandatorContact(jsonReq('PUT', CONTACT), ids(mine.caseId));
    expect((await json(await getMandatorContact(jsonReq('GET'), ids(mine.caseId)))).data).toMatchObject({ contactFilled: true, contact: CONTACT });
  });

  it.each([
    ['缺欄位', { registeredAddress: 'a', mailingAddress: 'b' }],
    ['空白欄位', { ...CONTACT, phone: '   ' }],
    ['不是字串', { ...CONTACT, phone: 912345678 }],
    ['地址太長', { ...CONTACT, registeredAddress: 'x'.repeat(201) }],
    ['電話格式', { ...CONTACT, phone: '<script>' }],
    ['不是物件', [CONTACT]],
  ])('輸入不合格（%s）：400，什麼都不寫', async (_name, body) => {
    const { mine } = await setupBoth();
    const before = await contractFields(mine.contractId);
    asOwner(WANG);
    const res = await putMandatorContact(jsonReq('PUT', body), ids(mine.caseId));
    expect(res.status).toBe(400);
    expect(await contractFields(mine.contractId)).toEqual(before);
  });
});

describe('只有案件的委託人能寫，別人的回應與案件不存在逐位元相同', () => {
  it('業者（主辦組織）、別的屋主、路人、承租人身分、不存在的案件：404，什麼都不寫', async () => {
    const { mine, others } = await setupBoth();
    const before = { mine: await contractFields(mine.contractId), others: await contractFields(others.contractId) };
    const missing = await snap(await putMandatorContact(jsonReq('PUT', CONTACT), ids(newUlid())));
    expect(missing).toEqual(NOT_FOUND);

    asPractice();
    expect(await snap(await putMandatorContact(jsonReq('PUT', CONTACT), ids(mine.caseId)))).toEqual(missing);
    asOwner(LIN);
    expect(await snap(await putMandatorContact(jsonReq('PUT', CONTACT), ids(mine.caseId)))).toEqual(missing);
    asOwner(STRANGER);
    expect(await snap(await putMandatorContact(jsonReq('PUT', CONTACT), ids(mine.caseId)))).toEqual(missing);
    asParty(STRANGER);
    expect(await snap(await putMandatorContact(jsonReq('PUT', CONTACT), ids(mine.caseId)))).toEqual(missing);
    // 格式錯誤的 ID
    expect(await snap(await putMandatorContact(jsonReq('PUT', CONTACT), ids('not-a-ulid')))).toEqual(missing);
    // 不合格的內容也要先過授權：路人不能從 400 與 404 的差異得知案件存在
    asOwner(STRANGER);
    expect(await snap(await putMandatorContact(jsonReq('PUT', { nope: 1 }), ids(mine.caseId)))).toEqual(missing);

    expect(await contractFields(mine.contractId)).toEqual(before.mine);
    expect(await contractFields(others.contractId)).toEqual(before.others);
  });

  it('GET 也一樣：業者、別的屋主、路人讀不到', async () => {
    const { mine } = await setupBoth();
    const missing = await snap(await getMandatorContact(jsonReq('GET'), ids(newUlid())));
    for (const act of [asPractice, () => asOwner(LIN), () => asOwner(STRANGER), () => asParty(STRANGER)]) {
      act();
      expect(await snap(await getMandatorContact(jsonReq('GET'), ids(mine.caseId)))).toEqual(missing);
    }
  });

  it('委託人只寫得到自己的案件：寫別人的案件是 404，自己的合約與別人的合約都不受影響', async () => {
    const { mine, others } = await setupBoth();
    asOwner(WANG);
    expect((await putMandatorContact(jsonReq('PUT', CONTACT), ids(others.caseId))).status).toBe(404);
    expect((await contractFields(others.contractId)).mandatorContact ?? {}).toEqual({});
    expect((await putMandatorContact(jsonReq('PUT', CONTACT), ids(mine.caseId))).status).toBe(200);
    expect((await contractFields(others.contractId)).mandatorContact ?? {}).toEqual({});
  });
});

describe('只在草稿時能寫', () => {
  it('合約已送出（案件在簽署中）：寫入被拒，值不變', async () => {
    const { mine } = await setupBoth();
    asOwner(WANG);
    expect((await putMandatorContact(jsonReq('PUT', CONTACT), ids(mine.caseId))).status).toBe(200);
    const before = await contractFields(mine.contractId);
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.contracts SET status = 'awaiting_tenant' WHERE id = $1`, [mine.contractId]);
      await db.query(`UPDATE org.cases SET state = 'signing' WHERE id = $1`, [mine.caseId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    const res = await putMandatorContact(jsonReq('PUT', { ...CONTACT, phone: '0999-999-999' }), ids(mine.caseId));
    expect(res.status).toBe(404);
    expect(await contractFields(mine.contractId)).toEqual(before);
    // 讀得到，但不能改
    const view = await getMandatorContact(jsonReq('GET'), ids(mine.caseId));
    expect((await json(view)).data).toMatchObject({ editable: false, contact: CONTACT });
  });

  it('案件還在草稿、但合約不是草稿（業者先改了合約狀態）：409 not_draft，值不變', async () => {
    const { mine } = await setupBoth();
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.contracts SET status = 'awaiting_tenant' WHERE id = $1`, [mine.contractId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    const before = await contractFields(mine.contractId);
    asOwner(WANG);
    const res = await putMandatorContact(jsonReq('PUT', CONTACT), ids(mine.caseId));
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('not_draft');
    expect(await contractFields(mine.contractId)).toEqual(before);
  });
});
