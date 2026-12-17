import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgDriver } from './drivers';
import { keyAndEstablishPg } from './established-test-kit';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-222：物件成立之前，分租單位與設備被擋下，在真實 PostgreSQL 上驗證（migration 0030_properties）。
// 真實的 app_rw 角色與真實的 RLS。PGlite 的完整案例在 property-build-gate.test.ts，這裡驗證兩件 PGlite 不保證的事：
// 自訂的 SQLSTATE（PE001）經真實驅動原樣送到呼叫端，以及內部函式對真實的 app_rw 沒有執行權。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('物件成立前的閘（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const orgA = newUlid();
  const orgB = newUlid();

  const inOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>): Promise<T> => withTx({ kind: 'org', orgId }, fn);

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 4);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '甲', 'owner'), ($2, '乙', 'owner')`, [orgA, orgB]);
  });

  afterAll(async () => {
    await dbh?.close();
  });

  /** 登錄申請：待驗證錨點加 0000 單位加物件列，回傳錨點與單位 ID。 */
  async function register(orgId: string): Promise<{ anchorId: string; unitId: string; propertyId: string }> {
    const anchorId = newUlid();
    const unitId = newUlid();
    const propertyId = newUlid();
    await inOrg(orgId, async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '某地址']);
      await tx.query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, $4, $5)', [propertyId, orgId, unitId, '物件', '某地址']);
    });
    return { anchorId, unitId, propertyId };
  }

  const establish = (orgId: string, anchorId: string) => keyAndEstablishPg(dbh.owner, withTx, orgId, anchorId);

  const failureCode = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (error) {
      return (error as { code?: string }).code;
    }
    return null;
  };

  const addSublet = (orgId: string, sourceUnitId: string) =>
    inOrg(orgId, (tx) => tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [sourceUnitId, newUlid(), '301']));

  it('申請階段：直接呼叫 create_sublet_unit 與直接寫設備，都是 PE001', async () => {
    const whole = await register(orgA);
    expect(await failureCode(() => addSublet(orgA, whole.unitId))).toBe('PE001');
    const setEquipment = () =>
      inOrg(orgA, (tx) => tx.query(`UPDATE org.properties SET equipment = '[{"name":"冷氣","quantity":1}]'::jsonb WHERE id = $1`, [whole.propertyId]));
    expect(await failureCode(setEquipment)).toBe('PE001');
  });

  it('物件成立而且節點已核對：放行；別的組織仍然得到 P0002', async () => {
    const whole = await register(orgA);
    await establish(orgA, whole.anchorId);
    const created = await addSublet(orgA, whole.unitId);
    expect((created.rows[0] as { suffix: string }).suffix).toBe('0001');
    await inOrg(orgA, (tx) => tx.query(`UPDATE org.properties SET equipment = '[{"name":"冷氣","quantity":1}]'::jsonb WHERE id = $1`, [whole.propertyId]));
    expect(await failureCode(() => addSublet(orgB, whole.unitId))).toBe('P0002');
  });

  it('所有權已變更：函式與設備都被擋下', async () => {
    const whole = await register(orgA);
    await establish(orgA, whole.anchorId);
    await dbh.owner.query(`SELECT set_config('app.org_id', $1, false)`, [orgA]);
    try {
      await dbh.owner.query(`UPDATE org.ownership_nodes SET status = 'lapsed', status_changed_at = now() WHERE anchor_id = $1 AND org_id = $2`, [whole.anchorId, orgA]);
    } finally {
      await dbh.owner.query(`SELECT set_config('app.org_id', '', false)`);
    }
    expect(await failureCode(() => addSublet(orgA, whole.unitId))).toBe('PE001');
    const setEquipment = () =>
      inOrg(orgA, (tx) => tx.query(`UPDATE org.properties SET equipment = '[{"name":"冷氣","quantity":1}]'::jsonb WHERE id = $1`, [whole.propertyId]));
    expect(await failureCode(setEquipment)).toBe('PE001');
  });

  it('所有權已變更：整戶的名稱不能改，封存仍可；rental_unit_id 改成未成立物件的分租單位被擋', async () => {
    const whole = await register(orgA);
    await establish(orgA, whole.anchorId);
    const other = await register(orgA);
    const subletUnit = newUlid();
    await dbh.owner.query(`INSERT INTO registry.rental_units (id, anchor_id, suffix, label, unit_type, status, created_by_org) VALUES ($1, $2, '0001', '301', 'sublet', 'active', $3)`, [subletUnit, other.anchorId, orgA]);
    const moveToSublet = () => inOrg(orgA, (tx) => tx.query('UPDATE org.properties SET rental_unit_id = $2 WHERE id = $1', [whole.propertyId, subletUnit]));
    expect(await failureCode(moveToSublet)).toBe('PE001');
    await dbh.owner.query(`SELECT set_config('app.org_id', $1, false)`, [orgA]);
    try {
      await dbh.owner.query(`UPDATE org.ownership_nodes SET status = 'lapsed', status_changed_at = now() WHERE anchor_id = $1 AND org_id = $2`, [whole.anchorId, orgA]);
    } finally {
      await dbh.owner.query(`SELECT set_config('app.org_id', '', false)`);
    }
    const rename = () => inOrg(orgA, (tx) => tx.query(`UPDATE org.properties SET name = '不能改' WHERE id = $1`, [whole.propertyId]));
    expect(await failureCode(rename)).toBe('PE001');
    await inOrg(orgA, (tx) => tx.query('UPDATE org.properties SET archived_at = now() WHERE id = $1', [whole.propertyId]));
  });

  it('org_established_on 是內部函式：真實的 app_rw 沒有執行權', async () => {
    const whole = await register(orgA);
    const call = () => inOrg(orgA, (tx) => tx.query('SELECT registry.org_established_on($1, $2)', [orgA, whole.anchorId]));
    expect(await failureCode(call)).toBe('42501');
  });
});
