import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handOver, type CaseCustodiesEnv, type OwnerQuery } from '../case-store/case-custodies-suite';
import { ORG_TABLE_CASES } from '../pg/rls-cases';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { NOT_CLOSED, NOT_RECORDED } from './coverage';

// 前一手的讀取界線（#1593，migration 0532）。PGlite 與真實 PostgreSQL 共用這一份。只給測試用。
// 接縫是資料庫：以 app_rw 的身分，用每一種交易脈絡讀寫案件資料表，看換手之後誰讀得到、讀到哪一刻。
// 換手用擁有者直接寫經手紀錄（handOver），開放換手的流程由 #1594 寫。

export interface CapturedTable {
  table: string;
  /** 這一列屬於誰的欄位，與那個欄位是哪一種編號（case、contract、subject、sign_task）。 */
  column: string;
  kind: string;
}

/** 資料庫裡有留版本的表，從觸發器列出。新表加了觸發器就自動納入下面的逐表測試。 */
export async function capturedTables(query: OwnerQuery): Promise<CapturedTable[]> {
  const { rows } = await query<{ name: string; def: string }>(
    `SELECT c.relname AS name, pg_get_triggerdef(t.oid) AS def
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'org' AND t.tgname = 'zz_capture_case_record' ORDER BY 1`,
  );
  return rows.map((r) => {
    const args = /capture_case_record\('(\w+)', '(\w+)'\)/.exec(r.def);
    if (!args) throw new Error(`讀不懂觸發器：${r.def}`);
    return { table: r.name, column: args[1], kind: args[2] };
  });
}

