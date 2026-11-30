import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { POST as deskDecision } from '@/app/api/desk/ownership/[id]/decision/route';
import { POST as postConfirm } from '@/app/api/proxy-confirm/[code]/confirm/route';
import { GET as getOne } from '@/app/api/proxy-requests/[id]/route';
import { resolveRequestContext } from '@/lib/auth/login-flow';
import { parseObjectKey } from '@/lib/file-store';
import { recordConsent } from '@/lib/consent';
import { runScanTimers } from '@/lib/jobs/scan-timers';
import { createTimerRegistry } from '@/lib/jobs/timers/registry';
import { proxyResubmitTimer } from '@/lib/jobs/timers/proxy-resubmit';
import { actAsAccount, jsonRequest, json, ownerAccount, setupPracticeKit, verifiedPractice, type Account, type PracticeKit } from '@/lib/mandate-requests/test-kit';
import { row, roster } from '@/lib/ownership/outcome-cases';
import { advanceOwnership, createPropertyAt } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAsContext } from '@/lib/pg/route-test-kit';
import { auditActionsOf, codeCtx, confirmBody, createProxy, idCtx, requestRow, shape, type ProxyCreated } from './test-kit';
import { resubmitProxyRequestsAfterDecision } from './resubmit-after-decision';

// 核對通過後立刻補送代辦申請（MIL-261）。接縫是平台營運者的決定 route：
// 業者與屋主端走真實的 route，核對走 POST /api/desk/ownership/[id]/decision，全程不跑排程。連線是 PGlite 的 app_rw。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
let pk: PracticeKit;
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => pk.store,
}));

beforeAll(async () => {
  pk = await setupPracticeKit();
}, 60_000);
afterAll(() => pk.close());

let practice: Account;
let errorLog: MockInstance<typeof console.error>;
beforeEach(async () => {
  await pk.reset();
  practice = await verifiedPractice(pk, 'practice-a@example.com');
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
});

const registry = () => {
  const r = createTimerRegistry();
  r.register(proxyResubmitTimer);
  return r;
};
const scan = (today = '2026-12-01') => runScanTimers(registry(), { today, limit: 100 });

interface Side {
  org_id: string;
  party_id: string;
}
const sideOf = async (requestId: string): Promise<Side> =>
  (await pk.registry<Side>('SELECT org_id, party_id FROM registry.proxy_owners WHERE request_id = $1', [requestId]))[0];

