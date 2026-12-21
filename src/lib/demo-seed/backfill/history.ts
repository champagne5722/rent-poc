import { withTx } from '../../pg/database';
import type { OrgTx } from '../../pg/with-tx';
import type { CaseRec, LeaseCase } from '../mock-data/cases';
import type { CaseCode, OrgCode } from '../mock-data/codes';
import { daysBetween, offsetForRunDate, shiftDate, type SpecDate } from '../mock-data/dates';
import { MOCK_DATA } from '../mock-data/index';
import type { MovableRec } from '../mock-data/movables';
import type { RepairRec } from '../mock-data/repairs';
import type { RequestRec } from '../mock-data/requests';
import { advanceContract, contractMoments, planOf } from '../mock-data/seed/case-flow';
import { seedUpstreamCase } from '../mock-data/seed/cases';
import { pendingPaperConsentRecs, uploadPaperConsent } from '../mock-data/seed/consents';
import { leasePatch } from '../mock-data/seed/contract-fields';
import { FlowBlocked } from '../mock-data/seed/contract-flow';
import { listProxyRequests } from '../../proxy-requests/repository';
import { blocked, orgContextOf, orgOf, record, type SeedCtx } from '../mock-data/seed/ctx';
import { seedFirmPartners } from '../mock-data/seed/movables';
import { runMoveIn, startedRentRecs } from '../mock-data/seed/move-in';
import { proxyRequests, proxyTimesOf, seedProxyRequest } from '../mock-data/seed/proxy-requests';
import { receiptItemsOf, runReceipt } from '../mock-data/seed/receipts';
import { lesseeReportedRepairs, seedLesseeRepair, seedRepair } from '../mock-data/seed/repairs';
import { createSeedCtx, taipeiDate } from '../mock-data/seed/run';
import { seedSigning } from '../mock-data/seed/signing';

// 示範案件的補資料（#1214）：#1205、#1206、#1207、#1231 的種子新增、而既有的示範站沒有的資料。
//
// 日期：示範資料的日期依「建置日」平移，不是依補資料的執行日。建置日由示範站上既有案件的建立時間反推（buildOffsetOf），
// 所以點交日、入帳日與簽署日都落在既有案件的租期裡，換哪一天執行結果都相同，第二次執行也認得出已補過的資料。
// 例外是 RQ-07（還在等屋主確認的代辦申請）：確認連結只有 7 天，它也不屬於任何案件，所以第一次補時用執行日。
//
// 只讀既有的案件，不呼叫種子的物件、動產、申請與案件建立步驟：使用者改過物件名稱時，那些步驟會當成還沒建而重複登錄。
// 每一項的順序：先看是不是補過了（不寫任何東西），再看使用者有沒有改動過這件案件（整件略過），再看正式流程做不做得到，最後才寫。
// 寫入一律呼叫種子的步驟，也就是正式的寫入函式與相同的權限檢查。

export interface HistoryResult {
  /** 沒有處理的項目，依類別計件數。 */
  skipped: Record<string, number>;
  failed: number;
  /** 還沒走到生效的仲介成交租約。它的簽署任務用模擬服務商，下次執行接著做，不得改送沙盒。 */
  unfinishedCaseIds: ReadonlySet<string>;
}

const BROKERED: readonly CaseCode[] = ['L-05b', 'L-05c', 'L-05d'];
/** 規格改過建立日的案件：示範站可能是用以前的日期建的（#1231）。 */
const EARLIER_CREATED_ON: Partial<Record<CaseCode, SpecDate>> = { 'L-05a': '2026-08-20' };

interface CaseRow {
  id: string;
  kind: string;
  createdAt: Date;
  unitId: string | null;
  propertyId: string | null;
}

const allCases = (ctx: SeedCtx) => ctx.data.cases as readonly CaseRec[];

async function casesOf(ctx: SeedCtx, host: OrgCode): Promise<CaseRow[]> {
  return withTx(orgContextOf(ctx, host), async (tx) =>
    (await tx.query<CaseRow>(`SELECT id, case_kind AS kind, created_at AS "createdAt", rental_unit_id AS "unitId", property_id AS "propertyId" FROM org.cases WHERE org_id = current_setting('app.org_id', true) ORDER BY created_at, id`)).rows,
  );
}

