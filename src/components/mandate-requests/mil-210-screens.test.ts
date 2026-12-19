// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { PrincipalNoticeBlockProps } from './PrincipalNoticeBlock';
import type {
  OwnerMandateRequest,
  OwnerUnitOptions,
  PracticeMandateRequest,
  PracticeRequestCase,
  PracticeRequestPrincipal,
  PracticeRequestUnit,
  PracticeRequestUnitMark,
  PropertyGroup,
} from '@/lib/types';
import OwnerRequestFlow from './OwnerRequestFlow';
import PracticeRequestDetail from './PracticeRequestDetail';
import { PracticeRequestList } from './RequestList';

// 申請送出者資料告知與業者申請詳情的畫面（MIL-210 畫面段）。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字與狀態。這裡看的是第一次渲染：
// 告知的初始狀態由 initialNotice 給（正式使用時掛載後自己讀 GET），按鈕按下之後的行為由 principal-notice.test.ts 的純函式涵蓋。
// antd 的按鈕在兩個中文字之間插入空白，所以「同意」的標記是「同 意」。

// 擬約入口目前隱藏（DRAFT_ENTRY_AVAILABLE 是 false，#903）。這份測試驗證入口接回（#946 到 #948）之後的行為，所以把開關打開。
// 入口隱藏時的行為在 draft-entry-hidden.test.ts。
vi.mock('@/lib/mandate-requests/practice-detail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mandate-requests/practice-detail')>()),
  DRAFT_ENTRY_AVAILABLE: true,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }),
  usePathname: () => '/',
}));

const ID = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const NOTICE_TEXT = '【待法務確認】你要把房子交給業者處理。\n蒐集目的：讓業者擬定契約時知道委託人或出租人是誰。\n你可以不同意。你不同意時，本平台不會送出你的申請。';

const notice = (agreed: boolean): NonNullable<PrincipalNoticeBlockProps['initial']> => ({
  state: { notice_type: 'request_principal_sharing', version: 1, title: '申請送出者資料告知', text: NOTICE_TEXT, agreed },
});

const ownerRequest = (extra: Partial<OwnerMandateRequest> = {}): OwnerMandateRequest => ({
  id: ID,
  kind: 'management',
  kind_label: '委託管理申請',
  status: 'pending_owner',
  created_at: '2026-11-10T02:00:00.000Z',
  deadline: '2026-11-17T02:00:00.000Z',
  submitted_at: null,
  withdrawn_at: null,
  accepted_at: null,
  closed_at: null,
  closed_by: null,
  practice: { name: '北辰租賃', tax_id: '24680135', verified_kinds: ['management'] },
  draft: null,
  has_transcript: false,
  confirmed_unit_id: 'U1',
  unit_ids: [],
  consent_notice: null,
  progress: 'ready_to_submit',
  principal_notice: { recorded: false, is_submitter: null },
  ...extra,
});

const options: OwnerUnitOptions = {
  groups: [
    {
      id: 'G1',
      address: '台北市大安區和平東路二段 100 號',
      units: [
        {
          id: 'P-U1',
          rental_unit_id: 'U1',
          name: '物件 U1',
          archived_at: null,
          unit: { suffix: '0000', label: null, floor: null, unit_type: 'whole', status: 'active', display_code: null },
        },
      ],
    },
  ] as unknown as PropertyGroup[],
  states: { U1: 'submittable' },
};

function renderFlow(request: OwnerMandateRequest, extra: { canConsent?: boolean; initialNotice?: PrincipalNoticeBlockProps['initial'] } = {}): string {
  return renderToStaticMarkup(createElement(OwnerRequestFlow, { request, options, onChange: () => undefined, ...extra }));
}

const submitDisabled = (html: string): boolean => /<button[^>]*\bdisabled\b[^>]*>\s*<span>送出申請<\/span>/.test(html);
const hasButton = (html: string, label: RegExp): boolean => new RegExp(`<button[^>]*>\\s*<span>${label.source}</span>`).test(html);
const AGREE = /同\s?意/;
const OBJECT = /不同意/;
const REQUIRED_HINT = '送出申請前，請先閱讀並同意「申請送出者資料告知」';

