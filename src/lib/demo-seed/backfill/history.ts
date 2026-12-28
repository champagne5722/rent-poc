import type { CaseLinkKind } from '../../case-model';
import { withTx } from '../../pg/database';
import { listProxyRequests } from '../../proxy-requests/repository';
import type { CaseRec, LeaseCase } from '../mock-data/cases';
import type { CaseCode, OrgCode } from '../mock-data/codes';
import { daysBetween, offsetForRunDate, shiftDate, type SpecDate } from '../mock-data/dates';
import { MOCK_DATA } from '../mock-data/index';
import type { MovableRec } from '../mock-data/movables';
import type { RepairRec } from '../mock-data/repairs';
import type { RequestRec } from '../mock-data/requests';
import { seedUpstreamCase } from '../mock-data/seed/cases';
import { pendingPaperConsentRecs, uploadPaperConsent } from '../mock-data/seed/consents';
import { orgContextOf, type SeedCtx, type SeedStepResult } from '../mock-data/seed/ctx';
import { seedFirmPartners } from '../mock-data/seed/movables';
import { runMoveIn, startedRentRecs } from '../mock-data/seed/move-in';
import type { MoveOutRec } from '../mock-data/seed/move-out';
import { proxyRequests, proxyTimesOf, seedProxyRequest } from '../mock-data/seed/proxy-requests';
import { receiptItemsOf, runReceipt } from '../mock-data/seed/receipts';
import { seedLesseeRepair, seedRepair } from '../mock-data/seed/repairs';
import { createSeedCtx, taipeiDate } from '../mock-data/seed/run';
import { disclosureOpen, dropSentPdfs, finishBrokeredLease, lacksSignedPdf, leaseUnsent } from './brokered-lease';
import { factsOf, type CaseFacts } from './case-facts';

// 示範案件的補資料（#1214）：#1205、#1206、#1207、#1231 的種子新增、而既有的示範站沒有的資料。
//
// 日期：示範資料的日期依「建置日」平移，不是依補資料的執行日。建置日由示範站上既有案件的建立時間反推（buildOffsetOf），
// 所以點交日、入帳日與簽署日都落在既有案件的租期裡，換哪一天執行結果都相同，第二次執行也認得出已補過的資料。
// 例外是 RQ-07（還在等屋主確認的代辦申請）：確認連結只有 7 天，它也不屬於任何案件，所以第一次補時用執行日。
//
// 只讀既有的案件，不呼叫種子的物件、動產、申請與案件建立步驟：使用者改過物件名稱時，那些步驟會當成還沒建而重複登錄。
// 每一項的順序：先看是不是補過了（不寫任何東西），再看使用者有沒有改動過這件案件（整件略過，判斷在 case-facts.ts），再看正式流程做不做得到，最後才寫。
// 寫入一律呼叫種子的步驟，也就是正式的寫入函式與相同的權限檢查。

export interface HistoryResult {
  /** 沒有處理的項目，依類別計件數。 */
  skipped: Record<string, number>;
  failed: number;
  /** 還沒走到生效的仲介成交租約。它的簽署任務用模擬服務商，下次執行接著做，不得改送沙盒。 */
  unfinishedCaseIds: ReadonlySet<string>;
}

const BROKERED: readonly CaseCode[] = ['L-05b', 'L-05c', 'L-05d'];
/** 種子後來才做得到的報修（#1206、#1207）。RP-05 一開始就有。 */
const ADDED_REPAIRS: ReadonlySet<string> = new Set(['RP-01', 'RP-02', 'RP-03', 'RP-04']);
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

async function stateOf(ctx: SeedCtx, code: CaseCode): Promise<string | null> {
  const rec = allCases(ctx).find((c) => c.code === code)!;
  const caseId = ctx.cases.get(code);
  if (!caseId) return null;
  return withTx(orgContextOf(ctx, rec.host), async (tx) => (await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId])).rows[0]?.state ?? null);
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

/** 一次執行的帳：略過與失敗的計數，以及做一項的共同處理。 */
class Tally {
  readonly skipped: Record<string, number> = {};
  failed = 0;

  constructor(private readonly steps: SeedStepResult[]) {}

  skip(item: string, reason: string, count = 1): void {
    if (count === 0) return;
    const key = `${item}（${reason}）`;
    this.skipped[key] = (this.skipped[key] ?? 0) + count;
  }

  fail(item: string, reason: string): void {
    this.failed += 1;
    this.skip(item, `失敗：${reason}`);
  }

