import { appendAudit } from '../audit';
import type { OrgTx } from '../pg/with-tx';
import { getPracticeRegistry } from '../practice-registry';
import { completeSignSnapshot, listPendingSignRecords } from '../signature-records/repository';
import { buildCredentialSnapshot, isUnavailableSnapshot, unavailableSnapshot, type SignatureSnapshot } from '../signature-records/snapshot';
import { hasVoidPendingLapse, markVoidFailed, recordLapse, settleOpenLapses } from '../signing-lapse/repository';
import { normalizeEmail, type ProgressOutcome } from '../signing-module/progress';
import type { SigningSubject } from '../signing-module/provider';
import type { AfterOutcomeTools, ReadInOrg } from '../signing-module/subscriber';

// 不動產說明書上經紀人的簽章紀錄（ADR-0018 決議 11、12）。規則和合約、點交證明相同：
// 簽署事件時用事件時間重新判定經紀人能不能簽章。不可簽章時簽署進度照常，記下失效的事實，任務還沒結束就在交易提交後撤回。

export type SignSnapshots = Record<string, SignatureSnapshot>;

/** 簽署事件進交易之前查登錄資料。登錄是外部來源，不能在交易內查。 */
export async function readSignSnapshots(subject: SigningSubject, eventAt: string, read: ReadInOrg): Promise<SignSnapshots | undefined> {
  const pending = await read((tx) => listPendingSignRecords(tx, subject));
  if (pending.length === 0) return undefined;
  const resolution = getPracticeRegistry(process.env, { run: read });
  const entries = await Promise.all(
    pending.map(async (p): Promise<[string, SignatureSnapshot]> => {
      if (!resolution.available) return [p.ruleId, unavailableSnapshot(eventAt, resolution.reason)];
      try {
        const candidate = await resolution.registry.getPractitioner(p.practitionerId, { licenseKind: p.licenseKind });
        return [p.ruleId, candidate ? buildCredentialSnapshot(candidate, eventAt) : unavailableSnapshot(eventAt, '登錄查不到這位執業人員')];
      } catch (e) {
        return [p.ruleId, unavailableSnapshot(eventAt, `查登錄資料失敗：${e instanceof Error ? e.message : String(e)}`)];
      }
    }),
  );
  return Object.fromEntries(entries);
}

/** 與簽署進度同一個交易：補簽署當下的快照，並記下失效的事實。 */
export async function writeSignSnapshots(tx: OrgTx, subject: SigningSubject, caseId: string, outcome: ProgressOutcome, eventAt: string, snapshots: SignSnapshots | undefined): Promise<void> {
  if (outcome.type === 'voided') await settleOpenLapses(tx, subject, 'voided');
  if (outcome.type === 'declined') await settleOpenLapses(tx, subject, 'task_ended');
  if (outcome.type === 'completed') await settleOpenLapses(tx, subject, 'completed_lapsed');
  if (outcome.type !== 'signer_signed' && outcome.type !== 'completed') return;
  const pending = await listPendingSignRecords(tx, subject);
  for (const record of pending) {
    if (outcome.type === 'signer_signed' && normalizeEmail(record.signerEmail) !== normalizeEmail(outcome.signer.email)) continue;
    const snapshot = snapshots?.[record.ruleId] ?? unavailableSnapshot(eventAt, '簽署事件到達時沒有取得登錄資料');
    if (!(await completeSignSnapshot(tx, subject, record.ruleId, snapshot))) continue;
    if (isUnavailableSnapshot(snapshot) || snapshot.result.signable) continue;
    const completed = outcome.type === 'completed' || outcome.next === null;
    const reasons = snapshot.result.issues.map((issue) => issue.message);
    if (!(await recordLapse(tx, { subject, ruleId: record.ruleId, state: completed ? 'completed_lapsed' : 'void_pending', reasons, eventAt }))) continue;
    await appendAudit(tx, { action: 'case_document.credential_lapsed', object: { type: 'case', id: caseId }, payload: { document_id: subject.id, completed } });
  }
}

/** 簽署當下不可簽章而且任務還沒結束：撤回。失敗時記下，畫面保留撤回按鈕（ADR-0021 決議 7）。 */
export async function voidLapsedDocument(subject: SigningSubject, outcome: ProgressOutcome, { voidTask, inOrg }: AfterOutcomeTools): Promise<void> {
  if (outcome.type !== 'signer_signed' || !(await inOrg((tx) => hasVoidPendingLapse(tx, subject)))) return;
  try {
    await voidTask();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await inOrg(async (tx) => void (await markVoidFailed(tx, subject, message)));
    console.error(`[signing] 說明書 ${subject.id} 簽署時經紀人不可簽章，自動撤回失敗：${message}`);
  }
}
