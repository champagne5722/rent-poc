import { withTx } from '../../pg/database';
import type { OrgTx } from '../../pg/with-tx';
import type { CaseRec } from '../mock-data/cases';
import type { OrgCode } from '../mock-data/codes';
import type { RepairRec } from '../mock-data/repairs';
import { orgContextOf, orgOf, type SeedCtx } from '../mock-data/seed/ctx';
import { receiptItemsOf } from '../mock-data/seed/receipts';

// 一件示範案件現在的狀態，以及使用者有沒有改動過（#1214）。只讀，不寫稽核。
//
// 判斷分兩層：
// 1. 稽核鏈。網站對案件的寫入幾乎都有稽核事件，而種子寫的事件，同一個資料庫交易裡一定有一筆 demo_seed.write（ADR-0115）。
//    所以和這件案件有關、同一個交易沒有 demo_seed.write 的事件，就是使用者的寫入。只讀的動作（READ_ACTIONS）不算。
// 2. 沒有稽核事件，或種子不撥時鐘就寫的：合約內容、執業人員、報修、入帳、轉租通知、刊登，逐表看內容與時間。

/** 只讀或只寄出文件，沒有改動案件。 */
const READ_ACTIONS = ['repair.export_prepare', 'repair.export_send', 'sublease_owner_notice.evidence_read', 'inspection_certificate.external_scan_read', 'sublease_consent_delivery.download'];
/** 種子寫這幾種時不撥時鐘，稽核鏈分不出來：報修由 foreignRepair 看內容，轉租通知由 owner_notices 看來源；附件二的交付（#1053）由系統產生的不算改動（使用者加入共同承租人或更正 email 時，成員的稽核事件已經算了），重寄與取得連結是別的動作。 */
const JUDGED_BY_ROWS = ['repair.create', 'repair.start', 'sublease_owner_notice.queue', 'sublease_consent_delivery.create'];

const REPAIR_RANK: Record<string, number> = { reported: 0, in_progress: 1, completed: 2 };
const SPEC_REPAIR_RANK: Record<RepairRec['status'], number> = { reported: 0, processing: 1, completed: 2 };

export interface CaseFacts {
  state: string;
  /** 使用者在示範站建置之後改動過這件案件。 */
  touched: boolean;
  moveInDone: boolean;
  receipts: ReadonlySet<string>;
  repairs: readonly { on: string; description: string; state: string; kind: string }[];
}

/** 事件 e 是種子寫的：同一條鏈、同一個交易（xmin 相同，而且時間接近，防備資料庫還原後 xmin 都一樣）有 demo_seed.write。 */
const BY_SEED = `EXISTS (SELECT 1 FROM audit.events d WHERE d.chain_id = e.chain_id AND d.action = 'demo_seed.write' AND d.xmin = e.xmin AND abs(extract(epoch FROM d.occurred_at - e.occurred_at)) < 60)`;
/** 寫入時間是資料庫當下（now()）的列由種子寫的：交易開始後幾秒內有 demo_seed.write。 */
const rowBySeed = (column: string) => `EXISTS (SELECT 1 FROM audit.events d WHERE d.action = 'demo_seed.write' AND d.occurred_at BETWEEN ${column} AND ${column} + interval '5 seconds')`;

/** 示範站建好的時間：主辦組織的建立時間。種子把組織以外的時間都回溯到這之前。 */
async function builtAtOf(ctx: SeedCtx, host: OrgCode): Promise<Date> {
  return withTx({ kind: 'control' }, async (tx) => (await tx.query<{ at: Date }>('SELECT created_at AS at FROM control.orgs WHERE id = $1', [orgOf(ctx, host).orgId])).rows[0].at);
}

const countOf = async (tx: OrgTx, sql: string, params: unknown[]): Promise<number> => (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, params)).rows[0].n;

/** 主辦組織的稽核鏈有沒有使用者對這件案件的寫入。 */
const auditedWrites = (tx: OrgTx, caseId: string) =>
  countOf(
    tx,
    `audit.events e
      WHERE e.action <> ALL ($2::text[]) AND NOT ${BY_SEED}
        AND (e.payload ->> 'case_id' = $1 OR e.payload ->> 'caseId' = $1 OR e.object_id IN (
          SELECT $1::text
          UNION SELECT id FROM org.contracts WHERE case_id = $1
          UNION SELECT id FROM org.documents WHERE case_id = $1
          UNION SELECT id FROM org.inspection_records WHERE case_id = $1
          UNION SELECT id FROM org.inspection_certificates WHERE case_id = $1
          UNION SELECT id FROM org.repair_records WHERE case_id = $1))`,
    [caseId, [...READ_ACTIONS, ...JUDGED_BY_ROWS]],
  );

