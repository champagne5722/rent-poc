import { onContractOutcomeForCase, onContractSentForCase } from './case-store/contract-subscription';
import { appendContractEvent, getContract, getContractCaseId } from './contracts';
import { withCorrectedTenantEmail } from './contracts/tenant-email';
import { dbNow } from './pg/clock';
import type { OrgTx } from './pg/with-tx';
import { reviewGate, type ReviewGateCode } from './review-period';
import { contractHasProxyOwner, ProxyOwnerSignRefusal } from './send-preconditions/proxy-owner';
import { getPracticeRegistry, type PracticeRegistryResolution, type RegistryRunner } from './practice-registry';
import { completeSignSnapshot, insertSignatureRecords, listPendingSignRecords } from './signature-records/repository';
import {
  buildCredentialSnapshot,
  isUnavailableSnapshot,
  unavailableSnapshot,
  type SignatureSnapshot,
} from './signature-records/snapshot';
import { hasVoidPendingLapse, markVoidFailed, recordLapse, settleOpenLapses } from './signing-lapse/repository';
import { isContractSendContext } from './signature-records/types';
import type { ProgressOutcome } from './signing-module/progress';
import { normalizeEmail } from './signing-module/progress';
import type { SigningSubject } from './signing-module/provider';
import { SigningRefusal, type SigningSubscriber } from './signing-module/subscriber';
import { applySigningResult } from './transitions';
import { partyLabels, signerRoleTitle } from './labels';
import type { Contract } from './types';

// prepareOutcome 的產出：簽署事件時間的證書判定，以席位 rule_id 為鍵（MIL-70）
interface PreparedSignSnapshots {
  snapshots: Record<string, SignatureSnapshot>;
}

/**
 * 審閱期的閘門拒絕（MIL-242）。是 SigningRefusal，簽署模組照 409 回應；
 * 多帶固定的錯誤碼與可簽日，送簽 route 在 catch 時轉成帶碼的回應。
 */
export class ReviewPeriodRefusal extends SigningRefusal {
  constructor(
    message: string,
    readonly code: ReviewGateCode,
    readonly signableOn: string | null,
  ) {
    super(409, message);
  }
}

export interface ContractSubscriberOptions {
  // 審閱期閘門與沒有指定時間的寫入用的「現在」。預設由資料庫在寫入當下取（control.clock_now()，#856），測試傳假時鐘。
  // 沒有任何路徑能跳過閘門，這只換時間來源
  now?: () => Date;
  // 簽署事件時查登錄資料用。預設依環境選 adapter。webhook 沒有請求脈絡，查詢用簽署模組給的唯讀執行器（合約所在的組織）。
  registry?: (run: RegistryRunner) => PracticeRegistryResolution;
}

const AUTO_VOID_NOTE = '執業人員簽署時不可簽章，系統自動撤回';

// 手動撤回的歷程備註（#943）：寫明是撤回原因，歷程區的一列就讀得懂
const voidNote = (reason: string): string => `撤回原因：${reason}`;

