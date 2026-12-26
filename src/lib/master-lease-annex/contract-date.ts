// 包租契約書與三份附件印的簽約日（#1315）。純函式，client 端也能引用。
//
// 範本 v5 起：
// - 線上簽署：簽約日是租賃雙方完成電子簽署之日。契約在送簽前就定稿，印不出那一天，所以寫「租賃雙方完成電子簽署之日」，不印業者填的日期。
// - 紙本簽署：業者填立約日（fields.contractDate），契約書、附件一、附件二、附件三印同一天。
// - 還沒選簽署方式：不要求立約日；PDF 預覽先用線上的寫法，畫面寫「選好簽署方式後才會顯示」。
// 依據：包租公告第二十二點「本契約自簽約日起生效」。電子簽署時哪一天算簽約日法律沒有明文，主控的決定見 #845 的留言（issuecomment-7951407343）。
// 範本 v4 以下維持原本的寫法（contractDatePrintOf 回 null，呼叫端走舊路徑），已建立的合約內容與版面不變（ADR-0005）。

import { rocDate } from '../official-forms';
import { isCalendarDate } from '../review-period';
import type { TemplateBinding } from '../types';
import type { AnnexSigningMethod } from './types';

/** 包租契約書範本從這個版本起，簽約日依簽署方式（#1315）。 */
export const CONTRACT_DATE_RULE_SINCE_VERSION = 5;

/** 線上簽署的簽約日。 */
export const ELECTRONIC_CONTRACT_DAY = '租賃雙方完成電子簽署之日';

/**
 * 契約與附件上印的簽約日：線上是電子簽署完成之日，紙本是業者填的立約日（沒填是 null，印底線）。
 * undecided 是草稿還沒選簽署方式：只給畫面用，寫法還沒定。PDF 預覽另用線上的寫法（呼叫端傳 online）。
 */
export type ContractDatePrint = { kind: 'electronic' } | { kind: 'date'; date: string | null } | { kind: 'undecided' };

/** 還沒選簽署方式時，畫面上簽署欄的說明（#1137）。 */
export const UNDECIDED_SIGNING_DATE_NOTE = '簽章日期的寫法，選好簽署方式後才會顯示。';

/** 還沒選簽署方式時，畫面上本文日期處的說明（#1315）。 */
export const UNDECIDED_CONTRACT_DAY = '（簽約日的寫法，選好簽署方式後才會顯示）';

/** 附件二要填立約日卻沒填時，送簽擋下的訊息。畫面的過濾（contract-draft/send-blockers.ts）用同一句比對。 */
export const CONTRACT_DATE_REQUIRED_MESSAGE = '請先填包租契約書的立約日';

type DatedBinding = TemplateBinding & { contractDate?: string };

/** 這份包租合約是否套用 v5 的簽約日規則。 */
export function usesContractDateRule(binding: TemplateBinding): boolean {
  // 同 contract-clauses 的 boundTemplateVersion：沒有綁版本是 v1。不引用它，附件的模組才不會帶進條文庫
  return (binding.templateVersion ?? 1) >= CONTRACT_DATE_RULE_SINCE_VERSION;
}

/**
 * 這份包租合約印的簽約日。v4 以下回 null：呼叫端照舊印立約日。
 * @param signingMethod 合約的簽署方式。還沒選（null 或沒有帶）回 undecided；PDF 預覽要線上的寫法時傳 online。
 */
export function contractDatePrintOf(fields: DatedBinding, signingMethod: AnnexSigningMethod | null | undefined): ContractDatePrint | null {
  if (!usesContractDateRule(fields)) return null;
  if (signingMethod === null || signingMethod === undefined) return { kind: 'undecided' };
  if (signingMethod === 'online') return { kind: 'electronic' };
  return { kind: 'date', date: isCalendarDate(fields.contractDate) ? fields.contractDate : null };
}

/**
 * 送簽前要不要填立約日。v4 以下一律要填（舊規則）；v5 起只有紙本要填。
 * 還沒選簽署方式（null 或沒有帶）時不要求（#1137）。
 */
export function requiresContractDate(binding: TemplateBinding, signingMethod: AnnexSigningMethod | null | undefined): boolean {
  if (!usesContractDateRule(binding)) return true;
  return signingMethod === 'paper';
}

/** 本文裡的日期：附件二、附件三「並於＿簽訂住宅包租契約書在案」。 */
export function contractDayText(print: ContractDatePrint): string {
  if (print.kind === 'undecided') return UNDECIDED_CONTRACT_DAY;
  return print.kind === 'electronic' ? ELECTRONIC_CONTRACT_DAY : `民國${rocDate(print.date)}`;
}

/** 契約書簽署欄最後一行。 */
export function contractDateLine(print: ContractDatePrint): string {
  if (print.kind === 'undecided') return UNDECIDED_SIGNING_DATE_NOTE;
  return print.kind === 'electronic' ? `中華民國　簽約日以${ELECTRONIC_CONTRACT_DAY}為準` : `中華民國${rocDate(print.date)}`;
}

/** 附件一簽署欄的日期句。官方是「簽章日期：＿年＿月＿日」。 */
export function conditionAnnexSigningLine(print: ContractDatePrint): string {
  if (print.kind === 'undecided') return UNDECIDED_SIGNING_DATE_NOTE;
  return print.kind === 'electronic' ? `簽章日期：以${ELECTRONIC_CONTRACT_DAY}（簽約日）為準` : `簽章日期：${rocDate(print.date)}`;
}

/** 包租契約的附件二、附件三，出租人簽署欄的日期句。轉租契約的附件三不用這一句（operator-repair.ts 的 SIGNING_DATE）。官方是「中華民國＿年＿月＿日」。 */
export function confirmationLetterSigningDateLine(print: ContractDatePrint): string {
  if (print.kind === 'undecided') return UNDECIDED_SIGNING_DATE_NOTE;
  return print.kind === 'electronic' ? `中華民國　簽署日期以${ELECTRONIC_CONTRACT_DAY}（簽約日）為準` : `中華民國${rocDate(print.date)}`;
}