/** 種子建的案件，建立時間一定是臺北時間中午整。使用者建的案件是當下的時間。 */
const isNoon = (at: Date) => at.getTime() % 86_400_000 === 4 * 3_600_000;

/** 案件的建立日與規格差幾天，出現最多次的就是示範站建置日的位移。對得上的不到規格案件的一半時，不是示範種子建的資料，回 null。 */
function buildOffsetOf(rows: ReadonlyMap<OrgCode, readonly CaseRow[]>): number | null {
  const specs = MOCK_DATA.cases as readonly CaseRec[];
  const votes = new Map<number, number>();
  for (const spec of specs) {
    const days = new Set((rows.get(spec.host) ?? []).filter((r) => r.kind === spec.kind && isNoon(r.createdAt)).map((r) => daysBetween(spec.createdOn, taipeiDate(r.createdAt))));
    for (const d of days) votes.set(d, (votes.get(d) ?? 0) + 1);
  }
  const [best] = [...votes].sort((a, b) => b[1] - a[1]);
  return best && best[1] * 2 >= specs.length ? best[0] : null;
}

/** 既有案件的編號與它的租賃單位、物件，寫進脈絡。 */
function registerCases(ctx: SeedCtx, rows: ReadonlyMap<OrgCode, readonly CaseRow[]>): void {
  for (const rec of allCases(ctx)) {
    const earlier = EARLIER_CREATED_ON[rec.code];
    const days: string[] = [rec.createdOn, ...(earlier ? [shiftDate(earlier, ctx.offsetDays)] : [])];
    const row = (rows.get(rec.host) ?? []).find((r) => r.kind === rec.kind && isNoon(r.createdAt) && days.includes(taipeiDate(r.createdAt)));
    if (!row) continue;
    ctx.cases.set(rec.code, row.id);
    const property = ctx.data.properties.find((p) => p.org === rec.host && p.units.some((u) => u.code === rec.units[0]));
    if (property && row.unitId && row.propertyId && !ctx.properties.has(property.code)) {
      ctx.properties.set(property.code, { propertyId: row.propertyId, units: new Map([[rec.units[0], { unitId: row.unitId, propertyId: row.propertyId }]]) });
    }
  }
}

