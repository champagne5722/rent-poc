import type { CaseRec } from '../cases';
import type { CaseCode } from '../codes';
import type { InquiryRec, ListingRec } from '../listings';
import { advanceContract, contractMoments, createAtOf, planOf, type DriveInput } from './case-flow';
import { downstreamRecs, seedDownstreamCase, type Downstream } from './leases';
import { seedUpstreamCase, upstreamRecs } from './cases';
import { upstreamPatch, leasePatch } from './contract-fields';
import { blocked, record, type SeedCtx } from './ctx';
import { FlowBlocked } from './contract-flow';
import { seedInquiry, seedListing } from './listings';
import { ownerRequests, requestSettledAt, seedRequest } from './requests';
import { proxyRequests, seedProxyRequest } from './proxy-requests';
import { paperConsentAtOf, pendingPaperConsentRecs, uploadPaperConsent } from './consents';
import { seedSigning } from './signing';
import { replacedAtOf, replacementPlans, seedFirmPartners, seedHostMovables, seedReplacement } from './movables';
import { addDays, shiftDate, type SpecDate } from '../dates';
import { lifecycleOf, runLifecycle } from './lifecycle';
import { draftFillAtOf, draftFillRecs, fillDraft } from './draft-fill';
import { moveOutAt, moveOutTargetOf, runMoveOut, runReleaseAsOwner } from './move-out';
import { moveInAt, runMoveIn, startedRentRecs } from './move-in';
import { receiptAtOf, receiptItemsOf, runReceipt } from './receipts';

// 示範資料的時間序（#856）。申請、案件、合約、刊登與詢問互相牽動：後來的申請會讓同一單位較早申請的物件列封存，
// 案件的前提案件要在建案那一刻生效，刊登的資格讀當時的案件狀態，租賃送簽自動下架刊登。
// 所以不照「先全部申請、再全部案件」的順序做，而是把每件事排成「在什麼時間做」，由舊到新依序執行。
// 每件事都是正式的寫入函式，時間（資料庫的「現在」與帶入的時間）都撥到那一刻，由 demo_seeder 帶入並記在稽核鏈（ADR-0115）。

export interface Op {
  at: Date;
  /** 同一時間的先後：申請、案件、合約、刊登、詢問、其餘。 */
  rank: number;
  label: string;
  run: () => Promise<void>;
}

export const RANK = { request: 0, caseCreate: 1, contract: 2, listing: 3, inquiry: 4, after: 5 } as const;

const noon = (date: string) => new Date(`${date}T12:00:00+08:00`);

const contractKinds = (rec: CaseRec) => rec.state !== 'draft' && rec.state !== 'aborted';

function contractTarget(rec: CaseRec): 'signing' | 'completed' {
  return rec.state === 'signing' ? 'signing' : 'completed';
}

