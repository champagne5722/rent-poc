import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';

// 案件種類與業務類型的資料庫約束（ADR-0030 決議 1 到 5，MIL-195、MIL-203）。以 app_rw 寫入，RLS 生效。

let testDb: TestDb;
let db: PGliteInterface;
const ownerOrg = newUlid();
const practiceOrg = newUlid();

beforeAll(async () => {
  testDb = await createTestDb();
  db = await testDb.fresh();
  await asRole(db, 'app_owner', () =>
    db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '屋主組織', 'owner'), ($2, '業者組織', 'practice')`, [ownerOrg, practiceOrg]),
  );
});
afterAll(() => testDb.close());

async function insertCase(orgId: string, columns: Record<string, unknown>): Promise<string> {
  const row: Record<string, unknown> = { id: newUlid(), org_id: orgId, state: 'draft', title: 'x', ...columns };
  const names = Object.keys(row);
  await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
  await db.query(`INSERT INTO org.cases (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  return row.id as string;
}

describe('案件種類', () => {
  it('必填：呼叫端沒寫時擋下，資料庫不補值', async () => {
    await expect(insertCase(practiceOrg, { business_type: 'managed' })).rejects.toThrow(/case_kind/);
  });

  it('只有四個值', async () => {
    await expect(insertCase(practiceOrg, { case_kind: 'rental', business_type: 'managed' })).rejects.toThrow(/check constraint/);
  });
});

describe('業務類型', () => {
  it('資料庫拒絕舊值 master_lease', async () => {
    await expect(insertCase(practiceOrg, { case_kind: 'lease', business_type: 'master_lease' })).rejects.toThrow(/cases_business_type_check/);
  });

  it.each([
    ['包租案件帶業務類型', 'self_managed', 'master_lease'],
    ['轉租案件帶業務類型', 'managed', 'sublease'],
    ['委託管理案件帶業務類型', 'managed', 'management'],
  ])('資料庫拒絕非租賃案件帶業務類型：%s', async (_name, businessType, caseKind) => {
    await expect(insertCase(practiceOrg, { case_kind: caseKind, business_type: businessType })).rejects.toThrow(/cases_business_type_only_lease/);
  });

  it('資料庫拒絕租賃案件沒有業務類型', async () => {
    await expect(insertCase(practiceOrg, { case_kind: 'lease', business_type: null })).rejects.toThrow(/cases_business_type_only_lease/);
  });

  it('包租案件與轉租案件沒有業務類型：允許', async () => {
    await expect(insertCase(practiceOrg, { case_kind: 'master_lease' })).resolves.toBeTruthy();
    await expect(insertCase(practiceOrg, { case_kind: 'sublease' })).resolves.toBeTruthy();
  });
});

describe('每個案件種類允許的狀態與委託期間', () => {
  it.each(['lease', 'master_lease', 'sublease'])('%s 沒有委託管理案件的狀態', async (caseKind) => {
    const businessType = caseKind === 'lease' ? 'managed' : null;
    await expect(insertCase(practiceOrg, { case_kind: caseKind, business_type: businessType, state: 'terminated' })).rejects.toThrow(
      /cases_state_by_case_kind/,
    );
  });

  it('委託管理案件沒有退租與結算的狀態', async () => {
    await expect(insertCase(practiceOrg, { case_kind: 'management', state: 'settling' })).rejects.toThrow(/cases_state_by_case_kind/);
  });

  it('只有委託管理案件有委託期間', async () => {
    await expect(insertCase(practiceOrg, { case_kind: 'sublease', valid_until: '2027-01-01' })).rejects.toThrow(/cases_valid_until_only_management/);
    await expect(insertCase(practiceOrg, { case_kind: 'management', valid_until: '2027-01-01' })).resolves.toBeTruthy();
  });
});

describe('轉租案件連到的包租案件', () => {
  it('轉租案件可以連到同組織的包租案件', async () => {
    const master = await insertCase(practiceOrg, { case_kind: 'master_lease', state: 'active' });
    const sub = await insertCase(practiceOrg, { case_kind: 'sublease', linked_master_lease_case_id: master });
    const { rows } = await db.query('SELECT linked_master_lease_case_id AS l FROM org.cases WHERE id = $1', [sub]);
    expect(rows).toEqual([{ l: master }]);
  });

  it('只有轉租案件能填連結', async () => {
    const master = await insertCase(practiceOrg, { case_kind: 'master_lease', state: 'active' });
    await expect(insertCase(practiceOrg, { case_kind: 'lease', business_type: 'managed', linked_master_lease_case_id: master })).rejects.toThrow(
      /cases_linked_master_lease/,
    );
  });

  it('連結不得指到別的組織的案件（複合外鍵）', async () => {
    const foreign = await insertCase(ownerOrg, { case_kind: 'master_lease', state: 'active' });
    await expect(insertCase(practiceOrg, { case_kind: 'sublease', linked_master_lease_case_id: foreign })).rejects.toThrow(
      /foreign key|linked_master_lease/i,
    );
  });
});

describe('押金帳戶規則的業務類型', () => {
  it('規則看案件種類，只有租賃案件再看業務類型', async () => {
    const { rows } = await db.query('SELECT rule_id, business_type, case_kind FROM control.deposit_holder_rules ORDER BY rule_id');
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
      asRole(db, 'app_owner', () =>
        db.query(
          `INSERT INTO control.deposit_holder_rules (rule_id, version, business_type, action, notify_mandator) VALUES ('DHR-99', 1, 'master_lease', 'allow', false)`,
        ),
      ),
    ).rejects.toThrow(/deposit_holder_rules_business_type_check/);
  });
});
