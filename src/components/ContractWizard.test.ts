// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ConfirmSendButton, SendBlockNotices, SignatureChecklist, splitServerSendReasons } from '@/components/ContractWizard';
import { CONSENT_CLOSING, type ConsentNotice } from '@/lib/ownership/consent-notice';
import { CONSENT_STATUTE, coOwnerConsentFactsOf, evaluateConsent, type CoOwnerConsentFacts } from '@/lib/ownership/consent-threshold';
import { consentRows, type CaseShare } from '@/lib/ownership/consent-threshold-cases';
import { checkSendPreconditions } from '@/lib/send-preconditions';
import { reviewDeliveryState, reviewSendFailureText, withoutReviewReasons } from '@/lib/labels/review-period-labels';
import type { RoutingFacts } from '@/lib/signature-routing';
import { partyLabels, type ContractType } from '@/lib/labels';
import type { ContractFields, SignatureField } from '@/lib/types';

// 建約 wizard 第③步的簽署區檢核用法定稱謂（MIL-204 畫面段），沒有「甲方」「乙方」。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。

const box = (signer: SignatureField['signer'], slot?: string): SignatureField => ({
  id: `sf-${signer}-${slot ?? 'none'}`,
  signer,
  ...(slot ? { slot } : {}),
  page: 0,
  x: 0.1,
  y: 0.1,
  w: 0.2,
  h: 0.05,
});

function render(
  contractType: ContractType,
  signatureFields: SignatureField[],
  routing?: Record<string, unknown>,
): string {
  const fields = (routing ? { routing } : {}) as unknown as ContractFields;
  return renderToStaticMarkup(
    createElement(SignatureChecklist, {
      fields,
      signatureFields,
      labels: partyLabels(contractType),
      contractType,
      withDetail: true,
    }),
  );
}

describe('SignatureChecklist 的法定稱謂（MIL-204）', () => {
  const cases: Array<[ContractType, string, string]> = [
    ['lease', '出租人', '承租人'],
    ['management', '委託人', '受託人'],
    ['master_lease', '出租人', '包租業'],
    ['sublease', '包租業', '承租人'],
  ];

  it.each(cases)('%s：兩方簽名框用 %s 與 %s，標籤也不出現甲方、乙方', (type, partyA, partyB) => {
    const html = render(type, [box('party_a'), box('party_b'), box('party_b')]);
    expect(html).toContain(`${partyA}簽名框 1 個`);
    expect(html).toContain(`${partyB}簽名框 2 個`);
    expect(html).toContain(`${partyA}・第 1 頁`);
    expect(html).toContain(`${partyB}・第 1 頁`);
    expect(html).not.toMatch(/甲方|乙方/);
  });

  it('有執業人員的簽署序列：每個席位用法定稱謂，執業人員附法定稱謂', () => {
    const routing = { caseKind: 'sublease', brokerMediated: false };
    const html = render('lease', [box('party_b')], routing);
    expect(html).toContain('承租人簽名框 1 個');
    expect(html).toContain('出租人簽名框 0 個');
    expect(html).toContain('執業人員（租賃住宅管理人員）簽名框 0 個');
    expect(html).not.toMatch(/甲方|乙方/);
  });
});


// 確認頁的共有人同意說明（MIL-226 畫面段）。送簽原因照伺服器的流程產生（checkSendPreconditions），
// 經 JSON 傳到畫面（與 /practitioners 的回應相同），再由精靈的元件顯示。

const LEASE_ROUTING: RoutingFacts = { documentType: 'lease', caseKind: 'lease', businessType: 'self_managed', brokerMediated: false };
const SUBLEASE_ROUTING: RoutingFacts = { documentType: 'lease', caseKind: 'sublease', brokerMediated: false };

function consentFacts(shares: CaseShare[], signer = 1): CoOwnerConsentFacts {
  const rows = consentRows(shares);
  return {
    status: 'evaluated',
    ownershipType: shares.length === 1 ? 'sole' : 'common',
    signerRowNo: signer,
    signerRow: rows[signer - 1],
    evaluation: evaluateConsent({ rows, signerRowNo: signer, coveredRowNos: [] }),
  };
}

