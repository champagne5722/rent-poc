import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from '../pg/drivers';
import { seedLedgerCase, seedLedgerOrg, type LedgerTestOrg } from '../pg/ledger-test-kit';
import { createTestDb, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx, type OrgTx, type WithTx } from '../pg/with-tx';
import { recordSettlement } from './record';
import { settlementFailureResponse } from './route-support';

// #1721：結算日的下限。和入帳日同一類的錯：原本只檢查不晚於今天，1900 年也收。
// 接縫是 recordSettlement 的回傳值與對外的回應。租期取案件的租期，案件沒有時取最早的應收期別起日（2026-11-01）。

describe('結算日不得早於租期開始日（#1721）', () => {
  let testDb: TestDb;
  let db: PGliteInterface;
  let withTx: WithTx;
  let org: LedgerTestOrg;

  beforeAll(async () => {
    testDb = await createTestDb();
  });
  afterAll(() => testDb.close());
  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    org = await seedLedgerOrg(db, withTx);
  });

  const inOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: org.orgId, partyId: org.partyId }, fn);
  const settle = (caseId: string, settledOn: string) =>
    inOrg((tx) => recordSettlement(tx, { caseId, method: 'external', settledOn, note: '已在系統外結清', evidence: null, actorPartyId: org.partyId, path: 'host_org' }));
  const stateOf = async (caseId: string) => (await inOrg((tx) => tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1`, [caseId]))).rows[0].state;

  it.each(['1900-01-01', '2026-10-31'])('結算日 %s 早於租期開始日：擋下，案件仍在結算中', async (settledOn) => {
    const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId, { state: 'settling' }));
    expect(await settle(caseId, settledOn)).toEqual({ ok: false, failure: { reason: 'settled_on_before_term', termStart: '2026-11-01' } });
    expect(await stateOf(caseId)).toBe('settling');
  });

  it('租期開始日當天可以', async () => {
    const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId, { state: 'settling' }));
    expect((await settle(caseId, '2026-11-01')).ok).toBe(true);
    expect(await stateOf(caseId)).toBe('closed');
  });

  it('案件有租期時以案件的租期為準', async () => {
    const caseId = await inOrg((tx) => seedLedgerCase(tx, org.orgId, { state: 'settling', term: { start: '2026-11-15', end: '2027-01-31' } }));
    expect(await settle(caseId, '2026-11-10')).toEqual({ ok: false, failure: { reason: 'settled_on_before_term', termStart: '2026-11-15' } });
    expect((await settle(caseId, '2026-11-15')).ok).toBe(true);
  });

  it('案件沒有租期也沒有應收期別：不檢查下限', async () => {
    const caseId = newUlid();
    await inOrg((tx) => tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'settling', 'self_managed', '沒有租期的案件')`, [caseId, org.orgId]));
    expect((await settle(caseId, '2020-01-01')).ok).toBe(true);
  });

  it('對外的回應：422，帶租期開始日', async () => {
    const res = settlementFailureResponse({ reason: 'settled_on_before_term', termStart: '2026-11-01' });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: '結算日不得早於租期開始日（2026-11-01）', code: 'settled_on_before_term', termStart: '2026-11-01' });
  });
});
