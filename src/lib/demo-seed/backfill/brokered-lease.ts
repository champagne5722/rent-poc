import { getFileStore } from '../../file-store';
import { withTx } from '../../pg/database';
import type { LeaseCase } from '../mock-data/cases';
import { advanceContract, contractMoments, planOf } from '../mock-data/seed/case-flow';
import { leasePatch } from '../mock-data/seed/contract-fields';
import { FlowBlocked } from '../mock-data/seed/contract-flow';
import { blocked, orgContextOf, orgOf, record, type SeedCtx } from '../mock-data/seed/ctx';
import { seedSigning, sentPdfKey } from '../mock-data/seed/signing';

// 仲介成交的租約從停住的草稿走到生效（#1214）：說明書、送簽、簽署、完成。每一步的時間照規格的日期。
// 行程可能停在任何一步，下一次執行從那一步接著做。模擬服務商的 PDF 只在記憶體，所以送簽時另存一份（ctx.keepSentPdf），
// 完成而且已簽 PDF 存好之後才刪。

/** 送簽的 PDF 拿不回來，或已簽 PDF 存不進去。文件不推到完成，或完成了但下次執行再補存。 */
class SignedPdfMissing extends Error {}

interface TaskRow {
  type: 'contract' | 'property_disclosure';
  id: string;
  ref: string;
  status: string;
  saved: boolean;
}

async function mockTasks(ctx: SeedCtx, rec: LeaseCase, caseId: string): Promise<TaskRow[]> {
  return withTx(orgContextOf(ctx, rec.host), async (tx) =>
    (
      await tx.query<TaskRow>(
        `SELECT t.subject_type AS type, t.subject_id AS id, t.provider_task_ref AS ref, t.status,
                EXISTS (SELECT 1 FROM org.sign_task_files f WHERE f.org_id = t.org_id AND f.sign_task_id = t.id AND f.kind = 'signed_pdf' AND f.status = 'saved') AS saved
           FROM org.sign_tasks t
          WHERE t.org_id = current_setting('app.org_id', true) AND t.provider = 'mock' AND t.status IN ('in_progress', 'completed')
            AND t.subject_id IN (SELECT id FROM org.contracts WHERE case_id = $1 UNION SELECT id FROM org.documents WHERE case_id = $1 AND document_type = 'property_disclosure')`,
        [caseId],
      )
    ).rows,
  );
}

/** 租約的契約是不是還沒送簽。說明書送簽之後案件就是「簽署中」，所以不能只看案件的狀態。 */
export async function leaseUnsent(ctx: SeedCtx, rec: LeaseCase, caseId: string): Promise<boolean> {
  return withTx(orgContextOf(ctx, rec.host), async (tx) =>
    (await tx.query(`SELECT 1 FROM org.contracts WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) AND status = 'draft'`, [caseId])).rows.length > 0,
  );
}

/** 說明書還在簽，或簽完了但已簽 PDF 還沒存。 */
export async function disclosureOpen(ctx: SeedCtx, rec: LeaseCase, caseId: string): Promise<boolean> {
  return (await mockTasks(ctx, rec, caseId)).some((t) => t.type === 'property_disclosure' && !(t.status === 'completed' && t.saved));
}

/** 已完成的合約與說明書還有沒有缺已簽 PDF。只讀。 */
export async function lacksSignedPdf(ctx: SeedCtx, rec: LeaseCase, caseId: string): Promise<boolean> {
  return (await mockTasks(ctx, rec, caseId)).some((t) => t.status === 'completed' && !t.saved);
}

const filesOf = (ctx: SeedCtx) => ctx.deps.store ?? getFileStore('signed-document');

/** 已簽 PDF 存好的文件，不再需要暫存的送簽 PDF：還在就刪（上一次執行可能停在存好與刪掉之間）。 */
export async function dropSentPdfs(ctx: SeedCtx, rec: LeaseCase, caseId: string): Promise<void> {
  const { orgId } = orgOf(ctx, rec.host);
  for (const task of (await mockTasks(ctx, rec, caseId)).filter((t) => t.status === 'completed' && t.saved)) {
    const key = sentPdfKey(orgId, task.ref);
    if (await filesOf(ctx).exists(key)) await filesOf(ctx).delete(key);
  }
}

async function saveSignedPdfs(ctx: SeedCtx, rec: LeaseCase, caseId: string): Promise<void> {
  const { signing } = seedSigning(ctx, rec.host);
  for (const task of (await mockTasks(ctx, rec, caseId)).filter((t) => t.status === 'completed' && !t.saved)) {
    if (!(await signing.saveFiles({ type: task.type, id: task.id }, { kinds: ['signed_pdf'] })).every((r) => r.ok)) throw new SignedPdfMissing('已簽 PDF 沒有存好');
  }
  await dropSentPdfs(ctx, rec, caseId);
}

/** upTo 是 disclosure 時只簽完說明書，不送簽租約。 */
export async function finishBrokeredLease(ctx: SeedCtx, rec: LeaseCase, caseId: string, upTo: 'active' | 'disclosure' = 'active'): Promise<void> {
  const label = `合約簽署：${rec.code}（${rec.state}）`;
  const { orgId } = orgOf(ctx, rec.host);
  for (const task of (await mockTasks(ctx, rec, caseId)).filter((t) => t.status === 'in_progress')) {
    if (!(await filesOf(ctx).exists(sentPdfKey(orgId, task.ref)))) throw new SignedPdfMissing('送簽的 PDF 拿不回來');
  }
  const plan = planOf(ctx, rec);
  const last = upTo === 'disclosure' ? plan.disclosure!.completedAt : contractMoments(plan, 'completed').sort((a, b) => b.getTime() - a.getTime())[0];
  try {
    const result = await advanceContract(seedSigning(ctx, rec.host), { ctx, rec, caseId, patch: (s, contractId) => leasePatch(ctx, rec, s, contractId), target: 'completed' }, last);
    if (result === 'advanced' && upTo === 'active') record(ctx, label, true);
  } catch (error) {
    if (!(error instanceof FlowBlocked)) throw error;
    blocked(ctx, label, error.message);
    return;
  }
  await saveSignedPdfs(ctx, rec, caseId);
}
