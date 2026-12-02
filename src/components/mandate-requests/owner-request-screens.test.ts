// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import Workbench from '@/components/Workbench';
import { ownerRequestReminders, REVIEW_TARGET_TEXT } from '@/lib/mandate-requests/owner-steps';
import {
  OWNER_REQUEST_STEPS,
  type OwnerMandateRequest,
  type OwnerRequestStep,
  type OwnerUnitOptions,
  type PracticeMandateRequest,
  type PropertyGroup,
  type UnitOptionState,
} from '@/lib/types';
import OwnerRequestFlow from './OwnerRequestFlow';
import OwnerRequestSteps from './OwnerRequestSteps';
import OwnerTranscriptStep from './OwnerTranscriptStep';
import PracticeRequestDetail from './PracticeRequestDetail';
import { PracticeRequestList } from './RequestList';
import { ownerSteps } from '@/lib/mandate-requests/owner-steps';

// 物件成立才能送出申請的畫面（MIL-224 畫面段）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字與狀態。
// 這裡看的是第一次渲染的結果：選單由 server component 載入後傳進來，client 才會做的讀取（useEffect）不在範圍內。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }),
  usePathname: () => '/',
}));

const ID = '01HZZZZZZZZZZZZZZZZZZZZZZZ';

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
  draft: { name: '大安區兩房', address: '台北市大安區和平東路二段 100 號' },
  has_transcript: false,
  confirmed_unit_id: null,
  unit_ids: [],
  consent_notice: null,
  progress: 'not_confirmed',
  principal_notice: { recorded: false, is_submitter: null },
  ...extra,
});

const unit = (id: string, propertyId: string) =>
  ({
    id: propertyId,
    rental_unit_id: id,
    name: `物件 ${id}`,
    archived_at: null,
    unit: { suffix: '0000', label: null, floor: null, unit_type: 'whole', status: 'active', display_code: null },
  }) as unknown as PropertyGroup['units'][number];

const options = (states: Record<string, UnitOptionState>): OwnerUnitOptions => ({
  groups: [
    {
      id: 'G1',
      address: '台北市大安區和平東路二段 100 號',
      units: Object.keys(states).map((id) => unit(id, `P-${id}`)),
    },
  ] as unknown as PropertyGroup[],
  states,
});

// 這個檔案的測試看的是步驟與選單，不是告知：預設屋主已同意告知（MIL-210 畫面段），送出鍵才由單位的選取決定。告知本身的畫面在 mil-210-screens.test.ts。
const AGREED_NOTICE = { state: { notice_type: 'request_principal_sharing', version: 1, title: '申請送出者資料告知', text: '告知全文', agreed: true } };

function renderFlow(request: OwnerMandateRequest, unitOptions: OwnerUnitOptions | null): string {
  return renderToStaticMarkup(createElement(OwnerRequestFlow, { request, options: unitOptions, onChange: () => undefined, initialNotice: AGREED_NOTICE }));
}

/** 「送出申請」按鈕是不是停用的。 */
const submitDisabled = (html: string): boolean => /<button[^>]*\bdisabled\b[^>]*>\s*<span>送出申請<\/span>/.test(html);

