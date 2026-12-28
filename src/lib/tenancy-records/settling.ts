// 推進到押金結算（settling）的前提檢查（MIL-136、ADR-0016 決議 6、ADR-0051 決議 4、5）。
// 純函式，沒有 I/O。推進動作本身屬案件狀態機（src/lib/cases/）。
// 這裡不檢查案件是否在 move_out，也不看時間。

import { caseRuleVariantOf, type CaseRuleFacts, type CaseRuleVariant } from '../cases';
import { handoverConfirmations, type HandoverRecordState } from './handover-record';

export interface SettlingFacts extends CaseRuleFacts {
  /** 退租點交紀錄的狀態。還沒建立是 null。 */
  moveOutRecordState: HandoverRecordState | null;
  /** 租賃代管與轉租案件的點交證明是否已全員完成簽署。只有租賃自管案件不適用。 */
  certificateCompleted: boolean;
  /**
   * 業者已記錄點交證明在系統外完成（MIL-254）。線上的證明簽不成時的出口，兩種完成方式下游相同。
   * 只對要等點交證明的案件有意義。平台只記錄業者說的事實，不判斷證明的效力。可省略，省略視為沒有。
   */
  certificateExternallyCompleted?: boolean;
  /**
   * 出租方是否已依催告標記退租點交視為完成（MIL-136）。只登錄催告不算：催告的所定期限必須已屆至，
   * 並由出租方標記。系統只記錄，不判定期限是否相當，也不判定法律效果。
   */
  demandNoticeRecorded: boolean;
  /**
   * 租賃代管案件的退租點交是屋主自己送出的（#1603）：業者不能代辦點交時，點交由屋主做。
   * 這時不等點交證明，和租賃自管相同，雙方確認就推進。可省略，省略視為業者做的點交。
   */
  lessorConductedHandover?: boolean;
}

export type SettlingPrerequisite =
  | 'move_out_record_missing'
  | 'lessor_unconfirmed'
  | 'lessee_unconfirmed'
  | 'certificate_incomplete';

export type SettlingResult =
  | { ok: true; via: 'both_confirmed' | 'certificate_completed' | 'certificate_external' | 'demand_notice' }
  /** missing 列出主要路徑缺的前提。登錄催告是另一條路，隨時可用，所以不列在 missing。 */
  | { ok: false; missing: SettlingPrerequisite[] };

/**
 * 退租點交確認後，案件要不要等點交證明完成才推進。租賃代管、包租與轉租案件要等，租賃自管案件不用。
 * 依據：租賃住宅市場發展及管理條例第 32 條第 1 項第 4 款，屋況與附屬設備點交證明文件要專任管理人員簽章，
 * 代管業務與包租業務都適用（罰則第 38 條第 4 款）。調研：docs/research/repair-inspection-registry-law.md 第 3 題。
 * 這個判斷與 isManagerOperated（簽章分流、社宅旗標、退還證明）分開：包租案件在那些用途維持原本的規則。
 */
export function moveOutAwaitsCertificate(variant: CaseRuleVariant): boolean {
  return variant === 'lease_managed' || variant === 'master_lease' || variant === 'sublease';
}

/**
 * （demand_notice 路徑對應 `demandNoticeRecorded`：已標記視為完成，不是單純登錄催告。）
 * 租賃自管案件：雙方已確認。
 * 租賃代管、包租與轉租案件：點交證明已完成（線上簽完），或業者記錄在系統外完成。兩者擇一，下游相同。任一種都能改走已標記視為完成。
 * 例外：租賃代管案件的退租點交由屋主自己送出時（lessorConductedHandover），比照租賃自管，雙方已確認就推進。
 * 主要路徑與催告同時成立時，回報主要路徑。案件種類或業務類型不合法時丟 RangeError。
 */
export function canAdvanceToSettling(facts: SettlingFacts): SettlingResult {
  const variant = caseRuleVariantOf(facts);
  // 點交證明是業者執行點交業務的文件，由業者的專任管理人員簽章（條例第 32 條第 1 項第 4 款）。
  // 代管業者沒有代辦點交、由屋主自己點交時，沒有業者的文件可以簽，所以不等它
  const awaitsCertificate = moveOutAwaitsCertificate(variant) && !(variant === 'lease_managed' && facts.lessorConductedHandover === true);
  const missing: SettlingPrerequisite[] = [];

  if (!awaitsCertificate) {
    if (facts.moveOutRecordState === null) {
      missing.push('move_out_record_missing');
    } else {
      const confirmations = handoverConfirmations(facts.moveOutRecordState);
      if (!confirmations.lessor) missing.push('lessor_unconfirmed');
      if (!confirmations.lessee) missing.push('lessee_unconfirmed');
    }
    if (missing.length === 0) return { ok: true, via: 'both_confirmed' };
  } else {
    if (facts.certificateCompleted) return { ok: true, via: 'certificate_completed' };
    if (facts.certificateExternallyCompleted === true) return { ok: true, via: 'certificate_external' };
    missing.push('certificate_incomplete');
  }

  if (facts.demandNoticeRecorded) return { ok: true, via: 'demand_notice' };
  return { ok: false, missing };
}
