import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { getContract } from '@/lib/contracts';
import { loadSendFacts } from '@/lib/contracts/send-check';
import { assertContentUnchanged, contentKey } from '@/lib/contracts/send-content';
import { MANDATE_SCOPES } from '@/lib/mandate-schedule';
import { getMandateItems } from '@/lib/mandate-schedule/repository';
import { roster, row } from '@/lib/ownership/outcome-cases';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { MANDATOR_NOTICE_TEXT_VERSION } from '@/lib/mandator-notice-choice';
import { POST as createContract } from '../contracts/route';
import { PUT as putContract } from '../contracts/[id]/route';
import { PUT as putMandateItems } from '../contracts/[id]/mandate-items/route';
import { POST as remindMandator } from '../contracts/[id]/mandator-reminder/route';
import { GET as sendCheck } from '../contracts/[id]/send-check/route';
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
    expect((await json(res)).data).toEqual({ contactFilled: true, editable: true, contact: CONTACT, notice: { applicable: true, choice: null } });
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
    expect((await json(empty)).data).toEqual({ contactFilled: false, editable: true, contact: { registeredAddress: '', mailingAddress: '', phone: '' }, notice: { applicable: true, choice: null } });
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

// 電子通知的同意（#1321）：委託人本人在同一張卡和聯絡資料一起選。業者寫不進去，直接寫資料庫也一樣。
describe('委託人選電子通知的同意', () => {
  const NOTICE = { email: true, platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION };
  const mandatorOf = async (contractId: string) =>
    ((await contractFields(contractId)) as { managementTerms?: { electronicNotice?: { mandator?: Record<string, unknown> } } }).managementTerms?.electronicNotice?.mandator;

  it('和聯絡資料一起存：記錄選的人、時間與文字版本，畫面讀回選擇', async () => {
    const { mine } = await setupBoth();
    asOwner(WANG);
    const empty = (await json(await getMandatorContact(jsonReq('GET'), ids(mine.caseId)))).data;
    expect(empty.notice).toEqual({ applicable: true, choice: null });
    const res = await putMandatorContact(jsonReq('PUT', { ...CONTACT, electronicNotice: { ...NOTICE, partyId: STRANGER, chosenAt: '1999-01-01T00:00:00Z' } }), ids(mine.caseId));
    expect(res.status).toBe(200);
    const stored = await mandatorOf(mine.contractId);
    expect(stored).toMatchObject({ email: true, platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION, partyId: WANG });
    expect(stored?.chosenAt).not.toContain('1999');
    expect((await json(res)).data.notice).toEqual({ applicable: true, choice: { email: true, platform: false, chosenAt: stored?.chosenAt } });
  });

  it('沒改選擇時再存一次，不重寫選擇的時間', async () => {
    const { mine } = await setupBoth();
    asOwner(WANG);
    await putMandatorContact(jsonReq('PUT', { ...CONTACT, electronicNotice: NOTICE }), ids(mine.caseId));
    const first = await mandatorOf(mine.contractId);
    await putMandatorContact(jsonReq('PUT', { ...CONTACT, phone: '0911-111-111', electronicNotice: NOTICE }), ids(mine.caseId));
    expect(await mandatorOf(mine.contractId)).toEqual(first);
  });

  it.each([
    ['少選一項', { email: true, textVersion: MANDATOR_NOTICE_TEXT_VERSION }, 400, 'notice_choice_required'],
    ['文字版本過期', { email: true, platform: true, textVersion: MANDATOR_NOTICE_TEXT_VERSION + 1 }, 409, 'notice_stale'],
  ])('選擇不合格（%s）：什麼都不寫', async (_name, electronicNotice, status, code) => {
    const { mine } = await setupBoth();
    const before = await contractFields(mine.contractId);
    asOwner(WANG);
    const res = await putMandatorContact(jsonReq('PUT', { ...CONTACT, electronicNotice }), ids(mine.caseId));
    expect(res.status).toBe(status);
    expect((await json(res)).code).toBe(code);
    expect(await contractFields(mine.contractId)).toEqual(before);
  });

  it('業者存草稿帶了委託人的選擇：丟掉，委託人本人選的不變', async () => {
    const { mine } = await setupBoth();
    asOwner(WANG);
    await putMandatorContact(jsonReq('PUT', { ...CONTACT, electronicNotice: NOTICE }), ids(mine.caseId));
    const chosen = await mandatorOf(mine.contractId);
    asPractice();
    const forged = { fields: { managementTerms: { electronicNotice: { mandator: { email: false, platform: true, textVersion: 1, partyId: WANG, chosenAt: '2026-01-01T00:00:00Z' }, mandatary: { email: true, platform: true } } } } };
    expect((await putContract(jsonReq('PUT', forged), ids(mine.contractId))).status).toBe(200);
    expect(await mandatorOf(mine.contractId)).toEqual(chosen);
  });

  it('業者直接寫資料庫也寫不進去（觸發器，42501）', async () => {
    const { mine } = await setupBoth();
    const before = await contractFields(mine.contractId);
    await expect(
      withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) =>
        tx.query(`UPDATE org.contracts SET fields = jsonb_set(fields, '{managementTerms}', $2::jsonb) WHERE id = $1`, [mine.contractId, JSON.stringify({ electronicNotice: { mandator: NOTICE } })]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    expect(await contractFields(mine.contractId)).toEqual(before);
  });

  it('委託人選完改了契約內容：已記錄的交付日清空', async () => {
    const { mine } = await setupBoth();
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => tx.query(`UPDATE org.contracts SET review_delivered_on = (now() AT TIME ZONE 'Asia/Taipei')::date WHERE id = $1`, [mine.contractId]));
    asOwner(WANG);
    await putMandatorContact(jsonReq('PUT', { ...CONTACT, electronicNotice: NOTICE }), ids(mine.caseId));
    const delivered = await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ d: string | null }>('SELECT review_delivered_on AS d FROM org.contracts WHERE id = $1', [mine.contractId])).rows[0].d);
    expect(delivered).toBeNull();
  });
});

