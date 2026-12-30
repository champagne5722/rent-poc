import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgDriver } from './drivers';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// 退租點交的催告與視為完成，在真實 PostgreSQL 上的併發行為（MIL-136，migration 0110_inspections_and_repairs）。
// PGlite 的完整案例在 inspection-demand-schema.test.ts。這裡驗證三件在真實 PostgreSQL 才可靠的事：
// 1. 標記視為完成與承租人確認同時發生：觸發器用 FOR SHARE 讀父列，後到的交易等前一個提交後重新檢查狀態，不會同時有確認與視為完成。
// 2. 標記視為完成與新記一筆催告同時發生：不論誰先，結果都是「依據的催告是所定期限最晚的那一筆」或「點交已經不能記催告」。
// 3. 承租人（party 脈絡）讀得到對自己的催告，所有權人與外人讀不到。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。
// 資料庫的「今天」由 app_owner 覆寫 org.inspection_today()，不碰系統時鐘。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('退租點交的催告與視為完成（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const orgA = newUlid();
  const lessor = newUlid();
  const lessee = newUlid();
  const owner = newUlid();
  const stranger = newUlid();

  const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA }, fn);

  /** 資料庫的今天往後撥 days 天。 */
  const advanceToday = (days: number) =>
    dbh.owner.query(
      `CREATE OR REPLACE FUNCTION org.inspection_today() RETURNS date LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$ SELECT (now() AT TIME ZONE 'Asia/Taipei')::date + ${days} $$`,
    );

  /** 送出的退租點交加一筆催告（所定期限是真實今天加 2 天）。 */
  async function pendingWithNotice(): Promise<{ caseId: string; id: string; noticeId: string }> {
    await advanceToday(0);
    const caseId = newUlid();
    // 代管的租賃案件：出租人是屋主本人。自管租賃的出租人是主辦組織自己的人，不是組織成員時成員列不算數（migration 0610）
    await dbh.owner.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type) VALUES ($1, $2, 'lease', 'move_out', 'managed')`, [caseId, orgA]);
    for (const [party, relation] of [
      [lessor, 'lessor'],
      [lessee, 'lessee'],
      [owner, 'owner'],
    ]) {
      await dbh.owner.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), orgA, caseId, party, relation]);
    }
    const id = newUlid();
    await dbh.owner.query(`INSERT INTO org.inspection_records (id, org_id, case_id, kind, created_by_party_id) VALUES ($1, $2, $3, 'move_out', $4)`, [id, orgA, caseId, lessor]);
    await inA((tx) =>
      tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [id, lessor]),
    );
    const noticeId = await insertNotice(caseId, id, 2);
    return { caseId, id, noticeId };
  }

  async function insertNotice(caseId: string, recordId: string, deadlineDays: number): Promise<string> {
    const noticeId = newUlid();
    await inA((tx) =>
      tx.query(
        `INSERT INTO org.inspection_demand_notices (id, org_id, case_id, record_id, noticed_on, deadline_on, method, content, recorded_by_party_id)
         VALUES ($1, $2, $3, $4, org.inspection_today(), org.inspection_today() + $5::int, 'email', '請會同點交', $6)`,
        [noticeId, orgA, caseId, recordId, deadlineDays, lessor],
      ),
    );
    return noticeId;
  }

  async function open(): Promise<PoolClient> {
    const c = await dbh.pool.connect();
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.org_id', $1, true)`, [orgA]);
    return c;
  }

  const deemSql = `UPDATE org.inspection_records SET state = 'deemed_completed', deemed_completed_at = now(), deemed_by_party_id = $2, deemed_notice_id = $3 WHERE id = $1`;
  const stateOf = async (id: string) => (await inA((tx) => tx.query<{ state: string }>(`SELECT state FROM org.inspection_records WHERE id = $1`, [id]))).rows[0].state;
  const pause = () => new Promise((resolve) => setTimeout(resolve, 300));

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 4);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A')`, [orgA]);
    for (const [id, email] of [
      [lessor, 'lessor@example.com'],
      [lessee, 'lessee@example.com'],
      [owner, 'owner@example.com'],
      [stranger, 'stranger@example.com'],
    ]) {
      await dbh.owner.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, 'x')`, [id, email]);
    }
  }, 120_000);

  afterAll(async () => {
    await dbh?.close();
  });

  it('承租人讀得到催告，所有權人與外人讀不到', async () => {
    await pendingWithNotice();
    const countAs = async (partyId: string) =>
      (await withTx({ kind: 'party', partyId }, (tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.inspection_demand_notices`))).rows[0].n;
    expect(await countAs(lessor)).toBeGreaterThan(0);
    expect(await countAs(lessee)).toBeGreaterThan(0);
    expect(await countAs(owner)).toBe(0);
    expect(await countAs(stranger)).toBe(0);
  });

  it('標記視為完成與承租人確認同時發生：先標記的贏，確認被擋下', async () => {
    const { caseId, id, noticeId } = await pendingWithNotice();
    await advanceToday(5);
    const c1 = await open();
    const c2 = await open();
    try {
      await c1.query(deemSql, [id, lessor, noticeId]);
      await c2.query(`SELECT set_config('app.party_id', $1, true)`, [lessee]); // 寫入者必須是承租人本人（0341）
      const confirm = c2
        .query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, 'lessee')`, [newUlid(), orgA, caseId, id, lessee])
        .then(
          () => 'inserted',
          (error: Error) => error.message,
        );
      await pause();
      await c1.query('COMMIT');
      expect(await confirm).toMatch(/不在待承租人確認/);
      await c2.query('ROLLBACK');
    } finally {
      c1.release();
      c2.release();
    }
    expect(await stateOf(id)).toBe('deemed_completed');
    const { rows } = await inA((tx) => tx.query(`SELECT 1 FROM org.inspection_confirmations WHERE record_id = $1`, [id]));
    expect(rows).toEqual([]);
  });

  it('承租人先確認、出租方後標記：確認完成後不能再視為完成', async () => {
    const { caseId, id, noticeId } = await pendingWithNotice();
    await advanceToday(5);
    const c1 = await open();
    const c2 = await open();
    try {
      await c1.query(`SELECT set_config('app.party_id', $1, true)`, [lessee]); // 寫入者必須是承租人本人（0341）
      await c1.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, 'lessee')`, [newUlid(), orgA, caseId, id, lessee]);
      await c1.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [id]);
      const deem = c2.query(deemSql, [id, lessor, noticeId]).then(
        () => 'updated',
        (error: Error) => error.message,
      );
      await pause();
      await c1.query('COMMIT');
      expect(await deem).toMatch(/已確認的點交紀錄不得修改|全部承租人已確認/);
      await c2.query('ROLLBACK');
    } finally {
      c1.release();
      c2.release();
    }
    expect(await stateOf(id)).toBe('confirmed');
  });

  it('標記視為完成與新記催告同時發生：標記先提交，新催告被擋下', async () => {
    const { caseId, id, noticeId } = await pendingWithNotice();
    await advanceToday(5);
    const c1 = await open();
    const c2 = await open();
    try {
      await c1.query(deemSql, [id, lessor, noticeId]);
      const insert = c2
        .query(
          `INSERT INTO org.inspection_demand_notices (id, org_id, case_id, record_id, noticed_on, deadline_on, method, content, recorded_by_party_id)
           VALUES ($1, $2, $3, $4, org.inspection_today(), org.inspection_today() + 10, 'email', '延長期限', $5)`,
          [newUlid(), orgA, caseId, id, lessor],
        )
        .then(
          () => 'inserted',
          (error: Error) => error.message,
        );
      await pause();
      await c1.query('COMMIT');
      expect(await insert).toMatch(/不在待承租人確認/);
      await c2.query('ROLLBACK');
    } finally {
      c1.release();
      c2.release();
    }
  });

  it('新記催告先提交、標記後做：標記依據的不是最晚的那一筆，被擋下', async () => {
    const { caseId, id, noticeId } = await pendingWithNotice();
    await advanceToday(5);
    const c1 = await open();
    const c2 = await open();
    try {
      await c1.query(
        `INSERT INTO org.inspection_demand_notices (id, org_id, case_id, record_id, noticed_on, deadline_on, method, content, recorded_by_party_id)
         VALUES ($1, $2, $3, $4, org.inspection_today(), org.inspection_today() + 10, 'email', '延長期限', $5)`,
        [newUlid(), orgA, caseId, id, lessor],
      );
      const deem = c2.query(deemSql, [id, lessor, noticeId]).then(
        () => 'updated',
        (error: Error) => error.message,
      );
      await pause();
      await c1.query('COMMIT');
      expect(await deem).toMatch(/所定期限更晚/);
      await c2.query('ROLLBACK');
    } finally {
      c1.release();
      c2.release();
    }
    expect(await stateOf(id)).toBe('pending_lessee_confirmation');
  });
});
