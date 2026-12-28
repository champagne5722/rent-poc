import { dispatch, getCase } from '../case-store';
import type { CaseInput } from '../cases';
import type { OrgTx } from '../pg/with-tx';
import { moveOutSubmittedByLessor } from './lessor-path';
import { canAdvanceToSettling, DEEMED_COMPLETED_STATE, type HandoverRecordState, type SettlingPrerequisite, type SettlingResult } from '../tenancy-records';

type SettlingResultVia = Extract<SettlingResult, { ok: true }>['via'];

// 退租點交完成之後，案件進入 settling（MIL-136 決定 8，ADR-0016 決議 6）。
//
// 保留案件的狀態機：推進一律走 dispatch()。這裡只決定「現在能不能推進、走哪一個輸入」，
// 判斷交給純函式 canAdvanceToSettling（src/lib/tenancy-records/settling.ts），不另寫一份規則。
//
// 兩個呼叫端：
// - 承租人全部確認退租點交（confirmInspection）：租賃自管案件，這時就推進。
//   租賃代管、包租與轉租案件要等點交證明完成（MIL-138），所以這時不推進，result 是 prerequisites_missing。
//   例外：租賃代管案件的退租點交由屋主自己送出時（業者不能代辦點交，#1603），沒有業者的點交證明，這時就推進。
// - 出租方標記視為完成（markDeemedCompleted）：催告路徑，任何案件種類都能推進。
// - MIL-138 段二：點交證明全員完成之後，呼叫 advanceCaseAfterMoveOutInspection(tx, { caseId, certificateCompleted: true })。
//
// 不做任何押金的結算、扣抵與返還。close 的未結事實見 MOVE_OUT_CLOSE_FIXED_FACTS。

/** 案件事件 advanced_after_notice 的說明。固定文字，不放使用者輸入，也不放天數。 */
export const DEEMED_COMPLETED_CASE_NOTE = '依租賃住宅市場發展及管理條例第 12 條第 1 項，催告的所定期限屆至，出租人標記視為完成點交';

/**
 * 結案時固定為沒有的兩個未結事實（MIL-136 決定 8、事實檔 F6 選 A）：金流不做，沒有結算單與退還證明。
 * 押金餘額仍從既有的台帳讀，有餘額時 close 要求填未結的原因（transitions.ts 的現有行為）。
 * 目前沒有 close 的 route。之後的 close 呼叫端用這個常數，不要自己判斷這兩項。
 */
export const MOVE_OUT_CLOSE_FIXED_FACTS = { settlementStatementIncomplete: false, returnProofIncomplete: false } as const;

export type AdvanceOutcome =
  | { advanced: true; via: 'both_confirmed' | 'certificate_completed' | 'certificate_external' | 'demand_notice' }
  | { advanced: false; reason: 'not_applicable' | 'not_in_move_out' | 'rejected' }
  | { advanced: false; reason: 'prerequisites_missing'; missing: SettlingPrerequisite[] };

export interface AdvanceInput {
  caseId: string;
  /** 點交證明是否已全員完成簽署。只有 MIL-138 段二的呼叫端能傳 true。 */
  certificateCompleted?: boolean;
  /** 業者已記錄點交證明在系統外完成（MIL-254）。只有 recordCertificateExternalCompletion 傳 true。 */
  certificateExternallyCompleted?: boolean;
  /** 觸發的人，寫進案件事件。 */
  actorPartyId: string;
  /** 案件事件發生的時間，預設是現在。 */
  now?: Date;
}

/**
 * 退租點交完成後推進案件。條件不成立時什麼都不寫，回傳原因。
 * 案件不在 move_out（例如已經推進過）回 not_in_move_out，不重複推進。
 * 用呼叫端的交易，不開新的交易。
 */
export async function advanceCaseAfterMoveOutInspection(tx: OrgTx, input: AdvanceInput): Promise<AdvanceOutcome> {
  const kase = await getCase(tx, input.caseId);
  if (!kase || kase.kind !== 'lease') return { advanced: false, reason: 'not_applicable' };
  if (kase.state !== 'move_out') return { advanced: false, reason: 'not_in_move_out' };

  const { rows } = await tx.query<{ state: HandoverRecordState }>(
    `SELECT state FROM org.inspection_records WHERE case_id = $1 AND kind = 'move_out' AND state <> 'withdrawn' AND org_id = current_setting('app.org_id', true)`,
    [input.caseId],
  );
  const moveOutRecordState = rows[0]?.state ?? null;
  const facts = {
    caseKind: kase.caseKind,
    businessType: kase.businessType,
    moveOutRecordState,
    certificateCompleted: input.certificateCompleted === true,
    certificateExternallyCompleted: input.certificateExternallyCompleted === true,
    // 已標記視為完成。只登錄催告不算：所定期限必須已屆至，而且出租方標記了
    demandNoticeRecorded: moveOutRecordState === DEEMED_COMPLETED_STATE,
    // 代管案件的業者不能代辦點交、由屋主自己送出的退租點交：不等點交證明（#1603）
    lessorConductedHandover: await moveOutSubmittedByLessor(tx, input.caseId),
  };
  // 案件種類或租賃案件的業務類型不合法時，canAdvanceToSettling 丟 RangeError：資料不一致時不猜，也不放行
  const decision = canAdvanceToSettling(facts);
  if (!decision.ok) return { advanced: false, reason: 'prerequisites_missing', missing: decision.missing };

  const result = await dispatch(tx, input.caseId, caseInputFor(decision.via), { actor: { partyId: input.actorPartyId }, ...(input.now ? { now: input.now } : {}) });
  return result.ok ? { advanced: true, via: decision.via } : { advanced: false, reason: 'rejected' };
}

function caseInputFor(via: SettlingResultVia): CaseInput {
  switch (via) {
    case 'demand_notice':
      return { type: 'advance_after_notice', noticeNote: DEEMED_COMPLETED_CASE_NOTE };
    case 'certificate_external':
      return { type: 'complete_move_out_certificate_external' };
    case 'both_confirmed':
    case 'certificate_completed':
      return { type: 'complete_move_out_inspection' };
  }
}
