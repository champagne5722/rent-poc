import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPgTestDatabase, type PgTestDatabase } from '../pg/pg-database-kit';
import { MIGRATIONS_DIR } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';

// MIL-203：migration 0093 在真實 PostgreSQL 上的行為。PGlite 版本在 business-type-migration.test.ts。
// 真實 PostgreSQL 的差別：app_owner 是一般角色，FORCE RLS 對它生效，回填必須逐組織設定脈絡。
// 做法：資料庫已套用全部 migration，先把 0093 改的約束與 trigger 函式還原成 0092 的樣子，
// 用舊值寫入各種既有案件，再以 app_owner 身分在一個交易內重跑 0093 的 SQL（與 runner 相同），檢查筆數與業務類型。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

interface Seed {
  label: string;
  orgId: string;
  kind: 'lease' | 'management';
  businessType: 'self_managed' | 'managed' | 'master_lease' | null;
  caseKind: 'lease' | 'management' | 'master_lease' | 'sublease';
  expectedBusinessType: 'self_managed' | 'managed' | null;
}

describe.skipIf(!adminUrl)('業務類型只留給租賃案件（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  const orgA = newUlid();
  const orgB = newUlid();
  const orgC = newUlid();
  let seeds: Seed[] = [];
  let before = new Map<string, number>();

  const countByKind = async (): Promise<Map<string, number>> => {
    const { rows } = await dbh.owner.query<{ org_id: string; case_kind: string; n: string }>(
      'SELECT org_id, case_kind, count(*) AS n FROM org.cases GROUP BY org_id, case_kind',
    );
    return new Map(rows.map((r) => [`${r.org_id}:${r.case_kind}`, Number(r.n)]));
  };

  const runMigration = async (): Promise<void> => {
    const sql = await readFile(path.join(MIGRATIONS_DIR, '0093_business_type_lease_only.sql'), 'utf8');
    const o = dbh.owner;
    await o.query('BEGIN');
    try {
      await o.query('SET LOCAL ROLE app_owner');
      await o.query(sql);
      await o.query('COMMIT');
    } catch (error) {
      await o.query('ROLLBACK');
      throw error;
    }
  };

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 2);
    const o = dbh.owner;
    // 還原成 0093 以前的形狀：舊的值域與「lease 才有業務類型」的檢查，舊的案件種類一致性檢查，舊的 trigger 函式
    await o.query(`
      ALTER TABLE org.cases DROP CONSTRAINT cases_business_type_check;
      ALTER TABLE org.cases DROP CONSTRAINT cases_business_type_only_lease;
      ALTER TABLE org.cases DROP CONSTRAINT cases_case_kind_consistent;
      ALTER TABLE org.cases ADD CONSTRAINT cases_business_type_check CHECK (business_type IN ('self_managed', 'managed', 'master_lease'));
      ALTER TABLE org.cases ADD CONSTRAINT cases_check CHECK ((kind = 'lease') = (business_type IS NOT NULL));
      ALTER TABLE org.cases ADD CONSTRAINT cases_case_kind_consistent
        CHECK (
          (case_kind = 'management' AND kind = 'management')
          OR (case_kind = 'sublease' AND kind = 'lease' AND business_type = 'master_lease')
          OR (case_kind = 'master_lease' AND kind = 'lease' AND business_type = 'self_managed')
          OR (case_kind = 'lease' AND kind = 'lease' AND business_type IN ('self_managed', 'managed'))
        );
      ALTER TABLE control.deposit_holder_rules DROP CONSTRAINT deposit_holder_rules_business_type_check;
      ALTER TABLE control.deposit_holder_rules ADD CONSTRAINT deposit_holder_rules_business_type_check CHECK (business_type IN ('self_managed', 'managed', 'master_lease'));`);
    await o.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, 'A', 'owner'), ($2, 'B', 'practice'), ($3, 'C', 'practice')`, [orgA, orgB, orgC]);

    seeds = [
      { label: '自管', orgId: orgA, kind: 'lease', businessType: 'self_managed', caseKind: 'lease', expectedBusinessType: 'self_managed' },
      { label: '屋主的包租案件', orgId: orgA, kind: 'lease', businessType: 'self_managed', caseKind: 'master_lease', expectedBusinessType: null },
      { label: '委託管理', orgId: orgA, kind: 'management', businessType: null, caseKind: 'management', expectedBusinessType: null },
      { label: '代管', orgId: orgB, kind: 'lease', businessType: 'managed', caseKind: 'lease', expectedBusinessType: 'managed' },
      { label: '轉租', orgId: orgB, kind: 'lease', businessType: 'master_lease', caseKind: 'sublease', expectedBusinessType: null },
      { label: '另一筆轉租', orgId: orgB, kind: 'lease', businessType: 'master_lease', caseKind: 'sublease', expectedBusinessType: null },
      { label: '業者的包租案件', orgId: orgB, kind: 'lease', businessType: 'self_managed', caseKind: 'master_lease', expectedBusinessType: null },
      { label: '另一個組織的轉租', orgId: orgC, kind: 'lease', businessType: 'master_lease', caseKind: 'sublease', expectedBusinessType: null },
    ];
    for (const s of seeds) {
      await o.query(`INSERT INTO org.cases (id, org_id, kind, state, business_type, title, case_kind) VALUES ($1, $2, $3, 'active', $4, $5, $6)`, [
        newUlid(),
        s.orgId,
        s.kind,
        s.businessType,
        s.label,
        s.caseKind,
      ]);
    }
    before = await countByKind();
    await runMigration();
  });
  afterAll(() => dbh.close());

  it('遷移前後逐組織、逐案件種類的筆數相同', async () => {
    expect(await countByKind()).toEqual(before);
    expect([...before.values()].reduce((a, b) => a + b, 0)).toBe(seeds.length);
  });

  it('包租案件與轉租案件的業務類型改成 NULL，租賃案件不變', async () => {
    const { rows } = await dbh.owner.query<{ title: string; case_kind: string; business_type: string | null }>(
      'SELECT title, case_kind, business_type FROM org.cases',
    );
    const actual = new Map(rows.map((r) => [r.title, r]));
    for (const s of seeds) {
      expect({ label: s.label, caseKind: actual.get(s.label)?.case_kind, businessType: actual.get(s.label)?.business_type }).toEqual({
        label: s.label,
        caseKind: s.caseKind,
        businessType: s.expectedBusinessType,
      });
    }
  });

  it('可重跑：再執行一次，筆數與資料不變', async () => {
    await runMigration();
    expect(await countByKind()).toEqual(before);
  });

  it('app_rw 寫入舊值 master_lease 被資料庫拒絕', async () => {
    const client = await dbh.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.org_id', $1, true)`, [orgB]);
      await expect(
        client.query(`INSERT INTO org.cases (id, org_id, kind, state, business_type, title, case_kind) VALUES ($1, $2, 'lease', 'draft', 'master_lease', 'x', 'sublease')`, [newUlid(), orgB]),
      ).rejects.toThrow(/cases_business_type_check/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('app_rw 寫入包租案件帶業務類型被拒絕，租賃案件沒有業務類型被拒絕', async () => {
    const client = await dbh.pool.connect();
    try {
      for (const [businessType, caseKind] of [
        ['self_managed', 'master_lease'],
        ['managed', 'sublease'],
        [null, 'lease'],
      ] as const) {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.org_id', $1, true)`, [orgB]);
        await expect(
          client.query(`INSERT INTO org.cases (id, org_id, kind, state, business_type, title, case_kind) VALUES ($1, $2, 'lease', 'draft', $3, 'x', $4)`, [newUlid(), orgB, businessType, caseKind]),
        ).rejects.toThrow(/cases_business_type_only_lease/);
        await client.query('ROLLBACK');
      }
    } finally {
      client.release();
    }
  });

  it('押金帳戶規則的值域只有自管與代管', async () => {
    await expect(
      dbh.owner.query(`INSERT INTO control.deposit_holder_rules (rule_id, version, business_type, action, notify_mandator) VALUES ('DHR-99', 1, 'master_lease', 'allow', false)`),
    ).rejects.toThrow(/deposit_holder_rules_business_type_check/);
  });
});
