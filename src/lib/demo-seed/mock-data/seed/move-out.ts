import { authorize, bindAccessContext, Forbidden } from '../../../authorize';
import { releaseCase, withCaseMemberTx } from '../../../case-store';
import { recordSettlement } from '../../../case-settlement/record';
import { addDays, daysBetween, shiftDate, type SpecDate } from '../dates';
import { createInspection, confirmInspection, startMoveOut, submitInspection, updateDraft } from '../../../inspection-records';
import { recordExternalCompletion } from '../../../inspection-external-completion/record';
import { checkRecordAccess } from '../../../inspection-external-completion/route-support';
import { assertClock } from '../../../pg/clock';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import type { OrgTx } from '../../../pg/with-tx';
import type { ActionId } from '../../../access';
import type { LeaseCase, MasterLeaseCase, SubleaseCase } from '../cases';
import type { CaseRec } from '../cases';
import type { CaseCode, OrgCode } from '../codes';
import { blocked, orgOf, record, type SeedCtx } from './ctx';

// 案件走到結束：退租、點交、結算與結案（#1022）。每一步都是正式的寫入函式，和後台、承租人端、屋主端的 route 呼叫同一組。
//
// 兩條路：
// - 退租點交：發起退租、建立並填寫退租點交、送出、承租人確認、業者記錄點交證明在系統外完成（租賃代管與轉租要等證明）、
//   案件進結算中；已結案的再記一筆系統外結算。租賃：L-06a、L-06d；轉租：S-06a、S-06b。
// - 結束此案件：委託管理終止或到期之後，屋主按「結束此案件」（L-06c）。包租案件也由屋主按（P-06），沒有退租點交。
//
// 權限：業者端的每一步先過與 route 相同的權限檢查（authorize，外部完成用 checkRecordAccess），時鐘撥到那一步的時間，
// 所以委託已經到期、業者被凍結之後的寫入會被擋下，記成 blocked，不會靜默寫入。
// 時間：每個正式函式都收可選的 now，種子傳規格的回溯日期（ADR-0115）。能重複執行：每一步先看案件與點交紀錄現在的狀態。

export const at = (date: string, hour: number, minute = 0) => new Date(`${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+08:00`);

/** 度數的起算日（規格日期，跟著執行日平移）。早於每一件案件的租期。 */
const METER_ORIGIN: SpecDate = '2023-01-01';

/** 某一天的電表與瓦斯度數。隨日期增加，所以同一個租賃單位入住小於退租，下一件的入住也不會小於上一件的退租。 */
export function meterOn(ctx: SeedCtx, date: SpecDate): { electricity: number; gas: number } {
  const days = daysBetween(shiftDate(METER_ORIGIN, ctx.offsetDays), date);
  return { electricity: 1_000 + days * 8, gas: 300 + days * 2 };
}

export type MoveOutRec = LeaseCase | SubleaseCase;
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

/** 這條路每一步發生的時間。發起退租在退租日前 30 天（與 lifecycle.ts 的 L-06e 規則一致），其餘在退租日當天。 */
export function moveOutTimes(rec: MoveOutRec) {
  const day = moveOutDateOf(rec);
  return {
    start: at(addDays(day, -30), 10),
    create: at(day, 8),
    submit: at(day, 9),
    confirm: at(day, 10),
    external: at(day, 11),
    settle: at(day, 15),
  };
}

/** 這條路在時間序裡的位置：退租日的傍晚。排在隔天凌晨的委託到期之前，也排在結束此案件（隔天中午）之前。 */
export function moveOutAt(rec: MoveOutRec): Date {
  return at(moveOutDateOf(rec), 20);
}

export class StepBlocked extends Error {}

/**
 * 業者端每一步用的交易：撥時鐘、記稽核、綁請求脈絡，再呼叫 route 用的權限檢查。
 * kind 是稽核鏈記的寫入種類（ADR-0115 決議 3），呼叫端寫全名，例如 move_out.create、move_in.create、receipt.confirm。
 */
export async function asHost<T>(ctx: SeedCtx, rec: MoveOutRec, when: Date, kind: string, check: (tx: OrgTx, rc: HostRc) => Promise<unknown>, fn: (tx: OrgTx) => Promise<T>): Promise<T> {
  return asOrg(ctx, rec.host, when, kind, check, fn);
}