describe('送出步驟的告知區塊', () => {
  it('還沒同意：在租賃單位清單與送出申請之間顯示告知全文與同意、不同意兩個鍵，送出停用並說明原因', () => {
    const html = renderFlow(ownerRequest(), { initialNotice: notice(false) });
    expect(html).toContain('申請送出者資料告知');
    // 全文照原文，含【待法務確認】
    expect(html).toContain('【待法務確認】你要把房子交給業者處理。');
    expect(html).toContain('蒐集目的：讓業者擬定契約時知道委託人或出租人是誰。');
    expect(hasButton(html, AGREE)).toBe(true);
    expect(hasButton(html, OBJECT)).toBe(true);
    expect(submitDisabled(html)).toBe(true);
    expect(html).toContain(REQUIRED_HINT);
    expect(html).toContain('aria-describedby="owner-submit-blocked"');
    // 順序：租賃單位清單、告知、送出申請
    expect(html.indexOf('選擇要交出的租賃單位')).toBeLessThan(html.indexOf('蒐集目的'));
    expect(html.indexOf('蒐集目的')).toBeLessThan(html.indexOf('已選 1 個租賃單位'));
  });

  it('租賃單位的資格與隱私：原文整段在清單之後', () => {
    const html = renderFlow(ownerRequest(), { initialNotice: notice(false) });
    expect(html).toContain('只有物件已成立的租賃單位能選，一次能選多個。送出前，業者看不到你選的租賃單位。');
    expect(html.indexOf('只有物件已成立的租賃單位能選')).toBeGreaterThan(html.indexOf('選擇要交出的租賃單位'));
  });

  it('告知區塊的前置程序：原文在同意與不同意的鍵之前，viewer 也看得到（與改前相同）', () => {
    const hint = '送出申請前，請先閱讀這份告知，並選擇同意或不同意。';
    const html = renderFlow(ownerRequest(), { initialNotice: notice(false) });
    expect(html).toContain(hint);
    expect(html.indexOf(hint)).toBeLessThan(html.search(/<button[^>]*>\s*<span>同\s?意<\/span>/));
    expect(renderFlow(ownerRequest(), { canConsent: false, initialNotice: notice(false) })).toContain(hint);
  });

  it('已同意：送出啟用，沒有停用的說明，仍顯示全文', () => {
    const html = renderFlow(ownerRequest(), { initialNotice: notice(true) });
    expect(submitDisabled(html)).toBe(false);
    expect(html).not.toContain(REQUIRED_HINT);
    expect(html).toContain('你已同意這份告知。');
    expect(html).toContain('蒐集目的');
  });

  it('剛按了不同意：送出停用，寫「你不同意時，本平台不會送出你的申請」，仍有同意鍵能改', () => {
    const html = renderFlow(ownerRequest(), { initialNotice: { ...notice(false), answer: 'object' } });
    expect(submitDisabled(html)).toBe(true);
    expect(html).toContain('你不同意時，本平台不會送出你的申請。要送出時，請改按「同意」。');
    expect(hasButton(html, AGREE)).toBe(true);
  });

  it('viewer：只有說明，沒有同意與不同意的鍵，也沒有告知全文，送出停用', () => {
    const html = renderFlow(ownerRequest(), { canConsent: false, initialNotice: notice(false) });
    expect(html).toContain('你的身分只能查看，不能對這份告知表態');
    expect(hasButton(html, AGREE)).toBe(false);
    expect(hasButton(html, OBJECT)).toBe(false);
    expect(html).not.toContain('蒐集目的');
    expect(submitDisabled(html)).toBe(true);
  });

  it('還沒讀到告知時：顯示載入中，送出停用，沒有按鈕', () => {
    const html = renderFlow(ownerRequest());
    expect(html).toContain('載入告知中');
    expect(submitDisabled(html)).toBe(true);
    expect(hasButton(html, AGREE)).toBe(false);
  });

  it('同意與不同意的鍵至少 44 px 高（touchTarget）', () => {
    const html = renderFlow(ownerRequest(), { initialNotice: notice(false) });
    expect(html).toMatch(/<button[^>]*class="[^"]*touchTarget[^"]*"[^>]*>\s*<span>同\s?意/);
    expect(html).toMatch(/<button[^>]*class="[^"]*touchTarget[^"]*"[^>]*>\s*<span>不同意/);
  });

  it('還沒到送出步驟時（物件還在核對）不顯示告知區塊', () => {
    const html = renderToStaticMarkup(
      createElement(OwnerRequestFlow, {
        request: ownerRequest({ progress: 'under_review' }),
        options: { ...options, states: { U1: 'in_review' } },
        onChange: () => undefined,
        initialNotice: notice(false),
      }),
    );
    expect(html).not.toContain('蒐集目的');
    expect(submitDisabled(html)).toBe(true);
  });

  it('送出得到 409 principal_notice_required 時，重新讀告知狀態並顯示告知區塊', () => {
    const source = readFileSync(join(__dirname, 'OwnerRequestFlow.tsx'), 'utf8');
    expect(source).toContain('principalNoticeRequired(json.code)');
    expect(source).toContain('setNoticeReload');
    const block = readFileSync(join(__dirname, 'PrincipalNoticeBlock.tsx'), 'utf8');
    // reloadKey 改變時重新讀 GET，讀到的結果取代本頁按過的鍵
    expect(block).toMatch(/\[reloadKey, canConsent, load\]/);
    expect(block).toContain("setAnswer('none')");
  });
});