describe('三個步驟（連結頁與申請詳情共用的 OwnerRequestFlow）', () => {
  const cases: Array<[OwnerRequestStep, string[], RegExp[]]> = [
    ['not_confirmed', ['process', 'wait', 'wait'], [/先確認業者代填的資料，再上傳謄本/]],
    ['confirmed_awaiting_transcript', ['process', 'wait', 'wait'], [/資料已確認。請上傳謄本/]],
    ['under_review', ['finish', 'process', 'wait'], [/平台核對中。核對的目標時間是 1 個工作日/]],
    ['not_passed', ['finish', 'error', 'wait'], [/核對沒通過。請修正後重新送出謄本/]],
    ['ready_to_submit', ['finish', 'finish', 'process'], [/核對通過，物件已成立/, /選租賃單位，再送出申請/]],
    ['submitted', ['finish', 'finish', 'finish'], []],
  ];

  it.each(cases)('%s：顯示三個步驟與目前的位置', (progress, states, texts) => {
    const view = ownerSteps(ownerRequest({ progress }), null);
    const html = renderToStaticMarkup(createElement(OwnerRequestSteps, { view: view! }));
    for (const title of ['登錄物件並交謄本', '平台核對', '送出申請']) expect(html).toContain(title);
    // 每個步驟項目恰有一個狀態 class，順序與三個步驟相同
    const items = [...html.matchAll(/class="ant-steps-item ant-steps-item-(wait|process|finish|error)/g)].map((m) => m[1]);
    expect(items).toEqual(states);
    for (const text of texts) expect(html).toMatch(text);
  });

  it('步驟區塊有名稱，狀態用文字說明，不只靠顏色', () => {
    const view = ownerSteps(ownerRequest({ progress: 'not_passed' }), null);
    const html = renderToStaticMarkup(createElement(OwnerRequestSteps, { view: view! }));
    expect(html).toContain('aria-label="申請的步驟"');
    expect(html).toContain('核對沒通過');
  });

  it('連結失效（progress 是 null）時，流程不顯示步驟', () => {
    const html = renderFlow(ownerRequest({ progress: null }), options({}));
    expect(html).not.toContain('申請的步驟');
  });

  it('流程本身顯示步驟，位置跟著 progress', () => {
    const html = renderFlow(ownerRequest({ progress: 'under_review', confirmed_unit_id: 'U1' }), options({ U1: 'in_review' }));
    expect(html).toContain('申請的步驟');
    expect(html).toContain('平台核對中');
  });
});

describe('謄本上傳的入口（重用物件頁的謄本區塊）', () => {
  const withUnit = (progress: OwnerRequestStep) => renderFlow(ownerRequest({ progress, confirmed_unit_id: 'U1' }), options({ U1: 'no_transcript' }));

  it.each(['confirmed_awaiting_transcript', 'under_review', 'not_passed'] as const)('%s：已確認的租賃單位有謄本區塊', (progress) => {
    expect(withUnit(progress)).toContain('上傳第二類謄本，平台核對後，物件才會成立。');
  });

  it('謄本說明的原文在畫面上，在內容區（上傳控制項載入前的位置）之前', () => {
    const html = renderToStaticMarkup(createElement(OwnerTranscriptStep, { propertyId: 'P1', step: 'confirmed_awaiting_transcript', onChanged: () => undefined }));
    const note = '上傳第二類謄本，平台核對後，物件才會成立。';
    expect(html).toContain(note);
    // 靜態渲染時上傳控制項還沒載入，內容區是讀取中的骨架；說明必須在它之前，載入後上傳控制項取代骨架的位置
    expect(html.indexOf(note)).toBeLessThan(html.indexOf('ant-skeleton'));
  });

  it('還沒確認資料或物件已成立時，沒有謄本區塊', () => {
    expect(renderFlow(ownerRequest({ progress: 'not_confirmed' }), options({ U1: 'no_transcript' }))).not.toContain('上傳第二類謄本');
    expect(renderFlow(ownerRequest({ progress: 'ready_to_submit', confirmed_unit_id: 'U1' }), options({ U1: 'submittable' }))).not.toContain('上傳第二類謄本');
  });

  it('代填資料的登錄效力與物件成立的條件，原文留在代填資料之後', () => {
    const html = renderFlow(ownerRequest({ progress: 'not_confirmed' }), options({}));
    expect(html).toContain('確認後，這份資料成為你的登錄申請。平台核對謄本通過後，物件才成立。確認前，這些資料不算登錄。');
    expect(html).not.toContain('請確認內容。');
  });

  it('代填資料還沒確認時，仍有同意與不同意的按鈕，按鈕至少 44 px 高', () => {
    const html = renderFlow(
      ownerRequest({ progress: 'not_confirmed', consent_notice: { notice_type: 'transcript_id_pii', version: 3, title: '謄本個資告知', text: '告知全文' } }),
      options({}),
    );
    expect(html).toContain('同意並確認資料');
    expect(html).toContain('不同意，仍確認資料');
    expect(html.match(/<button[^>]*class="[^"]*touchTarget[^"]*"/g)?.length).toBeGreaterThanOrEqual(2);
  });
});

describe('租賃單位的選單', () => {
  const states: Record<string, UnitOptionState> = { U1: 'submittable', U2: 'in_review', U3: 'not_passed', U4: 'no_transcript' };

  it('只有能送出的單位能選，其餘列出並各有一句說明', () => {
    const html = renderFlow(ownerRequest({ progress: 'ready_to_submit', draft: null }), options(states));
    expect(html).toContain('物件 U1');
    expect(html).toContain('物件 U2');
    expect(html).toContain('平台核對中，通過後才能選。核對的目標時間是 1 個工作日。');
    expect(html).toContain('核對沒通過。請修正後重新送出謄本。');
    expect(html).toContain('還沒交謄本。請先上傳謄本。');
    // 三個不能選的單位核取方塊都停用，能選的那個不停用，名稱就是核取方塊的標籤
    expect(html.match(/<input[^>]*ant-checkbox-input[^>]*disabled/g)?.length).toBe(3);
    const wrappers = [...html.matchAll(/<label class="ant-checkbox-wrapper([^"]*)"[^>]*>(?:(?!<\/label>)[\s\S])*?(物件 U\d)/g)];
    expect(wrappers.map((m) => [m[2], m[1].includes('disabled')])).toEqual([
      ['物件 U1', false],
      ['物件 U2', true],
      ['物件 U3', true],
      ['物件 U4', true],
    ]);
    // 不能選的原因用 aria-describedby 關聯
    expect(html).toContain('aria-describedby="unit-reason-U2"');
    expect(html).toContain('id="unit-reason-U2"');
  });

  it('需要動手的單位有前往登錄申請的連結，核對中沒有', () => {
    const html = renderFlow(ownerRequest({ progress: 'ready_to_submit', draft: null }), options(states));
    expect(html).toContain('href="/registrations/P-U3"');
    expect(html).toContain('href="/registrations/P-U4"');
    expect(html).not.toContain('href="/registrations/P-U2"');
  });

  it('選單還沒載入時顯示載入中，送出停用', () => {
    const html = renderFlow(ownerRequest({ progress: 'not_confirmed' }), null);
    expect(html).toContain('載入中');
    expect(submitDisabled(html)).toBe(true);
  });
});

describe('送出申請的按鈕', () => {
  it('核對中：停用，旁邊說明要等平台核對通過，並寫出目標時間是 1 個工作日', () => {
    const html = renderFlow(ownerRequest({ progress: 'under_review', confirmed_unit_id: 'U1' }), options({ U1: 'in_review' }));
    expect(submitDisabled(html)).toBe(true);
    expect(html).toContain('平台核對通過後，才能送出申請。核對的目標時間是 1 個工作日。');
    expect(html).toContain('aria-describedby="owner-submit-blocked"');
    expect(html).toContain(REVIEW_TARGET_TEXT);
  });

  it('未通過：停用，說明修正後重新送出謄本', () => {
    const html = renderFlow(ownerRequest({ progress: 'not_passed', confirmed_unit_id: 'U1' }), options({ U1: 'not_passed' }));
    expect(submitDisabled(html)).toBe(true);
    expect(html).toContain('核對沒通過。請修正後重新送出謄本。核對通過後，才能送出申請。');
  });

  it('物件已成立但還沒選單位：停用，沒有等核對的說明', () => {
    const html = renderFlow(ownerRequest({ progress: 'ready_to_submit', confirmed_unit_id: 'U1' }), options({ U1: 'submittable' }));
    expect(html).not.toContain('owner-submit-blocked');
    expect(html).toContain('已選 1 個租賃單位');
    expect(submitDisabled(html)).toBe(false);
  });

  it('送出按鈕至少 44 px 高：帶 touchTarget class', () => {
    const html = renderFlow(ownerRequest({ progress: 'ready_to_submit', confirmed_unit_id: 'U1' }), options({ U1: 'submittable' }));
    expect(html).toMatch(/<button[^>]*class="[^"]*touchTarget[^"]*"[^>]*>\s*<span>送出申請/);
  });

  it('已確認的租賃單位還沒成立時，不算已選', () => {
    const html = renderFlow(ownerRequest({ progress: 'under_review', confirmed_unit_id: 'U1' }), options({ U1: 'in_review' }));
    expect(html).toContain('已選 0 個租賃單位');
  });
});

describe('連結已過期', () => {
  it('屋主有登錄申請或物件時，說明連結已過期、它們都還在，請業者再給新連結', () => {
    const html = renderFlow(ownerRequest({ status: 'expired', progress: null, draft: null }), options({ U1: 'in_review' }));
    expect(html).toContain('申請連結已過期');
    expect(html).toContain('你登錄的物件與登錄申請都還在。請向業者再要一個新的連結。');
    expect(html).not.toContain('北辰租賃');
    expect(html).not.toContain('申請的步驟');
  });

  it('什麼都沒登錄時，不說它們還在', () => {
    const html = renderFlow(ownerRequest({ status: 'expired', progress: null, draft: null }), options({}));
    expect(html).toContain('申請連結已過期');
    expect(html).not.toContain('都還在');
    expect(html).toContain('請向業者再要一個新的連結。');
  });
});

describe('工作台的申請提示', () => {
  const render = (reminders: ReturnType<typeof ownerRequestReminders>) =>
    renderToStaticMarkup(createElement(Workbench, { contracts: [], progress: {}, propertyCount: 0, requestReminders: reminders }));

  it('物件已成立而且能送出：顯示「物件已成立，能送出申請了」，連到申請頁', () => {
    const html = render(ownerRequestReminders([ownerRequest({ progress: 'ready_to_submit' })]));
    expect(html).toContain('物件已成立，能送出申請了');
    expect(html).toContain(`href="/requests/${ID}"`);
    // 同名按鈕有對象：可存取名稱包含看得見的「前往申請」
    expect(html).toContain('aria-label="前往申請，「北辰租賃」的委託管理申請"');
  });

  it('還沒成立：顯示申請還沒送出，連到申請頁', () => {
    const html = render(ownerRequestReminders([ownerRequest({ progress: 'under_review' })]));
    expect(html).toContain('「北辰租賃」的委託管理申請還沒送出');
    expect(html).toContain(`href="/requests/${ID}"`);
  });

  it('連結失效或已送出的申請不提示', () => {
    const html = render(ownerRequestReminders([ownerRequest({ status: 'expired', progress: null }), ownerRequest({ status: 'pending_practice', progress: 'submitted' })]));
    expect(html).not.toContain('還沒送出的申請');
    expect(html).not.toContain('前往申請');
  });

  it('沒有提示時，工作台與沒有這個屬性時相同', () => {
    const withEmpty = render([]);
    const without = renderToStaticMarkup(createElement(Workbench, { contracts: [], progress: {}, propertyCount: 0 }));
    expect(withEmpty).toBe(without);
  });
});

describe('業者端的畫面不得因屋主的進度而不同（ADR-0028 決議 1）', () => {
  const practiceRequest = (extra: Record<string, unknown> = {}): PracticeMandateRequest =>
    ({
      id: ID,
      kind: 'management',
      kind_label: '委託管理申請',
      status: 'pending_owner',
      created_at: '2026-11-10T02:00:00.000Z',
      deadline: '2026-11-17T02:00:00.000Z',
      submitted_at: null,
      withdrawn_at: null,
      accepted_at: null,
      manager_employment_id: null,
      closed_at: null,
      closed_by: null,
      draft: { name: '大安區兩房', address: '台北市大安區和平東路二段 100 號' },
      transcript_file_name: null,
      unit_count: null,
      ...extra,
    }) as PracticeMandateRequest;

  // 資料段的業者讀取不回 progress。即使上游漏了，這些元件也不得讀它：加上各種進度值，輸出必須逐位元相同
  const progresses: Array<OwnerRequestStep | null> = [null, ...OWNER_REQUEST_STEPS.filter((step) => step !== 'submitted')];

  it('業者的申請詳情：五種屋主進度下，輸出的標記相同', () => {
    const outputs = progresses.map((progress) =>
      renderToStaticMarkup(
        createElement(PracticeRequestDetail, {
          request: practiceRequest({ progress, units: [] }),
          isAdmin: true,
          canDraft: true,
          candidates: [],
          managerName: null,
          managerCertificateNo: null,
          unitMarks: [],
          principal: { access: 'hidden' },
          cases: [],
        }),
      ),
    );
    expect(new Set(outputs).size).toBe(1);
  });

  it('業者的申請列表：五種屋主進度下，輸出的標記相同', () => {
    const outputs = progresses.map((progress) => renderToStaticMarkup(createElement(PracticeRequestList, { requests: [practiceRequest({ progress })], canCreate: true })));
    expect(new Set(outputs).size).toBe(1);
  });

  it('業者端的元件不匯入屋主的步驟，也不讀 progress', () => {
    for (const file of ['PracticeRequestDetail.tsx', 'RequestNewPage.tsx', 'DraftFields.tsx']) {
      const source = readFileSync(join(__dirname, file), 'utf8');
      expect(source, file).not.toMatch(/owner-steps|OwnerRequestSteps|\bprogress\b/);
    }
    const list = readFileSync(join(__dirname, 'RequestList.tsx'), 'utf8');
    expect(list).not.toMatch(/owner-steps|OwnerRequestSteps|\.progress\b/);
  });
});

describe('前往案件的連結（MIL-252）', () => {
  const accepted = (): OwnerMandateRequest =>
    ownerRequest({ status: 'accepted', progress: 'submitted', submitted_at: '2026-11-11T02:00:00.000Z', accepted_at: '2026-11-12T02:00:00.000Z', unit_ids: ['U1'], draft: null, deadline: null });
  const render = (request: OwnerMandateRequest, caseId?: string | null) =>
    renderToStaticMarkup(createElement(OwnerRequestFlow, { request, options: null, onChange: () => undefined, initialNotice: AGREED_NOTICE, ...(caseId === undefined ? {} : { caseId }) }));

  it('業者建立案件後，已接受的申請顯示「前往案件」，連到屋主的案件頁', () => {
    const html = render(accepted(), 'CASE1');
    expect(html).toContain('>前往案件<');
    expect(html).toContain('href="/owner/cases/CASE1"');
  });

  it('業者還沒建立案件時沒有連結', () => {
    expect(render(accepted(), null)).not.toContain('前往案件');
    expect(render(accepted())).not.toContain('前往案件');
  });

  it('已完成的申請也顯示連結', () => {
    const html = render({ ...accepted(), status: 'completed' }, 'CASE1');
    expect(html).toContain('href="/owner/cases/CASE1"');
  });
});
