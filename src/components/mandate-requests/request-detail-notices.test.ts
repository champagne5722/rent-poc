// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DraftFailure } from '@/lib/mandate-requests/practice-detail';
import type { MandateManagerCandidate, PracticeMandateRequest, PracticeRequestPrincipal } from '@/lib/types';
import PracticeRequestDetail, { type PracticeRequestDetailProps } from './PracticeRequestDetail';

// 申請詳情（業者版）的提示框與主要按鈕的數量（#275，規格 #271）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面。
// 剛重新產生連結與擬約失敗是元件內的狀態，用 initialIssued 與 initialDraftFailure 帶入初始值。
// 每種狀態斷言：提示框至多 1 個、主要按鈕至多 1 顆。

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

const request = (extra: Partial<PracticeMandateRequest> = {}): PracticeMandateRequest => ({
  id: ID,
  kind: 'management',
  kind_label: '委託管理申請',
  status: 'pending_owner',
  created_at: '2026-11-30T02:00:00.000Z',
  deadline: '2026-12-07T02:00:00.000Z',
  submitted_at: null,
  withdrawn_at: null,
  accepted_at: null,
  manager_employment_id: null,
  closed_at: null,
  closed_by: null,
  draft: null,
  transcript_file_name: null,
  unit_count: null,
  units: [],
  ...extra,
});

const pendingPractice = (extra: Partial<PracticeMandateRequest> = {}) =>
  request({ status: 'pending_practice', submitted_at: '2026-12-01T02:00:00.000Z', unit_count: 1, ...extra });

const accepted = (extra: Partial<PracticeMandateRequest> = {}) =>
  request({
    status: 'accepted',
    submitted_at: '2026-12-01T02:00:00.000Z',
    accepted_at: '2026-12-02T02:00:00.000Z',
    manager_employment_id: 'E1',
    unit_count: 1,
    units: [{ property_id: 'PP1', rental_unit_id: 'U1', name: '大安區和平東路 1 號', address: '台北市大安區和平東路二段 1 號' }],
    ...extra,
  });

const GRANTED: PracticeRequestPrincipal = { access: 'granted', display_name: '王先生', email: 'wang@example.com' };
const CANDIDATES: MandateManagerCandidate[] = [{ employment_id: 'E1', display_name: '林小姐', certificate_kind: 'rental_housing_manager' }];
const FAILURE: DraftFailure = { message: '擬約失敗。請稍後再試。', reloads: false, next: null };
const FAILURE_WITH_LINK: DraftFailure = { message: '這份申請已失效，請回到申請。', reloads: true, next: { href: `/requests/${ID}`, label: '回到申請' } };

function render(req: PracticeMandateRequest, extra: Partial<PracticeRequestDetailProps> = {}): string {
  return renderToStaticMarkup(
    createElement(PracticeRequestDetail, {
      request: req,
      isAdmin: true,
      canDraft: true,
      candidates: CANDIDATES,
      managerName: '林小姐',
      managerCertificateNo: '內授營字第 300001 號',
      unitMarks: [],
      principal: GRANTED,
      cases: [],
      ...extra,
    }),
  );
}

