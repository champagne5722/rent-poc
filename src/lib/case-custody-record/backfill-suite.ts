import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertCaseEvent } from '../case-store';
import { handOver } from '../case-store/case-custodies-suite';
import { buildCaseEvent } from '../cases';
import { MIGRATIONS_DIR } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { capturedTables } from './boundary-suite';
import { getHandedOverCase } from './index';
import type { CustodyRecordEnv } from './test-env';

// 部署時補既有資料的版本（migration 0533）。PGlite 與真實 PostgreSQL 共用這一份。只給測試用。
// 0533 逐一補每個組織，要用自己的資料庫，不和其他測試共用。

export function describeRecordBackfill(label: string, open: () => Promise<CustodyRecordEnv>): void {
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
      const backfill = readFileSync(path.join(MIGRATIONS_DIR, '0533_case_record_versions_backfill.sql'), 'utf8');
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
  });
}
