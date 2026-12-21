// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CASE_CO_OWNER_TEXT, CO_OWNER_GAP_TEXT } from '@/lib/case-detail/co-owner-consent';
import type { CaseDetailCoOwnerConsent } from '@/lib/case-detail/view';
import { NOTICE_AGREE_LABEL, NOTICE_OBJECT_LABEL, PENDING_BLOCK_TEXT, TEMPLATE_DOWNLOAD_PATH, UPLOAD_LABEL, WITHDRAW_BODY, WITHDRAW_LABEL } from '@/lib/co-owner-consent/panel-text';
import type { CoOwnerConsentList, CoOwnerConsentSummary, CoOwnerConsentView, PropertyOwnershipRoster } from '@/lib/types';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import CaseCoOwnerConsent from './CaseCoOwnerConsent';

// 案件詳情的共有人同意區（#1052）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查文字與結構；
// 掛載後的讀取用 initial 帶入。屋主主辦的案件看得到票數與每位共有人一列；業者主辦的案件只有完成了沒有與原因。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }) }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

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
  uploaded_at: '2026-12-01T01:00:00.000Z',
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
  notice: { notice_type: 'co_owner_consent_pii', version: 1, title: '共有人同意書個資告知', text: '告知全文。', agreed: true },
  requirements: '請上傳書面同意書。請勿上傳身分證影本。',
  max_bytes: 10 * 1024 * 1024,
  ...over,
});
const roster: PropertyOwnershipRoster = {
  ownership_type: 'common',
  printed_on: '2026-11-20',
  recorded: true,
  row_count: 3,
  rows: [
    { row_no: 1, registration_seq: null, holder_masked: '王○明', share_num: 1, share_den: 3, share_presumed: false, is_mine: true },
    { row_no: 2, registration_seq: null, holder_masked: '王○華', share_num: 1, share_den: 3, share_presumed: false, is_mine: false },
    { row_no: 3, registration_seq: null, holder_masked: '李○美', share_num: 1, share_den: 3, share_presumed: true, is_mine: false },
  ] as PropertyOwnershipRoster['rows'],
};

const manage = (over: Partial<Extract<CaseDetailCoOwnerConsent, { mode: 'manage' }>> = {}): CaseDetailCoOwnerConsent => ({
  mode: 'manage',
  met: false,
  gap: 'consent_missing',
  contractId: 'K1',
  propertyId: 'P1',
  draft: true,
  ...over,
});
const render = (view: CaseDetailCoOwnerConsent, initial?: { list: CoOwnerConsentList; roster?: PropertyOwnershipRoster | null }, props: { primary?: boolean } = {}) =>
  renderToStaticMarkup(createElement(CaseCoOwnerConsent, { view, initial, ...props }));

describe('屋主主辦的案件：票數與每位共有人一列', () => {
  const html = render(manage(), { list: list({ consents: [consent({ status: 'verified', covered_row_nos: [2] })] }), roster });
  const t = text(html);

  it('寫出人數與應有部分合計、門檻說明，與面板同一組文字', () => {
    expect(t).toContain('共有人的同意還沒達門檻');
    expect(t).toContain('全部共有人');
    expect(t).toContain('3 位');
    expect(t).toContain('同意的共有人必須過半數');
    expect(t).toContain('1/3');
  });

  it('每位共有人一列：遮罩姓名、應有部分、狀態；簽約人自己標「你」', () => {
    expect(t).toContain('王○明');
    expect(t).toContain('你（簽約人）');
    expect(t).toContain('王○華');
    expect(t).toContain('已通過');
    expect(t).toContain('李○美');
    expect(t).toContain('尚未取得同意');
    expect(html.match(/<li[^>]*data-row=/g)?.length).toBe(3);
  });

  it('沒有電話、email 與聯絡方式的欄位', () => {
    expect(html).not.toMatch(/@|電話|手機|mailto:|tel:/);
  });

  it('說明沒完成的原因：還缺共有人同意，並告訴屋主在這裡上傳', () => {
    expect(t).toContain(CO_OWNER_GAP_TEXT.consent_missing);
  });
});

