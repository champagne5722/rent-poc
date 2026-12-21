import { createForwardRecord, createRepair, reportRepairByLessee, transitionRepair } from '../../../repairs';
import { withCaseMemberTx } from '../../../case-store';
import { assertClock } from '../../../pg/clock';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import type { CaseCode, OrgCode } from '../codes';
import type { RepairRec } from '../repairs';
import { blocked, orgContextOf, record, type SeedCtx } from './ctx';
import { asHost, at, failed, userIdOfParty, type MoveOutRec } from './move-out';
import { hostAuthorize, StepBlocked } from './support';

// 修繕紀錄（規格 3.4，#937）。主辦組織用電話代建的報修走正式的寫入函式 createRepair（與 POST /api/cases/[id]/repairs 同一個函式）：
// 報修日是使用者在網站上也能填的欄位（電話報修事後登錄），所以種子照規格的日期填，不用帶入過去的時間。
// 處理中的再呼叫 transitionRepair 開始處理。
// 承租人用報修連結回報、業者轉知屋主的報修（RP-04，#1206）：承租人端 route 同一個入口寫報修，報修日由撥好的時鐘決定，
// 再由主辦業者記一筆「已轉知屋主」（權限 repair.forward）。承租人回報的 RP-01、RP-02 由 #1207 補，記成做不到。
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

/** 承租人用報修連結回報、已轉知屋主的報修（規格的 forwardedToOwner）。 */
export function forwardedRepairs(ctx: SeedCtx): RepairRec[] {
  return (ctx.data.repairs as readonly RepairRec[]).filter((r) => r.channel === 'link' && r.status === 'reported' && r.forwardedToOwner);
}

async function seedForwardedRepair(ctx: SeedCtx, rec: RepairRec): Promise<void> {
  const label = `修繕紀錄：${rec.code}`;
  const caseId = ctx.cases.get(rec.case as CaseCode);
  const caseRec = ctx.data.cases.find((c) => c.code === rec.case) as MoveOutRec | undefined;
  if (!caseId || !caseRec) {
    blocked(ctx, label, `案件 ${rec.case} 沒有建立。`);
    return;
  }
  const actorPartyId = orgContextOf(ctx, caseRec.host).partyId;
  const current = await withTx(orgContextOf(ctx, caseRec.host), async (tx) => {
    const { rows: kase } = await tx.query<{ state: string }>('SELECT state FROM org.cases WHERE id = $1 AND org_id = current_setting(\'app.org_id\', true)', [caseId]);
    const { rows: lessees } = await tx.query<{ party_id: string }>(`SELECT party_id FROM org.case_members WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) AND relation = 'lessee' ORDER BY created_at LIMIT 1`, [caseId]);
    const { rows: found } = await tx.query<{ id: string; forwarded: boolean }>(
      `SELECT r.id, EXISTS (SELECT 1 FROM org.repair_records f WHERE f.case_id = r.case_id AND f.record_kind = 'forwarded_to_owner' AND f.related_record_id = r.id) AS forwarded
         FROM org.repair_records r WHERE r.case_id = $1 AND r.org_id = current_setting('app.org_id', true) AND r.record_kind = 'repair' AND r.reported_on = $2::date AND r.description = $3 ORDER BY r.created_at LIMIT 1`,
      [caseId, rec.reportedOn, rec.description],
    );
    return { state: kase[0]?.state ?? '不存在', lesseePartyId: lessees[0]?.party_id ?? null, report: found[0] ?? null };
  });
  if (current.report?.forwarded) {
    record(ctx, label, false);
    return;
  }
  if (current.state !== 'active' || !current.lesseePartyId) {
    blocked(ctx, label, current.lesseePartyId ? `案件 ${rec.case} 在資料庫是「${current.state}」，還沒生效，不能登錄修繕。` : `案件 ${rec.case} 沒有承租人，沒有人能報修。`);
    return;
  }
  const lesseePartyId = current.lesseePartyId;
  try {
    let reportId = current.report?.id;
    if (!reportId) {
      const reportedAt = at(rec.reportedOn, 12);
      const userId = await userIdOfParty(lesseePartyId);
      const reported = await withCaseMemberTx({ kind: 'party', userId, partyId: lesseePartyId, requestId: 'seed' }, { caseId, action: 'repair.report' }, async (tx) => {
        await setSeedClock(tx, reportedAt);
        await assertClock(tx, 'repair.report', reportedAt);
        return reportRepairByLessee(tx, { report: { description: rec.description, location: '', annexRowNo: null, channel: 'platform', reportedOn: null, reporterPartyId: null }, photos: [] });
      });
      if (!reported.ok) failed('承租人報修', reported.reason);
      reportId = reported.view.record.id;
    }
    const relatedRecordId = reportId;
    const forwarded = await asHost(ctx, caseRec, at(rec.reportedOn, 15), 'repair.forward', hostAuthorize('repair.forward', caseId), (tx) =>
      createForwardRecord(tx, {
        caseId,
        actorPartyId,
        forward: {
          description: rec.description,
          relatedRecordId,
          reportedOn: rec.reportedOn,
          reporterPartyId: lesseePartyId,
          channel: 'platform',
          lessorNotifiedOn: rec.reportedOn,
          lessorNotifiedVia: 'phone',
          lessorRespondedOn: rec.reportedOn,
          lessorResponse: '由屋主處理',
        },
      }),
    );
    if (!forwarded.ok) failed('轉知屋主', forwarded.reason);
    record(ctx, label, true);
  } catch (error) {
    if (!(error instanceof StepBlocked)) throw error;
    blocked(ctx, label, error.message);
  }
}

export async function seedRepairs(ctx: SeedCtx): Promise<void> {
  for (const rec of hostRegisteredRepairs(ctx)) await seedRepair(ctx, rec);
  for (const rec of forwardedRepairs(ctx)) await seedForwardedRepair(ctx, rec);
}
