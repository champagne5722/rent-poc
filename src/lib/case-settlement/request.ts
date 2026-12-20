// 記錄系統外結算的請求檢查（MIL-243）。純函式，沒有 I/O。route 在開交易前先檢查，格式錯誤時不佔連線。
// JSON 與 multipart 兩種請求長一樣的欄位，multipart 的值都是字串。

import { isValidEffectiveDate } from '../ledger/header';
import { SETTLEMENT_METHODS, SETTLEMENT_NOTE_MAX, UNSETTLED_REASON_MAX, type SettlementMethod } from './types';

export interface SettlementRequest {
  settledOn: string;
  note: string;
  method: SettlementMethod;
  /** 未結原因，去掉前後空白。沒有填或只有空白是 null。押金餘額不是 0 時必填，由資料函式判定。 */
  unsettledReason: string | null;
}

export type ParseSettlementRequestResult = { ok: true; value: SettlementRequest } | { ok: false; error: string };

export function parseSettlementRequest(raw: unknown): ParseSettlementRequestResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: '請求內容不合法' };
  const body = raw as Record<string, unknown>;

  if (typeof body.settledOn !== 'string' || !isValidEffectiveDate(body.settledOn)) {
    return { ok: false, error: '結算日必須是存在的日期（YYYY-MM-DD）' };
  }
  if (typeof body.note !== 'string') return { ok: false, error: '請填備註' };
  const note = body.note.trim();
  const length = [...note].length;
  if (length < 1 || length > SETTLEMENT_NOTE_MAX) return { ok: false, error: `備註必須是 1 到 ${SETTLEMENT_NOTE_MAX} 字` };

  const method = body.method ?? 'external';
  if (typeof method !== 'string' || !(SETTLEMENT_METHODS as readonly string[]).includes(method)) {
    return { ok: false, error: '結算方式不合法' };
  }
  let unsettledReason: string | null = null;
  if (body.unsettledReason !== undefined && body.unsettledReason !== null) {
    if (typeof body.unsettledReason !== 'string') return { ok: false, error: '未結原因必須是文字' };
    const trimmed = body.unsettledReason.trim();
    if ([...trimmed].length > UNSETTLED_REASON_MAX) return { ok: false, error: `未結原因不能超過 ${UNSETTLED_REASON_MAX} 個字` };
    unsettledReason = trimmed === '' ? null : trimmed;
  }
  return { ok: true, value: { settledOn: body.settledOn, note, method: method as SettlementMethod, unsettledReason } };
}
