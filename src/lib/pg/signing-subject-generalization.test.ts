import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from './migrate';
import { MIGRATIONS_DIR } from './test-harness';
import { newUlid } from './ulid';

// MIL-138 段一：migration 0103 讓簽章紀錄與失效紀錄支援合約以外的簽署標的。
// 做法：先只套用 0103 之前的 migration，造出升級前的資料，記下每一列，再套用 0103，比對。
// 已簽合約的簽章紀錄是證據：升級後既有的列除了新欄位以外，逐欄相同。
// 資料庫是 PGlite，用管理者身分寫入（繞過 RLS）。RLS 與角色在 *.pg.test.ts 驗證。

type Row = Record<string, unknown>;

let db: PGlite;
let dir: string;
const orgA = newUlid();
const orgB = newUlid();
const contractA = newUlid();
const contractB = newUlid();
const recordSigned = newUlid();
const recordPending = newUlid();
const recordB = newUlid();
const lapseA = newUlid();
const lapseB = newUlid();
const SNAPSHOT = { decidedAt: '2026-11-09T12:00:00+08:00', result: { signable: true, issues: [] } };

const NEW_COLUMNS = ['subject_type', 'other_subject_id', 'subject_id'];
const without = (row: Row): Row => Object.fromEntries(Object.entries(row).filter(([k]) => !NEW_COLUMNS.includes(k)));
const recordRows = async () => (await db.query<Row>('SELECT * FROM org.signature_records ORDER BY id')).rows;
const lapseRows = async () => (await db.query<Row>('SELECT * FROM org.signing_lapses ORDER BY id')).rows;

let beforeRecords: Row[];
let beforeLapses: Row[];

