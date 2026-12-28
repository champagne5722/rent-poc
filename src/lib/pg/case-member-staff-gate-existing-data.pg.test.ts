import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client, type Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fromPgClient } from './executor';
import { migrate } from './migrate';
import { closeTestPool, createTestPool, dropTestDatabase } from './pg-database-kit';
import { withClusterLock } from './pg-test-support';
import { MIGRATIONS_DIR } from './test-harness';
import { newUlid } from './ulid';

// migration 0610 套用在既有資料上（真實 PostgreSQL）。
// 先只跑到 0610 之前，照當時的結構寫入舊資料，再套用 0610，確認：
// 1. 成員列一列都沒有被改寫，也沒有多出任何一筆版本紀錄（成員列的觸發器沒有被觸發）。
// 2. 套用之前讀得到、照新規則不該讀到的，套用之後讀不到；本人就是當事人的照常讀得到。
// 3. 席位的依據補得對：執業主體沒改過歸屬的，記現在的組織；改過歸屬的，舊席位分不出是哪個組織派的，一律不算數並列進待核對。
//    轉租案件的屋主照常讀得到；所連的包租案件沒有來源申請的列進待核對，但不擋。
// 4. 部署紀錄印出的筆數正確，而且只有數字。

const adminUrl = process.env.TEST_DATABASE_URL;
const TARGET = '0610_case_member_staff_gate.sql';

