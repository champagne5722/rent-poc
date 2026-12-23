import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from './drivers';
import { createRequestKit } from './request-test-kit';
import { createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// #1286：契約上屋主那一方的姓名（registry.unit_owner_names，migration 0460）。
// 來源是屋主組織已核對的節點的目前送件裡，屋主主張的姓名。取用條件只寫在這個函式：
//   - 屋主自己：呼叫者組織在這個租賃單位有已核對的節點。
//   - 業者：呼叫者組織對這個租賃單位有有效的申請（接受之後，或主要案件進行中）。
// 其他情況（別的組織、不存在的單位、申請無效、節點待核對或已失效）一律零列，逐位元相同。營運者脈絡 42501。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;

const ownerOrg = newUlid();
const practiceOrg = newUlid();
const rivalOrg = newUlid();
const ownerParty = newUlid();
const practiceParty = newUlid();
const rivalParty = newUlid();
const entityId = newUlid();

const kit = createRequestKit(() => ({ db, withTx, ownerOrg, practiceOrg, ownerParty, practiceParty, entityId }));
const { owner, seedUnit, seedRequest, endRequest, removeOwnerKey } = kit;

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  await kit.seedBase([rivalOrg]);
  await owner(async () => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'rival-owner-name@example.com', '乙業者員工')`, [rivalParty]);
  });
});

const namesAs = (ctx: { orgId: string; partyId: string }, unitId: string) =>
  withTx({ kind: 'org', ...ctx }, async (tx: OrgTx) => (await tx.query<{ owner_name: string }>('SELECT owner_name FROM registry.unit_owner_names($1)', [unitId])).rows);
const asOwner = (unitId: string) => namesAs({ orgId: ownerOrg, partyId: ownerParty }, unitId);
const asPractice = (unitId: string) => namesAs({ orgId: practiceOrg, partyId: practiceParty }, unitId);
const asRival = (unitId: string) => namesAs({ orgId: rivalOrg, partyId: rivalParty }, unitId);

describe('registry.unit_owner_names：契約上屋主的姓名', () => {
  it('屋主自己讀到已核對送件裡主張的姓名', async () => {
    const unit = await seedUnit();
    expect(await asOwner(unit.unitId)).toEqual([{ owner_name: '王大明' }]);
  });

  it('有有效申請的業者讀到同一個姓名', async () => {
    const unit = await seedUnit();
    await seedRequest('accepted', [unit.unitId]);
    expect(await asPractice(unit.unitId)).toEqual([{ owner_name: '王大明' }]);
  });

  it('沒有申請的業者是零列，與不存在的單位相同', async () => {
    const unit = await seedUnit();
    await seedRequest('accepted', [unit.unitId]);
    expect(await asRival(unit.unitId)).toEqual([]);
    expect(await asRival(newUlid())).toEqual([]);
  });

  it('申請結束後業者讀不到', async () => {
    const unit = await seedUnit();
    const requestId = await seedRequest('accepted', [unit.unitId]);
    await endRequest(requestId);
    expect(await asPractice(unit.unitId)).toEqual([]);
  });

  it('屋主的節點已失效（賣掉房子）時，屋主與業者都讀不到', async () => {
    const unit = await seedUnit();
    await seedRequest('accepted', [unit.unitId]);
    await removeOwnerKey(unit.anchorId);
    expect(await asOwner(unit.unitId)).toEqual([]);
    expect(await asPractice(unit.unitId)).toEqual([]);
  });

  it('節點還沒核對時讀不到', async () => {
    const unit = await seedUnit({ established: false, ownerHolds: false });
    expect(await asOwner(unit.unitId)).toEqual([]);
  });

  it('只有 party 脈絡（承租人）時零列', async () => {
    const unit = await seedUnit();
    const rows = await withTx({ kind: 'party', partyId: newUlid() }, async (tx) => (await tx.query('SELECT owner_name FROM registry.unit_owner_names($1)', [unit.unitId])).rows);
    expect(rows).toEqual([]);
  });

  it('營運者脈絡被拒絕', async () => {
    const unit = await seedUnit();
    await expect(
      withTx({ kind: 'operator', operatorId: newUlid(), orgId: ownerOrg, ticketId: newUlid() }, (tx) => tx.query('SELECT owner_name FROM registry.unit_owner_names($1)', [unit.unitId])),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
