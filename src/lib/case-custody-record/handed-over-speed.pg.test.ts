import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newUlid } from '../pg/ulid';
import { listHandedOverCases } from './index';
import { openPgEnv, type CustodyRecordEnv } from './test-env';

// 前一手的案件清單有多快（#1594，PR 1 的 F5）。清單對每件案件重建標題，並讀它全部合約版本裡的聯絡資料。
// 量的是真實 PostgreSQL，所以只在有 TEST_DATABASE_URL 時執行。數字印在測試輸出，不設上限：CI 的機器快慢不一。
// 工程建議：超過 2 秒時清單改成分頁。
const adminUrl = process.env.TEST_DATABASE_URL;
const [CASES, VERSIONS] = [200, 50];

describe.skipIf(!adminUrl)('前一手的案件清單的速度（真實 PostgreSQL）', () => {
  let env: CustodyRecordEnv;
  beforeAll(async () => {
    env = await openPgEnv(adminUrl!);
  }, 120_000);
  afterAll(() => env?.close());

  it(`${CASES} 件案件、每件 ${VERSIONS} 個合約版本：每一件都列出，標題的電話拿掉`, async () => {
    const ids = Array.from({ length: CASES }, () => [newUlid(), newUlid()]);
    const [cases, contracts] = [ids.map((i) => i[0]), ids.map((i) => i[1])];
    await env.withTx({ kind: 'org', orgId: env.orgA }, async (tx) => {
      await tx.query(
        `INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title)
         SELECT id, $2, 'lease', 'active', 'self_managed', '大安路 ' || n || ' 號 0912-345-678' FROM unnest($1::text[]) WITH ORDINALITY AS c (id, n)`,
        [cases, env.orgA],
      );
      // 內容約 4 KB，接近填完的租約
      await tx.query(
        `INSERT INTO org.contracts (id, org_id, case_id, fields)
         SELECT k.id, $3, k.case_id, jsonb_build_object('tenantEmail', 'tenant@example.com', 'partyB', jsonb_build_object('phone', '0912345678'), 'clauses', repeat('條款內容', 330))
           FROM unnest($1::text[], $2::text[]) AS k (id, case_id)`,
        [contracts, cases, env.orgA],
      );
      for (let version = 2; version <= VERSIONS; version += 1) {
        await tx.query(`UPDATE org.contracts SET fields = fields || jsonb_build_object('rent', $2::int) WHERE id = ANY ($1::text[])`, [contracts, version]);
      }
    });
    await env.asOwner(async (query) => {
      await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
      const { rows } = await query<{ n: number }>(`SELECT count(*)::int AS n FROM org.case_record_versions WHERE source_table = 'contracts'`);
      expect(rows).toEqual([{ n: CASES * VERSIONS }]);
      await query('UPDATE org.case_custodies SET ended_at = clock_timestamp() WHERE case_id = ANY ($1::text[])', [cases]);
      await query(
        `INSERT INTO org.case_custodies (org_id, case_id, handler_org_id, basis, basis_id, started_at)
         SELECT org_id, case_id, $2, 'mandate_ended', $3, ended_at FROM org.case_custodies WHERE case_id = ANY ($1::text[])`,
        [cases, env.orgB, newUlid()],
      );
    });
    const times: number[] = [];
    for (let run = 0; run < 3; run += 1) {
      const start = performance.now();
      const list = await env.withTx({ kind: 'org', orgId: env.orgA }, listHandedOverCases);
      times.push(Math.round(performance.now() - start));
      expect(list).toHaveLength(CASES);
      expect(JSON.stringify(list)).not.toContain('0912');
    }
    console.info(`[速度] 前一手的案件清單，${CASES} 件案件、每件 ${VERSIONS} 個合約版本：${times.join('、')} 毫秒`);
  }, 300_000);
});
