import { errorText, isRecord, isText, PUBLIC_REQUEST, readJson } from '@/components/public-confirm/request';
import type { MandatorContact } from '@/lib/mandator-contact-rules';
import { PROXY_LINK_INVALID_MESSAGE } from '@/lib/proxy-requests/texts';
import { NETWORK_FAILED_MESSAGE, RETRY_FALLBACK_MESSAGE } from './texts';

// 代辦申請確認頁呼叫公開 API 的部分（MIL-258 畫面段乙，API 在資料段一）。
// 頁面要顯示的資料與文字全部取自 GET /api/proxy-confirm/<碼>：三份告知、確認文字、同意句與四個版本號都用 API 回的值。
// 讀取用白名單取欄位：API 多回的欄位不會進到頁面。
// 請求的共用設定（同網域、不送 Referer、credentials 用 same-origin）在 src/components/public-confirm/request.ts。

/** 既有告知的現行版本。全文原樣顯示，屋主讀到的文字就是同意紀錄記的文字，不得省略或改寫。 */
export interface StandardNotice {
  version: number;
  title: string;
  text: string;
}

/** 確認頁的資料。形狀與 GET /api/proxy-confirm/<碼> 的 data 相同，只留頁面要用的欄位。 */
export interface ProxyConfirmView {
  kind: string;
  kind_label: string;
  practice: { name: string; tax_id: string };
  owner_name: string;
  property: { address: string; building_text: string | null };
  notice: { version: string; paragraphs: string[] };
  transcript_notice: StandardNotice;
  principal_notice: StandardNotice;
  statement: { version: string; sentences: string[]; consent_sentence: string };
}

/** 補填頁的資料（MIL-265）。形狀與 GET /api/proxy-confirm/<碼>/contact 的 data 相同。 */
export interface ProxyContactView {
  kind_label: string;
  practice: { name: string; tax_id: string };
  owner_name: string;
  /** 申請送出之後代填資料已清掉，這時沒有地址。 */
  property_address: string | null;
  /** 補填時新增的告知（第三版新增的目的、類別與利用的對象）。每個元素是一句。 */
  notice: { version: string; lines: string[] };
  /** 獨立的同意句。屋主勾選之後才能送出。 */
  consent_sentence: string;
}

export type PageLoad =
  | { kind: 'ready'; view: ProxyConfirmView }
  /** 屋主已確認過，業者請屋主補填三項（MIL-265）。 */
  | { kind: 'contact'; view: ProxyContactView }
  /** 404：所有無效的連結都在這裡，頁面不分原因。message 是 API 回的固定訊息。 */
  | { kind: 'invalid'; message: string }
  /** 網路錯誤、5xx 或內容不合預期。不是連結的問題，請對方稍後重新整理。 */
  | { kind: 'failed' };

export type Answer = 'confirmed' | 'declined';

export type AnswerResult =
  | { kind: 'done'; outcome: Answer }
  | { kind: 'invalid'; message: string }
  /** 409：告知或確認文字的版本過期。頁面重新讀一次，請對方再讀。 */
  | { kind: 'stale' }
  /** 422、503、400、5xx 與網路錯誤：連結仍然有效，對方能再按一次。 */
  | { kind: 'retry'; message: string };

export function proxyConfirmPath(code: string, suffix = ''): string {
  return `/api/proxy-confirm/${encodeURIComponent(code)}${suffix}`;
}

const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.every(isText);

function parseStandardNotice(value: unknown): StandardNotice | null {
  if (!isRecord(value) || !Number.isInteger(value.version) || !isText(value.title) || !isText(value.text)) return null;
  return { version: value.version as number, title: value.title, text: value.text };
}

/** 檢查 API 回的資料形狀。形狀不對時，頁面寧可請對方重新整理，也不顯示缺欄位的畫面。 */
export function parseView(data: unknown): ProxyConfirmView | null {
  if (!isRecord(data)) return null;
  const { practice, property, notice, statement } = data;
  if (!isText(data.kind) || !isText(data.kind_label) || !isText(data.owner_name)) return null;
  if (!isRecord(practice) || !isText(practice.name) || !isText(practice.tax_id)) return null;
  if (!isRecord(property) || !isText(property.address)) return null;
  if (!(property.building_text === null || isText(property.building_text))) return null;
  if (!isRecord(notice) || !isText(notice.version) || !isTextList(notice.paragraphs)) return null;
  if (!isRecord(statement) || !isText(statement.version) || !isTextList(statement.sentences) || !isText(statement.consent_sentence)) return null;
  const transcript = parseStandardNotice(data.transcript_notice);
  const principal = parseStandardNotice(data.principal_notice);
  if (!transcript || !principal) return null;
  return {
    kind: data.kind,
    kind_label: data.kind_label,
    practice: { name: practice.name, tax_id: practice.tax_id },
    owner_name: data.owner_name,
    property: { address: property.address, building_text: property.building_text },
    notice: { version: notice.version, paragraphs: [...notice.paragraphs] },
    transcript_notice: transcript,
    principal_notice: principal,
    statement: { version: statement.version, sentences: [...statement.sentences], consent_sentence: statement.consent_sentence },
  };
}

