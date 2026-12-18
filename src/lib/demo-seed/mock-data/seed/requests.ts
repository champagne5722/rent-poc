import { displayNameFromEmail } from '../../../auth/email';
import { currentNotice, NOTICE_CATALOG } from '../../../consent';
import { acceptMandateRequest, declineMandateRequest, listManagerCandidates } from '../../../mandate-requests/decision-repository';
import { claimMandateRequest, submitMandateRequest } from '../../../mandate-requests/owner-repository';
import { createMandateRequest, listPracticeRequests } from '../../../mandate-requests/repository';
import { withTx } from '../../../pg/database';
import type { OrgTx } from '../../../pg/with-tx';
import type { AccountEmail, OrgCode, RequestCode } from '../codes';
import type { RequestRec } from '../requests';
import { orgContextOf, record, type SeedCtx } from './ctx';
import { unitHandle } from './properties';

// 申請（build-order：requests）。正式的順序：業者建連結，屋主組織領取、送出，業者接受或不接受。
// 時間用規格的日期（中午）注入，申請的狀態與期限才會是規格要的樣子。
// 代辦申請（RQ-03、RQ-07）走代辦流程，另外處理。

const noon = (date: string) => new Date(`${date}T12:00:00+08:00`);

/** 申請對應到的業者與屋主的組合，同組合的申請依規格的日期排序，重跑時用「已有幾筆」判斷建過哪幾筆。 */
function groupKey(rq: RequestRec): string {
  return `${rq.to}|${rq.ownerOrg}|${rq.kind}`;
}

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

export async function seedRequests(ctx: SeedCtx): Promise<void> {
  // 依日期由舊到新建立：重跑時用「同業者同種類已有幾筆」對應，順序必須與時間一致
  const rqs = ctx.data.requests.filter((r) => !('proxyFor' in r && r.proxyFor)).sort((a, b) => a.submittedOn.localeCompare(b.submittedOn) || a.code.localeCompare(b.code));
  const byGroup = new Map<string, RequestRec[]>();
  for (const rq of rqs) {
    const list = byGroup.get(groupKey(rq as RequestRec)) ?? [];
    list.push(rq as RequestRec);
    byGroup.set(groupKey(rq as RequestRec), list);
  }
  const existingCache = new Map<OrgCode, Awaited<ReturnType<typeof requestIdsOf>>>();
  for (const rq of rqs as RequestRec[]) {
    const practice = rq.to;
    const owner = rq.ownerOrg!;
    const group = [...(byGroup.get(groupKey(rq)) ?? [])].sort((a, b) => a.submittedOn.localeCompare(b.submittedOn) || a.code.localeCompare(b.code));
    const order = group.findIndex((g) => g.code === rq.code);
    // 同一組合已存在的申請（依建立時間排序），第 order 筆對應這一筆
    let all = existingCache.get(practice);
    if (!all) {
      all = await requestIdsOf(ctx, practice);
      existingCache.set(practice, all);
    }
    const sameKind = all.filter((r) => r.kind === rq.kind).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    // 同一業者同一種類下，不同屋主的申請交錯：用總序（規格的日期、代號）對應
    const sameKindSpec = (rqs as RequestRec[]).filter((r) => r.to === practice && r.kind === rq.kind).sort((a, b) => a.submittedOn.localeCompare(b.submittedOn) || a.code.localeCompare(b.code));
    const specIndex = sameKindSpec.findIndex((r) => r.code === rq.code);
    const existing = sameKind[specIndex];
    void order;
    if (existing) {
      record(ctx, `申請：${rq.code}`, false);
      ctx.requests.set(rq.code, existing.id);
      continue;
    }

    const practiceCtx = orgContextOf(ctx, practice);
    const ownerCtx = orgContextOf(ctx, owner);
    const createdAt = noon(rq.submittedOn);
    // 同一天的申請建立時間錯開（依代號），重跑時依建立時間對應才不會對錯
    createdAt.setMinutes(createdAt.getMinutes() - 30);
    createdAt.setSeconds(Number(rq.code.slice(3)));
    const claimedAt = noon(rq.submittedOn);
    const submittedAt = new Date(claimedAt.getTime() + 10 * 60_000);
    // 1. 業者建立申請連結
    const created = await withTx(practiceCtx, (tx) => createMandateRequest(tx, { kind: rq.kind, draft: null, now: createdAt }));
    if (!created) throw new Error(`${rq.code} 建立申請連結失敗：業別未通過核對`);
    const code = created.link_path.split('/').pop()!;
    // 2. 屋主組織領取
    const claimed = await withTx(ownerCtx, (tx) => claimMandateRequest(tx, code, claimedAt));
    if (claimed.outcome !== 'claimed') throw new Error(`${rq.code} 領取失敗：${claimed.outcome}`);
    // 3. 屋主送出
    const unitIds = rq.properties.flatMap((p) => {
      const rec = ctx.data.properties.find((x) => x.code === p)!;
      return rec.units.map((u) => unitHandle(ctx, u.code).unitId);
    });
    const submitted = await withTx(ownerCtx, (tx) => submitMandateRequest(tx, created.id, unitIds, submittedAt, currentNotice(NOTICE_CATALOG, 'request_principal_sharing').version));
    if (submitted.outcome !== 'submitted') throw new Error(`${rq.code} 送出失敗：${submitted.outcome}`);
    // 4. 業者接受或不接受
    if (rq.status === 'accepted') {
      await withTx(practiceCtx, (tx) => acceptAs(ctx, tx, rq, created.id, noon(rq.decidedOn!)));
    } else if (rq.status === 'rejected') {
      const declined = await withTx(practiceCtx, (tx) => declineMandateRequest(tx, created.id, noon(rq.decidedOn!)));
      if (declined !== 'declined') throw new Error(`${rq.code} 不接受失敗：${declined}`);
    }
    ctx.requests.set(rq.code, created.id);
    existingCache.delete(practice);
    record(ctx, `申請：${rq.code}`, true);
  }
}

