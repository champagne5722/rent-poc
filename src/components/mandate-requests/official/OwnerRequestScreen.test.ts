// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LINK_INVALID_MESSAGE, NOT_OWNER_ORG_MESSAGE } from '@/lib/mandate-requests/messages';
import OwnerLinkPage from './OwnerLinkPage';
import OwnerRequestScreen, { ConfirmAction, ResultRegions, type OwnerRequestScreenProps } from './OwnerRequestScreen';
import { failurePlacements } from '@/lib/mandate-requests/owner-flow-alerts';
import { SUBMIT_PICK_UNIT_HINT } from '@/lib/mandate-requests/owner-steps';
import { canEndRequest, ownerCanWithdraw } from '@/lib/mandate-requests/view';
import { consentNoticeFixture, DRAFT_NOTICE_TEXT, draftFixture, linkViewFixture, optionsFixture, principalNoticeFixture, requestFixture } from './fixtures';
import { OfficialInvalidScreen } from '@/components/public-confirm/OfficialScreens';

// 屋主申請連結頁官方版的畫面（#1538）。專案沒有 DOM 測試環境，用 react-dom/server 看第一次渲染的標記：
// 每一種狀態有哪些文字、按鈕與無障礙屬性。按下按鈕之後的行為由 src/lib 的 owner-flow-client.test.ts、principal-notice-client.test.ts、
// transcript-client.test.ts 驗；瀏覽器裡的操作由 e2e/flows/design-system-owner-request.e2e.ts 驗。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/' }));

const CODE = 'A'.repeat(43);
const link = (load: Parameters<typeof OwnerLinkPage>[0]['load']) => renderToStaticMarkup(createElement(OwnerLinkPage, { code: CODE, load }));
const screen = (props: Partial<OwnerRequestScreenProps> & Pick<OwnerRequestScreenProps, 'request'>) =>
  renderToStaticMarkup(createElement(OwnerRequestScreen, { onChange: () => undefined, initialNotice: principalNoticeFixture(true), ...props }));
const hasButton = (html: string, label: string) => new RegExp(`<button[^>]*>(?:<[^>]*>)*${label}</button>`).test(html);
/** 這顆按鈕的開頭標記，拿掉 class（class 裡有 disabled: 這類樣式名）。 */
const buttonTag = (html: string, label: string) => (new RegExp(`<button[^>]*>(?:<[^>]*>)*${label}</button>`).exec(html)?.[0] ?? '').replace(/ class="[^"]*"/g, '');
const tagOf = (html: string, pattern: RegExp) => (pattern.exec(html)?.[0] ?? '').replace(/ class="[^"]*"/g, '');
const view = linkViewFixture();
const states = optionsFixture({ U1: 'submittable', U2: 'in_review', U3: 'not_passed', U4: 'no_transcript' });
const submitted = { submitted_at: '2026-11-11T02:00:00.000Z', unit_ids: ['U1'], progress: 'submitted' as const, confirmed_unit_id: 'U1' };

