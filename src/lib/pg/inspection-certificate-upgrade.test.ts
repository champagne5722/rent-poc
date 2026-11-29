import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from './migrate';
import { MIGRATIONS_DIR } from './test-harness';
import { newUlid } from './ulid';

// MIL-138 段二：migration 0111 放行點交證明，並為簽章紀錄與失效紀錄的 other_subject_id 加外鍵。
// 做法同 0103 的測試：先只套用 0111 之前的 migration，造出升級前的資料，記下每一列，再套用 0111，比對。
// 已簽合約的簽章紀錄是證據：0111 之後既有的列逐欄相同，合約的列的保護沒有降低。
// 資料庫是 PGlite，用管理者身分寫入（繞過 RLS）。角色與政策的行為在 inspection-certificate-schema.test.ts。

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
const CASE_A = newUlid();
const CASE_B = newUlid();
const certA = newUlid();
const certB = newUlid();

const recordRows = async () => (await db.query<Row>('SELECT * FROM org.signature_records ORDER BY id')).rows;
const lapseRows = async () => (await db.query<Row>('SELECT * FROM org.signing_lapses ORDER BY id')).rows;

let beforeRecords: Row[];
let beforeLapses: Row[];

async function seedContractOrg(orgId: string, contractId: string, taskRef: string) {
  const taskId = newUlid();
  const signerId = newUlid();
  await db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, $2, 'owner')`, [orgId, `組織${taskRef}`]);
  await db.query('INSERT INTO org.contracts (id, org_id) VALUES ($1, $2)', [contractId, orgId]);
  await db.query(
    `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $3, 'contract', $4)`,
    [taskId, orgId, taskRef, contractId],
  );
  await db.query(
    `INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email) VALUES ($1, $2, $3, 1, 'practitioner', '陳怡君', 'chen@example.com')`,
    [signerId, orgId, taskId],
  );
  return signerId;
}

function insertContractRecord(id: string, orgId: string, contractId: string, signerId: string, ruleId: string, signAt: unknown) {
  return db.query(
    `INSERT INTO org.signature_records
       (id, org_id, contract_id, signer_id, rule_id, statute_ref, rule_version, practitioner_id, employment_id,
        entity_id, license_kind, concurrent_roles, snapshot_at_send, snapshot_at_sign, created_at)
     VALUES ($1, $2, $3, $4, $5, '租賃條例 §32 第 2、3 款', 1, 'pr-chen', 'emp-pr-chen', 'org-pe-beichen',
             'master_lease', '["party_a"]'::jsonb, $6::jsonb, $7::jsonb, '2026-11-09T04:00:00Z')`,
    [id, orgId, contractId, signerId, ruleId, JSON.stringify(SNAPSHOT), signAt === null ? null : JSON.stringify(signAt)],
  );
}

/** 建案件、已確認的點交紀錄與一列點交證明。證明的簽署任務與簽署人另外建。 */
async function seedCertificate(orgId: string, caseId: string, certId: string) {
  const partyId = newUlid();
  await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '測試人')`, [partyId, `${partyId.toLowerCase()}@example.com`]);
  await db.query(
    `INSERT INTO org.cases (id, org_id, kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', 'managed', '測試案件')`,
    [caseId, orgId],
  );
  await db.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), orgId, caseId, partyId]);
  const recordId = newUlid();
  await db.query(`INSERT INTO org.inspection_records (id, org_id, case_id, kind, created_by_party_id) VALUES ($1, $2, $3, 'move_in', $4)`, [recordId, orgId, caseId, partyId]);
  await db.query(
    `UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`,
    [recordId, partyId],
  );
  await db.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, 'lessee')`, [newUlid(), orgId, caseId, recordId, partyId]);
  await db.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [recordId]);
  await db.query(
    `INSERT INTO org.inspection_certificates (id, org_id, case_id, inspection_id, kind, content, content_sha256, generated_by_party_id)
     VALUES ($1, $2, $3, $4, 'move_in', '{"version":1}'::jsonb, $5, $6)`,
    [certId, orgId, caseId, recordId, 'c'.repeat(64), partyId],
  );
  const taskId = newUlid();
  const signerId = newUlid();
  await db.query(
    `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $3, 'handover_certificate', $4)`,
    [taskId, orgId, `task-${certId}`, certId],
  );
  await db.query(
    `INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email) VALUES ($1, $2, $3, 1, 'practitioner', '陳怡君', 'chen@example.com')`,
    [signerId, orgId, taskId],
  );
  return { signerId, recordId };
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'mil138-seg2-migrations-'));
  const all = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  for (const f of all.filter((f) => f < '0111')) await copyFile(path.join(MIGRATIONS_DIR, f), path.join(dir, f));
  db = new PGlite();
  await db.waitReady;
  await migrate(db, { dir, runAs: 'app_owner' });

  const signerA = await seedContractOrg(orgA, contractA, 'task-a');
  const signerB = await seedContractOrg(orgB, contractB, 'task-b');
  await insertContractRecord(recordSigned, orgA, contractA, signerA, 'lease.master_lease.practitioner', { decidedAt: '2026-11-10T09:30:00+08:00', result: { signable: true, issues: [] } });
  await insertContractRecord(recordPending, orgA, contractA, signerA, 'lease.master_lease.second', null);
  await insertContractRecord(recordB, orgB, contractB, signerB, 'lease.master_lease.practitioner', null);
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

  for (const f of all.filter((f) => f >= '0111')) await copyFile(path.join(MIGRATIONS_DIR, f), path.join(dir, f));
  await migrate(db, { dir, runAs: 'app_owner' });
}, 120_000);

afterAll(async () => {
  await db.close();
  await rm(dir, { recursive: true, force: true });
});

describe('0111：既有的簽章紀錄與失效紀錄不被改動', () => {
  it('升級前有資料', () => {
    expect(beforeRecords).toHaveLength(3);
    expect(beforeLapses).toHaveLength(2);
  });

  it('簽章紀錄：逐欄相同，簽章內容、時間、雜湊都沒變（0111 沒有新增欄位，也沒有 UPDATE）', async () => {
    expect(await recordRows()).toEqual(beforeRecords);
  });

  it('失效紀錄：逐欄相同', async () => {
    expect(await lapseRows()).toEqual(beforeLapses);
  });
});

describe('0111：合約的列的保護沒有降低', () => {
  const signerOf = async (orgId: string) => (await db.query<{ id: string }>(`SELECT s.id FROM org.signers s JOIN org.sign_tasks t ON t.id = s.sign_task_id WHERE s.org_id = $1 AND t.subject_type = 'contract'`, [orgId])).rows[0].id;
  const tryRecord = async (cols: Record<string, unknown>) => {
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
    return db.query(`INSERT INTO org.signature_records (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(base));
  };

  it('指向不存在或別的組織的合約被外鍵擋下', async () => {
    await expect(tryRecord({ contract_id: newUlid() })).rejects.toThrow(/foreign key|外鍵/i);
    await expect(tryRecord({ contract_id: contractB })).rejects.toThrow(/foreign key|外鍵/i);
  });

  it('合約的列：contract_id 不得為空，不得同時帶其他標的 ID', async () => {
    await expect(tryRecord({ contract_id: null })).rejects.toThrow(/subject_shape|not-null|null value/i);
    await expect(tryRecord({ other_subject_id: certA })).rejects.toThrow(/subject_shape/);
  });

  it('合約的列不能冒充點交證明：標的種類是點交證明卻帶 contract_id 被擋下', async () => {
    await expect(tryRecord({ subject_type: 'handover_certificate', other_subject_id: certA })).rejects.toThrow(/subject_shape/);
  });

  it('形狀 CHECK 沒有放行還沒做的種類：押金結算單與退還證明的列寫不進來', async () => {
    for (const type of ['deposit_settlement', 'deposit_refund_certificate']) {
      await expect(tryRecord({ subject_type: type, contract_id: null, other_subject_id: newUlid() })).rejects.toThrow(/subject_shape/);
    }
  });

  it('兩張表仍啟用並強制 RLS，政策只剩 org_isolation', async () => {
    for (const table of ['signature_records', 'signing_lapses']) {
      const { rows } = await db.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'org.${table}'::regclass`);
      expect(rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
      const policies = await db.query<{ policyname: string }>('SELECT policyname FROM pg_policies WHERE schemaname = $1 AND tablename = $2', ['org', table]);
      expect(policies.rows.map((p) => p.policyname)).toEqual(['org_isolation']);
    }
  });

  it('簽章紀錄的兩個觸發器仍在，守門函式沒有被換掉', async () => {
    const { rows } = await db.query<{ tgname: string }>(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'org.signature_records'::regclass AND NOT tgisinternal ORDER BY tgname`);
    expect(rows.map((r) => r.tgname)).toEqual(['signature_records_immutable', 'signature_records_no_delete']);
    await expect(db.query(`UPDATE org.signature_records SET statute_ref = 'y' WHERE id = $1`, [recordSigned])).rejects.toThrow(/寫入後不得修改/);
    await expect(db.query('DELETE FROM org.signature_records WHERE id = $1', [recordB])).rejects.toThrow(/不得刪除/);
  });

  it('所有舊的約束都還在：唯一鍵、合約外鍵、新的唯一鍵含 org_id；形狀 CHECK 只有一條，名字沒變', async () => {
    for (const [table, key, newKey, shape] of [
      ['signature_records', 'signature_records_org_id_contract_id_rule_id_key', 'signature_records_subject_rule_key', 'signature_records_subject_shape'],
      ['signing_lapses', 'signing_lapses_org_id_contract_id_rule_id_key', 'signing_lapses_subject_rule_key', 'signing_lapses_subject_shape'],
    ]) {
      const { rows } = await db.query<{ conname: string; def: string }>(`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'org.${table}'::regclass`);
      const byName = new Map(rows.map((r) => [r.conname, r.def]));
      expect(byName.get(key)).toBe('UNIQUE (org_id, contract_id, rule_id)');
      expect(byName.get(newKey)).toBe('UNIQUE (org_id, subject_type, subject_id, rule_id)');
      expect([...byName.values()]).toContain('FOREIGN KEY (org_id, contract_id) REFERENCES org.contracts(org_id, id)');
      expect(rows.filter((r) => r.conname.includes('subject_shape')).map((r) => r.conname)).toEqual([shape]);
      expect(byName.get(shape)).toMatch(/subject_type = 'contract'[\s\S]*contract_id IS NOT NULL[\s\S]*other_subject_id IS NULL/);
    }
  });
});

