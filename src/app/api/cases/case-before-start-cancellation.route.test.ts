import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { day, outcomeOf, seedMoveInDraft, seedUpcomingLease, type UpcomingLease, type UpcomingLeaseOptions } from '@/lib/before-start-cancellation/test-kit';
import { bindAccessContext } from '@/lib/authorize';
import { handOver, type OwnerQuery } from '@/lib/case-store/case-custodies-suite';
import { linkRenewal, openRenewalOf } from '@/lib/case-store/renewal';
import { beforeStartCancellationExpiryTimer } from '@/lib/jobs/timers/before-start-cancellation-expiry';
import { timerRegistry } from '@/lib/jobs/timers';
import { setMailer } from '@/lib/mailer';
import { createMockMailer, type MockMailer } from '@/lib/mailer/mock-mailer';
import { MailDeliveryError } from '@/lib/mailer/types';
import { loadMyTodoFacts } from '@/lib/my-todo/load';
import { buildRealTodoRows } from '@/lib/my-todo/real-todo';
import { drainNotificationEmails } from '@/lib/notifications';
import { createVerifiedCaseProperty } from '@/lib/ownership/test-kit';
import { actAs, actAsContext, joinOrg, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { withTx } from '@/lib/pg/test-tx';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { OrgRole } from '@/lib/request-context';
import { OUTBOX_MAX_RETRIES } from '@/lib/signing-module/outbox';
import { POST as publishListing } from '../listings/[id]/publish/route';
import { GET as getCaseHistory } from '../properties/[id]/case-history/route';
import { POST as createListing } from '../properties/[id]/listing/route';
import { POST as postDecline } from './[id]/before-start-cancellations/[cancellationId]/decline/route';
import { GET as getEvidence } from './[id]/before-start-cancellations/[cancellationId]/evidence/route';
import { POST as postPaper } from './[id]/before-start-cancellations/[cancellationId]/paper-consent/route';
import { POST as postWithdraw } from './[id]/before-start-cancellations/[cancellationId]/withdraw/route';
import { GET as getAll, POST as postPropose } from './[id]/before-start-cancellations/route';
import { POST as postMember } from './[id]/members/route';
import { POST as submitInspection } from './[id]/inspections/[inspectionId]/submit/route';
import { POST as postMoveOut } from './[id]/move-out/route';
import { POST as postReceipt } from './[id]/receipts/route';
import { GET as getCase } from './[id]/route';

// 起租前解除：屋主自管、紙本同意、帳上沒有錢（#1561，規格 #1554）。
// 接縫是 route 的回應，與之後讀到的案件、應收、履歷與刊登。連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。
// 同時發生的情境在 src/lib/before-start-cancellation/concurrency.pg.test.ts（真實 PostgreSQL）。

vi.mock('@/lib/current-request-context', async () => ({ requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext }));

const stored = new Map<string, Uint8Array>();
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => ({
    write: async (key: string, bytes: Uint8Array) => {
      stored.set(key, bytes);
      return { sha256: '', byteSize: bytes.byteLength };
    },
    read: async (key: string) => stored.get(key) ?? null,
    exists: async (key: string) => stored.has(key),
    delete: async (key: string) => void stored.delete(key),
  }),
}));