  /** 做一項。正式流程擋下的記略過；沒預期的例外記失敗，只留類別與錯誤碼（輸出是公開的），其他項目照做。 */
  async attempt(item: string, run: () => Promise<void>): Promise<void> {
    const from = this.steps.length;
    try {
      await run();
      if (this.steps.slice(from).some((s) => s.result === 'blocked')) this.skip(item, '正式流程擋下');
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      this.fail(item, `${error instanceof Error ? error.constructor.name : '未知例外'}${typeof code === 'string' ? ` ${code}` : ''}`);
    }
  }
}

const LEASE = '仲介成交的租約';
const TOUCHED = '使用者已改動案件';

/** 這件案件還缺哪些資料。 */
function missingOf(ctx: SeedCtx, rec: MoveOutRec, facts: CaseFacts) {
  const done = (r: RepairRec) =>
    facts.repairs.some(
      (x) => x.on === r.reportedOn && x.description === r.description && x.kind === (r.forwardedToOwner ? 'forwarded_to_owner' : 'repair') && (x.state === 'cancelled' || r.status !== 'completed' || x.state === 'completed'),
    );
  return {
    lease: BROKERED.includes(rec.code) && facts.state !== 'active',
    moveIn: !facts.moveInDone,
    receipts: receiptItemsOf(ctx, rec).filter((i) => !facts.receipts.has(i.externalId)),
    repairs: (ctx.data.repairs as readonly RepairRec[]).filter((r) => r.case === rec.code && ADDED_REPAIRS.has(r.code) && !done(r)),
  };
}

/** 把停住的仲介成交租約做到生效。做不到時回報原因。 */
async function advanceLease(ctx: SeedCtx, tally: Tally, rec: LeaseCase, caseId: string, state: string): Promise<void> {
  // 每一種委託只在還需要那家業者寫入時檢查：經紀業者到說明書送簽為止（案件還是草稿），代管業者到租約送簽為止（網站的送簽也會擋）。
  // 租約送簽之後委託結束了也要簽完，不能停在簽署中
  const needed: CaseLinkKind[] = [...(state === 'draft' ? (['brokered_under'] as const) : []), ...((await leaseUnsent(ctx, rec, caseId)) ? (['managed_under'] as const) : [])];
  const ended = await endedMandateOf(ctx, rec, needed);
  if (ended) {
    // 停在簽署中的案件不會自己往下走，記失敗讓執行的人看到
    if (state === 'draft') tally.skip(LEASE, ended);
    else {
      // 已送簽的說明書先簽完：有文件還在簽時，網站放棄不了案件，也撤回不了模擬服務商的任務
      if (await disclosureOpen(ctx, rec, caseId)) await tally.attempt('不動產說明書', () => finishBrokeredLease(ctx, rec, caseId, 'disclosure'));
      tally.fail(LEASE, ended);
    }
    return;
  }
  const failedBefore = tally.failed;
  await tally.attempt(LEASE, () => finishBrokeredLease(ctx, rec, caseId));
  if (tally.failed === failedBefore && (await stateOf(ctx, rec.code)) === 'signing') tally.fail(LEASE, '停在簽署中');
}

/** 一件租賃或轉租案件：能補的補上，不能補的記原因。沒有走到生效的仲介成交租約回 true。 */
async function backfillRentCase(ctx: SeedCtx, tally: Tally, rec: MoveOutRec, caseId: string): Promise<{ unfinished: boolean }> {
  const brokered = BROKERED.includes(rec.code);
  const expected = brokered ? ['draft', 'signing', 'active'] : [rec.state];
  if (brokered) await tally.attempt(LEASE, () => dropSentPdfs(ctx, rec as LeaseCase, caseId));
  let facts = await factsOf(ctx, rec, caseId, expected);
  let todo = missingOf(ctx, rec, facts);
  // 整件不補的原因。點交、入帳與修繕都要先有生效的租約
  let reason: string | null = null;
  if (facts.touched) {
    reason = TOUCHED;
    if (todo.lease) tally.skip(LEASE, reason);
  } else if (todo.lease) {
    await advanceLease(ctx, tally, rec as LeaseCase, caseId, facts.state);
    facts = await factsOf(ctx, rec, caseId, expected);
    todo = missingOf(ctx, rec, facts);
    if (todo.lease) reason = '租約還沒生效';
  } else if (brokered && (await lacksSignedPdf(ctx, rec as LeaseCase, caseId))) {
    await tally.attempt(LEASE, () => finishBrokeredLease(ctx, rec as LeaseCase, caseId));
  }

  // 正式函式只收生效中的案件做入住點交，已結案的案件只能讀
  const noMoveIn = reason ?? (facts.state === 'active' ? null : '案件已過生效中');
  const noReceipts = reason ?? (facts.state === 'closed' ? '案件已結案' : null);
  if (todo.moveIn) {
    if (noMoveIn) tally.skip('入住點交', noMoveIn);
    else await tally.attempt('入住點交', () => runMoveIn(ctx, rec));
  }
  if (todo.receipts.length > 0) {
    if (noReceipts) tally.skip('入帳確認', noReceipts);
    else await tally.attempt('入帳確認', async () => { for (const item of todo.receipts) await runReceipt(ctx, item); });
  }
  for (const repair of todo.repairs) {
    if (reason) tally.skip('修繕紀錄', reason);
    else {
      await tally.attempt('修繕紀錄', async () => {
        await registerMovable(ctx, repair, caseId);
        await (repair.channel === 'link' ? seedLesseeRepair(ctx, repair) : seedRepair(ctx, repair));
      });
    }
  }
  return { unfinished: todo.lease };
}