const alertCount = (html: string) => html.match(/class="ant-alert /g)?.length ?? 0;
const primaryCount = (html: string) => html.match(/ant-btn-color-primary/g)?.length ?? 0;
// 按鈕的標記：從 <button 開始，到標籤文字的 <span> 為止（複製按鈕有圖示；兩個中文字的按鈕 antd 會在字中間補空白）
const buttonOf = (html: string, label: string): string | null => {
  const spaced = label.length === 2 ? `${label[0]}\\s?${label[1]}` : label;
  return html.match(new RegExp(`<button[^>]*>(?:(?!</button>)[\\s\\S])*?<span>${spaced}</span>`))?.[0] ?? null;
};
const isPrimary = (html: string, label: string) => (buttonOf(html, label) ?? '').includes('ant-btn-color-primary');

const ISSUED = { url: 'https://example.test/request/ABC', expiresAt: '2026-12-09T02:00:00.000Z' };
const NO_MANAGER = '貴公司目前沒有通過核對的租賃住宅管理人員，不能接受申請。請先到執業主體頁完成人員的核對。';
const INVALID = '這份申請已失效，不能擬約。';
const UNAVAILABLE = '屋主還沒有同意資料告知，不能擬約。';

describe('申請詳情（業者版）：待屋主確認', () => {
  it('沒有提示框。「重新產生連結」是唯一的主要按鈕，確認視窗的文字沒有變', () => {
    const html = render(request(), { canReissueLink: true });
    expect(alertCount(html)).toBe(0);
    expect(primaryCount(html)).toBe(1);
    expect(isPrimary(html, '重新產生連結')).toBe(true);
    expect(html).not.toContain('給屋主的新連結');
    const source = readFileSync(join(__dirname, 'PracticeRequestDetail.tsx'), 'utf8');
    expect(source).toContain("'重新產生後，舊連結立刻失效。新連結只顯示一次。'");
  });

  it('唯讀成員沒有按鈕，也沒有提示框', () => {
    const html = render(request(), { canReissueLink: false });
    expect(alertCount(html)).toBe(0);
    expect(primaryCount(html)).toBe(0);
  });
});

describe('申請詳情（業者版）：剛重新產生連結', () => {
  const html = render(request(), { canReissueLink: true, initialIssued: ISSUED });

  it('一個提示框，原文不變', () => {
    expect(alertCount(html)).toBe(1);
    expect(html).toContain('舊連結已失效。新連結只顯示這一次');
    expect(html).toContain('離開這一頁後不能再顯示連結。平台不寄信，請自己把連結或 QR code 交給屋主。');
  });

  it('唯一的主要按鈕是「複製給屋主的申請連結」，「重新產生連結」是 default', () => {
    expect(primaryCount(html)).toBe(1);
    expect(isPrimary(html, '複製給屋主的申請連結')).toBe(true);
    expect(buttonOf(html, '重新產生連結')).not.toBeNull();
    expect(isPrimary(html, '重新產生連結')).toBe(false);
  });

  it('新連結在內容區最上面的一張卡片，標題「給屋主的新連結」，緊接在「下一步」之後', () => {
    const next = html.indexOf('aria-label="下一步"');
    const link = html.indexOf('給屋主的新連結');
    const draft = html.indexOf('代填的物件資料');
    expect(next).toBeGreaterThan(-1);
    expect(link).toBeGreaterThan(next);
    expect(link).toBeLessThan(draft);
    expect(html.indexOf('舊連結已失效')).toBeLessThan(next);
    expect(html).not.toContain('https://example.test/request/ABC');
    expect(html).toContain('連結有效到');
  });

  it('「下一步」仍有「平台沒有保存連結本身」那一句', () => {
    expect(html).toContain('平台沒有保存連結本身，看不到舊連結。手上沒有連結時，請重新產生。');
  });

  it('畫面沒有任何字提到屋主有沒有開過連結', () => {
    for (const leak of ['打開', '開啟', '綁定', '已使用']) expect(html, leak).not.toContain(leak);
  });
});

describe('申請詳情（業者版）：待業者回覆', () => {
  it('管理員：「接受」與「不接受」並列，都是 default，「不接受」在後面。沒有提示框，主要按鈕 0 顆', () => {
    const html = render(pendingPractice(), { isAdmin: true });
    expect(alertCount(html)).toBe(0);
    expect(primaryCount(html)).toBe(0);
    expect(html).not.toContain('ant-btn-color-dangerous');
    const accept = buttonOf(html, '接受');
    const decline = buttonOf(html, '不接受');
    expect(accept).not.toBeNull();
    expect(decline).not.toBeNull();
    expect(accept).not.toContain('disabled');
    expect(html.indexOf(accept as string)).toBeLessThan(html.indexOf(decline as string));
    // 兩顆樣式相同
    const classOf = (button: string) => button.match(/class="([^"]*)"/)?.[1];
    expect(classOf(accept as string)).toBe(classOf(decline as string));
  });

  it('管理員，沒有管理人員：一個提示框，主要按鈕 0 顆，「接受」停用', () => {
    const html = render(pendingPractice(), { isAdmin: true, candidates: [] });
    expect(alertCount(html)).toBe(1);
    expect(html).toContain(NO_MANAGER);
    expect(html).toContain('前往執業主體');
    expect(primaryCount(html)).toBe(0);
    expect(buttonOf(html, '接受')).toContain('disabled');
  });

  it('非管理員：沒有按鈕、沒有提示框，寫明只有管理員能回覆', () => {
    const html = render(pendingPractice(), { isAdmin: false });
    expect(alertCount(html)).toBe(0);
    expect(primaryCount(html)).toBe(0);
    expect(buttonOf(html, '接受')).toBeNull();
    expect(buttonOf(html, '不接受')).toBeNull();
    expect(html).toContain('只有組織管理員能回覆申請。');
  });
});