/** 對前一手關上的表，從 org_isolation 政策列出。一張表可能有兩個欄位指到案件，兩個都列。 */
export async function closedTables(query: OwnerQuery): Promise<CapturedTable[]> {
  const { rows } = await query<{ name: string; qual: string }>(
    `SELECT tablename AS name, string_agg(coalesce(qual, with_check), ' ') AS qual FROM pg_policies
      WHERE schemaname = 'org' AND policyname LIKE 'org\\_isolation%' GROUP BY 1 ORDER BY 1`,
  );
  return rows.flatMap((r) => {
    const found = [...r.qual.matchAll(/COALESCE\((\w+), ''::text\) IN \( SELECT org\.handed_over\('(\w+)'::text\)/g)].map((m) => `${m[1]}:${m[2]}`);
    return [...new Set(found)].map((pair) => ({ table: r.name, column: pair.split(':')[0], kind: pair.split(':')[1] }));
  });
}

/**
 * 用擁有者的身分改一列，模擬「換手之後有人動了這一列」。
 * 網站改不動只增不改的表，這裡關掉守門的觸發器、只留寫版本的那一個，才能逐表都改一次。
 */
export async function asRowOwner<T>(query: OwnerQuery, orgId: string, table: string, fn: () => Promise<T>): Promise<T> {
  await query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
  await query(`ALTER TABLE org.${table} DISABLE TRIGGER USER`);
  const { rows } = await query(`SELECT 1 FROM pg_trigger WHERE tgrelid = 'org.${table}'::regclass AND tgname = 'zz_capture_case_record'`);
  if (rows.length > 0) await query(`ALTER TABLE org.${table} ENABLE TRIGGER zz_capture_case_record`);
  await query(`CREATE POLICY boundary_test ON org.${table} TO app_owner USING (true) WITH CHECK (true)`);
  const result = await fn();
  await query(`DROP POLICY boundary_test ON org.${table}`);
  await query(`ALTER TABLE org.${table} ENABLE TRIGGER USER`);
  return result;
}

/** 換手之後，現在的經手方也讀不到前一手寫的那一列的表：內部備註只給寫的組織看（#1594）。只准這一筆例外。 */
const WRITER_ONLY: readonly string[] = ['repair_internal_notes'];
/** 只有包租案件在自己手上：通知屬於業者的轉租案件，不屬於包租案件，經手方讀不到（#1594 盲審必改 1）。 */
const OF_ANOTHER_CASE: readonly string[] = ['sublease_owner_notices.master_case_id'];
/** 換手之後，現在的經手方讀得到幾列（每張表都由前一手建一列）。 */
const seenByHandler = (table: string, column = ''): number => (WRITER_ONLY.includes(table) || OF_ANOTHER_CASE.includes(`${table}.${column}`) ? 0 : 1);

/** 經手方在自己組織的交易裡（還沒切過去）就讀得到的表：清單、待辦與總覽用（0570 的 handler_read，#1594）。新增一張要在這裡登記。 */
const READ_WITHOUT_ENTERING: readonly string[] = ['cases', 'case_targets', 'case_members', 'contracts', 'repair_records', 'case_documents', 'case_links', 'case_events'];

/** 網站的身分沒有讀取權限的表，只經資料庫函式讀。 */
const NO_APP_READ: readonly string[] = ['case_custodies', 'case_record_versions', 'consent_sign_requests', 'consent_sign_request_contacts'];

const TIME_COLUMNS = ['created_at', 'changed_at', 'recorded_at', 'posted_at', 'acknowledged_at', 'confirmed_at', 'saved_at'];

export function describeCustodyBoundary(label: string, open: () => Promise<CaseCustodiesEnv>): void {
  describe(label, () => {
    let env: CaseCustodiesEnv;
    let tables: CapturedTable[];
    beforeAll(async () => {
      env = await open();
      tables = await env.asOwner(capturedTables);
    }, 120_000);
    afterAll(() => env?.close());

    const inOrg = <T,>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId }, fn);
    /** 以經手的組織處理放在別的組織的案件（withCaseHandlerTx 設的三個值）。 */
    const asHandler = <T,>(handler: string, host: string, caseId: string, fn: (tx: OrgTx) => Promise<T>) =>
      inOrg(handler, async (tx) => {
        await tx.query(`SELECT set_config('app.actor_org_id', $1, true), set_config('app.actor_case_id', $2, true), set_config('app.org_id', $3, true)`, [handler, caseId, host]);
        return fn(tx);
      });
    const toB = (caseId: string, orgId = env.orgA) => env.asOwner((query) => handOver(query, { orgId, caseId, to: env.orgB }));
    async function newOrg(): Promise<string> {
      const id = newUlid();
      await env.asOwner((query) => query(`INSERT INTO control.orgs (id, name) VALUES ($1, '測試組織')`, [id]));
      return id;
    }
    const recordText = (orgId: string, caseId: string) =>
      inOrg(orgId, async (tx) => (await tx.query<{ r: string | null }>('SELECT org.handled_case_record($1)::text AS r', [caseId])).rows[0].r);
    const count = (tx: OrgTx, table: string, id: string) => tx.query(`SELECT 1 FROM org.${table} WHERE id = $1`, [id]).then((r) => r.rows.length);

    /** 在 host 建一列與它所屬的案件。登記用的資料有的沒有案件（合約草稿），這裡補掛上去。 */
    async function seedRow(host: string, t: CapturedTable): Promise<{ id: string; caseId: string }> {
      const id = await inOrg(host, (tx) => ORG_TABLE_CASES[`org.${t.table}`].seed(tx, host));
      // 位置格局示意圖沒有案件欄位，由引用它的合約決定屬於誰
      if (t.kind === 'layout_diagram') {
        const caseId = newUlid();
        await inOrg(host, async (tx) => {
          await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'draft', 'self_managed', '案件')`, [caseId, host]);
          await tx.query(`INSERT INTO org.contracts (id, org_id, case_id, fields) VALUES ($1, $2, $3, jsonb_build_object('layoutDiagramId', $4::text))`, [newUlid(), host, caseId, id]);
        });
        return { id, caseId };
      }
      const caseOf = () =>
        env.asOwner((query) =>
          asRowOwner(query, host, t.table, async () => {
            const { rows } = await query<{ scope: string | null; case_id: string | null }>(
              `SELECT x.scope, CASE WHEN $2 = 'paper_signing' THEN
                        (SELECT org.case_of_record('sign_task', p.sign_task_id) FROM org.paper_signings p WHERE p.id = x.scope)
                      ELSE org.case_of_record($2, x.scope) END AS case_id
                 FROM (SELECT ${t.column} AS scope FROM org.${t.table} WHERE id = $1) x`,
              [id, t.kind],
            );
            return rows[0];
          }),
        );
      const found = await caseOf();
      if (found.case_id) return { id, caseId: found.case_id };
      const caseId = newUlid();
      await inOrg(host, (tx) =>
        tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'draft', 'self_managed', '案件')`, [caseId, host]),
      );
      if (t.kind === 'case') {
        // 登記的權源是「所有權」，沒有來源案件。這個測試只看讀取界線，所以在這個測試用的資料庫拿掉來源的檢查
        if (t.table === 'leasing_authorities') {
          await env.asOwner((query) => query('ALTER TABLE org.leasing_authorities DROP CONSTRAINT IF EXISTS leasing_authorities_sublease_source'));
        }
        await env.asOwner((query) => asRowOwner(query, host, t.table, () => query(`UPDATE org.${t.table} SET ${t.column} = $1 WHERE id = $2`, [caseId, id])));
      } else if (found.scope === null) {
        // 刊登的詢問還沒擬約：補一份這件案件的合約，記在那一列
        const contractId = newUlid();
        await inOrg(host, (tx) => tx.query('INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)', [contractId, host, caseId]));
        await env.asOwner((query) => asRowOwner(query, host, t.table, () => query(`UPDATE org.${t.table} SET ${t.column} = $1 WHERE id = $2`, [contractId, id])));
      } else {
        // 往上找到合約，掛上案件。有的測試資料指著不存在的合約，補建一份
        await env.asOwner((query) =>
          asRowOwner(query, host, 'contracts', () =>
            query(
              `INSERT INTO org.contracts (id, org_id, case_id)
               SELECT coalesce((SELECT s.subject_id FROM org.sign_tasks s
                                 WHERE s.id = $3 OR s.id = (SELECT p.sign_task_id FROM org.paper_signings p WHERE p.id = $3)), $3), $2, $1
               ON CONFLICT (id) DO UPDATE SET case_id = excluded.case_id`,
              [caseId, host, found.scope],
            ),
          ),
        );
      }
      const attached = await caseOf();
      if (attached.case_id !== caseId) throw new Error(`org.${t.table} 的測試資料掛不上案件`);
      return { id, caseId };
    }

    it('org 的每張表都在「已關上」或「寫了原因」其中一邊；關上的也留了版本，沒有的寫明原因', async () => {
      const { all, closed } = await env.asOwner(async (query) => ({
        all: (await query<{ name: string }>(`SELECT relname AS name FROM pg_class WHERE relnamespace = 'org'::regnamespace AND relkind IN ('r', 'p') ORDER BY 1`)).rows.map((r) => r.name),
        closed: new Set((await closedTables(query)).map((t) => t.table)),
      }));
      const recorded = new Set(tables.map((t) => t.table));
      expect(all.length).toBeGreaterThan(60);
      expect(all.filter((t) => !closed.has(t)), '沒有關上的表').toEqual(Object.keys(NOT_CLOSED).sort());
      expect(all.filter((t) => closed.has(t) && !recorded.has(t)), '關上了但沒有留版本的表').toEqual(Object.keys(NOT_RECORDED).sort());
      expect(Object.entries({ ...NOT_CLOSED, ...NOT_RECORDED }).filter(([, reason]) => reason.trim() === ''), '沒有寫原因').toEqual([]);
    });

    it('每張和案件有關的表：換手之後前一手直接查是零列，現在的經手方與系統工作讀得到；換手前只有原本的經手方讀得到', async () => {
      // 收款帳戶不屬於案件，依登錄的組織關上，不隨換手改變：record-suite.ts「帳戶記下由哪個組織登錄」另外測
      const closed = (await env.asOwner(closedTables)).filter((t) => t.kind !== 'payment_account');
      expect(closed.length).toBeGreaterThan(40);
      const outsider = await newOrg();
      for (const t of closed) {
        const name = `${t.table}.${t.column}`;
        const host = await newOrg();
        const { id, caseId } = await seedRow(host, t);
        const seen = async () => ({
          host: await inOrg(host, (tx) => count(tx, t.table, id)),
          handler: await asHandler(env.orgB, host, caseId, (tx) => count(tx, t.table, id)),
          system: await env.withTx({ kind: 'org', orgId: host, system: true }, (tx) => count(tx, t.table, id)),
          // 經手方在自己組織的交易裡，沒有切過去
          ownOrg: await inOrg(env.orgB, (tx) => count(tx, t.table, id)),
          stranger: await inOrg(outsider, (tx) => count(tx, t.table, id)),
        });
        expect(await seen(), `${name} 換手前`).toEqual({ host: 1, handler: 0, system: 1, ownOrg: 0, stranger: 0 });
        await toB(caseId, host);
        expect(await seen(), `${name} 換手後`).toEqual({ host: 0, handler: seenByHandler(t.table, t.column), system: 1, ownOrg: READ_WITHOUT_ENTERING.includes(t.table) ? 1 : 0, stranger: 0 });
      }
    }, 300_000);

    it('經手方切過來處理一件案件時：每一張表都讀不到、改不到業者的其他資料；業者自己照舊（#1594 盲審必改 1）', async () => {
      // 同一家業者有兩件案件：handled 交給 B，另一件沒有交出去。每張表兩種列都試：登記用的原樣（多半不屬於案件），和掛在沒有交出去的那一件上的
      const linked = new Map((await env.asOwner(closedTables)).filter((t) => t.kind !== 'payment_account').map((t) => [t.table, t]));
      const names = Object.keys(ORG_TABLE_CASES).map((name) => name.replace('org.', '')).filter((name) => !NO_APP_READ.includes(name));
      expect(names.length).toBeGreaterThan(55);
      const open: Record<string, unknown> = {};
      for (const name of names) {
        const viaCase = linked.get(name);
        const seeds: Record<string, (host: string) => Promise<string>> = {
          原樣: (host) => inOrg(host, (tx) => ORG_TABLE_CASES[`org.${name}`].seed(tx, host)),
          ...(viaCase ? { 另一件案件: async (host: string) => (await seedRow(host, viaCase)).id } : {}),
        };
        for (const [variant, seed] of Object.entries(seeds)) {
          const host = await newOrg();
          const handled = newUlid();
          await inOrg(host, (tx) => tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'draft', 'self_managed', '交出去的案件')`, [handled, host]));
          const id = await seed(host);
          await toB(handled, host);
          const mine = await inOrg(host, (tx) => count(tx, name, id));
          const theirs = await asHandler(env.orgB, host, handled, (tx) => count(tx, name, id));
          const touched: unknown[] = [];
          for (const sql of [`UPDATE org.${name} SET org_id = org_id WHERE id = $1 RETURNING id`, `DELETE FROM org.${name} WHERE id = $1 RETURNING id`]) {
            touched.push(
              await asHandler(env.orgB, host, handled, (tx) => tx.query(sql, [id])).then(
                (r) => r.rows.length,
                (error: Error) => (error.message.startsWith('permission denied') ? 0 : error.message),
              ),
            );
          }
          if (mine !== 1 || theirs !== 0 || touched.some((n) => n !== 0)) open[`${name}（${variant}）`] = { mine, theirs, touched };
        }
      }
      expect(open).toEqual({});
    }, 300_000);

    it('稽核事件：經手方切過來時讀自己的鏈，讀不到業者的鏈；業者照舊讀自己的', async () => {
      const [caseId, host] = [newUlid(), await newOrg()];
      const write = (tx: OrgTx) => tx.query(`SELECT audit.append('case.create', 'case', $1, '{}'::jsonb)`, [caseId]);
      const chains = async (tx: OrgTx) => (await tx.query<{ chain_id: string }>(`SELECT chain_id FROM audit.events WHERE object_id = $1 AND action = 'case.create' ORDER BY seq`, [caseId])).rows.map((r) => r.chain_id);
      await inOrg(host, async (tx) => {
        await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'draft', 'self_managed', '案件')`, [caseId, host]);
        await write(tx);
      });
      await toB(caseId, host);
      expect(await asHandler(env.orgB, host, caseId, async (tx) => (await write(tx), chains(tx)))).toEqual([env.orgB]);
      expect(await inOrg(host, chains)).toEqual([host]);
    });

    it('共有人同意書的簽署任務：標的是同意要求，不是合約，換手之後前一手一樣讀不到', async () => {
      const [caseId, contractId, requestId, taskId, party] = [newUlid(), newUlid(), newUlid(), newUlid(), newUlid()];
      await inOrg(env.orgA, async (tx) => {
        await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'draft', 'self_managed', '案件')`, [caseId, env.orgA]);
        await tx.query(`INSERT INTO org.contracts (id, org_id, case_id) VALUES ($1, $2, $3)`, [contractId, env.orgA, caseId]);
        await tx.query(
          `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id) VALUES ($1, $2, 'mock', $1, 'co_owner_consent', $3)`,
          [taskId, env.orgA, requestId],
        );
      });
      await env.asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [env.orgA]);
        await query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'consent-requester@example.com', 'x')`, [party]);
        await query(
          `INSERT INTO org.consent_sign_requests (id, org_id, created_by, contract_id, covered_row_no, covered_holder_masked, matter, template_version, sign_task_id)
           VALUES ($1, $2, $3, $4, 1, '王*明', 'lease', 'v1', $5)`,
          [requestId, env.orgA, party, contractId, taskId],
        );
      });
      expect(await inOrg(env.orgA, (tx) => count(tx, 'sign_tasks', taskId))).toBe(1);
      await toB(caseId);
      expect(await inOrg(env.orgA, (tx) => count(tx, 'sign_tasks', taskId))).toBe(0);
    });

    it('每張有留版本的表：換手之後前一手直接查是零列、改不到、刪不到，紀錄逐位元停在換手那一刻', async () => {
      expect(tables.length).toBeGreaterThan(25);
      for (const t of tables) {
        // 登記用的資料有固定的業務鍵，每張表用一個新的組織才不會互相撞
        const host = await newOrg();
        const { id, caseId } = await seedRow(host, t);
        expect(await inOrg(host, (tx) => count(tx, t.table, id)), `${t.table} 換手前`).toBe(1);
        expect(await recordText(host, caseId), `${t.table} 還在經手時沒有紀錄可讀`).toBeNull();
        await toB(caseId, host);

        // 現在的資料：前一手零列，經手方照舊
        expect(await inOrg(host, (tx) => count(tx, t.table, id)), `${t.table} 前一手`).toBe(0);
        expect(await asHandler(env.orgB, host, caseId, (tx) => count(tx, t.table, id)), `${t.table} 經手方`).toBe(seenByHandler(t.table));
        for (const sql of [`UPDATE org.${t.table} SET org_id = org_id WHERE id = $1 RETURNING id`, `DELETE FROM org.${t.table} WHERE id = $1 RETURNING id`]) {
          const touched = await inOrg(host, (tx) => tx.query(sql, [id])).then(
            (r) => r.rows.length,
            (error: Error) => error.message,
          );
          expect([0, `permission denied for table ${t.table}`], `${sql} → ${touched}`).toContain(touched);
        }

        const before = await recordText(host, caseId);
        expect(JSON.parse(before!).tables[t.table]?.map((r: { id: string }) => r.id), `${t.table} 的紀錄`).toContain(id);

        // 換手之後改這一列，再刪這一列
        await env.asOwner((query) =>
          asRowOwner(query, host, t.table, async () => {
            const { rows } = await query<{ column: string }>(
              `SELECT column_name AS column FROM information_schema.columns
                WHERE table_schema = 'org' AND table_name = $1 AND column_name = ANY ($2) ORDER BY array_position($2, column_name::text) LIMIT 1`,
              [t.table, TIME_COLUMNS],
            );
            const change = rows[0] ? `${rows[0].column} = ${rows[0].column} - interval '3 days'` : CHANGES[t.table];
            if (!change) throw new Error(`org.${t.table} 沒有時間欄位，請在 CHANGES 補一個改法`);
            const changed = await query(`UPDATE org.${t.table} SET ${change} WHERE id = $1 RETURNING id`, [id]);
            expect(changed.rows, t.table).toHaveLength(1);
          }),
        );
        expect(await recordText(host, caseId), `${t.table} 被改之後`).toBe(before);
        if (t.table !== 'cases') {
          await env
            .asOwner((query) => asRowOwner(query, host, t.table, () => query(`DELETE FROM org.${t.table} WHERE id = $1`, [id])))
            // 還有別的列指著它：外鍵擋下，這張表的列本來就刪不掉
            .catch((error: { code?: string }) => expect(error.code, t.table).toBe('23503'));
        }
        expect(await recordText(host, caseId), `${t.table} 被刪之後`).toBe(before);
      }
    }, 300_000);
  });
}

/** 沒有時間欄位的表，測試用哪個欄位模擬「被改過」。 */
const CHANGES: Record<string, string> = {
  contract_mandate_items: `property_name = property_name || '改'`,
  contract_payee_accounts: `account_number = '999999'`,
  ledger_entries: `account = account || 'x'`,
};