describe('連結頁：登入之前與登入的身分', () => {
  it('還沒登入：只有業者名稱、統編、已驗證的業別與申請的種類，加上登入鈕與說明', () => {
    const html = link({ kind: 'anonymous', view });
    for (const text of ['北辰租賃 的委託管理申請', '業者名稱', '統編', '24680135', '已驗證的業別', '租賃住宅代管業者', '申請的種類', '委託管理申請']) expect(html).toContain(text);
    expect(html).toContain('業者提供了這個連結。登入後，你能確認申請內容，並選擇要交出的租賃單位。');
    expect(html).toContain('用 email 收驗證碼登入。第一次使用的人，登入後會建立屋主帳號。');
    expect(html).toContain(`href="/login?next=${encodeURIComponent(`/request/${CODE}`)}"`);
    // 登入前不多顯示任何資料
    for (const hidden of ['物件名稱', '地址', '代填', '謄本', '租賃單位']) expect(html.replace('選擇要交出的租賃單位', '')).not.toContain(hidden);
    expect(html.match(/<h1/g)).toHaveLength(1);
  });

  it('登入的不是屋主：固定訊息，加登出鈕，沒有登入鈕', () => {
    const html = link({ kind: 'not_owner', view });
    expect(html).toContain(NOT_OWNER_ORG_MESSAGE);
    expect(hasButton(html, '登出，改用屋主帳號')).toBe(true);
    expect(html).not.toContain('登入並繼續');
  });

  it('第一次登入：表單有名稱欄、標籤、autocomplete、必填與提示的關聯，送出鈕是原生送出', () => {
    const html = link({ kind: 'no_identity', view });
    expect(html).toContain('<form');
    expect(html).toMatch(/<label[^>]*for="owner-name"[^>]*>屋主名稱<\/label>/);
    const input = tagOf(html, /<input[^>]*id="owner-name"[^>]*>/);
    expect(input).toContain('name="ownerName"');
    expect(input).toContain('autoComplete="name"');
    expect(input).toContain('aria-required="true"');
    expect(input).toContain('aria-describedby="owner-name-hint"');
    expect(input).not.toContain('aria-invalid');
    expect(html).toContain('id="owner-name-hint"');
    expect(html).toContain('你已用 email 驗證登入。第一次使用，請先建立屋主帳號，再確認這份申請。');
    expect(buttonTag(html, '建立屋主帳號並繼續')).toContain('type="submit"');
    expect(buttonTag(html, '建立屋主帳號並繼續')).not.toContain('disabled');
  });

  it('已有組織：綁定中顯示讀取中（progressbar），不是 live region', () => {
    const html = link({ kind: 'owner', view });
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="正在開啟申請"');
    // 標題與業者資料照舊
    expect(html).toContain('北辰租賃 的委託管理申請');
    expect(html).toContain('24680135');
    expect(html).not.toContain('aria-live');
  });

  it('所有無效的連結畫面完全相同，文字固定', () => {
    const html = link({ kind: 'invalid' });
    expect(html).toBe(renderToStaticMarkup(createElement(OfficialInvalidScreen, { message: LINK_INVALID_MESSAGE })));
    expect(html).toContain('連結無法使用');
    expect(html).toContain(LINK_INVALID_MESSAGE);
  });
});

