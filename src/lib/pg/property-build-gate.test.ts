import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from './drivers';
import { keyAndEstablish } from './established-test-kit';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-222 資料段：物件成立之前，分租單位與設備被擋下，資料庫這一層（migration 0091）。
// 連線是 PGlite 的 app_rw，RLS 生效。要看 registry 的列、改節點狀態時才換成 app_owner。
//
// 分四組：
//   1. 判定：registry.org_established_on 只有內部能呼叫。submittable_unit_ids 換成它之後，結果與 0090 的條件逐列相同。
//   2. registry.create_sublet_unit：直接呼叫函式的四種狀態。
//   3. 觸發器 org.properties：直接寫物件列時，設備與分租單位同樣被擋。
//   4. 結構守門：參照 org.properties 的表有固定的清單，新增照片之類的表時必須在這裡決定有沒有閘。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;
const orgA = newUlid();
const orgB = newUlid();

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  await asRole(db, 'app_owner', () =>
    db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, 'A', 'owner'), ($2, 'B', 'owner')`, [orgA, orgB]),
  );
});

interface Whole {
  anchorId: string;
  unitId: string;
  propertyId: string;
}

const inOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>): Promise<T> => withTx({ kind: 'org', orgId }, fn);

const insertProperty = (tx: OrgTx, orgId: string, unitId: string, equipment = '[]') => {
  const id = newUlid();
  return tx
    .query('INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, equipment) VALUES ($1, $2, $3, $4, $5, $6::jsonb)', [id, orgId, unitId, '物件', '某地址', equipment])
    .then(() => id);
};

/**
 * 在別人的單位上放一列自己的物件列，模擬舊資料或維運的寫入。app_rw 不能這樣寫：
 * 0101 的觸發器 properties_a_origin_guard 要求單位是自己建的。這裡改用 app_owner 進入組織脈絡寫入。
 */
const plantProperty = (orgId: string, unitId: string): Promise<string> =>
  asRole(db, 'app_owner', async () => {
    const id = newUlid();
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      await db.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '物件', '某地址')`, [id, orgId, unitId]);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
    return id;
  });

/** 登錄申請：待驗證錨點加 0000 單位加物件列。 */
const registerWhole = (orgId: string): Promise<Whole> =>
  inOrg(orgId, async (tx) => {
    const anchorId = newUlid();
    const unitId = newUlid();
    await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [anchorId, unitId, '某地址']);
    return { anchorId, unitId, propertyId: await insertProperty(tx, orgId, unitId) };
  });

/** 物件已成立，而且組織自己的節點已核對。 */
const establishedWhole = async (orgId: string): Promise<Whole> => {
  const whole = await registerWhole(orgId);
  await keyAndEstablish(db, withTx, orgId, whole.anchorId);
  return whole;
};

/** 以 app_owner 改節點的狀態（合法的轉移）。 */
const setNode = (orgId: string, anchorId: string, status: 'lapsed' | 'failed') =>
  asRole(db, 'app_owner', async () => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      await db.query(
        status === 'lapsed'
          ? `UPDATE org.ownership_nodes SET status = 'lapsed', status_changed_at = now() WHERE org_id = $1 AND anchor_id = $2`
          : `UPDATE org.ownership_nodes SET status = 'failed', key_match = false, holder_match = true, holder_masked = '王○明', checked_at = now() WHERE org_id = $1 AND anchor_id = $2`,
        [orgId, anchorId],
      );
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

/** 以組織身分登記的節點（待驗證，app_rw 能新增）。 */
const pendingNode = (orgId: string, anchorId: string) =>
  inOrg(orgId, (tx) => tx.query('INSERT INTO org.ownership_nodes (id, org_id, anchor_id) VALUES ($1, $2, $3)', [newUlid(), orgId, anchorId]));

const failure = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string };
    return { code, message };
  }
  return null;
};

const addSublet = (orgId: string, sourceUnitId: string, label = '301') =>
  inOrg(orgId, async (tx) => {
    const unitId = newUlid();
    await tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [sourceUnitId, unitId, label]);
    return unitId;
  });

const owner = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  asRole(db, 'app_owner', async () => (await db.query<T>(sql, params)).rows);

const unitCount = async () => (await owner<{ n: number }>('SELECT count(*)::int AS n FROM registry.rental_units'))[0].n;

