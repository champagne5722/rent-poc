import { confirmInspection, createInspection, recordOnSiteConfirmation, submitInspection, updateDraft } from '../../../inspection-records';
import { withCaseMemberTx } from '../../../case-store';
import { assertClock } from '../../../pg/clock';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import type { CaseRec } from '../cases';
import type { CaseCode } from '../codes';
import type { SpecDate } from '../dates';
import { completeAtOf, planOf } from './case-flow';
import { blocked, orgOf, record, type SeedCtx } from './ctx';
import { asHost, at, failed, meterOn, userIdOfParty, type MoveOutRec } from './move-out';
import { hostAuthorize, StepBlocked } from './support';

// 租賃與轉租案件的入住點交（#1205）。每一步都是正式的寫入函式，和後台、承租人端的 route 呼叫同一組：
// 建立草稿、填寫、送出，再由承租人確認（點交確認連結），或由業者記錄現場確認（規格寫現場確認的，例如 S-05）。
// 時間在租期開始時（規格的點交日），每個函式收可選的 now，種子傳規格的回溯日期（ADR-0115）。
// 權限：業者端的每一步先過與 route 相同的權限檢查（authorize）。時鐘撥到那一步的時間，所以委託已經到期、業者被凍結之後的寫入會被擋下，記成 blocked。
// 能重複執行：每一步先讀案件與點交紀錄現在的狀態，已確認的不再動，也不寫稽核。

/** 有租期、已經走到生效之後的租賃與轉租案件：入住點交與入帳的對象。 */
const STARTED_STATES: ReadonlySet<string> = new Set(['active', 'move_out', 'settling', 'closed']);

export function startedRentRecs(recs: readonly CaseRec[]): MoveOutRec[] {
  return recs.filter((c): c is MoveOutRec => (c.kind === 'lease' || c.kind === 'sublease') && STARTED_STATES.has(c.state) && c.termStart !== undefined);
}

export interface MoveInPlan {
  /** 點交日：規格的入住點交日，沒有時是租期開始日。 */
  on: SpecDate;
  /** link：承租人用點交確認連結確認。on_site：業者記錄現場確認。 */
  method: 'link' | 'on_site';
  note: string;
}

export function moveInPlanOf(rec: MoveOutRec): MoveInPlan {
  return { on: (rec.moveIn?.on ?? rec.termStart) as SpecDate, method: rec.moveIn?.method === 'on_site' ? 'on_site' : 'link', note: rec.moveIn?.note ?? '' };
}

/** 案件的合約全員完成之後一小時：入住點交與入帳最早能做的時間（合約完成才有點交設備與押金台帳）。 */
export function readyAtOf(ctx: SeedCtx, rec: CaseRec): Date {
  return new Date(completeAtOf(planOf(ctx, rec)).getTime() + 3_600_000);
}

/** 入住點交每一步的時間：點交日上午 9 點起，間隔 10 分鐘。合約在點交日當天才完成時，順延到完成之後。 */
export function moveInTimes(ctx: SeedCtx, rec: MoveOutRec) {
  const plan = moveInPlanOf(rec);
  const base = Math.max(at(plan.on, 9).getTime(), readyAtOf(ctx, rec).getTime());
  return { create: new Date(base), submit: new Date(base + 10 * 60_000), confirm: new Date(base + 20 * 60_000) };
}

export const moveInAt = (ctx: SeedCtx, rec: MoveOutRec): Date => moveInTimes(ctx, rec).create;

interface MoveInState {
  caseState: string;
  inspection: { id: string; state: string } | null;
  tenantPartyId: string | null;
}

async function readState(ctx: SeedCtx, rec: MoveOutRec, caseId: string): Promise<MoveInState> {
  const org = orgOf(ctx, rec.host);
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) => {
    const { rows } = await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId]);
    const { rows: inspections } = await tx.query<{ id: string; state: string }>(
      `SELECT id, state FROM org.inspection_records WHERE case_id = $1 AND kind = 'move_in' AND state <> 'withdrawn' AND org_id = current_setting('app.org_id', true)`,
      [caseId],
    );
    const { rows: tenants } = await tx.query<{ party_id: string }>(
      `SELECT party_id FROM org.case_members WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) AND relation = 'lessee' ORDER BY created_at LIMIT 1`,
      [caseId],
    );
    return { caseState: rows[0]?.state ?? 'missing', inspection: inspections[0] ?? null, tenantPartyId: tenants[0]?.party_id ?? null };
  });
}

const MAX_STEPS = 6;

/**
 * 案件走完入住點交到承租人確認。已確認的不動。做不到的步驟記成 blocked，附權限檢查或正式函式回的原因。
 * 案件還沒生效（例如簽署被擋下、還停在草稿）時整件記成 blocked，案件生效之後下一次執行會補。
 */
