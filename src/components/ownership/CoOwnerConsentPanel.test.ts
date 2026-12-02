// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PANEL_ANCHOR_ID, PANEL_NOTE, REQUEST_PANEL_INTRO } from '@/lib/co-owner-consent/panel-text';
import { CONSENT_FILE_MAX_BYTES, FORM_REQUIREMENTS_NOTE } from '@/lib/co-owner-consent/rules';
import type { CoOwnerConsentList, CoOwnerConsentSummary, CoOwnerConsentView, PropertyOwnershipRoster } from '@/lib/types';
import CoOwnerConsentPanel from './CoOwnerConsentPanel';

// 屋主端共有人同意書面板（MIL-227 畫面段乙）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查文字與結構。
// 面板掛載後自己讀 GET，這裡用 initial 帶入讀到的資料。

const NOTICE_TEXT = '【待法務確認】共有人同意書個資告知全文。\n第二行。';

const summary = (over: Partial<CoOwnerConsentSummary> = {}): CoOwnerConsentSummary => ({
  status: 'evaluated',
  verified_count: 0,
  agreed_count: 1,
  total: 3,
  required_count: 2,
  agreed_share: { num: '1', den: '3' },
  met: false,
  share_over_half: false,
  share_over_two_thirds: false,
  ...over,
});

const consent = (over: Partial<CoOwnerConsentView> = {}): CoOwnerConsentView => ({
  id: 'C1',
  seq: 1,
  kind: 'consent_letter',
  status: 'pending_review',
  covered_row_nos: [2],
  file_name: '同意書.pdf',
  content_type: 'application/pdf',
  byte_size: 100,
  uploaded_at: '2026-11-20T01:00:00.000Z',
  reject_reason: null,
  ended_reason: null,
  resolved_at: null,
  period_start: null,
  period_end: null,
  ...over,
});

const list = (over: Partial<CoOwnerConsentList> = {}): CoOwnerConsentList => ({
  contract_id: 'K1',
  consents: [],
  has_pending: false,
  summary: summary(),
  notice: { notice_type: 'co_owner_consent_pii', version: 1, title: '共有人同意書個資告知', text: NOTICE_TEXT, agreed: true },
  requirements: FORM_REQUIREMENTS_NOTE,
  max_bytes: CONSENT_FILE_MAX_BYTES,
  ...over,
});

