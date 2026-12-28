import { isValidEffectiveDate } from '../ledger/header';
import { NOTICE_GIVERS, NOTICE_METHODS, NOTICE_REASON_MAX, TERMINATION_BASES, TERMINATION_CAUSES, giversOf, type NoticeInput } from './rules';

// 登記與更正終止通知的請求檢查（#1603）。純函式，只檢查格式；日期、依據與契約的約定由 decideNotice 依案件判斷。
// multipart 的值都是字串，空字串當成沒有填。

export type ParsedNotice<T> = { ok: true; value: T } | { ok: false; message: string };

const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });
const filled = (value: unknown): unknown => (typeof value === 'string' && value.trim() === '' ? undefined : (value ?? undefined));
const oneOf = <T extends string>(values: readonly T[], value: unknown): T | null => (values as readonly unknown[]).includes(value) ? (value as T) : null;

function text(value: unknown, label: string): ParsedNotice<string> {
  const raw = filled(value);
  if (typeof raw !== 'string') return fail(`請填${label}`);
  const trimmed = raw.trim();
  return [...trimmed].length > NOTICE_REASON_MAX ? fail(`${label}不能超過 ${NOTICE_REASON_MAX} 個字`) : { ok: true, value: trimmed };
}

export function parseNoticeRequest(raw: unknown): ParsedNotice<NoticeInput> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('請求內容不合法');
  const body = raw as Record<string, unknown>;

  const basis = oneOf(TERMINATION_BASES, body.basis);
  if (!basis) return fail('請選終止的依據');
  // 只有約定得任意終止是任一方都能通知，其他依據由依據決定是誰
  const givers = giversOf(basis);
  const givenBy = filled(body.givenBy) === undefined && givers.length === 1 ? givers[0] : oneOf(NOTICE_GIVERS, body.givenBy);
  if (!givenBy) return fail('請選是誰通知終止');
  const cause = filled(body.cause) === undefined ? null : oneOf(TERMINATION_CAUSES, body.cause);
  if (cause === null && filled(body.cause) !== undefined) return fail('終止的事由不合法');
  const method = oneOf(NOTICE_METHODS, body.method);
  if (!method) return fail('請選送達的方式：郵寄、Email，或當面交付而且對方簽收');

  const dates: Record<'noticedOn' | 'servedOn' | 'terminationDate', string> = { noticedOn: '', servedOn: '', terminationDate: '' };
  for (const [key, label] of [['noticedOn', '通知日'], ['servedOn', '送達日'], ['terminationDate', '終止日']] as const) {
    const value = body[key];
    if (typeof value !== 'string' || !isValidEffectiveDate(value)) return fail(`請填${label}（YYYY-MM-DD）`);
    dates[key] = value;
  }
  const demand: Record<'demandNoticedOn' | 'demandDeadlineOn', string | null> = { demandNoticedOn: null, demandDeadlineOn: null };
  for (const [key, label] of [['demandNoticedOn', '催告日'], ['demandDeadlineOn', '催告的期限']] as const) {
    const value = filled(body[key]);
    if (value === undefined) continue;
    if (typeof value !== 'string' || !isValidEffectiveDate(value)) return fail(`${label}必須是存在的日期（YYYY-MM-DD）`);
    demand[key] = value;
  }
  const reason = text(body.reason, '終止的原因');
  if (!reason.ok) return reason;
  return { ok: true, value: { givenBy, basis, cause, method, ...dates, ...demand, reason: reason.value } };
}

/** 更正：整筆重填，另加更正的原因。 */
export function parseCorrectionRequest(raw: unknown): ParsedNotice<{ notice: NoticeInput; correctionReason: string }> {
  const notice = parseNoticeRequest(raw);
  if (!notice.ok) return notice;
  const correctionReason = text((raw as Record<string, unknown>).correctionReason, '更正的原因');
  return correctionReason.ok ? { ok: true, value: { notice: notice.value, correctionReason: correctionReason.value } } : correctionReason;
}