/** 同 asHost，組織直接給代碼：仲介成交的租約有兩個組織要寫（經紀業者與主辦組織）。 */
export async function asOrg<T>(ctx: SeedCtx, orgCode: OrgCode, when: Date, kind: string, check: (tx: OrgTx, rc: HostRc) => Promise<unknown>, fn: (tx: OrgTx) => Promise<T>): Promise<T> {
  const org = orgOf(ctx, orgCode);
  const rc: HostRc = { kind: 'org', orgId: org.orgId, hasPracticeEntity: true, userId: org.admin.userId, partyId: org.admin.partyId, role: 'admin', requestId: 'seed' };
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) => {
    await setSeedClock(tx, when);
    await assertClock(tx, kind, when);
    bindAccessContext(tx, rc);
    await check(tx, rc);
    return fn(tx);
  });
}

export type HostRc = Extract<Parameters<typeof bindAccessContext>[1], { kind: 'org' }>;

/** route 的 inHostOrgTx 同一段：權限通過，而且是主辦組織的路徑。被拒絕時丟 StepBlocked。 */
export const hostAuthorize = (action: ActionId, caseId: string) => async (tx: OrgTx): Promise<{ onBehalf: boolean }> => {
  try {
    const grant = await authorize(tx, action, { type: 'case', id: caseId });
    if (grant.via !== 'host_org') throw new StepBlocked(`${action} 不是主辦組織的路徑（${grant.via}）`);
    return { onBehalf: grant.onBehalf };
  } catch (error) {
    if (error instanceof Forbidden) throw new StepBlocked(`${action} 被權限檢查擋下（${error.reason}）`);
    throw error;
  }
};

export function failed(what: string, reason: string): never {
  throw new StepBlocked(`${what}被擋下（${reason}）`);
}

interface MoveOutState {
  state: string;
  inspection: { id: string; state: string } | null;
  tenantPartyId: string | null;
  tenantUserId: string | null;
}

async function readState(ctx: SeedCtx, rec: MoveOutRec, caseId: string): Promise<MoveOutState> {
  const org = orgOf(ctx, rec.host);
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) => {
    const { rows } = await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId]);
    const { rows: inspections } = await tx.query<{ id: string; state: string }>(
      `SELECT id, state FROM org.inspection_records WHERE case_id = $1 AND kind = 'move_out' AND state <> 'withdrawn' AND org_id = current_setting('app.org_id', true)`,
      [caseId],
    );
    const { rows: tenants } = await tx.query<{ party_id: string }>(
      `SELECT party_id FROM org.case_members WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) AND relation = 'lessee' ORDER BY created_at LIMIT 1`,
      [caseId],
    );
    return { state: rows[0]?.state ?? 'missing', inspection: inspections[0] ?? null, tenantPartyId: tenants[0]?.party_id ?? null, tenantUserId: null };
  });
}

/** 承租人的使用者編號：登入過就有。種子的承租人沒有帳號，沒有時用 party 編號（權限檢查只看 party）。 */
export async function userIdOfParty(partyId: string): Promise<string> {
  const rows = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.users WHERE party_id = $1', [partyId])).rows);
  return rows[0]?.id ?? partyId;
}

const MAX_STEPS = 8;

/**
 * 案件走完退租點交的路到目標狀態。已在目標狀態（或更後面）的不動。
 * 做不到的步驟記成 blocked，附權限檢查或正式函式回的原因。迴圈跑滿還沒到目標也記成 blocked。
 */
