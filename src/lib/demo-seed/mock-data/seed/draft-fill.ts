import { getContract, saveDraft, setReviewDelivery } from '../../../contracts';
import type { CaseRec, SubleaseCase } from '../cases';
import type { CaseCode } from '../codes';
import { assignPractitioners, createAtOf } from './case-flow';
import { leasePatch, upstreamPatch } from './contract-fields';
import { contractIdOfCase, fillAndDeliver } from './contract-flow';
import { record, type SeedCtx } from './ctx';
import { seedSigning } from './signing';

// 還在草稿的案件，合約內容照規格的步驟填：有次承租人的轉租草稿（S-02、S-03），與規格寫了交付日的草稿（M-03、S-03）。
// 轉租的步驟 2（確認當事人）：只填次承租人與租金，身分資料待補。有交付日的：填完內容、簽名框與執業人員，
// 記交付日，畫面上是審閱期與可簽日。和網站一樣用 saveDraft 與 setReviewDelivery 寫，時間帶回溯的值（ADR-0115）。

const noon = (date: string) => new Date(`${date}T12:00:00+08:00`);

/** 要填草稿的案件：有次承租人的轉租草稿，與規格寫了交付日的草稿。 */
export function draftFillRecs(ctx: SeedCtx): CaseRec[] {
  return (ctx.data.cases as readonly CaseRec[]).filter((c) => c.state === 'draft' && ((c.kind === 'sublease' && c.sublessee !== null) || c.delivery?.deliveredOn));
}

/** 填草稿的時間：交付日中午；沒有交付日的是建案後一小時。 */
export function draftFillAtOf(ctx: SeedCtx, rec: CaseRec): Date {
  const deliveredOn = rec.delivery?.deliveredOn;
  return deliveredOn ? noon(deliveredOn) : new Date(createAtOf(ctx, rec).getTime() + 3_600_000);
}

/** 一件草稿的內容。已填過（合約有次承租人）就不再動。 */
export async function fillDraft(ctx: SeedCtx, rec: CaseRec): Promise<void> {
  const caseId = ctx.cases.get(rec.code as CaseCode);
  if (!caseId) return;
  const s = seedSigning(ctx, rec.host);
  const contractId = await contractIdOfCase(s, caseId);
  const contract = await s.inOrg((tx) => getContract(tx, contractId));
  if (!contract || contract.status !== 'draft') return;
  // 已填過：轉租看次承租人，其他看交付日（填完才記交付日）
  if (rec.kind === 'sublease' ? (contract.fields as { tenantName?: string }).tenantName : contract.review_delivered_on) {
    record(ctx, `合約草稿：${rec.code}`, false);
    return;
  }
  const at = draftFillAtOf(ctx, rec);
  s.setClock(at);
  const patch = rec.kind === 'sublease' ? await leasePatch(ctx, rec as SubleaseCase, s, contractId) : await upstreamPatch(ctx, rec, s, contractId);
  if (rec.kind !== 'sublease' || rec.step >= 3) {
    s.useRegistry();
    try {
      await fillAndDeliver(s, contractId, patch, { sentAt: at, signedAt: [] }, at);
      await assignPractitioners(ctx, s, contractId, rec, at);
      // 指派改了欄位，交付日被資料庫清空，所以交付日最後記
      const deliveredOn = rec.delivery?.deliveredOn;
      if (deliveredOn) await s.inOrg((tx) => setReviewDelivery(tx, contractId, deliveredOn));
    } finally {
      s.releaseRegistry();
    }
  } else {
    const { tenantName, tenantEmail, rent, deposit } = patch;
    await s.inOrg((tx) => saveDraft(tx, contractId, { fields: { ...contract.fields, tenantName, tenantEmail, rent, deposit } as typeof contract.fields, signature_fields: contract.signature_fields }, at));
  }
  record(ctx, `合約草稿：${rec.code}`, true);
}
