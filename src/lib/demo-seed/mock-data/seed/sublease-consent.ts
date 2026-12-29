import { currentDocument } from '../../../case-documents/repository';
import { prepareConsentOfCase, sendSubleaseConsent } from '../../../case-documents/sublease-consent';
import { documentSubject } from '../../../signing-module';
import { FlowBlocked } from './contract-flow';
import { sendingModuleOf, type SeedSigning } from './signing';

// 包租案件的附件二「出租人同意轉租範圍、租賃期間及終止租約事由確認書」（ADR-0112 決議 5）。
// 網站在包租契約書送簽的同一個動作送出附件二（POST /api/contracts/[id]/send），附件二完成後案件才生效、申請才完成，
// 業者在每個標的登錄轉租同意（ADR-0116）。種子用同一組函式（prepareConsentOfCase、sendSubleaseConsent），時間帶回溯的值。

/**
 * 契約書送簽之後，送出附件二；complete 時由出租人簽完。能重複呼叫：已完成的不再動。
 * sentAt 是送出附件二的時間，completeAt 是簽完的時間。until 之前的步驟才做。回傳有沒有做事。
 */
export async function driveSubleaseConsent(s: SeedSigning, caseId: string, times: { sentAt: Date; completeAt: Date | null }, until: Date): Promise<boolean> {
  let current = await s.inOrg((tx) => currentDocument(tx, caseId, 'sublease_consent'));
  if (current?.status === 'completed') return false;
  let acted = false;
  if (!current || current.status === 'draft') {
    if (until.getTime() < times.sentAt.getTime()) return false;
    s.setClock(times.sentAt);
    const prepared = await s.inOrg((tx) => prepareConsentOfCase(tx, caseId, times.sentAt));
    if (!prepared.ok) throw new FlowBlocked(`附件二送不出去：${prepared.message}`);
    if (!prepared.done) await sendSubleaseConsent(prepared, { signing: sendingModuleOf(s, times.completeAt ? 'completed' : 'signing'), at: times.sentAt });
    current = await s.inOrg((tx) => currentDocument(tx, caseId, 'sublease_consent'));
    acted = true;
  }
  if (!times.completeAt || !current || current.status === 'completed' || until.getTime() < times.completeAt.getTime()) return acted;
  s.setClock(times.completeAt);
  const subject = documentSubject('sublease_consent', current.id);
  // 逐人簽完再完成，和正式流程相同（#1793）
  for (const signer of (await s.signing.getProgress(subject))?.signers ?? []) {
    if (signer.status === 'pending') await s.signing.simulateEvent(subject, 'signed', undefined, { at: times.completeAt });
  }
  await s.signing.simulateEvent(subject, 'completed', undefined, { at: times.completeAt });
  return true;
}
