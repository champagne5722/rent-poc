// 轉租合約對包租案件的有效性規則（MIL-211 資料段二甲，ADR-0030 決議 5）。純函式，沒有 I/O，沒有讀系統時鐘。
//
// 用在三個地方：轉租合約送簽前（和送簽預覽）、複製轉租草稿、包租到期的計時器。三處用同一份規則，結果一致。
//
// 規則：
// 1. 轉租案件連到的包租案件必須有效：同組織、案件生效中而且租期的最後一天（term_end）還沒過。
//    「生效中」由 src/lib/case-model 的 isCaseInForce 判斷：必要的文件全部完成，案件才會生效（ADR-0112 決議 4）。
//    任何一項不符，原因都是 no_valid_master_lease，而且回應相同。
// 2. 轉租的租期必須在包租的租期之內（條例第 9 條：轉租要出租人同意，同意的範圍是包租期間）。
// 3. 到期用 term_end 判定：台北日期小於或等於 term_end 仍有效，隔天起無效。與委託管理的 validUntil（含當日）一致。
//    今天的日期由呼叫端傳入，這裡不讀系統時鐘。

import { caseModel, type CaseState } from '../case-model';

export type MasterLeaseProblemCode = 'no_valid_master_lease' | 'sublease_exceeds_master_period' | 'no_sublease_consent';

export const NO_VALID_MASTER_LEASE_MESSAGE =
  '轉租案件必須連到有效的包租案件。包租案件必須是生效中，而且租期還沒有屆滿';
export const SUBLEASE_EXCEEDS_MASTER_PERIOD_MESSAGE = '轉租的租賃期間不得超出包租合約的租賃期間';
export const NO_SUBLEASE_CONSENT_MESSAGE = '包租案件沒有有效的轉租同意。出租人簽完附件二（轉租同意確認書）後才能轉租';

/** 包租案件的事實。找不到、別的組織、沒有連結的情況，呼叫端傳 null，不要編造欄位。 */
export interface MasterLeaseValidityFacts {
  /** 案件狀態。 */
  state: CaseState;
  /** 包租合約的租期起迄（YYYY-MM-DD）。沒有填時是 null，視為無效。 */
  leaseStart: string | null;
  leaseEnd: string | null;
}

/** 轉租合約的租期。尚未填時是 null，不判斷是否超出（必填欄位由別的檢查擋）。 */
export interface SubleaseTermFacts {
  startDate: string | null;
  endDate: string | null;
}

export interface MasterLeaseProblem {
  code: MasterLeaseProblemCode;
  message: string;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** 格式合格的 YYYY-MM-DD，其他一律 null。字串比較就是日期比較。 */
export function normalizeDate(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? null : value;
}

/**
 * 包租租期的最後一天（含）已經過了（MIL-257，屋主記錄包租案件結束的條件）。today 是台北日期。
 * 沒填或格式不合回 false（未過，擋下），屋主不能在不知道租期的情況下結束案件。不要用 `!masterLeaseInForce` 判斷這件事：
 * 沒填租期的包租案件也是無效，會讓它被放行。
 */
export function masterLeaseTermEnded(leaseEnd: string | null, today: string): boolean {
  const end = normalizeDate(leaseEnd);
  return end !== null && today > end;
}

/** 包租案件目前有效：生效中、租期有填而且還沒屆滿。today 是台北日期。 */
export function masterLeaseInForce(master: MasterLeaseValidityFacts | null, today: string): master is MasterLeaseValidityFacts {
  return (
    master !== null &&
    normalizeDate(master.leaseStart) !== null &&
    caseModel.isCaseInForce({ caseKind: 'master_lease', state: master.state, termEnd: normalizeDate(master.leaseEnd) }, new Date(`${today}T12:00:00+08:00`))
  );
}

/**
 * 轉租合約對包租案件的問題。沒有問題回 null。包租無效時只回 no_valid_master_lease，不再比對期間。
 * 轉租的租期有填才比對：起日早於包租起日，或迄日晚於包租迄日，都算超出。
 */
export function masterLeaseProblem(
  master: MasterLeaseValidityFacts | null,
  sublease: SubleaseTermFacts,
  today: string,
): MasterLeaseProblem | null {
  if (!masterLeaseInForce(master, today)) return { code: 'no_valid_master_lease', message: NO_VALID_MASTER_LEASE_MESSAGE };
  const start = normalizeDate(sublease.startDate);
  const end = normalizeDate(sublease.endDate);
  const masterStart = normalizeDate(master.leaseStart)!;
  const masterEnd = normalizeDate(master.leaseEnd)!;
  if ((start !== null && start < masterStart) || (end !== null && end > masterEnd)) {
    return { code: 'sublease_exceeds_master_period', message: SUBLEASE_EXCEEDS_MASTER_PERIOD_MESSAGE };
  }
  return null;
}

/** 給送簽前檢查的事實：轉租合約的租期，加上轉租案件連到的包租案件。 */
export interface SubleaseMasterLeaseFacts {
  /** 找不到、別的組織、沒有連結：null。 */
  master: MasterLeaseValidityFacts | null;
  sublease: SubleaseTermFacts;
  /**
   * 這件包租案件在主辦組織有有效的「轉租同意」出租權源（`org.leasing_authorities`，附件二完成時登錄，#855 丙段）。
   * 包租案件離開生效中時權源同時失效，取消退租時重新登錄（#1455）。
   */
  subleaseConsent: boolean;
}

/**
 * 轉租送簽的包租問題：包租無效或租期超出時回那一項；包租有效但沒有轉租同意的權源時回 no_sublease_consent
 * （條例第 9 條，ADR-0112 決議 5）。沒有問題回 null。
 */
export function subleaseSendProblem(facts: SubleaseMasterLeaseFacts, today: string): MasterLeaseProblem | null {
  const problem = masterLeaseProblem(facts.master, facts.sublease, today);
  if (problem) return problem;
  return facts.subleaseConsent ? null : { code: 'no_sublease_consent', message: NO_SUBLEASE_CONSENT_MESSAGE };
}