describe('申請詳情（業者版）：已接受', () => {
  it('能擬約：沒有提示框。「擬定委託管理合約」是唯一的主要按鈕，「結束申請」是 danger', () => {
    const html = render(accepted());
    expect(alertCount(html)).toBe(0);
    expect(primaryCount(html)).toBe(1);
    expect(isPrimary(html, '擬定委託管理合約')).toBe(true);
    expect(buttonOf(html, '結束申請')).toContain('ant-btn-color-dangerous');
    expect(html.indexOf('擬定委託管理合約')).toBeLessThan(html.indexOf('結束申請'));
  });

  it('擬約停用（讀不到委託人）：一個提示框，寫原因', () => {
    const html = render(accepted(), { principal: { access: 'unavailable' } });
    expect(alertCount(html)).toBe(1);
    expect(html).toContain(UNAVAILABLE);
    expect(primaryCount(html)).toBe(1);
    expect(buttonOf(html, '擬定委託管理合約')).toContain('disabled');
  });

  it('擬約停用（申請已失效）：一個提示框，寫原因', () => {
    const html = render(accepted({ units: [] }), { principal: { access: 'unavailable' } });
    expect(alertCount(html)).toBe(1);
    expect(html).toContain(INVALID);
    expect(primaryCount(html)).toBe(0);
  });

  it('擬約失敗：一個提示框，帶下一步連結', () => {
    const html = render(accepted(), { initialDraftFailure: FAILURE_WITH_LINK });
    expect(alertCount(html)).toBe(1);
    expect(html).toContain('這份申請已失效，請回到申請。');
    expect(html).toContain(`href="/requests/${ID}"`);
    expect(html).toContain('回到申請');
    expect(primaryCount(html)).toBe(1);
  });

  it('擬約停用加擬約失敗：合併成一個提示框，兩項原文逐項列出', () => {
    const html = render(accepted(), { principal: { access: 'unavailable' }, initialDraftFailure: FAILURE });
    expect(alertCount(html)).toBe(1);
    expect(html).toContain('有 2 件事需要處理');
    expect(html).toContain(UNAVAILABLE);
    expect(html).toContain('擬約失敗。請稍後再試。');
    expect(primaryCount(html)).toBe(1);
  });

  it('擬約失敗的提示框帶 role="alert"，讓螢幕閱讀器播報；聚焦用的容器沒有 role', () => {
    const html = render(accepted(), { initialDraftFailure: FAILURE });
    expect(html).toMatch(/<div tabindex="-1"><div[^>]*role="alert"/);
    expect(html).not.toContain('role="group"');
  });

  it('剛重新產生的連結，在申請離開待屋主確認後不畫卡片也不畫警告，提示框至多一個', () => {
    const html = render(accepted(), { principal: { access: 'unavailable' }, canReissueLink: true, initialIssued: ISSUED });
    expect(html).not.toContain('給屋主的新連結');
    expect(html).not.toContain('舊連結已失效');
    expect(alertCount(html)).toBe(1);
    expect(html).toContain(UNAVAILABLE);
  });

  it('申請已失效加擬約失敗：也是一個提示框', () => {
    const html = render(accepted({ units: [] }), { principal: { access: 'unavailable' }, initialDraftFailure: FAILURE });
    expect(alertCount(html)).toBe(1);
    expect(html).toContain(INVALID);
    expect(html).toContain('擬約失敗。請稍後再試。');
  });

  it('非管理員：沒有結束申請，說明在「下一步」，沒有提示框', () => {
    const html = render(accepted(), { isAdmin: false });
    expect(alertCount(html)).toBe(0);
    expect(buttonOf(html, '結束申請')).toBeNull();
    expect(primaryCount(html)).toBe(1);
  });

  it('沒有擬約權限：用純文字說明，不是提示框', () => {
    const html = render(accepted(), { isAdmin: false, canDraft: false, principal: { access: 'hidden' } });
    expect(alertCount(html)).toBe(0);
    expect(html).toContain('只有組織的管理員與一般成員能擬約。');
    expect(primaryCount(html)).toBe(0);
  });
});

describe('申請詳情（業者版）：卡片', () => {
  it('詳情頁的卡片不再用 SettingsSection，標題下沒有常駐說明，隱私與法律效果的原文在內容之後', () => {
    for (const file of ['PracticeRequestDetail.tsx', 'RequestUnitsSection.tsx', 'RequestPartiesSection.tsx']) {
      const source = readFileSync(join(__dirname, file), 'utf8');
      expect(source, file).not.toContain('SettingsSection');
      expect(source, file).not.toMatch(/style=\{\{/);
    }
    const html = render(pendingPractice({ draft: null }));
    const title = html.indexOf('代填的物件資料');
    const note = html.indexOf('這是你替屋主填的資料。屋主確認前，不算登錄，不佔建號。連結失效、屋主送出或收回後，資料會刪除。');
    const content = html.indexOf('沒有代填資料');
    expect(note).toBeGreaterThan(content);
    expect(content).toBeGreaterThan(title);
  });

  it('受託的租賃單位的說明在表格之後，原文不變', () => {
    const html = render(accepted());
    const note = html.indexOf('這是屋主送出申請時交給你的租賃單位。建號與權利範圍只列委託人自己的部分。');
    expect(note).toBeGreaterThan(html.indexOf('</table>'));
  });
});
