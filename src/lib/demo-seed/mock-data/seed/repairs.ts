import { createRepair, transitionRepair } from '../../../repairs';
import { withTx } from '../../../pg/database';
import type { CaseCode, OrgCode } from '../codes';
import type { RepairRec } from '../repairs';
import { blocked, orgContextOf, record, type SeedCtx } from './ctx';

// 修繕紀錄（規格 3.4，#937）。主辦組織用電話代建的報修走正式的寫入函式 createRepair（與 POST /api/cases/[id]/repairs 同一個函式）：
// 報修日是使用者在網站上也能填的欄位（電話報修事後登錄），所以種子照規格的日期填，不用帶入過去的時間。
// 處理中的再呼叫 transitionRepair 開始處理。承租人用報修連結報修、已完成與轉知屋主的報修還沒有可由種子做的路徑，記成做不到。
// 能重複執行：同一件案件已有同樣報修日與內容的紀錄時沿用。

/** 種子做得到的報修：主辦組織用電話代建、還沒完成、沒有轉知屋主。 */
export function hostRegisteredRepairs(ctx: SeedCtx): RepairRec[] {
  return (ctx.data.repairs as readonly RepairRec[]).filter((r) => r.channel === 'phone' && r.createdBy !== undefined && r.status !== 'completed' && !r.forwardedToOwner);
}

async function seedRepair(ctx: SeedCtx, rec: RepairRec): Promise<void> {
  const label = `修繕紀錄：${rec.code}`;
  const caseId = ctx.cases.get(rec.case as CaseCode);
  const caseRec = ctx.data.cases.find((c) => c.code === rec.case);
  if (!caseId || !caseRec) {
    blocked(ctx, label, `案件 ${rec.case} 沒有建立。`);
    return;
  }
  const host = caseRec.host as OrgCode;
  const outcome = await withTx(orgContextOf(ctx, host), async (tx) => {
    const { rows: kase } = await tx.query<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [caseId]);
    if (kase[0]?.state !== 'active') return { kind: 'not_active' as const, state: kase[0]?.state ?? '不存在' };
    const { rows: found } = await tx.query<{ id: string; state: string }>(
      `SELECT id, state FROM org.repair_records WHERE case_id = $1 AND record_kind = 'repair' AND reported_on = $2::date AND description = $3 ORDER BY created_at LIMIT 1`,
      [caseId, rec.reportedOn, rec.description],
    );
    let repairId = found[0]?.id ?? null;
    let state = found[0]?.state ?? null;
    const created = repairId === null;
    if (!repairId) {
      const actorPartyId = orgContextOf(ctx, host).partyId;
      const result = await createRepair(tx, {
        caseId,
        actorPartyId,
        report: { description: rec.description, location: '', annexRowNo: null, channel: 'phone', reportedOn: rec.reportedOn, reporterPartyId: null },
      });
      if (!result.ok) return { kind: 'refused' as const, reason: result.reason };
      repairId = result.view.record.id;
      state = 'reported';
    }
    if (rec.status === 'processing' && state === 'reported') {
      const started = await transitionRepair(tx, { caseId, repairId, actorPartyId: orgContextOf(ctx, host).partyId, transition: { input: { type: 'start' }, extras: START_EXTRAS } });
      if (!started.ok) return { kind: 'refused' as const, reason: started.reason };
      return { kind: 'done' as const, created: true };
    }
    return { kind: 'done' as const, created };
  });
  if (outcome.kind === 'not_active') blocked(ctx, label, `案件 ${rec.case} 在資料庫是「${outcome.state}」，還沒生效，不能登錄修繕。`);
  else if (outcome.kind === 'refused') blocked(ctx, label, `登錄被擋下：${outcome.reason}。`);
  else record(ctx, label, outcome.created);
}

const START_EXTRAS = { completedOn: null, repairedBy: '', advancedBy: null, settlementMethod: null, settlementOn: null, reason: '' };

export async function seedRepairs(ctx: SeedCtx): Promise<void> {
  for (const rec of hostRegisteredRepairs(ctx)) await seedRepair(ctx, rec);
}
