import { createCaseDraftFromProperty, createLettingMandateCaseDraft, createManagementCaseDraft, type DraftCreateResult } from '../../../contracts/create-draft';
import { withTx } from '../../../pg/database';
import type { OrgTx } from '../../../pg/with-tx';
import type { AccountEmail, CaseCode } from '../codes';
import type { CaseRec, LettingMandateCase, ManagementCase, MasterLeaseCase } from '../cases';
import { daysBetween, type SpecDate } from '../dates';
import { accountOf, blocked, orgOf, record, type SeedCtx } from './ctx';
import { unitHandle } from './properties';

// 案件（build-order：cases_upstream）。照合約 route 的做法建立案件與合約草稿：委託管理、委託租賃、包租案件都從已接受的申請開始。
// 這一層只到草稿。送簽與簽署事件現在能帶入時間（簽署模組 send 的 options.at 與 simulateEvent 的 options.at，ADR-0115），
// 但種子還沒有實作送簽流程：產生合約 PDF、簽署人與簽章紀錄、依序推進簽署事件，所以案件停在草稿，由 SIGNING_BLOCKED 列出。
// 能重複執行：案件由來源申請對應（一份申請最多一件案件，委託租賃與包租依租賃單位區分）。

const noon = (date: string) => new Date(`${date}T12:00:00+08:00`);

async function inOrgAs<T>(ctx: SeedCtx, hostOrg: CaseRec['host'], assignee: AccountEmail, fn: (tx: OrgTx) => Promise<T>): Promise<T> {
  const org = orgOf(ctx, hostOrg);
  return withTx({ kind: 'org', orgId: org.orgId, partyId: accountOf(ctx, assignee).partyId }, fn);
}

async function existingCase(ctx: SeedCtx, rec: CaseRec, requestId: string | null, unitId: string | null): Promise<string | null> {
  const org = orgOf(ctx, rec.host);
  return withTx({ kind: 'org', orgId: org.orgId, partyId: org.admin.partyId }, async (tx) => {
    if (requestId) {
      const { rows } = await tx.query<{ id: string }>(
        `SELECT id FROM org.cases WHERE source_request_id = $1 AND case_kind = $2 AND ($3::text IS NULL OR rental_unit_id = $3) ORDER BY created_at LIMIT 1`,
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
  return inOrgAs(ctx, rec.host, rec.assignee, async (tx) =>
    caseIdOf(rec, await createManagementCaseDraft(tx, { orgId: orgOf(ctx, rec.host).orgId, partyId: actor.partyId, hasPracticeEntity: true }, { requestId }, at)),
  );
}

async function createLetting(ctx: SeedCtx, rec: LettingMandateCase): Promise<string> {
  const requestId = ctx.requests.get(rec.fromRequest!)!;
  const actor = accountOf(ctx, rec.assignee);
  const at = noon(rec.createdOn);
  const unitId = unitHandle(ctx, rec.units[0]).unitId;
  return inOrgAs(ctx, rec.host, rec.assignee, async (tx) =>
    caseIdOf(rec, await createLettingMandateCaseDraft(tx, { orgId: orgOf(ctx, rec.host).orgId, partyId: actor.partyId, hasPracticeEntity: true }, { requestId, rentalUnitId: unitId }, at)),
  );
}

async function createMasterLease(ctx: SeedCtx, rec: MasterLeaseCase): Promise<string> {
  const requestId = ctx.requests.get(rec.fromRequest!)!;
  const actor = accountOf(ctx, rec.assignee);
  const at = noon(rec.createdOn);
  const unit = unitHandle(ctx, rec.units[0]);
  return inOrgAs(ctx, rec.host, rec.assignee, async (tx) => {
    const { rows: found } = await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE rental_unit_id = $1 AND archived_at IS NULL ORDER BY created_at LIMIT 1', [unit.unitId]);
    if (!found[0]) throw new Error(`${rec.code} 找不到業者持有的物件列`);
    return caseIdOf(
      rec,
      await createCaseDraftFromProperty(tx, { orgId: orgOf(ctx, rec.host).orgId, partyId: actor.partyId, hasPracticeEntity: true }, { propertyId: found[0].id, caseKind: 'master_lease', requestId }, at),
    );
  });
}

const EXPIRED_REQUEST =
  '來源申請接受超過 30 天，申請失效（registry.request_valid_for_unit）後業者讀不到申請帶來的物件列，案件建不出來。' +
  '資料庫的「現在」現在能撥（setSeedClock，control.clock_now()），但歷史案件還不能這樣建：同一個租賃單位後來又有新的申請與新的來源，撥回建案日時舊案件看到的物件列已不是當時那一份，要依時間順序重建申請、案件與物件列。種子還沒有實作這個順序。';

const UPSTREAM_KINDS = new Set(['management', 'letting_mandate', 'master_lease']);

/** 草稿以外的狀態：合約要送簽、簽署，做不到的原因寫成一句話。 */
const SIGNING_BLOCKED = '種子還沒有實作合約送簽與簽署的流程（要產生合約 PDF、簽署人與簽章紀錄，再依序推進簽署事件）。送簽與簽署事件現在能帶入過去的時間（簽署模組的 options.at），缺的是種子這一側的流程；案件停在草稿。';

export async function seedUpstreamCases(ctx: SeedCtx): Promise<void> {
  // 依建立日由舊到新建立：前提案件先於後面的案件
  const upstream = (ctx.data.cases as readonly CaseRec[]).filter((c) => UPSTREAM_KINDS.has(c.kind) && c.fromRequest).sort((a, b) => a.createdOn.localeCompare(b.createdOn) || a.code.localeCompare(b.code));
  for (const rec of upstream) {
    const requestId = ctx.requests.get(rec.fromRequest!);
    if (!requestId) {
      blocked(ctx, `案件：${rec.code}`, `來源申請 ${rec.fromRequest} 沒有建立。`);
      continue;
    }
    // 申請接受超過 30 天又沒有送簽的合約，資料庫判定申請失效（registry.request_valid_for_unit），案件建不出來（原因見 EXPIRED_REQUEST）
    const request = ctx.data.requests.find((r) => r.code === rec.fromRequest);
    const acceptedOn = request && 'decidedOn' in request ? request.decidedOn : undefined;
    const today = ctx.now.toISOString().slice(0, 10) as SpecDate;
    const unitId0 = rec.kind === 'management' ? null : unitHandle(ctx, rec.units[0]).unitId;
    const existing = await existingCase(ctx, rec, requestId, unitId0);
    if (!existing && acceptedOn && daysBetween(acceptedOn, today) > 29) {
      blocked(ctx, `案件：${rec.code}`, EXPIRED_REQUEST);
      continue;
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
          continue;
        }
        throw error;
      }
    }
    ctx.cases.set(rec.code as CaseCode, caseId);
    record(ctx, `案件：${rec.code}`, created);
    if (rec.state !== 'draft') blocked(ctx, `案件狀態：${rec.code} 應為 ${rec.state}`, SIGNING_BLOCKED);
  }
}
