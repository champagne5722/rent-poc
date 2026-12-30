import { dispatch, getCase } from '../case-store';
import type { CaseInput, CaseRuleFacts } from '../cases';
import type { OrgTx } from '../pg/with-tx';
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
// - 出租方標記視為完成（markDeemedCompleted）：催告路徑，任何案件種類都能推進。
// - MIL-138 段二：點交證明全員完成之後，呼叫 advanceCaseAfterMoveOutInspection(tx, { caseId, certificateCompleted: true })。
// - 發起退租之後（startMoveOut）與「重新檢查」（reevaluateMoveOut）：前提在案件不是退租中時就已經成立的案件，
//   原本只在前提成立的那一刻評估一次，之後永遠卡在退租中（#1720）。所以前提一律從資料庫讀，任何時候重新評估，答案都相同。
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
  /** 觸發的人，寫進案件事件。系統排程觸發時是 null。 */
  actorPartyId: string | null;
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
  // 點交證明的兩個前提也從資料庫讀（#1720）：呼叫端傳的旗標只代表「剛剛發生」，重新評估時沒有人傳
  const stored = await storedCertificateFacts(tx, input.caseId);
  const facts = {
    ...moveOutRuleFactsOf(kase),
    moveOutRecordState,
    certificateCompleted: input.certificateCompleted === true || stored.completed,
    certificateExternallyCompleted: input.certificateExternallyCompleted === true || stored.external,
    // 已標記視為完成。只登錄催告不算：所定期限必須已屆至，而且出租方標記了
    demandNoticeRecorded: moveOutRecordState === DEEMED_COMPLETED_STATE,
  };
  // 案件種類或租賃案件的業務類型不合法時，canAdvanceToSettling 丟 RangeError：資料不一致時不猜，也不放行
  const decision = canAdvanceToSettling(facts);
  if (!decision.ok) return { advanced: false, reason: 'prerequisites_missing', missing: decision.missing };

  const result = await dispatch(tx, input.caseId, caseInputFor(decision.via), { actor: input.actorPartyId === null ? undefined : { partyId: input.actorPartyId }, ...(input.now ? { now: input.now } : {}) });
  return result.ok ? { advanced: true, via: decision.via } : { advanced: false, reason: 'rejected' };
}

/**
 * 這件案件的退租現在照哪一種規則走：雙方確認就進結算中，還是要等點交證明。退租推進的判斷只從這一處取。
 *
 * 給 #1718（#1594，委託結束後由屋主接手）：它的 migration 0570 保留案件原始的業務類型，另記現在的經手方式（handled_as）。
 * 屋主接手之後要照「現在的經手方式」判斷（接手後是自管：雙方確認即完成，不再要求業者的點交證明），不照原始的業務類型。
 * 併入時只改這個函式，改成 handled_as 優先；要一起加的測試寫在 PR #1740「合併後必須一起檢查的地方」。
 * 誰能按「重新檢查」等寫入的操作，則統一由 route-support.ts 的 inHostOrgTx 判斷（盲審必改 5，PR #1740）。
 */
export function moveOutRuleFactsOf(kase: Pick<CaseRuleFacts, 'caseKind' | 'businessType'>): CaseRuleFacts {
  return { caseKind: kase.caseKind, businessType: kase.businessType };
}

/** 還有效（沒撤回）的那一筆退租點交：點交證明有沒有全員簽完，有沒有記錄在系統外完成。 */
async function storedCertificateFacts(tx: OrgTx, caseId: string): Promise<{ completed: boolean; external: boolean }> {
  const { rows } = await tx.query<{ completed: boolean; external: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM org.inspection_certificates c
                     WHERE c.inspection_id = r.id AND c.org_id = r.org_id AND c.state = 'completed') AS completed,
            EXISTS (SELECT 1 FROM org.inspection_external_completions x
                     WHERE x.inspection_id = r.id AND x.org_id = r.org_id) AS external
       FROM org.inspection_records r
      WHERE r.case_id = $1 AND r.kind = 'move_out' AND r.state <> 'withdrawn' AND r.org_id = current_setting('app.org_id', true)`,
    [caseId],
  );
  return rows[0] ?? { completed: false, external: false };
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
