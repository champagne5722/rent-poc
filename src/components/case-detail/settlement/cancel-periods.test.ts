// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelPeriods, getCancelPeriodsStatus } from './cancel-periods-api';
import { cancelPeriodsErrorText, CANCEL_PERIODS_TEXT, cancelPeriodsTerminationDate, ownerCancelPeriodsDate } from './cancel-periods';
import { CancelPeriodsView, type CancelPeriodsViewProps } from './CaseCancelPeriods';

// 取消終止日之後的應收期別（#1043，R14）：何時出現、確認文字、錯誤、API 形狀。

afterEach(() => vi.unstubAllGlobals());
const mockFetch = (status: number, body: unknown) => {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fn);
  return fn;
};

describe('cancelPeriodsTerminationDate：兩個欄位一起判斷', () => {
  it('能取消而且有終止日：回終止日', () => {
    expect(cancelPeriodsTerminationDate({ canCancelPeriods: true, terminationDate: '2026-12-10' })).toBe('2026-12-10');
  });
  it('到期的案件（true 與 null）：null', () => {
    expect(cancelPeriodsTerminationDate({ canCancelPeriods: true, terminationDate: null })).toBeNull();
  });
  it('沒有權限（false 與有值）：null', () => {
    expect(cancelPeriodsTerminationDate({ canCancelPeriods: false, terminationDate: '2026-12-10' })).toBeNull();
  });
  it('兩者都沒有、欄位缺漏、空字串：null', () => {
    expect(cancelPeriodsTerminationDate({ canCancelPeriods: false, terminationDate: null })).toBeNull();
    expect(cancelPeriodsTerminationDate({})).toBeNull();
    expect(cancelPeriodsTerminationDate({ canCancelPeriods: true, terminationDate: '' })).toBeNull();
  });
});

describe('錯誤文字', () => {
  it('out_of_term：寫出租期起訖', () => {
    expect(cancelPeriodsErrorText('out_of_term', 'x', { termStart: '2026-11-01', termEnd: '2027-01-31' })).toBe('終止日不在租期內。租期是 2026-11-01 至 2027-01-31。');
  });
  it('其他：伺服器訊息，沒有時用通用文字', () => {
    expect(cancelPeriodsErrorText('wrong_state', '案件不在結算中，不能取消應收期別', {})).toBe('案件不在結算中，不能取消應收期別');
    expect(cancelPeriodsErrorText(null, undefined, {})).toBe(CANCEL_PERIODS_TEXT.genericError);
  });
});

describe('API', () => {
  it('POST cancel-periods，本文帶終止日；成功回被取消的期別', async () => {
    const fn = mockFetch(200, { data: { cancelledPeriods: ['2027-01'], releasedToPrepaid: 30000 } });
    expect(await cancelPeriods('C1', '2026-12-10', false)).toEqual({ ok: true, cancelledPeriods: ['2027-01'], releasedToPrepaid: 30000 });
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/cases/C1/ledger/cancel-periods');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ terminationDate: '2026-12-10', forOwner: false });
  });
  it('確認視窗寫的是代屋主取消：本文帶 forOwner，伺服器用它比對授權方式有沒有變', async () => {
    const fn = mockFetch(409, { error: '請重新整理頁面', code: 'cancel_authority_changed' });
    expect(await cancelPeriods('C1', '2026-12-10', true)).toMatchObject({ ok: false, status: 409, code: 'cancel_authority_changed', message: '請重新整理頁面' });
    expect(JSON.parse((fn.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ terminationDate: '2026-12-10', forOwner: true });
  });
  it('400 out_of_term：訊息帶租期起訖', async () => {
    mockFetch(400, { error: 'x', code: 'out_of_term', termStart: '2026-11-01', termEnd: '2027-01-31' });
    expect(await cancelPeriods('C1', '2030-01-01', false)).toMatchObject({ ok: false, status: 400, code: 'out_of_term', message: '終止日不在租期內。租期是 2026-11-01 至 2027-01-31。' });
  });
  it('回應沒有 releasedToPrepaid（舊版的回應）：當成 0', async () => {
    mockFetch(200, { data: { cancelledPeriods: ['2027-01'] } });
    expect(await cancelPeriods('C1', '2026-12-10', false)).toEqual({ ok: true, cancelledPeriods: ['2027-01'], releasedToPrepaid: 0 });
  });
  it('409 termination_date_mismatch：顯示伺服器的訊息（寫了案件記下的終止日）', async () => {
    mockFetch(409, { error: '終止日必須和案件記下的終止日相同（2026-12-10）', code: 'termination_date_mismatch', terminationDate: '2026-12-10' });
    expect(await cancelPeriods('C1', '2026-11-20', false)).toMatchObject({ ok: false, status: 409, code: 'termination_date_mismatch', message: '終止日必須和案件記下的終止日相同（2026-12-10）' });
  });
  it('網路失敗：status 0', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('x'))));
    expect(await cancelPeriods('C1', '2026-12-10', false)).toMatchObject({ ok: false, status: 0 });
  });
});

