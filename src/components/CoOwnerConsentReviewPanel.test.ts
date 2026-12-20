// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CoOwnerPreview, CoOwnerReviewHeader } from '@/lib/ownership/co-owner-desk';
import CoOwnerConsentReviewPanel from './CoOwnerConsentReviewPanel';

// 審核台的共有人同意書核對面板（MIL-227 畫面段甲）。#1131 起用資訊頁版型（src/components/reui/templates/InfoTemplate.tsx）。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。
// 選了「通過」或「退回」之後才出現的欄位靠互動，欄位規則在 co-owner-consent/desk-view.test.ts。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/desk/co-owner-consents/ITEM1',
}));

const ITEM = '01JITEM000000000000000001';

const header = (over: Partial<CoOwnerReviewHeader> = {}): CoOwnerReviewHeader => ({
  id: ITEM,
  status: 'open',
  resolution: null,
  consentId: ITEM,
  createdAt: '2026-11-20T01:00:00.000Z',
  resolvedAt: null,
  claimantOrgId: 'ORG1',
  claimantOrgName: '王家',
  ...over,
});

const preview = (over: Partial<CoOwnerPreview> = {}): CoOwnerPreview => ({
  consentId: ITEM,
  contractId: 'C1',
  requestId: null,
  rentalUnitId: null,
  kind: 'consent_letter',
  seq: 2,
  uploadedAt: '2026-11-20T01:00:00.000Z',
  resolution: null,
  ended: false,
  rejectReason: null,
  endedReason: null,
  problem: null,
  address: '臺北市大安區和平東路一段 1 號',
  entries: [
    { recordedRowNo: 2, currentRowNo: 2, holderMasked: '王○華', registrationSeq: '0002', share: { num: 1, den: 3 } },
    { recordedRowNo: 3, currentRowNo: null, holderMasked: '王○美', registrationSeq: null, share: null },
  ],
  fileUrl: `/api/desk/co-owner-consents/${ITEM}/file`,
  ...over,
});

const render = (h: CoOwnerReviewHeader, p: CoOwnerPreview) => renderToStaticMarkup(createElement(CoOwnerConsentReviewPanel, { header: h, preview: p, today: '2026-11-29' }));
const headerOf = (html: string) => html.slice(html.indexOf('<header'), html.indexOf('</header>'));
const asideOf = (html: string) => html.slice(html.indexOf('data-slot="page-aside"'), html.indexOf('</aside>'));

describe('核對面板：資訊頁版型（#1131）', () => {
  const html = render(header(), preview());

  it('用資訊頁版型，不用 antd', () => {
    expect(html).toContain('data-template="info"');
    expect(html).not.toMatch(/class="[^"]*\bant-/);
  });

  it('頁首左邊是麵包屑「審核台 › 共有人同意書核對」，右端是唯一的主要動作「送出判定」', () => {
    const head = headerOf(html);
    expect(head).toMatch(/<a [^>]*href="\/desk"[^>]*>審核台<\/a>/);
    expect(head).toContain('共有人同意書核對');
    expect(head).toMatch(/form="co-owner-review"/);
    expect(head).toContain('送出判定');
  });

  it('麵包屑的「這一筆」是項目編號末碼，認得出是哪一筆', () => {
    const out = render(header({ id: '01JABCDEFGHJKMNPQRSTVWXYZ0' }), preview());
    expect(headerOf(out)).toContain('共有人同意書 VWXYZ0');
  });

  it('標題下一行是登錄方組織；右欄是項目屬性與下一步，沒有可填元素', () => {
    expect(html).toContain('王家');
    const aside = asideOf(html);
    expect(aside).toContain('項目編號末碼');
    expect(aside).toContain('排進審核台');
    expect(aside).toContain('由誰處理');
    expect(aside).not.toMatch(/<(input|select|textarea|button)\b/);
  });

  it('沒有權限時只顯示原因', () => {
    const out = renderToStaticMarkup(createElement(CoOwnerConsentReviewPanel, { notice: '只有平台營運者身分能開啟審核台。' }));
    expect(out).toContain('只有平台營運者身分能開啟審核台。');
    expect(out).not.toContain('送出判定');
  });
});