const roster: PropertyOwnershipRoster = {
  ownership_type: 'common',
  printed_on: '2026-11-01',
  recorded: true,
  row_count: 3,
  rows: [
    { row_no: 1, registration_seq: '0001', holder_masked: '王○明', share_num: 1, share_den: 3, share_presumed: false, is_mine: true, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
    { row_no: 2, registration_seq: '0002', holder_masked: '王○華', share_num: 1, share_den: 3, share_presumed: false, is_mine: false, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
    { row_no: 3, registration_seq: '0003', holder_masked: '王○美', share_num: 1, share_den: 3, share_presumed: false, is_mine: false, registered_on: null, cause_occurred_on: null, registration_reason: null, registration_reason_other: null },
  ],
};

const render = (l: CoOwnerConsentList, r: PropertyOwnershipRoster | null = roster) =>
  renderToStaticMarkup(createElement(CoOwnerConsentPanel, { contractId: 'K1', propertyId: 'P1', initial: { list: l, roster: r } }));

describe('CoOwnerConsentPanel：隱藏', () => {
  it('summary 不是 evaluated 時沒有任何輸出：不適用、沒有所有權部、簽約人不在名單、業者持有', () => {
    for (const status of ['not_applicable', 'no_roster', 'signer_not_on_roster', 'practice'] as const) {
      expect(render(list({ summary: { status } as CoOwnerConsentSummary }))).toBe('');
    }
  });

  it('total 是 1（單獨所有）時沒有任何輸出', () => {
    expect(render(list({ summary: summary({ total: 1 }) }))).toBe('');
  });

  it('沒有 initial 時第一次渲染不輸出（掛載後才讀）', () => {
    expect(renderToStaticMarkup(createElement(CoOwnerConsentPanel, { contractId: 'K1', propertyId: 'P1' }))).toBe('');
  });
});

describe('CoOwnerConsentPanel：未同意告知', () => {
  const html = render(list({ notice: { notice_type: 'co_owner_consent_pii', version: 1, title: '共有人同意書個資告知', text: NOTICE_TEXT, agreed: false } }), null);

  it('顯示告知全文（含待法務確認，不改字）與同意、不同意按鈕', () => {
    expect(html).toContain('共有人同意書個資告知');
    expect(html).toContain('【待法務確認】共有人同意書個資告知全文。');
    expect(html).toContain('同意');
    expect(html).toContain('不同意');
  });

  it('法律要求的說明原文仍在畫面上，放在卡片內容之後', () => {
    expect(html).toContain('出租共有物要先取得共有人的同意。上傳同意書後，由平台營運者核對。');
    expect(html.lastIndexOf(PANEL_NOTE)).toBeGreaterThan(html.indexOf('應有部分合計'));
  });

  it('同意之前沒有上傳表單', () => {
    expect(html).not.toContain('<form');
    expect(html).not.toContain('type="submit"');
    expect(html).not.toContain('選擇檔案');
  });

  it('仍然顯示人數與合計', () => {
    expect(html).toContain('已核對的共有人');
    expect(html).toContain('應有部分合計');
  });
});

describe('CoOwnerConsentPanel：能上傳', () => {
  const html = render(list());

  it('有錨點，標題與說明沿用固定文字', () => {
    expect(html).toContain(`id="${PANEL_ANCHOR_ID}"`);
    expect(html).toContain('共有人同意書');
    expect(html).toContain('出租共有物要先取得共有人的同意');
  });

  it('有上傳控制項時，法律要求的說明原文在上傳控制項之前，只出現一次', () => {
    expect(html.split(PANEL_NOTE).length - 1).toBe(1);
    expect(html.indexOf(PANEL_NOTE)).toBeLessThan(html.indexOf('選擇檔案'));
  });

  it('顯示請勿上傳身分證影本、檔案類型與大小上限（用 API 回的值）', () => {
    expect(html).toContain('請勿上傳身分證影本');
    expect(html).toContain('PDF、PNG 或 JPEG，大小不超過 10 MB。');
  });

  it('種類兩選一，文字寫請使用平台提供的同意書範本，旁邊有下載連結（MIL-269）', () => {
    expect(html).toContain('共有人同意書');
    expect(html).toContain('管理約定');
    expect(html).toContain('請使用平台提供的同意書範本。');
    expect(html).toMatch(/<a [^>]*href="\/api\/co-owner-consents\/template"[^>]*>下載同意書範本<\/a>/);
    expect(html).toMatch(/<a [^>]*href="\/api\/co-owner-consents\/template"[^>]*download/);
    expect(html).not.toContain('即將提供');
  });

  it('頁面上只有一個下載連結', () => {
    expect(html.match(/下載同意書範本/g)).toHaveLength(1);
  });

  it('涵蓋的共有人：遮罩姓名加應有部分，排除自己那一列', () => {
    expect(html).toContain('王○華（應有部分 1/3）');
    expect(html).toContain('王○美（應有部分 1/3）');
    expect(html).not.toContain('王○明');
  });

  it('檔案欄位限制類型，上傳按鈕可按', () => {
    expect(html).toContain('accept=".pdf,.png,.jpg,.jpeg"');
    expect(html).toMatch(/<button[^>]*type="submit"(?![^>]*disabled)[^>]*>/);
    expect(html).not.toContain('先撤下它');
  });

  it('沒有清單時顯示空狀態', () => {
    expect(html).toContain('還沒有上傳任何同意書。');
  });

  it('不寫 inline style', () => {
    expect(html).not.toMatch(/<(div|ul|li|p|span)[^>]* style=/);
  });
});

describe('CoOwnerConsentPanel：有待核對的同意書', () => {
  const html = render(list({ consents: [consent()], has_pending: true }));

  it('停用上傳並說明先撤下才能重傳', () => {
    expect(html).toContain('已有一份待核對的同意書。要重新上傳，請先撤下它。');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*type="submit"|<button[^>]*type="submit"[^>]*disabled=""/);
  });

  it('列表顯示種類、上傳時間、狀態標籤、涵蓋人數與撤下按鈕', () => {
    expect(html).toContain('共有人同意書（第 1 份）');
    expect(html).toContain('2026/11/20');
    expect(html).toContain('待核對');
    expect(html).toContain('涵蓋 1 位');
    expect(html).toContain('撤下');
  });

  it('不把涵蓋的列對回姓名（列表區沒有涵蓋列的姓名）', () => {
    const table = html.slice(html.indexOf('ant-table-wrapper'));
    expect(table).not.toContain('王○');
  });
});

describe('CoOwnerConsentPanel：退回與失效', () => {
  it('退回顯示退回原因的固定文字，不再有撤下按鈕', () => {
    const html = render(list({ consents: [consent({ status: 'rejected', reject_reason: 'missing_pii_signature' })] }));
    expect(html).toContain('已退回');
    expect(html).toContain('退回原因：缺同意平台處理個人資料的簽名。');
    expect(html).not.toContain('先撤下它');
    const table = html.slice(html.indexOf('ant-table-wrapper'));
    expect(table).not.toContain('撤下');
  });

  it('失效顯示失效原因的固定文字', () => {
    const html = render(list({ consents: [consent({ status: 'ended', ended_reason: 'lease_consent_withdrawn' })] }));
    expect(html).toContain('已失效');
    expect(html).toContain('失效原因：共有人撤回出租同意。');
  });

  it('退回之後沒有待核對，上傳可以再按', () => {
    const html = render(list({ consents: [consent({ status: 'rejected', reject_reason: 'unreadable' })], has_pending: false }));
    expect(html).not.toContain('已有一份待核對的同意書');
  });
});

describe('CoOwnerConsentPanel：達標之後仍然顯示', () => {
  const html = render(
    list({
      consents: [consent({ status: 'verified', covered_row_nos: [2, 3], period_start: '2026-11-01', period_end: '2027-10-31' })],
      summary: summary({ verified_count: 2, agreed_count: 3, agreed_share: { num: '1', den: '1' }, met: true, share_over_half: true, share_over_two_thirds: true }),
    }),
  );

  it('顯示已核對、同意、全部、至少要、應有部分合計與已達標', () => {
    expect(html).toContain('共有人的同意已達門檻');
    expect(html).toContain('已核對的共有人');
    expect(html).toContain('2 位');
    expect(html).toContain('3 位');
    expect(html).toContain('已達標');
  });

  it('顯示規則文字，沿用說明元件的常數', () => {
    expect(html).toContain('同意的共有人必須過半數，而且應有部分合計逾 1/2。');
    expect(html).toContain('另一種是應有部分合計逾 2/3，人數不計。');
  });

  it('已通過的清單顯示狀態與文件期間，不顯示姓名', () => {
    expect(html).toContain('已通過');
    expect(html).toContain('文件期間：2026-11-01 至 2027-10-31。');
    const table = html.slice(html.indexOf('ant-table-wrapper'));
    expect(table).not.toContain('王○');
  });

  it('已通過但目前不計入的人數有說明', () => {
    const noted = render(list({ consents: [consent({ status: 'verified', covered_row_nos: [2, 3] })], summary: summary({ verified_count: 1 }) }));
    expect(noted).toContain('已通過的同意書涵蓋 2 位，目前計入 1 位。');
  });
});

// 畫面段丙：目標是申請加租賃單位（業者主辦的合約，屋主補同意書）。
describe('CoOwnerConsentPanel：申請目標', () => {
  const REQUEST_ID = '01JREQ0000000000000000001';
  const UNIT_ID = '01JUNIT000000000000000001';
  const renderRequest = (l: CoOwnerConsentList, open: boolean, unitLabel?: string, r: PropertyOwnershipRoster | null = roster) =>
    renderToStaticMarkup(
      createElement(CoOwnerConsentPanel, { request: { requestId: REQUEST_ID, unitId: UNIT_ID, open, unitLabel }, propertyId: 'P1', initial: { list: l, roster: r } }),
    );

  it('能上傳時顯示說明、上傳表單與涵蓋的共有人，錨點帶單位 ID', () => {
    const html = renderRequest(list(), true);
    expect(html).toContain(REQUEST_PANEL_INTRO);
    expect(html).toContain('選擇檔案');
    expect(html).toContain('王○華（應有部分 1/3）');
    expect(html).toContain(`id="${PANEL_ANCHOR_ID}-${UNIT_ID}"`);
    expect(html).toContain(`co-owner-consent-upload-${UNIT_ID}`);
  });

  it('合約目標沒有這句說明', () => {
    expect(render(list())).not.toContain(REQUEST_PANEL_INTRO);
  });

  it('有 unitLabel 時顯示，用來分辨多個單位', () => {
    expect(renderRequest(list(), true, '台北市大安區和平東路一段 1 號（分租 301）')).toContain('台北市大安區和平東路一段 1 號（分租 301）');
  });

  it('total 是 1 或 summary 不是 evaluated 時沒有任何輸出', () => {
    expect(renderRequest(list({ summary: summary({ total: 1 }) }), true)).toBe('');
    expect(renderRequest(list({ summary: { status: 'no_roster' } as CoOwnerConsentSummary }), true)).toBe('');
  });

  it('未同意告知時先顯示告知，沒有上傳表單', () => {
    const html = renderRequest(list({ notice: { notice_type: 'co_owner_consent_pii', version: 1, title: '共有人同意書個資告知', text: NOTICE_TEXT, agreed: false } }), true, undefined, null);
    expect(html).toContain('【待法務確認】共有人同意書個資告知全文。');
    expect(html).not.toContain('<form');
  });

  it('已有待核對的同意書時，上傳停用並說明', () => {
    const html = renderRequest(list({ has_pending: true, consents: [consent()] }), true);
    expect(html).toContain('先撤下它');
    expect(html).toContain('撤下');
  });

  describe('申請不是已接受或合約已送出（唯讀）', () => {
    const readOnly = renderRequest(list({ consents: [consent({ status: 'verified', covered_row_nos: [2] })] }), false);

    it('顯示已有的同意書與狀態', () => {
      expect(readOnly).toContain('已通過');
      expect(readOnly).toContain('涵蓋 1 位');
    });

    it('沒有說明、告知、上傳表單與撤下', () => {
      expect(readOnly).not.toContain(REQUEST_PANEL_INTRO);
      expect(readOnly).not.toContain('<form');
      expect(readOnly).not.toContain('選擇檔案');
      expect(readOnly).not.toContain('個資告知');
      const pendingReadOnly = renderRequest(list({ has_pending: true, consents: [consent()] }), false);
      expect(pendingReadOnly).toContain('待核對');
      expect(pendingReadOnly).not.toContain('撤下');
    });

    it('法律要求的說明原文仍在畫面上，在卡片內容之後', () => {
      expect(readOnly).toContain(PANEL_NOTE);
      expect(readOnly.lastIndexOf(PANEL_NOTE)).toBeGreaterThan(readOnly.indexOf('已通過'));
    });

    it('沒有同意書的單位沒有任何輸出', () => {
      expect(renderRequest(list(), false)).toBe('');
    });
  });
});
