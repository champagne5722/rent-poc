import { POST as postConfirm } from '@/app/api/proxy-confirm/[code]/confirm/route';
import { POST as postAccept } from '@/app/api/mandate-requests/[id]/accept/route';
import { POST as postContract } from '@/app/api/contracts/route';
import { runScanTimers } from '../jobs/scan-timers';
import { createTimerRegistry } from '../jobs/timers/registry';
import { proxyResubmitTimer } from '../jobs/timers/proxy-resubmit';
import { actAsAccount, json, jsonRequest, type Account, type PracticeKit } from '../mandate-requests/test-kit';
import { advanceOwnership } from '../ownership/test-kit';
import { roster, row } from '../ownership/outcome-cases';
import { withTx } from '../pg/database';
import { newUlid } from '../pg/ulid';
import { codeCtx, confirmBody, createProxy, idCtx, type ProxyCreated } from './test-kit';

// 測試用：代辦申請走到「業者已建好委託管理案件與草稿合約」的共用步驟（MIL-265）。
// 呼叫的測試檔必須自己 vi.mock '@/lib/current-request-context'（stubRequestContext）與 '@/lib/file-store'。
// 全程是真實的 route 與排程，不植入任何節點。

/** 在業者的執業主體下備一位已驗證、任職中的租賃住宅管理人員（app_owner 直接寫）。 */
export async function seedManager(pk: PracticeKit, account: Account): Promise<string> {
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

/** 屋主打開確認連結，確認一次。body 預設是四個現行版本加上屋主填的三項。 */
export function confirmRequest(code: string, body: Record<string, unknown> = confirmBody()): Promise<Response> {
  return postConfirm(
    new Request(`http://localhost/api/proxy-confirm/${code}/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'proxy-management-kit' },
      body: JSON.stringify(body),
    }) as never,
    codeCtx(code),
  );
}

/** 營運者核對通過、補送排程送出、業者接受。回代辦帳號的組織與 party。 */
export async function proxyToAccepted(pk: PracticeKit, practice: Account, p: ProxyCreated): Promise<{ orgId: string; partyId: string }> {
  const side = (await pk.registry<{ org_id: string; party_id: string }>('SELECT org_id, party_id FROM registry.proxy_owners WHERE request_id = $1', [p.id]))[0];
  const propertyId = (await withTx({ kind: 'org', orgId: side.org_id, partyId: side.party_id }, (tx) => tx.query<{ id: string }>('SELECT id FROM org.properties'))).rows[0].id;
  // 營運者核對時登錄所有權部：委託人的權利範圍由它帶入合約
  await advanceOwnership(pk.kit, propertyId, 'verified', { orgId: side.org_id, partyId: side.party_id, roster: roster('sole', [row('王○明', '0001', null, true)]) });
  const registry = createTimerRegistry();
  registry.register(proxyResubmitTimer);
  await runScanTimers(registry, { today: '2026-12-01', limit: 100 });
  // 登記證字號：委託管理合約的第十五條印它
  await pk.registry(
    `UPDATE registry.practice_licenses SET permit_no = '測試字第123456號' WHERE kind = 'management' AND entity_id = (SELECT id FROM registry.practice_entities WHERE org_id = $1)`,
    [practice.orgId],
  );
  const manager = await seedManager(pk, practice);
  actAsAccount(practice, 'practice');
  const accepted = await postAccept(jsonRequest('/x', 'POST', { manager_employment_id: manager }), idCtx(p.id));
  if (accepted.status !== 200) throw new Error(`業者接受失敗：${accepted.status} ${await accepted.text()}`);
  return { orgId: side.org_id, partyId: side.party_id };
}

/** 業者從已接受的申請建委託管理案件與草稿合約。 */
export async function createManagementDraft(practice: Account, requestId: string): Promise<{ contractId: string; caseId: string }> {
  actAsAccount(practice, 'practice');
  const created = await postContract(jsonRequest('/api/contracts', 'POST', { case_kind: 'management', request_id: requestId }));
  if (created.status !== 201) throw new Error(`建委託管理案件失敗：${created.status} ${await created.text()}`);
  const { id, case_id } = (await json(created)).data as { id: string; case_id: string };
  return { contractId: id, caseId: case_id };
}

/** 整段流程：建立、屋主確認、核對、補送、接受、建案件。 */
export async function proxyManagementDraft(
  pk: PracticeKit,
  practice: Account,
  options: { confirmBody?: Record<string, unknown> } = {},
): Promise<{ p: ProxyCreated; side: { orgId: string; partyId: string }; contractId: string; caseId: string }> {
  const p = await createProxy(practice);
  const confirm = await confirmRequest(p.code, options.confirmBody);
  if (confirm.status !== 200) throw new Error(`屋主確認失敗：${confirm.status} ${await confirm.text()}`);
  const side = await proxyToAccepted(pk, practice, p);
  const { contractId, caseId } = await createManagementDraft(practice, p.id);
  return { p, side, contractId, caseId };
}