describe('屋主頁要不要顯示取消（#1784）：讀 GET cancel-periods', () => {
  const READY = { canCancel: true, terminationDate: '2026-11-20', pending: { periodKeys: ['2026-12', '2027-01'], allocated: 60000 } };
  it('能取消、有終止日、還有沒取消的期別：回終止日', () => {
    expect(ownerCancelPeriodsDate(READY)).toBe('2026-11-20');
  });
  it('現在不是由這個人取消：null', () => {
    expect(ownerCancelPeriodsDate({ ...READY, canCancel: false })).toBeNull();
  });
  it('沒有待取消的期別（已經取消過，或沒有提前終止）：null', () => {
    expect(ownerCancelPeriodsDate({ ...READY, pending: null })).toBeNull();
    expect(ownerCancelPeriodsDate({ ...READY, pending: { periodKeys: [], allocated: 0 } })).toBeNull();
    expect(ownerCancelPeriodsDate({ ...READY, terminationDate: null })).toBeNull();
  });
  it('讀不到：null', () => {
    expect(ownerCancelPeriodsDate(null)).toBeNull();
    expect(ownerCancelPeriodsDate({})).toBeNull();
  });
  it('GET 同一個網址；404 與網路失敗回 null，畫面什麼都不顯示', async () => {
    const fn = mockFetch(200, { data: READY });
    expect(await getCancelPeriodsStatus('C1')).toEqual(READY);
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect([url, init.method]).toEqual(['/api/cases/C1/ledger/cancel-periods', 'GET']);
    mockFetch(404, { error: '案件不存在' });
    expect(await getCancelPeriodsStatus('C1')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('x'))));
    expect(await getCancelPeriodsStatus('C1')).toBeNull();
  });
});

describe('畫面', () => {
  const view = (over: Partial<CancelPeriodsViewProps> = {}) =>
    renderToStaticMarkup(createElement(CancelPeriodsView, { terminationDate: '2026-12-10', busy: false, notice: null, failure: null, confirmOpen: false, onAsk: () => undefined, onClose: () => undefined, onConfirm: () => undefined, ...over }));

  it('有按鈕與終止日；確認視窗在按下之前不出現', () => {
    const html = view();
    expect(html).toMatch(/<button[^>]*>取消應收期別<\/button>/);
    expect(html).toContain('終止日是 2026-12-10');
    expect(html).not.toContain('role="alertdialog"');
  });
  it('確認視窗寫明取消不能復原（視窗在按下後才掛載，這裡檢查文字）', () => {
    expect(CANCEL_PERIODS_TEXT.confirmBody('2026-12-10')).toContain('取消後不能復原');
    expect(CANCEL_PERIODS_TEXT.confirmBody('2026-12-10')).toContain('2026-12-10');
    expect(CANCEL_PERIODS_TEXT.confirmOk).toBe('確認取消');
  });
  it('確認視窗寫明取消期別之後不能再取消退租；代屋主取消時另外寫明', () => {
    expect(CANCEL_PERIODS_TEXT.confirmBody('2026-12-10')).toBe('終止日 2026-12-10 之後才開始的應收期別會取消。取消後不能復原，這個案件也不能再取消退租。');
    expect(CANCEL_PERIODS_TEXT.confirmBody('2026-12-10', true)).toBe(
      '終止日 2026-12-10 之後才開始的應收期別會取消。取消後不能復原，這個案件也不能再取消退租。屋主使用代辦帳號，不能登入，這次由你代屋主取消，系統會留下紀錄。',
    );
    expect(view({ forOwner: true })).toContain('屋主使用代辦帳號，不能登入，由業者的管理員代屋主取消。');
    expect(view()).not.toContain('代辦帳號');
  });
  it('失敗與成功的文字', () => {
    expect(view({ failure: '終止日不在租期內。租期是 2026-11-01 至 2027-01-31。' })).toContain('租期是 2026-11-01 至 2027-01-31');
    expect(view({ notice: CANCEL_PERIODS_TEXT.done(['2027-01']) })).toContain('已取消 1 期應收期別：2027-01');
    // 這幾期已收的租金轉成預收租金時寫出金額（#1784）：該退的錢看得到
    expect(CANCEL_PERIODS_TEXT.done(['2026-12', '2027-01'], 60000)).toBe('已取消 2 期應收期別：2026-12、2027-01。這幾期已收的 60,000 元租金轉成預收租金，帳務看得到這筆金額');
    expect(CANCEL_PERIODS_TEXT.done(['2027-01'], 0)).toBe('已取消 1 期應收期別：2027-01');
  });
});