describe('補同意（舊的申請）', () => {
  const submitted = (status: 'pending_practice' | 'accepted', recorded: boolean, is_submitter: boolean | null) =>
    ownerRequest({ status, progress: 'submitted', unit_ids: ['U1'], submitted_at: '2026-11-11T02:00:00.000Z', principal_notice: { recorded, is_submitter } });

  it('送出者：申請上沒有告知版本時，顯示全文與同意、不同意，並說明同意後業者才能讀到姓名與 email', () => {
    for (const status of ['pending_practice', 'accepted'] as const) {
      const html = renderFlow(submitted(status, false, true), { initialNotice: notice(false) });
      expect(html, status).toContain('同意後，業者才能讀到你的姓名與 email，擬定契約。');
      expect(html).toContain('蒐集目的');
      expect(hasButton(html, AGREE)).toBe(true);
      expect(hasButton(html, OBJECT)).toBe(true);
    }
  });

  it('補同意的隱私說明：送出者看得到，原文在同意鍵之前；不是送出者與 viewer 的版本沒有這句（與改前相同）', () => {
    const note = '這份申請送出時，系統沒有記錄你同意這份告知。同意後，業者才能讀到你的姓名與 email，擬定契約。';
    const html = renderFlow(submitted('accepted', false, true), { initialNotice: notice(false) });
    expect(html).toContain(note);
    expect(html.indexOf(note)).toBeLessThan(html.search(/<button[^>]*>\s*<span>同\s?意<\/span>/));
    expect(renderFlow(submitted('accepted', false, false), { initialNotice: notice(false) })).not.toContain(note);
    expect(renderFlow(submitted('accepted', false, null), { canConsent: false, initialNotice: notice(false) })).not.toContain(note);
  });

  it('不是送出者的成員：只有「請由送出申請的人同意」，沒有按鈕與全文', () => {
    const html = renderFlow(submitted('accepted', false, false), { initialNotice: notice(false) });
    expect(html).toContain('請由送出申請的人同意這份告知');
    expect(hasButton(html, AGREE)).toBe(false);
    expect(hasButton(html, OBJECT)).toBe(false);
    expect(html).not.toContain('蒐集目的');
  });

  it('申請上已有告知版本：不顯示補同意', () => {
    const html = renderFlow(submitted('accepted', true, true), { initialNotice: notice(true) });
    expect(html).not.toContain('同意後，業者才能讀到你的姓名與 email');
    expect(html).not.toContain('蒐集目的');
    expect(html).not.toContain('請由送出申請的人同意');
  });

  it('viewer：只有說明，沒有按鈕', () => {
    const html = renderFlow(submitted('accepted', false, true), { canConsent: false, initialNotice: notice(false) });
    expect(html).toContain('你的身分只能查看，不能對這份告知表態。請由送出申請的人同意。');
    expect(hasButton(html, AGREE)).toBe(false);
  });

  it('還沒送出的申請不顯示補同意', () => {
    const html = renderFlow(ownerRequest(), { initialNotice: notice(false) });
    expect(html).not.toContain('同意後，業者才能讀到你的姓名與 email');
  });
});

// 業者的申請詳情 ----------------------------------------------------------------------------------------------------------

const unit = (n: number): PracticeRequestUnit => ({ property_id: `PP${n}`, rental_unit_id: `U${n}`, name: `大安區和平東路 ${n} 號`, address: `台北市大安區和平東路二段 ${n} 號` });

const practiceRequest = (extra: Partial<PracticeMandateRequest> = {}): PracticeMandateRequest => ({
  id: ID,
  kind: 'management',
  kind_label: '委託管理申請',
  status: 'accepted',
  created_at: '2026-11-10T02:00:00.000Z',
  deadline: '2026-12-10T02:00:00.000Z',
  submitted_at: '2026-11-11T02:00:00.000Z',
  withdrawn_at: null,
  accepted_at: '2026-11-12T02:00:00.000Z',
  manager_employment_id: 'E1',
  closed_at: null,
  closed_by: null,
  draft: null,
  transcript_file_name: null,
  unit_count: 1,
  units: [unit(1)],
  ...extra,
});

