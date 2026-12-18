import { ATTACH_CONTRACT_SQL } from './link-sql';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { completeRequestForCase, markRequestContractSent, readRequestPrincipal } from '../mandate-requests/link-repository';
import { withTx } from '../pg/database';
import { setupRouteDb, TEST_PARTY_ID, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import {
  CaseCreationBlocked,
  createCaseFromProperty,
  getCaseSourceRequestId,
  SOURCE_REQUEST_INVALID_CODE,
  SOURCE_REQUEST_INVALID_MESSAGE,
  type EntryProperty,
  listAvailableCaseKinds,
} from './index';
import { activateCase, grantPropertyToPractice, seedMandateCase, seedPracticeOrg } from './entry-test-kit';

// MIL-239：申請與案件的連結，從 TypeScript 的 repository 這一層驗證（PGlite，app_rw，RLS 與觸發器生效）。
// 甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主。申請用 grantPropertyToPractice 備（已接受，業者組織有來源列）。
// 資料庫函式與守門觸發器的逐項測試在 src/lib/pg/request-case-link.test.ts。
//
// 涵蓋：
//   1. createCaseFromProperty 帶 sourceRequestId：來源記在案件。包租案件的出租人是屋主，轉租案件的 owner 成員取自包租案件（MIL-211）。
//   2. 業者沒帶來源申請時，從有效的申請裡選種類對應的那一份。種類不對應時被擋，什麼都沒寫。
//   3. 讀委託人、標記已送出、完成：業者的鏈寫稽核事件。完成之後業者仍讀得到物件，案件結束後讀不到。
//   4. 屋主的讀取回應不因為業者建了案件而洩漏業者其他案件。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const OWNER_PARTY = newUlid();

beforeEach(async () => {
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner((db) =>
    db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-wang@example.com', '王大明') ON CONFLICT DO NOTHING`, [OWNER_PARTY]),
  );
});

const asPractice = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
const asOwner = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER_PARTY }, fn);
const NOW = () => new Date();

async function grant(kind: 'management' | 'master_lease', options: { submittedBy?: string } = {}) {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind, submittedByPartyId: options.submittedBy ?? OWNER_PARTY });
  const property = await asPractice(async (tx): Promise<EntryProperty> => (await tx.query<EntryProperty>('SELECT id, name, address, rental_unit_id FROM org.properties WHERE id = $1', [granted.propertyId])).rows[0]);
  return { ...granted, property };
}

const createCase = (property: EntryProperty, caseKind: 'lease' | 'master_lease' | 'sublease', extra: { sourceRequestId?: string | null } = {}) =>
  asPractice((tx) => createCaseFromProperty(tx, { orgId: kit.orgA, hostRole: 'practice', lessorPartyId: TEST_PARTY_ID, property, caseKind, ...extra }, NOW()));

