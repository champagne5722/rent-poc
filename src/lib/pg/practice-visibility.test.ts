import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GRANT_CASES, type GrantCase } from '../mandate-requests/grant-cases';
import { pgliteDriver } from './drivers';
import { createRequestKit, type SeededUnit } from './request-test-kit';
import { createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type WithTx } from './with-tx';

// MIL-210 後半資料段一：申請讓業者看得到物件的資料庫判定（migration 0085_request_grants_and_cases）。
// 1. registry.request_valid_for_unit 與 TypeScript 的 requestGrantsProperty 跑同一份 GRANT_CASES，含已完成申請的連結案件。
// 2. 讀取政策與寫入政策的單位行為：app_rw 與 app_owner 兩個身分看到的列不同。
// 路由層的完整不洩漏測試在 src/app/api/mandate-requests/practice-visibility.route.test.ts，真實 PostgreSQL 在 practice-visibility.pg.test.ts。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;

const ownerOrg = newUlid();
const practiceOrg = newUlid();
const otherPracticeOrg = newUlid();
const ownerParty = newUlid();
const practiceParty = newUlid();
const entityId = newUlid();

const kit = createRequestKit(() => ({ db, withTx, ownerOrg, practiceOrg, ownerParty, practiceParty, entityId }));
const { owner, seedUnit, seedRequest } = kit;

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  await kit.seedBase([otherPracticeOrg]);
});

const validForUnit = (requestId: string, unitId: string) =>
  owner(async () => (await db.query<{ ok: boolean }>('SELECT registry.request_valid_for_unit($1, $2) AS ok', [requestId, unitId])).rows[0].ok);

describe('registry.request_valid_for_unit 與 requestGrantsProperty 跑同一份案例', () => {
  it.each(GRANT_CASES.map((c) => [c.name, c] as const))('%s', async (_name, c: GrantCase) => {
    const linked = c.linkedCases ?? [];
    // 先讓單位完全有效（建立案件時申請必須有效），連結好案件之後再降級
    const unit = await seedUnit({ established: true, ownerHolds: true });
    const needsOtherUnit = c.unitInRequest === false || linked.some((l) => l.onOtherUnit === true);
    const other: SeededUnit | null = needsOtherUnit ? await seedUnit({ established: true, ownerHolds: true }) : null;
    const requestUnits = [...(c.unitInRequest === false ? [] : [unit.unitId]), ...(other ? [other.unitId] : [])];
    const id = await seedRequest(linked.length > 0 ? 'accepted' : c.status, requestUnits, {
      kind: c.requestKind,
      hoursSinceAccepted: c.hoursSinceAccepted,
      contractSent: c.contractSent,
    });
    for (const l of linked) {
      const onUnit = l.onOtherUnit === true || c.unitInRequest === false ? other!.unitId : unit.unitId;
      await kit.seedCase(id, onUnit, { caseKind: l.caseKind, state: l.state });
    }
    if (linked.length > 0 && c.status !== 'accepted') await kit.setRequestStatus(id, c.status);
    if (c.ownerHolds === false) await kit.removeOwnerKey(unit.anchorId);
    if (c.established === false) await kit.unestablish(unit.anchorId);
    expect(await validForUnit(id, unit.unitId)).toBe(c.expected);
  });

  it('案例涵蓋連結案件的各種情況：每一個案例都在資料庫跑，沒有只在 TypeScript 側跑的案例', () => {
    expect(GRANT_CASES.filter((c) => (c.linkedCases ?? []).length > 0).length).toBeGreaterThan(10);
  });
});