describe('判定：registry.org_established_on 與 submittable_unit_ids', () => {
  it('org_established_on 是內部函式：app_rw 不能直接呼叫', async () => {
    const whole = await establishedWhole(orgA);
    await expect(inOrg(orgA, (tx) => tx.query('SELECT registry.org_established_on($1, $2)', [orgA, whole.anchorId]))).rejects.toThrow(/permission denied/);
  });

  it('六種狀態：只有「已成立而且自己的節點已核對」放行，與 0090 的條件逐列相同', async () => {
    // a 沒有節點的申請，b 核對中，c 已成立並已核對，d 已成立但節點已失效，e 別人成立的物件（我沒有節點），f 核對沒通過
    const a = await registerWhole(orgA);
    const b = await registerWhole(orgA);
    await pendingNode(orgA, b.anchorId);
    const c = await establishedWhole(orgA);
    const d = await establishedWhole(orgA);
    await setNode(orgA, d.anchorId, 'lapsed');
    const e = await establishedWhole(orgB);
    await plantProperty(orgA, e.unitId);
    const f = await registerWhole(orgA);
    await pendingNode(orgA, f.anchorId);
    await setNode(orgA, f.anchorId, 'failed');

    const now = (await inOrg(orgA, (tx) => tx.query<{ submittable_unit_ids: string }>('SELECT * FROM registry.submittable_unit_ids(NULL)'))).rows.map((r) => r.submittable_unit_ids).sort();
    // 0090 的條件原文：錨點已成立，而且呼叫者自己的節點是已核對。用 app_owner 在組織脈絡下逐列算
    const legacy = await asRole(db, 'app_owner', async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgA]);
      try {
        return (
          await db.query<{ id: string }>(
            `SELECT DISTINCT p.rental_unit_id AS id FROM org.properties p JOIN registry.rental_units ru ON ru.id = p.rental_unit_id
              WHERE p.archived_at IS NULL AND registry.anchor_established(ru.anchor_id)
                AND EXISTS (SELECT 1 FROM org.ownership_nodes n WHERE n.anchor_id = ru.anchor_id AND n.org_id = $1 AND n.status = 'verified')`,
            [orgA],
          )
        ).rows
          .map((r) => r.id)
          .sort();
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    expect(now).toEqual(legacy);
    expect(now).toEqual([c.unitId]);
    for (const other of [a, b, d, e, f]) expect(now).not.toContain(other.unitId);
  });

  it('封存的物件列不在 submittable_unit_ids 裡，沒有組織脈絡被拒', async () => {
    const whole = await establishedWhole(orgA);
    await inOrg(orgA, (tx) => tx.query('UPDATE org.properties SET archived_at = now() WHERE id = $1', [whole.propertyId]));
    const ids = (await inOrg(orgA, (tx) => tx.query('SELECT * FROM registry.submittable_unit_ids(NULL)'))).rows;
    expect(ids).toEqual([]);
    await expect(db.query('SELECT * FROM registry.submittable_unit_ids(NULL)')).rejects.toMatchObject({ code: '42501' });
  });
});

describe('registry.create_sublet_unit：直接呼叫', () => {
  it('申請階段（沒有節點）：丟 PE001，什麼都沒建', async () => {
    const whole = await registerWhole(orgA);
    const before = await unitCount();
    expect((await failure(() => addSublet(orgA, whole.unitId)))?.code).toBe('PE001');
    expect(await unitCount()).toBe(before);
  });

  it('核對中、核對沒通過：丟 PE001', async () => {
    const pending = await registerWhole(orgA);
    await pendingNode(orgA, pending.anchorId);
    expect((await failure(() => addSublet(orgA, pending.unitId)))?.code).toBe('PE001');

    const failed = await registerWhole(orgA);
    await pendingNode(orgA, failed.anchorId);
    await setNode(orgA, failed.anchorId, 'failed');
    expect((await failure(() => addSublet(orgA, failed.unitId)))?.code).toBe('PE001');
  });

  it('物件已成立而且節點已核對：放行', async () => {
    const whole = await establishedWhole(orgA);
    const unitId = await addSublet(orgA, whole.unitId);
    const rows = await owner<{ suffix: string }>('SELECT suffix FROM registry.rental_units WHERE id = $1', [unitId]);
    expect(rows).toEqual([{ suffix: '0001' }]);
  });

  it('所有權已變更（節點已失效）：丟 PE001', async () => {
    const whole = await establishedWhole(orgA);
    await addSublet(orgA, whole.unitId);
    await setNode(orgA, whole.anchorId, 'lapsed');
    expect((await failure(() => addSublet(orgA, whole.unitId, '302')))?.code).toBe('PE001');
    expect(await unitCount()).toBe(2);
  });

  it('別人成立的物件：我有物件列但沒有已核對的節點，丟 PE001', async () => {
    const theirs = await establishedWhole(orgB);
    await plantProperty(orgA, theirs.unitId);
    expect((await failure(() => addSublet(orgA, theirs.unitId)))?.code).toBe('PE001');
  });

  it('別的組織：別人的單位與不存在的單位得到相同的 P0002，閘不能用來探測', async () => {
    const whole = await registerWhole(orgA);
    const established = await establishedWhole(orgA);
    const probe = (unitId: string) => failure(() => addSublet(orgB, unitId));
    const missing = await probe(newUlid());
    expect(await probe(whole.unitId)).toEqual(missing);
    expect(await probe(established.unitId)).toEqual(missing);
    expect(missing?.code).toBe('P0002');
  });
});

