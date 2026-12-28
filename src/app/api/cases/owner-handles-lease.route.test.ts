import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTaskHook } from '@/app/api/contracts/create-task-hook-test-kit';
import { GET as getContract, PUT as putContract } from '@/app/api/contracts/[id]/route';
import { GET as getAuditTrail } from '@/app/api/contracts/[id]/audit-trail/route';
import { GET as getContractEvents } from '@/app/api/contracts/[id]/events/route';
import { POST as postAccount } from '@/app/api/payment-accounts/route';
import { loadCaseListNext } from '@/lib/case-list/load';
import { loadContractDoc } from '@/lib/contract-doc/load';
import { loadMyTodo } from '@/lib/my-todo/load';
import { deliverDraft } from '@/app/api/contracts/review-delivery-test-kit';
import { loadCaseDetailNext } from '@/lib/case-detail/server';
import { useAbandonKit as setupDraftKit, type Draft } from '@/lib/contracts/abandon-sending-suite';
import { DATA_DIR } from '@/lib/db';
import { callAs } from '@/lib/pg/concurrent-route-test-kit';
import { withTx } from '@/lib/pg/database';
import { expectSwitchedCallsReviewed, installSwitchedCallRecorder, type SwitchedRegistryCalls } from '@/lib/case-custody-record/switched-registry-calls-test-kit';
import { setupRouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { RequestContext } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import { POST as tenantConfirm } from '../tenant/cases/[id]/inspections/[inspectionId]/confirm/route';
import { GET as listCases } from './route';
import { POST as postAbandon } from './[id]/abandon/route';
import { PATCH as patchInspection } from './[id]/inspections/[inspectionId]/route';
import { POST as postSubmit } from './[id]/inspections/[inspectionId]/submit/route';
import { POST as postInspection } from './[id]/inspections/route';
import { GET as getLedger } from './[id]/ledger/route';
import { POST as postMember } from './[id]/members/route';
import { POST as postMoveOut } from './[id]/move-out/route';
import { POST as postReceipt } from './[id]/receipts/route';
import { POST as postRenewal } from './[id]/renewal/route';
import { GET as getCase } from './[id]/route';
import { GET as getSettlement, POST as postSettlement } from './[id]/settlement/route';
import { POST as postTerminate } from './[id]/terminate/route';

// 委託結束後，屋主從接手走到結案（#1594）。契約由業者送簽、全員簽完、案件生效，再由業者終止委託；之後每一步都由屋主做。
// 接縫是 route handler 的回應，資料庫是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效，簽署走模擬。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'owner-handles-lease-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));
vi.mock('@/lib/signing-module/mock-adapter', async (importOriginal) =>
  (await import('@/app/api/contracts/create-task-hook-test-kit')).withCreateTaskHook(await importOriginal<typeof import('@/lib/signing-module/mock-adapter')>()),
);
afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

let switchedCalls!: SwitchedRegistryCalls;
const t = setupDraftKit(async () => {
  const kit = await setupRouteDb();
  await kit.reset();
  switchedCalls = await installSwitchedCallRecorder(kit);
  return { kit, driver: switchedCalls.driver, close: () => kit.close() };
});

const ids = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
const day = (days: number) => taipeiDateOf(new Date(Date.now() + days * 86_400_000));
type Reply = { status: number; body: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
const as = async (rc: RequestContext, call: () => Promise<Response>): Promise<Reply> => {
  const res = await callAs(rc, call);
  return { status: res.status, body: (await res.json()) as Reply['body'] };
};
async function ok(rc: RequestContext, call: () => Promise<Response>, status = 200): Promise<Reply['body']> {
  const reply = await as(rc, call);
  expect(reply.status, JSON.stringify(reply.body).slice(0, 400)).toBe(status);
  return reply.body;
}
const inOrg = <T>(orgId: string, sql: string, values: unknown[] = [], caseId?: string, partyId?: string) =>
  withTx({ kind: 'org', orgId, partyId, record: caseId ? { kind: 'case', id: caseId } : undefined }, async (tx) => (await tx.query<T>(sql, values)).rows);

/** 這件案件的屋主，用他自己的組織操作。 */
async function ownerOf(d: Draft): Promise<Draft['host']> {
  const [lessor] = await inOrg<{ party_id: string }>(d.host.orgId, `SELECT party_id FROM org.case_members WHERE case_id = $1 AND relation = 'lessor' AND upper_inf(valid_period)`, [d.caseId]);
  return { kind: 'org', orgId: t.db.kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: lessor.party_id, role: 'admin', requestId: 't' };
}
async function terminate(d: Draft): Promise<void> {
  const [link] = await inOrg<{ id: string }>(d.host.orgId, `SELECT prerequisite_case_id AS id FROM org.case_links WHERE case_id = $1 AND kind = 'managed_under'`, [d.caseId]);
  await ok(d.host, () => postTerminate(req('POST', { reason: '雙方合意終止' }), ids({ id: link.id })));
}
/** 業者送簽、全員簽完、案件生效。 */
async function signedLease(): Promise<Draft> {
  const d = await t.d.build.managed_lease();
  expect(await t.d.send(d)).toMatchObject({ status: 200 });
  for (const event of ['signed', 'signed', 'completed'] as const) expect(await t.d.advance(d, event)).toMatchObject({ status: 200 });
  return d;
}
const newAccount = async (rc: RequestContext, last4: string) =>
  (await ok(rc, () => postAccount(req('POST', { name: '租金帳戶', holderKind: 'other', holderName: '持有人', method: 'bank', bankCode: '812', accountLast4: last4 })), 201)).data.id as string;
const receipt = (paymentAccountId: string, over: Record<string, unknown> = {}) => ({ idempotencyKey: `form-${newUlid()}`, purpose: 'rent', amount: 20000, valueDate: day(0), paymentAccountId, ...over });

describe('屋主接手後，從記帳走到結案', () => {
  let d: Draft;
  let owner: Draft['host'];
  let tenant: RequestContext;
  let practiceAccount: string;
  const at = () => ids({ id: d.caseId });
  /** 業者對這件案件做同一個動作，回應和案件不存在相同。 */
  const practiceRefused = async (call: (caseId: string) => Promise<Response>) => {
    const [mine, missing] = [await as(d.host, () => call(d.caseId)), await as(d.host, () => call(newUlid()))];
    expect(mine).toEqual(missing);
    expect(mine.status).toBe(404);
  };

  beforeAll(async () => {
    d = await signedLease();
    owner = await ownerOf(d);
    const [lessee] = await inOrg<{ party_id: string }>(d.host.orgId, `SELECT party_id FROM org.case_members WHERE case_id = $1 AND relation = 'lessee'`, [d.caseId]);
    tenant = { kind: 'party', userId: newUlid(), partyId: lessee.party_id, requestId: 't' };
    practiceAccount = await newAccount(d.host, '1111');
    await ok(d.host, () => postReceipt(req('POST', receipt(practiceAccount, { amount: 8000 })), at()), 201);
    await terminate(d);
  }, 60_000);

  it('合約：屋主讀得到全部；業者的回應與合約不存在相同，沒有承租人與簽署人的聯絡資料', async () => {
    const contract = await ok(owner, () => getContract(req('GET'), ids({ id: d.contractId })));
    expect(JSON.stringify(contract)).toContain('lessee@example.com');
    for (const read of [getContract, getAuditTrail, getContractEvents]) {
      // 模擬簽署沒有簽署紀錄檔，歷程檔回 409；要證明的是屋主得到的不是「不存在」
      expect([200, 409]).toContain((await as(owner, () => read(req('GET'), ids({ id: d.contractId })))).status);
      const refused = await as(d.host, () => read(req('GET'), ids({ id: d.contractId })));
      expect(refused).toEqual(await as(d.host, () => read(req('GET'), ids({ id: newUlid() }))));
      expect(JSON.stringify(refused)).not.toMatch(/@|09\d{2}/);
    }
  });

  it('案件列表、待辦、案件 API 與文件頁：屋主看得到這件案件，業者看不到', async () => {
    const reads: Record<string, () => Promise<unknown>> = {
      案件列表: () => loadCaseListNext(),
      案件詳情: () => loadCaseDetailNext(d.caseId),
      文件頁: () => loadContractDoc(d.contractId),
      '案件 API': async () => (await listCases(req('GET'))).json(),
    };
    const seen = async (rc: RequestContext) =>
      Object.fromEntries(await Promise.all(Object.entries(reads).map(async ([name, read]) => [name, JSON.stringify(await callAs(rc, read)).includes(d.caseId)] as const)));
    expect(await seen(owner)).toEqual({ 案件列表: true, 案件詳情: true, 文件頁: true, '案件 API': true });
    expect(await seen(d.host)).toEqual({ 案件列表: false, 案件詳情: false, 文件頁: false, '案件 API': false });
    for (const rc of [owner, d.host]) expect(await callAs(rc, () => loadMyTodo())).toMatchObject({ kind: 'ok' });
  });

  it('第一次登錄收款前必須選帳戶：預設是空的，業者的帳戶不能用；選了自己的帳戶之後入帳', async () => {
    const before = (await ok(owner, () => getLedger(req('GET'), at()))).data;
    expect(before.canRecordPayment).toBe(true);
    expect(await inOrg(d.host.orgId, `SELECT default_rent_account_id AS r, default_deposit_account_id AS d FROM org.cases WHERE id = $1`, [d.caseId])).toEqual([]);
    expect(await inOrg(owner.orgId, `SELECT default_rent_account_id AS r, default_deposit_account_id AS d FROM org.cases WHERE id = $1`, [d.caseId], d.caseId)).toEqual([{ r: null, d: null }]);

    expect(await as(owner, () => postReceipt(req('POST', receipt(practiceAccount)), at()))).toMatchObject({ status: 422, body: { code: 'account_not_usable' } });
    const mine = await newAccount(owner, '2222');
    await ok(owner, () => postReceipt(req('POST', receipt(mine)), at()), 201);
    await practiceRefused((id) => getLedger(req('GET'), ids({ id })));
    await practiceRefused((id) => postReceipt(req('POST', receipt(practiceAccount)), ids({ id })));
  });

  const inspect = async (kind: 'move_in' | 'move_out') => {
    const view = (await ok(owner, () => postInspection(req('POST', { kind }), at()), 201)).data;
    const at2 = ids({ id: d.caseId, inspectionId: view.record.id as string });
    const rows = ((view.record.rows ?? view.rows ?? []) as { rowNo: number }[]).map((r) => ({ rowNo: r.rowNo, condition: '正常' }));
    await ok(owner, () => patchInspection(req('PATCH', { inspectedOn: day(0), meters: { electricity: 100, gas: 10, water: null }, rows }), at2));
    await ok(owner, () => postSubmit(req('POST'), at2));
    await ok(tenant, () => tenantConfirm(req('POST'), at2));
  };
  const stateOf = async () => (await ok(owner, () => getCase(req('GET'), at()))).data.state ?? (await inOrg<{ state: string }>(owner.orgId, 'SELECT state FROM org.cases WHERE id = $1', [d.caseId], d.caseId))[0].state;

  it('入住點交：屋主建立並送出，承租人確認，不需要業者', async () => {
    await inspect('move_in');
    await practiceRefused((id) => postInspection(req('POST', { kind: 'move_in' }), ids({ id })));
  });

  it('續約：新案件建在屋主自己的組織，是自管案件，不帶業者的收款帳戶；業者讀不到新案件，也不能續約', async () => {
    await practiceRefused((id) => postRenewal(req('POST'), ids({ id })));
    const { case_id, contract_id } = (await ok(owner, () => postRenewal(req('POST'), at()), 201)).data;
    expect(await inOrg(owner.orgId, `SELECT org_id, business_type, state FROM org.cases WHERE id = $1`, [case_id])).toEqual([{ org_id: owner.orgId, business_type: 'self_managed', state: 'draft' }]);
    expect(await inOrg(owner.orgId, `SELECT source_case_id, source_org_id FROM org.case_renewals WHERE case_id = $1`, [case_id])).toEqual([{ source_case_id: d.caseId, source_org_id: d.host.orgId }]);
    expect(await inOrg(d.host.orgId, `SELECT 1 FROM org.case_renewals WHERE case_id = $1`, [case_id])).toEqual([]);
    expect(await as(d.host, () => getCase(req('GET'), ids({ id: case_id })))).toMatchObject({ status: 404 });
    const draft = (await ok(owner, () => getContract(req('GET'), ids({ id: contract_id })))).data;
    expect(draft.fields.tenantName).toBe('王小明');
    expect(JSON.stringify(draft)).not.toContain('1111');
    // 兩件案件的稽核都在屋主的鏈，各寫一筆案件事件
    expect(await inOrg(d.host.orgId, `SELECT 1 FROM audit.events WHERE action = 'case.renew'`)).toEqual([]);
    expect(await inOrg(owner.orgId, `SELECT payload FROM audit.events WHERE action = 'case.renew'`)).toHaveLength(1);
    expect(await inOrg(owner.orgId, `SELECT type FROM org.case_events WHERE type = 'renewal_started' AND case_id = $1`, [d.caseId], d.caseId)).toHaveLength(1);

    // 已經有一件進行中的續約：不能再建，也不能退租；放棄之後照常
    expect(await as(owner, () => postRenewal(req('POST'), at()))).toMatchObject({ status: 409, body: { code: 'renewal_exists' } });
    expect(await as(owner, () => postMoveOut(req('POST', { endReason: 'expiry' }), at()))).toMatchObject({ status: 409, body: { code: 'renewal_in_progress' } });
    await ok(owner, () => postAbandon(req('POST', {}), ids({ id: case_id })));
  });

  it('退租、退租點交、結算、結案都由屋主完成，不需要業者簽章', async () => {
    await practiceRefused((id) => postMoveOut(req('POST', { endReason: 'expiry' }), ids({ id })));
    await ok(owner, () => postMoveOut(req('POST', { endReason: 'early_termination', terminationDate: day(20), reason: '雙方合意' }), at()));
    await inspect('move_out');
    expect(await stateOf()).toBe('settling');
    const settle = { settledOn: day(0), note: '屋主自行結清', unsettledReason: '押金另行返還' };
    await practiceRefused((id) => postSettlement(req('POST', settle), ids({ id })));
    expect((await ok(owner, () => postSettlement(req('POST', settle), at()), 201)).data.state).toBe('closed');
    expect((await ok(owner, () => getSettlement(req('GET'), at()))).data.note).toBe('屋主自行結清');
    await practiceRefused((id) => getSettlement(req('GET'), ids({ id })));
    await practiceRefused((id) => getCase(req('GET'), ids({ id })));
  });
});

describe('屋主接手後的續約送得出去', () => {
  /** 續約草稿備到送簽前：起日是上一份迄日的隔天（day(300) 的隔天）。 */
  async function renew(owner: Draft['host'], sourceCaseId: string, over: Record<string, unknown> = {}): Promise<Draft> {
    const { case_id, contract_id } = (await ok(owner, () => postRenewal(req('POST'), ids({ id: sourceCaseId })), 201)).data;
    const next: Draft = { caseId: case_id, contractId: contract_id, host: owner };
    const { fields } = (await ok(owner, () => getContract(req('GET'), ids({ id: contract_id })))).data;
    const box = { page: 0, x: 0.1, w: 0.2, h: 0.05 };
    await t.d.save(next, {
      fields: { ...fields, landlordName: '王大明', landlordEmail: 'owner@example.com', startDate: day(301), endDate: day(600), rent: 21000, ...over },
      signature_fields: [{ id: 'a', signer: 'party_a', ...box, y: 0.1 }, { id: 'b', signer: 'party_b', ...box, y: 0.3 }],
      signing_method: 'online',
    });
    await callAs(owner, () => deliverDraft(contract_id));
    return next;
  }

  it('同一位承租人接續：送簽、全員簽完，續約案件生效；共同承租人一起帶過去，來源案件不變', async () => {
    const d = await signedLease();
    const owner = await ownerOf(d);
    await terminate(d);
    await ok(owner, () => postMember(req('POST', { email: 'co-lessee@example.com', name: '共同承租人' }), ids({ id: d.caseId })), 201);
    const next = await renew(owner, d.caseId);
    const sent = await t.d.send(next);
    expect(sent, JSON.stringify(sent.body)).toMatchObject({ status: 200 });
    for (const event of ['signed', 'signed', 'completed'] as const) expect(await t.d.advance(next, event)).toMatchObject({ status: 200 });
    expect(await inOrg(owner.orgId, 'SELECT state FROM org.cases WHERE id = $1', [next.caseId])).toEqual([{ state: 'active' }]);
    expect(await inOrg(owner.orgId, `SELECT p.email FROM org.case_members m JOIN control.parties p ON p.id = m.party_id WHERE m.case_id = $1 AND m.relation IN ('lessee', 'co_lessee') ORDER BY 1`, [next.caseId])).toEqual([
      { email: 'co-lessee@example.com' },
      { email: 'lessee@example.com' },
    ]);
    expect(await inOrg(owner.orgId, 'SELECT state FROM org.cases WHERE id = $1', [d.caseId], d.caseId)).toEqual([{ state: 'active' }]);
    // 續約與上一份在案件詳情互相看得到
    const detail = async (id: string) => callAs(owner, () => loadCaseDetailNext(id));
    expect(await detail(d.caseId)).toMatchObject({ kind: 'ok', detail: { renewal: { renewalCase: { caseId: next.caseId, state: 'active' } } } });
    expect(await detail(next.caseId)).toMatchObject({ kind: 'ok', detail: { renewal: { renewedFrom: { caseId: d.caseId } } } });
  });

  it('續約的承租人換成別人：送簽被擋', async () => {
    const d = await signedLease();
    const owner = await ownerOf(d);
    await terminate(d);
    const next = await renew(owner, d.caseId, { tenantName: '別人', tenantEmail: 'someone-else@example.com' });
    const sent = await t.d.send(next);
    expect(sent.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(sent.body)).toContain('續約的承租人必須和上一份完全相同');
  });
});

describe('續約草稿建好之後，上一件案件不再由屋主經手（盲審必改 4）', () => {
  const sql = (name: string) => fs.readFileSync(`${process.cwd()}/scripts/handover/${name}`, 'utf8');
  const setSwitch = (enabled: boolean) =>
    t.db.kit.asOwner((db) => db.query(`INSERT INTO control.switches (name, enabled) VALUES ('handover:mandate_ended', $1) ON CONFLICT (name) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`, [enabled]));
  /** 上一件案件換回業者經手：這裡用退版的換回（關掉換手，再執行 revert.sql）。新的委託開始時的換回，結果相同。 */
  const handBack = async () => {
    await setSwitch(false);
    await t.db.kit.asOwner((db) => db.exec(`BEGIN; ${sql('revert.sql')}; COMMIT;`));
  };
  /** 屋主組織裡的另一位管理員：不是上一件案件的成員，只能憑組織經手讀到它。出租人本人另有成員身分，換回之後仍讀得到自己的案件。 */
  async function staffOf(owner: Draft['host']): Promise<Draft['host']> {
    const [partyId, userId] = [newUlid(), newUlid()];
    await t.db.kit.asOwner(async (db) => {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '屋主的同仁')`, [partyId, `staff-${partyId.toLowerCase()}@example.com`]);
      await db.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [userId, partyId]);
      await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), owner.orgId, userId]);
    });
    return { ...owner, userId, partyId };
  }
  async function renewWith(owner: Draft['host'], sourceCaseId: string, over: Record<string, unknown>): Promise<{ next: Draft; fields: Record<string, unknown> }> {
    const { case_id, contract_id } = (await ok(owner, () => postRenewal(req('POST'), ids({ id: sourceCaseId })), 201)).data;
    const next: Draft = { caseId: case_id, contractId: contract_id, host: owner };
    const { fields } = (await ok(owner, () => getContract(req('GET'), ids({ id: contract_id })))).data;
    const box = { page: 0, x: 0.1, w: 0.2, h: 0.05 };
    const filled = { ...fields, landlordName: '王大明', landlordEmail: 'owner@example.com', startDate: day(301), endDate: day(600), rent: 21000, ...over };
    await t.d.save(next, { fields: filled, signature_fields: [{ id: 'a', signer: 'party_a', ...box, y: 0.1 }, { id: 'b', signer: 'party_b', ...box, y: 0.3 }], signing_method: 'online' });
    await callAs(owner, () => deliverDraft(contract_id));
    return { next, fields: filled };
  }

  it('存檔與送簽都被擋下並說明原因，不會當成一般新約放行；上一件案件回到屋主經手之後，照原本的守門走', async () => {
    const d = await signedLease();
    const owner = await ownerOf(d);
    await terminate(d);
    // 承租人換成別人：原本的守門會擋下這份續約
    const { next: draft, fields } = await renewWith(owner, d.caseId, { tenantName: '別人', tenantEmail: 'someone-else@example.com' });
    // 之後由屋主組織的同仁處理這份草稿
    const staff = await staffOf(owner);
    const next: Draft = { ...draft, host: staff };
    await handBack();
    try {
      // 存檔：起日改成和上一份的租期重疊的一天。來源讀不到時，原本鎖住起日的檢查沒有依據，所以整個存檔擋下
      const saved = await as(staff, () => putContract(req('PUT', { fields: { ...fields, startDate: day(10) } }), ids({ id: next.contractId })));
      expect(saved, JSON.stringify(saved.body)).toMatchObject({ status: 409, body: { code: 'renewal_source_unavailable' } });
      // 送簽前檢查與送簽：同一個原因，不是「承租人相同」那一項，也不是放行
      const check = await t.d.sendCheck(next);
      expect(JSON.stringify(check.body)).toContain('renewal_source_unavailable');
      const sent = await t.d.send(next);
      expect(sent, JSON.stringify(sent.body)).toMatchObject({ status: 409 });
      expect(JSON.stringify(sent.body)).toContain('renewal_source_unavailable');
      expect(JSON.stringify(sent.body)).toContain('上一件案件');
      expect(await inOrg(owner.orgId, 'SELECT state FROM org.cases WHERE id = $1', [next.caseId])).toEqual([{ state: 'draft' }]);
      expect((await ok(staff, () => getContract(req('GET'), ids({ id: next.contractId })))).data.fields.startDate).toBe(day(301));
      // 資料庫這一層也擋：繞過檢查直接把合約改成簽署中（舊版程式退版之後會走到這裡）
      await expect(inOrg(owner.orgId, `UPDATE org.contracts SET status = 'signing' WHERE id = $1`, [next.contractId])).rejects.toThrow(/上一件案件現在不是由你經手/);
      // 案件詳情仍讀得到，並標示上一件案件現在讀不到
      expect(await callAs(staff, () => loadCaseDetailNext(next.caseId))).toMatchObject({ kind: 'ok', detail: { renewal: { sourceUnavailable: true } } });
    } finally {
      await setSwitch(true);
    }
    // 換手恢復，上一件案件回到屋主經手：原本的守門照舊擋下換了承租人的續約
    const again = await t.d.send(next);
    expect(again.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(again.body)).toContain('續約的承租人必須和上一份完全相同');
  });

  it('上一件案件不再由屋主經手時，屋主仍能放棄這份續約草稿', async () => {
    const d = await signedLease();
    const owner = await ownerOf(d);
    await terminate(d);
    const { next: draft } = await renewWith(owner, d.caseId, {});
    const next: Draft = { ...draft, host: await staffOf(owner) };
    await handBack();
    try {
      expect(await t.d.abandon(next)).toMatchObject({ status: 200 });
      expect(await inOrg(owner.orgId, 'SELECT state FROM org.cases WHERE id = $1', [next.caseId])).toEqual([{ state: 'aborted' }]);
    } finally {
      await setSwitch(true);
    }
  });
});

describe('委託結束當天有送簽中的文件', () => {
  it('換手照常發生：業者不能撤回，屋主撤回、複製、重送，全員簽完後案件生效', async () => {
    const d = await t.d.build.managed_lease();
    expect(await t.d.send(d)).toMatchObject({ status: 200 });
    const owner = await ownerOf(d);
    await terminate(d);

    expect(await t.d.withdraw(d)).toMatchObject({ status: 404 });
    const mine: Draft = { ...d, host: owner };
    expect(await t.d.withdraw(mine)).toMatchObject({ status: 200 });
    const next = await t.d.copy(mine);
    const sent = await t.d.send(next);
    expect(sent, JSON.stringify(sent.body)).toMatchObject({ status: 200 });
    for (const event of ['signed', 'signed', 'completed'] as const) expect(await t.d.advance(next, event)).toMatchObject({ status: 200 });
    expect(await inOrg(owner.orgId, 'SELECT state FROM org.cases WHERE id = $1', [d.caseId], d.caseId)).toEqual([{ state: 'active' }]);
  });

  it('簽署繼續走完也成立：換手之後對方簽完，案件生效，由屋主經手', async () => {
    const d = await t.d.build.managed_lease();
    expect(await t.d.send(d)).toMatchObject({ status: 200 });
    const owner = await ownerOf(d);
    await terminate(d);
    for (const event of ['signed', 'signed', 'completed'] as const) expect(await t.d.advance({ ...d, host: owner }, event)).toMatchObject({ status: 200 });
    expect(await inOrg(owner.orgId, 'SELECT state FROM org.cases WHERE id = $1', [d.caseId], d.caseId)).toEqual([{ state: 'active' }]);
  });

  it('正在送出、服務商建立任務的期間換手：這次送簽不成立，服務商的任務收回，合約留在草稿由屋主處理', async () => {
    const d = await t.d.build.managed_lease();
    const owner = await ownerOf(d);
    const sent = await t.d.send(d, { during: () => terminate(d) });
    expect(sent.status).toBeGreaterThanOrEqual(400);
    expect(createTaskHook.created).toHaveLength(1);
    expect(createTaskHook.voided).toEqual(createTaskHook.created);
    expect(await inOrg(owner.orgId, 'SELECT status FROM org.contracts WHERE id = $1', [d.contractId], d.caseId)).toEqual([{ status: 'draft' }]);
    const again = await t.d.send({ ...d, host: owner });
    expect(again, JSON.stringify(again.body)).toMatchObject({ status: 200 });
  });
});

// 這個檔的流程都走完之後：屋主的交易切到業者的組織之後直接呼叫的 registry 函式，必須都審過（switched-registry-calls-test-kit.ts）
describe('屋主切過去的交易', () => {
  it('呼叫的 registry 函式都審過', () => {
    expect(switchedCalls.seen.size).toBeGreaterThan(0);
    expectSwitchedCallsReviewed(switchedCalls.seen);
  });
});
