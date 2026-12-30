import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgDriver } from './drivers';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// 入住點交的讀取政策、觸發器與併發，在真實 PostgreSQL 上的行為（MIL-135，migration 0110_inspections_and_repairs）。
// PGlite 的完整案例在 inspection-schema.test.ts。這裡驗證三件在真實 PostgreSQL 才可靠的事：
// 1. 承租人（party 脈絡）看不到草稿，送出後看得到。連線池只開 1 條時，政策函式的防遞迴旗標不外洩。
// 2. 承租人確認的觸發器：只有案件目前有效的承租人能確認，全部確認才能標為已確認。
// 3. 送出與寫照片同時發生：照片的觸發器用 FOR SHARE 讀父列，後到的交易等前一個提交後重新檢查狀態，不會在送出後多一張照片。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('入住點交的政策與觸發器（真實 PostgreSQL）', () => {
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

  const makeCase = async (): Promise<string> => {
    const id = newUlid();
    // 代管的租賃案件：出租人是屋主本人。自管租賃的出租人是主辦組織自己的人，不是組織成員時成員列不算數（migration 0610）
    await dbh.owner.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type) VALUES ($1, $2, 'lease', 'active', 'managed')`, [id, orgA]);
    for (const [party, relation] of [
      [lessor, 'lessor'],
      [lessee1, 'lessee'],
      [lessee2, 'co_lessee'],
      [owner, 'owner'],
    ]) {
      await dbh.owner.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), orgA, id, party, relation]);
    }
    return id;
  };

  const recordIn = async (caseId: string): Promise<string> => {
    const id = newUlid();
    await dbh.owner.query(`INSERT INTO org.inspection_records (id, org_id, case_id, kind, created_by_party_id) VALUES ($1, $2, $3, 'move_in', $4)`, [id, orgA, caseId, lessor]);
    return id;
  };

  const submit = (id: string) =>
    inA((tx) => tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [id, lessor]));

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 4);
    withTx = createWithTx(pgDriver(dbh.pool));
    const o = dbh.owner;
    await o.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A'), ($2, 'B')`, [orgA, orgB]);
    for (const [id, email] of [
      [lessor, 'lessor@example.com'],
      [lessee1, 'lessee1@example.com'],
      [lessee2, 'lessee2@example.com'],
      [owner, 'owner@example.com'],
      [stranger, 'stranger@example.com'],
    ]) {
      await o.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, 'x')`, [id, email]);
    }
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

  it('草稿：出租人讀得到，承租人、共同承租人、所有權人、外人都讀不到；送出後承租人讀得到，所有權人仍讀不到', async () => {
    const id = await recordIn(caseA);
    expect(await countAs(lessor, 'org.inspection_records')).toBe(1);
    for (const party of [lessee1, lessee2, owner, stranger]) expect({ party, n: await countAs(party, 'org.inspection_records') }).toEqual({ party, n: 0 });
    await submit(id);
    for (const party of [lessor, lessee1, lessee2]) expect({ party, n: await countAs(party, 'org.inspection_records') }).toEqual({ party, n: 1 });
    for (const party of [owner, stranger]) expect({ party, n: await countAs(party, 'org.inspection_records') }).toEqual({ party, n: 0 });
  });

  it('承租人確認：外人與出租人寫不進確認列，兩位承租人都確認才能標為已確認', async () => {
    const caseId = await makeCase();
    const id = await recordIn(caseId);
    await submit(id);
    const confirm = (party: string, relation: string) =>
      // 確認列的寫入者必須是承租人本人（migration 0341）：以這位承租人為行為者寫入
      withTx({ kind: 'org', orgId: orgA, partyId: party }, (tx) =>
        tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, $6)`, [newUlid(), orgA, caseId, id, party, relation]),
      );
    const complete = () => inA((tx) => tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [id]));
    await expect(confirm(stranger, 'lessee')).rejects.toThrow(/只有案件目前有效的承租人/);
    await expect(confirm(lessor, 'lessee')).rejects.toThrow(/只有案件目前有效的承租人/);
    await confirm(lessee1, 'lessee');
    await expect(complete()).rejects.toThrow(/尚有承租人未確認/);
    await confirm(lessee2, 'co_lessee');
    await complete();
    await expect(inA((tx) => tx.query(`UPDATE org.inspection_records SET note = '偷改' WHERE id = $1`, [id]))).rejects.toThrow(/送出後內容不得修改/);
  });

  it('送出與寫照片同時發生：先送出的贏，照片被擋下', async () => {
    const caseId = await makeCase();
    const id = await recordIn(caseId);
    const c1 = await dbh.pool.connect();
    const c2 = await dbh.pool.connect();
    try {
      for (const c of [c1, c2]) {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.org_id', $1, true)`, [orgA]);
      }
      await c1.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [id, lessor]);
      const insert = c2
        .query(
          `INSERT INTO org.inspection_photos (id, org_id, case_id, record_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
           VALUES ($1, $2, $3, $4, $5, $6, 'image/jpeg', 10, 'a.jpg', $7)`,
          [newUlid(), orgA, caseId, id, `org/${orgA}/inspection/${id}/race.jpg`, 'd'.repeat(64), lessor],
        )
        .then(
          () => 'inserted',
          (error: Error) => error.message,
        );
      // 照片的觸發器在等送出的交易。給它一點時間卡住，再提交送出
      await new Promise((resolve) => setTimeout(resolve, 300));
      await c1.query('COMMIT');
      expect(await insert).toMatch(/送出後不得新增或刪除照片/);
      await c2.query('ROLLBACK');
    } finally {
      c1.release();
      c2.release();
    }
    const { rows } = await inA((tx) => tx.query(`SELECT 1 FROM org.inspection_photos WHERE record_id = $1`, [id]));
    expect(rows).toEqual([]);
  });

  it('兩位承租人同時確認：最後一筆交易看得到另一位的確認，只有一筆把紀錄標為已確認', async () => {
    const caseId = await makeCase();
    const id = await recordIn(caseId);
    await submit(id);
    const run = async (party: string, relation: string) => {
      const c = await dbh.pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.org_id', $1, true)`, [orgA]);
        await c.query(`SELECT set_config('app.party_id', $1, true)`, [party]);
        // 與 repository 相同：先鎖紀錄，再寫確認，最後檢查是否全部確認
        await c.query(`SELECT 1 FROM org.inspection_records WHERE id = $1 FOR UPDATE`, [id]);
        await c.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, $6)`, [newUlid(), orgA, caseId, id, party, relation]);
        const { rows } = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.inspection_confirmations WHERE record_id = $1`, [id]);
        if (rows[0].n === 2) await c.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [id]);
        await c.query('COMMIT');
      } catch (error) {
        await c.query('ROLLBACK');
        throw error;
      } finally {
        c.release();
      }
    };
    await Promise.all([run(lessee1, 'lessee'), run(lessee2, 'co_lessee')]);
    const { rows } = await inA((tx) => tx.query<{ state: string }>(`SELECT state FROM org.inspection_records WHERE id = $1`, [id]));
    expect(rows[0].state).toBe('confirmed');
  });
});
