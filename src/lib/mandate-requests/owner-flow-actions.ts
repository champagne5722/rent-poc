// 屋主處理申請的動作流程（#1538）：呼叫 API，再重讀申請與選單，最後把「畫面要顯示什麼」交回去。
// 舊的後台申請詳情（OwnerRequestFlow）與屋主連結頁的官方版畫面共用。沒有畫面元件，也沒有 React：重讀由呼叫端傳入，所以能直接測。
// 例外的處理範圍和舊的後台元件相同：動作本身與動作之後的重讀都在 try 裡，丟出例外一律顯示 NETWORK_RETRY_TEXT。

import { confirmDraft, endRequest, NETWORK_RETRY_TEXT, submitRequest, withdrawRequest } from './owner-flow-client';
import type { DraftTranscriptOutcome } from './owner-flow-texts';
import type { OwnerMandateRequest } from '../types';

export interface FlowEffects {
  /** 重讀這份申請。讀不到時不動；斷線時丟出例外。 */
  refreshRequest: () => Promise<void>;
  /** 重讀申請與租賃單位的選單。斷線時丟出例外。 */
  reloadAll: () => Promise<void>;
}

/** 重讀時丟出例外：記一筆，回斷線的固定文字。 */
async function reloadOrNetworkText(reload: () => Promise<void>): Promise<string | null> {
  try {
    await reload();
    return null;
  } catch (error) {
    console.error('申請操作失敗', error);
    return NETWORK_RETRY_TEXT;
  }
}

export type ConfirmFlowResult =
  /** 沒有告知版本：不送。 */
  | { kind: 'skipped' }
  /** 已確認。error 有值表示確認成功、但之後的重讀斷線。 */
  | { kind: 'ok'; unitId: string | undefined; existing: boolean; transcript: DraftTranscriptOutcome; error: string | null }
  | { kind: 'error'; message: string };

export async function confirmDraftFlow(requestId: string, consent: 'agree' | 'decline', version: unknown, effects: FlowEffects): Promise<ConfirmFlowResult> {
  const outcome = await confirmDraft(requestId, consent, version);
  if (!outcome) return { kind: 'skipped' };
  if (outcome.kind === 'stale') {
    // 告知已更新：重新讀申請，畫面換成新的告知，再顯示固定文字。不自動重送
    const failure = await reloadOrNetworkText(effects.refreshRequest);
    return { kind: 'error', message: failure ?? outcome.message };
  }
  if (outcome.kind === 'failed') return { kind: 'error', message: outcome.message };
  const error = await reloadOrNetworkText(effects.reloadAll);
  return { kind: 'ok', unitId: outcome.unitId, existing: outcome.existing, transcript: outcome.transcript, error };
}

export type SubmitFlowResult =
  | { kind: 'ok'; request: OwnerMandateRequest }
  /** reloadNotice：別的視窗改過告知，要重讀告知。clearPicked：物件還沒成立，已選的單位清掉。 */
  | { kind: 'error'; message: string; reloadNotice: boolean; clearPicked: boolean };

export async function submitFlow(requestId: string, unitIds: readonly string[], effects: FlowEffects): Promise<SubmitFlowResult> {
  const outcome = await submitRequest(requestId, unitIds);
  if (outcome.kind === 'ok') return outcome;
  if (outcome.kind === 'notice_required') return { kind: 'error', message: outcome.message, reloadNotice: true, clearPicked: false };
  if (outcome.kind === 'not_established') {
    // 物件還沒成立：重讀進度與選單，已選的單位清掉
    const failure = await reloadOrNetworkText(effects.reloadAll);
    return { kind: 'error', message: failure ?? outcome.message, reloadNotice: false, clearPicked: true };
  }
  return { kind: 'error', message: outcome.message, reloadNotice: false, clearPicked: false };
}

export type ActionFlowResult = { kind: 'ok'; request: OwnerMandateRequest } | { kind: 'error'; message: string };

export async function withdrawFlow(requestId: string): Promise<ActionFlowResult> {
  const outcome = await withdrawRequest(requestId);
  return outcome.kind === 'ok' ? outcome : { kind: 'error', message: outcome.message };
}

export async function endFlow(requestId: string, effects: FlowEffects): Promise<ActionFlowResult> {
  const outcome = await endRequest(requestId);
  if (outcome.kind === 'ok') return outcome;
  const failure = outcome.reload ? await reloadOrNetworkText(effects.refreshRequest) : null;
  // 舊版會同時顯示兩個提示：結束失敗的原因與斷線。這裡只有一個提示位置，所以兩句接在一起，原因不能被蓋掉
  if (!failure) return { kind: 'error', message: outcome.message };
  const reason = outcome.message.endsWith('。') ? outcome.message : `${outcome.message}。`;
  return { kind: 'error', message: `${reason}${failure}` };
}
