import type { PGliteInterface } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GRANT_CASES, type GrantCase } from '../mandate-requests/grant-cases';
import type { StoredStatus } from '../mandate-requests/status';
import { establishDirect } from './established-test-kit';
import { pgliteDriver } from './drivers';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type WithTx } from './with-tx';

// MIL-210 後半資料段一：申請讓業者看得到物件的資料庫判定（migration 0100）。
// 1. registry.request_valid_for_unit 與 TypeScript 的 requestGrantsProperty 跑同一份 GRANT_CASES。
//    linkedCaseState 不是 null 的案例只有 TypeScript 側跑（申請與案件的連結還沒有）。
// 2. 讀取政策與寫入政策的單位行為：app_rw 與 app_owner 兩個身分看到的列不同。
// 路由層的完整不洩漏測試在 src/app/api/mandate-requests/practice-visibility.route.test.ts，真實 PostgreSQL 在 practice-visibility.pg.test.ts。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
const owner = <T>(fn: () => Promise<T>) => asRole(db, 'app_owner', fn);

const ownerOrg = newUlid();
const practiceOrg = newUlid();
const otherPracticeOrg = newUlid();
const ownerParty = newUlid();
const practiceParty = newUlid();
const entityId = newUlid();
const hash = (n: string) => createHash('sha256').update(n).digest('hex');
const HOUR = 3_600_000;

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  await owner(async () => {
    await db.query(
      `INSERT INTO control.orgs (id, name, kind) VALUES ($1, '王先生', 'owner'), ($2, '甲業者', 'practice'), ($3, '乙業者', 'practice')`,
      [ownerOrg, practiceOrg, otherPracticeOrg],
    );
    for (const [partyId, label] of [[ownerParty, 'owner'], [practiceParty, 'practice']] as const) {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [partyId, `${label}-vis@example.com`, label]);
    }
    await db.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '12345678', '甲業者有限公司', 'company', $2)`, [entityId, practiceOrg]);
  });
});

let managerSeq = 0;
async function seedManager(): Promise<string> {
  managerSeq += 1;
  const party = newUlid();
  const practitioner = newUlid();
  const employment = newUlid();
  const serial = String(400000 + managerSeq);
  const key = `rental_housing_manager:112:內授營:${serial}`;
  await owner(async () => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [party, `vis-sql-mgr-${managerSeq}@example.com`, `管理人員${managerSeq}`]);
    await db.query(
      `INSERT INTO registry.practitioners (id, party_id, certificate_kind, cert_year, cert_word, cert_serial, certificate_key, issued_on, valid_until, state)
       VALUES ($1, $2, 'rental_housing_manager', '112', '內授營', $3, $4, '2024-03-01', '2036-03-01', 'verified')`,
      [practitioner, party, serial, key],
    );
    await db.query(
      `INSERT INTO registry.practitioner_employments (id, practitioner_id, certificate_key, certificate_kind, entity_id, state, started_on)
       VALUES ($1, $2, $3, 'rental_housing_manager', $4, 'verified', '2026-01-01')`,
      [employment, practitioner, key, entityId],
    );
  });
  return employment;
}

let buildingSeq = 0;
/**
 * 屋主登錄一個租賃單位。established：讓物件成立（補建號、填成立時間、建已核對的節點）。
 * ownerHolds：在 registry.verified_ownership_keys 寫一列，代表屋主的節點是活的（真實流程由核對判定函式寫入）。
 */
async function seedUnit(options: { established: boolean; ownerHolds: boolean }): Promise<{ unitId: string; propertyId: string; anchorId: string }> {
  const anchorId = newUlid();
  const unitId = newUlid();
  const propertyId = newUlid();
  await withTx({ kind: 'org', orgId: ownerOrg, partyId: ownerParty }, async (tx) => {
    await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '台北市大安區某路 1 號']);
    await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, note, default_rent) VALUES ($1, $2, $3, '屋主的自訂名稱', '台北市大安區某路 1 號', '屋主的備註', 30000)`, [
      propertyId, ownerOrg, unitId,
    ]);
    buildingSeq += 1;
    await tx.query('SELECT * FROM registry.assign_anchor_key($1, $2, $3, $4, $5, NULL, $6)', [anchorId, 'A', '02', '0021', String(20000 + buildingSeq), newUlid()]);
  });
  if (options.established) await establishDirect(db, ownerOrg, anchorId);
  if (options.established && options.ownerHolds) {
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [ownerOrg]);
      try {
        const { rows } = await db.query<{ id: string }>(`SELECT id FROM org.ownership_nodes WHERE anchor_id = $1 AND status = 'verified'`, [anchorId]);
        await db.query(
          `INSERT INTO registry.verified_ownership_keys (node_id, org_id, anchor_id, city_code, town_code, section_code, building_no, sub_no)
           VALUES ($1, $2, $3, 'A', '02', '0021', $4, '')`,
          [rows[0].id, ownerOrg, anchorId, String(20000 + buildingSeq)],
        );
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
  }
  return { unitId, propertyId, anchorId };
}