/** 與瀏覽器收到的 `/practitioners` 回應相同：伺服器的送簽原因轉成 JSON 再讀回。 */
function serverReasons(coOwnerConsent: CoOwnerConsentFacts | undefined, routing: RoutingFacts = LEASE_ROUTING) {
  const { reasons } = checkSendPreconditions({ routing, at: '2026-11-29T12:00:00+08:00', entities: {}, registryAvailable: true, signers: [], ...(coOwnerConsent ? { coOwnerConsent } : {}) });
  return JSON.parse(JSON.stringify(reasons)) as typeof reasons;
}

function confirmHtml(reasons: ReturnType<typeof serverReasons>, otherReasons: string[] = []): { html: string; consentNotice: ConsentNotice | null } {
  const { consentNotice, otherMessages } = splitServerSendReasons(reasons);
  const html = renderToStaticMarkup(
    createElement('div', null, createElement(SendBlockNotices, { consentNotice, sendReasons: [...otherReasons, ...otherMessages] }), createElement(ConfirmSendButton, { consentNotice, blocked: false, loading: false, onClick: () => undefined })),
  );
  return { html, consentNotice };
}

describe('確認頁：共有人同意未達門檻', () => {
  it('各 1/2 兩人：顯示依據、差距與需要誰同意，送簽按鈕停用並連到說明', () => {
    const { html, consentNotice } = confirmHtml(serverReasons(consentFacts([[1, 2], [1, 2]])));
    expect(consentNotice).not.toBeNull();
    expect(html).toContain(CONSENT_STATUTE);
    expect(html).toContain('依最新核對的謄本，需要你與共有人○2同意。');
    expect(html).toContain(CONSENT_CLOSING);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-describedby="co-owner-consent-notice"|<button[^>]*aria-describedby="co-owner-consent-notice"[^>]*disabled=""/);
    expect(html).not.toMatch(/無效|租約/);
  });

  it('各 1/3 三人：列出候選', () => {
    const { html } = confirmHtml(serverReasons(consentFacts([[1, 3], [1, 3], [1, 3]])));
    expect(html).toContain('下列共有人當中再有 1 位同意：');
    expect(html).toContain('共有人○2（1/3）');
  });

  it('簽約人不在所有權部：顯示固定句子，送簽按鈕停用', () => {
    const { html } = confirmHtml(serverReasons({ status: 'signer_not_on_roster' }));
    expect(html).toContain('最新核對的所有權部沒有你的資料，無法送簽。');
    expect(html).toMatch(/<button[^>]*disabled=""/);
  });

  it('共有人同意的句子只在專屬說明出現一次，不重複放進一般的原因清單', () => {
    const { html } = confirmHtml(serverReasons(consentFacts([[1, 2], [1, 2]])));
    expect(html.split('依最新核對的謄本').length - 1).toBe(1);
    expect(html).not.toContain('目前無法送簽，請先處理下列事項');
  });

  it('其他原因的顯示方式不變：一般的原因清單照舊，與共有人說明並存', () => {
    const { html } = confirmHtml(serverReasons(consentFacts([[1, 2], [1, 2]])), ['簽署人的 email 重複']);
    expect(html).toContain('目前無法送簽，請先處理下列事項');
    expect(html).toContain('・簽署人的 email 重複');
    expect(html).toContain(CONSENT_STATUTE);
  });

  it('沒有共有人同意說明時，其他原因讓按鈕停用的行為由 blocked 決定', () => {
    const html = renderToStaticMarkup(createElement(ConfirmSendButton, { consentNotice: null, blocked: true, loading: false, onClick: () => undefined }));
    expect(html).toMatch(/disabled=""/);
    expect(html).not.toContain('aria-describedby');
  });
});

describe('確認頁：不出現共有的文字', () => {
  const NO_CONSENT_TEXT = /共有|同意書|民法|謄本|co-owner-consent-notice/;

  it('已達門檻：沒有說明，按鈕可按', () => {
    const { html, consentNotice } = confirmHtml(serverReasons(consentFacts([[3, 4], [1, 8], [1, 8]])));
    expect(consentNotice).toBeNull();
    expect(html).not.toMatch(NO_CONSENT_TEXT);
    expect(html).not.toMatch(/disabled=""/);
  });

  it('單獨所有：沒有說明，按鈕可按', () => {
    const { html, consentNotice } = confirmHtml(serverReasons(consentFacts([[1, 1]])));
    expect(consentNotice).toBeNull();
    expect(html).not.toMatch(NO_CONSENT_TEXT);
    expect(html).not.toMatch(/disabled=""/);
  });

  it('轉租：伺服器不檢查，沒有說明', () => {
    const { html, consentNotice } = confirmHtml(serverReasons(consentFacts([[1, 2], [1, 2]]), SUBLEASE_ROUTING));
    expect(consentNotice).toBeNull();
    expect(html).not.toMatch(NO_CONSENT_TEXT);
  });

  it('沒有所有權部的舊物件：沒有說明', () => {
    const { consentNotice } = confirmHtml(serverReasons(coOwnerConsentFactsOf({ status: 'no_roster' })));
    expect(consentNotice).toBeNull();
  });

  it('沒有任何原因時，不輸出提示區塊', () => {
    const { html } = confirmHtml([]);
    expect(html).not.toContain('目前無法送簽');
  });
});