export async function runMoveIn(ctx: SeedCtx, rec: MoveOutRec): Promise<void> {
  const caseId = ctx.cases.get(rec.code as CaseCode);
  if (!caseId) return;
  const label = `入住點交：${rec.code}`;
  const plan = moveInPlanOf(rec);
  const times = moveInTimes(ctx, rec);
  const actor = orgOf(ctx, rec.host).admin.partyId;
  let changed = false;
  try {
    for (let step = 0; step < MAX_STEPS; step += 1) {
      const now = await readState(ctx, rec, caseId);
      if (now.inspection?.state === 'confirmed') {
        record(ctx, label, changed);
        return;
      }
      // 與正式函式 createInspection 相同：只有生效中的案件能建立入住點交
      if (!now.inspection && now.caseState !== 'active') {
        const notYet = now.caseState === 'draft' || now.caseState === 'signing';
        throw new StepBlocked(`案件在「${now.caseState}」，${notYet ? '還沒生效，不能做入住點交（案件生效後再補）' : '已經過了生效中，不能再建立入住點交'}`);
      }
      await stepInspection(ctx, rec, caseId, now, actor, plan, times);
      changed = true;
    }
    throw new StepBlocked(`做了 ${MAX_STEPS} 步仍沒有到承租人已確認`);
  } catch (error) {
    if (error instanceof StepBlocked) {
      blocked(ctx, label, error.message);
      return;
    }
    throw error;
  }
}

async function stepInspection(ctx: SeedCtx, rec: MoveOutRec, caseId: string, now: MoveInState, actor: string, plan: MoveInPlan, times: ReturnType<typeof moveInTimes>): Promise<void> {
  const authorizeRecord = hostAuthorize('inspection.record', caseId);
  if (!now.inspection) {
    const created = await asHost(ctx, rec, times.create, 'move_in.create', authorizeRecord, (tx) => createInspection(tx, { caseId, kind: 'move_in', actorPartyId: actor, now: times.create }));
    if (!created.ok) failed('建立入住點交', created.reason);
    return;
  }
  const recordId = now.inspection.id;
  if (now.inspection.state === 'draft') {
    // 先填內容：點交日、電與瓦斯度數、每一列設備的狀態。再送出
    await asHost(ctx, rec, times.create, 'move_in.update', authorizeRecord, async (tx) => {
      const current = await tx.query<{ equipment_rows: { rowNo: number }[] }>(`SELECT equipment_rows FROM org.inspection_records WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [recordId]);
      const rows = (current.rows[0]?.equipment_rows ?? []).map((r) => ({ rowNo: r.rowNo, condition: '使用正常' }));
      const updated = await updateDraft(tx, { caseId, recordId, patch: { inspectedOn: plan.on, meters: meterOn(ctx, plan.on), rows, note: plan.note } });
      if (!updated.ok) failed('填寫入住點交', updated.reason);
    });
    const submitted = await asHost(ctx, rec, times.submit, 'move_in.submit', authorizeRecord, (tx) => submitInspection(tx, { caseId, recordId, actorPartyId: actor, now: times.submit }));
    if (!submitted.ok) failed('送出入住點交', submitted.reason);
    return;
  }
  if (now.inspection.state === 'pending_lessee_confirmation') {
    if (!now.tenantPartyId) throw new StepBlocked('案件沒有承租人，沒有人能確認入住點交');
    if (plan.method === 'on_site') {
      // 業者記錄承租人在現場當面確認（route：POST /inspections/[id]/on-site-confirm，權限 inspection.record）
      const confirmed = await asHost(ctx, rec, times.confirm, 'move_in.on_site', authorizeRecord, (tx) =>
        recordOnSiteConfirmation(tx, { caseId, recordId, recordedByPartyId: actor, lesseePartyId: now.tenantPartyId!, now: times.confirm }),
      );
      if (!confirmed.ok) failed('記錄入住點交的現場確認', confirmed.reason);
      return;
    }
    const userId = await userIdOfParty(now.tenantPartyId);
    // 承租人端 route 同一個入口（案件成員的交易，動作 inspection.confirm）
    const confirmed = await withCaseMemberTx({ kind: 'party', userId, partyId: now.tenantPartyId, requestId: 'seed' }, { caseId, action: 'inspection.confirm' }, async (tx) => {
      await setSeedClock(tx, times.confirm);
      await assertClock(tx, 'move_in.confirm', times.confirm);
      return confirmInspection(tx, recordId, times.confirm);
    });
    if (!confirmed.ok) failed('承租人確認入住點交', confirmed.reason);
    return;
  }
  throw new StepBlocked(`入住點交在「${now.inspection.state}」，不能往下走`);
}