// 業者再請委託人處理（#1321）：草稿頁的「通知委託人」。通知寫進屋主組織，屋主讀過還沒處理才再寫一則。
describe('業者通知委託人處理', () => {
  const NOTICE = { email: false, platform: false, textVersion: MANDATOR_NOTICE_TEXT_VERSION };
  const remind = (contractId: string) => remindMandator(jsonReq('POST'), ids(contractId));
  const ownerNotices = (caseId: string) =>
    withTx({ kind: 'org', orgId: kit.orgB, partyId: WANG }, async (tx) => (await tx.query<{ kind: string }>('SELECT kind FROM org.notifications WHERE link_path = $1 ORDER BY id', [`/owner/cases/${caseId}`])).rows.map((r) => r.kind));

  it('委託人讀過還沒處理：再通知一次；還沒讀不重複；處理完回不用通知', async () => {
    const { mine } = await setupBoth();
    asPractice();
    // 建立草稿時已通知一次，屋主還沒讀
    expect((await json(await remind(mine.contractId))).data).toEqual({ outcome: 'already_notified' });
    await withTx({ kind: 'org', orgId: kit.orgB, partyId: WANG }, (tx) => tx.query(`UPDATE org.notifications SET read_at = now(), read_by_party_id = $1`, [WANG]));
    const res = await remind(mine.contractId);
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ outcome: 'notified' });
    expect(await ownerNotices(mine.caseId)).toEqual(['mandate.fill_contact', 'mandate.fill_contact_again']);

    asOwner(WANG);
    await putMandatorContact(jsonReq('PUT', { ...CONTACT, electronicNotice: NOTICE }), ids(mine.caseId));
    asPractice();
    expect((await json(await remind(mine.contractId))).data).toEqual({ outcome: 'not_needed' });
  });

  it('不是業者（委託人、別的屋主）或不存在的合約：404，不寫通知', async () => {
    const { mine } = await setupBoth();
    asOwner(WANG);
    expect((await remind(mine.contractId)).status).toBe(404);
    asPractice();
    expect((await remind(newUlid())).status).toBe(404);
    expect(await ownerNotices(mine.caseId)).toEqual(['mandate.fill_contact']);
  });
});