// 合約層訂閱簽署事件：合約狀態是簽署進度的投影（ADR-0010 決議 7）。
// 轉移規則在 transitions.ts。文件保存與服務商任務編號都在簽署模組內，合約層不經手。
//
// 每個方法用簽署模組給的 tx，與簽署進度同一個交易（MIL-85）。
// 簽章紀錄（ADR-0018 決議 12）也在這裡寫：送簽交易內寫 snapshot_at_send，簽署事件交易內補 snapshot_at_sign。
export function createContractSubscriber({
  registry = (run) => getPracticeRegistry(process.env, { run }),
  now: nowOverride,
}: ContractSubscriberOptions = {}): SigningSubscriber {
  const nowIn = (tx: OrgTx): Promise<Date> => (nowOverride ? Promise.resolve(nowOverride()) : dbNow(tx));

  const contractOf = async (tx: OrgTx, subject: SigningSubject): Promise<Contract> => {
    const contract = await getContract(tx, subject.id);
    if (!contract) throw new SigningRefusal(404, '合約不存在');
    return contract;
  };

  // 正在自動撤回的合約。撤回事件進交易時，歷程的行為者要記系統，不是出租人。
  const autoVoiding = new Set<string>();

  return {
    label: '合約',
    exists: async (tx, subject) => Boolean(await getContract(tx, subject.id)),
    currentStatus: async (tx, subject) => (await contractOf(tx, subject)).status,
    isCompleted: async (tx, subject) => (await contractOf(tx, subject)).status === 'completed',

    beforeSend: async (tx, subject, sendInfo) => {
      const contract = await contractOf(tx, subject);
      if (contract.status !== 'draft') throw new SigningRefusal(409, '僅草稿可送簽');
      // 乙方的 email 在產出 PDF 的期間被更正（#1268）：送簽一開始帶入過一次，這裡是最後防線，不把邀請寄到失效的地址。重新送簽會帶入更正後的
      if ((await withCorrectedTenantEmail(tx, await getContractCaseId(tx, subject.id), contract)) !== contract.fields) {
        throw new SigningRefusal(409, `${partyLabels(contract.contract_type).partyB}的 Email 剛更正，請重新送簽`);
      }
      // 審閱期閘門（MIL-242）：全部的線上送簽路徑都經過這裡。租賃、轉租、委託管理要有交付日並滿三個曆日。
      // 紙本只警示，不擋（MIL-207）：紙本的送出不經閘門，上傳掃描檔時才比對簽署日與可簽日（MIL-249）。
      // 在服務商建立任務之前執行，拒絕時不會多建任務
      if (sendInfo?.method === 'paper') return;
      // 代辦帳號（MIL-258 資料段二）：簽署人的 email 是保留網域，邀請永遠寄不到。四種契約都適用，紙本不受影響
      if (contractHasProxyOwner(contract)) throw new ProxyOwnerSignRefusal();
      const gate = reviewGate({ contractType: contract.contract_type, deliveredOn: contract.review_delivered_on, now: sendInfo?.at ?? (await nowIn(tx)) });
      if (!gate.ok) throw new ReviewPeriodRefusal(gate.message, gate.code, gate.signableOn);
    },

    onSent: async (tx, subject, { signers, context, at: sentAt }) => {
      // 送簽時間：呼叫端注入的優先（種子與測試），沒有時由資料庫取
      const at = sentAt ?? (await nowIn(tx));
      const { role, name, email } = signers[0];
      const next = await applySigningResult(tx, subject.id, { type: 'sent', first: { role, name, email } }, undefined, at);
      if (!next) throw new SigningRefusal(409, '僅草稿可送簽');

      // 同一人兼任：簽署序列已合併成一位簽署人，歷程記下（ADR-0018 決議 9，系統不阻擋，只記錄）
      const mergedSigners = signers.filter((s) => (s.concurrentRoles?.length ?? 0) > 0);
      const contractType = mergedSigners.length > 0 ? (await contractOf(tx, subject)).contract_type : 'lease';
      for (const merged of mergedSigners) {
        const roles = merged.concurrentRoles!.map((r) => signerRoleTitle(r, contractType)).join('、');
        await appendContractEvent(tx, subject.id, {
          type: 'signers_merged',
          actor: 'system',
          note: `${merged.name}同時是${roles}的當事人簽署人與${signerRoleTitle(merged.role, contractType)}，合併為一位簽署人，簽署一次。`,
        }, at);
      }

      if (isContractSendContext(context)) {
        const records = context.records.map((record) => {
          const signer = signers[record.signerIndex];
          if (signer?.role !== 'practitioner') {
            throw new SigningRefusal(400, '簽章紀錄對不到執業人員簽署人，請重新送簽');
          }
          return { ...record, concurrentRoles: signer.concurrentRoles ?? [] };
        });
        await insertSignatureRecords(tx, subject, records);
      } else if (signers.some((s) => s.role === 'practitioner')) {
        console.warn(`[signing] 合約 ${subject.id} 有執業人員簽署人，但送簽時沒有帶簽章紀錄資料`);
      }

      // 案件訂閱送簽（ADR-0016 決議 11）：同一個交易。最後才做，案件的版本衝突會讓合約轉移一起回滾
      await onContractSentForCase(tx, await contractOf(tx, subject), at);
    },

    // 簽署事件進交易之前，用事件時間重新判定還沒補快照的執業人員。
    // 登錄資料是非同步來源，不能在交易內查，所以在這裡先查好交給 onOutcome。
    // 還沒補快照的列要讀資料庫，由模組給的 read 開一個唯讀交易，查完就提交，登錄查詢在交易外。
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
      await contractOf(tx, subject); // 合約不存在時回 404，而不是靜默略過
      const autoVoid = outcome.type === 'voided' && autoVoiding.has(subject.id);
      const applied = await applySigningResult(
        tx,
        subject.id,
        outcome,
        autoVoid ? { actor: 'system', note: AUTO_VOID_NOTE } : outcome.type === 'voided' && outcome.reason ? { note: voidNote(outcome.reason) } : undefined,
        new Date(outcomeContext.eventAt),
      );
      // 合約接受這個結果才通知案件。重送的事件合約不轉移，案件也不會被推進（ADR-0016 決議 11）。
      // 自動撤回（voidTask）的 voided 結果也走這裡，案件收到撤回事件回到 draft（MIL-75、MIL-115）
      if (applied) {
        await onContractOutcomeForCase(
          tx,
          subject.id,
          outcome,
          new Date(outcomeContext.eventAt),
          outcomeContext.processedAt ? new Date(outcomeContext.processedAt) : undefined,
        );
      }
      const written = await completeSignSnapshots(
        tx,
        subject,
        outcome,
        outcomeContext.eventAt,
        outcomeContext.prepared as PreparedSignSnapshots | undefined,
      );
      await recordLapsesFromSnapshots(tx, subject, outcome, outcomeContext.eventAt, written);
      await settleLapses(tx, subject, outcome);
    },

    // 簽署中卻沒有任務編號的舊合約沒有回填簽署任務，仍要能撤回
    voidWithoutTask: async (tx, subject, reason) => {
      const at = await nowIn(tx);
      if (!(await applySigningResult(tx, subject.id, { type: 'voided' }, reason ? { note: voidNote(reason) } : undefined, at))) {
        throw new SigningRefusal(409, '僅簽署中的合約可撤回');
      }
      await onContractOutcomeForCase(tx, subject.id, { type: 'voided' }, at);
    },

    // 簽署當下不可簽章且任務未結束：交易提交後才自動撤回，外部 API 不在交易內（ADR-0018 決議 11、ADR-0010 決議 8）。
    // 失敗不重試也不往外拋，記下失敗讓詳情頁顯示警示與撤回按鈕（ADR-0021 決議 7）。
    // 沒有 tx：要讀寫資料庫時用 tools.inOrg 自己開交易。
    async afterOutcome(subject, outcome, { voidTask, inOrg }) {
      if (outcome.type !== 'signer_signed') return;
      if (!(await inOrg((tx) => hasVoidPendingLapse(tx, subject)))) return;
      autoVoiding.add(subject.id);
      try {
        await voidTask();
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        // 失敗狀態與歷程同一個交易
        await inOrg(async (tx) => {
          if (!(await markVoidFailed(tx, subject, message))) return;
          await appendContractEvent(tx, subject.id, {
            type: 'auto_void_failed',
            actor: 'system',
            note: `自動撤回失敗：${message}。請手動撤回。`,
          });
        });
        console.error(`[signing] 合約 ${subject.id} 簽署時不可簽章，自動撤回失敗：${message}`);
      } finally {
        autoVoiding.delete(subject.id);
      }
    },

    // 文件保存已由簽署模組負責，合約完成後沒有其他處理
    afterCompleted: async () => {},
  };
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
    const snapshot =
      prepared?.snapshots[record.ruleId] ?? unavailableSnapshot(eventAt, '簽署事件到達時沒有取得登錄資料');
    if (await completeSignSnapshot(tx, subject, record.ruleId, snapshot)) written.push({ ruleId: record.ruleId, snapshot });
  }
  return written;
}