export function parseContactView(data: unknown): ProxyContactView | null {
  if (!isRecord(data)) return null;
  const { practice } = data;
  if (!isText(data.kind_label) || !isText(data.owner_name)) return null;
  if (!isRecord(practice) || !isText(practice.name) || !isText(practice.tax_id)) return null;
  if (!(data.property_address === null || isText(data.property_address))) return null;
  const { notice } = data;
  if (!isRecord(notice) || !isText(notice.version) || !isTextList(notice.lines) || !isText(data.consent_sentence)) return null;
  return {
    notice: { version: notice.version, lines: [...notice.lines] },
    consent_sentence: data.consent_sentence,
    kind_label: data.kind_label,
    practice: { name: practice.name, tax_id: practice.tax_id },
    owner_name: data.owner_name,
    property_address: data.property_address,
  };
}

/** 確認連結讀不到時，再讀補填連結。兩邊都 404 才算無效，畫面不分原因。 */
async function loadContactLink(code: string, invalidMessage: string): Promise<PageLoad> {
  const res = await fetch(proxyConfirmPath(code, '/contact'), PUBLIC_REQUEST);
  const body = await readJson(res);
  if (res.status === 404) return { kind: 'invalid', message: errorText(body, invalidMessage) };
  if (!res.ok) return { kind: 'failed' };
  const view = parseContactView(body.data);
  return view ? { kind: 'contact', view } : { kind: 'failed' };
}

export async function loadProxyConfirmation(code: string): Promise<PageLoad> {
  try {
    const res = await fetch(proxyConfirmPath(code), PUBLIC_REQUEST);
    const body = await readJson(res);
    if (res.status === 404) return await loadContactLink(code, errorText(body, PROXY_LINK_INVALID_MESSAGE));
    if (!res.ok) return { kind: 'failed' };
    const view = parseView(body.data);
    return view ? { kind: 'ready', view } : { kind: 'failed' };
  } catch {
    return { kind: 'failed' };
  }
}

/**
 * 送出確認或否認。確認帶頁面載入時 API 給的四個版本號，否認不帶本文。
 * 成功時的結果以 API 回的 outcome 為準，沒有時用對方按的那一個。
 */
export async function submitProxyAnswer(code: string, view: ProxyConfirmView, answer: Answer, contact?: MandatorContact): Promise<AnswerResult> {
  try {
    const res = await fetch(
      proxyConfirmPath(code, answer === 'confirmed' ? '/confirm' : '/decline'),
      answer === 'confirmed'
        ? {
            ...PUBLIC_REQUEST,
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              noticeVersion: view.notice.version,
              statementVersion: view.statement.version,
              transcriptNoticeVersion: view.transcript_notice.version,
              principalNoticeVersion: view.principal_notice.version,
              // 委託管理申請才有這三項（MIL-265）
              ...(contact ? { mandatorContact: contact } : {}),
            }),
          }
        : { ...PUBLIC_REQUEST, method: 'POST' },
    );
    const body = await readJson(res);
    if (res.status === 404) return { kind: 'invalid', message: errorText(body, PROXY_LINK_INVALID_MESSAGE) };
    if (res.status === 409) return { kind: 'stale' };
    if (!res.ok) return { kind: 'retry', message: errorText(body, RETRY_FALLBACK_MESSAGE) };
    const data = body.data;
    const outcome = isRecord(data) && (data.outcome === 'confirmed' || data.outcome === 'declined') ? data.outcome : answer;
    return { kind: 'done', outcome };
  } catch {
    return { kind: 'retry', message: NETWORK_FAILED_MESSAGE };
  }
}

export type ContactResult =
  | { kind: 'done' }
  | { kind: 'invalid'; message: string }
  /** 409：告知版本過期。頁面重新讀一次，請對方再讀。 */
  | { kind: 'stale' }
  /** 400、5xx 與網路錯誤：連結仍然有效，對方能再按一次。 */
  | { kind: 'retry'; message: string };

/** 補填三項。帶屋主讀過的告知版本。成功後連結立刻失效。 */
export async function submitProxyContact(code: string, view: ProxyContactView, contact: MandatorContact): Promise<ContactResult> {
  try {
    const res = await fetch(proxyConfirmPath(code, '/contact'), {
      ...PUBLIC_REQUEST,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noticeVersion: view.notice.version, ...contact }),
    });
    const body = await readJson(res);
    if (res.status === 404) return { kind: 'invalid', message: errorText(body, PROXY_LINK_INVALID_MESSAGE) };
    if (res.status === 409) return { kind: 'stale' };
    if (!res.ok) return { kind: 'retry', message: errorText(body, RETRY_FALLBACK_MESSAGE) };
    return { kind: 'done' };
  } catch {
    return { kind: 'retry', message: NETWORK_FAILED_MESSAGE };
  }
}