const GRANTED: PracticeRequestPrincipal = { access: 'granted', display_name: '王先生', email: 'wang@example.com' };
const MARKS: PracticeRequestUnitMark[] = [
  { rental_unit_id: 'U1', building_no: '1234', rights: { kind: 'whole' } },
  { rental_unit_id: 'U2', building_no: '1235', rights: { kind: 'share', num: 1, den: 3 } },
];

function renderPractice(
  request: PracticeMandateRequest,
  extra: Partial<{ isAdmin: boolean; canDraft: boolean; principal: PracticeRequestPrincipal; cases: PracticeRequestCase[]; unitMarks: PracticeRequestUnitMark[] }> = {},
): string {
  return renderToStaticMarkup(
    createElement(PracticeRequestDetail, {
      request,
      isAdmin: true,
      canDraft: true,
      candidates: [],
      managerName: '林小姐',
      managerCertificateNo: '內授營字第 300001 號',
      unitMarks: MARKS,
      principal: GRANTED,
      cases: [],
      ...extra,
    }),
  );
}

const draftButton = (html: string, label: string): string | null => html.match(new RegExp(`<button[^>]*>\\s*<span>${label}</span>`))?.[0] ?? null;
const DRAFT_MANAGEMENT = '擬定委託管理合約';

describe('業者的申請詳情：已接受', () => {
  it('受託的租賃單位：逐單位列名稱、地址、建號與委託人的權利範圍', () => {
    const html = renderPractice(practiceRequest({ units: [unit(1), unit(2)], unit_count: 2 }));
    expect(html).toContain('受託的租賃單位');
    expect(html).toContain('大安區和平東路 1 號');
    expect(html).toContain('台北市大安區和平東路二段 2 號');
    expect(html).toContain('1234');
    expect(html).toContain('全部');
    expect(html).toContain('3分之1');
    // 不顯示其他共有人、謄本與屋主的其他申請
    for (const leak of ['共有人', '謄本', '其他申請', '打開', '開啟']) expect(html, leak).not.toContain(leak);
  });

  it('沒有對應的建號與權利範圍時，顯示未核對', () => {
    const html = renderPractice(practiceRequest(), { unitMarks: [] });
    expect(html).toContain('未核對');
  });

  it('admin 與 staff 看到委託人（姓名、email）與管理人員（姓名、證號）', () => {
    for (const isAdmin of [true, false]) {
      const html = renderPractice(practiceRequest(), { isAdmin });
      expect(html).toContain('委託人與管理人員');
      expect(html).toContain('王先生');
      expect(html).toContain('wang@example.com');
      expect(html).toContain('林小姐');
      expect(html).toContain('內授營字第 300001 號');
    }
  });

  it('viewer 看不到委託人的姓名與 email，仍看得到管理人員與租賃單位', () => {
    const html = renderPractice(practiceRequest(), { isAdmin: false, canDraft: false, principal: { access: 'hidden' } });
    expect(html).not.toContain('王先生');
    expect(html).not.toContain('wang@example.com');
    expect(html).toContain('林小姐');
    expect(html).toContain('受託的租賃單位');
    expect(html).toContain('你的身分只能查看，不顯示委託人的姓名與 email。');
  });

  it('委託管理：「下一步」有一顆「擬定委託管理合約」，啟用', () => {
    const html = renderPractice(practiceRequest());
    const button = draftButton(html, DRAFT_MANAGEMENT);
    expect(button).not.toBeNull();
    expect(button).not.toContain('disabled');
    expect(button).toContain('ant-btn-primary');
    expect(html).not.toContain('前往案件');
  });

  it('委託管理：申請已有案件時，改顯示前往案件，不再顯示建立按鈕', () => {
    const html = renderPractice(practiceRequest(), { cases: [{ id: 'CASE1', case_kind: 'management', state: 'draft', property_id: null }] });
    expect(html).toContain('前往案件');
    expect(html).toContain('href="/cases/CASE1"');
    expect(html).not.toContain(DRAFT_MANAGEMENT);
  });

  it('讀不到委託人：擬約停用，寫「屋主還沒有同意資料告知，不能擬約」，不顯示委託人', () => {
    const html = renderPractice(practiceRequest(), { principal: { access: 'unavailable' } });
    const button = draftButton(html, DRAFT_MANAGEMENT);
    expect(button).toContain('disabled');
    expect(html).toContain('屋主還沒有同意資料告知，不能擬約。');
    expect(html).not.toContain('wang@example.com');
  });

  it('viewer 不能擬約：沒有擬約按鈕，寫明只有管理員與成員能擬約', () => {
    const html = renderPractice(practiceRequest(), { isAdmin: false, canDraft: false, principal: { access: 'hidden' } });
    expect(draftButton(html, DRAFT_MANAGEMENT)).toBeNull();
    expect(html).toContain('只有組織的管理員與一般成員能擬約。');
  });

  it('已接受但租賃單位是空的（申請失效、屋主賣掉房子）：寫「這份申請已失效，不能擬約」，沒有按鈕，也沒有租賃單位區塊', () => {
    const html = renderPractice(practiceRequest({ units: [], unit_count: 1 }), { principal: { access: 'unavailable' }, unitMarks: [] });
    expect(html).toContain('這份申請已失效，不能擬約。');
    expect(draftButton(html, DRAFT_MANAGEMENT)).toBeNull();
    expect(html).not.toContain('受託的租賃單位');
  });

  it('管理員仍有結束申請，與擬約按鈕並列', () => {
    const html = renderPractice(practiceRequest());
    expect(html).toContain('結束申請');
    expect(html).toContain(DRAFT_MANAGEMENT);
  });

  it('接受前沒有擬約入口、沒有租賃單位區塊與委託人', () => {
    const html = renderPractice(practiceRequest({ status: 'pending_practice', accepted_at: null, manager_employment_id: null, units: [] }), { principal: { access: 'hidden' } });
    expect(html).not.toContain('受託的租賃單位');
    expect(html).not.toContain('委託人與管理人員');
    expect(html).not.toContain(DRAFT_MANAGEMENT);
    expect(html).toContain('代填的物件資料');
  });
});

