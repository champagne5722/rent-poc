import { createCaseDraftFromProperty, createLettingMandateCaseDraft, createManagementCaseDraft, type DraftCreateResult } from '../../../contracts/create-draft';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import type { OrgTx } from '../../../pg/with-tx';
import type { AccountEmail, CaseCode } from '../codes';
import type { CaseRec, LettingMandateCase, ManagementCase, MasterLeaseCase } from '../cases';
import { accountOf, adminContextOf, blocked, memberContextOf, orgOf, record, type SeedCtx } from './ctx';
import { unitHandle } from './properties';

// 案件（build-order：cases_upstream）。照合約 route 的做法建立案件與合約草稿：委託管理、委託租賃、包租案件都從已接受的申請開始。
// 這一層只到草稿：合約送簽與簽署事件的流程在 route 內，用的是 new Date()，示範資料不能注入時間，所以案件停在草稿。
// 能重複執行：案件由來源申請對應（一份申請最多一件案件，委託租賃與包租依租賃單位區分）。

const noon = (date: string) => new Date(`${date}T12:00:00+08:00`);

async function inOrgAs<T>(ctx: SeedCtx, hostOrg: CaseRec['host'], assignee: AccountEmail, fn: (tx: OrgTx) => Promise<T>): Promise<T> {
  const org = orgOf(ctx, hostOrg);
  // 承辦人不一定是管理員：角色讀資料庫現在的值
  return withTx(await memberContextOf(org.orgId, accountOf(ctx, assignee).partyId), fn);
}

async function existingCase(ctx: SeedCtx, rec: CaseRec, requestId: string | null, unitId: string | null): Promise<string | null> {
  const org = orgOf(ctx, rec.host);
  return withTx(adminContextOf(org), async (tx) => {
    if (requestId) {
      const { rows } = await tx.query<{ id: string }>(
        `SELECT id FROM org.cases WHERE org_id = current_setting('app.org_id', true) AND source_request_id = $1 AND case_kind = $2 AND ($3::text IS NULL OR rental_unit_id = $3) ORDER BY created_at LIMIT 1`,
        [requestId, rec.kind, unitId],
      );
      return rows[0]?.id ?? null;
    }
    return null;
  });
}

/** 建案核心拒絕時（申請不能用、物件未核對等）。迴圈記成「做不到」，不中斷整批。 */
class DraftRefused extends Error {}

function caseIdOf(rec: CaseRec, result: DraftCreateResult): string {
  if (result.kind === 'created') return result.caseId;
  if (result.kind === 'property_not_found') throw new Error(`${rec.code} 找不到業者持有的物件列`);
  throw new DraftRefused(`${result.message}${result.code ? `（${result.code}）` : ''}`);
}

// 三種案件都呼叫 lib/contracts/create-draft.ts 的核心（與 route 同一組函式），時間傳回溯的建立日：
// 案件、案件歷程、案件連結與合約的回溯時間因此都有 demo_seed.write（ADR-0115）。種子不複製建案邏輯。
async function createManagement(ctx: SeedCtx, rec: ManagementCase): Promise<string> {
  const requestId = ctx.requests.get(rec.fromRequest!)!;
  const actor = accountOf(ctx, rec.assignee);
  const at = noon(rec.createdOn);
  return inOrgAs(ctx, rec.host, rec.assignee, async (tx) => {
    // 申請接受後 30 天沒送簽就失效，這條規則在讀取當下判定：把時鐘撥到建案日（ADR-0115 第 4 點）
    await setSeedClock(tx, at);
    return caseIdOf(rec, await createManagementCaseDraft(tx, { orgId: orgOf(ctx, rec.host).orgId, partyId: actor.partyId, hasPracticeEntity: true }, { requestId }, at));
  });
}

async function createLetting(ctx: SeedCtx, rec: LettingMandateCase): Promise<string> {
  const requestId = ctx.requests.get(rec.fromRequest!)!;
  const actor = accountOf(ctx, rec.assignee);
  const at = noon(rec.createdOn);
  const unitId = unitHandle(ctx, rec.units[0]).unitId;
  return inOrgAs(ctx, rec.host, rec.assignee, async (tx) => {
    await setSeedClock(tx, at);
    return caseIdOf(rec, await createLettingMandateCaseDraft(tx, { orgId: orgOf(ctx, rec.host).orgId, partyId: actor.partyId, hasPracticeEntity: true }, { requestId, rentalUnitId: unitId }, at));
  });
}

async function createMasterLease(ctx: SeedCtx, rec: MasterLeaseCase): Promise<string> {
  const requestId = ctx.requests.get(rec.fromRequest!)!;
  const actor = accountOf(ctx, rec.assignee);
  const at = noon(rec.createdOn);
  const unit = unitHandle(ctx, rec.units[0]);
  return inOrgAs(ctx, rec.host, rec.assignee, async (tx) => {
    await setSeedClock(tx, at);
    const { rows: found } = await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE rental_unit_id = $1 AND archived_at IS NULL ORDER BY created_at LIMIT 1', [unit.unitId]);
    if (!found[0]) throw new Error(`${rec.code} 找不到業者持有的物件列`);
    return caseIdOf(
      rec,
      await createCaseDraftFromProperty(tx, { orgId: orgOf(ctx, rec.host).orgId, partyId: actor.partyId, hasPracticeEntity: true }, { propertyId: found[0].id, caseKind: 'master_lease', requestId }, at),
    );
  });
}

export const UPSTREAM_KINDS = new Set(['management', 'letting_mandate', 'master_lease']);

/** 從申請建立的案件（委託管理、委託租賃、包租），依建立日由舊到新。 */
export function upstreamRecs(ctx: SeedCtx): CaseRec[] {
  return (ctx.data.cases as readonly CaseRec[]).filter((c) => UPSTREAM_KINDS.has(c.kind) && c.fromRequest).sort((a, b) => a.createdOn.localeCompare(b.createdOn) || a.code.localeCompare(b.code));
}

/** 一件上游案件的草稿。已存在就沿用。 */
export async function seedUpstreamCase(ctx: SeedCtx, rec: CaseRec): Promise<void> {
  const requestId = ctx.requests.get(rec.fromRequest!);
  if (!requestId) {
    blocked(ctx, `案件：${rec.code}`, `來源申請 ${rec.fromRequest} 沒有建立。`);
    return;
  }
  const unitId = rec.kind === 'management' ? null : unitHandle(ctx, rec.units[0]).unitId;
  let caseId = await existingCase(ctx, rec, requestId, unitId);
  const created = caseId === null;
  if (!caseId) {
    try {
      caseId = rec.kind === 'management' ? await createManagement(ctx, rec) : rec.kind === 'letting_mandate' ? await createLetting(ctx, rec) : await createMasterLease(ctx, rec as MasterLeaseCase);
    } catch (error) {
      if (error instanceof DraftRefused) {
        blocked(ctx, `案件：${rec.code}`, `建立被擋下：${error.message}。`);
        return;
      }
      throw error;
    }
  }
  ctx.cases.set(rec.code as CaseCode, caseId);
  record(ctx, `案件：${rec.code}`, created);
}