describe('確認頁：待屋主處理', () => {
  it('有代填資料、告知全文換行保留、兩顆原生送出鈕各帶一個值、告知沒有版本時停用', () => {
    const request = requestFixture({ draft: draftFixture(), consent_notice: consentNoticeFixture() });
    const html = screen({ request, options: null });
    for (const text of ['業者代填的物件資料', '物件名稱', '地址', '型態', '坪數', '預設租金', '備註', '24 坪', '28,000 元/月']) expect(html).toContain(text);
    expect(html).toContain('確認後，這份資料成為你的登錄申請。平台核對謄本通過後，物件才成立。確認前，這些資料不算登錄。');
    expect(html).toContain('whitespace-pre-line');
    expect(html).toContain(DRAFT_NOTICE_TEXT);
    expect(html).toContain('業者沒有代傳謄本。');
    expect(buttonTag(html, '同意並確認資料')).toContain('name="consent"');
    expect(buttonTag(html, '同意並確認資料')).toContain('value="agree"');
    expect(buttonTag(html, '不同意，仍確認資料')).toContain('value="decline"');
    expect(html).toContain('你還沒確認業者代填的資料。直接送出時，代填的資料會被刪除，不會登錄。');
    expect(html).toContain('載入中');
    const noVersion = screen({ request: requestFixture({ draft: draftFixture(), consent_notice: { ...consentNoticeFixture(), version: undefined as unknown as number } }), options: null });
    expect(buttonTag(noVersion, '同意並確認資料')).toContain('disabled');
  });

  it('業者代傳了謄本時，說明同意之後才轉成屋主的謄本', () => {
    const html = screen({ request: requestFixture({ draft: draftFixture(), consent_notice: consentNoticeFixture(), has_transcript: true }), options: optionsFixture({}) });
    expect(html).toContain('業者代傳了這個物件的謄本。你同意後，平台才把謄本轉成你的謄本送核對。');
    expect(html).toContain('你還沒有登錄的租賃單位。確認上面的代填資料後，登錄申請會出現在這裡。');
  });

  it('沒有代填資料、沒有租賃單位：說明與前往物件列表的連結', () => {
    const html = screen({ request: requestFixture(), options: optionsFixture({}) });
    expect(html).not.toContain('業者代填的物件資料');
    expect(html).toContain('你還沒有登錄的租賃單位。請先登錄物件，再回到這份申請。');
    expect(html).toContain('href="/properties"');
    expect(buttonTag(html, '送出申請')).toContain('disabled');
  });

  it('代填資料已確認：步驟走到謄本，謄本區塊先顯示讀取中，不再有確認鈕', () => {
    const html = screen({ request: requestFixture({ draft: draftFixture(), consent_notice: consentNoticeFixture(), confirmed_unit_id: 'U1', progress: 'confirmed_awaiting_transcript' }), options: optionsFixture({ U1: 'no_transcript' }) });
    expect(html).toContain('<ol');
    expect(html).toContain('aria-label="申請的步驟"');
    expect(html).toContain('已確認，登錄申請已建立在你的帳號');
    expect(html).toContain('上傳第二類謄本，平台核對後，物件才會成立。');
    expect(html).toContain('aria-label="正在讀取謄本的狀態"');
    expect(hasButton(html, '同意並確認資料')).toBe(false);
  });

  it.each([
    ['under_review', 'in_review', '平台核對中，通過後才能選。'],
    ['not_passed', 'not_passed', '核對沒通過。請修正後重新送出謄本。'],
    ['confirmed_awaiting_transcript', 'no_transcript', '還沒交謄本。請先上傳謄本。'],
  ] as const)('不能選的租賃單位（%s）：核取方塊停用，原因與前往登錄申請', (progress, state, reason) => {
    const html = screen({ request: requestFixture({ confirmed_unit_id: 'U1', progress }), options: optionsFixture({ U1: state }) });
    expect(html).toContain(reason);
    expect(html).toMatch(/<button[^>]*role="checkbox"[^>]*disabled/);
    expect(html).toMatch(/aria-describedby="unit-reason-U1"/);
    expect(buttonTag(html, '送出申請')).toContain('disabled');
  });

  it('能送出：租賃單位是核取方塊，整列是標籤；送出鈕靠 form 屬性接到表單，已選的數量寫出來', () => {
    const html = screen({ request: requestFixture({ confirmed_unit_id: 'U1', progress: 'ready_to_submit' }), options: states });
    expect(html).toContain('只有物件已成立的租賃單位能選，一次能選多個。送出前，業者看不到你選的租賃單位。');
    expect(html).toContain('<fieldset');
    expect(html).toMatch(/<fieldset[^>]*data-slot="field-set"/);
    expect(html).toMatch(/<legend[^>]*data-slot="field-legend"[^>]*class="[^"]*sr-only[^"]*"[^>]*>租賃單位<\/legend>/);
    expect(html).toMatch(/<label[^>]*for="unit-U1"/);
    expect(html).toContain('顯示編碼 A-001');
    expect(html).toContain('已選 1 個租賃單位');
    const submit = buttonTag(html, '送出申請');
    expect(submit).toContain('form="owner-submit-form"');
    expect(submit).toContain('type="submit"');
    expect(submit).not.toContain('disabled');
    expect(html).toContain('id="owner-submit-form"');
  });

  it('告知：還沒同意時送出鈕停用並用 aria-describedby 指到原因；同意後可送；只能查看的身分只有說明', () => {
    const request = requestFixture({ confirmed_unit_id: 'U1', progress: 'ready_to_submit' });
    const asked = screen({ request, options: states, initialNotice: principalNoticeFixture(false) });
    expect(asked).toContain('申請送出者資料告知');
    expect(asked).toContain('whitespace-pre-line');
    expect(buttonTag(asked, '同意')).toContain('value="agree"');
    expect(buttonTag(asked, '不同意')).toContain('value="object"');
    const blocked = buttonTag(asked, '送出申請');
    expect(blocked).toContain('disabled');
    expect(blocked).toContain('aria-describedby="owner-submit-blocked"');
    expect(asked).toContain('id="owner-submit-blocked"');
    const agreed = screen({ request, options: states });
    expect(agreed).toContain('你已同意這份告知。');
    expect(buttonTag(agreed, '送出申請')).not.toContain('disabled');
    const viewer = screen({ request, options: states, canConsent: false, initialNotice: { state: null } });
    expect(viewer).toContain('你的身分只能查看，不能對這份告知表態。');
    expect(hasButton(viewer, '同意')).toBe(false);
  });

  it('已同意告知、沒選租賃單位：送出鈕停用，原因寫在按鈕之前並用 aria-describedby 關聯；已選時原因消失、按鈕可按（#1699）', () => {
    const unpicked = screen({ request: requestFixture({ confirmed_unit_id: null, progress: 'ready_to_submit' }), options: states });
    expect(unpicked).toContain('你已同意這份告知。');
    expect(unpicked).toContain('已選 0 個租賃單位');
    expect(unpicked).toMatch(new RegExp(`<p id="owner-submit-blocked"[^>]*>${SUBMIT_PICK_UNIT_HINT}</p>`));
    const blocked = buttonTag(unpicked, '送出申請');
    expect(blocked).toContain('disabled');
    expect(blocked).toContain('aria-describedby="owner-submit-blocked"');
    expect(unpicked.indexOf('id="owner-submit-blocked"')).toBeLessThan(unpicked.indexOf('form="owner-submit-form"'));

    const picked = screen({ request: requestFixture({ confirmed_unit_id: 'U1', progress: 'ready_to_submit' }), options: states });
    expect(picked).toContain('已選 1 個租賃單位');
    expect(picked).not.toContain(SUBMIT_PICK_UNIT_HINT);
    expect(picked).not.toContain('id="owner-submit-blocked"');
    expect(buttonTag(picked, '送出申請')).not.toContain('disabled');
    expect(buttonTag(picked, '送出申請')).not.toContain('aria-describedby');
  });

  it('租賃單位清單載入中：不寫沒選租賃單位的原因，送出鈕仍停用（#1699）', () => {
    for (const confirmed_unit_id of ['U1', null]) {
      const html = screen({ request: requestFixture({ confirmed_unit_id, progress: 'ready_to_submit' }), options: null });
      expect(html).toContain('data-slot="skeleton"');
      expect(html).toContain('你已同意這份告知。');
      expect(html).not.toContain(SUBMIT_PICK_UNIT_HINT);
      expect(html).not.toContain('id="owner-submit-blocked"');
      expect(buttonTag(html, '送出申請')).toContain('disabled');
    }
  });

  it('一頁只有一個 h1，狀態標籤有文字', () => {
    const html = screen({ request: requestFixture(), options: optionsFixture({}) });
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('待屋主確認');
    expect(html).toContain('統編 24680135，已驗證的業別：租賃住宅代管業者');
  });
});