let kit: RouteDb;
let mailer: MockMailer;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  stored.clear();
  mailer = createMockMailer();
  setMailer(mailer);
  actAs(kit.orgA);
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'route-test@example.com', '路由測試帳號') ON CONFLICT DO NOTHING`, [TEST_PARTY_ID]));
  // 準備資料的交易也用這個帳號：要真的是組織成員，交易才開得成（migration 0610）
  await joinOrg(kit, kit.orgA, TEST_PARTY_ID, 'admin');
});
afterEach(() => setMailer(undefined));

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const json = (res: Response) => res.json() as Promise<Json>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const one = (id: string, cancellationId: string) => ({ params: Promise.resolve({ id, cancellationId }) });
const req = (method: string, body?: unknown) => new NextRequest('http://localhost/x', { method, body: body === undefined ? undefined : JSON.stringify(body) });
const PDF = new TextEncoder().encode('%PDF-1.7 雙方簽名');
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const NOT_FOUND = { status: 404, body: JSON.stringify({ error: '案件不存在' }) };
const inA = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
const ok = async (res: Response, status = 200): Promise<Json> => {
  expect(res.status, await res.clone().text()).toBe(status);
  return (await json(res)).data;
};
const refused = async (res: Response, status: number, code: string) => {
  const body = await json(res);
  expect({ status: res.status, code: body.code }).toEqual({ status, code });
  expect(body.error).toEqual(expect.any(String));
  return body;
};
/** 只檢查格式的 400 沒有代碼，所以比對完整的訊息。 */
const rejected = async (res: Response, status: number, error: string) => expect({ status: res.status, body: await json(res) }).toEqual({ status, body: { error } });
const mailsOf = (kind: string) => mailer.sent.filter((m) => m.kind === kind);
const asRole = (orgId: string, role: OrgRole) => actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });

const lease = (over: Partial<UpcomingLeaseOptions> = {}) => seedUpcomingLease(withTx, { orgId: kit.orgA, lessorPartyId: TEST_PARTY_ID, ...over });
const propose = (caseId: string, body: unknown = { reason: '承租人改變計畫' }) => postPropose(req('POST', body), ctx(caseId));
const proposed = async (caseId: string): Promise<string> => (await ok(await propose(caseId), 201)).id;
function paperReq(signers: string[], over: Record<string, string> = {}, file: Uint8Array | null = PDF) {
  const form = new FormData();
  for (const [k, v] of Object.entries({ signedOn: day(0), confirmed: 'true', ...over })) form.append(k, v);
  for (const id of signers) form.append('signerPartyIds', id);
  if (file) form.append('evidence', new File([new Uint8Array(file)], '解除同意書.pdf', { type: 'application/pdf' }));
  return new NextRequest('http://localhost/x', { method: 'POST', body: form });
}
const agree = (c: UpcomingLease, id: string, signers = c.tenants) => postPaper(paperReq(signers), one(c.caseId, id));
const stateOf = (caseId: string) => inA((tx) => outcomeOf(tx, caseId));
const latest = async (caseId: string) => (await ok(await getAll(req('GET'), ctx(caseId)))).cancellations[0];
/** 契約照舊有效：生效中，應收一期都沒少。 */
async function expectUnchanged(caseId: string) {
  expect(await stateOf(caseId)).toMatchObject({ state: 'active', endSource: null });
  expect((await stateOf(caseId)).activePeriods).toBeGreaterThanOrEqual(12);
}
/** 把送出日往前撥。內容寫入後不能改，所以暫時關掉觸發器，只給備資料用。 */
const backdate = (id: string, days: number) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.exec('ALTER TABLE org.before_start_cancellations DISABLE TRIGGER before_start_cancellations_before_update');
    await db.query('UPDATE org.before_start_cancellations SET sent_on = sent_on - $2::int WHERE id = $1', [id, days]);
    await db.exec('ALTER TABLE org.before_start_cancellations ENABLE TRIGGER before_start_cancellations_before_update');
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
async function account(): Promise<string> {
  const id = newUlid();
  await inA((tx) => tx.query(`INSERT INTO org.payment_accounts (id, org_id, name, holder_kind, holder_name, account_kind, bank_code, account_last4) VALUES ($1, $2, '收款帳戶', 'other', '持有人', 'general', '812', '0123')`, [id, kit.orgA]));
  return id;
}
const receipt = async (caseId: string) =>
  postReceipt(req('POST', { idempotencyKey: `form-${newUlid()}`, purpose: 'rent', amount: 20000, valueDate: day(0), paymentAccountId: await account() }), ctx(caseId));
const submitMoveIn = async (caseId: string) => {
  const inspectionId = await inA((tx) => seedMoveInDraft(tx, { orgId: kit.orgA, caseId, partyId: TEST_PARTY_ID }));
  return submitInspection(req('POST'), { params: Promise.resolve({ id: caseId, inspectionId }) });
};

type Notice = { kind: string; title: string; body: string };
const orgNotices = (kind: string) => inA(async (tx) => (await tx.query<Notice>('SELECT kind, title, body FROM org.notifications WHERE kind = $1 ORDER BY id', [kind])).rows);
/** 自動結束的通知只有一則，不叫屋主重新送出；它寫的下一步（發起退租）真的做得到。 */
async function expectNextStepIsMoveOut(caseId: string) {
  const notices = await orgNotices('before_start_cancellation.interrupted');
  expect(notices).toHaveLength(1);
  expect(notices[0].body).not.toContain('重新送出');
  expect(notices[0].body).toContain('請在案件頁發起退租');
  await ok(await postMoveOut(req('POST'), ctx(caseId)));
  expect((await stateOf(caseId)).state).toBe('move_out');
}

describe('送出', () => {
  it('回傳內容與期限：送出後 7 天', async () => {
    const c = await lease();
    const data = await ok(await propose(c.caseId), 201);
    expect(data).toMatchObject({ status: 'pending', reason: '承租人改變計畫', sentOn: day(0), expiresOn: day(7), termStart: day(30), consents: [] });
    await expectUnchanged(c.caseId);
  });

  it('起租日前一天比 7 天早時，期限是起租日前一天', async () => {
    const c = await lease({ startsIn: 3 });
    expect((await ok(await propose(c.caseId), 201)).expiresOn).toBe(day(2));
  });

  it.each([
    ['沒有原因', { reason: ' ' }, '請填解除的原因'],
    ['原因超過 200 字', { reason: '字'.repeat(201) }, '解除的原因不能超過 200 個字'],
    ['不是物件', [], '請填解除的原因'],
  ])('%s：400，不寫入', async (_label, body, message) => {
    const c = await lease();
    await rejected(await propose(c.caseId, body), 400, message);
    expect((await ok(await getAll(req('GET'), ctx(c.caseId)))).cancellations).toEqual([]);
  });

  it.each([
    ['起租日當天', 0],
    ['起租日已過', -5],
  ])('%s：擋下並回原因', async (_label, startsIn) => {
    const c = await lease({ startsIn });
    await refused(await propose(c.caseId), 409, 'term_started');
    expect(await ok(await getAll(req('GET'), ctx(c.caseId)))).toMatchObject({ canPropose: false, blockedReason: 'term_started' });
  });

  it('起租日前一天：仍能送出，那一天結束時失效', async () => {
    const c = await lease({ startsIn: 1 });
    expect((await ok(await propose(c.caseId), 201)).expiresOn).toBe(day(0));
  });

  it('已送出入住點交：擋下並回原因；只有草稿時不擋', async () => {
    const c = await lease();
    await ok(await submitMoveIn(c.caseId));
    await refused(await propose(c.caseId), 409, 'move_in_submitted');
    const draftOnly = await lease();
    await inA((tx) => seedMoveInDraft(tx, { orgId: kit.orgA, caseId: draftOnly.caseId, partyId: TEST_PARTY_ID }));
    await proposed(draftOnly.caseId);
  });

  it('已有一份等同意：擋下並回原因', async () => {
    const c = await lease();
    await proposed(c.caseId);
    await refused(await propose(c.caseId), 409, 'already_pending');
  });

  it('帳上已有入帳：擋下並回原因', async () => {
    const c = await lease();
    await ok(await receipt(c.caseId), 201);
    await refused(await propose(c.caseId), 409, 'has_receipts');
  });

  it('案件不在生效中：擋下並回原因', async () => {
    const c = await lease({ state: 'signing' });
    await refused(await propose(c.caseId), 409, 'wrong_state');
  });

  it('代管、包租與轉租案件不走這條路，不寫入', async () => {
    for (const over of [{ businessType: 'managed' }, { caseKind: 'sublease' }, { caseKind: 'master_lease' }] as const) {
      const c = await lease(over);
      const res = await propose(c.caseId);
      // 包租案件的主辦組織角色和自管租賃相同，所以說得出原因；其他兩種動作表就沒有
      if ('caseKind' in over && over.caseKind === 'master_lease') await refused(res, 409, 'not_applicable');
      else expect(await snap(res)).toEqual(NOT_FOUND);
      expect(await inA(async (tx) => (await tx.query('SELECT 1 FROM org.before_start_cancellations WHERE case_id = $1', [c.caseId])).rows)).toEqual([]);
    }
  });
});

describe('紙本同意', () => {
  it('少一位承租人的簽名：不能完成，契約照舊有效，不留檔案', async () => {
    const c = await lease();
    const id = await proposed(c.caseId);
    for (const missing of c.tenants) {
      const body = await refused(await agree(c, id, c.tenants.filter((t) => t !== missing)), 422, 'signature_missing');
      expect(body.missingPartyIds).toEqual([missing]);
    }
    expect(await latest(c.caseId)).toMatchObject({ status: 'pending', consents: [] });
    await expectUnchanged(c.caseId);
    expect(stored.size).toBe(0);
  });

  it('送出之後又加了一位共同承租人：他沒有簽，不能完成', async () => {
    const c = await lease({ tenants: ['tenant-one@example.com'] });
    const id = await proposed(c.caseId);
    const { findOrCreateParty, insertCaseMember } = await import('@/lib/case-store');
    const added = await inA(async (tx) => {
      const partyId = await findOrCreateParty(tx, 'late@example.com', '後來加的人');
      await insertCaseMember(tx, c.caseId, { partyId, relation: 'co_lessee' }, new Date());
      return partyId;
    });
    expect((await refused(await agree(c, id), 422, 'signature_missing')).missingPartyIds).toEqual([added]);
    await expectUnchanged(c.caseId);
  });

  it('全部同意：當下結案，來源是起租前解除，應收全部取消，雙方收到通知', async () => {
    const c = await lease();
    const id = await proposed(c.caseId);
    const data = await ok(await agree(c, id));
    expect(data).toMatchObject({ cancellation: { id, status: 'agreed' }, case: { state: 'closed', endSource: 'before_start_cancellation' }, tenantNotices: { total: 2, undelivered: [] } });
    expect(data.case.cancelledPeriods).toBeGreaterThanOrEqual(12);
    expect(await stateOf(c.caseId)).toEqual({ state: 'closed', activePeriods: 0, endSource: 'before_start_cancellation' });
    expect((await json(await getCase(req('GET'), ctx(c.caseId)))).data.case).toMatchObject({ state: 'closed', endSource: 'before_start_cancellation' });

    const done = mailsOf('before_start_cancellation.agreed');
    expect(done.map((m) => m.to).sort()).toEqual(['tenant-one@example.com', 'tenant-two@example.com']);
    for (const mail of done) {
      expect(mail.text).toContain('不影響任一方依契約或法律得主張的權利');
      expect(mail.text).not.toContain('承租人改變計畫');
    }
    const notices = await inA(async (tx) => (await tx.query<{ kind: string }>('SELECT kind FROM org.notifications WHERE link_path = $1', [`/cases/${c.caseId}`])).rows);
    expect(notices).toEqual([{ kind: 'before_start_cancellation.agreed' }]);

    const seen = await latest(c.caseId);
    expect(seen).toMatchObject({ status: 'agreed', consents: [{ method: 'paper', signedOn: day(0), evidenceName: '解除同意書.pdf' }, { method: 'paper' }] });
    expect(seen.consents.map((x: Json) => x.partyId).sort()).toEqual([...c.tenants].sort());
    const file = await getEvidence(req('GET'), one(c.caseId, id));
    expect(file.status).toBe(200);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PDF);
  });

  it('稽核不放原因、姓名與檔名', async () => {
    const c = await lease();
    const id = await proposed(c.caseId);
    await ok(await agree(c, id));
    const rows = await kit.asAudit(async (db) => (await db.query<{ action: string; canonical: unknown }>(`SELECT * FROM audit.events`)).rows);
    const text = JSON.stringify(rows);
    expect(text).toContain('before_start_cancellation.propose');
    expect(text).toContain('before_start_cancellation.agree');
    for (const secret of ['承租人改變計畫', '承租人1', '解除同意書', 'tenant-one@example.com']) expect(text).not.toContain(secret);
  });

  it('解除之後不能再同意、收回、送出、登錄入帳或送出點交', async () => {
    const c = await lease();
    const id = await proposed(c.caseId);
    await ok(await agree(c, id));
    await refused(await agree(c, id), 409, 'wrong_state');
    await refused(await postWithdraw(req('POST'), one(c.caseId, id)), 409, 'wrong_state');
    await refused(await propose(c.caseId), 409, 'wrong_state');
    // 結案後沒有這兩個動作的權限，回應和案件不存在相同。同時發生時才會走到 409 case_cancelled（concurrency.pg.test.ts）
    expect(await snap(await receipt(c.caseId))).toEqual(NOT_FOUND);
    expect(await snap(await submitMoveIn(c.caseId))).toEqual(NOT_FOUND);
    expect(stored.size).toBe(1);
  });

  it.each([
    ['簽名日早於送出日', { signedOn: day(-1) }, 'signed_before_sent'],
    ['簽名日晚於今天', { signedOn: day(1) }, 'signed_in_future'],
  ])('%s：不能完成', async (_label, over, code) => {
    const c = await lease();
    const id = await proposed(c.caseId);
    await refused(await postPaper(paperReq(c.tenants, over), one(c.caseId, id)), 422, code);
    await expectUnchanged(c.caseId);
    expect(stored.size).toBe(0);
  });

  it.each([
    ['沒有確認', { confirmed: 'false' }, '請先確認：同意之後案件立刻結案，應收租金全部取消，不能復原'],
    ['簽名日不存在', { signedOn: '2027-02-30' }, '請填最後一位簽名的日期（YYYY-MM-DD）'],
  ])('%s：不能完成', async (_label, over, message) => {
    const c = await lease();
    const id = await proposed(c.caseId);
    await rejected(await postPaper(paperReq(c.tenants, over), one(c.caseId, id)), 400, message);
    await expectUnchanged(c.caseId);
    expect(stored.size).toBe(0);
  });

  it('沒有附掃描檔、檔案種類不對、簽名的人不是承租人：不能完成', async () => {
    const c = await lease();
    const id = await proposed(c.caseId);
    await rejected(await postPaper(paperReq(c.tenants, {}, null), one(c.caseId, id)), 400, '請附上雙方簽名的掃描檔');
    await rejected(await postPaper(paperReq(c.tenants, {}, new Uint8Array([1, 2, 3, 4])), one(c.caseId, id)), 400, '掃描檔只收 PDF、JPEG 與 PNG');
    await refused(await postPaper(paperReq([...c.tenants, TEST_PARTY_ID]), one(c.caseId, id)), 422, 'signer_not_tenant');
    await expectUnchanged(c.caseId);
  });

  it('資料庫自己守住：少一位同意時不得轉成已同意；沒有已同意的解除時不得寫結案事件', async () => {
    const c = await lease();
    const id = await proposed(c.caseId);
    await expect(inA((tx) => tx.query(`UPDATE org.before_start_cancellations SET status = 'agreed', ended_at = now(), ended_by_party_id = $2 WHERE id = $1`, [id, TEST_PARTY_ID]))).rejects.toThrow(/每一位承租人與共同承租人都必須同意/);
    await expect(
      inA((tx) =>
        tx.query(`INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, occurred_at) VALUES ($1, $2, $3, 'closed', 'active', 'closed', '{"endSource":"before_start_cancellation"}'::jsonb, now())`, [newUlid(), kit.orgA, c.caseId]),
      ),
    ).rejects.toThrow(/沒有全部同意/);
    await expectUnchanged(c.caseId);
  });
});

describe('承租人知情：送出與完成都通知每一位，沒收到的列給出租人看（主控定，ADR-0125 決議 11）', () => {
  /** 待辦裡這件案件的那一列。 */
  async function todoOf(caseId: string, role: OrgRole = 'admin') {
    const rc = { kind: 'org' as const, orgId: kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' };
    const facts = await inA(async (tx) => {
      bindAccessContext(tx, rc);
      return loadMyTodoFacts(tx, rc, new Date());
    });
    return buildRealTodoRows(facts, day(0)).filter((r) => r.caseId === caseId);
  }
  const undelivered = async (caseId: string) => (await ok(await getAll(req('GET'), ctx(caseId)))).undelivered;
  const RESERVED = 'owner-test@proxy.invalid';
  /** 把寄件匣重試到不再重試。before 在每一次之前執行。 */
  async function retryUntilDead(before: () => void = () => {}) {
    for (let i = 0; i < OUTBOX_MAX_RETRIES; i += 1) {
      before();
      await kit.asOwner(async (db) => {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
        await db.query(`UPDATE org.outbox SET updated_at = now() - interval '2 days' WHERE status = 'pending'`);
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      });
      await drainNotificationEmails(kit.orgA, 10);
    }
  }

  it('送出時通知每一位承租人：還沒解除、得不同意、期限到就失效；沒有人漏掉時不產生待辦', async () => {
    const c = await lease();
    const data = await ok(await propose(c.caseId), 201);
    expect(data.undelivered).toEqual([]);
    const sent = mailsOf('before_start_cancellation.proposed');
    expect(sent.map((m) => m.to).sort()).toEqual(['tenant-one@example.com', 'tenant-two@example.com']);
    for (const mail of sent) {
      expect(mail.text).toContain('現在還沒有解除，租約照舊有效。你可以同意，也可以不同意');
      expect(mail.text).toContain(`${day(7)} 結束前沒有全部簽名並上傳，這一份就失效`);
      for (const secret of ['承租人改變計畫', '承租人1', '承租人2', '測試租約']) expect(mail.text).not.toContain(secret);
    }
    expect(await undelivered(c.caseId)).toEqual([]);
    expect(await todoOf(c.caseId)).toEqual([]);
    expect(await orgNotices('before_start_cancellation.undelivered')).toEqual([]);
  });

  it('完成的信附上簽名的掃描檔，寫明沒簽過要怎麼做，不叫承租人向出租人索取', async () => {
    const c = await lease();
    await ok(await agree(c, await proposed(c.caseId)));
    const done = mailsOf('before_start_cancellation.agreed');
    expect(done).toHaveLength(2);
    for (const mail of done) {
      expect(mail.files.map((f) => ({ name: f.filename, type: f.contentType, content: f.content }))).toEqual([{ name: '起租前解除簽名文件.pdf', type: 'application/pdf', content: PDF }]);
      expect(mail.text).toContain('附在這封信，不必向出租人索取');
      expect(mail.text).toContain('你沒有簽過，或簽名不是你的');
      expect(mail.text).toContain('用書面告訴出租人，你沒有同意解除');
      expect(mail.text).toContain('直轄市或縣（市）政府');
      // 不替承租人說他已經簽名
      expect(mail.text).not.toContain('你簽名同意');
    }
  });

  it.each([
    ['讀不到', null],
    ['內容和上傳時不同', new Uint8Array([...PDF, 0])],
  ])('掃描檔%s時，不寄出，列成沒有收到', async (_label, onDisk) => {
    const c = await lease();
    const objectKey = `org/${kit.orgA}/before-start-cancellation/${newUlid()}.pdf`;
    if (onDisk) stored.set(objectKey, onDisk);
    const id = await proposed(c.caseId);
    const { recordPaperConsent } = await import('@/lib/before-start-cancellation/record');
    const { dispatchNotices } = await import('@/lib/inspection-records/route-support');
    const result = await inA((tx) =>
      recordPaperConsent(tx, {
        caseId: c.caseId, cancellationId: id, signerPartyIds: c.tenants, signedOn: day(0), actorPartyId: TEST_PARTY_ID,
        evidence: { objectKey, sha256: 'a'.repeat(64), fileName: '同意書.pdf', contentType: 'application/pdf' },
      }),
    );
    if (!result.ok) throw new Error(result.failure.reason);
    await dispatchNotices(kit.orgA, result.notices);
    expect(mailsOf('before_start_cancellation.agreed')).toEqual([]);
    expect(await undelivered(c.caseId)).toMatchObject([{ event: 'agreed', reason: 'retrying' }, { event: 'agreed', reason: 'retrying' }]);
  });

  it('完成信找不到對應的同意：不寄出，重試用完後照樣站內通知是哪一位', async () => {
    const c = await lease({ tenants: ['tenant-one@example.com'] });
    const id = await proposed(c.caseId);
    const { notifyTenants } = await import('@/lib/before-start-cancellation/notices');
    const { dispatchNotices } = await import('@/lib/inspection-records/route-support');
    // 還沒有同意就排完成信：正常流程不會發生，用來測這條分支
    const queued = await inA((tx) =>
      notifyTenants(tx, {
        caseId: c.caseId, cancellationId: id, event: 'agreed', termStart: day(30), expiresOn: day(7),
        tenants: [{ partyId: c.tenants[0], name: '承租人1', email: 'tenant-one@example.com', relation: 'lessee' }],
      }),
    );
    await dispatchNotices(kit.orgA, queued);
    await retryUntilDead();
    expect(mailsOf('before_start_cancellation.agreed')).toEqual([]);
    const notices = await orgNotices('before_start_cancellation.undelivered');
    expect(notices).toHaveLength(1);
    expect(notices[0].body).toContain('承租人1（寄送失敗，系統不會再試）');
  });

  it('沒有能用的 Email：不擋解除，送出與完成時都列在回應、案件、站內通知與待辦', async () => {
    const c = await lease({ tenants: ['tenant-one@example.com', RESERVED] });
    const missing = { partyId: c.tenants[1], name: '承租人2', reason: 'no_email', reasonText: '沒有能用的 Email' };
    const data = await ok(await propose(c.caseId), 201);
    expect(data.undelivered).toEqual([{ ...missing, event: 'proposed' }]);
    expect(await undelivered(c.caseId)).toEqual([{ ...missing, event: 'proposed' }]);
    expect(await todoOf(c.caseId)).toMatchObject([
      { action: '自行告訴承租人已送出起租前解除', facts: [{ value: '承租人2（沒有能用的 Email）' }, { label: '等同意的最後一天', value: day(7) }] },
    ]);

    const agreed = await ok(await agree(c, data.id));
    expect(agreed.tenantNotices).toEqual({ total: 2, undelivered: [{ ...missing, event: 'agreed' }] });
    expect(await undelivered(c.caseId)).toEqual([{ ...missing, event: 'agreed' }]);
    expect(await todoOf(c.caseId)).toMatchObject([{ action: '把解除的簽名文件印出來交給承租人', facts: [{ value: '承租人2（沒有能用的 Email）' }] }]);
    expect(await todoOf(c.caseId, 'viewer')).toEqual([]);

    const notices = await orgNotices('before_start_cancellation.undelivered');
    expect(notices.map((n) => n.title)).toEqual(['有承租人沒有收到起租前解除的通知', '有承租人沒有收到租約已解除的通知']);
    for (const n of notices) {
      expect(n.body).toContain('承租人2（沒有能用的 Email）');
      expect(n.body).not.toContain('承租人1');
      expect(n.body).not.toContain(RESERVED);
    }
    expect(mailer.sent.map((m) => m.to)).toEqual(['tenant-one@example.com', 'tenant-one@example.com']);
  });

  it('寄送失敗：先列成會再試；重試用完後站內通知是哪一位，仍留在待辦', async () => {
    const c = await lease({ tenants: ['tenant-one@example.com'] });
    mailer.failNext(new MailDeliveryError('recipient_rejected', 'tenant-one@example.com 不存在'));
    const data = await ok(await propose(c.caseId), 201);
    expect(data.undelivered).toMatchObject([{ partyId: c.tenants[0], reason: 'retrying' }]);
    expect(await orgNotices('before_start_cancellation.undelivered')).toEqual([]);
    await retryUntilDead(() => mailer.failNext(new MailDeliveryError('recipient_rejected', 'tenant-one@example.com 不存在')));
    expect(mailer.sent).toEqual([]);
    expect(await undelivered(c.caseId)).toMatchObject([{ partyId: c.tenants[0], reason: 'mailbox_rejected', reasonText: '收件信箱無法投遞' }]);
    const notices = await orgNotices('before_start_cancellation.undelivered');
    expect(notices).toHaveLength(1);
    expect(notices[0].body).toContain('承租人1（收件信箱無法投遞）');
    expect(notices[0].body).not.toContain('@');
    expect(await todoOf(c.caseId)).toHaveLength(1);
  });

  it('寄信途中案件換手：通知寫給接手的組織，不帶前一手填的姓名', async () => {
    const c = await lease({ tenants: ['tenant-one@example.com'] });
    mailer.failNext(new MailDeliveryError('recipient_rejected', 'x'));
    await ok(await propose(c.caseId), 201);
    await kit.asOwner((db) => db.transaction((tx) => handOver(((sql, params) => tx.query(sql, params)) as OwnerQuery, { orgId: kit.orgA, caseId: c.caseId, to: kit.orgB })));
    await retryUntilDead(() => mailer.failNext(new MailDeliveryError('recipient_rejected', 'x')));
    const noticesOf = (orgId: string) =>
      withTx({ kind: 'org', orgId }, async (tx) => (await tx.query<Notice>(`SELECT kind, title, body FROM org.notifications WHERE kind = 'before_start_cancellation.undelivered'`)).rows);
    expect(await noticesOf(kit.orgA)).toEqual([]);
    const rows = await noticesOf(kit.orgB);
    expect(rows).toHaveLength(1);
    expect(rows[0].body).toContain('沒有權限看姓名（收件信箱無法投遞）');
    expect(rows[0].body).not.toContain('承租人1');
  });

  it('送出之後才加入的共同承租人：沒有收到通知，列給出租人看', async () => {
    const c = await lease({ tenants: ['tenant-one@example.com'] });
    await proposed(c.caseId);
    expect((await postMember(req('POST', { email: 'late@example.com', name: '後來加的人' }), ctx(c.caseId))).status).toBe(201);
    expect(await undelivered(c.caseId)).toMatchObject([{ name: '後來加的人', reason: 'joined_later' }]);
    expect(await todoOf(c.caseId)).toHaveLength(1);
  });

  it('平台沒有寄信功能時不排信、不寫成已寄出，每一位都列出來', async () => {
    setMailer(undefined);
    const c = await lease();
    const data = await ok(await propose(c.caseId), 201);
    expect(data.undelivered).toMatchObject([{ reason: 'mail_off' }, { reason: 'mail_off' }]);
    expect(await inA(async (tx) => (await tx.query('SELECT 1 FROM org.notification_emails')).rows)).toEqual([]);
  });

  it('這一份結束、契約不變之後，待辦不再列', async () => {
    const c = await lease({ tenants: [RESERVED] });
    const id = await proposed(c.caseId);
    expect(await todoOf(c.caseId)).toHaveLength(1);
    await ok(await postWithdraw(req('POST'), one(c.caseId, id)));
    expect(await todoOf(c.caseId)).toEqual([]);
    expect(await undelivered(c.caseId)).toEqual([]);
  });
});

describe('這一份結束，契約不變', () => {
  it('承租人不同意：由屋主登記；之後得再送出', async () => {
    const c = await lease();
    const id = await proposed(c.caseId);
    expect(await ok(await postDecline(req('POST'), one(c.caseId, id)))).toMatchObject({ id, status: 'declined' });
    await expectUnchanged(c.caseId);
    await refused(await agree(c, id), 409, 'not_pending');
    await proposed(c.caseId);
  });

  it('收回：之後不能用舊的那一份同意，得再送出', async () => {
    const c = await lease();
    const id = await proposed(c.caseId);
    expect(await ok(await postWithdraw(req('POST'), one(c.caseId, id)))).toMatchObject({ id, status: 'withdrawn' });
    await expectUnchanged(c.caseId);
    await refused(await agree(c, id), 409, 'not_pending');
    expect(await proposed(c.caseId)).not.toBe(id);
  });

  it('過期：最後一天仍能同意', async () => {
    const c = await lease();
    const id = await proposed(c.caseId);
    await backdate(id, 7);
    expect(await latest(c.caseId)).toMatchObject({ status: 'pending', expiresOn: day(0) });
    await ok(await agree(c, id));
  });

  it('過期：隔天不能同意、讀到已失效，不等排程；得再送出', async () => {
    const c = await lease();
    const id = await proposed(c.caseId);
    await backdate(id, 8);
    expect(await latest(c.caseId)).toMatchObject({ status: 'expired', expiresOn: day(-1) });
    await refused(await agree(c, id), 409, 'expired');
    await refused(await postWithdraw(req('POST'), one(c.caseId, id)), 409, 'expired');
    await expectUnchanged(c.caseId);
    await proposed(c.caseId);
  });

  it('每日排程把過期的標成已失效，沒過期的不動', async () => {
    expect(timerRegistry.list()).toContain(beforeStartCancellationExpiryTimer);
    const [old, fresh] = [await lease(), await lease()];
    const [oldId] = [await proposed(old.caseId), await proposed(fresh.caseId)];
    await backdate(oldId, 8);
    const fires = await inA((tx) => beforeStartCancellationExpiryTimer.scan(tx, day(0)));
    expect(fires).toEqual([{ subjectId: oldId, event: 'expired', date: day(0) }]);
    await inA((tx) => beforeStartCancellationExpiryTimer.fire(tx, fires[0]));
    const status = async (caseId: string) => inA(async (tx) => (await tx.query<{ status: string }>('SELECT status FROM org.before_start_cancellations WHERE case_id = $1', [caseId])).rows[0].status);
    expect([await status(old.caseId), await status(fresh.caseId)]).toEqual(['expired', 'pending']);
    await expectUnchanged(old.caseId);
  });

  it('等同意期間登錄入帳：這一份自動結束，通知寫的下一步做得到', async () => {
    const c = await lease();
    const id = await proposed(c.caseId);
    await ok(await receipt(c.caseId), 201);
    expect(await latest(c.caseId)).toMatchObject({ id, status: 'interrupted', interruptedBy: 'receipt' });
    await refused(await agree(c, id), 409, 'not_pending');
    await expectUnchanged(c.caseId);
    // 有入帳就不能再送出，所以通知不得叫屋主重新送出；寫的退租現在就走得到
    await refused(await propose(c.caseId), 409, 'has_receipts');
    await expectNextStepIsMoveOut(c.caseId);
  });

  it('等同意期間送出入住點交：這一份自動結束', async () => {
    const c = await lease();
    const id = await proposed(c.caseId);
    await ok(await submitMoveIn(c.caseId));
    expect(await latest(c.caseId)).toMatchObject({ id, status: 'interrupted', interruptedBy: 'move_in_submitted' });
    await refused(await agree(c, id), 409, 'not_pending');
    await expectUnchanged(c.caseId);
    await refused(await propose(c.caseId), 409, 'move_in_submitted');
    await expectNextStepIsMoveOut(c.caseId);
  });

  it('等同意期間發起退租：這一份自動結束，案件照退租走', async () => {
    const c = await lease();
    await proposed(c.caseId);
    await ok(await postMoveOut(req('POST'), ctx(c.caseId)));
    expect(await latest(c.caseId)).toMatchObject({ status: 'interrupted', interruptedBy: 'case_left_active' });
    expect((await stateOf(c.caseId)).state).toBe('move_out');
  });
});

describe('解除之後', () => {
  it('履歷寫起租前解除，標明沒有起租；以前發起又取消的退租不影響', async () => {
    const property = await createVerifiedCaseProperty(kit);
    const unit = property.rental_unit_id;
    const c = await lease({ rentalUnitId: unit });
    await ok(await postMoveOut(req('POST', { endReason: 'early_termination', terminationDate: day(60), reason: '後來取消' }), ctx(c.caseId)));
    const { POST: cancelMoveOut } = await import('./[id]/move-out/cancel/route');
    await ok(await cancelMoveOut(req('POST'), ctx(c.caseId)));
    await ok(await agree(c, await proposed(c.caseId)));
    expect(await ok(await getCaseHistory(req('GET'), ctx(property.id)))).toMatchObject([
      { caseId: c.caseId, endReason: 'before_start_cancellation', neverStarted: true, periodStart: day(30), periodEnd: day(394), endedOn: day(0), endReasonText: null },
    ]);
  });

  it('房子得重新刊登，但不自動刊登；同一段期間得再簽給別人', async () => {
    const property = await createVerifiedCaseProperty(kit);
    const unit = property.rental_unit_id;
    const listing = await ok(await createListing(req('POST', { title: '近捷運套房', description: '採光好', rent: 18000, deposit: 36000, management_fee: 500, available_from: day(30), marked_lat: 25.0337, marked_lng: 121.5434 }), ctx(property.id)), 201);
    const c = await lease({ rentalUnitId: unit });
    await refused(await publishListing(req('POST'), ctx(listing.id)), 409, 'unit_leased');
    await ok(await agree(c, await proposed(c.caseId)));
    expect(await inA(async (tx) => (await tx.query('SELECT status FROM org.listings WHERE id = $1', [listing.id])).rows)).toEqual([{ status: 'draft' }]);
    expect((await ok(await publishListing(req('POST'), ctx(listing.id)))).status).toBe('published');
    // 期間重疊的守衛在案件離開草稿時檢查：同一個單位、同一段期間的另一件案件寫得進去
    await expect(lease({ rentalUnitId: unit, tenants: ['next@example.com'] })).resolves.toMatchObject({ caseId: expect.any(String) });
  });

  it('續約案件解除：來源案件不變，得再續約，仍佔著房子', async () => {
    const property = await createVerifiedCaseProperty(kit);
    const unit = property.rental_unit_id;
    const source = await lease({ rentalUnitId: unit, startsIn: -364, tenants: ['tenant-one@example.com'] });
    const renewal = await lease({ rentalUnitId: unit, startsIn: 1, tenants: ['tenant-one@example.com'] });
    await inA((tx) => linkRenewal(tx, { caseId: renewal.caseId, sourceCaseId: source.caseId, actorPartyId: TEST_PARTY_ID, now: new Date() }));
    const before = await stateOf(source.caseId);
    expect(await inA((tx) => openRenewalOf(tx, source.caseId))).toBe(renewal.caseId);

    await ok(await agree(renewal, await proposed(renewal.caseId)));
    expect(await stateOf(source.caseId)).toEqual(before);
    expect(before.state).toBe('active');
    expect(await inA((tx) => openRenewalOf(tx, source.caseId))).toBeNull();
    // 來源案件到期後還沒點交歸還時，仍然佔著：解除的續約沒有接手，所以沒有終點
    const held = await kit.asOwner(async (db) => (await db.query<{ held: boolean; open_ended: boolean }>(
      `SELECT NOT isempty(h.r) AS held, upper_inf(h.r) AS open_ended
         FROM registry.case_terms t, LATERAL (SELECT registry.holdover_range(jsonb_populate_record(t, jsonb_build_object('term_end', $2::text))) AS r) h WHERE t.case_id = $1`, [source.caseId, day(-1)])).rows);
    expect(held).toEqual([{ held: true, open_ended: true }]);
  });

  it('同一個組織已簽完的其他案件不受影響', async () => {
    const [c, other] = [await lease(), await lease()];
    const before = await stateOf(other.caseId);
    const otherId = await proposed(other.caseId);
    await ok(await agree(c, await proposed(c.caseId)));
    expect(await stateOf(other.caseId)).toEqual(before);
    expect(await latest(other.caseId)).toMatchObject({ id: otherId, status: 'pending' });
    // 別件案件的解除編號不能拿來用
    await refused(await postPaper(paperReq(c.tenants), one(other.caseId, newUlid())), 404, 'cancellation_not_found');
  });
});

describe('誰能做', () => {
  it('別的組織讀不到，也不能送出、同意、不同意、收回與下載；回應和案件不存在相同', async () => {
    const c = await lease();
    const id = await proposed(c.caseId);
    actAs(kit.orgB);
    const all = async (caseId: string) => [
      await snap(await getAll(req('GET'), ctx(caseId))),
      await snap(await propose(caseId)),
      await snap(await postPaper(paperReq(c.tenants), one(caseId, id))),
      await snap(await postDecline(req('POST'), one(caseId, id))),
      await snap(await postWithdraw(req('POST'), one(caseId, id))),
      await snap(await getEvidence(req('GET'), one(caseId, id))),
    ];
    expect(await all(c.caseId)).toEqual(Array(6).fill(NOT_FOUND));
    expect(await all(newUlid())).toEqual(Array(6).fill(NOT_FOUND));
    expect(stored.size).toBe(0);
    actAs(kit.orgA);
    expect(await latest(c.caseId)).toMatchObject({ id, status: 'pending' });
    await expectUnchanged(c.caseId);
  });

  it('承租人登入後不能自己同意，也讀不到', async () => {
    const c = await lease();
    const id = await proposed(c.caseId);
    actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId: c.tenants[0], requestId: 't' });
    expect(await snap(await getAll(req('GET'), ctx(c.caseId)))).toEqual(NOT_FOUND);
    expect(await snap(await postPaper(paperReq(c.tenants), one(c.caseId, id)))).toEqual(NOT_FOUND);
  });

  it('唯讀的成員讀得到，不能送出與同意；業務人員都能做', async () => {
    const c = await lease();
    asRole(kit.orgA, 'staff');
    const id = await proposed(c.caseId);
    asRole(kit.orgA, 'viewer');
    expect(await ok(await getAll(req('GET'), ctx(c.caseId)))).toMatchObject({ canPropose: false, canRecord: false, cancellations: [{ id }] });
    // 唯讀的成員和沒有這件案件的回應相同
    expect(await snap(await agree(c, id))).toEqual(NOT_FOUND);
    await expectUnchanged(c.caseId);
    asRole(kit.orgA, 'staff');
    await ok(await agree(c, id));
  });
});
