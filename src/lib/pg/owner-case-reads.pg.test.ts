import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgDriver } from './drivers';
import { createPgTestDatabase, markCaseSourcedPg, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type WithTx } from './with-tx';

// MIL-211：屋主在包租案件是 lessor，在同一個單位的轉租案件是 owner（真實 PostgreSQL）。
// 逐表確認 owner 在轉租案件只讀得到案件列與自己的成員列，讀不到承租人的資料，也不因為同一個人在包租案件是 lessor 而放寬。
// 通用的逐關係矩陣在 case-rls.test.ts（PGlite），這裡確認同樣的結果在真實 PostgreSQL 的角色與政策執行下成立。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('屋主在包租案件與轉租案件的讀取（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const practiceOrg = newUlid();
  const ownerOrg = newUlid();
  const masterCase = newUlid();
  const subCase = newUlid();
  const masterContract = newUlid();
  const subContract = newUlid();
  const ownerParty = newUlid();
  const tenantParty = newUlid();
  const staffParty = newUlid();

  /** 轉租案件的每一張案件範圍表。owner 只能讀 org.cases，成員表只讀自己的列。 */
  const SUB_TABLES: Array<{ table: string; where: string }> = [
    { table: 'org.cases', where: 'id = $1' },
    { table: 'org.case_members', where: 'case_id = $1' },
    { table: 'org.case_events', where: 'case_id = $1' },
    { table: 'org.contracts', where: 'case_id = $1' },
    { table: 'org.sign_tasks', where: `subject_id = $2` },
    { table: 'org.signers', where: `sign_task_id IN (SELECT id FROM org.sign_tasks WHERE subject_id = $2)` },
    { table: 'org.sign_task_files', where: `sign_task_id IN (SELECT id FROM org.sign_tasks WHERE subject_id = $2)` },
    { table: 'org.deposit_ledgers', where: 'case_id = $1' },
    { table: 'org.receivable_periods', where: 'case_id = $1' },
    { table: 'org.inspection_records', where: 'case_id = $1' },
  ];

  /** where 只用到的參數才傳：真實 PostgreSQL 對沒有用到的參數會報「無法判斷型別」。$1 是案件 ID，$2 是合約 ID。 */
  const countOf = (ctx: Parameters<WithTx>[0], table: string, where: string, caseId: string, contractId: string) => {
    const uses1 = where.includes('$1');
    const uses2 = where.includes('$2');
    const sql = `SELECT count(*)::int AS n FROM ${table} WHERE ${uses1 ? where : where.replaceAll('$2', '$1')}`;
    const params = uses1 && uses2 ? [caseId, contractId] : uses1 ? [caseId] : [contractId];
    return withTx(ctx, async (tx) => (await tx.query<{ n: number }>(sql, params)).rows[0].n);
  };

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 4);
    withTx = createWithTx(pgDriver(dbh.pool));
    const o = dbh.owner;
    await o.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '包租業者'), ($2, '屋主組織')`, [practiceOrg, ownerOrg]);
    for (const [id, email] of [
      [ownerParty, 'owner211@example.com'],
      [tenantParty, 'tenant211@example.com'],
      [staffParty, 'staff211@example.com'],
    ]) {
      await o.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, 'x')`, [id, email]);
    }
    for (const [id, caseKind] of [
      [masterCase, 'master_lease'],
      [subCase, 'sublease'],
    ]) {
      await o.query(
        `INSERT INTO org.cases (id, org_id, state, business_type, case_kind, title) VALUES ($1, $2, 'active', NULL, $3, '測試案件')`,
        [id, practiceOrg, caseKind],
      );
    }
    // 包租案件來自已接受的申請：出租人才是屋主本人（migration 0610）
    await markCaseSourcedPg(o, masterCase);
    for (const [id, caseId] of [
      [masterContract, masterCase],
      [subContract, subCase],
    ]) {
      await o.query(`INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)`, [id, practiceOrg, caseId]);
      await o.query(`INSERT INTO org.case_events (id, org_id, case_id, type, occurred_at) VALUES ($1, $2, $3, 'created', now())`, [newUlid(), practiceOrg, caseId]);
      const taskId = newUlid();
      await o.query(`INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $3, 'contract', $4)`, [taskId, practiceOrg, `ref-${id}`, id]);
      await o.query(`INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email) VALUES ($1, $2, $3, 0, 'party_b', 'x', 'x@example.com')`, [newUlid(), practiceOrg, taskId]);
      await o.query(
        `INSERT INTO org.sign_task_files (id, org_id, sign_task_id, kind, status, file_name, object_key, sha256, byte_size, content_type)
         VALUES ($1, $2, $3, 'signed_pdf', 'saved', 'a.pdf', $4, $5, 10, 'application/pdf')`,
        [newUlid(), practiceOrg, taskId, `org/${practiceOrg}/sign-tasks/${taskId}/a.pdf`, 'a'.repeat(64)],
      );
      await o.query(`INSERT INTO org.deposit_ledgers (id, org_id, case_id, expected_amount) VALUES ($1, $2, $3, 60000)`, [newUlid(), practiceOrg, caseId]);
      await o.query(
        `INSERT INTO org.receivable_periods (id, org_id, case_id, period_key, period_start, period_end, due_date, amount)
         VALUES ($1, $2, $3, '2027-01', '2027-01-01', '2027-01-31', '2027-01-05', 30000)`,
        [newUlid(), practiceOrg, caseId],
      );
      await o.query(`INSERT INTO org.inspection_records (id, org_id, case_id, kind, created_by_party_id) VALUES ($1, $2, $3, 'move_in', $4)`, [newUlid(), practiceOrg, caseId, staffParty]);
    }
    const member = (caseId: string, party: string, relation: string) =>
      o.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), practiceOrg, caseId, party, relation]);
    // 包租案件：屋主是出租人。轉租案件：業者人員是出租人，屋主是 owner，次承租人是 lessee
    await member(masterCase, ownerParty, 'lessor');
    await member(masterCase, staffParty, 'practitioner');
    await member(subCase, staffParty, 'lessor');
    await member(subCase, ownerParty, 'owner');
    await member(subCase, tenantParty, 'lessee');
  });

  afterAll(async () => {
    await dbh?.close();
  });

  // 兩種脈絡：只有 party，或屋主自己組織加 party（route 的真實脈絡）。兩者的結果必須相同
  const contexts: Array<[string, () => Parameters<WithTx>[0]]> = [
    ['party 脈絡', () => ({ kind: 'party', partyId: ownerParty })],
    ['屋主自己組織的脈絡', () => ({ kind: 'org', orgId: ownerOrg, partyId: ownerParty })],
  ];

  describe.each(contexts)('屋主，%s', (_name, ctx) => {
    it('轉租案件：只讀得到案件列與自己的成員列，其餘每張表零列', async () => {
      const result: Record<string, number> = {};
      for (const { table, where } of SUB_TABLES) result[table] = await countOf(ctx(), table, where, subCase, subContract);
      expect(result).toEqual({
        'org.cases': 1,
        'org.case_members': 1,
        'org.case_events': 0,
        'org.contracts': 0,
        'org.sign_tasks': 0,
        'org.signers': 0,
        'org.sign_task_files': 0,
        'org.deposit_ledgers': 0,
        'org.receivable_periods': 0,
        'org.inspection_records': 0,
      });
    });

    it('轉租案件的成員表：自己的那一列是 owner，讀不到次承租人與業者人員', async () => {
      const { rows } = await withTx(ctx(), (tx) => tx.query<{ party_id: string; relation: string }>('SELECT party_id, relation FROM org.case_members WHERE case_id = $1', [subCase]));
      expect(rows).toEqual([{ party_id: ownerParty, relation: 'owner' }]);
    });

    it('包租案件：lessor 讀得到案件、成員、合約、事件、簽署任務與簽署檔，也讀得到帳務與點交', async () => {
      const read = async (table: string, where: string) => countOf(ctx(), table, where, masterCase, masterContract);
      expect(await read('org.cases', 'id = $1')).toBe(1);
      expect(await read('org.case_members', 'case_id = $1')).toBe(2);
      expect(await read('org.case_events', 'case_id = $1')).toBe(1);
      expect(await read('org.contracts', 'case_id = $1')).toBe(1);
      expect(await read('org.sign_tasks', 'subject_id = $2')).toBe(1);
      expect(await read('org.sign_task_files', 'sign_task_id IN (SELECT id FROM org.sign_tasks WHERE subject_id = $2)')).toBe(1);
      expect(await read('org.deposit_ledgers', 'case_id = $1')).toBe(1);
      expect(await read('org.inspection_records', 'case_id = $1')).toBe(1);
    });

    it('不能寫：改轉租案件的狀態是零列，新增成員被 RLS 擋下', async () => {
      const upd = await withTx(ctx(), (tx) => tx.query(`UPDATE org.cases SET state = 'closed' WHERE id = $1 RETURNING id`, [subCase]));
      expect(upd.rows).toEqual([]);
      await expect(
        withTx(ctx(), (tx) =>
          tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessor')`, [newUlid(), practiceOrg, subCase, ownerParty]),
        ),
      ).rejects.toThrow(/row-level security/);
      const { rows } = await dbh.owner.query(`SELECT state FROM org.cases WHERE id = $1`, [subCase]);
      expect(rows[0].state).toBe('active');
    });
  });

  it('次承租人讀不到包租案件，也讀不到轉租案件裡屋主的成員列', async () => {
    const asTenant = <T>(sql: string, params: unknown[] = []) =>
      withTx({ kind: 'party', partyId: tenantParty }, async (tx) => (await tx.query<T>(sql, params)).rows);
    expect(await asTenant<{ id: string }>('SELECT id FROM org.cases')).toEqual([{ id: subCase }]);
    expect(await asTenant<{ party_id: string }>('SELECT party_id FROM org.case_members')).toEqual([{ party_id: tenantParty }]);
    expect(await asTenant('SELECT 1 FROM org.contracts WHERE case_id = $1', [masterCase])).toEqual([]);
    expect(await asTenant('SELECT 1 FROM org.sign_task_files WHERE sign_task_id IN (SELECT id FROM org.sign_tasks WHERE subject_id = $1)', [masterContract])).toEqual([]);
  });

  it('通知：屋主讀不到業者組織的通知', async () => {
    await dbh.owner.query(`INSERT INTO org.notifications (id, org_id, kind, title, body) VALUES ($1, $2, 'penetration.test', '給業者的通知', '內文')`, [newUlid(), practiceOrg]);
    for (const [, ctx] of contexts) {
      const { rows } = await withTx(ctx(), (tx) => tx.query('SELECT 1 FROM org.notifications'));
      expect(rows).toEqual([]);
    }
  });
});