describe('表態告知', () => {
  const html = render(manage(), { list: list({ notice: { notice_type: 'co_owner_consent_pii', version: 1, title: '共有人同意書個資告知', text: '告知全文。', agreed: false } }), roster });
  it('還沒同意告知：顯示告知全文與同意、不同意兩顆按鈕，沒有上傳表單', () => {
    expect(text(html)).toContain('告知全文。');
    expect(html).toContain(`>${NOTICE_AGREE_LABEL}<`);
    expect(html).toContain(`>${NOTICE_OBJECT_LABEL}<`);
    expect(html).not.toContain('type="file"');
    expect(html).not.toContain(UPLOAD_LABEL);
  });
});

describe('上傳表單', () => {
  const html = render(manage(), { list: list(), roster });
  it('同意告知之後：選文件種類、檔案、涵蓋的共有人（不含自己）與送出', () => {
    expect(html).toContain('type="file"');
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('role="checkbox"');
    expect(html.match(/role="checkbox"/g)?.length).toBe(2);
    expect(text(html)).toContain('王○華（應有部分 1/3）');
    expect(text(html)).toContain('李○美（應有部分 1/3，平台推定均等）');
    expect(html).toContain(`>${UPLOAD_LABEL}<`);
  });
  it('共有人同意書範本的下載連結在種類欄的說明處', () => {
    expect(html).toContain(`href="${TEMPLATE_DOWNLOAD_PATH}"`);
    expect(html).toContain('download');
  });
  it('欄位都有標籤；表單用 noValidate 由程式檢查，錯誤訊息關聯到欄位', () => {
    expect(html).toMatch(/<label[^>]*for="[^"]+"[^>]*>同意書檔案/);
    expect(readRepoFile('src/components/case-detail/CaseCoOwnerConsent.tsx')).toContain('errorProps(');
    expect(readRepoFile('src/components/case-detail/CaseCoOwnerConsent.tsx')).toContain('uploadErrorsOf(');
  });
  it('已有待核對的同意書：寫出要先撤下，表單停用', () => {
    const pending = render(manage(), { list: list({ has_pending: true, consents: [consent()] }), roster });
    expect(text(pending)).toContain(PENDING_BLOCK_TEXT);
    expect(pending).toMatch(/<button[^>]*disabled=""[^>]*>上傳同意書</);
  });
  it('表單停用時，文件種類的單選組也交給 Radix 停用：外框不再是一個沒有作用的 Tab 停駐點', () => {
    // fieldset 的 disabled 只讓原生按鈕不能聚焦，Radix 的 roving focus 不知道，仍把單選組外框設成 tabindex=0。
    // 單選組自己收到 disabled，才會有 data-disabled 並把外框設成 tabindex=-1（可用性量測：焦點不可見）
    const group = (html: string) => html.match(/<div[^>]*role="radiogroup"[^>]*>/)?.[0] ?? '';
    const pending = group(render(manage(), { list: list({ has_pending: true, consents: [consent()] }), roster }));
    expect(pending).toContain('data-disabled');
    expect(group(render(manage(), { list: list(), roster }))).not.toContain('data-disabled');
  });
  it('有主要動作時，上傳按鈕不是 primary；沒有時是 primary（每個畫面至多一顆）', () => {
    expect(render(manage(), { list: list(), roster }, { primary: false })).toMatch(/<button[^>]*data-variant="outline"[^>]*>上傳同意書</);
    expect(render(manage(), { list: list(), roster }, { primary: true })).toMatch(/<button[^>]*data-variant="default"[^>]*>上傳同意書</);
  });
});

describe('已上傳的同意書與查核結果', () => {
  const consents = [
    consent({ id: 'A', seq: 1, status: 'rejected', reject_reason: 'unreadable', covered_row_nos: [2] }),
    consent({ id: 'B', seq: 2, status: 'ended', ended_reason: 'lease_consent_withdrawn', covered_row_nos: [3] }),
    consent({ id: 'C', seq: 3, status: 'pending_review', covered_row_nos: [2] }),
    consent({ id: 'D', seq: 4, status: 'verified', covered_row_nos: [3] }),
  ];
  const html = render(manage(), { list: list({ consents, has_pending: true }), roster });
  it('待核對、已通過、已退回與原因、已失效與原因都寫出來', () => {
    const t = text(html);
    for (const word of ['待核對', '已通過', '已退回', '已失效', '退回原因：無法辨識。', '失效原因：共有人撤回出租同意。']) expect(t).toContain(word);
  });
  it('草稿時待核對的同意書有「撤下」，其他狀態沒有；撤下要確認', () => {
    expect(html.match(new RegExp(`>${WITHDRAW_LABEL}<`, 'g'))?.length).toBe(1);
    const src = readRepoFile('src/components/case-detail/CaseCoOwnerConsent.tsx');
    expect(src).toContain('AlertDialog');
    expect(WITHDRAW_BODY).toContain('撤下後');
  });
});