/** 報修要對到合約設備附件的動產。以種類、名稱與所在的租賃單位找。 */
async function registerMovable(ctx: SeedCtx, rec: RepairRec, caseId: string): Promise<void> {
  const movable = (ctx.data.movables as readonly MovableRec[]).find((m) => m.code === rec.movable);
  if (!movable || ctx.movables.has(movable.code)) return;
  const host = allCases(ctx).find((c) => c.code === rec.case)!.host;
  const unitId = await withTx(orgContextOf(ctx, host), async (tx) => (await tx.query<{ id: string | null }>(`SELECT rental_unit_id AS id FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId])).rows[0]?.id);
  const id = await withTx(orgContextOf(ctx, movable.org), async (tx) =>
    (
      await tx.query<{ id: string }>(
        `SELECT m.id FROM org.movables m JOIN org.equipment_vocabulary v ON v.id = m.kind_id
          WHERE m.org_id = current_setting('app.org_id', true) AND m.rental_unit_id = $1 AND v.name = $2 AND coalesce(m.name, '') = $3 ORDER BY m.id LIMIT 1`,
        [unitId, movable.kind, movable.name],
      )
    ).rows[0]?.id,
  );
  if (id) ctx.movables.set(movable.code, id);
}

const REPAIR_RANK: Record<string, number> = { reported: 0, in_progress: 1, completed: 2 };
const SPEC_REPAIR_RANK: Record<RepairRec['status'], number> = { reported: 0, processing: 1, completed: 2 };

interface CaseFacts {
  state: string;
  /** 使用者在示範站建置之後改動過這件案件。 */
  touched: boolean;
  moveInDone: boolean;
  receipts: ReadonlySet<string>;
  repairs: readonly { on: string; description: string; state: string; kind: string }[];
}

/** 示範站建好的時間：主辦組織的建立時間。種子把組織以外的時間都回溯到這之前。 */
async function builtAtOf(ctx: SeedCtx, host: OrgCode): Promise<Date> {
  return withTx({ kind: 'control' }, async (tx) => (await tx.query<{ at: Date }>('SELECT created_at AS at FROM control.orgs WHERE id = $1', [orgOf(ctx, host).orgId])).rows[0].at);
}

/**
 * 案件的合約有沒有被使用者改過。種子寫合約的時間不是回溯到建置之前，就是在同一個交易裡先撥時鐘，稽核鏈緊接著有一筆 demo_seed.write；
 * 網站的寫入不會有這筆紀錄（ADR-0115）。
 */
async function contractsTouched(tx: OrgTx, caseId: string, builtAt: Date): Promise<boolean> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM org.contracts k
      WHERE k.case_id = $1 AND k.org_id = current_setting('app.org_id', true) AND k.updated_at > $2
        AND NOT EXISTS (SELECT 1 FROM audit.events e WHERE e.action = 'demo_seed.write' AND e.occurred_at BETWEEN k.updated_at AND k.updated_at + interval '2 seconds')`,
    [caseId, builtAt],
  );
  return rows[0].n > 0;
}

/** 這件案件現在的狀態，以及使用者有沒有改動過。只讀。使用者的寫入一律是當下的時間，種子補的都回溯到建置之前，或帶種子自己的識別。 */
async function factsOf(ctx: SeedCtx, rec: CaseRec, caseId: string, expected: readonly string[]): Promise<CaseFacts> {
  const builtAt = await builtAtOf(ctx, rec.host);
  const ours = rec.kind === 'lease' || rec.kind === 'sublease' ? new Set(receiptItemsOf(ctx, rec).map((i) => i.externalId)) : new Set<string>();
  const specRepairs = (ctx.data.repairs as readonly RepairRec[]).filter((r) => r.case === rec.code);
  return withTx(orgContextOf(ctx, rec.host), async (tx) => {
    const rows = async <T>(sql: string, params: unknown[] = [caseId]) => (await tx.query<T>(sql, params)).rows;
    const [kase] = await rows<{ state: string; later: number }>(
      `SELECT c.state,
              (SELECT count(*) FROM org.case_events e WHERE e.case_id = c.id AND e.occurred_at > $2)::int
            + (SELECT count(*) FROM org.inspection_records r WHERE r.case_id = c.id AND r.created_at > $2)::int
            + (SELECT count(*) FROM org.documents d WHERE d.case_id = c.id AND d.created_at > $2)::int
            + (SELECT count(*) FROM org.contracts k WHERE k.case_id = c.id AND k.created_at > $2)::int
            + (SELECT count(*) FROM org.cases o WHERE o.org_id = c.org_id AND o.rental_unit_id = c.rental_unit_id AND o.case_kind = c.case_kind AND o.id <> c.id AND o.created_at > $2 AND o.state <> 'aborted')::int AS later
         FROM org.cases c WHERE c.id = $1 AND c.org_id = current_setting('app.org_id', true)`,
      [caseId, builtAt],
    );
    const receipts = new Set((await rows<{ key: string }>(`SELECT external_id AS key FROM org.receipt_confirmations WHERE case_id = $1`)).map((r) => r.key));
    const repairs = await rows<CaseFacts['repairs'][number]>(`SELECT to_char(reported_on, 'YYYY-MM-DD') AS on, description, state, record_kind AS kind FROM org.repair_records WHERE case_id = $1`);
    const [moveIn] = await rows<{ n: number }>(`SELECT count(*)::int AS n FROM org.inspection_records WHERE case_id = $1 AND kind = 'move_in' AND state = 'confirmed'`);
    const foreignRepair = repairs.some((r) => {
      const spec = specRepairs.find((s) => s.reportedOn === r.on && s.description === r.description);
      return !spec || (r.kind === 'repair' && (REPAIR_RANK[r.state] ?? 9) > SPEC_REPAIR_RANK[spec.status]);
    });
    return {
      state: kase.state,
      touched: !expected.includes(kase.state) || kase.later > 0 || [...receipts].some((key) => !ours.has(key)) || foreignRepair || (await contractsTouched(tx, caseId, builtAt)),
      moveInDone: moveIn.n > 0,
      receipts,
      repairs,
    };
  });
}

async function stateOf(ctx: SeedCtx, code: CaseCode): Promise<string | null> {
  const rec = allCases(ctx).find((c) => c.code === code)!;
  const caseId = ctx.cases.get(code);
  if (!caseId) return null;
  return withTx(orgContextOf(ctx, rec.host), async (tx) => (await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId])).rows[0]?.state ?? null);
}

