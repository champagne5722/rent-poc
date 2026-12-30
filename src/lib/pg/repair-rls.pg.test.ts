import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgDriver } from './drivers';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// 修繕紀錄的讀取政策、觸發器與併發，在真實 PostgreSQL 上的行為（MIL-133，migration 0110_inspections_and_repairs）。
// PGlite 的完整案例在 repair-schema.test.ts。這裡驗證三件在真實 PostgreSQL 才可靠的事：
// 1. 承租人（party 脈絡）讀得到紀錄與照片，讀不到內部備註。連線池只開少數條時，政策函式的防遞迴旗標不外洩。
// 2. 完成與寫照片同時發生：照片的觸發器用 FOR SHARE 讀父列，後到的交易等前一個提交後重新檢查狀態，完成之後不會多一張照片。
// 3. 兩個交易同時完成同一筆紀錄：只有一個成功，另一個被「已完成不得修改」的觸發器擋下。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('修繕紀錄的政策與觸發器（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const orgA = newUlid();
  const orgB = newUlid();
  const caseA = newUlid();
  const lessor = newUlid();
  const lessee1 = newUlid();
  const lessee2 = newUlid();
  const owner = newUlid();
  const stranger = newUlid();

  const countAs = async (partyId: string, table: string) => {
    const { rows } = await withTx({ kind: 'party', partyId }, (tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`));
    return rows[0].n;
  };
  const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA }, fn);

  const repairIn = async (caseId: string): Promise<string> => {
    const id = newUlid();
    await inA((tx) =>
      tx.query(
        `INSERT INTO org.repair_records (id, org_id, case_id, reporter_party_id, reporter_relation, description, created_by_party_id)
         VALUES ($1, $2, $3, $4, 'lessee', '漏水', $4)`,
        [id, orgA, caseId, lessee1],
      ),
    );
    return id;
  };

  const photoSql = `INSERT INTO org.repair_photos (id, org_id, case_id, record_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
                    VALUES ($1, $2, $3, $4, $5, $6, 'image/jpeg', 10, 'a.jpg', $7)`;
  const completeSql = `UPDATE org.repair_records SET state = 'completed', completed_at = now(), completed_on = (now() AT TIME ZONE 'Asia/Taipei')::date, cost = 0, payer = 'lessor' WHERE id = $1`;

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 4);
    withTx = createWithTx(pgDriver(dbh.pool));
    const o = dbh.owner;
    await o.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A'), ($2, 'B')`, [orgA, orgB]);
    for (const [id, email] of [
      [lessor, 'lessor-r@example.com'],
      [lessee1, 'lessee1-r@example.com'],
      [lessee2, 'lessee2-r@example.com'],
      [owner, 'owner-r@example.com'],
      [stranger, 'stranger-r@example.com'],
    ]) {
      await o.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, 'x')`, [id, email]);
    }
    // 代管的租賃案件：出租人是屋主本人。自管租賃的出租人是主辦組織自己的人，不是組織成員時成員列不算數（migration 0610）
    await o.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type) VALUES ($1, $2, 'lease', 'active', 'managed')`, [caseA, orgA]);
    for (const [party, relation] of [
      [lessor, 'lessor'],
      [lessee1, 'lessee'],
      [lessee2, 'co_lessee'],
      [owner, 'owner'],
    ]) {
      await o.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), orgA, caseA, party, relation]);
    }
  }, 120_000);

  afterAll(async () => {
    await dbh?.close();
  });

  it('出租人讀得到紀錄、照片與內部備註。承租人與共同承租人讀不到內部備註。所有權人與外人什麼都讀不到', async () => {
    const id = await repairIn(caseA);
    await inA((tx) => tx.query(photoSql, [newUlid(), orgA, caseA, id, `org/${orgA}/repair/${id}/p1.jpg`, 'a'.repeat(64), lessee1]));
    await inA((tx) => tx.query(`INSERT INTO org.repair_internal_notes (id, org_id, case_id, record_id, author_party_id, body) VALUES ($1, $2, $3, $4, $5, '內部')`, [newUlid(), orgA, caseA, id, lessor]));
    for (const party of [lessor, lessee1, lessee2]) {
      expect({ party, n: await countAs(party, 'org.repair_records') }).toEqual({ party, n: 1 });
      expect({ party, n: await countAs(party, 'org.repair_photos') }).toEqual({ party, n: 1 });
    }
    expect(await countAs(lessor, 'org.repair_internal_notes')).toBe(1);
    for (const party of [lessee1, lessee2, owner, stranger]) expect({ party, n: await countAs(party, 'org.repair_internal_notes') }).toEqual({ party, n: 0 });
    for (const party of [owner, stranger]) {
      expect({ party, n: await countAs(party, 'org.repair_records') }).toEqual({ party, n: 0 });
      expect({ party, n: await countAs(party, 'org.repair_photos') }).toEqual({ party, n: 0 });
    }
    // 別的組織讀不到
    expect((await withTx({ kind: 'org', orgId: orgB }, (tx) => tx.query(`SELECT 1 FROM org.repair_records`))).rows).toEqual([]);
  });

  it('完成與寫照片同時發生：先完成的贏，照片被擋下，完成之後沒有多出的照片', async () => {
    const id = await repairIn(caseA);
    const c1 = await dbh.pool.connect();
    const c2 = await dbh.pool.connect();
    try {
      for (const c of [c1, c2]) {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.org_id', $1, true)`, [orgA]);
      }
      await c1.query(completeSql, [id]);
      const insert = c2.query(photoSql, [newUlid(), orgA, caseA, id, `org/${orgA}/repair/${id}/race.jpg`, 'd'.repeat(64), lessor]).then(
        () => 'inserted',
        (error: Error) => error.message,
      );
      // 照片的觸發器在等完成的交易。給它一點時間卡住，再提交完成
      await new Promise((resolve) => setTimeout(resolve, 300));
      await c1.query('COMMIT');
      expect(await insert).toMatch(/已完成或已取消的修繕紀錄不得新增照片/);
      await c2.query('ROLLBACK');
    } finally {
      c1.release();
      c2.release();
    }
    const { rows } = await inA((tx) => tx.query(`SELECT 1 FROM org.repair_photos WHERE record_id = $1`, [id]));
    expect(rows).toEqual([]);
  });

  it('兩個交易同時完成同一筆紀錄：只有一個成功，另一個被觸發器擋下', async () => {
    const id = await repairIn(caseA);
    const run = async () => {
      const c = await dbh.pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.org_id', $1, true)`, [orgA]);
        await c.query(completeSql, [id]);
        await new Promise((resolve) => setTimeout(resolve, 200));
        await c.query('COMMIT');
        return 'ok';
      } catch (error) {
        await c.query('ROLLBACK');
        return (error as Error).message;
      } finally {
        c.release();
      }
    };
    const results = await Promise.all([run(), run()]);
    expect(results.filter((r) => r === 'ok')).toHaveLength(1);
    expect(results.find((r) => r !== 'ok')).toMatch(/已完成或已取消的修繕紀錄不得修改/);
    const { rows } = await inA((tx) => tx.query<{ state: string }>(`SELECT state FROM org.repair_records WHERE id = $1`, [id]));
    expect(rows[0].state).toBe('completed');
  });

  it('紀錄刪不掉，清空表被拒', async () => {
    const id = await repairIn(caseA);
    await expect(inA((tx) => tx.query(`DELETE FROM org.repair_records WHERE id = $1`, [id]))).rejects.toThrow(/至少保存 5 年，不得刪除/);
    await expect(inA((tx) => tx.query(`TRUNCATE org.repair_records`))).rejects.toThrow(/permission denied|至少保存 5 年/);
  });
});