export async function runMoveOut(ctx: SeedCtx, rec: MoveOutRec, target: MoveOutTarget): Promise<void> {
  const caseId = ctx.cases.get(rec.code as CaseCode);
  if (!caseId) return;
  const label = `退租與結案：${rec.code}（${target}）`;
  const org = orgOf(ctx, rec.host);
  const actor = org.admin.partyId;
  const times = moveOutTimes(rec);
  let changed = false;
  try {
    let reached = false;
    for (let step = 0; step < MAX_STEPS; step += 1) {
      const now = await readState(ctx, rec, caseId);
      // 已在目標狀態，或已經結案（結案在結算中的後面）
      if (now.state === target || now.state === 'closed') {
        reached = true;
        break;
      }
      if (now.state === 'active') {
        const started = await asHost(ctx, rec, times.start, 'move_out.start', hostAuthorize('move_out.start', caseId), (tx) => startMoveOut(tx, { caseId, actorPartyId: actor, now: times.start }));
        if (!started.ok) failed('發起退租', started.reason);
      } else if (now.state === 'move_out') {
        await stepInspection(ctx, rec, caseId, now, actor, times);
      } else if (now.state === 'settling') {
        const settled = await asHost(ctx, rec, times.settle, 'move_out.settle', hostAuthorize('case.close', caseId), (tx) =>
          recordSettlement(tx, { caseId, method: 'external', settledOn: moveOutDateOf(rec), note: '押金已在系統外結算並返還', unsettledReason: '押金已在系統外結算並返還，平台的押金台帳沒有沖帳', evidence: null, actorPartyId: actor, path: 'host_org', now: times.settle }),
        );
        if (!settled.ok) failed('系統外結算', settled.failure.reason);
      } else {
        throw new StepBlocked(`案件在「${now.state}」，不能走退租點交`);
      }
      changed = true;
    }
    if (!reached) throw new StepBlocked(`做了 ${MAX_STEPS} 步仍沒有到 ${target}`);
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
async function stepInspection(ctx: SeedCtx, rec: MoveOutRec, caseId: string, now: MoveOutState, actor: string, times: ReturnType<typeof moveOutTimes>): Promise<void> {
  const authorizeRecord = hostAuthorize('inspection.record', caseId);
  if (!now.inspection) {
    const created = await asHost(ctx, rec, times.create, 'move_out.create', authorizeRecord, (tx) => createInspection(tx, { caseId, kind: 'move_out', actorPartyId: actor, now: times.create }));
    if (!created.ok) failed('建立退租點交', created.reason);
    return;
  }
  const recordId = now.inspection.id;
  if (now.inspection.state === 'draft') {
    // 先填內容：點交日、電與瓦斯度數、每一列設備的狀態。再送出
    await asHost(ctx, rec, times.create, 'move_out.update', authorizeRecord, async (tx) => {
      const current = await tx.query<{ equipment_rows: { rowNo: number }[] }>(`SELECT equipment_rows FROM org.inspection_records WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [recordId]);
      const rows = (current.rows[0]?.equipment_rows ?? []).map((r) => ({ rowNo: r.rowNo, condition: '使用正常' }));
      const updated = await updateDraft(tx, { caseId, recordId, patch: { inspectedOn: moveOutDateOf(rec), meters: meterOn(ctx, moveOutDateOf(rec)), rows, note: rec.moveOut?.note ?? '' } });
      if (!updated.ok) failed('填寫退租點交', updated.reason);
    });
    const submitted = await asHost(ctx, rec, times.submit, 'move_out.submit', authorizeRecord, (tx) => submitInspection(tx, { caseId, recordId, actorPartyId: actor, now: times.submit }));
    if (!submitted.ok) failed('送出退租點交', submitted.reason);
    return;
  }
  if (now.inspection.state === 'pending_lessee_confirmation') {
    if (!now.tenantPartyId) throw new StepBlocked('案件沒有承租人，沒有人能確認退租點交');
    const userId = await userIdOfParty(now.tenantPartyId);
    // 承租人端 route 同一個入口（案件成員的交易，動作 inspection.confirm）
    const confirmed = await withCaseMemberTx({ kind: 'party', userId, partyId: now.tenantPartyId, requestId: 'seed' }, { caseId, action: 'inspection.confirm' }, async (tx) => {
      await setSeedClock(tx, times.confirm);
      await assertClock(tx, 'move_out.confirm', times.confirm);
      return confirmInspection(tx, recordId, times.confirm);
    });
    if (!confirmed.ok) failed('承租人確認退租點交', confirmed.reason);
    return;
  }
  if (now.inspection.state === 'confirmed') {
    // 轉租與租賃代管要等點交證明。證明走簽署，種子的簽署服務商沒有承租人端能簽，所以走業者記錄證明在系統外完成（與 route 同一個權限與事實檢查）
    const done = await asHost(
      ctx,
      rec,
      times.external,
      'move_out.external',
      async (tx) => {
        const access = await checkRecordAccess(tx, caseId, recordId, { completedOn: moveOutDateOf(rec) });
        if (access.kind === 'denied') throw new StepBlocked('記錄點交證明在系統外完成被權限檢查擋下');
        if (access.kind === 'blocked') throw new StepBlocked(`記錄點交證明在系統外完成被擋下（${access.failure.reason}）`);
      },
      (tx) => recordExternalCompletion(tx, { caseId, inspectionId: recordId, completedOn: moveOutDateOf(rec), note: '點交證明已在系統外完成', scan: null, actorPartyId: actor, now: times.external }),
    );
    if (!done.ok) failed('記錄點交證明在系統外完成', done.failure.reason);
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