describe('觸發器 org.properties：直接寫物件列', () => {
  /** 在申請階段的錨點下，由 app_owner 直接塞一個分租單位（繞過函式），讓觸發器單獨受測。 */
  const looseSubletUnit = async (anchorId: string, createdBy: string = orgA): Promise<string> => {
    const unitId = newUlid();
    await owner(
      `INSERT INTO registry.rental_units (id, anchor_id, suffix, label, unit_type, status, created_by_org) VALUES ($1, $2, '0001', '301', 'sublet', 'active', $3)`,
      [unitId, anchorId, createdBy],
    );
    return unitId;
  };

  it('申請階段：INSERT 帶設備被擋，不帶設備的整戶物件列照常新增', async () => {
    const whole = await registerWhole(orgA);
    const other = newUlid();
    await inOrg(orgA, (tx) => tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), other, '另一個地址']));
    expect((await failure(() => inOrg(orgA, (tx) => insertProperty(tx, orgA, other, '[{"name":"冷氣","quantity":1}]'))))?.code).toBe('PE001');
    await inOrg(orgA, (tx) => insertProperty(tx, orgA, other));
    expect(whole.propertyId).toBeTruthy();
  });

  it('申請階段：UPDATE 設備被擋，更新名稱、地址、封存不受影響', async () => {
    const whole = await registerWhole(orgA);
    const setEquipment = () => inOrg(orgA, (tx) => tx.query(`UPDATE org.properties SET equipment = '[{"name":"冷氣","quantity":2}]'::jsonb WHERE id = $1`, [whole.propertyId]));
    expect((await failure(setEquipment))?.code).toBe('PE001');
    await inOrg(orgA, (tx) => tx.query(`UPDATE org.properties SET name = '改名', address = '新地址', note = '備註' WHERE id = $1`, [whole.propertyId]));
    await inOrg(orgA, (tx) => tx.query('UPDATE org.properties SET archived_at = now() WHERE id = $1', [whole.propertyId]));
    const rows = (await inOrg(orgA, (tx) => tx.query<{ equipment: unknown; name: string }>('SELECT equipment, name FROM org.properties WHERE id = $1', [whole.propertyId]))).rows;
    expect(rows).toEqual([{ equipment: [], name: '改名' }]);
  });

  it('申請階段：INSERT 指向分租單位的物件列被擋', async () => {
    const whole = await registerWhole(orgA);
    const unitId = await looseSubletUnit(whole.anchorId);
    expect((await failure(() => inOrg(orgA, (tx) => insertProperty(tx, orgA, unitId))))?.code).toBe('PE001');
  });

  it('物件成立之後：設備與分租單位的物件列都能寫', async () => {
    const whole = await establishedWhole(orgA);
    await inOrg(orgA, (tx) => tx.query(`UPDATE org.properties SET equipment = '[{"name":"冷氣","quantity":2}]'::jsonb WHERE id = $1`, [whole.propertyId]));
    const unitId = await looseSubletUnit(whole.anchorId);
    const subProperty = await inOrg(orgA, (tx) => insertProperty(tx, orgA, unitId, '[{"name":"冷氣","quantity":1}]'));
    await inOrg(orgA, (tx) => tx.query(`UPDATE org.properties SET name = '三樓一號房' WHERE id = $1`, [subProperty]));
  });

  it('所有權已變更：設備、分租單位與整戶的名稱、地址等欄位都不能改，封存與 updated_at 仍可', async () => {
    const whole = await establishedWhole(orgA);
    const unitId = await looseSubletUnit(whole.anchorId);
    const subProperty = await inOrg(orgA, (tx) => insertProperty(tx, orgA, unitId));
    await setNode(orgA, whole.anchorId, 'lapsed');

    const code = (sql: string, id: string) => failure(() => inOrg(orgA, (tx) => tx.query(sql, [id]))).then((f) => f?.code);
    expect(await code(`UPDATE org.properties SET equipment = '[{"name":"冷氣","quantity":2}]'::jsonb WHERE id = $1`, whole.propertyId)).toBe('PE001');
    expect(await code(`UPDATE org.properties SET name = '不能改' WHERE id = $1`, subProperty)).toBe('PE001');
    for (const column of ["name = '整戶改名'", "address = '新地址'", "note = '備註'", "size = 12", "default_rent = 1", "type = '套房'"]) {
      expect(await code(`UPDATE org.properties SET ${column} WHERE id = $1`, whole.propertyId), column).toBe('PE001');
    }
    await inOrg(orgA, (tx) => tx.query('UPDATE org.properties SET updated_at = now() WHERE id = $1', [whole.propertyId]));
    await inOrg(orgA, (tx) => tx.query('UPDATE org.properties SET archived_at = now() WHERE id = $1', [whole.propertyId]));
    await inOrg(orgA, (tx) => tx.query('UPDATE org.properties SET archived_at = now() WHERE id = $1', [subProperty]));
  });

  it('所有權已變更之後重新送件（有了新的節點）：不再是所有權已變更，整戶的欄位能改', async () => {
    const whole = await establishedWhole(orgA);
    await setNode(orgA, whole.anchorId, 'lapsed');
    await pendingNode(orgA, whole.anchorId);
    await inOrg(orgA, (tx) => tx.query(`UPDATE org.properties SET name = '重新送件後改名' WHERE id = $1`, [whole.propertyId]));
  });

  it('登錄申請與被個案擋住的後來一方：整戶的名稱與地址能改（不是所有權已變更），設備不能', async () => {
    const application = await registerWhole(orgA);
    await inOrg(orgA, (tx) => tx.query(`UPDATE org.properties SET name = '改名', address = '新地址' WHERE id = $1`, [application.propertyId]));

    const theirs = await establishedWhole(orgB);
    const mine = await plantProperty(orgA, theirs.unitId);
    await pendingNode(orgA, theirs.anchorId);
    await inOrg(orgA, (tx) => tx.query(`UPDATE org.properties SET name = '後來一方改名' WHERE id = $1`, [mine]));
    expect((await failure(() => inOrg(orgA, (tx) => tx.query(`UPDATE org.properties SET equipment = '[{"name":"冷氣","quantity":2}]'::jsonb WHERE id = $1`, [mine]))))?.code).toBe('PE001');
  });

  it('只看自己的節點：別的組織所有權已變更，不影響我；我已變更，也不影響別的組織共用同一個單位的列', async () => {
    const whole = await establishedWhole(orgA);
    const bRow = await plantProperty(orgB, whole.unitId);
    await keyAndEstablish(db, withTx, orgB, whole.anchorId); // B 也有已核對的節點
    await setNode(orgB, whole.anchorId, 'lapsed');
    await inOrg(orgA, (tx) => tx.query(`UPDATE org.properties SET name = 'A 照常改名' WHERE id = $1`, [whole.propertyId]));
    expect((await failure(() => inOrg(orgB, (tx) => tx.query(`UPDATE org.properties SET name = 'B 不能改' WHERE id = $1`, [bRow]))))?.code).toBe('PE001');
  });

  describe('rental_unit_id 的改變', () => {
    it('app_rw 能直接改 rental_unit_id（沒有欄位限制），所以觸發器必須檢查', async () => {
      const a = await registerWhole(orgA);
      const b = await registerWhole(orgA);
      await inOrg(orgA, (tx) => tx.query('UPDATE org.properties SET rental_unit_id = $2 WHERE id = $1', [a.propertyId, b.unitId]));
      const rows = await inOrg(orgA, (tx) => tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [a.propertyId]));
      expect(rows.rows[0].rental_unit_id).toBe(b.unitId);
    });

    it('改成別的整戶單位：不需要閘（與既有行為相同）', async () => {
      const a = await registerWhole(orgA);
      const b = await establishedWhole(orgA);
      await inOrg(orgA, (tx) => tx.query('UPDATE org.properties SET rental_unit_id = $2 WHERE id = $1', [a.propertyId, b.unitId]));
    });

    it('改成還沒成立的物件下的分租單位：PE001', async () => {
      const application = await registerWhole(orgA);
      const target = await registerWhole(orgA);
      const sublet = await looseSubletUnit(target.anchorId);
      expect((await failure(() => inOrg(orgA, (tx) => tx.query('UPDATE org.properties SET rental_unit_id = $2 WHERE id = $1', [application.propertyId, sublet]))))?.code).toBe('PE001');
    });

    it('用已成立物件的列換到未成立物件的分租單位：看新單位所屬的錨點，PE001', async () => {
      const mine = await establishedWhole(orgA);
      const target = await registerWhole(orgA);
      const sublet = await looseSubletUnit(target.anchorId);
      expect((await failure(() => inOrg(orgA, (tx) => tx.query('UPDATE org.properties SET rental_unit_id = $2 WHERE id = $1', [mine.propertyId, sublet]))))?.code).toBe('PE001');
    });

    it('改成自己已成立而且節點已核對的物件下的分租單位：放行', async () => {
      const application = await registerWhole(orgA);
      const target = await establishedWhole(orgA);
      const sublet = await looseSubletUnit(target.anchorId);
      await inOrg(orgA, (tx) => tx.query('UPDATE org.properties SET rental_unit_id = $2 WHERE id = $1', [application.propertyId, sublet]));
    });

    it('改成別人成立的物件下的分租單位（我沒有已核對的節點）：PE001', async () => {
      const application = await registerWhole(orgA);
      const theirs = await establishedWhole(orgB);
      const sublet = await looseSubletUnit(theirs.anchorId);
      expect((await failure(() => inOrg(orgA, (tx) => tx.query('UPDATE org.properties SET rental_unit_id = $2 WHERE id = $1', [application.propertyId, sublet]))))?.code).toBe('PE001');
    });
  });

  it('別人成立的物件：我的節點還在核對，不能在上面寫設備', async () => {
    const theirs = await establishedWhole(orgB);
    const mine = await plantProperty(orgA, theirs.unitId);
    await pendingNode(orgA, theirs.anchorId);
    expect((await failure(() => inOrg(orgA, (tx) => tx.query(`UPDATE org.properties SET equipment = '[{"name":"冷氣","quantity":2}]'::jsonb WHERE id = $1`, [mine]))))?.code).toBe('PE001');
  });
});