describe.skipIf(!adminUrl)('0610 套用在既有資料上', () => {
  const dbName = `gate_${Math.random().toString(36).slice(2, 10)}`;
  let owner: Client;
  let pool: Pool;
  const notices: string[] = [];
  const before: Record<string, number> = {};
  let membersBefore = '';
  let versionsBefore = 0;

  const [orgA, orgB, orgC] = [newUlid(), newUlid(), newUlid()];
  const people = Object.fromEntries(
    ['staffLeft', 'staffIn', 'landlord', 'signerOld', 'signerNew', 'signerOutsider', 'signerOwn'].map((k) => [k, { userId: newUlid(), partyId: newUlid() }]),
  ) as Record<'staffLeft' | 'staffIn' | 'landlord' | 'signerOld' | 'signerNew' | 'signerOutsider' | 'signerOwn', { userId: string; partyId: string }>;
  const cases = { self: newUlid(), legacyStaff: newUlid(), legacyLandlord: newUlid(), managed: newUlid(), seatOld: newUlid(), seatNew: newUlid(), seatOwn: newUlid(), subletOwner: newUlid(), subletStaff: newUlid() };
  const [entityKept, entityMoved] = [newUlid(), newUlid()];
  const MOVED_AT = '2026-09-01T00:00:00Z';

  const urlFor = (user: string, password: string) => {
    const u = new URL(adminUrl!);
    u.username = user;
    u.password = password;
    u.pathname = `/${dbName}`;
    return u.toString();
  };

  /** 一個資料夾，只放到指定檔為止的 migration。 */
  function dirUpTo(lastIncluded: string | null): string {
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
    const end = files.indexOf(TARGET);
    if (end < 0) throw new Error(`找不到 ${TARGET}`);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'staff-gate-migrations-'));
    for (const f of files.slice(0, lastIncluded === null ? end : end + 1)) copyFileSync(path.join(MIGRATIONS_DIR, f), path.join(dir, f));
    return dir;
  }

  /** 這個人用自己的身分（不帶組織）讀得到幾件案件。 */
  async function visibleCases(partyId: string): Promise<string[]> {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.party_id', $1, true)`, [partyId]);
      const { rows } = await c.query<{ id: string }>('SELECT id FROM org.cases ORDER BY id');
      await c.query('ROLLBACK');
      return rows.map((r) => r.id);
    } finally {
      c.release();
    }
  }

  async function seedOldData(): Promise<void> {
    await owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '案件所在'), ($2, '別的組織'), ($3, '認領方')`, [orgA, orgB, orgC]);
    for (const [name, p] of Object.entries(people)) {
      await owner.query('INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)', [p.partyId, `${p.partyId.toLowerCase()}@example.com`, name]);
      await owner.query('INSERT INTO control.users (id, party_id) VALUES ($1, $2)', [p.userId, p.partyId]);
    }
    const join = (orgId: string, who: { userId: string }) => owner.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'staff')`, [newUlid(), orgId, who.userId]);
    // staffLeft 在套用之前就已經被移出 A 組織：沒有成員資格。其餘照各自的組織
    await join(orgA, people.staffIn);
    await join(orgA, people.signerOld);
    await join(orgC, people.signerOld);
    await join(orgC, people.signerNew);
    await join(orgA, people.signerOwn);

    await owner.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '11112222', '沒改過歸屬', 'company', $2), ($3, '33334444', '改過歸屬', 'company', $4)`, [entityKept, orgA, entityMoved, orgC]);
    // 審核台把統編判給認領方的紀錄：只記了認領方與時間，沒有記原本屬於誰
    await owner.query(
      `INSERT INTO registry.review_items (id, type, subject_type, subject_id, status, payload, created_at, resolved_at, resolved_by, resolution)
       VALUES ($1, 'entity_claim', 'practice_entity', $2, 'resolved', $3, $4::timestamptz - interval '1 day', $4, $5, 'claim_to_claimant')`,
      [newUlid(), entityMoved, JSON.stringify({ claimant_org_id: orgC }), MOVED_AT, newUlid()],
    );

    await owner.query(`SELECT set_config('app.org_id', $1, false)`, [orgA]);
    const insertCase = (id: string, kind: string, business: string | null) =>
      owner.query(`INSERT INTO org.cases (id, org_id, state, business_type, title, case_kind) VALUES ($1, $2, 'active', $3, '既有案件', $4)`, [id, orgA, business, kind]);
    const member = (caseId: string, partyId: string, relation: string) =>
      owner.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), orgA, caseId, partyId, relation]);
    const seat = (caseId: string, partyId: string, entityId: string, createdAt: string) =>
      owner.query(
        `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id, created_at) VALUES ($1, $2, $3, $4, 'practitioner', 'old.seat', $5, $6, $7)`,
        [newUlid(), orgA, caseId, partyId, entityId, newUlid(), createdAt],
      );
    await insertCase(cases.self, 'lease', 'self_managed');
    await member(cases.self, people.staffLeft.partyId, 'lessor');
    await insertCase(cases.legacyStaff, 'master_lease', null);
    await member(cases.legacyStaff, people.staffLeft.partyId, 'lessor');
    await insertCase(cases.legacyLandlord, 'master_lease', null);
    await member(cases.legacyLandlord, people.landlord.partyId, 'lessor');
    await insertCase(cases.managed, 'lease', 'managed');
    await member(cases.managed, people.landlord.partyId, 'lessor');
    await member(cases.managed, people.staffIn.partyId, 'mandatary');
    // 轉租案件連到沒有來源申請的包租案件：一件的屋主是另一個人，一件的屋主就是舊包租案件記的出租人
    for (const [id, partyId, master] of [[cases.subletOwner, people.landlord.partyId, cases.legacyStaff], [cases.subletStaff, people.staffLeft.partyId, cases.legacyStaff]]) {
      await insertCase(id, 'sublease', null);
      await member(id, partyId, 'owner');
      await owner.query(`INSERT INTO org.case_links (org_id, case_id, kind, prerequisite_case_id) VALUES ($1, $2, 'sublet_under', $3)`, [orgA, id, master]);
    }
    for (const id of [cases.seatOld, cases.seatNew, cases.seatOwn]) await insertCase(id, 'lease', 'managed');
    // 改歸屬之前記上的席位、之後記上的席位，以及沒改過歸屬的執業主體的席位
    await seat(cases.seatOld, people.signerOld.partyId, entityMoved, '2026-06-01T00:00:00Z');
    await seat(cases.seatNew, people.signerNew.partyId, entityMoved, '2026-10-01T00:00:00Z');
    await owner.query(
      `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id, created_at) VALUES ($1, $2, $3, $4, 'practitioner', 'old.seat.b', $5, $6, '2026-10-01T00:00:00Z')`,
      [newUlid(), orgA, cases.seatNew, people.signerOutsider.partyId, entityMoved, newUlid()],
    );
    await seat(cases.seatOwn, people.signerOwn.partyId, entityKept, '2026-06-01T00:00:00Z');
    await owner.query(`SELECT set_config('app.org_id', '', false)`);
  }

  const snapshotMembers = async () =>
    (await owner.query<{ h: string }>(`SELECT md5(coalesce(string_agg(m.xmin::text || to_jsonb(m)::text, '|' ORDER BY m.id), '')) AS h FROM org.case_members m`)).rows[0].h;
  const countVersions = async () => Number((await owner.query<{ n: string }>('SELECT count(*) AS n FROM org.case_record_versions')).rows[0].n);

  beforeAll(async () => {
    const root = new Client({ connectionString: adminUrl });
    await root.connect();
    await root.query(`CREATE DATABASE ${dbName}`);
    await root.end();
    const { username, password } = new URL(adminUrl!);
    owner = new Client({ connectionString: urlFor(decodeURIComponent(username), decodeURIComponent(password)) });
    await owner.connect();
    owner.on('notice', (n) => notices.push(n.message ?? ''));
    await withClusterLock(adminUrl!, async () => {
      await migrate(fromPgClient(owner), { dir: dirUpTo(null), runAs: 'app_owner' });
      await owner.query(`ALTER ROLE app_rw PASSWORD 'rw-test'`);
    });
    pool = createTestPool({ connectionString: urlFor('app_rw', 'rw-test'), max: 2 });
    await seedOldData();
    for (const [name, p] of Object.entries(people)) before[name] = (await visibleCases(p.partyId)).length;
    membersBefore = await snapshotMembers();
    versionsBefore = await countVersions();
    notices.length = 0;
    await withClusterLock(adminUrl!, () => migrate(fromPgClient(owner), { dir: dirUpTo(TARGET), runAs: 'app_owner' }));
  }, 180_000);

  afterAll(async () => {
    if (pool) await closeTestPool(pool);
    await owner?.end();
    await dropTestDatabase(adminUrl!, dbName);
  });

  it('套用之前：照舊的規則，這些人都讀得到（確認測試資料真的代表修正前的狀態）', () => {
    expect(before).toEqual({ staffLeft: 3, staffIn: 1, landlord: 3, signerOld: 1, signerNew: 1, signerOutsider: 1, signerOwn: 1 });
  });

  it('成員列一列都沒有被改寫，也沒有多出版本紀錄', async () => {
    expect(await snapshotMembers()).toBe(membersBefore);
    expect(await countVersions()).toBe(versionsBefore);
  });

  it('套用之前就被移出組織的人：自管租賃、沒有來源申請的包租案件，以及屋主就是那位出租人的轉租案件都讀不到', async () => {
    expect(await visibleCases(people.staffLeft.partyId)).toEqual([]);
  });

  it('還在組織的受託人照常讀得到；屋主讀得到代管租賃與轉租案件，讀不到沒有來源申請的包租案件', async () => {
    expect(await visibleCases(people.staffIn.partyId)).toEqual([cases.managed]);
    expect(await visibleCases(people.landlord.partyId)).toEqual([cases.managed, cases.subletOwner].sort());
  });

  it('席位：執業主體沒改過歸屬的照常算數；改過歸屬的，舊席位一律不算數，不拿時間去推', async () => {
    expect(await visibleCases(people.signerOwn.partyId)).toEqual([cases.seatOwn]);
    // 紀錄上在改歸屬之後才建立的，也分不出是哪個組織派的：改歸屬的時間與建立的時間都是各自交易開始的時間
    expect(await visibleCases(people.signerNew.partyId)).toEqual([]);
    expect(await visibleCases(people.signerOutsider.partyId)).toEqual([]);
    expect(await visibleCases(people.signerOld.partyId)).toEqual([]);
    const { rows } = await owner.query<{ case_id: string }>(`SELECT DISTINCT case_id FROM registry.case_member_basis_rows() WHERE org_id = $1 AND reason = 'seat_without_basis' ORDER BY case_id`, [orgA]);
    expect(rows.map((r) => r.case_id)).toEqual([cases.seatOld, cases.seatNew].sort());
  });

  it('待核對清單與部署紀錄印出的筆數一致，紀錄裡只有數字', async () => {
    const { rows } = await owner.query<{ reason: string; n: string }>(`SELECT reason, count(*) AS n FROM registry.case_member_basis_rows() WHERE org_id = $1 GROUP BY reason ORDER BY reason`, [orgA]);
    // 代管租賃的出租人：cases.managed 的屋主沒有連到委託案件，所以列出 1 筆；三件席位用的代管租賃沒有出租人
    expect(Object.fromEntries(rows.map((r) => [r.reason, Number(r.n)]))).toEqual({ managed_lessor_not_mandator: 1, seat_without_basis: 3, unsourced_master_lease_lessor: 2, unsourced_master_lease_owner: 2 });
    const line = notices.find((m) => m.includes('待核對的案件成員列'));
    expect(line).toBe('待核對的案件成員列：沒有來源申請的包租案件的出租人 2 筆，所連包租案件沒有來源申請的轉租屋主 2 筆（其中 1 筆就是那位出租人），查不到依據的簽章席位 3 筆，不是委託人的代管租賃出租人 1 筆');
    expect(notices.join('\n')).not.toMatch(/[0-9A-HJKMNP-TV-Z]{26}|@/);
  });

  it('套用之後記上的一般成員列與席位照常寫得進去，席位記住派的組織；執業主體之後改歸屬不影響', async () => {
    const [late, entity] = [newUlid(), newUlid()];
    await owner.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '55556666', '之後才登錄', 'company', $2)`, [entity, orgA]);
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.org_id', $1, true)`, [orgA]);
      await c.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, current_setting('app.org_id', true), $2, $3, 'co_lessee', tstzrange(now(), NULL, '[)'))`, [newUlid(), cases.self, people.landlord.partyId]);
      await c.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id) VALUES ($1, $2, $3, $4, 'practitioner', 'late.seat', $5, $6)`, [late, orgA, cases.self, people.signerOwn.partyId, entity, newUlid()]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    expect(await visibleCases(people.landlord.partyId)).toEqual([cases.managed, cases.self, cases.subletOwner].sort());
    await owner.query('UPDATE registry.practice_entities SET org_id = $2 WHERE id = $1', [entity, orgB]);
    expect(await visibleCases(people.signerOwn.partyId)).toEqual([cases.self, cases.seatOwn].sort());
  });
});
