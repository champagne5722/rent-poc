import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgDriver } from './drivers';
import { createPgTestDatabase, type PgTestDatabase } from './pg-database-kit';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-138 段一：簽章紀錄與失效紀錄支援合約以外的簽署標的，在真實 PostgreSQL 上驗證（migration 0050_signing）。
// PGlite 的角色與權限模型與真實 PostgreSQL 不同。這裡以 app_rw 的身分確認：
//   1. 合約的列仍受複合外鍵保護：指向不存在的合約，或別的組織的合約，被擋下。
//   2. 段一只放行合約：其他種類的列被形狀 CHECK 擋下。
//   3. 守門觸發器照舊：簽章紀錄寫入後不得修改，也不得刪除。
//   4. RLS 照舊：別的組織讀不到、寫不進。產生欄位不得由呼叫端寫入。
// 只在有 TEST_DATABASE_URL 時執行，說明見 pg-integration.test.ts。

const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('簽署標的泛化（真實 PostgreSQL）', () => {
  let dbh: PgTestDatabase;
  let withTx: WithTx;
  const orgA = newUlid();
  const orgB = newUlid();
  const contractA = newUlid();
  const contractB = newUlid();
  let signerA: string;
  let signerB: string;

  const inOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId }, fn) as Promise<T>;
  const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => inOrg(orgA, fn);
  const inB = <T>(fn: (tx: OrgTx) => Promise<T>) => inOrg(orgB, fn);

  async function seedOrg(orgId: string, contractId: string): Promise<string> {
    return inOrg(orgId, async (tx) => {
      await tx.query('INSERT INTO org.contracts (id, org_id) VALUES ($1, $2)', [contractId, orgId]);
      const taskId = newUlid();
      await tx.query(
        `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id)
         VALUES ($1, $2, 'mock', $3, 'contract', $4)`,
        [taskId, orgId, `ref-${taskId}`, contractId],
      );
      const signerId = newUlid();
      await tx.query(
        `INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email)
         VALUES ($1, $2, $3, 1, 'practitioner', '陳怡君', 'chen@example.com')`,
        [signerId, orgId, taskId],
      );
      return signerId;
    });
  }

  beforeAll(async () => {
    dbh = await createPgTestDatabase(adminUrl!, 4);
    withTx = createWithTx(pgDriver(dbh.pool));
    await dbh.owner.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲'), ($2, '乙')`, [orgA, orgB]);
    signerA = await seedOrg(orgA, contractA);
    signerB = await seedOrg(orgB, contractB);
  });

  afterAll(async () => {
    await dbh?.close();
  });

  const insertRecord = (orgId: string, signerId: string, cols: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = {
      id: newUlid(),
      org_id: orgId,
      contract_id: orgId === orgA ? contractA : contractB,
      signer_id: signerId,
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
    const names = Object.keys(row);
    return inOrg(orgId, (tx) =>
      tx.query(
        `INSERT INTO org.signature_records (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
        Object.values(row),
      ),
    );
  };

  const insertLapse = (orgId: string, signerId: string, cols: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = {
      id: newUlid(),
      org_id: orgId,
      contract_id: orgId === orgA ? contractA : contractB,
      signer_id: signerId,
      rule_id: `rule.${newUlid()}`,
      state: 'void_pending',
      // 失效紀錄的事件時間網站只能寫現在前後 5 分鐘內（沒有簽署任務時；有任務時是任務建立之後）。固定的過去時間會被資料庫擋下（#856，ADR-0115）
      event_at: new Date(),
      ...cols,
    };
    const names = Object.keys(row);
    return inOrg(orgId, (tx) =>
      tx.query(
        `INSERT INTO org.signing_lapses (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
        Object.values(row),
      ),
    );
  };

  describe('簽章紀錄', () => {
    it('合約的列：標的種類預設是合約，標的 ID 由資料庫產生', async () => {
      const { rows } = await insertRecord(orgA, signerA);
      const read = await inA((tx) =>
        tx.query<Record<string, unknown>>(
          'SELECT subject_type, contract_id, other_subject_id, subject_id FROM org.signature_records WHERE id = $1',
          [rows[0].id],
        ),
      );
      expect(read.rows).toEqual([{ subject_type: 'contract', contract_id: contractA, other_subject_id: null, subject_id: contractA }]);
    });

    it('指向不存在的合約被外鍵擋下', async () => {
      await expect(insertRecord(orgA, signerA, { contract_id: newUlid() })).rejects.toThrow(/foreign key/i);
    });

    it('指向別的組織的合約被外鍵擋下', async () => {
      await expect(insertRecord(orgA, signerA, { contract_id: contractB })).rejects.toThrow(/foreign key/i);
    });

    it('在自己的脈絡寫別的組織的 org_id，被 RLS 擋下', async () => {
      await expect(inA((tx) => tx.query(
        `INSERT INTO org.signature_records (id, org_id, contract_id, signer_id, rule_id, statute_ref, rule_version,
           practitioner_id, employment_id, entity_id, license_kind, snapshot_at_send)
         VALUES ($1, $2, $3, $4, 'r', 'x', 1, 'p', 'e', 'n', 'master_lease', '{}'::jsonb)`,
        [newUlid(), orgB, contractB, signerB],
      ))).rejects.toThrow(/row-level security/i);
    });

    it('0111 之後放行點交證明：沒有對應的點交證明時被外鍵擋下。還沒做的種類與混合形狀仍被形狀 CHECK 擋下', async () => {
      await expect(
        insertRecord(orgA, signerA, { subject_type: 'handover_certificate', contract_id: null, other_subject_id: newUlid() }),
      ).rejects.toThrow(/signature_records_other_subject_fkey|foreign key/i);
      await expect(
        insertRecord(orgA, signerA, { subject_type: 'deposit_settlement', contract_id: null, other_subject_id: newUlid() }),
      ).rejects.toThrow(/subject_shape/);
      await expect(insertRecord(orgA, signerA, { other_subject_id: newUlid() })).rejects.toThrow(/subject_shape/);
    });

    it('subject_id 是產生欄位，呼叫端不得寫入', async () => {
      await expect(insertRecord(orgA, signerA, { subject_id: contractA })).rejects.toThrow(/non-DEFAULT|generated/i);
    });

    it('同一個標的內，一個席位一列；另一個組織的同一個席位照常寫入', async () => {
      const ruleId = `rule.${newUlid()}`;
      await insertRecord(orgA, signerA, { rule_id: ruleId });
      await expect(insertRecord(orgA, signerA, { rule_id: ruleId })).rejects.toThrow(/unique|duplicate/i);
      await expect(insertRecord(orgB, signerB, { rule_id: ruleId })).resolves.toBeDefined();
    });

    it('別的組織讀不到、改不到、刪不到', async () => {
      const { rows } = await insertRecord(orgA, signerA);
      const id = rows[0].id as string;
      expect((await inB((tx) => tx.query('SELECT 1 FROM org.signature_records WHERE id = $1', [id]))).rows).toEqual([]);
      expect((await inB((tx) => tx.query(`UPDATE org.signature_records SET snapshot_at_sign = '{}'::jsonb WHERE id = $1 RETURNING id`, [id]))).rows).toEqual([]);
      expect((await inB((tx) => tx.query('DELETE FROM org.signature_records WHERE id = $1 RETURNING id', [id]))).rows).toEqual([]);
    });

    it('守門觸發器：寫入後不得修改，不得刪除，snapshot_at_sign 只能從空補一次', async () => {
      const { rows } = await insertRecord(orgA, signerA);
      const id = rows[0].id as string;
      await expect(inA((tx) => tx.query(`UPDATE org.signature_records SET statute_ref = 'y' WHERE id = $1`, [id]))).rejects.toThrow(/寫入後不得修改/);
      await expect(inA((tx) => tx.query(`UPDATE org.signature_records SET other_subject_id = $2 WHERE id = $1`, [id, newUlid()]))).rejects.toThrow(/寫入後不得修改/);
      await expect(inA((tx) => tx.query(`UPDATE org.signature_records SET subject_type = 'deposit_settlement' WHERE id = $1`, [id]))).rejects.toThrow(/寫入後不得修改/);
      await expect(inA((tx) => tx.query('DELETE FROM org.signature_records WHERE id = $1', [id]))).rejects.toThrow(/不得刪除/);
      await inA((tx) => tx.query(`UPDATE org.signature_records SET snapshot_at_sign = '{"ok":true}'::jsonb WHERE id = $1`, [id]));
      await expect(inA((tx) => tx.query(`UPDATE org.signature_records SET snapshot_at_sign = '{"ok":false}'::jsonb WHERE id = $1`, [id]))).rejects.toThrow(/寫入後不得修改/);
    });
  });

  describe('簽署失效紀錄', () => {
    it('合約的列：標的種類預設是合約，標的 ID 由資料庫產生', async () => {
      const { rows } = await insertLapse(orgA, signerA);
      const read = await inA((tx) =>
        tx.query<Record<string, unknown>>(
          'SELECT subject_type, contract_id, other_subject_id, subject_id FROM org.signing_lapses WHERE id = $1',
          [rows[0].id],
        ),
      );
      expect(read.rows).toEqual([{ subject_type: 'contract', contract_id: contractA, other_subject_id: null, subject_id: contractA }]);
    });

    it('指向不存在或別的組織的合約被外鍵擋下', async () => {
      await expect(insertLapse(orgA, signerA, { contract_id: newUlid() })).rejects.toThrow(/foreign key/i);
      await expect(insertLapse(orgA, signerA, { contract_id: contractB })).rejects.toThrow(/foreign key/i);
    });

    it('0111 之後放行點交證明：沒有對應的點交證明時被外鍵擋下。還沒做的種類仍被形狀 CHECK 擋下', async () => {
      await expect(
        insertLapse(orgA, signerA, { subject_type: 'handover_certificate', contract_id: null, other_subject_id: newUlid() }),
      ).rejects.toThrow(/signing_lapses_other_subject_fkey|foreign key/i);
      await expect(
        insertLapse(orgA, signerA, { subject_type: 'deposit_refund_certificate', contract_id: null, other_subject_id: newUlid() }),
      ).rejects.toThrow(/subject_shape/);
    });

    it('同一個標的內，一個席位一列', async () => {
      const ruleId = `rule.${newUlid()}`;
      await insertLapse(orgA, signerA, { rule_id: ruleId });
      await expect(insertLapse(orgA, signerA, { rule_id: ruleId })).rejects.toThrow(/unique|duplicate/i);
    });

    it('別的組織讀不到', async () => {
      const { rows } = await insertLapse(orgA, signerA);
      expect((await inB((tx) => tx.query('SELECT 1 FROM org.signing_lapses WHERE id = $1', [rows[0].id]))).rows).toEqual([]);
    });
  });
});