export function buildOps(ctx: SeedCtx): Op[] {
  const ops: Op[] = [];
  const blockedOnce = new Set<string>();
  const guard = (rec: CaseRec, run: () => Promise<unknown>) => async () => {
    try {
      await run();
    } catch (error) {
      if (error instanceof FlowBlocked) {
        const key = `合約簽署：${rec.code}（${rec.state}）`;
        if (!blockedOnce.has(key)) {
          blockedOnce.add(key);
          blocked(ctx, key, error.message);
        }
        return;
      }
      throw error;
    }
  };

  for (const rq of ownerRequests(ctx)) {
    ops.push({ at: requestSettledAt(rq), rank: RANK.request, label: `申請 ${rq.code}`, run: () => seedRequest(ctx, rq) });
  }

  for (const rq of proxyRequests(ctx)) {
    ops.push({ at: requestSettledAt(rq), rank: RANK.request, label: `代辦申請 ${rq.code}`, run: () => seedProxyRequest(ctx, rq) });
  }

  // 屋主接手之前的步驟：重跑時案件已經換手，就都做過了
  const beforeHandover = (rec: CaseRec, run: () => Promise<void>) => async () => {
    if (!ctx.handedOver.has(rec.code as CaseCode)) await run();
  };

  const addContract = (rec: CaseRec, patch: DriveInput['patch']) => {
    if (!contractKinds(rec)) return;
    const plan = planOf(ctx, rec);
    const target = contractTarget(rec);
    const moments = contractMoments(plan, target).sort((a, b) => a.getTime() - b.getTime());
    let acted = false;
    const lastIndex = moments.length - 1;
    const input = (): DriveInput | null => {
      const caseId = ctx.cases.get(rec.code as CaseCode);
      return caseId ? { ctx, rec, caseId, patch, target } : null;
    };
    moments.forEach((at, index) => {
      ops.push({
        at,
        rank: RANK.contract,
        label: `合約 ${rec.code}`,
        run: guard(rec, async () => {
          if (ctx.handedOver.has(rec.code as CaseCode)) return;
          const drive = input();
          if (!drive) return;
          const result = await advanceContract(seedSigning(ctx, rec.host), drive, at);
          acted ||= result === 'advanced';
          if (index === lastIndex) record(ctx, `合約簽署：${rec.code}（${rec.state}）`, acted);
        }),
      });
    });
  };

  for (const rec of upstreamRecs(ctx)) {
    ops.push({ at: noon(rec.createdOn), rank: RANK.caseCreate, label: `案件 ${rec.code}`, run: () => seedUpstreamCase(ctx, rec) });
    addContract(rec, (s, contractId) => upstreamPatch(ctx, rec, s, contractId));
    const life = lifecycleOf(ctx, rec);
    if (life) ops.push({ at: life.when, rank: RANK.after, label: `狀態 ${rec.code}`, run: () => runLifecycle(ctx, rec, life) });
  }
  for (const rec of downstreamRecs(ctx) as Downstream[]) {
    ops.push({ at: createAtOf(ctx, rec), rank: RANK.caseCreate, label: `案件 ${rec.code}`, run: () => seedDownstreamCase(ctx, rec) });
    addContract(rec, (s, contractId) => leasePatch(ctx, rec, s, contractId));
    const life = lifecycleOf(ctx, rec);
    if (life) ops.push({ at: life.when, rank: RANK.after, label: `狀態 ${rec.code}`, run: () => runLifecycle(ctx, rec, life) });
  }
  // 結束：退租點交到結算與結案（租賃、轉租），結束此案件（包租 P-06）。P-06 排在轉租結案之後：底下的轉租都結束了才放行
  for (const rec of ctx.data.cases as readonly CaseRec[]) {
    const target = moveOutTargetOf(rec);
    if (target && (rec.kind === 'lease' || rec.kind === 'sublease')) {
      ops.push({ at: moveOutAt(rec), rank: RANK.after, label: `退租 ${rec.code}`, run: () => runMoveOut(ctx, rec, target) });
    }
    if (rec.kind === 'master_lease' && rec.state === 'closed') {
      const releaseAt = new Date(`${addDays(rec.termEnd as SpecDate, 1)}T12:00:00+08:00`);
      ops.push({ at: releaseAt, rank: RANK.after, label: `結束 ${rec.code}`, run: () => runReleaseAsOwner(ctx, rec, releaseAt) });
    }
  }
  // 入住點交與入帳（#1205）：租賃與轉租案件生效之後，租期開始時的入住點交，押金與到期的租金。
  // 每件事排在自己的時間，案件那時還在生效中（退租與結案排在它們之後）
  for (const rec of startedRentRecs(ctx.data.cases as readonly CaseRec[])) {
    ops.push({ at: moveInAt(ctx, rec), rank: RANK.after, label: `入住點交 ${rec.code}`, run: beforeHandover(rec, () => runMoveIn(ctx, rec)) });
    for (const item of receiptItemsOf(ctx, rec)) ops.push({ at: receiptAtOf(ctx, item), rank: RANK.after, label: item.label, run: beforeHandover(rec, () => runReceipt(ctx, item)) });
  }
  for (const rec of draftFillRecs(ctx)) {
    ops.push({ at: draftFillAtOf(ctx, rec), rank: RANK.after, label: `草稿 ${rec.code}`, run: guard(rec, () => fillDraft(ctx, rec)) });
  }
  for (const rec of pendingPaperConsentRecs(ctx)) {
    ops.push({ at: paperConsentAtOf(ctx, rec), rank: RANK.after, label: `紙本同意書 ${rec.code}`, run: () => uploadPaperConsent(ctx, rec) });
  }
  for (const rec of ctx.data.listings as readonly ListingRec[]) {
    ops.push({ at: noon(rec.publishedOn), rank: RANK.listing, label: `刊登 ${rec.code}`, run: () => seedListing(ctx, rec) });
  }
  for (const rec of ctx.data.inquiries as readonly InquiryRec[]) {
    ops.push({ at: new Date(`${rec.receivedOn}T12:00:00+08:00`), rank: RANK.inquiry, label: `詢問 ${rec.code}`, run: () => seedInquiry(ctx, rec) });
  }
  // 管理方的動產放進受託的租賃單位：位置的閘要求申請有效、委託案件進行中，所以排在委託管理與委託租賃生效之後的那一刻
  ops.push({
    at: noon(shiftDate('2026-01-05' as SpecDate, ctx.offsetDays)),
    rank: RANK.after,
    label: '管理方的動產',
    run: async () => {
      const at = noon(shiftDate('2026-01-05' as SpecDate, ctx.offsetDays));
      await seedHostMovables(ctx, new Date(at.getTime() + 3_600_000));
      ctx.clockAt = null;
      await seedFirmPartners(ctx);
    },
  });
  // 動產的汰換排在退租點交之後、下一件租約建立之前
  for (const plan of replacementPlans(ctx)) {
    ops.push({ at: replacedAtOf(plan), rank: RANK.after, label: `汰換 ${plan.source.code}`, run: () => seedReplacement(ctx, plan) });
  }
  return ops;
}

export async function runOps(ops: readonly Op[]): Promise<void> {
  const sorted = [...ops].sort((a, b) => a.at.getTime() - b.at.getTime() || a.rank - b.rank);
  for (const op of sorted) await op.run();
}