describe('業者的申請詳情：住宅包租申請逐租賃單位擬約', () => {
  const master = (cases: PracticeRequestCase[] = [], extra: Partial<PracticeMandateRequest> = {}) =>
    renderPractice(practiceRequest({ kind: 'master_lease', kind_label: '住宅包租申請', units: [unit(1), unit(2)], unit_count: 2, ...extra }), { cases });

  it('每個租賃單位一列，各有「擬定包租合約」，連到建約精靈並帶申請 ID', () => {
    const html = master();
    expect([...html.matchAll(/擬定包租合約/g)].length).toBeGreaterThanOrEqual(2);
    expect(html).toContain(`href="/contracts/new?property=PP1&amp;kind=master_lease&amp;request=${ID}"`);
    expect(html).toContain(`href="/contracts/new?property=PP2&amp;kind=master_lease&amp;request=${ID}"`);
    // 同名連結有對象
    expect(html).toContain('aria-label="擬定包租合約，大安區和平東路 1 號"');
    // 住宅包租申請「下一步」沒有委託管理的按鈕
    expect(html).not.toContain(DRAFT_MANAGEMENT);
  });

  it('已有該單位的包租案件：那一列改成前往案件', () => {
    const html = master([{ id: 'CASE9', case_kind: 'master_lease', state: 'draft', property_id: 'PP2' }]);
    expect(html).toContain('href="/cases/CASE9"');
    expect(html).toContain('aria-label="前往案件，大安區和平東路 2 號"');
    expect(html).toContain(`property=PP1&amp;kind=master_lease`);
    expect(html).not.toContain(`property=PP2&amp;kind=master_lease`);
  });

  it('讀不到委託人：沒有擬約連結，寫原因', () => {
    const html = renderPractice(practiceRequest({ kind: 'master_lease', units: [unit(1)] }), { principal: { access: 'unavailable' } });
    expect(html).not.toContain('kind=master_lease');
    expect(html).toContain('屋主還沒有同意資料告知，不能擬約。');
  });
});

describe('業者的申請列表', () => {
  it('接受之後仍顯示租賃單位的數量（業者接受後看得到租賃單位）', () => {
    const html = renderToStaticMarkup(createElement(PracticeRequestList, { requests: [practiceRequest({ unit_count: 3 })], canCreate: true }));
    expect(html).toContain('3 個');
  });
});

describe('業者端的元件不洩漏屋主端的告知狀態', () => {
  it('業者的元件不匯入屋主的告知規則', () => {
    for (const file of ['PracticeRequestDetail.tsx', 'RequestUnitsSection.tsx', 'RequestPartiesSection.tsx', 'DraftContractEntry.tsx']) {
      const source = readFileSync(join(__dirname, file), 'utf8');
      expect(source, file).not.toMatch(/principal-notice|PrincipalNoticeBlock|owner-steps/);
    }
  });
});