describe('0111：點交證明的列', () => {
  let signerA: string;
  let recordA: string;
  let signerB: string;
  const certRecord = (cols: Record<string, unknown>) => {
    const base: Record<string, unknown> = {
      id: newUlid(),
      org_id: orgA,
      subject_type: 'handover_certificate',
      other_subject_id: certA,
      signer_id: signerA,
      rule_id: 'handover_certificate.managed.practitioner',
      statute_ref: '§32 第 4 款',
      rule_version: 3,
      practitioner_id: 'p',
      employment_id: 'e',
      entity_id: 'n',
      license_kind: 'management',
      snapshot_at_send: '{}',
      ...cols,
    };
    const names = Object.keys(base);
    return db.query(`INSERT INTO org.signature_records (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(base));
  };

  beforeAll(async () => {
    // 兩個組織各有案件與點交證明（orgA、orgB 已在上面建好）
    const a = await seedCertificate(orgA, CASE_A, certA);
    const b = await seedCertificate(orgB, CASE_B, certB);
    signerA = a.signerId;
    recordA = a.recordId;
    signerB = b.signerId;
  });

  it('放行點交證明：合約欄位為空、other_subject_id 指向同組織的點交證明', async () => {
    await certRecord({});
    const { rows } = await db.query<Row>(`SELECT subject_type, contract_id, other_subject_id, subject_id FROM org.signature_records WHERE subject_type = 'handover_certificate'`);
    expect(rows).toEqual([{ subject_type: 'handover_certificate', contract_id: null, other_subject_id: certA, subject_id: certA }]);
  });

  it('同一個點交證明內，一個席位一列；兩個組織各自的證明可以有同一個席位', async () => {
    await expect(certRecord({})).rejects.toThrow(/duplicate|unique|重複/i);
    await expect(certRecord({ id: newUlid(), org_id: orgB, other_subject_id: certB, signer_id: signerB })).resolves.toBeTruthy();
  });

  it('指向不存在的點交證明被外鍵擋下', async () => {
    await expect(certRecord({ other_subject_id: newUlid(), rule_id: 'x.1' })).rejects.toThrow(/signature_records_other_subject_fkey|foreign key/i);
  });

  it('指向別的組織的點交證明被外鍵擋下（外鍵含 org_id）', async () => {
    await expect(certRecord({ other_subject_id: certB, rule_id: 'x.2' })).rejects.toThrow(/signature_records_other_subject_fkey|foreign key/i);
  });

  it('點交證明的列不得帶 contract_id', async () => {
    await expect(certRecord({ contract_id: contractA, rule_id: 'x.3' })).rejects.toThrow(/subject_shape/);
  });

  it('點交證明的列寫入後不得修改，刪除一律擋下（沿用守門觸發器）', async () => {
    await expect(db.query(`UPDATE org.signature_records SET other_subject_id = $1 WHERE subject_type = 'handover_certificate' AND org_id = $2`, [certB, orgA])).rejects.toThrow(/寫入後不得修改/);
    await expect(db.query(`UPDATE org.signature_records SET subject_type = 'contract' WHERE other_subject_id = $1`, [certA])).rejects.toThrow(/寫入後不得修改/);
    await expect(db.query(`DELETE FROM org.signature_records WHERE other_subject_id = $1`, [certA])).rejects.toThrow(/不得刪除/);
  });

  it('已有簽章紀錄的點交證明不能被刪除：資料庫的外鍵與刪除觸發器各擋一次', async () => {
    await expect(db.query('DELETE FROM org.inspection_certificates WHERE id = $1', [certA])).rejects.toThrow(/不得刪除/);
  });

  it('失效紀錄：點交證明的列用同一套外鍵與形狀', async () => {
    const lapse = (cols: Record<string, unknown>) => {
      const base: Record<string, unknown> = {
        id: newUlid(),
        org_id: orgA,
        subject_type: 'handover_certificate',
        other_subject_id: certA,
        signer_id: signerA,
        rule_id: 'handover_certificate.managed.practitioner',
        state: 'void_pending',
        event_at: new Date('2026-12-01T00:00:00Z'),
        ...cols,
      };
      const names = Object.keys(base);
      return db.query(`INSERT INTO org.signing_lapses (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(base));
    };
    await expect(lapse({})).resolves.toBeTruthy();
    await expect(lapse({})).rejects.toThrow(/duplicate|unique|重複/i);
    await expect(lapse({ other_subject_id: newUlid(), rule_id: 'y.1' })).rejects.toThrow(/signing_lapses_other_subject_fkey|foreign key/i);
    await expect(lapse({ other_subject_id: certB, rule_id: 'y.2' })).rejects.toThrow(/signing_lapses_other_subject_fkey|foreign key/i);
    await expect(lapse({ contract_id: contractA, rule_id: 'y.3' })).rejects.toThrow(/subject_shape/);
    await expect(lapse({ subject_type: 'deposit_settlement', rule_id: 'y.4' })).rejects.toThrow(/subject_shape/);
  });

  it('兩個外鍵都含 org_id', async () => {
    for (const [table, name] of [
      ['signature_records', 'signature_records_other_subject_fkey'],
      ['signing_lapses', 'signing_lapses_other_subject_fkey'],
    ]) {
      const { rows } = await db.query<{ def: string }>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'org.${table}'::regclass AND conname = '${name}'`);
      expect(rows[0].def).toBe('FOREIGN KEY (org_id, other_subject_id) REFERENCES org.inspection_certificates(org_id, id)');
    }
    expect(recordA).toBeTruthy();
  });
});
