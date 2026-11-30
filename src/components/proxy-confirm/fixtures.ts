import { NOTICE_CATALOG, currentNotice } from '@/lib/consent/notices';
import {
  proxyConsentSentenceFor,
  proxyContactNoticeLinesFor,
  proxyNoticeParagraphsFor,
  proxyStatementSentencesFor,
  PROXY_NOTICE_VERSION,
  PROXY_STATEMENT_VERSION,
} from '@/lib/proxy-requests/texts';

// 代辦申請確認頁測試用的資料（MIL-258 畫面段乙）。形狀與 GET /api/proxy-confirm/<碼> 的 data 相同。
// 告知與確認文字直接取自伺服端的文字檔與告知目錄，測試才會跟著正式的全文走，不另寫一份假的。

export const PRACTICE = '北辰租賃';

const standard = (type: 'transcript_id_pii' | 'request_principal_sharing') => {
  const notice = currentNotice(NOTICE_CATALOG, type);
  return { version: notice.version, title: notice.title, text: notice.text };
};

/** API 回的 data。每次呼叫回新物件，測試能放心改。 */
export function apiData() {
  return {
    kind: 'management',
    kind_label: '委託管理申請',
    practice: { name: PRACTICE, tax_id: '12345678' },
    owner_name: '林屋主',
    property: { address: '台北市大安區和平東路二段 100 號', building_text: '大安段二小段 1234 建號' },
    notice: { version: PROXY_NOTICE_VERSION, paragraphs: proxyNoticeParagraphsFor(PRACTICE, PROXY_NOTICE_VERSION, 'management') },
    transcript_notice: standard('transcript_id_pii'),
    principal_notice: standard('request_principal_sharing'),
    statement: {
      version: PROXY_STATEMENT_VERSION,
      sentences: proxyStatementSentencesFor(PRACTICE),
      consent_sentence: proxyConsentSentenceFor(PRACTICE),
    },
  };
}

/** GET /api/proxy-confirm/<碼>/contact 回的 data（MIL-265）。補填頁的告知取自伺服端的文字檔。 */
export function contactApiData() {
  return {
    kind: 'management',
    kind_label: '委託管理申請',
    practice: { name: PRACTICE, tax_id: '12345678' },
    owner_name: '林屋主',
    property_address: null,
    notice: { version: PROXY_NOTICE_VERSION, lines: proxyContactNoticeLinesFor(PRACTICE) },
    consent_sentence: proxyConsentSentenceFor(PRACTICE),
  };
}
