import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTxDriver as installTxDriver } from '../pg/database';
import { pgDriver } from '../pg/drivers';
import { createPgTestDatabase, type PgTestDatabase } from '../pg/pg-database-kit';
import { MIGRATIONS_DIR } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx } from '../pg/with-tx';
import { loadCaseListRows } from '../case-list/db-rows';
import { loadLessees } from '../inspection-certificates/send';
import { listHolderCandidates } from '../payment-accounts/holder-candidates';
import { addCaseMember, findOrCreateParty, listCaseMembers, replaceTenantMemberEmail, setTenantMemberName } from './index';

// 各組織只看得到自己填的姓名（migration 0611），真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
// 三件事只有真的資料庫驗得到：
//   1. 既有資料套上 0611：先用 0611 之前的結構寫入上線前的資料（含更正過 Email 的承租人、已送簽的點交證明），再跑 0611。
//   2. 舊版程式的寫法配新的資料庫：流量切換前，舊版的 SQL 原樣執行。
//   3. 並行：兩個組織同時用同一個新的 email 加成員；同一位成員同時改姓名與更正 email。

const adminUrl = process.env.TEST_DATABASE_URL;
const MIGRATION = '0611_case_member_names.sql';

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  let dbh: PgTestDatabase;
  let withTx: ReturnType<typeof createWithTx>;
  const [orgA, orgB] = [newUlid(), newUlid()];
  const [caseA, caseB] = [newUlid(), newUlid()];
  const party = { typed: newUlid(), self: newUlid(), proxy: newUlid(), unregistered: newUlid(), staff: newUlid() };
  const email = { typed: 'wang@example.com', self: 'self@example.com', proxy: `owner-${party.proxy.toLowerCase()}@proxy.invalid`, unregistered: 'chen@example.com', staff: 'staff@example.com' };
  // 上線前更正過兩次 Email 的承租人：合約留著第一個 Email 與姓名
  const corrected = { caseId: newUlid(), emails: ['first@example.com', 'second@example.com', 'third@example.com'], parties: [newUlid(), newUlid(), newUlid()] };
  // 上線前的點交證明：姓名和合約相同、姓名是別的組織填的、還沒送簽、送簽後失效
  const certificates = { own: newUlid(), foreign: newUlid(), unsent: newUlid(), lapsed: newUlid() };
  const notices: string[] = [];
  let certificatesBefore = '';
  let versionsBefore = 0;
  let membersBefore: string[] = [];

  const owner = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await dbh.owner.query<T>(sql, params)).rows;
  const insertCase = (orgId: string, caseId: string) =>
    owner(
      `INSERT INTO org.cases (id, org_id, state, business_type, title, term_start, term_end, monthly_rent, case_kind)
       VALUES ($1, $2, 'active', 'self_managed', '案件', '2026-01-01', '2026-12-31', 20000, 'lease')`,
      [caseId, orgId],
    );
  const namesOf = (orgId: string, caseId: string) =>
    withTx({ kind: 'org', orgId }, async (tx) => (await listCaseMembers(tx, caseId)).filter((m) => m.validUntil === null).map((m) => `${m.email} ${m.relation} [${m.displayName}]`).sort());
  const memberSnapshot = async () =>
    (await owner<{ line: string }>(`SELECT id || ' ' || xmin::text || ' ' || coalesce(to_jsonb(m) ->> 'display_name', '-') AS line FROM org.case_members m ORDER BY id`)).map((r) => r.line);

  const certificateSnapshot = async () =>
    JSON.stringify([
      await owner('SELECT id, xmin::text, to_jsonb(c) AS row FROM org.inspection_certificates c ORDER BY id'),
      await owner('SELECT id, xmin::text, to_jsonb(s) AS row FROM org.signers s ORDER BY id'),
    ]);

  /** 更正過兩次的承租人，與四份點交證明。照 0611 之前的程式留下的樣子寫入。 */
  async function seedCorrectedAndCertificates() {
    const { caseId, emails, parties } = corrected;
    const at = ['2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z', '2026-03-01T00:00:00Z'];
    await insertCase(orgA, caseId);
    await owner(
      `INSERT INTO org.contracts (id, org_id, case_id, status, fields) VALUES ($1, $2, $3, 'completed', $4)`,
      [newUlid(), orgA, caseId, JSON.stringify({ landlordName: '合約上的屋主', landlordEmail: email.self, tenantName: '合約上的承租人', tenantEmail: emails[0] })],
    );
    await owner(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessor')`, [newUlid(), orgA, caseId, party.self]);
    for (const [i, partyId] of parties.entries()) {
      await owner('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [partyId, emails[i], `別的組織填的${i}`]);
      await owner(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'lessee', tstzrange($5::timestamptz, $6::timestamptz, '[)'))`, [
        newUlid(),
        orgA,
        caseId,
        partyId,
        at[i],
        at[i + 1] ?? null,
      ]);
      if (i > 0) {
        // 網站不得寫過去的時間；這裡要的正是過去發生的更正
        await owner('SET session_replication_role = replica');
        await owner(`INSERT INTO org.case_events (id, org_id, case_id, type, payload, occurred_at) VALUES ($1, $2, $3, 'member_replaced', $4::jsonb, $5)`, [
          newUlid(),
          orgA,
          caseId,
          JSON.stringify({ relation: 'lessee', fromPartyId: parties[i - 1], toPartyId: partyId }),
          at[i],
        ]);
        await owner('SET session_replication_role = origin');
      }
    }
    // 證明只看簽署人的姓名：點交紀錄的外鍵與狀態流程在這裡不檢查
    await owner('SET session_replication_role = replica');
    for (const [id, state, name] of [
      [certificates.own, 'completed', '合約上的承租人'],
      [certificates.foreign, 'signing', '別的組織填的0'],
      [certificates.unsent, 'generated', null],
      [certificates.lapsed, 'lapsed', '別的組織填的0'],
    ] as const) {
      const sent = state === 'generated' ? null : at[1];
      await owner(
        `INSERT INTO org.inspection_certificates (id, org_id, case_id, inspection_id, kind, state, lapse_reason, content, content_sha256, rule_id, rule_version, generated_by_party_id, sent_at, completed_at, lapsed_at)
         VALUES ($1, $2, $3, $4, 'move_in', $5, $6, '{}'::jsonb, repeat('a', 64), $7, $8, $9, $10, $11, $12)`,
        [id, orgA, caseId, newUlid(), state, state === 'lapsed' ? 'voided' : null, sent && 'r', sent && 1, party.self, sent, state === 'completed' ? at[2] : null, state === 'lapsed' ? at[2] : null],
      );
      if (name === null) continue;
      const taskId = newUlid();
      await owner(`INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $1, 'handover_certificate', $3)`, [taskId, orgA, id]);
      await owner(`INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email) VALUES ($1, $2, $3, 0, 'party_b', $4, $5)`, [newUlid(), orgA, taskId, name, emails[0]]);
    }
    await owner('SET session_replication_role = origin');
  }

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 8, { stopBefore: MIGRATION });
    const driver = pgDriver(dbh.pool);
    installTxDriver(driver);
    withTx = createWithTx(driver);

    // 上線前的資料，用 0611 之前的結構寫入
    await owner(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲'), ($2, '乙')`, [orgA, orgB]);
    await owner(
      `INSERT INTO control.parties (id, email, display_name) VALUES
         ($1, $6, '王小明'), ($2, $7, 'self'), ($3, $8, '林屋主'), ($4, $9, '陳大文'), ($5, $10, '別的組織填的')`,
      [party.typed, party.self, party.proxy, party.unregistered, party.staff, email.typed, email.self, email.proxy, email.unregistered, email.staff],
    );
    // 有帳號的：王小明（被組織加成成員之後才註冊）、self（自己註冊）、代辦帳號、之後成為乙組織員工的那一位
    const users = { typed: newUlid(), self: newUlid(), proxy: newUlid(), staff: newUlid() };
    await owner(`INSERT INTO control.users (id, party_id) VALUES ($1, $5), ($2, $6), ($3, $7), ($4, $8)`, [users.typed, users.self, users.proxy, users.staff, party.typed, party.self, party.proxy, party.staff]);
    await owner(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'staff')`, [newUlid(), orgB, users.staff]);
    // 代辦帳號的對照：只需要這一列存在，來源申請的外鍵在這裡不檢查
    const proxyOrg = newUlid();
    await owner(`INSERT INTO control.orgs (id, name) VALUES ($1, '林屋主（代辦帳號）')`, [proxyOrg]);
    await owner(`SET session_replication_role = replica`);
    await owner(`INSERT INTO registry.proxy_owners (org_id, user_id, party_id, request_id) VALUES ($1, $2, $3, $4)`, [proxyOrg, users.proxy, party.proxy, newUlid()]);
    await owner(`SET session_replication_role = origin`);

    await insertCase(orgA, caseA);
    await insertCase(orgB, caseB);
    await owner(`INSERT INTO org.contracts (id, org_id, case_id, status, fields) VALUES ($1, $2, $3, 'completed', $4)`, [
      newUlid(),
      orgA,
      caseA,
      JSON.stringify({ tenantName: '王小明', tenantEmail: email.typed }),
    ]);
    const member = (orgId: string, caseId: string, partyId: string, relation: string) =>
      owner(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), orgId, caseId, partyId, relation]);
    await member(orgA, caseA, party.typed, 'lessee');
    await member(orgA, caseA, party.unregistered, 'co_lessee');
    await member(orgA, caseA, party.staff, 'co_lessee');
    await member(orgB, caseB, party.typed, 'co_lessee');
    await member(orgB, caseB, party.self, 'lessor');

    await seedCorrectedAndCertificates();

    certificatesBefore = await certificateSnapshot();
    versionsBefore = Number((await owner<{ n: string }>('SELECT count(*) AS n FROM org.case_record_versions'))[0].n);
    membersBefore = (await owner<{ line: string }>(`SELECT id || ' ' || xmin::text || ' -' AS line FROM org.case_members ORDER BY id`)).map((r) => r.line);
    dbh.owner.on('notice', (n) => notices.push(n.message ?? ''));
    await dbh.migrateRest();
  }, 180_000);

  afterAll(async () => {
    installTxDriver(undefined);
    await dbh?.close();
  });

  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());

  describe('既有資料套上 0611', () => {
    it('查不出來源的名稱改回 Email 的 @ 前段；自己註冊的與代辦帳號的名稱不動', async () => {
      const rows = await owner<{ email: string; display_name: string }>('SELECT email, display_name FROM control.parties WHERE id = ANY($1) ORDER BY email', [Object.values(party)]);
      expect(Object.fromEntries(rows.map((r) => [r.email, r.display_name]))).toEqual({
        [email.typed]: 'wang',
        [email.self]: 'self',
        [email.proxy]: '林屋主',
        [email.unregistered]: 'chen',
        [email.staff]: 'staff',
      });
    });

    it('原本的名稱留在網站讀不到的表，一筆不少；網站的連線讀不到它，也改不了當事人', async () => {
      const kept = await owner<{ email: string; display_name: string }>(
        'SELECT p.email, n.display_name FROM control.party_unverified_names n JOIN control.parties p ON p.id = n.party_id WHERE NOT p.id = ANY($1) ORDER BY p.email',
        [corrected.parties],
      );
      expect(kept).toEqual([
        { email: email.unregistered, display_name: '陳大文' },
        { email: email.staff, display_name: '別的組織填的' },
        { email: email.typed, display_name: '王小明' },
      ]);
      await expect(dbh.pool.query('SELECT 1 FROM control.party_unverified_names')).rejects.toMatchObject({ code: '42501' });
      await expect(dbh.pool.query(`UPDATE control.parties SET display_name = '改名' WHERE id = $1`, [party.self])).rejects.toMatchObject({ code: '42501' });
      const visible = await dbh.pool.query(`SELECT count(*)::int AS n FROM control.parties WHERE display_name IN ('王小明', '陳大文', '別的組織填的')`);
      expect(visible.rows[0].n).toBe(0);
    });

    it('既有的成員列一列都沒有改寫，也沒有多出版本紀錄', async () => {
      expect(await memberSnapshot()).toEqual(membersBefore);
      expect(Number((await owner<{ n: string }>('SELECT count(*) AS n FROM org.case_record_versions'))[0].n)).toBe(versionsBefore);
    });

    it('甲組織：承租人的姓名取自己在這件案件合約填的；共同承租人沒有自己留下的姓名，顯示空白', async () => {
      expect(await namesOf(orgA, caseA)).toEqual([`${email.unregistered} co_lessee []`, `${email.staff} co_lessee []`, `${email.typed} lessee [王小明]`]);
    });

    it('乙組織：同一個人在乙的案件顯示空白，讀不到甲填的姓名；建約的人顯示自己的帳號名稱', async () => {
      expect(await namesOf(orgB, caseB)).toEqual([`${email.self} lessor [self]`, `${email.typed} co_lessee []`]);
    });

    it('更正過兩次 Email 的承租人：案件成員、案件列表、收款帳戶持有人的選單與點交送簽都找得回合約上的姓名', async () => {
      const { caseId, emails, parties } = corrected;
      const members = await withTx({ kind: 'org', orgId: orgA }, (tx) => listCaseMembers(tx, caseId));
      expect(members.filter((m) => m.relation === 'lessee').map((m) => [m.email, m.displayName]).sort()).toEqual(emails.map((e) => [e, '合約上的承租人']).sort());
      const row = (await withTx({ kind: 'org', orgId: orgA }, (tx) => loadCaseListRows(tx, new Date()))).find((r) => r.id === caseId)!;
      expect(row.keywords).toContain('合約上的承租人');
      expect(await withTx({ kind: 'org', orgId: orgA }, (tx) => listHolderCandidates(tx))).toContainEqual({ partyId: parties[2], displayName: '合約上的承租人' });
      expect(await withTx({ kind: 'org', orgId: orgA }, (tx) => loadLessees(tx, caseId))).toEqual([{ partyId: parties[2], relation: 'lessee', name: '合約上的承租人', email: emails[2] }]);
    });

    it('同案的出租人在別的組織：更正過的承租人看得到合約上的姓名；沒有自己簽的合約的案件看不到', async () => {
      const seen = (caseId: string) =>
        withTx({ kind: 'org', orgId: orgB, partyId: party.self }, async (tx) => (await listCaseMembers(tx, caseId)).filter((m) => m.validUntil === null).map((m) => `${m.relation} [${m.displayName}]`).sort());
      expect(await seen(corrected.caseId)).toEqual(['lessee [合約上的承租人]', 'lessor [合約上的屋主]']);
      // 甲組織的另一件案件：合約沒有寫這位出租人
      const other = newUlid();
      await insertCase(orgA, other);
      await withTx({ kind: 'org', orgId: orgA }, async (tx) => {
        await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, status, fields) VALUES ($1, $2, $3, 'completed', $4)`, [newUlid(), orgA, other, JSON.stringify({ tenantName: '甲填的姓名', tenantEmail: email.typed })]);
        await addCaseMember(tx, other, { partyId: party.self, relation: 'lessor', displayName: '甲填的屋主' });
        await addCaseMember(tx, other, { partyId: party.typed, relation: 'lessee', displayName: '甲填的姓名' });
      });
      expect(await seen(other)).toEqual(['lessee [沒有權限看姓名]', 'lessor [self]']);
    });

    it('上線前送簽的點交證明：只印筆數，不改任何一份證明與簽署人；印出來的沒有姓名與 Email', async () => {
      expect(await certificateSnapshot()).toBe(certificatesBefore);
      const lines = notices.filter((n) => n.startsWith('點交證明：'));
      expect(lines).toEqual(['點交證明：上線前已送簽 2 筆，其中承租人姓名可能不是主辦組織自己填的 1 筆（不改檔）']);
      expect(notices.join()).not.toMatch(/@example|別的組織填的|合約上的/);
    });

    it('照部署文件還原一筆名稱：資料庫擁有者寫得回去，留著的原名還在，其他人不受影響', async () => {
      const names = () => owner<{ id: string; display_name: string }>('SELECT id, display_name FROM control.parties ORDER BY id');
      const before = await names();
      await owner('BEGIN');
      try {
        await owner('UPDATE control.parties p SET display_name = n.display_name FROM control.party_unverified_names n WHERE n.party_id = p.id AND p.id = $1', [party.typed]);
        expect(await names()).toEqual(before.map((r) => (r.id === party.typed ? { ...r, display_name: '王小明' } : r)));
        expect(await owner('SELECT 1 FROM control.party_unverified_names WHERE party_id = $1', [party.typed])).toHaveLength(1);
      } finally {
        await owner('ROLLBACK');
      }
    });

    it('整段既有資料的處理再跑一次：留下來的原名與當事人名稱都不變', async () => {
      const block = readFileSync(path.join(MIGRATIONS_DIR, MIGRATION), 'utf8').split('-- names-data:start')[1].split('-- names-data:end')[0];
      const state = async () =>
        JSON.stringify([
          await owner('SELECT party_id, display_name, moved_at FROM control.party_unverified_names ORDER BY party_id'),
          await owner('SELECT id, display_name FROM control.parties ORDER BY id'),
        ]);
      const before = await state();
      await dbh.owner.query(block);
      expect(await state()).toBe(before);
    });
  });

  describe('舊版程式的寫法配新的資料庫', () => {
    // 下面的 SQL 是修正前的程式原樣（依 email 建當事人、加成員、讀成員、建帳號），欄位與參數都沒有改
    const OLD_CREATE_PARTY = `INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING RETURNING id`;
    const OLD_INSERT_MEMBER = `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period)
       VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, tstzrange($5::timestamptz, NULL, '[)'))
       ON CONFLICT (org_id, case_id, party_id, relation) WHERE upper_inf(valid_period) DO NOTHING RETURNING id`;
    const OLD_LIST_MEMBERS = `SELECT m.id, m.case_id, m.party_id, m.relation, p.display_name, p.email,
              lower(m.valid_period) AS valid_from, upper(m.valid_period) AS valid_until
         FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
        WHERE m.case_id = $1 ORDER BY upper_inf(m.valid_period) DESC, m.id ASC`;
    const OLD_CREATE_ACCOUNT_PARTY = `INSERT INTO control.parties (id, email, display_name, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT (email) DO NOTHING`;
    const OLD_CREATE_ACCOUNT_USER = `INSERT INTO control.users (id, party_id, created_at) VALUES ($1, $2, $3) ON CONFLICT (party_id) DO NOTHING RETURNING id`;

    it('舊版照常寫入與讀取，沒有錯誤；它寫進當事人的姓名存下來是 Email 的 @ 前段', async () => {
      const oldCase = newUlid();
      await insertCase(orgB, oldCase);
      const partyId = await withTx({ kind: 'org', orgId: orgB }, async (tx) => {
        const created = await tx.query<{ id: string }>(OLD_CREATE_PARTY, [newUlid(), 'oldwriter@example.com', '舊版填的姓名']);
        const id = created.rows[0].id;
        expect((await tx.query(OLD_INSERT_MEMBER, [newUlid(), oldCase, id, 'co_lessee', new Date().toISOString()])).rows).toHaveLength(1);
        const listed = await tx.query<{ display_name: string; email: string }>(OLD_LIST_MEMBERS, [oldCase]);
        expect(listed.rows.map((r) => [r.email, r.display_name])).toEqual([['oldwriter@example.com', 'oldwriter']]);
        return id;
      });
      // 另一個組織用舊版讀同一位當事人：讀到的也不是乙填的姓名
      const seenByA = await withTx({ kind: 'org', orgId: orgA }, async (tx) => (await tx.query<{ display_name: string }>('SELECT display_name FROM control.parties WHERE id = $1', [partyId])).rows[0].display_name);
      expect(seenByA).toBe('oldwriter');
      // 流量切換後，新版讀這一列：共同承租人沒有填的姓名，顯示空白，由主辦組織重新填
      expect(await namesOf(orgB, oldCase)).toEqual(['oldwriter@example.com co_lessee []']);
    });

    it('舊版建帳號（本人註冊）照常成功；之前被組織加成成員的人註冊後，帳號名稱不是別人填的', async () => {
      const at = new Date().toISOString();
      await withTx({ kind: 'control' }, async (tx) => {
        await tx.query(OLD_CREATE_ACCOUNT_PARTY, [newUlid(), 'oldwriter@example.com', 'oldwriter', at]);
        const row = await tx.query<{ id: string; display_name: string }>('SELECT id, display_name FROM control.parties WHERE email = $1', ['oldwriter@example.com']);
        expect(row.rows[0].display_name).toBe('oldwriter');
        expect((await tx.query(OLD_CREATE_ACCOUNT_USER, [newUlid(), row.rows[0].id, at])).rows).toHaveLength(1);
      });
    });

    it('舊版送簽時加的承租人（成員列沒有姓名）：流量切換後，新版顯示這件案件合約上的乙方姓名', async () => {
      const oldCase = newUlid();
      await insertCase(orgA, oldCase);
      await withTx({ kind: 'org', orgId: orgA }, async (tx) => {
        await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, status, fields) VALUES ($1, $2, $3, 'completed', $4)`, [
          newUlid(),
          orgA,
          oldCase,
          JSON.stringify({ tenantName: '切換前送簽的承租人', tenantEmail: 'window@example.com' }),
        ]);
        const created = await tx.query<{ id: string }>(OLD_CREATE_PARTY, [newUlid(), 'window@example.com', '切換前送簽的承租人']);
        await tx.query(OLD_INSERT_MEMBER, [newUlid(), oldCase, created.rows[0].id, 'lessee', new Date().toISOString()]);
      });
      expect(await namesOf(orgA, oldCase)).toEqual(['window@example.com lessee [切換前送簽的承租人]']);
    });
  });

  describe('並行', () => {
    it('兩個組織同時用同一個新的 Email 加成員、填不同的姓名：各自看到自己填的，當事人只有一位', async () => {
      const ROUNDS = 12;
      const [a, b] = [newUlid(), newUlid()];
      await insertCase(orgA, a);
      await insertCase(orgB, b);
      const add = (orgId: string, caseId: string, mail: string, name: string) =>
        withTx({ kind: 'org', orgId }, async (tx) => addCaseMember(tx, caseId, { partyId: await findOrCreateParty(tx, mail), relation: 'co_lessee', displayName: name }));
      for (let i = 0; i < ROUNDS; i += 1) {
        const mail = `race-${i}@example.com`;
        expect(await Promise.all([add(orgA, a, mail, `甲${i}`), add(orgB, b, mail, `乙${i}`)])).toEqual([true, true]);
      }
      const expected = (label: string) => Array.from({ length: ROUNDS }, (_, i) => `race-${i}@example.com co_lessee [${label}${i}]`).sort();
      expect(await namesOf(orgA, a)).toEqual(expected('甲'));
      expect(await namesOf(orgB, b)).toEqual(expected('乙'));
      const parties = await owner<{ n: number; names: string[] }>(`SELECT count(*)::int AS n, array_agg(DISTINCT display_name ORDER BY display_name) AS names FROM control.parties WHERE email LIKE 'race-%@example.com'`);
      expect(parties[0].n).toBe(ROUNDS);
      expect(parties[0].names).toEqual(Array.from({ length: ROUNDS }, (_, i) => `race-${i}`).sort());
    });

    it('同一位成員同時改姓名與更正 Email：都不出錯，最後只有一列有效，姓名是這個組織填的其中一個', async () => {
      const ROUNDS = 8;
      for (let i = 0; i < ROUNDS; i += 1) {
        const caseId = newUlid();
        await insertCase(orgA, caseId);
        const memberId = await withTx({ kind: 'org', orgId: orgA }, async (tx) => {
          await addCaseMember(tx, caseId, { partyId: await findOrCreateParty(tx, `both-${i}@example.com`), relation: 'co_lessee', displayName: '原本的姓名' });
          return (await listCaseMembers(tx, caseId))[0].id;
        });
        const results = await Promise.all([
          withTx({ kind: 'org', orgId: orgA }, (tx) => setTenantMemberName(tx, caseId, memberId, '改過的姓名')),
          withTx({ kind: 'org', orgId: orgA }, (tx) => replaceTenantMemberEmail(tx, caseId, memberId, { email: `both-${i}-new@example.com` })),
          withTx({ kind: 'org', orgId: orgA }, (tx) => setTenantMemberName(tx, caseId, memberId, '再改一次')),
        ]);
        // 更正一定成功；改姓名排在更正之後的那一個會看到這一列已經結束
        expect(results[1]).toMatchObject({ ok: true });
        for (const r of [results[0], results[2]]) expect(r.ok || r.reason === 'not_active', JSON.stringify(r)).toBe(true);
        const active = await namesOf(orgA, caseId);
        expect(active).toHaveLength(1);
        expect(active[0]).toMatch(new RegExp(`^both-${i}-new@example\\.com co_lessee \\[(原本的姓名|改過的姓名|再改一次)\\]$`));
      }
    });
  });
});
