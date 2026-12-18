import { displayNameFromEmail } from '../../../auth/email';
import { currentNotice, NOTICE_CATALOG } from '../../../consent';
import { acceptMandateRequest, declineMandateRequest, listManagerCandidates } from '../../../mandate-requests/decision-repository';
import { claimMandateRequest, submitMandateRequest } from '../../../mandate-requests/owner-repository';
import { createMandateRequest, listPracticeRequests } from '../../../mandate-requests/repository';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import type { OrgTx } from '../../../pg/with-tx';
import type { AccountEmail, OrgCode, RequestCode } from '../codes';
import type { RequestRec } from '../requests';
import { blocked, orgContextOf, record, type SeedCtx } from './ctx';
import { unitHandle } from './properties';

// 申請（build-order：requests）。正式的順序：業者建連結，屋主組織領取、送出，業者接受或不接受。
// 時間用規格的日期（中午）注入，申請的狀態與期限才會是規格要的樣子。
// 代辦申請（RQ-03、RQ-07）走代辦流程，另外處理。

const noon = (date: string) => new Date(`${date}T12:00:00+08:00`);

/** 申請對應到的業者與屋主的組合，同組合的申請依規格的日期排序，重跑時用「已有幾筆」判斷建過哪幾筆。 */

async function requestIdsOf(ctx: SeedCtx, practice: OrgCode): Promise<Array<{ id: string; createdAt: string; kind: string; status: string; ownerCount: number }>> {
  return withTx(orgContextOf(ctx, practice), async (tx) => {
    const list = await listPracticeRequests(tx, ctx.now);
    return list.map((r) => ({ id: r.id, createdAt: r.created_at, kind: r.kind, status: r.status, ownerCount: r.unit_count ?? 0 }));
  });
}

function practiceActorEmail(rq: RequestRec, assignee: AccountEmail | undefined): AccountEmail {
  if (assignee) return assignee;
  throw new Error(`${rq.code} 沒有指定承辦人`);
}

/** 接受申請的承辦人：規格 3.2 的案件承辦人。同一份申請之下的案件承辦人相同；沒有案件的申請取業者的第一位專任人員。 */
export function assigneeOfRequest(ctx: SeedCtx, code: RequestCode): AccountEmail {
  const caseRec = ctx.data.cases.find((c) => 'fromRequest' in c && c.fromRequest === code);
  if (caseRec) return caseRec.assignee as AccountEmail;
  const rq = ctx.data.requests.find((r) => r.code === code)!;
  const email = ctx.data.accounts.find((a) => 'practitioner' in a && a.practitioner && a.memberships.some((m) => m.org === rq.to));
  return practiceActorEmail(rq, email?.email);
}

async function acceptAs(ctx: SeedCtx, tx: OrgTx, rq: RequestRec, requestId: string, at: Date): Promise<void> {
  const assignee = assigneeOfRequest(ctx, rq.code);
  const wanted = displayNameFromEmail(assignee);
  const candidates = await listManagerCandidates(tx, at, rq.kind);
  const candidate = candidates.find((c) => c.display_name === wanted) ?? candidates[0];
  if (!candidate) throw new Error(`${rq.code} 沒有能接受申請的人員`);
  const outcome = await acceptMandateRequest(tx, requestId, candidate.employment_id, at);
  if (outcome !== 'accepted') throw new Error(`${rq.code} 接受失敗：${outcome}`);
}

/** 申請的建立時間：同一天的申請依代號錯開，重跑時用它對應已建立的申請。 */
function createdAtOf(rq: RequestRec): Date {
  const createdAt = noon(rq.submittedOn);
  createdAt.setMinutes(createdAt.getMinutes() - 30);
  createdAt.setSeconds(Number(rq.code.slice(3)));
  return createdAt;
}

/** 這筆申請完成的時間（接受或不接受的時間；還沒決定的是送出時間）。時間序的建立步驟用它排序。 */
export function requestSettledAt(rq: RequestRec): Date {
  return noon(rq.decidedOn ?? rq.submittedOn);
}

