import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postConfirm } from '@/app/api/proxy-confirm/[code]/confirm/route';
import { POST as postAccept } from '@/app/api/mandate-requests/[id]/accept/route';
import { GET as getProxyOne } from '@/app/api/proxy-requests/[id]/route';
import { GET as getPractitioners } from '@/app/api/contracts/[id]/practitioners/route';
import { POST as postContract } from '@/app/api/contracts/route';
import { isReservedEmail } from '../auth/reserved-email';
import { runScanTimers } from '../jobs/scan-timers';
import { createTimerRegistry } from '../jobs/timers/registry';
import { proxyResubmitTimer } from '../jobs/timers/proxy-resubmit';
import { actAsAccount, json, jsonRequest, setupPracticeKit, verifiedPractice, type Account, type PracticeKit } from '../mandate-requests/test-kit';
import { advanceOwnership } from '../ownership/test-kit';
import { withTx } from '../pg/database';
import { newUlid } from '../pg/ulid';
import { PROXY_OWNER_ONLINE_SIGN_CODE } from '../send-preconditions/proxy-owner';
import { codeCtx, confirmBody, createProxy, idCtx, requestRow } from './test-kit';

// 代辦申請從建立走到業者接受並建好委託管理案件（MIL-258 資料段二，第 7 條）。全程是真實的 route 與排程，不植入任何節點：
//   業者建立（代填、代傳謄本）、屋主用連結確認、營運者核對通過（物件成立）、補送排程替屋主送出、業者接受、業者建委託管理案件。
// 最後一步驗證代辦帳號的線上簽署擋：這份合約的委託人 email 是保留網域，精靈列出固定的原因。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));
// 合約的 route 在載入時就會取檔案儲存（簽署模組），那時 pk 還沒建好，所以用 hoisted 的容器，沒有設定時退回原本的實作
const holder = vi.hoisted(() => ({ store: undefined as import('@/lib/file-store').FileStore | undefined }));
vi.mock('@/lib/file-store', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/file-store')>();
  return { ...original, getFileStore: (...args: Parameters<typeof original.getFileStore>) => holder.store ?? original.getFileStore(...args) };
});
let pk: PracticeKit;

beforeAll(async () => {
  pk = await setupPracticeKit();
  holder.store = pk.store;
}, 60_000);
afterAll(() => pk.close());

