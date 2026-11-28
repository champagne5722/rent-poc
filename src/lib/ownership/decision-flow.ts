// 審核台「送出判定」的流程（MIL-225 畫面段 U1）。純函式加注入的 fetcher，沒有 React，沒有全域狀態。
//
// 流程：表單驗證通過 -> 打預覽 route -> 確認的步驟顯示結果 -> 營運者確認 -> 打判定 route。
//   預覽失敗時不送出判定。
//   結果是所有權變更時，判定帶 confirm_ownership_change: true，其他結果不帶這個欄位。
//   判定回 409 ownership_change_unconfirmed 時（預覽之後資料變了），重新打預覽並回到確認的步驟。
//   判定的回應與預覽不同時，畫面顯示實際的結果，不顯示預覽的文字。
// 元件只管畫面與焦點，這裡的函式有單元測試（decision-flow.test.ts）。
import { HELD_MESSAGE } from './messages';
import {
  DECISION_RESULT_TEXT,
  OUTCOME_DIFFERS_TEXT,
  expectedDecisionOutcome,
  needsOwnershipChangeConfirm,
  parsePreviewResponse,
  type DecisionOutcome,
  type OutcomePreviewView,
} from './outcome-display';
import { rosterErrorFromApi, type RosterFormError } from './roster-form';
import type { CheckFormField } from './forms';
import type { RosterInput } from './roster';

/** 判定與預覽共用的欄位（判定另外多 reason 與 confirm_ownership_change）。 */
export type DecisionCore = { key_match: boolean; holder_match: boolean } & ({ roster: RosterInput } | { holder_masked: string });

/** 兩項都相符時帶所有權部，否則帶遮罩的登記名義人。 */
export function buildDecisionCore(input: { keyMatch: boolean; holderMatch: boolean; roster: RosterInput | null; holderMasked: string }): DecisionCore {
  const flags = { key_match: input.keyMatch, holder_match: input.holderMatch };
  return input.roster ? { ...flags, roster: input.roster } : { ...flags, holder_masked: input.holderMasked };
}

/** 預覽的 body：與判定相同，不帶 reason，也不帶 confirm_ownership_change。 */
export function previewBody(core: DecisionCore): DecisionCore {
  return core;
}

/** 判定的 body。只有所有權變更才帶 confirm_ownership_change。 */
export function decisionBody(core: DecisionCore, reason: string, preview: OutcomePreviewView): Record<string, unknown> {
  return {
    ...core,
    reason,
    ...(needsOwnershipChangeConfirm(preview.outcome) ? { confirm_ownership_change: true } : {}),
  };
}

export const OWNERSHIP_CHANGE_UNCONFIRMED_CODE = 'ownership_change_unconfirmed';

const DECISION_FIELDS: readonly CheckFormField[] = ['keyMatch', 'holderMatch', 'holderMasked', 'reason'];

interface ApiErrorBody {
  error?: string;
  field?: string;
  code?: string;
  row_index?: number;
}

/** 預覽或判定失敗的分類。畫面依 kind 決定錯誤顯示在哪裡。 */
export type ApiFailure =
  | { kind: 'roster'; error: RosterFormError }
  | { kind: 'field'; field: CheckFormField; message: string }
  | { kind: 'resolved'; message: string }
  | { kind: 'forbidden'; message: string }
  | { kind: 'not_found'; message: string }
  | { kind: 'other'; message: string };

export const NETWORK_ERROR_MESSAGE = '網路發生問題。請檢查連線後再送出一次。';
const FORBIDDEN_MESSAGE = '只有平台營運者身分能判定。請從右上角切換身分後再試。';
const NOT_FOUND_MESSAGE = '找不到這個審核項目。請回審核台確認項目還在。';

/** HTTP 錯誤轉成分類。action 決定沒有錯誤文字時的預設說法。 */
export function classifyFailure(status: number, json: ApiErrorBody, action: 'preview' | 'decision'): ApiFailure {
  const roster = status === 400 ? rosterErrorFromApi(json) : null;
  if (roster) return { kind: 'roster', error: roster };
  const field = DECISION_FIELDS.find((f) => f === json.field);
  if (status === 400 && field) return { kind: 'field', field, message: json.error ?? '欄位有誤，請修正後再送出' };
  if (status === 409) return { kind: 'resolved', message: `${json.error ?? '這個項目已經判定過'}。畫面已更新為最新狀態。` };
  if (status === 401 || status === 403) return { kind: 'forbidden', message: FORBIDDEN_MESSAGE };
  if (status === 404) return { kind: 'not_found', message: NOT_FOUND_MESSAGE };
  return { kind: 'other', message: `${json.error ?? (action === 'preview' ? '預覽失敗' : '判定失敗')}。請稍後再送出一次。` };
}

const networkFailure: ApiFailure = { kind: 'other', message: NETWORK_ERROR_MESSAGE };