const caseCounts = () =>
  kit.asOwner(async (db) => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM registry.request_cases')).rows[0].n);
const allCaseIds = () => kit.asOwner(async (db) => {
  await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
  try {
    return (await db.query<{ id: string }>('SELECT id FROM org.cases ORDER BY id')).rows.map((r) => r.id);
  } finally {
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  }
});

/** 直接改案件的狀態、掛一份合約（走 app_owner，觸發器照常生效）。 */
async function setCase(caseId: string, state: string, contractStatus?: string): Promise<void> {
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      if (contractStatus) {
        const contractId = newUlid();
        await db.query(`INSERT INTO org.contracts (id, org_id, property_id, contract_type, status, fields, signature_fields) VALUES ($1, $2, NULL, 'management', $3, '{}'::jsonb, '[]'::jsonb)`, [contractId, kit.orgA, contractStatus]);
        await db.query(ATTACH_CONTRACT_SQL, [caseId, contractId]);
      }
      await db.query('UPDATE org.cases SET state = $2 WHERE id = $1', [caseId, state]);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
}

const requestStatus = (requestId: string) =>
  kit.asOwner(async (db) => (await db.query<{ status: string; contract_sent_at: Date | null }>('SELECT status, contract_sent_at FROM registry.mandate_requests WHERE id = $1', [requestId])).rows[0]);
const practicePropertyIds = () => asPractice(async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.properties')).rows.map((r) => r.id));
const auditActions = () => asPractice(async (tx) => (await tx.query<{ action: string; payload: Record<string, unknown> }>(`SELECT action, payload FROM audit.events WHERE action LIKE 'request.%' ORDER BY seq`)).rows);

describe('createCaseFromProperty：帶來源申請與屋主', () => {
  it('明確帶 sourceRequestId：來源記在案件，案件建立後鏡像也有', async () => {
    const g = await grant('master_lease');
    const caseId = await createCase(g.property, 'master_lease', { sourceRequestId: g.requestId });
    expect(await asPractice((tx) => getCaseSourceRequestId(tx, caseId))).toBe(g.requestId);
    expect(await caseCounts()).toBe(1);
  });

  it('沒帶 sourceRequestId，業者靠申請持有物件：從有效的申請選種類對應的那一份（包租案件除外，必須明確指定）', async () => {
    const g = await grant('master_lease');
    // 包租案件一定要明確指定來源申請（MIL-211）
    await expect(createCase(g.property, 'master_lease')).rejects.toMatchObject({ reasons: [{ code: SOURCE_REQUEST_INVALID_CODE }] });
    expect(await caseCounts()).toBe(0);
    const masterId = await createCase(g.property, 'master_lease', { sourceRequestId: g.requestId });
    await activateCase(kit, kit.orgA, masterId);
    const subleaseId = await createCase(g.property, 'sublease');
    expect(await asPractice((tx) => getCaseSourceRequestId(tx, subleaseId))).toBe(g.requestId);
    const mgmt = await grant('management');
    await seedMandateCase(kit, { orgId: kit.orgA, propertyId: mgmt.propertyId });
    const leaseId = await createCase(mgmt.property, 'lease');
    expect(await asPractice((tx) => getCaseSourceRequestId(tx, leaseId))).toBe(mgmt.requestId);
  });

  it('業者自己的節點已核對（沒有靠申請）：代管租賃案件不連申請；包租案件沒有申請被擋（MIL-211）', async () => {
    const { createPropertyAt } = await import('../ownership/test-kit');
    const propertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgA });
    const property = await asPractice(async (tx): Promise<EntryProperty> => (await tx.query<EntryProperty>('SELECT id, name, address, rental_unit_id FROM org.properties WHERE id = $1', [propertyId])).rows[0]);
    await expect(createCase(property, 'master_lease')).rejects.toMatchObject({ reasons: [{ code: SOURCE_REQUEST_INVALID_CODE }] });
    await seedMandateCase(kit, { orgId: kit.orgA, propertyId });
    const caseId = await createCase(property, 'lease');
    expect(await asPractice((tx) => getCaseSourceRequestId(tx, caseId))).toBeNull();
  });

  it('包租案件的出租人是申請的委託人（屋主），轉租案件的 owner 成員取自包租案件；呼叫端不能指定屋主', async () => {
    const g = await grant('master_lease');
    const master = await createCase(g.property, 'master_lease', { sourceRequestId: g.requestId });
    const masterMembers = await asPractice(async (tx) => (await tx.query<{ party_id: string; relation: string }>('SELECT party_id, relation FROM org.case_members WHERE case_id = $1', [master])).rows);
    // 建案的業者人員（TEST_PARTY_ID）不是成員，出租人是屋主
    expect(masterMembers).toEqual([{ party_id: OWNER_PARTY, relation: 'lessor' }]);
    const created = await asPractice(async (tx) => (await tx.query<{ actor_party_id: string }>(`SELECT actor_party_id FROM org.case_events WHERE case_id = $1 AND type = 'created'`, [master])).rows);
    expect(created).toEqual([{ actor_party_id: TEST_PARTY_ID }]);

    // 包租合約還沒簽完時，轉租案件被擋
    await expect(createCase(g.property, 'sublease')).rejects.toBeInstanceOf(CaseCreationBlocked);
    await activateCase(kit, kit.orgA, master);
    const sublease = await createCase(g.property, 'sublease');

    // 業者另外建的案件（別的物件、別的申請），屋主不是成員
    const other = await grant('master_lease', { submittedBy: TEST_PARTY_ID });
    const otherCase = await createCase(other.property, 'master_lease', { sourceRequestId: other.requestId });
    expect(await allCaseIds()).toEqual([master, sublease, otherCase].sort());

    const members = await asPractice(async (tx) => (await tx.query<{ party_id: string; relation: string }>('SELECT party_id, relation FROM org.case_members WHERE case_id = $1 ORDER BY relation', [sublease])).rows);
    expect(members).toEqual([
      { party_id: TEST_PARTY_ID, relation: 'lessor' },
      { party_id: OWNER_PARTY, relation: 'owner' },
    ]);
    // 屋主：只讀得到自己是成員的案件（包租案件與轉租案件）。轉租案件的成員表只看得到自己的列（self_read）
    expect(await asOwner(async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.cases')).rows.map((r) => r.id))).toEqual([master, sublease].sort());
    expect(await asOwner(async (tx) => (await tx.query('SELECT party_id, relation FROM org.case_members WHERE case_id = $1', [sublease])).rows)).toEqual([{ party_id: OWNER_PARTY, relation: 'owner' }]);
    expect(await asOwner(async (tx) => (await tx.query('SELECT id FROM org.case_events WHERE case_id = $1', [sublease])).rows)).toEqual([]);
    expect(await asOwner(async (tx) => (await tx.query('SELECT id FROM org.contracts WHERE case_id = $1', [sublease])).rows)).toEqual([]);
  });

  it('屋主的讀取不因為業者建了更多案件而改變', async () => {
    const g = await grant('master_lease');
    const master = await createCase(g.property, 'master_lease', { sourceRequestId: g.requestId });
    await activateCase(kit, kit.orgA, master);
    const sublease = await createCase(g.property, 'sublease');
    const read = async () => ({
      cases: await asOwner(async (tx) => (await tx.query('SELECT id, case_kind, state, title FROM org.cases ORDER BY id')).rows),
      members: await asOwner(async (tx) => (await tx.query('SELECT id, party_id, relation FROM org.case_members ORDER BY id')).rows),
    });
    const before = JSON.stringify(await read());
    // 業者在別的物件、別的申請上再建案件
    const other = await grant('master_lease', { submittedBy: TEST_PARTY_ID });
    await createCase(other.property, 'master_lease', { sourceRequestId: other.requestId });
    expect(JSON.stringify(await read())).toBe(before);
    expect(sublease).toBeTruthy();
  });
});

describe('種類不對應：建案被擋，什麼都沒寫', () => {
  it('委託管理申請：包租案件被擋', async () => {
    const g = await grant('management');
    const before = await allCaseIds();
    await expect(createCase(g.property, 'master_lease')).rejects.toMatchObject({
      name: 'CaseCreationBlocked',
      reasons: [{ code: SOURCE_REQUEST_INVALID_CODE, message: SOURCE_REQUEST_INVALID_MESSAGE }],
    });
    expect(await allCaseIds()).toEqual(before);
    expect(await caseCounts()).toBe(0);
  });

  it('委託管理申請：轉租案件先被「沒有有效的包租案件」擋下，不會寫入', async () => {
    const g = await grant('management');
    await expect(createCase(g.property, 'sublease')).rejects.toBeInstanceOf(CaseCreationBlocked);
    expect(await caseCounts()).toBe(0);
  });

  it('住宅包租申請：代管租賃案件被擋（即使有有效的委託管理案件）', async () => {
    const g = await grant('master_lease');
    await seedMandateCase(kit, { orgId: kit.orgA, propertyId: g.propertyId });
    await expect(createCase(g.property, 'lease')).rejects.toMatchObject({ reasons: [{ code: SOURCE_REQUEST_INVALID_CODE }] });
    expect(await caseCounts()).toBe(0);
    expect(await allCaseIds()).toEqual([expect.any(String)]); // 只有 seedMandateCase 植入的委託管理案件
  });

  it('明確帶的申請不對：別的物件的申請、別的種類的申請、不存在的申請，回應相同', async () => {
    const a = await grant('master_lease');
    const b = await grant('management');
    const errorOf = (input: Promise<unknown>) => input.then(() => null, (e: CaseCreationBlocked) => ({ name: e.name, reasons: e.reasons }));
    const wrongUnit = await errorOf(createCase(a.property, 'master_lease', { sourceRequestId: b.requestId }));
    expect(wrongUnit).toEqual({ name: 'CaseCreationBlocked', reasons: [{ code: SOURCE_REQUEST_INVALID_CODE, message: SOURCE_REQUEST_INVALID_MESSAGE }] });
    expect(await errorOf(createCase(a.property, 'master_lease', { sourceRequestId: newUlid() }))).toEqual(wrongUnit);
    expect(await errorOf(createCase(b.property, 'master_lease', { sourceRequestId: b.requestId }))).toEqual(wrongUnit);
    expect(await caseCounts()).toBe(0);
  });

  it('申請結束之後，業者連物件都看不到：建案被「物件尚未通過核對」擋下', async () => {
    const g = await grant('master_lease');
    await kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET status = 'ended', closed_at = now(), closed_by = 'owner' WHERE id = $1`, [g.requestId]));
    await expect(createCase(g.property, 'master_lease', { sourceRequestId: g.requestId })).rejects.toMatchObject({ reasons: [{ code: 'property_not_verified' }] });
  });

  it('可建的案件種類跟著申請的種類：委託管理申請不列包租案件，住宅包租申請不列代管租賃案件', async () => {
    const mgmt = await grant('management');
    const master = await grant('master_lease');
    await seedMandateCase(kit, { orgId: kit.orgA, propertyId: mgmt.propertyId });
    await seedMandateCase(kit, { orgId: kit.orgA, propertyId: master.propertyId });
    const rc = { orgId: kit.orgA, hostRole: 'practice' as const };
    expect(await asPractice((tx) => listAvailableCaseKinds(tx, rc, mgmt.property))).toEqual(['lease']);
    expect(await asPractice((tx) => listAvailableCaseKinds(tx, rc, master.property))).toEqual(['master_lease']);
  });
});

describe('接點：讀委託人、標記已送出、完成', () => {
  it('住宅包租申請走完：讀委託人、建案件、標記、完成，業者仍讀得到物件，案件結案後讀不到，稽核寫進業者的鏈', async () => {
    const g = await grant('master_lease');
    const principal = await asPractice((tx) => readRequestPrincipal(tx, g.requestId));
    expect(principal).toEqual({ partyId: OWNER_PARTY, displayName: '王大明', email: 'owner-wang@example.com' });

    const caseId = await createCase(g.property, 'master_lease', { sourceRequestId: g.requestId });
    expect(await asPractice((tx) => markRequestContractSent(tx, g.requestId, caseId, NOW()))).toBe('case_not_sent');
    await setCase(caseId, 'signing');
    expect(await asPractice((tx) => markRequestContractSent(tx, g.requestId, caseId, NOW()))).toBe('marked');
    expect(await asPractice((tx) => markRequestContractSent(tx, g.requestId, caseId, NOW()))).toBe('already_marked');
    expect((await requestStatus(g.requestId)).contract_sent_at).not.toBeNull();

    // 合約還沒簽完時不能完成
    expect(await asPractice((tx) => completeRequestForCase(tx, g.requestId, caseId, NOW()))).toBe('contract_not_completed');
    await setCase(caseId, 'active', 'completed');
    expect(await asPractice((tx) => completeRequestForCase(tx, g.requestId, caseId, NOW()))).toBe('completed');
    expect(await asPractice((tx) => completeRequestForCase(tx, g.requestId, caseId, NOW()))).toBe('already_completed');
    expect((await requestStatus(g.requestId)).status).toBe('completed');

    // 完成之後，業者仍然讀得到物件
    expect(await practicePropertyIds()).toEqual([g.propertyId]);
    // 案件結案，業者讀不到物件
    await setCase(caseId, 'closed');
    expect(await practicePropertyIds()).toEqual([]);
    // 結案的案件不能改回進行中
    await expect(setCase(caseId, 'active')).rejects.toThrow(/不得改回進行中/);
    expect(await practicePropertyIds()).toEqual([]);

    // 稽核：只有發生過的轉移，payload 不放姓名與 email
    const events = await auditActions();
    // 第一筆是上面測試自己讀委託人，第二筆是建包租案件時讀委託人（MIL-211）
    expect(events.map((e) => e.action)).toEqual(['request.principal_read', 'request.principal_read', 'request.contract_sent', 'request.complete']);
    expect(events[2].payload).toEqual({ case_id: caseId });
    expect(JSON.stringify(events)).not.toContain('owner-wang@example.com');
    expect(JSON.stringify(events)).not.toContain('王大明');
  });

  it('申請結束、失效之後，讀委託人回 null，與申請不存在相同', async () => {
    const g = await grant('master_lease');
    expect(await asPractice((tx) => readRequestPrincipal(tx, g.requestId))).not.toBeNull();
    const missing = await asPractice((tx) => readRequestPrincipal(tx, newUlid()));
    expect(missing).toBeNull();
    await kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET accepted_at = now() - interval '800 hours' WHERE id = $1`, [g.requestId]));
    expect(await asPractice((tx) => readRequestPrincipal(tx, g.requestId))).toEqual(missing);
    await kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET accepted_at = now() - interval '1 hour' WHERE id = $1`, [g.requestId]));
    expect(await asPractice((tx) => readRequestPrincipal(tx, g.requestId))).not.toBeNull();
    await kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET status = 'ended', closed_at = now(), closed_by = 'owner' WHERE id = $1`, [g.requestId]));
    expect(await asPractice((tx) => readRequestPrincipal(tx, g.requestId))).toEqual(missing);
  });

  it('第三個組織（屋主、別的業者）讀委託人、標記、完成：與申請不存在相同，而且不寫稽核', async () => {
    const g = await grant('master_lease');
    const caseId = await createCase(g.property, 'master_lease', { sourceRequestId: g.requestId });
    await setCase(caseId, 'active', 'completed');
    const asThird = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER_PARTY }, fn);
    expect(await asThird((tx) => readRequestPrincipal(tx, g.requestId))).toBeNull();
    expect(await asThird((tx) => markRequestContractSent(tx, g.requestId, caseId, NOW()))).toBe('not_found');
    expect(await asThird((tx) => completeRequestForCase(tx, g.requestId, caseId, NOW()))).toBe('not_found');
    expect(await asThird((tx) => markRequestContractSent(tx, newUlid(), newUlid(), NOW()))).toBe('not_found');
    expect((await requestStatus(g.requestId)).status).toBe('accepted');
    expect(await asThird(async (tx) => (await tx.query(`SELECT 1 FROM audit.events WHERE action LIKE 'request.%'`)).rows)).toEqual([]);
  });
});