describe('結構守門：誰參照 org.properties', () => {
  it('參照物件列的表有固定的清單。新增的表（例如物件照片）必須在這裡決定有沒有閘', async () => {
    const rows = await owner<{ child: string }>(
      `SELECT DISTINCT c.conrelid::regclass::text AS child FROM pg_constraint c
        WHERE c.contype = 'f' AND c.confrelid = 'org.properties'::regclass ORDER BY 1`,
    );
    // 目前沒有任何表存放設備、照片或分租單位的資料：設備是 org.properties 的欄位，分租單位是 registry.rental_units 加一列物件列。
    // 下面的表都是用物件的案件、合約與申請，不是物件的內容。新增照片表時，在這裡加一行並寫明閘在哪（觸發器或函式）。
    // org.listings（#760）是物件的招租廣告，不是物件的內容；閘在 route（物件已核對才能刊登，listingBlocked）。
    expect(rows.map((r) => r.child)).toEqual(['org.cases', 'org.contracts', 'org.listings']);
  });

  it('設備詞彙庫是組織層級的字典，不屬於任何物件：不受閘影響', async () => {
    const rows = await owner<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_constraint c WHERE c.contype = 'f' AND c.conrelid = 'org.equipment_vocabulary'::regclass AND c.confrelid = 'org.properties'::regclass`,
    );
    expect(rows[0].n).toBe(0);
  });
});