describe('確認頁：送出之後與結束的狀態', () => {
  it('待業者接受：申請內容、期限、收回鈕、查看申請詳情；不再有送出鈕', () => {
    const html = screen({ request: requestFixture({ ...submitted, status: 'pending_practice' }), options: states });
    for (const text of ['申請內容', '業者', '送出時間', '業者回覆的期限', '租賃單位', '和平東路兩房 U1（整戶）', '待業者接受', '業者接受前，你能收回申請。', '查看申請詳情']) expect(html).toContain(text);
    expect(hasButton(html, '收回申請')).toBe(true);
    expect(hasButton(html, '送出申請')).toBe(false);
    expect(html).toContain('href="/requests/01HZZZZZZZZZZZZZZZZZZZZZZZ"');
    // 二次確認在對話框裡，沒按之前不在頁面上
    expect(html).not.toContain('收回這份申請？');
  });

  it('已接受：有接受時間與結束鈕；canEnd 是 false 時沒有結束鈕', () => {
    const request = requestFixture({ ...submitted, status: 'accepted', accepted_at: '2026-11-12T02:00:00.000Z' });
    expect(screen({ request, options: states })).toContain('接受時間');
    expect(hasButton(screen({ request, options: states }), '結束申請')).toBe(true);
    expect(hasButton(screen({ request, options: states, canEnd: false }), '結束申請')).toBe(false);
  });

  it.each([
    ['declined', { closed_at: '2026-11-12T02:00:00.000Z', closed_by: 'practice' as const }, '未接受時間', '未接受'],
    ['withdrawn', { withdrawn_at: '2026-11-12T02:00:00.000Z' }, '收回時間', '已收回'],
    ['ended', { closed_at: '2026-11-13T02:00:00.000Z', closed_by: 'owner' as const }, '結束時間', '已結束'],
  ] as const)('%s：標籤與時間列，沒有收回與結束鈕', (status, extra, label, tag) => {
    const html = screen({ request: requestFixture({ ...submitted, status, ...extra }), options: states });
    expect(html).toContain(label);
    expect(html).toContain(tag);
    expect(hasButton(html, '收回申請')).toBe(false);
    expect(hasButton(html, '結束申請')).toBe(false);
  });

  it('已結束：寫出是哪一方結束', () => {
    expect(screen({ request: requestFixture({ ...submitted, status: 'ended', closed_at: '2026-11-13T02:00:00.000Z', closed_by: 'practice' }), options: states })).toContain('業者已結束申請');
    expect(screen({ request: requestFixture({ ...submitted, status: 'ended', closed_at: '2026-11-13T02:00:00.000Z', closed_by: 'owner' }), options: states })).toContain('你已結束申請');
  });

  it('已過期：說明連結過期，已登錄的物件還在', () => {
    const withUnits = screen({ request: requestFixture({ status: 'expired', progress: null }), options: states });
    expect(withUnits).toContain('申請連結已過期');
    expect(withUnits).toContain('你登錄的物件與登錄申請都還在。請向業者再要一個新的連結。');
    expect(screen({ request: requestFixture({ status: 'expired', progress: null }), options: optionsFixture({}) })).toContain('請向業者再要一個新的連結。');
  });

  it('舊的申請沒有記錄告知：送出者看得到全文與同意鈕；不是送出者與只能查看的身分只有說明', () => {
    const request = (is_submitter: boolean) => requestFixture({ ...submitted, status: 'pending_practice', principal_notice: { recorded: false, is_submitter } });
    const ask = screen({ request: request(true), options: states, initialNotice: principalNoticeFixture(false) });
    expect(ask).toContain('這份申請送出時，系統沒有記錄你同意這份告知。');
    expect(buttonTag(ask, '同意')).toContain('value="agree"');
    expect(screen({ request: request(false), options: states })).toContain('請由送出申請的人同意這份告知。');
    const viewer = screen({ request: request(true), options: states, canConsent: false });
    expect(viewer).toContain('請由送出申請的人同意。');
    expect(hasButton(viewer, '同意')).toBe(false);
  });
});

