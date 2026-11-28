import { copyFile, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../pg/migrate';
import { MIGRATIONS_DIR } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';

// MIL-203：migration 0093 把業務類型縮成自管與代管，只留給租賃案件（ADR-0030 決議 3）。
// 做法：先只套用 0092 以前的 migration，用舊值寫入各種既有案件，再套用 0093，檢查筆數、案件種類與業務類型。
// org.cases 是 FORCE RLS，所以每次讀寫都先設定組織脈絡（app.org_id），與 migration 內的回填方式相同。
// 真實 PostgreSQL 版本在 business-type-migration.pg.test.ts。

const MIGRATION = '0093_business_type_lease_only.sql';

interface Seed {
  label: string;
  orgId: string;
  kind: 'lease' | 'management';
  /** 舊資料的業務類型，包含舊值 master_lease。 */
  businessType: 'self_managed' | 'managed' | 'master_lease' | null;
  caseKind: 'lease' | 'management' | 'master_lease' | 'sublease';
  /** 0093 之後的業務類型。 */
  expectedBusinessType: 'self_managed' | 'managed' | null;
}

const SEEDS = (ownerOrg: string, practiceOrg: string): Seed[] => [
  { label: '自管租賃', orgId: ownerOrg, kind: 'lease', businessType: 'self_managed', caseKind: 'lease', expectedBusinessType: 'self_managed' },
  { label: '另一筆自管租賃', orgId: ownerOrg, kind: 'lease', businessType: 'self_managed', caseKind: 'lease', expectedBusinessType: 'self_managed' },
  { label: '屋主的包租案件', orgId: ownerOrg, kind: 'lease', businessType: 'self_managed', caseKind: 'master_lease', expectedBusinessType: null },
  { label: '屋主的委託管理', orgId: ownerOrg, kind: 'management', businessType: null, caseKind: 'management', expectedBusinessType: null },
  { label: '代管租賃', orgId: practiceOrg, kind: 'lease', businessType: 'managed', caseKind: 'lease', expectedBusinessType: 'managed' },
  { label: '業者的包租案件', orgId: practiceOrg, kind: 'lease', businessType: 'self_managed', caseKind: 'master_lease', expectedBusinessType: null },
  { label: '業者的轉租案件', orgId: practiceOrg, kind: 'lease', businessType: 'master_lease', caseKind: 'sublease', expectedBusinessType: null },
  { label: '另一筆轉租案件', orgId: practiceOrg, kind: 'lease', businessType: 'master_lease', caseKind: 'sublease', expectedBusinessType: null },
  { label: '業者的委託管理', orgId: practiceOrg, kind: 'management', businessType: null, caseKind: 'management', expectedBusinessType: null },
];

describe('業務類型只留給租賃案件（0093）', () => {
  let db: PGlite;
  let workDir: string;
  const ownerOrg = newUlid();
  const practiceOrg = newUlid();
  const seeds = SEEDS(ownerOrg, practiceOrg);

  const inOrg = async <T>(orgId: string, fn: () => Promise<T>): Promise<T> => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      return await fn();
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  };

  const rowsOf = (orgId: string) =>
    inOrg(orgId, async () => {
      const { rows } = await db.query<{ title: string; case_kind: string; business_type: string | null }>(
        'SELECT title, case_kind, business_type FROM org.cases',
      );
      return new Map(rows.map((r) => [r.title, r]));
    });

  const countAll = async (): Promise<number> => {
    let total = 0;
    for (const orgId of [ownerOrg, practiceOrg]) {
      total += await inOrg(orgId, async () => Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM org.cases')).rows[0].n));
    }
    return total;
  };

  let before = 0;

  beforeAll(async () => {
    // 只複製 0093 以前的 migration，模擬套用前的資料庫
    workDir = await mkdtemp(path.join(tmpdir(), 'mil203-'));
    for (const name of (await readdir(MIGRATIONS_DIR)).filter((n) => n.endsWith('.sql') && n < MIGRATION)) {
      await copyFile(path.join(MIGRATIONS_DIR, name), path.join(workDir, name));
    }
    db = new PGlite();
    await db.waitReady;
    await migrate(db, { dir: workDir, runAs: 'app_owner' });
    await db.exec('SET ROLE app_owner');
    for (const [id, kind, name] of [
      [ownerOrg, 'owner', '屋主組織'],
      [practiceOrg, 'practice', '業者組織'],
    ]) {
      await db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, $2, $3)`, [id, name, kind]);
    }
    for (const s of seeds) {
      await inOrg(s.orgId, () =>
        db.query(
          `INSERT INTO org.cases (id, org_id, kind, state, business_type, title, case_kind) VALUES ($1, $2, $3, 'active', $4, $5, $6)`,
          [newUlid(), s.orgId, s.kind, s.businessType, s.label, s.caseKind],
        ),
      );
    }
    before = await countAll();

    await copyFile(path.join(MIGRATIONS_DIR, MIGRATION), path.join(workDir, MIGRATION));
    const applied = await migrate(db, { dir: workDir, runAs: 'app_owner' });
    expect(applied).toEqual([MIGRATION]);
  });

  afterAll(async () => {
    await db.close();
    await rm(workDir, { recursive: true, force: true });
  });

  it('遷移前後案件的筆數相同，各案件種類的筆數也相同', async () => {
    expect(before).toBe(seeds.length);
    expect(await countAll()).toBe(before);
    const rows = [...(await rowsOf(ownerOrg)).values(), ...(await rowsOf(practiceOrg)).values()];
    const countOf = (kind: string) => rows.filter((r) => r.case_kind === kind).length;
    for (const kind of ['lease', 'management', 'master_lease', 'sublease']) {
      expect(countOf(kind), kind).toBe(seeds.filter((s) => s.caseKind === kind).length);
    }
  });

  it('案件種類不變，包租案件與轉租案件的業務類型改成 NULL，租賃案件的業務類型不變', async () => {
    const actual = new Map([...(await rowsOf(ownerOrg)), ...(await rowsOf(practiceOrg))]);
    for (const s of seeds) {
      expect({ label: s.label, ...pick(actual.get(s.label)) }).toEqual({
        label: s.label,
        caseKind: s.caseKind,
        businessType: s.expectedBusinessType,
      });
    }
  });

  it('資料庫沒有任何舊值 master_lease', async () => {
    for (const orgId of [ownerOrg, practiceOrg]) {
      const n = await inOrg(orgId, async () =>
        Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM org.cases WHERE business_type = 'master_lease'`)).rows[0].n),
      );
      expect(n).toBe(0);
    }
  });

  describe('0093 之後的寫入', () => {
    const insert = (orgId: string, columns: string, values: unknown[], title = 'x') =>
      inOrg(orgId, () =>
        db.query(`INSERT INTO org.cases (id, org_id, ${columns}, title) VALUES ($1, $2, ${values.map((_, i) => `$${i + 3}`).join(', ')}, $${values.length + 3})`, [
          newUlid(),
          orgId,
          ...values,
          title,
        ]),
      );

    it('資料庫拒絕舊值 master_lease', async () => {
      await expect(insert(practiceOrg, 'kind, state, business_type, case_kind', ['lease', 'draft', 'master_lease', 'sublease'])).rejects.toThrow(
        /cases_business_type_check/,
      );
      await expect(insert(practiceOrg, 'kind, state, business_type', ['lease', 'draft', 'master_lease'])).rejects.toThrow(/cases_business_type_check/);
    });

    it.each([
      ['包租案件帶業務類型', 'lease', 'self_managed', 'master_lease'],
      ['轉租案件帶業務類型', 'lease', 'managed', 'sublease'],
      ['委託管理案件帶業務類型', 'management', 'managed', 'management'],
    ])('資料庫拒絕非租賃案件帶業務類型：%s', async (_name, kind, businessType, caseKind) => {
      await expect(insert(practiceOrg, 'kind, state, business_type, case_kind', [kind, 'draft', businessType, caseKind])).rejects.toThrow(
        /cases_business_type_only_lease/,
      );
    });

    it('資料庫拒絕租賃案件沒有業務類型', async () => {
      await expect(insert(practiceOrg, 'kind, state, business_type, case_kind', ['lease', 'draft', null, 'lease'])).rejects.toThrow(
        /cases_business_type_only_lease/,
      );
    });

    it.each([
      ['委託管理案件的 kind 卻是 lease', 'lease', 'management'],
      ['租賃案件的 kind 卻是 management', 'management', 'lease'],
    ])('資料庫拒絕案件種類與 kind 矛盾：%s', async (_name, kind, caseKind) => {
      const businessType = caseKind === 'lease' ? 'managed' : null;
      await expect(insert(practiceOrg, 'kind, state, business_type, case_kind', [kind, 'draft', businessType, caseKind])).rejects.toThrow(
        /cases_case_kind_consistent|cases_business_type_only_lease/,
      );
    });

    it('包租案件與轉租案件沒有業務類型：允許', async () => {
      await insert(practiceOrg, 'kind, state, business_type, case_kind', ['lease', 'draft', null, 'master_lease'], 'ml');
      await insert(practiceOrg, 'kind, state, business_type, case_kind', ['lease', 'draft', null, 'sublease'], 'sub');
      const rows = await rowsOf(practiceOrg);
      expect(pick(rows.get('ml'))).toEqual({ caseKind: 'master_lease', businessType: null });
      expect(pick(rows.get('sub'))).toEqual({ caseKind: 'sublease', businessType: null });
    });

    it('舊的呼叫端不寫 case_kind：有業務類型的補成租賃案件，委託管理補成委託管理案件', async () => {
      await insert(practiceOrg, 'kind, state, business_type', ['lease', 'draft', 'managed'], 'n1');
      await insert(practiceOrg, 'kind, state', ['management', 'draft'], 'n2');
      const rows = await rowsOf(practiceOrg);
      expect(rows.get('n1')?.case_kind).toBe('lease');
      expect(rows.get('n2')?.case_kind).toBe('management');
    });

    it('舊的呼叫端不寫 case_kind 也沒有業務類型：補不出案件種類，被擋下，不猜', async () => {
      await expect(insert(practiceOrg, 'kind, state', ['lease', 'draft'], 'n3')).rejects.toThrow(/case_kind/);
    });
  });

  describe('押金帳戶規則的業務類型', () => {
    it('值域只有自管與代管，規則表現有的列不變', async () => {
      const { rows } = await db.query<{ rule_id: string; business_type: string | null; case_kind: string | null }>(
        'SELECT rule_id, business_type, case_kind FROM control.deposit_holder_rules ORDER BY rule_id',
      );
      expect(rows).toEqual([
        { rule_id: 'DHR-01', business_type: 'managed', case_kind: 'lease' },
        { rule_id: 'DHR-02', business_type: 'managed', case_kind: 'lease' },
        { rule_id: 'DHR-03', business_type: 'managed', case_kind: 'lease' },
        { rule_id: 'DHR-04', business_type: null, case_kind: 'sublease' },
        { rule_id: 'DHR-05', business_type: null, case_kind: null },
      ]);
    });

    it('資料庫拒絕舊值 master_lease', async () => {
      await expect(
        db.query(
          `INSERT INTO control.deposit_holder_rules (rule_id, version, business_type, action, notify_mandator) VALUES ('DHR-99', 1, 'master_lease', 'allow', false)`,
        ),
      ).rejects.toThrow(/deposit_holder_rules_business_type_check/);
    });
  });

  it('可重跑：再執行一次 0093 的 SQL，資料與約束不變', async () => {
    const sql = await readFile(path.join(MIGRATIONS_DIR, MIGRATION), 'utf8');
    await db.exec('BEGIN');
    try {
      await db.exec(sql);
      await db.exec('COMMIT');
    } catch (error) {
      await db.exec('ROLLBACK');
      throw error;
    }
    expect(await countAll()).toBeGreaterThanOrEqual(before);
    const actual = new Map([...(await rowsOf(ownerOrg)), ...(await rowsOf(practiceOrg))]);
    for (const s of seeds) expect(pick(actual.get(s.label))).toEqual({ caseKind: s.caseKind, businessType: s.expectedBusinessType });
    await expect(insert2(practiceOrg)).rejects.toThrow(/cases_business_type_check/);
  });

  const insert2 = (orgId: string) =>
    inOrg(orgId, () =>
      db.query(`INSERT INTO org.cases (id, org_id, kind, state, business_type, title, case_kind) VALUES ($1, $2, 'lease', 'draft', 'master_lease', 'z', 'sublease')`, [
        newUlid(),
        orgId,
      ]),
    );
});

function pick(row: { case_kind: string; business_type: string | null } | undefined) {
  return { caseKind: row?.case_kind, businessType: row?.business_type };
}
