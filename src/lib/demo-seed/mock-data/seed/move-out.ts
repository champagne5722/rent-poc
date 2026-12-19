import { releaseCase, withCaseMemberTx } from '../../../case-store';
import { recordSettlement } from '../../../case-settlement/record';
import { addDays, type SpecDate } from '../dates';
import { createInspection, confirmInspection, startMoveOut, submitInspection, updateDraft, type InspectionView } from '../../../inspection-records';
import { recordExternalCompletion } from '../../../inspection-external-completion/record';
import { assertClock } from '../../../pg/clock';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import type { OrgTx } from '../../../pg/with-tx';
import type { LeaseCase, MasterLeaseCase, SubleaseCase } from '../cases';
import type { CaseRec } from '../cases';
import type { CaseCode } from '../codes';
import { blocked, orgOf, record, type SeedCtx } from './ctx';

// 案件走到結束：退租、點交、結算與結案（#1022）。每一步都是正式的寫入函式，和後台、承租人端、屋主端的 route 呼叫同一組。
//
// 兩條路：
// - 退租點交：發起退租、建立並填寫退租點交、送出、承租人確認、業者記錄點交證明在系統外完成（租賃代管與轉租要等證明）、
//   案件進結算中；已結案的再記一筆系統外結算。租賃：L-06a、L-06d；轉租：S-06a、S-06b。
// - 結束此案件：委託管理終止或到期之後，主辦組織按「結束此案件」（L-06c）。包租案件由屋主按（P-06），條件由資料函式判定。
//
// 時間：案件轉移與結束此案件帶規格的日期（回溯由 demo_seeder 帶入並記在稽核鏈，ADR-0115）。
// 點交的送出與確認、點交證明與結算紀錄的欄位用資料庫的「現在」（這些函式沒有時間參數），所以它們的時間是執行種子的當下。
// 能重複執行：每一步先看案件與點交紀錄現在的狀態，已經做過的不再做。

const at = (date: string, hour: number) => new Date(`${date}T${String(hour).padStart(2, '0')}:00:00+08:00`);
const METER = { electricity: 12_480, gas: 3_120 } as const;

type MoveOutRec = LeaseCase | SubleaseCase;
export type MoveOutTarget = 'settling' | 'closed';

/** 這件案件要走退租點交的路到哪一步。不走這條路的回 null。 */
export function moveOutTargetOf(rec: CaseRec): MoveOutTarget | null {
  if (rec.kind !== 'lease' && rec.kind !== 'sublease') return null;
  if (rec.kind === 'lease' && rec.endedBy === 'owner_ended') return null;
  return rec.state === 'settling' || rec.state === 'closed' ? rec.state : null;
}

/** 退租點交的日期：規格有就用它，沒有就是租期的最後一天。 */
export function moveOutDateOf(rec: MoveOutRec): SpecDate {
  return (rec.moveOut?.on ?? rec.termEnd) as SpecDate;
}

/** 這條路在時間序裡的位置：退租點交日的隔天上午。 */
export function moveOutAt(rec: MoveOutRec): Date {
  return at(addDays(moveOutDateOf(rec), 1), 10);
}

type HostTx = <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>;

class StepBlocked extends Error {}

function view(result: { ok: true; view: InspectionView } | { ok: false; reason: string }, what: string): InspectionView {
  if (!result.ok) throw new StepBlocked(`${what}被擋下（${result.reason}）`);
  return result.view;
}

