import { appendAudit } from '../audit';
import {
  buildCaseEvent,
  decideCaseTransition,
  isEntrustmentCaseKind,
  taiwanDate,
  type CaseInput,
  type CaseSnapshot,
  type OutboxTask,
} from '../cases';
import type { OrgTx } from '../pg/with-tx';
import { hasCompletedContract } from './current-contract';
import { hasSubjectInSigning, isBrokeredCase, listCaseDocuments } from './documents';
import { endMandate, lockLeasesUnderMandate } from './mandate-end';
import { linkManagedLeaseCases } from './mandate-link';
import { getCase, insertCaseEvent } from './repository';
import { CaseNotFound, CaseVersionConflict, type CaseActor, type CaseRecord, type DispatchResult } from './types';

// dispatch()：案件狀態轉移的唯一入口（ADR-0016 決議 1、11，MIL-115）。
//
// 介面的規則：
// - 用呼叫端的 tx，不開交易。狀態、案件事件與稽核事件在同一個交易，任一失敗一起回滾。
// - 決策一律呼叫 decideCaseTransition，這裡不判斷哪個輸入在哪個狀態可以接受。
// - 以 state_version 做樂觀鎖。UPDATE 帶讀到的版本，版本不符丟 CaseVersionConflict，整個交易回滾，
//   由 webhook 的 inbox 重試。呼叫端有顯示畫面時，可以傳 expectedVersion 擋下「按下去時畫面已過期」。
// - 案件拒絕輸入時不丟錯：寫 input_rejected 事件並回 { ok: false }。合約的轉移照常提交，法律事實優先（決議 11）。
//   通知屋主或出租人的站內通知模組不在這條線，等通知模組併入後由呼叫端掛上。
// - 案件何時生效由 src/lib/case-model 判斷：必要的文件項目全部完成才生效（ADR-0112 決議 4）。
// - 純函式回傳的 outbox 任務：audit_unsettled_close 在這裡寫成稽核事件。關閉受託人 valid_period 與通知屋主移交在這裡處理
//   （`endMandate`，MIL-212 資料段二）。續約生效時連結既有的代管租賃案件（link_managed_lease_cases，`linkManagedLeaseCases`，MIL-246）也在這裡處理。任務原樣留在回傳值裡。

export interface DispatchOptions {
  /** 事件發生的時間，由呼叫端傳入。預設是現在。簽署服務商重送的事件，這是服務商給的事件時間，可能比現在早很多。 */
  now?: Date;
  /**
   * 案件這一列被改的時間（org.cases.updated_at）。預設等於 now。
   * now 是服務商事件時間時必須傳：資料庫對網站的身分只收資料庫時間前後 5 分鐘內的 updated_at（#909，ADR-0115）。
   */
  recordedAt?: Date;
  /** 行為者。預設是系統。 */
  actor?: CaseActor;
  /** 畫面讀到的版本。與資料庫不同時丟 CaseVersionConflict。 */
  expectedVersion?: number;
}

/** 案件快照：狀態、規則分類，加上文件項目目前的情況。決定生效的資料只從這裡讀。 */
export async function loadCaseSnapshot(tx: OrgTx, record: CaseRecord): Promise<CaseSnapshot> {
  const base = {
    id: record.id,
    stateVersion: record.stateVersion,
    documents: (await listCaseDocuments(tx, record.id)).map((d) => ({ requirementKey: d.requirementKey, subjectId: d.subjectId, state: d.state })),
    subjectInSigning: await hasSubjectInSigning(tx, record.id),
    contractCompleted: await hasCompletedContract(tx, record.id),
  };
  if (isEntrustmentCaseKind(record.caseKind)) {
    return {
      ...base,
      kind: 'management',
      caseKind: record.caseKind,
      state: record.state as Extract<CaseSnapshot, { kind: 'management' }>['state'],
      validUntil: record.termEnd,
    };
  }
  // 只有租賃案件有業務類型（ADR-0030 決議 3）。包租案件與轉租案件的規則分類看案件種類
  if (record.caseKind === 'lease' && record.businessType === null) throw new Error(`租賃案件 ${record.id} 沒有業務類型`);
  return {
    ...base,
    kind: 'lease',
    caseKind: record.caseKind,
    state: record.state as Extract<CaseSnapshot, { kind: 'lease' }>['state'],
    businessType: record.businessType,
    brokered: record.caseKind === 'lease' && (await isBrokeredCase(tx, record.id)),
  };
}