describe('送簽後同意書不可改', () => {
  const html = render(manage({ draft: false }), { list: list({ consents: [consent()] }), roster });
  it('沒有告知、上傳表單與撤下；寫明不能再改，仍看得到狀態', () => {
    expect(html).not.toContain('type="file"');
    expect(html).not.toContain(`>${WITHDRAW_LABEL}<`);
    expect(html).not.toContain(`>${NOTICE_AGREE_LABEL}<`);
    expect(text(html)).toContain(CASE_CO_OWNER_TEXT.sentNote);
    expect(text(html)).toContain('待核對');
  });
});

describe('沒完成的原因分開寫', () => {
  it('出面的屋主不在最新的所有權部上：寫原因，不叫屋主找共有人簽名，沒有上傳表單', () => {
    const html = render(manage({ gap: 'signer_not_on_roster' }), { list: list({ summary: { status: 'signer_not_on_roster' } }), roster: null });
    const t = text(html);
    expect(t).toContain(CO_OWNER_GAP_TEXT.signer_not_on_roster);
    expect(t).not.toContain(CO_OWNER_GAP_TEXT.consent_missing);
    expect(html).not.toContain('type="file"');
    expect(t).not.toMatch(/簽名|請上傳/);
  });
  it('來源申請已經無效：寫原因', () => {
    const html = render({ mode: 'status', met: null, gap: 'source_invalid' });
    expect(text(html)).toContain(CO_OWNER_GAP_TEXT.source_invalid);
  });
  it('同意已完成：寫已完成，沒有原因', () => {
    const html = render({ mode: 'status', met: true, gap: null });
    expect(text(html)).toContain(CASE_CO_OWNER_TEXT.metText);
    expect(text(html)).not.toContain('還缺');
  });
});

describe('業者主辦的案件：只有完成了沒有與原因', () => {
  const html = render({ mode: 'status', met: false, gap: 'unclear' });
  it('沒有票數、姓名、列號、上傳與撤下', () => {
    const t = text(html);
    expect(t).toContain(CO_OWNER_GAP_TEXT.unclear);
    // 原因不明時，不得斷定同意書由屋主補上
    expect(t).not.toContain(CASE_CO_OWNER_TEXT.statusNote);
    expect(html).not.toMatch(/type="file"|role="checkbox"|data-row=/);
    expect(t).not.toMatch(/\d+ 位|門檻|應有部分|王|李/);
    expect(html).not.toContain(UPLOAD_LABEL);
  });
  it('屋主在這種案件：看到狀態，加到申請詳情的連結', () => {
    const owner = render({ mode: 'owner_member', met: false, gap: 'unclear', requestId: 'R1' });
    expect(owner).toContain('href="/requests/R1"');
    expect(text(owner)).toContain(CASE_CO_OWNER_TEXT.requestCheckLink);
    expect(text(owner)).not.toContain(CASE_CO_OWNER_TEXT.requestLink);
    expect(text(owner)).not.toContain(CASE_CO_OWNER_TEXT.ownerMemberNote);
    expect(owner).not.toMatch(/type="file"|role="checkbox"/);
    expect(render({ mode: 'owner_member', met: false, gap: 'unclear', requestId: null })).toContain('href="/requests"');
  });
});

describe('原因確定是缺同意書時才寫補同意書', () => {
  it('屋主在業者主辦的案件、確定缺同意書：寫同意書在申請詳情補，連結是補同意書', () => {
    const owner = render({ mode: 'owner_member', met: false, gap: 'consent_missing', requestId: 'R1' });
    expect(text(owner)).toContain(CASE_CO_OWNER_TEXT.ownerMemberNote);
    expect(text(owner)).toContain(CASE_CO_OWNER_TEXT.requestLink);
  });
});

describe('新版共用元件', () => {
  it('不使用 antd 與舊版面板，不另寫一份文字', () => {
    const src = readRepoFile('src/components/case-detail/CaseCoOwnerConsent.tsx');
    expect(src).not.toMatch(/^import .*(from 'antd'|CoOwnerConsentPanel|@ant-design)/m);
    expect(src).toContain("@/lib/co-owner-consent/panel-text");
    expect(src).toContain('@/components/reui/ui/');
  });
});
