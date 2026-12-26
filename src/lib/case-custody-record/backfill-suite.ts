import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertCaseEvent, insertCaseMember } from '../case-store';
import { handOver } from '../case-store/case-custodies-suite';
import { buildCaseEvent } from '../cases';
import { notify } from '../notifications';
import { MIGRATIONS_DIR } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { capturedTables } from './boundary-suite';
import { getHandedOverCase } from './index';
import type { CustodyRecordEnv } from './test-env';

// 部署時補既有資料的版本（migration 0533），與信、派送列的案件（0535 最後一節，#1594）。PGlite 與真實 PostgreSQL 共用這一份。只給測試用。
// 兩份補寫都逐一補每個組織，要用自己的資料庫，不和其他測試共用。

const migration = (name: string) => readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8');

export function describeRecordBackfill(label: string, open: () => Promise<CustodyRecordEnv>): void {
  const backfill = migration('0533_case_record_versions_backfill.sql');
  const mailBackfill = migration('0535_case_custody_hardening.sql').split('-- backfill:start')[1].split('-- backfill:end')[0];

  describe(label, () => {
    let env: CustodyRecordEnv;
    beforeAll(async () => {
      env = await open();
    }, 120_000);
    afterAll(() => env?.close());

    it('上線前就有的案件資料各補一版；重跑不多寫；換手之後前一手讀得到上線前的內容，連帳務也在', async () => {
      const { orgA, orgB, asOwner, withTx } = env;
      const [caseA, caseB, journal] = Array.from({ length: 3 }, () => newUlid());
      const triggers = (action: 'DISABLE' | 'ENABLE') =>
        asOwner(async (query) => {
          for (const t of await capturedTables(query)) await query(`ALTER TABLE org.${t.table} ${action} TRIGGER zz_capture_case_record`);
        });
      // 模擬上線前就有的資料：關掉觸發器再寫
      await triggers('DISABLE');
      for (const [orgId, caseId] of [[orgA, caseA], [orgB, caseB]]) {
        await withTx({ kind: 'org', orgId }, async (tx) => {
          await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', 'self_managed', '舊案件')`, [caseId, orgId]);
          await insertCaseEvent(tx, caseId, { event: buildCaseEvent('member_added', new Date(), { note: '上線前' }), actorPartyId: null });
        });
      }
      await withTx({ kind: 'org', orgId: orgA }, async (tx) => {
        await tx.query(`INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date) VALUES ($1, $2, $3, 'receipt_confirmed', $1, '2026-11-08')`, [journal, orgA, caseA]);
        await tx.query(
          `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES ($1, $2, $3, $4, 1, 'asset.bank.x', 500, 0), ($5, $2, $3, $4, 2, $6, 0, 500)`,
          [newUlid(), orgA, caseA, journal, newUlid(), `liability.deposit.${caseA}`],
        );
      });
      await triggers('ENABLE');

      const versions = async () => {
        const out: string[] = [];
        for (const orgId of [orgA, orgB]) {
          const rows = await asOwner(async (query) => {
            await query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
            return (await query<{ line: string }>(`SELECT source_table || ' ' || (id < 0) || ' ' || recorded_at AS line FROM org.case_record_versions ORDER BY 1`)).rows;
          });
          out.push(...rows.map((r) => r.line));
        }
        return out;
      };
      expect(await versions()).toEqual([]);
      for (let run = 0; run < 2; run += 1) {
        await env.execAsOwner(backfill);
        expect(await versions(), `第 ${run + 1} 次`).toEqual(
          ['case_events', 'cases', 'ledger_entries', 'ledger_entries', 'ledger_journals', 'case_events', 'cases'].map((t) => `${t} true -infinity`),
        );
      }

      await asOwner((query) => handOver(query, { orgId: orgA, caseId: caseA, to: orgB }));
      const record = await withTx({ kind: 'org', orgId: orgA }, (tx) => getHandedOverCase(tx, caseA));
      expect(record).toMatchObject({ title: '舊案件', deposit: { balance: 500 } });
      expect(record!.events.map((e) => e.note)).toEqual(['上線前']);
    });

    it('上線前就有的案件成員也補一版：換手之後改派，前一手讀到的備註照樣不含原本那一位的 Email', async () => {
      const { orgA, orgB, asOwner, withTx } = env;
      const [caseId, member] = [newUlid(), newUlid()];
      const toggle = (action: 'DISABLE' | 'ENABLE') => asOwner((query) => query(`ALTER TABLE org.case_members ${action} TRIGGER zz_capture_case_contacts`));
      await asOwner((query) => query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'old.member@example.com', 'x')`, [member]));
      await toggle('DISABLE');
      await withTx({ kind: 'org', orgId: orgA }, async (tx) => {
        await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', 'self_managed', '舊案件')`, [caseId, orgA]);
        await insertCaseMember(tx, caseId, { partyId: member, relation: 'lessee' }, new Date());
        await insertCaseEvent(tx, caseId, { event: buildCaseEvent('member_added', new Date(), { note: '找 old、member_example.com' }), actorPartyId: null });
      });
      await toggle('ENABLE');
      await env.execAsOwner(backfill);
      await asOwner((query) => handOver(query, { orgId: orgA, caseId, to: orgB }));
      await asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [orgA]);
        await query(`DELETE FROM org.case_members WHERE case_id = $1`, [caseId]);
      });
      const record = await withTx({ kind: 'org', orgId: orgA }, (tx) => getHandedOverCase(tx, caseId));
      expect(record!.events.map((e) => e.note)).toEqual(['找']);
    });

    it('上線前就有的信與派送列各補上案件：從站內通知或內文的連結與簽署標的找；別的組織的案件與找不到的留空；重跑不改（#1594）', async () => {
      const { orgA, orgB, asOwner, withTx } = env;
      const [caseA, caseB, contractId, signRow] = Array.from({ length: 4 }, () => newUlid());
      for (const [orgId, caseId] of [[orgA, caseA], [orgB, caseB]]) {
        await withTx({ kind: 'org', orgId }, (tx) =>
          tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'signing', 'self_managed', '舊案件')`, [caseId, orgId]),
        );
      }
      const receipts = await withTx({ kind: 'org', orgId: orgA }, async (tx) => {
        await tx.query('INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)', [contractId, orgA, caseA]);
        await tx.query(`INSERT INTO org.outbox (id, org_id, action, subject_type, subject_id) VALUES ($1, $2, 'void_sign_task', 'contract', $3)`, [signRow, orgA, contractId]);
        const queue = (text: string, linkPath?: string) =>
          notify(tx, { kind: 'test.mail', title: '通知', body: '內文', inApp: linkPath !== undefined, linkPath, email: { to: 'tenant@example.com', from: '租務通知', text, caseId: null } });
        return [await queue('內文', `/cases/${caseA}`), await queue(`連結：https://example.com/tenant/cases/${caseA}`), await queue(`連結：https://example.com/cases/${caseB}`), await queue('沒有連結')];
      });
      const outboxIds = [signRow, ...receipts.map((r) => r.outboxId)];
      const stored = () =>
        asOwner(async (query) => {
          await query(`SELECT set_config('app.org_id', $1, true)`, [orgA]);
          const of = async (table: string, ids: unknown[]) =>
            (await query<{ case_id: string | null }>(`SELECT t.case_id FROM unnest($1::text[]) WITH ORDINALITY AS i (id, n) JOIN ${table} t ON t.id = i.id ORDER BY i.n`, [ids])).rows.map((r) => r.case_id);
          return { mails: await of('org.notification_emails', receipts.map((r) => r.emailId)), queued: await of('org.outbox', outboxIds) };
        });
      // 模擬上線前的列：簽署動作沒有案件
      await asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [orgA]);
        await query('UPDATE org.outbox SET case_id = NULL WHERE id = $1', [signRow]);
      });
      expect(await stored()).toEqual({ mails: [null, null, null, null], queued: [null, null, null, null, null] });
      for (let run = 0; run < 2; run += 1) {
        await env.execAsOwner(mailBackfill);
        expect(await stored(), `第 ${run + 1} 次`).toEqual({ mails: [caseA, caseA, null, null], queued: [caseA, caseA, caseA, null, null] });
      }
    });
  });
}
