// 記錄系統外的書面通知的請求檢查（MIL-259）。純函式，沒有 I/O。route 在開交易前先檢查，格式錯誤時不佔連線。
// JSON 與 multipart 兩種請求長一樣的欄位，multipart 的值都是字串。

import { isValidEffectiveDate } from '../ledger/header';
import { isNoticeMethod, NOTICE_RECORD_NOTE_MAX, type NoticeMethod } from './external-record-types';

export interface ExternalNoticeRequest {
  notifiedOn: string;
  method: NoticeMethod;
  note: string | null;
}

export type ParseExternalNoticeRequestResult = { ok: true; value: ExternalNoticeRequest } | { ok: false; error: string };

export function parseExternalNoticeRequest(raw: unknown): ParseExternalNoticeRequestResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: '請求內容不合法' };
  const body = raw as Record<string, unknown>;

  if (typeof body.notifiedOn !== 'string' || !isValidEffectiveDate(body.notifiedOn)) {
    return { ok: false, error: '通知日期必須是存在的日期（YYYY-MM-DD）' };
  }
  if (!isNoticeMethod(body.method)) return { ok: false, error: '請選擇通知方式' };

  let note: string | null = null;
  if (body.note !== undefined && body.note !== null && body.note !== '') {
    if (typeof body.note !== 'string') return { ok: false, error: '備註必須是文字' };
    const trimmed = body.note.trim();
    if ([...trimmed].length > NOTICE_RECORD_NOTE_MAX) return { ok: false, error: `備註不得超過 ${NOTICE_RECORD_NOTE_MAX} 字` };
    note = trimmed === '' ? null : trimmed;
  }
  return { ok: true, value: { notifiedOn: body.notifiedOn, method: body.method, note } };
}
