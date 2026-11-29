import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dispatch } from '../case-store';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg, type ActiveMandate, type GrantedProperty } from '../case-store/entry-test-kit';
import { UNITS_UNAVAILABLE_MESSAGE } from '../mandate-requests/messages';
import { submitMandateRequest } from '../mandate-requests/owner-repository';
import { withTx } from './database';
import type { OrgTx } from './with-tx';
import { setupRouteDb, TEST_PARTY_ID, type RouteDb } from './route-test-kit';
import { newUlid } from './ulid';

// registry.occupied_rental_units 的「有效的委託」來源（0119，MIL-245，票面第 11 條）：
// 租賃單位已有有效的委託時，屋主不能再送新的委託管理申請，同一家業者提前續約也一樣。委託終止或到期後，單位釋放。
// 連線是 PGlite。屋主（kit.orgB）以自己的身分送出，業者（kit.orgA）是申請的業者。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const WANG = newUlid();
const NOW = new Date();

beforeEach(async () => {
  await kit.reset();
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang-occupied@example.com', '王先生')`, [WANG]);
  });
  await seedPracticeOrg(kit, { orgId: kit.orgA });
});

const asOwnerOrg = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgB, partyId: WANG }, fn);
const asPractice = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);

async function validMandate(validUntil?: string): Promise<{ granted: GrantedProperty; mandate: ActiveMandate }> {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
  const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: WANG, scopes: ['repair'], validUntil: validUntil ?? null });
  return { granted, mandate };
}

/** 屋主已綁定、等屋主送出的新申請（同一家業者）。 */
async function pendingOwnerRequest(kind: 'management' | 'master_lease' = 'management'): Promise<string> {
  const id = newUlid();
  await kit.asOwner(async (db) => {
    const { rows: entity } = await db.query<{ id: string }>('SELECT id FROM registry.practice_entities WHERE org_id = $1', [kit.orgA]);
    const created = new Date(NOW.getTime() - 3_600_000);
    await db.query(
      `INSERT INTO registry.mandate_requests
         (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at, owner_org_id, claimed_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending_owner', $7, $8, $9, $7)`,
      [id, kind, kit.orgA, entity[0].id, TEST_PARTY_ID, createHash('sha256').update(id).digest('hex'), created, new Date(NOW.getTime() + 160 * 3_600_000), kit.orgB],
    );
  });
  return id;
}

const occupied = (units: string[], excludeRequest: string | null = null) =>
  kit.asOwner(async (db) =>
    (await db.query<{ occupied_rental_units: string }>('SELECT * FROM registry.occupied_rental_units($1, $2::text[], $3, $4)', [kit.orgB, units, new Date(), excludeRequest])).rows.map(
      (r) => r.occupied_rental_units,
    ),
  );

const submitFor = (requestId: string, unitId: string) => asOwnerOrg((tx) => submitMandateRequest(tx, requestId, [unitId], new Date(), 1));

describe('registry.occupied_rental_units：有效的委託佔用租賃單位', () => {
  it('委託有效（申請已完成、案件生效中、清單有這個單位）：單位被佔用', async () => {
    const { granted } = await validMandate();
    expect(await occupied([granted.unitId])).toEqual([granted.unitId]);
  });

  it('委託終止之後：單位釋放', async () => {
    const { granted, mandate } = await validMandate();
    await asPractice((tx) => dispatch(tx, mandate.caseId, { type: 'terminate_mandate', reason: '雙方合意終止' }));
    expect(await occupied([granted.unitId])).toEqual([]);
  });

  it('委託到期之後：單位釋放', async () => {
    const { granted, mandate } = await validMandate('2020-01-01');
    await asPractice((tx) => dispatch(tx, mandate.caseId, { type: 'mandate_expired' }, { now: new Date() }));
    expect(await occupied([granted.unitId])).toEqual([]);
  });

  it('只看屋主自己組織的申請：別的屋主的委託不佔用', async () => {
    const { granted } = await validMandate();
    const rows = await kit.asOwner(async (db) =>
      (await db.query<{ occupied_rental_units: string }>('SELECT * FROM registry.occupied_rental_units($1, $2::text[], $3, NULL)', [kit.orgA, [granted.unitId], new Date()])).rows,
    );
    expect(rows).toEqual([]);
  });

  it('只佔用清單上的單位：沒有被委託的別的單位不受影響', async () => {
    const { granted } = await validMandate();
    expect(await occupied([granted.unitId, newUlid()])).toEqual([granted.unitId]);
  });

  it('屋主正在送出的那一份不算自己', async () => {
    const { granted, mandate } = await validMandate();
    const requestId = await kit.asOwner(async (db) => (await db.query<{ request_id: string }>('SELECT request_id FROM registry.request_cases WHERE case_id = $1', [mandate.caseId])).rows[0].request_id);
    expect(await occupied([granted.unitId], requestId)).toEqual([]);
  });
});

describe('屋主送出新的委託管理申請', () => {
  it('同一家業者提前續約：單位有有效的委託時，送出被擋下（units_occupied）', async () => {
    const { granted } = await validMandate();
    const renewal = await pendingOwnerRequest();
    expect(await submitFor(renewal, granted.unitId)).toMatchObject({ outcome: 'units_occupied' });
    const status = await kit.asOwner(async (db) => (await db.query<{ status: string }>('SELECT status FROM registry.mandate_requests WHERE id = $1', [renewal])).rows[0].status);
    expect(status).toBe('pending_owner');
  });

  it('委託終止之後：同一個單位能再送出', async () => {
    const { granted, mandate } = await validMandate();
    const renewal = await pendingOwnerRequest();
    expect(await submitFor(renewal, granted.unitId)).toMatchObject({ outcome: 'units_occupied' });
    await asPractice((tx) => dispatch(tx, mandate.caseId, { type: 'terminate_mandate', reason: '雙方合意終止' }));
    expect(await submitFor(renewal, granted.unitId)).toMatchObject({ outcome: 'submitted' });
  });

  it('訊息固定：告訴屋主先終止現有的委託，或等委託期間屆滿，不提是哪一家業者', () => {
    expect(UNITS_UNAVAILABLE_MESSAGE).toContain('請先終止現有的委託，或等委託期間屆滿');
    expect(UNITS_UNAVAILABLE_MESSAGE).not.toMatch(/甲|乙|公司/);
  });
});
