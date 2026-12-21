import { attachContract } from '../../../case-store';
import { copyContractAsDraft, getContract, getContractCaseId } from '../../../contracts';
import { copyMandateItems } from '../../../mandate-schedule/repository';
import type { DriveInput } from './case-flow';
import { contractIdOfCase, fillAndDeliver, FlowBlocked, sendAndSign } from './contract-flow';
import { orgOf, type SeedCtx } from './ctx';
import type { SeedSigning } from './signing';
import { allowed, asOrg } from './support';

// 重送的合約（L-04，#1231）：第一份送簽後被承租人拒簽，複製成新草稿。新草稿之後的填寫與重送走 case-flow.ts，和其他合約相同。
// 每一步都是正式的函式：送簽、模擬簽署事件的拒簽（案件回到草稿）、複製（與 POST /api/contracts/[id]/copy 相同的權限與寫入）。
// 第一份一律用模擬服務商：它是已經結束的歷史，點點簽沙盒也無法替承租人拒簽。
// 拒簽後的複製不記衍生關聯（ADR-0006），前一份在合約列表、案件歷程與它自己的「被複製為新草稿」歷程看得到。

export interface RejectionPlan {
  deliveredOn: string;
  prepareAt: Date;
  sentAt: Date;
  rejectedAt: Date;
  copiedAt: Date;
  /** 拒簽的人的 email。 */
  rejectedBy: string;
  reason: string;
  /** 第一份寫錯的租金。 */
  rent: number;
}

/**
 * 把第一份合約推進到「直到 until 為止該做的事」。能重複呼叫：看案件最新那一份合約的狀態。
 * done：已經複製出新草稿，或這個案件是舊版種子建的（沒有拒簽的那一份，不補也不改）。
 */
export async function driveRejection(ctx: SeedCtx, s: SeedSigning, input: DriveInput, plan: RejectionPlan, until: Date): Promise<{ done: boolean; acted: boolean }> {
  let acted = false;
  const reached = (at: Date) => until.getTime() >= at.getTime();
  const contractId = await contractIdOfCase(s, input.caseId);
  const read = async () => (await s.inOrg((tx) => getContract(tx, contractId)))!;
  let contract = await read();
  const subject = { type: 'contract', id: contractId } as const;

  // 只處理租金寫錯的第一份（或還沒填的空白草稿）。重送的那一份、舊版種子建的單一合約，不論現在是什麼狀態（含之後被拒簽）都不動
  const count = await s.inOrg(async (tx) => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.contracts WHERE case_id = $1', [input.caseId])).rows[0].n);
  const untouched = contract.status === 'draft' && contract.signature_fields.length === 0;
  if (count > 1 || !(untouched || (contract.fields as { rent?: unknown }).rent === plan.rent)) return { done: true, acted };
  if (contract.status === 'draft') {
    if (contract.signature_fields.length === 0) {
      if (!reached(plan.prepareAt)) return { done: false, acted };
      s.setClock(plan.prepareAt);
      await fillAndDeliver(s, contractId, { ...(await input.patch(s, contractId)), rent: plan.rent }, { deliveredOn: plan.deliveredOn, sentAt: plan.sentAt, signedAt: [] }, plan.prepareAt);
      acted = true;
    }
    if (!reached(plan.sentAt)) return { done: false, acted };
    const sent = await withRegistry(s, () => sendAndSign(s, contractId, { sentAt: plan.sentAt, signedAt: [] }));
    if (sent.kind !== 'sent') throw new FlowBlocked(`第一份合約送簽被擋下（${JSON.stringify(sent)}）`);
    acted = true;
    contract = await read();
  }
  if (contract.status !== 'declined') {
    if (!reached(plan.rejectedAt)) return { done: false, acted };
    const current = await s.inOrg(async (tx) =>
      (await tx.query<{ email: string }>(`SELECT g.email FROM org.signers g JOIN org.sign_tasks t ON t.id = g.sign_task_id WHERE t.subject_id = $1 AND g.status = 'pending' ORDER BY g.position LIMIT 1`, [contractId])).rows[0]?.email,
    );
    if (current !== plan.rejectedBy) throw new FlowBlocked('第一份合約還沒輪到承租人，不能拒簽');
    s.setClock(plan.rejectedAt);
    await s.signing.simulateEvent(subject, 'declined', plan.reason, { at: plan.rejectedAt });
    acted = true;
  }
  if (!reached(plan.copiedAt)) return { done: false, acted };
  await copyDeclined(ctx, input, contractId, plan.copiedAt);
  return { done: true, acted: true };
}

async function withRegistry<T>(s: SeedSigning, fn: () => Promise<T>): Promise<T> {
  s.useRegistry();
  try {
    return await fn();
  } finally {
    s.releaseRegistry();
  }
}

/** 複製為新草稿，寫入的順序與 route 相同。 */
async function copyDeclined(ctx: SeedCtx, { rec }: DriveInput, contractId: string, at: Date): Promise<void> {
  await asOrg(ctx, rec.host, at, 'contract.copy', allowed('contract.copy', { type: 'contract', id: contractId }), async (tx) => {
    const newId = await copyContractAsDraft(tx, contractId, at);
    if (!newId) throw new FlowBlocked('拒簽的合約複製不出新草稿');
    const caseId = await getContractCaseId(tx, contractId);
    if (caseId) {
      const derivedFrom = (await getContract(tx, newId))?.derived_from ?? null;
      await attachContract(tx, caseId, newId, { now: at, actor: { partyId: orgOf(ctx, rec.host).admin.partyId }, derivedFrom });
    }
    await copyMandateItems(tx, contractId, newId);
  });
}