/** 仲介成交的租約從停住的草稿走到生效：說明書、送簽、簽署、完成。每一步的時間照規格的日期。 */
async function finishBrokeredLease(ctx: SeedCtx, rec: LeaseCase, caseId: string): Promise<void> {
  const label = `合約簽署：${rec.code}（${rec.state}）`;
  const last = contractMoments(planOf(ctx, rec), 'completed').sort((a, b) => b.getTime() - a.getTime())[0];
  try {
    const result = await advanceContract(seedSigning(ctx, rec.host), { ctx, rec, caseId, patch: (s, contractId) => leasePatch(ctx, rec, s, contractId), target: 'completed' }, last);
    record(ctx, label, result === 'advanced');
  } catch (error) {
    if (!(error instanceof FlowBlocked)) throw error;
    blocked(ctx, label, error.message);
  }
}

/** RQ-07 用的脈絡：已經補過時用它當初的送出日，沒有時用執行日。 */
async function openProxyCtx(ctx: SeedCtx, base: (offsetDays: number) => SeedCtx, code: RequestRec['code']): Promise<SeedCtx> {
  const spec = (MOCK_DATA.requests as readonly RequestRec[]).find((r) => r.code === code)!;
  const existing = await withTx(orgContextOf(ctx, spec.to), (tx) => listProxyRequests(tx, ctx.now));
  for (const view of existing) {
    const at = new Date(view.created_at);
    const offsetDays = daysBetween(spec.submittedOn, taipeiDate(at));
    // 建立時間的時分秒是種子給這筆申請的固定值，使用者建的申請帶毫秒
    if (proxyTimesOf({ ...spec, submittedOn: shiftDate(spec.submittedOn, offsetDays) }).created.getTime() === at.getTime()) return base(offsetDays);
  }
  return base(offsetForRunDate(taipeiDate(ctx.now)));
}