describe('結果提示讀屏讀得到', () => {
  it('頁面上只有一個 polite 區塊（成功提示的 status），沒有一直在頁面上的 alert 區塊', () => {
    const html = screen({ request: requestFixture({ ...submitted, status: 'pending_practice' }), options: states });
    expect(html).toContain('<div role="status" class="empty:hidden">');
    expect(html.match(/role="status"/g)).toHaveLength(1);
    // 按鈕已經不在時的失敗提示放在標題下方一直在頁面上的 alert 區塊，沒有失敗時是空的
    expect(html.match(/role="alert"/g)).toHaveLength(1);
    expect(html).toContain('<div role="alert" class="empty:hidden"></div>');
    expect(html).not.toContain('aria-live');
  });

  it('結束失敗後狀態已是 ended（結束鈕不在了）：提示仍在標題下方，不在按鈕旁邊', () => {
    const ended = requestFixture({ ...submitted, status: 'ended', closed_at: '2026-11-13T02:00:00.000Z', closed_by: 'owner' });
    const placements = failurePlacements({ withdrawError: null, withdrawVisible: ownerCanWithdraw(ended), endError: '申請的狀態已改變。', endVisible: canEndRequest(ended), panelAlert: null });
    expect(placements).toEqual({ withdrawBeside: null, endBeside: null, top: '申請的狀態已改變。' });
    const html = renderToStaticMarkup(createElement(ResultRegions, { success: null, alert: placements.top }));
    expect(html).toContain('<div role="alert" class="empty:hidden"><div');
    expect(html).toContain('申請的狀態已改變。');
    expect(html.indexOf('role="status"')).toBeLessThan(html.indexOf('role="alert"'));
  });

  it('填寫頁：固定說明與狀態提示不宣告 role，整頁仍只有一個 status', () => {
    const html = screen({ request: requestFixture({ draft: draftFixture(), consent_notice: consentNoticeFixture(), confirmed_unit_id: 'U1', progress: 'ready_to_submit' }), options: states, initialNotice: principalNoticeFixture(true) });
    expect(html.match(/role="status"/g)).toHaveLength(1);
    expect(html.match(/role="alert"/g)).toHaveLength(1);
  });
});