export async function dispatch(
  tx: OrgTx,
  caseId: string,
  input: CaseInput,
  options: DispatchOptions = {},
): Promise<DispatchResult> {
  const now = options.now ?? new Date();
  const actorPartyId = options.actor?.partyId ?? null;

  const record = await getCase(tx, caseId);
  if (!record) throw new CaseNotFound(caseId);
  if (options.expectedVersion !== undefined && options.expectedVersion !== record.stateVersion) {
    throw new CaseVersionConflict(caseId);
  }

  const decision = decideCaseTransition(await loadCaseSnapshot(tx, record), input, now);
  if (!decision) {
    await insertCaseEvent(tx, caseId, {
      event: buildCaseEvent('input_rejected', now, rejectionPayload(record, input)),
      fromState: record.state,
      toState: record.state,
      actorPartyId,
    });
    return { ok: false, reason: 'rejected', state: record.state };
  }

  const closing = decision.outbox.find((task): task is Extract<OutboxTask, { type: 'close_mandatary_valid_period' }> => task.type === 'close_mandatary_valid_period');
  const linking = decision.outbox.find((task): task is Extract<OutboxTask, { type: 'link_managed_lease_cases' }> => task.type === 'link_managed_lease_cases');
  // 委託就要結束或生效：在寫任何東西之前鎖住底下案件的經手紀錄。進行中的寫入先完成，之後才換手或改連
  const mandateCaseId = closing?.mandateCaseId ?? linking?.mandateCaseId;
  if (mandateCaseId) await lockLeasesUnderMandate(tx, mandateCaseId);

  const { rows } = await tx.query(
    // 提前終止：迄日改成終止的那一天，原訂的迄日另存。只能縮短，不得早於起日（資料庫的 cases_term_freeze 再擋一次）
    `UPDATE org.cases SET state = $2, state_version = state_version + 1, updated_at = $3,
            original_term_end = CASE WHEN $2 = 'terminated' THEN term_end ELSE original_term_end END,
            term_end = CASE WHEN $2 = 'terminated' THEN greatest(term_start, least(term_end, $5::date)) ELSE term_end END
      WHERE id = $1 AND state_version = $4 RETURNING state_version`,
    [caseId, decision.state, (options.recordedAt ?? now).toISOString(), record.stateVersion, taiwanDate(now)],
  );
  // 讀到之後被別的交易推進了
  if (rows.length === 0) throw new CaseVersionConflict(caseId);

  await insertCaseEvent(tx, caseId, {
    event: decision.event,
    fromState: record.state,
    toState: decision.state,
    actorPartyId,
  });

  // 委託管理案件終止或到期的收尾（MIL-212 資料段二、#1594）：底下的租賃案件交給屋主，關閉受託人的成員有效期，通知屋主。同一個交易，只做一次
  if (closing) {
    await endMandate(tx, closing.mandateCaseId, { notifyMandator: decision.outbox.some((task) => task.type === 'notify_mandator_handover'), now: options.recordedAt ?? now });
  }

  for (const task of decision.outbox) {
    // 續約生效：舊的代管租賃案件連到新的委託管理案件（MIL-246）。同一個交易
    if (task.type === 'link_managed_lease_cases') await linkManagedLeaseCases(tx, task.mandateCaseId);
    if (task.type === 'audit_unsettled_close') {
      // payload 只放案件 ID 與未結原因的種類。原因文字是使用者輸入，可能含個資，canonical 刪不掉（ADR-0019 決議 5）
      await appendAudit(tx, {
        action: 'case.unsettled_close',
        object: { type: 'case', id: task.caseId },
        payload: { case_event: decision.event.type },
      });
    }
  }

  return {
    ok: true,
    from: record.state,
    state: decision.state,
    stateVersion: (rows[0] as { state_version: number }).state_version,
    event: decision.event,
    outbox: decision.outbox,
  };
}

function rejectionPayload(record: CaseRecord, input: CaseInput): Record<string, string | null> {
  const payload: Record<string, string | null> = { inputType: input.type, state: record.state };
  if ('contractId' in input) {
    payload.contractId = input.contractId;
    payload.currentContractId = record.currentContractId;
  }
  if ('documentId' in input) payload.documentId = input.documentId;
  return payload;
}