// 這次交易新補上的 snapshot_at_sign
interface WrittenSignSnapshot {
  ruleId: string;
  snapshot: SignatureSnapshot;
}

// 簽署事件的判定結果是不可簽章：簽署進度照常推進，記下失效事實（ADR-0018 決議 11 情況 B）。
// 判定沿用 prepareOutcome 用事件時間算出的快照，不重新查登錄。查不到登錄資料的快照無法判定，不當作失效。
// 只看這次新補的快照，重複的事件不會再補快照，所以不會重複記錄。
// - 任務未結束：記為等著自動撤回，由 afterOutcome 在交易提交後撤回。
// - 全員完成（含最後一位簽署人就是這位執業人員）：合約維持完成，只記事實，詳情頁顯示警示。
// ADR-0021 決議 6：稽核事件與通知的過渡做法是寫合約歷程。上線前改寫稽核事件（P0-23）。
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
    const recorded = await recordLapse(tx, {
      subject,
      ruleId,
      state: completed ? 'completed_lapsed' : 'void_pending',
      reasons,
      eventAt,
    });
    if (!recorded) continue;
    const detail = `${recorded.signerName}簽署時不可簽章（${reasons.join('、')}）。`;
    await appendContractEvent(tx, subject.id, {
      type: 'credential_lapsed',
      actor: 'system',
      note: detail + (completed ? '任務已全員完成，合約維持已完成。' : '簽署進度照常推進，系統將自動撤回。'),
    });
  }
}

// 任務結束時，結清先前記下、還沒處理完的失效紀錄
async function settleLapses(tx: OrgTx, subject: SigningSubject, outcome: ProgressOutcome): Promise<void> {
  switch (outcome.type) {
    case 'completed':
      // 撤回前全員已完成（例如自動撤回失敗後才收到完成事件）：合約維持完成
      for (const { signerName } of await settleOpenLapses(tx, subject, 'completed_lapsed')) {
        await appendContractEvent(tx, subject.id, {
          type: 'credential_lapsed',
          actor: 'system',
          note: `${signerName}簽署時不可簽章。任務之後全員完成，合約維持已完成。`,
        });
      }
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