// 防線（#1321 修正輪）：選擇紀錄的 partyId 不是目前有效的委託人時，送簽前檢查當作還沒選。
// 正常路徑由觸發器 case_members_clear_mandator_notice 清掉；這裡暫停觸發器，造出殘留的紀錄。
describe('選的人已不是目前的委託人', () => {
  const NOTICE = { email: true, platform: true, textVersion: MANDATOR_NOTICE_TEXT_VERSION };
  const noticeReason = async (contractId: string) => {
    asPractice();
    const res = await sendCheck(new NextRequest(`http://localhost/api/contracts/${contractId}/send-check`), ids(contractId));
    const reasons = ((await json(res)).data.reasons as Array<{ field?: string }>).map((r) => r.field);
    return reasons.includes('委託人的電子通知同意');
  };

  it('委託人本人選的：不列；紀錄的人換成別人：列為等委託人選擇', async () => {
    const { mine } = await setupBoth();
    asOwner(WANG);
    expect((await putMandatorContact(jsonReq('PUT', { ...CONTACT, electronicNotice: NOTICE }), ids(mine.caseId))).status).toBe(200);
    expect(await noticeReason(mine.contractId)).toBe(false);
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query('ALTER TABLE org.contracts DISABLE TRIGGER contracts_mandator_notice_guard');
      try {
        await db.query(`UPDATE org.contracts SET fields = jsonb_set(fields, '{managementTerms,electronicNotice,mandator,partyId}', to_jsonb($2::text)) WHERE id = $1`, [mine.contractId, STRANGER]);
      } finally {
        await db.query('ALTER TABLE org.contracts ENABLE TRIGGER contracts_mandator_notice_guard');
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    expect(await noticeReason(mine.contractId)).toBe(true);
  });
});

// #1589：業者送簽處理中（已經把 PDF 交給服務商，合約還沒離開草稿），契約內容不得改。
// 委託人是從自己的組織寫，資料庫的檢查在這條路徑也必須看得到業者組織的 outbox。
describe('業者送簽處理中', () => {
  const inPractice = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
  const startSending = (contractId: string) =>
    inPractice((tx) =>
      tx.query(
        `INSERT INTO org.outbox (id, org_id, action, subject_type, subject_id, status, attempts, updated_at) VALUES ($1, current_setting('app.org_id', true), 'create_sign_task', 'contract', $2, 'sending', 1, now())`,
        [newUlid(), contractId],
      ),
    );
  const SENDING = { status: 409, body: JSON.stringify({ error: '這份合約正在送簽，暫時不能修改或刪除，請稍後重新整理再試', code: 'contract_sending' }) };

  it('委託人改聯絡資料：409 與說明，欄位不變；別的合約不受影響；送簽結束後能改', async () => {
    const { mine, others } = await setupBoth();
    const before = await contractFields(mine.contractId);
    await startSending(mine.contractId);
    asOwner(WANG);
    expect(await snap(await putMandatorContact(jsonReq('PUT', CONTACT), ids(mine.caseId)))).toEqual(SENDING);
    expect(await contractFields(mine.contractId)).toEqual(before);
    asOwner(LIN);
    expect((await putMandatorContact(jsonReq('PUT', CONTACT), ids(others.caseId))).status).toBe(200);

    await inPractice((tx) => tx.query(`UPDATE org.outbox SET status = 'failed' WHERE status = 'sending'`));
    asOwner(WANG);
    expect((await putMandatorContact(jsonReq('PUT', CONTACT), ids(mine.caseId))).status).toBe(200);
  });

  it('業者改委託標的清單：409，清單不變', async () => {
    const { mine } = await setupBoth();
    const before = await inPractice((tx) => getMandateItems(tx, mine.contractId));
    expect(before).toHaveLength(1);
    await startSending(mine.contractId);
    asPractice();
    expect(await snap(await putMandateItems(jsonReq('PUT', { items: [{ propertyId: before[0].propertyId, scopes: [MANDATE_SCOPES[0]] }] }), ids(mine.contractId)))).toEqual(SENDING);
    expect(await inPractice((tx) => getMandateItems(tx, mine.contractId))).toEqual(before);
  });

  it('產生 PDF 之後改了委託標的清單或委託人的聯絡資料：和印出去的內容比對不同', async () => {
    const { mine } = await setupBoth();
    const printedNow = () =>
      inPractice(async (tx) => {
        const facts = await loadSendFacts(tx, (await getContract(tx, mine.contractId))!);
        return contentKey({ contract: facts.previewContract!, caseId: facts.caseId, mandateItems: facts.mandateItems, assignments: facts.inputs.assignments });
      });
    const verify = (printed: string) => inPractice((tx) => assertContentUnchanged(tx, mine.contractId, printed));

    const first = await printedNow();
    await verify(first);
    const [item] = await inPractice((tx) => getMandateItems(tx, mine.contractId));
    asPractice();
    expect((await putMandateItems(jsonReq('PUT', { items: [{ propertyId: item.propertyId, scopes: [MANDATE_SCOPES[0]] }] }), ids(mine.contractId))).status).toBe(200);
    await expect(verify(first)).rejects.toMatchObject({ status: 409, code: 'content_changed' });

    const second = await printedNow();
    await verify(second);
    asOwner(WANG);
    expect((await putMandatorContact(jsonReq('PUT', CONTACT), ids(mine.caseId))).status).toBe(200);
    await expect(verify(second)).rejects.toMatchObject({ status: 409, code: 'content_changed' });
  });
});
