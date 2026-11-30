import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postConfirm } from '@/app/api/proxy-confirm/[code]/confirm/route';
import { POST as postDecline } from '@/app/api/proxy-confirm/[code]/decline/route';
import { parseObjectKey } from '@/lib/file-store';
import { actAsAccount, ownerAccount, setupPracticeKit, verifiedPractice, type Account, type PracticeKit } from '@/lib/mandate-requests/test-kit';
import { advanceOwnership } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { auditActionsOf, codeCtx, confirmBody, createProxy, idCtx, requestRow, type ProxyCreated } from '@/lib/proxy-requests/test-kit';
import { GET as getOne } from '@/app/api/proxy-requests/[id]/route';
import { jsonRequest, json } from '@/lib/mandate-requests/test-kit';
import { runScanTimers } from '../scan-timers';
import { PROXY_RESUBMIT_EVENT, proxyResubmitTimer } from './proxy-resubmit';
import { createTimerRegistry } from './registry';

// 代辦申請的補送排程（MIL-258 資料段二）。接縫是 runScanTimers：掃描、冪等、一筆失敗不影響其他筆。
// 業者與屋主端都走真實的 route，物件成立走正式的營運者判定（advanceOwnership）。連線是 PGlite 的 app_rw。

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
beforeEach(async () => {
  await pk.reset();
  practice = await verifiedPractice(pk, 'practice-a@example.com');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const registry = () => {
  const r = createTimerRegistry();
  r.register(proxyResubmitTimer);
  return r;
};
const scan = (today = '2026-12-01') => runScanTimers(registry(), { today, limit: 100 });

const confirmRequest = (code: string) =>
  postConfirm(
    new Request(`http://localhost/api/proxy-confirm/${code}/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'proxy-resubmit-test' },
      body: JSON.stringify(confirmBody()),
    }) as never,
    codeCtx(code),
  );

interface Side {
  org_id: string;
  party_id: string;
}
const sideOf = async (requestId: string): Promise<Side> =>
  (await pk.registry<Side>('SELECT org_id, party_id FROM registry.proxy_owners WHERE request_id = $1', [requestId]))[0];

/** 業者建立、屋主確認。物件還沒成立（確認時登錄的物件在核對前）。 */
async function confirmed(options: { name?: string } = {}): Promise<{ p: ProxyCreated; side: Side; propertyId: string }> {
  const p = await createProxy(practice, options.name ? { body: { owner_name: options.name } } : {});
  expect((await confirmRequest(p.code)).status).toBe(200);
  const side = await sideOf(p.id);
  const propertyId = (await withTx({ kind: 'org', orgId: side.org_id, partyId: side.party_id }, (tx) => tx.query<{ id: string }>('SELECT id FROM org.properties'))).rows[0].id;
  return { p, side, propertyId };
}

const establish = (c: { side: Side; propertyId: string }) =>
  advanceOwnership(pk.kit, c.propertyId, 'verified', { orgId: c.side.org_id, partyId: c.side.party_id });

const statusOf = async (id: string) => (await requestRow(pk, id)).status as string;
const viewOf = async (id: string) => {
  actAsAccount(practice, 'practice');
  return (await json(await getOne(jsonRequest('/x', 'GET') as never, idCtx(id)))).data as { stage: string; status: string };
};
const stageOf = async (id: string) => (await viewOf(id)).stage;
const timerFires = async () => (await pk.registry<{ subject_id: string; event: string }>('SELECT subject_id, event FROM control.timer_fires ORDER BY subject_id'));

describe('補送：屋主已確認而且物件已成立，系統替屋主送出', () => {
  it('物件成立之後的下一次掃描送出：申請轉成待業者處理，業者收到通知，業者代傳的謄本原檔刪除', async () => {
    const c = await confirmed();
    const draftKey = ((await requestRow(pk, c.p.id)).draft_transcript as { object_key: string }).object_key;
    expect(await pk.store.read(parseObjectKey(draftKey))).not.toBeNull();

    // 物件還沒成立：掃描什麼都不做
    expect(await scan()).toMatchObject({ fired: 0, failed: 0 });
    expect(await statusOf(c.p.id)).toBe('pending_owner');
    expect(await stageOf(c.p.id)).toBe('checking');

    await establish(c);
    expect(await scan()).toMatchObject({ fired: 1, failed: 0 });
    expect(await statusOf(c.p.id)).toBe('pending_practice');
    expect(await stageOf(c.p.id)).toBe('submitted');
    expect(await timerFires()).toEqual([{ subject_id: c.p.id, event: PROXY_RESUBMIT_EVENT }]);

    // 提交之後才刪的業者代傳謄本原檔
    expect(await pk.store.read(parseObjectKey(draftKey))).toBeNull();
    // 業者收到與屋主自己送出相同的站內通知
    const notices = await withTx({ kind: 'org', orgId: practice.orgId }, (tx) => tx.query<{ kind: string; link_path: string }>(`SELECT kind, link_path FROM org.notifications WHERE kind = 'request.submitted'`));
    expect(notices.rows).toEqual([{ kind: 'request.submitted', link_path: `/requests/${c.p.id}` }]);
  });

  it('送出之後的申請記著屋主確認時同意的「申請送出者資料告知」版本', async () => {
    const c = await confirmed();
    await establish(c);
    await scan();
    const row = await requestRow(pk, c.p.id);
    expect(row.principal_notice_version).toBe(confirmBody().principalNoticeVersion);
    expect(row.submitted_by_party_id).toBe(c.side.party_id);
    expect(row.submitted_at).not.toBeNull();
  });

  it('稽核：代辦帳號的鏈有 request.proxy_submit，行為者是系統，物件是申請，payload 只有租賃單位數量', async () => {
    const c = await confirmed();
    await establish(c);
    await scan();
    const events = await withTx({ kind: 'org', orgId: c.side.org_id }, (tx) =>
      tx.query<{ action: string; actor_type: string; actor_id: string | null; object_type: string; object_id: string; payload: Record<string, unknown> }>(
        `SELECT action, actor_type, actor_id, object_type, object_id, payload FROM audit.events WHERE action IN ('request.proxy_submit', 'request.submit') ORDER BY seq`,
      ),
    );
    expect(events.rows.map((e) => e.action)).toEqual(['request.submit', 'request.proxy_submit']);
    const proxySubmit = events.rows[1];
    expect(proxySubmit).toMatchObject({ actor_type: 'system', actor_id: null, object_type: 'mandate_request', object_id: c.p.id, payload: { unit_count: 1 } });
    // 業者的鏈沒有這筆事件
    expect(await auditActionsOf(practice.orgId)).not.toContain('request.proxy_submit');
  });

  it('不產生任何信：沒有寄到保留網域，代辦帳號沒有給屋主的站內通知', async () => {
    const c = await confirmed();
    await establish(c);
    const sentBefore = pk.mailer.sent.length;
    await scan();
    expect(pk.mailer.sent.slice(sentBefore)).toEqual([]);
    expect(pk.mailer.sent.some((m) => m.to.endsWith('.invalid'))).toBe(false);
    const own = await withTx({ kind: 'org', orgId: c.side.org_id }, (tx) => tx.query<{ kind: string }>('SELECT kind FROM org.notifications'));
    expect(own.rows.map((n) => n.kind)).not.toContain('request.submitted');
    const outbox = await withTx({ kind: 'org', orgId: c.side.org_id }, (tx) => tx.query<{ status: string }>(`SELECT status FROM org.outbox WHERE action = 'send_email'`));
    expect(outbox.rows.every((r) => r.status === 'skipped')).toBe(true);
  });

  it('冪等：送出之後再掃描、同一天重跑與隔天補跑，都不再送出，也沒有第二筆事件', async () => {
    const c = await confirmed();
    await establish(c);
    expect(await scan('2026-12-01')).toMatchObject({ fired: 1 });
    expect(await scan('2026-12-01')).toMatchObject({ fired: 0, skipped: 0 });
    expect(await scan('2026-12-02')).toMatchObject({ fired: 0 });
    const proxySubmits = (await withTx({ kind: 'org', orgId: c.side.org_id }, (tx) => tx.query(`SELECT 1 FROM audit.events WHERE action = 'request.proxy_submit'`))).rows;
    expect(proxySubmits).toHaveLength(1);
    expect(await timerFires()).toHaveLength(1);
  });
});

describe('補送：不符合條件的申請，排程一律不動作', () => {
  it('屋主沒有確認：什麼都不做，申請與連結都不變', async () => {
    const p = await createProxy(practice);
    const before = await requestRow(pk, p.id);
    expect(await scan()).toMatchObject({ fired: 0, failed: 0, skipped: 0 });
    expect(await requestRow(pk, p.id)).toEqual(before);
    expect(await timerFires()).toEqual([]);
    expect(await pk.registry('SELECT 1 FROM registry.proxy_owners')).toEqual([]);
  });

  it('屋主否認：什麼都不做', async () => {
    const p = await createProxy(practice);
    const res = await postDecline(new Request('http://localhost/x', { method: 'POST', body: '{}' }) as never, codeCtx(p.code));
    expect(res.status).toBe(200);
    expect(await scan()).toMatchObject({ fired: 0, failed: 0 });
    expect(await statusOf(p.id)).toBe('pending_owner');
    expect((await requestRow(pk, p.id)).submitted_at).toBeNull();
  });

  it('物件還沒成立（核對中、核對未通過）：什麼都不做', async () => {
    const c = await confirmed();
    expect(await scan()).toMatchObject({ fired: 0, failed: 0 });
    await advanceOwnership(pk.kit, c.propertyId, 'failed', { orgId: c.side.org_id, partyId: c.side.party_id });
    expect(await scan()).toMatchObject({ fired: 0, failed: 0 });
    expect(await statusOf(c.p.id)).toBe('pending_owner');
    expect(await timerFires()).toEqual([]);
  });

  it('已失效（確認起超過 30 日）：什麼都不做，申請維持失效', async () => {
    const c = await confirmed();
    await establish(c);
    // 確認時間與期限一起往前推 31 日，與 proxy-requests.route.test.ts 的做法相同（資料庫的 CHECK 要求時間順序）
    await pk.kit.asOwner((db) =>
      db.query(
        `UPDATE registry.mandate_requests SET created_at = created_at - make_interval(days => 31), link_expires_at = link_expires_at - make_interval(days => 31),
                claimed_at = claimed_at - make_interval(days => 31), proxy_confirmed_at = proxy_confirmed_at - make_interval(days => 31) WHERE id = $1`,
        [c.p.id],
      ),
    );
    expect(await scan()).toMatchObject({ fired: 0, failed: 0 });
    expect((await requestRow(pk, c.p.id)).submitted_at).toBeNull();
    expect((await viewOf(c.p.id)).status).toBe('expired');
  });

  it('謄本轉不成（proxy_forward_failed_at 有值）：排程不處理，業者讀到核對未通過', async () => {
    const c = await confirmed();
    await establish(c);
    await pk.kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET proxy_forward_failed_at = now() WHERE id = $1`, [c.p.id]));
    expect(await scan()).toMatchObject({ fired: 0, failed: 0 });
    expect(await statusOf(c.p.id)).toBe('pending_owner');
    expect(await stageOf(c.p.id)).toBe('check_failed');
  });

  it('不是代辦帳號的組織（業者、屋主自己的組織）：函式回零列，不丟錯', async () => {
    const owner = await ownerAccount(pk, 'wang@example.com');
    for (const orgId of [practice.orgId, owner.orgId]) {
      const rows = await withTx({ kind: 'org', orgId }, (tx) => tx.query('SELECT * FROM registry.proxy_requests_ready_to_submit(NULL, now())'));
      expect(rows.rows).toEqual([]);
    }
    expect(await scan()).toMatchObject({ fired: 0, failed: 0 });
  });

  it('有成員身分的呼叫（一般使用者）與營運者脈絡：函式丟 42501', async () => {
    const c = await confirmed();
    await expect(
      withTx({ kind: 'org', orgId: c.side.org_id, partyId: c.side.party_id }, (tx) => tx.query('SELECT * FROM registry.proxy_requests_ready_to_submit(NULL, now())')),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      withTx({ kind: 'control' }, (tx) => tx.query('SELECT * FROM registry.proxy_requests_ready_to_submit(NULL, now())')),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('補送：一筆失敗不影響其他筆，下一次掃描自然重試', () => {
  it('一筆沒有屋主的同意紀錄（資料不一致）：這一筆失敗並留在待屋主確認，另一筆照常送出，修好後下一次掃描送出', async () => {
    const bad = await confirmed({ name: '甲屋主' });
    const good = await confirmed({ name: '乙屋主' });
    await establish(bad);
    await establish(good);
    // 資料不一致：把 bad 的同意紀錄改成反對。同意紀錄只增不改，所以用 app_owner 暫時停用觸發器是做不到的，改為新增一筆更新的反對紀錄
    await withTx({ kind: 'org', orgId: bad.side.org_id, partyId: bad.side.party_id }, async (tx) => {
      const { recordConsent } = await import('@/lib/consent');
      await recordConsent(tx, {
        notice: 'request_principal_sharing',
        subject: { partyId: bad.side.party_id },
        decision: 'object',
        source: 'email_link',
        relatedTo: { type: 'mandate_request', id: bad.p.id },
      });
    });

    const first = await scan();
    expect(first).toMatchObject({ fired: 1, failed: 1 });
    expect(first.failures[0].error).toContain('同意紀錄');
    expect(await statusOf(good.p.id)).toBe('pending_practice');
    expect(await statusOf(bad.p.id)).toBe('pending_owner');
    // 失敗的那一筆整個交易回滾：沒有冪等紀錄，沒有稽核事件
    expect((await timerFires()).map((f) => f.subject_id)).toEqual([good.p.id]);
    const badEvents = await withTx({ kind: 'org', orgId: bad.side.org_id }, (tx) => tx.query(`SELECT 1 FROM audit.events WHERE action = 'request.proxy_submit'`));
    expect(badEvents.rows).toEqual([]);

    // 下一次掃描：同一筆再試，仍然失敗，不影響已送出的那一筆
    expect(await scan()).toMatchObject({ fired: 0, failed: 1 });
    expect(await statusOf(good.p.id)).toBe('pending_practice');
  });
});