describe('失敗提示放在觸發它的按鈕旁邊', () => {
  const confirmAction = (error: string | null) =>
    renderToStaticMarkup(createElement(ConfirmAction, { label: '收回申請', title: '收回這份申請？', body: '內容', confirmLabel: '收回申請', busy: false, error, errorId: 'owner-withdraw-error', onConfirm: async () => undefined }));

  it('有失敗時：提示用 role="alert"，按鈕用 aria-describedby 關聯，提示在按鈕之前', () => {
    const html = confirmAction('網路發生問題。請檢查連線後再按一次。');
    expect(html).toMatch(/<div[^>]*role="alert"[^>]*id="owner-withdraw-error"/);
    expect(buttonTag(html, '收回申請')).toContain('aria-describedby="owner-withdraw-error"');
    expect(html.indexOf('owner-withdraw-error')).toBeLessThan(html.indexOf('<button'));
  });

  it('沒有失敗時：沒有提示，按鈕沒有 aria-describedby', () => {
    const html = confirmAction(null);
    expect(html).not.toContain('role="alert"');
    expect(buttonTag(html, '收回申請')).not.toContain('aria-describedby');
  });
});

describe('一個畫面至多一顆主要按鈕、標題、狀態標籤與連結', () => {
  const primaries = (html: string) => (html.match(/<button[^>]*data-variant="default"[^>]*>(?:<[^>]*>)*[^<]*/g) ?? []).map((tag) => tag.replace(/<[^>]*>/g, ''));

  it('填寫頁：只有「送出申請」是主要按鈕；代填資料的確認、告知的同意都是次要按鈕', () => {
    const draftScreen = screen({ request: requestFixture({ draft: draftFixture(), consent_notice: consentNoticeFixture() }), options: null, initialNotice: principalNoticeFixture(false) });
    expect(primaries(draftScreen)).toEqual(['送出申請']);
    expect(buttonTag(draftScreen, '同意並確認資料')).toContain('data-variant="outline"');
    const ready = screen({ request: requestFixture({ confirmed_unit_id: 'U1', progress: 'ready_to_submit' }), options: states, initialNotice: principalNoticeFixture(false) });
    expect(primaries(ready)).toEqual(['送出申請']);
    expect(buttonTag(ready, '同意')).toContain('data-variant="outline"');
  });

  it('補同意（送出之後）：沒有送出申請鈕，「同意」維持主要按鈕', () => {
    const request = requestFixture({ ...submitted, status: 'pending_practice', principal_notice: { recorded: false, is_submitter: true } });
    expect(primaries(screen({ request, options: states, initialNotice: principalNoticeFixture(false) }))).toEqual(['同意']);
  });

  it('頁面標題是 h1，保留焦點外框（不寫 outline-none）', () => {
    const html = screen({ request: requestFixture(), options: optionsFixture({}) });
    const h1 = tagOf(html, /<h1[^>]*>/);
    expect(h1).toContain('tabindex="-1"');
    expect(html).not.toMatch(/<h1[^>]*class="[^"]*outline-none/);
    expect(/<h1[^>]*class="([^"]*)"/.exec(html)?.[1] ?? '').not.toContain('outline');
  });

  it('狀態標籤用後台的狀態標籤（帶 data-tone），不再自己寫顏色', () => {
    const html = screen({ request: requestFixture({ ...submitted, status: 'accepted', accepted_at: '2026-11-12T02:00:00.000Z' }), options: states });
    expect(html).toMatch(/<[^>]*data-slot="badge"[^>]*data-tone="success"[^>]*>已接受/);
  });

  it('「前往登錄申請」連結的名稱含看得見的文字與單位名稱，多個單位時各不相同', () => {
    const html = screen({ request: requestFixture({ confirmed_unit_id: 'U1', progress: 'confirmed_awaiting_transcript' }), options: optionsFixture({ U1: 'no_transcript', U2: 'no_transcript' }) });
    const labels = [...html.matchAll(/<a[^>]*aria-label="([^"]*)"[^>]*>前往登錄申請<\/a>/g)].map((m) => m[1]);
    expect(labels.length).toBeGreaterThanOrEqual(2);
    expect(new Set(labels).size).toBe(labels.length);
    for (const label of labels) expect(label.startsWith('前往登錄申請')).toBe(true);
    expect(labels).toContain('前往登錄申請（和平東路兩房 U1）');
  });

  it('沒有租賃單位：用官方的 Empty 顯示說明', () => {
    const html = screen({ request: requestFixture(), options: optionsFixture({}) });
    expect(html).toContain('data-slot="empty"');
  });
});

