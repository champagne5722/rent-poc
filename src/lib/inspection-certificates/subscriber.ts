import { appendAudit } from '../audit';
import { advanceCaseAfterMoveOutInspection } from '../inspection-records/case-advance';
import type { OrgTx } from '../pg/with-tx';
import { getPracticeRegistry, type PracticeRegistryResolution, type RegistryRunner } from '../practice-registry';
import { completeSignSnapshot, insertSignatureRecords, listPendingSignRecords } from '../signature-records/repository';
import {
  buildCredentialSnapshot,
  isUnavailableSnapshot,
  unavailableSnapshot,
  type SignatureSnapshot,
} from '../signature-records/snapshot';
import type { ContractSendRecord } from '../signature-records/types';
import { hasVoidPendingLapse, markVoidFailed, recordLapse, settleOpenLapses } from '../signing-lapse/repository';
import type { ProgressOutcome } from '../signing-module/progress';
import { normalizeEmail } from '../signing-module/progress';
import type { SigningSubject } from '../signing-module/provider';
import { SigningRefusal, type SigningSubscriber } from '../signing-module/subscriber';
import { hasProxyOwnerEmail, ProxyOwnerSignRefusal } from '../send-preconditions/proxy-owner';
import { partyOfFields } from '../contract-types';
import { findCertificateById, markCompleted, markLapsed, markSent } from './repository';
import { loadCertificateSendFacts } from './send';
import type { InspectionCertificate } from './types';

// 點交證明的簽署訂閱者（MIL-138 段二，ADR-0051 決議 1）。簽署模組不依標的種類分支，完成事件依種類交給這裡。
// 點交證明的狀態是簽署進度的投影，與合約的訂閱者（contract-signing.ts）同樣的做法：
// 每個帶 tx 的方法在簽署模組開的交易內執行，與簽署進度同一個交易，任一步丟例外整個交易回滾。
//
// 簽章紀錄（ADR-0018 決議 12）也在這裡寫：送簽交易內寫 snapshot_at_send，簽署事件交易內補 snapshot_at_sign。
// 簽署當下專任管理人員不可簽章時，記下失效事實並在交易提交後自動撤回。
// 這份邏輯與合約的訂閱者平行，不共用程式：合約的訂閱者由別的票修改中，寫歷程的地方也不同（這裡寫稽核事件）。

/** 送簽時交給簽署模組、原樣傳給 `onSent` 的資料。簽章紀錄與規則列在送簽交易內寫入，簽署任務建立失敗時不留紀錄。 */
export interface CertificateSendContext {
  kind: 'certificate_send';
  /** 命中的簽章規則列 id 與規則表版本，送簽時凍結在證明上。 */
  ruleId: string;
  ruleVersion: number;
  records: ContractSendRecord[];
}

export function isCertificateSendContext(value: unknown): value is CertificateSendContext {
  return typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === 'certificate_send';
}

// prepareOutcome 的產出：簽署事件時間的證書判定，以席位 rule_id 為鍵（MIL-70）
interface PreparedSignSnapshots {
  snapshots: Record<string, SignatureSnapshot>;
}

export interface CertificateSubscriberOptions {
  // 簽署事件時查登錄資料用。預設依環境選 adapter。webhook 沒有請求脈絡，查詢用簽署模組給的唯讀執行器。
  registry?: (run: RegistryRunner) => PracticeRegistryResolution;
}