let practice: Account;
beforeEach(async () => {
  await pk.reset();
  practice = await verifiedPractice(pk, 'practice-a@example.com');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

/** 在業者的執業主體下備一位已驗證、任職中的租賃住宅管理人員（app_owner 直接寫）。 */
async function seedManager(account: Account): Promise<string> {
  const party = newUlid();
  const practitioner = newUlid();
  const employment = newUlid();
  const kind = 'rental_housing_manager';
  const key = `${kind}:112:內授營:200001`;
  await pk.kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'mgr-1@example.com', '林小姐')`, [party]);
    await db.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, $3, '112', '內授營', '200001', $4, '2024-03-01', '2036-03-01', 'verified')`,
      [practitioner, party, kind, key],
    );
    await db.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, $3, $4, (SELECT id FROM registry.practice_entities WHERE org_id = $5), 'verified', '2026-01-01')`,
      [employment, practitioner, key, kind, account.orgId],
    );
  });
  return employment;
}

describe('代辦申請：建立、確認、核對、補送、接受、建案件', () => {
  it('每一步都是真實的 route 與排程，最後業者有委託管理案件與草稿合約', async () => {
    // 1. 業者建立：代填物件資料、代傳謄本。屋主還沒有任何資料
    const p = await createProxy(practice);
    expect(await pk.registry('SELECT 1 FROM registry.proxy_owners')).toEqual([]);
    const viewOf = async () => {
      actAsAccount(practice, 'practice');
      return (await json(await getProxyOne(jsonRequest('/x', 'GET') as never, idCtx(p.id)))).data as { stage: string; status: string };
    };
    expect(await viewOf()).toMatchObject({ stage: 'awaiting_owner', status: 'pending_owner' });

    // 2. 屋主用確認連結確認一次：建代辦帳號、登錄物件、轉謄本
    const confirm = await postConfirm(
      new Request(`http://localhost/api/proxy-confirm/${p.code}/confirm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'proxy-flow-test' },
        body: JSON.stringify(confirmBody()),
      }) as never,
      codeCtx(p.code),
    );
    expect(confirm.status).toBe(200);
    const side = (await pk.registry<{ org_id: string; party_id: string }>('SELECT org_id, party_id FROM registry.proxy_owners WHERE request_id = $1', [p.id]))[0];
    expect(await viewOf()).toMatchObject({ stage: 'checking', status: 'pending_owner' });

    // 3. 物件還沒成立：排程不送。營運者核對通過之後，物件成立
    const registry = createTimerRegistry();
    registry.register(proxyResubmitTimer);
    expect(await runScanTimers(registry, { today: '2026-12-01', limit: 100 })).toMatchObject({ fired: 0, failed: 0 });
    expect((await requestRow(pk, p.id)).status).toBe('pending_owner');
    const propertyId = (await withTx({ kind: 'org', orgId: side.org_id, partyId: side.party_id }, (tx) => tx.query<{ id: string }>('SELECT id FROM org.properties'))).rows[0].id;
    await advanceOwnership(pk.kit, propertyId, 'verified', { orgId: side.org_id, partyId: side.party_id });

    // 4. 補送排程替屋主送出
    expect(await runScanTimers(registry, { today: '2026-12-01', limit: 100 })).toMatchObject({ fired: 1, failed: 0 });
    expect(await viewOf()).toMatchObject({ stage: 'submitted', status: 'pending_practice' });
    expect(pk.mailer.sent.some((m) => isReservedEmail(m.to))).toBe(false);

    // 5. 業者接受
    const manager = await seedManager(practice);
    actAsAccount(practice, 'practice');
    const accepted = await postAccept(jsonRequest('/x', 'POST', { manager_employment_id: manager }), idCtx(p.id));
    expect({ status: accepted.status, body: accepted.status === 200 ? null : await accepted.clone().json() }).toEqual({ status: 200, body: null });
    expect((await viewOf()).status).toBe('accepted');

    // 6. 業者建委託管理案件與草稿合約
    actAsAccount(practice, 'practice');
    const created = await postContract(jsonRequest('/api/contracts', 'POST', { case_kind: 'management', request_id: p.id }));
    expect({ status: created.status, body: created.status === 201 ? null : await created.clone().json() }).toEqual({ status: 201, body: null });
    const { id: contractId, case_id: caseId } = (await json(created)).data as { id: string; case_id: string };
    const row = await withTx({ kind: 'org', orgId: practice.orgId, partyId: practice.partyId }, (tx) =>
      tx.query<{ case_kind: string; contract_type: string; mandator_email: string }>(
        `SELECT c.case_kind, k.contract_type, k.fields ->> 'mandatorEmail' AS mandator_email FROM org.cases c JOIN org.contracts k ON k.case_id = c.id WHERE c.id = $1 AND k.id = $2`,
        [caseId, contractId],
      ),
    );
    expect(row.rows[0]).toMatchObject({ case_kind: 'management', contract_type: 'management' });
    // 委託人的 email 是代辦帳號的保留網域：這份合約不能線上簽署
    expect(isReservedEmail(row.rows[0].mandator_email)).toBe(true);
    actAsAccount(practice, 'practice');
    const preview = (await json(await getPractitioners(jsonRequest('/x', 'GET') as never, idCtx(contractId)))).data.evaluation as { ok: boolean; reasons: Array<{ code: string }> };
    expect(preview.ok).toBe(false);
    expect(preview.reasons.map((r) => r.code)).toContain(PROXY_OWNER_ONLINE_SIGN_CODE);

    // 稽核：補送的事件在代辦帳號的鏈，行為者是系統
    const events = await withTx({ kind: 'org', orgId: side.org_id }, (tx) =>
      tx.query<{ action: string; actor_type: string }>(`SELECT action, actor_type FROM audit.events WHERE action = 'request.proxy_submit'`),
    );
    expect(events.rows).toEqual([{ action: 'request.proxy_submit', actor_type: 'system' }]);
  });
});