/** 一筆申請：業者建連結、屋主領取與送出、業者接受或不接受。已存在就跳過。 */
export async function seedRequest(ctx: SeedCtx, rq: RequestRec): Promise<void> {
  const practice = rq.to;
  const owner = rq.ownerOrg!;
  const createdAt = createdAtOf(rq);
  const all = await requestIdsOf(ctx, practice);
  const existing = all.find((r) => new Date(r.createdAt).getTime() === createdAt.getTime());
  if (existing) {
    record(ctx, `申請：${rq.code}`, false);
    ctx.requests.set(rq.code, existing.id);
    return;
  }
  const practiceCtx = orgContextOf(ctx, practice);
  const ownerCtx = orgContextOf(ctx, owner);
  const claimedAt = noon(rq.submittedOn);
  const submittedAt = new Date(claimedAt.getTime() + 10 * 60_000);
  // 1. 業者建立申請連結
  // 申請的有效期（接受後 30 天、連結 7 天）在讀取當下判定：每一步把時鐘撥到那一步的時間（ADR-0115 第 4 點）
  const created = await withTx(practiceCtx, async (tx) => {
    await setSeedClock(tx, createdAt);
    return createMandateRequest(tx, { kind: rq.kind, draft: null, now: createdAt });
  });
  if (!created) throw new Error(`${rq.code} 建立申請連結失敗：業別未通過核對`);
  const code = created.link_path.split('/').pop()!;
  // 2. 屋主組織領取
  const claimed = await withTx(ownerCtx, async (tx) => {
    await setSeedClock(tx, claimedAt);
    return claimMandateRequest(tx, code, claimedAt);
  });
  if (claimed.outcome !== 'claimed') throw new Error(`${rq.code} 領取失敗：${claimed.outcome}`);
  // 3. 屋主送出
  // 委託租賃與包租的案件一件只涵蓋一個租賃單位，申請的單位若多於案件涵蓋的，申請永遠留在「已接受」，同一批單位的續約與新申請被當成佔用。
  // 所以送出時只帶有案件的單位（沒有案件的申請帶全部）。委託管理一件案件涵蓋申請的全部單位，不受影響。
  const caseUnits = rq.kind === 'management' ? [] : ctx.data.cases.filter((c) => 'fromRequest' in c && c.fromRequest === rq.code).map((c) => c.units[0]);
  const unitIds = rq.properties.flatMap((p) => {
    const rec = ctx.data.properties.find((x) => x.code === p)!;
    return rec.units.filter((u) => caseUnits.length === 0 || (caseUnits as readonly string[]).includes(u.code)).map((u) => unitHandle(ctx, u.code).unitId);
  });
  const submitted = await withTx(ownerCtx, async (tx) => {
    await setSeedClock(tx, submittedAt);
    return submitMandateRequest(tx, created.id, unitIds, submittedAt, currentNotice(NOTICE_CATALOG, 'request_principal_sharing').version);
  });
  if (submitted.outcome === 'units_occupied') {
    // 規格的一件包租案件涵蓋同一物件的 5 個房間，資料模型的包租案件只有一個租賃單位，申請因此一直是「已接受」，續約的申請被當成佔用
    blocked(ctx, `申請：${rq.code}`, '同一批租賃單位還有未完成的申請：包租案件一件只涵蓋一個租賃單位，規格的 5 房間包租案件做不出讓申請轉成已完成的涵蓋，續約申請被擋。');
    return;
  }
  if (submitted.outcome !== 'submitted') throw new Error(`${rq.code} 送出失敗：${submitted.outcome}`);
  // 4. 業者接受或不接受
  if (rq.status === 'accepted') {
    await withTx(practiceCtx, async (tx) => {
      await setSeedClock(tx, noon(rq.decidedOn!));
      await acceptAs(ctx, tx, rq, created.id, noon(rq.decidedOn!));
    });
  } else if (rq.status === 'rejected') {
    const declined = await withTx(practiceCtx, async (tx) => {
      await setSeedClock(tx, noon(rq.decidedOn!));
      return declineMandateRequest(tx, created.id, noon(rq.decidedOn!));
    });
    if (declined !== 'declined') throw new Error(`${rq.code} 不接受失敗：${declined}`);
  }
  ctx.requests.set(rq.code, created.id);
  record(ctx, `申請：${rq.code}`, true);
}

/** 屋主組織送出的申請（代辦申請另外處理）。 */
export function ownerRequests(ctx: SeedCtx): RequestRec[] {
  return (ctx.data.requests.filter((r) => !('proxyFor' in r && r.proxyFor)) as RequestRec[]).sort((a, b) => a.submittedOn.localeCompare(b.submittedOn) || a.code.localeCompare(b.code));
}
