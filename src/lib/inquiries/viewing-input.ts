// 看屋時間的檢查與顯示（#869）。純函式，後台畫面與 API 共用。輸入與顯示一律用台北時間。
import type { Inquiry } from './repository';

export const VIEWING_PLACE_MAX = 200;

/** 能不能記下、改期或取消：只有新詢問與已聯絡，而且聯絡資料還在。 */
export const viewingEditable = (inquiry: Pick<Inquiry, 'status' | 'contact_purged_at'>): boolean =>
  inquiry.contact_purged_at === null && (inquiry.status === 'new' || inquiry.status === 'contacted');

export interface ViewingInput {
  /** ISO 時間（UTC）。 */
  viewing_at: string;
  viewing_place: string;
}

export interface ViewingErrors {
  viewing_at?: string;
  viewing_place?: string;
}

export type ViewingInputResult = { ok: true; value: ViewingInput } | { ok: false; errors: ViewingErrors };

const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** 帶時區的時間轉成 Date。沒有時區、格式不對或日期不存在（例如 2 月 30 日）時回 null。 */
function parseInstant(value: unknown): Date | null {
  const m = typeof value === 'string' ? INSTANT.exec(value) : null;
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return null;
  const date = new Date(m[0]);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function parseViewingInput(body: unknown, now: Date): ViewingInputResult {
  const b = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const errors: ViewingErrors = {};
  const at = parseInstant(b.viewing_at);
  if (!at) errors.viewing_at = '請填看屋的日期與時間';
  else if (at.getTime() <= now.getTime()) errors.viewing_at = '看屋時間必須晚於現在';
  // 地點會寫進信裡，換行與連續空白併成一個空白
  const place = typeof b.viewing_place === 'string' ? b.viewing_place.trim().replace(/\s+/g, ' ') : '';
  if (!place) errors.viewing_place = '請填會合地點';
  else if (place.length > VIEWING_PLACE_MAX) errors.viewing_place = `會合地點 ${VIEWING_PLACE_MAX} 字以內`;
  if (!at || errors.viewing_at || errors.viewing_place) return { ok: false, errors };
  return { ok: true, value: { viewing_at: at.toISOString(), viewing_place: place } };
}

const PARTS = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  weekday: 'long',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const taipeiParts = (iso: string) => Object.fromEntries(PARTS.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
const pad = (n: string) => n.padStart(2, '0');

/** 信裡用的寫法，例如 2030 年 12 月 20 日（星期五）14:00。 */
export function viewingTimeLong(iso: string): string {
  const p = taipeiParts(iso);
  return `${p.year} 年 ${p.month} 月 ${p.day} 日（${p.weekday}）${p.hour}:${p.minute}`;
}

/** 後台畫面用的寫法，例如 2030/12/20（五）14:00。 */
export function viewingTimeShort(iso: string): string {
  const p = taipeiParts(iso);
  return `${p.year}/${pad(p.month)}/${pad(p.day)}（${p.weekday.slice(-1)}）${p.hour}:${p.minute}`;
}

/** 時間欄位（datetime-local）的值，台北時間。 */
export function viewingTimeFieldValue(iso: string): string {
  const p = taipeiParts(iso);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${p.hour}:${p.minute}`;
}

/** 時間欄位的值加上台北時區。台灣沒有夏令時間，固定是 +08:00。 */
export const viewingTimeFromField = (value: string | undefined): string => (value ? `${value}+08:00` : '');
