import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PUT as putPractitioners } from '@/app/api/contracts/[id]/practitioners/route';
import { PLATFORM_ORG_ID } from '../auth/config';
import { createContract } from '../contracts';
import { useTxDriver as installTxDriver, withTx } from '../pg/test-tx';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '../pg/pg-database-kit';
import { actAsContext } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { resolveEntityClaim } from '../practice-entities/desk';
import { createLivePracticeRegistry, registerLivePracticeRegistry, requestOrgRunner } from '../practice-registry';
import type { RequestContext } from '../request-context';
import type { ContractFields } from '../types';
import { ensureTestCase } from './case-seat-test-kit';
import { replaceAssignments } from './repository';
import { NOT_OWN_ASSIGNMENT } from './service';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 指派簽章人員和審核台改判執業主體歸屬同時發生（migration 0610）。
// 席位在寫入當下就記住是哪個組織派的，不拿時間去推：不論兩個交易怎麼交錯，已經記上的席位都算在指派的那個組織；
// 執業主體已經改判給別人時，原組織不能再用它指派。
// 只在真實 PostgreSQL 執行。指派走正式的 route，改判走審核台的正式動作。

const adminUrl = process.env.TEST_DATABASE_URL;
const SLOT = 'lease.master_lease.practitioner';

describe.skipIf(!adminUrl)('指派簽章人員和執業主體改判歸屬同時發生', () => {
  let dbh: PgTestDatabase;
  const operatorId = newUlid();
  let orgA: string;
  let orgC: string;
  let entityId: string;
  let claimId: string;
  let contractId: string;
  let caseId: string;
  let admin: { userId: string; partyId: string; membershipId: string };
  let signer: { userId: string; partyId: string; membershipId: string };
  let employmentId: string;

  async function person(name: string, orgId: string, role: 'admin' | 'staff', userId = newUlid()): Promise<{ userId: string; partyId: string; membershipId: string }> {
    const [partyId, membershipId] = [newUlid(), newUlid()];
    await dbh.owner.query('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [partyId, `${partyId.toLowerCase()}@example.com`, name]);
    await dbh.owner.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [userId, partyId]);
    await dbh.owner.query('INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, $4)', [membershipId, orgId, userId, role]);
    return { userId, partyId, membershipId };
  }

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 8);
    installTxDriver(pgDriver(dbh.pool));
    await person('營運者', PLATFORM_ORG_ID, 'admin', operatorId);
  }, 120_000);
  afterAll(async () => {
    registerLivePracticeRegistry(null);
    installTxDriver(undefined);
    await dbh?.close();
  });

  beforeEach(async () => {
    [orgA, orgC, entityId, claimId, employmentId] = [newUlid(), newUlid(), newUlid(), newUlid(), newUlid()];
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '登錄方'), ($2, '認領方')`, [orgA, orgC]);
    const digits = (n: number) => String(Math.floor(10 ** (n - 1) + Math.random() * 9 * 10 ** (n - 1)));
    const taxId = digits(8);
    await dbh.owner.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, $2, '被認領的公司', 'company', $3)`, [entityId, taxId, orgA]);
    // 有已驗證的業別時不能改判，所以業別都還在待核對
    for (const kind of ['management', 'master_lease']) {
      await dbh.owner.query(`INSERT INTO registry.practice_licenses (id, entity_id, kind, state) VALUES ($1, $2, $3, 'pending')`, [newUlid(), entityId, kind]);
    }
    admin = await person('負責人', orgA, 'admin');
    signer = await person('簽章人員', orgA, 'staff');
    const practitionerId = newUlid();
    const serial = digits(7);
    const key = `rental_housing_manager:112:內授營:${serial}`;
    await dbh.owner.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', $3, $4, '2024-03-01', '2030-03-01', 'verified')`,
      [practitionerId, signer.partyId, serial, key],
    );
    await dbh.owner.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, $3, 'rental_housing_manager', $4, 'verified', '2026-01-01')`,
      [employmentId, practitionerId, key, entityId],
    );
    await dbh.owner.query(
      `INSERT INTO registry.review_items (id, type, subject_type, subject_id, status, payload, created_at) VALUES ($1, 'entity_claim', 'practice_entity', $2, 'open', $3, now())`,
      [claimId, entityId, JSON.stringify({ claimant_org_id: orgC, tax_id: taxId, name: '被認領的公司', entity_type: 'company', kinds: ['management', 'master_lease'], submissions: {} })],
    );
    await withTx({ kind: 'org', orgId: orgA }, async (tx) => {
      contractId = await createContract(tx, {
        property_id: null,
        contract_type: 'sublease',
        fields: { routing: { caseKind: 'sublease', brokerMediated: false }, landlordName: '', landlordEmail: '', tenantName: '王租客', tenantEmail: 'tenant@example.com' } as unknown as ContractFields,
      });
      caseId = await ensureTestCase(tx, contractId);
    });
  });

  const rcOf = (orgId: string, who: { userId: string; partyId: string }): RequestContext => ({ kind: 'org', orgId, hasPracticeEntity: true, userId: who.userId, partyId: who.partyId, role: 'admin', requestId: 't' });

  async function assign(): Promise<{ status: number; body: string }> {
    registerLivePracticeRegistry(createLivePracticeRegistry({ run: requestOrgRunner() }));
    actAsContext(rcOf(orgA, admin));
    const res = await putPractitioners(
      new NextRequest('http://localhost/api/x', { method: 'PUT', body: JSON.stringify({ assignments: [{ slot: SLOT, entityId, practitionerId: employmentId, partySignerId: admin.membershipId }] }) }),
      { params: Promise.resolve({ id: contractId }) },
    );
    return { status: res.status, body: await res.text() };
  }
  /** 審核台把統編改判給認領方。`beforeCommit` 在提交之前執行。 */
  const claim = (beforeCommit: () => Promise<void> = async () => undefined) =>
    withTx({ kind: 'operator', operatorId, orgId: PLATFORM_ORG_ID, ticketId: 'claim:test' }, async (tx) => {
      const result = await resolveEntityClaim(tx as OrgTx, claimId, { decision: 'to_claimant', note: '認領方提供登記證明', applicantNote: null });
      await beforeCommit();
      return result;
    });

  const seats = async () => (await dbh.owner.query<{ id: string }>(`SELECT id FROM org.case_members WHERE case_id = $1 AND slot IS NOT NULL`, [caseId])).rows;
  /** 簽章人員以自己的身分（不帶組織）看得到這件案件嗎。 */
  const signerSees = () => withTx({ kind: 'party', partyId: signer.partyId }, async (tx) => (await tx.query('SELECT id FROM org.cases WHERE id = $1', [caseId])).rows.length === 1);
  const leave = (orgId: string) => dbh.owner.query('DELETE FROM control.org_memberships WHERE org_id = $1 AND user_id = $2', [orgId, signer.userId]);
  const join = (orgId: string) => dbh.owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'staff')`, [newUlid(), orgId, signer.userId]);
  async function stillWaiting(p: Promise<unknown>): Promise<boolean> {
    let settled = false;
    void p.then(() => (settled = true), () => (settled = true));
    await new Promise((r) => setTimeout(r, 400));
    return !settled;
  }
  function gate(): { inside: Promise<void>; enter: () => void; opened: Promise<void>; open: () => void } {
    let enter!: () => void;
    let open!: () => void;
    const inside = new Promise<void>((r) => (enter = r));
    const opened = new Promise<void>((r) => (open = r));
    return { inside, enter, opened, open };
  }
  /** 指派算在登錄方：離開登錄方就讀不到，加入認領方也不會讀得到。 */
  async function expectSeatBelongsToOrgA(): Promise<void> {
    expect(await signerSees()).toBe(true);
    await leave(orgA);
    expect(await signerSees()).toBe(false);
    await join(orgC);
    expect(await signerSees()).toBe(false);
  }

  it('先指派、後改判：席位仍算在指派的組織', async () => {
    expect((await assign()).status).toBe(200);
    expect(await seats()).toHaveLength(1);
    expect(await claim()).toMatchObject({ status: 'resolved' });
    await expectSeatBelongsToOrgA();
  });

  it('改判還沒提交時指派：指派等它提交，然後和不是自己組織的執業主體得到相同的回應，沒有留下席位', async () => {
    const g = gate();
    const claiming = claim(async () => {
      g.enter();
      await g.opened;
    });
    await g.inside;
    const assigning = assign();
    expect(await stillWaiting(assigning)).toBe(true);
    g.open();
    expect(await claiming).toMatchObject({ status: 'resolved' });
    const res = await assigning;
    expect(res.status).toBe(400);
    expect(res.body).toContain(NOT_OWN_ASSIGNMENT);
    expect(await seats()).toEqual([]);
  });

  it('改判開始之後又取消：等著的指派照常完成，席位算在登錄方', async () => {
    const g = gate();
    const claiming = claim(async () => {
      g.enter();
      await g.opened;
      throw new Error('取消改判');
    }).catch((error: Error) => error.message);
    await g.inside;
    const assigning = assign();
    expect(await stillWaiting(assigning)).toBe(true);
    g.open();
    expect(await claiming).toBe('取消改判');
    expect((await assigning).status).toBe(200);
    await expectSeatBelongsToOrgA();
  });

  it('指派還沒提交時改判：改判等它提交，席位仍算在指派的組織', async () => {
    const g = gate();
    // 正式的 repository 動作，在提交之前停住
    const assigning = withTx({ kind: 'org', orgId: orgA, partyId: admin.partyId }, async (tx) => {
      await replaceAssignments(tx, contractId, [{ slot: SLOT, entityId, practitionerId: employmentId, partySignerId: admin.membershipId }], [{ slot: SLOT, partyId: signer.partyId, relation: 'practitioner' }]);
      g.enter();
      await g.opened;
    });
    await g.inside;
    const claiming = claim();
    expect(await stillWaiting(claiming)).toBe(true);
    g.open();
    await assigning;
    expect(await claiming).toMatchObject({ status: 'resolved' });
    await expectSeatBelongsToOrgA();
  });

  it('改判之後登錄方重存同一份指派：被拒絕，原本的席位不受影響', async () => {
    expect((await assign()).status).toBe(200);
    expect(await claim()).toMatchObject({ status: 'resolved' });
    const before = await seats();
    expect((await assign()).status).toBe(400);
    expect(await seats()).toEqual(before);
    await expectSeatBelongsToOrgA();
  });

  it.each([1, 2, 3, 4, 5])('同時發生（第 %i 次）：不是指派成立（席位算在登錄方），就是被拒絕（沒有席位）', async () => {
    const [assigned, claimed] = await Promise.all([assign(), claim()]);
    expect(claimed).toMatchObject({ status: 'resolved' });
    expect([200, 400]).toContain(assigned.status);
    if (assigned.status === 200) await expectSeatBelongsToOrgA();
    else expect(await seats()).toEqual([]);
  });
});