async function readState(ctx: SeedCtx, rec: MoveOutRec, caseId: string): Promise<{ state: string; version: number; inspection: { id: string; state: string } | null; tenantPartyId: string | null }> {
  const org = orgOf(ctx, rec.host);
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) => {
    const { rows } = await tx.query<{ state: string; state_version: number }>(`SELECT state, state_version FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId]);
    const { rows: inspections } = await tx.query<{ id: string; state: string }>(
      `SELECT id, state FROM org.inspection_records WHERE case_id = $1 AND kind = 'move_out' AND org_id = current_setting('app.org_id', true)`,
      [caseId],
    );
    const { rows: tenants } = await tx.query<{ party_id: string }>(
      `SELECT party_id FROM org.case_members WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) AND relation = 'lessee' ORDER BY created_at LIMIT 1`,
      [caseId],
    );
    return { state: rows[0]?.state ?? 'missing', version: rows[0]?.state_version ?? 0, inspection: inspections[0] ?? null, tenantPartyId: tenants[0]?.party_id ?? null };
  });
}

/**
 * 案件走完退租點交的路到目標狀態。已在目標狀態（或更後面）的不動。
 * 做不到的步驟記成 blocked，附正式函式回的原因。
 */
export async function runMoveOut(ctx: SeedCtx, rec: MoveOutRec, target: MoveOutTarget): Promise<void> {
  const caseId = ctx.cases.get(rec.code as CaseCode);
  if (!caseId) return;
  const label = `退租與結案：${rec.code}（${target}）`;
  const org = orgOf(ctx, rec.host);
  const actor = org.admin.partyId;
  const host: HostTx = (fn) => withTx({ kind: 'org', orgId: org.orgId, partyId: actor }, fn);
  let changed = false;
  try {
    for (let guard = 0; guard < 8; guard += 1) {
      const now = await readState(ctx, rec, caseId);
      // 已在目標狀態，或已經結案（結案在結算中的後面）
      if (now.state === target || now.state === 'closed') break;
      if (now.state === 'active') {
        const started = await host(async (tx) => {
          await setSeedClock(tx, at(moveOutDateOf(rec), 9));
          await assertClock(tx, 'case.start_move_out', at(moveOutDateOf(rec), 9));
          return startMoveOut(tx, { caseId, actorPartyId: actor });
        });
        if (!started.ok) throw new StepBlocked(`發起退租被擋下（${started.reason}）`);
        changed = true;
      } else if (now.state === 'move_out') {
        await stepInspection(ctx, rec, caseId, now, actor, host);
        changed = true;
      } else if (now.state === 'settling') {
        const settled = await host(async (tx) =>
          recordSettlement(tx, { caseId, method: 'external', settledOn: moveOutDateOf(rec), note: '押金已在系統外結算並返還', evidence: null, actorPartyId: actor, path: 'host_org' }),
        );
        if (!settled.ok) throw new StepBlocked(`系統外結算被擋下（${settled.failure.reason}）`);
        changed = true;
      } else {
        throw new StepBlocked(`案件在「${now.state}」，不能走退租點交`);
      }
    }
  } catch (error) {
    if (error instanceof StepBlocked) {
      blocked(ctx, label, error.message);
      return;
    }
    throw error;
  }
  record(ctx, label, changed);
}

/** 案件在退租中時，推進退租點交的下一步。 */
async function stepInspection(
  ctx: SeedCtx,
  rec: MoveOutRec,
  caseId: string,
  now: Awaited<ReturnType<typeof readState>>,
  actor: string,
  host: HostTx,
): Promise<void> {
  if (!now.inspection) {
    await host(async (tx) => view(await createInspection(tx, { caseId, kind: 'move_out', actorPartyId: actor }), '建立退租點交'));
    return;
  }
  if (now.inspection.state === 'draft') {
    const recordId = now.inspection.id;
    // 先填內容：點交日、電與瓦斯度數、每一列設備的狀態。再送出
    const draft = await host(async (tx) => {
      const current = await tx.query<{ equipment_rows: { rowNo: number }[] }>(`SELECT equipment_rows FROM org.inspection_records WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [recordId]);
      const rows = (current.rows[0]?.equipment_rows ?? []).map((r) => ({ rowNo: r.rowNo, condition: '使用正常' }));
      const updated = await updateDraft(tx, { caseId, recordId, patch: { inspectedOn: moveOutDateOf(rec), meters: METER, rows, note: rec.moveOut?.note ?? '' } });
      if (!updated.ok) throw new StepBlocked(`填寫退租點交被擋下（${updated.reason}）`);
    });
    void draft;
    const submitted = await host(async (tx) => submitInspection(tx, { caseId, recordId, actorPartyId: actor }));
    if (!submitted.ok) throw new StepBlocked(`送出退租點交被擋下（${submitted.reason}）`);
    return;
  }
  if (now.inspection.state === 'pending_lessee_confirmation') {
    if (!now.tenantPartyId) throw new StepBlocked('案件沒有承租人，沒有人能確認退租點交');
    const recordId = now.inspection.id;
    // 承租人沒有帳號，用承租人端 route 同一個入口（案件成員的交易）確認
    const confirmed = await withCaseMemberTx({ kind: 'party', userId: '', partyId: now.tenantPartyId, requestId: 'seed' }, { caseId, action: 'inspection.confirm' }, (tx) => confirmInspection(tx, recordId));
    if (!confirmed.ok) throw new StepBlocked(`承租人確認退租點交被擋下（${confirmed.reason}）`);
    return;
  }
  if (now.inspection.state === 'confirmed') {
    // 轉租與租賃代管要等點交證明。證明走簽署，種子的簽署服務商沒有承租人端能簽，所以走業者記錄證明在系統外完成
    const recordId = now.inspection.id;
    const done = await host(async (tx) =>
      recordExternalCompletion(tx, { caseId, inspectionId: recordId, completedOn: moveOutDateOf(rec), note: '點交證明已在系統外完成', scan: null, actorPartyId: actor }),
    );
    if (!done.ok) throw new StepBlocked(`記錄點交證明在系統外完成被擋下（${done.failure.reason}）`);
    return;
  }
  throw new StepBlocked(`退租點交在「${now.inspection.state}」，不能往下走`);
}