/** 業者建立、屋主確認。物件還沒成立。 */
async function confirmed(name?: string): Promise<{ p: ProxyCreated; side: Side; propertyId: string }> {
  const p = await createProxy(practice, name ? { body: { owner_name: name } } : {});
  const res = await postConfirm(
    new Request(`http://localhost/api/proxy-confirm/${p.code}/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'resubmit-after-decision-test' },
      body: JSON.stringify(confirmBody()),
    }) as never,
    codeCtx(p.code),
  );
  expect(res.status).toBe(200);
  const side = await sideOf(p.id);
  const propertyId = (await withTx({ kind: 'org', orgId: side.org_id, partyId: side.party_id }, (tx) => tx.query<{ id: string }>('SELECT id FROM org.properties'))).rows[0].id;
  return { p, side, propertyId };
}

/** 物件送出謄本，等營運者核對。回審核台項目編號。 */
async function awaitingCheck(orgId: string, partyId: string, propertyId: string): Promise<string> {
  await advanceOwnership(pk.kit, propertyId, 'pending_verification', { orgId, partyId });
  const items = await pk.kit.asOwner(async (db) =>
    (await db.query<{ id: string; payload: Record<string, string> }>(`SELECT id, payload FROM registry.review_items WHERE type = 'leasing_authority' AND status = 'open'`)).rows,
  );
  return items.find((i) => i.payload.claimant_org_id === orgId)!.id;
}

async function actAsOperator() {
  const op = await pk.operatorAccount();
  actAsContext(await resolveRequestContext(op.token, new Date(Date.now() + 120_000), 'test'));
}

const PASS = { key_match: true, holder_match: true, reason: '謄本相符', roster: roster('sole', [row('王○明', '0001', null, true)]) };
const FAIL = { key_match: false, holder_match: true, reason: '建號不符', holder_masked: '王○明' };

/** 平台營運者判定，走真實的 route。 */
async function decide(itemId: string, body: Record<string, unknown> = PASS): Promise<Response> {
  await actAsOperator();
  return deskDecision(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }), idCtx(itemId));
}

const statusOf = async (id: string) => (await requestRow(pk, id)).status as string;
const stageOf = async (id: string) => {
  actAsAccount(practice, 'practice');
  return ((await json(await getOne(jsonRequest('/x', 'GET') as never, idCtx(id)))).data as { stage: string }).stage;
};
const proxySubmits = async (orgId: string) =>
  (await withTx({ kind: 'org', orgId }, (tx) => tx.query(`SELECT 1 FROM audit.events WHERE action = 'request.proxy_submit'`))).rows.length;
const timerFires = async () => pk.registry<{ subject_id: string }>('SELECT subject_id FROM control.timer_fires');

describe('核對通過後立刻補送', () => {
  it('不跑排程：業者看到已送出，收到通知，謄本原檔刪除，稽核事件的行為者是系統', async () => {
    const c = await confirmed();
    const draftKey = ((await requestRow(pk, c.p.id)).draft_transcript as { object_key: string }).object_key;
    const itemId = await awaitingCheck(c.side.org_id, c.side.party_id, c.propertyId);
    expect(await stageOf(c.p.id)).toBe('checking');

    const res = await decide(itemId);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ data: { outcome: 'verified' } });

    expect(await statusOf(c.p.id)).toBe('pending_practice');
    expect(await stageOf(c.p.id)).toBe('submitted');
    expect(await pk.store.read(parseObjectKey(draftKey))).toBeNull();
    const notices = await withTx({ kind: 'org', orgId: practice.orgId }, (tx) => tx.query<{ link_path: string }>(`SELECT link_path FROM org.notifications WHERE kind = 'request.submitted'`));
    expect(notices.rows).toEqual([{ link_path: `/requests/${c.p.id}` }]);
    const events = await withTx({ kind: 'org', orgId: c.side.org_id }, (tx) =>
      tx.query<{ actor_type: string; object_id: string }>(`SELECT actor_type, object_id FROM audit.events WHERE action = 'request.proxy_submit'`),
    );
    expect(events.rows).toEqual([{ actor_type: 'system', object_id: c.p.id }]);
    // 立刻補送不寫排程的冪等紀錄
    expect(await timerFires()).toEqual([]);
  });

  it('立刻補送之後再跑排程：申請只送出一次，沒有第二筆事件', async () => {
    const c = await confirmed();
    const itemId = await awaitingCheck(c.side.org_id, c.side.party_id, c.propertyId);
    expect((await decide(itemId)).status).toBe(200);
    expect(await scan('2026-12-01')).toMatchObject({ fired: 0, failed: 0 });
    expect(await scan('2026-12-02')).toMatchObject({ fired: 0, failed: 0 });
    expect(await proxySubmits(c.side.org_id)).toBe(1);
    expect((await auditActionsOf(c.side.org_id)).filter((a) => a === 'request.submit')).toHaveLength(1);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('立刻補送與排程同時執行：申請只送出一次，輸的一方什麼都不寫', async () => {
    const c = await confirmed();
    // 用測試工具直接核對，不經 route，所以此時申請還在待屋主確認
    await advanceOwnership(pk.kit, c.propertyId, 'verified', { orgId: c.side.org_id, partyId: c.side.party_id });
    expect(await statusOf(c.p.id)).toBe('pending_owner');
    await Promise.all([resubmitProxyRequestsAfterDecision(c.side.org_id), scan('2026-12-01'), resubmitProxyRequestsAfterDecision(c.side.org_id)]);
    expect(await statusOf(c.p.id)).toBe('pending_practice');
    expect(await proxySubmits(c.side.org_id)).toBe(1);
    expect((await auditActionsOf(c.side.org_id)).filter((a) => a === 'request.submit')).toHaveLength(1);
    const notices = await withTx({ kind: 'org', orgId: practice.orgId }, (tx) => tx.query(`SELECT 1 FROM org.notifications WHERE kind = 'request.submitted'`));
    expect(notices.rows).toHaveLength(1);
  });

  it('核對未通過：不補送，申請維持待屋主確認', async () => {
    const c = await confirmed();
    const itemId = await awaitingCheck(c.side.org_id, c.side.party_id, c.propertyId);
    const res = await decide(itemId, FAIL);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ data: { outcome: 'failed' } });
    expect(await statusOf(c.p.id)).toBe('pending_owner');
    expect(await proxySubmits(c.side.org_id)).toBe(0);
    expect(await auditActionsOf(c.side.org_id)).not.toContain('request.submit');
  });
});

describe('補送不影響核對的結果與回應', () => {
  it('屋主組織不是代辦帳號：沒有補送事件，回應與代辦帳號的核對逐位元相同', async () => {
    const owner = await ownerAccount(pk, 'wang@example.com');
    const ownProperty = await createPropertyAt(pk.kit, 'unsubmitted', { orgId: owner.orgId, partyId: owner.partyId });
    const ownItem = await awaitingCheck(owner.orgId, owner.partyId, ownProperty);
    const c = await confirmed();
    const proxyItem = await awaitingCheck(c.side.org_id, c.side.party_id, c.propertyId);

    const plain = await shape(await decide(ownItem));
    const proxied = await shape(await decide(proxyItem));
    expect(plain).toEqual(proxied);
    expect(plain.status).toBe(200);
    expect(await proxySubmits(owner.orgId)).toBe(0);
    expect(await proxySubmits(c.side.org_id)).toBe(1);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('補送丟例外：核對仍成功，回應與補送成功時逐位元相同，申請留在待屋主確認，只記 log，隔天的排程再試', async () => {
    const good = await confirmed('乙屋主');
    const bad = await confirmed('甲屋主');
    const goodItem = await awaitingCheck(good.side.org_id, good.side.party_id, good.propertyId);
    const badItem = await awaitingCheck(bad.side.org_id, bad.side.party_id, bad.propertyId);
    // 資料不一致：新增一筆更新的反對紀錄，補送會因為沒有同意紀錄而丟例外
    await withTx({ kind: 'org', orgId: bad.side.org_id, partyId: bad.side.party_id }, (tx) =>
      recordConsent(tx, {
        notice: 'request_principal_sharing',
        subject: { partyId: bad.side.party_id },
        decision: 'object',
        source: 'email_link',
        relatedTo: { type: 'mandate_request', id: bad.p.id },
      }),
    );

    const ok = await shape(await decide(goodItem));
    const failed = await shape(await decide(badItem));
    expect(failed).toEqual(ok);
    expect(failed.status).toBe(200);

    // 核對成立了，申請沒有送出，沒有留下半套的寫入
    const nodes = await withTx({ kind: 'org', orgId: bad.side.org_id, partyId: bad.side.party_id }, (tx) => tx.query<{ status: string }>(`SELECT status FROM org.ownership_nodes`));
    expect(nodes.rows.map((n) => n.status)).toEqual(['verified']);
    expect(await statusOf(bad.p.id)).toBe('pending_owner');
    expect(await statusOf(good.p.id)).toBe('pending_practice');
    expect(await proxySubmits(bad.side.org_id)).toBe(0);
    // log 只有申請 ID 與錯誤文字
    const logged = errorLog.mock.calls.map((args) => String(args[0])).join('\n');
    expect(logged).toContain(bad.p.id);
    expect(logged).not.toContain('甲屋主');
    // 隔天的排程再試（原因還在，所以仍然失敗，但不影響別的申請）
    expect(await scan('2026-12-02')).toMatchObject({ fired: 0, failed: 1 });
  });

  it('刪謄本原檔失敗：只記 log，核對與補送的結果不變', async () => {
    const c = await confirmed();
    const itemId = await awaitingCheck(c.side.org_id, c.side.party_id, c.propertyId);
    const del = vi.spyOn(pk.store, 'delete').mockRejectedValue(new Error('檔案服務暫時不可用'));
    const res = await decide(itemId);
    del.mockRestore();
    expect(res.status).toBe(200);
    expect(await statusOf(c.p.id)).toBe('pending_practice');
    expect(errorLog.mock.calls.map((args) => String(args[0])).join('\n')).toContain('代傳謄本檔刪除失敗');
  });
});