describe('org.properties 的政策：app_rw 與定義者看到的列不同', () => {
  /** 直接以管理者身分寫一列有來源的物件（正式流程只在 accept_mandate_request 裡建立）。 */
  async function insertSource(requestId: string, unitId: string): Promise<string> {
    const id = newUlid();
    await db.exec('RESET ROLE');
    try {
      await db.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, 'n', 'a', $4)`, [id, practiceOrg, unitId, requestId]);
    } finally {
      await db.exec('SET ROLE app_rw');
    }
    return id;
  }
  const propertyIdsAs = (orgId: string) => withTx({ kind: 'org', orgId, partyId: practiceParty }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.properties')).rows.map((r) => r.id));
  const definerSees = (orgId: string) =>
    owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
      try {
        return (await db.query<{ id: string }>('SELECT id FROM org.properties')).rows.map((r) => r.id);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });

  it('申請有效：app_rw 讀得到來源列，定義者（app_owner）看不到，所以送謄本與補建號的函式認不得它', async () => {
    const unit = await seedUnit({ established: true, ownerHolds: true });
    const id = await seedRequest('accepted', [unit.unitId]);
    const propertyId = await insertSource(id, unit.unitId);
    expect(await propertyIdsAs(practiceOrg)).toEqual([propertyId]);
    expect(await definerSees(practiceOrg)).toEqual([]);
    // 讀取函式（明確用 org_holds_unit）讀得到
    const anchors = await withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, async (tx) => (await tx.query('SELECT * FROM registry.get_anchors_for_units($1::text[])', [[unit.unitId]])).rows);
    expect(anchors).toHaveLength(1);
    // 沒有申請的業者讀不到，屋主自己的列不受影響
    expect(await propertyIdsAs(otherPracticeOrg)).toEqual([]);
    expect(await propertyIdsAs(ownerOrg)).toEqual([unit.propertyId]);
  });

  it('申請失效（接受後 31 天）：來源列讀不到，讀取函式回零列，與單位不存在相同', async () => {
    const unit = await seedUnit({ established: true, ownerHolds: true });
    const id = await seedRequest('accepted', [unit.unitId], { hoursSinceAccepted: 31 * 24 });
    await insertSource(id, unit.unitId);
    expect(await propertyIdsAs(practiceOrg)).toEqual([]);
    const read = (unitId: string) =>
      withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, async (tx) => ({
        anchors: (await tx.query('SELECT * FROM registry.get_anchors_for_units($1::text[])', [[unitId]])).rows,
        details: (await tx.query('SELECT * FROM registry.get_unit_details($1::text[])', [[unitId]])).rows,
        groups: (await tx.query('SELECT * FROM registry.get_unit_groups($1::text[])', [[unitId]])).rows,
        verification: (await tx.query('SELECT * FROM registry.accepted_unit_verification($1)', [unitId])).rows,
        roster: (await tx.query('SELECT * FROM registry.get_ownership_roster($1)', [unitId])).rows,
      }));
    expect(JSON.stringify(await read(unit.unitId))).toBe(JSON.stringify(await read(newUlid())));
  });

  it('觸發器：app_rw 不能建立或改成有來源，來源申請必須是這個組織已接受的申請（管理者身分也不能亂指）', async () => {
    const unit = await seedUnit({ established: true, ownerHolds: true });
    const pending = await seedRequest('pending_practice', [unit.unitId]);
    await expect(
      withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, (tx) =>
        tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, 'n', 'a', $4)`, [newUlid(), practiceOrg, unit.unitId, pending]),
      ),
    ).rejects.toThrow(/foreign key|有來源的物件|row-level security/);
    // 單位是業者自己建的，帶來源還是被擋：呼叫端不能指定來源
    await expect(
      withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, async (tx) => {
        const ownUnit = newUlid();
        await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), ownUnit, '業者自己的物件']);
        await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, 'n', 'a', $4)`, [newUlid(), practiceOrg, ownUnit, pending]);
      }),
    ).rejects.toThrow(/有來源的物件只能在接受申請時建立/);
    // 管理者身分：申請還沒接受，被觸發器擋下
    await db.exec('RESET ROLE');
    try {
      await expect(db.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, 'n', 'a', $4)`, [newUlid(), practiceOrg, unit.unitId, pending])).rejects.toThrow(/已接受的申請/);
    } finally {
      await db.exec('SET ROLE app_rw');
    }
    // 別的組織的申請也不行
    const accepted = await seedRequest('accepted', [unit.unitId]);
    await db.exec('RESET ROLE');
    try {
      await expect(db.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, 'n', 'a', $4)`, [newUlid(), otherPracticeOrg, unit.unitId, accepted])).rejects.toThrow(/已接受的申請/);
    } finally {
      await db.exec('SET ROLE app_rw');
    }
  });
});
