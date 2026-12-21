import { errorText, isRecord, isText, PUBLIC_REQUEST, readJson } from '@/components/public-confirm/request';
import { DELIVERY_LINK_INVALID_MESSAGE } from '@/lib/sublease-consent-delivery/texts';

// 附件二下載頁呼叫公開 API 的部分（#1053）。

export interface ConsentLinkView {
  practice_name: string;
  property_address: string;
}

export type PageLoad =
  | { kind: 'ready'; view: ConsentLinkView }
  /** 404：所有無效的連結都在這裡，頁面不分原因。 */
  | { kind: 'invalid'; message: string }
  /** 網路錯誤、5xx 或內容不合預期，請對方重新整理。 */
  | { kind: 'failed' };

const apiPath = (code: string, suffix = '') => `/api/sublease-consent/${encodeURIComponent(code)}${suffix}`;

/** 檔案的下載網址。同網域的相對路徑。 */
export const filePath = (code: string): string => apiPath(code, '/file');

export async function loadConsentLink(code: string): Promise<PageLoad> {
  try {
    const res = await fetch(apiPath(code), PUBLIC_REQUEST);
    const body = await readJson(res);
    if (res.status === 404) return { kind: 'invalid', message: errorText(body, DELIVERY_LINK_INVALID_MESSAGE) };
    const data = body.data;
    if (!res.ok || !isRecord(data) || !isText(data.practice_name) || !isText(data.property_address)) return { kind: 'failed' };
    return { kind: 'ready', view: { practice_name: data.practice_name, property_address: data.property_address } };
  } catch {
    return { kind: 'failed' };
  }
}
