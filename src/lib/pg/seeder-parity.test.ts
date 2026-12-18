import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LINK_CASE_SQL } from '../case-store/link-sql';
import { pgliteDriver } from './drivers';
import { createRequestKit } from './request-test-kit';
import { asRole, asSeed, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// #856 審查：種子的角色（demo_seeder）權限不得大於網站的角色（app_rw）。
// migration 有四條觸發器用 current_user = 'app_rw' 判斷「這是網站的寫入」並擋下特定寫法。
// 種子連線的 current_user 是 demo_seeder，判斷落空就會放行。這裡讓同一個操作分別用兩個身分各做一次，
// 結果（錯誤代碼與訊息）必須相同。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;

const ownerOrg = newUlid();
const practiceOrg = newUlid();
const ownerParty = newUlid();
const practiceParty = newUlid();
const entityId = newUlid();
const kit = createRequestKit(() => ({ db, withTx, ownerOrg, practiceOrg, ownerParty, practiceParty, entityId }));

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());
beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
});

type Outcome = { code: string | null; message: string } | 'ok';
const outcomeOf = (run: () => Promise<unknown>): Promise<Outcome> =>
  run().then(
    () => 'ok' as const,
    (e: { code?: string; message?: string }) => ({ code: e.code ?? null, message: e.message ?? '' }),
  );

/** 同一個操作，先用網站的身分，再用種子的身分各做一次（兩次寫不同的列，所以由呼叫端用 attempt 編號區分）。 */
async function bothIdentities(run: (attempt: 'site' | 'seed') => Promise<unknown>): Promise<{ site: Outcome; seed: Outcome }> {
  const site = await outcomeOf(() => run('site'));
  const seed = await asSeed(db, () => outcomeOf(() => run('seed')));
  return { site, seed };
}

describe('種子角色不得比網站角色多出權力', () => {
  it('0085 guard_property_source：帶來源申請建立物件（網站與種子都被擋，42501）', async () => {
    await kit.seedBase();
    const unit = await kit.seedUnit({ established: true, ownerHolds: true });
    const requestId = await kit.seedRequest('accepted', [unit.unitId]);
    const { site, seed } = await bothIdentities((attempt) =>
      withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, async (tx) => {
        const ownUnit = newUlid();
        await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), ownUnit, `業者自己的物件${attempt}`]);
        await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, 'n', 'a', $4)`, [newUlid(), practiceOrg, ownUnit, requestId]);
      }),
    );
    expect(site).toMatchObject({ code: '42501', message: expect.stringMatching(/有來源的物件只能在接受申請時建立/) });
    expect(seed).toEqual(site);
  });

  it('0030 guard_property_origin：指向別人的租賃單位建立物件（網站與種子都被擋，23503，與單位不存在相同）', async () => {
    await kit.seedBase();
    const unit = await kit.seedUnit({ established: true, ownerHolds: true });
    const { site, seed } = await bothIdentities(() =>
      withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, (tx) =>
        tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, 'n', 'a')`, [newUlid(), practiceOrg, unit.unitId]),
      ),
    );
    expect(site).toMatchObject({ code: '23503', message: expect.stringMatching(/properties_rental_unit_id_fkey/) });
    expect(seed).toEqual(site);
  });

  it('0120 forbid_direct_org_form_insert：新增組織時直接帶型態（網站與種子都被擋，42501）', async () => {
    await kit.seedBase();
    const { site, seed } = await bothIdentities(() =>
      withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, (tx) =>
        tx.query(`INSERT INTO control.orgs (id, name, org_form) VALUES ($1, '新', 'individual')`, [newUlid()]),
      ),
    );
    expect(site).toMatchObject({ code: '42501', message: expect.stringMatching(/組織型態只經 registry.assign_org_form 寫入/) });
    expect(seed).toEqual(site);
  });

  it('0310 case_links_guard：直接寫仲介成交的前提關係（網站與種子都被擋，42501）', async () => {
    const [orgA] = [newUlid()];
    await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲')`, [orgA]));
    const newCase = async (tx: OrgTx, caseKind: string) => {
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, current_setting('app.org_id', true), $2, 'draft', $3, '案件')`,
        [id, caseKind, caseKind === 'lease' ? 'managed' : null],
      );
      return id;
    };
    const ids = await withTx({ kind: 'org', orgId: orgA }, async (tx) => ({ lease: await newCase(tx, 'lease'), letting: await newCase(tx, 'letting_mandate') }));
    const { site, seed } = await bothIdentities(() => withTx({ kind: 'org', orgId: orgA }, (tx) => tx.query(LINK_CASE_SQL, [ids.lease, 'brokered_under', ids.letting])));
    expect(site).toMatchObject({ code: '42501', message: expect.stringMatching(/只由平台帶入/) });
    expect(seed).toEqual(site);
  });
});