/** 沒有稽核事件的寫入：時間是當下，而且不是種子寫的。 */
async function unauditedWrites(tx: OrgTx, caseId: string, builtAt: Date): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT ((SELECT count(*) FROM org.case_events e WHERE e.case_id = c.id AND e.occurred_at > $2)
           + (SELECT count(*) FROM org.inspection_records r WHERE r.case_id = c.id AND r.created_at > $2)
           + (SELECT count(*) FROM org.documents d WHERE d.case_id = c.id AND greatest(d.created_at, d.updated_at) > $2)
           + (SELECT count(*) FROM org.contracts k WHERE k.case_id = c.id AND (k.created_at > $2 OR (k.updated_at > $2 AND NOT ${rowBySeed('k.updated_at')})))
           + (SELECT count(*) FROM org.case_members m WHERE m.case_id = c.id AND m.relation <> 'broker' AND m.created_at > $2 AND NOT ${rowBySeed('m.created_at')})
           + (SELECT count(*) FROM org.sublease_owner_notices n WHERE n.case_id = c.id AND n.origin <> 'contract_completed')
           + (SELECT count(*) FROM org.receivable_periods p WHERE p.case_id = c.id AND p.state = 'cancelled')
           + (SELECT count(*) FROM org.cases o WHERE o.org_id = c.org_id AND o.rental_unit_id = c.rental_unit_id AND o.case_kind = c.case_kind AND o.id <> c.id AND o.created_at > $2 AND o.state <> 'aborted')
           + (SELECT CASE WHEN EXISTS (SELECT 1 FROM org.contracts k WHERE k.case_id = c.id) THEN 0 ELSE 1 END))::int AS n
       FROM org.cases c WHERE c.id = $1 AND c.org_id = current_setting('app.org_id', true)`,
    [caseId, builtAt],
  );
  return rows[0].n;
}

/** 居間的經紀業者那一邊：指派經紀人與上傳說明書記在它自己的鏈；同一個租賃單位的刊登，租約送簽時會自動下架。 */
async function brokerWrites(ctx: SeedCtx, rec: CaseRec, caseId: string): Promise<number> {
  if (rec.kind !== 'lease' || !rec.brokerage) return 0;
  const assigned = await withTx(orgContextOf(ctx, rec.brokerage.org), (tx) => countOf(tx, `audit.events e WHERE e.payload ->> 'lease_case_id' = $1 AND NOT ${BY_SEED}`, [caseId]));
  const unitId = await withTx(orgContextOf(ctx, rec.host), async (tx) => (await tx.query<{ id: string }>('SELECT rental_unit_id AS id FROM org.cases WHERE id = $1', [caseId])).rows[0].id);
  let listings = 0;
  for (const code of new Set<OrgCode>([rec.host, rec.brokerage.org])) {
    listings += await withTx(orgContextOf(ctx, code), (tx) => countOf(tx, `org.listings l WHERE l.org_id = current_setting('app.org_id', true) AND l.rental_unit_id = $1 AND l.status = 'published' AND NOT ${rowBySeed('l.updated_at')}`, [unitId]));
  }
  return assigned + listings;
}

export async function factsOf(ctx: SeedCtx, rec: CaseRec, caseId: string, expected: readonly string[]): Promise<CaseFacts> {
  const builtAt = await builtAtOf(ctx, rec.host);
  const ours = rec.kind === 'lease' || rec.kind === 'sublease' ? new Set(receiptItemsOf(ctx, rec).map((i) => i.externalId)) : new Set<string>();
  const specRepairs = (ctx.data.repairs as readonly RepairRec[]).filter((r) => r.case === rec.code);
  const broker = await brokerWrites(ctx, rec, caseId);
  return withTx(orgContextOf(ctx, rec.host), async (tx) => {
    const rows = async <T>(sql: string) => (await tx.query<T>(sql, [caseId])).rows;
    const [{ state }] = await rows<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`);
    const receipts = new Set((await rows<{ key: string }>('SELECT external_id AS key FROM org.receipt_confirmations WHERE case_id = $1')).map((r) => r.key));
    const repairs = await rows<CaseFacts['repairs'][number]>(`SELECT to_char(reported_on, 'YYYY-MM-DD') AS on, description, state, record_kind AS kind FROM org.repair_records WHERE case_id = $1`);
    const foreignRepair = repairs.some((r) => {
      const spec = specRepairs.find((s) => s.reportedOn === r.on && s.description === r.description);
      return !spec || (r.kind === 'repair' && (REPAIR_RANK[r.state] ?? 9) > SPEC_REPAIR_RANK[spec.status]);
    });
    const touched =
      !expected.includes(state) || broker > 0 || foreignRepair || [...receipts].some((key) => !ours.has(key)) ||
      (await auditedWrites(tx, caseId)) > 0 || (await unauditedWrites(tx, caseId, builtAt)) > 0;
    return { state, touched, moveInDone: (await countOf(tx, `org.inspection_records WHERE case_id = $1 AND kind = 'move_in' AND state = 'confirmed'`, [caseId])) > 0, receipts, repairs };
  });
}
