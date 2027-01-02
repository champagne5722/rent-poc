import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CASE_EVENT_TYPES,
  CASE_MEMBER_RELATIONS,
  LEASE_CASE_STATES,
  MANAGEMENT_CASE_STATES,
  type CaseMemberRelation,
} from '../cases';
import { pgliteDriver } from './drivers';
import { CASE_SCOPED_READS } from './rls-cases';
import { insertSignedEvent } from './signed-contract-test-kit';
import { asRole, createTestDb, markCaseSourcedOn, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type WithTx } from './with-tx';

// 案件範圍表的成員讀取矩陣與 schema 一致性（ADR-0016 決議 15，MIL-115）。
// 連線是 PGlite 的 app_rw，RLS 生效。接縫是資料庫本身：以不同身分查表，看得到幾列。

let testDb: TestDb;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

describe('案件表的 schema 與純函式模組的常數一致', () => {
  let db: PGliteInterface;
  let withTx: WithTx;
  const org = newUlid();

  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A')`, [org]));
  });

  async function accepts(sql: string, params: unknown[]): Promise<boolean> {
    try {
      await withTx({ kind: 'org', orgId: org }, (tx) => tx.query(sql, params));
      return true;
    } catch (error) {
      if (/check constraint|violates/.test(String(error))) return false;
      throw error;
    }
  }

  const insertCase = (kind: 'lease' | 'management', state: string) =>
    accepts(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type) VALUES ($1, $2, $3, $4, $5)`, [
      newUlid(),
      org,
      kind,
      state,
      kind === 'lease' ? 'self_managed' : null,
    ]);

  it.each(LEASE_CASE_STATES)('租賃案件接受狀態 %s', async (state) => {
    expect(await insertCase('lease', state)).toBe(true);
  });

  it.each(MANAGEMENT_CASE_STATES)('委託管理案件接受狀態 %s', async (state) => {
    expect(await insertCase('management', state)).toBe(true);
  });

  it('租賃案件拒絕委託管理案件的狀態，反之亦然', async () => {
    expect(await insertCase('lease', 'terminated')).toBe(false);
    expect(await insertCase('lease', 'expired')).toBe(false);
    expect(await insertCase('management', 'move_out')).toBe(false);
    expect(await insertCase('management', 'closed')).toBe(false);
    expect(await insertCase('lease', 'nonsense')).toBe(false);
  });

  it('租賃案件必須有業務類型，委託管理案件不得有', async () => {
    expect(
      await accepts(`INSERT INTO org.cases (id, org_id, case_kind, state) VALUES ($1, $2, 'lease', 'draft')`, [newUlid(), org]),
    ).toBe(false);
    expect(
      await accepts(
        `INSERT INTO org.cases (id, org_id, case_kind, state, business_type) VALUES ($1, $2, 'management', 'draft', 'managed')`,
        [newUlid(), org],
      ),
    ).toBe(false);
  });

  it('案件事件的 type 清單與 CASE_EVENT_TYPES 逐一一致', async () => {
    const caseId = newUlid();
    await withTx({ kind: 'org', orgId: org }, (tx) =>
      tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type) VALUES ($1, $2, 'lease', 'draft', 'self_managed')`, [
        caseId,
        org,
      ]),
    );
    for (const type of CASE_EVENT_TYPES) {
      const ok = await accepts(`INSERT INTO org.case_events (id, org_id, case_id, type, occurred_at) VALUES ($1, $2, $3, $4, now())`, [
        newUlid(),
        org,
        caseId,
        type,
      ]);
      expect({ type, ok }).toEqual({ type, ok: true });
    }
    const bad = await accepts(`INSERT INTO org.case_events (id, org_id, case_id, type, occurred_at) VALUES ($1, $2, $3, 'not_an_event', now())`, [
      newUlid(),
      org,
      caseId,
    ]);
    expect(bad).toBe(false);
  });

  it('案件成員的 relation 清單與 CASE_MEMBER_RELATIONS 逐一一致', async () => {
    const caseId = newUlid();
    await withTx({ kind: 'org', orgId: org }, async (tx) => {
      await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type) VALUES ($1, $2, 'lease', 'draft', 'self_managed')`, [caseId, org]);
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'rel@example.com', 'x')`, [newUlid()]);
    });
    const { rows } = await withTx({ kind: 'control' }, (tx) => tx.query<{ id: string }>(`SELECT id FROM control.parties`));
    const partyId = rows[0].id;
    for (const relation of CASE_MEMBER_RELATIONS) {
      const ok = await accepts(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [
        newUlid(),
        org,
        caseId,
        partyId,
        relation,
      ]);
      expect({ relation, ok }).toEqual({ relation, ok: true });
    }
    expect(
      await accepts(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'manager')`, [
        newUlid(),
        org,
        caseId,
        partyId,
      ]),
    ).toBe(false);
  });

  it('同一人同一關係同時間只能有一列有效，關閉後可以再加入', async () => {
    const caseId = newUlid();
    const partyId = newUlid();
    await withTx({ kind: 'org', orgId: org }, async (tx) => {
      await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type) VALUES ($1, $2, 'lease', 'draft', 'self_managed')`, [caseId, org]);
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'dup@example.com', 'x')`, [partyId]);
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), org, caseId, partyId]);
    });
    const again = () =>
      accepts(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), org, caseId, partyId]);
    expect(await again()).toBe(false);
    await withTx({ kind: 'org', orgId: org }, (tx) =>
      tx.query(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), now(), '[)') WHERE case_id = $1`, [caseId]),
    );
    expect(await again()).toBe(true);
  });

  it('每張有 case_id 欄位的 org 表都登記在 CASE_SCOPED_READS', async () => {
    const { rows } = await db.query<{ name: string }>(
      `SELECT table_schema || '.' || table_name AS name FROM information_schema.columns
        WHERE table_schema = 'org' AND column_name = 'case_id' ORDER BY 1`,
    );
    const missing = rows.map((r) => r.name).filter((name) => !(name in CASE_SCOPED_READS));
    expect(missing, '這些表有 case_id 但沒有登記成員可讀的關係，請到 src/lib/pg/rls-cases.ts 的 CASE_SCOPED_READS 補').toEqual([]);
  });

  // view 也要登記（MIL-123 的 org.deposit_balances），所以比對時一併算入 view
  it('CASE_SCOPED_READS 只列出存在的表或 view', async () => {
    const { rows } = await db.query<{ name: string }>(
      `SELECT n.nspname || '.' || c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'org' AND c.relkind IN ('r', 'p', 'v')`,
    );
    const existing = new Set(rows.map((r) => r.name));
    expect(Object.keys(CASE_SCOPED_READS).filter((t) => !existing.has(t))).toEqual([]);
  });

  it('案件事件寫入後不得修改，也不得刪除', async () => {
    const caseId = newUlid();
    const eventId = newUlid();
    await withTx({ kind: 'org', orgId: org }, async (tx) => {
      await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type) VALUES ($1, $2, 'lease', 'draft', 'self_managed')`, [caseId, org]);
      await tx.query(`INSERT INTO org.case_events (id, org_id, case_id, type, occurred_at) VALUES ($1, $2, $3, 'created', now())`, [eventId, org, caseId]);
    });
    await expect(
      withTx({ kind: 'org', orgId: org }, (tx) => tx.query(`UPDATE org.case_events SET payload = '{"x":1}' WHERE id = $1`, [eventId])),
    ).rejects.toThrow(/案件事件寫入後不得修改或刪除/);
    await expect(
      withTx({ kind: 'org', orgId: org }, (tx) => tx.query(`DELETE FROM org.case_events WHERE id = $1`, [eventId])),
    ).rejects.toThrow(/案件事件寫入後不得修改或刪除/);
  });
});

describe('成員讀取矩陣：每種關係讀得到哪些表', () => {
  let db: PGliteInterface;
  let withTx: WithTx;
  const host = newUlid();
  const other = newUlid();
  const caseId = newUlid();
  const otherCaseId = newUlid();
  const partyOf = Object.fromEntries(CASE_MEMBER_RELATIONS.map((r) => [r, newUlid()])) as Record<CaseMemberRelation, string>;
  const outsider = newUlid();
  const expired = newUlid();
  const masterId = newUlid();
  const entityId = newUlid();

  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    await asRole(db, 'app_owner', async () => {
      await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '主辦'), ($2, '其他')`, [host, other]);
      // 簽章席位靠的是執業主體所屬組織的成員資格（migration 0610）：主辦組織登錄一個執業主體
      await db.query(`INSERT INTO registry.practice_entities (id, tax_id, name, entity_type, org_id) VALUES ($1, '24681357', '主辦的執業主體', 'company', $2)`, [entityId, host]);
    });
    await withTx({ kind: 'org', orgId: host }, async (tx) => {
      for (const [i, id] of [...Object.values(partyOf), outsider, expired].entries()) {
        await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [id, `p${i}@example.com`, `p${i}`]);
      }
    });
    // 轉租案件的出租人、受託人與簽章席位是主辦組織自己的人：要還是主辦組織的成員，成員列才算數（migration 0610）
    await asRole(db, 'app_owner', async () => {
      for (const relation of ['lessor', 'mandatary', 'practitioner', 'broker'] as const) {
        const userId = newUlid();
        await db.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [userId, partyOf[relation]]);
        await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'staff')`, [newUlid(), host, userId]);
        // 屋主另外有自己的組織
        if (relation === 'lessor') await db.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), other, userId]);
      }
    });
    await withTx({ kind: 'org', orgId: host }, async (tx) => {
      for (const id of [caseId, otherCaseId]) {
        await tx.query(
          `INSERT INTO org.cases (id, org_id, state, business_type, case_kind, title) VALUES ($1, $2, 'active', NULL, 'sublease', '測試案件')`,
          [id, host],
        );
      }
      const contractId = newUlid();
      await tx.query(`INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)`, [contractId, host, caseId]);
      const otherContractId = newUlid();
      await tx.query(`INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)`, [otherContractId, host, otherCaseId]);
      const taskId = newUlid();
      await tx.query(
        `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', 'ref', 'contract', $3)`,
        [taskId, host, contractId],
      );
      const signerId = newUlid();
      await tx.query(
        `INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email) VALUES ($1, $2, $3, 0, 'party_b', 'x', 'x@example.com')`,
        [signerId, host, taskId],
      );
      // 合約子表（沒有 case_id）：簽署中失效紀錄與委託標的清單（MIL-75、MIL-74）
      await tx.query(
        `INSERT INTO org.signing_lapses (id, org_id, contract_id, signer_id, rule_id, state, event_at)
         VALUES ($1, $2, $3, $4, 'rls.slot', 'void_pending', now())`,
        [newUlid(), host, contractId, signerId],
      );
      // 清單的列指向租賃單位（MIL-212）。兩個案件各一份清單，驗證委託人只讀得到自己的案件的那一份
      const unitA = newUlid();
      const unitB = newUlid();
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitA, '清單測試地址 A']);
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitB, '清單測試地址 B']);
      await tx.query(
        `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, rental_unit_id)
         VALUES ($1, $2, $3, 0, 'rls-property', '測試物件', '測試地址', $4)`,
        [newUlid(), host, contractId, unitA],
      );
      await tx.query(
        `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, rental_unit_id)
         VALUES ($1, $2, $3, 0, 'rls-property-other', '別的案件的物件', '別的地址', $4)`,
        [newUlid(), host, otherContractId, unitB],
      );
      // 收款帳號（#1336）：兩個案件的合約各一筆，驗證當事人只讀得到自己案件的那一筆
      await tx.query(`INSERT INTO org.contract_payee_accounts (id, org_id, contract_id, account_number) VALUES ($1, $2, $3, '0000-1111-2222')`, [newUlid(), host, contractId]);
      await tx.query(`INSERT INTO org.contract_payee_accounts (id, org_id, contract_id, account_number) VALUES ($1, $2, $3, '9999-8888-7777')`, [newUlid(), host, otherContractId]);
      // 案件的標的、前提關係、文件項目與非合約的簽署文件（#855）
      await tx.query(`INSERT INTO org.cases (id, org_id, state, case_kind, title) VALUES ($1, $2, 'active', 'master_lease', '前提案件')`, [masterId, host]);
      await tx.query(`INSERT INTO org.case_links (org_id, case_id, kind, prerequisite_case_id) VALUES ($1, $2, 'sublet_under', $3)`, [host, caseId, masterId]);
      await tx.query(`INSERT INTO org.case_targets (org_id, case_id, asset_type, asset_id) VALUES ($1, $2, 'movable', $3)`, [host, caseId, newUlid()]);
      await tx.query(`INSERT INTO org.case_documents (org_id, case_id, requirement_key, subject_type, subject_id) VALUES ($1, $2, 'sublease.contract', 'contract', $3)`, [host, caseId, contractId]);
      await tx.query(`INSERT INTO org.documents (id, org_id, case_id, document_type) VALUES ($1, $2, $3, 'property_disclosure')`, [newUlid(), host, caseId]);
      for (const kind of ['signed_pdf', 'audit_trail']) {
        await tx.query(
          `INSERT INTO org.sign_task_files (id, org_id, sign_task_id, kind, status, file_name, object_key, sha256, byte_size, content_type)
           VALUES ($1, $2, $3, $4, 'saved', $5, $6, $7, 10, 'application/pdf')`,
          [newUlid(), host, taskId, kind, `${kind}.pdf`, `org/${host}/sign-tasks/${taskId}/${kind}.pdf`, 'a'.repeat(64)],
        );
      }
      await tx.query(`INSERT INTO org.case_events (id, org_id, case_id, type, occurred_at) VALUES ($1, $2, $3, 'created', now())`, [newUlid(), host, caseId]);
      await tx.query(`INSERT INTO org.case_events (id, org_id, case_id, type, occurred_at) VALUES ($1, $2, $3, 'created', now())`, [newUlid(), host, otherCaseId]);
      await tx.query(
        `INSERT INTO org.contract_events (id, org_id, contract_id, type, actor) VALUES ($1, $2, $3, 'created', 'landlord')`,
        [newUlid(), host, contractId],
      );
      // 接上案件的表（MIL-123）：只種 caseId，otherCaseId 沒有列，驗證成員讀不到別的案件
      const journalId = newUlid();
      const accountId = newUlid();
      await tx.query(
        `INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date)
         VALUES ($1, $2, $3, 'receipt_confirmed', 'RLS-MATRIX-1', '2026-11-08')`,
        [journalId, host, caseId],
      );
      await tx.query(
        `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES
           ($1, $2, $3, $4, 1, $7, 100, 0), ($5, $2, $3, $4, 2, $6, 0, 100)`,
        [newUlid(), host, caseId, journalId, newUlid(), `liability.deposit.${caseId}`, `asset.bank.${accountId}`],
      );
      await tx.query(`INSERT INTO org.deposit_ledgers (id, org_id, case_id, expected_amount) VALUES ($1, $2, $3, 60000)`, [newUlid(), host, caseId]);
      const periodId = newUlid();
      await tx.query(
        `INSERT INTO org.receivable_periods (id, org_id, case_id, period_key, period_start, period_end, due_date, amount)
         VALUES ($1, $2, $3, '2026-11', '2026-11-01', '2026-11-30', '2026-11-05', 30000)`,
        [periodId, host, caseId],
      );
      // 入帳要有簽約日（#1721）：這份契約雙方都簽完了（同一位簽署人兼任另一方）
      await tx.query(`UPDATE org.signers SET status = 'signed', signed_at = now(), concurrent_roles = '["party_a"]' WHERE id = $1`, [signerId]);
      await insertSignedEvent(tx, { provider: 'mock', taskRef: 'ref', email: 'x@example.com', at: null });
      await tx.query(`UPDATE org.sign_tasks SET status = 'completed' WHERE id = $1`, [taskId]);
      await tx.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [contractId]);
      // 入帳確認、配置與持有人確認紀錄（MIL-125）：同樣只種 caseId
      await tx.query(
        `INSERT INTO org.payment_accounts (id, org_id, name, holder_kind, holder_name, account_kind, bank_code, account_last4)
         VALUES ($1, $2, '矩陣帳戶', 'other', '某人', 'general', '812', '0123')`,
        [accountId, host],
      );
      const confirmationId = newUlid();
      await tx.query(
        `INSERT INTO org.receipt_confirmations (id, org_id, case_id, purpose, amount, value_date, payment_account_id, source, external_id, journal_id)
         VALUES ($1, $2, $3, 'security_deposit', 100, '2026-11-08', $4, 'manual', 'RLS-MATRIX-1', $5)`,
        [confirmationId, host, caseId, accountId, journalId],
      );
      await tx.query(
        `INSERT INTO org.receipt_allocations (id, org_id, case_id, period_id, source, source_id, amount) VALUES ($1, $2, $3, $4, 'receipt', $5, 100)`,
        [newUlid(), host, caseId, periodId, confirmationId],
      );
      await tx.query(
        `INSERT INTO org.deposit_holder_acknowledgments (id, org_id, case_id, receipt_confirmation_id, payment_account_id, action, message_key)
         VALUES ($1, $2, $3, $4, $5, 'warn', 'deposit_holder.warn.rule_unmatched')`,
        [newUlid(), host, caseId, confirmationId, accountId],
      );
      await tx.query(`INSERT INTO org.case_remitter_ids (id, org_id, case_id, kind, value) VALUES ($1, $2, $3, 'account_last5', '12345')`, [newUlid(), host, caseId]);
      await tx.query(
        `INSERT INTO org.case_social_housing_changes (id, org_id, case_id, from_value, to_value, reason) VALUES ($1, $2, $3, false, true, '矩陣測試')`,
        [newUlid(), host, caseId],
      );
      for (const relation of CASE_MEMBER_RELATIONS) {
        // 簽章關係要帶席位欄：沒有席位欄的查不到是哪個執業主體，一律不算數
        const seat = relation === 'practitioner' || relation === 'broker';
        const memberId = newUlid();
        await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [
          memberId,
          host,
          caseId,
          partyOf[relation],
          relation,
          seat ? `rls.${relation}` : null,
          seat ? entityId : null,
          seat ? newUlid() : null,
        ]);
        // 主辦組織替每一位成員都填了姓名（#1783）：任何關係的成員都讀不到這張表，自己那一列也一樣
        await tx.query(`INSERT INTO org.case_member_names (id, org_id, case_id, display_name) VALUES ($1, $2, $3, $4)`, [memberId, host, caseId, `主辦填的${relation}`]);
      }
      // 已過期的承租人：valid_period 在過去就結束。用承租人而不用出租人：轉租案件的出租人是主辦組織自己的人，
      // 不是組織成員時連自己的成員列都讀不到（migration 0610），這裡要測的只是有效期
      await tx.query(
        `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period)
         VALUES ($1, $2, $3, $4, 'lessee', tstzrange(now() - interval '2 days', now() - interval '1 day', '[)'))`,
        [newUlid(), host, caseId, expired],
      );
      // 入住點交（MIL-135）：已送出的紀錄加照片、補充紀錄、承租人確認，只種 caseId。承租人確認要求寫入者是有效的承租人，所以放在成員之後
      const inspectionId = newUlid();
      await tx.query(
        `INSERT INTO org.inspection_records (id, org_id, case_id, kind, created_by_party_id) VALUES ($1, $2, $3, 'move_in', $4)`,
        [inspectionId, host, caseId, partyOf.lessor],
      );
      await tx.query(
        `INSERT INTO org.inspection_photos (id, org_id, case_id, record_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
         VALUES ($1, $2, $3, $4, $5, $6, 'image/jpeg', 10, 'a.jpg', $7)`,
        [newUlid(), host, caseId, inspectionId, `org/${host}/inspection/${inspectionId}/matrix.jpg`, 'b'.repeat(64), partyOf.lessor],
      );
      await tx.query(
        `UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`,
        [inspectionId, partyOf.lessor],
      );
      await tx.query(
        `INSERT INTO org.inspection_supplements (id, org_id, case_id, record_id, author_party_id, author_side, body)
         VALUES ($1, $2, $3, $4, $5, 'lessor_side', '矩陣補充')`,
        [newUlid(), host, caseId, inspectionId, partyOf.lessor],
      );
      await tx.query(`SELECT set_config('app.party_id', $1, true)`, [partyOf.lessee]); // 寫入者必須是承租人本人（0341）
      await tx.query(
        `INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, 'lessee')`,
        [newUlid(), host, caseId, inspectionId, partyOf.lessee],
      );
      await tx.query(`SELECT set_config('app.party_id', '', true)`);
      // 退租點交的催告（MIL-136）：退租點交送出後記一筆催告，所定期限用資料庫的今天加 5 天
      const moveOutId = newUlid();
      await tx.query(
        `INSERT INTO org.inspection_records (id, org_id, case_id, kind, created_by_party_id) VALUES ($1, $2, $3, 'move_out', $4)`,
        [moveOutId, host, caseId, partyOf.lessor],
      );
      await tx.query(
        `UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`,
        [moveOutId, partyOf.lessor],
      );
      await tx.query(
        `INSERT INTO org.inspection_demand_notices (id, org_id, case_id, record_id, noticed_on, deadline_on, method, content, recorded_by_party_id)
         VALUES ($1, $2, $3, $4, org.inspection_today(), org.inspection_today() + 5, 'email', '矩陣催告', $5)`,
        [newUlid(), host, caseId, moveOutId, partyOf.lessor],
      );
      // 點交證明（MIL-138 段二）：同一筆退租點交全部確認後產出一列，再送簽（承租人讀得到已送簽的）。只種 caseId
      for (const [party, relation] of [[partyOf.lessee, 'lessee'], [partyOf.co_lessee, 'co_lessee']] as const) {
        await tx.query(`SELECT set_config('app.party_id', $1, true)`, [party]);
        await tx.query(
          `INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, $6)`,
          [newUlid(), host, caseId, moveOutId, party, relation],
        );
        await tx.query(`SELECT set_config('app.party_id', '', true)`);
      }
      await tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [moveOutId]);
      const certificateId = newUlid();
      await tx.query(
        `INSERT INTO org.inspection_certificates (id, org_id, case_id, inspection_id, kind, content, content_sha256, generated_by_party_id)
         VALUES ($1, $2, $3, $4, 'move_out', '{"version":1}'::jsonb, $5, $6)`,
        [certificateId, host, caseId, moveOutId, 'e'.repeat(64), partyOf.lessor],
      );
      await tx.query(
        `UPDATE org.inspection_certificates SET state = 'signing', sent_at = now(), rule_id = 'handover_certificate.managed', rule_version = 3 WHERE id = $1`,
        [certificateId],
      );
      // 修繕紀錄（MIL-133）：一筆修繕紀錄加照片與內部備註，只種 caseId。承租人報修的報修人必須是有效的承租人，所以放在成員之後
      const repairId = newUlid();
      await tx.query(
        `INSERT INTO org.repair_records (id, org_id, case_id, reporter_party_id, reporter_relation, description, created_by_party_id)
         VALUES ($1, $2, $3, $4, 'lessee', '矩陣報修', $4)`,
        [repairId, host, caseId, partyOf.lessee],
      );
      await tx.query(
        `INSERT INTO org.repair_photos (id, org_id, case_id, record_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
         VALUES ($1, $2, $3, $4, $5, $6, 'image/jpeg', 10, 'a.jpg', $7)`,
        [newUlid(), host, caseId, repairId, `org/${host}/repair/${repairId}/matrix.jpg`, 'd'.repeat(64), partyOf.lessee],
      );
      await tx.query(`INSERT INTO org.repair_internal_notes (id, org_id, case_id, record_id, author_party_id, body) VALUES ($1, $2, $3, $4, $5, '矩陣內部備註')`, [
        newUlid(),
        host,
        caseId,
        repairId,
        partyOf.lessor,
      ]);
    });
    // 轉租案件的屋主取自所連的包租案件：那件包租案件來自已接受的申請，屋主才是本人（migration 0610）
    await markCaseSourcedOn(db, masterId);
  });

  /** 以指定 party 開 party 脈絡，數這張表看得到幾列（只算這個案件的列）。 */
  async function visibleTo(partyId: string, table: string): Promise<number> {
    const column = table === 'org.cases' ? 'id' : 'case_id';
    const sql =
      table === 'org.sign_tasks' || table === 'org.signers' || table === 'org.contract_events' || table === 'org.sign_task_files'
        ? `SELECT count(*)::int AS n FROM ${table}`
        : `SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1`;
    const params = sql.includes('$1') ? [caseId] : [];
    const { rows } = await withTx({ kind: 'party', partyId }, (tx) => tx.query<{ n: number }>(sql, params));
    return rows[0].n;
  }

  // org.sign_task_files 在這個矩陣內（MIL-121 補政策）。其餘六張表另有專屬案例，不在通用矩陣
  const TABLES = Object.keys(CASE_SCOPED_READS).filter(
    (t) => t !== 'org.signature_records' && t !== 'org.signing_lapses' && t !== 'org.contract_mandate_items' && t !== 'org.contract_payee_accounts' && t !== 'org.inspection_external_completions' && t !== 'org.case_renewals',
  );

  describe.each(CASE_MEMBER_RELATIONS)('%s', (relation) => {
    it.each(TABLES)('讀 %s 的結果符合 CASE_SCOPED_READS', async (table) => {
      const allowed = (CASE_SCOPED_READS[table].readableBy as readonly string[]).includes(relation);
      const n = await visibleTo(partyOf[relation], table);
      if (allowed) expect(n).toBeGreaterThan(0);
      else if (table === 'org.case_members') expect(n).toBe(1); // 只讀自己的列（self_read）
      else expect(n).toBe(0);
    });
  });

  it('已簽合約檔案：可讀的關係只看到 signed_pdf，看不到 Audit Trail File（MIL-121）', async () => {
    for (const relation of ['lessor', 'lessee', 'co_lessee', 'practitioner', 'broker', 'mandator', 'mandatary'] as const) {
      const { rows } = await withTx({ kind: 'party', partyId: partyOf[relation] }, (tx) =>
        tx.query<{ kind: string }>('SELECT kind FROM org.sign_task_files'),
      );
      expect({ relation, kinds: rows.map((r) => r.kind) }).toEqual({ relation, kinds: ['signed_pdf'] });
    }
    // 轉租案件的所有權人讀不到合約，也讀不到合約的簽署檔案（P0-09 AC5）
    const owner = await withTx({ kind: 'party', partyId: partyOf.owner }, (tx) => tx.query('SELECT 1 FROM org.sign_task_files'));
    expect(owner.rows).toEqual([]);
  });

  it('已簽合約檔案：成員資格過期或已關閉後讀不到', async () => {
    await withTx({ kind: 'org', orgId: host }, (tx) =>
      tx.query(
        `UPDATE org.case_members SET valid_period = tstzrange(now() - interval '2 days', now() - interval '1 day', '[)') WHERE party_id = $1`,
        [partyOf.lessee],
      ),
    );
    const { rows } = await withTx({ kind: 'party', partyId: partyOf.lessee }, (tx) => tx.query('SELECT 1 FROM org.sign_task_files'));
    expect(rows).toEqual([]);
  });

  it('已簽合約檔案：別的案件的成員讀不到這個案件的檔案', async () => {
    const stranger = newUlid();
    await withTx({ kind: 'org', orgId: host }, async (tx) => {
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'stranger@example.com', 's')`, [stranger]);
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [
        newUlid(),
        host,
        otherCaseId,
        stranger,
      ]);
    });
    const { rows } = await withTx({ kind: 'party', partyId: stranger }, (tx) => tx.query('SELECT 1 FROM org.sign_task_files'));
    expect(rows).toEqual([]);
  });

  it('peer_read 的關係看得到整個案件的成員，其他關係只看到自己', async () => {
    expect(await visibleTo(partyOf.lessor, 'org.case_members')).toBe(CASE_MEMBER_RELATIONS.length + 1); // 含過期的那一列
    expect(await visibleTo(partyOf.lessee, 'org.case_members')).toBe(1);
    expect(await visibleTo(partyOf.owner, 'org.case_members')).toBe(1);
  });

  // MIL-211：屋主在包租案件是 lessor，在同一個單位的轉租案件是 owner。兩個案件的權限各依各自的關係。
  // 轉租案件（caseId）每一張案件範圍表都有列，所以讀得到 0 列是政策擋下，不是沒資料。otherCaseId 當作包租案件
  it('同一人在一個案件是 lessor、在另一個案件是 owner：各依各的關係，owner 那個案件只讀得到案件列與自己的成員列', async () => {
    const both = newUlid();
    await withTx({ kind: 'org', orgId: host }, async (tx) => {
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'both@example.com', '屋主')`, [both]);
      // otherCaseId 改成真的包租案件：包租的出租人是屋主本人；轉租的出租人是主辦組織自己的人，要是組織成員才算數（migration 0610）
      await tx.query(`UPDATE org.cases SET case_kind = 'master_lease' WHERE id = $1`, [otherCaseId]);
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'owner')`, [newUlid(), host, caseId, both]);
      await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessor')`, [newUlid(), host, otherCaseId, both]);
    });
    // 來自已接受的申請，出租人才是屋主本人
    await markCaseSourcedOn(db, otherCaseId);
    // 轉租案件：與單純的 owner 完全一樣。每一張登記的表都對照 CASE_SCOPED_READS
    for (const table of TABLES) {
      const allowed = (CASE_SCOPED_READS[table].readableBy as readonly string[]).includes('owner');
      const n = await visibleTo(both, table);
      expect({ table, n: allowed ? n > 0 : table === 'org.case_members' ? n === 1 : n === 0 }).toEqual({ table, n: true });
    }
    // 包租案件：lessor 讀得到案件、成員、合約與事件
    const read = async (sql: string) => (await withTx({ kind: 'party', partyId: both }, (tx) => tx.query<{ n: number }>(sql, [otherCaseId]))).rows[0].n;
    expect(await read('SELECT count(*)::int AS n FROM org.cases WHERE id = $1')).toBe(1);
    expect(await read('SELECT count(*)::int AS n FROM org.case_members WHERE case_id = $1')).toBeGreaterThan(0);
    expect(await read('SELECT count(*)::int AS n FROM org.contracts WHERE case_id = $1')).toBe(1);
    expect(await read('SELECT count(*)::int AS n FROM org.case_events WHERE case_id = $1')).toBe(1);
    // 轉租案件的合約與事件：同一個人在轉租案件的 owner 關係不因為他在包租案件是 lessor 而放寬
    const subContracts = await withTx({ kind: 'party', partyId: both }, (tx) => tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.contracts WHERE case_id = $1', [caseId]));
    expect(subContracts.rows[0].n).toBe(0);
    const subSigned = await withTx({ kind: 'party', partyId: both }, (tx) => tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.sign_task_files'));
    expect(subSigned.rows[0].n).toBe(0);
  });

  // 合約子表沒有 case_id，案件成員一律讀不到，與其他合約子表相同。表裡確實有列，所以是政策擋下而不是沒資料
  it.each(['org.signing_lapses'])('案件成員與非成員都讀不到 %s', async (table) => {
    const host_n = await withTx({ kind: 'org', orgId: host }, async (tx) => (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);
    expect(host_n).toBeGreaterThan(0);
    for (const partyId of [...Object.values(partyOf), outsider, expired]) {
      const { rows } = await withTx({ kind: 'party', partyId }, (tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`));
      expect({ table, partyId, n: rows[0].n }).toEqual({ table, partyId, n: 0 });
    }
  });

  // 委託標的清單（MIL-212）：只有自己是 mandator 的案件的合約的清單讀得到。其他關係、非成員、已過期的成員、別的案件的清單都讀不到
  it('org.contract_mandate_items：只有 mandator 讀得到自己案件的清單', async () => {
    const count = async (partyId: string) =>
      (await withTx({ kind: 'party', partyId }, (tx) => tx.query<{ n: number; names: string[] }>(`SELECT count(*)::int AS n, array_agg(property_name) AS names FROM org.contract_mandate_items`))).rows[0];
    for (const relation of CASE_MEMBER_RELATIONS) {
      const row = await count(partyOf[relation]);
      if (relation === 'mandator') expect({ relation, n: row.n, names: row.names }).toEqual({ relation, n: 1, names: ['測試物件'] });
      else expect({ relation, n: row.n }).toEqual({ relation, n: 0 });
    }
    expect((await count(outsider)).n).toBe(0);
    expect((await count(expired)).n).toBe(0);
    // 不能寫：mandator 的 INSERT、UPDATE 與 DELETE 都沒有作用或被擋下
    const deleted = await withTx({ kind: 'party', partyId: partyOf.mandator }, (tx) => tx.query(`DELETE FROM org.contract_mandate_items RETURNING id`));
    const updated = await withTx({ kind: 'party', partyId: partyOf.mandator }, (tx) => tx.query(`UPDATE org.contract_mandate_items SET property_name = 'x' RETURNING id`));
    expect({ deleted: deleted.rows, updated: updated.rows }).toEqual({ deleted: [], updated: [] });
  });

  // 收款帳號（#1336）：只有自己案件的出租人、承租人、共同承租人讀得到；經紀業者、管理人員與其他關係、非成員、已過期的成員都讀不到，也不能寫
  it('org.contract_payee_accounts：只有當事人讀得到自己案件的帳號', async () => {
    const read = async (partyId: string) =>
      (await withTx({ kind: 'party', partyId }, (tx) => tx.query<{ account_number: string }>('SELECT account_number FROM org.contract_payee_accounts'))).rows.map((r) => r.account_number);
    for (const relation of CASE_MEMBER_RELATIONS) {
      const expected = ['lessor', 'lessee', 'co_lessee'].includes(relation) ? ['0000-1111-2222'] : [];
      expect({ relation, rows: await read(partyOf[relation]) }).toEqual({ relation, rows: expected });
    }
    expect(await read(outsider)).toEqual([]);
    expect(await read(expired)).toEqual([]);
    const deleted = await withTx({ kind: 'party', partyId: partyOf.lessee }, (tx) => tx.query('DELETE FROM org.contract_payee_accounts RETURNING id'));
    const updated = await withTx({ kind: 'party', partyId: partyOf.lessee }, (tx) => tx.query(`UPDATE org.contract_payee_accounts SET account_number = '1234' RETURNING id`));
    expect({ deleted: deleted.rows, updated: updated.rows }).toEqual({ deleted: [], updated: [] });
  });

  it('不是成員的人什麼都讀不到', async () => {
    for (const table of TABLES) expect({ table, n: await visibleTo(outsider, table) }).toEqual({ table, n: 0 });
  });

  it('成員資格過期後，案件相關的表讀不到；自己的成員列仍讀得到（self_read 不看有效期）', async () => {
    for (const table of TABLES.filter((t) => t !== 'org.case_members')) {
      expect({ table, n: await visibleTo(expired, table) }).toEqual({ table, n: 0 });
    }
    expect(await visibleTo(expired, 'org.case_members')).toBe(1);
  });

  it('只讀得到自己是成員的那個案件，讀不到別的案件（P0-09 AC1）', async () => {
    const { rows } = await withTx({ kind: 'party', partyId: partyOf.lessee }, (tx) => tx.query<{ id: string }>(`SELECT id FROM org.cases`));
    expect(rows.map((r) => r.id)).toEqual([caseId]);
    const events = await withTx({ kind: 'party', partyId: partyOf.lessor }, (tx) => tx.query(`SELECT 1 FROM org.case_events WHERE case_id = $1`, [otherCaseId]));
    expect(events.rows).toEqual([]);
  });

  it('屋主以自己組織的身分（org 脈絡加 party）讀得到別的組織的案件，也只讀得到成員的那一個', async () => {
    const { rows } = await withTx({ kind: 'org', orgId: other, partyId: partyOf.lessor }, (tx) =>
      tx.query<{ id: string }>(`SELECT id FROM org.cases`),
    );
    expect(rows.map((r) => r.id)).toEqual([caseId]);
  });

  it('成員政策只開讀取：成員不能改別的組織的案件，也不能新增成員', async () => {
    await expect(
      withTx({ kind: 'party', partyId: partyOf.lessor }, (tx) =>
        tx.query(`UPDATE org.cases SET state = 'closed' WHERE id = $1 RETURNING id`, [caseId]),
      ).then((r) => r.rows),
    ).resolves.toEqual([]);
    await expect(
      withTx({ kind: 'party', partyId: partyOf.lessor }, (tx) =>
        tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessee')`, [newUlid(), host, caseId, outsider]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('其他組織的主辦成員（沒有 party）讀不到這個案件', async () => {
    const { rows } = await withTx({ kind: 'org', orgId: other }, (tx) => tx.query(`SELECT 1 FROM org.cases`));
    expect(rows).toEqual([]);
  });
});

describe('org.party_has_tenant_membership：登入時判斷承租人身分（MIL-121）', () => {
  let db: PGliteInterface;
  let withTx: WithTx;
  const host = newUlid();
  const caseId = newUlid();
  const pid = (n: number) => `0000000000000000000000010${n}`;

  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '主辦')`, [host]));
    await withTx({ kind: 'org', orgId: host }, async (tx) => {
      for (let i = 0; i < 6; i++) await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, 'p')`, [pid(i), `m${i}@example.com`]);
      await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type) VALUES ($1, $2, 'lease', 'active', 'self_managed')`, [caseId, host]);
      const add = (party: string, relation: string, period = `tstzrange(now() - interval '1 day', NULL, '[)')`) =>
        tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, $5, ${period})`, [
          newUlid(),
          host,
          caseId,
          party,
          relation,
        ]);
      await add(pid(0), 'lessee');
      await add(pid(1), 'co_lessee');
      await add(pid(2), 'lessor');
      await add(pid(3), 'lessee', `tstzrange(now() - interval '2 days', now() - interval '1 day', '[)')`);
    });
  });

  const check = (partyId: string) =>
    withTx({ kind: 'control' }, async (tx) => (await tx.query<{ ok: boolean }>('SELECT org.party_has_tenant_membership($1) AS ok', [partyId])).rows[0].ok);

  it('承租人與共同承租人的有效成員資格回 true', async () => {
    expect(await check(pid(0))).toBe(true);
    expect(await check(pid(1))).toBe(true);
  });

  it('出租人、已關閉的承租人、不是成員的人、空字串都回 false', async () => {
    expect(await check(pid(2))).toBe(false);
    expect(await check(pid(3))).toBe(false);
    expect(await check(pid(4))).toBe(false);
    expect(await check('')).toBe(false);
  });

  it('呼叫前後交易的 app.party_id 不變（不把設定留在交易裡）', async () => {
    const after = await withTx({ kind: 'control' }, async (tx) => {
      await tx.query('SELECT org.party_has_tenant_membership($1)', [pid(0)]);
      return (await tx.query<{ v: string | null }>(`SELECT current_setting('app.party_id', true) AS v`)).rows[0].v;
    });
    expect(after === null || after === '').toBe(true);
    const kept = await withTx({ kind: 'party', partyId: pid(1) }, async (tx) => {
      await tx.query('SELECT org.party_has_tenant_membership($1)', [pid(0)]);
      return (await tx.query<{ v: string }>(`SELECT current_setting('app.party_id', true) AS v`)).rows[0].v;
    });
    expect(kept).toBe(pid(1));
  });

  it('PUBLIC 不能執行，app_rw 能執行，且是固定 search_path 的定義者函式', async () => {
    const { rows } = await asRole(db, 'app_owner', () =>
      db.query<{ secdef: boolean; config: string[] | null; public_exec: boolean; rw_exec: boolean }>(
        `SELECT p.prosecdef AS secdef, p.proconfig AS config,
                has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
                has_function_privilege('app_rw', p.oid, 'EXECUTE') AS rw_exec
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'org' AND p.proname = 'party_has_tenant_membership'`,
      ),
    );
    expect(rows[0].secdef).toBe(true);
    expect(rows[0].config?.some((c) => c.startsWith('search_path='))).toBe(true);
    expect(rows[0].public_exec).toBe(false);
    expect(rows[0].rw_exec).toBe(true);
  });
});
