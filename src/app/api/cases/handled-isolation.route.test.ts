import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET as getEquipment } from '@/app/api/contracts/[id]/equipment/route';
import { GET as getContract } from '@/app/api/contracts/[id]/route';
import { GET as getVocabulary } from '@/app/api/equipment-vocabulary/route';
import { POST as postMovable } from '@/app/api/movables/route';
import { POST as deactivate } from '@/app/api/payment-accounts/[id]/deactivate/route';
import { POST as postAccount } from '@/app/api/payment-accounts/route';
import { deliverDraft } from '@/app/api/contracts/review-delivery-test-kit';
import { loadCaseDetailNext } from '@/lib/case-detail/server';
import { useAbandonKit as setupDraftKit, type Draft } from '@/lib/contracts/abandon-sending-suite';
import { DATA_DIR } from '@/lib/db';
import { annexRowOf, type AnnexMovable } from '@/lib/equipment';
import { callAs } from '@/lib/pg/concurrent-route-test-kit';
import { withTx } from '@/lib/pg/database';
import { pgliteDriver } from '@/lib/pg/drivers';
import { setupRouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { RequestContext } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import { PUT as putDefaults } from './[id]/default-accounts/route';
import { PATCH as patchInspection } from './[id]/inspections/[inspectionId]/route';
import { POST as postInspection } from './[id]/inspections/route';
import { GET as getLedger } from './[id]/ledger/route';
import { POST as postMoveOut } from './[id]/move-out/route';
import { POST as postReceipt } from './[id]/receipts/route';
import { POST as postTerminate } from './[id]/terminate/route';

// 屋主處理接手的案件時，讀不到業者的其他資料；回 4xx 時，屋主的帳戶不留下任何改變（#1594）。
// 業者另有一件沒有交出去的案件，和接手的那件用同一份匯款證明。業者在接手案件的單位裡放了自己的動產，屋主也放了一件。
// 逐表的隔離在 src/lib/case-custody-record/boundary-suite.ts。

vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return { ...(await importOriginal<typeof import('@/lib/db')>()), DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'handled-isolation-')) };
});
vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/concurrent-route-test-kit')).callerRequestContext,
}));
afterAll(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }));

const t = setupDraftKit(async () => {
  const kit = await setupRouteDb();
  await kit.reset();
  return { kit, driver: await kit.asOwner(async (db) => pgliteDriver(db)), close: () => kit.close() };
});

const ids = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', payload instanceof FormData ? { method, body: payload } : { method, headers: { 'content-type': 'application/json' }, body: payload === undefined ? undefined : JSON.stringify(payload) });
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
const inOrg = <T>(orgId: string, sql: string, values: unknown[] = []) => withTx({ kind: 'org', orgId }, async (tx) => (await tx.query<T>(sql, values)).rows);

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const receipt = (paymentAccountId: string, over: Record<string, string> = {}, evidence = false) => {
  const form = new FormData();
  for (const [key, value] of Object.entries({ idempotencyKey: `form-${newUlid()}`, purpose: 'rent', amount: '20000', valueDate: day(0), paymentAccountId, ...over })) form.set(key, value);
  if (evidence) form.set('evidence', new File([new Uint8Array(PNG)], 'a.png', { type: 'image/png' }));
  return req('POST', form);
};
const newAccount = async (rc: RequestContext, last4: string) =>
  (await ok(rc, () => postAccount(req('POST', { name: `帳戶${last4}`, holderKind: 'other', holderName: '持有人', method: 'bank', bankCode: '812', accountLast4: last4 })), 201)).data.id as string;

let handled: Draft;
let kept: Draft;
let owner: Draft['host'];
let keptReceipt: string;
let unit: string;
const placed: Record<'practice' | 'owner' | 'later', string> = { practice: '', owner: '', later: '' };