/** 委託結束後由屋主接手的案件，業者的組織讀不到（#1594），和不存在分不出來。 */
const NOT_FOUND = '示範站上找不到，或已由屋主接手';

export async function backfillHistory(runCtx: SeedCtx): Promise<HistoryResult> {
  const tally = new Tally(runCtx.steps);
  const unfinishedCaseIds = new Set<string>();
  const rows = new Map<OrgCode, CaseRow[]>();
  for (const code of runCtx.orgs.keys()) rows.set(code, await casesOf(runCtx, code));
  const offsetDays = buildOffsetOf(rows);
  if (offsetDays === null) {
    tally.skip('示範案件', '對不出示範站的建置日');
    return { skipped: tally.skipped, failed: tally.failed, unfinishedCaseIds };
  }
  const base = (offset: number): SeedCtx => ({ ...createSeedCtx(runCtx.deps, offset), steps: runCtx.steps, accounts: runCtx.accounts, orgs: runCtx.orgs, operator: runCtx.operator, keepSentPdf: true });
  const ctx = base(offsetDays);
  registerCases(ctx, rows);

  for (const rec of startedRentRecs(allCases(ctx))) {
    const caseId = ctx.cases.get(rec.code);
    // 示範資料裡本來就由屋主接手的案件（L-06c），接手之後的步驟是屋主做的，沒有要替業者補的
    if (!caseId && rec.kind === 'lease' && rec.handledBy) continue;
    if (!caseId) tally.skip('示範案件', NOT_FOUND);
    else if ((await backfillRentCase(ctx, tally, rec, caseId)).unfinished) unfinishedCaseIds.add(caseId);
  }

  for (const rec of pendingPaperConsentRecs(ctx)) {
    const caseId = ctx.cases.get(rec.code);
    if (!caseId) {
      tally.skip('示範案件', NOT_FOUND);
      continue;
    }
    const have = await withTx(orgContextOf(ctx, rec.host), async (tx) => (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.co_owner_consents x JOIN org.contracts k ON k.org_id = x.org_id AND k.id = x.contract_id WHERE k.case_id = $1`, [caseId])).rows[0].n);
    if (have > 0) continue;
    if ((await factsOf(ctx, rec, caseId, ['draft'])).touched) tally.skip('共有人同意書', '使用者已改動案件');
    else await tally.attempt('共有人同意書', () => uploadPaperConsent(ctx, rec));
  }

  for (const rq of proxyRequests(ctx)) {
    if (rq.status === 'awaiting_owner_confirm') {
      const open = await openProxyCtx(ctx, base, rq.code);
      await tally.attempt('代辦申請', () => seedProxyRequest(open, proxyRequests(open).find((r) => r.code === rq.code)!));
      continue;
    }
    const caseRec = allCases(ctx).find((c) => c.fromRequest === rq.code);
    // 從這筆申請建立的案件已經在，申請就一定走完了：不再看代辦帳號與物件，使用者改了名稱也不受影響
    if (caseRec && (await stateOf(ctx, caseRec.code))) continue;
    await tally.attempt('代辦申請', () => seedProxyRequest(ctx, rq));
    if (caseRec && ctx.requests.has(rq.code)) await tally.attempt('案件', () => seedUpstreamCase(ctx, caseRec));
  }

  await tally.attempt('所有權人', () => seedFirmPartners(ctx));
  return { skipped: tally.skipped, failed: tally.failed, unfinishedCaseIds };
}

/** 仲介成交的租約的前提案件已經結束時的原因。委託結束後，經紀業者與代管業者的寫入都會被權限檢查擋下。 */
async function endedMandateOf(ctx: SeedCtx, rec: LeaseCase, kinds: readonly CaseLinkKind[]): Promise<string | null> {
  for (const link of rec.links.filter((l) => kinds.includes(l.kind))) {
    if ((await stateOf(ctx, link.prerequisite)) === 'active') continue;
    return link.kind === 'brokered_under' ? '委託租賃已結束，經紀業者不能再補說明書' : '委託管理已結束，代管業者不能再送簽';
  }
  return null;
}