describe('載入中與兩顆「不同意」', () => {
  it('租賃單位清單載入中：用官方 Skeleton，progressbar 的名稱是「載入中」，不放在 Empty', () => {
    const html = screen({ request: requestFixture({ draft: draftFixture(), consent_notice: consentNoticeFixture() }), options: null });
    expect(html).toMatch(/role="progressbar"[^>]*aria-label="載入中"|aria-label="載入中"[^>]*role="progressbar"/);
    expect(html).toContain('data-slot="skeleton"');
    expect(html).not.toContain('data-slot="empty"');
  });

  it('告知的「不同意」：看得見的字不變，名稱後面寫出是哪一份告知，和謄本那一顆不同名', () => {
    const request = requestFixture({ confirmed_unit_id: 'U1', progress: 'ready_to_submit' });
    const html = screen({ request, options: states, initialNotice: principalNoticeFixture(false) });
    expect(html).toMatch(/<button[^>]*value="object"[^>]*aria-label="不同意（申請送出者資料告知）"[^>]*>(?:<[^>]*>)*不同意<\/button>/);
    const backfill = screen({ request: requestFixture({ ...submitted, status: 'pending_practice', principal_notice: { recorded: false, is_submitter: true } }), options: states, initialNotice: principalNoticeFixture(false) });
    expect(backfill).toMatch(/aria-label="不同意（[^"]*）"/);
  });
});