const place = async (rc: RequestContext, name: string) => {
  const { data } = await ok(rc, () => getVocabulary(new NextRequest('http://localhost/api/equipment-vocabulary')));
  const kind = (data as { id: string; name: string }[]).find((k) => k.name === '冷氣')!;
  return (await ok(rc, () => postMovable(req('POST', { kind_id: kind.id, name, rental_unit_id: unit })), 201)).data.id as string;
};
const sign = async (d: Draft) => {
  expect(await t.d.send(d)).toMatchObject({ status: 200 });
  for (const event of ['signed', 'signed', 'completed'] as const) expect(await t.d.advance(d, event)).toMatchObject({ status: 200 });
};
const terminate = async (d: Draft) => {
  const [link] = await inOrg<{ id: string }>(d.host.orgId, `SELECT prerequisite_case_id AS id FROM org.case_links WHERE case_id = $1 AND kind = 'managed_under'`, [d.caseId]);
  await ok(d.host, () => postTerminate(req('POST', { reason: '雙方合意終止' }), ids({ id: link.id })));
};

beforeAll(async () => {
  handled = await t.d.build.managed_lease();
  const [lessor] = await inOrg<{ party_id: string }>(handled.host.orgId, `SELECT party_id FROM org.case_members WHERE case_id = $1 AND relation = 'lessor'`, [handled.caseId]);
  owner = { kind: 'org', orgId: t.db.kit.orgB, hasPracticeEntity: false, userId: newUlid(), partyId: lessor.party_id, role: 'admin', requestId: 't' };
  [{ unit }] = await inOrg<{ unit: string }>(handled.host.orgId, 'SELECT rental_unit_id AS unit FROM org.cases WHERE id = $1', [handled.caseId]);
  placed.practice = await place(handled.host, '業者的冷氣型號');
  placed.owner = await place(owner, '屋主的冷氣型號');
  const { fields } = (await ok(handled.host, () => getContract(req('GET'), ids({ id: handled.contractId })))).data;
  const { movables } = (await ok(handled.host, () => getEquipment(req('GET'), ids({ id: handled.contractId })))).data as { movables: AnnexMovable[] };
  await t.d.save(handled, { fields: { ...fields, equipmentAnnex: movables.map((m) => ({ ...annexRowOf(m), note: '' })) } });
  // 建好的草稿已經交付過。改了附件要今天之後才能再交付，測試把那一天清掉
  await t.db.kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [handled.host.orgId]);
    await db.exec('ALTER TABLE org.contracts DISABLE TRIGGER contracts_review_delivery_guard');
    await db.query('UPDATE org.contracts SET changed_after_delivery_on = NULL WHERE id = $1', [handled.contractId]);
    await db.exec('ALTER TABLE org.contracts ENABLE TRIGGER contracts_review_delivery_guard');
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
  await callAs(handled.host, () => deliverDraft(handled.contractId));
  await sign(handled);

  kept = await t.d.build.managed_lease();
  await sign(kept);
  const account = await newAccount(kept.host, '1111');
  keptReceipt = (await ok(kept.host, () => postReceipt(receipt(account, {}, true), ids({ id: kept.caseId })), 201)).data.confirmation.id;
  await terminate(handled);
  placed.later = await place(owner, '屋主後來買的冷氣');
}, 90_000);

