// 記錄點交證明在系統外完成的請求檢查（MIL-254）。純函式，沒有 I/O。route 在開交易前先檢查，格式錯誤時不佔連線。
// JSON 與 multipart 兩種請求長一樣的欄位，multipart 的值都是字串。

import { isValidEffectiveDate } from '../ledger/header';
import { EXTERNAL_COMPLETION_NOTE_MAX } from './types';

export interface ExternalCompletionRequest {
  completedOn: string;
  note: string;
}

export type ParseExternalCompletionRequestResult = { ok: true; value: ExternalCompletionRequest } | { ok: false; error: string };

export function parseExternalCompletionRequest(raw: unknown): ParseExternalCompletionRequestResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: '請求內容不合法' };
  const body = raw as Record<string, unknown>;

  if (typeof body.completedOn !== 'string' || !isValidEffectiveDate(body.completedOn)) {
    return { ok: false, error: '完成日期必須是存在的日期（YYYY-MM-DD）' };
  }
  if (typeof body.note !== 'string') return { ok: false, error: '請填備註' };
  const note = body.note.trim();
  const length = [...note].length;
  if (length < 1 || length > EXTERNAL_COMPLETION_NOTE_MAX) return { ok: false, error: `備註必須是 1 到 ${EXTERNAL_COMPLETION_NOTE_MAX} 字` };
  return { ok: true, value: { completedOn: body.completedOn, note } };
}