/** 結束此案件的屋主：案件第一個租賃單位所在物件的持有組織。 */
function ownerOrgOf(ctx: SeedCtx, rec: LeaseCase | MasterLeaseCase) {
  const unit = rec.units[0];
  const propertyCode = unit.split('/')[0];
  const property = ctx.data.properties.find((p) => p.code === propertyCode);
  if (!property) throw new Error(`找不到 ${rec.code} 的物件 ${propertyCode}`);
  return orgOf(ctx, property.org as CaseRec['host']);
}

/**
 * 屋主按「結束此案件」，走 route 同一個入口（案件成員的交易，動作 case.release）。
 * 租賃（L-06c）：委託管理終止或到期之後，底下的代管租賃案件轉成已結案。
 * 包租（P-06）：租期已過，而且底下的轉租案件都結束了才放行，條件由資料函式判定。
 */
export async function runReleaseAsOwner(ctx: SeedCtx, rec: LeaseCase | MasterLeaseCase, when: Date): Promise<void> {
  const caseId = ctx.cases.get(rec.code as CaseCode);
  if (!caseId) return;
  const label = `結束此案件：${rec.code}`;
  const host = orgOf(ctx, rec.host);
  const owner = ownerOrgOf(ctx, rec);
  const current = await withTx({ kind: 'org', orgId: host.orgId, partyId: host.admin.partyId }, async (tx) => {
    const { rows } = await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId]);
    return rows[0]?.state ?? 'missing';
  });
  if (current === 'closed') {
    record(ctx, label, false);
    return;
  }
  const rc = { kind: 'org' as const, orgId: owner.orgId, hasPracticeEntity: false, userId: owner.admin.userId, partyId: owner.admin.partyId, role: 'admin' as const, requestId: 'seed' };
  const result = await withCaseMemberTx(rc, { caseId, action: 'case.release' }, async (tx) => {
    await setSeedClock(tx, when);
    await assertClock(tx, 'case.release', when);
    return releaseCase(tx, tx.caseId, { actorPartyId: owner.admin.partyId, by: 'lessor' }, when);
  });
  if (result.ok) record(ctx, label, true);
  else blocked(ctx, label, `結束此案件被擋下（${result.reason}）`);
}