describe('屋主處理接手的案件時，讀不到業者的其他資料', () => {
  it('同一份匯款證明用在業者的另一件案件：不說用過，也不帶那一筆的編號；自己再用一次照樣提醒', async () => {
    const mine = await newAccount(owner, '3333');
    const first = await ok(owner, () => postReceipt(receipt(mine, {}, true), ids({ id: handled.caseId })), 201);
    expect(first.data).toMatchObject({ evidenceReused: false, confirmation: { evidenceReuseOf: null } });
    const again = await ok(owner, () => postReceipt(receipt(mine, {}, true), ids({ id: handled.caseId })), 201);
    expect(again.data).toMatchObject({ evidenceReused: true, confirmation: { evidenceReuseOf: first.data.confirmation.id } });
    expect(JSON.stringify(await ok(owner, () => getLedger(req('GET'), ids({ id: handled.caseId }))))).not.toContain(keptReceipt);
  });

  it('退租點交：選得到屋主自己的動產，看不到業者的型號；業者提供的列沿用附件上的那一件', async () => {
    await ok(owner, () => postMoveOut(req('POST', { endReason: 'expiry' }), ids({ id: handled.caseId })));
    const view = (await ok(owner, () => postInspection(req('POST', { kind: 'move_out' }), ids({ id: handled.caseId })), 201)).data;
    expect(JSON.stringify(view)).not.toContain('業者的冷氣型號');
    expect((view.currentOptions as { provider: string; movableId: string }[]).map((o) => [o.provider, o.movableId])).toEqual([
      ['host', placed.practice],
      ['owner', placed.owner],
      ['owner', placed.later],
    ]);
    const rows = view.record.rows as { rowNo: number; provider: string; notInUnit: boolean }[];
    expect(rows.map((r) => [r.provider, r.notInUnit])).toEqual([['host', false], ['owner', false]]);
    const change = (rowNo: number, currentMovableId: string) =>
      as(owner, () => patchInspection(req('PATCH', { rows: [{ rowNo, condition: '正常', currentMovableId }] }), ids({ id: handled.caseId, inspectionId: view.record.id })));
    expect(await change(1, placed.later)).toMatchObject({ status: 200, body: { data: { record: { rows: [{}, { current: { model: '屋主後來買的冷氣' } }] } } } });
    expect((await change(0, placed.later)).status).toBeGreaterThanOrEqual(400);
  });

  it('案件詳情沒有業者另一件案件與委託案件的編號', async () => {
    const detail = await callAs(owner, () => loadCaseDetailNext(handled.caseId));
    expect(detail.kind).toBe('ok');
    const [link] = await inOrg<{ id: string }>(kept.host.orgId, `SELECT prerequisite_case_id AS id FROM org.case_links WHERE case_id = $1`, [kept.caseId]);
    for (const secret of [kept.caseId, kept.contractId, keptReceipt, link.id]) expect(JSON.stringify(detail)).not.toContain(secret);
  });
});

describe('屋主的帳戶：回 4xx 時不留下任何改變', () => {
  const at = () => ids({ id: handled.caseId });
  const accounts = async () => ({
    mine: await inOrg(owner.orgId, 'SELECT to_jsonb(a) AS row FROM org.payment_accounts a ORDER BY id'),
    copies: await inOrg(handled.host.orgId, 'SELECT id FROM org.payment_accounts ORDER BY id'),
    copiesByOwner: await t.db.kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [handled.host.orgId]);
      const { rows } = await db.query('SELECT to_jsonb(a) AS row FROM org.payment_accounts a ORDER BY id');
      await db.query(`SELECT set_config('app.org_id', '', false)`);
      return rows;
    }),
  });

  it.each<[string, number, (account: string) => Promise<Reply>]>([
    ['預設帳戶：另一個欄位的帳戶不存在', 400, (a) => as(owner, () => putDefaults(req('PUT', { rentAccountId: a, depositAccountId: newUlid() }), at()))],
    ['入帳：帳戶已停用', 422, async (a) => as(owner, () => postReceipt(receipt(a), at()))],
  ])('%s', async (_name, status, call) => {
    const account = await newAccount(owner, '4444');
    if (status === 422) await ok(owner, () => deactivate(req('POST'), ids({ id: account })));
    const before = await accounts();
    const reply = await call(account);
    expect(reply.status, JSON.stringify(reply.body)).toBe(status);
    expect(await accounts()).toEqual(before);
  });

  it('同一個帳戶之後設成預設：成功，帳戶才鎖定', async () => {
    const account = await newAccount(owner, '5555');
    await ok(owner, () => putDefaults(req('PUT', { rentAccountId: account }), at()));
    expect(await inOrg(owner.orgId, 'SELECT locked_at_handover AS locked FROM org.payment_accounts WHERE id = $1', [account])).toEqual([{ locked: true }]);
  });
});