const postJson = (fetcher: typeof fetch, url: string, body: unknown) =>
  fetcher(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const itemUrl = (itemId: string, tail: 'preview' | 'decision') => `/api/desk/ownership/${encodeURIComponent(itemId)}/${tail}`;

const readJson = async (res: Response): Promise<unknown> => res.json().catch(() => ({}));

export type PreviewResult = { kind: 'ok'; preview: OutcomePreviewView } | { kind: 'failure'; failure: ApiFailure };

/** 打預覽 route。失敗時不送出判定。 */
export async function fetchPreview(fetcher: typeof fetch, itemId: string, core: DecisionCore): Promise<PreviewResult> {
  let res: Response;
  try {
    res = await postJson(fetcher, itemUrl(itemId, 'preview'), previewBody(core));
  } catch {
    return { kind: 'failure', failure: networkFailure };
  }
  const json = await readJson(res);
  if (!res.ok) return { kind: 'failure', failure: classifyFailure(res.status, json as ApiErrorBody, 'preview') };
  const preview = parsePreviewResponse(json);
  if (!preview) return { kind: 'failure', failure: { kind: 'other', message: '預覽的結果無法辨識。請稍後再送出一次。' } };
  return { kind: 'ok', preview };
}

export type DecisionResult =
  | { kind: 'recorded'; actual: DecisionOutcome; serverMessage: string | null }
  | { kind: 'unconfirmed' }
  | { kind: 'failure'; failure: ApiFailure };

const DECISION_OUTCOMES: readonly DecisionOutcome[] = ['verified', 'failed', 'held'];

/** 打判定 route。結果是所有權變更時帶 confirm_ownership_change。 */
export async function sendDecision(
  fetcher: typeof fetch,
  itemId: string,
  core: DecisionCore,
  reason: string,
  preview: OutcomePreviewView,
): Promise<DecisionResult> {
  let res: Response;
  try {
    res = await postJson(fetcher, itemUrl(itemId, 'decision'), decisionBody(core, reason, preview));
  } catch {
    return { kind: 'failure', failure: networkFailure };
  }
  const json = (await readJson(res)) as { data?: { outcome?: string; message?: string } } & ApiErrorBody;
  if (res.ok) {
    const actual = DECISION_OUTCOMES.find((o) => o === json.data?.outcome);
    if (!actual) return { kind: 'failure', failure: { kind: 'resolved', message: '判定的結果無法辨識。畫面已更新為最新狀態，請確認判定結果。' } };
    return { kind: 'recorded', actual, serverMessage: typeof json.data?.message === 'string' ? json.data.message : null };
  }
  if (res.status === 409 && json.code === OWNERSHIP_CHANGE_UNCONFIRMED_CODE) return { kind: 'unconfirmed' };
  return { kind: 'failure', failure: classifyFailure(res.status, json, 'decision') };
}

export type ConfirmResult =
  | { kind: 'needs_check' }
  | { kind: 'recorded'; report: DecisionReport }
  | { kind: 'repreview'; preview: OutcomePreviewView }
  | { kind: 'failure'; failure: ApiFailure };

/**
 * 營運者在確認的步驟按下確認。
 * 所有權變更沒勾核取方塊時不送出。判定回 409 ownership_change_unconfirmed 時重新打預覽，回到確認的步驟。
 */
export async function confirmDecision(input: {
  fetcher: typeof fetch;
  itemId: string;
  core: DecisionCore;
  reason: string;
  preview: OutcomePreviewView;
  ownershipChangeChecked: boolean;
}): Promise<ConfirmResult> {
  const { fetcher, itemId, core, reason, preview } = input;
  if (needsOwnershipChangeConfirm(preview.outcome) && !input.ownershipChangeChecked) return { kind: 'needs_check' };
  const decision = await sendDecision(fetcher, itemId, core, reason, preview);
  if (decision.kind === 'recorded') return { kind: 'recorded', report: reportDecision(preview, decision.actual, decision.serverMessage) };
  if (decision.kind === 'failure') return decision;
  const again = await fetchPreview(fetcher, itemId, core);
  return again.kind === 'ok' ? { kind: 'repreview', preview: again.preview } : again;
}

/** 判定送出後給營運者看的結果。 */
export interface DecisionReport {
  level: 'success' | 'info' | 'warning';
  text: string;
  /** 通過或不通過回審核台。個案或與預覽不同時留在這一頁，畫面更新成最新狀態。 */
  next: 'desk' | 'refresh';
  /** 實際結果與預覽不同。 */
  differs: boolean;
}

/**
 * 判定回應轉成畫面的結果。
 * 與預覽相同時用判定本身的固定文字。不同時只顯示實際結果的文字，不顯示預覽的文字。
 */
export function reportDecision(preview: OutcomePreviewView, actual: DecisionOutcome, serverMessage: string | null): DecisionReport {
  const differs = expectedDecisionOutcome(preview.outcome) !== actual;
  const text = actual === 'held' ? (serverMessage ?? HELD_MESSAGE) : DECISION_RESULT_TEXT[actual];
  if (differs) return { level: 'warning', text: `${OUTCOME_DIFFERS_TEXT}${text}`, next: 'refresh', differs };
  if (actual === 'held') return { level: 'info', text, next: 'refresh', differs };
  return { level: 'success', text, next: 'desk', differs };
}
