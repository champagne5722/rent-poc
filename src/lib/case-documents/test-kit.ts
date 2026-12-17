// 測試用：把包租案件的附件二推進到完成（ADR-0112 決議 5）。只給 route 與流程的測試引用。

import { withTx } from '../pg/database';
import type { OrgTx } from '../pg/with-tx';
import { documentSubject, signing } from '../signing-module';
import { currentDocument, saveDocumentDraft } from './repository';
import { createCaseDocumentSubscriber } from './subscriber';

/** 簽完附件二。呼叫前先切到主辦組織的身分（簽署模組照請求的組織執行）。回傳文件的狀態。 */
export async function signSubleaseConsent(orgId: string, partyId: string, caseId: string): Promise<string> {
  const document = await withTx({ kind: 'org', orgId, partyId }, (tx) => currentDocument(tx, caseId, 'sublease_consent'));
  if (!document) throw new Error(`包租案件 ${caseId} 沒有附件二`);
  return (await signing.simulateEvent(documentSubject('sublease_consent', document.id), 'completed')).status;
}

/** 不經簽署模組，直接在交易內把附件二從草稿推到完成。給只測案件訂閱的測試用。 */
export async function completeSubleaseConsentInTx(tx: OrgTx, caseId: string): Promise<void> {
  const saved = await saveDocumentDraft(tx, caseId, 'sublease_consent', {});
  if (!saved.ok) throw new Error(`包租案件 ${caseId} 的附件二已經是 ${saved.status}`);
  const subscriber = createCaseDocumentSubscriber('sublease_consent');
  const subject = documentSubject('sublease_consent', saved.id);
  await subscriber.onSent(tx, subject, { signers: [], verification: { methods: [], signerCount: 1 } });
  await subscriber.onOutcome(tx, subject, { type: 'completed' }, { eventAt: new Date().toISOString() });
}