describe('確認頁：審閱期（MIL-242 畫面段）', () => {
  const NOW_OPEN = new Date('2026-11-29T12:00:00+08:00');
  const NOW_READY = new Date('2026-11-30T00:00:00+08:00');

  it('沒有交付日：原因列在清單，送簽按鈕停用並連到審閱期說明', () => {
    const state = reviewDeliveryState({ contractType: 'lease', deliveredOn: null, now: NOW_OPEN });
    const html = renderToStaticMarkup(
      createElement(
        'div',
        null,
        createElement(SendBlockNotices, { consentNotice: null, sendReasons: state.blockReason ? [state.blockReason] : [] }),
        createElement(ConfirmSendButton, { consentNotice: null, blocked: !state.canSend, loading: false, onClick: () => undefined, reviewNoticeId: 'review-status' }),
      ),
    );
    expect(html).toContain('目前無法送簽');
    expect(html).toContain('請先記錄交付契約全文的日期。');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-describedby="review-status"|<button[^>]*aria-describedby="review-status"[^>]*disabled=""/);
  });

  it('已記錄未滿：原因與可簽日，按鈕停用', () => {
    const state = reviewDeliveryState({ contractType: 'lease', deliveredOn: '2026-11-26', now: NOW_OPEN });
    const html = renderToStaticMarkup(
      createElement(SendBlockNotices, { consentNotice: null, sendReasons: state.blockReason ? [state.blockReason] : [] }),
    );
    expect(html).toContain('審閱期還沒滿，最早 11 月 30 日能送簽。');
    expect(state.canSend).toBe(false);
  });

  it('已滿：沒有原因，按鈕可按，沒有 aria-describedby', () => {
    const state = reviewDeliveryState({ contractType: 'lease', deliveredOn: '2026-11-26', now: NOW_READY });
    expect(state.blockReason).toBeNull();
    const html = renderToStaticMarkup(
      createElement(ConfirmSendButton, { consentNotice: null, blocked: !state.canSend, loading: false, onClick: () => undefined, reviewNoticeId: state.canSend ? null : 'review-status' }),
    );
    expect(html).not.toMatch(/disabled=""/);
    expect(html).not.toContain('aria-describedby');
  });

  it('預覽的審閱期原因不進一般清單，由畫面依目前的交付日判定', () => {
    const preview = [
      { code: 'duplicate_email', message: '兩位簽署人的 Email 相同' },
      { code: 'review_not_delivered', message: '請先記錄交付契約全文的日期，交付滿三個曆日後才能線上送簽' },
    ];
    const { otherMessages } = splitServerSendReasons(withoutReviewReasons(preview));
    expect(otherMessages).toEqual(['兩位簽署人的 Email 相同']);
  });

  it('送簽被伺服器擋下：兩個碼都換成固定文字，409 帶日期', () => {
    expect(reviewSendFailureText({ code: 'review_not_delivered', error: '原文' }, null)).toBe('請先記錄交付契約全文的日期。');
    expect(reviewSendFailureText({ code: 'review_period_open', signable_on: '2026-12-01' }, null)).toBe('審閱期還沒滿，最早 12 月 1 日能送簽。');
    expect(reviewSendFailureText({ error: '送簽前檢查未通過', reasons: [{ code: 'review_period_open' }] }, '2026-11-30')).toBe('審閱期還沒滿，最早 11 月 30 日能送簽。');
  });

  it('包租：不擋', () => {
    const state = reviewDeliveryState({ contractType: 'master_lease', deliveredOn: null, now: NOW_OPEN });
    expect(state.canSend).toBe(true);
    expect(state.blockReason).toBeNull();
  });
});