export function createCertificateSubscriber({
  registry = (run) => getPracticeRegistry(process.env, { run }),
}: CertificateSubscriberOptions = {}): SigningSubscriber {
  const certificateOf = async (tx: OrgTx, subject: SigningSubject): Promise<InspectionCertificate> => {
    const found = await findCertificateById(tx, subject.id);
    if (!found) throw new SigningRefusal(404, '點交證明不存在');
    return found;
  };

  return {
    label: '點交證明',
    exists: async (tx, subject) => Boolean(await findCertificateById(tx, subject.id)),
    currentStatus: async (tx, subject) => (await certificateOf(tx, subject)).state,
    isCompleted: async (tx, subject) => (await certificateOf(tx, subject)).state === 'completed',

    // 只有已產出、尚未送簽的證明能送簽。失效的證明要重新產出新的一列，不重用舊的 ID
    beforeSend: async (tx, subject) => {
      const certificate = await certificateOf(tx, subject);
      if (certificate.state !== 'generated') throw new SigningRefusal(409, '僅尚未送簽的點交證明可送簽');
      // 代辦帳號（MIL-258 資料段二）：出租人的 email 是保留網域，線上邀請永遠寄不到。送簽 route 已先擋，這裡是交易內的最後防線。
      // 出口是業者記錄點交證明在系統外完成（MIL-254）
      const loaded = await loadCertificateSendFacts(tx, certificate);
      if (loaded.ok) {
        const { contract, lessees } = loaded.facts;
        const emails = [partyOfFields(contract.contract_type, contract.fields, 'party_a').email, ...lessees.map((l) => l.email)];
        if (hasProxyOwnerEmail(emails)) throw new ProxyOwnerSignRefusal();
      }
    },

    onSent: async (tx, subject, { signers, context, verification }) => {
      if (!isCertificateSendContext(context)) {
        throw new SigningRefusal(400, '點交證明送簽缺少規則列與簽章紀錄資料，請重新送簽');
      }
      // 鎖列，同時送簽的另一個請求等這個交易提交，再看到已不在 generated
      await findCertificateById(tx, subject.id, true);
      if (!(await markSent(tx, subject.id, { ruleId: context.ruleId, ruleVersion: context.ruleVersion }, verification))) {
        throw new SigningRefusal(409, '僅尚未送簽的點交證明可送簽');
      }
      const records = context.records.map((record) => {
        const signer = signers[record.signerIndex];
        if (signer?.role !== 'practitioner') {
          throw new SigningRefusal(400, '簽章紀錄對不到執業人員簽署人，請重新送簽');
        }
        return { ...record, concurrentRoles: signer.concurrentRoles ?? [] };
      });
      // 規則表要求專任管理人員席位，簽署序列卻沒有執業人員時不得送簽
      if (records.length === 0) throw new SigningRefusal(400, '點交證明必須有專任管理人員的簽章紀錄');
      await insertSignatureRecords(tx, subject, records);
    },

    // 簽署事件進交易之前，用事件時間重新判定還沒補快照的執業人員。登錄資料是非同步來源，不能在交易內查。
    async prepareOutcome(subject, event, eventAt, read) {
      if (event.type !== 'signed' && event.type !== 'completed') return undefined;
      const pending = await read((tx) => listPendingSignRecords(tx, subject));
      if (pending.length === 0) return undefined;
      const resolution = registry(read);
      const entries = await Promise.all(
        pending.map(async (p): Promise<[string, SignatureSnapshot]> => {
          if (!resolution.available) return [p.ruleId, unavailableSnapshot(eventAt, resolution.reason)];
          try {
            const candidate = await resolution.registry.getPractitioner(p.practitionerId, { licenseKind: p.licenseKind });
            if (!candidate) return [p.ruleId, unavailableSnapshot(eventAt, '登錄查不到這位執業人員')];
            return [p.ruleId, buildCredentialSnapshot(candidate, eventAt)];
          } catch (e) {
            return [p.ruleId, unavailableSnapshot(eventAt, `查登錄資料失敗：${e instanceof Error ? e.message : String(e)}`)];
          }
        }),
      );
      return { snapshots: Object.fromEntries(entries) } satisfies PreparedSignSnapshots;
    },

    onOutcome: async (tx, subject, outcome, outcomeContext) => {
      const certificate = await certificateOf(tx, subject); // 點交證明不存在時回 404，而不是靜默略過
      const at = outcomeContext.eventAt;
      switch (outcome.type) {
        case 'completed':
          // 退租點交的證明全員完成：案件才能進入 settling（MIL-136 決定 8、ADR-0016 決議 6）。
          // 推進走案件狀態機，條件不成立時什麼都不寫。案件事件的行為者記產出證明的出租人：簽署事件沒有使用者
          if ((await markCompleted(tx, subject.id, at)) && certificate.kind === 'move_out') {
            await advanceCaseAfterMoveOutInspection(tx, {
              caseId: certificate.caseId,
              certificateCompleted: true,
              actorPartyId: certificate.generatedByPartyId,
            });
          }
          break;
        case 'declined':
          if (await markLapsed(tx, subject.id, 'declined', at)) await advanceWithoutCertificate(tx, certificate);
          break;
        case 'voided':
          if (await markLapsed(tx, subject.id, 'voided', at)) await advanceWithoutCertificate(tx, certificate);
          break;
        case 'signer_signed':
          break;
      }
      const written = await completeSignSnapshots(tx, subject, outcome, at, outcomeContext.prepared as PreparedSignSnapshots | undefined);
      await recordLapsesFromSnapshots(tx, subject, outcome, at, written);
      await settleLapses(tx, subject, outcome);
    },

    // 簽署中卻沒有任務編號時的撤回。點交證明在送簽的同一個交易建立任務，正常不會發生，仍要能撤回
    voidWithoutTask: async (tx, subject) => {
      const certificate = await certificateOf(tx, subject);
      if (!(await markLapsed(tx, subject.id, 'voided', null))) throw new SigningRefusal(409, '僅簽署中的點交證明可撤回');
      await advanceWithoutCertificate(tx, certificate);
    },

    // 簽署當下不可簽章且任務未結束：交易提交後才自動撤回，外部 API 不在交易內（ADR-0018 決議 11、ADR-0010 決議 8）。
    // 失敗不重試也不往外拋，記下失敗，讓畫面顯示警示與撤回按鈕（ADR-0021 決議 7）。
    async afterOutcome(subject, outcome, { voidTask, inOrg }) {
      if (outcome.type !== 'signer_signed') return;
      if (!(await inOrg((tx) => hasVoidPendingLapse(tx, subject)))) return;
      try {
        await voidTask();
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        await inOrg(async (tx) => {
          if (!(await markVoidFailed(tx, subject, message))) return;
          await appendAudit(tx, {
            action: 'inspection_certificate.auto_void_failed',
            object: { type: 'inspection_certificate', id: subject.id },
            payload: { reason: 'auto_void_failed' },
          });
        });
        console.error(`[signing] 點交證明 ${subject.id} 簽署時不可簽章，自動撤回失敗：${message}`);
      }
    },

    // 文件保存已由簽署模組負責，完成後沒有其他處理
    afterCompleted: async () => {},
  };
}