export async function backfillHistory(runCtx: SeedCtx): Promise<HistoryResult> {
  const skipped: Record<string, number> = {};
  let failed = 0;
  const unfinishedCaseIds = new Set<string>();
  const skip = (item: string, reason: string) => {
    const key = `${item}（${reason}）`;
    skipped[key] = (skipped[key] ?? 0) + 1;
  };
  const rows = new Map<OrgCode, CaseRow[]>();
  for (const code of runCtx.orgs.keys()) rows.set(code, await casesOf(runCtx, code));
  const offsetDays = buildOffsetOf(rows);
  if (offsetDays === null) {
    skip('示範案件', '對不出示範站的建置日');
    return { skipped, failed, unfinishedCaseIds };
  }
  const base = (offset: number): SeedCtx => ({ ...createSeedCtx(runCtx.deps, offset), steps: runCtx.steps, accounts: runCtx.accounts, orgs: runCtx.orgs, operator: runCtx.operator });
  const ctx = base(offsetDays);
  registerCases(ctx, rows);

  /** 做一項。正式流程擋下的記略過；沒預期的例外記失敗，只留類別與錯誤碼（輸出是公開的），其他項目照做。 */
  const attempt = async (item: string, run: () => Promise<void>) => {
    const from = ctx.steps.length;
    try {
      await run();
      if (ctx.steps.slice(from).some((s) => s.result === 'blocked')) skip(item, '正式流程擋下');
    } catch (error) {
      failed += 1;
      const code = (error as { code?: unknown } | null)?.code;
      skip(item, `失敗：${error instanceof Error ? error.constructor.name : '未知例外'}${typeof code === 'string' ? ` ${code}` : ''}`);
    }
  };

  const repairsToAdd = [...lesseeReportedRepairs(ctx), ...(ctx.data.repairs as readonly RepairRec[]).filter((r) => r.code === 'RP-03')];
  for (const rec of startedRentRecs(allCases(ctx))) {
    const brokered = BROKERED.includes(rec.code);
    const items = receiptItemsOf(ctx, rec);
    const caseId = ctx.cases.get(rec.code);
    if (!caseId) {
      skip('示範案件', '示範站上找不到');
      continue;
    }
    const expected = brokered ? ['draft', 'signing', 'active'] : [rec.state];
    let facts = await factsOf(ctx, rec, caseId, expected);
    const repairDone = (r: RepairRec) => facts.repairs.some((x) => x.on === r.reportedOn && x.description === r.description && x.kind === (r.forwardedToOwner ? 'forwarded_to_owner' : 'repair') && (x.state === 'cancelled' || r.status !== 'completed' || x.state === 'completed'));
    const missing = () => ({
      contract: brokered && facts.state !== 'active',
      moveIn: !facts.moveInDone,
      receipts: items.filter((i) => !facts.receipts.has(i.externalId)),
      repairs: repairsToAdd.filter((r) => r.case === rec.code && !repairDone(r)),
    });
    const skipMissing = (reason: string) => {
      const todo = missing();
      if (todo.moveIn) skip('入住點交', reason);
      if (todo.receipts.length > 0) skip('入帳確認', reason);
      todo.repairs.forEach(() => skip('修繕紀錄', reason));
    };
    if (facts.touched) {
      if (missing().contract) skip('仲介成交的租約', '使用者已改動案件');
      skipMissing('使用者已改動案件');
      continue;
    }
    if (missing().contract) {
      const ended = await endedMandateOf(ctx, rec as LeaseCase);
      if (ended) skip('仲介成交的租約', ended);
      else await attempt('仲介成交的租約', () => finishBrokeredLease(ctx, rec as LeaseCase, caseId));
      facts = await factsOf(ctx, rec, caseId, expected);
      if (facts.state !== 'active') {
        unfinishedCaseIds.add(caseId);
        skipMissing('租約還沒生效');
        continue;
      }
    }
    const todo = missing();
    if (todo.moveIn) {
      // 正式函式只收生效中的案件
      if (facts.state === 'active') await attempt('入住點交', () => runMoveIn(ctx, rec));
      else skip('入住點交', '案件已過生效中');
    }
    if (todo.receipts.length > 0) {
      if (facts.state === 'closed') skip('入帳確認', '案件已結案');
      else await attempt('入帳確認', async () => { for (const item of todo.receipts) await runReceipt(ctx, item); });
    }
    for (const repair of todo.repairs) {
      await attempt('修繕紀錄', async () => {
        await registerMovable(ctx, repair, caseId);
        await (repair.channel === 'link' ? seedLesseeRepair(ctx, repair) : seedRepair(ctx, repair));
      });
    }
  }

  for (const rec of pendingPaperConsentRecs(ctx)) {
    const caseId = ctx.cases.get(rec.code);
    if (!caseId) {
      skip('示範案件', '示範站上找不到');
      continue;
    }
    const have = await withTx(orgContextOf(ctx, rec.host), async (tx) => (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.co_owner_consents x JOIN org.contracts k ON k.org_id = x.org_id AND k.id = x.contract_id WHERE k.case_id = $1`, [caseId])).rows[0].n);
    if (have > 0) continue;
    if ((await factsOf(ctx, rec, caseId, ['draft'])).touched) skip('共有人同意書', '使用者已改動案件');
    else await attempt('共有人同意書', () => uploadPaperConsent(ctx, rec));
  }

  for (const rq of proxyRequests(ctx)) {
    if (rq.status === 'awaiting_owner_confirm') {
      const open = await openProxyCtx(ctx, base, rq.code);
      await attempt('代辦申請', () => seedProxyRequest(open, proxyRequests(open).find((r) => r.code === rq.code)!));
      continue;
    }
    const caseRec = allCases(ctx).find((c) => c.fromRequest === rq.code);
    // 從這筆申請建立的案件已經在，申請就一定走完了：不再看代辦帳號與物件，使用者改了名稱也不受影響
    if (caseRec && (await stateOf(ctx, caseRec.code))) continue;
    await attempt('代辦申請', () => seedProxyRequest(ctx, rq));
    if (caseRec && ctx.requests.has(rq.code)) await attempt('案件', () => seedUpstreamCase(ctx, caseRec));
  }

  await attempt('所有權人', () => seedFirmPartners(ctx));
  return { skipped, failed, unfinishedCaseIds };
}

/** 仲介成交的租約的前提案件已經結束時的原因。委託結束後，經紀業者與代管業者的寫入都會被權限檢查擋下。 */
async function endedMandateOf(ctx: SeedCtx, rec: LeaseCase): Promise<string | null> {
  for (const link of rec.links) {
    if ((await stateOf(ctx, link.prerequisite)) === 'active') continue;
    return link.kind === 'brokered_under' ? '委託租賃已結束，經紀業者不能再補說明書' : '委託管理已結束，代管業者不能再送簽';
  }
  return null;
}