/** 直接寫一份指定狀態的申請（走 app_owner），含指定的租賃單位。接受過的狀態往前推 hoursSinceAccepted 小時。 */
async function seedRequest(status: StoredStatus, unitIds: readonly string[], options: { hoursSinceAccepted?: number; contractSent?: boolean } = {}): Promise<string> {
  const id = newUlid();
  const accepted = ['accepted', 'ended', 'completed'].includes(status);
  const manager = accepted ? await seedManager() : null;
  const now = Date.now();
  const created = new Date(now - 3000 * HOUR);
  const submittedAt = status === 'pending_owner' ? null : new Date(now - 1000 * HOUR);
  const acceptedAt = accepted ? new Date(now - (options.hoursSinceAccepted ?? 1) * HOUR) : null;
  await owner(async () => {
    await db.query(
      `INSERT INTO registry.mandate_requests
         (id, kind, practice_org_id, entity_id, created_by_party_id, code_hash, status, created_at, link_expires_at,
          owner_org_id, claimed_at, submitted_at, withdrawn_at, accepted_at, manager_employment_id, contract_sent_at, closed_at, closed_by)
       VALUES ($1, 'management', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      [
        id, practiceOrg, entityId, practiceParty, hash(id), status, created, new Date(created.getTime() + 168 * HOUR),
        ownerOrg, created, submittedAt,
        status === 'withdrawn' ? submittedAt : null,
        acceptedAt, manager,
        options.contractSent ? new Date(now - 10 * HOUR) : null,
        status === 'ended' || status === 'declined' ? new Date(now - HOUR) : null,
        status === 'ended' ? 'owner' : status === 'declined' ? 'practice' : null,
      ],
    );
    for (const u of unitIds) await db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [id, u]);
  });
  return id;
}

const validForUnit = (requestId: string, unitId: string) =>
  owner(async () => (await db.query<{ ok: boolean }>('SELECT registry.request_valid_for_unit($1, $2) AS ok', [requestId, unitId])).rows[0].ok);

describe('registry.request_valid_for_unit 與 requestGrantsProperty 跑同一份案例', () => {
  const sqlCases = GRANT_CASES.filter((c) => (c.linkedCaseState ?? null) === null);

  it.each(sqlCases.map((c) => [c.name, c] as const))('%s', async (_name, c: GrantCase) => {
    const unit = await seedUnit({ established: c.established ?? true, ownerHolds: c.ownerHolds ?? true });
    const otherUnit = await seedUnit({ established: true, ownerHolds: true });
    const id = await seedRequest(c.status, [c.unitInRequest === false ? otherUnit.unitId : unit.unitId], {
      hoursSinceAccepted: c.hoursSinceAccepted,
      contractSent: c.contractSent,
    });
    expect(await validForUnit(id, unit.unitId)).toBe(c.expected);
  });

  it('有連結案件狀態的案例由 TypeScript 側跑：資料庫側先把 completed 視為有效', () => {
    expect(GRANT_CASES.length - sqlCases.length).toBeGreaterThan(0);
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