/**
 * 退租點交的證明簽不成之後（拒簽、撤回、逾期被撤回）：今天的經手方照自管規則時，不需要點交證明，承租人確認過就當下進入結算。
 * 發生在點交證明正在簽的時候委託結束、案件交給屋主（#1594，ADR-0124 決議 7）。不做的話屋主要等隔天的每日對帳才有下一步。
 * 業者仍經手的代管、包租與轉租案件，規則仍要求點交證明：條件不成立，什麼都不寫，要重新產出證明。
 * 推進走案件的狀態機，案件事件的行為者是空的：這一步是系統依規則推進，不是誰按的。
 */
async function advanceWithoutCertificate(tx: OrgTx, certificate: InspectionCertificate): Promise<void> {
  if (certificate.kind !== 'move_out') return;
  await advanceCaseAfterMoveOutInspection(tx, { caseId: certificate.caseId, actorPartyId: null });
}

interface WrittenSignSnapshot {
  ruleId: string;
  snapshot: SignatureSnapshot;
}

// 與簽署進度同交易補 snapshot_at_sign。
// - 某位簽署人簽署：補對應那位執業人員的紀錄。
// - 全員完成：補所有還沒補的紀錄，也就是完成事件比該執業人員的簽署事件先到的情況，時間用完成事件的。
// - 拒簽與撤回：沒有簽署，不補。
async function completeSignSnapshots(
  tx: OrgTx,
  subject: SigningSubject,
  outcome: ProgressOutcome,
  eventAt: string,
  prepared: PreparedSignSnapshots | undefined,
): Promise<WrittenSignSnapshot[]> {
  if (outcome.type !== 'signer_signed' && outcome.type !== 'completed') return [];
  const pending = await listPendingSignRecords(tx, subject);
  const covered =
    outcome.type === 'completed'
      ? pending
      : pending.filter((p) => normalizeEmail(p.signerEmail) === normalizeEmail(outcome.signer.email));
  const written: WrittenSignSnapshot[] = [];
  for (const record of covered) {
    const snapshot = prepared?.snapshots[record.ruleId] ?? unavailableSnapshot(eventAt, '簽署事件到達時沒有取得登錄資料');
    if (await completeSignSnapshot(tx, subject, record.ruleId, snapshot)) written.push({ ruleId: record.ruleId, snapshot });
  }
  return written;
}

// 簽署事件的判定結果是不可簽章：簽署進度照常推進，記下失效事實（ADR-0018 決議 11 情況 B）。
// 判定沿用 prepareOutcome 用事件時間算出的快照。查不到登錄資料的快照無法判定，不當作失效。
// - 任務未結束：記為等著自動撤回，由 afterOutcome 在交易提交後撤回。
// - 全員完成（含最後一位簽署人就是這位執業人員）：證明維持完成，只記事實，畫面顯示警示。
async function recordLapsesFromSnapshots(
  tx: OrgTx,
  subject: SigningSubject,
  outcome: ProgressOutcome,
  eventAt: string,
  written: WrittenSignSnapshot[],
): Promise<void> {
  for (const { ruleId, snapshot } of written) {
    if (isUnavailableSnapshot(snapshot) || snapshot.result.signable) continue;
    const reasons = snapshot.result.issues.map((issue) => issue.message);
    // 最後一位簽完等於全員簽署，完成事件隨後就到，這時撤回只會與完成事件競態
    const completed = outcome.type === 'completed' || (outcome.type === 'signer_signed' && outcome.next === null);
    const recorded = await recordLapse(tx, { subject, ruleId, state: completed ? 'completed_lapsed' : 'void_pending', reasons, eventAt });
    if (!recorded) continue;
    await appendAudit(tx, {
      action: 'inspection_certificate.credential_lapsed',
      object: { type: 'inspection_certificate', id: subject.id },
      payload: { ruleId, completed },
    });
  }
}

// 任務結束時，結清先前記下、還沒處理完的失效紀錄
async function settleLapses(tx: OrgTx, subject: SigningSubject, outcome: ProgressOutcome): Promise<void> {
  switch (outcome.type) {
    case 'completed':
      await settleOpenLapses(tx, subject, 'completed_lapsed');
      return;
    case 'voided':
      await settleOpenLapses(tx, subject, 'voided');
      return;
    case 'declined':
      await settleOpenLapses(tx, subject, 'task_ended');
      return;
    case 'signer_signed':
      return;
  }
}