describe('核對面板：待核對', () => {
  const html = render(header(), preview());

  it('頁首、狀態標籤與下一步', () => {
    expect(html).toContain('共有人同意書核對');
    expect(html).toContain('待核對');
    expect(html).toContain('核對同意書原檔並判定');
  });

  it('同意書資訊：種類、序號、地址，原檔用連結在新分頁開啟，不內嵌', () => {
    expect(html).toContain('共有人同意書');
    expect(html).toContain('第 2 份');
    expect(html).toContain('臺北市大安區和平東路一段 1 號');
    expect(html).toContain(`href="/api/desk/co-owner-consents/${ITEM}/file"`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('每次開啟原檔都會留下稽核紀錄');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('<embed');
    expect(html).not.toContain('<object');
  });

  it('涵蓋的共有人：遮罩姓名、登記次序、應有部分，對不上最新所有權部的列用文字說明', () => {
    expect(html).toContain('同意書涵蓋的共有人（共 2 位）');
    expect(html).toContain('王○華');
    expect(html).toContain('0002');
    expect(html).toContain('1/3');
    expect(html).toContain('已對不上最新所有權部');
  });

  it('有判定表單，沒有身分證字號的輸入欄，也沒有「下載範本」', () => {
    expect(html).toContain('送出判定');
    expect(html).toContain('通過核對');
    expect(html).toContain('退回');
    expect(html).not.toContain('身分證字號</label>');
    expect(html).not.toContain('下載範本');
    expect(html).not.toContain('記錄撤回同意');
  });

  it('沒有重驗問題時不顯示「只能退回」', () => {
    expect(html).not.toContain('現在只能退回這份同意書');
  });
});

describe('核對面板：重驗有問題', () => {
  const html = render(header(), preview({ problem: 'rows_unmapped' }));

  it('顯示重驗訊息的原文，並說明只能退回', () => {
    expect(html).toContain('現在只能退回這份同意書');
    expect(html).toContain('所有權部已換新');
    expect(html).toContain('通過的選項已關閉');
  });

  it('通過的選項是停用的', () => {
    expect(html).toMatch(/role="radio"[^>]*value="verify"[^>]*disabled=""|disabled=""[^>]*value="verify"/);
  });
});

describe('核對面板：已通過', () => {
  const html = render(header({ status: 'resolved', resolution: 'match', resolvedAt: '2026-11-21T01:00:00.000Z' }), preview({ resolution: 'verified' }));

  it('顯示已通過與結案時間，不再有判定表單', () => {
    expect(html).toContain('已通過');
    expect(html).toContain('已通過核對，不需要處理');
    expect(html).toContain('結案時間');
    expect(html).not.toContain('送出判定');
  });

  it('顯示「記錄撤回同意」：原因、請求日期不得晚於今天，並說明已簽的合約不受影響', () => {
    expect(headerOf(html)).toContain('記錄撤回同意');
    expect(html).toContain('撤回的原因');
    expect(html).toContain('當事人通知平台的日期');
    expect(html).toContain('max="2026-11-29"');
    expect(html).toContain('已簽的合約不受影響');
  });
});

describe('核對面板：其他結果', () => {
  it('已失效：不再顯示撤回區塊與判定表單', () => {
    const html = render(header({ status: 'resolved', resolution: 'match', resolvedAt: '2026-11-21T01:00:00.000Z' }), preview({ resolution: 'verified', ended: true, endedReason: 'lease_consent_withdrawn' }));
    expect(html).toContain('已失效');
    expect(html).toContain('失效原因');
    expect(html).toContain('共有人撤回出租同意');
    expect(html).toContain('已記錄撤回同意，不需要處理');
    expect(html).not.toContain('送出判定');
    expect(html).not.toContain('撤回的原因');
  });

  it('已退回：只顯示結果，不能再判定也不能撤回', () => {
    const html = render(header({ status: 'resolved', resolution: 'mismatch', resolvedAt: '2026-11-21T01:00:00.000Z' }), preview({ resolution: 'rejected', rejectReason: 'address_mismatch' }));
    expect(html).toContain('已退回');
    expect(html).toContain('退回原因');
    expect(html).toContain('房屋門牌不符');
    expect(html).not.toContain('送出判定');
    expect(html).not.toContain('撤回的原因');
  });

  it('屋主已撤下：原檔不能開啟，沒有原檔連結', () => {
    const html = render(header({ status: 'resolved', resolution: 'withdrawn', resolvedAt: '2026-11-21T01:00:00.000Z' }), preview({ resolution: 'withdrawn' }));
    expect(html).toContain('已撤下');
    expect(html).toContain('屋主已撤下，原檔不能開啟');
    expect(html).not.toContain(`/api/desk/co-owner-consents/${ITEM}/file`);
    expect(html).not.toContain('送出判定');
  });

  it('管理約定：種類顯示管理約定', () => {
    const html = render(header(), preview({ kind: 'management_agreement' }));
    expect(html).toContain('管理約定');
  });
});

// 畫面段丙：同意書綁的目標是申請加租賃單位（業者主辦的合約，屋主補同意書）。
describe('核對面板：申請目標', () => {
  const requestPreview = (over: Partial<CoOwnerPreview> = {}) =>
    preview({ contractId: null, requestId: 'REQ1', rentalUnitId: 'UNIT1', address: '臺北市中山區南京東路二段 2 號', ...over });

  it('標明是委託申請的同意書，顯示租賃單位的地址與序號', () => {
    const html = render(header(), requestPreview());
    expect(html).toContain('同意書資訊（委託申請的同意書）');
    expect(html).toContain('租賃單位地址（核對房屋門牌）');
    expect(html).toContain('臺北市中山區南京東路二段 2 號');
    expect(html).toContain('這個租賃單位的第 2 份');
    expect(html).not.toContain('這份合約的第');
  });

  it('沒有合約連結', () => {
    expect(render(header(), requestPreview())).not.toMatch(/href="[^"]*\/contracts\//);
  });

  it('申請已不在可上傳的狀態時，只能退回，顯示既有的問題文字', () => {
    const html = render(header(), requestPreview({ problem: 'request_not_open' }));
    expect(html).toContain('現在只能退回這份同意書');
    expect(html).toContain('申請已不是已接受，或合約已送出，同意書不能再通過');
  });

  it('合約目標的文字不變', () => {
    const html = render(header(), preview());
    expect(html).not.toContain('委託申請的同意書');
    expect(html).toContain('這份合約的第 2 份');
    expect(html).toContain('物件地址（核對房屋門牌）');
  });
});