async function seedOrg(orgId: string, contractId: string, taskRef: string) {
  const taskId = newUlid();
  const signerId = newUlid();
  await db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, $2, 'owner')`, [orgId, `組織${taskRef}`]);
  await db.query('INSERT INTO org.contracts (id, org_id) VALUES ($1, $2)', [contractId, orgId]);
  await db.query(
    `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id)
     VALUES ($1, $2, 'mock', $3, 'contract', $4)`,
    [taskId, orgId, taskRef, contractId],
  );
  await db.query(
    `INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email)
     VALUES ($1, $2, $3, 1, 'practitioner', '陳怡君', 'chen@example.com')`,
    [signerId, orgId, taskId],
  );
  return signerId;
}

function insertRecord(id: string, orgId: string, contractId: string, signerId: string, ruleId: string, signAt: unknown) {
  return db.query(
    `INSERT INTO org.signature_records
       (id, org_id, contract_id, signer_id, rule_id, statute_ref, rule_version, practitioner_id, employment_id,
        entity_id, license_kind, concurrent_roles, snapshot_at_send, snapshot_at_sign, created_at)
     VALUES ($1, $2, $3, $4, $5, '租賃條例 §32 第 2、3 款', 1, 'pr-chen', 'emp-pr-chen', 'org-pe-beichen',
             'master_lease', '["party_a"]'::jsonb, $6::jsonb, $7::jsonb, '2026-11-09T04:00:00Z')`,
    [id, orgId, contractId, signerId, ruleId, JSON.stringify(SNAPSHOT), signAt === null ? null : JSON.stringify(signAt)],
  );
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'mil138-migrations-'));
  const all = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  for (const f of all.filter((f) => f < '0103')) await copyFile(path.join(MIGRATIONS_DIR, f), path.join(dir, f));
  db = new PGlite();
  await db.waitReady;
  await migrate(db, { dir, runAs: 'app_owner' });

  const signerA = await seedOrg(orgA, contractA, 'task-a');
  const signerB = await seedOrg(orgB, contractB, 'task-b');
  // 已補簽署快照、還沒補簽署快照、另一個組織同一個席位
  await insertRecord(recordSigned, orgA, contractA, signerA, 'lease.master_lease.practitioner', { decidedAt: '2026-11-10T09:30:00+08:00', result: { signable: true, issues: [] } });
  await insertRecord(recordPending, orgA, contractA, signerA, 'lease.master_lease.second', null);
  await insertRecord(recordB, orgB, contractB, signerB, 'lease.master_lease.practitioner', null);
  for (const [id, orgId, contractId, signerId] of [
    [lapseA, orgA, contractA, signerA],
    [lapseB, orgB, contractB, signerB],
  ]) {
    await db.query(
      `INSERT INTO org.signing_lapses (id, org_id, contract_id, signer_id, rule_id, state, reasons, event_at, void_error, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'lease.master_lease.practitioner', 'void_failed', '["執業證已過期"]'::jsonb,
               '2026-11-10T01:30:00Z', '撤回逾時', '2026-11-10T01:30:00Z', '2026-11-10T01:31:00Z')`,
      [id, orgId, contractId, signerId],
    );
  }
  beforeRecords = await recordRows();
  beforeLapses = await lapseRows();

  // 這個檔只測 0103 當下的狀態。0111（MIL-138 段二）放行點交證明之後的形狀，由 inspection-certificate-schema.test.ts 驗證
  for (const f of all.filter((f) => f >= '0103' && f < '0111')) await copyFile(path.join(MIGRATIONS_DIR, f), path.join(dir, f));
  await migrate(db, { dir, runAs: 'app_owner' });
}, 120_000);

afterAll(async () => {
  await db.close();
  await rm(dir, { recursive: true, force: true });
});

describe('0103：既有的列不被改動', () => {
  it('升級前有資料', () => {
    expect(beforeRecords).toHaveLength(3);
    expect(beforeLapses).toHaveLength(2);
  });

  it('簽章紀錄：除了新欄位以外逐欄相同（簽章內容、時間、雜湊都沒變）', async () => {
    const after = await recordRows();
    expect(after.map(without)).toEqual(beforeRecords);
  });

  it('簽章紀錄：新欄位把既有的列補成合約', async () => {
    for (const row of await recordRows()) {
      expect(row).toMatchObject({ subject_type: 'contract', other_subject_id: null, subject_id: row.contract_id });
    }
  });

  it('失效紀錄：除了新欄位以外逐欄相同', async () => {
    const after = await lapseRows();
    expect(after.map(without)).toEqual(beforeLapses);
  });

  it('失效紀錄：新欄位把既有的列補成合約', async () => {
    for (const row of await lapseRows()) {
      expect(row).toMatchObject({ subject_type: 'contract', other_subject_id: null, subject_id: row.contract_id });
    }
  });
});

describe('0103：簽章紀錄的約束', () => {
  const signerOf = async (orgId: string) =>
    (await db.query<{ id: string }>('SELECT s.id FROM org.signers s WHERE s.org_id = $1', [orgId])).rows[0].id;

  const tryInsert = async (cols: Record<string, unknown>) => {
    const base: Record<string, unknown> = {
      id: newUlid(),
      org_id: orgA,
      contract_id: contractA,
      signer_id: await signerOf(orgA),
      rule_id: `rule.${newUlid()}`,
      statute_ref: 'x',
      rule_version: 1,
      practitioner_id: 'p',
      employment_id: 'e',
      entity_id: 'n',
      license_kind: 'master_lease',
      snapshot_at_send: '{}',
      ...cols,
    };
    const names = Object.keys(base);
    return db.query(
      `INSERT INTO org.signature_records (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
      Object.values(base),
    );
  };

  it('合約的列：指向不存在的合約被外鍵擋下', async () => {
    await expect(tryInsert({ contract_id: newUlid() })).rejects.toThrow(/foreign key|外鍵/i);
  });

  it('合約的列：指向別的組織的合約被外鍵擋下', async () => {
    await expect(tryInsert({ contract_id: contractB })).rejects.toThrow(/foreign key|外鍵/i);
  });

  it('合約的列：contract_id 不得為空', async () => {
    await expect(tryInsert({ contract_id: null })).rejects.toThrow(/subject_shape|not-null|null value/i);
  });

  it('段一只放行合約：其他種類的列被形狀 CHECK 擋下', async () => {
    await expect(
      tryInsert({ subject_type: 'handover_certificate', contract_id: null, other_subject_id: newUlid() }),
    ).rejects.toThrow(/subject_shape/);
  });

  it('合約的列不得同時帶其他標的 ID', async () => {
    await expect(tryInsert({ other_subject_id: newUlid() })).rejects.toThrow(/subject_shape/);
  });

  it('標的種類必須是已登記的種類：未知的種類被擋下，清單含四種（段二加點交證明不用改這條）', async () => {
    await expect(tryInsert({ subject_type: 'lease' })).rejects.toThrow(/check constraint/i);
    for (const table of ['signature_records', 'signing_lapses']) {
      const { rows } = await db.query<{ def: string }>(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'org.${table}'::regclass AND conname = '${table}_subject_type_check'`,
      );
      for (const type of ['contract', 'handover_certificate', 'deposit_settlement', 'deposit_refund_certificate']) {
        expect(rows[0].def).toContain(`'${type}'`);
      }
    }
  });

  it('同一個標的內，一個席位一列', async () => {
    await expect(tryInsert({ rule_id: 'lease.master_lease.practitioner' })).rejects.toThrow(/duplicate|unique|重複/i);
  });

  it('兩個組織的同一個席位各寫一列都成功', async () => {
    const rows = (await db.query('SELECT 1 FROM org.signature_records WHERE rule_id = $1', ['lease.master_lease.practitioner'])).rows;
    expect(rows).toHaveLength(2);
  });

  it('寫入後不得修改：既有欄位與新欄位都擋', async () => {
    await expect(db.query(`UPDATE org.signature_records SET statute_ref = 'y' WHERE id = $1`, [recordSigned])).rejects.toThrow(/寫入後不得修改/);
    await expect(db.query(`UPDATE org.signature_records SET other_subject_id = $2 WHERE id = $1`, [recordSigned, newUlid()])).rejects.toThrow(/寫入後不得修改/);
    await expect(db.query(`UPDATE org.signature_records SET subject_type = 'handover_certificate' WHERE id = $1`, [recordSigned])).rejects.toThrow(/寫入後不得修改/);
    await expect(db.query(`UPDATE org.signature_records SET contract_id = $2 WHERE id = $1`, [recordSigned, newUlid()])).rejects.toThrow(/寫入後不得修改/);
    await expect(db.query(`UPDATE org.signature_records SET snapshot_at_sign = '{}'::jsonb WHERE id = $1`, [recordSigned])).rejects.toThrow(/寫入後不得修改/);
  });

  it('snapshot_at_sign 從空補成一次值仍然允許，補完不得再改', async () => {
    await db.query(`UPDATE org.signature_records SET snapshot_at_sign = '{"ok":true}'::jsonb WHERE id = $1`, [recordPending]);
    await expect(db.query(`UPDATE org.signature_records SET snapshot_at_sign = '{"ok":false}'::jsonb WHERE id = $1`, [recordPending])).rejects.toThrow(/寫入後不得修改/);
  });

  it('刪除一律擋下', async () => {
    await expect(db.query('DELETE FROM org.signature_records WHERE id = $1', [recordB])).rejects.toThrow(/不得刪除/);
  });

  it('已有簽章紀錄的合約不能被刪除', async () => {
    await expect(db.query('DELETE FROM org.contracts WHERE id = $1', [contractA])).rejects.toThrow(/foreign key|外鍵/i);
  });
});

describe('0103：失效紀錄的約束', () => {
  const tryInsert = async (cols: Record<string, unknown>) => {
    const signer = (await db.query<{ id: string }>('SELECT id FROM org.signers WHERE org_id = $1', [orgA])).rows[0].id;
    const base: Record<string, unknown> = {
      id: newUlid(),
      org_id: orgA,
      contract_id: contractA,
      signer_id: signer,
      rule_id: `rule.${newUlid()}`,
      state: 'void_pending',
      event_at: new Date('2026-11-10T00:00:00Z'),
      ...cols,
    };
    const names = Object.keys(base);
    return db.query(
      `INSERT INTO org.signing_lapses (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
      Object.values(base),
    );
  };

  it('指向不存在的合約被外鍵擋下', async () => {
    await expect(tryInsert({ contract_id: newUlid() })).rejects.toThrow(/foreign key|外鍵/i);
  });

  it('指向別的組織的合約被外鍵擋下', async () => {
    await expect(tryInsert({ contract_id: contractB })).rejects.toThrow(/foreign key|外鍵/i);
  });

  it('段一只放行合約', async () => {
    await expect(tryInsert({ subject_type: 'handover_certificate', contract_id: null, other_subject_id: newUlid() })).rejects.toThrow(/subject_shape/);
    await expect(tryInsert({ contract_id: null })).rejects.toThrow(/subject_shape|not-null|null value/i);
  });

  it('同一個標的內，一個席位一列', async () => {
    await expect(tryInsert({ rule_id: 'lease.master_lease.practitioner' })).rejects.toThrow(/duplicate|unique|重複/i);
  });

  it('狀態仍可轉移（失效紀錄不是證據表，沒有守門觸發器）', async () => {
    await db.query(`UPDATE org.signing_lapses SET state = 'voided' WHERE id = $1`, [lapseB]);
    expect((await db.query<{ state: string }>('SELECT state FROM org.signing_lapses WHERE id = $1', [lapseB])).rows[0].state).toBe('voided');
  });
});

describe('0103：既有的保護仍在', () => {
  it('兩張表仍啟用並強制 RLS，政策只剩 org_isolation', async () => {
    for (const table of ['signature_records', 'signing_lapses']) {
      const { rows } = await db.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'org.${table}'::regclass`,
      );
      expect(rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
      const policies = await db.query<{ policyname: string }>(
        'SELECT policyname FROM pg_policies WHERE schemaname = $1 AND tablename = $2',
        ['org', table],
      );
      expect(policies.rows.map((p) => p.policyname)).toEqual(['org_isolation']);
    }
  });

  it('簽章紀錄的兩個觸發器仍在', async () => {
    const { rows } = await db.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = 'org.signature_records'::regclass AND NOT tgisinternal ORDER BY tgname`,
    );
    expect(rows.map((r) => r.tgname)).toEqual(['signature_records_immutable', 'signature_records_no_delete']);
  });

  it('舊的唯一鍵與合約外鍵沒有被刪除，新的唯一鍵含 org_id', async () => {
    for (const [table, key, newKey] of [
      ['signature_records', 'signature_records_org_id_contract_id_rule_id_key', 'signature_records_subject_rule_key'],
      ['signing_lapses', 'signing_lapses_org_id_contract_id_rule_id_key', 'signing_lapses_subject_rule_key'],
    ]) {
      const { rows } = await db.query<{ conname: string; def: string }>(
        `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'org.${table}'::regclass`,
      );
      const byName = new Map(rows.map((r) => [r.conname, r.def]));
      expect(byName.get(key)).toBe('UNIQUE (org_id, contract_id, rule_id)');
      expect(byName.get(newKey)).toBe('UNIQUE (org_id, subject_type, subject_id, rule_id)');
      expect([...byName.values()]).toContain('FOREIGN KEY (org_id, contract_id) REFERENCES org.contracts(org_id, id)');
    }
  });
});
